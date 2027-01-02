// SPDX-License-Identifier: Apache-2.0
import { readlink } from 'fs';
import { captureReply, publishReply } from './reply-budget.uc';

const guard = '/usr/libexec/fwlive-poll-runtime/guard';
if (length(ARGV) != 1 || !match(ARGV[0], /^[0-9]{1,4}$/))
	exit(1);
const lines = int(ARGV[0]);
if (lines < 1 || lines > 2000)
	exit(1);

const pid = readlink('/proc/self');
if (type(pid) != 'string' || !match(pid, /^[1-9][0-9]*$/))
	exit(1);

const reply = captureReply([guard, 'source', pid, lines], 5500, false);
if (!reply || !publishReply(reply, [guard, 'publish', pid]))
	exit(1);
