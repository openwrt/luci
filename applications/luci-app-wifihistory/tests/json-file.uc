'use strict';

import { readfile, writefile, symlink, lstat, unlink } from 'fs';
import { save_file } from 'wifihistory.json-file';

const ROOT = ARGV[0];
const FILE = ROOT + '/usb/history.json';
const TMP = FILE + '.tmp';
const OUTSIDE = ROOT + '/outside';

function check(condition, message) {
	if (!condition) {
		warn('FAIL: ' + message + '\n');
		exit(1);
	}
}

function read_json(path) {
	let content = readfile(path);
	return content == null ? null : json(content);
}

/* 1. Plain save creates a regular file and leaves no temporary file. */
check(save_file(FILE, { a: 1 }), 'plain save failed');
check(lstat(FILE)?.type == 'file', 'saved file is not a regular file');
check(read_json(FILE)?.a == 1, 'saved file has wrong content');
check(lstat(TMP) == null, 'temporary file left behind');

/* 2. A stale regular temporary file is replaced. */
check(writefile(TMP, 'stale') != null, 'cannot write stale temporary file');
check(save_file(FILE, { b: 2 }), 'save with stale temporary file failed');
check(read_json(FILE)?.b == 2, 'stale temporary file was not replaced');

/* 3. A symlink at the temporary name is not followed. */
check(writefile(OUTSIDE, 'original') != null, 'cannot write outside file');
check(symlink(OUTSIDE, TMP), 'cannot create symlink');
check(save_file(FILE, { c: 3 }), 'save with symlinked temporary file failed');
check(readfile(OUTSIDE) == 'original', 'symlink target was overwritten');
check(lstat(FILE)?.type == 'file', 'saved file was replaced by a symlink');
check(read_json(FILE)?.c == 3, 'saved file has wrong content');

/* 4. A dangling symlink is not followed either. */
unlink(OUTSIDE);
check(symlink(OUTSIDE, TMP), 'cannot create dangling symlink');
check(save_file(FILE, { d: 4 }), 'save with dangling symlink failed');
check(lstat(OUTSIDE) == null, 'dangling symlink target was created');
check(read_json(FILE)?.d == 4, 'saved file has wrong content');

print('json-file tests passed\n');
