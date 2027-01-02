'use strict';

import * as ssh from 'remote-target.ssh';
import { isSafeDev, getDeviceInfo } from 'remote-target.fallback-iwinfo';

function parseCompileOptions(optStr) {
	let opts = {};
	for (let tok in split(trim(optStr ?? ''), /[ \t]+/)) {
		if (!length(tok))
			continue;
		if (substr(tok, 0, 3) == 'no-')
			opts[substr(tok, 3)] = false;
		else
			opts[tok] = true;
	}
	return opts;
}

export function handle(ip, user, obj, method, opts) {
	if (obj == 'luci-rpc' && method == 'getWirelessDevices') {
		let wRaw = ssh.run(ip, user, 'ubus call network.wireless status 2>/dev/null', null, opts);
		let out = {};
		try {
			out = wRaw ? (json(wRaw) ?? {}) : {};
			for (let radName, rad in out) {
				if (type(rad) != 'object' || type(rad.interfaces) != 'array')
					continue;
				for (let iface in rad.interfaces) {
					if (isSafeDev(iface.ifname)) {
						let iwInfo = getDeviceInfo(ip, user, iface.ifname, opts);
						if (iwInfo) {
							iface.iwinfo = iwInfo;
							iface.up = !!rad.up;
							if (!rad.iwinfo)
								rad.iwinfo = iwInfo;
						}
						if (type(iface.stations) == 'array') {
							for (let sta in iface.stations) {
								if (type(sta) == 'object') {
									if (type(sta.rx_rate) != 'object')
										sta.rx_rate = { rate: int(sta.rx ?? 0) };
									if (type(sta.tx_rate) != 'object')
										sta.tx_rate = { rate: int(sta.tx ?? 0) };
								}
							}
						}
					}
				}
			}
		} catch (e) {}
		return out;
	}

	if (obj == 'luci-rpc' && method == 'getBoardJSON') {
		let bRaw = ssh.run(ip, user, 'cat /etc/board.json 2>/dev/null', null, opts);
		try {
			let b = bRaw ? json(bRaw) : null;
			if (type(b) == 'object')
				return b;
		} catch (e) {}
		return {};
	}

	if (obj == 'luci-rpc' && method == 'getNetworkDevices') {
		let dRaw = ssh.run(ip, user, 'ubus call network.device status 2>/dev/null', null, opts);
		try {
			let devs = dRaw ? json(dRaw) : null;
			if (type(devs) == 'object') {
				let res = {};
				for (let name, st in devs) {
					if (type(st) != 'object') continue;
					res[name] = {
						name,
						up: !!st.up,
						flags: { up: !!st.up },
						mac: st.macaddr ?? '',
						mtu: st.mtu ?? 1500,
						stats: st.statistics ?? {}
					};
				}
				return res;
			}
		} catch (e) {}
		return {};
	}

	if (obj == 'luci-rpc' && method == 'getHostHints') {
		let raw = ssh.run(ip, user, 'cat /tmp/dhcp.leases 2>/dev/null; echo "---ARP---"; ip -4 neigh show 2>/dev/null || cat /proc/net/arp 2>/dev/null', null, opts);
		let parts = split(raw ?? '', '---ARP---');
		let hints = {};
		for (let line in split(trim(parts[0] ?? ''), '\n')) {
			let f = split(trim(line), /[ \t]+/);
			if (length(f) >= 4 && match(f[1], /^[0-9a-fA-F:]{17}$/)) {
				let mac = f[1];
				if (!hints[mac]) hints[mac] = { ipaddrs: [], ip6addrs: [] };
				if (index(hints[mac].ipaddrs, f[2]) < 0) push(hints[mac].ipaddrs, f[2]);
				if (f[3] != '*' && length(f[3]) > 0) hints[mac].name = f[3];
			}
		}
		for (let line in split(trim(parts[1] ?? ''), '\n')) {
			let m = match(line, /^([0-9.]+)[ \t]+.*([0-9a-fA-F:]{17})/);
			if (m) {
				let mac = m[2];
				if (!hints[mac]) hints[mac] = { ipaddrs: [], ip6addrs: [] };
				if (index(hints[mac].ipaddrs, m[1]) < 0) push(hints[mac].ipaddrs, m[1]);
			}
		}
		return hints;
	}

	if (obj == 'luci' && method == 'getFeatures') {
		const wifi_features = [ '11ac', '11ax', '11be', '11r', 'acs', 'eap', 'mesh', 'ocv', 'owe', 'sae', 'suiteb192', 'wep', 'wps' ];
		let featCmd =
			'[ -x /sbin/wifi ] || [ -f /etc/config/wireless ] || [ -d /sys/class/ieee80211 ] && echo wifi=1;' +
			'[ -e /sys/class/rtc/rtc0/wakealarm ] && echo rtc_wakealarm=1;' +
			'[ -x /sbin/fw3 ] && echo firewall=1;' +
			'[ -x /sbin/fw4 ] && echo firewall4=1;' +
			'[ -x /usr/sbin/nft ] && echo nftables=1;' +
			'[ -x /bin/opkg ] && echo opkg=1;' +
			'[ -x /usr/bin/apk ] && echo apk=1;' +
			'[ -d /proc/sys/net/ipv6 ] && echo ipv6=1;' +
			'[ -x /sbin/swconfig ] && echo swconfig=1;' +
			'[ -x /usr/sbin/uhttpd ] && echo uhttpd=1;' +
			'[ -x /usr/sbin/dropbear ] && echo dropbear=1;' +
			'[ -x /usr/sbin/hostapd ] && echo hostapd=1;' +
			'[ -x /usr/sbin/hostapd_cli ] && echo hostapd_cli=1;' +
			'[ -x /usr/sbin/bridger ] && echo bridger=1;' +
			'[ -x /usr/sbin/wpa_supplicant ] && echo wpasupplicant=1;' +
			'[ -x /usr/sbin/wpa_cli ] && echo wpasupplicant_cli=1;' +
			'[ -x /usr/sbin/dnsmasq ] && echo "dnsmasq_opts=$(/usr/sbin/dnsmasq --version 2>/dev/null | sed -n \'s/^Compile time options:[[:space:]]*//p\')";' +
			'[ -x /usr/sbin/odhcpd ] && echo "odhcpd_opts=$(/usr/sbin/odhcpd -h 2>&1 | sed -n \'s/^Features:[[:space:]]*//p\')";' +
			'for f in ' + join(' ', wifi_features) + '; do ' +
				'[ -x /usr/sbin/hostapd ] && /usr/sbin/hostapd -v$f >/dev/null 2>&1 && echo "hapd_$f=1"; ' +
				'[ -x /usr/sbin/wpa_supplicant ] && /usr/sbin/wpa_supplicant -v$f >/dev/null 2>&1 && echo "wpas_$f=1"; ' +
			'done; true';
		let raw = ssh.run(ip, user, featCmd, null, opts);
		let flags = {};
		let dnsmasqOpts = null;
		let odhcpdOpts = null;
		for (let line in split(trim(raw ?? ''), '\n')) {
			if (index(line, 'dnsmasq_opts=') == 0) {
				dnsmasqOpts = parseCompileOptions(substr(line, 13));
				continue;
			}
			if (index(line, 'odhcpd_opts=') == 0) {
				odhcpdOpts = parseCompileOptions(substr(line, 12));
				continue;
			}
			let kv = split(line, '=');
			if (length(kv) == 2 && kv[1] == '1')
				flags[kv[0]] = true;
		}
		let feats = {
			wifi: !!flags.wifi,
			rtc_wakealarm: !!flags.rtc_wakealarm,
			firewall: !!flags.firewall,
			firewall4: !!flags.firewall4,
			nftables: !!flags.nftables,
			opkg: !!flags.opkg,
			apk: !!flags.apk,
			dropbear: !!flags.dropbear,
			ipv6: !!flags.ipv6,
			dnsmasq: dnsmasqOpts ?? false,
			odhcpd: odhcpdOpts ?? false,
			swconfig: !!flags.swconfig,
			uhttpd: !!flags.uhttpd,
			ufpd: false,
			bridger: !!flags.bridger
		};
		if (flags.hostapd) {
			feats.hostapd = { cli: !!flags.hostapd_cli };
			for (let f in wifi_features)
				feats.hostapd[f] = !!flags['hapd_' + f];
		}
		if (flags.wpasupplicant) {
			feats.wpasupplicant = { cli: !!flags.wpasupplicant_cli };
			for (let f in wifi_features)
				feats.wpasupplicant[f] = !!flags['wpas_' + f];
		}
		return feats;
	}

	return {};
};
