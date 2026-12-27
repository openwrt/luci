// SPDX-License-Identifier: Apache-2.0
'use strict';

import { fitsDirect } from './owner-binding.uc';
import { lstat, readfile } from 'fs';
import { cursor } from 'uci';
import { wanSelection, loggerReadiness, legacyValue } from '../fwlive-logging-status.uc';
import { validZoneSelector } from './installed-map.uc';

// The status stamp alone cannot detect a same-size in-place edit. Compare
// the full configuration around selection and the writer's independent read.
// Selection includes the operator's delta. Limit the two files together
// and keep the byte ranges separate, even if a value spans multiple lines.
function bytes(path, file) {
	const data = readfile(path, file.size + 1);
	return type(data) == 'string' && length(data) === file.size && index(data, chr(0)) < 0 ? data : null;
}

function snapshot(paths, limit) {
	const file = lstat(paths.config + '/firewall');
	const delta = lstat(paths.observer + '/firewall');
	if (lstat(paths.overrides + '/firewall') || (delta && delta.type != 'file') ||
	    file?.type != 'file' || file.size <= 0 || file.size + (delta?.size ?? 0) > limit)
		return null;
	const base = bytes(paths.config + '/firewall', file);
	const edits = delta?.size ? bytes(paths.observer + '/firewall', delta) : '';
	return base === null || edits === null ? null : { base, edits };
}

export function captureToggle(action, paths, checkIdentity, proc) {
	const limit = action === 'disable' ? 512 * 1024 : 256 * 1024;
	if (lstat(paths.overrides + '/firewall'))
		return { body: { ok: false, changed: false, wan_zone: null, error: 'firewall_override_present' } };
	const before = snapshot(paths, limit);
	if (before === null)
		return null;
	const ctx = cursor(paths.config, paths.observer, paths.overrides);
	if (!ctx?.load('firewall'))
		return null;
	const selection = wanSelection(ctx, false);
	if (!selection)
		return null;
	const zone = selection.zone, section = selection.section;
	const failure = { ok: false, changed: false, wan_zone: zone };
	if (!section)
		return { body: { ...failure, error: selection.error ?? 'no_wan_zone', wan_zone_candidates: selection.candidates } };
	if (!validZoneSelector(zone) || length(zone) >= 16384)
		return null;
	if (action === 'enable') {
		const ready = loggerReadiness(proc, true);
		if (!ready)
			return null;
		if (!ready.ipv4 || !ready.ipv6)
			return { body: { ...failure, error: 'nf_log_missing' } };
	}

	// The transaction reselects under lock. Pin all non-log fields but
	// allow a concurrent toggle to change the mask while this call waits.
	const id = section['.name'];
	const value = (v) => type(v) == 'array' ? legacyValue(v) : (v ?? '');
	const expected = {
		id, name: section.name ?? zone, network: value(section.network),
		device: value(section.device), section: section['.anonymous'] ? '-' : id
	};
	delete section.log;
	if (length(before.edits))
		expected.staged = true;
	const identity = checkIdentity(expected, action);
	const after = snapshot(paths, limit);
	if (after?.base !== before.base || after.edits !== before.edits ||
	    (identity && identity !== sprintf('%J', section)))
		return { body: { ...failure, error: 'wan_zone_identity_changed' } };
	if (!identity || !fitsDirect(identity, expected))
		return null;
	if (expected.legacy || expected.foreign)
		expected.selector = zone;
	return { zone, expected: { ...expected, identity } };
};
