'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require rpc';
'require form';
'require tools.widgets as widgets';
'require tools.storage as storage';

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

function showMountDetailsModal(mountTitle, devName) {
	return Promise.all([
		storage.inspectBlockDevice(devName),
		L.resolveDefault(callMountPoints(), [])
	]).then(function([tree, mountList]) {
		if (!tree)
			return;

		const mounts = Array.isArray(mountList) ? mountList : [];
		const fullDev = '/dev/' + devName;
		const dmAlias = tree.dmName ? '/dev/mapper/' + tree.dmName : null;
		/* Prefer an exact device or DM alias match so another volume mounted at
		 * the same target cannot shadow it; fall back to mount path only when
		 * /proc/mounts reports a symlink/alias (e.g. /dev/root or /dev/disk/*). */
		const liveMount = mounts.find(m => m.device === fullDev || (dmAlias && m.device === dmAlias)) ||
			(mountTitle && mountTitle.indexOf('/dev/') !== 0
				? mounts.find(m => m.mount === mountTitle &&
					/^\/dev\/(root$|mapper\/|disk\/)/.test(m.device || ''))
				: null);

		const issues = storage.collectHealthIssues(tree);
		const tone = issues.some(i => i.tone === 'important') ? 'important' : 'warning';
		const healthBadge = issues.length
			? storage.renderBadge(tone, issues.map(i => i.detail).join('; '))
			: storage.renderBadge('success', _('Healthy'));

		const mirrorLegs = tree.slaves.filter(s => s.dmName && /_[mr]image_\d+$/.test(s.dmName));
		const summaryRows = [
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', {}, _('Health'))),
				E('td', { 'class': 'td' }, healthBadge)
			])
		];

		if (tree.dmName) {
			const topo = mirrorLegs.length >= 2
				? '%s (%s)'.format(tree.dmName, _('Mirrored, %d legs').format(mirrorLegs.length))
				: tree.dmName;
			summaryRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', {}, _('Volume'))),
				E('td', { 'class': 'td' }, topo)
			]));
		}

		if (liveMount && liveMount.size > 0) {
			const used = liveMount.size - liveMount.avail;
			const pct = Math.min(100, Math.max(0, Math.round((used / liveMount.size) * 100)));
			const usageLabel = _('%1024.2mB used / %1024.2mB available (%1024.2mB total)').format(
				used, liveMount.avail, liveMount.size
			);

			summaryRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', {}, _('Filesystem Usage'))),
				E('td', { 'class': 'td' }, [
					E('div', { 'class': 'cbi-progressbar', 'title': usageLabel }, [
						E('div', { 'style': 'width:%d%%'.format(pct) })
					]),
					E('div', { 'style': 'margin-top:0.25em; font-size:90%;' }, usageLabel)
				])
			]));
		}
		else {
			summaryRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', {}, _('Mount Status'))),
				E('td', { 'class': 'td' }, storage.renderBadge('notice', _('Not mounted')))
			]));
		}

		const deviceTable = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Device')),
				E('th', { 'class': 'th' }, _('Volume / Model')),
				E('th', { 'class': 'th' }, _('Type')),
				E('th', { 'class': 'th' }, _('Size')),
				E('th', { 'class': 'th' }, _('Status'))
			])
		].concat(storage.buildDeviceRows(tree, '', true, true)));

		ui.showModal(_('Device Details') + (mountTitle ? ': ' + mountTitle : ''), [
			E('table', { 'class': 'table' }, summaryRows),
			E('h4', {}, _('Backing Devices')),
			deviceTable,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Close'))
			])
		]);
	});
}

function resolveSectionDevice(section, devices, section_id) {
	if (section.devices && section.devices[section_id])
		return section.devices[section_id];

	const uuid = uci.get('fstab', section_id, 'uuid');
	const label = uci.get('fstab', section_id, 'label');
	const device = uci.get('fstab', section_id, 'device');

	for (var k in devices) {
		const dev = devices[k];
		if ((uuid && dev.uuid === uuid) ||
		    (label && dev.label === label) ||
		    (device && dev.dev === device))
			return dev;
	}

	return null;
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
		]);
	},

	render([devices, procfs, etcfs]) {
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

		s.renderRowActions = function(section_id) {
			const td = form.GridSection.prototype.renderRowActions.apply(this, arguments);
			const dev = resolveSectionDevice(this, devices, section_id);
			const devName = (dev && dev.dev) ? dev.dev.replace(/^\/dev\//, '') : null;

			if (devName) {
				const container = td.firstElementChild || td;
				const btn = E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': ui.createHandlerFn(this, function() {
						var target = uci.get('fstab', section_id, 'target') || dev.dev;
						return showMountDetailsModal(target, devName);
					})
				}, _('Details…'));

				container.insertBefore(btn, container.firstChild);
			}

			return td;
		};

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

		return m.render();
	}
});
