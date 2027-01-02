'use strict';

import { access, mkdtemp, popen, unlink, writefile } from 'fs';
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
	'reload_config': true,
	'init_firewall': true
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

function compileRemoteFirewallOnHost(fwCfg, ifaceJson, svcJson, mode) {
	if (!access('/usr/share/firewall4/main.uc') || !access('/usr/bin/utpl', 'x'))
		return '';

	let tmpDir = mkdtemp('/tmp/rt-fw4.XXXXXX');
	if (!tmpDir)
		return '';

	let cfgPath = `${tmpDir}/firewall`;
	let ifacePath = `${tmpDir}/iface.json`;
	let svcPath = `${tmpDir}/svc.json`;
	let tplPath = `${tmpDir}/render.ut`;

	let cleanup = () => {
		unlink(cfgPath);
		unlink(ifacePath);
		unlink(svcPath);
		unlink(tplPath);
		system(`rmdir ${ssh.shellQuote(tmpDir)} 2>/dev/null`);
	};

	if (writefile(cfgPath, fwCfg + '\n') == null ||
		writefile(ifacePath, ifaceJson + '\n') == null ||
		writefile(svcPath, svcJson + '\n') == null) {
		cleanup();
		return '';
	}

	let renderBody = (mode == 'iptables')
		? 'const defs = (fw4.state && fw4.state.defaults) || {};\n' +
		'const up = (v) => lc("" + (v || ""));\n' +
		'const pol = (p) => (up(p) == "accept") ? "ACCEPT" : "DROP";\n' +
		'const emitTarget = (t) => (up(t) == "reject") ? "-j REJECT" : `-j ${pol(t)}`;\n' +
		'const uniq = (arr) => { let seen = {}, out = []; for (let x in (arr || [])) if (x && !seen[x]) { seen[x] = true; push(out, x); } return out; };\n' +
		'const zName = (ref) => (ref && ref.zone) ? ref.zone.name : null;\n' +
		'const zDevs = (ref) => uniq((ref && ref.zone) ? ref.zone.related_physdevs : null);\n' +
		'const protoName = (pr) => (type(pr) == "object") ? (pr.any ? "all" : up(pr.name)) : up(pr);\n' +
		'const fmtPorts = (ports) => join(",", map(ports || [], p => replace("" + p, "-", ":")));\n' +
		'print("*nat\\n:PREROUTING ACCEPT [0:0]\\n:INPUT ACCEPT [0:0]\\n:OUTPUT ACCEPT [0:0]\\n:POSTROUTING ACCEPT [0:0]\\n");\n' +
		'for (let r in (fw4.state.redirects || [])) {\n' +
		'  if (r.family == 6) continue;\n' +
		'  let raddr = r.raddr ? r.raddr.addr : null;\n' +
		'  if (up(r.target) != "dnat" || !length(r.dports_pos) || !raddr) continue;\n' +
		'  let protos = (type(r.proto) == "array") ? r.proto : [ r.proto || "tcp" ];\n' +
		'  for (let pr in protos) {\n' +
		'    let p = protoName(pr);\n' +
		'    if (p != "tcp" && p != "udp") continue;\n' +
		'    let dport = fmtPorts(r.dports_pos);\n' +
		'    let dpMatch = (length(r.dports_pos) > 1) ? `-m multiport --dports ${dport}` : `--dport ${dport}`;\n' +
		'    let rport = r.rport ? fw4.port(r.rport) : null;\n' +
		'    let to = rport ? `${raddr}:${rport}` : raddr;\n' +
		'    for (let dev in zDevs(r.src))\n' +
		'      print(`-A PREROUTING -i ${dev} -p ${p} ${dpMatch} -j DNAT --to-destination ${to}\\n`);\n' +
		'  }\n' +
		'}\n' +
		'for (let z in fw4.zones()) {\n' +
		'  if (z.masq) {\n' +
		'    for (let dev in uniq(z.related_physdevs))\n' +
		'      print(`-A POSTROUTING -o ${dev} -j MASQUERADE\\n`);\n' +
		'  }\n' +
		'}\n' +
		'print("COMMIT\\n*filter\\n");\n' +
		'print(`:INPUT ${pol(defs.input)}\\n:FORWARD ${pol(defs.forward)}\\n:OUTPUT ${pol(defs.output)}\\n`);\n' +
		'for (let z in fw4.zones())\n' +
		'  print(`:zone_${z.name}_input - [0:0]\\n:zone_${z.name}_forward - [0:0]\\n:zone_${z.name}_output - [0:0]\\n`);\n' +
		'print("-A INPUT -i lo -j ACCEPT\\n-A OUTPUT -o lo -j ACCEPT\\n");\n' +
		'print("-A INPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT\\n");\n' +
		'print("-A FORWARD -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT\\n");\n' +
		'print("-A OUTPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT\\n");\n' +
		'if (defs.drop_invalid) {\n' +
		'  print("-A INPUT -m conntrack --ctstate INVALID -j DROP\\n");\n' +
		'  print("-A FORWARD -m conntrack --ctstate INVALID -j DROP\\n");\n' +
		'}\n' +
		'for (let z in fw4.zones()) {\n' +
		'  for (let dev in uniq(z.related_physdevs)) {\n' +
		'    print(`-A INPUT -i ${dev} -j zone_${z.name}_input\\n`);\n' +
		'    print(`-A FORWARD -i ${dev} -j zone_${z.name}_forward\\n`);\n' +
		'    print(`-A OUTPUT -o ${dev} -j zone_${z.name}_output\\n`);\n' +
		'  }\n' +
		'}\n' +
		'for (let r in (fw4.state.rules || [])) {\n' +
		'  if (r.family == 6) continue;\n' +
		'  let protos = (type(r.proto) == "array") ? r.proto : [ r.proto || "all" ];\n' +
		'  for (let pr in protos) {\n' +
		'    let p = protoName(pr);\n' +
		'    if (p == "icmpv6") continue;\n' +
		'    let m = (p != "all" && p != "any" && p != "") ? ` -p ${p}` : "";\n' +
		'    if (length(r.sports_pos) && (p == "tcp" || p == "udp")) {\n' +
		'      let sp = fmtPorts(r.sports_pos);\n' +
		'      m += (length(r.sports_pos) > 1) ? ` -m multiport --sports ${sp}` : ` --sport ${sp}`;\n' +
		'    }\n' +
		'    if (length(r.dports_pos) && (p == "tcp" || p == "udp")) {\n' +
		'      let dp = fmtPorts(r.dports_pos);\n' +
		'      m += (length(r.dports_pos) > 1) ? ` -m multiport --dports ${dp}` : ` --dport ${dp}`;\n' +
		'    }\n' +
		'    let sName = zName(r.src);\n' +
		'    let dName = zName(r.dest);\n' +
		'    let chain = sName ? (dName ? `zone_${sName}_forward` : `zone_${sName}_input`) : (dName ? `zone_${dName}_output` : "INPUT");\n' +
		'    if (sName && dName) {\n' +
		'      for (let ddev in zDevs(r.dest))\n' +
		'        print(`-A ${chain} -o ${ddev}${m} ${emitTarget(r.target)}\\n`);\n' +
		'    } else {\n' +
		'      print(`-A ${chain}${m} ${emitTarget(r.target)}\\n`);\n' +
		'    }\n' +
		'  }\n' +
		'}\n' +
		'for (let z in fw4.zones()) {\n' +
		'  if (up(z.forward) == "accept") {\n' +
		'    for (let dev in uniq(z.related_physdevs))\n' +
		'      print(`-A zone_${z.name}_forward -o ${dev} -j ACCEPT\\n`);\n' +
		'  }\n' +
		'  print(`-A zone_${z.name}_input ${emitTarget(z.input)}\\n`);\n' +
		'  print(`-A zone_${z.name}_forward ${emitTarget(z.forward)}\\n`);\n' +
		'  print(`-A zone_${z.name}_output ${emitTarget(z.output)}\\n`);\n' +
		'}\n' +
		'if (up(defs.input) == "reject") print("-A INPUT -j REJECT\\n");\n' +
		'if (up(defs.forward) == "reject") print("-A FORWARD -j REJECT\\n");\n' +
		'print("COMMIT\\n");\n'
		: 'print(render("/usr/share/firewall4/templates/ruleset.uc", { fw4, type, exists, length, include }));\n';

	let renderTpl =
		'{%\n' +
		'const fs = require("fs");\n' +
		'const uciMod = require("uci");\n' +
		'const ubusMod = require("ubus");\n' +
		'const origCursor = uciMod.cursor;\n' +
		'uciMod.cursor = function(dir, savedir) {\n' +
		'  let c = origCursor(dir || ARGV[0], savedir);\n' +
		'  let origForeach = c.foreach;\n' +
		'  c.foreach = function(...args) {\n' +
		'    if (args[0] == "firewall" && args[1] == "defaults" && type(args[2]) == "function") {\n' +
		'      let cb = args[2];\n' +
		'      return call(origForeach, this, null, args[0], args[1], function(s) {\n' +
		'        if (type(s) == "object")\n' +
		'          s.auto_includes = "0";\n' +
		'        return cb(s);\n' +
		'      });\n' +
		'    }\n' +
		'    return call(origForeach, this, ...args);\n' +
		'  };\n' +
		'  return c;\n' +
		'};\n' +
		'const ifaceData = json(fs.readfile(ARGV[1]) || "{}");\n' +
		'const svcData = json(fs.readfile(ARGV[2]) || "{}");\n' +
		'ubusMod.connect = function() {\n' +
		'  return {\n' +
		'    call: function(obj, method) {\n' +
		'      if (obj == "network.interface" && method == "dump") return ifaceData;\n' +
		'      if (obj == "service" && method == "get_data") return svcData;\n' +
		'      return {};\n' +
		'    },\n' +
		'    disconnect: function() {}\n' +
		'  };\n' +
		'};\n' +
		'let fw4 = require("fw4");\n' +
		'fw4.load(false);\n' +
		renderBody +
		'%}\n';

	if (writefile(tplPath, renderTpl) == null) {
		cleanup();
		return '';
	}

	let cmd = `ACTION=print QUIET=1 /usr/bin/utpl -S ${ssh.shellQuote(tplPath)} ${ssh.shellQuote(tmpDir)} ${ssh.shellQuote(ifacePath)} ${ssh.shellQuote(svcPath)} 2>/dev/null`;
	let p = popen(cmd, 'r');
	let rules = p ? (p.read('all') ?? '') : '';
	let rc = p ? p.close() : 1;
	cleanup();

	return (rc == 0) ? rules : '';
}

function applyRemoteFirewallFromHost(ip, user, useLegacy) {
	let probeCmd =
		'[ ! -x /sbin/fw4 ] && [ ! -x /sbin/fw3 ] && [ -f /etc/config/firewall ] || exit 1; ' + 'if [ -x /usr/sbin/nft ]; then echo "__MODE__:nft"; elif [ -x /usr/sbin/iptables-restore ]; then echo "__MODE__:iptables"; else exit 1; fi; ' +
		'cat /etc/config/firewall; ' +
		'printf "\\n__RT_IFACE__\\n"; ubus call network.interface dump 2>/dev/null || echo "{}"; ' +
		'printf "\\n__RT_SVC__\\n"; ubus call service get_data \'{"type":"firewall"}\' 2>/dev/null || echo "{}"';

	let raw = ssh.run(ip, user, probeCmd, null, { useLegacy, timeout: 10 });
	if (!length(raw))
		return;

	let mode = 'nft';
	if (index(raw, '__MODE__:iptables\n') == 0) { mode = 'iptables'; raw = substr(raw, 18); } else if (index(raw, '__MODE__:nft\n') == 0) { raw = substr(raw, 13); }
	let p1 = split(raw, '\n__RT_IFACE__\n');
	if (length(p1) < 2)
		return;
	let p2 = split(p1[1], '\n__RT_SVC__\n');

	let fwCfg = p1[0];
	let ifaceJson = trim(p2[0] ?? '{}') || '{}';
	let svcJson = trim(p2[1] ?? '{}') || '{}';

	let compiled = compileRemoteFirewallOnHost(fwCfg, ifaceJson, svcJson, mode);
	if (!length(trim(compiled)))
		return;

	if (mode == 'iptables') {
		let applyIptCmd =
			'cat > /etc/iptables.rules && /usr/sbin/iptables-restore < /etc/iptables.rules && ' +
			'if [ ! -x /etc/init.d/firewall ]; then ' +
			'printf "#!/bin/sh /etc/rc.common\\nSTART=19\\nstart() { [ -s /etc/iptables.rules ] && /usr/sbin/iptables-restore < /etc/iptables.rules; }\\nreload() { start; }\\n" > /etc/init.d/firewall && ' +
			'chmod +x /etc/init.d/firewall && /etc/init.d/firewall enable 2>/dev/null; fi; for p in /etc/iptables.rules /etc/init.d/firewall; do grep -qxF "$p" /etc/sysupgrade.conf 2>/dev/null || echo "$p" >> /etc/sysupgrade.conf; done';
		ssh.exec(ip, user, applyIptCmd, { stdinData: compiled, useLegacy, timeout: 15 });
		return;
	}

	let payload = 'flush ruleset\n' + compiled;
	let applyNftCmd =
		'cat > /etc/nftables.ruleset && ' +
		'/usr/sbin/nft -f /etc/nftables.ruleset && ' +
		'if [ ! -x /etc/init.d/nftables ]; then ' +
		'cat << \'EOF_NFT\' > /etc/init.d/nftables\n' +
		'#!/bin/sh /etc/rc.common\n' +
		'START=19\n' +
		'start() { [ -s /etc/nftables.ruleset ] && /usr/sbin/nft -f /etc/nftables.ruleset; }\n' +
		'reload() { start; }\n' +
		'EOF_NFT\n' +
		'chmod +x /etc/init.d/nftables && /etc/init.d/nftables enable 2>/dev/null; ' +
		'fi; for p in /etc/nftables.ruleset /etc/init.d/nftables; do grep -qxF "$p" /etc/sysupgrade.conf 2>/dev/null || echo "$p" >> /etc/sysupgrade.conf; done';
	ssh.exec(ip, user, applyNftCmd, {
		stdinData: payload,
		useLegacy,
		timeout: 15
	});
}

function ensureRemoteFirewallConfig(ip, user, useLegacy) {
	let defaultFw =
		"config defaults\n" +
		"\toption synflood_protect '1'\n" +
		"\toption input 'REJECT'\n" +
		"\toption output 'ACCEPT'\n" +
		"\toption forward 'REJECT'\n\n" +
		"config zone\n" +
		"\toption name 'lan'\n" +
		"\tlist network 'lan'\n" +
		"\toption input 'ACCEPT'\n" +
		"\toption output 'ACCEPT'\n" +
		"\toption forward 'ACCEPT'\n\n" +
		"config zone\n" +
		"\toption name 'wan'\n" +
		"\tlist network 'wan'\n" +
		"\tlist network 'wan6'\n" +
		"\toption input 'REJECT'\n" +
		"\toption output 'ACCEPT'\n" +
		"\toption forward 'REJECT'\n" +
		"\toption masq '1'\n" +
		"\toption mtu_fix '1'\n\n" +
		"config forwarding\n" +
		"\toption src 'lan'\n" +
		"\toption dest 'wan'\n";

	let res = ssh.exec(ip, user, 'mkdir -p /etc/config && [ -f /etc/config/firewall ] || cat > /etc/config/firewall', {
		stdinData: defaultFw,
		useLegacy,
		timeout: 8
	});
	return res.rc == 0;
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
		applyRemoteFirewallFromHost(ip, user, useLegacy);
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
		let out = trim(ssh.run(ip, user,
			'ls -1 /etc/config 2>/dev/null; ' +
			'printf "__PKGMGR__:"; { [ -x /usr/bin/apk ] || [ -x /bin/opkg ]; } && echo 1 || echo 0; ' +
			'printf "__NFTJSON__:"; { [ -x /usr/sbin/nft ] && /usr/sbin/nft -j list ruleset >/dev/null 2>&1; } && echo 1 || echo 0; printf "__FWENGINE__:"; { [ -x /sbin/fw4 ] || [ -x /sbin/fw3 ] || [ -x /usr/sbin/nft ] || [ -x /usr/sbin/iptables-restore ]; } && echo 1 || echo 0',
			null, { useLegacy }
		));
		let p1 = split(out, '__PKGMGR__:');
		let p2 = split(p1[1] ?? '', '__NFTJSON__:');
		let p3 = split(p2[1] ?? '', '__FWENGINE__:');
		let cfgs = filter(split(trim(p1[0] ?? ''), '\n'), (x) => length(x) > 0);

		return {
			configs: cfgs,
			has_pkg_mgr: trim(p2[0] ?? '') == '1',
			has_nft_json: trim(p3[0] ?? '') == '1',
			has_firewall_engine: trim(p3[1] ?? '') == '1'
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

	if (action == 'init_firewall') {
		if (!ensureRemoteFirewallConfig(ip, user, useLegacy))
			return { error: 'Failed to create /etc/config/firewall' };
		return { ok: true };
	}

	return {};
}
