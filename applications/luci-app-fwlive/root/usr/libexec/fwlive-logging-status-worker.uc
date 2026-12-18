/* SPDX-License-Identifier: Apache-2.0 */
'use strict';

import { cursor } from 'uci';
import { firewallInputStamp, loggingStatus } from './fwlive-logging-status.uc';

const REPLY_BYTES = 65536;
const before = firewallInputStamp();
const config = before != null ? cursor() : null;
const loaded = config?.load('firewall') === true;
const result = loggingStatus(loaded ? config : null);

// Keep the established reply shape and independent procfs diagnostics if
// the input changed or its candidate list is too large for an RPC reply.
let reply = sprintf('%J\n', result);
if ((loaded && before != firewallInputStamp()) || length(reply) > REPLY_BYTES)
	reply = sprintf('%J\n', loggingStatus(null));
print(reply);
