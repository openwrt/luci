'use strict';
'require baseclass';
'require dom';
'require form';
'require uci';
'require ui';
'require tools.widgets as widgets';
'require ksmbd.rpc as ksmbdRpc';

var Manager = baseclass.extend({
	__init__: function(options) {
		options = options || {};
		this.dbUsers = options.dbUsers || [];
		this.getShareName = options.getShareName || function() { return null; };
		this.getBaseChoices = options.getBaseChoices || function() { return []; };
		this.onUsersChanged = options.onUsersChanged || function() {};

		this.shareUsers = {};
		this.deletedUsers = {};
		this.pendingPassword = null;
		this.usersContainer = null;
		this.usersNode = null;
		this.usersMap = null;
		this.usersSection = null;
		this.applyListener = null;
	},

	getShareUsersList: function(sec) {
		var sid = sec['.name'];
		var raw = (sid in this.shareUsers) ? this.shareUsers[sid] : sec.users;
		return L.toArray(raw).join(' ').split(/[\s,]+/).filter(Boolean);
	},

	getUserShares: function(username) {
		var shares = [];

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			if (this.getShareUsersList(sec).indexOf(username) !== -1) {
				var sid = sec['.name'];
				shares.push(this.getShareName(sid) || sec.name || sid);
			}
		}, this));

		return shares;
	},

	setShareUsers: function(section_id, value) {
		this.shareUsers[section_id] = value;
		this.syncFromShares();
	},

	removeShare: function(section_id) {
		delete this.shareUsers[section_id];
		this.refreshUsage();
	},

	reset: function() {
		this.shareUsers = {};
		this.pendingPassword = null;
		this.deletedUsers = {};
		return this.reloadView(false);
	},

	buildData: function(users) {
		var seen = {};
		var base = this.getBaseChoices();
		var list = (users || []).map(function(u) {
			seen[u] = true;
			return { '.name': u, username: u };
		});

		var idx = 0;
		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			this.getShareUsersList(sec).forEach(function(u) {
				if (u.charAt(0) !== '@' && u.charAt(0) !== '+' &&
				    base.indexOf(u) === -1 && !seen[u] && ksmbdRpc.isValidUsername(u)) {
					seen[u] = true;
					list.push({ '.name': 'new_' + (++idx), username: u });
				}
			});
		}, this));

		return { user: list };
	},

	getEffectiveUsers: function() {
		return this.usersMap
			? this.usersMap.data.sections('user').map(function(s) { return s.username; }).filter(Boolean)
			: this.dbUsers.slice();
	},

	getSectionsSnapshot: function() {
		return this.usersMap ? this.usersMap.data.sections('user').slice() : null;
	},

	syncFromShares: function() {
		if (!this.usersMap)
			return;

		var added = false;
		var effective = this.getEffectiveUsers();
		var base = this.getBaseChoices();

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			this.getShareUsersList(sec).forEach(L.bind(function(u) {
				if (u.charAt(0) !== '@' && u.charAt(0) !== '+' &&
				    base.indexOf(u) === -1 && effective.indexOf(u) === -1 &&
				    ksmbdRpc.isValidUsername(u)) {
					var newSid = this.usersMap.data.add('user', 'user');
					this.usersMap.data.set('user', newSid, 'username', u);
					effective.push(u);
					added = true;
				}
			}, this));
		}, this));

		if (added)
			this.rerender();
		else
			this.refreshUsage();
	},

	refreshUsage: function() {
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

	createGrid: function(data) {
		var self = this;
		var um = new form.JSONMap(data || this.buildData(this.dbUsers));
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
			var username = this.map.data.get('user', section_id, 'username');
			if (username && self.dbUsers.indexOf(username) !== -1)
				self.deletedUsers[username] = true;

			this.map.data.remove('user', section_id);
			return self.rerender();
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
				self.onUsersChanged();
			});
		};
		uOpt.validate = function(section_id, value) {
			if (section_id !== modalAddSid)
				return true;
			if (!ksmbdRpc.isValidUsername(value))
				return _('Username must be 1–47 characters without spaces, colons, or a leading dash.');
			var dup = this.map.data.sections('user').some(function(sec) {
				return sec['.name'] !== section_id && sec.username === value;
			});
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

					if (sid && (!ksmbdRpc.isValidUsername(username) || (sid !== username && !password))) {
						pending.reject(null);
						return res;
					}

					self.validate().then(pending.resolve, pending.reject);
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

	render: function() {
		this.bindApplyListener();
		this.usersContainer = E('div', {});
		this.rerender();
		return this.usersContainer;
	},

	rerender: function(data) {
		if (!this.usersContainer)
			return Promise.resolve();

		var mapData = data || (this.usersMap
			? { user: this.usersMap.data.sections('user') }
			: this.buildData(this.dbUsers));
		this.createGrid(mapData);

		return this.usersMap.render().then(L.bind(function(node) {
			dom.content(this.usersContainer, node);
			this.usersNode = node;
			this.onUsersChanged();
		}, this));
	},

	findUserWithoutPassword: function() {
		if (!this.usersMap)
			return null;
		return this.usersMap.data.sections('user').find(function(sec) {
			if (!ksmbdRpc.isValidUsername(sec.username))
				return true;
			return sec['.name'] !== sec.username && !sec.password;
		}) || null;
	},

	validate: function() {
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

	getSectionsList: function(sections) {
		return Array.isArray(sections)
			? sections
			: (this.usersMap ? this.usersMap.data.sections('user') : []);
	},

	reloadView: function(reloadFromRpc) {
		var fetch = reloadFromRpc
			? ksmbdRpc.getUsers(true).then(L.bind(function(users) {
				this.dbUsers = users || [];
			}, this))
			: Promise.resolve();

		return fetch.then(L.bind(function() {
			var visible = this.dbUsers.filter(L.bind(function(u) {
				return !this.deletedUsers[u];
			}, this));
			return this.rerender(this.buildData(visible));
		}, this));
	},

	// 1. Add/update passwords sequentially so ksmbd.adduser never races on ksmbdpwd.db
	sync: function(sections) {
		var pending = this.getSectionsList(sections).filter(function(sec) {
			return sec.username && (sec['.name'] !== sec.username || sec.password);
		});

		if (!pending.length)
			return Promise.resolve(false);

		return ksmbdRpc.setUsers(pending, L.bind(function(sec) {
			delete this.deletedUsers[sec.username];
		}, this)).then(L.bind(function() {
			return this.reloadView(true);
		}, this)).then(function() {
			return true;
		});
	},

	// 2. Delete explicitly removed users from ksmbdpwd.db after UCI apply
	deleteRemoved: function(sections, skipReload) {
		var removed = Object.keys(this.deletedUsers || {});
		if (!removed.length)
			return Promise.resolve(false);

		var activeUsers = {};
		this.getSectionsList(sections).forEach(function(sec) {
			if (sec.username)
				activeUsers[sec.username] = true;
		});

		var toDelete = removed.filter(function(u) {
			return !activeUsers[u];
		});

		if (!toDelete.length) {
			this.deletedUsers = {};
			return Promise.resolve(false);
		}

		return ksmbdRpc.deleteUsers(toDelete, L.bind(function(oldUser) {
			delete this.deletedUsers[oldUser];
		}, this)).then(L.bind(function() {
			return skipReload ? true : this.reloadView(true).then(function() { return true; });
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
			this.deleteRemoved(null, false).catch(function(err) {
				if (err)
					ui.addNotification(null, E('p', err.message || err), 'danger');
			});
		}, this);
		document.addEventListener('uci-applied', this.applyListener);
	}
});

return baseclass.extend({
	getUsers: ksmbdRpc.getUsers,
	Manager: Manager
});
