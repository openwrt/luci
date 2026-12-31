import { stdin } from 'fs';
import { exchange, object, qr } from 'consolelive.ipc';

const path = '/var/run/livepanel/control.sock';

export function admin(method, data) {
	try {
		let status = method == 'status';
		let action = status ? 'status' : data.action;
		let input = status ? {} : object(data.input ?? '{}', 16384);
		if (action == 'display_qr') {
			// The QR code never contains a PIN, token, query or fragment.
			if (type(input.url) != 'string' ||
			    !match(input.url, /^https:\/\/[a-zA-Z0-9.-]{1,253}(:[0-9]{1,5})?\/livepanel\/$/))
				die('invalid');
			return { ok: true, qr: qr(input.url) };
		}
		return exchange(path, { channel: 'admin', action, input }, 65536);
	}
	catch (e) {
		return { ok: false, error: e.message == 'stopped' ? 'stopped' : 'invalid' };
	}
};

function request(channel) {
	let env = getenv();
	if ((channel != 'display' && channel != 'douyin') ||
	    env.HTTPS != 'on' || env.REQUEST_METHOD != 'POST' ||
	    env.QUERY_STRING || env.PATH_INFO || env.HTTP_X_FORWARDED_FOR || env.HTTP_FORWARDED ||
	    lc(trim(split(env.CONTENT_TYPE || '', ';')[0])) != 'application/json' ||
	    (env.HTTP_ORIGIN && env.HTTP_ORIGIN != 'https://' + env.HTTP_HOST) ||
	    (env.HTTP_SEC_FETCH_SITE ?? 'same-origin') != 'same-origin' ||
	    !env.REMOTE_ADDR || !env.SERVER_ADDR)
		die('denied');
	let n = int(env.CONTENT_LENGTH);
	if (!match(env.CONTENT_LENGTH || '', /^[1-9][0-9]{0,3}$/) || n > 4096)
		die('invalid');
	let raw = stdin.read(n);
	if (length(raw) != n)
		die('invalid');
	return { channel, ip: env.REMOTE_ADDR, host: env.SERVER_ADDR, input: object(raw, n) };
};

export function cgi(channel) {
	let reply;
	try {
		reply = exchange(path, request(channel), 65536);
	}
	catch (e) {
		reply = { ok: false, error: (e.message == 'stopped' || e.message == 'denied') ? e.message : 'invalid' };
	}
	if (!reply.ok)
		print('Status: 403 Forbidden\r\n');
	print('Content-Type: application/json; charset=utf-8\r\n',
	      'Cache-Control: private, no-store, max-age=0\r\n',
	      'Pragma: no-cache\r\n',
	      "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\n",
	      'Referrer-Policy: no-referrer\r\n',
	      'X-Content-Type-Options: nosniff\r\n',
	      'Cross-Origin-Resource-Policy: same-origin\r\n\r\n',
	      sprintf('%J\n', reply));
};
