'use strict';

import * as ssh from 'remote-target.ssh';

export function isSafeDev(val) {
	return type(val) == 'string' &&
	       length(val) > 0 &&
	       length(val) <= 253 &&
	       match(val, /^[a-zA-Z0-9._:-]+$/) != null;
};

export function parseIwinfoCli(raw, devName) {
	if (!length(trim(raw)))
		return null;
	let info = { device: devName };
	let mSsid = match(raw, /ESSID: "([^"]*)"/);
	if (mSsid) info.ssid = mSsid[1];
	let mBssid = match(raw, /Access Point: ([0-9A-Fa-f:]{17})/);
	if (mBssid) info.bssid = mBssid[1];
	let mMode = match(raw, /Mode: ([^ ]+)/);
	if (mMode) info.mode = mMode[1];
	let mChan = match(raw, /Channel: ([0-9]+) \(([0-9]+)\.([0-9]+) GHz\)/);
	if (mChan) {
		info.channel = int(mChan[1]);
		let frac = substr(mChan[3] + '000', 0, 3);
		info.frequency = int(mChan[2]) * 1000 + int(frac);
	}
	let mTx = match(raw, /Tx-Power: ([0-9]+) dBm/);
	if (mTx) info.txpower = int(mTx[1]);
	let mBit = match(raw, /Bit Rate: ([0-9]+)(\.([0-9]+))? MBit\/s/);
	if (mBit) info.bitrate = int(mBit[1]) * 1000 + (mBit[3] ? int(substr(mBit[3] + '000', 0, 3)) : 0);
	let mSig = match(raw, /Signal: (-?[0-9]+) dBm\s+Noise: (-?[0-9]+) dBm/);
	if (mSig) {
		info.signal = int(mSig[1]);
		info.noise = int(mSig[2]);
	}
	let mQual = match(raw, /Link Quality: ([0-9]+)\/([0-9]+)/);
	if (mQual) {
		info.quality = int(mQual[1]);
		info.quality_max = int(mQual[2]);
	}
	let mHw = match(raw, /Hardware: [^\[]*\[([^\]]+)\]/);
	if (mHw) info.hardware = { name: mHw[1] };
	let mEnc = match(raw, /Encryption: ([^\n]+)/);
	if (mEnc) {
		let encStr = trim(mEnc[1]);
		info.encryption = (encStr == 'none' || encStr == 'unknown')
			? { enabled: false }
			: { enabled: true, description: encStr };
	}
	return info;
};

function freqToChannel(freq) {
	if (freq >= 2412 && freq <= 2472) return (freq - 2407) / 5;
	if (freq == 2484) return 14;
	if (freq >= 5180 && freq <= 5885) return (freq - 5000) / 5;
	if (freq >= 5955 && freq <= 7115) return (freq - 5950) / 5;
	return 0;
}

function formatUciEncryption(enc, cipher) {
	if (!enc || enc == 'none')
		return { enabled: false };

	let ciphers = [ 'ccmp' ];
	if (cipher == 'tkip' || (index(enc, '+tkip') >= 0 && index(enc, '+ccmp') < 0 && index(enc, '+aes') < 0))
		ciphers = [ 'tkip' ];
	else if (index(enc, '+tkip+ccmp') >= 0 || index(enc, '+tkip+aes') >= 0 || cipher == 'tkip+ccmp')
		ciphers = [ 'tkip', 'ccmp' ];

	if (index(enc, 'sae-mixed') == 0)
		return { enabled: true, wpa: [ 2, 3 ], authentication: [ 'psk', 'sae' ], ciphers };
	if (index(enc, 'sae') == 0)
		return { enabled: true, wpa: [ 3 ], authentication: [ 'sae' ], ciphers };
	if (index(enc, 'psk-mixed') == 0)
		return { enabled: true, wpa: [ 1, 2 ], authentication: [ 'psk' ], ciphers };
	if (index(enc, 'psk2') == 0)
		return { enabled: true, wpa: [ 2 ], authentication: [ 'psk' ], ciphers };
	if (index(enc, 'psk') == 0)
		return { enabled: true, wpa: [ 1 ], authentication: [ 'psk' ], ciphers };
	if (index(enc, 'owe') == 0)
		return { enabled: true, wpa: [ 3 ], authentication: [ 'owe' ], ciphers };
	if (index(enc, 'wpa3-mixed') == 0)
		return { enabled: true, wpa: [ 2, 3 ], authentication: [ '8021x' ], ciphers };
	if (index(enc, 'wpa3') == 0)
		return { enabled: true, wpa: [ 3 ], authentication: [ '8021x' ], ciphers };
	if (index(enc, 'wpa2') == 0)
		return { enabled: true, wpa: [ 2 ], authentication: [ '8021x' ], ciphers };
	if (index(enc, 'wpa') == 0)
		return { enabled: true, wpa: [ 1 ], authentication: [ '8021x' ], ciphers };
	if (index(enc, 'wep') == 0)
		return { enabled: true, wep: [ 'open' ] };

	return { enabled: true, description: enc };
}

export function enrichIwinfo(ip, user, devName, info, opts) {
	if (type(info) != 'object' || !length(keys(info)))
		return info;

	let needEnc = (type(info.encryption) == 'object' && info.encryption.enabled && !info.encryption.authentication && !info.encryption.wep);
	let needHwModes = (type(info.hwmodes) != 'array' || !length(info.hwmodes) || !info.hwmodes_text);
	let needBitrate = (info.bitrate == null || info.bitrate == 0);

	if (!needEnc && !needHwModes && !needBitrate)
		return info;

	let ucScript =
		'import * as nl from "nl80211"; ' +
		'import * as uci from "uci"; ' +
		'import * as ubus from "ubus"; ' +
		'let dev = ARGV[0]; ' +
		'let res = {}; ' +
		'let iface = nl.request(nl.const.NL80211_CMD_GET_INTERFACE, 0, { dev }); ' +
		'if (iface?.wiphy != null) { ' +
			'let phy = nl.request(nl.const.NL80211_CMD_GET_WIPHY, nl.const.NLM_F_DUMP, { wiphy: iface.wiphy, split_wiphy_dump: true }); ' +
			'let hw = [], ht = [], maxRate = 54000; ' +
			'let is40Active = (iface.channel_width == 2 || iface.channel_width == 3); ' +
			'for (let b in (phy?.wiphy_bands ?? [])) { ' +
				'if (!b) continue; ' +
				'let has5g = false; ' +
				'for (let f in (b.freqs ?? [])) if ((f.freq ?? 0) >= 5000) has5g = true; ' +
				'if (has5g) { if (!("a" in hw)) push(hw, "a"); } ' +
				'else { if (!("b" in hw)) push(hw, "b", "g"); } ' +
				'if (b.ht_capa) { ' +
					'if (!("n" in hw)) push(hw, "n"); ' +
					'if (!("HT20" in ht)) push(ht, "HT20"); ' +
					'let can40 = !!(b.ht_capa & 2); ' +
					'if (can40 && !("HT40" in ht)) push(ht, "HT40"); ' +
					'let streams = 1; ' +
					'let idxs = b.ht_mcs_set?.rx_mcs_indexes; ' +
					'if (type(idxs) == "array" && length(idxs) > 0) { ' +
						'let maxMcs = idxs[length(idxs) - 1]; ' +
						'streams = int(maxMcs / 8) + 1; ' +
					'} ' +
					'let r = ((can40 && is40Active) ? 150000 : 72200) * streams; ' +
					'if (r > maxRate) maxRate = r; ' +
				'} ' +
				'if (b.vht_capa) { ' +
					'if (!("ac" in hw)) push(hw, "ac"); ' +
					'for (let m in ["VHT20", "VHT40", "VHT80"]) if (!(m in ht)) push(ht, m); ' +
				'} ' +
				'if (b.he_cap) { ' +
					'if (!("ax" in hw)) push(hw, "ax"); ' +
					'for (let m in ["HE20", "HE40", "HE80"]) if (!(m in ht)) push(ht, m); ' +
				'} ' +
			'} ' +
			'res.hwmodes = hw; res.htmodes = ht; res.bitrate = maxRate; ' +
		'} ' +
		'let conn = ubus.connect(); ' +
		'let wstat = conn ? conn.call("network.wireless", "status") : null; ' +
		'let secName = null; ' +
		'for (let rname, rad in (wstat ?? {})) { ' +
			'for (let wi in (rad?.interfaces ?? [])) { ' +
				'if (wi.ifname == dev) { secName = wi.section; break; } ' +
			'} ' +
			'if (secName) break; ' +
		'} ' +
		'if (secName) { ' +
			'let cur = uci.cursor(); ' +
			'res.enc = cur.get("wireless", secName, "encryption"); ' +
			'res.cipher = cur.get("wireless", secName, "cipher"); ' +
		'} ' +
		'printf("%J\\n", res);';

	let raw = ssh.run(ip, user, `ucode -e ${ssh.shellQuote(ucScript)} ${ssh.shellQuote(devName)} 2>/dev/null`, null, opts);
	try {
		let extra = raw ? json(raw) : null;
		if (type(extra) == 'object') {
			if (needHwModes && type(extra.hwmodes) == 'array' && length(extra.hwmodes)) {
				info.hwmodes = extra.hwmodes;
				info.hwmodes_text = join('/', extra.hwmodes);
			}
			if (type(info.htmodes) != 'array' && type(extra.htmodes) == 'array' && length(extra.htmodes))
				info.htmodes = extra.htmodes;
			if (needBitrate && extra.bitrate)
				info.bitrate = extra.bitrate;
			if (needEnc && extra.enc)
				info.encryption = formatUciEncryption(extra.enc, extra.cipher);
		}
	} catch (e) {}

	return info;
};

function queryNl80211Info(ip, user, devName, opts) {
	let ucScript =
		'import * as nl from "nl80211"; ' +
		'let dev = ARGV[0]; ' +
		'let iface = nl.request(nl.const.NL80211_CMD_GET_INTERFACE, 0, { dev }); ' +
		'if (!iface) exit(1); ' +
		'let modes = { 1: "Ad-Hoc", 2: "Client", 3: "Master", 4: "WDS", 5: "Monitor", 7: "Mesh Point" }; ' +
		'let res = { device: dev, mode: modes[iface.iftype] || "Unknown", hardware: { name: "Generic MAC80211" } }; ' +
		'if (iface.ssid) res.ssid = iface.ssid; ' +
		'if (iface.mac) res.bssid = uc(iface.mac); ' +
		'if (iface.wiphy_freq) res.frequency = iface.wiphy_freq; ' +
		'if (iface.wiphy_tx_power_level) res.txpower = int(iface.wiphy_tx_power_level / 100); ' +
		'let stas = nl.request(nl.const.NL80211_CMD_GET_STATION, nl.const.NLM_F_DUMP, { dev }); ' +
		'if (type(stas) == "array" && length(stas) > 0) { ' +
			'let si = stas[0].sta_info; ' +
			'if (si?.signal != null) res.signal = si.signal; ' +
			'if (si?.tx_bitrate?.bitrate != null) res.bitrate = si.tx_bitrate.bitrate * 100; ' +
		'} ' +
		'let surveys = nl.request(nl.const.NL80211_CMD_GET_SURVEY, nl.const.NLM_F_DUMP, { dev }); ' +
		'for (let sv in (surveys ?? [])) { ' +
			'if (sv?.survey_info?.noise != null) { res.noise = sv.survey_info.noise; break; } ' +
		'} ' +
		'printf("%J\\n", res);';

	let raw = ssh.run(ip, user, `ucode -e ${ssh.shellQuote(ucScript)} ${ssh.shellQuote(devName)} 2>/dev/null`, null, opts);
	try {
		let info = raw ? json(raw) : null;
		if (type(info) != 'object' || !info.device)
			return null;
		if (info.frequency)
			info.channel = freqToChannel(info.frequency);
		info.encryption = { enabled: true };
		return info;
	} catch (e) {
		return null;
	}
}

export function getDeviceInfo(ip, user, devName, opts) {
	let qdev = ssh.shellQuote(devName);
	let raw = ssh.run(ip, user, `iwinfo ${qdev} info 2>/dev/null`, null, opts);
	let info = parseIwinfoCli(raw, devName) ?? queryNl80211Info(ip, user, devName, opts);
	return info ? enrichIwinfo(ip, user, devName, info, opts) : null;
};

export function handle(ip, user, method, parsedParams, opts) {
	if (!isSafeDev(parsedParams.device))
		return {};

	let devName = parsedParams.device;
	let mNet = match(devName, /^(radio[0-9]+)\.network([0-9]+)$/);
	let mRad = match(devName, /^(radio[0-9]+)$/);
	if (mNet || mRad) {
		let wRaw = ssh.run(ip, user, 'ubus call network.wireless status 2>/dev/null', null, opts);
		try {
			let wObj = wRaw ? json(wRaw) : null;
			let radKey = mNet ? mNet[1] : mRad[1];
			let idx = mNet ? (int(mNet[2]) - 1) : 0;
			let ifn = wObj?.[radKey]?.interfaces?.[idx]?.ifname;
			if (isSafeDev(ifn))
				devName = ifn;
		} catch (e) {}
	}

	if (method == 'info')
		return getDeviceInfo(ip, user, devName, opts) ?? {};

	if (method == 'assoclist') {
		let qdev = ssh.shellQuote(devName);
		let raw = ssh.run(ip, user, `iwinfo ${qdev} assoclist 2>/dev/null`, null, opts);
		if (length(trim(raw))) {
			let results = [];
			let cur = null;
			for (let line in split(trim(raw), '\n')) {
				let mMac = match(line, /^([0-9A-Fa-f:]{17})\s+(-?[0-9]+) dBm \/ (-?[0-9]+) dBm/);
				if (mMac) {
					cur = {
						mac: mMac[1],
						signal: int(mMac[2]),
						noise: int(mMac[3]),
						rx: { rate: 0, mhz: 20 },
						tx: { rate: 0, mhz: 20 }
					};
					push(results, cur);
					continue;
				}
				if (cur) {
					let mRx = match(line, /RX:\s+([0-9]+)(\.([0-9]+))? MBit\/s/);
					if (mRx) {
						cur.rx.rate = int(mRx[1]) * 1000 + (mRx[3] ? int(substr(mRx[3] + '000', 0, 3)) : 0);
						let mRxMhz = match(line, /([0-9]+)MHz/);
						if (mRxMhz) cur.rx.mhz = int(mRxMhz[1]);
					}
					let mTx = match(line, /TX:\s+([0-9]+)(\.([0-9]+))? MBit\/s/);
					if (mTx) {
						cur.tx.rate = int(mTx[1]) * 1000 + (mTx[3] ? int(substr(mTx[3] + '000', 0, 3)) : 0);
						let mTxMhz = match(line, /([0-9]+)MHz/);
						if (mTxMhz) cur.tx.mhz = int(mTxMhz[1]);
					}
				}
			}
			return { results };
		}
		return queryNl80211Assoclist(ip, user, devName, opts) ?? { results: [] };
	}

	return {};
};
