// SPDX-License-Identifier: Apache-2.0
'use strict';

import { forecast } from './wan-policy.uc';
import { runToggle } from './native-owner.uc';
import { installedIdentity, transactInstalled } from './lifecycle.uc';

return function(action) {
	// A mixed installation must not silently use the feed's unbounded writer.
	if (type(forecast) !== 'function')
		return { kind: 'failure', phase: 'capture' };
	return runToggle(action, {
		config: '/etc/config', observer: '/tmp/.uci', overrides: '/var/run/uci'
	}, null, installedIdentity, (method, expected) =>
		transactInstalled(method, () =>
			system(['/bin/sh', '-c', 'exec /etc/init.d/firewall reload >&2']) === 0,
			expected));
};
