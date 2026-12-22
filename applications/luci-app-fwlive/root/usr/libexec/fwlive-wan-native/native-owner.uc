// SPDX-License-Identifier: Apache-2.0
'use strict';

// The authorized caller supplies fixed paths and operations.
// A delegate result is possible only before entering the transaction.
import { captureToggle } from './direct-preflight.uc';
import { installedReply, validZoneSelector } from './installed-map.uc';
import { bindingKind } from './owner-binding.uc';

export function runToggle(action, paths, proc, checkIdentity, transact) {
	if (action !== 'enable' && action !== 'disable')
		return { kind: 'failure', phase: 'request' };

	let phase = 'capture';
	try {
		const capture = captureToggle(action, paths, checkIdentity, proc);
		if (capture === null)
			return { kind: 'delegate', reason: 'preflight' };
		if (capture?.body)
			return { kind: 'reply', body: capture.body };
		if (!validZoneSelector(capture?.zone))
			return { kind: 'failure', phase };

		const binding = bindingKind(capture.expected?.identity, true, action === 'disable');
		if (binding === 'ambiguous')
			return { kind: 'delegate', reason: 'binding' };
		if (binding !== 'compatible')
			return { kind: 'failure', phase };

		// Retain the full non-log identity and the staged/legacy evidence.
		// Neither an exception nor an unrecognized reply permits a replay.
		phase = 'transaction';
		const result = transact(action, capture.expected);
		if (result.error === 'forecast_limit')
			return { kind: 'failure', phase: 'capture' };
		const mapped = installedReply(action, result, capture.zone);
		if (mapped?.body)
			return { kind: 'reply', body: mapped.body };
		// An unmapped result leaves the outcome unknown. Never retry here.
		return { kind: 'failure', phase, zone: capture.zone };
	} catch (e) {
		// The caller must treat a transaction failure as outcome unknown.
	}
	return { kind: 'failure', phase };
};
