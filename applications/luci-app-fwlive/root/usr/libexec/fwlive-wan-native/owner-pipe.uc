// SPDX-License-Identifier: Apache-2.0
'use strict';

import { lstat, popen } from 'fs';

// A truncated or incompatible worker must not be allowed to claim either
// success or a definite refusal. The private protocol has a single writer.
function validSelector(value) {
	return type(value) === 'string' && length(value) < 16384 &&
		!!match(value, /^([a-zA-Z0-9_]+|@zone\[[0-9]+\])$/);
}

function validResult(result, action) {
	if (type(result) !== 'object')
		return false;
	const count = length(keys(result));
	if (result.kind === 'delegate')
		return count === 2 && (result.reason === 'binding' || result.reason === 'preflight');
	if (result.kind === 'failure') {
		if (result.phase === 'transaction')
			return count === 2 || (count === 3 && validSelector(result.zone));
		return count === 2 && (result.phase === 'capture' || result.phase === 'request');
	}
	if (result.kind !== 'reply' || count !== 2 || type(result.body) !== 'object')
		return false;

	const body = result.body;
	if (type(body.ok) !== 'bool' || !('changed' in body) || !('wan_zone' in body))
		return false;
	const selector = body.wan_zone;
	if (selector !== null && !validSelector(selector))
		return false;
	const fields = length(keys(body));
	if (body.ok)
		return fields === 3 && selector !== null && type(body.changed) === 'bool';
	if (type(body.error) !== 'string')
		return false;
	if (body.error === 'no_wan_zone' || body.error === 'wan_zone_limit_exceeded') {
		if (selector !== null || body.changed !== false)
			return false;
		if (fields === 4)
			return true;
		if (fields !== 5 || type(body.wan_zone_candidates) !== 'array')
			return false;
		for (let name in body.wan_zone_candidates)
			if (type(name) !== 'string')
				return false;
		return true;
	}
	if (fields !== 4)
		return false;
	if (body.error === 'firewall_override_present')
		return selector === null && body.changed === false;
	if (selector === null)
		return false;
	switch (body.error) {
	case 'firewall_reload_failed':
		return body.changed === false || body.changed === null;
	case 'nf_log_missing':
	case 'legacy_baseline_present':
	case 'baseline_identity_mismatch':
		return action === 'enable' && body.changed === false;
	case 'firewall_changes_pending':
	case 'wan_zone_identity_changed':
	case 'baseline_value_mismatch':
		return body.changed === false;
	case 'baseline_cleanup_failed':
		return action === 'disable' && type(body.changed) === 'bool';
	case 'lock_failed':
	case 'firewall_commit_raced':
	case 'rollback_tracking_failed':
		return type(body.changed) === 'bool';
	}
	return false;
}

// Never retry after launch or construct a command from request text.
// The reply pipe imposes no timeout and does not supervise descendants.
return function(action) {
	if (action !== 'enable' && action !== 'disable')
		return { kind: 'failure', phase: 'request' };
	if (lstat('/usr/libexec/fwlive-wan-native/reload-owner.uc')?.type !== 'file')
		return { kind: 'failure', phase: 'capture' };
	const pipe = popen(action === 'enable'
		? 'exec /usr/bin/ucode -S /usr/libexec/fwlive-wan-native/reload-owner.uc enable'
		: 'exec /usr/bin/ucode -S /usr/libexec/fwlive-wan-native/reload-owner.uc disable', 'r');
	if (!pipe)
		return { kind: 'failure', phase: 'capture' };

	const unknown = { kind: 'failure', phase: 'transaction' };
	// Preflight requires a section ID below 16 KiB. Valid
	// selectors are ASCII without escapes. Reserve 256 bytes for the
	// fixed outcome fields, error name, envelope and delimiter.
	const limit = 16384 + 256;
	const text = pipe.read(limit + 1);
	const status = pipe.close();
	if (status !== 0 || !length(text) || length(text) > limit ||
	    index(text, '\t') !== length(text) - 1)
		return unknown;
	const result = json(text);
	// Reject duplicate keys, extra JSON and noncanonical encodings.
	return validResult(result, action) && sprintf('%J\t', result) === text ? result : unknown;
};
