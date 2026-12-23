// UTF-8 character limits, canonical composition and compatibility folding.
// Decode only the 256-codepoint pages needed by the current messages.
import * as fs from 'fs';

const database = sourcepath(0, true) + '/unicode.txt';
let pages, cache = {}, recent = [];

function page(n) {
	let id = n >> 8;
	if (!pages) {
		pages = {};
		let raw = fs.readfile(database);
		if (!raw)
			die('unicode');
		for (let line in split(split(raw, '\n--\n')[1], '\n')) {
			let pos = index(line, ' ');
			if (pos > 0)
				pages[substr(line, 0, pos)] = substr(line, pos + 1);
		}
	}
	if (!cache[id]) {
		if (length(recent) >= 12)
			delete cache[shift(recent)];
		push(recent, id);
		let item = pages[id] ? json(pages[id]) : {};
		item.bits = hexdec(item.printable || '');
		item.alnum = item.letters ? hexdec(item.letters) : item.bits;
		cache[id] = item;
	}
	return cache[id];
}

export function points(s, limit) {
	let out = [];
	if (type(s) != 'string')
		return out;
	for (let i = 0; i < length(s) && (limit == null || length(out) < limit);) {
		let n = ord(s, i++);
		if (n < 128) {
			push(out, n);
			continue;
		}
		let count = n < 194 || n > 244 ? 0 : (n < 224 ? 1 : (n < 240 ? 2 : 3));
		n &= 63 >> count;
		let ok = count > 0;
		for (let k = 0; k < count; k++) {
			let byte = ord(s, i);
			if ((byte & 192) != 128) {
				ok = false;
				break;
			}
			i++;
			n = (n << 6) | (byte & 63);
		}
		if (!ok || (count == 2 && n < 2048) || (count == 3 && n < 65536) ||
		    (n >= 0xd800 && n <= 0xdfff) || n > 0x10ffff)
			n = 0xfffd;
		push(out, n);
	}
	return out;
};

export function cut(value, limit) {
	return join('', map(points(value, limit), n => uchr(n)));
};

function printable(n) {
	if (n < 128)
		return n >= 32 && n < 127;
	return !!(ord(page(n).bits, (n & 255) >> 3) & (1 << (n & 7)));
}

function decompose(n, compat) {
	if (n >= 0xac00 && n <= 0xd7a3) {
		let x = n - 0xac00, tail = x % 28;
		let seq = [ 0x1100 + int(x / 588), 0x1161 + (int(x / 28) % 21) ];
		if (tail)
			push(seq, 0x11a7 + tail);
		return seq;
	}
	let data = page(n);
	return (compat && data.nfkd?.[n]) || data.nfd?.[n] || [ n ];
}

function combine(a, b) {
	if (a >= 0x1100 && a < 0x1113 && b >= 0x1161 && b < 0x1176)
		return 0xac00 + ((a - 0x1100) * 21 + b - 0x1161) * 28;
	if (a >= 0xac00 && a <= 0xd7a3 && !((a - 0xac00) % 28) && b > 0x11a7 && b < 0x11c3)
		return a + b - 0x11a7;
	return page(a).pairs?.[a + ',' + b];
}

function normalize(input, compat) {
	let ordered = [], classes = [];
	for (let point in input) {
		for (let n in decompose(point, compat)) {
			let cls = page(n).class?.[n] || 0;
			let at = length(ordered);
			while (cls && at && classes[at - 1] > cls)
				at--;
			splice(ordered, at, 0, n);
			splice(classes, at, 0, cls);
		}
	}
	let result = [], pos = -1, previous = 0;
	for (let i = 0; i < length(ordered); i++) {
		let n = ordered[i], cls = classes[i];
		let pair = pos >= 0 && (!previous || previous < cls) ? combine(result[pos], n) : null;
		if (pair) {
			result[pos] = pair;
			continue;
		}
		if (!cls)
			pos = length(result);
		push(result, n);
		previous = cls;
	}
	return result;
}

export function folded(value) {
	return join('', map(normalize(points(value), true), n => page(n).fold?.[n] ?? uchr(n)));
};

export function clean(value, limit, mode) {
	let input = points(value, mode == 'panel' ? 1024 : 1200);
	if (mode == 'panel')
		input = normalize(input, false);
	let output = [], space = false;
	for (let point in input) {
		if (mode && (point == 32 || !printable(point))) {
			if (length(output) && (mode != 'panel' || (point >= 9 && point <= 13) ||
			    (point >= 28 && point <= 32) || point == 133 || point == 160 || point == 0x1680 ||
			    (point >= 0x2000 && point <= 0x200a) || point == 0x2028 || point == 0x2029 ||
			    point == 0x202f || point == 0x205f || point == 0x3000))
				space = true;
			continue;
		}
		if (!printable(point))
			continue;
		if (space)
			push(output, ' ');
		space = false;
		if (length(output) < limit)
			push(output, uchr(point));
		if (length(output) >= limit)
			break;
	}
	return join('', output);
};

export function blocked(value, words) {
	if (!length(words))
		return false;
	let normalized = folded(value);
	for (let word in words)
		if (word && index(normalized, word) >= 0)
			return true;
	return false;
};

export function nickname(value, channel) {
	let out = [];
	for (let point in points(value, 8192)) {
		if (point == 95 || point == 45 || (channel && point == 35) ||
		    (ord(page(point).alnum, (point & 255) >> 3) & (1 << (point & 7))))
			push(out, uchr(point));
		else if (channel)
			return '';
		if (!channel && length(out) >= 32)
			break;
	}
	return length(out) <= 128 ? join('', out) : '';
};
