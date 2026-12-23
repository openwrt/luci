// In-memory display cache. Sender names never enter the feed or the panel.
import * as fs from 'fs';
import * as loop from 'uloop';
import * as socket from 'socket';
import { sha256 } from 'digest';
import { check, millis, equal, compact, atomic, randomBytes, chatKey } from 'consolelive.core';
import { cut, points, clean, folded, blocked } from 'consolelive.text';
import { listen, channel } from 'consolelive.stream';

export function publisher(work) {
	let pid = trim(fs.readfile(work + '/worker', 32) || '');
	if (!match(pid, /^[1-9][0-9]*$/) || int(pid) <= 1 || !fs.access('/proc/' + pid))
		return null;
	let session = trim(fs.readfile(work + '/session', 64) || '');
	let info = fs.stat(work + '/progress');
	if (match(session, /^[0-9a-f-]{36}$/) && info?.size && info.mtime >= time() - 20 && info.mtime <= time())
		return session;
	return null;
};

export function feed(words) {
	let rows = [], seen = {}, counts = {}, filtered = {};
	function clear(origin) {
		rows = filter(rows, row => row.origin != origin);
		for (let key in keys(seen))
			if (index(key, origin + ':') == 0)
				delete seen[key];
		delete counts[origin];
		delete filtered[origin];
	}
	function add(text, id, origin) {
		let now = millis();
		text = clean(text, 300, 'chat');
		let key = origin + ':' + sha256(id ? 'id:' + id : 'text:' + text);
		if (seen[key] > now)
			return;
		let ids = keys(seen);
		if (length(ids) >= 512)
			delete seen[ids[0]];
		seen[key] = now + (id ? 120000 : 3000);
		if (!text || blocked(text, words)) {
			filtered[origin] = (filtered[origin] || 0) + 1;
			return;
		}
		counts[origin] = (counts[origin] || 0) + 1;
		push(rows, { origin, row: { at: time(), text } });
		if (length(rows) > 30)
			shift(rows);
		return text;
	}
	return { add, clear, rows: () => map(rows, item => item.row),
		count: () => (counts.account || 0) + (counts.ext || 0),
		filtered: () => (filtered.account || 0) + (filtered.ext || 0) };
};

let inflight = 0;
function mirror(payload) {
	if (inflight >= 32)
		return;
	let sock = socket.create(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_CLOEXEC | socket.SOCK_NONBLOCK);
	if (!sock?.connect('/var/run/livepanel/control.sock')) {
		sock?.close();
		return;
	}
	inflight++;
	let peer = channel(sock, { close: () => { inflight--; } });
	peer.timeout(400);
	peer.write(compact({ channel: 'bridge', input: payload }) + '\n');
}

export function bridge(work, opts, irc, sendPanel) {
	let account = opts.bili_chat === '1', ext = opts.ext_chat === '1';
	let names = !!(irc && ext && opts.ps5_names === '1');
	let words = filter(map(split(cut(opts.blocked, 512), /,|，/), word => folded(trim(word))), word => !!word);
	let origins = {}, previous, id, lease = 0, due = 0, state = { session: null, sent: false };
	sendPanel ||= mirror;

	function send(origin, op, fields) {
		origins[origin] ||= hexenc(randomBytes(8));
		sendPanel({ origin, op, series: origins[origin], ...(fields || {}) });
	}

	function end(origin) {
		if (origin == 'ext')
			lease = 0;
		state.feed.clear(origin);
		id = hexenc(randomBytes(8));
		if (origins[origin]) {
			send(origin, 'end');
			delete origins[origin];
		}
	}

	function reset(session) {
		for (let origin in keys(origins))
			end(origin);
		state.session = session;
		state.sent = false;
		state.account = account && session ? 'connecting' : 'waiting';
		due = lease = 0;
		previous = null;
		id = hexenc(randomBytes(8));
		state.feed = feed(words);
		fs.unlink(work + '/comments');
	}

	function report() {
		let status = !account && !ext ? 'off' : (lease ? 'ready' : state.account);
		let line = join(' ', [ status, state.feed.count(), state.feed.filtered(), state.session || '-', id,
			state.sent ? '1' : '0' ]) + '\n';
		if (line === previous)
			return;
		let rows = state.feed.rows(), saved = true;
		if (state.session && status == 'ready' && length(rows))
			saved = atomic(work + '/comments', compact({ session: state.session, feed: id, rows }));
		else
			fs.unlink(work + '/comments');
		if (atomic(work + '/chat', line) && saved)
			previous = line;
	}

	function notify(status) {
		if (status != 'ready' && state.account == 'ready') {
			end('account');
			due = 0;
		}
		state.account = status;
		report();
	}

	function tick(now) {
		if (lease && now >= lease)
			end('ext');
		if (state.session && state.account == 'ready' && now >= due) {
			send('account', 'heartbeat');
			due = now + 30000;
		}
		report();
	}

	function active() {
		return state.session && publisher(work) === state.session;
	}

	function display(text, name) {
		if (irc?.publish(text, name))
			state.sent = true;
	}

	function panel(data) {
		if (!irc || !active() || type(data) != 'object' || index([ 'bili', 'douyin' ], data.source) < 0 ||
		    data.session !== sha256(state.session) || type(data.text) != 'string' || length(points(data.text, 161)) > 160)
			return;
		let value = clean(data.text, 300, 'chat');
		if (value && !blocked(value, words)) {
			display(value);
			report();
		}
	}

	function add(origin, text, eventId, name) {
		let value = state.feed.add(text, eventId, origin);
		if (value) {
			display(value, name && !blocked(name, words) ? name : '');
			send(origin, 'comment', { text: value, id: eventId || '' });
		}
		report();
		return !!value;
	}

	function ingest(data) {
		let op = data.op;
		if (!ext || index([ 'end', 'heartbeat', 'comment' ], op) < 0 ||
		    (op == 'comment' && (type(data.text) != 'string' || !length(data.text) || length(points(data.text, 1201)) > 1200)))
			return { ok: false, error: 'invalid' };
		let now = millis();
		tick(now);
		if (op == 'end') {
			if (lease)
				end('ext');
			report();
			return { ok: true, state: 'ended' };
		}
		if (!active()) {
			if (state.session) {
				reset(null);
				report();
			}
			return { ok: true, state: 'waiting', accepted: false };
		}
		lease = now + 90000;
		if (op == 'heartbeat') {
			send('ext', 'heartbeat');
			report();
			return { ok: true, state: 'ready', ...(names ? { ps5_names: true } : {}) };
		}
		let eventId = data.id ? cut('' + data.id, 128) : '';
		let name = names ? clean(data.display_name, 32, 'chat') : '';
		return { ok: true, accepted: add('ext', data.text, eventId, name) };
	}

	reset(null);
	state.emit = (value, eventId) => {
		if (active() && state.account == 'ready')
			return add('account', value, eventId);
	};
	state.tick = tick;
	state.panel = panel;
	state.reset = reset;
	state.report = report;
	state.notify = notify;
	state.ingest = ingest;
	return state;
};

export function external(key, ingest, port) {
	check(chatKey(key), 'config');
	return listen('127.0.0.1', port || 18086, peer => {
		let raw = '', size = 0, done = false;
		function reply(status, data) {
			done = true;
			let body = compact(data || { ok: false });
			peer.end('HTTP/1.1 ' + status + '\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ' +
				length(body) + '\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n' + body);
		}
		peer.callbacks.data = chunk => {
			if (done)
				return;
			try {
				raw += chunk;
				if (!size) {
					let pos = index(raw, '\r\n\r\n');
					check((pos < 0 ? length(raw) : pos) <= 16384);
					if (pos < 0)
						return;
					let lines = split(substr(raw, 0, pos), '\r\n'), parts = split(shift(lines), / +/), fields = {};
					raw = substr(raw, pos + 4);
					check(length(parts) == 3 && length(lines) <= 32);
					for (let line in lines) {
						let i = index(line, ':'), name = lc(trim(substr(line, 0, i)));
						check(i > 0 && !exists(fields, name));
						fields[name] = trim(substr(line, i + 1));
					}
					if (parts[1] !== '/v1/comments')
						return reply('404 Not Found');
					if (parts[0] !== 'POST')
						return reply('405 Method Not Allowed');
					if (!equal(fields.authorization, 'Bearer ' + key))
						return reply('403 Forbidden');
					if (lc(trim(split(fields['content-type'] || '', ';')[0])) !== 'application/json')
						return reply('415 Unsupported Media Type');
					check(!fields['transfer-encoding']);
					size = int(fields['content-length'], 10);
					if (!match(fields['content-length'] || '', /^[0-9]{1,8}$/) || size <= 0 || size > 8192)
						return reply('413 Payload Too Large');
				}
				if (length(raw) < size)
					return;
				check(length(raw) == size);
				let data = json(raw);
				check(type(data) == 'object');
				let result = ingest(data);
				reply(result.ok ? '200 OK' : '400 Bad Request', result);
			}
			catch (_) { reply('400 Bad Request'); }
		};
	}, { timeout: 3000 });
};

export function panelInput(path, handle) {
	fs.unlink(path);
	let sock = socket.create(socket.AF_UNIX, socket.SOCK_DGRAM | socket.SOCK_CLOEXEC);
	check(sock?.bind(path) && fs.chmod(path, 0600), 'listen');
	let monitor = loop.handle(sock, () => {
		let raw = sock.recv(2049);
		if (raw && length(raw) <= 2048) {
			try { handle(json(raw)); }
			catch (_) {}
		}
	}, loop.ULOOP_READ);
	return { close: () => {
		monitor?.delete();
		sock.close();
		fs.unlink(path);
	} };
};
