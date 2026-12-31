import * as fs from 'fs';
import * as loop from 'uloop';
import { check, millis, profile, randomBytes, readObject, problem, kind, errorCode } from 'consolelive.core';
import { clean } from 'consolelive.text';
import { provider, broker } from 'consolelive.platforms';
import { challenge } from 'consolelive.challenge';
import { exchange } from 'consolelive.ipc';
import { client } from 'consolelive.api';

export function prune(work, settings) {
	for (let path in fs.glob(work + '/oauth-*.json') || []) {
		let name = substr(fs.basename(path), 6, -5);
		if (!profile(name) || fs.access(work + '/owned-' + name + '.json'))
			continue;
		let entry = settings[name], keep = false;
		try {
			keep = entry?.['.type'] == 'target' && entry.kind == 'bili' && provider(work, name, entry).session();
		}
		catch (_) {}
		if (!keep)
			fs.unlink(path);
	}
	let keep = false;
	try { keep = provider(work, '', settings.main, true).session(); }
	catch (_) {}
	if (!keep)
		fs.unlink(work + '/douyin-web.json');
};

function login(work, name, typeName, options, dispatch) {
	let web = typeName == 'douyin_web', api = client(work, name, options, web, dispatch);
	let state = 'idle', revision = hexenc(randomBytes(12)), identity = {}, account, remote, failure;
	let pending, seen, confirmed, supports = false, task, stopped = false;
	try {
		if (web || typeName == 'bili')
			account = provider(work, name, options, web);
		let service = web ? { broker: options.dy_broker, broker_key: options.dy_broker_key } : options;
		if (typeName == 'douyin' || service.broker || service.broker_key)
			remote = broker(service);
	}
	catch (e) {
		failure = problem(e);
		state = 'invalid';
	}

	function locked() {
		return !web && fs.access(work + '/owned-' + name + '.json') === true;
	}

	function summary() {
		let row = { kind: typeName, revision, state, locked: locked(), automatic: !!remote };
		if (account) {
			let saved = account.stored();
			row.expires = saved.expires || 0;
			row.authorized = row.expires > time();
			row.nickname = clean(saved.nickname, 48);
			if (saved.session && saved.session === identity.session)
				for (let field in [ 'room', 'room_title', 'platform' ])
					row[field] = identity[field];
		}
		else {
			if (seen != null) {
				row.device_age = max(0, int((millis() - seen) / 1000));
				row.supports_login = supports;
			}
			if (confirmed)
				row.confirmed_at = confirmed;
		}
		if (pending)
			row.seconds = pending.seconds();
		if (failure) {
			row.error = kind(failure);
			row.code = errorCode(failure);
		}
		return row;
	}

	function finish(error) {
		failure = error == 'cancelled' ? null : error;
		pending = null;
		task = null;
		state = 'idle';
	}

	function inspect() {
		identity = {};
		if (!account) {
			task = api('broker', { op: 'device', id: hexenc(randomBytes(24)) }, (error, data) => {
				if (error || data.state != 'available')
					return finish(error || 'broker_version');
				seen = type(data.seen) == 'int' && data.seen >= 0 ? millis() - data.seen * 1000 : null;
				supports = data.supports_login === true;
				finish(seen == null || data.seen >= 30 ? 'device_offline' : (supports ? null : 'broker_version'));
			});
			return;
		}
		task = api('inspect', {}, (error, room) => {
			if (error || web)
				return finish(error);
			identity = { session: room.session, room: '' + room.room_id, room_title: clean(room.title, 64),
				platform: room.is_streaming ? 'live' : 'offline' };
			finish(room.is_banned ? 'banned' : null);
		});
	}

	function begin() {
		confirmed = null;
		let id = hexenc(randomBytes(24)), links = account?.links(id) || [];
		pending = challenge({
			kind: web ? 'douyin_web' : (account ? 'oauth' : 'device_login'), id,
			api, broker: remote, provider: account, interval: 3000,
			link: links[0], desktop: links[1],
			fields: account ? {} : { label: clean(options.label, 64) || name },
			ready: () => { state = 'pending'; },
			warning: error => { failure = error; },
			done: (error, value) => {
				pending = null;
				if (error || stopped || locked())
					return finish(error || 'owned');
				if (!account) {
					confirmed = time();
					seen = millis();
					supports = true;
					return finish();
				}
				state = 'authorizing';
				failure = null;
				task = api('login', { code: value }, err => {
					identity = {};
					finish(err);
				});
			}
		});
		pending.begin();
	}

	function command(action, value) {
		check(!locked(), 'owned');
		check(state != 'invalid', failure);
		if (index([ 'show', 'submit', 'cancel' ], action) >= 0) {
			check(pending && state == 'pending', 'expired');
			let info = pending.show();
			if (action == 'show')
				return { ...info, kind: typeName };
			if (action == 'submit') {
				try {
					pending.submit(value);
					state = 'authorizing';
				}
				catch (e) {
					if (e.message != 'denied')
						die(problem(e));
					pending.cancel('denied');
				}
			}
			else {
				state = 'cancelling';
				pending.cancel();
			}
			return {};
		}
		check(state == 'idle', 'busy');
		revision = hexenc(randomBytes(12));
		state = 'checking';
		failure = null;
		if (action == 'forget') {
			confirmed = seen = null;
			identity = {};
			supports = false;
			if (account)
				task = api('forget', {}, finish);
			else
				finish();
		}
		else if (action == 'inspect')
			inspect();
		else
			begin();
		return {};
	}

	return { summary, command, revision: () => revision,
		refresh: () => {
			if (account && !web && state == 'idle' && !locked()) {
				let ttl = (account.stored().expires || 0) - time();
				if (ttl > 0 && ttl < 600)
					api('refresh', {}, () => {});
			}
		},
		close: () => {
			stopped = true;
			pending?.cancel();
			task?.stop();
		}
	};
}

export function liveSummary(row) {
	if (!row?.login_revision)
		return { kind: 'bili', state: 'invalid', error: row?.error || 'unavailable' };
	let result = { active: true, revision: row.revision + '.' + row.login_revision,
		locked: !!(row.owned || row.pending_start || index([ 'grant', 'starting', 'closing' ], row.state) >= 0) };
	for (let key in [ 'kind', 'authorized', 'room', 'room_title', 'platform', 'error', 'code' ])
		if (exists(row, key))
			result[key] = row[key];
	if (row.challenge == 'oauth') {
		result.state = 'pending';
		result.seconds = row.login_seconds || 0;
	}
	else
		result.state = index([ 'checking', 'authorizing' ], row.state) >= 0 ? row.state : 'idle';
	return result;
};

export function accounts(work, settings, dispatch) {
	let local = {}, active = {}, labels = {}, main = settings.main;
	let studio = main.enabled == '1' && main.approved == '1' && main.publisher && main.mode == 'studio';
	if (main.dy_client)
		local.douyin_web = login(work, 'douyin_web', 'douyin_web', main, dispatch);
	for (let name, entry in settings) {
		if (entry['.type'] != 'target' || !profile(name) ||
		    index([ 'bili', 'douyin' ], entry.kind) < 0 || length(keys(labels)) >= 8)
			continue;
		let id = 'target:' + name;
		labels[id] = clean(entry.label, 64) || name;
		if (entry.kind == 'bili' && studio)
			active[id] = name;
		else
			local[id] = login(work, name, entry.kind, entry, dispatch);
	}

	function rows() {
		let byName = {};
		if (!length(keys(active)) || fs.stat(work + '/control.sock')?.type != 'socket')
			return byName;
		let data = readObject(work + '/studio', 131072);
		if (data.active && type(data.updated) == 'int' && data.updated >= time() - 12 && data.updated <= time() + 12)
			for (let row in data.targets || [])
				if (row.kind == 'bili')
					byName[row.id] = row;
		return byName;
	}

	function list() {
		let items = [], current = rows();
		for (let id, label in labels) {
			let name = active[id], row;
			if (name) {
				row = liveSummary(current[name]);
				try {
					let saved = provider(work, name, settings[name]).stored();
					row.nickname = clean(saved.nickname, 48);
					row.expires = saved.expires || 0;
				}
				catch (_) {}
			}
			else
				row = local[id].summary();
			push(items, { ...row, profile: id, label });
		}
		if (local.douyin_web)
			push(items, { ...local.douyin_web.summary(), profile: 'douyin_web' });
		return items;
	}

	function command(data) {
		let id = data.profile ?? '', action = data.action, value = data.value ?? '', rev = data.revision ?? '';
		check(type(id) == 'string' && type(action) == 'string' && type(value) == 'string' &&
		      type(rev) == 'string' && length(value) <= 8192, 'action');
		if (action == 'list')
			return { ok: true, running: true, accounts: list() };
		check(index([ 'login', 'inspect', 'forget', 'show', 'submit', 'cancel' ], action) >= 0, 'action');
		check(rev, 'stale');
		let name = active[id];
		if (name) {
			let row = rows()[name], info = liveSummary(row);
			check(info.revision === rev, 'stale');
			check(!info.locked, 'owned');
			if (index([ 'show', 'submit', 'cancel' ], action) >= 0)
				action += '_login';
			return exchange(work + '/control.sock', { action, profile: name, value,
				revision: row.revision, login_revision: row.login_revision }, 32768);
		}
		check(local[id] && local[id].revision() === rev, 'stale');
		return { ok: true, ...local[id].command(action, value) };
	}

	function refresh() {
		for (let item in values(local))
			item.refresh();
	}

	let timer;
	return { command, list, start: () => {
		refresh();
		timer = loop.interval(120000, refresh);
	}, close: () => {
		timer?.cancel();
		for (let item in values(local))
			item.close();
	} };
};
