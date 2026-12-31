// FLV parsing and fan-out. A new viewer gets its own time origin, the
// current decoder setup and the next keyframe. Never forward script metadata.
import * as fs from 'fs';
import * as loop from 'uloop';
import { pack, unpack } from 'struct';
import { check, equal, randomBytes, atomic, millis } from 'consolelive.core';
import { localNetwork } from 'consolelive.ingest';
import { listen } from 'consolelive.stream';
import { run } from 'consolelive.process';
import { gain } from 'consolelive.audio';
import { direct } from 'consolelive.publish';

const MAX_TAG = 4 << 20;
const ZERO = '\0\0\0\0';

export function titleTag(title) {
	let body = '\x02\0\x0aonMetaData\x08\0\0\0\x01\0\x05title\x02' +
		pack('>H', length(title)) + title + '\0\0\x09';
	return pack('>I', (18 << 24) | length(body)) + ZERO + '\0\0\0' + body + pack('>I', length(body) + 11);
};

export function parse(header, tag) {
	let raw = '', started = false, count = 0;
	return chunk => {
		raw += chunk;
		let pos = 0;
		if (!started) {
			if (length(raw) < 13)
				return;
			check(substr(raw, 0, 4) == 'FLV\x01' && substr(raw, 5, 8) == '\0\0\0\x09' + ZERO, 'codec');
			started = true;
			header(substr(raw, 0, 13));
			pos = 13;
		}
		while (length(raw) >= pos + 11) {
			if (!count) {
				count = (ord(raw, pos + 1) << 16) | (ord(raw, pos + 2) << 8) | ord(raw, pos + 3);
				check(count <= MAX_TAG, 'codec');
			}
			if (length(raw) - pos < count + 15)
				break;
			check(unpack('>I', substr(raw, pos + 11 + count, 4))[0] == count + 11, 'codec');
			tag(substr(raw, pos, count + 15));
			pos += count + 15;
			count = 0;
		}
		if (pos)
			raw = substr(raw, pos);
	};
};

export function permits(router, viewers, peer) {
	if (!peer || !viewers || peer == router)
		return false;
	if (index(viewers, '/') < 0)
		return viewers === peer;
	try { return !!localNetwork(router, viewers, peer); }
	catch (_) { return false; }
};

function pathFor(work) {
	let id = trim(fs.readfile(work + '/preview-id', 64) || '');
	if (!match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/))
		return null;
	return '/live/' + replace(id, /-/g, '') + '.flv';
}

function fanout(sinks, setup, tag, keyframe, timestamp) {
	for (let sink in slice(sinks)) {
		let writer = sink.writer;
		if (writer.closed)
			continue;
		if (sink.start == null) {
			if (!keyframe)
				continue;
			for (let part in values(setup))
				writer.write(part);
			sink.start = timestamp;
		}
		let delta = (timestamp - sink.start) & 0xffffffff;
		let stamp = pack('>I', delta > 0x7fffffff ? 0 : delta);
		if (writer.write(substr(tag, 0, 4) + substr(stamp, 1) + substr(stamp, 0, 1) + substr(tag, 8)))
			sink.bytes += length(tag);
	}
}

export function source(options, events) {
	let work = options.work, router = options.router, viewers = options.viewers;
	let limit = int(options.limit, 10);
	check(limit >= 1 && limit <= 32 && '' + limit == '' + options.limit);
	let reusable = viewers && pathFor(work);
	let path = reusable || ('/live/' + hexenc(randomBytes(16)) + '.flv');
	let state = { session: trim(fs.readfile('/proc/sys/kernel/random/uuid')), rate: 0, started: 0 };
	let clients = [], outputs = [], setup = {}, server, receiver, audio, sink, timer, header;
	let httpDirty, sessionDirty, headerAt = 0, lastVideo = 0, sample = 0, count = 0, previous = 0;
	let bytes = 0, fps = 0, lastTag = 0, closed = false;

	function status() {
		if (!viewers || closed)
			return;
		let scope = index(viewers, '/') >= 0 ? 'subnet' : 'device';
		httpDirty = !atomic(work + '/http', sprintf('http://%s:18080%s %d %s %d\n',
			router, path, length(clients), scope, limit));
	}

	function online() {
		return !!(!closed && state.started && header && millis() - lastVideo <= 20000);
	}

	function subscribe(writer, title, list) {
		check(header, 'input');
		let prefix = header + (title ? titleTag(title) : '');
		let item = { writer, bytes: length(prefix) };
		push(list || outputs, item);
		writer.write(prefix);
		return item;
	}

	function unsubscribe(item, list) {
		list ||= outputs;
		let i = index(list, item);
		if (i >= 0)
			splice(list, i, 1);
		item?.writer.close();
	}

	function accept(peer, address) {
		if (!permits(router, viewers, address))
			return peer.close();
		let raw = '', sink;
		peer.callbacks.data = chunk => {
			if (sink || length(raw) + length(chunk) > 8192)
				return peer.close();
			raw += chunk;
			if (index(raw, '\r\n\r\n') < 0)
				return;
			let request = match(split(raw, '\r\n')[0], /^(GET|HEAD) ([^ ]+) HTTP\/1\.[01]$/);
			raw = '';
			if (!request || !equal(request[2], path))
				return peer.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
			if (!online() || length(clients) >= limit)
				return peer.end('HTTP/1.1 503 Unavailable\r\nRetry-After: 2\r\nContent-Length: 0\r\n\r\n');
			if (!peer.write('HTTP/1.1 200 OK\r\nContent-Type: video/x-flv\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n'))
				return;
			if (request[1] == 'HEAD')
				return peer.end();
			peer.timeout(0);
			sink = subscribe(peer, '', clients);
			peer.onclose = () => {
				unsubscribe(sink, clients);
				status();
			};
			if (peer.closed)
				peer.onclose();
			else
				status();
		};
	}

	function track(tag, key, picture) {
		let now = millis();
		if (!state.started) {
			if (!key)
				return check(!headerAt || now - headerAt <= 20000, 'codec');
			state.started = sample = lastVideo = now;
			sessionDirty = !atomic(work + '/session', state.session + '\n');
			fs.unlink(work + '/last_error');
			status();
			events.online?.();
		}
		bytes += length(tag);
		if (picture) {
			count++;
			lastVideo = now;
		}
		check(now - lastVideo <= 20000, 'stalled');
		let span = now - sample;
		if (count > previous && (!previous || span >= 2000)) {
			if (span >= 1000) {
				fps = int(((count - previous) * 1000 + span / 2) / span);
				state.rate = int((bytes * 8 + span / 2) / span);
			}
			if (sessionDirty)
				sessionDirty = !atomic(work + '/session', state.session + '\n');
			if (httpDirty)
				status();
			atomic(work + '/progress', sprintf('audio_volume=%d\nframe=%d\nfps=%d\nbitrate=%d\nout_time_us=%d\n',
				audio.status(now), count, fps, state.rate, (now - state.started) * 1000));
			sample = now;
			previous = count;
			bytes = 0;
		}
	}

	function distribute(tag) {
		if (sink)
			return sink.feed(tag, header, track);
		let kind = ord(tag);
		if ((kind != 8 && kind != 9) || length(tag) <= 15)
			return track(tag, false);
		let first = ord(tag, 11), second = length(tag) >= 17 ? ord(tag, 12) : -1;
		let config = (kind == 9 && first == 0x17 && second == 0) ||
			(kind == 8 && (first >> 4) == 10 && second == 0);
		let key = kind == 9 && first == 0x17 && second == 1 && !!setup.video;
		track(tag, key, kind == 9 && (first & 15) == 7 && second == 1);
		if (config)
			setup[kind == 9 ? 'video' : 'audio'] = substr(tag, 0, 4) + ZERO + substr(tag, 8);
		let timestamp = (ord(tag, 7) << 24) | (ord(tag, 4) << 16) | (ord(tag, 5) << 8) | ord(tag, 6);
		fanout(clients, setup, tag, key, timestamp);
		fanout(outputs, setup, tag, key, timestamp);
	}

	function close(error) {
		if (closed)
			return;
		closed = true;
		timer?.cancel();
		receiver?.stop();
		server?.close();
		audio?.close();
		sink?.close();
		for (let item in slice(outputs))
			unsubscribe(item);
		for (let name in [ 'http', 'session', 'progress' ])
			fs.unlink(work + '/' + name);
		if (state.started)
			events.offline?.();
		events.done(error);
	}

	function fail(e) {
		close(index([ 'codec', 'stalled', 'timeout', 'disconnect' ], e.message) >= 0 ? e.message : 'input');
	}

	function start() {
		if (viewers) {
			try {
				server = listen(router, 18080, accept, { limit: 2 << 20, max: limit + 8, timeout: 4000 });
				events.preview?.(true);
				if (reusable)
					status();
			}
			catch (_) {
				if (!events.preview)
					return close('listen');
				viewers = '';
				events.preview(false);
			}
		}
		if (options.mode == 'rtmp')
			sink = direct(options.url, close);
		audio = gain(tag => {
			if (!closed) {
				try { distribute(tag); }
				catch (e) { fail(e); }
			}
		}, options.volume);
		let feed = parse(h => {
			header = h;
			headerAt = lastTag = millis();
		}, tag => {
			if (!closed) {
				lastTag = millis();
				audio.feed(tag);
			}
		});
		timer = loop.interval(1000, () => {
			if (headerAt && !state.started && millis() - headerAt > 20000)
				close('codec');
			else if (lastTag && millis() - lastTag > 30000)
				close('timeout');
		});
		try {
			receiver = run('ffmpeg', [ '-nostdin', '-loglevel', 'quiet', '-listen', '1',
				'-rw_timeout', '45000000', '-f', 'data', '-i', 'rtmp://' + router + ':11935/app',
				'-map', '0:0', '-c', 'copy', '-flush_packets', '1', '-f', 'data', 'pipe:1' ], {
				output: chunk => {
					if (!closed) {
						try { feed(chunk); }
						catch (e) { fail(e); }
					}
				},
				exit: () => {
					if (!closed)
						audio.finish(() => {
							if (sink)
								sink.finish(close);
							else
								close(state.started ? null : 'input');
						});
				}
			});
		}
		catch (_) { close('input'); }
	}

	return { ...state, start, online, close, subscribe, unsubscribe,
		kbps: () => state.rate, clients, outputs };
};
