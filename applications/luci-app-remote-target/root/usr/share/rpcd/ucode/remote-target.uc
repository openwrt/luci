'use strict';

import { access, chmod, mkdir, popen, readfile, unlink, writefile } from 'fs';

const SSH_DIR = '/etc/remote-target';
const KEY_FILE = `${SSH_DIR}/id_ed25519`;
const ALLOWED_UCI_ACTIONS = {
	'get': true,
	'set': true,
	'add': true,
	'delete': true,
	'commit': true,
	'changes': true,
	'revert': true,
	'order': true,
	'rename': true,
	'configs': true,
	'state': true,
	'reload_config': true
};
const ALLOWED_HW_CALLS = {
	'iwinfo': true,
	'luci-rpc': true,
	'system': true,
	'luci': { 'getFeatures': true }
};

function shellQuote(str) {
	return "'" + join("'\\''", split(`${str ?? ''}`, "'")) + "'";
}

function isOpenSSH() {
	// Dropbear's ssh -V prints "Dropbear v202x.xx", OpenSSH prints "OpenSSH_9.x..."
	let p = popen('ssh -V 2>&1', 'r');
	let ver = p ? (p.read('all') ?? '') : '';
	p?.close();
	return index(ver, 'OpenSSH') >= 0;
}

const USE_OPENSSH = isOpenSSH();
const SSH_ACCEPT_OPT = USE_OPENSSH
	? '-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/tmp/.ssh_known_hosts'
	: '-y';
const SSH_OPTS = `${SSH_ACCEPT_OPT} -i ${shellQuote(KEY_FILE)}`;

function validateTarget(ip, user) {
	if (type(ip) != 'string' || !length(ip) || length(ip) > 253)
		return 'Invalid or missing target host';

	// Reject leading dashes (prevents SSH option injection)
	if (index(ip, '-') == 0)
		return 'Invalid target host';

	// Validate IPv4, IPv6 (hex/colons/zone-id), or RFC-1123 hostname
	let isIpv4 = match(ip, /^(\d{1,3}\.){3}\d{1,3}$/);
	let isIpv6 = match(ip, /^[0-9a-fA-F:]+(%[a-zA-Z0-9_.-]+)?$/) && index(ip, ':') >= 0;
	let isHost = match(ip, /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/);

	if (!isIpv4 && !isIpv6 && !isHost)
		return 'Invalid target IP or hostname';

	if (type(user) != 'string' || !match(user, /^[a-z_][a-z0-9_-]*$/) || length(user) > 32)
		return 'Invalid username';

	return null;
}

function ensureKey() {
	if (!access(SSH_DIR))
		mkdir(SSH_DIR, 0700);
	if (!access(KEY_FILE)) {
		if (USE_OPENSSH)
			system(`ssh-keygen -t ed25519 -N '' -f ${shellQuote(KEY_FILE)} >/dev/null 2>&1`);
		else
			system(`dropbearkey -t ed25519 -f ${shellQuote(KEY_FILE)} >/dev/null 2>&1`);
	}
}

function getPublicKey() {
	ensureKey();
	if (access(`${KEY_FILE}.pub`))
		return trim(readfile(`${KEY_FILE}.pub`) ?? '');

	let p = popen(`dropbearkey -y -f ${shellQuote(KEY_FILE)} 2>/dev/null | grep '^ssh-'`, 'r');
	let pubkey = trim(p?.read('all') ?? '');
	p?.close();
	return pubkey;
}

function isAllowedHwCall(obj, method) {
	if (index(obj, 'network.') == 0)
		return true;

	let rule = ALLOWED_HW_CALLS[obj];
	if (rule === true)
		return true;
	if (type(rule) == 'object' && rule[method])
		return true;

	return false;
}

function runRemote(ip, user, cmd) {
	user = user || 'root';
	if (validateTarget(ip, user))
		return '';

	ensureKey();
	let fullCmd = `printf '%s\\n' ${shellQuote(cmd)} | HOME=/tmp timeout -s KILL 8 ssh -T ${SSH_OPTS} ${shellQuote(user + '@' + ip)} sh 2>/dev/null`;
	let p = popen(fullCmd, 'r');
	if (!p)
		return '';
	let out = p.read('all');
	p.close();
	return trim(out ?? '');
}

const methods = {
	discover: {
		call: function() {
			let arp = readfile('/proc/net/arp') ?? '';
			let leases = readfile('/tmp/dhcp.leases') ?? '';
			let hostsFile = readfile('/etc/hosts') ?? '';

			let hostMap = {};
			for (let line in split(leases, '\n')) {
				let p = split(trim(line), /\s+/);
				if (p[2] && p[3] && p[3] != '*')
					hostMap[p[2]] = p[3];
			}
			for (let line in split(hostsFile, '\n')) {
				let p = split(trim(line), /\s+/);
				if (p[0] && p[1] && !hostMap[p[0]] && index(p[0], '#') != 0)
					hostMap[p[0]] = p[1];
			}

			let candidates = [];
			for (let line in split(arp, '\n')) {
				let p = split(trim(line), /\s+/);
				if (p[0] && match(p[0], /^\d+\.\d+\.\d+\.\d+$/) && p[2] != '0x0' && p[3] && p[3] != '00:00:00:00:00:00')
					push(candidates, { ip: p[0], mac: p[3], hostname: hostMap[p[0]] ?? '' });
			}

			let devices = [];
			if (length(candidates) > 0) {
				let ips = join(' ', map(candidates, (c) => shellQuote(c.ip)));
				let probeScript =
					`for ip in ${ips}; do ` +
						`(banner=$(timeout -s KILL 1 nc "$ip" 22 </dev/null 2>/dev/null | head -n 1); ` +
						`case "$banner" in SSH-*) printf '%s\\n' "$ip";; esac) & ` +
					`done; wait`;

				let p = popen(probeScript, 'r');
				let sshIps = {};
				if (p) {
					for (let line in split(trim(p.read('all') ?? ''), '\n')) {
						if (length(line) > 0)
							sshIps[line] = true;
					}
					p.close();
				}

				for (let c in candidates) {
					if (sshIps[c.ip]) {
						push(devices, {
							ip: c.ip,
							mac: c.mac,
							hostname: c.hostname,
							ssh: true
						});
					}
				}
			}

			return { devices };
		}
	},

	authorize: {
		args: { ip: 'string', user: 'string', password: 'string' },
		call: function(req) {
			let ip = req.args?.ip;
			let user = req.args?.user || 'root';
			let pw = req.args?.password ?? '';

			let err = validateTarget(ip, user);
			if (err)
				return { error: err };

			ensureKey();
			let pubkey = getPublicKey();
			if (!pubkey)
				return { error: 'Failed to read local public key' };

			let authPath = (user == 'root') ? '/etc/dropbear/authorized_keys' : '~/.ssh/authorized_keys';
			let authDir = (user == 'root') ? '/etc/dropbear' : '~/.ssh';
			let qKey = shellQuote(pubkey);
			let addKeyFn = `add_key() { mkdir -p "$1" && chmod 700 "$1" && touch "$1/authorized_keys" && chmod 600 "$1/authorized_keys" && { grep -qxF ${qKey} "$1/authorized_keys" || printf '%s\\n' ${qKey} >> "$1/authorized_keys"; }; }`;

			let authCmd = (user == 'root')
				? `${addKeyFn}; add_key ~/.ssh && { [ ! -d /etc/dropbear ] || add_key /etc/dropbear; }`
				: `${addKeyFn}; add_key ~/.ssh`;

			let rc;
			if (USE_OPENSSH) {
				let askpass = `/tmp/.askpass_${time()}`;
				writefile(askpass, `#!/bin/sh\nprintf '%s\\n' ${shellQuote(pw)}\n`);
				chmod(askpass, 0700);

				rc = system(`SSH_ASKPASS=${shellQuote(askpass)} SSH_ASKPASS_REQUIRE=force DISPLAY=none timeout -s KILL 8 ssh ${SSH_ACCEPT_OPT} -o ConnectTimeout=5 -o PubkeyAuthentication=no ${shellQuote(user + '@' + ip)} ${shellQuote(authCmd)} </dev/null >/dev/null 2>&1`);
				unlink(askpass);
			} else {
				rc = system(`HOME=/tmp DROPBEAR_PASSWORD=${shellQuote(pw)} timeout -s KILL 8 ssh -y ${shellQuote(user + '@' + ip)} ${shellQuote(authCmd)} </dev/null >/dev/null 2>&1`);
			}
			if (rc == 0)
				return { ok: true };
			if (rc == 137)
				return { error: `Connection timed out for ${user}@${ip}` };
			return { error: `Authentication failed for ${user}@${ip}` };
		}
	},

	probe: {
		args: { ip: 'string', user: 'string' },
		call: function(req) {
			let ip = req.args?.ip;
			let user = req.args?.user || 'root';

			let err = validateTarget(ip, user);
			if (err)
				return { error: err };

			let probeCmd = 'ubus call system board 2>/dev/null; echo "===SEP==="; ' +
				'(awk -F: "/^P:/{print \\$2}" /lib/apk/db/installed 2>/dev/null || awk "/^Package:/{print \\$2}" /usr/lib/opkg/status 2>/dev/null) | sort -u; ' +
				'echo "===SEP==="; awk -F"[ :]+" "/\\"(firmware|ubi)\\"/{print \\$2; exit}" /proc/mtd 2>/dev/null';

			let raw = runRemote(ip, user, probeCmd);
			let parts = split(raw, '===SEP===');
			let boardRaw = trim(parts[0] ?? '');

			let board = null;
			try { board = boardRaw ? json(boardRaw) : null; } catch (e) {}
			if (!board)
				return { error: `SSH probe failed (not authorized or unreachable) for ${user}@${ip}` };

			let packages = filter(split(trim(parts[1] ?? ''), '\n'), (x) => length(x) > 0);
			let fwHex = trim(parts[2] ?? '');
			let fwBytes = fwHex ? int(fwHex, 16) : 0;

			return {
				ok: true,
				ip,
				user,
				hostname: board.hostname ?? '',
				model_id: board.board_name ?? 'unknown',
				model_name: board.model ?? 'unknown',
				target: board.release?.target ?? 'unknown',
				release: board.release?.version ?? 'unknown',
				firmware_max_bytes: fwBytes,
				packages
			};
		}
	},

	uci_call: {
		args: { ip: 'string', user: 'string', action: 'string', params_json: 'string' },
		call: function(req) {
			let ip = req.args?.ip;
			let user = req.args?.user || 'root';
			let action = req.args?.action;
			let params = req.args?.params_json || '{}';

			if (validateTarget(ip, user) || !action || !ALLOWED_UCI_ACTIONS[action])
				return {};

			// Ensure params_json is valid JSON (and not a leading-dash CLI flag)
			let parsedParams = null;
			try { parsedParams = json(params); } catch (e) {}
			if (type(parsedParams) != 'object')
				return {};

			let cmd = (action == 'reload_config')
				? 'reload_config 2>/dev/null; echo "{}"'
				: `ubus call uci ${shellQuote(action)} ${shellQuote(json(parsedParams))} 2>/dev/null`;
			let res = runRemote(ip, user, cmd);
			try { return res ? (json(res) ?? {}) : {}; } catch (e) { return {}; }
		}
	},

	hw_call: {
		args: { ip: 'string', user: 'string', object: 'string', method: 'string', params_json: 'string' },
		call: function(req) {
			let ip = req.args?.ip;
			let user = req.args?.user || 'root';
			let obj = req.args?.object;
			let method = req.args?.method;
			let params = req.args?.params_json || '{}';

			if (validateTarget(ip, user) || !obj || !method || !isAllowedHwCall(obj, method))
				return {};

			let cmd = `ubus call ${shellQuote(obj)} ${shellQuote(method)} ${shellQuote(params)} 2>/dev/null`;
			let res = runRemote(ip, user, cmd);
			try { return res ? (json(res) ?? {}) : {}; } catch (e) { return {}; }
		}
	}
};

return { 'remote-target': methods };
