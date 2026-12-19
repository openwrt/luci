'use strict';

import * as ssh from 'remote-target.ssh';

const ALLOWED_UCI_ACTIONS = {
	'get': true,
	'set': true,
	'add': true,
	'delete': true,
	'commit': true,
	'changes': true,
	'revert': true,
	'order': true,
	'rename': true,
	'configs': true,
	'state': true,
	'reload_config': true
};

function isSafeIdent(s) {
	return type(s) == 'string' && length(s) > 0 && match(s, /^[a-zA-Z0-9_-]+$/) != null;
}

function isSafeSection(s) {
	return type(s) == 'string' && length(s) > 0 && match(s, /^[a-zA-Z0-9_@\[\]-]+$/) != null;
}

function parseUciCliValue(rawVal) {
	let s = trim(rawVal ?? '');
	if (!length(s))
		return '';

	let tokens = [];
	let pos = 0;
	while (pos < length(s)) {
		while (pos < length(s) && substr(s, pos, 1) == ' ')
			pos++;
		if (pos >= length(s))
			break;

		if (substr(s, pos, 1) == "'") {
			pos++;
			let buf = '';
			while (pos < length(s)) {
				if (substr(s, pos, 4) == "'\\''") {
					buf += "'";
					pos += 4;
				} else if (substr(s, pos, 1) == "'") {
					pos++;
					break;
				} else {
					buf += substr(s, pos, 1);
					pos++;
				}
			}
			push(tokens, buf);
		} else {
			let nextSp = index(s, ' ', pos);
			if (nextSp < 0) {
				push(tokens, substr(s, pos));
				break;
			}
			push(tokens, substr(s, pos, nextSp - pos));
			pos = nextSp + 1;
		}
	}

	if (length(tokens) == 0)
		return '';
	if (length(tokens) == 1)
		return tokens[0];
	return tokens;
}

function parseUciCliShow(raw) {
	let values = {};
	let anonIdx = 0;

	for (let line in split(raw ?? '', '\n')) {
		let eq = index(line, '=');
		if (eq <= 0)
			continue;

		let key = substr(line, 0, eq);
		let rawVal = substr(line, eq + 1);
		let parts = split(key, '.');

		if (length(parts) == 2) {
			let sec = parts[1];
			let secType = parseUciCliValue(rawVal);
			values[sec] = {
				'.anonymous': index(sec, 'cfg') == 0,
				'.type': type(secType) == 'array' ? secType[0] : secType,
				'.name': sec,
				'.index': anonIdx++
			};
		} else if (length(parts) == 3) {
			let sec = parts[1];
			let opt = parts[2];
			let val = parseUciCliValue(rawVal);
			if (!values[sec])
				values[sec] = { '.name': sec };

			if (exists(values[sec], opt)) {
				let cur = values[sec][opt];
				if (type(cur) != 'array')
					cur = [ cur ];
				if (type(val) == 'array')
					values[sec][opt] = [ ...cur, ...val ];
				else
					push(cur, val);
				values[sec][opt] = cur;
			} else {
				values[sec][opt] = val;
			}
		}
	}

	return { values };
}

export function handleCall(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let action = req.args?.action;
	let params = req.args?.params_json || '{}';
	let useLegacy = !!req.args?.use_legacy;

	if (ssh.validateTarget(ip, user) || !action || !ALLOWED_UCI_ACTIONS[action])
		return {};

	let parsedParams = {};
	try { parsedParams = json(params) ?? {}; } catch (e) { return {}; }
	if (type(parsedParams) != 'object')
		return {};

	if (action == 'reload_config') {
		ssh.run(ip, user, 'reload_config 2>/dev/null || /etc/init.d/network reload 2>/dev/null; ubus call network.wireless up 2>/dev/null; wifi reload 2>/dev/null || wifi up 2>/dev/null; echo "{}"', null, { useLegacy });
		return {};
	}

	let cfg = parsedParams.config;

	if (action == 'get' && isSafeIdent(cfg)) {
		let cli = ssh.run(ip, user, `uci -X show ${ssh.shellQuote(cfg)} 2>/dev/null`, null, { useLegacy });
		return parseUciCliShow(cli);
	}

	if (action == 'state' && isSafeIdent(cfg)) {
		let cli = ssh.run(ip, user, `uci -X -P /var/state show ${ssh.shellQuote(cfg)} 2>/dev/null`, null, { useLegacy });
		return parseUciCliShow(cli);
	}

	if (action == 'configs') {
		let out = trim(ssh.run(ip, user, 'ls -1 /etc/config 2>/dev/null; printf "__PKGMGR__:"; { [ -x /usr/bin/apk ] || [ -x /bin/opkg ]; } && echo 1 || echo 0', null, { useLegacy }));
		let parts = split(out, '__PKGMGR__:');
		return {
			configs: filter(split(trim(parts[0] ?? ''), '\n'), (x) => length(x) > 0),
			has_pkg_mgr: trim(parts[1] ?? '') == '1'
		};
	}

	if (action == 'changes') {
		let qcfg = isSafeIdent(cfg) ? ssh.shellQuote(cfg) : '';
		let rawCh = ssh.run(ip, user, `uci changes ${qcfg} 2>/dev/null`, null, { useLegacy });
		let chMap = {};
		for (let line in split(trim(rawCh), '\n')) {
			if (!length(line))
				continue;
			let isRemove = (substr(line, 0, 1) == '-');
			let body = isRemove ? substr(line, 1) : line;
			let eq = index(body, '=');
			let lhs = (eq >= 0) ? substr(body, 0, eq) : body;
			let rawVal = (eq >= 0) ? substr(body, eq + 1) : '';
			let isListAdd = false;
			if (length(lhs) > 0 && substr(lhs, -1) == '+') {
				isListAdd = true;
				lhs = substr(lhs, 0, length(lhs) - 1);
			}
			let parts = split(lhs, '.');
			let cName = parts[0];
			if (!length(cName))
				continue;
			if (!chMap[cName])
				chMap[cName] = [];
			let val = parseUciCliValue(rawVal);
			if (type(val) == 'array')
				val = join(' ', val);
			if (isRemove) {
				if (length(parts) >= 3)
					push(chMap[cName], [ 'remove', parts[1], parts[2] ]);
				else if (length(parts) == 2)
					push(chMap[cName], [ 'remove', parts[1] ]);
			} else if (isListAdd && length(parts) >= 3) {
				push(chMap[cName], [ 'list-add', parts[1], parts[2], '' + val ]);
			} else if (length(parts) >= 3) {
				push(chMap[cName], [ 'set', parts[1], parts[2], '' + val ]);
			} else if (length(parts) == 2) {
				push(chMap[cName], [ 'add', parts[1], '' + val ]);
			}
		}
		return { changes: chMap };
	}

	if (action == 'set' && isSafeIdent(cfg) && isSafeSection(parsedParams.section) && type(parsedParams.values) == 'object') {
		let cmds = [];
		for (let opt, val in parsedParams.values) {
			if (!isSafeIdent(opt))
				continue;
			let targetKey = `${cfg}.${parsedParams.section}.${opt}`;
			if (type(val) == 'array') {
				push(cmds, `uci -q delete ${ssh.shellQuote(targetKey)}`);
				for (let item in val)
					push(cmds, `uci add_list ${ssh.shellQuote(targetKey + '=' + item)}`);
			} else {
				push(cmds, `uci set ${ssh.shellQuote(targetKey + '=' + val)}`);
			}
		}
		if (length(cmds) > 0)
			ssh.run(ip, user, join('; ', cmds) + ' 2>/dev/null', null, { useLegacy });
		return {};
	}

	if (action == 'add' && isSafeIdent(cfg) && isSafeIdent(parsedParams.type)) {
		let secId = '';
		let cmds = [];
		if (isSafeIdent(parsedParams.name)) {
			secId = parsedParams.name;
			push(cmds, `uci set ${ssh.shellQuote(cfg + '.' + secId + '=' + parsedParams.type)}`);
		} else {
			secId = trim(ssh.run(ip, user, `uci add ${ssh.shellQuote(cfg)} ${ssh.shellQuote(parsedParams.type)} 2>/dev/null`, null, { useLegacy }));
		}
		if (length(secId) > 0 && type(parsedParams.values) == 'object') {
			for (let opt, val in parsedParams.values) {
				if (!isSafeIdent(opt))
					continue;
				let targetKey = `${cfg}.${secId}.${opt}`;
				if (type(val) == 'array') {
					for (let item in val)
						push(cmds, `uci add_list ${ssh.shellQuote(targetKey + '=' + item)}`);
				} else {
					push(cmds, `uci set ${ssh.shellQuote(targetKey + '=' + val)}`);
				}
			}
		}
		if (length(cmds) > 0)
			ssh.run(ip, user, join('; ', cmds) + ' 2>/dev/null', null, { useLegacy });
		return { section: secId };
	}

	if (action == 'delete' && isSafeIdent(cfg) && isSafeSection(parsedParams.section)) {
		let opts = parsedParams.options ?? (parsedParams.option ? [ parsedParams.option ] : []);
		let cmds = [];
		if (length(opts) == 0) {
			push(cmds, `uci -q delete ${ssh.shellQuote(cfg + '.' + parsedParams.section)}`);
		} else {
			for (let opt in opts) {
				if (isSafeIdent(opt))
					push(cmds, `uci -q delete ${ssh.shellQuote(cfg + '.' + parsedParams.section + '.' + opt)}`);
			}
		}
		if (length(cmds) > 0)
			ssh.run(ip, user, join('; ', cmds) + ' 2>/dev/null', null, { useLegacy });
		return {};
	}

	if (action == 'rename' && isSafeIdent(cfg) && isSafeSection(parsedParams.section) && isSafeIdent(parsedParams.name)) {
		let targetKey = isSafeIdent(parsedParams.option)
			? `${cfg}.${parsedParams.section}.${parsedParams.option}`
			: `${cfg}.${parsedParams.section}`;
		ssh.run(ip, user, `uci rename ${ssh.shellQuote(targetKey)}=${ssh.shellQuote(parsedParams.name)} 2>/dev/null`, null, { useLegacy });
		return {};
	}

	if (action == 'order' && isSafeIdent(cfg) && type(parsedParams.sections) == 'array') {
		let cmds = [];
		for (let i = 0; i < length(parsedParams.sections); i++) {
			let sec = parsedParams.sections[i];
			if (isSafeSection(sec))
				push(cmds, `uci reorder ${ssh.shellQuote(cfg + '.' + sec + '=' + i)}`);
		}
		if (length(cmds) > 0)
			ssh.run(ip, user, join('; ', cmds) + ' 2>/dev/null', null, { useLegacy });
		return {};
	}

	if (action == 'commit' && isSafeIdent(cfg)) {
		ssh.run(ip, user, `uci commit ${ssh.shellQuote(cfg)} 2>/dev/null`, null, { useLegacy });
		return {};
	}

	if (action == 'revert' && isSafeIdent(cfg)) {
		ssh.run(ip, user, `uci revert ${ssh.shellQuote(cfg)} 2>/dev/null`, null, { useLegacy });
		return {};
	}

	return {};
}
