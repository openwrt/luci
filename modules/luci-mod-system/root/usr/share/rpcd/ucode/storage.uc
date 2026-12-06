'use strict';

import { readfile, writefile, lsdir, stat, realpath, popen, rmdir, error } from 'fs';

const REG_BASE = '/sys/bus/platform/drivers/reg-userspace-consumer';
const ATA_BASE = '/sys/class/ata_port';
const BLK_BASE = '/sys/class/block';

function trimRead(path) {
	let data = readfile(path);
	return data ? trim(data) : null;
}

function listBayRegulators() {
	let entries = lsdir(REG_BASE) || [];
	let bays = [];

	for (let name in entries) {
		if (!match(name, /(sata|hdd|disk|bay|drive)/i))
			continue;

		let dir = `${REG_BASE}/${name}`;
		let st = stat(dir);
		if (!st || st.type != 'directory')
			continue;

		let idxMatch = match(name, /(\d+)/);
		push(bays, {
			node: name,
			label: trimRead(`${dir}/name`) || name,
			state: trimRead(`${dir}/state`) || 'unknown',
			statePath: `${dir}/state`,
			index: idxMatch ? idxMatch[1] : null
		});
	}

	return bays;
}

function deriveBayId(devName, sysPath) {
	let ataMatch = match(sysPath || '', /\/ata(\d+)\//);
	if (ataMatch)
		return `ata${ataMatch[1]}`;

	let usbMatch = match(sysPath || '', /\/usb\d+\/([\d.-]+)\//);
	if (usbMatch)
		return `usb:${usbMatch[1]}`;

	return `blk:${devName}`;
}

function findSysfsRegulatorLabel(idx) {
	let entries = lsdir('/sys/class/regulator') || [];
	for (let r in entries) {
		if (index(r, 'regulator.') != 0)
			continue;
		let devLink = realpath(`/sys/class/regulator/${r}/device`) || '';
		if (match(devLink, regexp(`(sata|hdd|disk|bay|drive)[^/]*${idx}`, 'i'))) {
			let lbl = trimRead(`/sys/class/regulator/${r}/name`);
			if (lbl)
				return lbl;
		}
	}
	return null;
}

function resolveBay(bayId) {
	let regs = listBayRegulators();
	let devs = lsdir(BLK_BASE) || [];
	let foundDev = null;
	let foundSysPath = null;

	for (let dev in devs) {
		if (!match(dev, /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/))
			continue;
		let sysPath = realpath(`${BLK_BASE}/${dev}`) || '';
		if (deriveBayId(dev, sysPath) == bayId) {
			foundDev = dev;
			foundSysPath = sysPath;
			break;
		}
	}

	let reg = null;
	let scsiHost = null;
	let label = bayId;

	let ataMatch = match(bayId, /^ata(\d+)$/);
	if (ataMatch) {
		let idx = ataMatch[1];
		for (let r in regs) {
			if (r.index == idx) {
				reg = r;
				break;
			}
		}
		label = reg ? reg.label : (findSysfsRegulatorLabel(idx) || `SATA Port ${idx}`);

		let hostEntries = lsdir(`${ATA_BASE}/${bayId}/device`) || [];
		for (let h in hostEntries) {
			if (match(h, /^host\d+$/)) {
				scsiHost = h;
				break;
			}
		}
	}
	else if (foundDev) {
		label = `/dev/${foundDev}`;
	}

	return {
		bayId: bayId,
		label: label,
		device: foundDev,
		sysPath: foundSysPath,
		regulator: reg,
		scsiHost: scsiHost
	};
}

function collectTopHolders(node, seen, out) {
	if (seen[node])
		return;
	seen[node] = true;

	let next = lsdir(`${BLK_BASE}/${node}/holders`) || [];
	if (length(next) == 0) {
		let dmName = trimRead(`${BLK_BASE}/${node}/dm/name`);
		push(out, { dev: node, name: dmName || node });
		return;
	}

	for (let h in next)
		collectTopHolders(h, seen, out);
}

function getDeviceHolders(devName) {
	let seen = {};
	let out = [];

	for (let h in (lsdir(`${BLK_BASE}/${devName}/holders`) || []))
		collectTopHolders(h, seen, out);

	for (let e in (lsdir(`${BLK_BASE}/${devName}`) || [])) {
		if (index(e, devName) == 0) {
			for (let h in (lsdir(`${BLK_BASE}/${devName}/${e}/holders`) || []))
				collectTopHolders(h, seen, out);
		}
	}

	return out;
}

function findBin(name) {
	for (let dir in [ '/sbin', '/usr/sbin', '/bin', '/usr/bin' ]) {
		let p = `${dir}/${name}`;
		if (stat(p))
			return p;
	}
	return null;
}

function deactivateVolumeDev(volDev) {
	if (!volDev || !match(volDev, /^(dm-\d+|md\d+)$/))
		return { ok: false, error: 'Invalid volume device' };

	if (!stat(`${BLK_BASE}/${volDev}`))
		return { ok: false, error: `Volume ${volDev} not found` };

	if (length(lsdir(`${BLK_BASE}/${volDev}/holders`) || []) > 0)
		return { ok: false, error: `Volume ${volDev} is still in use by an upper layer` };

	let dmName = trimRead(`${BLK_BASE}/${volDev}/dm/name`);
	let paths = [ `/dev/${volDev}` ];
	if (dmName)
		push(paths, `/dev/mapper/${dmName}`);
	if (index(volDev, 'md') == 0)
		push(paths, `/dev/md/${volDev}`);

	let mounts = readfile('/proc/mounts') || '';
	for (let line in split(mounts, '\n')) {
		let cols = split(line, ' ');
		if (length(cols) < 2)
			continue;
		for (let i, p in paths) {
			if (i > 0 ? cols[0] == p : match(cols[0], regexp(`^${p}(p[0-9]+)?$`)))
				return { ok: false, error: `Volume is mounted at ${cols[1]}; unmount it first` };
		}
	}

	system(['/bin/sync']);

	if (index(volDev, 'dm-') == 0) {
		let dmUuid = trimRead(`${BLK_BASE}/${volDev}/dm/uuid`) || '';
		let label = dmName || volDev;
		let lvmBin = findBin('lvm');
		let dmBin = findBin('dmsetup');

		if (index(dmUuid, 'LVM-') == 0 && dmName && lvmBin) {
			let rc = system([lvmBin, 'lvchange', '-an', `/dev/mapper/${dmName}`]);
			if (rc != 0)
				return { ok: false, error: `Failed to deactivate LVM volume ${label}` };
		}

		if (stat(`${BLK_BASE}/${volDev}`) && dmName && dmBin) {
			let rc = system([dmBin, 'remove', dmName]);
			if (rc != 0)
				return { ok: false, error: `Failed to deactivate volume ${label}` };
		}
	}
	else if (index(volDev, 'md') == 0) {
		let mdBin = findBin('mdadm');
		if (!mdBin)
			return { ok: false, error: 'mdadm not installed' };
		let rc = system([mdBin, '--stop', `/dev/${volDev}`]);
		if (rc != 0)
			return { ok: false, error: `Failed to stop RAID array ${volDev}` };
	}

	return { ok: true };
}

function checkDeviceUnmounted(devName) {
	let mounts = readfile('/proc/mounts');
	if (!mounts)
		return { ok: true };

	let prefix = `/dev/${devName}`;
	let suffix = match(devName, /[0-9]$/) ? '(p[0-9]+)?' : '[0-9]*';
	for (let line in split(mounts, '\n')) {
		let cols = split(line, ' ');
		if (length(cols) >= 2 && match(cols[0], regexp(`^${prefix}${suffix}$`)))
			return { ok: false, error: `${cols[0]} is mounted at ${cols[1]}; unmount it first` };
	}
	return { ok: true };
}

function ensureFstabTargets() {
	let cfg = readfile('/etc/config/fstab') || '';
	for (let line in split(cfg, '\n')) {
		let m = match(trim(line), /^option\s+target\s+['"]?(\/[^'"]+)['"]?$/);
		if (m && index(m[1], '/mnt/') == 0 && !match(m[1], /(^|\/)\.\.(\/|$)/))
			system(['/bin/mkdir', '-p', m[1]]);
	}
}

function listInactiveVolumes() {
	let out = [];
	let lvmBin = findBin('lvm');
	if (lvmBin) {
		let fd = popen(`${lvmBin} lvs -a --noheadings --units b --nosuffix -o vg_name,lv_name,lv_size,lv_attr,devices 2>/dev/null`);
		if (fd) {
			let raw = fd.read('all') || '';
			fd.close();
			let subDevs = {};
			let topLvs = [];

			for (let line in split(raw, '\n')) {
				let cols = split(trim(line), /\s+/);
				if (length(cols) < 4)
					continue;
				let vg = cols[0];
				let lv = cols[1];
				let sz = int(cols[2]);
				let attr = cols[3];
				let devCol = length(cols) >= 5 ? cols[4] : '';

				// Hidden sub-LVs (e.g. [v0_mimage_0]) map to physical /dev/* partitions
				let cleanLv = replace(lv, /^[\[\]]+|[\[\]]+$/g, '');
				subDevs[`${vg}/${cleanLv}`] = devCol;

				// Only list top-level visible LVs (first char not a space/bracketed sub-LV)
				if (index(lv, '[') == 0)
					continue;
				if (substr(attr, 4, 1) == 'a')
					continue;

				push(topLvs, { vg: vg, lv: lv, sz: sz, attr: attr, devCol: devCol });
			}

			for (let item in topLvs) {
				let slaves = [];
				let seenSlave = {};
				let missingDevices = (substr(item.attr, 8, 1) == 'p');

				let specs = [ item.devCol ];
				for (let d in split(item.devCol, ',')) {
					let subM = match(d, /^([^(]+)/);
					if (subM && subDevs[`${item.vg}/${subM[1]}`])
						push(specs, subDevs[`${item.vg}/${subM[1]}`]);
				}

				for (let sp in specs) {
					for (let devSpec in split(sp, ',')) {
						if (index(devSpec, '[unknown]') != -1) {
							missingDevices = true;
							continue;
						}
						let m = match(devSpec, /^\/dev\/([^(]+)/);
						if (m && !seenSlave[m[1]]) {
							seenSlave[m[1]] = true;
							push(slaves, m[1]);
							if (!stat(`${BLK_BASE}/${m[1]}`))
								missingDevices = true;
						}
					}
				}

				push(out, {
					id: `${item.vg}/${item.lv}`,
					name: `${item.vg}-${item.lv}`,
					type: 'LVM',
					size: item.sz,
					slaves: slaves,
					missingDevices: missingDevices
				});
			}
		}
	}
	return out;
}

const methods = {
	mountAll: {
		call: function() {
			ensureFstabTargets();
			let rc = system(['/sbin/block', 'mount']);
			return { success: rc == 0, code: rc };
		}
	},

	activateVolumes: {
		args: { volume: 'vg1/v0' },
		call: function(req) {
			let vol = req.args?.volume;
			let mdBin = findBin('mdadm');
			let lvmBin = findBin('lvm');

			if (vol && match(vol, /^[a-zA-Z0-9_.+][a-zA-Z0-9_.+-]*\/[a-zA-Z0-9_.+][a-zA-Z0-9_.+-]*$/) && lvmBin) {
				let rc = system([lvmBin, 'lvchange', '-ay', vol]);
				if (rc != 0)
					return { error: `Failed to activate LVM volume ${vol}` };
			}
			else {
				if (mdBin)
					system([mdBin, '--assemble', '--scan']);
				if (lvmBin) {
					system([lvmBin, 'vgscan', '--mknodes']);
					system([lvmBin, 'vgchange', '-ay']);
				}
			}
			ensureFstabTargets();
			system(['/sbin/block', 'mount']);
			return { success: true };
		}
	},

	deactivateVolume: {
		args: { device: 'dm-1' },
		call: function(req) {
			let res = deactivateVolumeDev(req.args?.device);
			return res.ok ? { success: true } : { error: res.error };
		}
	},

	listBays: {
		call: function() {
			let devs = lsdir(BLK_BASE) || [];
			let bays = [];
			let seenBayIds = {};

			for (let dev in devs) {
				if (!match(dev, /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/))
					continue;

				let sysPath = realpath(`${BLK_BASE}/${dev}`) || '';
				let bayId = deriveBayId(dev, sysPath);
				seenBayIds[bayId] = true;

				let info = resolveBay(bayId);
				let canDetach = !!stat(`${BLK_BASE}/${dev}/device/delete`);

				let parts = [];
				for (let e in (lsdir(`${BLK_BASE}/${dev}`) || [])) {
					if (index(e, dev) == 0 && match(e, /\d+$/))
						push(parts, e);
				}

				push(bays, {
					bayId: bayId,
					label: info.label,
					device: dev,
					partitions: parts,
					powered: info.regulator ? (info.regulator.state == 'enabled') : false,
					canPowerOff: canDetach || !!info.regulator,
					canPowerOn: !!(info.regulator || info.scsiHost),
					holders: getDeviceHolders(dev)
				});
			}

			let ataPorts = lsdir(ATA_BASE) || [];
			for (let ata in ataPorts) {
				if (!match(ata, /^ata\d+$/) || seenBayIds[ata])
					continue;

				let info = resolveBay(ata);
				if (info.regulator || info.scsiHost) {
					push(bays, {
						bayId: ata,
						label: info.label,
						device: null,
						partitions: [],
						powered: info.regulator ? (info.regulator.state == 'enabled') : false,
						canPowerOff: !!info.regulator,
						canPowerOn: !!(info.regulator || info.scsiHost),
						holders: []
					});
				}
			}

			return { bays: bays, inactiveVolumes: listInactiveVolumes() };
		}
	},

	powerOff: {
		args: { bayId: 'ata1' },
		call: function(req) {
			let bayId = req.args?.bayId;
			if (!bayId || !match(bayId, /^(ata\d+|usb:[\d.-]+|blk:[a-z0-9]+)$/))
				return { error: 'Invalid bay identifier' };

			let info = resolveBay(bayId);
			let dev = info.device;

			if (dev) {
				if (length(getDeviceHolders(dev)) > 0)
					return { error: `/dev/${dev} is in use by an active volume` };

				let umnt = checkDeviceUnmounted(dev);
				if (!umnt.ok)
					return { error: umnt.error };

				system(['/bin/sync']);

				let devDir = `${BLK_BASE}/${dev}/device`;
				let scsiDisks = lsdir(`${devDir}/scsi_disk`) || [];
				if (length(scsiDisks) > 0)
					writefile(`${devDir}/scsi_disk/${scsiDisks[0]}/manage_start_stop`, '1\n');

				let delPath = `${devDir}/delete`;
				if (stat(delPath) && writefile(delPath, '1\n') == null)
					return { error: `Failed to detach /dev/${dev}` };

				for (let i = 0; i < 12 && stat(`${BLK_BASE}/${dev}`); i++)
					system(['/bin/sleep', '0.5']);
				system(['/bin/sleep', '1']);
			}

			if (info.regulator && info.regulator.state == 'enabled') {
				if (writefile(info.regulator.statePath, 'disabled\n') == null)
					return { error: `Failed to cut power to ${info.label}` };
			}

			return { success: true };
		}
	},

	powerOn: {
		args: { bayId: 'ata1' },
		call: function(req) {
			let bayId = req.args?.bayId;
			if (!bayId || !match(bayId, /^(ata\d+|usb:[\d.-]+|blk:[a-z0-9]+)$/))
				return { error: 'Invalid bay identifier' };

			let info = resolveBay(bayId);

			if (info.regulator && info.regulator.state != 'enabled') {
				if (writefile(info.regulator.statePath, 'enabled\n') == null)
					return { error: `Failed to restore power to ${info.label}` };
				system(['/bin/sleep', '4']);
			}

			if (info.scsiHost)
				writefile(`/sys/class/scsi_host/${info.scsiHost}/scan`, '- - -\n');

			// Wait up to 15s for disk and partition nodes to register
			let dev = null;
			for (let i = 0; i < 30; i++) {
				dev = resolveBay(bayId).device;
				if (dev) {
					let hasPart = false;
					for (let e in (lsdir(`${BLK_BASE}/${dev}`) || [])) {
						if (index(e, dev) == 0 && match(e, /\d+$/)) {
							hasPart = true;
							break;
						}
					}
					if (hasPart || i >= 4)
						break;
				}
				system(['/bin/sleep', '0.5']);
			}

			// Assemble/activate complete volumes and mount enabled filesystems
			let lvmBin = findBin('lvm');
			let mdBin = findBin('mdadm');
			if (mdBin)
				system([mdBin, '--assemble', '--scan']);
			if (lvmBin) {
				system([lvmBin, 'vgscan', '--mknodes']);
				for (let v in listInactiveVolumes()) {
					if (!v.missingDevices)
						system([lvmBin, 'lvchange', '-ay', v.id]);
				}
			}
			ensureFstabTargets();
			system(['/sbin/block', 'mount']);

			return { success: true, device: dev };
		}
	},

	removeMntDir: {
		args: { name: 'string' },
		call: function(req) {
			let name = req.args?.name;
			if (!name || name == '.' || name == '..' || index(name, '/') >= 0)
				return { error: 'Invalid directory name' };

			let target = `/mnt/${name}`;
			if (!rmdir(target))
				return { error: error() || 'Failed to remove directory' };

			return { success: true };
		}
	}
};

return { 'luci.storage': methods };
