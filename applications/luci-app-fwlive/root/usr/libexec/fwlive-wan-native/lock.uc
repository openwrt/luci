// SPDX-License-Identifier: Apache-2.0
'use strict';

import { mkstemp, open } from 'fs';

// fs gives us strerror() text. Observe the local result on a separate,
// unlinked file. The second description must fail while the first holds
// the lock and succeed after release. Do not cache across acquisitions.
export function contentionText(dir) {
	const owner = mkstemp(dir + '/probe.XXXXXX');
	if (!owner)
		return null;
	const peer = open('/proc/self/fd/' + owner.fileno(), 'r+');
	if (!peer) {
		owner.close();
		return null;
	}
	let message;
	if (owner.lock('xn') && !peer.lock('xn'))
		message = peer.error();
	const released = owner.close();
	const confirmed = released && peer.lock('xn');
	const closed = peer.close();
	return confirmed && closed && type(message) == 'string' && length(message) ? message : null;
};

// Read the original error before any probe I/O. The fs module shares
// its last error across handles. Only an actual lock grants entry.
export function acquire(lock, retries, onRetry, probe) {
	assert(type(retries) == 'int' && retries >= 0 && retries <= 5, 'invalid lock retry budget');
	if (lock.lock('xn'))
		return true;
	if (!retries)
		return false;
	let reason = lock.error();
	const contention = probe();
	if (type(contention) != 'string' || !length(contention))
		return false;
	for (let attempt = 1; attempt <= retries && reason === contention; attempt++) {
		if (onRetry != null)
			onRetry(attempt);
		sleep(1000);
		if (lock.lock('xn'))
			return true;
		reason = lock.error();
	}
	return false;
};
