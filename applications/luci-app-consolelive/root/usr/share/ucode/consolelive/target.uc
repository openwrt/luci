// A single independently controlled output. Only acknowledged platform
// operations confer ownership. Uncertain starts are never retried blindly.
import * as fs from 'fs';
import { sha256 } from 'digest';
import { check, plain, destination, millis, compact, uuid, randomBytes, atomic, readObject,
         kind, errorCode, problem } from 'consolelive.core';
import { clean } from 'consolelive.text';
import { provider, broker } from 'consolelive.platforms';
import { client } from 'consolelive.api';
import { challenge } from 'consolelive.challenge';
import { output } from 'consolelive.publish';

function recovery(t, saved) {
	check(saved.binding === t.binding && index([ 'bili', 'douyin', 'external' ], t.kind) >= 0 &&
	      type(saved.id) == 'string' && type(saved.room_id) == 'string' &&
	      match(saved.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/), 'orphan');
	if (t.kind == 'bili') {
		plain(saved.room_id, 256, 'orphan');
		plain(saved.open_id, 256, 'orphan');
		if (saved.pending === true) {
			t.room = saved.room_id;
			t.blocked = t.pending = true;
			t.failure = 'unknown_start';
			t.state = 'error';
			return;
		}
		plain(saved.live_key, 2048, 'orphan');
	}
	t.room = saved.room_id;
	t.owned = saved;
	t.ending = true;
}

export function target(studio, name, options, dispatch) {
	let work = studio.work, api = client(work, name, options, false, dispatch);
	let mode = options.kind ?? 'rtmp', external = mode == 'douyin' || mode == 'external';
	let t = { name, kind: mode, options, revision: hexenc(randomBytes(8)), loginRevision: hexenc(randomBytes(8)),
		service: mode == 'external' ? options.service_ref ?? '' : '',
		label: trim(clean(options.label, 48)) || name, title: trim(clean(options.title, 80)),
		area: trim(clean(options.area, 32)), journal: work + '/owned-' + name + '.json',
		wanted: options.enabled === '1', state: 'waiting', platform: 'unknown', room: '', roomTitle: '',
		pending: false, retiring: false, ending: false, blocked: false, finished: false,
		attempts: 0, consecutive: 0, retry: 0, hold: 0, expires: 0, nextClose: 0, generation: 0 };
	let inspect = false, login = false, forget = false, busy = false, checking = false;
	let keepAt = 0, renewAt = 0, lastContact = 0, lastOutput = 0, closing = false, cause;
	let account, remote, address;
	try {
		check(t.service === '' || (type(t.service) == 'string' && match(t.service, /^[a-f0-9]{24}$/)), 'config');
		if (mode == 'bili')
			t.account = account = provider(work, name, options);
		else if (mode == 'rtmp')
			address = destination(options.url, options.key);
		else
			check(external || mode == 'temporary', 'config');
		if (external || (account && options.broker)) {
			remote = broker(options);
			check(!t.service || match(remote.endpoint, /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/), 'broker_config');
		}
		let identity = [ mode, name, account?.binding || '', options.biz_code || '', options.broker || '' ];
		if (t.service)
			push(identity, t.service);
		t.binding = sha256(compact(identity));
		if (fs.access(t.journal))
			recovery(t, readObject(t.journal));
	}
	catch (e) { t.setup = problem(e, 'orphan'); }

	function sending() {
		return !!(t.wanted && !t.retiring && !t.ending && !t.blocked && studio.online());
	}

	function view() {
		let error = t.setup || t.failure || t.health;
		let now = millis(), remaining = when => max(0, int((when - now) / 1000));
		let row = { id: name, label: t.label, kind: mode, enabled: t.wanted, revision: t.revision,
			state: t.state, title: t.title, area: t.area, room: account ? t.room : '', room_title: t.roomTitle,
			platform: t.platform, authorized: !!account?.authorized(), challenge: t.challenge?.kind || '',
			owned: !!t.owned, pending_start: t.pending, staged: !!t.temp, retries: t.attempts,
			retry_in: remaining(t.retry), hold: remaining(t.hold), expires: remaining(t.expires) };
		if (t.service && remote && !t.setup)
			row.service_ref = t.service;
		if (account) {
			row.login_revision = t.loginRevision;
			if (t.challenge?.kind == 'oauth')
				row.login_seconds = t.challenge.seconds();
		}
		if (t.output?.first) {
			row.bitrate = t.output.rate;
			row.duration = t.output.duration;
			row.sent_kib = t.output.total;
			row.age = int((now - t.output.last) / 1000);
		}
		if (error) {
			row.error = kind(error);
			if (errorCode(error) != null)
				row.code = errorCode(error);
		}
		return row;
	}

	function signal() {
		t.generation++;
		if (t.output) {
			let previous = t.output;
			t.output = null;
			previous.stop();
		}
		t.challenge?.cancel();
	}

	function pause() {
		t.wanted = login = inspect = false;
		t.temp = null;
		t.expires = t.retry = t.hold = 0;
		t.ending = true;
		if (!t.owned && !t.pending && kind(t.failure) != 'unknown_start') {
			t.failure = null;
			t.blocked = false;
		}
		signal();
	}

	function block(error) {
		t.failure = cause = error;
		t.blocked = true;
		t.state = 'error';
		if (t.owned)
			t.ending = true;
		if (studio.exclusive == name)
			studio.exclusive = null;
		signal();
	}

	function lost() {
		if (!t.expires)
			t.temp = null;
		t.retry = t.consecutive = 0;
		if (t.owned || t.url) {
			if (t.url && t.wanted && !t.ending && studio.grace)
				t.hold = millis() + studio.grace * 1000;
			else
				t.ending = true;
		}
		if (!login)
			signal();
	}

	function connected() {
		t.attempts = t.consecutive = t.retry = 0;
		if (t.expires) {
			if (t.expires <= millis())
				t.temp = null;
			t.expires = 0;
		}
		if (t.hold) {
			if (millis() >= t.hold)
				t.ending = true;
			t.hold = 0;
			lastOutput = millis();
		}
		if (t.failure && !t.owned && !t.pending && index([ 'unknown_start', 'orphan' ], kind(t.failure)) < 0) {
			t.failure = null;
			t.blocked = false;
		}
	}

	function acknowledge() {
		if (t.pending)
			t.pending = false;
		else if (t.setup == 'orphan' && fs.access(t.journal))
			t.setup = null;
		else
			check(t.owned && !t.url && !closing && t.ending &&
			      index([ 'close_failed', 'unknown_start' ], kind(t.failure)) >= 0, 'busy');
		check(!fs.access(t.journal) || fs.unlink(t.journal), 'storage');
		t.owned = t.failure = cause = null;
		t.blocked = false;
		t.nextClose = 0;
		t.platform = 'manual';
		pause();
	}

	function command(action, value) {
		check(!t.retiring, 'busy');
		if (action == 'stop') {
			pause();
			return {};
		}
		if (index([ 'show_login', 'submit_login', 'cancel_login' ], action) >= 0) {
			check(t.challenge?.kind == 'oauth', 'expired');
			if (action == 'cancel_login') {
				check(!t.challenge.reply && !t.owned && !t.pending, 'expired');
				pause();
				return {};
			}
			action = substr(action, 0, -6);
		}
		check(!t.pending || action == 'ack' || action == 'inspect', 'unknown_start');
		if (action == 'forget') {
			check(account && !t.owned && !t.challenge && t.state != 'starting' && t.state != 'authorizing', 'busy');
			pause();
			forget = true;
			return {};
		}
		if (action == 'show' || action == 'submit') {
			check(t.challenge && (action != 'show' || t.challenge.link), 'expired');
			if (action == 'show')
				return t.challenge.show();
			t.challenge.submit(value);
			return {};
		}
		if (action == 'ack') {
			acknowledge();
			return {};
		}
		if (action == 'retry' && t.owned && t.ending) {
			t.nextClose = 0;
			return {};
		}
		check(!t.setup, t.setup);
		check(!t.ending && !forget && t.state != 'starting', 'busy');
		if (action == 'inspect') {
			check(account && !t.owned && !t.challenge && !login, 'busy');
			inspect = true;
			return {};
		}
		check(kind(t.failure) != 'unknown_start' || action == 'retry', 'unknown_start');
		if (action == 'login') {
			check(account && !t.owned && !t.challenge && !busy, 'busy');
			login = true;
		}
		else if (action == 'stage' && mode == 'temporary') {
			t.temp = destination(value);
			t.expires = studio.online() ? 0 : millis() + 600000;
			t.wanted = true;
		}
		else if (index([ 'start', 'retry', 'only' ], action) >= 0) {
			check(!t.challenge && !busy, 'busy');
			check(action != 'only' || studio.online(), 'no_input');
			check(action != 'only' || mode != 'temporary' || t.temp, 'no_address');
			t.wanted = true;
		}
		else
			die('action');
		t.failure = cause = null;
		t.blocked = false;
		t.consecutive = t.retry = 0;
		signal();
		return {};
	}

	function updateRoom(room) {
		t.room = '' + room.room_id;
		t.roomTitle = trim(clean(room.title, 80));
		t.platform = room.is_streaming ? 'live' : 'offline';
		t.health = null;
	}

	function record(fields) {
		t.owned = { ...fields, binding: t.binding };
		check(atomic(t.journal, compact(t.owned)), 'storage');
	}

	function guard(generation, auth) {
		if (t.retiring || generation != t.generation || t.ending || !(auth ? login : sending()))
			die('cancelled');
	}

	function stopSequence(e) {
		busy = login = false;
		if (kind(e.message) != 'cancelled')
			block(problem(e));
		else if (t.owned)
			t.ending = true;
	}

	function request(op, args, fn) {
		busy = true;
		api(op, args, (err, data) => {
			busy = false;
			try { fn(err, data); }
			catch (e) { stopSequence(e); }
		});
	}

	function confirm(method, id, links, fields, next) {
		busy = true;
		let c;
		c = challenge({ kind: method, id, fields, api, broker: remote, provider: account,
			link: links[0], desktop: links[1],
			ready: () => {
				t.state = method;
				if (method == 'oauth')
					t.loginRevision = hexenc(randomBytes(8));
			},
			warning: error => { t.failure = error; },
			done: (error, result, refused) => {
				busy = false;
				t.challenge = null;
				try {
					if (external && refused && kind(error) == 'http' &&
					    index([ 400, 403, 404, 409, 429, 503 ], errorCode(error)) >= 0) {
						fs.unlink(t.journal);
						t.owned = null;
					}
					check(!error, error);
					next(result);
				}
				catch (e) { stopSequence(e); }
			}
		});
		t.challenge = c;
		c.begin();
	}

	function signIn() {
		login = true;
		let gen = t.generation, id = hexenc(randomBytes(24));
		confirm('oauth', id, account.links(id), {}, code => {
			guard(gen, true);
			t.state = 'authorizing';
			request('login', { code }, err => {
				guard(gen, true);
				check(!err, err);
				login = false;
				t.room = t.roomTitle = '';
				t.failure = t.health = null;
				t.platform = 'unknown';
				inspect = !sending();
			});
		});
	}

	function openBili() {
		let gen = t.generation;
		t.state = 'checking';
		request('room', {}, (err, room) => {
			guard(gen);
			check(!err, err);
			updateRoom(room);
			check(!room.is_banned, 'banned');
			check(!room.is_streaming, 'already_live');
			let id = uuid(), subject = room.open_id;
			request('grant', { id, open_id: subject }, (err, link) => {
				guard(gen);
				check(!err, err);
				confirm('grant', id, [ link, link ], { open_id: subject, biz_code: account.biz }, key => {
					guard(gen);
					request('room', {}, (err, latest) => {
						guard(gen);
						check(!err, err);
						check(latest.open_id === subject && latest.room_id === room.room_id &&
						      !latest.is_banned && !latest.is_streaming, 'changed');
						for (let other in values(studio.targets))
							check(other === t || other.kind != 'bili' || other.room !== t.room ||
							      !(other.owned || other.pending || other.state == 'starting'), 'duplicate');
						t.state = 'starting';
						let info = { id, open_id: subject, room_id: t.room };
						check(atomic(t.journal, compact({ ...info, binding: t.binding, pending: true })), 'storage');
						request('start', { open_id: subject, key }, (err, data) => {
							// A definitive refusal is safe. A lost response is not.
							if (kind(err) == 'platform' || kind(err) == 'oauth') {
								fs.unlink(t.journal);
								die(err);
							}
							let liveKey;
							try { liveKey = plain(data?.live_key); }
							catch (_) {
								t.pending = true;
								die('unknown_start' + (errorCode(err) != null ? ':' + errorCode(err) : ''));
							}
							record({ ...info, live_key: liveKey });
							t.platform = 'started';
							guard(gen);
							t.url = destination(data.push_url);
							lastOutput = millis();
							keepAt = lastOutput + 30000;
						});
					});
				});
			});
		});
	}

	function maintain(initial) {
		let record = t.owned;
		checking = true;
		let args = external ? { op: 'keep', id: record.id, fields: { room_id: t.room } } : {};
		api(external ? 'broker' : 'room', args, (err, reply) => {
			checking = false;
			if (t.owned !== record || t.ending)
				return;
			try {
				check(!err, err);
				if (external) {
					check(reply.state == 'live', 'ended');
					t.platform = reply.device_age > 45 ? 'device_offline' : 'started';
				}
				else {
					check('' + reply.room_id === record.room_id && reply.open_id === record.open_id, 'changed');
					updateRoom(reply);
					check(reply.is_streaming && !reply.is_banned, 'ended');
				}
				lastContact = millis();
				keepAt = lastContact + (external ? 15000 : 45000);
				t.health = null;
			}
			catch (e) {
				let error = problem(e, 'network');
				t.platform = 'unknown';
				if (initial || kind(error) == 'ended' || kind(error) == 'changed' ||
				    (external && millis() - lastContact >= 55000))
					block(error);
				else {
					keepAt = millis() + 10000;
					t.health = error;
				}
			}
		});
	}

	function openExternal() {
		let gen = t.generation, id = uuid();
		t.state = 'checking';
		// Persist the request before asking the service. A full tmpfs cannot
		// create a broadcast that the router would have no way to close.
		try { record({ id, room_id: '' }); }
		catch (_) {
			t.owned = null;
			die('storage');
		}
		let fields = { title: t.title, area: t.area, label: t.label };
		if (t.service)
			fields.service_ref = t.service;
		confirm(mode, id, [], fields, result => {
			guard(gen);
			t.room = plain(result?.room_id, 256);
			record({ id, room_id: t.room });
			lastOutput = millis();
			t.url = destination(result.push_url);
			maintain(true);
		});
	}

	function closeRoom() {
		t.url = t.health = null;
		t.hold = 0;
		if (!t.owned) {
			t.ending = false;
			t.finished = t.retiring;
			return;
		}
		t.state = 'closing';
		if (millis() < t.nextClose && !t.retiring)
			return;
		closing = true;
		let saved = t.owned;
		let args = external ? { op: 'close', id: saved.id, fields: { room_id: saved.room_id } } : { record: saved };
		request(external ? 'broker' : 'end', args, (err, result) => {
			closing = false;
			if (t.retiring)
				t.finished = true;
			if (!err && external) {
				if (result.state == 'uncertain' && !saved.room_id) {
					t.failure = 'unknown_start';
					t.nextClose = millis() + 60000;
					return;
				}
				if (result.state == 'closing' && !t.nextClose) {
					t.nextClose = millis() + 4000;
					return;
				}
				if (result.state != 'ended' && !(result.state == 'denied' && !saved.room_id))
					err = 'closing';
			}
			if (err || (fs.access(t.journal) && !fs.unlink(t.journal))) {
				t.failure = 'close_failed' + (errorCode(err) != null ? ':' + errorCode(err) : '');
				t.nextClose = millis() + (external ? 3000 : 20000);
				return;
			}
			t.owned = null;
			t.platform = t.room ? 'ended' : 'unknown';
			t.nextClose = 0;
			t.ending = false;
			if (kind(t.failure) == 'close_failed')
				t.failure = t.blocked ? cause : null;
		});
	}

	function publish(where) {
		check(where, 'address');
		for (let other in values(studio.targets))
			check(other === t || other.output?.address !== where, 'duplicate');
		t.state = 'connecting';
		let attempt;
		attempt = (studio.output || output)(studio.source, where, t.title, {
			progress: () => {
				if (t.output !== attempt || !sending())
					return;
				lastOutput = millis();
				t.failure = null;
				t.state = 'sending';
				studio.live(t);
			},
			done: error => {
				if (t.output !== attempt)
					return;
				t.output = null;
				if (!sending())
					return;
				t.failure = error || 'disconnect';
				if (index([ 'ffmpeg', 'codec', 'rejected' ], error) >= 0)
					return block(error);
				if (attempt.first && millis() - attempt.first > 30000)
					t.consecutive = 0;
				t.attempts++;
				t.consecutive++;
				t.retry = millis() + min(60, 1 << min(t.consecutive, 6)) * 1000;
				t.state = 'retry';
			}
		});
		t.output = attempt;
	}

	function watch(now) {
		if (account && !t.owned && !login && !forget && now >= renewAt) {
			renewAt = now + 120000;
			let ttl = (account.stored().expires || 0) - time();
			if (ttl > 0 && ttl < 600)
				api('refresh', {}, err => {
					if (err)
						renewAt = millis() + 60000;
				});
		}
		if (!t.url || !t.owned || t.ending || checking)
			return;
		if (!t.hold && now - lastOutput > 120000)
			return block('no_progress');
		if (now >= keepAt)
			maintain(false);
	}

	function step() {
		let now = millis();
		if (busy || t.finished)
			return;
		if (t.expires && now >= t.expires) {
			t.temp = null;
			t.expires = 0;
			block('expired');
		}
		if (t.hold && now >= t.hold)
			t.ending = true;
		if (t.ending || t.retiring)
			return closeRoom();
		if (forget) {
			t.state = 'checking';
			return request('forget', {}, err => {
				forget = false;
				check(!err, err);
				t.room = t.roomTitle = '';
				t.platform = 'unknown';
				t.failure = null;
				t.blocked = false;
			});
		}
		if (inspect && account && !t.url) {
			inspect = false;
			t.state = 'checking';
			return request('room', {}, (error, room) => {
				if (error) {
					t.health = error;
					t.platform = 'unknown';
				}
				else {
					updateRoom(room);
					t.health = room.is_banned ? 'banned' : null;
				}
			});
		}
		watch(now);
		if (t.output || t.ending)
			return;
		if (t.setup || t.blocked)
			t.state = 'error';
		else if (login)
			signIn();
		else if (!t.wanted)
			t.state = 'paused';
		else if (t.hold)
			t.state = 'grace';
		else if (!studio.online())
			t.state = 'waiting';
		else if (t.retry > now)
			t.state = 'retry';
		else if (account && !t.url) {
			if (account.authorized())
				openBili();
			else
				signIn();
		}
		else if (external && !t.url)
			openExternal();
		else if (mode == 'temporary' && !t.temp)
			t.state = 'no_address';
		else if (!checking) {
			t.expires = 0;
			publish(mode == 'rtmp' ? address : (t.temp || t.url));
		}
	}

	t.step = () => {
		try { step(); }
		catch (e) { block(problem(e)); }
	};
	t.retire = () => { t.retiring = true; pause(); };
	t.view = view;
	t.command = command;
	t.pause = pause;
	t.lost = lost;
	t.connected = connected;
	t.sending = sending;
	return t;
};
