// SPDX-License-Identifier: Apache-2.0
'use strict';

// Estimate one snapshot following libuci file.c, uci_export_package(),
// without a package header or generated section names.
// No serialized copy, cursor changes, external calls or path arguments.
function bytes(text) {
	assert(type(text) === 'string');
	let size = length(text);
	// Avoid allocating an array proportional to the number of quotes.
	if (index(text, "'") >= 0)
		for (let i = 0; i < length(text); i++)
			if (ord(text, i) === ord("'"))
				size += 3;
	return size;
}

export function projectedSize(view, target) {
	let total = 1, found = 0;
	const ok = view.writer.foreach('firewall', null, (section) => {
		total += 9 + bytes(section['.type']);
		if (!section['.anonymous'])
			total += 3 + bytes(section['.name']);

		const selected = section['.name'] === view.id;
		if (selected) {
			found++;
			// Compensation can restore a longer zero-padded value.
			const prior = bytes(view.previous), next = bytes(target);
			total += 12 + length('log') + (prior > next ? prior : next);
		}
		for (let key in keys(section)) {
			if (index(['.type', '.name', '.anonymous', '.index'], key) >= 0 ||
			    (selected && key === 'log'))
				continue;
			const value = section[key];
			if (type(value) === 'array') {
				for (let item in value)
					total += 10 + bytes(key) + bytes(item);
			} else {
				total += 12 + bytes(key) + bytes(value);
			}
		}
	});
	assert(ok && found === 1);
	return total;
};
