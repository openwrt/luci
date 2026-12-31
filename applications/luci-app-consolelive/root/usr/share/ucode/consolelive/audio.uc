// Adjust only AAC-LC. Keep the original FLV ordering, video, sequence
// header and timestamps. A delayed or unavailable encoder fails open to
// the intact input, never to a silent or interrupted video stream.
import * as loop from 'uloop';
import * as fs from 'fs';
import { pack } from 'struct';
import { cursor } from 'uci';
import { check, millis } from 'consolelive.core';
import { run } from 'consolelive.process';

const HEADER = 'FLV\x01\x04\0\0\0\x09\0\0\0\0';

export function validVolume(n) {
	return type(n) == 'int' && n >= 50 && n <= 300 && n % 10 == 0;
};

export function volumeReader() {
	let seen, last = 100;
	return () => {
		let info = fs.stat('/etc/config/consolelive');
		if (!info)
			return last;
		if (seen && info.inode == seen.inode && info.mtime == seen.mtime && info.size == seen.size)
			return last;
		let value = cursor().get('consolelive', 'main', 'volume') || '100';
		let level = int(value, 10);
		last = match(value, /^[0-9]{1,3}$/) && validVolume(level) ? level : 100;
		seen = info;
		return last;
	};
};

export function layout(tag) {
	if (length(tag) < 19 || (ord(tag, 11) >> 4) != 10 || ord(tag, 12) != 0)
		return null;
	let bits = (ord(tag, 13) << 8) | ord(tag, 14);
	let rate = (bits >> 7) & 15, channels = (bits >> 3) & 15;
	if ((bits >> 11) != 2 || (rate != 3 && rate != 4) || (channels != 1 && channels != 2) || (bits & 7))
		return null;
	return (rate << 4) | channels;
};

export function gain(send, requested) {
	requested ||= volumeReader();
	let volume = 100, applied = 0, checked = 0, last = 0, size = 0;
	let config, current, waiting = [], encoders = [], failed = false, closed = false, finish;

	function drain() {
		while (!closed && length(waiting) && waiting[0].ready) {
			let item = shift(waiting);
			size -= length(item.tag);
			if (item.level != null)
				applied = item.level;
			send(item.data || item.tag);
		}
		if (finish && !length(waiting)) {
			let done = finish;
			finish = null;
			done();
		}
	}

	function abandon(enc) {
		if (enc == current) {
			current = null;
			failed = true;
		}
		enc.timer?.cancel();
		enc.job?.stop();
		for (let item in enc.frames) {
			item.ready = true;
			item.level = -1;
		}
		enc.frames = [];
		drain();
	}

	function arm(enc) {
		enc.timer?.cancel();
		if (length(enc.frames))
			enc.timer = loop.timer(800, () => abandon(enc));
	}

	function flush() {
		if (current) {
			current.job.input.end();
			current = null;
		}
	}

	function receive(enc, chunk) {
		enc.raw += chunk;
		while (length(enc.raw) >= 7) {
			let h = enc.raw, b = ord(h, 2), c = ord(h, 3);
			let n = ((c & 3) << 11) | (ord(h, 4) << 3) | (ord(h, 5) >> 5);
			let fmt = (((b >> 2) & 15) << 4) | ((b & 1) << 2) | (c >> 6);
			check(ord(h) == 255 && (ord(h, 1) & 0xf7) == 0xf1 && (b >> 6) == 1 &&
			      fmt == enc.layout && n > 7 && !(ord(h, 6) & 3), 'codec');
			if (length(h) < n)
				return;
			enc.raw = substr(h, n);
			if (enc.priming) {
				// The AAC encoder inserts one frame of delay.
				enc.priming = false;
				continue;
			}
			let item = shift(enc.frames);
			check(item, 'codec');
			let count = n - 7 + 2;
			item.data = pack('>I', (8 << 24) | count) + substr(item.tag, 4, 9) +
				substr(h, 7, n - 7) + pack('>I', count + 11);
			item.level = enc.volume;
			item.ready = true;
			arm(enc);
			drain();
		}
	}

	function start() {
		check(length(encoders) < 3, 'busy');
		let enc = { volume, layout: layout(config), frames: [], raw: '', priming: true };
		let filter = sprintf('volume=%.2f,alimiter=limit=0.90:level=0:latency=1', volume / 100.0);
		enc.job = run('ffmpeg', [ '-nostdin', '-loglevel', 'error', '-xerror', '-probesize', '32',
			'-analyzeduration', '1', '-f', 'flv', '-i', 'pipe:0', '-map', '0:a:0', '-af', filter,
			'-c:a', 'aac', '-b:a', '160k', '-flush_packets', '1', '-f', 'adts', 'pipe:1' ], {
			input: true, limit: 2 << 20,
			output: data => {
				try { receive(enc, data); }
				catch (_) { abandon(enc); }
			},
			exit: () => {
				splice(encoders, index(encoders, enc), 1);
				if (enc == current || length(enc.frames))
					abandon(enc);
			}
		});
		push(encoders, enc);
		current = enc;
		check(enc.job.input.write(HEADER + config), 'codec');
	}

	function feed(tag) {
		if (closed)
			return;
		let now = millis(), item = { tag, ready: true };
		if (ord(tag) == 8) {
			last = now;
			let level = volume;
			if (now >= checked) {
				checked = now + 500;
				try { level = requested(); }
				catch (_) {}
			}
			let aac = length(tag) >= 17 && (ord(tag, 11) >> 4) == 10;
			let header = aac && ord(tag, 12) == 0;
			if (level != volume || header) {
				flush();
				volume = level;
				failed = false;
			}
			if (header) {
				config = length(tag) <= 128 && layout(tag) ? tag : null;
				item.level = 0;
			}
			else {
				if (!aac || length(tag) <= 17 || ord(tag, 12) != 1) {
					flush();
					config = null;
				}
				item.level = volume == 100 ? 100 : -1;
				if (volume != 100 && config && !failed) {
					try {
						if (!current)
							start();
						check(current.job.input.write(tag), 'codec');
						item.ready = false;
						push(current.frames, item);
						if (length(current.frames) == 1)
							arm(current);
					}
					catch (_) {
						if (current)
							abandon(current);
						failed = true;
					}
				}
			}
		}
		else if (current && now - last > 300)
			flush();
		push(waiting, item);
		size += length(tag);
		if (size > (2 << 20) || length(waiting) > 128)
			for (let enc in slice(encoders))
				abandon(enc);
		drain();
	}

	return { feed, status: now => now - last <= 3000 ? applied : 0,
		finish: cb => { flush(); finish = cb; drain(); },
		close: () => {
			closed = true;
			waiting = [];
			finish = null;
			for (let enc in encoders) {
				enc.timer?.cancel();
				enc.job.stop();
			}
		}
	};
};
