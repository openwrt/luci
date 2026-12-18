// SPDX-License-Identifier: Apache-2.0
'use strict';

import { installedIdentity, transactInstalled } from './lifecycle.uc';
import { installedReply, validZoneSelector } from './installed-map.uc';

const check = ARGV[0] === '--check';
const args = check ? slice(ARGV, 1) : ARGV;
const action = args[0], zone = args[1], id = args[2];
const toggle = action === 'enable' || action === 'disable';
const baseArgs = toggle ? 7 : 1;
assert((length(args) === baseArgs || (!check && length(args) === baseArgs + 1)) &&
       (toggle ? validZoneSelector(zone) && match(id, /^[a-zA-Z0-9_]+$/) : action === 'restore'),
       'unexpected WAN transaction arguments');
let expected = toggle ? { id, name: args[3], network: args[4], device: args[5], section: args[6] } : null;
if (check) {
	const identity = installedIdentity(expected);
	if (!identity || length(sprintf('%J', identity)) >= 16384)
		exit(1);
	printf('%s', identity);
	exit(0);
}
if (length(args) > baseArgs)
	expected = { ...(expected ?? {}), identity: args[baseArgs] };
const result = transactInstalled(action, () =>
	system(['/bin/sh', '-c', 'exec /etc/init.d/firewall reload >&2']) === 0,
	expected);
const reply = installedReply(action, result, zone);
if (!reply) {
	fprintf(stderr, 'Unmapped native WAN outcome: %s\n', result.error ?? 'unexpected result');
	exit(1);
}
if (reply.body)
	printf('%J', reply.body);
exit(reply.status);
