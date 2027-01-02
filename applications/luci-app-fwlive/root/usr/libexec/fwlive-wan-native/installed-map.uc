// SPDX-License-Identifier: Apache-2.0
'use strict';

// Installed WAN reply mapping. Null means the native result is not characterized;
// do not turn an internal error into a stock-looking reply.
export function validZoneSelector(zone) {
	return type(zone) == 'string' && !!match(zone, /^([a-zA-Z0-9_]+|@zone\[[0-9]+\])$/);
};

export function installedReply(action, result, zone) {
	if (index(['enable', 'disable', 'restore'], action) < 0 || type(result) != 'object')
		return null;
	if (action !== 'restore' && !validZoneSelector(zone))
		return null;
	const fields = length(keys(result));
	if (type(result.changed) == 'bool' &&
	    (fields === 1 || (action === 'disable' && fields === 2 && type(result.retained) == 'bool'))) {
		if (action == 'restore')
			return { status: 0, body: null };
		return { status: 0, body: { ok: true, changed: result.changed, wan_zone: zone } };
	}
	if (result.error === 'firewall_reload_failed' &&
	    fields === 2 && (type(result.rolledBack) == 'bool' ||
	    (action !== 'restore' && result.changed === false))) {
		if (action == 'restore')
			return { status: 1, body: null };
		return { status: 0, body: { ok: false, changed: result.rolledBack === false ? null : false,
			wan_zone: zone, error: 'firewall_reload_failed' } };
	}
	if (action === 'enable' && fields === 1 &&
	    (result.error === 'legacy_baseline_present' || result.error === 'baseline_identity_mismatch'))
		return { status: 0, body: { ok: false, changed: false, wan_zone: zone, error: result.error } };
	const knownError = index(['firewall_changes_pending', 'lock_failed', 'wan_zone_identity_changed',
	    'baseline_value_mismatch', 'firewall_commit_raced', 'baseline_cleanup_failed', 'rollback_tracking_failed'], result.error) >= 0;
	if (knownError && (fields === 1 || (fields === 2 && type(result.changed) == 'bool'))) {
		if (action == 'restore')
			return { status: 1, body: null };
		return { status: 0, body: { ok: false, changed: result.changed === true, wan_zone: zone, error: result.error } };
	}
	return null;
};
