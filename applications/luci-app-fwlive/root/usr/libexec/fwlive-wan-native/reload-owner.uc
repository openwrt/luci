// SPDX-License-Identifier: Apache-2.0
'use strict';

// Complete the transaction before writing the reply. The reader may
// have disappeared during firewall reload.
if (length(ARGV) != 1 || (ARGV[0] != 'enable' && ARGV[0] != 'disable'))
	exit(2);

let run, slot;
try {
	const acquire = loadfile('/usr/libexec/fwlive-wan-native/reload-admission.uc',
		{ raw_mode: true })();
	slot = acquire(ARGV[0]);
	if (slot)
		run = loadfile('/usr/libexec/fwlive-wan-native/dispatch-toggle.uc',
			{ raw_mode: true })();
}
catch (e) {
	// Only loading is covered. Once invoked, an exception is inconclusive.
}
const result = type(run) === 'function'
	? run(ARGV[0]) : { kind: 'failure', phase: 'capture' };
slot?.close();
// Keep a definite preflight refusal when optional zone names alone
// would exceed the 4 KiB diagnostic budget. Larger frames are for
// required selectors, not optional suggestions.
if (result?.kind === 'reply' && result.body?.changed === false &&
    result.body.ok === false && result.body.wan_zone_candidates &&
    length(sprintf('%J', result)) >= 4096)
	delete result.body.wan_zone_candidates;
printf('%J\t', result);
