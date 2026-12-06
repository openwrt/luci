'use strict';
'require baseclass';
'require dom';
'require form';
'require fs';
'require rpc';
'require uci';
'require ui';

const callBlockDevices = rpc.declare({ object: 'luci', method: 'getBlockDevices', expect: { '': {} } });
const callMountPoints = rpc.declare({ object: 'luci', method: 'getMountPoints', expect: { result: [] } });
const callBlockDetect = rpc.declare({ object: 'luci', method: 'setBlockDetect', expect: { result: false } });
const callListBays = rpc.declare({ object: 'luci.storage', method: 'listBays', expect: { '': {} } });
const callMountAll = rpc.declare({ object: 'luci.storage', method: 'mountAll', expect: { '': {} } });
const callActivateVolumes = rpc.declare({ object: 'luci.storage', method: 'activateVolumes', params: [ 'volume' ], expect: { '': {} } });
const callDeactivateVolume = rpc.declare({ object: 'luci.storage', method: 'deactivateVolume', params: [ 'device' ], expect: { '': {} } });
const callPowerOff = rpc.declare({ object: 'luci.storage', method: 'powerOff', params: [ 'bayId' ], expect: { '': {} } });
const callPowerOn = rpc.declare({ object: 'luci.storage', method: 'powerOn', params: [ 'bayId' ], expect: { '': {} } });
const callRemoveMntDir = rpc.declare({ object: 'luci.storage', method: 'removeMntDir', params: [ 'name' ], expect: { '': {} } });

const HIGHLIGHT_BG = (typeof CSS !== 'undefined' && CSS.supports &&
	CSS.supports('color', 'color-mix(in srgb, red 15%, transparent)'))
	? 'color-mix(in srgb, var(--primary-color-high, #0069d6) 15%, transparent)'
	: 'rgba(0, 105, 214, 0.15)';

function highlightElements(rows) {
	const list = Array.isArray(rows) ? rows : (rows ? [ rows ] : []);
	if (!list.length)
		return;

	list[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
	list.forEach(row => {
		const cells = row.querySelectorAll('td');
		cells.forEach(td => {
			td.style.transition = 'background-color 0.3s ease';
			td.style.setProperty('background-color', HIGHLIGHT_BG, 'important');
		});
		window.setTimeout(() => {
			cells.forEach(td => { td.style.removeProperty('background-color'); });
		}, 1800);
	});
}

function parseFilesystems(procfs, etcfs) {
	const filesystems = {};
	for (let p of (procfs || []))
		if (p.match(/\S/) && !p.match(/^nodev\t/))
			filesystems[p.trim()] = true;
	for (let e of (etcfs || []))
		if (e.match(/\S/))
			filesystems[e.trim()] = true;
	return Object.keys(filesystems).sort();
}

function rankDevices(devices) {
	return Object.keys(devices).sort(function(a, b) {
		const da = devices[a], db = devices[b];
		if (Boolean(da.mount) !== Boolean(db.mount))
			return da.mount ? -1 : 1;
		const va = /^\/dev\/(dm-|md)/.test(da.dev || '');
		const vb = /^\/dev\/(dm-|md)/.test(db.dev || '');
		if (va !== vb)
			return va ? -1 : 1;
		return a.localeCompare(b);
	});
}

function uniqueDevicesBy(devices, key, skipMtd) {
	const seen = new Set();
	const res = [];
	for (let d of rankDevices(devices)) {
		const dev = devices[d];
		if (skipMtd && String(dev.dev || '').match(/^\/dev\/(mtdblock|ubi|ubiblock)\d/))
			continue;
		const val = dev[key];
		const id = (key == 'uuid') ? String(val || '').toLowerCase() : val;
		if (!val || seen.has(id))
			continue;
		seen.add(id);
		res.push(dev);
	}
	return res;
}

function deviceTextvalue(devices, section_id) {
	const ranked = rankDevices(devices);
	let v = (uci.get('fstab', section_id, 'uuid') || '').toLowerCase();
	let e = ranked.filter(function(dev) { return (devices[dev].uuid || '-').toLowerCase() == v; })[0];
	if (v) {
		this.section.devices[section_id] = e ? devices[e] : null;
		return E('span', e && devices[e].size
			? 'UUID: %h (%s, %1024.2mB)'.format(v, devices[e].dev, devices[e].size)
			: e ? 'UUID: %h (%s)'.format(v, devices[e].dev) : 'UUID: %h (<em>%s</em>)'.format(v, _('not present')));
	}
	v = uci.get('fstab', section_id, 'label');
	e = ranked.filter(function(dev) { return devices[dev].label == v; })[0];
	if (v) {
		this.section.devices[section_id] = this.section.devices[section_id] || (e ? devices[e] : null);
		return E('span', e && devices[e].size
			? 'Label: %h (%s, %1024.2mB)'.format(v, devices[e].dev, devices[e].size)
			: e ? 'Label: %h (%s)'.format(v, devices[e].dev) : 'Label: %h (<em>%s</em>)'.format(v, _('not present')));
	}
	v = uci.get('fstab', section_id, 'device');
	e = ranked.filter(function(dev) { return devices[dev].dev == v; })[0];
	if (v) {
		this.section.devices[section_id] = this.section.devices[section_id] || (e ? devices[e] : null);
		return E('span', e && devices[e].size
			? '%h (%1024.2mB)'.format(v, devices[e].size)
			: e ? '%h'.format(v) : '%h (<em>%s</em>)'.format(v, _('not present')));
	}
}

function addDeviceOptions(s, devices, tab, opts) {
	const skipMtd = Boolean(opts && opts.skipMtd);
	const excludeTypes = (opts && opts.excludeTypes) || null;
	const addOpt = tab
		? (cls, name, title, descr) => s.taboption(tab, cls, name, title, descr)
		: (cls, name, title, descr) => s.option(cls, name, title, descr);

	let o = addOpt(form.Value, 'uuid', _('UUID'),
		_('If specified, mount the device by its UUID instead of a fixed device node'));
	o.modalonly = true;
	o.value('', _('-- match by uuid --'));

	for (let dev of uniqueDevicesBy(devices, 'uuid', skipMtd)) {
		if (excludeTypes && excludeTypes.has(dev.type))
			continue;
		o.value(dev.uuid, dev.size ? '%s (%s, %1024.2mB)'.format(dev.uuid, dev.dev, dev.size) : '%s (%s)'.format(dev.uuid, dev.dev));
	}

	o = addOpt(form.Value, 'label', _('Label'),
		_('If specified, mount the device by the partition label instead of a fixed device node'));
	o.modalonly = true;
	o.depends('uuid', '');
	o.value('', _('-- match by label --'));

	for (let dev of uniqueDevicesBy(devices, 'label', skipMtd)) {
		if (excludeTypes && excludeTypes.has(dev.type))
			continue;
		o.value(dev.label, dev.size ? '%s (%s, %1024.2mB)'.format(dev.label, dev.dev, dev.size) : '%s (%s)'.format(dev.label, dev.dev));
	}

	o = addOpt(form.Value, 'device', _('Device'),
		_('The device file of the memory or partition (<abbr title="for example">e.g.</abbr> <code>/dev/sda1</code>)'));
	o.modalonly = true;
	o.depends({ uuid: '', label: '' });

	for (let d of Object.keys(devices).sort()) {
		const dev = devices[d];
		if (skipMtd && String(dev.dev || '').match(/^\/(dev\/)?(mtdblock|ubi|ubiblock)\d/))
			continue;
		if (excludeTypes && excludeTypes.has(dev.type))
			continue;
		o.value(dev.dev, dev.size ? '%s (%1024.2mB)'.format(dev.dev, dev.size) : dev.dev);
	}
}

function normalizePath(p) {
	if (!p || typeof p !== 'string')
		return '';
	return (p.length > 1) ? p.replace(/\/+$/, '') : p;
}

function findStaleEntries(mntEntries, mountList) {
	const mounts = Array.isArray(mountList) ? mountList : [];
	const entries = Array.isArray(mntEntries) ? mntEntries : [];

	const activeTargets = new Set(
		mounts.map(m => normalizePath(m.mount)).filter(Boolean)
	);
	const fstabTargets = new Set(
		uci.sections('fstab', 'mount')
			.map(sec => normalizePath(sec.target))
			.filter(Boolean)
	);
	const existingMntDirs = new Set(
		entries
			.filter(e => e.type === 'directory' && e.name && !e.name.startsWith('.'))
			.map(e => '/mnt/' + e.name)
	);

	const allTargets = [ ...activeTargets, ...fstabTargets ];
	const orphanDirs = [];
	if (!activeTargets.has('/mnt')) {
		for (let fullPath of existingMntDirs) {
			const isUsed = allTargets.some(target =>
				target === fullPath || target.startsWith(fullPath + '/')
			);
			if (!isUsed)
				orphanDirs.push(fullPath);
		}
		orphanDirs.sort();
	}

	const staleShares = [];
	for (let [ pkg, secType ] of [ [ 'samba4', 'sambashare' ], [ 'ksmbd', 'share' ] ]) {
		for (let sec of uci.sections(pkg, secType)) {
			const sharePath = normalizePath(sec.path);
			if (!sharePath || (!sharePath.startsWith('/mnt/') && sharePath !== '/mnt'))
				continue;

			const isMounted = Array.from(activeTargets).some(target =>
				sharePath === target || sharePath.startsWith(target + '/')
			);
			const dirExists = sharePath === '/mnt' || Array.from(existingMntDirs).some(dir =>
				sharePath === dir || sharePath.startsWith(dir + '/')
			);

			if (!isMounted) {
				staleShares.push({
					pkg: pkg,
					name: sec.name || sec['.name'],
					path: sharePath,
					missing: !dirExists
				});
			}
		}
	}

	return { orphanDirs, staleShares };
}

function renderStaleBanner(view, container, mntEntries, mountList, readonly) {
	const { orphanDirs, staleShares } = findStaleEntries(mntEntries, mountList);
	dom.content(container, null);

	if (!orphanDirs.length && !staleShares.length) {
		container.style.display = 'none';
		return;
	}

	container.style.display = '';
	const items = [];

	for (let dir of orphanDirs) {
		items.push(E('li', { 'style': 'margin: 0.35em 0;' }, [
			E('code', {}, [ dir ]),
			' — ',
			_('Unmounted directory not configured in Mount Points.'),
			' ',
			E('button', {
				'class': 'btn cbi-button-remove',
				'style': 'margin-left: 0.5em;',
				'disabled': readonly || null,
				'click': ui.createHandlerFn(view, function() {
					const dirName = dir.replace(/^\/mnt\//, '');
					return callRemoveMntDir(dirName)
						.then(function(res) {
							if (res.error)
								throw new Error(res.error);
							ui.addTimeLimitedNotification(null, E('p', [ _('Removed empty directory %s').format(dir) ]), 5000, 'info');
							return Promise.all([
								L.resolveDefault(fs.list('/mnt'), []),
								L.resolveDefault(callMountPoints(), [])
							]);
						})
						.then(function([updatedEntries, updatedMounts]) {
							renderStaleBanner(view, container, updatedEntries, updatedMounts, readonly);
						})
						.catch(function(err) {
							ui.addNotification(null, E('p', [ _('Could not remove %s (directory may not be empty): %s').format(dir, err.message) ]));
						});
				})
			}, _('Remove empty directory'))
		]));
	}

	for (let sh of staleShares) {
		items.push(E('li', { 'style': 'margin: 0.35em 0;' }, [
			_('Network Share'),
			' ',
			E('strong', {}, [ sh.name ]),
			' (',
			E('code', {}, [ sh.path ]),
			') — ',
			sh.missing
				? _('Target directory does not exist.')
				: _('Target mount point is not mounted; writes would go to internal root flash!')
		]));
	}

	dom.content(container, [
		E('h4', {}, _('Stale Mount Points & Shares Detected')),
		E('ul', {}, items)
	]);
}

return baseclass.extend({
	renderStaleBanner: renderStaleBanner,
	addDeviceOptions: addDeviceOptions,
	callBlockDevices: callBlockDevices,
	callMountPoints: callMountPoints,
	callBlockDetect: callBlockDetect,
	callListBays: callListBays,
	callMountAll: callMountAll,
	callActivateVolumes: callActivateVolumes,
	callDeactivateVolume: callDeactivateVolume,
	callPowerOff: callPowerOff,
	callPowerOn: callPowerOn,
	highlightElements: highlightElements,
	parseFilesystems: parseFilesystems,
	rankDevices: rankDevices,
	uniqueDevicesBy: uniqueDevicesBy,
	deviceTextvalue: deviceTextvalue
});
