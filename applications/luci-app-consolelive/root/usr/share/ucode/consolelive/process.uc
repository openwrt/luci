import * as loop from 'uloop';
import * as fs from 'fs';
import * as io from 'io';
import * as socket from 'socket';
import { check } from 'consolelive.core';
import { withStreams } from 'consolelive.descriptors';
import { channel } from 'consolelive.stream';

export const directory = sourcepath(0, true);
export const pid = fs.readlink('/proc/self');

export function run(program, args, opts) {
	opts ||= {};
	let direct = program == 'ucode';
	let job = { exited: false, stopping: false };
	let empty = io.open('/dev/null', io.O_RDWR | io.O_CLOEXEC);
	let ends = [], names = [ 'input', 'output', 'errors' ];
	let child, timeout, kill;

	function stop() {
		if (!child || job.stopping)
			return;
		job.stopping = true;
		system([ '/bin/kill', '-TERM', '' + child.pid() ]);
		kill = loop.timer(opts.grace || 3000, () => {
			if (child)
				system([ '/bin/kill', '-KILL', '' + child.pid() ]);
		});
	}

	function finished() {
		if (child || job.exited || (job.output && !job.output.closed) || (job.errors && !job.errors.closed))
			return;
		job.exited = true;
		job.input?.close();
		timeout?.cancel();
		kill?.cancel();
		opts.exit?.(job.code);
	}

	try {
		for (let name in names) {
			if (!opts[name]) {
				push(ends, empty);
				continue;
			}
			let pair = socket.pair(socket.SOCK_STREAM | socket.SOCK_CLOEXEC);
			check(pair, 'spawn');
			push(ends, pair[1]);
			job[name] = channel(pair[0], {
				data: name != 'input' ? opts[name] : null,
				close: reason => {
					if (reason && !job.stopping)
						job.error = reason;
					finished();
				}
			}, opts.limit);
		}
		if (!direct)
			args = [ directory + '/guard.uc', pid, program, ...args ];
		child = withStreams(ends, () => loop.process('ucode', args, { PATH: getenv('PATH') }, code => {
			child = null;
			job.code = code;
			finished();
		}));
	}
	catch (_) {}
	for (let end in ends)
		if (end !== empty)
			end.close();
	empty?.close();
	if (!child) {
		job.exited = true;
		for (let name in names)
			job[name]?.close();
		die('spawn');
	}
	job.pid = child.pid();
	job.stop = stop;
	if (opts.timeout)
		timeout = loop.timer(opts.timeout, () => {
			job.error = 'timeout';
			stop();
		});
	return job;
};
