// SPDX-License-Identifier: Apache-2.0
import { dirname, lstat, open, readfile, rename, stat, unlink } from 'fs';
import { recordPoll } from './adaptive-policy.uc';
import { MAX_LINES } from './poll-rows.uc';

const STATE_BYTES = 1024;

export function adaptivePaths() {
	const state = getenv('FWLIVE_ADAPTIVE_STATE_FILE') || '/var/run/fwlive-state.json';
	return {
		state,
		lock: getenv('FWLIVE_ADAPTIVE_LOCK_FILE') || state + '.lock',
		off: getenv('FWLIVE_ADAPTIVE_OFF_FILE') ||
		     ((index(state, '/') >= 0 ? dirname(state) : '/var/run') + '/fwlive-adaptive-off'),
		uid: stat('/proc/self')?.uid
	};
};

export function adaptiveEnabled(paths) {
	const setting = lc(getenv('FWLIVE_ADAPTIVE') ?? '');
	return index(['0', 'false', 'off', 'no'], setting) < 0 && !stat(paths.off);
};

function safeDirectory(path, uid) {
	const info = lstat(dirname(path));
	return info?.type == 'directory' && info.uid === uid && !(info.mode & 022);
}

function safeFile(entry, uid) {
	return entry?.type == 'file' && entry.uid === uid && entry.nlink === 1 && !(entry.mode & 022);
}

function sameFile(a, b) {
	return b && a.inode === b.inode && a.dev.major === b.dev.major && a.dev.minor === b.dev.minor;
}

export function readAdaptiveState(paths) {
	if (!safeDirectory(paths.state, paths.uid) || !safeFile(lstat(paths.state), paths.uid))
		return null;
	// The shell reads one complete line. Keep the same record format so
	// the installed PTR path and rollback app see this writer's decisions.
	const line = readfile(paths.state, STATE_BYTES + 1);
	if (type(line) != 'string' || length(line) > STATE_BYTES || index(line, '\n') != length(line) - 1)
		return null;
	let state;
	try { state = json(line); } catch (e) { return null; }
	if (type(state?.duration_ms) != 'int' || state.duration_ms < 0 ||
	    type(state.limit) != 'int' || state.limit < 1 || state.limit > MAX_LINES ||
	    index(['cold', 'cool', 'warm', 'hot'], state.bucket) < 0 ||
	    type(state.completed_cs) != 'int' || state.completed_cs <= 0)
		return null;
	const estimate = state.recovery_limit;
	state.recovery_limit = type(estimate) == 'int' && estimate >= 0 && estimate <= MAX_LINES ? estimate : 0;
	return state;
};

function openLock(paths) {
	if (!safeDirectory(paths.lock, paths.uid))
		return null;
	let entry = lstat(paths.lock);
	if (!entry) {
		open(paths.lock, 'wx', 0600)?.close();
		entry = lstat(paths.lock);
	}
	if (!safeFile(entry, paths.uid))
		return null;
	const lock = open(paths.lock, 'r+');
	if (!lock || !sameFile(entry, stat('/proc/self/fd/' + lock.fileno()))) {
		lock?.close();
		return null;
	}
	// Keep the shipped shell's last-writer-wins behavior on a busy lock.
	lock.lock('xn');
	if (!sameFile(entry, lstat(paths.lock))) {
		lock.close();
		return null;
	}
	return lock;
}

export function recordAdaptiveFeedback(paths, plan, elapsed, pid) {
	if (!adaptiveEnabled(paths) || !safeDirectory(paths.state, paths.uid))
		return;
	const lock = openLock(paths);
	if (!lock)
		return;
	const entry = lstat(paths.state);
	if (!entry || safeFile(entry, paths.uid)) {
		const previous = readAdaptiveState(paths);
		const state = recordPoll(previous, plan, elapsed);
		if (state !== previous) {
			const temp = paths.state + '.native.' + pid;
			const data = sprintf('%J\n', state);
			const file = open(temp, 'wx', 0600);
			if (file) {
				const written = file.write(data) === length(data);
				const closed = file.close();
				if (!written || !closed || readfile(temp, length(data) + 1) !== data || !rename(temp, paths.state))
					unlink(temp);
			}
		}
	}
	lock.close();
};

export function adaptiveTicks() {
	const uptime = readfile('/proc/uptime', 128);
	const digits = type(uptime) == 'string' && match(uptime, /^([0-9]+)\.([0-9][0-9])[[:space:]]/);
	return digits ? int(digits[1], 10) * 100 + int(digits[2], 10) : 0;
};
