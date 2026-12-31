// One optional panel video session. Only the chosen LAN interface and
// sender can publish. No destination URL or playpath goes to a subprocess.
import { command } from 'consolelive.descriptors';
import * as loop from 'uloop';
import { check, plain, url, millis } from 'consolelive.core';
import { listen } from 'consolelive.stream';
import { transport } from 'consolelive.http';
import { receiver, publisher } from 'consolelive.rtmp';

const PORT = 11945;
export function target(fields) {
	let value = plain(fields.url, 4096, 'invalid');
	if (fields.key) {
		check(index(value, '?') < 0);
		value = rtrim(value, '/') + '/' + ltrim(plain(fields.key, 2048, 'invalid'), '/');
	}
	let parts = url(value, [ 'rtmp', 'rtmps' ], 'invalid');
	check(match(parts.authority, /^[a-zA-Z0-9.-]+(:[0-9]+)?$/) && trim(parts.path, '/') &&
	      parts.host != 'localhost' && index(parts.host, '127.') != 0 && parts.port != PORT);
	check(parts.scheme == 'rtmps' || fields.plain === true, 'plaintext');
	return parts;
};

// ucode's socket API does not expose SO_ORIGINAL_DST. Reject translated
// packets before accept(). This table only drops and never permits traffic.
export function guard(host) {
	let path = 'table ip consolelive_panel';
	if (!host)
		return system([ 'nft', 'delete', 'table', 'ip', 'consolelive_panel' ]) === 0;
	check(length(iptoarr(host)) == 4 && arrtoip(iptoarr(host)) === host, 'network');
	let rules = path + ' {}\ndelete ' + path + '\n' + path + ' {\n chain direct {\n' +
		' type filter hook input priority -5; policy accept;\n' +
		' ip daddr ' + host + ' tcp dport 11945 ct status dnat drop\n }\n}\n';
	return !!command([ 'nft', '-f', '-' ], rules);
};

export function relay(net, peer, parts, notify, options) {
	let state = { started: 0, bytes: 0, active: true };
	let server, client, remote, protocol, timeout, deadline, timer;
	let guarded = false, sending = false, ending = false, queue = [], size = 0;

	function close(reason) {
		if (!state.active)
			return;
		state.active = false;
		timer?.cancel();
		server?.close();
		remote?.close();
		if (guarded)
			guard(null);
		queue = [];
		parts = protocol = null;
		notify(reason);
	}

	function end() {
		if (ending || !state.active)
			return;
		ending = true;
		timeout = millis() + 3000;
		if (!remote)
			return close('ffmpeg');
		if (sending) {
			try {
				protocol.end();
				remote.end();
				if (parts.scheme != 'rtmps' && remote.closed)
					close(state.bytes ? 'ended' : 'ffmpeg');
			}
			catch (_) { close('ffmpeg'); }
		}
	}

	function send(type, stamp, data) {
		protocol.send(type, stamp, data);
		state.bytes += length(data);
		if (!state.started) {
			state.started = millis();
			notify('sending');
		}
	}

	function ready() {
		sending = true;
		for (let item in queue)
			send(item[0], item[1], item[2]);
		queue = [];
		if (ending) {
			ending = false;
			end();
		}
	}

	function media(type, stamp, data) {
		if (!state.active || ending)
			return;
		if (!remote) {
			remote = transport(parts, {
				data: chunk => {
					if (state.active) {
						try { protocol.feed(chunk); }
						catch (_) { close('ffmpeg'); }
					}
				},
				close: error => close(ending && state.bytes && !error ? 'ended' : 'ffmpeg')
			}, 4 << 20, options?.ca);
			protocol = publisher(parts, remote.write, ready);
			protocol.start();
		}
		if (sending)
			return send(type, stamp, data);
		size += length(data);
		check(size <= (4 << 20) && length(queue) < 1024, 'slow');
		push(queue, [ type, stamp, data ]);
	}

	function accept(stream, address) {
		if (!state.active || client || address !== peer)
			return stream.close();
		client = stream;
		client.timeout(0);
		client.onclose = reason => {
			if (reason)
				close('ffmpeg');
			else
				end();
		};
		notify('starting');
		timeout = millis() + 25000;
		deadline = millis() + 14400000;
		let receive = receiver(client.write, media, end);
		client.callbacks.data = chunk => {
			if (state.active && !ending) {
				timeout = millis() + 25000;
				receive(chunk);
			}
		};
	}

	function start() {
		// The loopback test network has no forwarding path.
		if (net.host !== '127.0.0.1') {
			check(guard(net.host), 'port');
			guarded = true;
		}
		try {
			server = listen(net.host, PORT, accept, { max: 3, device: net.device });
		}
		catch (_) {
			close('port');
			die('port');
		}
		notify('waiting');
		deadline = timeout = millis() + 300000;
		timer = loop.interval(250, () => {
			if (millis() >= min(timeout, deadline))
				close(ending && state.bytes ? 'ended' : 'timeout');
		});
	}

	state.start = start;
	state.stop = () => close('off');
	return state;
};

export function video(net, peer, fields, notify) {
	return relay(net, peer, target(fields), notify);
};
