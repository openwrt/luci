// SPDX-License-Identifier: Apache-2.0
'use strict';

// Direct toggles keep identity in memory. Reserve 256 bytes within the
// 32 KiB reload intent for JSON framing, action, generation, three masks
// and newline. Count the nested JSON encoding, not the source UCI bytes.
const DIRECT_LIMIT = 32768 - 256;

export function fitsDirect(identity, expected) {
	const size = length(sprintf('%J', identity));
	if (size < 16384)
		return true;
	// Keep the stable fields small even when unrelated options are large.
	// The encoded capture includes field names, separators and the ID.
	return size <= DIRECT_LIMIT && length(sprintf('%J', expected)) < 16384;
};

// Compare the selected zone's original list elements before authorizing
// a handoff. Never normalize or re-serialize the identity sent to the writer.
export function bindingKind(identity, direct, stop) {
	if (type(identity) !== 'string' || !length(identity) || length(sprintf('%J', identity)) > (direct ? DIRECT_LIMIT : 16383))
		return 'invalid';
	let zone;
	try {
		zone = json(identity);
	} catch (e) {
		return 'invalid';
	}
	if (type(zone) !== 'object' || zone['.type'] !== 'zone')
		return 'invalid';
	let ambiguous = false;
	for (let key in ['network', 'device']) {
		const value = zone[key];
		if (value === null || type(value) === 'string')
			continue;
		if (type(value) !== 'array')
			return 'invalid';
		for (let part in value) {
			if (type(part) !== 'string')
				return 'invalid';
			if ((!stop && !length(part)) || match(part, /[\t\r\n]/))
				ambiguous = true;
		}
	}
	return ambiguous ? "ambiguous" : "compatible";
};
