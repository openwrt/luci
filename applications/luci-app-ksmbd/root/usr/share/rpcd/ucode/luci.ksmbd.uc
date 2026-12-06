'use strict';

import { readfile } from 'fs';

const PWDDB_PATH = '/etc/ksmbd/ksmbdpwd.db';
const ADDUSER_BIN = '/usr/sbin/ksmbd.adduser';

const validUsername = u =>
	type(u) == 'string' && length(u) >= 1 && length(u) <= 47 &&
	substr(u, 0, 1) != '-' && !match(u, /[[:cntrl:][:space:]:]/);

const validPassword = p =>
	type(p) == 'string' && length(p) >= 1 && length(p) <= 128 && index(p, '\x00') == -1;

function runAdduser(argv) {
	let rc = system([ ADDUSER_BIN, ...argv ]);
	return rc ? { error: 'ksmbd.adduser failed', code: rc } : { success: true };
}

const methods = {
	listUsers: {
		args: {},
		call: () => {
			let lines = split(trim(readfile(PWDDB_PATH) || ''), '\n');
			return { users: filter(map(lines, line => split(line, ':')[0]), length) };
		}
	},
	setUser: {
		args: { username: 'str', password: 'str' },
		call: req => (validUsername(req.args?.username) && validPassword(req.args?.password))
			? runAdduser([ '-p', req.args.password, req.args.username ])
			: { error: 'Invalid username or password' }
	},
	deleteUser: {
		args: { username: 'str' },
		call: req => validUsername(req.args?.username)
			? runAdduser([ '-d', req.args.username ])
			: { error: 'Invalid username' }
	}
};

return { 'luci.ksmbd': methods };
