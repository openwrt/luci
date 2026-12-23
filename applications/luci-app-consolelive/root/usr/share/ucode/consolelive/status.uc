import { command } from 'consolelive.descriptors';
import * as fs from 'fs';
import { cursor } from 'uci';
import { statvfs } from 'luci.core';
import { volume } from 'consolelive.control';

const work = '/var/run/consolelive/';

function read(name) {
	return trim(fs.readfile(work + name, 65536) || '');
}

function report(name, fallback) {
	try {
		let result = json(read(name));
		if (type(result) == 'object')
			return result;
	}
	catch (e) {}
	return fallback;
}

function alive(name) {
	let pid = read(name);
	return !!match(pid, /^[1-9][0-9]*$/) && int(pid) > 1 && fs.access('/proc/' + pid);
}

function storage(result) {
	let stat = statvfs('/var/run');
	if (stat)
		result.low_space = stat.bavail * stat.frsize < 8388608;
}

function numeric(value) {
	let digits = match(value || '', /^[0-9]+/);
	return digits ? int(digits[0], 10) : 0;
}

function diagnose(main) {
	let mode = main.mode;
	let result = {
		mode: index([ 'rtmp', 'http', 'studio', 'lan' ], mode) >= 0 ? mode : '',
		enabled: main.enabled === '1',
		ps5_redirect: main.ps5_redirect === '1',
		ps5_chat: main.ps5_chat === '1',
		configured: !!main.publisher && main.approved === '1',
		neighbor: false, port: 'closed', owned: 0
	};
	for (let bin in [ 'ffmpeg', 'ucode', 'openssl', 'qrencode' ])
		result[bin] = !!fs.access('/usr/bin/' + bin, 'x');
	for (let line in split(fs.readfile('/proc/net/arp') || '', '\n')) {
		let fields = split(trim(line), /\s+/);
		if (fields[0] === main.publisher && fields[2] == '0x2')
			result.neighbor = true;
	}
	let tcp = fs.open('/proc/net/tcp');
	if (tcp) {
		for (let line = tcp.read('line'); line; line = tcp.read('line')) {
			let fields = split(trim(line), /\s+/);
			if (!match(fields[1] || '', /:2E9F$/))
				continue;
			if (fields[3] == '01') {
				result.port = 'connected';
				break;
			}
			if (fields[3] == '0A')
				result.port = 'listening';
		}
		tcp.close();
	}
	let rules = command([ 'nft', 'list', 'chain', 'ip', 'consolelive', 'protect' ], null, 65536);
	let hits = match(rules || '', /tcp dport 11935 [^\n]*counter packets ([0-9]+)/);
	if (hits)
		result.matched = numeric(hits[1]);
	let memory = match(fs.readfile('/proc/meminfo') || '', /MemAvailable:\s*([0-9]+)/);
	result.memory = int(numeric(memory?.[1]) / 1024);
	storage(result);
	for (let path in fs.glob(work + 'owned-*.json'))
		if (fs.stat(path)?.size)
			result.owned++;
	return result;
}

function metrics(result, progress) {
	let fields = {};
	for (let line in split(progress, '\n')) {
		let parts = split(line, '=');
		fields[parts[0]] = parts[0] == 'audio_volume' && parts[1] === '-1' ? -1 : numeric(parts[1]);
	}
	result.fps = fields.fps || 0;
	result.bitrate = fields.bitrate || 0;
	result.duration = int((fields.out_time_us || 0) / 1000000);
	result.audio_volume = fields.audio_volume || 0;
}

function publicRef(value) {
	return type(value) == 'string' && !!match(value, /^[a-f0-9]{24}$/);
}

export function status(method) {
	let running = alive('worker');
	let socket = fs.stat(work + 'control.sock')?.type == 'socket';
	if (method == 'studio')
		return running && socket ? report('studio', { active: false }) : { active: false };

	let now = time();
	let state = running ? 'waiting' : 'stopped';
	let session = running ? read('session') : '';
	let progress = session ? read('progress') : '';
	if (progress) {
		let age = now - fs.stat(work + 'progress')?.mtime;
		state = age >= 0 && age <= 20 ? 'streaming' : 'stalled';
	}
	else if (running && now - numeric(read('last_error')) < 15)
		state = 'retry';

	let feed = alive('chat_pid') ? split(read('chat'), /\s+/) : [];
	let current = state == 'streaming' && !!session && feed[3] === session;
	if (method == 'comments') {
		if (!current || feed[0] != 'ready')
			return { rows: [] };
		let data = report('comments', { rows: [] });
		return read('session') === session ? data : { rows: [] };
	}

	let uci = cursor();
	let main = uci.get_all('consolelive', 'main') || {};
	if (method == 'diagnose')
		return diagnose(main);

	let result = {
		state, chat: feed[0] || 'off',
		installed: !!fs.access('/usr/libexec/consolelive-chat'),
		accounts_installed: !!fs.access('/usr/libexec/consolelive-accounts'),
		studio_installed: !!fs.access('/usr/share/ucode/consolelive/studio.uc'),
		http_installed: !!fs.access('/usr/share/ucode/consolelive/media.uc'),
		enabled: main.enabled === '1', ps5_redirect: main.ps5_redirect === '1',
		ps5_chat: main.ps5_chat === '1',
		chat_sources: main.bili_chat === '1' || main.ext_chat === '1',
		studio: socket && main.mode == 'studio',
		connection_version: 1, pair_chat_version: 1
	};
	storage(result);
	if (main.mode != 'lan') {
		let level = int(main.volume, 10);
		result.volume = volume(level) && ('' + level) === main.volume ? level : 100;
	}
	if (socket && result.ps5_redirect)
		result.broadcast_version = 1;
	if (!socket && main.mode == 'studio') {
		let refs = [];
		uci.foreach('consolelive', 'target', (t) => {
			if (t.kind == 'external' && t.enabled === '1' && publicRef(t.service_ref))
				push(refs, t.service_ref);
		});
		if (length(refs))
			result.saved_services = refs;
	}
	if (main.ext_chat === '1' && publicRef(main.ext_chat_ref))
		result.ext_chat_ref = main.ext_chat_ref;

	let ingest = running ? read('ingest') : '';
	if (ingest)
		result.ingest = ingest;
	if (progress) {
		metrics(result, progress);
		result.session = session;
	}
	let http = running ? read('http') : '';
	if (http) {
		let fields = split(http, /\s+/);
		result.address = fields[0];
		result.clients = numeric(fields[1]);
		result.http_scope = fields[2] || 'device';
		result.http_limit = numeric(fields[3]) || 4;
		if (fs.stat(work + 'preview-id')?.size)
			result.reuse_link = true;
	}
	if (feed[4]) {
		let stale = feed[3] != '-' && !current;
		if (stale)
			result.chat = 'waiting';
		result.feed = feed[4];
		result.count = stale ? 0 : numeric(feed[1]);
		result.filtered = stale ? 0 : numeric(feed[2]);
	}
	else if (running && result.chat_sources)
		result.chat = 'unavailable';
	if (result.ps5_chat) {
		let irc = running && feed[4] ? split(read('irc'), /\s+/) : [];
		result.irc = irc[0] || 'off';
		result.irc_clients = numeric(irc[1]);
		if (result.irc == 'ready' &&
		    !command([ 'nft', 'get', 'element', 'ip', 'consolelive', 'ps5_chat_ports', '{ 6667 }' ], null, 0, 2000)) {
			result.irc = 'rules';
			result.irc_clients = 0;
		}
		result.ps5_sent = result.irc == 'ready' && result.irc_clients > 0 && current && feed[5] === '1';
	}
	return result;
};
