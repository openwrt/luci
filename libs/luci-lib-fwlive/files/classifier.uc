'use strict';

// SPDX-License-Identifier: Apache-2.0

const WORD_EDGE = '[^A-Za-z0-9_]';
// These are the legacy action-prefix lexer atoms. CLASSIFY_SPEC owns the
// predicate tree and vocabulary, while parseRuleHint owns this lexer shape.
const RULE_TOKEN = '[A-Za-z0-9_.-]+';
const RULE_KV = '(IN=|OUT=|SRC=|DST=|PROTO=)';
const NATIVE_HINT = regexp('^(' + RULE_TOKEN + ')([ \t]+' + RULE_TOKEN + ')+([ \t]+|:+[ \t]*)' + RULE_KV);
const TOKEN_HINT = regexp('^(' + RULE_TOKEN + ')(:|[[:space:]]+)' + RULE_KV);
const COLON_HINT = regexp('^(' + RULE_TOKEN + '):');
const KV_SPAN = /(^|[^A-Za-z0-9_])[A-Z][A-Z0-9_]*=[^[:space:]]+/g;

function compilePredicate(node) {
	const kind = keys(node)[0];
	switch (kind) {
	case 'and':
	case 'or': {
		const children = map(node[kind], compilePredicate);
		return (facts) => {
			for (let predicate in children)
				if (predicate(facts) == (kind == 'or'))
					return kind == 'or';
			return kind == 'and';
		};
	}
	case 'kv':
	case 'kvAny': {
		const patterns = map(node[kind], (key) => regexp('(^|' + WORD_EDGE + ')' + key + '='));
		return (facts) => {
			for (let pattern in patterns)
				if (!!match(facts.message, pattern) == (kind == 'kvAny'))
					return kind == 'kvAny';
			return kind == 'kv';
		};
	}
	case 'action':
		return (facts) => facts.action;
	case 'hint':
		return (facts) => facts.hint;
	default:
		die('Unknown classification predicate: ' + kind);
	}
}

function withoutRuleHint(message, actionWords) {
	const timestamp = match(message, /^\[[[:space:]]*[0-9.]+\][[:space:]]*/);
	if (timestamp) {
		message = substr(message, length(timestamp[0]));
		const native = match(message, NATIVE_HINT);
		if (native && index(actionWords, uc(native[1])) < 0)
			return substr(message, length(native[0]) - length(native[4]));
	}

	message = replace(message, /^fw4:[[:space:]]*/i, '');
	const token = match(message, TOKEN_HINT);
	if (token) {
		if (index(actionWords, uc(token[1])) < 0)
			return substr(message, length(token[0]) - length(token[3]));
	} else {
		const colon = match(message, COLON_HINT);
		if (colon && index(actionWords, uc(colon[1])) < 0 &&
		    lc(colon[1]) != 'kernel' && lc(colon[1]) != 'iptables')
			return substr(message, length(colon[0]));
	}
	return message;
}

// Use the same normalized message and rule lexer as the decision path.
// The generated filter omits default zone labels from native rule rankings.
function summaryRule(message) {
	const timestamp = match(message, /^\[[[:space:]]*[0-9.]+\][[:space:]]*/);
	if (timestamp)
		message = substr(message, length(timestamp[0]));
	if (match(message, /^fw4:/i))
		return 'fw4';
	const native = timestamp && match(message, NATIVE_HINT);
	if (native) {
		const label = rtrim(substr(native[0], 0, length(native[0]) - length(native[4])), ' \t');
		if (match(label, /^((drop|reject) [A-Za-z0-9_.-]+ (in|out|forward)|drop [A-Za-z0-9_.-]+ invalid ct state):$/))
			return '';
		return rtrim(label, ':');
	}
	const token = match(message, TOKEN_HINT);
	if (token)
		return token[1];
	const colon = match(message, COLON_HINT);
	return colon && lc(colon[1]) != 'kernel' && lc(colon[1]) != 'iptables' ? colon[1] : '';
}

// Build these patterns from the trusted classification spec serialized from core.
export function createClassifier(spec, observe) {
	const glue = regexp('(' + join('|', spec.glueKeys) + ')=');
	const trimAtom = '(' + join('|', spec.trimWhitespace) + ')';
	const trimStart = regexp('^' + trimAtom + '+');
	const trimEnd = regexp(trimAtom + '+$');
	const prefixes = regexp('^(' + join('|', spec.nonFirewallPrefixes) + ')(' +
		(spec.nonFirewallPrefixHyphenContinuation ? '[^A-Za-z0-9_-]' : WORD_EDGE) + '|$)', 'i');
	const hints = regexp('(^|' + WORD_EDGE + ')(' + join('|', spec.firewallHints) + ')(' + WORD_EDGE + '|$)', 'i');
	const actions = regexp('(^|' + WORD_EDGE + ')(' + join('|', spec.actionWords) + ')(' + WORD_EDGE + '|$)', 'i');
	const predicates = map(spec.rules, compilePredicate);

	return (message) => {
		if (type(message) != 'string' || !length(message))
			return false;
		// NUL is outside the legacy awk string domain. Reject it before
		// passing the message to the NUL-terminated native regex engine.
		if (index(message, '\x00') >= 0)
			return false;

		const first = match(message, glue);
		if (first) {
			const offset = index(message, first[0]);
			if (offset > 0 && !match(substr(message, offset - 1, 1), /[[:space:]]/))
				message = substr(message, 0, offset) + ' ' + substr(message, offset);
		}
		message = replace(replace(message, trimStart, ''), trimEnd, '');
		if (!length(message) || match(message, prefixes))
			return false;

		const actionText = replace(withoutRuleHint(message, spec.actionWords), KV_SPAN, '$1');
		const action = match(actionText, actions);
		const facts = { message, action: !!action, hint: !!match(message, hints) };
		for (let predicate in predicates)
			if (predicate(facts)) {
				if (observe)
					observe(message, action ? lc(action[2]) : '', summaryRule(message));
				return true;
			}
		return false;
	};
};
