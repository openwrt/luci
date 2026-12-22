// SPDX-License-Identifier: Apache-2.0
import { lstat, mkdir, open } from 'fs';

// The two pools share the existing slot paths with in-flight requests.
// Never replace a slot inode. Children inherit the open description.
function privateEntry(path, kind, mode, uid) {
	const entry = lstat(path);
	return entry?.type == kind && entry.uid == uid && entry.gid == uid &&
		entry.mode == mode && (kind != 'file' || entry.nlink == 1);
}

export function acquire(pool) {
	if (!lstat(pool))
		mkdir(pool, 0700);
	if (!privateEntry(pool, 'directory', 0700, 0))
		return { error: 'poll_admission_unavailable' };

	const slots = [pool + '/slot-one', pool + '/slot-two'];
	for (let path in slots) {
		if (!lstat(path))
			open(path, 'wx', 0600)?.close();
		if (!privateEntry(path, 'file', 0600, 0))
			return { error: 'poll_admission_unavailable' };
	}

	for (let path in slots) {
		const file = open(path, 'r');
		if (!file)
			return { error: 'poll_admission_unavailable' };
		if (file.lock('xn'))
			return { file };
		file.close();
	}

	return { error: 'poll_busy' };
};
