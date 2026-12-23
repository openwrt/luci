import * as fs from 'fs';
import * as loop from 'uloop';
import { check, config, millis, profile, kind, errorCode, problem, atomic } from 'consolelive.core';
import { localNetwork } from 'consolelive.ingest';
import { irc } from 'consolelive.irc';
import { provider } from 'consolelive.platforms';
import { client } from 'consolelive.api';
import { pid } from 'consolelive.process';
import { session, ticket } from 'consolelive.bili';
import { publisher, external, bridge, panelInput } from 'consolelive.comments';

function accountError(error) {
	let reason = kind(error);
	if (reason == 'oauth')
		return 'login';
	if (index([ 'platform', 'address', 'response' ], reason) >= 0 ||
	    (reason == 'http' && index([ 401, 403 ], errorCode(error)) >= 0))
		return 'permission';
	return index([ 'config', 'login', 'restricted', 'offline', 'wrong_room', 'permission', 'ended',
		'connection_ended', 'waiting' ], reason) >= 0 ? reason : 'reconnect';
}

export function official(work, name, current, events, hooks) {
	let read = hooks?.config || config, transport = hooks?.session || session;
	let timer, stream, job, connect, stopped = false;
	function account() {
		let settings = read(), main = settings.main, opts = settings[name];
		check(profile(name) && main.bili_chat === '1' && main.bili_profile === name &&
		      main.enabled === '1' && main.approved === '1' && main.publisher &&
		      opts?.['.type'] == 'target' && opts.kind === 'bili', 'config');
		let providerInfo = provider(work, name, opts);
		check(providerInfo.authorized(), 'login');
		return { grant: providerInfo, call: client(work, name, opts, false, hooks?.dispatch) };
	}

	function reconnect(error) {
		if (stopped)
			return;
		let status = accountError(error);
		events.notify(status);
		if (index([ 'config', 'permission', 'restricted', 'wrong_room', 'waiting' ], status) < 0)
			timer = loop.timer(status == 'reconnect' || status == 'login' ? 15000 : 45000, connect);
	}

	connect = () => {
		if (stopped)
			return;
		events.notify('connecting');
		let info;
		try { info = account(); }
		catch (e) { return reconnect(problem(e, 'config')); }
		let id = info.grant.session();
		function valid() {
			check(!stopped && publisher(work) === current, 'waiting');
			check(id && info.grant.authorized() && info.grant.session() === id, 'login');
		}
		job = info.call('chat', { session: id }, (err, result) => {
			if (stopped)
				return;
			if (err)
				return reconnect(err);
			try {
				valid();
				let details = ticket(result.info, result.room, result.conn, false);
				stream = transport(details, {
					valid, done: reconnect,
					ready: () => events.notify('ready'),
					emit: events.emit,
					heartbeat: (conn, next) => {
						let active = account();
						check(!active.grant.expected || active.grant.expected === result.room, 'wrong_room');
						check(active.grant.binding === info.grant.binding && active.grant.session() === id, 'login');
						job = active.call('beat', { session: id, conn }, next);
					}
				});
			}
			catch (e) { reconnect(problem(e, 'permission')); }
		});
	};

	connect();
	return { close: () => {
		stopped = true;
		timer?.cancel();
		stream?.close();
		job?.stop();
	} };
};

export function serve(work, opts, host, subnet) {
	let local, panel, ingest, app, account, timer, generation, configError;
	check(opts.enabled === '1' && opts.approved === '1' && opts.publisher, 'config');
	atomic(work + '/chat_pid', pid + '\n');
	if (opts.ps5_chat === '1' && opts.ps5_redirect === '1') {
		localNetwork(host, subnet, opts.publisher);
		local = irc(host, opts.publisher, (status, count) => {
			atomic(work + '/irc', status + ' ' + count + '\n');
			if (!count && app?.sent) {
				app.sent = false;
				app.report();
			}
		});
	}
	app = bridge(work, opts, local);
	if (local) {
		try { panel = panelInput(work + '/ps5.sock', app.panel); }
		catch (_) {}
		local.start();
	}
	if (opts.ext_chat === '1') {
		try { ingest = external(opts.ext_chat_key, app.ingest); }
		catch (_) { configError = true; }
	}

	function tick() {
		let current = publisher(work);
		if (generation !== current || current !== app.session) {
			account?.close();
			account = null;
			generation = current;
			app.reset(current);
			if (current && opts.bili_chat === '1')
				account = official(work, opts.bili_profile, current, app);
		}
		if (configError && opts.bili_chat !== '1')
			app.notify('config');
		app.tick(millis());
	}
	tick();
	timer = loop.interval(1000, tick);
	return { close: () => {
		timer.cancel();
		account?.close();
		ingest?.close();
		panel?.close();
		local?.close();
		app.reset(null);
		for (let file in [ 'chat_pid', 'chat', 'comments', 'irc' ])
			fs.unlink(work + '/' + file);
	} };
};
