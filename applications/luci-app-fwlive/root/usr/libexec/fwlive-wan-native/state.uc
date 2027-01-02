// SPDX-License-Identifier: Apache-2.0
'use strict';

// The state owner holds the same logging lock across each transition.
// Paths come from the fixed installed layout or from a private lab fixture.
import { basename, dirname, lstat, lsdir, mkdir, open, readfile, rename, stat, unlink } from 'fs';
import { acquire, contentionText } from './lock.uc';

const MAX_GENERATION = 2147483646;
const PREFIX = 'FWLIVE_WAN_LOG_BASELINE_V2\n';
const RELOAD_INTENT_LIMIT = 32768;

export function fixtureState(dir) {
	const entry = lstat(dir);
	assert(entry?.type == 'directory' && !(entry.mode & 077), 'expected private fixture directory');
	return {
		uid: entry.uid,
		lock: dir + '/lock',
		baseline: dir + '/baseline',
		legacy: dir + '/baseline.legacy',
		generation: dir + '/generation',
		intent: dir + '/reload-intent'
	};
};

function checkDirectory(dir, uid) {
	const entry = lstat(dir);
	assert(entry?.type == 'directory' && entry.uid === uid && !(entry.mode & 022), 'invalid state directory');
}

function info(state, path, legacyRead) {
	const dir = dirname(path);
	checkDirectory(dir, state.uid);
	const entry = lstat(path);
	if (!entry) {
		// lstat also returns null on errors. Confirm absence independently.
		const files = lsdir(dir, basename(path));
		assert(type(files) == 'array' && !length(files), 'cannot inspect state file');
		return null;
	}
	// The unbound writer used the process umask. Accept read bits on
	// that file only. No other state file can opt out of private modes.
	const forbidden = legacyRead && path === state.legacy ? 0133 : 077;
	assert(entry.type == 'file' && entry.uid === state.uid && entry.nlink == 1 &&
	       !(entry.mode & forbidden), 'invalid state file');
	return entry;
}

export function installedState() {
	const state = {
		uid: 0,
		lock: '/etc/fwlive/logging.lock',
		baseline: '/etc/fwlive/wan-log-baseline-v2',
		legacy: '/etc/fwlive/wan-log-baseline',
		generation: '/var/run/fwlive/wan-log-generation',
		intent: '/var/run/fwlive/wan-log-reload-intent'
	};
	for (let dir in [dirname(state.lock), dirname(state.generation)]) {
		if (!lstat(dir))
			mkdir(dir, 0700);
		checkDirectory(dir, state.uid);
	}
	if (!info(state, state.lock)) {
		const lock = open(state.lock, 'wx', 0600);
		if (lock)
			assert(lock.close(), 'cannot close new lock');
		assert(info(state, state.lock), 'cannot create logging lock');
	}
	return state;
};

function sameFile(first, second) {
	return second && second.inode === first.inode &&
	       second.dev.major === first.dev.major && second.dev.minor === first.dev.minor;
}

// Retry contention on the same open description. Checking both the fd and
// pathname excludes a lock that was replaced before or during acquisition.
export function withLock(state, fn, onRetry, retries) {
	retries = retries ?? (onRetry != null ? 1 : 0);
	const entry = info(state, state.lock);
	assert(entry, 'expected existing logging lock');
	const lock = open(state.lock, 'r+');
	assert(lock, 'cannot open logging lock');
	let result;
	try {
		assert(sameFile(entry, stat('/proc/self/fd/' + lock.fileno())), 'logging lock changed during open');
		if (acquire(lock, retries, onRetry, () => contentionText(dirname(state.lock)))) {
			assert(sameFile(entry, info(state, state.lock)), 'logging lock was replaced');
			result = fn();
		} else {
			result = { error: 'lock_failed' };
		}
	} catch (e) {
		lock.close();
		die(e.message);
	}
	assert(lock.close(), 'cannot close logging lock');
	return result;
};

function readState(state, path, limit) {
	const entry = info(state, path);
	if (!entry)
		return null;
	assert(entry.size > 0 && entry.size <= limit, 'invalid state size');
	const data = readfile(path, limit + 1);
	assert(type(data) == 'string' && length(data) == entry.size, 'incomplete state read');
	return data;
}

// Callers hold the lock. An interrupted writer can leave an unpublished file
// at this reserved name. Validate its ownership and type before replacing it.
function publish(state, path, data) {
	const tmp = path + '.new';
	if (info(state, tmp))
		assert(unlink(tmp), 'cannot remove unfinished state file');
	const file = open(tmp, 'wx', 0600);
	assert(file, 'cannot create private state file');
	const written = file.write(data) === length(data);
	const closed = file.close();
	try {
		assert(written && closed && readState(state, tmp, length(data)) === data, 'state write failed');
		assert(rename(tmp, path), 'state publication failed');
	} catch (e) {
		unlink(tmp);
		die(e.message);
	}
}

export function readGeneration(state) {
	const data = readState(state, state.generation, 11);
	if (data === null)
		return 0;
	const n = int(data, 10);
	assert(type(n) == 'int' && n >= 0 && n <= MAX_GENERATION &&
	       (data === '' + n || data === n + '\n'), 'invalid generation');
	return n;
};

export function bumpGeneration(state) {
	const next = readGeneration(state) + 1;
	assert(next <= MAX_GENERATION, 'generation exhausted');
	publish(state, state.generation, next + '\n');
	return next;
};

function validMask(raw) {
	return type(raw) == 'string' && (raw === '' || match(raw, /^[0-9]{1,10}$/));
}

function reloadIntentBytes(plan) {
	assert(type(plan) == 'object', 'invalid reload intent');
	const generation = plan.generation, action = plan.action, identity = plan.identity;
	const previous = plan.previous, target = plan.target, baseline = plan.baseline;
	assert(type(generation) == 'int' && generation > 0 && generation <= MAX_GENERATION &&
	       index(['enable', 'disable', 'restore'], action) >= 0 &&
	       type(identity) == 'string' && length(identity) > 0 &&
	       validMask(previous) && validMask(target) &&
	       (baseline === null || (validMask(baseline) && !(int(baseline || '0', 10) & 1))),
	       'invalid reload intent');
	const data = sprintf('%J', { generation, action, identity, previous, target, baseline }) + '\n';
	assert(length(data) <= RELOAD_INTENT_LIMIT, 'oversized reload intent');
	return data;
}

export function readReloadIntent(state) {
	const data = readState(state, state.intent, RELOAD_INTENT_LIMIT);
	if (data === null)
		return null;
	const intent = json(data);
	assert(data === reloadIntentBytes(intent), 'invalid reload intent encoding');
	return intent;
};

export function saveReloadIntent(state, plan) {
	publish(state, state.intent, reloadIntentBytes(plan));
};

export function clearReloadIntent(state, generation) {
	assert(readReloadIntent(state)?.generation === generation, 'reload intent changed');
	assert(unlink(state.intent), 'cannot clear reload intent');
};

function markerPrefix(binding) {
	// V2 stores one field per line. Keep list order and spacing exactly
	// as supplied by the caller, including empty network or device lines.
	assert(type(binding) == 'object', 'expected zone binding');
	for (let field in ['name', 'network', 'device', 'section']) {
		const value = binding[field];
		assert(type(value) == 'string' && index(value, chr(0)) < 0 &&
		       index(value, '\r') < 0 && index(value, '\n') < 0, 'invalid zone binding');
	}
	assert(length(binding.name) > 0, 'empty zone name');
	assert(binding.section === '-' || match(binding.section, /^[a-zA-Z0-9_]+$/), 'invalid section');
	return PREFIX + binding.name + '\n' + binding.network + '\n' +
	       binding.device + '\n' + binding.section + '\n';
}

function baselineBytes(mask, binding) {
	// Keep the original spelling. The empty field means unset, not zero.
	assert(type(mask) == 'string' && index(mask, chr(0)) < 0 &&
	       (mask === '' || match(mask, /^[0123456789]{0,9}[02468]$/)), 'unsupported baseline mask');
	return markerPrefix(binding) + mask + '\n';
}

// An unbound marker never authorizes restoration. Hold its identity and
// that of any conflicting V2 file only for this call, outside durable state.
function markerSnapshot(state, path, limit) {
	const old = path === state.legacy;
	const file = info(state, path, old);
	if (!file)
		return null;
	// A zero-byte legacy marker recorded an unset log option.
	assert((old || file.size > 0) && file.size <= limit, 'invalid marker size');
	const data = readfile(path, file.size + 1);
	assert(type(data) == 'string' && length(data) === file.size && index(data, chr(0)) < 0 &&
	       sameFile(file, info(state, path, old)), 'marker changed during capture');
	return { file, data };
}

export function legacyMarkers(state) {
	const old = markerSnapshot(state, state.legacy, 11);
	if (!old)
		return null;
	assert(match(old.data, /^[0-9]{0,10}\n?$/), 'unexpected legacy marker');
	return { old, v2: markerSnapshot(state, state.baseline, 16384) };
};

// Only a well-formed V2 marker for another binding can be retained by
// native Disable. Never treat malformed or unreadable state as a mismatch.
export function foreignBaseline(state, binding) {
	const v2 = markerSnapshot(state, state.baseline, 16384);
	assert(v2, 'baseline disappeared');
	const fields = split(v2.data, '\n');
	assert(length(fields) === 7, 'invalid baseline fields');
	const stored = { name: fields[1], network: fields[2], device: fields[3], section: fields[4] };
	assert(v2.data === baselineBytes(fields[5], stored), 'invalid baseline');
	return markerPrefix(stored) === markerPrefix(binding) ? null : { old: null, v2 };
};

function sameMarker(a, b) {
	return (!a && !b) || (a && b && a.data === b.data && sameFile(a.file, b.file));
}

export function retainedUnchanged(state, markers, plan) {
	try {
		const current = markers.old ? legacyMarkers(state) : {
			old: info(state, state.legacy, true),
			v2: markerSnapshot(state, state.baseline, 16384)
		};
		if (!current || !sameMarker(markers.old, current.old) || !sameMarker(markers.v2, current.v2))
			return false;
		if (!plan)
			// The transaction checks a prior stop for this binding under lock.
			return !markers.old || !info(state, state.intent);
		return readGeneration(state) === plan.generation &&
		       readState(state, state.intent, RELOAD_INTENT_LIMIT) === reloadIntentBytes(plan);
	} catch (e) {
		return false;
	}
};

export function hasBaseline(state) {
	assert(!info(state, state.legacy), 'legacy baseline present');
	return !!info(state, state.baseline);
};

export function readBaseline(state, binding) {
	const prefix = markerPrefix(binding);
	if (!hasBaseline(state))
		return null;
	const data = readState(state, state.baseline, length(prefix) + 11);
	if (data === null)
		return null;
	assert(length(data) > length(prefix), 'missing baseline field');
	const mask = substr(data, length(prefix), length(data) - length(prefix) - 1);
	assert(data === baselineBytes(mask, binding), 'invalid baseline');
	return mask;
};

export function saveBaseline(state, mask, binding) {
	assert(readBaseline(state, binding) === null, 'existing baseline');
	publish(state, state.baseline, baselineBytes(mask, binding));
	return true;
};

export function dropBaseline(state, mask, binding) {
	const data = baselineBytes(mask, binding);
	assert(readBaseline(state, binding) === mask && readfile(state.baseline, length(data) + 1) === data,
	       'baseline mismatch');
	assert(unlink(state.baseline), 'cannot remove baseline');
	return true;
};
