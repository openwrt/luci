// SPDX-License-Identifier: Apache-2.0

'use strict';

// Deletes the generated keys and the raw configuration of an OpenVPN interface
// after the interface was deleted. luci-base describes how UCI hooks work in
// ucode/controller/admin/uci.uc.
//
// prepare() notes the names of the interfaces that are about to go. Only then
// the saved configuration still tells that they use OpenVPN. confirm() deletes
// their files, except those that the configuration still refers to. In case of
// doubt the files stay.

import { basename, error, lsdir, lstat, readfile, rmdir, stat, unlink } from 'fs';
import { cursor } from 'uci';
import { openvpn_dir, keytypes, is_valid_iface, key_dir } from 'luci.openvpn';

// Loads a saved configuration, or returns false if it cannot be trusted.
function load_config(uci, config) {
	if (!uci.load(config))
		return false;

	// A local, uncommitted UCI change could hide a live reference.
	const changes = uci.changes(config);
	if (changes == null || length(changes[config])) {
		uci.unload(config);
		return false;
	}

	return true;
}

function prepare(changes) {
	// A change with two elements removes a whole section, not just an option.
	const removed = filter(changes.network ?? [], c => c[0] == 'remove' && length(c) == 2);
	if (!length(removed))
		return null;

	const uci = cursor();
	if (!load_config(uci, 'network'))
		return null;

	const names = [];
	for (let change in removed) {
		const name = change[1];
		if (!(name in names) && is_valid_iface(name) && uci.get('network', name) == 'interface' &&
		    uci.get('network', name, 'proto') == 'openvpn')
			push(names, name);
	}
	uci.unload('network');

	return length(names) ? names : null;
}

// References are compared without their directory, because a raw configuration
// can use relative paths. The name of another interface can end with this one,
// so "vpn_config.cfg" must not be found in "myvpn_config.cfg".
function is_used(file, used) {
	const parts = split(used, basename(file));

	for (let i = 0; i < length(parts) - 1; i++)
		if (!match(substr(parts[i], -1), /[a-zA-Z0-9_-]/))
			return true;

	return false;
}

// Deletes only files with the names that LuCI gives them. Directories with
// anything else in them stay, rmdir() does not remove them.
function remove_files(name, used) {
	const dir = `${openvpn_dir}/${name}`;
	if (lstat(dir)?.type != 'directory')
		return;

	function remove(file) {
		if (lstat(file)?.type == 'file' && !is_used(file, used))
			unlink(file);
	}

	remove(`${dir}/${name}_config.cfg`);

	for (let kt in keytypes) {
		const path = key_dir(name, kt);
		if (lstat(path)?.type != 'directory')
			continue;

		const prefix = `${name}_${kt}_`;
		const pattern = kt == 'tls-crypt-v2-client' ? /^[0-9]+-.+$/ : /^[0-9]+\.key$/;
		for (let entry in lsdir(path)) {
			if (index(entry, prefix) == 0 && match(substr(entry, length(prefix)), pattern))
				remove(`${path}/${entry}`);
		}

		rmdir(path);
	}

	rmdir(dir);
}

// A missing file has no references. On other errors keep the files.
function missing() {
	return error() == 'No such file or directory';
}

// Adds all values of a configuration and the contents of its raw configurations
// to refs. Returns false if one of them exists but cannot be read.
function collect_refs(uci, config, refs) {
	let readable = true;

	uci.foreach(config, null, (s) => {
		for (let key, value in s) {
			if (substr(key, 0, 1) == '.')
				continue;

			if (type(value) == 'string')
				push(refs, value);
			else if (type(value) == 'array')
				push(refs, ...value);
		}

		if ((config == 'network' ? s.proto : s['.type']) != 'openvpn' ||
		    type(s.config) != 'string' || !length(s.config))
			return;

		const info = stat(s.config);
		if (!info && missing())
			return;

		const raw = info?.type == 'file' ? readfile(s.config) : null;
		if (raw == null)
			readable = false;
		else
			push(refs, raw);
	});
	uci.unload(config);

	return readable;
}

function confirm(names) {
	const uci = cursor();
	if (!load_config(uci, 'network'))
		return;

	// An interface with the same name may exist again by now.
	const deleted = filter(names, name => is_valid_iface(name) && !uci.get('network', name));
	if (!length(deleted)) {
		uci.unload('network');
		return;
	}

	const refs = [];
	if (!collect_refs(uci, 'network', refs))
		return;

	// Standalone OpenVPN instances can share the same keys and raw configs.
	if (stat('/etc/config/openvpn')) {
		if (!load_config(uci, 'openvpn') || !collect_refs(uci, 'openvpn', refs))
			return;
	}
	else if (!missing()) {
		return;
	}

	const used = join('\n', refs);
	for (let name in deleted)
		remove_files(name, used);
}

return { prepare, confirm };
