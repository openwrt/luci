// SPDX-License-Identifier: Apache-2.0
'use strict';

// Status must never create the lock or directories. A matching plan is
// evidence of an unconfirmed reload, never permission to perform one.
import { hasBaseline, legacyMarkers, readBaseline, readGeneration, readReloadIntent } from './state.uc';
import { legacyValue } from '../fwlive-logging-status.uc';

export function pendingStop(section, enabled) {
	const state = {
		uid: 0,
		baseline: '/etc/fwlive/wan-log-baseline-v2',
		legacy: '/etc/fwlive/wan-log-baseline',
		generation: '/var/run/fwlive/wan-log-generation',
		intent: '/var/run/fwlive/wan-log-reload-intent'
	};
	try {
		const generation = readGeneration(state);
		const plan = readReloadIntent(state);
		if (plan?.action !== 'disable' || generation < plan.generation)
			return null;
		const identity = { ...section };
		delete identity.log;
		const mask = section.log ?? '';
		if (plan.identity !== sprintf('%J', identity) ||
		    (mask !== plan.target && mask !== plan.previous))
			return null;

		// A stored plan cannot establish ownership of a legacy backup.
		// This also applies after compensation has turned logging back on.
		let notice, legacy;
		try {
			legacy = legacyMarkers(state);
		} catch (e) {
			// An invalid legacy marker also prevents the writer from proceeding.
			return readGeneration(state) === generation ? 'wan_backup_review' : null;
		}
		if (legacy)
			notice = 'wan_legacy_recovery';
		// An enabled WAN can start a fresh stop after generation advances.
		// A current plan still needs its original backup even before commit.
		else if (enabled && (generation > plan.generation || plan.baseline === null))
			return null;
		else if (plan.baseline === null) {
			// A markerless stop may retain a different WAN's V2 backup.
			hasBaseline(state);
			notice = 'wan_disable_unconfirmed';
		} else {
			// A retry can advance generation before publishing its plan.
			// Only offer another retry if the original backup still matches.
			const binding = {
				name: section.name ?? section['.name'],
				network: legacyValue(section.network), device: legacyValue(section.device),
				section: section['.anonymous'] ? '-' : section['.name']
			};
			notice = 'wan_backup_review';
			try {
				if (readBaseline(state, binding) === plan.baseline)
					notice = enabled ? null : 'wan_disable_unconfirmed';
			} catch (e) {
				// An unreadable or differently bound backup cannot confirm a retry.
			}
		}
		return readGeneration(state) === generation ? notice : null;
	} catch (e) {
		return null;
	}
};
