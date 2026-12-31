// Bind panel privileges to one live input. A replaced chat socket cannot
// inherit approval. This module never starts or stops the primary service.
import { command } from 'consolelive.descriptors';
import * as fs from 'fs';
import * as io from 'io';
import * as socket from 'socket';
import { connect } from 'ubus';
import { sha256 } from 'digest';
import { check, compact, millis, equal, hmac, number, token } from 'consolelive.core';
import { localNetwork, networkRange } from 'consolelive.ingest';
import { points, folded } from 'consolelive.text';

export function settings(data) {
	check(data.enabled === '1', 'stopped');
	let name = data.network || 'lan', size = int(data.size ?? '32', 10), ttl = int(data.retention ?? '90', 10);
	check(type(name) == 'string' && match(name, /^[A-Za-z0-9_]{1,32}$/) &&
	      index([ 'loopback', 'wan', 'wan6' ], lc(name)) < 0, 'network');
	check(index([ 24, 32, 40, 52, 64 ], size) >= 0 && index([ 30, 60, 90, 180 ], ttl) >= 0);
	let list = data.blocked || [];
	if (type(list) == 'string')
		list = [ list ];
	check(type(list) == 'array' && length(list) <= 30);
	let words = [];
	for (let word in list) {
		check(type(word) == 'string' && length(points(word, 33)) <= 32);
		if (trim(word))
			push(words, folded(trim(word)));
	}
	return { name, size, retention: ttl, words };
};

export function fromStatus(data) {
	let device = data?.l3_device;
	check(data?.up === true && type(device) == 'string' && match(device, /^[a-zA-Z0-9_.-]{1,15}$/), 'network');
	for (let item in data['ipv4-address'] || []) {
		try {
			let host = item.address, range = networkRange(host, host + '/' + item.mask);
			return { device, host, subnet: range.subnet };
		}
		catch (_) {}
	}
	die('network');
};

export function peer(net, address) {
	try { localNetwork(net.host, net.subnet, address); }
	catch (_) { die('peer'); }
	return address;
};

function status(object) {
	let bus = connect(null, 1);
	let result = bus?.call(object, 'status');
	bus?.disconnect();
	return result;
}

export function network(name) {
	try { return fromStatus(status('network.interface.' + name)); }
	catch (_) { return null; }
};

export function fingerprint(session) {
	if (type(session) == 'string' && length(session) == 36 &&
	    match(session, /^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/))
		return sha256(session);
	return null;
};

export function current(ps5, data) {
	data ||= status('consolelive');
	if (data?.enabled !== true || data.state !== 'streaming')
		return null;
	if (ps5 && !(data.ps5_redirect === true && data.ps5_chat === true && data.irc == 'ready' &&
	             type(data.irc_clients) == 'int' && data.irc_clients > 0))
		return null;
	return fingerprint(data.session);
};

export function binding(session, sources, read, path) {
	let identity = fingerprint(session), ps5 = !!sources;
	let reason = ps5 ? 'ps5_offline' : 'main_offline';
	let sock, deadline = millis() + 6000, next = millis() + 2000;
	read ||= current;
	check(identity && read(ps5) === identity, reason);
	if (ps5) {
		sock = socket.create(socket.AF_UNIX, socket.SOCK_DGRAM | socket.SOCK_CLOEXEC | socket.SOCK_NONBLOCK);
		check(sock?.connect(path || '/var/run/consolelive/ps5.sock'), reason);
	}
	function valid(now) {
		if (now >= deadline)
			return false;
		if (now >= next) {
			if (read(ps5) !== identity || millis() >= deadline)
				return false;
			deadline = now + 6000;
			next = now + 2000;
		}
		return true;
	}
	function send(source, text) {
		if (!sock || index(sources, source) < 0 || millis() >= deadline)
			return false;
		let raw = compact({ session: identity, source, text });
		return sock.send(raw, socket.MSG_NOSIGNAL | socket.MSG_DONTWAIT) == length(raw);
	}
	return { valid, send, sources, close: () => { sock?.close(); sock = null; } };
};

// Parse the actual default public leaf. A remote caller cannot supply a path.
// Reopen the checked descriptor rather than following a renamed certificate.
export function certificate(path) {
	let fd = io.open(path || '/etc/uhttpd.crt', io.O_RDONLY | io.O_NOFOLLOW | io.O_NONBLOCK | io.O_CLOEXEC);
	check(fd, 'certificate');
	let input = '/proc/' + fs.readlink('/proc/self') + '/fd/' + fd.fileno();
	let info = fs.stat(input);
	check(info?.type == 'file' && info.size >= 128 && info.size <= 65536, 'certificate');
	let raw = fd.read(65537);
	check(length(raw) == info.size, 'certificate');
	let pem = index(raw, '-----BEGIN CERTIFICATE-----') == 0;
	check(pem || ord(raw) == 48, 'certificate');
	let der = command([ 'openssl', 'x509', '-inform', pem ? 'PEM' : 'DER',
		'-in', input, '-outform', 'DER' ], null, 65536);
	fd.close();
	check(length(der) >= 128, 'certificate');
	let short = uc(substr(sha256(der), 0, 32));
	return join(' ', map([ 0, 4, 8, 12, 16, 20, 24, 28 ], i => substr(short, i, 4)));
};

export function link(address, room) {
	let state = { room: number(room), secret: token(32), until: millis() + 120000, last: 0, ready: false };
	state.accept = (sender, packet) => {
		let body = packet.body;
		check(address === sender && millis() < state.until && length(keys(packet)) == 2 &&
		      type(body) == 'string' && length(body) <= 12288 && length(points(body, 3073)) <= 3072 &&
		      equal(packet.mac, hmac(state.secret, body)), 'denied');
		let event = json(body);
		check(type(event) == 'object' && event.room === state.room, 'denied');
		check(type(event.ts) == 'int' && event.ts >= time() - 15 && event.ts <= time() + 15 &&
		      type(event.seq) == 'int' && event.seq > state.last && event.seq < 9007199254740992, 'expired');
		if (event.kind == 'heartbeat' || event.kind == 'end') {
			check(length(keys(event)) == 4);
			if (event.kind == 'heartbeat') {
				state.ready = true;
				state.until = millis() + 35000;
			}
		}
		else
			check(event.kind == 'live_comment' && state.ready && length(keys(event)) == 6 &&
			      type(event.id) == 'string' && match(event.id, /^[0-9]{1,40}$/) &&
			      type(event.text) == 'string' && length(event.text) && length(points(event.text, 241)) <= 240);
		state.last = event.seq;
		return event;
	};
	return state;
};
