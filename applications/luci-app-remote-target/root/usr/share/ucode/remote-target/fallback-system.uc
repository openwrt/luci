'use strict';

import * as ssh from 'remote-target.ssh';

export function handle(ip, user, obj, method, parsedParams, opts) {
	/* system.validate_firmware_image was added in OpenWrt 21.02; emulate via sysupgrade --test on 19.07. */
	if (obj == 'system' && method == 'validate_firmware_image') {
		let qp = ssh.shellQuote(parsedParams.path || '/tmp/firmware.bin');
		let testCmd = `sysupgrade --test ${qp} >/dev/null 2>&1 && echo OK || echo FAIL`;
		let valid = trim(ssh.run(ip, user, testCmd, null, {
			...opts,
			timeout: 20
		})) == 'OK';
		return { valid, forceable: true, allow_backup: true };
	}

	if (obj == 'rpc-sys' && method == 'packagelist') {
		let pkgCmd = 'awk -F: \'/^P:/{p=$2} /^V:/{if(p) print p"\t"$2; p=""}\' /lib/apk/db/installed 2>/dev/null || ' +
		             'awk \'/^Package:/{p=$2} /^Version:/{if(p) print p"\t"$2; p=""}\' /usr/lib/opkg/status 2>/dev/null';
		let pkgRaw = ssh.run(ip, user, pkgCmd, null, opts);
		let pkgs = {};
		for (let line in split(trim(pkgRaw), '\n')) {
			let kv = split(line, '\t');
			if (length(kv) == 2 && kv[0])
				pkgs[kv[0]] = kv[1];
		}
		return { packages: pkgs };
	}

	if ((obj == 'luci.dashboard.temperature' || obj == 'luci.dashboard.fan') && method == 'read') {
		let isFan = (obj == 'luci.dashboard.fan');
		let glob = isFan ? 'fan*_input' : 'temp*_input';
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

		let raw = ssh.run(ip, user, sensorCmd, null, opts);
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

	return {};
};
