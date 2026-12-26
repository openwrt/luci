'use strict';

import * as ssh from 'remote-target.ssh';

const CMD_ALIASES = {
	'arp-scan': '/usr/bin/arp-scan',
	'ping': '/bin/ping',
	'ping6': '/bin/ping6',
	'traceroute': '/usr/bin/traceroute',
	'traceroute6': '/usr/bin/traceroute6',
	'nslookup': '/usr/bin/nslookup'
};

const ALLOWED_EXEC_CMDS = {
	'/usr/bin/apk': true,
	'/bin/opkg': true,
	'/usr/libexec/package-manager-call': true,
	'/bin/ping': true,
	'/bin/ping6': true,
	'/usr/bin/arp-scan': true,
	'/usr/bin/traceroute': true,
	'/usr/bin/traceroute6': true,
	'/usr/bin/nslookup': true,
	'/sbin/sysupgrade': true,
	'/sbin/firstboot': true
};

export function uploadChunk(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let path = req.args?.path || '/tmp/firmware.bin';
	let data = req.args?.data ?? '';
	let append = !!req.args?.append;
	let finalize = !!req.args?.finalize;
	let useLegacy = !!req.args?.use_legacy;
	let freeRam = !!req.args?.free_ram;
	let op = append ? '>>' : '>';

	let err = ssh.validateTarget(ip, user);
	if (err)
		return { ok: false, error: err };

	if (path != '/tmp/firmware.bin' && path != '/tmp/backup.tar.gz')
		return { ok: false, error: 'Invalid upload destination path' };

	if (!append && path == '/tmp/firmware.bin' && freeRam) {
		let prepCmd =
			'ssh_ip="${SSH_CONNECTION%% *}"; ' +
			'ssh_dev=$(ip route get "$ssh_ip" 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}\'); ' +
			'is_wifi=0; ' +
			'case "$ssh_dev" in wlan*|mesh*|phy*|bat*) is_wifi=1 ;; esac; ' +
			'if [ "$is_wifi" = "0" ] && [ -d "/sys/class/net/$ssh_dev/brif" ]; then ' +
				'ssh_mac=$(ip neigh show "$ssh_ip" 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i=="lladdr") print tolower($(i+1))}\'); ' +
				'bport=""; ' +

				'[ -n "$ssh_mac" ] && { ' +
					'pno=$(brctl showmacs "$ssh_dev" 2>/dev/null | awk -v m="$ssh_mac" \'tolower($2)==m && $3=="no" {print $1; exit}\'); ' +
					'if [ -n "$pno" ]; then ' +
						'for p in /sys/class/net/"$ssh_dev"/brif/*/port_no; do ' +
							'[ -r "$p" ] || continue; ' +
							'if [ "$(printf "%d" "$(cat "$p")" 2>/dev/null)" = "$pno" ]; then ' +
								'bport=${p%/port_no}; bport=${bport##*/}; break; ' +
							'fi; ' +
						'done; ' +
					'fi; ' +
				'}; ' +
				'if [ -n "$bport" ]; then ' +
					'case "$bport" in wlan*|mesh*|phy*|bat*) is_wifi=1 ;; esac; ' +
					'{ [ -d "/sys/class/net/$bport/wireless" ] || [ -d "/sys/class/net/$bport/phy80211" ]; } && is_wifi=1; ' +
				'else ' +
					'is_wifi=1; ' +
				'fi; ' +
			'fi; ' +
			'[ "$is_wifi" = "0" ] && wifi down 2>/dev/null; ' +
			'for svc in uhttpd rpcd dnsmasq odhcpd firewall cron log sysntpd ' +
			'gluon-autoupdater fastd alfred respondd micrond haveged; do ' +
			'[ -x "/etc/init.d/$svc" ] && "/etc/init.d/$svc" stop 2>/dev/null; ' +
			'done; ' +
			'sync; echo 3 > /proc/sys/vm/drop_caches 2>/dev/null';
		ssh.run(ip, user, prepCmd, null, { timeout: 25, useLegacy });
	}

	let res = ssh.exec(ip, user, `cat ${op} ${path}`, {
		stdinData: b64dec(data) ?? '',
		timeout: 15,
		useLegacy,
		allowFallback: false
	});

	if (res.rc != 0) {
		let detail = trim(res.stderr);
		if (res.rc == 255 || match(detail, /No matching algo|Connection closed|Permission denied|REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i))
			detail = ssh.formatFailure(res.stderr, `${user}@${ip}`).error;

		return {
			ok: false,
			error: detail
				? `Failed to write file chunk on remote target (rc=${res.rc}: ${detail})`
				: `Failed to write file chunk on remote target (rc=${res.rc})`
		};
	}

	if (finalize) {
		let sumOut = ssh.run(ip, user, `sha256sum ${path} 2>/dev/null | awk '{print $1}'`, null, {
			timeout: 15,
			useLegacy,
			allowFallback: false
		});
		if (!match(sumOut, /^[0-9a-f]{64}$/))
			return { ok: false, error: 'Failed to verify uploaded file checksum on remote target' };

		return { ok: true, sha256sum: sumOut };
	}

	return { ok: true };
}

export function backup(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';

	let err = ssh.validateTarget(ip, user);
	if (err)
		return { error: err };

	let res = ssh.exec(ip, user, 'sysupgrade -b -', {
		timeout: 30,
		useLegacy: !!req.args?.use_legacy,
		allowFallback: true
	});

	return (res.rc == 0 && length(res.stdout) > 0)
		? { data: b64enc(res.stdout) }
		: { error: res.stderr || 'Failed to generate backup archive on remote target' };
}

export function downloadMtd(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let mtd = req.args?.mtd;
	let offset = req.args?.offset ?? 0;

	let err = ssh.validateTarget(ip, user);
	if (err)
		return { error: err };

	if (type(mtd) != 'int' || mtd < 0 || mtd > 64)
		return { error: 'Invalid mtdblock number' };

	if (type(offset) != 'int' || offset < 0)
		return { error: 'Invalid offset' };

	let chunkSize = 131072;
	let chunkTimeout = 10 + (chunkSize / 32768);
	let devPath = sprintf('/dev/mtdblock%d', mtd);

	let totalSize = 0;
	if (offset == 0) {
		let sizeRes = ssh.exec(ip, user, sprintf('cat /sys/class/mtd/mtd%d/size 2>/dev/null', mtd), {
			timeout: 10,
			useLegacy: !!req.args?.use_legacy,
			allowFallback: true
		});
		if (sizeRes.rc == 0)
			totalSize = int(trim(sizeRes.stdout)) || 0;
	}

	let cmd = sprintf('dd if=%s bs=%d skip=%d count=1 2>/dev/null', devPath, chunkSize, offset);
	let res = ssh.exec(ip, user, cmd, {
		timeout: chunkTimeout,
		useLegacy: !!req.args?.use_legacy,
		allowFallback: true
	});

	if (res.rc != 0)
		return { error: res.stderr || 'Failed to read mtdblock on remote target' };

	let len = length(res.stdout);
	let out = {
		data: len > 0 ? b64enc(res.stdout) : '',
		eof: len < chunkSize
	};
	if (offset == 0 && totalSize > 0)
		out.size = totalSize;

	return out;
}

export function handleExec(req) {
	let ip = req.args?.ip;
	let user = req.args?.user || 'root';
	let rawCmd = req.args?.command ?? '';
	let command = CMD_ALIASES[rawCmd] || rawCmd;
	let args = req.args?.args ?? '';

	let err = ssh.validateTarget(ip, user);
	if (err)
		return { code: 1, stdout: '', stderr: err };

	if (!ALLOWED_EXEC_CMDS[command])
		return { code: 126, stdout: '', stderr: `Command not allowed: ${rawCmd}` };

	let argParts = filter(split(trim(args), /\s+/), (a) => length(a) > 0);
	for (let a in argParts) {
		if (!match(a, /^[a-zA-Z0-9_.,:+~\/=-]+$/))
			return { code: 126, stdout: '', stderr: `Invalid argument: ${a}` };
	}

	let quotedCmd = join(' ', map([ command, ...argParts ], (x) => ssh.shellQuote(x)));
	let res = ssh.exec(ip, user, quotedCmd, {
		timeout: 30,
		useLegacy: !!req.args?.use_legacy,
		allowFallback: false
	});

	// Surface actionable SSH hint if the SSH connection itself dropped
	if (res.rc == 255 || (res.rc != 0 && length(res.stdout) == 0 && match(res.stderr, /No matching algo|Connection closed|Permission denied \(publickey\)|REMOTE HOST IDENTIFICATION HAS CHANGED/i)))
		res.stderr = ssh.formatFailure(res.stderr, `${user}@${ip}`).error;

	return {
		code: res.rc,
		stdout: res.stdout,
		stderr: res.stderr
	};
}
