'use strict';

import { mkdtemp, popen, readfile, rmdir, unlink, writefile } from 'fs';
import { cursor } from 'uci';

const PWDDB_PATH = '/etc/ksmbd/ksmbdpwd.db';
const ADDUSER_BIN = '/usr/sbin/ksmbd.adduser';

const validUsername = u =>
	type(u) == 'string' && length(u) >= 1 && length(u) <= 47 &&
	substr(u, 0, 1) != '-' && !match(u, /[[:cntrl:][:space:]:]/);

const validPassword = p =>
	type(p) == 'string' && length(p) >= 1 && length(p) <= 128 && index(p, '\x00') == -1;

function getShareUsers() {
	let ctx = cursor();
	let used = {};

	ctx.foreach('ksmbd', 'share', sec => {
		let raw = (type(sec.users) == 'array') ? join(' ', sec.users) : (sec.users || '');
		for (let u in filter(split(raw, /[\s,]+/), length))
			used[u] = true;
	});

	return keys(used);
}

function getUsers() {
	let lines = split(trim(readfile(PWDDB_PATH) || ''), '\n');
	return filter(map(lines, line => split(line, ':')[0]), length);
}

function runAdduser(argv) {
	let cmd = join(' ', [ ADDUSER_BIN, ...map(argv, a => `'${replace(a, "'", "'\\''")}'`) ]) + ' 2>&1';
	let proc = popen(cmd, 'r');
	if (!proc)
		return { error: 'Failed to execute ksmbd.adduser' };

	let out = trim(proc.read('all') || '');
	let rc = proc.close();

	if (rc != 0) {
		let msg = replace(out, /^\[ksmbd\.adduser\/\d+\]:\s*(ERROR:\s*)?/, '');
		return { error: length(msg) ? msg : 'ksmbd.adduser failed', code: rc };
	}

	return { success: true };
}

const methods = {
	listUsers: {
		args: {},
		call: () => ({ users: getUsers() })
	},
	setUser: {
		args: { username: 'str', password: 'str' },
		call: req => {
			let u = req.args?.username, p = req.args?.password;
			if (!validUsername(u) || !validPassword(p))
				return { error: 'Invalid username or password' };

			let flag = (index(getUsers(), u) >= 0) ? '-u' : '-a';
			return runAdduser([ flag, u, '-p', p ]);
		}
	},
	deleteUser: {
		args: { username: 'str', force: true },
		call: req => {
			let u = req.args?.username;
			if (!validUsername(u))
				return { error: 'Invalid username' };

			if (!req.args?.force && index(getShareUsers(), u) >= 0)
				return { error: `User '${u}' is still used in a share` };

			let dir = mkdtemp('/tmp/.ksmbd-delete.XXXXXX');
			if (!dir)
				return { error: 'Failed to create temporary directory' };

			let path = `${dir}/ksmbd.conf`;
			let res = writefile(path, '#\n')
				? runAdduser([ '-C', path, '-d', u ])
				: { error: 'Failed to write temporary config file' };

			unlink(path);
			rmdir(dir);
			return res;
		}
	}
};

return { 'luci.ksmbd': methods };
