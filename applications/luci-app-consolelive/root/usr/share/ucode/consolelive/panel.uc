// Per-source in-memory sessions and a separate, revocable read-only viewer.
import * as primary from 'consolelive.primary';
import * as room from 'consolelive.room';
import { unpack } from 'struct';
import { sha256 } from 'digest';
import { check, compact, equal, randomBytes, token, millis, problem } from 'consolelive.core';
import { points, cut, clean, blocked } from 'consolelive.text';

// Clients localize demo messages by index. Keep the wire fallback in English.
const SAMPLES = [
	'The picture and sound are clear', 'What a turn!', 'One more round!', 'Can you slow down a bit here?',
	'I want to see the next level', 'Those background sounds are great on headphones',
	'Which route are you taking today?', 'How does the controller vibration feel?'
];

export function panel(settings, network, hooks) {
	let net = network, rows = [], seen = { bili: [], douyin: [], account: [], ext: [] }, bridges = {};
	let seq = 0, demo = 0, sample = 0, due = 0, states = { bili: 'off', douyin: 'off', video: 'off' };
	let pending, bili, dy, video, biliUntil, dyUntil, project, follow, console, interrupted = false, linkedEnd = false;
	let pin, viewer, address, deadline, tries, requests, revision;
	let bind = hooks?.binding || primary.binding;
	let connect = hooks?.connect || room.connect;
	let certificate = hooks?.certificate || primary.certificate;
	function revoke() {
		pin = viewer = address = null;
		deadline = tries = 0;
		requests = {};
		revision = hexenc(randomBytes(12));
	}
	function active() {
		return !!(demo || bili || dy || length(keys(bridges)));
	}
	function direct() {
		return filter([ 'bili', 'douyin' ], name => states[name] == 'live');
	}
	function stopConsole(error) {
		console?.close();
		console = null;
		interrupted = !!error;
	}
	function clear(source) {
		rows = source ? filter(rows, item => item.row.source != source) : [];
		if (seen[source])
			seen[source] = [];
	}
	function publish(source, text, id, demoIndex) {
		text = clean(text, 160, 'panel');
		if (!text || blocked(text, settings.words))
			return;
		if (id) {
			let digest = sha256(id), cache = seen[source];
			if (index(cache, digest) >= 0)
				return;
			push(cache, digest);
			if (length(cache) > 256)
				shift(cache);
		}
		let row = { id: ++seq, at: time(), source, text };
		if (source == 'demo' && demoIndex != null)
			row.sample = demoIndex;
		push(rows, { at: millis(), row });
		if (length(rows) > 30)
			shift(rows);
		// The main service has already handled mirrored messages. Never
		// send the demo, old rows, or mirrored messages back to the console.
		if (console && (source == 'bili' || source == 'douyin') &&
		    (compact(console.sources) !== compact(direct()) || !console.send(source, text)))
			stopConsole(true);
	}
	function remaining() {
		return max(0, int(((demo ? min(demo, deadline) : deadline) - millis()) / 1000));
	}
	function feed() {
		let sources = direct();
		if (length(keys(bridges)))
			push(sources, 'ext');
		return { rows: map(rows, item => item.row.source == 'account' ? { ...item.row, source: 'ext' } : item.row),
			size: settings.size, demo: !!demo, sources, remain: viewer ? remaining() : 0 };
	}
	function status() {
		return { states: { ...states, ext: length(keys(bridges)) ? 'live' : 'off' },
			host: net?.host || '', subnet: net?.subnet || '', count: length(rows), demo: !!demo,
			pair: viewer ? 'paired' : (pin ? 'pending' : 'off'), remain: remaining(),
			demo_seconds: max(0, int((demo - millis()) / 1000)), linked: !!follow, link_ended: linkedEnd,
			bytes_out: video?.bytes || 0, seconds: video?.started ? int((millis() - video.started) / 1000) : 0 };
	}
	function grant(peer) {
		revoke();
		address = peer;
		let n = 4200000000;
		while (n >= 4200000000)
			n = unpack('>I', randomBytes(4))[0];
		pin = sprintf('%08d', n % 100000000);
		deadline = millis() + 120000;
		return { pin, revision };
	}
	function display(peer, data) {
		if (data.action == 'identify')
			return { ip: peer };
		if (data.action == 'request') {
			check(length(keys(data)) == 1 && active() && !address && (requests[peer] || length(keys(requests)) < 4), 'denied');
			requests[peer] = millis() + 120000;
			return { ip: peer };
		}
		if (data.action == 'pair') {
			check(pin && address === peer, 'denied');
			if (!equal(data.code, pin)) {
				if (++tries >= 5)
					revoke();
				die('denied');
			}
			pin = null;
			let value = token(32);
			viewer = sha256(value);
			deadline = millis() + 7200000;
			return { token: value, ...feed() };
		}
		check(viewer && address === peer && type(data.token) == 'string' &&
		      equal(sha256(data.token), viewer), 'denied');
		if (data.action == 'leave') {
			revoke();
			return {};
		}
		check(data.action == 'feed', 'denied');
		return feed();
	}
	function idle() {
		if (!active()) {
			revoke();
			if (!pending)
				follow = null;
		}
	}
	function stopDemo() {
		if (demo) {
			demo = 0;
			clear('demo');
			idle();
		}
	}
	function stopBili(reason) {
		if (console && index(console.sources, 'bili') >= 0)
			stopConsole();
		pending = null;
		let old = bili;
		bili = null;
		old?.stop();
		states.bili = reason || 'off';
		clear('bili');
		idle();
	}
	function stopDy(reason) {
		if (console && index(console.sources, 'douyin') >= 0)
			stopConsole();
		dy = null;
		states.douyin = reason || 'off';
		clear('douyin');
		idle();
	}
	function stopBridge(origin) {
		delete bridges[origin];
		clear(origin);
		idle();
	}
	function stopVideo(reason) {
		let old = video;
		video = null;
		old?.stop();
		states.video = reason || 'off';
	}
	function stop() {
		follow = null;
		linkedEnd = false;
		stopConsole();
		stopDemo();
		stopBili();
		stopDy();
		for (let origin in keys(bridges))
			stopBridge(origin);
		stopVideo();
		clear();
		revoke();
	}
	function tick() {
		let now = millis();
		if (console && (!console.valid(now) || compact(console.sources) !== compact(direct())))
			stopConsole(true);
		if (follow && !follow.valid(now)) {
			stop();
			linkedEnd = true;
		}
		if (address && now >= deadline)
			revoke();
		for (let peer in keys(requests))
			if (now >= requests[peer])
				delete requests[peer];
		if (demo && now >= demo)
			stopDemo();
		else if (demo && now >= due) {
			let i = sample++ % length(SAMPLES);
			publish('demo', SAMPLES[i], '', i);
			due = now + 3500;
		}
		if ((pending && now >= pending.pending) || (bili && now >= biliUntil))
			stopBili('expired');
		if (dy && now >= min(dy.until, dyUntil))
			stopDy('timeout');
		for (let origin in keys(bridges))
			if (now >= bridges[origin].until)
				stopBridge(origin);
		while (length(rows) && now - rows[0].at >= settings.retention * 1000)
			shift(rows);
	}
	function bridge(data) {
		let origin = data.origin ?? 'ext', series = data.series ?? '';
		check(index([ 'ext', 'account' ], origin) >= 0 && type(series) == 'string' && length(series) <= 64);
		let previous = bridges[origin];
		if (data.op == 'end') {
			if (previous && previous.series === series)
				stopBridge(origin);
			return {};
		}
		check(!demo && (data.op == 'comment' || data.op == 'heartbeat'));
		if (data.op == 'comment')
			check(type(data.text) == 'string' && length(data.text) && length(points(data.text, 301)) <= 300);
		if (!previous || previous.series !== series) {
			if (previous)
				stopBridge(origin);
			revoke();
		}
		bridges[origin] = { series, until: millis() + 90000 };
		if (data.op == 'comment')
			publish(origin, data.text, data.id ? cut('' + data.id, 128) : '');
		return {};
	}
	function startBili(auth, code) {
		states.bili = 'connecting';
		linkedEnd = false;
		revoke();
		biliUntil = millis() + 14400000;
		let current;
		current = connect(auth, code, {
			ready: () => { if (bili === current) states.bili = 'live'; },
			emit: (text, id) => { if (bili === current) publish('bili', text, id); },
			done: error => { if (bili === current) stopBili(error || 'ended'); },
			closed: error => {
				if (project === current)
					project = null;
				if (error && !bili && !pending)
					states.bili = 'close_failed';
			}
		});
		bili = current;
		if (auth.project)
			project = current;
		current.begin();
	}
	function receive(peer, data) {
		check(dy, 'denied');
		let event = dy.accept(peer, data);
		if (event.kind == 'end')
			stopDy('ended');
		else if (event.kind == 'heartbeat')
			states.douyin = 'live';
		else
			publish('douyin', event.text, event.id);
		return {};
	}
	function admin(action, data) {
		switch (action) {
		case 'status':
			return status();
		case 'tv_identity':
			return { fingerprint: certificate() };
		case 'preview':
			return { ...feed(), ...status(), ps5_forwarding: !!console, ps5_interrupted: interrupted,
				requests: keys(requests), revision, viewer: address || '' };
		case 'ps5_stop':
			stopConsole();
			return {};
		case 'ps5_start':
			check(data.approved === true, 'permission');
			check(net && !demo && !console, 'busy');
			let sources = direct();
			check(length(sources) && data.revision === revision && compact(data.sources) === compact(sources), 'ps5_changed');
			let link = bind(data.session, sources);
			tick();
			if (data.revision !== revision || compact(sources) !== compact(direct())) {
				link.close();
				die('ps5_changed');
			}
			console = link;
			interrupted = false;
			return {};
		case 'revoke':
			check(!exists(data, 'revision') || data.revision === revision, 'changed');
			revoke();
			return {};
		case 'stop': stop(); return {};
		case 'clear': clear(); return {};
		case 'bili_stop': stopBili(); return {};
		case 'dy_stop': stopDy(); return {};
		case 'video_stop': stopVideo(); return {};
		case 'demo_stop': stopDemo(); return {};
		case 'unlink':
			follow = null;
			linkedEnd = false;
			return {};
		case 'follow':
			check(!video && !follow, 'busy');
			check(active() || pending, 'no_source');
			let binding = bind(data.session);
			tick();
			check(active() || pending, 'no_source');
			follow = binding;
			linkedEnd = false;
			return {};
		case 'demo':
			check(!bili && !pending && !dy && !video && !length(keys(bridges)), 'busy');
			stopDemo();
			states = { bili: 'off', douyin: 'off', video: 'off' };
			linkedEnd = false;
			demo = millis() + 300000;
			due = sample = 0;
			tick();
			return {};
		}
		check(net, 'network');
		if (action == 'pair') {
			check(active(), 'no_source');
			check(data.approved === true, 'permission');
			let peer = primary.peer(net, data.peer);
			if (exists(data, 'revision') || data.requested)
				check(data.revision === revision && !address, 'changed');
			check(!data.requested || requests[peer], 'changed');
			return grant(peer);
		}
		if (action == 'bili_finish') {
			check(pending, 'expired');
			let auth = pending, code = auth.callback(data.callback);
			pending = null;
			startBili(auth, code);
			return {};
		}
		check(data.approved === true, 'permission');
		check(!demo, 'demo_busy');
		if (action == 'bili_login' || action == 'bili_project') {
			check(!bili && !pending && !project, 'busy');
			if (action == 'bili_project') {
				startBili(room.project(data));
				return {};
			}
			pending = room.grant(data);
			linkedEnd = false;
			states.bili = 'pending';
			return { login: pending.login };
		}
		if (action == 'dy_start') {
			check(!dy, 'busy');
			dy = primary.link(primary.peer(net, data.peer), data.room);
			linkedEnd = false;
			revoke();
			dyUntil = millis() + 14400000;
			states.douyin = 'waiting';
			return { secret: dy.secret };
		}
		if (action == 'video_start') {
			check(!video && !follow, 'busy');
			let peer = primary.peer(net, data.peer);
			let current;
			current = hooks.video(net, peer, data, value => {
				if (current === video) {
					states.video = value;
					if (!current.active)
						video = null;
				}
			});
			video = current;
			try { video.start(); }
			catch (_) {
				stopVideo('port');
				die('port');
			}
			return {};
		}
		die('invalid');
	}

	function route(packet) {
		tick();
		let data = packet.input;
		check(type(data) == 'object');
		if (packet.channel == 'admin')
			return admin(packet.action, data);
		if (packet.channel == 'bridge')
			return bridge(data);
		check(net && packet.host === net.host, 'denied');
		let peer = primary.peer(net, packet.ip);
		if (packet.channel == 'display')
			return display(peer, data);
		if (packet.channel == 'douyin')
			return receive(peer, data);
		die('denied');
	}

	revoke();
	return { route, tick, stop, status, closing: () => !!project,
		update: value => {
			if (compact(value) !== compact(net)) {
				stop();
				net = value;
			}
		}
	};
};
