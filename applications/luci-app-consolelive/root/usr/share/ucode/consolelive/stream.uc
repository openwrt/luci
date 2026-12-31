// Nonblocking streams for uloop. Queue limits are per receiver. No slow
// viewer, worker or local control request may stop the other streams.
import * as loop from 'uloop';
import * as socket from 'socket';
import * as fs from 'fs';
import { check, compact } from 'consolelive.core';

const READ = loop.ULOOP_READ, WRITE = loop.ULOOP_WRITE;
const FLAGS = socket.MSG_NOSIGNAL | socket.MSG_DONTWAIT;

export function channel(sock, callbacks, limit) {
	let queue = [], handle, flags = 0, ending = false, timer;
	let stream = { socket: sock, pending: 0, closed: false, callbacks: callbacks || {} };

	function close(reason) {
		if (stream.closed)
			return;
		stream.closed = true;
		timer?.cancel();
		handle?.delete();
		sock.close();
		queue = [];
		stream.pending = 0;
		stream.callbacks.close?.(reason);
	}

	function watch(mask) {
		if (flags == mask || stream.closed)
			return;
		handle?.delete();
		flags = mask;
		handle = loop.handle(sock, stream.ready, flags);
		if (!handle)
			close('io');
	}

	function send(data) {
		let n = sock.send(data, FLAGS);
		if (n == null) {
			// Linux EAGAIN and EINTR. Retry when the fd becomes writable.
			if (index([ 11, 4 ], sock.error(true)) >= 0)
				return 0;
			close('disconnect');
			return 0;
		}
		return n;
	}

	function write(data) {
		if (ending || stream.closed || type(data) != 'string')
			return false;
		if (!length(data))
			return true;
		let sent = stream.pending ? 0 : send(data);
		if (sent == length(data))
			return true;
		if (stream.closed)
			return false;
		stream.pending += length(data) - sent;
		if (stream.pending > (limit || 65536)) {
			close('slow');
			return false;
		}
		push(queue, sent ? substr(data, sent) : data);
		watch(READ | WRITE);
		return !stream.closed;
	}

	function finish(data) {
		if (data)
			write(data);
		ending = true;
		if (!stream.pending)
			close();
	}

	function drain() {
		for (let i = 0; !stream.closed && length(queue) && i < 32; i++) {
			let data = queue[0], n = send(data);
			if (!n)
				return;
			stream.pending -= n;
			if (n < length(data)) {
				queue[0] = substr(data, n);
				return;
			}
			shift(queue);
		}
		if (!stream.pending && !stream.closed) {
			watch(READ);
			if (ending)
				close();
			else
				stream.callbacks.drain?.();
		}
	}

	stream.ready = (events, eof, error) => {
		if (stream.closed)
			return;
		if (events & READ || eof || error) {
			// Drain buffered bytes before treating EPOLLHUP as EOF.
			for (let i = 0; !stream.closed && i < 8; i++) {
				let data = sock.recv(65536, socket.MSG_DONTWAIT);
				if (data == null && index([ 11, 4 ], sock.error(true)) >= 0 && !error && !eof)
					break;
				if (!length(data))
					return close(data == null ? 'disconnect' : null);
				try { stream.callbacks.data?.(data); }
				catch (_) { return close('invalid'); }
			}
		}
		if (!stream.closed && (events & WRITE))
			drain();
	};
	stream.timeout = ms => {
		timer?.cancel();
		timer = ms && !stream.closed ? loop.timer(ms, () => close('timeout')) : null;
	};
	stream.write = write;
	stream.close = close;
	stream.end = finish;
	watch(READ);
	return stream;
};

export function listen(host, port, accept, options) {
	let local = !port;
	let server = socket.create(local ? socket.AF_UNIX : socket.AF_INET,
		socket.SOCK_STREAM | socket.SOCK_CLOEXEC | socket.SOCK_NONBLOCK);
	check(server, 'listen');
	if (local)
		fs.unlink(host);
	else
		server.setopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1);
	let address = local ? host : { address: host, port };
	if ((options?.device && !server.setopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, options.device)) ||
	    !server.bind(address) || (local && !fs.chmod(host, 0600)) || !server.listen(16)) {
		server.close();
		die('listen');
	}
	let clients = [], handle = loop.handle(server, () => {
		let addr = {};
		let sock = server.accept(addr, socket.SOCK_CLOEXEC | socket.SOCK_NONBLOCK);
		if (!sock)
			return;
		if (length(clients) >= (options?.max || 32)) {
			sock.close();
			return;
		}
		let handlers = {}, peer = channel(sock, handlers, options?.limit);
		push(clients, peer);
		peer.timeout(options?.timeout || 5000);
		handlers.close = reason => {
			let i = index(clients, peer);
			if (i >= 0)
				splice(clients, i, 1);
			peer.onclose?.(reason);
		};
		try { accept(peer, addr.address); }
		catch (_) { peer.close('invalid'); }
	}, READ);
	return { clients, close: () => {
		if (!handle)
			return;
		handle.delete();
		handle = null;
		server.close();
		for (let peer in slice(clients))
			peer.close();
		if (local)
			fs.unlink(host);
	} };
};

export function serveJSON(path, handler, limit) {
	return listen(path, null, peer => {
		let raw = '', done = false;
		peer.callbacks.data = chunk => {
			if (done || length(raw) + length(chunk) > (limit || 32768))
				return peer.close();
			raw += chunk;
			if (index(raw, '\n') < 0)
				return;
			done = true;
			try {
				check(index(raw, '\n') == length(raw) - 1);
				let data = json(raw);
				check(type(data) == 'object');
				handler(data, reply => peer.end(compact(reply) + '\n'));
			}
			catch (_) {
				peer.end('{"ok":false,"error":"invalid"}\n');
			}
		};
	}, { timeout: 2000 });
};

export function lines(handler, limit) {
	let rest = '';
	return data => {
		let list = split(rest + data, '\n');
		rest = pop(list);
		check(length(rest) <= limit);
		for (let line in list) {
			check(length(line) <= limit);
			handler(rtrim(line, '\r'));
		}
	};
};
