// SPDX-License-Identifier: Apache-2.0
'use strict';

// Keep display labels distinct even when the varying part is in the middle.
function shorten(key, limit) {
	return length(key) <= limit ? key : substr(key, 0, 30) + '...' + substr(key, 33 - limit);
}

function ruleLabels(winners) {
	const labels = map(winners, (key) => shorten(key, 64));
	const windows = map(winners, (key, i) => {
		let difference = null;
		for (let j = 0; j < length(winners); j++) {
			if (i == j || labels[i] !== labels[j])
				continue;
			let pos = 0;
			const other = winners[j];
			while (pos < min(length(key), length(other)) && ord(key, pos) == ord(other, pos))
				pos++;
			difference = min(difference ?? pos, pos);
		}
		return difference === null ? labels[i] : '...' + substr(key, max(0, difference - 26), 54) + '...';
	});
	for (let i = 0; i < length(windows); i++)
		if (index(windows, windows[i]) != i)
			return map(windows, (label, rank) => shorten(label, 60) + sprintf(' [%d]', rank + 1));
	return windows;
}

// Keep only three winners. Resolve ties by C-locale key order.
function top(counts, rules) {
	const winners = [];
	for (let key, count in counts) {
		let i = 0;
		while (i < length(winners) && (counts[winners[i]] > count ||
		       (counts[winners[i]] == count && winners[i] < key)))
			i++;
		if (i < 3) {
			splice(winners, i, 0, key);
			if (length(winners) > 3)
				pop(winners);
		}
	}
	const labels = rules ? ruleLabels(winners) : winners;
	return map(winners, (key, i) => ({ value: labels[i], count: counts[key] }));
}

function talker(message) {
	const field = match(message, /(^|[[:space:]])SRC=([^[:space:]]+)/) ||
	              match(message, /(^|[[:space:]])DST=([^[:space:]]+)/);
	if (!field)
		return '';
	const key = field[2];
	if (length(key) <= 64)
		return key;
	let end = 64;
	while (end && (ord(key, end) & 192) == 128)
		end--;
	return substr(key, 0, end);
}

function increment(counts, key) {
	if (length(key))
		counts[key] = (counts[key] ?? 0) + 1;
}

// Match the AWK budget for backspace, form feed and DEL. Its encoder
// uses six-byte escapes where ucode uses two, two and one byte.
function compactBytes(result) {
	let size = length('{"scope":"top of shown sample","top_talkers":[],"top_drops":[],"top_rules":[]}');
	for (let entries in [result.top_talkers, result.top_drops, result.top_rules]) {
		for (let i = 0; i < length(entries); i++) {
			const entry = entries[i];
			size += (i ? 1 : 0) + length(sprintf('{"value":%J,"count":%d}', entry.value, entry.count));
			size += 4 * (length(entry.value) - length(replace(entry.value, /[\x08\x0c]/g, '')));
			size += 5 * (length(entry.value) - length(replace(entry.value, /\x7f/g, '')));
		}
	}
	return size;
}

export function createSummary() {
	const talkers = {}, drops = {}, rules = {};
	return {
		add: function(message, action, rule) {
			increment(talkers, talker(message));
			if (index(['drop', 'reject', 'deny', 'block'], action) >= 0)
				increment(drops, action);
			increment(rules, rule);
		},
		finish: function() {
			const result = {
				scope: 'top of shown sample',
				top_talkers: top(talkers),
				top_drops: top(drops),
				top_rules: top(rules, true)
			};
			return compactBytes(result) > 1024 ? { scope: result.scope, truncated: true } : result;
		}
	};
};
