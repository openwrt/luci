'use strict';

import * as ssh from 'remote-target.ssh';
import * as fbFile from 'remote-target.fallback-file';
import * as fbIwinfo from 'remote-target.fallback-iwinfo';
import * as fbLuci from 'remote-target.fallback-luci';
import * as fbSystem from 'remote-target.fallback-system';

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

	let opts = { useLegacy: !!req.args?.use_legacy };

	if (obj == 'file' && useFileFallback)
		return fbFile.handle(ip, user, method, parsedParams, buildBootstrapShellPrefix, opts);

	if (obj == 'iwinfo' && length(keys(out)) == 0)
		return fbIwinfo.handle(ip, user, method, parsedParams, opts);

	if (obj == 'iwinfo' && method == 'info' && length(keys(out)) > 0 && isSafeDiagnosticTarget(parsedParams.device))
		return fbIwinfo.enrichIwinfo(ip, user, out.device || parsedParams.device, out, opts);

	if (obj == 'luci-rpc' && method == 'getWirelessDevices' && length(keys(out)) > 0) {
		for (let radName, rad in out) {
			if (type(rad) != 'object') continue;
			if (type(rad.iwinfo) == 'object' && rad.iwinfo.device)
				fbIwinfo.enrichIwinfo(ip, user, rad.iwinfo.device, rad.iwinfo, opts);
			for (let iface in (rad.interfaces ?? [])) {
				if (type(iface) == 'object' && type(iface.iwinfo) == 'object')
					fbIwinfo.enrichIwinfo(ip, user, iface.ifname || iface.iwinfo.device, iface.iwinfo, opts);
			}
		}
	}

	if ((obj == 'luci-rpc' || obj == 'luci') && length(keys(out)) == 0)
		return fbLuci.handle(ip, user, obj, method, opts);

	if (((obj == 'system' && method == 'validate_firmware_image' && length(keys(out)) == 0) ||
	     (obj == 'rpc-sys' && method == 'packagelist' && !out.packages) ||
	     ((obj == 'luci.dashboard.temperature' || obj == 'luci.dashboard.fan') && method == 'read' && !out.status)))
		return fbSystem.handle(ip, user, obj, method, parsedParams, opts);

	return out;
}
