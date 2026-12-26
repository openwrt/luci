// SPDX-License-Identifier: Apache-2.0
'use strict';

// Status must never create the lock or directories. A matching plan is
// evidence of an unconfirmed reload, never permission to perform one.
import { readGeneration, readReloadIntent } from './state.uc';

export function pendingStop(section) {
	const state = {
		uid: 0,
		generation: '/var/run/fwlive/wan-log-generation',
		intent: '/var/run/fwlive/wan-log-reload-intent'
	};
	try {
		const generation = readGeneration(state);
		const plan = readReloadIntent(state);
		// A rollback plan reverses the two masks before it writes.
		// The off mask can be on either side of the recorded transition.
		const mask = section.log ?? '';
		if (plan?.action !== 'disable' || generation !== plan.generation ||
		    (mask !== plan.target && mask !== plan.previous))
			return false;
		const identity = { ...section };
		delete identity.log;
		return plan.identity === sprintf('%J', identity) && readGeneration(state) === generation;
	} catch (e) {
		return false;
	}
};
