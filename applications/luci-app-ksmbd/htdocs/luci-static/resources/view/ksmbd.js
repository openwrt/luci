'use strict';
'require view';
'require fs';
'require ui';
'require form';
'require uci';
'require rpc';
'require tools.widgets as widgets';
'require ksmbd.users as ksmbdUsers';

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
			L.resolveDefault(fs.exec('/usr/sbin/ksmbd.mountd', ['-V']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/version : (\S+)/))[1] }),
			L.resolveDefault(fs.exec('/sbin/modinfo', ['ksmbd']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/vermagic:\t(\S+)/))[1] }),
			ksmbdUsers.getUsers(true),
			L.resolveDefault(callMountPoints(), [])
		]);
	},

	syncDropdowns: function() {
		if (!this.usersOption || !this.usersMgr)
			return;

		var choices = (this.usersOption.baseChoices || []).slice();
		this.usersMgr.getEffectiveUsers().forEach(function(u) {
			if (choices.indexOf(u) === -1)
				choices.push(u);
		});

		this.usersOption.keylist = choices.slice();
		this.usersOption.vallist = choices.slice();

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			var dd = this.usersOption.getUIElement(sec['.name']);
			if (dd) {
				dd.clearChoices(false);
				dd.addChoices(choices, {});
			}
		}, this));
	},

	saveForm: function(ev) {
		return this.usersMgr.validate().then(L.bind(function() {
			var sections = this.usersMgr.getSectionsSnapshot();
			return this.super('handleSave', [ ev ]).then(function() {
				return sections;
			});
		}, this));
	},

	handleSave: function(ev) {
		return this.saveForm(ev).then(L.bind(function(sections) {
			return this.usersMgr.sync(sections);
		}, this)).catch(function(err) {
			if (err)
				ui.addNotification(null, E('p', err.message || err), 'danger');
		});
	},

	handleSaveApply: function(ev, mode) {
		var savedSections = null;

		return this.saveForm(ev).then(L.bind(function(sections) {
			savedSections = sections;
			return this.usersMgr.sync(sections);
		}, this)).then(L.bind(function(userChanged) {
			return uci.changes().then(L.bind(function(changes) {
				var hasUci = changes && Object.keys(changes).length > 0;
				if (!hasUci) {
					return this.usersMgr.deleteRemoved(savedSections, false).then(function(userDeleted) {
						ui.changes.setIndicator(0);
						ui.addTimeLimitedNotification(null, E('p',
							(userChanged || userDeleted)
								? _('Configuration changes applied.')
								: _('There are no changes to apply')
						), 5000, 'info');
					});
				}

				ui.changes.apply(mode == '0');
			}, this));
		}, this)).catch(function(err) {
			if (err)
				ui.addNotification(null, E('p', err.message || err), 'danger');
		});
	},

	handleReset: function(ev) {
		return this.super('handleReset', arguments).then(L.bind(function() {
			return this.usersMgr.reset();
		}, this));
	},

	render: function(stats) {
		var m, s, o, v, v2;
		v = '?';
		v2 = '?';

		this.usersMgr = new ksmbdUsers.Manager({
			dbUsers: stats[4] || [],
			getShareName: L.bind(function(sid) {
				var nameEl = this.nameOption && this.nameOption.getUIElement(sid);
				return nameEl ? nameEl.getValue() : null;
			}, this),
			getBaseChoices: L.bind(function() {
				return (this.usersOption && this.usersOption.baseChoices) || [];
			}, this),
			onUsersChanged: L.bind(this.syncDropdowns, this)
		});

		m = new form.Map('ksmbd', _('Network Shares'));

		if (stats[2])
			v = stats[2].trim();
		if (stats[3])
			v2 = stats[3].trim();
		if (v != v2)
			v = v + '/' + v2;
		s = m.section(form.TypedSection, 'globals', 'Ksmbd/Kmod Version ' + v);
		s.anonymous = true;

		s.tab('general',  _('General Settings'));
		s.tab('users',    _('Users'),
			_('Manage users and passwords stored in /etc/ksmbd/ksmbdpwd.db. Users assigned to a share cannot be deleted until removed from that share. Added users and password changes take effect immediately on Save and cannot be reverted; user deletions take effect on Save & Apply. Reloading the page before applying restores pending removals.'));
		s.tab('template', _('Edit Template'), _('Edit the template that is used for generating the ksmbd configuration.'));

		o = s.taboption('general', widgets.NetworkSelect, 'interface', _('Interface'),
			_('Listen only on the given interface or, if unspecified, on lan'));
		o.multiple = true;
		o.cfgvalue = (section_id => L.toArray(uci.get('ksmbd', section_id, 'interface')));
		o.write = function(section_id, formvalue) {
			var cfgvalue = this.cfgvalue(section_id),
			    oldNetworks = L.toArray(cfgvalue),
			    newNetworks = L.toArray(formvalue);
			oldNetworks.sort();
			newNetworks.sort();
			if (oldNetworks.join(' ') == newNetworks.join(' '))
				return;
			return uci.set('ksmbd', section_id, 'interface', newNetworks.join(' '));
		};

		o = s.taboption('general', form.Value, 'workgroup', _('Workgroup'));
		o.placeholder = 'WORKGROUP';

		o = s.taboption('general', form.Value, 'description', _('Description'));
		o.placeholder = 'Ksmbd on OpenWrt';

		o = s.taboption('general', form.Flag, 'allow_guest_ipc', _('Allow guest on IPC$.'),
			_('Add optional guest access to IPC$ share, disabled by default'));

		o = s.taboption('general', form.Flag, 'allow_legacy_protocols', _('Allow legacy (insecure) protocols/authentication.'),
			_('Allow legacy smb(v1)/Lanman connections, needed for older devices without smb(v2.1/3) support.'));

		o = s.taboption('users', form.DummyValue, '_users');
		o.renderWidget = L.bind(function() {
			return this.usersMgr.render();
		}, this);

		o = s.taboption('template', form.TextValue, '_tmpl',
			null,
			_("This is the content of the file '/etc/ksmbd/ksmbd.conf.template' from which your ksmbd configuration will be generated. \
			Values enclosed by pipe symbols ('|') should not be changed. They get their values from the 'General Settings' tab."));
		o.rows = 20;
		o.cfgvalue = function(section_id) {
			return fs.trimmed('/etc/ksmbd/ksmbd.conf.template');
		};
		o.write = function(section_id, formvalue) {
			return fs.write('/etc/ksmbd/ksmbd.conf.template', formvalue.trim().replace(/\r\n/g, '\n') + '\n');
		};

		s = m.section(form.TableSection, 'share', _('Shared Directories'),
			_('Please add directories to share. Each directory refers to a folder on a mounted device.'));
		s.anonymous = true;
		s.addremove = true;
		s.handleRemove = L.bind(function(section_id) {
			return Promise.resolve(
				form.TableSection.prototype.handleRemove.apply(this.shareSection, arguments)
			).then(L.bind(function() {
				this.usersMgr.removeShare(section_id);
			}, this));
		}, this);
		this.shareSection = s;

		o = s.option(form.Value, 'name', _('Name'));
		o.onchange = L.bind(function() {
			this.usersMgr.refreshUsage();
		}, this);
		this.nameOption = o;

		const mounts = Array.isArray(stats[5]) ? stats[5] : [];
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
		o.default = 'no'; // ksmbd.conf default is 'yes'
		o.rmempty = false;

		s.option(form.Flag, 'force_root', _('Force Root'));

		o = s.option(widgets.UserSelect, 'users', _('Allowed users'));
		o.titleref = '#users';
		o.create = true;
		o.groups = [ '@', '+' ];
		o.multiple = true;
		o.delimiter = ',';
		o.rmempty = true;
		o.load = function(section_id) {
			return Promise.all([
				widgets.UserSelect.prototype.load.call(this, section_id),
				ksmbdUsers.getUsers()
			]).then(L.bind(function(res) {
				var users = res[1];

				this.baseChoices = (this.keylist || []).filter(function(u) {
					return users.indexOf(u) === -1;
				});

				for (var i = 0; i < users.length; i++) {
					if (!this.keylist || this.keylist.indexOf(users[i]) === -1)
						this.value(users[i]);
				}

				return res[0];
			}, this));
		};
		o.onchange = L.bind(function(ev, section_id, value) {
			this.usersMgr.setShareUsers(section_id, value);
		}, this);
		this.usersOption = o;

		o = s.option(form.Flag, 'guest_ok', _('Allow guests'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes'; // ksmbd.conf default is 'no'
		o.rmempty = false;

		o = s.option(form.Flag, 'inherit_owner', _('Inherit owner'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';

		o = s.option(form.Flag, 'hide_dot_files', _('Hide dot files'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(widgets.FilePermissions, '_permissions', _('Permissions'));

		return m.render().then(L.bind(function(mapNode) {
			var usersLink = mapNode.querySelector('a[href="#users"]');
			if (usersLink) {
				usersLink.addEventListener('click', function(ev) {
					var tabLink = mapNode.querySelector('.cbi-tabmenu > li[data-tab="users"] > a');
					if (tabLink) {
						ev.preventDefault();
						tabLink.click();
						tabLink.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
					}
				});
			}

			return this.usersMgr.reset().then(function() {
				return mapNode;
			});
		}, this));
	}
});
