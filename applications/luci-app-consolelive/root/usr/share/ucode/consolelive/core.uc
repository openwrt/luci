// Shared validation and private state. Only stable error categories go on the wire.
import * as fs from 'fs';
import * as io from 'io';
import * as digest from 'digest';
import { cursor } from 'uci';

export function check(ok, reason) {
	if (!ok)
		die(reason || 'invalid');
};

export function millis() {
	let t = clock(true);
	return 1000 * t[0] + int(t[1] / 1000000);
};

export function randomBytes(n) {
	let fd = io.open('/dev/urandom', io.O_RDONLY | io.O_CLOEXEC);
	let bytes = fd?.read(n);
	fd?.close();
	check(length(bytes) == n, 'unavailable');
	return bytes;
};

export function token(n) {
	return replace(replace(rtrim(b64enc(randomBytes(n)), '='), /\+/g, '-'), /\//g, '_');
};

export function equal(a, b) {
	if (type(a) != 'string' || type(b) != 'string' || length(a) != length(b))
		return false;
	let diff = 0;
	for (let i = 0; i < length(a); i++)
		diff |= ord(a, i) ^ ord(b, i);
	return diff == 0;
};

// POSIX regex repetition counts on OpenWrt stop at 255.
export function chatKey(value) {
	return type(value) == 'string' && length(value) >= 32 && length(value) <= 256 &&
		index(value, chr(0)) < 0 && !match(value, /[^A-Za-z0-9._~-]/);
};

// RFC 2104 using the platform digest implementation.
export function hmac(key, message) {
	if (length(key) > 64)
		key = hexdec(digest.sha256(key));
	let inner = '', outer = '';
	for (let i = 0; i < 64; i++) {
		let k = ord(key, i) || 0;
		inner += chr(k ^ 0x36);
		outer += chr(k ^ 0x5c);
	}
	return digest.sha256(outer + hexdec(digest.sha256(inner + message)));
};

export function config(name) {
	let data = cursor().get_all(name || 'consolelive');
	check(type(data?.main) == 'object', 'uci');
	return data;
};

export function enabled(value) {
	return index([ '1', 'on', 'true', 'yes', 'enabled' ], value) >= 0;
};

export function compact(value) {
	switch (type(value)) {
	case 'array':
		return '[' + join(',', map(value, compact)) + ']';
	case 'object':
		return '{' + join(',', map(keys(value), k => sprintf('%J:', k) + compact(value[k]))) + '}';
	default:
		return sprintf('%J', value);
	}
};

export function readObject(path, limit) {
	let raw = fs.readfile(path, (limit || 65536) + 1);
	if (raw && length(raw) <= (limit || 65536)) {
		try {
			let obj = json(raw);
			if (type(obj) == 'object')
				return obj;
		}
		catch (_) {}
	}
	return {};
};

// Create in the destination directory, never follow a pre-existing name.
export function atomic(path, value) {
	let tmp = path + '.' + hexenc(randomBytes(5));
	let fd = io.open(tmp, io.O_WRONLY | io.O_EXCL | io.O_CREAT | io.O_CLOEXEC, 0600);
	if (!fd)
		return false;
	let n = fd.write(value);
	let ok = fd.close() && n == length(value) && fs.rename(tmp, path);
	if (!ok)
		fs.unlink(tmp);
	return !!ok;
};

export function plain(value, limit, error) {
	check(type(value) == 'string' && length(value) && length(value) <= (limit || 2048) &&
	      !match(value, /[^!-~]/) && index(value, chr(0)) == -1, error || 'response');
	return value;
};

export function number(value, error) {
	check(type(value) == 'string' && match(value, /^[1-9][0-9]{0,19}$/) &&
	      index(value, chr(0)) < 0, error);
	return value;
};

export function url(value, schemes, error) {
	error ||= 'address';
	check(type(value) == 'string' && length(value) <= 4096 &&
	      !match(value, /[[:space:][:cntrl:]#\\]/) && index(value, chr(0)) < 0, error);
	let parts = match(value, /^([a-z]+):\/\/(\[[a-fA-F0-9:.]+\]|[A-Za-z0-9_.-]+)(:([0-9]+))?(\/[^?]*)?(\?.*)?$/);
	check(parts && index(schemes, parts[1]) >= 0, error);
	let scheme = parts[1], host = lc(parts[2]), port = int(parts[4], 10);
	if (substr(host, 0, 1) == '[') {
		host = substr(host, 1, -1);
		check(length(iptoarr(host)) == 16, error);
	}
	else
		check(match(host, /^[a-z0-9_][a-z0-9_.-]*$/) && length(host) <= 253, error);
	if (!parts[3])
		port = scheme == 'http' ? 80 : (scheme == 'rtmp' ? 1935 : 443);
	check(port >= 1 && port <= 65535, error);
	return { scheme, host, port, authority: parts[2] + (parts[3] || ''),
		path: parts[5] || '', query: substr(parts[6] || '', 1),
		resource: (parts[5] || '/') + (parts[6] || '') };
};

export function destination(address, key) {
	if (key) {
		check(type(key) == 'string' && type(address) == 'string' && index(address, '?') < 0, 'address');
		address = rtrim(address, '/') + '/' + ltrim(key, '/');
	}
	check(trim(url(address, [ 'rtmp', 'rtmps' ]).path, '/'), 'address');
	return address;
};

export function encode(value) {
	value = '' + value;
	let out = '';
	for (let i = 0; i < length(value); i++) {
		let ch = substr(value, i, 1);
		out += match(ch, /^[A-Za-z0-9._~-]$/) ? ch : (ch == ' ' ? '+' : sprintf('%%%02X', ord(ch)));
	}
	return out;
};

export function form(fields) {
	return join('&', map(keys(fields), k => encode(k) + '=' + encode(fields[k])));
};

function decode(value) {
	check(!match(value, /%([^a-fA-F0-9]|$|[a-fA-F0-9]([^a-fA-F0-9]|$))/), 'callback');
	return replace(replace(value, /\+/g, ' '), /%([a-fA-F0-9]{2})/g, (s, h) => hexdec(h));
}

export function parameters(raw) {
	let pairs = split(raw, '&'), params = {};
	check(length(pairs) <= 8, 'callback');
	for (let pair in pairs) {
		let pos = index(pair, '='), key = decode(pos < 0 ? pair : substr(pair, 0, pos));
		check(key && !exists(params, key), 'callback');
		params[key] = pos < 0 ? '' : decode(substr(pair, pos + 1));
	}
	return params;
};

export function uuid() {
	let id = trim(fs.readfile('/proc/sys/kernel/random/uuid') || '');
	check(match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/), 'unavailable');
	return id;
};

export function problem(e, fallback) {
	let message = type(e) == 'string' ? e : e?.message;
	return type(message) == 'string' && match(message, /^[a-z_]{1,32}(:-?[0-9]{1,10})?$/)
		? message : (fallback || 'internal');
};

export function kind(error) {
	return split(error || '', ':')[0];
};

export function errorCode(error) {
	let parts = split(error || '', ':');
	if (length(parts) != 2)
		return null;
	let code = int(parts[1], 10);
	return code > -2147483648 && code < 2147483648 ? code : null;
};

export function profile(name) {
	return type(name) == 'string' && index(name, '\0') < 0 && !!match(name, /^[A-Za-z0-9_]{1,48}$/);
};
