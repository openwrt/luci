// Only the entry point chooses a socket, a channel and an operation.
import { command } from 'consolelive.descriptors';
import * as fs from 'fs';
import * as socket from 'socket';

export function object(raw, limit) {
	if (!length(raw) || type(raw) != 'string' || length(raw) > limit)
		die('invalid');
	let data = json(raw);
	if (type(data) != 'object')
		die('invalid');
	return data;
};

function timeout(sock, option, deadline) {
	let now = clock(true);
	let ms = deadline - now[0] * 1000 - int(now[1] / 1000000);
	if (ms <= 0 || !sock.setopt(socket.SOL_SOCKET, option,
		{ sec: int(ms / 1000), usec: (ms % 1000) * 1000 }))
		die('stopped');
};

// The worker protocol is one bounded newline-terminated JSON record.
// Keep a single deadline even when a worker supplies a partial reply.
export function exchange(path, data, limit) {
	let wire = sprintf('%J\n', data);
	if (length(wire) > (limit == 65536 ? 24576 : 32768))
		die('invalid');

	let sock = socket.create(socket.AF_UNIX, socket.SOCK_STREAM);
	if (!sock)
		die('stopped');
	try {
		let now = clock(true);
		let deadline = now[0] * 1000 + int(now[1] / 1000000) + 2000;
		timeout(sock, socket.SO_SNDTIMEO, deadline);
		if (!sock.connect(path))
			die('stopped');
		while (length(wire)) {
			timeout(sock, socket.SO_SNDTIMEO, deadline);
			let sent = sock.send(wire, socket.MSG_NOSIGNAL);
			if (!sent)
				die('stopped');
			wire = substr(wire, sent);
		}
		let reply = '';
		while (length(reply) < limit) {
			timeout(sock, socket.SO_RCVTIMEO, deadline);
			let chunk = sock.recv(min(8192, limit - length(reply)));
			if (chunk == null)
				die('stopped');
			if (!length(chunk))
				break;
			reply += chunk;
			if (index(chunk, '\n') >= 0) {
				if (index(reply, '\n') != length(reply) - 1)
					die('invalid');
				let result = object(reply, limit);
				sock.close();
				return result;
			}
		}
		die('invalid');
	}
	catch (e) {
		sock.close();
		die(e.message == 'stopped' ? 'stopped' : 'invalid');
	}
};

// Feed the authorization URL on stdin and keep it out of the process list.
export function qr(url) {
	if (type(url) != 'string' || !length(url) || length(url) > 4096)
		return [];
	let raw = command([ 'qrencode', '-t', 'ASCII', '-m', '4', '-o', '-' ], url, 70000);
	if (!raw)
		return [];
	let rows = split(rtrim(raw, '\n'), '\n');
	if (length(rows) < 29 || length(rows) > 185)
		return [];
	for (let i = 0; i < length(rows); i++) {
		if (length(rows[i]) != length(rows) * 2 || match(rows[i], /[^ #]/))
			return [];
		let row = '';
		for (let j = 0; j < length(rows[i]); j += 2)
			row += substr(rows[i], j, 1);
		rows[i] = row;
	}
	return rows;
};

export function rpc(methods, handler) {
	if (ARGV[0] == 'list' && length(ARGV) == 1)
		return print(sprintf('%J\n', methods));
	if (ARGV[0] != 'call' || length(ARGV) != 2 || !exists(methods, ARGV[1]))
		exit(1);
	let result;
	try {
		let maxlen = ARGV[1] == 'control' && methods.control.input ? 16384 : 32768;
		let data = object(fs.stdin.read(maxlen + 1), maxlen);
		result = handler(ARGV[1], data);
	}
	catch (e) {
		result = { ok: false, error: 'unavailable' };
	}
	print(sprintf('%J\n', result));
};
