// Bilibili's documented binary envelope and room / Open Live event types.
import * as loop from 'uloop';
import * as zlib from 'zlib';
import { pack, unpack } from 'struct';
import { check, millis, plain, url, problem } from 'consolelive.core';
import { cut } from 'consolelive.text';
import { MAX, connect } from 'consolelive.websocket';

export function packet(op, body) {
	body ||= '';
	return pack('>IHHII', length(body) + 16, 16, 0, op, 1) + body;
};

function expand(data, budget) {
	let decoder = zlib.inflater(), result = [], n = length(data);
	check(n > 1, 'upstream');
	// Cap the expansion of each write. Feed the final byte separately so
	// that a stream ending early cannot smuggle unused trailing data.
	for (let pos = 0; pos < n - 1; pos += 256) {
		check(decoder.write(substr(data, pos, min(256, n - 1 - pos))) === false, 'upstream');
		let chunk = decoder.read();
		budget -= length(chunk);
		check(type(chunk) == 'string' && budget >= 0, 'upstream');
		push(result, chunk);
	}
	check(decoder.write(substr(data, -1), zlib.Z_FINISH) === true, 'upstream');
	let tail = decoder.read();
	check(type(tail) == 'string' && length(tail) <= budget, 'upstream');
	push(result, tail);
	return join('', result);
}

export function packets(raw, emit, nested) {
	check(type(raw) == 'string' && length(raw) >= 16 && length(raw) <= MAX, 'upstream');
	let pos = 0, budget = MAX;
	while (pos < length(raw)) {
		check(length(raw) - pos >= 16, 'upstream');
		let head = unpack('>IHHII', raw, pos), size = head[0], version = head[2];
		check(head[1] == 16 && size >= 16 && size <= length(raw) - pos, 'upstream');
		let body = substr(raw, pos + 16, size - 16);
		pos += size;
		if (version == 2) {
			check(!nested, 'upstream');
			let batch = expand(body, budget);
			budget -= length(batch);
			packets(batch, emit, true);
		}
		else {
			check(version == 0 || version == 1, 'upstream');
			emit(head[3], body);
		}
	}
};

export function comment(event, room, conn, project) {
	let kind = event?.cmd, data = event?.data;
	if (type(data) != 'object')
		return;
	if (project) {
		if (kind == 'LIVE_OPEN_PLATFORM_INTERACTION_END' && data.game_id === conn)
			die('ended');
		if ('' + data.room_id !== room)
			return;
		check(kind != 'LIVE_OPEN_PLATFORM_LIVE_END', 'ended');
		if (kind != 'LIVE_OPEN_PLATFORM_DM' || (data.dm_type ?? 0) !== 0)
			return;
	}
	else {
		if (kind == 'OPEN_LIVEROOM_INTERACTION_END' && data.conn_id === conn)
			die('connection_ended');
		if ('' + data.room_id !== room)
			return;
		check(kind != 'OPEN_LIVEROOM_LIVE_END' && kind != 'OPEN_PLATFORM_LIVE_END', 'ended');
		if (kind != 'OPEN_LIVEROOM_DM')
			return;
	}
	if (type(data.msg) == 'string')
		return { text: data.msg, id: data.msg_id ? cut('' + data.msg_id, 128) : '' };
};

export function ticket(info, room, conn, project) {
	let links = info?.wss_link, auth = info?.auth_body;
	check(type(auth) == 'string' && length(auth) && length(auth) <= 16384 &&
	      type(links) == 'array' && length(links) && length(links) <= 32, 'permission');
	let servers = [], seen = [];
	for (let link in slice(links, 0, project ? 3 : 1)) {
		try {
			let parts = url(plain(link, 4096), [ 'wss' ]);
			if (parts.port == 443 && parts.path && index(seen, link) < 0 &&
			    (match(parts.host, /\.bilibili\.com$/) || (project && match(parts.host, /\.biliapi\.com$/)))) {
				push(servers, parts);
				push(seen, link);
			}
		}
		catch (_) {}
	}
	check(length(servers), 'permission');
	return { auth, servers, room, conn: plain(conn, 512), project };
};

export function session(data, callbacks, dial) {
	let interval = data.project ? 20000 : 30000;
	let live = false, stopped = false, waiting = false, next = 0, deadline = 0, i = 0;
	let sock, timer;
	function finish(error) {
		if (stopped)
			return;
		stopped = true;
		timer?.cancel();
		sock?.close();
		callbacks.done(error);
	}
	function message(raw) {
		try {
			packets(raw, (op, body) => {
				if (stopped)
					return;
				callbacks.valid();
				if (op == 8) {
					check(!live && json(body)?.code === 0, 'permission');
					live = true;
					deadline = millis() + 2 * interval + 15000;
					callbacks.ready();
				}
				else if (live && op == 3)
					deadline = millis() + 2 * interval + 15000;
				else if (live && op == 5) {
					let item = comment(json(body), data.room, data.conn, data.project);
					if (item)
						callbacks.emit(item.text, item.id);
				}
			});
		}
		catch (e) { finish(problem(e, 'upstream')); }
	}
	function tick() {
		if (stopped)
			return;
		try {
			callbacks.valid();
			let now = millis();
			check(!deadline || now < deadline, 'timeout');
			if (live && !waiting && now >= next) {
				check(sock.send(packet(2)), 'network');
				waiting = true;
				next = now + interval;
				callbacks.heartbeat(data.conn, err => {
					waiting = false;
					if (err)
						finish(err);
				});
			}
		}
		catch (e) { finish(problem(e, 'upstream')); }
	}
	function open() {
		try {
			callbacks.valid();
			sock = (dial || connect)(data.servers[i++], {
				open: () => {
					callbacks.valid();
					deadline = millis() + 10000;
					next = millis() + interval;
					check(sock.send(packet(7, data.auth)), 'network');
				}, message,
				done: (err, ready) => {
					if (stopped)
						return;
					if (!ready && i < length(data.servers) && (err == 'timeout' || err == 'network'))
						open();
					else
						finish(err || 'network');
				}
			});
		}
		catch (e) { finish(problem(e, 'network')); }
	}
	timer = loop.interval(1000, tick);
	open();
	return { close: () => finish('cancelled') };
};
