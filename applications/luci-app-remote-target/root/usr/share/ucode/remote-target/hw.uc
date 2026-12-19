'use strict';

import * as ssh from 'remote-target.ssh';

const ALLOWED_HW_CALLS = {
	'network': { 'rrdns': true },
	'iwinfo': true,
	'luci-rpc': true,
	'rc': { 'list': true, 'init': true },
	'file': { 'read': true, 'write': true, 'stat': true, 'lstat': true, 'list': true, 'exec': true, 'remove': true },
	'system': { 'board': true, 'info': true, 'reboot': true, 'validate_firmware_image': true },
	'rpc-sys': { 'packagelist': true, 'upgrade_check': true, 'upgrade_start': true },
	'luci.dashboard.temperature': { 'read': true },
	'luci.dashboard.fan': { 'read': true },
	'luci': {
		'cancelPoweroff': true,
		'getBlockDevices': true,
		'getConntrackList': true,
		'getDmesg': true,
		'getFeatures': true,
		'getHostHints': true,
		'getInitList': true,
		'getLEDs': true,
		'getLocaltime': true,
		'getMountPoints': true,
		'getNeighs': true,
		'getNetworkDevices': true,
		'getPoweroffStatus': true,
		'getProcessList': true,
		'getRealtimeStats': true,
		'getRoutes': true,
		'getRoutes6': true,
		'getSyslog': true,
		'getTimezones': true,
		'getUSBDevices': true,
		'getWakealarm': true,
		'postponePoweroff': true,
		'setBlockDetect': true,
		'setInitAction': true,
		'setLocaltime': true,
		'setPassword': true,
		'setWakealarm': true,
		'validatePowerSchedule': true
	}
};

const WRITE_HW_CALLS = {
	'rc': { 'init': true },
	'file': { 'write': true, 'exec': true, 'remove': true },
	'system': { 'reboot': true },
	'rpc-sys': { 'upgrade_start': true },
	'luci': {
		'cancelPoweroff': true,
		'postponePoweroff': true,
		'setBlockDetect': true,
		'setInitAction': true,
		'setLocaltime': true,
		'setPassword': true,
		'setWakealarm': true
	}
};

const ALLOWED_FILE_PATHS = {
	'/bin/dmesg': { stat: true, lstat: true },
	'/bin/ping': { stat: true, lstat: true },
	'/bin/ping6': { stat: true, lstat: true },
	'/bin/traceroute6': { stat: true, lstat: true },
	'/etc/crontabs/root': { read: true, write: true },
	'/etc/dropbear/authorized_keys': { read: true, write: true, stat: true },
	'/etc/filesystems': { read: true },
	'/etc/rc.local': { read: true, write: true },
	'/etc/sysupgrade.conf': { read: true, write: true },
	'/lib/upgrade/platform.sh': { stat: true, lstat: true },
	'/proc/filesystems': { read: true },
	'/proc/mounts': { read: true },
	'/proc/mtd': { read: true },
	'/proc/net/nf_conntrack': { read: true },
	'/proc/partitions': { read: true },
	'/proc/sys/kernel/hostname': { read: true },
	'/sbin/logread': { stat: true, lstat: true },
	'/sbin/poweroff': { stat: true, lstat: true },
	'/sbin/sysupgrade': { stat: true, lstat: true },
	'/tmp/backup.tar.gz': { remove: true },
	'/tmp/firmware.bin': { remove: true },
	'/usr/bin/arp-scan': { stat: true, lstat: true },
	'/usr/bin/nslookup': { stat: true, lstat: true },
	'/usr/bin/ping6': { stat: true, lstat: true },
	'/usr/bin/traceroute': { stat: true, lstat: true },
	'/usr/bin/traceroute6': { stat: true, lstat: true },
	'/usr/sbin/nft': { stat: true, lstat: true }
};

const NETWORK_READ_METHODS = {
	'status': true,
	'dump': true,
	'get_validate': true
};

const NETWORK_WRITE_METHODS = {
	'up': true,
	'down': true,
	'renew': true
};

function isSafeDiagnosticTarget(val) {
	return type(val) == 'string' &&
	       length(val) > 0 &&
	       length(val) <= 253 &&
	       match(val, /^[a-zA-Z0-9._:-]+$/) != null;
}

function isAllowedFileExec(args) {
	let cmd = args?.command;
	let params = args?.params ?? [];
	if (type(params) != 'array')
		return false;

	if (cmd == '/bin/dmesg')
		return length(params) == 0 || (length(params) == 1 && params[0] == '-r');

	if (cmd == '/bin/kill') {
		return length(params) == 2 &&
		       (params[0] in ['-TERM', '-KILL', '-HUP', '-INT', '-15', '-9', '-1', '-2']) &&
		       match(params[1], /^[1-9][0-9]*$/) != null;
	}

	if (cmd == '/bin/ping' || cmd == '/bin/ping6') {
		return length(params) == 5 &&
		       params[0] == '-c' && match(params[1], /^[1-9][0-9]?$/) != null &&
		       params[2] == '-W' && match(params[3], /^[1-9][0-9]?$/) != null &&
		       isSafeDiagnosticTarget(params[4]);
	}

	if (cmd == '/bin/tar')
		return length(params) == 2 && params[0] == '-tzf' && params[1] == '/tmp/backup.tar.gz';

	if (cmd == '/bin/umount')
		return length(params) == 1 && type(params[0]) == 'string' && index(params[0], '/') == 0;

	if (cmd == '/etc/init.d/cron')
		return length(params) == 1 && params[0] == 'reload';

	if (cmd == '/sbin/block')
		return length(params) == 1 && params[0] == 'mount';

	if (cmd == '/sbin/firstboot')
		return length(params) == 2 && params[0] == '-r' && params[1] == '-y';

	if (cmd == '/sbin/logread') {
		if (length(params) == 0)
			return true;
		if (length(params) == 2 && params[0] == '-e' && isSafeDiagnosticTarget(params[1]))
			return true;
		if (length(params) == 2 && params[0] == '-l' && match(params[1], /^[1-9][0-9]*$/) != null)
			return true;
		return false;
	}

	if (cmd == '/sbin/poweroff' || cmd == '/sbin/reboot')
		return length(params) == 0;

	if (cmd == '/sbin/sysupgrade') {
		if (length(params) == 1 && params[0] == '--list-backup')
			return true;
		if (length(params) == 2 && params[0] == '--test' && params[1] == '/tmp/firmware.bin')
			return true;
		if (length(params) == 2 && params[0] == '--restore-backup' && params[1] == '/tmp/backup.tar.gz')
			return true;
		if (length(params) >= 1 && params[length(params) - 1] == '/tmp/firmware.bin') {
			for (let i = 0; i < length(params) - 1; i++) {
				if (!(params[i] in ['-n', '--force', '-u', '-k']))
					return false;
			}
			return true;
		}
	}

	if (cmd == '/usr/bin/nslookup')
		return length(params) == 1 && isSafeDiagnosticTarget(params[0]);

	if (cmd == '/usr/bin/traceroute' || cmd == '/usr/bin/traceroute6') {
		if (length(params) == 6 &&
		    params[0] == '-q' && match(params[1], /^[1-9][0-9]?$/) != null &&
		    params[2] == '-w' && match(params[3], /^[1-9][0-9]?$/) != null &&
		    params[4] == '-n' && isSafeDiagnosticTarget(params[5]))
			return true;
		if (length(params) == 5 &&
		    params[0] == '-q' && match(params[1], /^[1-9][0-9]?$/) != null &&
		    params[2] == '-w' && match(params[3], /^[1-9][0-9]?$/) != null &&
		    isSafeDiagnosticTarget(params[4]))
			return true;
		return false;
	}

	if (cmd == '/usr/sbin/nft')
		return length(params) == 3 && params[0] == '-j' && params[1] == 'list' && params[2] == 'ruleset';

	return false;
}

function isAllowedHwCall(obj, method, args) {
	if (index(obj, 'network.') == 0)
		return !!(NETWORK_READ_METHODS[method] || NETWORK_WRITE_METHODS[method]);

	let rule = ALLOWED_HW_CALLS[obj];
	if (rule === true)
		return true;

	if (type(rule) != 'object' || !rule[method])
		return false;

	if (obj == 'file') {
		if (method == 'exec')
			return isAllowedFileExec(args);

		let path = args?.path;
		if (type(path) != 'string')
			return false;

		return !!ALLOWED_FILE_PATHS[path]?.[method];
	}

	return true;
}

function isWriteHwCall(obj, method) {
	if (index(obj, 'network.') == 0)
		return !!NETWORK_WRITE_METHODS[method];

	return !!WRITE_HW_CALLS[obj]?.[method];
}

function buildBootstrapShellPrefix() {
	return (
		'rm -rf /tmp/rt_boot && mkdir -p /tmp/rt_boot/etc/uci-defaults /tmp/rt_boot/etc/dropbear; ' +
		'[ -f /etc/dropbear/authorized_keys ] && cp /etc/dropbear/authorized_keys /tmp/rt_boot/etc/dropbear/authorized_keys; ' +
		'for hk in /etc/dropbear/dropbear_*_host_key; do [ -f "$hk" ] && cp "$hk" /tmp/rt_boot/etc/dropbear/; done; ' +
		'ssh_ip="${SSH_CONNECTION%% *}"; ' +
		'ssh_dev=$(ip route get "$ssh_ip" 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}\'); ' +
		'cidr=$(ip -4 -o addr show dev "$ssh_dev" 2>/dev/null | awk \'NR==1{print $4}\'); ' +
		'ipaddr="${cidr%%/*}"; pfx="${cidr##*/}"; ' +
		'gw=$(ip -4 route show default dev "$ssh_dev" 2>/dev/null | awk \'NR==1{print $3}\'); ' +
		'wan_if=$(uci -q get network.wan.device 2>/dev/null || uci -q get network.wan.ifname 2>/dev/null); ' +
		'is_wan=0; ' +
		'case "$ssh_dev" in *wan*) is_wan=1 ;; esac; ' +
		'[ -n "$ssh_dev" ] && [ "$ssh_dev" = "$wan_if" ] && is_wan=1; ' +
		'if [ "$is_wan" = "1" ]; then ' +
			'uci_proto=$(uci -q get network.wan.proto 2>/dev/null); ' +
			'uci_mask=$(uci -q get network.wan.netmask 2>/dev/null); ' +
			'uci_dns=$(uci -q get network.wan.dns 2>/dev/null); ' +
		'else ' +
			'uci_proto=$(uci -q get network.lan.proto 2>/dev/null); ' +
			'uci_mask=$(uci -q get network.lan.netmask 2>/dev/null); ' +
			'uci_dns=$(uci -q get network.lan.dns 2>/dev/null); ' +
		'fi; ' +
		'[ -z "$uci_mask" ] && [ -n "$pfx" ] && uci_mask=$(awk -v p="$pfx" \'BEGIN{for(i=0;i<4;i++){b=(p>=8?8:(p>0?p:0));p-=b;m=(b?256-2^(8-b):0);printf "%s%d",(i?".":""),m}}\'); ' +
		'cat << \'EOF_BOOT\' > /tmp/rt_boot/etc/uci-defaults/99-remote-target-bootstrap\n' +
		'#!/bin/sh\n' +
		'uci delete dropbear.@dropbear[0].Interface 2>/dev/null\n' +
		'EOF_BOOT\n' +
		'if [ "$is_wan" = "1" ]; then ' +
			'cat << EOF_WAN >> /tmp/rt_boot/etc/uci-defaults/99-remote-target-bootstrap\n' +
			'if [ "${uci_proto}" = "static" ] && [ -n "${ipaddr}" ]; then\n' +
			'  uci set network.wan.proto="static"\n' +
			'  uci set network.wan.ipaddr="${ipaddr}"\n' +
			'  [ -n "${uci_mask}" ] && uci set network.wan.netmask="${uci_mask}"\n' +
			'  [ -n "${gw}" ] && uci set network.wan.gateway="${gw}"\n' +
			'  for d in ${uci_dns}; do uci add_list network.wan.dns="\\$d"; done\n' +
			'else\n' +
			'  uci set network.wan.proto="dhcp"\n' +
			'fi\n' +
			'lan_def=\\$(uci -q get network.lan.ipaddr)\n' +
			'if [ -n "${ipaddr}" ] && [ "\\${lan_def%.*}" = "${ipaddr%.*}" ]; then\n' +
			'  [ "${ipaddr%.*}" = "192.168.2" ] && uci set network.lan.ipaddr="192.168.3.1" || uci set network.lan.ipaddr="192.168.2.1"\n' +
			'fi\n' +
			'if uci -q get firewall.@zone[0] >/dev/null 2>&1; then\n' +
			'  uci add firewall rule >/dev/null\n' +
			'  uci set firewall.@rule[-1].name="Allow-SSH-WAN"\n' +
			'  uci set firewall.@rule[-1].src="wan"\n' +
			'  uci set firewall.@rule[-1].proto="tcp"\n' +
			'  uci set firewall.@rule[-1].dest_port="22"\n' +
			'  uci set firewall.@rule[-1].src_ip="${ssh_ip}"\n' +
			'  uci set firewall.@rule[-1].target="ACCEPT"\n' +
			'fi\n' +
			'if [ -s /etc/dropbear/authorized_keys ]; then\n' +
			'  uci set dropbear.@dropbear[0].PasswordAuth="0"\n' +
			'  uci set dropbear.@dropbear[0].RootPasswordAuth="0"\n' +
			'fi\n' +
			'EOF_WAN\n' +
		'else ' +
			'cat << EOF_LAN >> /tmp/rt_boot/etc/uci-defaults/99-remote-target-bootstrap\n' +
			'if [ "${uci_proto}" = "static" ] && [ -n "${ipaddr}" ]; then\n' +
			'  uci set network.lan.proto="static"\n' +
			'  uci set network.lan.ipaddr="${ipaddr}"\n' +
			'  [ -n "${uci_mask}" ] && uci set network.lan.netmask="${uci_mask}"\n' +
			'  [ -n "${gw}" ] && uci set network.lan.gateway="${gw}"\n' +
			'  for d in ${uci_dns}; do uci add_list network.lan.dns="\\$d"; done\n' +
			'else\n' +
			'  uci set network.lan.proto="dhcp"\n' +
			'  uci delete network.lan.ipaddr 2>/dev/null\n' +
			'  uci delete network.lan.netmask 2>/dev/null\n' +
			'  uci set dhcp.lan.ignore="1" 2>/dev/null\n' +
			'fi\n' +
			'EOF_LAN\n' +
		'fi; ' +
		'printf \'uci commit\\nexit 0\\n\' >> /tmp/rt_boot/etc/uci-defaults/99-remote-target-bootstrap; ' +
		'chmod 755 /tmp/rt_boot/etc/uci-defaults/99-remote-target-bootstrap; ' +
		'tar -czf /tmp/remote-target-bootstrap.tar.gz -C /tmp/rt_boot etc 2>/dev/null; ' +
		'rm -rf /tmp/rt_boot; '
	);
}

export function handleCall(req, isWrite) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let obj = req.args?.object;
	let method = req.args?.method;
	let params = req.args?.params_json || '{}';

	let parsedParams = {};
	try { parsedParams = json(params) ?? {}; } catch (e) {}

	if (ssh.validateTarget(ip, user) || !obj || !method || !isAllowedHwCall(obj, method, parsedParams))
		return {};

	let methodIsWrite = isWriteHwCall(obj, method);
	if (methodIsWrite != isWrite)
		return {};

	if (obj == 'rpc-sys' && method == 'upgrade_start') {
		let keepFlag = true;
		if (parsedParams.keep === false || parsedParams.keep === 0)
			keepFlag = false;

		let preserveAccess = !keepFlag && (parsedParams.preserve_access !== false);
		let upgCmd = preserveAccess
			? `{ ${buildBootstrapShellPrefix()}{ sleep 1; sysupgrade -n -f /tmp/remote-target-bootstrap.tar.gz /tmp/firmware.bin; }; } >/dev/null 2>&1 &`
			: `{ ubus call rpc-sys upgrade_start ${ssh.shellQuote(sprintf('{"keep":%s}', keepFlag ? 'true' : 'false'))} 2>/dev/null || ` +
			  `{ sleep 1; sysupgrade ${keepFlag ? '' : '-n'} /tmp/firmware.bin; }; } >/dev/null 2>&1 &`;

		ssh.run(ip, user, upgCmd, null, {
			useLegacy: !!req.args?.use_legacy,
			allowFallback: false
		});
		return {};
	}

	let useFileFallback = false;
	if (obj == 'file') {
		let fileObj = trim(ssh.run(ip, user, 'ubus list file 2>/dev/null', null, {
			useLegacy: !!req.args?.use_legacy,
			allowFallback: !isWrite
		}));
		useFileFallback = (fileObj != 'file');
	}

	let out = {};
	let errOut = {};
	if (!useFileFallback) {
		let execArgs = parsedParams;
		if (obj == 'file' && method == 'exec' &&
		    parsedParams.command == '/sbin/sysupgrade' &&
		    ('-n' in (parsedParams.params ?? [])) &&
		    parsedParams.preserve_access !== false &&
		    length(parsedParams.params ?? []) >= 1 &&
		    parsedParams.params[length(parsedParams.params) - 1] == '/tmp/firmware.bin') {
			let newParams = [ ...parsedParams.params ];
			splice(newParams, length(newParams) - 1, 0, '-f', '/tmp/remote-target-bootstrap.tar.gz');
			execArgs = { ...parsedParams, params: newParams };
			ssh.run(ip, user, buildBootstrapShellPrefix(), null, {
				useLegacy: !!req.args?.use_legacy,
				allowFallback: false
			});
		}

		let cmd = `ubus call ${ssh.shellQuote(obj)} ${ssh.shellQuote(method)} ${ssh.shellQuote(sprintf('%J', execArgs))} 2>/dev/null`;
		let res = ssh.run(ip, user, cmd, errOut, {
			useLegacy: !!req.args?.use_legacy,
			allowFallback: !isWrite
		});
		if (res == '' && length(errOut.stderr) > 0 &&
		    match(errOut.stderr, /Connection refused|Connection timed out|No route to host|Network is unreachable|Permission denied|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|Connection closed|broken pipe/i))
			return { _unreachable: true };
		try { out = res ? (json(res) ?? {}) : {}; } catch (e) {}
	}

	/* If rpcd-mod-file is not present, fall back to POSIX shell commands. */
	if (obj == 'file' && useFileFallback) {
		let p = parsedParams.path;
		if ((method == 'stat' || method == 'lstat') && type(p) == 'string') {
			let qp = ssh.shellQuote(p);
			let existsExpr = (method == 'lstat') ? `[ -L ${qp} ] || [ -e ${qp} ]` : `[ -e ${qp} ]`;
			let statCmd =
				`if ${existsExpr}; then ` +
					`t=file; [ -L ${qp} ] && [ "${method}" = "lstat" ] && t=symlink || ` +
					`{ [ -d ${qp} ] && t=directory; [ -c ${qp} ] && t=char; [ -b ${qp} ] && t=block; [ -p ${qp} ] && t=fifo; [ -S ${qp} ] && t=socket; }; ` +
					`sz=$(wc -c < ${qp} 2>/dev/null || echo 0); ` +
					`printf '%s\\t%s\\n' "$t" "$sz"; ` +
				`else printf 'NOTFOUND\\n'; fi`;
			let raw = trim(ssh.run(ip, user, statCmd, null, { useLegacy: !!req.args?.use_legacy }));
			if (raw == 'NOTFOUND' || !length(raw))
				return { _ubus_error: 4 };
			let cols = split(raw, '\t');
			return {
				path: p,
				type: cols[0] || 'file',
				size: int(cols[1] || 0),
				mode: (cols[0] == 'directory') ? 16877 : 33261
			};
		}

		if (method == 'read' && type(p) == 'string') {
			let qp = ssh.shellQuote(p);
			let readCmd = parsedParams.base64
				? `[ -r ${qp} ] && base64 ${qp}`
				: `[ -r ${qp} ] && cat ${qp}`;
			let raw = ssh.run(ip, user, readCmd, null, { useLegacy: !!req.args?.use_legacy });
			return length(raw) > 0 ? { data: raw } : { _ubus_error: 4 };
		}

		if (method == 'write' && type(p) == 'string' && type(parsedParams.data) == 'string') {
			let qp = ssh.shellQuote(p);
			let qd = ssh.shellQuote(parsedParams.data);
			let writeCmd = parsedParams.base64
				? `printf '%s' ${qd} | base64 -d > ${qp}`
				: `printf '%s' ${qd} > ${qp}`;
			ssh.run(ip, user, writeCmd, null, { useLegacy: !!req.args?.use_legacy, allowFallback: false });
			return { code: 0 };
		}

		if (method == 'remove' && type(p) == 'string') {
			ssh.run(ip, user, `rm -f ${ssh.shellQuote(p)}`, null, { useLegacy: !!req.args?.use_legacy, allowFallback: false });
			return { code: 0 };
		}

		if (method == 'exec') {
			let execCmdName = parsedParams.command;
			let execParams = [ ...(parsedParams.params ?? []) ];
			let bootstrapPrefix = '';

			if (execCmdName == '/sbin/sysupgrade' &&
			    ('-n' in execParams) &&
			    parsedParams.preserve_access !== false &&
			    length(execParams) >= 1 &&
			    execParams[length(execParams) - 1] == '/tmp/firmware.bin') {
				bootstrapPrefix = buildBootstrapShellPrefix();
				splice(execParams, length(execParams) - 1, 0, '-f', '/tmp/remote-target-bootstrap.tar.gz');
			}

			let execParts = [ ssh.shellQuote(execCmdName) ];
			for (let arg in execParams)
				push(execParts, ssh.shellQuote(arg));
			let execCmd = `${bootstrapPrefix}${join(' ', execParts)} 2>&1; printf '\\n__RC__%d' $?`;
			let raw = ssh.run(ip, user, execCmd, null, { useLegacy: !!req.args?.use_legacy, allowFallback: false });
			let idx = rindex(raw, '\n__RC__');
			if (idx >= 0) {
				let stdout = substr(raw, 0, idx);
				let code = int(substr(raw, idx + 7));
				return { code, stdout };
			}
			return { code: 0, stdout: raw };
		}
	}

	/* Helper to parse `iwinfo <dev> info` CLI output into rpcd-mod-iwinfo JSON format. */
	let parseIwinfoCli = function(raw, devName) {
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
			info.encryption = (encStr == 'none' || encStr == 'unknown') ? { enabled: false } : { enabled: true, description: encStr };
		}
		return info;
	};

	/* Fallback when rpcd-mod-iwinfo is not installed on the target. */
	if (obj == 'iwinfo' && length(keys(out)) == 0 && isSafeDiagnosticTarget(parsedParams.device)) {
		let devName = parsedParams.device;
		let mNet = match(devName, /^(radio[0-9]+)\.network([0-9]+)$/);
		let mRad = match(devName, /^(radio[0-9]+)$/);
		if (mNet || mRad) {
			let wRaw = ssh.run(ip, user, 'ubus call network.wireless status 2>/dev/null', null, { useLegacy: !!req.args?.use_legacy });
			try {
				let wObj = wRaw ? json(wRaw) : null;
				let radKey = mNet ? mNet[1] : mRad[1];
				let idx = mNet ? (int(mNet[2]) - 1) : 0;
				let ifn = wObj?.[radKey]?.interfaces?.[idx]?.ifname;
				if (isSafeDiagnosticTarget(ifn))
					devName = ifn;
			} catch (e) {}
		}
		let qdev = ssh.shellQuote(devName);
		if (method == 'info') {
			let raw = ssh.run(ip, user, `iwinfo ${qdev} info 2>/dev/null`, null, { useLegacy: !!req.args?.use_legacy });
			return parseIwinfoCli(raw, devName) ?? {};
		}
		if (method == 'assoclist') {
			let raw = ssh.run(ip, user, `iwinfo ${qdev} assoclist 2>/dev/null`, null, { useLegacy: !!req.args?.use_legacy });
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
	}

	/* Fallbacks when rpcd-mod-luci is not installed on the target (e.g. bare SNAPSHOT images). */
	if (obj == 'luci-rpc' && method == 'getWirelessDevices' && length(keys(out)) == 0) {
		let wRaw = ssh.run(ip, user, 'ubus call network.wireless status 2>/dev/null', null, { useLegacy: !!req.args?.use_legacy });
		try {
			out = wRaw ? (json(wRaw) ?? {}) : {};
			for (let radName, rad in out) {
				if (type(rad) != 'object' || type(rad.interfaces) != 'array')
					continue;
				for (let iface in rad.interfaces) {
					if (isSafeDiagnosticTarget(iface.ifname)) {
						let iwRaw = ssh.run(ip, user, `iwinfo ${ssh.shellQuote(iface.ifname)} info 2>/dev/null`, null, { useLegacy: !!req.args?.use_legacy });
						let iwInfo = parseIwinfoCli(iwRaw, iface.ifname);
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

	if (obj == 'luci-rpc' && method == 'getBoardJSON' && length(keys(out)) == 0) {
		let bRaw = ssh.run(ip, user, 'ubus call system board 2>/dev/null', null, { useLegacy: !!req.args?.use_legacy });
		try {
			let b = bRaw ? json(bRaw) : null;
			if (type(b) == 'object')
				return {
					model: b.model ?? { name: b.board_name ?? '' },
					release: b.release ?? {},
					kernel: b.kernel ?? '',
					hostname: b.hostname ?? '',
					system: b.system ?? ''
				};
		} catch (e) {}
		return {};
	}

	if (obj == 'luci-rpc' && method == 'getNetworkDevices' && length(keys(out)) == 0) {
		let dRaw = ssh.run(ip, user, 'ubus call network.device status 2>/dev/null', null, { useLegacy: !!req.args?.use_legacy });
		try {
			let devs = dRaw ? json(dRaw) : null;
			if (type(devs) == 'object') {
				let res = {};
				for (let name, st in devs) {
					if (type(st) != 'object') continue;
					res[name] = {
						name,
						up: !!st.up,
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

	if (obj == 'luci-rpc' && method == 'getHostHints' && length(keys(out)) == 0) {
		let raw = ssh.run(ip, user, 'cat /tmp/dhcp.leases 2>/dev/null; echo "---ARP---"; ip -4 neigh show 2>/dev/null || cat /proc/net/arp 2>/dev/null', null, { useLegacy: !!req.args?.use_legacy });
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

	/* system.validate_firmware_image was added in OpenWrt 21.02; emulate via sysupgrade --test on 19.07. */
	if (obj == 'system' && method == 'validate_firmware_image' && length(keys(out)) == 0) {
		let qp = ssh.shellQuote(parsedParams.path || '/tmp/firmware.bin');
		let testCmd = `sysupgrade --test ${qp} >/dev/null 2>&1 && echo OK || echo FAIL`;
		let valid = trim(ssh.run(ip, user, testCmd, null, {
			timeout: 20,
			useLegacy: !!req.args?.use_legacy
		})) == 'OK';
		return { valid, forceable: true, allow_backup: true };
	}

	if (obj == 'rpc-sys' && method == 'packagelist' && !out.packages) {
		let pkgCmd = 'awk -F: \'/^P:/{p=$2} /^V:/{if(p) print p"\t"$2; p=""}\' /lib/apk/db/installed 2>/dev/null || ' +
		             'awk \'/^Package:/{p=$2} /^Version:/{if(p) print p"\t"$2; p=""}\' /usr/lib/opkg/status 2>/dev/null';
		let pkgRaw = ssh.run(ip, user, pkgCmd, null, { useLegacy: !!req.args?.use_legacy });
		let pkgs = {};
		for (let line in split(trim(pkgRaw), '\n')) {
			let kv = split(line, '\t');
			if (length(kv) == 2 && kv[0])
				pkgs[kv[0]] = kv[1];
		}
		return { packages: pkgs };
	}

	if ((obj == 'luci.dashboard.temperature' || obj == 'luci.dashboard.fan') && method == 'read' && !out.status) {
		let isFan = (obj == 'luci.dashboard.fan');
		let glob = isFan ? 'fan*_input' : 'temp*_input';
		let scale = isFan ? 1 : 1000;
		let valKey = isFan ? 'rpm' : 'celsius';

		let sensorCmd =
			`for f in /sys/class/hwmon/hwmon*/${glob}; do ` +
				`[ -r "$f" ] || continue; ` +
				`val=$(cat "$f" 2>/dev/null) || continue; ` +
				`dir=$(dirname "$f"); base=$(basename "$f" _input); ` +
				`chip=$(cat "$dir/name" 2>/dev/null); ` +
				`lbl=$(cat "$dir/\${base}_label" 2>/dev/null); ` +
				`printf '%s\\t%s\\t%s\\t%s\\n' "$(basename "$dir"):$base" "\${chip:-hwmon}" "\${lbl:-$base}" "$val"; ` +
			`done; ` +
			(isFan ? '' :
			`if [ ! -e /sys/class/hwmon/hwmon0/temp1_input ]; then ` +
				`for z in /sys/class/thermal/thermal_zone*; do ` +
					`[ -r "$z/temp" ] || continue; ` +
					`val=$(cat "$z/temp" 2>/dev/null) || continue; ` +
					`typ=$(cat "$z/type" 2>/dev/null); ` +
					`printf '%s\\t%s\\t%s\\t%s\\n' "$(basename "$z")" "\${typ:-thermal}" "\${typ:-$(basename "$z")}" "$val"; ` +
				`done; ` +
			`fi`);

		let raw = ssh.run(ip, user, sensorCmd, null, { useLegacy: !!req.args?.use_legacy });
		let sensors = [];
		for (let line in split(trim(raw), '\n')) {
			let cols = split(line, '\t');
			if (length(cols) < 4 || !length(cols[3]))
				continue;

			let num = int(cols[3]);
			if (num <= 0)
				continue;

			let chip = cols[1];
			let lbl = cols[2];
			let lowerLabel = lc(`${chip} ${lbl}`);
			let cat = 'other';
			if (match(lowerLabel, /cpu|soc|core|pkg|xrx|arm|mips|mt76|ipq/))
				cat = 'cpu';
			else if (match(lowerLabel, /wifi|wlan|mt79|ath|iwl|phy/))
				cat = 'wifi';
			else if (match(lowerLabel, /ddr|ram|mem/))
				cat = 'memory';
			else if (match(lowerLabel, /drive|nvme|sata|hdd|ssd/))
				cat = 'storage';

			let entry = {
				id: cols[0],
				label: (lbl != chip) ? `${chip} / ${lbl}` : chip,
				category: cat
			};
			entry[valKey] = isFan ? num : (num / 1000.0);
			push(sensors, entry);
		}

		return length(sensors) > 0
			? { status: 'ok', age_ms: 0, sensors }
			: { status: 'unsupported', age_ms: 0, sensors: [] };
	}

	return out;
}
