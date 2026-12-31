// Local comment overlay for one console. No upstream socket. Ignore
// authentication and client messages without retaining or echoing them.
import * as loop from 'uloop';
import { clean, nickname } from 'consolelive.text';
import { randomBytes } from 'consolelive.core';
import { listen, lines } from 'consolelive.stream';

const CAPS = [ 'twitch.tv/tags', 'twitch.tv/commands', 'twitch.tv/membership' ];

export function escapeTag(value) {
	return replace(value, /[\\; \r\n]/g, c => ({
		'\\': '\\\\', ';': '\\:', ' ': '\\s', '\r': '', '\n': ''
	})[c]);
};

export function parseLine(line) {
	line = replace(rtrim(line, '\r\n'), /^(@[^ ]* +)?(:[^ ]* +)?/, '');
	let pos = index(line, ' :');
	let head = split(trim(pos < 0 ? line : substr(line, 0, pos)), / +/);
	let command = uc(shift(head) || '');
	return { command, args: head, trailing: pos < 0 ? null : substr(line, pos + 2) };
};

function tags(display, message) {
	return '@badges=;color=' + (message ? '#1E90FF' : '') + ';display-name=' + escapeTag(display) +
		';emotes=;id=' + (message ? hexenc(randomBytes(8)) : '') +
		';mod=0;room-id=0;subscriber=0;tmi-sent-ts=' + time() * 1000 + ';turbo=0;user-id=0;user-type= ';
}

function welcome(client) {
	client.welcomed = true;
	for (let item in [
		[ '001', 'Welcome, GLHF!' ], [ '002', 'Your host is tmi.twitch.tv' ],
		[ '003', 'This server is rather new' ], [ '004', '-' ], [ '375', '-' ],
		[ '372', 'You are in a maze of twisty passages, all alike.' ], [ '376', '>' ]
	])
		client.send(':tmi.twitch.tv ' + item[0] + ' ' + client.nick + ' :' + item[1]);
	client.send(tags(client.nick) + ':tmi.twitch.tv GLOBALUSERSTATE');
}

function membership(client, action) {
	let n = client.nick, ch = client.channel;
	client.send(':' + n + '!' + n + '@' + n + '.tmi.twitch.tv ' + action + ' ' + ch);
	if (action != 'JOIN')
		return;
	client.send(':tmi.twitch.tv 353 ' + n + ' = ' + ch + ' :' + n);
	client.send(':tmi.twitch.tv 366 ' + n + ' ' + ch + ' :End of /NAMES list');
	client.send('@emote-only=0;followers-only=-1;r9k=0;rituals=0;room-id=0;slow=0;subs-only=0 :tmi.twitch.tv ROOMSTATE ' + ch);
	client.send(tags(n) + ':tmi.twitch.tv USERSTATE ' + ch);
}

export function irc(host, expected, changed, port) {
	let server, retry;
	function joined() {
		return filter(server?.clients || [], c => !!c.channel && !c.closed);
	}
	function notify() {
		changed(server ? 'ready' : 'off', length(joined()));
	}

	function handle(c, line) {
		if (c.closed || index(line, '\0') >= 0 || index(line, '\r') >= 0)
			return;
		let msg = parseLine(line), args = msg.args, value = msg.trailing ?? args[0] ?? '';
		switch (msg.command) {
		case 'CAP':
			let sub = uc(args[0] || '');
			if (sub == 'REQ') {
				let requested = split(msg.trailing ?? join(' ', slice(args, 1)), / +/);
				let supported = filter(requested, cap => index(CAPS, cap) >= 0);
				if (length(supported))
					c.send(':tmi.twitch.tv CAP * ACK :' + join(' ', supported));
			}
			else if (sub == 'LS' || sub == 'LIST')
				c.send(':tmi.twitch.tv CAP * ' + (sub == 'LS' ? 'LS' : 'ACK') + ' :twitch.tv/tags twitch.tv/commands');
			break;
		case 'NICK':
			c.nick = nickname(value) || c.nick;
			if (!c.welcomed)
				welcome(c);
			break;
		case 'JOIN':
			let target = trim(split(value, ',')[0]);
			let channel = target ? nickname((substr(target, 0, 1) == '#' ? '' : '#') + target, true) : '';
			if (channel) {
				c.channel = channel;
				membership(c, 'JOIN');
				notify();
			}
			break;
		case 'PART':
			if (c.channel)
				membership(c, 'PART');
			c.channel = null;
			notify();
			break;
		case 'PING':
			let token = msg.trailing ?? join(' ', args);
			c.send(':tmi.twitch.tv PONG tmi.twitch.tv :' + (token || 'tmi.twitch.tv'));
			break;
		case 'QUIT':
			c.end(':tmi.twitch.tv ERROR :Closing Link: ' + c.nick + '\r\n');
			break;
		}
	}

	function accept(peer, address) {
		if (address !== expected)
			return peer.close();
		peer.timeout(0);
		peer.nick = 'viewer';
		peer.send = text => peer.write(text + '\r\n');
		let ping = loop.interval(60000, () => peer.send('PING :tmi.twitch.tv'));
		peer.callbacks.data = lines(line => {
			if (peer.closed)
				return;
			ping.set(60000);
			handle(peer, line);
		}, 8191);
		peer.onclose = () => {
			ping.cancel();
			notify();
		};
		notify();
	}

	function start() {
		try {
			server = listen(host, port || 6667, accept, { max: 8, limit: 65536 });
			notify();
		}
		catch (_) {
			changed('error', 0);
			retry = loop.timer(5000, start);
		}
	}

	function publish(text, display) {
		let value = clean(text, 300, 'chat');
		if (!value)
			return 0;
		let name = clean(display, 32, 'chat'), nick = nickname(name) || 'viewer';
		let prefix = tags(name || 'Viewer', true) + ':' + nick + '!viewer@viewer.tmi.twitch.tv PRIVMSG ';
		let count = 0;
		for (let client in joined())
			if (client.send(prefix + client.channel + ' :' + value))
				count++;
		return count;
	}

	return { start, publish, close: () => {
		retry?.cancel();
		server?.close();
		server = null;
		notify();
	} };
};
