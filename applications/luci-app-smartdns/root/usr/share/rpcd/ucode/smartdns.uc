'use strict';

import { basename, dirname, open, realpath, stat } from 'fs';
import { cursor } from 'uci';

const logDir = '/var/log/smartdns';
const maxBytes = 64 * 1024;
const maxLines = 500;

function openLog(write) {
	const uci = cursor();
	const path = uci.get_first('smartdns', 'smartdns', 'log_file') || logDir + '/smartdns.log';
	if (index(path, logDir + '/') != 0)
		return { error: 'invalid' };

	const info = stat(path);
	if (!info)
		return { error: 'missing' };

	const parent = realpath(dirname(logDir));
	const directory = realpath(logDir);
	const resolved = realpath(path);
	if (!parent || directory != parent + '/' + basename(logDir) ||
	    index(resolved ?? '', directory + '/') != 0 ||
	    info.type != 'file' || info.nlink != 1)
		return { error: 'invalid' };

	// Open without truncating and verify the open descriptor before using it.
	const file = open(resolved, write ? 'r+' : 'r');
	if (!file)
		return { error: 'io' };

	const descriptor = '/proc/self/fd/' + file.fileno();
	const opened = stat(descriptor);
	if (realpath(descriptor) != resolved || opened?.type != 'file' || opened.nlink != 1) {
		file.close();
		return { error: 'invalid' };
	}

	return { file, size: opened.size };
}

function readLog() {
	const log = openLog(false);
	if (log.error)
		return log;

	const offset = max(0, log.size - maxBytes);
	if (!log.file.seek(offset)) {
		log.file.close();
		return { error: 'io' };
	}

	let text = log.file.read(maxBytes);
	const failed = log.file.error();
	log.file.close();
	if (failed)
		return { error: 'io' };

	text ??= '';
	const newline = index(text, '\n');
	if (offset && newline >= 0)
		text = substr(text, newline + 1);

	const lines = split(text, '\n');
	const count = length(lines) - (substr(text, -1) == '\n' ? 1 : 0);
	return { log: join('\n', slice(lines, max(0, count - maxLines))) };
}

function clearLog() {
	const log = openLog(true);
	if (log.error)
		return log;

	const cleared = log.file.truncate(0);
	log.file.close();
	return cleared ? { cleared: true } : { error: 'io' };
}

return {
	'luci.smartdns': {
		read_log: { call: readLog },
		clear_log: { call: clearLog }
	}
};
