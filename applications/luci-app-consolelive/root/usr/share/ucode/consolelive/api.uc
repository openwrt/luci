// Isolate blocking grant refresh and DNS/TLS work from the relay loop.
// One private JSON request per child. No token, callback, or URL in argv.
import { run, directory } from 'consolelive.process';
import { check, compact, problem } from 'consolelive.core';

export function call(request, callback) {
	let raw = '', job;
	try {
		job = run('ucode', [ '-L', directory + '/..', directory + '/worker.uc' ], {
			input: true, limit: 131072, timeout: 27000,
			output: chunk => {
				check(length(raw) + length(chunk) <= 524288);
				raw += chunk;
			},
			exit: code => {
				let reply;
				try { reply = json(raw); }
				catch (_) {}
				if (code || job.error || type(reply) != 'object')
					callback('network');
				else if (reply.ok !== true)
					callback(problem(reply.error));
				else
					callback(null, reply.value);
			}
		});
		job.input.end(compact(request));
	}
	catch (_) {
		callback('network');
	}
	return job;
};

export function client(work, name, options, web, dispatch) {
	return (op, args, callback) => (dispatch || call)({ work, name, options, web: !!web, op, args: args || {} }, callback);
};
