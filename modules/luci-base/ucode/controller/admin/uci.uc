// Copyright 2022 Jo-Philipp Wich <jo@mein.io>
// Licensed to the public under the Apache License 2.0.

import { basename, glob } from 'fs';
import { syslog, LOG_WARNING } from 'log';
import { STATUS_NO_DATA, STATUS_PERMISSION_DENIED } from 'ubus';

let last_ubus_error;

const ubus_error_map = [
	200, 'OK',
	400, 'Invalid command',
	400, 'Invalid argument',
	404, 'Method not found',
	404, 'Not found',
	204, 'No data',
	403, 'Permission denied',
	504, 'Timeout',
	500, 'Not supported',
	500, 'Unknown error',
	503, 'Connection failed',
	500, 'Out of memory',
	400, 'Parse error',
	500, 'System error',
];

function ubus_call(object, method, args) {
	ubus.error(); // clear previous error

	let res = ubus.call(object, method, args);

	last_ubus_error = ubus.error(true);

	return res ?? !last_ubus_error;
}

function ubus_state_to_http(err) {
	let code = ubus_error_map[(err << 1) + 0] ?? 200;
	let msg  = ubus_error_map[(err << 1) + 1] ?? 'OK';

	http.status(code, msg);

	if (code != 204) {
		http.prepare_content('text/plain');
		http.write(msg);
	}
}

// A UCI hook lets a package act on changes once they are confirmed, for example
// to clean up after a deleted section. It is installed as
//
//   /usr/share/ucode/luci/uci-hooks/<group>.uc
//
// which is ucode/uci-hooks/<group>.uc in the sources of a LuCI package. <group>
// is the name of an ACL group. The hook only runs for a session with write
// access to this group, there is no other setting for it. The file returns an
// object with two functions:
//
//   prepare(changes)
//     Runs before the changes are applied. They are grouped by configuration,
//     in the format of "ubus call uci changes":
//     { network: [ [ "remove", "vpn" ], [ "set", "lan", "mtu", "1400" ] ] }
//     It must only read, because rpcd can still roll the changes back. Return
//     the data for confirm(), or null if there is nothing to do. The data are
//     kept in a session, so they have to be small, free of secrets and made of
//     plain values, arrays and objects.
//
//   confirm(data)
//     Runs with the data from prepare() after rpcd confirmed the changes, or
//     after "Apply unchecked". It never runs for changes that were rolled back,
//     so this is the place for everything that cannot be undone.
//
// The two functions usually run in different requests. Variables of the file do
// not last until confirm(), and the configuration may be a different one by
// then. Objects of the request like ctx or http are not available. An error
// only ends up in the system log and does not stop the other hooks.
//
// luci-proto-openvpn has an example.
function run_hooks(paths, session, changes, pending) {
	for (let path in paths) {
		const group = replace(basename(path), /\.uc$/, '');

		if (!changes && pending[group] == null)
			continue;

		try {
			if (!ubus.call('session', 'access', {
				ubus_rpc_session: session,
				scope: 'access-group', object: group, function: 'write'
			})?.access)
				continue;

			// Keep the request environment out of the hook and both callbacks.
			const scope = proto({}, global);
			const hook = call(loadfile(path, { raw_mode: true }), null, scope);
			if (type(hook) != 'object' || type(hook.prepare) != 'function' ||
			    type(hook.confirm) != 'function') {
				syslog(LOG_WARNING, 'luci: invalid UCI hook %s', group);
				continue;
			}

			if (changes) {
				const state = call(hook.prepare, hook, scope, changes);
				if (state != null)
					pending[group] = state;
			}
			else {
				call(hook.confirm, hook, scope, pending[group]);
			}
		}
		catch (e) {
			syslog(LOG_WARNING, 'luci: UCI hook %s failed: %s', group, e);
		}
	}
}

function hook_paths() {
	return glob('/usr/share/ucode/luci/uci-hooks/*.uc');
}

function uci_apply(rollback) {
	const paths = hook_paths();
	const pending = {};
	let changes;

	if (!rollback || length(paths)) {
		changes = ubus_call('uci', 'changes', { ubus_rpc_session: ctx.authsession })?.changes;
		if (changes)
			run_hooks(paths, ctx.authsession, changes, pending);
	}

	if (rollback) {
		const timeout = +(config?.apply?.rollback ?? 90) || 0;
		const success = ubus_call('uci', 'apply', {
			ubus_rpc_session: ctx.authsession,
			timeout: max(timeout, 90),
			rollback: true
		});

		if (success) {
			const token = dispatcher.randomid(16);

			const transaction = {
				token,
				session: ctx.authsession,
				timeout: time() + timeout
			};

			if (length(pending))
				transaction.pending = pending;

			ubus.call('session', 'set', {
				ubus_rpc_session: '00000000000000000000000000000000',
				values: { rollback: transaction }
			});

			return token;
		}

		return null;
	}
	else {
		for (let config in changes)
			if (!ubus_call('uci', 'commit', { ubus_rpc_session: ctx.authsession, config }))
				return false;

		const success = ubus_call('uci', 'apply', {
			ubus_rpc_session: ctx.authsession,
			rollback: false
		});

		// After explicit commits rpcd normally has no changes left to apply.
		if (length(pending) && (success || last_ubus_error == STATUS_NO_DATA))
			run_hooks(paths, ctx.authsession, null, pending);

		return success;
	}
}

function uci_confirm(token) {
	const data = ubus.call('session', 'get', {
		ubus_rpc_session: '00000000000000000000000000000000',
		keys: [ 'rollback' ]
	})?.values?.rollback;

	if (type(data?.token) != 'string' || type(data?.session) != 'string' ||
	    type(data?.timeout) != 'int' || data.timeout < time()) {
		last_ubus_error = STATUS_NO_DATA;

		return false;
	}

	if (token != data.token) {
		last_ubus_error = STATUS_PERMISSION_DENIED;

		return false;
	}

	if (!ubus_call('uci', 'confirm', { ubus_rpc_session: data.session }))
		return false;

	ubus_call('session', 'set', {
		ubus_rpc_session: '00000000000000000000000000000000',
		values: { rollback: {} }
	});

	if (length(data.pending))
		run_hooks(hook_paths(), data.session, null, data.pending);

	return true;
}


return {
	action_apply_rollback: function() {
		const token = uci_apply(true);

		if (token) {
			http.prepare_content('application/json; charset=UTF-8');
			http.write_json({ token });
		}
		else {
			ubus_state_to_http(last_ubus_error);
		}
	},

	action_apply_unchecked: function() {
		uci_apply(false);
		ubus_state_to_http(last_ubus_error);
	},

	action_confirm: function() {
		uci_confirm(http.formvalue('token'));
		ubus_state_to_http(last_ubus_error);
	},

	action_revert: function() {
		for (let config in ubus_call('uci', 'changes', { ubus_rpc_session: ctx.authsession })?.changes)
			if (!ubus_call('uci', 'revert', { ubus_rpc_session: ctx.authsession, config }))
				break;

		ubus_state_to_http(last_ubus_error);
	}
};
