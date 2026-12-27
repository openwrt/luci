'use strict';

// SPDX-License-Identifier: Apache-2.0
// Read one bounded, EOF-delimited request from the rpcd companion.
import { stdin } from 'fs';
import { resolve, REQUEST_BYTES } from './resolve.uc';

function reverse_owner(address) {
	if (index(address, '.') >= 0) {
		let offset = rindex(address, ':') + 1;
		address = substr(address, 0, offset) +
			join('.', map(split(substr(address, offset), '.'), (s) => int(s, 10)));
	}
	let bytes = iptoarr(address);
	if (!bytes)
		return null;
	if (length(bytes) == 16 &&
	    join('.', slice(bytes, 0, 12)) == '0.0.0.0.0.0.0.0.0.0.255.255')
		bytes = slice(bytes, 12);
	let labels = [];
	for (let byte in bytes) {
		if (length(bytes) == 4)
			unshift(labels, byte);
		else
			unshift(labels, sprintf('%x.%x', byte & 15, byte >> 4));
	}
	return join('.', labels) + (length(bytes) == 4 ? '.in-addr.arpa' : '.ip6.arpa');
}

let dns;
try {
	dns = require('resolv');
} catch (e) {
	dns = null;
}

function ptr(address, timeout) {
	let owner = reverse_owner(address);
	if (!owner)
		return null;
	const options = { type: ['PTR'], retries: 1, timeout };
	let result = dns.query(owner, options);
	const records = result?.[owner]?.PTR;
	if (type(records) != 'array')
		return null;
	let name = records[0];
	return type(name) == 'string' ? 'name = ' + name : null;
}

let raw = stdin.read(REQUEST_BYTES + 1);
let request = null;
if (type(raw) == 'string' && length(raw) <= REQUEST_BYTES && index(raw, chr(0)) < 0) {
	try {
		request = json(raw);
	} catch (e) {
		request = null;
	}
}
printf('%J\n', resolve(request, !!dns, false, ptr));
