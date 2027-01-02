/* SPDX-License-Identifier: Apache-2.0 */
'use strict';

import { cursor } from 'uci';
import { pendingStop } from './fwlive-wan-native/pending-stop.uc';
import { firewallInputSnapshot, loggingStatus } from './fwlive-logging-status.uc';

const REPLY_BYTES = 65536;
const RECOVERY_LIMIT = 512 * 1024;
const before = firewallInputSnapshot(null, RECOVERY_LIMIT);
const config = before != null ? cursor() : null;
const loaded = config?.load('firewall') === true;
const result = loggingStatus(loaded ? config : null, null, pendingStop);
// A readable recovery file can exceed Enable's combined input budget.
// Keep the active zone visible so the operator can still reach Disable.
if (loaded && result.wan_zone != null && !result.wan_log &&
    before.bytes > 256 * 1024)
	push(result.blockers, 'wan_enable_size_limit');

// Keep the established reply shape and independent procfs diagnostics if
// the input changed or its candidate list is too large for an RPC reply.
let reply = sprintf('%J\n', result);
if ((loaded && before.stamp !== firewallInputSnapshot(null, RECOVERY_LIMIT)?.stamp) || length(reply) > REPLY_BYTES)
	reply = sprintf('%J\n', loggingStatus(null));
print(reply);
