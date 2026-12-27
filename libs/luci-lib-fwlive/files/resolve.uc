'use strict';

// SPDX-License-Identifier: Apache-2.0

export const REQUEST_BYTES = 16384;
const REPLY_BYTES = 16384;
const MAX_TOKENS = 128;
const TOKEN_BYTES = 128;
const MAX_LOOKUPS = 32;
const MAX_NAME_BYTES = 253;
const MAX_LOOKUP_OUTPUT_BYTES = 64 * 1024;
const LOOKUP_BUDGET_CS = 500;

function is_ipv4(address) {
	if (!match(address, /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/))
		return false;

	for (let octet in split(address, '.')) {
		let digits = replace(octet, /^0+/, '');
		if (length(digits) > 3 || int(digits || '0', 10) > 255)
			return false;
	}

	return true;
}

function is_address(address) {
	// The regex API uses NUL-terminated C strings.
	if (type(address) != 'string' || !length(address) ||
	    index(address, '\x00') >= 0 || match(address, /[^0-9a-fA-F:.]/))
		return false;

	if (index(address, ':') < 0)
		return is_ipv4(address);

	if (index(address, ':::') >= 0)
		return false;

	let parts = split(address, '::');
	if (length(parts) > 2)
		return false;

	let compressed = length(parts) == 2;
	let head = compressed ? parts[0] : '';
	let tail = parts[length(parts) - 1];
	let count = 0;

	if (index(tail, '.') >= 0) {
		let last_colon = rindex(tail, ':');
		if (!is_ipv4(substr(tail, last_colon + 1)))
			return false;

		tail = last_colon >= 0 ? substr(tail, 0, last_colon) : '';
		count = 2;
	}

	for (let side in [head, tail]) {
		if (!length(side))
			continue;

		for (let group in split(side, ':')) {
			if (!match(group, /^[0-9a-fA-F]{1,4}$/))
				return false;
			count++;
		}
	}

	return compressed ? count < 8 : count == 8;
}

function parse_name(output) {
	if (type(output) != 'string' || length(output) > MAX_LOOKUP_OUTPUT_BYTES || index(output, chr(0)) >= 0)
		return '';

	let in_answer = false;
	for (let line in split(output, '\n')) {
		let low = lc(line);
		let marker = match(low, /^name[ \t]*=[ \t]*|[^a-z0-9_]name[ \t]*=[ \t]*/);
		if (marker) {
			let start = index(low, marker[0]);
			let lead = rtrim(substr(low, 0, start), ' \t');
			if (!match(lead, /(^|[^a-z0-9_])(domain|canonical)$/)) {
				let name = replace(substr(line, start + length(marker[0])), /[ \t].*$/, '');
				name = replace(name, /\.$/, '');
				if (length(name))
					return name;
			}
		}

		let text = trim(line, ' \t');
		if (!length(text))
			in_answer = true;
		else if (in_answer) {
			let fields = match(text, /^Address[ \t]+[0-9]+:[ \t]+[^ \t]+[ \t]+([^ \t]+)/);
			if (fields) {
				let name = replace(fields[1], /\.$/, '');
				if (length(name))
					return name;
			}
		}
	}

	return '';
}

function centiseconds() {
	let now = clock(true);
	return now ? now[0] * 100 + int(now[1] / 10000000) : 0;
}

// The transport owns resolver availability, adaptive state and subprocess
// management. lookup(address) returns stdout on success or null on failure.
export function resolve(request, resolver_available, is_hot, lookup, now) {
	let reply = { names: {} };
	if (!resolver_available)
		return { ...reply, error: 'no_resolver' };

	if (is_hot)
		return { ...reply, disabled: 'load' };

	now ??= centiseconds;
	let start = now();
	if (type(request) != 'object')
		return { ...reply, error: 'invalid_input' };

	if (type(request.addresses) != 'array')
		return reply;

	// The shell starts its clock before validating the whole request.
	if (length(request.addresses) > MAX_TOKENS)
		return { ...reply, error: 'invalid_input' };
	for (let token in request.addresses)
		if (type(token) == 'string' && length(token) > TOKEN_BYTES)
			return { ...reply, error: 'invalid_input' };

	let addresses = filter(request.addresses, is_address);
	let lookups = 0;
	for (let address in addresses) {
		if (exists(reply.names, address))
			continue;

		let remaining = LOOKUP_BUDGET_CS - (now() - start);
		if (lookups >= MAX_LOOKUPS || remaining <= 0)
			return { ...reply, truncated: true };

		lookups++;
		let name = parse_name(lookup(address, min(1000, remaining * 10)));
		reply.names[address] = length(name) <= MAX_NAME_BYTES ? name : '';
		// Reserve the flag and newline even if the next key will not fit.
		if (length(sprintf('%J\n', { ...reply, truncated: true })) > REPLY_BYTES) {
			delete reply.names[address];
			return { ...reply, truncated: true };
		}
	}

	return reply;
};
