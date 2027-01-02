// SPDX-License-Identifier: Apache-2.0
'use strict';

// The owner scans only zones and uses CLI-compatible list spelling.
// Forecast both the requested write and any compensation.
import { legacyValue } from '../fwlive-logging-status.uc';
import { projectedSize } from './projected-size.uc';

export const forecast = projectedSize;
export const listText = legacyValue;

export function zoneSections(ctx) {
	const all = {};
	let invalid = false;
	const ok = ctx.foreach('firewall', 'zone', (section) => {
		if (section['.type'] !== 'zone')
			return;
		const id = section['.name'];
		if (type(id) !== 'string' || exists(all, id)) {
			invalid = true;
			return;
		}
		all[id] = section;
	});
	if (!ok || invalid)
		return null;
	return all;
};
