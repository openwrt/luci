#!/usr/bin/env ucode

'use strict';

import { basename, dirname, open, readfile, realpath, stat } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as socket from 'socket';

const LOG_DIR = '/var/log/smartdns';
const LOG_MAX_BYTES = 64 * 1024;
const LOG_MAX_LINES = 500;
const PROBE_TIMEOUT_MS = 2000;

function uciFirst(uci, option) {
	return uci.get_first('smartdns', 'smartdns', option);
}

function processAge(pid) {
	const statLine = readfile(`/proc/${pid}/stat`);
	const uptimeLine = readfile('/proc/uptime');
	if (!statLine || !uptimeLine)
		return null;

	const closeParen = index(statLine, ')');
	if (closeParen < 0)
		return null;

	/* Fields after the parenthesised comm start at field 3, so the
	 * starttime field (22) is at index 19 of the remainder. */
	const fields = split(trim(substr(statLine, closeParen + 1)), /\s+/);
	if (length(fields) < 20)
		return null;

	/* USER_HZ is 100 on OpenWrt targets. */
	const startSeconds = int(int(fields[19]) / 100);
	const upSeconds = int(split(trim(uptimeLine), /\s+/)[0]);
	return upSeconds - startSeconds;
}

function servicePid() {
	let reply = null;
	try {
		const bus = connect();
		if (bus) {
			reply = bus.call('service', 'list', { name: 'smartdns' });
			bus.disconnect();
		}
	}
	catch {
		reply = null;
	}

	const pid = int(reply?.smartdns?.instances?.smartdns?.pid);
	return pid > 0 ? pid : null;
}

function responds(port) {
	const sock = socket.create(socket.AF_INET, socket.SOCK_DGRAM | socket.SOCK_NONBLOCK);
	if (!sock)
		return false;

	let ok = false;
	try {
		/* Any reply to a SOA query for "local" proves the listener answers. */
		if (sock.connect('127.0.0.1', port)) {
			sock.send(chr(0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0,
				5, 108, 111, 99, 97, 108, 0, 0, 6, 0, 1));
			const ready = socket.poll(PROBE_TIMEOUT_MS, [sock, socket.POLLIN]);
			if (ready && (ready[0][1] & socket.POLLIN)) {
				const reply = sock.recv(512);
				ok = reply != null && length(reply) >= 12;
			}
		}
	}
	catch {
		ok = false;
	}
	sock.close();
	return ok;
}

function getStatus() {
	const uci = cursor();
	const enabledRaw = uciFirst(uci, 'enabled');
	const port = int(uciFirst(uci, 'port')) || 53;

	const result = {
		state: 'unknown',
		port: port
	};

	/* An unset enabled option defaults to running in the init script;
	 * the shipped default configuration sets it to '0'. */
	if (enabledRaw && enabledRaw !== '1') {
		result.state = 'disabled';
		return result;
	}

	const pid = servicePid();
	if (!pid) {
		result.state = 'silent';
		return result;
	}

	if (responds(port))
		result.state = 'working';
	else if (uciFirst(uci, 'bind_device') === '1')
		result.state = 'unchecked';
	else if ((processAge(pid) ?? 60) < 60)
		result.state = 'starting';
	else
		result.state = 'silent';

	return result;
}

function openLog(forWrite) {
	/* Confine the viewer to the SmartDNS log directory: rpcd runs as root,
	 * so a configured path must not be usable to read or truncate other files. */
	const configured = uciFirst(cursor(), 'log_file') || LOG_DIR + '/smartdns.log';
	if (index(configured, LOG_DIR + '/') != 0)
		return { error: 'invalid' };

	const info = stat(configured);
	if (!info)
		return { error: 'missing' };

	const parent = realpath(dirname(LOG_DIR));
	const directory = realpath(LOG_DIR);
	const resolved = realpath(configured);
	if (!parent || directory != parent + '/' + basename(LOG_DIR) ||
	    index(resolved ?? '', directory + '/') != 0 ||
	    info.type != 'file' || info.nlink != 1)
		return { error: 'invalid' };

	const file = open(resolved, forWrite ? 'r+' : 'r');
	if (!file)
		return { error: 'io' };

	const descriptor = '/proc/self/fd/' + file.fileno();
	const opened = stat(descriptor);
	if (realpath(descriptor) != resolved || opened?.type != 'file' || opened.nlink != 1) {
		file.close();
		return { error: 'invalid' };
	}

	return { file: file, size: opened.size };
}

function readLog() {
	const log = openLog(false);
	if (log.error)
		return log;

	const offset = max(0, log.size - LOG_MAX_BYTES);
	if (!log.file.seek(offset)) {
		log.file.close();
		return { error: 'io' };
	}

	const text = log.file.read(LOG_MAX_BYTES);
	log.file.close();
	if (text == null)
		return { error: 'io' };

	let tail = text;
	if (offset) {
		const newline = index(text, '\n');
		if (newline >= 0)
			tail = substr(text, newline + 1);
	}

	const lines = split(tail, '\n');
	const lineCount = length(lines) - (substr(tail, -1) == '\n' ? 1 : 0);
	return { log: join('\n', slice(lines, max(0, lineCount - LOG_MAX_LINES))) };
}

function clearLog() {
	const log = openLog(true);
	if (log.error)
		return log;

	const cleared = log.file.truncate(0);
	log.file.close();
	return cleared ? { cleared: true } : { error: 'io' };
}

return {
	'luci.smartdns': {
		status: { call: getStatus },
		read_log: { call: readLog },
		clear_log: { call: clearLog }
	}
};
