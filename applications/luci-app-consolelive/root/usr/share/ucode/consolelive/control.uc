// Write only the selected fields. Never put credentials in process arguments.
import { command as invoke } from 'consolelive.descriptors';
import * as fs from 'fs';
import { cursor } from 'uci';
import { chatKey } from 'consolelive.core';
import { exchange, qr } from 'consolelive.ipc';

const work = '/var/run/consolelive';

export function volume(level) {
	return type(level) == 'int' && level >= 50 && level <= 300 && level % 10 == 0;
};

function fail(code) {
	return { ok: false, error: code };
}

function update(delta, level, offer) {
	// Ignore uncommitted edits in other LuCI sessions. Do not apply or
	// overwrite an unrelated form, including changes staged by the CLI.
	for (let path in [ '/tmp/.uci/consolelive', ...fs.glob('/var/run/rpcd/uci-*/consolelive') ])
		if (fs.stat(path)?.size)
			return fail('pending');

	let uci = cursor('/etc/config', delta);
	let current = uci.get_all('consolelive', 'main');
	if (!current)
		return fail('save');
	let fields = {};
	if (offer) {
		for (let name in [ 'enabled', 'approved', 'ps5_redirect' ])
			if (current[name] !== '1')
				return fail('disabled');
		if ((current.ext_chat_ref && current.ext_chat_ref !== offer.ref) ||
		    (current.ext_chat_key && current.ext_chat_key !== offer.key))
			return fail('conflict');
		fields = { ext_chat: '1', ps5_chat: '1', ext_chat_key: offer.key, ext_chat_ref: offer.ref };
		if (!current.ext_chat_ref || !current.ext_chat_key)
			fields.ps5_names = '0';
	}
	else {
		fields.volume = '' + level;
	}

	let changed = false;
	for (let name, value in fields) {
		if (current[name] === value)
			continue;
		if (!uci.set('consolelive', 'main', name, value))
			return fail('save');
		changed = true;
	}
	if (changed && !uci.commit('consolelive'))
		return fail('save');
	let stored = cursor('/etc/config', delta).get_all('consolelive', 'main');
	for (let name, value in fields)
		if (stored?.[name] !== value)
			return fail('save');
	if (!offer)
		return { ok: true, level };
	if (!invoke([ '/etc/init.d/consolelive', 'reload' ], null, 0, 10000))
		return fail('unavailable');
	return { ok: true };
}

export function configure(method, data) {
	let pair = method == 'pair_chat';
	if (pair ? (data.approved !== true || type(data.ref) != 'string' ||
	            !match(data.ref, /^[a-f0-9]{24}$/) || !chatKey(data.key)) : !volume(data.level))
		return fail('invalid');

	fs.mkdir(work, 0700);
	let info = fs.lstat(work);
	if (info?.type != 'directory' || (info.mode & 0077))
		return fail('unavailable');
	let lock = fs.open(work + '/chat-pair.lock', 'a', 0600);
	if (!lock || !lock.lock('x'))
		return fail('unavailable');
	let delta = fs.mkdtemp(work + '/changes.XXXXXX');
	let result = fail('save');
	if (delta) {
		try {
			result = update(delta, data.level, pair ? data : null);
		}
		catch (e) {
			result = fail('unavailable');
		}
		fs.unlink(delta + '/consolelive');
		fs.rmdir(delta);
	}
	lock.close();
	return result;
};

export function command(method, data) {
	let account = method == 'account';
	let path = work + (account ? '/accounts.sock' : '/control.sock');
	if (account && !fs.access('/usr/libexec/consolelive-accounts'))
		return fail('missing');
	if (account && data.action == 'list' && fs.stat(path)?.type != 'socket')
		return { ok: true, running: false, accounts: [] };

	let request = {};
	for (let name in [ 'action', 'profile', 'revision', 'value' ]) {
		request[name] = data[name] ?? '';
		if (type(request[name]) != 'string')
			return fail('invalid');
	}
	let result = exchange(path, request, 32768);
	if (request.action == 'show' && result.ok && result.link)
		result.qr = qr(result.link);
	return result;
};
