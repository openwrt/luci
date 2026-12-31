// RTMP 1.0 framing for the panel's single, explicit LAN publish session.
// Each side has its own handshake, command stream, acknowledgements and
// chunk sizes. Never relay source commands, cookies or the inbound stream key.
import { pack, unpack } from 'struct';
import { check, randomBytes, millis } from 'consolelive.core';

const MAX = 4 << 20;

function u24(data, i) {
	return (ord(data, i) << 16) | (ord(data, i + 1) << 8) | ord(data, i + 2);
}

function bytes24(n) {
	return substr(pack('>I', n), 1);
}

function amfString(text) {
	check(length(text) < 65536, 'protocol');
	return pack('>H', length(text)) + text;
}

function encode(value) {
	switch (type(value)) {
	case 'string': return chr(2) + amfString(value);
	case 'int':
	case 'double': return chr(0) + pack('>d', value);
	case 'bool': return chr(1, value ? 1 : 0);
	case 'object':
		let data = chr(3);
		for (let k, v in value)
			data += amfString(k) + encode(v);
		return data + '\0\0\x09';
	default: return chr(5);
	}
}

export function decode(raw) {
	let pos = 0, items = 0;
	check(length(raw) <= 65536, 'protocol');
	function take(n) {
		check(n >= 0 && pos + n <= length(raw), 'protocol');
		let result = substr(raw, pos, n);
		pos += n;
		return result;
	}
	function string() {
		return take(unpack('>H', take(2))[0]);
	}
	function parse(depth) {
		check(depth < 10 && ++items <= 1024, 'protocol');
		let kind = ord(take(1));
		switch (kind) {
		case 0: return unpack('>d', take(8))[0];
		case 1: return !!ord(take(1));
		case 2: return string();
		case 3:
		case 8:
			if (kind == 8)
				take(4);
			let obj = {};
			while (true) {
				let key = string();
				if (!length(key) && ord(raw, pos) == 9) {
					pos++;
					return obj;
				}
				obj[key] = parse(depth + 1);
			}
		case 5:
		case 6:
			return null;
		case 10:
			let list = [], n = unpack('>I', take(4))[0];
			check(n <= 1024, 'protocol');
			for (let i = 0; i < n; i++)
				push(list, parse(depth + 1));
			return list;
		case 11:
			take(10);
			return null;
		case 12:
			return take(unpack('>I', take(4))[0]);
		}
		die('protocol');
	}
	let list = [];
	while (pos < length(raw))
		push(list, parse(0));
	return list;
};

export function chunks(write, message) {
	let raw = '', records = {}, incoming = 128, outgoing = 128, total = 0, last = 0;
	let window = 2500000, buffered = 0;

	function send(type, id, time, data) {
		let csid = type <= 6 ? 2 : (type == 8 ? 4 : (type == 9 ? 6 : 3));
		let size = length(data), ts = time & 0xffffffff;
		let extended = ts >= 0xffffff ? pack('>I', ts) : '';
		check(size <= MAX, 'protocol');
		let first = chr(csid) + bytes24(min(ts, 0xffffff)) + bytes24(size) + chr(type) + pack('<I', id) + extended;
		let next = chr(csid | 192) + extended;
		if (size <= outgoing)
			check(write(first + data), 'disconnect');
		else {
			for (let pos = 0; pos < size; pos += outgoing)
				check(write((pos ? next : first) + substr(data, pos, outgoing)), 'disconnect');
		}
	}

	function control(type, body) {
		send(type, 0, 0, body);
	}

	function setup() {
		control(1, pack('>I', 8192));
		outgoing = 8192;
	}

	function command(id, values) {
		send(20, id, 0, join('', map(values, encode)));
	}

	function deliver(rec) {
		let value = join('', rec.data);
		rec.data = [];
		buffered -= rec.received;
		rec.received = 0;
		switch (rec.type) {
		case 1:
			check(length(value) == 4, 'protocol');
			incoming = unpack('>I', value)[0];
			check(incoming >= 1 && incoming <= MAX, 'protocol');
			break;
		case 2:
			check(length(value) == 4, 'protocol');
			let id = unpack('>I', value)[0];
			buffered -= records[id]?.received || 0;
			delete records[id];
			break;
		case 4:
			if (length(value) == 6 && unpack('>H', value)[0] == 6)
				control(4, pack('>H', 7) + substr(value, 2));
			break;
		case 5:
			check(length(value) == 4, 'protocol');
			window = max(1024, unpack('>I', value)[0]);
			break;
		case 17:
		case 20:
			message(rec, decode(rec.type == 17 ? substr(value, 1) : value));
			break;
		case 8:
		case 9:
		case 18:
			message(rec, value);
			break;
		}
	}

	function feed(chunk) {
		raw += chunk;
		total += length(chunk);
		let pos = 0;
		while (pos < length(raw)) {
			let i = pos, byte = ord(raw, i++), fmt = byte >> 6, id = byte & 63;
			if (id < 2) {
				if (length(raw) - i < id + 1)
					break;
				id = 64 + ord(raw, i++) + (id ? 256 * ord(raw, i++) : 0);
			}
			let len = [ 11, 7, 3, 0 ][fmt];
			if (length(raw) - i < len)
				break;
			let old = records[id];
			check(old || (fmt == 0 && length(keys(records)) < 32), 'protocol');
			let stamp = fmt < 3 ? u24(raw, i) : null;
			let extended = fmt == 3 ? old.extended : stamp == 0xffffff;
			if (extended) {
				if (length(raw) - i < len + 4)
					break;
				stamp = unpack('>I', raw, i + len)[0];
			}
			let size = fmt < 2 ? u24(raw, i + 3) : old.size;
			let used = old?.received || 0;
			check(size <= MAX && (!used || fmt == 3), 'protocol');
			let n = min(incoming, size - used);
			let offset = i + len + (extended ? 4 : 0);
			if (length(raw) < offset + n)
				break;
			let rec = old;
			if (!used) {
				let delta = fmt == 3 ? old.delta : stamp;
				rec = { id: fmt ? old.id : unpack('<I', raw, i + 7)[0],
					type: fmt < 2 ? ord(raw, i + 6) : old.type, size, extended, delta,
					time: fmt ? (old.time + delta) & 0xffffffff : stamp,
					received: 0, data: [] };
				records[id] = rec;
			}
			rec.received += n;
			buffered += n;
			check(buffered <= (8 << 20) && length(rec.data) < 65536, 'protocol');
			push(rec.data, substr(raw, offset, n));
			pos = offset + n;
			if (rec.received == size)
				deliver(rec);
		}
		if (pos)
			raw = substr(raw, pos);
		if (total - last >= window) {
			control(3, pack('>I', total & 0xffffffff));
			last = total;
		}
	}
	return { send, control, setup, command, feed };
};

function hello() {
	return pack('>II', millis() & 0xffffffff, 0) + randomBytes(1528);
}

// The LAN peer may publish one media stream, never play or control a target.
export function receiver(write, media, closed) {
	let phase = 0, raw = '', stream, state = 'connect';
	function message(rec, value) {
		if (rec.type == 8 || rec.type == 9 || rec.type == 18) {
			check(state == 'live' && rec.id == 1, 'protocol');
			if (rec.type != 18)
				media(rec.type, rec.time, value);
			return;
		}
		let op = value[0], id = value[1];
		if (op == 'connect') {
			check(state == 'connect', 'protocol');
			state = 'stream';
			stream.control(5, pack('>I', 2500000));
			stream.control(6, pack('>IB', 2500000, 2));
			stream.setup();
			stream.command(0, [ '_result', id, { fmsVer: 'FMS/3,5,7,7009', capabilities: 31 },
				{ level: 'status', code: 'NetConnection.Connect.Success', description: 'Connected', objectEncoding: 0 } ]);
		}
		else if (op == 'releaseStream' || op == 'FCPublish')
			stream.command(0, [ '_result', id, null, null ]);
		else if (op == 'createStream') {
			check(state == 'stream', 'protocol');
			state = 'publish';
			stream.command(0, [ '_result', id, null, 1 ]);
		}
		else if (op == 'publish') {
			check(state == 'publish' && rec.id == 1, 'protocol');
			state = 'live';
			stream.control(4, pack('>HI', 0, 1));
			stream.command(1, [ 'onStatus', 0, null,
				{ level: 'status', code: 'NetStream.Publish.Start', description: 'Publishing' } ]);
		}
		else if (index([ 'FCUnpublish', 'deleteStream', 'closeStream' ], op) >= 0)
			closed();
		else if (op == 'play')
			die('protocol');
	}
	stream = chunks(write, message);
	return chunk => {
		if (phase == 2)
			return stream.feed(chunk);
		raw += chunk;
		if (phase == 0 && length(raw) >= 1537) {
			check(ord(raw) == 3, 'protocol');
			check(write(chr(3) + hello() + substr(raw, 1, 1536)), 'disconnect');
			raw = substr(raw, 1537);
			phase = 1;
		}
		if (phase == 1 && length(raw) >= 1536) {
			phase = 2;
			stream.feed(substr(raw, 1536));
			raw = '';
		}
	};
};

// Parse the application and playpath the same way as the existing FFmpeg
// relay, retaining the query in the publish name and the remote tcUrl.
export function paths(parts) {
	let value = ltrim(parts.path, '/'), segments = split(value, '/');
	let app = shift(segments);
	if (app != 'ondemand' && length(segments) > 1 && index(segments[0], ':') < 0)
		app += '/' + shift(segments);
	let name = join('/', segments) + (parts.query ? '?' + parts.query : '');
	return { app, name, tcUrl: parts.scheme + '://' + parts.authority + '/' + app };
};

export function publisher(parts, write, ready) {
	let location = paths(parts), raw = '', phase = 0, stream, stage = 'connect', id;
	function message(rec, value) {
		if (rec.type != 20 && rec.type != 17)
			return;
		let op = value[0], tx = value[1], info = value[3];
		check(op != '_error' && info?.level != 'error', 'rejected');
		if (op == '_result' && tx == 1 && stage == 'connect') {
			stage = 'stream';
			stream.setup();
			stream.command(0, [ 'releaseStream', 2, null, location.name ]);
			stream.command(0, [ 'FCPublish', 3, null, location.name ]);
			stream.command(0, [ 'createStream', 4, null ]);
		}
		else if (op == '_result' && tx == 4 && stage == 'stream') {
			id = int(info);
			check(id > 0 && id <= 0xffffffff, 'protocol');
			stage = 'publish';
			stream.command(id, [ 'publish', 0, null, location.name, 'live' ]);
		}
		else if (op == 'onStatus' && info?.code == 'NetStream.Publish.Start' && stage == 'publish') {
			stage = 'live';
			ready();
		}
	}
	stream = chunks(write, message);
	function feed(chunk) {
		if (phase == 2)
			return stream.feed(chunk);
		raw += chunk;
		if (phase == 0 && length(raw) >= 1537) {
			check(ord(raw) == 3, 'protocol');
			check(write(substr(raw, 1, 1536)), 'disconnect');
			raw = substr(raw, 1537);
			phase = 1;
		}
		if (phase == 1 && length(raw) >= 1536) {
			phase = 2;
			stream.command(0, [ 'connect', 1, { app: location.app, type: 'nonprivate', tcUrl: location.tcUrl,
				flashVer: 'FMLE/3.0 (compatible; ConsoleLive)', objectEncoding: 0 } ]);
			stream.feed(substr(raw, 1536));
			raw = '';
		}
	}
	return { feed, start: () => check(write(chr(3) + hello()), 'disconnect'),
		send: (type, time, data) => stream.send(type, id, time, data),
		end: () => {
			if (stage == 'live') {
				stream.command(0, [ 'FCUnpublish', 5, null, location.name ]);
				stream.command(0, [ 'deleteStream', 6, null, id ]);
			}
		}
	};
};
