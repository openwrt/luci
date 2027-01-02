// SPDX-License-Identifier: Apache-2.0
'use strict';

import { lstat, mkdir, open, stat } from 'fs';

// A live transaction owner holds one private directory open. Keep both
// inodes across calls. No PID, cleanup timer or inherited hook lock.
function trusted(entry) {
	return entry?.type === 'directory' && entry.uid === 0 &&
		entry.gid === 0 && entry.mode === 0700;
}

function same(entry, observed) {
	return trusted(observed) && observed.inode === entry.inode &&
		observed.dev.major === entry.dev.major && observed.dev.minor === entry.dev.minor;
}

return function(action) {
	if (action !== 'enable' && action !== 'disable')
		return null;
	const parent = lstat('/var/run');
	if (parent?.type !== 'directory' || parent.uid !== 0 || (parent.mode & 022))
		return null;
	const path = action === 'enable'
		? '/var/run/fwlive-wan-enable' : '/var/run/fwlive-wan-disable';
	if (!lstat(path))
		mkdir(path, 0700);
	const entry = lstat(path);
	if (!trusted(entry))
		return null;

	// Linux flock supports directories. 'e' requests O_CLOEXEC before
	// system() starts the reload shell, unlike inherited poll slots.
	const slot = open(path, 're');
	if (!slot)
		return null;
	if (slot.lock('xn') && same(entry, stat('/proc/self/fd/' + slot.fileno())) &&
	    same(entry, lstat(path)))
		return slot;
	slot.close();
	return null;
};
