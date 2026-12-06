'use strict';

import { glob, readfile, realpath, stat } from 'fs';
import * as uloop from 'uloop';

// Mark labels for LuCI's i18n scanner; translation happens in the browser.
function _(message) { return message; }

// The single registry for component IDs, display labels and recognition.
// Each rule is [pattern, optional CPU priority]. Lower priorities win, without
// considering the current temperature or whether the latest read succeeded.
const COMPONENTS = {
	cpu: {
		label: _('CPU'),
		names: [
			[/^cpu[0-9]*-thermal$/, 3], [/^cpu-die-thermal$/, 4], [/^cpu-top-thermal$/, 5],
			[/^(cpuss[0-9]+|cluster)-thermal$/, 6], [/^(bigcore[0-9]+|littlecore)-thermal$/, 7],
			[/^[0-9a-f]{8}\.thermal$/, 5]
		],
		drivers: [[/^(coretemp|k10temp|k8temp)$/, 2]],
		channels: [[/^(package\s+id\s+[0-9]+|tdie)$/, 0], [/^tctl$/, 1]]
	},
	soc: { label: _('SoC'), names: [[/^(soc|package)-thermal$/]] },
	wifi: {
		label: _('Wi-Fi'),
		names: [[/^(wcss(-phy[ab][0-9]*)?|wifi[0-9]*)-thermal$/], [/^iwlwifi-[0-9]+$/]],
		drivers: [[/^ath(10|11)k-hwmon$/]], devices: [[/\/ieee80211\//]]
	},
	nss: { label: _('NSS'), names: [[/^nss([0-9]+|-top)?-thermal$/]] },
	modem: { label: _('Modem'), names: [[/^modem[0-9]*(-thermal)?$/]] },
	lpass: { label: _('LPASS'), names: [[/^lpass-thermal$/]] },
	ddr: { label: _('DDR'), names: [[/^ddr(ss(-top)?)?-thermal$/]] },
	ethernet: {
		label: _('Ethernet'),
		names: [[/^(gephy|ethphy|aqr-lan|aqr-wan|mxl)-thermal$/]],
		devices: [[/\/mdio_bus\//]]
	},
	storage: { label: _('Storage'), names: [[/^hdd-thermal$/]], drivers: [[/^(nvme|drivetemp)$/]] },
	gpu: { label: _('GPU'), names: [[/^gpu-thermal$/]] },
	npu: { label: _('NPU'), names: [[/^npu-thermal$/]] },
	ve: { label: _('VE'), names: [[/^ve-thermal$/]] },
	gbe: { label: _('GbE'), names: [[/^gbe-thermal$/]] },
	// A bare PHY name does not distinguish Ethernet from other PHY types.
	phy: { label: _('PHY'), names: [[/^(cp[0-9]+-)?phy[0-9]+-thermal$/]] },
	chassis: { label: _('Chassis'), names: [[/^chassis[0-9]*(-thermal)?$/]] },
	system: { label: _('System'), names: [[/^sys-thermal$/]] },
	switch: { label: _('Switch'), names: [[/^switch-thermal$/]] },
	// Preserve these identifiers rather than guessing CPU, radio or port roles.
	ubi: { label: _('UBI'), names: [[/^ubi-[0-9]+-thermal$/]] },
	ubi32: { label: _('UBI32'), names: [[/^ubi32-thermal$/]] },
	rfa: { label: _('RFA'), names: [[/^rfa-[0-9]+-thermal$/]] },
	topglue: { label: _('Top Glue'), names: [[/^top-glue-thermal$/]] },
	misc: { label: _('Misc'), names: [[/^misc-thermal$/]] },
	center: { label: _('Center'), names: [[/^center-thermal$/]] },
	serdes: { label: _('SerDes'), names: [[/^serdes-thermal$/]] },
	fman: { label: _('FMan'), names: [[/^fman-thermal$/]] },
	sec: { label: _('SEC'), names: [[/^sec-thermal$/]] },
	other: { label: _('Sensor') }
};

export const labels = {};
for (let id, component in COMPONENTS)
	labels[id] = component.label;

function normalized(name) {
	return replace(lc(trim(name ?? '')), /_/g, '-');
}

function matchRules(value, rules, category) {
	for (let rule in rules ?? [])
		if (match(value, rule[0]))
			return { category, priority: rule[1] };
	return null;
}

function lookup(value, field) {
	for (let id, component in COMPONENTS) {
		const found = matchRules(value, component[field], id);
		if (found)
			return found;
	}
	return null;
}

function classify(name, device, label) {
	name = normalized(name);
	label = normalized(label);
	const named = lookup(label, 'names') ?? lookup(name, 'names');
	if (named)
		return named;
	const attached = lookup(device ?? '', 'devices');
	if (attached)
		return attached;
	const driver = lookup(name, 'drivers');
	if (driver)
		return matchRules(label, COMPONENTS[driver.category].channels, driver.category) ?? driver;
	return { category: 'other', priority: null };
};

const LIMIT = 64;

function text(path) {
	const value = readfile(path, 256);
	return value == null ? null : trim(value);
}

function resolveBlockDevice(root, device) {
	if (!device)
		return null;

	const candidates = [];

	// Prefer immediate <device>/block/<dev> entries (SCSI/SATA, SAS, virtio).
	for (let path in sort(glob(`${device}/block/*`) ?? [])) {
		const dev = match(path, /\/([^\/]+)$/)?.[1];
		if (dev)
			push(candidates, dev);
	}

	// Fall back only to direct NVMe namespace or MMC card children on the device.
	if (!length(candidates)) {
		for (let path in sort([
			...(glob(`${device}/nvme[0-9]*n[0-9]*`) ?? []),
			...(glob(`${device}/mmcblk[0-9]*`) ?? [])
		])) {
			const dev = match(path, /\/((?:nvme[0-9]+n[0-9]+|mmcblk[0-9]+))$/)?.[1];
			if (dev)
				push(candidates, dev);
		}
	}

	const verified = [];
	for (let dev in candidates) {
		const blockClass = `${root}/class/block/${dev}`;
		if (!stat(blockClass) || stat(`${blockClass}/partition`))
			continue;

		const target = realpath(blockClass);
		if (target && (target == device || substr(target, 0, length(device) + 1) == `${device}/`))
			push(verified, dev);
	}

	// Avoid linking when multiple namespaces/disks share a single hwmon device.
	return length(verified) == 1 ? verified[0] : null;
}

// Discovery is separate from sampling. No caller-provided paths enter the RPC.
export function discover(root) {
	const sensors = [], covered = {};
	let available = false;
	for (let base in [ `${root}/class/hwmon`, `${root}/class/thermal` ])
		available ||= stat(base)?.type == 'directory';
	if (!available)
		return null;

	for (let dir in sort(glob(`${root}/class/hwmon/hwmon*`) ?? [])) {
		const name = text(`${dir}/name`) || 'hwmon';
		const device = realpath(`${dir}/device`) || realpath(dir) || dir;
		const added = [];
		let block, blockChecked = false;
		for (let path in sort(glob(`${dir}/temp*_input`) ?? [])) {
			const channel = match(path, /\/(temp[0-9]+)_input$/)?.[1];
			if (!channel || length(sensors) >= LIMIT)
				continue;
			// A faulted channel, such as an unconnected diode input, reads a placeholder.
			const fault = `${dir}/${channel}_fault`;
			if (text(fault) == '1')
				continue;
			const label = text(`${dir}/${channel}_label`);
			const cls = classify(name, device, label);
			if (cls.category == 'storage' && !blockChecked) {
				blockChecked = true;
				block = resolveBlockDevice(root, device);
			}
			const dev = (cls.category == 'storage') ? block : null;
			const entry = {
				id: `${device}/${channel}`, path, fault: stat(fault) ? fault : null,
				...cls, ...(dev ? { dev, disk: true } : {}),
				label: label ? `${name} / ${label}` : `${name} / ${channel}`
			};
			push(sensors, entry);
			push(added, entry);
		}
		if (length(added)) {
			covered[device] = [ ...(covered[device] ?? []), ...added ];
			const phandle = readfile(`${dir}/device/of_node/phandle`, 4);
			if (length(phandle) == 4) {
				const key = `phandle:${hexenc(phandle)}`;
				covered[key] = [ ...(covered[key] ?? []), ...added ];
			}
		}
	}

	for (let dir in sort(glob(`${root}/class/thermal/thermal_zone*`) ?? [])) {
		const device = realpath(dir) || dir;
		const name = text(`${dir}/type`) || 'thermal';
		const sensor = !match(name, /\//) && name != '.' && name != '..'
			? readfile(`${root}/firmware/devicetree/base/thermal-zones/${name}/thermal-sensors`, 8)
			: null;
		let hits = covered[device];
		if (!hits && length(sensor) >= 4) {
			hits = covered[`phandle:${hexenc(substr(sensor, 0, 4))}`];
			if (hits && length(sensor) == 8) {
				const idx = int(hexenc(substr(sensor, 4, 4)), 16);
				const target = `temp${idx + 1}`;
				hits = filter(hits, e => match(e.id, /\/(temp[0-9]+)$/)?.[1] == target);
			}
		}
		if (hits) {
			const zoneClass = classify(name, device);
			for (let entry in hits) {
				entry.zone ??= name;
				if (zoneClass.category != 'other' && entry.category == 'other') {
					entry.category = zoneClass.category;
					entry.priority = zoneClass.priority;
				}
			}
			continue;
		}
		if (length(sensors) >= LIMIT || !stat(`${dir}/temp`))
			continue;
		push(sensors, {
			id: `${device}/temp`, path: `${dir}/temp`, zone: name,
			label: name, ...classify(name, device)
		});
	}
	return sensors;
};

export function sample(sources) {
	const sensors = [];
	let valid = 0;
	for (let source in sources) {
		const raw = source.fault && text(source.fault) == '1' ? null : text(source.path);
		const value = raw != null && match(raw, /^-?[0-9]+$/) ? +raw / 1000.0 : null;
		if (value != null)
			valid++;
		push(sensors, {
			id: source.id,
			category: source.category,
			priority: source.priority,
			...(source.dev ? { dev: source.dev, disk: !!source.disk } : {}),
			label: source.label,
			zone: source.zone ?? null,
			celsius: value
		});
	}
	return {
		status: !length(sources) ? 'unsupported' : valid == length(sources) ? 'ok' : valid ? 'partial' : 'error',
		sensors
	};
};

// Start sampling when the dashboard RPC service registers its methods.
export function collector(discoverFn, sampleFn, labelsMap, valueKey) {
	const STEP = 10000, SLOTS = 30, DISCOVERY = 60000, TIMEOUT = 1000;
	const instance = trim(readfile('/proc/sys/kernel/random/uuid'));
	let sources, discovered = 0, cached, sampled = 0, retry = 0, failures = 0;
	let worker, deadline, timer, generation = 0;
	let ring = [], columns = [], seq = 0, schema = 0;

	function now() {
		const t = clock(true);
		return t[0] * 1000 + int(t[1] / 1000000);
	}

	function prune(t) {
		while (length(ring) && (length(ring) > SLOTS || ring[0][1] < t - STEP * SLOTS))
			shift(ring);
	}

	// Store only timestamps and numeric columns, never repeated sensor names or
	// paths. Keep surviving channels' history when discovery reorders the sources.
	function record(t) {
		const next = map(cached.sensors, sensor => sensor.id);
		let changed = length(next) != length(columns);
		for (let i = 0; !changed && i < length(next); i++)
			changed = next[i] != columns[i];
		if (changed) {
			const previous = {};
			for (let i = 0; i < length(columns); i++)
				previous[columns[i]] = i;
			const indices = map(next, id => previous[id]);
			for (let entry in ring)
				entry[2] = map(indices, i => i == null ? null : entry[2][i]);
			columns = next;
			schema++;
		}

		if (length(columns))
			push(ring, [ ++seq, t, map(cached.sensors, sensor => sensor[valueKey]) ]);
		else
			ring = [];
		prune(t);
	}

	function schedule() {
		timer.set(max(cached?.status == 'unsupported' ? DISCOVERY : STEP, retry - now()));
	}

	function failed() {
		failures = min(failures + 1, 5);
		retry = now() + min(300000, 30000 * (2 ** (failures - 1)));
		cached = {
			status: 'error',
			sensors: map(sources ?? [], s => ({
				id: s.id,
				category: s.category,
				priority: s.priority,
				label: s.label,
				zone: s.zone ?? null,
				...(s.trips != null ? { trips: s.trips } : {}),
				...(valueKey == 'rpm' ? { pwm: null } : {}),
				[valueKey]: null
			}))
		};
		sampled = 0;
		discovered = 0;
		record(now());
		schedule();
	}

	// One bounded asynchronous read every ten seconds, independent of page visits.
	// Slow drivers cannot block rpcd or create overlapping collection workers.
	function collect() {
		const t = now();
		if (worker && worker.finished())
			worker = null;
		if (worker || t < retry) {
			prune(t);
			schedule();
			return;
		}

		const token = ++generation;
		const refresh = sources == null || !discovered || t - discovered >= DISCOVERY;
		try {
			// Older ucode only closes the task's output pipe when an input
			// callback exists. Keep that cleanup path active even though this
			// worker never requests input (ucode b885dd0f, uc_uloop_task_clear).
			worker = uloop.task(() => {
				const list = refresh ? discoverFn('/sys') : sources;
				return list == null ? null : { sources: list, result: sampleFn(list) };
			}, data => {
				if (token != generation)
					return;
				deadline.cancel();
				if (data == null) {
					failed();
					return;
				}
				sources = data.sources;
				cached = data.result;
				sampled = now();
				if (refresh)
					discovered = sampled;
				// Keep healthy channels current when just one sensor is unavailable.
				if (cached.status == 'error') {
					failures = min(failures + 1, 5);
					retry = sampled + min(300000, 30000 * (2 ** (failures - 1)));
					discovered = 0;
				}
				else {
					failures = 0;
					retry = 0;
				}
				record(sampled);
				schedule();
			}, () => null);
			if (!worker) {
				failed();
				return;
			}
			deadline = uloop.timer(TIMEOUT, () => {
				generation++;
				worker.kill();
				failed();
			});
		}
		catch (e) { failed(); }
	}

	timer = uloop.timer(0, collect);

	return {
		read: {
			args: { since: 0, id: 'id' },
			call: function(request) {
				const t = now(), id = instance + '.' + schema;
				const since = request.args?.id == id ? +(request.args?.since ?? 0) : 0;
				prune(t);
				return {
					components: labelsMap,
					status: cached?.status ?? 'error', sensors: cached?.sensors ?? [],
					id, age_ms: sampled ? t - sampled : null,
					now: t, step: STEP, slots: SLOTS,
					samples: filter(ring, entry => entry[0] > since)
				};
			}
		}
	};
}

export function start() {
	return collector(discover, sample, labels, 'celsius');
}
