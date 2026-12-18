// SPDX-License-Identifier: Apache-2.0
import { mkstemp } from 'fs';

const REPLY_BYTES = 4 * 1024 * 1024;
const BLOCK_BYTES = 512; // BusyBox ash ulimit -f units.
const FILE_BLOCKS = REPLY_BYTES / BLOCK_BYTES + 1;
const PUBLISH_MS = 1000;

// Callers pass only trusted, fixed source commands. exec makes the source
// the immediate child supervised by system(). No program receives a path
// to the spool. The extra block makes a capped write distinguishable from
// a successful reply at exactly REPLY_BYTES.
export function captureReply(command, deadline, allowFileLimit, input) {
	const file = mkstemp('fwlive-log-reply');
	if (!file)
		return null;

	const status = system([
		'/bin/busybox', 'ash', '-c',
		'ulimit -f "$1" || exit 1; out=$2; in=$3; shift 3; ' +
		// Reopen the source at offset zero. A buffered seek in the owner
		// can leave the underlying descriptor positioned after the data.
		'if [ "$in" != - ]; then exec <"/proc/self/fd/$in"; fi; exec "$@" >&"$out"',
		'fwlive-log-reply', FILE_BLOCKS, file.fileno(), input ? input.fileno() : '-', ...command
	], deadline);
	if (status !== 0 && !(allowFileLimit && status === 3)) {
		file.close();
		return null;
	}
	if (!file.seek(0, 2)) {
		file.close();
		return null;
	}
	const bytes = file.tell();
	if (type(bytes) != 'int' || bytes < 0 || bytes > REPLY_BYTES || !file.seek(0)) {
		file.close();
		return null;
	}
	return { file, status, bytes };
};

export function publishReply(reply, guardedPublish) {
	// cat reopens the validated spool by its inherited descriptor. Its
	// exit status covers writes and the independent timeout covers a
	// blocked consumer. A failed caller discards its partial capture.
	const fd = reply.file.fileno();
	const command = guardedPublish
		? [...guardedPublish, fd]
		: ['/bin/busybox', 'cat', '/proc/self/fd/' + fd];
	const status = system(command, PUBLISH_MS);
	reply.file.close();
	return status === 0;
};
