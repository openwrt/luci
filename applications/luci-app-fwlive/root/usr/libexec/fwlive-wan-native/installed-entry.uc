// SPDX-License-Identifier: Apache-2.0
'use strict';

// The uninstall adapter checks the zone first and passes its identity back
// for revalidation under the transaction lock.
import { installedIdentity, transactInstalled } from './lifecycle.uc';
import { installedReply } from './installed-map.uc';

if (length(ARGV) !== 2)
	exit(1);
if (ARGV[0] === '--check' && ARGV[1] === 'restore') {
	const identity = installedIdentity(null);
	if (!identity || length(sprintf('%J', identity)) >= 16384)
		exit(1);
	printf('%s', identity);
	exit(0);
}
if (ARGV[0] !== 'restore' || !length(ARGV[1]))
	exit(1);

const result = transactInstalled('restore', () =>
	system(['/bin/sh', '-c', 'exec /etc/init.d/firewall reload >&2']) === 0,
	{ identity: ARGV[1] });
const reply = installedReply('restore', result);
if (!reply) {
	fprintf(stderr, 'Unmapped native WAN outcome: %s\n', result.error ?? 'unexpected result');
	exit(1);
}
exit(reply.status);
