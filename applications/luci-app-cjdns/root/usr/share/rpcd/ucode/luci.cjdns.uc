#!/usr/bin/env ucode

'use strict';

import { mkdtemp, popen, readfile, rmdir, unlink } from 'fs';
import { cursor } from 'uci';

const CJDROUTECONF = '/usr/bin/cjdrouteconf';

function getConfig() {
	const proc = popen(`${CJDROUTECONF} get 2>/dev/null`, 'r');
	if (!proc)
		return { error: 'Unable to run cjdrouteconf' };

	const config = proc.read('all');
	const code = proc.close();

	if (code != 0)
		return { error: `cjdrouteconf get failed with exit code ${code}` };

	return { config };
}

function setConfig(config) {
	if (type(config) != 'string' || !length(trim(config)))
		return { error: 'No configuration given' };

	const dir = mkdtemp();
	if (!dir)
		return { error: 'Unable to create a temporary directory' };

	// The JSON holds the private key, so pipe it instead of writing it to a file
	const log = `${dir}/output`;
	const proc = popen(`${CJDROUTECONF} set >${log} 2>&1`, 'w');
	let code, output;

	if (proc) {
		proc.write(config);
		code = proc.close();
		output = trim(readfile(log, 4096) ?? '');
	}

	unlink(log);
	rmdir(dir);

	if (!proc)
		return { error: 'Unable to run cjdrouteconf' };

	if (code != 0)
		return { error: output || `cjdrouteconf set failed with exit code ${code}` };

	// cjdrouteconf only stages its changes
	const uci = cursor();
	if (!uci.load('cjdns') || !uci.commit('cjdns'))
		return { error: 'Unable to commit the cjdns configuration' };

	if (system([ '/etc/init.d/cjdns', 'reload' ]) != 0)
		return { error: 'Configuration saved, but reloading cjdns failed' };

	uci.unload('cjdns');

	return { result: true };
}

const methods = {
	getJSON: {
		call: getConfig
	},
	setJSON: {
		args: { config: '' },
		call: (request) => setConfig(request.args.config)
	}
};

return { 'luci.cjdns': methods };
