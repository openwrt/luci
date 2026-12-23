// Bounded HTTP/1.1 client. No redirects, proxy environment or command-line
// credentials. The same verified TLS transport also carries WSS and RTMPS.
import * as loop from 'uloop';
import * as socket from 'socket';
import * as io from 'io';
import { check, url } from 'consolelive.core';
import { run } from 'consolelive.process';
import { channel } from 'consolelive.stream';

const MAX = 256 * 1024;
const CA = '/etc/ssl/certs/ca-certificates.crt';

export function transport(parts, handlers, limit, ca) {
	let secure = index([ 'wss', 'https', 'rtmps' ], parts.scheme) >= 0;
	if (!secure) {
		check(parts.scheme == 'rtmp' || (parts.scheme == 'http' && parts.host === '127.0.0.1'), 'address');
		let sock = socket.connect(parts.host, parts.port, {}, 1000);
		check(sock, 'network');
		io.new(sock.fileno()).fcntl(io.F_SETFD, io.FD_CLOEXEC);
		return channel(sock, handlers, limit);
	}

	let host = parts.host, ip = iptoarr(host);
	let address = (length(ip) == 16 ? '[' + host + ']' : host) + ':' + parts.port;
	let args = [ 's_client', '-quiet', '-no_ign_eof', '-connect', address,
		'-verify_return_error', '-CAfile', ca || CA ];
	if (ip)
		push(args, '-verify_ip', host);
	else
		push(args, '-servername', host, '-verify_hostname', host);
	let job;
	job = run('openssl', args, {
		input: true, limit, output: handlers.data,
		exit: code => handlers.close?.(code ? 'tls' : job.error)
	});
	return { write: job.input.write, end: job.input.end, close: job.stop };
};

export function headers(raw) {
	let lines = split(raw, '\r\n');
	let status = match(shift(lines), /^HTTP\/1\.[01] ([0-9]{3})( |$)/);
	check(status && index(raw, '\0') < 0 && length(lines) <= 128, 'response');
	let fields = {};
	for (let line in lines) {
		let n = index(line, ':'), name = lc(substr(line, 0, n));
		check(n > 0 && match(name, /^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/), 'response');
		if (exists(fields, name))
			check(index([ 'content-length', 'transfer-encoding', 'upgrade', 'sec-websocket-accept' ], name) < 0, 'response');
		fields[name] = trim(substr(line, n + 1));
	}
	return { status: int(status[1], 10), fields };
};

export function response(done, maxBody) {
	maxBody ??= MAX;
	let raw = '', body = '', status, size, chunked = false, finished = false;
	function complete() {
		if (finished)
			return;
		finished = true;
		done(status, body);
	}

	function feed(chunk) {
		if (finished)
			return;
		raw += chunk;
		if (!status) {
			let pos = index(raw, '\r\n\r\n');
			check((pos < 0 ? length(raw) : pos) <= 16384, 'response');
			if (pos < 0)
				return;
			let parsed = headers(substr(raw, 0, pos)), h = parsed.fields;
			raw = substr(raw, pos + 4);
			status = parsed.status;
			if (status < 200 || status >= 300)
				return complete();
			if (exists(h, 'transfer-encoding')) {
				check(lc(h['transfer-encoding']) == 'chunked' && !exists(h, 'content-length'), 'response');
				chunked = true;
			}
			else if (exists(h, 'content-length')) {
				let n = h['content-length'];
				check(match(n, /^[0-9]{1,10}$/) && int(n, 10) <= maxBody, 'response');
				size = int(n, 10);
			}
		}
		if (!chunked) {
			body += raw;
			raw = '';
			check(length(body) <= (size ?? maxBody), 'response');
			if (length(body) === size)
				complete();
			return;
		}
		while (length(raw)) {
			if (size == null) {
				let pos = index(raw, '\r\n');
				check((pos < 0 ? length(raw) : pos) <= 256, 'response');
				if (pos < 0)
					return;
				let n = split(substr(raw, 0, pos), ';')[0];
				check(match(n, /^[0-9a-fA-F]{1,8}$/), 'response');
				size = int(n, 16);
				check(size <= maxBody - length(body), 'response');
				raw = substr(raw, pos + 2);
			}
			if (length(raw) < size + 2)
				return;
			check(substr(raw, size, 2) == '\r\n', 'response');
			if (!size)
				return complete();
			body += substr(raw, 0, size);
			raw = substr(raw, size + 2);
			size = null;
		}
	}
	return { feed, eof: () => {
		check(status && !chunked && size == null, 'response');
		complete();
	} };
};

export function request(location, fields, body, callback, ca, options) {
	let parts = url(location, [ 'https', 'http' ]);
	let raw = (body == null ? 'GET' : 'POST') + ' ' + parts.resource +
		' HTTP/1.1\r\nHost: ' + parts.authority + '\r\nConnection: close\r\n';
	for (let key, value in fields) {
		check(match(key, /^[A-Za-z0-9-]+$/) && type(value) == 'string' &&
		      !match(value, /[\r\n]/) && index(value, '\0') < 0, 'response');
		raw += key + ': ' + value + '\r\n';
	}
	if (body != null)
		raw += 'Content-Length: ' + length(body) + '\r\n';
	raw += '\r\n' + (body || '');
	let sent = false, timer, stream;
	function finish(error, data, status) {
		if (sent)
			return;
		sent = true;
		timer?.cancel();
		stream?.close();
		callback(error, data, status);
	}
	let parser = response((status, content) => {
		if (status < 200 || status >= 300)
			return finish('http:' + status);
		let value = json(content);
		check(type(value) == 'object', 'response');
		finish(null, value, status);
	}, options?.maxBody);
	stream = transport(parts, {
		data: chunk => {
			try { parser.feed(chunk); }
			catch (_) { finish('response'); }
		},
		close: error => {
			options?.closed?.();
			if (sent)
				return;
			if (error)
				return finish('network');
			try { parser.eof(); }
			catch (_) { finish('response'); }
		}
	}, MAX, ca);
	timer = loop.timer(6000, () => finish('network'));
	if (!stream.write(raw))
		finish('network');
	return () => finish('cancelled');
};

// Only the short-lived API worker uses this adapter. Media, chat and local
// control sockets continue on their own event loops while a platform replies.
export function fetch(location, fields, body) {
	let error, data, done = false;
	request(location, fields, body, (err, reply) => {
		error = err;
		data = reply;
		done = true;
		loop.end();
	});
	if (!done)
		loop.run();
	check(done && !error, error || 'network');
	return data;
};
