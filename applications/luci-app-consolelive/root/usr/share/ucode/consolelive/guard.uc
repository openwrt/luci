// Watch a single external tool. Closing pipes alone cannot wake an idle
// RTMP listener blocked in accept(). Never address a PID after it is reaped.
import * as fs from 'fs';
import * as loop from 'uloop';
import { privateDescriptors } from './descriptors.uc';

let owner = shift(ARGV), program = shift(ARGV), child, killing, status = 1;

function alive() {
	let stat = fs.readfile('/proc/self/stat');
	return int(owner) > 1 && split(substr(stat, rindex(stat, ') ') + 2), ' ')[1] === owner;
}

function stop() {
	if (child && !killing) {
		system([ '/bin/kill', '-TERM', '' + child.pid() ]);
		killing = loop.timer(1500, () => {
			if (child)
				system([ '/bin/kill', '-KILL', '' + child.pid() ]);
		});
	}
}

if (!alive() || index([ 'ffmpeg', 'openssl' ], program) < 0)
	exit(1);
loop.init();
loop.signal('SIGTERM', stop);
loop.signal('SIGINT', stop);
privateDescriptors();
child = loop.process(program, ARGV, { PATH: getenv('PATH') }, code => {
	child = null;
	status = code;
	loop.end();
});
if (!child)
	exit(1);
let empty = fs.open('/dev/null', 'r+');
for (let fd in [ 0, 1, 2 ])
	fs.dup2(empty.fileno(), fd);
empty.close();
loop.interval(250, () => {
	if (!alive())
		stop();
});
loop.run();
exit(status);
