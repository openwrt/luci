// SPDX-License-Identifier: Apache-2.0
import { stdin, stdout } from 'fs';
import { CLASSIFY_SPEC } from './classify-spec.uc';
import { filterLogs } from './poll-filter.uc';
import { MAX_LINES } from './poll-rows.uc';

const summary = ARGV[1];
if (length(ARGV) != 2 || !match(ARGV[0], /^[0-9]{1,4}$/) || (summary != '0' && summary != '1'))
	exit(1);
const lines = int(ARGV[0], 10);
if (lines < 1 || lines > MAX_LINES)
	exit(1);

let body;
try {
	// The collector already bounds the entire logd reply. Kernel messages
	// can enter logd through a different path than the 1 KiB syslog socket.
	body = filterLogs(stdin, lines, CLASSIFY_SPEC, summary);
} catch (e) {}
// An incomplete write must never make the collector publish a partial DTO.
if (body === null || stdout.write(body) !== length(body) || stdout.flush() !== true)
	exit(1);
