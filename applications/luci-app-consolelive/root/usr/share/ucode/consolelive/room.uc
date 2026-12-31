// One temporary panel source. Web grants and Open Live projects use
// separate credentials, permissions, origins and message types.
import { check, plain, number, token, equal, url, compact, form, millis, problem } from 'consolelive.core';
import { callback, signed, ROOM, OAUTH, FORM, MEMBER, JSON_TYPE } from 'consolelive.platforms';
import { request } from 'consolelive.http';
import { ticket, session } from 'consolelive.bili';

const OPEN = 'https://live-open.biliapi.com/v2/app/';

export function grant(fields) {
	let client = plain(fields.client, 128, 'invalid'), secret = plain(fields.secret, 512, 'invalid');
	let room = number(fields.room), redirect = plain(fields.redirect, 4096, 'invalid');
	let parts = url(redirect, [ 'https' ], 'invalid');
	check(parts.port == 443 && match(parts.authority, /^[a-zA-Z0-9.-]+(:443)?$/) &&
	      parts.path && index(redirect, '?') < 0);
	let state = token(32);
	let result = { client, secret, room, pending: millis() + 300000, form: (fields.encoding ?? 'form') == 'form' };
	result.login = 'https://account.bilibili.com/pc/account-pc/auth/oauth?' + form({ client_id: client, gourl: redirect, state });
	result.callback = link => {
		check(state && millis() < result.pending && type(link) == 'string', 'callback');
		let code = callback(link, redirect, state);
		state = null;
		return code;
	};
	return result;
};

export function project(fields) {
	let app = int(number(fields.app_id), 10);
	check(app >= 1 && app <= 0x7fffffffffffffff && '' + app === fields.app_id);
	return { app, project: true, room: number(fields.room), client: plain(fields.access_key, 128, 'invalid'),
		secret: plain(fields.access_secret, 512, 'invalid'), code: plain(fields.identity, 256, 'invalid'),
		deadline: millis() + 14400000 };
};

export function connect(auth, code, events, hooks) {
	let fetch = hooks?.request || request, listen = hooks?.listen || session;
	let project = !!auth.project, stopped = false, ending = false, pending = false, stream, game;
	function valid() {
		check(!stopped, 'cancelled');
		check(project ? millis() < auth.deadline : auth.token && auth.expires > time(), 'expired');
	}
	function closeProject() {
		if (ending || pending)
			return;
		ending = true;
		if (!game)
			return events.closed?.();
		let body = compact({ app_id: auth.app, game_id: game });
		try {
			fetch(OPEN + 'end', signed(auth.client, auth.secret, body, '1.0'), body, (err, result) => {
				events.closed?.(err || result?.code !== 0 ? 'close_failed' : null);
			});
		}
		catch (_) { events.closed?.('close_failed'); }
	}
	function done(error) {
		if (stopped)
			return;
		stopped = true;
		stream?.close();
		events.done(error == 'connection_ended' ? 'ended' : error);
		if (project)
			closeProject();
	}

	function send(location, fields, body, next) {
		try {
			fetch(location, fields, body, (error, reply) => {
				if (stopped)
					return;
				try {
					check(!error, error == 'http:401' || error == 'http:403' ? 'permission' : 'upstream');
					check(reply?.code === 0, 'permission');
					check(type(reply.data) == 'object' || (location === OPEN + 'heartbeat' && reply.data == null), 'upstream');
					next(reply.data || {});
				}
				catch (e) { done(problem(e, 'upstream')); }
			});
		}
		catch (e) { done(problem(e, 'upstream')); }
	}

	function api(path, values, next) {
		valid();
		let body = path == 'info' ? null : '';
		if (values)
			body = auth.form ? form(values) : compact(values);
		let headers = signed(auth.client, auth.secret, body);
		headers['Access-Token'] = auth.token;
		headers['Content-Type'] = auth.form && values ? FORM : JSON_TYPE;
		send(MEMBER + ROOM + path, headers, body, next);
	}

	function verify(next) {
		api('info', null, data => {
			check('' + data.room_id === auth.room, 'wrong_room');
			check(data.is_banned === false && data.is_streaming === true, 'offline');
			next();
		});
	}

	function heartbeat(conn, next) {
		valid();
		if (project) {
			check(game && game === conn, 'expired');
			let body = compact({ game_id: game });
			send(OPEN + 'heartbeat', signed(auth.client, auth.secret, body, '1.0'), body, () => next());
		}
		else
			api('ws-heartbeat', { conn_id: conn }, () => verify(next));
	}

	function start(info) {
		valid();
		let details = ticket(info.websocket_info, auth.room, project ? game : info.conn_id, project);
		stream = listen(details, { valid, heartbeat, ready: events.ready, emit: events.emit, done });
	}

	function begin() {
		if (project) {
			valid();
			check(auth.code && !pending && !game, 'expired');
			let body = compact({ app_id: auth.app, code: auth.code });
			auth.code = null;
			pending = true;
			try {
				fetch(OPEN + 'start', signed(auth.client, auth.secret, body, '1.0'), body, (error, result) => {
					pending = false;
					// Remember the exact project even if Stop arrived during HTTPS.
					if (!error && result?.code === 0) {
						try { game = plain(result.data?.game_info?.game_id, 512); }
						catch (_) {}
					}
					if (stopped)
						return closeProject();
					try {
						check(!error, error == 'http:401' || error == 'http:403' ? 'permission' : 'upstream');
						check(result?.code === 0 && game, 'permission');
						check('' + result.data.anchor_info?.room_id === auth.room, 'wrong_room');
						start(result.data);
					}
					catch (e) { done(problem(e, 'upstream')); }
				});
			}
			catch (_) {
				pending = false;
				done('upstream');
			}
		}
		else {
			let query = form({ client_id: auth.client, client_secret: auth.secret, grant_type: 'authorization_code', code });
			send(OAUTH + 'token?' + query, { Accept: JSON_TYPE, 'Content-Type': FORM }, '', data => {
				auth.token = plain(data.access_token);
				let ttl = data.expires_in;
				check(type(ttl) == 'int' && ttl > 0, 'permission');
				auth.expires = ttl >= 31536000 ? ttl : time() + ttl;
				verify(() => api('ws-start', null, start));
			});
		}
	}

	return { begin, stop: () => done('off') };
};
