// SPDX-License-Identifier: Apache-2.0
import { lstat, readfile } from 'fs';

export const REQUEST_LIMIT = 128 * 1024;

// rpcd supplies the session in stdin. Only the clamped window leaves here.
export function authorizePoll(raw, connect, window) {
	const unavailable = { error: 'poll_auth_unavailable' };
	const denied = { error: 'poll_access_denied' };
	if (type(raw) != 'string' || length(raw) > REQUEST_LIMIT)
		return unavailable;
	try {
		const request = json(raw);
		const sid = request?.ubus_rpc_session;
		if (type(sid) != 'string' || length(sid) != 32 ||
		    !match(sid, /^[0-9a-f]{32}$/) || index(sid, chr(0)) >= 0 || sid == '00000000000000000000000000000000')
			return denied;

		const conn = connect();
		if (!conn)
			return unavailable;
		for (let pair in [['fwlive', 'poll'], ['log', 'read']]) {
			const reply = conn.call('session', 'access', {
				ubus_rpc_session: sid, scope: 'ubus', object: pair[0], 'function': pair[1]
			});
			if (reply?.access === false)
				return denied;
			if (reply?.access !== true)
				return unavailable;
		}
		return { lines: window(request.addresses) };
	}
	catch (e) {
		return unavailable;
	}
};

export function matchingFingerprint(app, runtime) {
	for (let path in [app, runtime]) {
		const f = lstat(path);
		if (f?.type != 'file' || f.size != 65)
			return false;
	}
	const value = readfile(app, 66);
	return type(value) == 'string' && length(value) == 65 &&
		match(value, /^[a-f0-9]{64}\n$/) != null && value === readfile(runtime, 66);
};
