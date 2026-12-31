// Pass through complete FLV records with the data muxer. Some OpenWrt
// builds lack an H.264 parser even when the full FFmpeg library is installed.
import * as loop from 'uloop';
import { millis, destination, check } from 'consolelive.core';
import { run } from 'consolelive.process';
import { lines } from 'consolelive.stream';

export function command(address, monitor) {
	destination(address);
	let args = [ '-nostdin', '-hide_banner', '-loglevel', monitor ? 'error' : 'quiet', '-nostats' ];
	if (monitor)
		push(args, '-stats_period', '2', '-progress', 'pipe:1');
	push(args, '-f', 'data', '-i', 'pipe:0', '-map', '0:0', '-c', 'copy');
	if (index(address, 'rtmps://') == 0)
		push(args, '-tls_verify', '1', '-ca_file', '/etc/ssl/certs/ca-certificates.crt');
	push(args, '-rw_timeout', monitor ? '15000000' : '45000000',
		'-flush_packets', '1', '-f', 'data', address);
	return args;
};

// Never persist raw FFmpeg errors. Even an unrelated failure can include the key.
export function classify(line) {
	line = lc(line);
	for (let entry in [
		[ /denied|unauthorized|forbidden|bad ?name|authentication|not permitted/, 'rejected' ],
		[ /resolve|getaddrinfo/, 'dns' ], [ /certificate|tls|ssl/, 'tls' ],
		[ /timed out/, 'timeout' ], [ /connection refused/, 'refused' ],
		[ /unknown protocol|protocol not found|unrecognized option/, 'ffmpeg' ],
		[ /codec|invalid data|not compatible/, 'codec' ]
	])
		if (match(line, entry[0]))
			return entry[1];
	return null;
};

export function advanced(progress, data) {
	let moved = false;
	for (let key in [ 'frame', 'out_time_us', 'total_size' ]) {
		let value = data[key];
		if (!match(value || '', /^[0-9]{1,20}$/))
			continue;
		let n = int(value, 10);
		if (!n)
			continue;
		// A header alone must not trigger a switch away from a live output.
		if (n > (progress[key] || 0) && (exists(progress, key) || key != 'total_size'))
			moved = true;
		progress[key] = max(progress[key] || 0, n);
	}
	return moved;
};

export function output(source, address, title, callbacks) {
	let state = { address, last: millis(), first: 0, duration: 0, rate: 0, total: 0 };
	let job, timer, error, data = {}, progress = {}, lastSize = 0, sink;

	function monitor(line) {
		let key = split(line, '=')[0];
		if (index([ 'out_time_us', 'total_size', 'frame', 'bitrate' ], key) >= 0)
			data[key] = trim(substr(line, length(key) + 1));
		else if (key == 'progress') {
			if (advanced(progress, data)) {
				let now = millis(), delta = now - state.last;
				state.last = now;
				state.first ||= now;
				state.duration = int((progress.out_time_us || 0) / 1000000) || int((now - state.first) / 1000);
				state.rate = int(+(split(data.bitrate || '', 'k')[0])) || 0;
				if (!state.rate && delta > 250)
					state.rate = max(0, int(8 * (sink.bytes - lastSize) / delta));
				state.total = int((progress.total_size || sink.bytes) / 1024);
				lastSize = sink.bytes;
				if (!state.stopped)
					callbacks.progress();
			}
			data = {};
		}
	}

	function stop(reason) {
		if (state.stopped)
			return;
		state.stopped = true;
		timer?.cancel();
		source.unsubscribe(sink);
		job.stop();
		callbacks.done(reason);
	}

	job = run('ffmpeg', command(address, true), {
		input: true, limit: 2 << 20, output: lines(monitor, 32768),
		errors: lines(line => { error = classify(line) || error; }, 32768),
		exit: () => stop(error || 'disconnect')
	});
	sink = source.subscribe(job.input, title);
	timer = loop.interval(400, () => {
		if (job.input.closed)
			stop(error || (job.error == 'slow' ? 'slow' : 'disconnect'));
		else if (millis() - state.last > (state.first ? 20000 : 30000))
			stop('timeout');
	});
	state.stop = stop;
	return state;
};

export function direct(address, failed) {
	let job, timer, done, configured = false, prefix = '', ending = false;
	function feed(tag, header, track) {
		let kind = ord(tag);
		if ((kind != 8 && kind != 9) || length(tag) <= 15)
			return track(tag, false);
		let video = kind == 9, codec = video ? (ord(tag, 11) & 15) : 0;
		let avc = codec == 7 && length(tag) > 20, setup = avc && ord(tag, 12) == 0;
		configured ||= setup;
		let picture = (codec >= 1 && codec <= 6) || (avc && configured && ord(tag, 12) == 1);
		let key = picture && (ord(tag, 11) >> 4) == 1;
		track(tag, key, picture);
		if (!job) {
			if (!key) {
				if (!video || setup) {
					check(length(prefix) + length(tag) <= (4 << 20), 'codec');
					prefix += tag;
				}
				return;
			}
			job = run('ffmpeg', command(address, false), {
				input: true, limit: 8 << 20,
				exit: code => {
					timer?.cancel();
					if (done)
						done(code ? 'disconnect' : null);
					else if (!ending)
						failed('disconnect');
				}
			});
			check(job.input.write(header + prefix), 'disconnect');
			prefix = null;
		}
		check(job.input.write(tag), 'disconnect');
	}

	return { feed, finish: cb => {
		if (!job || job.exited)
			return cb('disconnect');
		done = cb;
		job.input.end();
		timer = loop.timer(10000, () => job.stop());
	}, close: () => {
		ending = true;
		done = null;
		timer?.cancel();
		job?.stop();
	} };
};
