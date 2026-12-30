'use strict';
'require view';
'require fs';
'require ui';
'require dom';
'require uci';
'require rpc';
'require form';
'require tools.widgets as widgets';

const callBlockDevices = rpc.declare({
	object: 'luci',
	method: 'getBlockDevices',
	expect: { '': {} }
});

const callMountPoints = rpc.declare({
	object: 'luci',
	method: 'getMountPoints',
	expect: { result: [] }
});

const callBlockDetect = rpc.declare({
	object: 'luci',
	method: 'setBlockDetect',
	expect: { result: false }
});

function rank_devices(devices) {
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

function unique_devices_by(devices, key, skip_mtd) {
	const seen = new Set();
	const res = [];

	for (let d of rank_devices(devices)) {
		const dev = devices[d];
		if (skip_mtd && String(dev.dev || '').match(/^\/dev\/(mtdblock|ubi|ubiblock)\d/))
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

function device_textvalue(devices, section_id) {
	const ranked = rank_devices(devices);
	let v = (uci.get('fstab', section_id, 'uuid') || '').toLowerCase();
	let e = ranked.filter(function(dev) { return (devices[dev].uuid || '-').toLowerCase() == v })[0];

	if (v) {
		this.section.devices[section_id] = e ? devices[e] : null;

		if (e && devices[e].size)
			return E('span', 'UUID: %h (%s, %1024.2mB)'.format(v, devices[e].dev, devices[e].size));
		else if (e)
			return E('span', 'UUID: %h (%s)'.format(v, devices[e].dev));
		else
			return E('span', 'UUID: %h (<em>%s</em>)'.format(v, _('not present')));
	}

	v = uci.get('fstab', section_id, 'label');
	e = ranked.filter(function(dev) { return devices[dev].label == v })[0];

	if (v) {
		this.section.devices[section_id] = this.section.devices[section_id] || (e ? devices[e] : null);

		if (e && devices[e].size)
			return E('span', 'Label: %h (%s, %1024.2mB)'.format(v, devices[e].dev, devices[e].size));
		else if (e)
			return E('span', 'Label: %h (%s)'.format(v, devices[e].dev));
		else
			return E('span', 'Label: %h (<em>%s</em>)'.format(v, _('not present')));
	}

	v = uci.get('fstab', section_id, 'device');
	e = ranked.filter(function(dev) { return devices[dev].dev == v })[0];

	if (v) {
		this.section.devices[section_id] = this.section.devices[section_id] || (e ? devices[e] : null);

		if (e && devices[e].size)
			return E('span', '%h (%1024.2mB)'.format(v, devices[e].size));
		else if (e)
			return E('span', '%h'.format(v));
		else
			return E('span', '%h (<em>%s</em>)'.format(v, _('not present')));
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
			.map(s => normalizePath(s.target))
			.filter(Boolean)
	);
	const existingMntDirs = new Set(
		entries
			.filter(e => e.type === 'directory' && e.name && !e.name.startsWith('.'))
			.map(e => '/mnt/' + e.name)
	);

	const orphanDirs = [];
	for (let fullPath of existingMntDirs) {
		if (!activeTargets.has(fullPath) && !fstabTargets.has(fullPath))
			orphanDirs.push(fullPath);
	}
	orphanDirs.sort();

	const staleShares = [];
	for (let [ pkg, secType ] of [ [ 'samba4', 'sambashare' ], [ 'ksmbd', 'share' ] ]) {
		for (let s of uci.sections(pkg, secType)) {
			const sharePath = normalizePath(s.path);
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
					name: s.name || s['.name'],
					path: sharePath,
					missing: !dirExists
				});
			}
		}
	}

	return { orphanDirs, staleShares };
}

function renderStaleBanner(view, container, mntEntries, mountList) {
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
				'click': ui.createHandlerFn(view, function() {
					return fs.exec('/bin/rmdir', [dir])
						.then(function(res) {
							if (res.code !== 0)
								throw new Error((res.stderr || '').trim() || _('exit code %d').format(res.code));
							ui.addTimeLimitedNotification(null, E('p', [ _('Removed empty directory %s').format(dir) ]), 5000, 'info');
							return Promise.all([
								L.resolveDefault(fs.list('/mnt'), []),
								L.resolveDefault(callMountPoints(), [])
							]);
						})
						.then(function([updatedEntries, updatedMounts]) {
							renderStaleBanner(view, container, updatedEntries, updatedMounts);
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

return view.extend({
	handleDetect(m, ev) {
		return callBlockDetect().then(ok => {
			if (!ok) {
				ui.addNotification(null, E('p', _('Failed to generate the mount configuration')));
				return;
			}

			uci.unload('fstab');
			return m.render();
		});
	},

	handleMountAll(m, ev) {
		return fs.exec('/sbin/block', ['mount'])
			.then(function(res) {
				if (res.code != 0)
					ui.addNotification(null, E('p', _('The <em>block mount</em> command failed with code %d').format(res.code)));
			})
			.then(L.bind(uci.unload, uci, 'fstab'))
			.then(L.bind(m.render, m));
	},

	handleUmount(m, path, ev) {
		return fs.exec('/bin/umount', [path])
			.then(L.bind(uci.unload, uci, 'fstab'))
			.then(L.bind(m.render, m))
			.catch(function(e) { ui.addNotification(null, E('p', e.message)) });
	},

	load() {
		return Promise.all([
			callBlockDevices(),
			fs.lines('/proc/filesystems'),
			fs.lines('/etc/filesystems'),
			uci.load('fstab'),
			L.resolveDefault(fs.list('/mnt'), []),
			L.resolveDefault(callMountPoints(), []),
			L.resolveDefault(uci.load('samba4'), null),
			L.resolveDefault(uci.load('ksmbd'), null)
		]);
	},

	render([devices, procfs, etcfs, _fstab, mntEntries, initialMounts]) {
		let m, s, o;

		let filesystems = {};

		for (let p of procfs)
			if (p.match(/\S/) && !p.match(/^nodev\t/))
				filesystems[p.trim()] = true;

		for (let e of etcfs)
			if (e.match(/\S/))
				filesystems[e.trim()] = true;

		filesystems = Object.keys(filesystems).sort();


		if (!uci.sections('fstab', 'global').length)
			uci.add('fstab', 'global');

		m = new form.Map('fstab', _('Mount Points'));

		const staleBanner = E('div', { 'class': 'alert-message warning', 'style': 'display:none;' });
		renderStaleBanner(this, staleBanner, mntEntries, initialMounts);

		s = m.section(form.TypedSection, 'global', _('Global Settings'));
		s.addremove = false;
		s.anonymous = true;

		o = s.option(form.Button, '_detect', _('Generate Config'), _('Find all currently attached filesystems and swap and replace configuration with defaults based on what was detected'));
		o.onclick = this.handleDetect.bind(this, m);
		o.inputstyle = 'reload';

		o = s.option(form.Button, '_mountall', _('Mount attached devices'), _('Attempt to enable configured mount points for attached devices'));
		o.onclick = this.handleMountAll.bind(this, m);
		o.inputstyle = 'reload';

		o = s.option(form.Flag, 'anon_swap', _('Anonymous Swap'), _('Mount swap not specifically configured'));
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'anon_mount', _('Anonymous Mount'), _('Mount filesystems not specifically configured'));
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'auto_swap', _('Automount Swap'), _('Automatically mount swap on hotplug'));
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'auto_mount', _('Automount Filesystem'), _('Automatically mount filesystems on hotplug'));
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'check_fs', _('Check filesystems before mount'), _('Automatically check filesystem for errors before mounting'));
		o.default = o.disabled;
		o.rmempty = false;


		// Mount status table
		o = s.option(form.DummyValue, '_mtab');

		o.load = function(section_id) {
			return callMountPoints().then(L.bind(function(mounts) {
				this.mounts = mounts;
			}, this));
		};

		o.render = L.bind(function(view, section_id) {
			const table = E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, _('Filesystem')),
					E('th', { 'class': 'th' }, _('Mount Point')),
					E('th', { 'class': 'th center' }, _('Available')),
					E('th', { 'class': 'th center' }, _('Used')),
					E('th', { 'class': 'th' }, _('Unmount'))
				])
			]);

			const rows = [];

			for (let tm of this.mounts) {
				var used = tm.size - tm.free,
				    umount = true;

				if (/^\/(overlay|rom|tmp(?:\/.+)?|dev(?:\/.+)?|)$/.test(tm.mount))
					umount = false;

				rows.push([
					tm.device,
					tm.mount,
					'%1024.2mB / %1024.2mB'.format(tm.avail, tm.size),
					'%.2f%% (%1024.2mB)'.format(100 / tm.size * used, used),
					umount ? E('button', {
						'class': 'btn cbi-button-remove',
						'click': ui.createHandlerFn(view, 'handleUmount', m, tm.mount),
						'disabled': this.map.readonly || null
					}, [ _('Unmount') ]) : '-'
				]);
			}

			cbi_update_table(table, rows, E('em', _('Unable to obtain mount information')));

			return E([], [ E('h3', _('Mounted file systems')), table ]);
		}, o, this);


		// Mounts
		s = m.section(form.GridSection, 'mount', _('Mount Points'), _('Mount Points define at which point a memory device will be attached to the filesystem'));
		s.modaltitle = _('Mount Points - Mount Entry');
		s.anonymous = true;
		s.addremove = true;
		s.sortable  = true;
		s.devices   = {};

		s.renderHeaderRows = function(/* ... */) {
			var trEls = form.GridSection.prototype.renderHeaderRows.apply(this, arguments);
			return trEls.childNodes[0];
		}

		s.tab('general', _('General Settings'));
		s.tab('advanced', _('Advanced Settings'));

		o = s.taboption('general', form.Flag, 'enabled', _('Enabled'));
		o.rmempty  = false;
		o.default = true;
		o.editable = true;

		o = s.taboption('general', form.DummyValue, '_device', _('Device'));
		o.rawhtml   = true;
		o.modalonly = false;
		o.write = function() {};
		o.remove = function() {};
		o.textvalue = device_textvalue.bind(o, devices);

		o = s.taboption('general', form.Value, 'uuid', _('UUID'), _('If specified, mount the device by its UUID instead of a fixed device node'));
		o.modalonly = true;
		o.value('', _('-- match by uuid --'));

		const devs = Object.keys(devices).sort();
		for (let dev of unique_devices_by(devices, 'uuid')) {
			if (dev.size)
				o.value(dev.uuid, '%s (%s, %1024.2mB)'.format(dev.uuid, dev.dev, dev.size));
			else
				o.value(dev.uuid, '%s (%s)'.format(dev.uuid, dev.dev));
		}

		o = s.taboption('general', form.Value, 'label', _('Label'), _('If specified, mount the device by the partition label instead of a fixed device node'));
		o.modalonly = true;
		o.depends('uuid', '');
		o.value('', _('-- match by label --'));

		for (let dev of unique_devices_by(devices, 'label')) {
			if (dev.size)
				o.value(dev.label, '%s (%s, %1024.2mB)'.format(dev.label, dev.dev, dev.size));
			else
				o.value(dev.label, '%s (%s)'.format(dev.label, dev.dev));
		}

		o = s.taboption('general', form.Value, 'device', _('Device'), _('The device file of the memory or partition (<abbr title="for example">e.g.</abbr> <code>/dev/sda1</code>)'));
		o.modalonly = true;
		o.depends({ uuid: '', label: '' });

		for (let d of devs) {
			const dev = devices[d];
			if (dev.size)
				o.value(dev.dev, '%s (%1024.2mB)'.format(dev.dev, dev.size));
			else
				o.value(dev.dev);
		}

		o = s.taboption('general', widgets.FolderSelect, 'target', _('Mount point'), _('Specifies the directory the device is attached to'));
		o.rootPath = '/mnt';
		o.value('/', _('Use as root filesystem (/)'));
		o.value('/overlay', _('Use as external overlay (/overlay)'));
		o.rmempty = false;

		o = s.taboption('general', form.DummyValue, '__notice', _('Root preparation'));
		o.depends('target', '/');
		o.modalonly = true;
		o.rawhtml = true;
		o.default = '' +
			'<p>%s</p>'.format(_('Make sure to clone the root filesystem using something like the commands below:')) +
			'<pre>' +
				'mkdir -p /tmp/introot\n' +
				'mkdir -p /tmp/extroot\n' +
				'mount --bind / /tmp/introot\n' +
				'mount /dev/sda1 /tmp/extroot\n' +
				'tar -C /tmp/introot -cvf - . | tar -C /tmp/extroot -xf -\n' +
				'umount /tmp/introot\n' +
				'umount /tmp/extroot\n' +
			'</pre>'
		;

		o = s.taboption('advanced', form.ListValue, 'fstype', _('Filesystem'));

		o.textvalue = function(section_id) {
			const dev = this.section.devices[section_id];
			let text = this.cfgvalue(section_id) || 'auto';

			if (dev && dev.type && dev.type != text)
				text += ' (%s)'.format(dev.type);

			return text;
		};

		o.value('', 'auto');

		for (let fs of filesystems)
			o.value(fs);

		o = s.taboption('advanced', form.Value, 'options', _('Mount options'), _('See "mount" manpage for details'));
		o.textvalue = function(section_id) { return this.cfgvalue(section_id) || 'defaults' };
		o.placeholder = 'defaults';


		// Swaps
		s = m.section(form.GridSection, 'swap', _('SWAP'), _('If your physical memory is insufficient unused data can be temporarily swapped to a swap-device resulting in a higher amount of usable <abbr title="Random Access Memory">RAM</abbr>. Be aware that swapping data is a very slow process as the swap-device cannot be accessed with the high datarates of the <abbr title="Random Access Memory">RAM</abbr>.'));
		s.modaltitle = _('Mount Points - Swap Entry');
		s.anonymous = true;
		s.addremove = true;
		s.sortable  = true;
		s.devices   = {};

		s.renderHeaderRows = function(/* ... */) {
			var trEls = form.GridSection.prototype.renderHeaderRows.apply(this, arguments);
			trEls.childNodes[0].childNodes[1].style.width = '90%';
			return trEls.childNodes[0];
		}

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty  = false;
		o.editable = true;

		o = s.option(form.DummyValue, '_device', _('Device'));
		o.modalonly = false;
		o.textvalue = device_textvalue.bind(o, devices);

		o = s.option(form.Value, 'uuid', _('UUID'), _('If specified, mount the device by its UUID instead of a fixed device node'));
		o.modalonly = true;
		o.value('', _('-- match by uuid --'));

		for (let dev of unique_devices_by(devices, 'uuid', true)) {
			if (dev.size)
				o.value(dev.uuid, '%s (%s, %1024.2mB)'.format(dev.uuid, dev.dev, dev.size));
			else
				o.value(dev.uuid, '%s (%s)'.format(dev.uuid, dev.dev));
		}

		o = s.option(form.Value, 'label', _('Label'), _('If specified, mount the device by the partition label instead of a fixed device node'));
		o.modalonly = true;
		o.depends('uuid', '');
		o.value('', _('-- match by label --'));

		for (let dev of unique_devices_by(devices, 'label', true)) {
			if (dev.size)
				o.value(dev.label, '%s (%s, %1024.2mB)'.format(dev.label, dev.dev, dev.size));
			else
				o.value(dev.label, '%s (%s)'.format(dev.label, dev.dev));
		}

		o = s.option(form.Value, 'device', _('Device'), _('The device file of the memory or partition (<abbr title="for example">e.g.</abbr> <code>/dev/sda1</code>)'));
		o.modalonly = true;
		o.depends({ uuid: '', label: '' });

		for (let d of devs) {
			const dev = devices[d];
			if (String(dev.dev || '').match(/^\/dev\/(mtdblock|ubi|ubiblock)\d/))
				continue;

			if (dev.size)
				o.value(dev.dev, '%s (%1024.2mB)'.format(dev.dev, dev.size));
			else
				o.value(dev.dev);
		}

		return m.render().then(function(mapEl) {
			return E([], [ staleBanner, mapEl ]);
		});
	}
});
