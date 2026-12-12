'use strict';
'require view';
'require fs';
'require ui';
'require dom';
'require rpc';
'require form';
'require uci';
'require tools.widgets as widgets';

var callListUsers = rpc.declare({
	object: 'luci.ksmbd',
	method: 'listUsers',
	expect: { users: [] }
});

var callSetUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'setUser',
	params: [ 'username', 'password' ]
});

var callDeleteUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'deleteUser',
	params: [ 'username', 'force' ],
	expect: { '': {} }
});

var ksmbdUsersPromise = null;

function getKsmbdUsers(reload) {
	if (!ksmbdUsersPromise || reload)
		ksmbdUsersPromise = L.resolveDefault(callListUsers(), []);

	return ksmbdUsersPromise;
}

function isValidUsername(u) {
	return typeof u === 'string' && /^[^\x00-\x20:\x7f-][^\x00-\x20:\x7f]{0,46}$/.test(u);
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/sbin/block'), null),
			L.resolveDefault(fs.stat('/etc/config/fstab'), null),
			L.resolveDefault(fs.exec('/usr/sbin/ksmbd.mountd', ['-V']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/version : (\S+)/))[1] }),
			L.resolveDefault(fs.exec('/sbin/modinfo', ['ksmbd']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/vermagic:\t(\S+)/))[1] }),
			getKsmbdUsers(true)
		]);
	},

	buildUsersData: function(users) {
		var seen = {};
		var base = (this.usersOption && this.usersOption.baseChoices) || [];
		var list = (users || []).map(function(u) {
			seen[u] = true;
			return { '.name': u, username: u };
		});

		var idx = 0;
		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			this.getShareUsersList(sec).forEach(function(u) {
				if (u.charAt(0) !== '@' && u.charAt(0) !== '+' &&
				    base.indexOf(u) === -1 && !seen[u] && isValidUsername(u)) {
					seen[u] = true;
					list.push({ '.name': 'new_' + (++idx), username: u });
				}
			});
		}, this));

		return { user: list };
	},

	getShareUsersList: function(sec) {
		var sid = sec['.name'];
		var raw = (this.shareUsers && sid in this.shareUsers) ? this.shareUsers[sid] : sec.users;
		return L.toArray(raw).join(' ').split(/[\s,]+/).filter(Boolean);
	},

	getUserShares: function(username) {
		var shares = [];

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			if (this.getShareUsersList(sec).indexOf(username) !== -1) {
				var sid = sec['.name'];
				var nameEl = this.nameOption && this.nameOption.getUIElement(sid);
				shares.push((nameEl && nameEl.getValue()) || sec.name || sid);
			}
		}, this));

		return shares;
	},

	refreshUserGridUsage: function() {
		if (!this.usersNode || !this.usersMap)
			return;

		this.usersNode.querySelectorAll('tr[data-sid]').forEach(L.bind(function(tr) {
			var sid = tr.getAttribute('data-sid');
			var username = this.usersMap.data.get('user', sid, 'username');
			var shares = username ? this.getUserShares(username) : [];
			var sharesCell = tr.querySelector('[data-name="_shares"]');
			var delBtn = tr.querySelector('.cbi-button-remove');

			if (sharesCell)
				sharesCell.textContent = shares.length ? shares.join(', ') : _('None');

			if (delBtn) {
				delBtn.disabled = !!shares.length;
				delBtn.title = shares.length ? _('Remove user from shares before deleting') : '';
			}
		}, this));
	},

	getEffectiveUsers: function() {
		return this.usersMap
			? this.usersMap.data.sections('user').map(s => s.username).filter(Boolean)
			: (this.dbUsers || []);
	},

	syncDropdowns: function() {
		if (!this.usersOption)
			return;

		var choices = (this.usersOption.baseChoices || []).slice();
		this.getEffectiveUsers().forEach(function(u) {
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

	createUsersGrid: function(data) {
		var self = this;
		var um = new form.JSONMap(data || this.buildUsersData(this.dbUsers));
		var modalAddSid = null;

		var us = um.section(form.GridSection, 'user');
		us.anonymous = true;
		us.addremove = true;
		us.addbtntitle = _('Add User');
		us.modaltitle = function(section_id) {
			var username = this.map.data.get('user', section_id, 'username');
			if (!username)
				return _('Add User');
			return (section_id === username)
				? _('Change Password: %s').format(username)
				: _('Set Password: %s').format(username);
		};

		us.renderRowActions = function(section_id) {
			var td = form.GridSection.prototype.renderRowActions.apply(this, arguments);
			var username = this.map.data.get('user', section_id, 'username');
			var password = this.map.data.get('user', section_id, 'password');
			var shares = username ? self.getUserShares(username) : [];
			var editBtn = td.querySelector('.cbi-button-edit');
			var delBtn = td.querySelector('.cbi-button-remove');

			if (editBtn && username && section_id !== username && !password)
				editBtn.title = _('Set password');

			if (delBtn && shares.length) {
				delBtn.disabled = true;
				delBtn.title = _('Remove user from shares before deleting');
			}
			return td;
		};

		us.handleRemove = function(section_id) {
			this.map.data.remove('user', section_id);
			return self.rerenderUsersMap();
		};

		var uListOpt = us.option(form.DummyValue, '_username', _('Username'));
		uListOpt.modalonly = false;
		uListOpt.cfgvalue = function(section_id) {
			return this.map.data.get('user', section_id, 'username') || '';
		};

		var uOpt = us.option(form.Value, 'username', _('Username'));
		uOpt.modalonly = true;
		uOpt.rmempty = false;
		uOpt.maxlength = 47;
		uOpt.render = function(option_index, section_id, in_table) {
			if (this.map.data.get('user', section_id, 'username')) {
				modalAddSid = null;
				return E([]);
			}
			modalAddSid = section_id;
			return form.Value.prototype.render.apply(this, arguments);
		};
		uOpt.parse = function(section_id) {
			if (section_id !== modalAddSid)
				return Promise.resolve();

			return Promise.resolve(form.Value.prototype.parse.apply(this, arguments)).then(function() {
				self.syncDropdowns();
			}.bind(this));
		};
		uOpt.validate = function(section_id, value) {
			if (section_id !== modalAddSid)
				return true;
			if (!isValidUsername(value))
				return _('Username must be 1–47 characters without spaces, colons, or a leading dash.');
			var dup = this.map.data.sections('user').some(sec => sec['.name'] !== section_id && sec.username === value);
			return dup ? _('User already exists.') : true;
		};

		var usedOpt = us.option(form.DummyValue, '_shares', _('Used in shares'));
		usedOpt.modalonly = false;
		usedOpt.cfgvalue = function(section_id) {
			var username = this.map.data.get('user', section_id, 'username');
			var shares = username ? self.getUserShares(username) : [];
			return shares.length ? shares.join(', ') : _('None');
		};

		var statusOpt = us.option(form.DummyValue, '_status', _('Password'));
		statusOpt.modalonly = false;
		statusOpt.textvalue = function(section_id) {
			var username = this.map.data.get(this.config, section_id, 'username');
			var password = this.map.data.get(this.config, section_id, 'password');

			if (section_id === username || password)
				return _('Configured');

			return E('span', {
				'style': 'color: var(--error-color-high, #c00); font-weight: bold;',
				'data-tooltip': _('Click Edit to set a password before saving.'),
				'data-tooltip-style': 'error'
			}, [ _('Not set') ]);
		};

		[
			us.option(widgets.Password, 'password', _('Password')),
			us.option(widgets.PasswordConfirm, 'confirm', _('Confirm password'))
		].forEach(function(opt) {
			opt.modalonly = true;
			opt.rmempty = false;
		});

		function takePending(modalMap) {
			var pending = self.pendingPassword;
			if (!pending || pending.sid !== (modalMap && modalMap.section))
				return null;

			self.pendingPassword = null;
			return pending;
		}

		us.handleModalSave = function(modalMap, ev) {
			var sid = modalMap && modalMap.section;

			return form.GridSection.prototype.handleModalSave.apply(this, arguments)
				.then(function(res) {
					var pending = takePending(modalMap);
					if (!pending)
						return res;

					var username = sid ? this.map.data.get('user', sid, 'username') : null;
					var password = sid ? this.map.data.get('user', sid, 'password') : null;

					if (sid && (!isValidUsername(username) || (sid !== username && !password))) {
						pending.reject(null);
						return res;
					}

					self.validateKsmbdUsers().then(pending.resolve, pending.reject);
					return res;
				}.bind(this));
		};

		us.handleModalCancel = function(modalMap, ev, isSaving) {
			var pending = !isSaving && takePending(modalMap);
			if (pending)
				pending.reject(null);

			return form.GridSection.prototype.handleModalCancel.apply(this, arguments);
		};

		us.renderMoreOptionsModal = function(section_id) {
			return form.GridSection.prototype.renderMoreOptionsModal.apply(this, arguments)
				.then(function(res) {
					var modal = document.querySelector('.modal');
					var body = modal && modal.querySelector('.cbi-map, .cbi-section');
					if (body) {
						body.addEventListener('keydown', function(ev) {
							if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT')
								return;

							var saveBtn = modal.querySelector('.cbi-button-save, .cbi-button-positive');
							if (saveBtn && !saveBtn.disabled) {
								ev.preventDefault();
								saveBtn.click();
							}
						});
					}
					return res;
				});
		};

		this.usersSection = us;
		this.usersMap = um;
	},

	rerenderUsersMap: function(data) {
		if (!this.usersContainer)
			return Promise.resolve();

		var mapData = data || (this.usersMap
			? { user: this.usersMap.data.sections('user') }
			: this.buildUsersData(this.dbUsers));
		this.createUsersGrid(mapData);

		return this.usersMap.render().then(L.bind(function(node) {
			dom.content(this.usersContainer, node);
			this.usersNode = node;
			this.syncDropdowns();
		}, this));
	},

	findUserWithoutPassword: function() {
		if (!this.usersMap)
			return null;

		return this.usersMap.data.sections('user').find(function(sec) {
			if (!isValidUsername(sec.username))
				return true;

			return sec['.name'] !== sec.username && !sec.password;
		}) || null;
	},

	validateKsmbdUsers: function() {
		var sec = this.findUserWithoutPassword();
		if (!sec)
			return Promise.resolve();

		if (!this.usersSection)
			return Promise.reject(new Error(_('Password is required for user "%s".').format(sec.username)));

		var sid = sec['.name'];

		return new Promise(L.bind(function(resolve, reject) {
			this.pendingPassword = { sid: sid, resolve: resolve, reject: reject };
			Promise.resolve(this.usersSection.renderMoreOptionsModal(sid)).catch(L.bind(function(err) {
				if (this.pendingPassword && this.pendingPassword.sid === sid) {
					this.pendingPassword = null;
					reject(err);
				}
			}, this));
		}, this));
	},

	// 1. Add/update passwords sequentially so ksmbd.adduser never races on ksmbdpwd.db
	syncKsmbdUsers: function(sections) {
		var list = Array.isArray(sections)
			? sections
			: (this.usersMap ? this.usersMap.data.sections('user') : []);
		var activeUsers = {};
		list.forEach(function(sec) {
			if (sec.username)
				activeUsers[sec.username] = true;
		});

		var pending = list.filter(function(sec) {
			return sec.username && (sec['.name'] !== sec.username || sec.password);
		});

		if (!pending.length)
			return Promise.resolve(false);

		var chain = Promise.resolve();
		pending.forEach(function(sec) {
			chain = chain.then(function() {
				return callSetUser(sec.username, sec.password);
			}).then(function(res) {
				if (res && res.error)
					throw new Error(res.error);
			});
		});

		return chain.then(L.bind(function() {
			return getKsmbdUsers(true);
		}, this)).then(L.bind(function(users) {
			this.dbUsers = users;
			var visibleUsers = (users || []).filter(function(u) {
				return activeUsers[u];
			});
			return this.rerenderUsersMap(this.buildUsersData(visibleUsers));
		}, this)).then(function() {
			return true;
		});
	},

	// 2. Reconcile ksmbdpwd.db against active user sections after UCI apply
	deleteRemovedKsmbdUsers: function(sections, skipReload) {
		var list = Array.isArray(sections)
			? sections
			: (this.usersMap ? this.usersMap.data.sections('user') : []);
		var activeUsers = {};

		list.forEach(function(sec) {
			if (sec.username)
				activeUsers[sec.username] = true;
		});

		return getKsmbdUsers(true).then(L.bind(function(dbUsers) {
			var stale = (dbUsers || []).filter(function(u) {
				return !activeUsers[u];
			});

			if (!stale.length)
				return false;

			var chain = Promise.resolve();
			stale.forEach(function(oldUser) {
				chain = chain.then(function() {
					return callDeleteUser(oldUser, false);
				}).then(function(res) {
					if (res && res.error)
						throw new Error(res.error);
				});
			});

			return chain.then(L.bind(function() {
				if (skipReload)
					return true;

				return getKsmbdUsers(true).then(L.bind(function(users) {
					this.dbUsers = users;
					return this.rerenderUsersMap(this.buildUsersData(users));
				}, this)).then(function() {
					return true;
				});
			}, this));
		}, this));
	},

	saveForm: function(ev) {
		return this.validateKsmbdUsers().then(L.bind(function() {
			var sections = this.usersMap ? this.usersMap.data.sections('user').slice() : null;
			return this.super('handleSave', [ ev ]).then(function() {
				return sections;
			});
		}, this));
	},

	handleSave: function(ev) {
		return this.saveForm(ev).then(L.bind(function(sections) {
			return this.syncKsmbdUsers(sections);
		}, this)).catch(function(err) {
			if (err)
				ui.addNotification(null, E('p', err.message || err), 'danger');
		});
	},

	handleSaveApply: function(ev, mode) {
		var savedSections = null;

		return this.saveForm(ev).then(L.bind(function(sections) {
			savedSections = sections;
			return this.syncKsmbdUsers(sections);
		}, this)).then(L.bind(function(userChanged) {
			return uci.changes().then(L.bind(function(changes) {
				var hasUci = changes && Object.keys(changes).length > 0;
				if (!hasUci) {
					return this.deleteRemovedKsmbdUsers(savedSections, false).then(function(userDeleted) {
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
		this.shareUsers = {};
		this.pendingPassword = null;

		return this.super('handleReset', arguments).then(L.bind(function() {
			return this.rerenderUsersMap(this.buildUsersData(this.dbUsers));
		}, this));
	},

	bindApplyListener: function() {
		if (this.applyListener)
			return;

		this.applyListener = L.bind(function() {
			if (!this.usersContainer || !this.usersContainer.isConnected) {
				document.removeEventListener('uci-applied', this.applyListener);
				this.applyListener = null;
				return;
			}

			this.deleteRemovedKsmbdUsers(null, false).catch(function(err) {
				if (err)
					ui.addNotification(null, E('p', err.message || err), 'danger');
			});
		}, this);

		document.addEventListener('uci-applied', this.applyListener);
	},

	render: function(stats) {
		var m, s, o, v, v2;
		v = '?';
		v2 = '?';

		this.dbUsers = stats[4] || [];
		this.shareUsers = {};
		this.bindApplyListener();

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
			this.usersContainer = E('div', {});
			this.rerenderUsersMap();
			return this.usersContainer;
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
				delete this.shareUsers[section_id];
				this.refreshUserGridUsage();
			}, this));
		}, this);
		this.shareSection = s;

		o = s.option(form.Value, 'name', _('Name'));
		o.onchange = L.bind(function() {
			this.refreshUserGridUsage();
		}, this);
		this.nameOption = o;

		o = s.option(widgets.FolderSelect, 'path', _('Path'));
		o.rootPath = '/mnt';
		if (stats[0] && stats[1]) {
			o.titleref = L.url('admin', 'system', 'mounts');
		}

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
				getKsmbdUsers()
			]).then(L.bind(function(res) {
				var ksmbdUsers = res[1];

				this.baseChoices = (this.keylist || []).filter(function(u) {
					return ksmbdUsers.indexOf(u) === -1;
				});

				for (var i = 0; i < ksmbdUsers.length; i++) {
					if (!this.keylist || this.keylist.indexOf(ksmbdUsers[i]) === -1)
						this.value(ksmbdUsers[i]);
				}

				return res[0];
			}, this));
		};
		o.onchange = L.bind(function(ev, section_id, value) {
			this.shareUsers = this.shareUsers || {};
			this.shareUsers[section_id] = value;

			if (!this.usersMap)
				return;

			var added = false;
			var effective = this.getEffectiveUsers();
			var base = o.baseChoices || [];

			uci.sections('ksmbd', 'share', L.bind(function(sec) {
				this.getShareUsersList(sec).forEach(L.bind(function(u) {
					if (u.charAt(0) !== '@' && u.charAt(0) !== '+' &&
					    base.indexOf(u) === -1 && effective.indexOf(u) === -1 &&
					    isValidUsername(u)) {
						var newSid = this.usersMap.data.add('user', 'user');
						this.usersMap.data.set('user', newSid, 'username', u);
						effective.push(u);
						added = true;
					}
				}, this));
			}, this));

			if (added)
				this.rerenderUsersMap();
			else
				this.refreshUserGridUsage();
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

			var syncRender = this.usersMap
				? this.rerenderUsersMap(this.buildUsersData(this.dbUsers))
				: Promise.resolve();

			return syncRender.then(function() {
				return mapNode;
			});
		}, this));
	}
});
