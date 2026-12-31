// rc.common holds the service lock and owns registration and boot links.
import * as fs from 'fs';
import { connect, error } from 'ubus';
import { check, config, enabled } from 'consolelive.core';
import {
	WORK, plan, directory, clear, instances, verifyRegistration,
	workerPids, waitStopped, stopInstances, removeTable
} from 'consolelive.service';
import { syncChat } from 'consolelive.ingest';
import { prune } from 'consolelive.accounts';

let name = ARGV[0], bus;
if (name != 'consolelive' && name != 'livepanel')
	exit(1);

function service(op) {
	let reply = bus.call('service', op, { name });
	check(!error(), 'service');
	return reply;
}

function prepare() {
	let data = config(name), main = data.main;
	let spec = plan(name, data, iface => bus.call('network.interface.' + iface, 'status'));
	if (name == 'consolelive') {
		// Keep the last guard during a transient network outage. On an
		// explicit disable, quiesce any old receiver before releasing it.
		if (!spec.media && !(enabled(main.enabled) && enabled(main.approved) && enabled(main.ps5_redirect))) {
			if (instances(name, service)?.media) {
				stopInstances(name, service);
				clear(name);
			}
			else
				removeTable(name);
		}
		if (spec.media || spec.accounts)
			directory(WORK);
		if (!spec.accounts && fs.lstat(WORK)?.type == 'directory')
			prune(WORK, data);
		if (spec.media && enabled(main.ps5_redirect) && instances(name, service)?.media?.running)
			syncChat(enabled(main.ps5_chat));
	}
	return spec;
}

try {
	bus = connect();
	check(bus, 'ubus');
	switch (ARGV[1]) {
	case 'plan':
		print(sprintf('%J\n', prepare()));
		break;
	case 'started':
		verifyRegistration(name, service, json(ARGV[2]));
		break;
	case 'stopping':
		let current = instances(name, service);
		// A repeated stop needs no procd delete. A restart must still
		// reach rc.common's start phase even if the service was absent.
		if (current == null && ARGV[2] != 'restart') {
			clear(name);
			print('absent\n');
		}
		else
			print(sprintf('%J\n', workerPids(current)));
		break;
	case 'stopped':
		waitStopped(name, service, json(ARGV[2]));
		clear(name, ARGV[3] == 'restart');
		break;
	default:
		exit(1);
	}
	bus.disconnect();
}
catch (_) {
	warn('ConsoleLive: service operation failed\n');
	exit(1);
}
