// Official web grants, signed live requests and the optional callback
// protocol. The worker is the only caller of blocking network operations.
import * as fs from 'fs';
import { md5, sha256 } from 'digest';
import { check, plain, number, equal, hmac, url, form, compact, parameters, atomic, readObject,
         profile, uuid, randomBytes, millis, kind, problem } from 'consolelive.core';
import { clean } from 'consolelive.text';

export const ROOM = '/arcopen/fn/live/room/';
const LIVE = '/liveopen/fn/live/thirdPartyLive/';
export const MEMBER = 'https://member.bilibili.com';
export const OAUTH = 'https://api.bilibili.com/x/account-oauth2/v1/';
export const FORM = 'application/x-www-form-urlencoded';
export const JSON_TYPE = 'application/json';

export function signed(client, secret, body, version) {
	let fields = {
		'x-bili-accesskeyid': client,
		'x-bili-content-md5': md5(body || ''),
		'x-bili-signature-method': 'HMAC-SHA256',
		'x-bili-signature-nonce': uuid(),
		'x-bili-signature-version': version || '2.0',
		'x-bili-timestamp': '' + time()
	};
	let canonical = join('\n', map(sort(keys(fields)), k => k + ':' + fields[k]));
	return { ...fields, Authorization: hmac(secret, canonical), Accept: JSON_TYPE, 'Content-Type': JSON_TYPE };
};

export function biliData(response, error) {
	check(type(response?.code) == 'int', 'response');
	check(response.code == 0, (error || 'platform') + ':' + response.code);
	check(type(response.data) == 'object', 'response');
	return response.data;
};

export function callback(value, redirect, state) {
	if (type(value) == 'string') {
		let parts = url(value, [ 'https' ], 'callback');
		check(split(value, '?')[0] === redirect, 'callback');
		value = parameters(parts.query);
	}
	check(type(value) == 'object' && equal(plain(value.state, 128, 'callback'), state), 'callback');
	check(!exists(value, 'error'), 'denied');
	return plain(value.code, 1024, 'callback');
};

export function broker(options, fetch) {
	let endpoint = rtrim(plain(options.broker, 2048, 'broker_config'), '/');
	let parsed = url(endpoint, [ 'http', 'https' ], 'broker_config');
	let key = plain(options.broker_key, 256, 'broker_config');
	check((parsed.scheme == 'https' || parsed.host === '127.0.0.1') &&
	      length(key) >= 32 && index(endpoint, '?') < 0, 'broker_config');

	function request(op, id, values) {
		let body = compact({ ...(values || {}), op, id });
		let headers = { Authorization: 'Bearer ' + key, 'Content-Type': JSON_TYPE, Accept: JSON_TYPE };
		let reply = fetch(endpoint + '/v1/router', headers, body);
		check(reply.id === id && reply.ok === true, 'broker');
		return reply;
	}
	return { endpoint, request };
};

// Share the grant lock across chat, studio and account workers. A bounded
// wait on the existing lock file also works when tmpfs cannot grow.
function locked(path, fn) {
	let lock = fs.open(replace(path, /\.json$/, '.lock'), 'ae', 0600);
	check(lock, 'storage');
	let deadline = millis() + 7000;
	while (!lock.lock('xn')) {
		if (millis() >= deadline) {
			lock.close();
			die('busy');
		}
		sleep(50);
	}
	let result;
	try { result = fn(); }
	catch (e) {
		lock.close();
		die(problem(e));
	}
	lock.close();
	return result;
}

export function provider(work, name, options, web, fetch) {
	check(web || profile(name), 'config');
	let client = plain(web ? options.dy_client : options.bili_client, 128, 'config');
	let secret = plain(web ? options.dy_secret : options.bili_secret, 512, 'config');
	let redirect = web ? options.dy_redirect : options.redirect;
	check(url(redirect, [ 'https' ], 'config').path && index(redirect, '?') < 0, 'config');
	let path = work + (web ? '/douyin-web.json' : '/oauth-' + name + '.json');
	let binding = sha256(compact([ client, secret, redirect ]));
	let expected = options.expected_room ?? '', biz = options.biz_code ?? '', area = options.area ?? '';
	if (!web && expected !== '')
		number(expected, 'config');

	function links(state) {
		if (web) {
			let link = 'https://open.douyin.com/platform/oauth/connect?' + form({
				client_key: client, response_type: 'code', scope: 'user_info', redirect_uri: redirect, state });
			return [ link, link ];
		}
		let query = form({ client_id: client, gourl: redirect, state });
		return [ 'https://account.bilibili.com/h5/account-h5/auth/oauth?navhide=1&callback=skip&' + query,
			'https://account.bilibili.com/pc/account-pc/auth/oauth?' + query ];
	}

	function grantCallback(data, id, subject) {
		if (type(data) == 'string') {
			try { data = json(data); }
			catch (_) { die('callback'); }
		}
		check(type(data) == 'object' && data.third_live_uuid === id && data.open_id === subject &&
		      (!exists(data, 'biz_code') || data.biz_code === biz), 'callback');
		return plain(data.live_token, 2048, 'callback');
	}

	function stored() {
		let saved = readObject(path);
		if (saved.binding !== binding || type(saved.expires) != 'int')
			return {};
		for (let field in [ 'session', 'access_token', 'refresh_token' ])
			if (type(saved[field]) != 'string' || !length(saved[field]))
				return {};
		return saved;
	}

	function post(operation, params) {
		let result = fetch('https://open.douyin.com/oauth/' + operation + '/',
			{ 'Content-Type': FORM, Accept: JSON_TYPE }, form(params)).data;
		check(type(result) == 'object' && match('' + result.error_code, /^[0-9]+$/), 'response');
		let code = int(result.error_code, 10);
		check(!code, 'oauth:' + code);
		return result;
	}

	function exchange(code, previous) {
		let refresh = code == null;
		let params = { grant_type: refresh ? 'refresh_token' : 'authorization_code' };
		if (refresh)
			params.refresh_token = previous.refresh_token;
		else
			params.code = code;
		let data, expires, account = {};
		if (web) {
			params.client_key = client;
			if (!refresh)
				params.client_secret = secret;
			data = post(refresh ? 'refresh_token' : 'access_token', params);
			account.open_id = plain(data.open_id, 256, 'oauth');
			check(!refresh || previous.open_id === account.open_id, 'changed');
			check(index(split('' + data.scope, ','), 'user_info') >= 0, 'permission');
			let ttl = int(data.expires_in, 10);
			check(match('' + data.expires_in, /^[0-9]+$/) && ttl > 0 && ttl <= 31536000, 'response');
			expires = time() + ttl;
		}
		else {
			params.client_id = client;
			params.client_secret = secret;
			data = biliData(fetch(OAUTH + (refresh ? 'refresh_token' : 'token') + '?' + form(params),
				{ 'Content-Type': FORM, Accept: JSON_TYPE }, ''), 'oauth');
			expires = data.expires_in;
			check(type(expires) == 'int' && expires > 0, 'oauth');
			if (expires < 31536000)
				expires += time();
			check(expires > time(), 'oauth');
		}
		account.access_token = plain(data.access_token);
		account.refresh_token = plain(data.refresh_token ?? (web ? previous.refresh_token : null));
		account.expires = expires;
		account.binding = binding;
		account.session = previous.session || hexenc(randomBytes(16));
		account.nickname = previous.nickname || '';
		check(atomic(path, compact(account)), 'storage');
		return account.access_token;
	}

	function token(code, logout) {
		return locked(path, () => {
			if (logout) {
				if (fs.access(path))
					check(fs.unlink(path), 'storage');
				return;
			}
			if (code != null)
				return exchange(code, {});
			let data = stored();
			check(data.session && (data.expires > time() || web), 'oauth');
			return data.expires - time() < 600 ? exchange(null, data) : plain(data.access_token);
		});
	}

	function api(path, args) {
		args ||= {};
		let location = MEMBER + path + (args.query ? '?' + form(args.query) : '');
		let body = args.post ? '' : null;
		let asForm = args.fields && options.encoding != 'json' && !args.json;
		if (args.fields)
			body = asForm ? form(args.fields) : compact(args.fields);
		let headers = signed(client, secret, body);
		headers['Access-Token'] = token();
		headers['Content-Type'] = asForm ? FORM : JSON_TYPE;
		return biliData(fetch(location, headers, body));
	}

	function room() {
		let info = api(ROOM + 'info');
		plain(info.open_id, 256);
		let id = number('' + info.room_id, 'response');
		check(type(info.is_streaming) == 'bool' && type(info.is_banned) == 'bool', 'response');
		check(!expected || id === expected, 'wrong_room');
		return info;
	}

	function identify() {
		let session = stored().session;
		check(session, 'oauth');
		let nickname;
		try {
			if (web) {
				let access = token(), subject = plain(stored().open_id, 256, 'oauth');
				let data = post('userinfo', { access_token: access, open_id: subject });
				check(data.open_id === subject, 'changed');
				nickname = data.nickname;
			}
			else {
				let info = api('/arcopen/fn/user/account/info');
				plain(info.openid, 256);
				nickname = info.name;
			}
			check(type(nickname) == 'string', 'response');
			locked(path, () => {
				let data = stored();
				check(data.session === session, 'changed');
				data.nickname = clean(nickname, 48);
				check(atomic(path, compact(data)), 'storage');
			});
		}
		catch (e) {
			if (kind(e.message) == 'changed')
				locked(path, () => {
					if (session === stored().session)
						fs.unlink(path);
				});
			// Bilibili public profile and room scopes are independent.
			if (web)
				die(problem(e));
		}
	}

	function grant(id, subject) {
		check(type(area) == 'string' && match(area, /^[1-9][0-9]{0,9}$/), 'area');
		let fields = { biz_code: plain(biz, 256, 'config'), open_id: subject, live_area_id: area, third_live_uuid: id };
		let link = api(LIVE + 'grantUrl', { query: fields }).grant_url;
		let host = url(link, [ 'https' ], 'response').host;
		check(host == 'bilibili.com' || match(host, /\.bilibili\.com$/), 'response');
		return link;
	}

	function end(record) {
		let data = api(LIVE + 'endLive', { fields: { biz_code: biz, open_id: record.open_id,
			live_key: record.live_key, third_live_uuid: record.id } });
		check(data.open_id === record.open_id, 'response');
	}

	return { path, binding, biz, expected, stored, links, identify, api, room, grant, grantCallback, end,
		authorized: () => (stored().expires || 0) > time(),
		session: () => stored().session,
		callback: (value, state) => callback(value, redirect, state),
		signIn: code => { token(plain(code, 1024, 'callback')); identify(); },
		logout: () => token(null, true),
		refresh: () => {
			let ttl = (stored().expires || 0) - time();
			if (ttl > 0 && ttl < 600)
				token();
		},
		start: (subject, key) => api(LIVE + 'startLive', { fields: {
			biz_code: biz, open_id: subject, live_token: key } })
	};
};
