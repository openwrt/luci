// Private entry point. The supervisor writes one validated configuration
// over the inherited socket, never a URL in the worker command line.
import * as fs from 'fs';
import * as loop from 'uloop';
import { check } from 'consolelive.core';
import { source } from 'consolelive.flv';
import { studio } from 'consolelive.studio';

let status = 0, app, closing = false, owner = ARGV[0];
function stop() {
	if (closing)
		return;
	closing = true;
	app?.close();
}

function parent() {
	let stat = fs.readfile('/proc/self/stat');
	return int(owner) > 1 && split(substr(stat, rindex(stat, ') ') + 2), ' ')[1] === owner;
}

function done(error) {
	status = error && !closing ? 1 : 0;
	loop.end();
}

try {
	gc('start', 1200);
	let options = json(fs.stdin.read(32768));
	check(parent());
	loop.init();
	loop.signal('SIGTERM', stop);
	loop.signal('SIGINT', stop);
	loop.interval(250, () => {
		if (!parent())
			stop();
	});
	if (options.mode == 'studio' || (options.mode == 'http' && options.redirect))
		app = studio(options);
	else {
		check((options.mode == 'http' && options.viewers) || (options.mode == 'rtmp' && !options.viewers));
		app = source(options, { done });
	}
	app.start(done);
	if (!status)
		loop.run();
}
catch (_) { status = 1; }
exit(status);
