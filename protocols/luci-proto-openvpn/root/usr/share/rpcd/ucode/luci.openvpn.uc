#!/usr/bin/env ucode

'use strict';

import { stdin, access, chmod, dirname, basename, open, popen, glob, lsdir, readfile, readlink, error, mkdir, stat } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as socket from 'socket';


const openvpn_dir = '/etc/openvpn';

/* Key types accepted by "openvpn --genkey". Anything outside this set is
 * rejected, so the value can never introduce shell metacharacters or escape
 * the key directory. */
const keytypes = [
	'secret',
	'tls-crypt',
	'tls-auth',
	'auth-token',
	'tls-crypt-v2-server',
	'tls-crypt-v2-client'
];

function shellquote(s) {
	return `'${replace(s, "'", "'\\''")}'`;
}

/* ifname is a UCI section name, so restrict it to the characters UCI allows.
 * This keeps path separators and ".." out of the generated key paths. */
function is_valid_iface(ifname) {
	return length(ifname) > 0 && match(ifname, /^[a-zA-Z0-9_-]+$/) != null;
}

/* server_key is a plain file name inside the tls-crypt-v2-server directory. */
function is_valid_keyfile(name) {
	return length(name) > 0 && index(name, '/') == -1 && name != '.' && name != '..';
}

function command(cmd) {
	return trim(popen(cmd)?.read?.('all'));
}

function makedirs(path) {
	const parts = split(path, '/');
	const grow = [];
	for(let i = 0; i < length(parts); i++) {
		push(grow, parts[i]);
		mkdir(join('/', grow));
	}
	return join('/', grow);
}

function keyDir(ifname, kt) {
	return `${openvpn_dir}/${ifname}/${kt}`;
}

/* Status page: everything below only reads. OpenVPN tells its state and its
 * clients on the management socket. Without an answer there, the page falls
 * back to the status file. */
const run_dir = '/var/run';
const mgmt_timeout = 250;
const mgmt_max_age = 15;
const mgmt_cache = {};

function num(s) {
	const n = int(s);
	return (n == n) ? n : null;
}

function uptime_ms() {
	const c = clock(true);
	return c[0] * 1000 + c[1] / 1000000;
}

/* CLIENT_LIST line of status version 2 (commas) or 3 (tabs). Version 2 does
 * not escape commas, so count from the end to allow them in the common name. */
function parse_client(f, sep) {
	const n = length(f);
	if (n < 13) return null;

	return {
		cn: join(sep, slice(f, 1, n - 11)),
		real: f[n - 11],
		vaddr4: f[n - 10] || null,
		vaddr6: f[n - 9] || null,
		rx: num(f[n - 8]),
		tx: num(f[n - 7]),
		since: num(f[n - 5]),
		cipher: f[n - 1] || null
	};
}

/* Status version 1: the virtual addresses are in a second table, together with
 * subnets, cached routes (they end with C) and, on tap devices, MAC addresses */
function parse_clients_v1(lines) {
	const clients = [];
	const by_real = {};
	let part;

	for (let line in lines) {
		const f = split(line, ',');
		const n = length(f);

		if (index(line, 'Common Name,Real Address,') == 0 || line == 'ROUTING TABLE' || line == 'GLOBAL STATS') {
			part = f[0];
		}
		else if (part == 'Common Name' && n >= 5) {
			const c = {
				cn: join(',', slice(f, 0, n - 4)),
				real: f[n - 4],
				rx: num(f[n - 3]),
				tx: num(f[n - 2]),
				since: f[n - 1]
			};
			push(clients, c);
			by_real[c.real] = c;
		}
		else if (part == 'ROUTING TABLE' && n >= 4 && match(f[0], /^[0-9a-f.:]+$/)) {
			const c = by_real[f[n - 2]];
			const family = (index(f[0], ':') >= 0) ? 'vaddr6' : 'vaddr4';
			if (c) c[family] ??= f[0];
		}
	}

	return clients;
}

function parse_status(text) {
	const lines = split(trim(text || ''), /\r?\n/);
	const res = {};

	/* also written by a server in point-to-point mode */
	if (lines[0] == 'OpenVPN STATISTICS') {
		res.role = 'peer';
		for (let line in lines) {
			const f = split(line, ',');
			if (f[0] == 'TCP/UDP read bytes') res.link_rx = num(f[1]);
			if (f[0] == 'TCP/UDP write bytes') res.link_tx = num(f[1]);
		}
	}
	else if (lines[0] == 'OpenVPN CLIENT LIST') {
		res.role = 'server';
		res.clients = parse_clients_v1(lines);
	}
	else if (match(lines[0], /^TITLE[,\t]/)) {
		const sep = substr(lines[0], 5, 1);
		res.role = 'server';
		res.clients = [];
		for (let line in lines) {
			const f = split(line, sep);
			if (f[0] == 'CLIENT_LIST') {
				const c = parse_client(f, sep);
				if (c) push(res.clients, c);
			}
			else if (f[0] == 'GLOBAL_STATS' && f[1] == 'dco_enabled') {
				res.dco = (f[2] == '1');
			}
		}
	}

	return res;
}

/* The socket of the protocol handler, or the one that the user configured. A
 * management interface on TCP or with a password file is left alone, and so is
 * one where a disconnect restarts the tunnel or drops the passwords. */
function mgmt_path(s) {
	const unsafe = /(^|\n)[ \t]*(--)?management-(signal|forget-disconnect|client)[ \t\r\n]/;

	for (let option in [ s.management_signal, s.management_forget_disconnect, s.management_client ])
		if (option && option != '0') return null;

	if (stat(s.config)?.type == 'file' && match(readfile(s.config) + '\n', unsafe)) return null;

	if (!s.management) return `${run_dir}/openvpn.${s['.name']}.sock`;

	return match(s.management, /^(\/[^ \t]+)[ \t]+unix$/)?.[1];
}

/* OpenVPN serves one management client at a time. While another one is
 * connected there is no answer, and connect() would block as soon as the queue
 * of the socket is full. That would stop rpcd, hence the non-blocking socket. */
function mgmt_query(path) {
	const sock = socket.create(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_NONBLOCK);
	const end = uptime_ms() + mgmt_timeout;
	let buf = '';

	function receive(delimiter) {
		let pos;

		while ((pos = index(buf, delimiter)) < 0) {
			socket.poll(max(0, int(end - uptime_ms())), [ sock, socket.POLLIN ]);
			const data = sock.recv(8192);
			if (!length(data)) return null;
			buf += data;
		}

		const text = substr(buf, 0, pos);
		buf = substr(buf, pos + length(delimiter));
		return text;
	}

	function ask(command) {
		return sock.send(`${command}\n`) ? receive('\r\nEND\r\n') : null;
	}

	let state, status;
	if (sock?.connect({ family: socket.AF_UNIX, path }) && receive('\n') != null) {
		state = match(ask('state'), /[0-9]+,[A-Z_]+,[^\r\n]*$/)?.[0];
		status = state && ask('status 3');
	}
	sock?.close();
	if (!status) return null;

	const f = split(state, ',');
	return {
		updated: time(),
		since: num(f[0]),
		state: f[1],
		remote: f[4] || null,
		port: num(f[5]),
		local_addr: f[6] || null,
		local_port: num(f[7]),
		...parse_status(status)
	};
}

/* With "verb 3" OpenVPN logs every connection and every command. Keep the
 * answer for a while, so that an open page does not fill the system log. */
function mgmt_status(path, uptime) {
	const now = clock(true)[0];
	const cached = mgmt_cache[path];
	const age = now - cached?.time;

	if (cached?.data?.state == 'CONNECTED' && age < mgmt_max_age && age < uptime)
		return cached.data;

	const data = mgmt_query(path);
	mgmt_cache[path] = { time: now, data };
	return data;
}

function interface_status(ubus, net, s) {
	const res = {
		up: net?.up ?? false,
		pending: net?.pending ?? false,
		uptime: net?.uptime,
		device: net?.l3_device,
		addr4: map(net?.['ipv4-address'] ?? [], a => a.address),
		addr6: map(net?.['ipv6-address'] ?? [], a => a.address)
	};
	if (!res.up) return res;

	if (res.device) {
		const stats = ubus?.call('network.device', 'status', { name: res.device })?.statistics;
		res.rx = stats?.rx_bytes;
		res.tx = stats?.tx_bytes;
	}

	const path = mgmt_path(s);
	if (path && access(path)) {
		const live = mgmt_status(path, res.uptime);
		if (live) return { ...res, ...live };
		res.mgmt_failed = true;
	}

	const file = `${run_dir}/openvpn.${s['.name']}.status`;
	return { ...res, updated: stat(file)?.mtime, ...parse_status(readfile(file)) };
}

const methods = {
	generateKey: {
		args: { keytype: 'keytype', ifname: 'ifname', server_key: 'server_key', cl_meta: 'c_metadata' },
		call: function(req) {
			const kt = req.args?.keytype;
			const ifname = req.args?.ifname || 'unnamed';
			const ts = time();

			if (!kt) return { error: 'missing keytype' };
			if (!(kt in keytypes)) return { error: 'invalid keytype' };
			if (!is_valid_iface(ifname)) return { error: 'invalid ifname' };

			let dir;
			let outfile = `${ifname}_${kt}_${ts}.key`;

			let mkpath = makedirs(`${keyDir(ifname, kt)}`);
			let path = `${mkpath}/${outfile}`;

			// find openvpn binary
			const openvpn = trim(popen('command -v openvpn 2>/dev/null')?.read?.('all'));
			if (!length(openvpn)) return { error: 'openvpn binary not found' };

			let cmd;
			if (kt == 'tls-crypt-v2-client') {
				// client generation needs server key
				let server_key = req.args?.server_key;
				if (!server_key) {
					// try to pick latest server key for same interface
					const serverDir = `${keyDir(ifname, 'tls-crypt-v2-server')}`;
					const list = lsdir(serverDir);
					if (length(list) > 0) server_key = serverDir + '/' + list[-1];
				} else {
					if (!is_valid_keyfile(server_key)) return { error: 'invalid server_key' };
					server_key = `${keyDir(ifname, 'tls-crypt-v2-server')}/${server_key}`;
				}

				if (!server_key) return { error: 'missing server_key for tls-crypt-v2-client' };

				// denote which server key this client key is derived from in the name
				path = `${mkpath}/${ifname}_${kt}_${ts}-${basename(server_key)}`;
				cmd = `${openvpn} --tls-crypt-v2 ${shellquote(server_key)} --genkey tls-crypt-v2-client ${shellquote(path)} ${shellquote(req.args?.cl_meta)} 2>/dev/null`;
			} else {
				// basic genkey
				cmd = `${openvpn} --genkey ${shellquote(kt)} ${shellquote(path)} 2>/dev/null`;
			}

			const out = popen(cmd)?.read?.('all') || '';

			// ensure permissions
			chmod(path, 0o600);

			let content = '';
			try { content = readfile(path); } catch (e) { /* ignore */ }

			if (!length(content)) {
				return { error: 'failed to generate key', cmd_output: out };
			}

			return { path, filename: outfile, content };
		}
	},

	getSKeys: {
		args: { ifname: 'ifname' },
		call: function(req) {
			const ifname = req.args?.ifname;

			if (!is_valid_iface(ifname)) return { error: 'invalid ifname' };

			const serverDir = `${keyDir(ifname, 'tls-crypt-v2-server')}`;
			const list = lsdir(serverDir);

			return { skeys: list, path: serverDir };
		}
	},

	getStatus: {
		call: function() {
			const ubus = connect();
			const nets = {};
			const interfaces = {};

			for (let net in ubus?.call('network.interface', 'dump')?.interface)
				nets[net.interface] = net;

			cursor().foreach('network', 'interface', (s) => {
				const ifname = s['.name'];
				if (s.proto == 'openvpn' && is_valid_iface(ifname))
					interfaces[ifname] = interface_status(ubus, nets[ifname], s);
			});
			ubus?.disconnect();

			return { now: time(), interfaces };
		}
	}
};

return { 'luci.openvpn': methods };
