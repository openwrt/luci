#!/usr/bin/ucode -S
// SPDX-License-Identifier: Apache-2.0
import { access, lstat, popen, stdin } from 'fs';
import { acquire } from './admission.uc';
import { authorizePoll, matchingFingerprint, REQUEST_LIMIT } from './policy.uc';

const runtime = '/usr/libexec/fwlive-poll-runtime/';
const app = '/usr/libexec/fwlive-poll/';

function pollError(code) {
	printf('%J\n', { log: [], error: code });
}

function poll() {
	const result = authorizePoll(stdin.read(REQUEST_LIMIT + 1),
		() => require('ubus').connect(null, 2),
		addresses => loadfile(app + 'poll-window.uc', { raw_mode: true })()(addresses));
	if (result.error)
		return pollError(result.error);

	const slot = acquire('/var/run/fwlive-poll-admission');
	if (slot.error)
		return pollError(slot.error);
	if (!matchingFingerprint(app + 'poll-native-1', runtime + 'poll-native-1'))
		return pollError('poll_runtime_mismatch');

	for (let worker in ['poll-owner.uc', 'poll-filter-worker.uc', 'guarded-reply.uc']) {
		if (lstat(runtime + worker)?.type != 'file')
			return pollError('poll_runtime_unavailable');
	}

	// Run in the guarded PID. Keep the original parent and the slot through
	// publication. Never retry after a worker may have emitted a reply.
	let owner;
	try {
		owner = loadfile(runtime + 'poll-owner.uc', { raw_mode: true });
	}
	catch (e) {
		return pollError('poll_runtime_unavailable');
	}
	splice(ARGV, 0, length(ARGV), '' + result.lines);
	owner();
	slot.file.close();
}

function unavailable(rules) {
	if (rules)
		exit(124);
	print('{"names":{},"error":"resolve_unavailable"}\n');
}

function peer(rules) {
	if (!rules) {
		let hot;
		try { hot = loadfile(runtime + 'hot.uc', { raw_mode: true })(); }
		catch (e) { return unavailable(false); }
		if (hot) {
			print('{"names":{},"disabled":"load"}\n');
			return;
		}
	}

	const slot = acquire('/var/run/fwlive-peer-admission');
	if (slot.error || lstat(runtime + 'peers-1')?.type != 'file')
		return unavailable(rules);
	if (!rules) {
		try { require('resolv'); }
		catch (e) { return unavailable(false); }
	}

	// Both commands are constants. The PTR reader retains rpcd stdin.
	const reader = runtime + (rules ? 'reader-rules' : 'reader-resolve');
	if (!access(reader, 'x'))
		return unavailable(rules);
	const pipe = popen('exec ' + reader, 'r');
	if (!pipe)
		return unavailable(rules);
	const limit = rules ? 65536 : 16384;
	const reply = pipe.read(limit + 1);
	const status = pipe.close();
	slot.file.close();
	if (status !== 0 || !length(reply) || length(reply) > limit)
		return unavailable(rules);
	print(reply);
}

function toggleReply(result, invoked) {
	if (result?.kind === 'delegate' && result.reason === 'preflight')
		result = { kind: 'failure', phase: 'capture' };

	if (result?.kind === 'reply' && type(result.body?.ok) === 'bool')
		return result.body;

	// Only the owner can prove that a failed invocation stopped before
	// transaction entry. Missing or unrecognized results are inconclusive.
	const binding = result?.kind === 'delegate' && result.reason === 'binding';
	const refused = !invoked || binding || (result?.kind === 'failure' &&
		(result.phase === 'capture' || result.phase === 'request'));
	return {
		ok: false, changed: refused ? false : null, wan_zone: result?.zone ?? null,
		error: binding ? 'wan_zone_identity_changed' :
			(refused ? 'wan_logging_unavailable' : 'wan_logging_outcome_unknown')
	};
}

function toggle(action) {
	// Load WAN dependencies only for a toggle. Discovery and read methods
	// must still work if the transaction modules are missing.
	let result, invoked = false;
	try {
		const run = loadfile('/usr/libexec/fwlive-wan-native/owner-pipe.uc',
			{ raw_mode: true })();
		if (type(run) === 'function') {
			invoked = true;
			result = run(action);
		}
	} catch (e) {
		// A worker failure may follow commit. Never try a second writer.
	}
	printf('%J', toggleReply(result, invoked));
}

const methods = {
	rules: { args: {}, run: () => peer(true) },
	poll: { args: { addresses: [] }, run: poll },
	resolve: { args: { addresses: [] }, run: () => peer(false) },
	logging_status: { args: {}, run: () => loadfile('/usr/libexec/fwlive-logging-status-worker.uc', { raw_mode: true })() },
	enable_wan_logging: { args: {}, run: () => toggle('enable') },
	disable_wan_logging: { args: {}, run: () => toggle('disable') }
};

if (ARGV[0] == 'list' && length(ARGV) == 1) {
	const schema = {};
	for (let name in methods)
		schema[name] = methods[name].args;
	return schema;
}
else if (ARGV[0] == 'call' && length(ARGV) == 2) {
	if (!exists(methods, ARGV[1])) {
		print('{"error":"Method not found"}\n');
		exit(1);
	}
	methods[ARGV[1]].run();
}
else {
	exit(1);
}
