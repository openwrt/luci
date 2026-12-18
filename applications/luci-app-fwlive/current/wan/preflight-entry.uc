// SPDX-License-Identifier: Apache-2.0
'use strict';

import { captureToggle } from './preflight.uc';
import { installedIdentity, transactInstalled } from './lifecycle.uc';
import { installedReply } from './installed-map.uc';

const action = ARGV[0];
assert(length(ARGV) === 1 && (action === 'enable' || action === 'disable'), 'expected WAN toggle');
const capture = captureToggle(action, {
	config: '/etc/config', observer: '/tmp/.uci', overrides: '/var/run/uci'
}, installedIdentity);
if (!capture) {
	print('fallback');
	exit(0);
}
if (capture.body) {
	printf('%J', capture.body);
	exit(0);
}
const result = transactInstalled(action, () =>
	system(['/bin/sh', '-c', 'exec /etc/init.d/firewall reload >&2']) === 0,
	capture.expected);
const reply = installedReply(action, result, capture.zone);
printf('%J', reply?.body ?? {
	ok: false, changed: false, wan_zone: capture.zone, error: 'rollback_tracking_failed'
});
