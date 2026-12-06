'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require form';
'require tools.widgets as widgets';
'require tools.storage as storage';
'require view.system.lib.mounts as mntlib';

const NON_FS_TYPES = new Set([ 'LVM2_member', 'linux_raid_member', 'crypto_LUKS', 'DM_snapshot_cow' ]);

function highlightHashRow(mapEl) {
	const secId = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : '';
	if (!secId)
		return;
	const row = mapEl.querySelector('#cbi-fstab-' + CSS.escape(secId));
	if (!row)
		return;
	window.history.replaceState(null, '', window.location.pathname + window.location.search);
	mntlib.highlightElements(row);
}

function resolveTopDmMapper(devName) {
	return L.resolveDefault(fs.list('/sys/class/block/' + devName + '/holders'), []).then(holders => {
		if (Array.isArray(holders) && holders.length > 0)
			return resolveTopDmMapper(holders[0].name);
		return L.resolveDefault(fs.trimmed('/sys/class/block/' + devName + '/dm/name'), null)
			.then(dmName => dmName ? ('/dev/mapper/' + dmName) : null);
	});
}

function pruneGeneratedMounts(devices) {
	const seenUuids = new Set();
	const tasks = [];

	for (let s of uci.sections('fstab', 'mount')) {
		const uuid = (s.uuid || '').toLowerCase();
		const dev = Object.values(devices || {}).find(d =>
			(uuid && (d.uuid || '').toLowerCase() === uuid) ||
			(s.device && d.dev === s.device)
		);

		const isNonFs = dev && NON_FS_TYPES.has(dev.type);
		const isInternalTarget = /^\/mnt\/(dm-\d+|md\d+)$/.test(s.target || '');
		const isDupUuid = uuid && seenUuids.has(uuid);

		if (isNonFs || isInternalTarget || isDupUuid) {
			uci.remove('fstab', s['.name']);
		}
		else {
			if (uuid)
				seenUuids.add(uuid);
			if (dev && /^\/dev\/dm-\d+$/.test(dev.dev || '')) {
				tasks.push(resolveTopDmMapper(dev.dev.slice(5)).then(mapperPath => {
					if (mapperPath) {
						uci.unset('fstab', s['.name'], 'uuid');
						uci.set('fstab', s['.name'], 'device', mapperPath);
					}
				}));
			}
		}
	}

	return Promise.all(tasks).then(() => uci.save());
}

return view.extend({
	handleDetect(devices) {
		return mntlib.callBlockDetect().then(ok => {
			if (!ok) {
				ui.addNotification(null, E('p', _('Failed to generate the mount configuration')));
				return;
			}
			uci.unload('fstab');
			return uci.load('fstab')
				.then(() => pruneGeneratedMounts(devices))
				.then(() => window.location.reload());
		});
	},

	load() {
		return Promise.all([
			mntlib.callBlockDevices(),
			L.resolveDefault(mntlib.callMountPoints(), []),
			fs.lines('/proc/filesystems'),
			fs.lines('/etc/filesystems'),
			uci.load('fstab')
		]);
	},

	render([devices, mountList, procfs, etcfs]) {
		const filesystems = mntlib.parseFilesystems(procfs, etcfs);
		const activeTargets = new Set(
			(Array.isArray(mountList) ? mountList : [])
				.map(m => (m.mount && m.mount.length > 1) ? m.mount.replace(/\/+$/, '') : m.mount)
				.filter(Boolean)
		);

		if (!uci.sections('fstab', 'global').length)
			uci.add('fstab', 'global');

		const m = new form.Map('fstab', _('Mount Points'));

		const g = m.section(form.TypedSection, 'global', _('General Settings'));
		g.addremove = false;
		g.anonymous = true;

		let o = g.option(form.Flag, 'anon_mount', _('Anonymous Mount'), _('Mount filesystems not specifically configured'));
		o.default = o.disabled;
		o.rmempty = false;

		o = g.option(form.Flag, 'auto_mount', _('Automount Filesystem'), _('Automatically mount filesystems on hotplug'));
		o.default = o.enabled;
		o.rmempty = false;

		o = g.option(form.Flag, 'check_fs', _('Check filesystems before mount'),
			_('Automatically check filesystem for errors before mounting'));
		o.default = o.disabled;
		o.rmempty = false;

		const s = m.section(form.GridSection, 'mount', _('Mount Points'),
			_('Mount Points define at which point a memory device will be attached to the filesystem'));
		s.modaltitle = _('Mount Points - Mount Entry');
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.devices = {};

		s.renderHeaderRows = function() {
			return form.GridSection.prototype.renderHeaderRows.apply(this, arguments).childNodes[0];
		};

		s.tab('general', _('General Settings'));
		s.tab('advanced', _('Advanced Settings'));

		o = s.taboption('general', form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;
		o.default = true;
		o.editable = true;

		o = s.taboption('general', form.DummyValue, '_device', _('Device'));
		o.rawhtml = true;
		o.modalonly = false;
		o.write = function() {};
		o.remove = function() {};
		o.textvalue = mntlib.deviceTextvalue.bind(o, devices);

		o = s.taboption('general', widgets.FolderSelect, 'target', _('Mount point'),
			_('Specifies the directory the device is attached to'));
		o.rootPath = '/mnt';
		o.value('/', _('Use as root filesystem (/)'));
		o.value('/overlay', _('Use as external overlay (/overlay)'));
		o.rmempty = false;

		o = s.taboption('general', form.DummyValue, '_status', _('Status'));
		o.modalonly = false;
		o.write = function() {};
		o.remove = function() {};
		o.textvalue = function(section_id) {
			const rawTarget = uci.get('fstab', section_id, 'target') || '';
			const normTarget = (rawTarget.length > 1) ? rawTarget.replace(/\/+$/, '') : rawTarget;
			return activeTargets.has(normTarget)
				? storage.renderBadge('success', _('Mounted'))
				: storage.renderBadge('notice', _('Not mounted'));
		};

		mntlib.addDeviceOptions(s, devices, 'general', { excludeTypes: NON_FS_TYPES });

		o = s.taboption('general', form.DummyValue, '__notice', _('Root preparation'));
		o.depends('target', '/');
		o.modalonly = true;
		o.rawhtml = true;
		o.default = '<p>%s</p><pre>mkdir -p /tmp/introot\nmkdir -p /tmp/extroot\nmount --bind / /tmp/introot\nmount /dev/sda1 /tmp/extroot\ntar -C /tmp/introot -cvf - . | tar -C /tmp/extroot -xf -\numount /tmp/introot\numount /tmp/extroot\n</pre>'
			.format(_('Make sure to clone the root filesystem using something like the commands below:'));

		o = s.taboption('advanced', form.ListValue, 'fstype', _('Filesystem'));
		o.textvalue = function(section_id) {
			const dev = this.section.devices[section_id];
			let text = this.cfgvalue(section_id) || 'auto';
			return (dev && dev.type && dev.type != text) ? text + ' (%s)'.format(dev.type) : text;
		};
		o.value('', 'auto');
		for (let fsname of filesystems)
			o.value(fsname);

		o = s.taboption('advanced', form.Value, 'options', _('Mount options'),
			_('See "mount" manpage for details'));
		o.textvalue = function(section_id) { return this.cfgvalue(section_id) || 'defaults'; };
		o.placeholder = 'defaults';

		return m.render().then(mapEl => {
			const readonly = !L.hasViewPermission();
			const gridSec = mapEl.querySelectorAll('.cbi-section')[1];
			if (gridSec) {
				gridSec.appendChild(E('div', { 'class': 'cbi-section-create', 'style': 'margin-top:0.5em;' }, [
					E('button', {
						'class': 'btn cbi-button-reload',
						'click': ui.createHandlerFn(this, 'handleDetect', devices),
						'disabled': readonly || null
					}, [ _('Generate Config') ])
				]));
			}
			if (!this._uciAppliedBound) {
				this._uciAppliedBound = true;
				document.addEventListener('uci-applied', () => mntlib.callMountAll());
			}
			highlightHashRow(mapEl);
			return mapEl;
		});
	}
});
