// SPDX-License-Identifier: Apache-2.0
import { readlink } from 'fs';
import { planPoll } from './adaptive-policy.uc';
import { adaptiveEnabled, adaptivePaths, adaptiveTicks, readAdaptiveState, recordAdaptiveFeedback } from './adaptive-state.uc';
import { captureReply, publishReply } from './reply-budget.uc';
import { MAX_LINES, MAX_BYTES } from './poll-rows.uc';

const guard = '/usr/libexec/fwlive-poll-runtime/guard';

function tail(plan, adaptive, error) {
	let result = ',"adaptive":' + (adaptive ? '1' : '0');
	if (error)
		result += ',"messages_received":0';
	if (adaptive) {
		if (!error)
			result += ',"effective_limit":' + plan.lines;
		result += ',"truncated":' + (error == 'log_read_failed' ? 0 : plan.truncated);
		if (plan.shed)
			result += ',"shed":{"level":"hot","limit":' + plan.lines + '}';
	}
	return result + '}';
}

function addEnvelope(reply, suffix) {
	const file = reply.file;
	const bytes = reply.bytes;
	// The worker wrote a complete compact object to a private spool.
	// Replace just its last character so the owner never copies the rows.
	return bytes > 1 && bytes - 1 + length(suffix) <= MAX_BYTES &&
	       file.seek(-1, 2) && file.read(1) == '}' && file.seek(-1, 2) &&
	       file.write(suffix) === length(suffix) && file.flush() === true;
}

if (length(ARGV) != 1 || !match(ARGV[0], /^[0-9]{1,4}$/))
	exit(1);
const requested = int(ARGV[0], 10);
const pid = readlink('/proc/self');
if (requested < 1 || requested > MAX_LINES || type(pid) != 'string' || !match(pid, /^[1-9][0-9]*$/))
	exit(1);

const paths = adaptivePaths();
const adaptive = adaptiveEnabled(paths);
const plan = adaptive ? planPoll(readAdaptiveState(paths), requested) : { lines: requested, shed: 0 };
plan.truncated = plan.shed || plan.lines < requested ? 1 : 0;

const start = adaptive ? adaptiveTicks() : 0;
const raw = captureReply([guard, 'source', pid, plan.lines], 5500, false);
if (!raw) {
	print('{"log":[],"error":"log_read_failed"' + tail(plan, adaptive, 'log_read_failed'));
	exit(0);
}
const filtered = captureReply([guard, 'filter', pid, plan.lines, adaptive ? 1 : 0], 2000, false, raw.file);
raw.file.close();
const end = start ? adaptiveTicks() : 0;
if (!filtered || !addEnvelope(filtered, tail(plan, adaptive))) {
	filtered?.file.close();
	print('{"log":[],"error":"filter_failed"' + tail(plan, adaptive, 'filter_failed'));
	exit(0);
}
if (!publishReply(filtered, [guard, 'publish', pid]))
	exit(1);
if (start > 0 && end >= start)
	recordAdaptiveFeedback(paths, plan, (end - start) * 10, pid);
