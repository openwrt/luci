#!/usr/bin/ucode
// SPDX-License-Identifier: Apache-2.0
// Bounded firewall rule reader for Firewall Live View.
'use strict';

import { popen } from 'fs';

const MAX_KEYS = 512;
const MAX_RECORDS = 512;
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_LINE_BYTES = 128 * 1024;
const MAX_REPLY_BYTES = 65536;
const ENVELOPE = '{"backend":"unknown","rules":{},"targets":{},"target_folds":{},"truncated":false,"error":"mktemp_failed"}';
const FW4_TAG = '!fw4: ';
const IDENTIFIER = /^[A-Za-z0-9_-]+$/;

// Bound input memory before looking for a newline. Keep reading to EOF
// after hitting the record cap so a partial command failure cannot be
// mistaken for a successful dump.
function readLines(command, accept) {
	const stream = popen(command, 'r');
	if (!stream)
		return 'failed';

	let bytes = 0;
	let tail = '';
	for (let chunk = stream.read(4096); length(chunk); chunk = stream.read(4096)) {
		bytes += length(chunk);
		if (bytes > MAX_INPUT_BYTES) {
			stream.close();
			return 'too_large';
		}
		const lines = split(tail + chunk, '\n');
		tail = pop(lines);
		if (length(tail) > MAX_LINE_BYTES) {
			stream.close();
			return 'too_large';
		}
		for (let line in lines) {
			if (length(line) > MAX_LINE_BYTES) {
				stream.close();
				return 'too_large';
			}
			accept(line);
		}
	}
	if (length(tail))
		accept(tail);
	return stream.close() == 0 ? 'ok' : 'failed';
}

function foldName(name) {
	return replace(lc(name), /[ _]/g, '-');
}

function stripQuotes(value) {
	if (substr(value, 0, 1) == "'" && substr(value, -1) == "'")
		return substr(value, 1, length(value) - 2);
	return value;
}

function readUciRules() {
	const records = [];
	let section = null;
	let truncated = false;

	function finishSection() {
		if (!section?.rule || !length(section.name))
			return;
		if (length(records) == MAX_RECORDS) {
			truncated = true;
			return;
		}
		push(records, section);
	}

	const status = readLines('exec uci -q show firewall 2>/dev/null', (line) => {
		if (truncated)
			return;
		const equal = index(line, '=');
		if (equal < 0)
			return;
		const key = match(substr(line, 0, equal),
			/^firewall\.(@rule\[[0-9]+\]|[A-Za-z0-9_-]+)(\.(name|target))?$/);
		if (!key)
			return;
		const id = key[1];
		if (section?.id != id) {
			finishSection();
			section = { id, rule: substr(id, 0, 1) == '@', name: '', target: '' };
		}
		const value = substr(line, equal + 1);
		if (key[3])
			section[key[3]] = stripQuotes(value);
		else
			section.rule = substr(id, 0, 1) == '@' || value == 'rule';
	});
	finishSection();
	if (status != 'ok')
		return { records: [], truncated: false, inputTooLarge: status == 'too_large' };
	return { records, truncated, inputTooLarge: false };
}

function lastQuoted(line, start) {
	// The target ucode's rindex() can skip a match at byte zero.
	const last = rindex(line, start);
	const offset = last < 0 && substr(line, 0, length(start)) == start ? 0 : last;
	if (offset < 0)
		return '';
	const begin = offset + length(start);
	for (let end = begin; end < length(line); end++) {
		switch (substr(line, end, 1)) {
		case '\\':
			end++;
			break;
		case '"':
			return substr(line, begin, end - begin);
		}
	}
	return '';
}

function readNftRules() {
	const labeled = [];
	const unlabeled = [];
	const status = readLines('exec nft list ruleset 2>/dev/null', (line) => {
		if (length(labeled) > MAX_RECORDS && length(unlabeled) > MAX_RECORDS)
			return;
		let prefix = lastQuoted(line, 'log prefix "');
		const comment = lastQuoted(line, 'comment "');
		const candidate = substr(comment, 0, length(FW4_TAG)) == FW4_TAG
			? substr(comment, length(FW4_TAG)) : '';
		const label = match(candidate, IDENTIFIER) ? candidate : '';
		if (!length(prefix) && !length(label))
			return;
		const entries = label ? labeled : unlabeled;
		// One extra record is enough to detect truncation for each priority.
		if (length(entries) > MAX_RECORDS)
			return;
		prefix = replace(length(prefix) ? prefix : label, /[[:space:]:]+$/, '');
		push(entries, { prefix, label: label || replace(prefix, /-/g, ' ') });
	});
	return { status, labeled, unlabeled };
}

// Strings are encoded by ucode. Also count the extra space used by the
// shell's \uNNNN form for these controls so the legacy cap stays conservative.
function encodedSize(value) {
	const encoded = sprintf('%J', value);
	if (type(value) != 'string')
		return length(encoded);
	const legacy = replace(value, /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '......');
	const escaped = replace(legacy, /["\\\t\r\n]/g, '..');
	return max(length(encoded), length(escaped) + 2);
}

// The default object formatter adds spaces. Emit compact delimiters so the
// size checked while adding entries is also a bound on the emitted reply.
function compactJson(object) {
	const fields = [];
	for (let key in object) {
		const value = object[key];
		push(fields, sprintf('%J:', key)
			+ (type(value) == 'object' ? compactJson(value) : sprintf('%J', value)));
	}
	return '{' + join(',', fields) + '}';
}

function buildRules() {
	const uci = readUciRules();
	const nft = readNftRules();
	const reply = { backend: 'unknown', rules: {}, targets: {}, target_folds: {}, truncated: false };
	const envelope = nft.status == 'too_large'
		? replace(ENVELOPE, 'mktemp_failed', 'ruleset_too_large') : ENVELOPE;
	let bytesLeft = MAX_REPLY_BYTES - length(envelope);
	let keysLeft = MAX_KEYS;

	function insert(object, key, value) {
		if (exists(object, key))
			return true;
		const size = encodedSize(key) + 1 + encodedSize(value) + (length(object) ? 1 : 0);
		if (bytesLeft < size)
			return false;
		object[key] = value;
		bytesLeft -= size;
		return true;
	}

	function label(key, value) {
		if (!length(key) || !length(value) || exists(reply.rules, key))
			return;
		if (!keysLeft || !insert(reply.rules, key, value)) {
			reply.truncated = true;
			return;
		}
		keysLeft--;
	}

	const named = filter(uci.records, (rule) => match(rule.name, IDENTIFIER) != null);
	for (let rule in named) {
		if (reply.truncated)
			break;
		label(rule.name, rule.name);
	}
	for (let rule in named) {
		if (reply.truncated)
			break;
		label(foldName(rule.name), rule.name);
	}
	reply.truncated ||= uci.truncated;

	if (nft.status == 'ok') {
		reply.backend = 'nft';
		let remaining = MAX_RECORDS;
		for (let record in [...nft.labeled, ...nft.unlabeled]) {
			if (reply.truncated)
				break;
			if (!remaining--) {
				reply.truncated = true;
				break;
			}
			label(record.prefix, record.label);
			if (!reply.truncated)
				label(foldName(record.prefix), record.label);
		}
	} else {
		reply.error = nft.status == 'too_large' ? 'ruleset_too_large' : 'no_backend';
	}

	// An over-limit UCI dump supplied no labels. Report its loss after allowing
	// the independent nft source to use the label budget.
	reply.truncated ||= uci.inputTooLarge;
	if (uci.truncated || uci.inputTooLarge)
		return reply;

	const exact = {};
	const folded = {};
	for (let rule in named) {
		const target = match(rule.target, IDENTIFIER) ? rule.target : null;
		if (!exists(exact, rule.name))
			exact[rule.name] = target;
		else if (exact[rule.name] != target)
			exact[rule.name] = null;
	}
	for (let name in exact) {
		const alias = foldName(name);
		if (!exists(folded, alias))
			folded[alias] = exact[name];
		else if (folded[alias] != exact[name])
			folded[alias] = null;
	}
	for (let name in exact) {
		const target = exact[name];
		const alias = foldName(name);
		if (!target || reply.rules[name] != name)
			continue;
		if (!insert(reply.targets, name, target))
			break;
		if (folded[alias] == target) {
			if (alias != name && reply.rules[alias] == name && !insert(reply.targets, alias, target))
				break;
			if (reply.targets[alias] == target)
				insert(reply.target_folds, alias, true);
		}
	}
	return reply;
}

print(compactJson(buildRules()));
