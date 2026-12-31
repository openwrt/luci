// The studio survives input disconnects. Every publisher gets a new session
// and decoder state. Editing a target retires only that target.
import * as fs from 'fs';
import * as loop from 'uloop';
import { check, millis, compact, atomic, config, profile, kind, problem } from 'consolelive.core';
import { serveJSON } from 'consolelive.stream';
import { target } from 'consolelive.target';
import { source } from 'consolelive.flv';

const MAX = 8;

export function studio(options, dispatch) {
	let work = options.work, local = options.mode == 'http';
	let state = { work, targets: {}, grace: 15, sessions: 0, events: [], previous: {},
		httpError: false, inputError: '', error: '', last: {}, closing: false };
	let server, timer, retry, updated = 0, saved;

	function event(status, name, error) {
		unshift(state.events, { at: time(), id: name || '', state: status, error: error || '' });
		if (length(state.events) > 20)
			pop(state.events);
	}

	function online() {
		return !!state.source?.online();
	}

	function connected() {
		state.sessions++;
		state.last = {};
		state.inputError = '';
		event('input_started');
		for (let item in values(state.targets))
			item.connected();
	}

	function lost() {
		state.exclusive = null;
		event('input_lost');
		for (let item in values(state.targets)) {
			if (item.name == state.once)
				item.pause();
			item.lost();
		}
	}

	function live(item) {
		if (state.exclusive === item.name) {
			state.exclusive = null;
			for (let peer in values(state.targets))
				if (peer !== item && peer.wanted)
					peer.pause();
		}
	}

	function reconcile(settings) {
		let main = settings.main, valid = {}, count = 0, bad = false;
		let grace = int(main.grace ?? '15', 10);
		state.grace = grace == grace ? min(90, max(0, grace)) : 15;
		if (main.mode == 'studio' && main.enabled === '1' && main.approved === '1' && main.publisher) {
			for (let name, item in settings) {
				if (item['.type'] != 'target')
					continue;
				count++;
				if (!profile(name) || length(keys(valid)) >= MAX) {
					bad = true;
					continue;
				}
				valid[name] = {};
				for (let key, value in item)
					if (substr(key, 0, 1) != '.')
						valid[name][key] = value;
			}
		}
		state.error = bad || count > MAX ? 'profiles' : '';
		for (let name in keys(state.targets)) {
			let item = state.targets[name];
			if (name === state.once || (!item.retiring && compact(valid[name]) === compact(item.options)))
				continue;
			if (name === state.exclusive)
				state.exclusive = null;
			if (!item.retiring)
				item.retire();
			if (!item.finished)
				continue;
			if (item.account && !item.owned && !fs.access(item.journal)) {
				let next = settings[name] || {};
				if (next.kind != 'bili' || next.bili_client !== item.options.bili_client ||
				    next.bili_secret !== item.options.bili_secret || next.redirect !== item.options.redirect)
					fs.unlink(item.account.path);
			}
			delete state.previous[name];
			delete state.targets[name];
		}
		for (let name, item in valid)
			if (!state.targets[name])
				state.targets[name] = target(state, name, item, dispatch);
	}

	function report() {
		let rows = [], once = state.last;
		for (let name, item in state.targets) {
			let row = item.view();
			if (name === state.once) {
				if (item.retiring)
					continue;
				once = {};
				for (let key in [ 'service_ref', 'revision', 'state', 'error' ])
					if (exists(row, key))
						once[key] = row[key];
				if (item.ending)
					once.state = 'closing';
				else if (!item.owned && (row.state == 'error' || row.state == 'paused')) {
					state.last = once = row.state == 'error' ? once : {};
					item.retire();
				}
				continue;
			}
			let marker = row.state + ':' + (row.error || '');
			if (state.previous[name] !== marker) {
				event(row.state, name, row.error);
				state.previous[name] = marker;
			}
			push(rows, row);
		}
		if (state.once && state.targets[state.once]?.finished) {
			delete state.targets[state.once];
			state.once = null;
		}
		if (local && !length(keys(once))) {
			fs.unlink(work + '/studio');
			return;
		}
		let orphans = [];
		for (let path in fs.glob(work + '/owned-*.json') || []) {
			let name = substr(fs.basename(path), 6, -5);
			if (!state.targets[name] && profile(name))
				push(orphans, name);
		}
		let input = online();
		let data = { active: !local, once, input, sessions: state.sessions,
			http_error: state.httpError, input_error: state.inputError,
			error: state.error, targets: rows, closing: orphans,
			switch: state.exclusive || '', updated: time(), events: state.events,
			input_kbps: input ? state.source.kbps() : 0,
			publisher: input ? state.source.session : '' };
		atomic(work + '/studio', compact(data));
		return data;
	}

	function broadcast(ref, revision, value) {
		check(options.redirect && online() && state.source.session === revision, 'stale');
		check(!state.once && !state.exclusive && !state.error && length(keys(state.targets)) < MAX, 'busy');
		for (let item in values(state.targets))
			check(item.service !== ref || (!item.wanted && !item.owned), 'busy');
		let req;
		try { req = json(value); }
		catch (_) { die('config'); }
		check(match(ref, /^[0-9a-f]{24}$/) && type(req) == 'object' && length(keys(req)) == 3 &&
		      req.approved === true && type(req.port) == 'int' && req.port >= 1024 && req.port <= 65535, 'config');
		let name = 'once-' + ref;
		let item = target(state, name, { kind: 'external', enabled: '1', service_ref: ref,
			broker: 'http://127.0.0.1:' + req.port, broker_key: req.key }, dispatch);
		check(!item.setup, item.setup);
		state.last = {};
		state.once = name;
		state.targets[name] = item;
		report();
		return { revision: item.revision };
	}

	function command(data) {
		check(!state.closing, 'busy');
		let name = data.profile, action = data.action, value = data.value ?? '';
		check(type(name) == 'string' && type(action) == 'string' && type(value) == 'string' &&
		      length(value) <= 8192 && index(name, '\0') < 0, 'action');
		if (action == 'broadcast')
			return broadcast(name, data.revision, value);
		if (action == 'end_broadcast') {
			let item = state.targets[state.once];
			check(state.once === 'once-' + name && item?.revision === data.revision, 'stale');
			item.pause();
			report();
			return {};
		}
		let item = state.targets[name];
		check(item && name !== state.once && data.revision === item.revision, 'stale');
		check(!exists(data, 'login_revision') || data.login_revision === item.loginRevision, 'stale');
		if (action == 'only' && item.state == 'sending' && item.output && item.sending() &&
		    millis() - item.output.last < 6000) {
			state.exclusive = name;
			live(item);
			return {};
		}
		let result = item.command(action, value);
		if (action == 'only')
			state.exclusive = name;
		else if (index([ 'stop', 'start', 'stage', 'retry' ], action) >= 0)
			state.exclusive = null;
		return result;
	}

	function input() {
		if (state.closing)
			return;
		state.source = source(options, {
			preview: success => { state.httpError = !success; },
			online: connected, offline: lost,
			done: error => {
				state.source = null;
				if (state.closing)
					return;
				if (error) {
					state.inputError = error;
					if (state.events[0]?.error !== error)
						event('input_error', '', error);
					atomic(work + '/last_error', time() + '\n');
				}
				retry = loop.timer(2000, input);
			}
		});
		state.source.start();
	}

	function tick() {
		let now = millis();
		if (!local && !state.closing && now >= updated) {
			updated = now + 2000;
			try { reconcile(config()); }
			catch (_) { state.error = 'uci'; }
		}
		let done = true;
		for (let item in values(state.targets)) {
			item.step();
			if (!item.finished)
				done = false;
		}
		if (state.closing && done) {
			timer?.cancel();
			for (let file in [ 'studio', 'progress', 'session', 'http' ])
				fs.unlink(work + '/' + file);
			state.done();
		}
		else if (!state.closing && now >= (saved || 0)) {
			saved = now + 1000;
			report();
		}
	}

	function start(done) {
		state.done = done;
		server = serveJSON(work + '/control.sock', (data, reply) => {
			try { reply({ ok: true, ...command(data) }); }
			catch (e) { reply({ ok: false, error: kind(problem(e, 'action')) }); }
		});
		input();
		timer = loop.interval(250, tick);
		tick();
	}

	function close() {
		if (state.closing)
			return;
		state.closing = true;
		server?.close();
		retry?.cancel();
		state.source?.close();
		for (let item in values(state.targets))
			item.retire();
		tick();
	}

	state.live = live;
	state.online = online;
	state.report = report;
	state.reconcile = reconcile;
	state.command = command;
	state.connected = connected;
	state.lost = lost;
	state.start = start;
	state.close = close;
	return state;
};
