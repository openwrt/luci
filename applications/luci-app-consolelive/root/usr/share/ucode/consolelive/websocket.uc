// RFC 6455 client over a verified TLS stream. Binary messages only, no
// compression negotiation, redirects, cookies, or server-selected endpoint.
import * as loop from 'uloop';
import { pack, unpack } from 'struct';
import { sha1 } from 'digest';
import { check, equal, randomBytes } from 'consolelive.core';
import { headers, transport } from 'consolelive.http';

export const MAX = 1 << 20;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function frame(op, data) {
	let n = length(data), key = randomBytes(4);
	check(n < 65536 && (op < 8 || n <= 125), 'upstream');
	let head = chr(128 | op) + (n < 126 ? chr(128 | n) : chr(254) + pack('>H', n));
	let bytes = [];
	for (let i = 0; i < n; i++)
		push(bytes, ord(data, i) ^ ord(key, i % 4));
	let chunks = [];
	for (let i = 0; i < n; i += 128)
		push(chunks, chr(...slice(bytes, i, i + 128)));
	return head + key + join('', chunks);
};

export function parser(callbacks) {
	let raw = '', fragment = null;
	return chunk => {
		raw += chunk;
		let pos = 0;
		while (length(raw) - pos >= 2) {
			let first = ord(raw, pos), n = ord(raw, pos + 1), offset = pos + 2;
			let final = first & 128, op = first & 15;
			check(!(first & 112) && !(n & 128), 'upstream');
			if (n == 126) {
				if (length(raw) < offset + 2)
					break;
				n = unpack('>H', raw, offset)[0];
				check(n >= 126, 'upstream');
				offset += 2;
			}
			else if (n == 127) {
				if (length(raw) < offset + 8)
					break;
				let parts = unpack('>II', raw, offset);
				check(!parts[0] && parts[1] >= 65536, 'upstream');
				n = parts[1];
				offset += 8;
			}
			check(n <= MAX && (op < 8 || (final && n <= 125)), 'upstream');
			if (length(raw) < offset + n)
				break;
			let data = substr(raw, offset, n);
			pos = offset + n;
			if (op == 8)
				return callbacks.end();
			if (op == 9) {
				callbacks.ping(data);
				continue;
			}
			if (op == 10)
				continue;
			check(op == (fragment == null ? 2 : 0), 'upstream');
			check(length(fragment) + n <= MAX, 'upstream');
			fragment = (fragment || '') + data;
			if (final) {
				let value = fragment;
				fragment = null;
				callbacks.message(value);
			}
		}
		if (pos)
			raw = substr(raw, pos);
	};
};

export function connect(parts, callbacks, ca) {
	let key = b64enc(randomBytes(16)), hand = '', ready = false, closed = false, sock;
	let timer;
	function close(error) {
		if (closed)
			return;
		closed = true;
		timer.cancel();
		sock?.close();
		callbacks.done(error, ready);
	}
	function send(data, op) {
		if (closed || !ready)
			return false;
		if (!sock.write(frame(op || 2, data))) {
			close('network');
			return false;
		}
		return true;
	}
	let feed = parser({
		ping: data => send(data, 10),
		end: () => close('network'),
		message: value => { if (!closed) callbacks.message(value); }
	});
	function receive(chunk) {
		if (closed)
			return;
		try {
			if (!ready) {
				hand += chunk;
				let i = index(hand, '\r\n\r\n');
				check((i < 0 ? length(hand) : i) <= 16384, 'upstream');
				if (i < 0)
					return;
				let response = headers(substr(hand, 0, i)), h = response.fields;
				check(response.status == 101 && lc(h.upgrade || '') == 'websocket' &&
				      index(split(lc(h.connection || ''), / *, */), 'upgrade') >= 0 &&
				      equal(h['sec-websocket-accept'], b64enc(hexdec(sha1(key + GUID)))) &&
				      !exists(h, 'sec-websocket-extensions') && !exists(h, 'sec-websocket-protocol'), 'permission');
				chunk = substr(hand, i + 4);
				hand = null;
				timer.cancel();
				ready = true;
				callbacks.open();
			}
			feed(chunk);
		}
		catch (e) { close(e.message == 'permission' ? 'permission' : 'upstream'); }
	}
	timer = loop.timer(8000, () => close('timeout'));
	sock = transport(parts, { data: receive, close: () => close('network') }, 65536, ca);
	check(sock.write('GET ' + parts.resource + ' HTTP/1.1\r\nHost: ' + parts.authority +
		'\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
		'\r\nSec-WebSocket-Version: 13\r\n\r\n'), 'network');
	return { send, close };
};
