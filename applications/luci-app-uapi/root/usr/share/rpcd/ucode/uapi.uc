'use strict';

import { popen, stat, readfile, writefile, unlink } from 'fs';
import { cursor } from 'uci';

const TOKEN_CLI = '/usr/bin/uapi-token';
const HANDLER = '/usr/share/uapi/main.uc';
const OPENAPI = '/usr/share/uapi/openapi.json';
const INSECURE_MARKER = '/etc/uapi.insecure';

// The mount point holds the API major of uapi, /api/v4 for uapi 4.x.
const PREFIX_RE = /^\/api\/(v[0-9]+)=\/usr\/share\/uapi\/main\.uc$/;

// No anchors: their meaning at a newline differs between ucode versions.
function valid_name(n) {
	if (type(n) != 'string' || !length(n))
		return false;

	return length(replace(n, /[A-Za-z0-9_]/g, '')) == 0;
}

function shellquote(s) {
	return "'" + replace(`${s}`, "'", "'\\''") + "'";
}

function as_list(v) {
	if (v == null)
		return [];

	if (type(v) == 'array')
		return v;

	return [ v ];
}

function non_empty(v) {
	return filter(as_list(v), (e) => length(`${e}`) > 0);
}

// The first line of a failure is the message of die(). The trace follows it.
function run_cli(cmd) {
	const fd = popen(`${cmd} 2>&1`);
	if (!fd)
		return { code: -1, out: 'Failed to launch uapi-token' };

	const out = trim(fd.read('all'));
	const code = fd.close();

	return { code: code, out: out };
}

function first_line(r) {
	return split(r.out, '\n')[0] || `uapi-token exited ${r.code}`;
}

// uapi reads a token option only when it is a whole integer.
function as_int(v) {
	if (!match(v, /^-?[0-9]+$/))
		return null;

	return int(v);
}

/*
 * A read of the version over HTTP needs a token. The spec that the
 * package installs holds the same version.
 */
function read_version() {
	const raw = readfile(OPENAPI);
	if (!raw)
		return null;

	try {
		const spec = json(raw);
		return spec?.info?.version;
	} catch (e) {
		return null;
	}
}

function token_sections(uci) {
	const tokens = [];
	const now = time();

	uci.foreach('uapi', 'token', (s) => {
		const expires_at = as_int(s.expires_at);

		push(tokens, {
			name: s['.name'],
			scopes: as_list(s.scopes),
			expires_at: expires_at,
			expired: expires_at != null && expires_at <= now,
			allowed_cidrs: as_list(s.allowed_cidrs),
			last_used_at: as_int(s.last_used_at),
			last_used_ip: s.last_used_ip ?? null,
			rate: as_int(s.rate),
			burst: as_int(s.burst)
		});
	});

	return tokens;
}

function api_major(uci) {
	const prefixes = as_list(uci.get('uhttpd', 'main', 'ucode_prefix'));

	for (let p in prefixes) {
		const m = match(p, PREFIX_RE);
		if (m)
			return m[1];
	}

	return null;
}

const methods = {
	get_status: {
		call: function() {
			const uci = cursor();
			const major = api_major(uci);
			const https = uci.get('uhttpd', 'main', 'listen_https');

			const result = {
				installed: !!stat(HANDLER),
				version: read_version(),
				wired: major != null,
				api_major: major,
				token_count: length(token_sections(uci)),
				insecure: !!stat(INSECURE_MARKER),
				https_listen: as_list(https)
			};

			uci.unload('uhttpd');
			uci.unload('uapi');

			return result;
		}
	},

	list_tokens: {
		call: function() {
			const uci = cursor();
			const tokens = token_sections(uci);

			uci.unload('uapi');

			return { tokens: tokens };
		}
	},

	list_scopes: {
		call: function() {
			const fd = popen(`${TOKEN_CLI} scopes 2>/dev/null`);
			if (!fd)
				return { scopes: [] };

			const out = fd.read('all');
			if (fd.close() != 0)
				return { scopes: [] };

			const scopes = [];
			for (let line in split(out, '\n')) {
				const s = trim(line);
				if (length(s))
					push(scopes, s);
			}

			return { scopes: scopes };
		}
	},

	create_token: {
		args: {
			name: 'string',
			scopes: [],
			expires_in_seconds: 0,
			allowed_cidrs: [],
			rate: 0,
			burst: 0
		},
		call: function(req) {
			const name = req.args?.name;
			const scopes = non_empty(req.args?.scopes);
			const cidrs = non_empty(req.args?.allowed_cidrs);
			const expires = +req.args?.expires_in_seconds;
			const rate = +req.args?.rate;
			const burst = +req.args?.burst;

			if (!valid_name(name)) {
				return {
					error: 'Invalid name: must match [A-Za-z0-9_]+ ' +
						'(use underscores, not hyphens)'
				};
			}

			if (!length(scopes))
				return { error: 'At least one scope is required' };

			let cmd = `${TOKEN_CLI} create --name ${shellquote(name)}`;

			for (let s in scopes)
				cmd += ` --scope ${shellquote(s)}`;

			for (let c in cidrs)
				cmd += ` --allowed-cidr ${shellquote(c)}`;

			if (expires > 0)
				cmd += ` --expires-in ${shellquote(expires)}`;

			if (rate > 0)
				cmd += ` --rate ${shellquote(rate)}`;

			if (burst > 0)
				cmd += ` --burst ${shellquote(burst)}`;

			const r = run_cli(cmd);
			if (r.code != 0)
				return { error: first_line(r) };

			// The output holds the bearer, 32 hex digits, and a note.
			const lines = split(r.out, '\n');
			const bearer = filter(lines, (l) => match(l, /^[0-9a-f]{32}$/))[0];
			if (!bearer)
				return { error: first_line(r) };

			return { bearer: bearer, name: name };
		}
	},

	revoke_token: {
		args: { name: 'string' },
		call: function(req) {
			const name = req.args?.name;
			if (!valid_name(name))
				return { error: 'Invalid token name' };

			const r = run_cli(`${TOKEN_CLI} revoke ${shellquote(name)}`);
			if (r.code != 0)
				return { error: first_line(r) };

			return { result: 'OK' };
		}
	},

	set_insecure: {
		args: { enable: false },
		call: function(req) {
			if (req.args?.enable) {
				if (writefile(INSECURE_MARKER, '') == null)
					return { error: `Cannot create ${INSECURE_MARKER}` };
			} else {
				unlink(INSECURE_MARKER);
				if (stat(INSECURE_MARKER))
					return { error: `Cannot remove ${INSECURE_MARKER}` };
			}

			return { result: 'OK', insecure: !!stat(INSECURE_MARKER) };
		}
	}
};

return { 'luci.uapi': methods };
