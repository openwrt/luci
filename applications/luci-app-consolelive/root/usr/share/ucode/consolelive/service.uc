// Only pass validated network fields, flags and change digests to rc.common.
// A target or volume edit must leave the publisher and its input rules alone.
import { command } from 'consolelive.descriptors';
import * as fs from 'fs';
import { sha256 } from 'digest';
import { check, compact, enabled, millis, profile } from 'consolelive.core';
import { networkRange } from 'consolelive.ingest';

export const WORK = '/var/run/consolelive';
const COMMON = [ 'interface', 'publisher', 'approved', 'ps5_redirect', 'mode', 'pc' ];
const STOP_TIMEOUT = 36000; // Allow the 35-second media shutdown and reaping.

export function directory(path) {
	fs.mkdir(path, 0700);
	let stat = fs.lstat(path);
	check(stat?.type == 'directory' && stat.uid == fs.stat('/proc/self').uid && fs.chmod(path, 0700), 'runtime');
};

function digest(section, fields) {
	return sha256(compact(map(fields, key => section?.[key] ?? '')));
}

export function plan(name, data, network) {
	let main = data.main || {};
	if (name == 'livepanel')
		return { panel: enabled(main.enabled) };
	check(name == 'consolelive');
	let iface = main.interface || 'lan', net;
	let spec = { accounts: !!main.dy_client };
	if (type(iface) == 'string' && match(iface, /^[a-zA-Z0-9_]{1,32}$/)) {
		spec.iface = iface;
		net = network(iface);
	}
	for (let section in values(data))
		if (section['.type'] == 'target' && (section.kind == 'bili' || section.kind == 'douyin'))
			spec.accounts = true;
	let mode = main.mode, device = net?.l3_device, addr = net?.['ipv4-address']?.[0];
	if (!enabled(main.enabled) || !enabled(main.approved) || !main.publisher ||
	    index([ 'http', 'studio', 'lan', 'rtmp' ], mode) < 0 || !net?.up || !addr ||
	    type(device) != 'string' || !match(device, /^[a-zA-Z0-9_.-]{1,15}$/))
		return spec;
	let subnet;
	try { subnet = networkRange(addr.address, addr.address + '/' + addr.mask).subnet; }
	catch (_) { return spec; }

	let fields = [ ...COMMON ];
	if (mode == 'http' || mode == 'studio') {
		push(fields, 'reuse_link', 'http_scope', 'http_limit');
		if (mode == 'studio')
			push(fields, 'preview');
	}
	else if (mode == 'rtmp')
		push(fields, 'url', 'key');
	spec.address = addr.address;
	spec.subnet = subnet;
	spec.device = device;
	spec.media = digest(main, fields);
	if (enabled(main.bili_chat) || enabled(main.ext_chat) || (enabled(main.ps5_redirect) && enabled(main.ps5_chat))) {
		let hash = digest(main, [ 'interface', 'publisher', 'enabled', 'approved', 'ps5_redirect',
			'ps5_chat', 'ps5_names', 'bili_chat', 'ext_chat', 'ext_chat_key', 'ext_chat_ref', 'bili_profile', 'blocked' ]);
		if (profile(main.bili_profile))
			hash += ':' + digest(data[main.bili_profile], [ 'kind', 'bili_client', 'bili_secret', 'redirect', 'expected_room' ]);
		spec.comments = hash;
	}
	return spec;
};

export function removeTable(name) {
	check(name === 'consolelive' || name === 'consolelive_panel', 'table');
	command([ 'nft', 'delete', 'table', 'ip', name ]);
};

export function instances(name, call) {
	let result = call('list');
	check(type(result) == 'object', 'service');
	if (!exists(result, name))
		return null;
	let entry = result[name];
	check(type(entry) == 'object' && (!exists(entry, 'instances') || type(entry.instances) == 'object'), 'service');
	return entry.instances || {};
};

// rc.common can finish a failed service.set without propagating its status.
// New settings are visible immediately. Removed processes can still be exiting.
export function verifyRegistration(name, call, spec, timeout) {
	let wanted = filter([ 'accounts', 'media', 'comments', 'panel' ], key => !!spec[key]);
	let deadline = millis() + (timeout ?? STOP_TIMEOUT);
	while (true) {
		let current = instances(name, call);
		check(current != null, 'service');
		for (let key in wanted) {
			let item = current[key];
			check(type(item) == 'object', 'service');
			if (key == 'media' || key == 'comments')
				check(item.env?.CONSOLELIVE_CONFIG === spec[key] &&
					item.env.CONSOLELIVE_ADDRESS === spec.address &&
					item.env.CONSOLELIVE_NETWORK === spec.subnet, 'service');
		}
		if (length(keys(current)) == length(wanted))
			return;
		check(millis() < deadline, 'stop');
		sleep(50);
	}
};

// rc.common requests deletion between stop_service and service_stopped.
// procd can forget a worker before it has actually released its sockets.
export function workerPids(current) {
	let pids = [];
	for (let instance in values(current || {})) {
		check(type(instance) == 'object', 'service');
		if (instance.running || instance.pid != null) {
			check(type(instance.pid) == 'int' && instance.pid > 1, 'service');
			push(pids, instance.pid);
		}
	}
	return pids;
};

export function waitStopped(name, call, pids, timeout) {
	check(type(pids) == 'array', 'stop');
	let deadline = millis() + (timeout ?? STOP_TIMEOUT);
	for (let pid in pids) {
		check(type(pid) == 'int' && pid > 1, 'stop');
		while (fs.access('/proc/' + pid)) {
			check(millis() < deadline, 'stop');
			sleep(50);
		}
	}
	check(instances(name, call) == null, 'stop');
};

// An explicit disable during reload must also stop the old receiver before
// removing its rules. Normal service stops are handled by rc.common.
export function stopInstances(name, call, timeout) {
	let current = instances(name, call);
	if (current == null)
		return;
	let pids = workerPids(current);
	call('delete');
	waitStopped(name, call, pids, timeout);
};

export function clear(name, keepRules) {
	if (name == 'livepanel') {
		fs.unlink('/var/run/livepanel/control.sock');
		removeTable('consolelive_panel');
		return;
	}
	for (let file in [ 'worker', 'session', 'chat', 'comments', 'chat_pid', 'studio', 'control.sock',
		'ingest', 'http', 'progress', 'accounts.sock', 'preview-id', 'irc', 'ps5.sock' ])
		fs.unlink(WORK + '/' + file);
	if (!keepRules)
		removeTable('consolelive');
};
