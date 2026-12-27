// SPDX-License-Identifier: Apache-2.0
'use strict';

import { MAX_LINES } from './poll-rows.uc';

const COOL_CAP = 250;
const HOT_CAP = 250;
const HEALTHY_MS = 500;

function bucket(ms) {
	return ms < 100 ? 'cold' : ms < 200 ? 'cool' : ms <= 800 ? 'warm' : 'hot';
}

// The caller owns the state. Start with null and retain the plan until
// completion. A later poll may have updated the shared state meanwhile.
export function planPoll(state, requested) {
	const cap = state ? state.limit : MAX_LINES;
	return {
		lines: min(cap, requested),
		cap,
		shed: state?.bucket == 'hot' ? 1 : 0
	};
};

// Pass null for a failed read or rejected batch. Only successful polls
// supply elapsed milliseconds and can contribute to recovery.
export function recordPoll(state, plan, ms) {
	if (type(ms) != 'int' || ms < 0)
		return state;

	const served = plan.lines;
	const level = bucket(ms);
	const current = state ? state.limit : MAX_LINES;
	const probe = served == current;
	// Ignore stale non-hot feedback unless it sampled the current cap.
	if (state && !probe && plan.cap != current && level != 'hot')
		return state;

	let limit = current;
	let estimate = state ? state.recovery_limit : 0;
	if (!state || probe || ms > HEALTHY_MS) {
		const target = ms == 0 ? MAX_LINES : max(1, min(MAX_LINES, int(served * HEALTHY_MS / ms)));
		if (level == 'hot') {
			limit = min(current, served, HOT_CAP);
		} else if (state && probe && ms <= HEALTHY_MS) {
			// Growth needs two representative samples and at most doubles.
			limit = min(2 * served, target);
			if (estimate > 0 && limit > current)
				limit = min(limit, max(current, estimate));
		} else if (state && (state.bucket == 'hot' || state.bucket == 'warm')) {
			limit = min(current, served);
		} else if (level == 'warm') {
			limit = min(served, max(50, int(min(current, served) / 2)));
		} else if (level == 'cool') {
			limit = min(served, COOL_CAP);
		} else {
			limit = served;
		}
		// A late hot sample can tighten the estimate but cannot relax it.
		estimate = level == 'hot' && state && !probe && estimate > 0 ? min(estimate, target) : target;
	}

	return {
		duration_ms: ms, limit, bucket: level, warm_halved: level == 'warm' ? 1 : 0,
		shed: level == 'hot' ? 1 : 0, completed_cs: 1, recovery_limit: estimate
	};
};
