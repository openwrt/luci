'use strict';

import { access, popen, readfile } from 'fs';
import * as ssh from 'remote-target.ssh';

function probeDiscoveryCaps() {
	let hasUmdns = false;
	let u = popen('ubus list umdns 2>/dev/null', 'r');
	if (u) {
		hasUmdns = trim(u.read('all') ?? '') == 'umdns';
		u.close();
	}

	let hasAvahi = !hasUmdns && !!access('/usr/bin/avahi-browse', 'x');

	let hasIpv6 = false;
	let v6 = popen("ip -6 -o addr show scope link 2>/dev/null | awk '$2 != \"lo\" {print $2; exit}'", 'r');
	if (v6) {
		hasIpv6 = length(trim(v6.read('all') ?? '')) > 0;
		v6.close();
	}

	return {
		hasUmdns,
		hasAvahi,
		hasIpv6
	};
}

export const DISCOVERY_CAPS = probeDiscoveryCaps();

function parseCandidateUsers(rawUsers) {
	let users = [];
	if (type(rawUsers) == 'array') {
		for (let u in rawUsers) {
			if (type(u) == 'string' && length(u) > 0 && !ssh.validateTarget('127.0.0.1', u) && index(users, u) < 0)
				push(users, u);
		}
	}
	if (index(users, 'root') < 0)
		unshift(users, 'root');
	return users;
}

function loadHostMap() {
	let leases = readfile('/tmp/dhcp.leases') ?? '';
	let hostsFile = readfile('/etc/hosts') ?? '';
	let hostMap = {};

	for (let line in split(leases, '\n')) {
		let p = split(trim(line), /\s+/);
		if (p[2] && p[3] && p[3] != '*')
			hostMap[p[2]] = p[3];
	}

	for (let line in split(hostsFile, '\n')) {
		let p = split(trim(line), /\s+/);
		if (p[0] && p[1] && !hostMap[p[0]] && index(p[0], '#') != 0)
			hostMap[p[0]] = p[1];
	}

	return hostMap;
}

function sweepSubnets() {
	let ipOut = popen("ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}'", 'r');
	let cidrs = split(trim(ipOut?.read('all') ?? ''), '\n');
	ipOut?.close();

	let prefixes = [];
	for (let cidr in cidrs) {
		let m = match(cidr, /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/);
		if (!m)
			continue;

		let o1 = int(m[1]), o2 = int(m[2]), prefixLen = int(m[5]);
		let isRfc1918 = (o1 == 10) ||
			(o1 == 172 && o2 >= 16 && o2 <= 31) ||
			(o1 == 192 && o2 == 168);

		if (isRfc1918 && prefixLen >= 16 && prefixLen <= 30) {
			let pfx = `${m[1]}.${m[2]}.${m[3]}`;
			if (index(prefixes, pfx) < 0)
				push(prefixes, pfx);
		}
	}

	let v6Ifaces = [];
	if (DISCOVERY_CAPS.hasIpv6) {
		let ifOut = popen("ip -6 -o addr show scope link 2>/dev/null | awk '$2 != \"lo\" {print $2}' | sort -u", 'r');
		v6Ifaces = filter(split(trim(ifOut?.read('all') ?? ''), '\n'), (x) => length(x) > 0);
		ifOut?.close();
	}

	if (length(prefixes) > 0 || length(v6Ifaces) > 0) {
		let qPrefixes = join(' ', map(prefixes, (p) => ssh.shellQuote(p)));
		let qIfaces = join(' ', map(v6Ifaces, (d) => ssh.shellQuote(d)));
		system(
			`(for p in ${qPrefixes}; do i=1; while [ $i -le 254 ]; do ping -c 1 -W 1 "$p.$i" >/dev/null 2>&1 & i=$((i+1)); done; done; ` +
			`for dev in ${qIfaces}; do ping -6 -c 1 -W 1 "ff02::1%$dev" >/dev/null 2>&1 & done; ` +
			`wait)`
		);
	}
}

function collectArpCandidates(hostMap, seenIps, seenMacs, candidates) {
	let arp = readfile('/proc/net/arp') ?? '';
	for (let line in split(arp, '\n')) {
		let p = split(trim(line), /\s+/);
		if (p[0] && match(p[0], /^\d+\.\d+\.\d+\.\d+$/) && index(p[0], '127.') != 0 &&
		    p[2] != '0x0' && p[3] && p[3] != '00:00:00:00:00:00') {
			let mac = lc(p[3]);
			seenIps[p[0]] = true;
			seenMacs[mac] = true;
			push(candidates, { ip: p[0], mac, hostname: hostMap[p[0]] ?? '' });
		}
	}
}

function collectIpv6Candidates(hostMap, seenIps, seenMacs, candidates) {
	if (!DISCOVERY_CAPS.hasIpv6)
		return;

	let n6 = popen("ip -6 neigh show 2>/dev/null", 'r');
	let v6Lines = split(trim(n6?.read('all') ?? ''), '\n');
	n6?.close();

	let v6ByMac = {};
	for (let line in v6Lines) {
		let m = match(trim(line), /^([0-9a-fA-F:]+)\s+dev\s+([^\s]+)\s+lladdr\s+([0-9a-fA-F:]{17})\s+.*(REACHABLE|STALE|DELAY|PROBE)$/);
		if (!m || m[2] == 'lo')
			continue;

		let addr = m[1], dev = m[2], mac = lc(m[3]);
		let isLinkLocal = index(lc(addr), 'fe80:') == 0;
		let fullIp = isLinkLocal ? `${addr}%${dev}` : addr;

		if (!v6ByMac[mac] || (v6ByMac[mac].isLinkLocal && !isLinkLocal))
			v6ByMac[mac] = { ip: fullIp, mac, isLinkLocal };
	}

	for (let mac in keys(v6ByMac)) {
		if (seenMacs[mac])
			continue;

		let entry = v6ByMac[mac];
		if (!seenIps[entry.ip]) {
			seenIps[entry.ip] = true;
			let bareIp = split(entry.ip, '%')[0];
			push(candidates, { ip: entry.ip, mac: entry.mac, hostname: hostMap[bareIp] ?? '' });
		}
	}
}

function collectMdnsCandidates(seenIps, candidates) {
	if (DISCOVERY_CAPS.hasUmdns) {
		system('ubus call umdns update >/dev/null 2>&1');
		let p = popen('ubus call umdns browse 2>/dev/null', 'r');
		let raw = p?.read('all') ?? '';
		p?.close();

		try {
			let services = (json(raw) ?? {})['_ssh._tcp'] ?? {};
			for (let inst in keys(services)) {
				let info = services[inst];
				let hname = replace(info?.host ?? inst, /\.local\.?$/, '');
				let addr = (info?.ipv4 && seenIps[info.ipv4]) ? null : (info?.ipv4 || info?.ipv6);
				if (addr && !seenIps[addr]) {
					seenIps[addr] = true;
					push(candidates, { ip: addr, mac: '', hostname: hname });
				}
			}
		} catch (e) {}
		return;
	}

	if (DISCOVERY_CAPS.hasAvahi) {
		let p = popen('timeout -s KILL 2 avahi-browse -rtpk _ssh._tcp 2>/dev/null', 'r');
		let raw = p?.read('all') ?? '';
		p?.close();

		for (let line in split(trim(raw), '\n')) {
			let f = split(line, ';');
			// =;<iface>;<IPv4|IPv6>;<name>;_ssh._tcp;local;<host.local>;<addr>;<port>;<txt>
			if (f[0] != '=' || !f[7])
				continue;

			let iface = f[1], proto = f[2], addr = f[7];
			let fullIp = (proto == 'IPv6' && index(lc(addr), 'fe80:') == 0 && iface)
				? `${addr}%${iface}`
				: addr;

			if (seenIps[fullIp])
				continue;

			seenIps[fullIp] = true;
			let hname = replace(f[6] ?? f[3] ?? '', /\.local\.?$/, '');
			push(candidates, { ip: fullIp, mac: '', hostname: hname });
		}
	}
}

function probeSshBanners(candidates) {
	let devices = [];
	if (length(candidates) == 0)
		return devices;

	let ips = join(' ', map(candidates, (c) => ssh.shellQuote(c.ip)));
	let probeScript =
		`for ip in ${ips}; do ` +
			`(banner=$(timeout -s KILL 1 nc "$ip" 22 </dev/null 2>/dev/null | head -n 1 | tr -d '\\r'); ` +
			`case "$banner" in SSH-*) ` +
				`ns_ip="\${ip%%%*}"; ` +
				`ns=$(timeout -s KILL 1 nslookup "$ns_ip" 2>/dev/null | awk '/name =/{sub(/\\.$/, "", $4); sub(/\\.lan$/, "", $4); print $4; exit}'); ` +
				`printf '%s\\t%s\\t%s\\n' "$ip" "$banner" "$ns"; ` +
			`esac) & ` +
		`done; wait`;

	let p = popen(probeScript, 'r');
	let sshBanners = {};
	let rdnsNames = {};
	if (p) {
		for (let line in split(trim(p.read('all') ?? ''), '\n')) {
			let cols = split(line, '\t');
			if (length(cols[0]) > 0) {
				sshBanners[cols[0]] = trim(cols[1] ?? '');
				if (length(cols[2]) > 0)
					rdnsNames[cols[0]] = trim(cols[2]);
			}
		}
		p.close();
	}

	for (let c in candidates) {
		let banner = sshBanners[c.ip];
		if (!banner)
			continue;

		push(devices, {
			ip: c.ip,
			mac: c.mac,
			hostname: c.hostname || rdnsNames[c.ip] || '',
			banner,
			ssh: true
		});
	}

	return devices;
}

function probeCandidateUsers(devices, candidateUsers) {
	if (length(devices) == 0 || length(candidateUsers) == 0)
		return;

	ssh.ensureKeys();

	let qUsers = join(' ', map(candidateUsers, (u) => ssh.shellQuote(u)));
	let qIps = join(' ', map(devices, (d) => ssh.shellQuote(d.ip)));
	let modernPrefix = ssh.getExecPrefix(false, 2);
	let legacyPrefix = ssh.CAPS.canConnectLegacyRsa ? ssh.getExecPrefix(true, 2) : '';

	let checkCmd = legacyPrefix
		? `${modernPrefix} "$u@$ip" true </dev/null >/dev/null 2>&1 || ${legacyPrefix} "$u@$ip" true </dev/null >/dev/null 2>&1`
		: `${modernPrefix} "$u@$ip" true </dev/null >/dev/null 2>&1`;

	let userProbeScript =
		`for ip in ${qIps}; do ` +
			`(for u in ${qUsers}; do ` +
				`if ${checkCmd}; then ` +
					`printf '%s\\t%s\\n' "$ip" "$u"; break; ` +
				`fi; ` +
			`done) & ` +
		`done; wait`;

	let up = popen(userProbeScript, 'r');
	let matchedUsers = {};
	if (up) {
		for (let line in split(trim(up.read('all') ?? ''), '\n')) {
			let cols = split(line, '\t');
			if (length(cols[0]) > 0 && length(cols[1]) > 0)
				matchedUsers[cols[0]] = trim(cols[1]);
		}
		up.close();
	}

	for (let d in devices) {
		if (matchedUsers[d.ip])
			d.user = matchedUsers[d.ip];
	}
}

export function discover(req) {
	let candidateUsers = parseCandidateUsers(req?.args?.users);
	let hostMap = loadHostMap();

	sweepSubnets();

	let candidates = [];
	let seenIps = {};
	let seenMacs = {};
	collectArpCandidates(hostMap, seenIps, seenMacs, candidates);
	collectIpv6Candidates(hostMap, seenIps, seenMacs, candidates);
	collectMdnsCandidates(seenIps, candidates);

	let devices = probeSshBanners(candidates);
	probeCandidateUsers(devices, candidateUsers);

	return { devices };
}

export function probe(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let useLegacy = !!req.args?.use_legacy;

	let err = ssh.validateTarget(ip, user);
	if (err)
		return { error: err };

	let probeCmd = 'if [ ! -x /bin/ubus ] && [ ! -x /usr/bin/ubus ] && [ ! -x /sbin/ubus ]; then ' +
		'echo "===NOT_OPENWRT==="; exit 0; fi; ' +
		'echo "===SSH_OK==="; ubus call system board 2>/dev/null; echo "===SEP==="; ' +
		'(awk -F: "/^P:/{print \\$2}" /lib/apk/db/installed 2>/dev/null || awk "/^Package:/{print \\$2}" /usr/lib/opkg/status 2>/dev/null) | sort -u; ' +
		'echo "===SEP==="; awk -F"[ :]+" "/\\"(firmware|ubi)\\"/{print \\$2; exit}" /proc/mtd 2>/dev/null';

	let errOut = {};
	let raw = ssh.run(ip, user, probeCmd, errOut, { useLegacy });

	if (index(raw, '===NOT_OPENWRT===') >= 0) {
		return {
			code: 'not_openwrt',
			error: `Connected to ${user}@${ip}, but the device is not running OpenWrt (ubus not found).`
		};
	}

	if (index(raw, '===SSH_OK===') < 0)
		return ssh.formatFailure(errOut.stderr ?? '', `${user}@${ip}`);

	let payload = substr(raw, index(raw, '===SSH_OK===') + 12);
	let parts = split(payload, '===SEP===');
	let boardRaw = trim(parts[0] ?? '');

	let board = null;
	try { board = boardRaw ? json(boardRaw) : null; } catch (e) {}
	if (!board)
		return { code: 'not_openwrt', error: `Connected to ${user}@${ip}, but target is not an OpenWrt device (ubus unavailable)` };

	let packages = filter(split(trim(parts[1] ?? ''), '\n'), (x) => length(x) > 0);
	let fwHex = trim(parts[2] ?? '');
	let fwBytes = fwHex ? int(fwHex, 16) : 0;

	return {
		ok: true,
		ip,
		user,
		usedLegacy: !!(useLegacy || errOut.usedLegacy),
		hostname: board.hostname ?? '',
		model_id: board.board_name ?? 'unknown',
		model_name: board.model ?? 'unknown',
		target: board.release?.target ?? 'unknown',
		release: board.release?.version ?? 'unknown',
		firmware_max_bytes: fwBytes,
		packages
	};
}
