'use strict';
'require view';
'require fs';
'require uci';
'require form';
'require rpc';
'require tools.widgets as widgets';

const callMountPoints = rpc.declare({
	object: 'luci',
	method: 'getMountPoints',
	expect: { result: [] }
});

function normalizePath(p) {
	if (!p || typeof p !== 'string')
		return '';
	return (p.length > 1) ? p.replace(/\/+$/, '') : p;
}

function getStaleReason(sharePath, activeTargets) {
	const p = normalizePath(sharePath);
	if (!p)
		return Promise.resolve(null);

	return L.resolveDefault(fs.stat(p), null).then(function(st) {
		if (!st)
			return _('Target directory does not exist');

		if (p.startsWith('/mnt/') || p === '/mnt') {
			let cur = p;
			let isMounted = false;

			while (cur.length > 1) {
				if (activeTargets.has(cur)) {
					isMounted = true;
					break;
				}
				const slash = cur.lastIndexOf('/');
				cur = (slash > 0) ? cur.slice(0, slash) : '/';
			}

			if (!isMounted)
				return _('Target mount point is not mounted');
		}

		return null;
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/sbin/block'), null),
			L.resolveDefault(fs.stat('/etc/config/fstab'), null),
			L.resolveDefault(fs.stat('/usr/sbin/nmbd'), {}),
			L.resolveDefault(fs.stat('/usr/sbin/samba'), {}),
			L.resolveDefault(fs.stat('/usr/sbin/winbindd'), {}),
			L.resolveDefault(fs.exec('/usr/sbin/smbd', ['-V']), null),
			L.resolveDefault(callMountPoints(), [])
		]);
	},
	render: function(stats) {
		var m, s, o, v;
		v = '';

		m = new form.Map('samba4', _('Network Shares'));

		if (stats[5] && stats[5].code === 0) {
			v = stats[5].stdout.trim();
		}
		s = m.section(form.TypedSection, 'samba', 'Samba ' + v);
		s.anonymous = true;

		s.tab('general',  _('General Settings'));
		s.tab('template', _('Edit Template'), _('Edit the template that is used for generating the samba configuration.'));

		o = s.taboption('general', widgets.NetworkSelect, 'interface', _('Interface'),
			_('Listen only on the given interface or, if unspecified, on lan'));
		o.multiple = true;
		o.cfgvalue = function(section_id) {
			return L.toArray(uci.get('samba4', section_id, 'interface'));
		};
		o.write = function(section_id, formvalue) {
			var cfgvalue = this.cfgvalue(section_id),
				oldNetworks = L.toArray(cfgvalue),
				newNetworks = L.toArray(formvalue);
			oldNetworks.sort();
			newNetworks.sort();
			if (oldNetworks.join(' ') == newNetworks.join(' '))
				return;
			return uci.set('samba4', section_id, 'interface', newNetworks.join(' '));
		};

		o = s.taboption('general', form.Value, 'workgroup', _('Workgroup'));
		o.placeholder = 'WORKGROUP';

		o = s.taboption('general', form.Value, 'description', _('Description'));
		o.placeholder = 'Samba4 on OpenWrt';

		s.taboption('general', form.Flag, 'enable_extra_tuning', _('Enable extra Tuning'),
			_('Enable some community driven tuning parameters, that may improve write speeds and better operation via WiFi.\
			Not recommend if multiple clients write to the same files, at the same time!'));

		s.taboption('general', form.Flag, 'disable_async_io', _('Force synchronous  I/O'),
			_('On lower-end devices may increase speeds, by forcing synchronous I/O instead of the default asynchronous.'));

		s.taboption('general', form.Flag, 'macos', _('Enable macOS compatible shares'),
			_('Enables Apple\'s AAPL extension globally and adds macOS compatibility options to all shares.'));

		s.taboption('general', form.Flag, 'allow_legacy_protocols', _('Allow legacy (insecure) protocols/authentication.'),
			_('Allow legacy smb(v1)/Lanman connections, needed for older devices without smb(v2.1/3) support.'));

		if (stats[2].type === 'file') {
			s.taboption('general', form.Flag, 'disable_netbios', _('Disable Netbios'))
		}
		if (stats[3].type === 'file') {
			s.taboption('general', form.Flag, 'disable_ad_dc', _('Disable Active Directory Domain Controller'))
		}
		if (stats[4].type === 'file') {
			s.taboption('general', form.Flag, 'disable_winbind', _('Disable Winbind'))
		}

		o = s.taboption('template', form.TextValue, '_tmpl',
			null,
			_("This is the content of the file '/etc/samba/smb.conf.template' from which your samba configuration will be generated. \
			Values enclosed by pipe symbols ('|') should not be changed. They get their values from the 'General Settings' tab."));
		o.rows = 20;
		o.cfgvalue = function(section_id) {
			return fs.trimmed('/etc/samba/smb.conf.template');
		};
		o.write = function(section_id, formvalue) {
			return fs.write('/etc/samba/smb.conf.template', formvalue.trim().replace(/\r\n/g, '\n') + '\n');
		};


		s = m.section(form.TableSection, 'sambashare', _('Shared Directories'),
			_('Please add directories to share. Each directory refers to a folder on a mounted device.'));
		s.anonymous = true;
		s.addremove = true;

		s.option(form.Value, 'name', _('Name'));

		const mounts = Array.isArray(stats[6]) ? stats[6] : [];
		const activeTargets = new Set(mounts.map(mp => normalizePath(mp.mount)));

		o = s.option(widgets.FolderSelect, 'path', _('Path'));
		o.rootPath = '/mnt';
		if (stats[0] && stats[1]) {
			o.titleref = L.url('admin', 'system', 'mounts');
		}
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			const widget = widgets.FolderSelect.prototype.renderWidget.apply(this, arguments);
			const badgeEl = E('span', { 'class': 'label warning' });
			const warnEl = E('div', { 'style': 'margin-top: 0.35em; display: none;' }, [ badgeEl ]);

			const updateWarning = function(val) {
				getStaleReason(val, activeTargets).then(function(reason) {
					if (reason) {
						badgeEl.textContent = reason;
						warnEl.style.display = '';
					}
					else {
						warnEl.style.display = 'none';
					}
				});
			};

			updateWarning(cfgvalue);
			widget.addEventListener('widget-change', L.bind(function() {
				updateWarning(this.formvalue(section_id));
			}, this));

			const uiWidget = L.dom.findClassInstance(widget.firstElementChild);
			if (uiWidget && typeof uiWidget.setValue === 'function') {
				const origSetValue = uiWidget.setValue;
				uiWidget.setValue = L.bind(function() {
					origSetValue.apply(uiWidget, arguments);
					updateWarning(this.formvalue(section_id));
				}, this);
			}

			return E('div', {}, [ widget, warnEl ]);
		};

		o = s.option(form.Flag, 'browseable', _('Browse-able'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(form.Flag, 'read_only', _('Read-only'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no'; // smb.conf default is 'yes'
		o.rmempty = false;

		s.option(form.Flag, 'force_root', _('Force Root'));

		o = s.option(widgets.UserSelect, 'users', _('Allowed users'));
		o.create = true;
		o.groups = [ '@', '+' ];
		o.multiple = true;
		o.delimiter = ',';
		o.rmempty = true;

		o = s.option(form.Flag, 'guest_ok', _('Allow guests'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes'; // smb.conf default is 'no'
		o.rmempty = false;

		o = s.option(form.Flag, 'guest_only', _('Guests only'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';
		o.depends('guest_ok', 'yes');

		o = s.option(form.Flag, 'inherit_owner', _('Inherit owner'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';

		o = s.option(widgets.FilePermissions, '_permissions', _('Permissions'));

		o = s.option(form.Value, 'vfs_objects', _('Vfs objects'));
		o.rmempty = true;

		s.option(form.Flag, 'timemachine', _('Apple Time-machine share'));

		o = s.option(form.Value, 'timemachine_maxsize', _('Time-machine size in GB'));
		o.rmempty = true;
		o.maxlength = 5;

		return m.render();
	}
});
