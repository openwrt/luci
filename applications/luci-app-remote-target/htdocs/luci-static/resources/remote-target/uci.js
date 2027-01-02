'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require remote-target.state as state';

var callRemoteUci = rpc.declare({
	object: 'remote-target',
	method: 'uci_call',
	params: [ 'ip', 'user', 'action', 'params_json', 'use_legacy' ],
	nobatch: true,
	reject: true
});

var callLocalUciGet = rpc.declare({
	object: 'uci',
	method: 'get',
	params: [ 'config' ],
	nobatch: true
});

var READ_UCI_ACTIONS = { 'get': true, 'changes': true, 'configs': true, 'state': true };

return baseclass.extend({
	getTargetFeatures: function(target) {
		return callRemoteUci(
			target.ip,
			target.user || 'root',
			'configs',
			'{}',
			!!target.legacy_rsa
		).then(function(res) {
			var cfgs = (res && Array.isArray(res.configs)) ? res.configs : [];
			return {
				configs: cfgs,
				hasPkgMgr: !!(res && res.has_pkg_mgr),
				hasNftJson: !res || res.has_nft_json !== false,
				hasFirewallEngine: !!(res && res.has_firewall_engine)
			};
		});
	},

	install: function(controller) {
		var self = controller;

		var runRemoteBatchUci = function(title, waitingMsg, action, successMsg, errorMsg, postFn) {
			var target = self.getActiveTarget();
			if (!target)
				return null;

			ui.showModal(title, [
				E('p', { 'class': 'spinning' }, waitingMsg)
			]);

			return callRemoteUci(target.ip, target.user || 'root', 'changes', '{}', !!target.legacy_rsa).then(function(chRes) {
				var changes = (chRes && chRes.changes) ? chRes.changes : {};
				var configs = Object.keys(changes).filter(function(cfg) {
					return cfg !== 'luci' && cfg !== 'dashboard';
				});

				return Promise.all(configs.map(function(cfg) {
					return callRemoteUci(target.ip, target.user || 'root', action, JSON.stringify({ config: cfg }), !!target.legacy_rsa);
				})).then(function() {
					return postFn ? postFn(target, configs) : null;
				});
			}).then(function() {
				state.clearReadCache();
				ui.hideModal();
				ui.addTimeLimitedNotification(null, E('p', successMsg), 5000);
				window.location = window.location.href.split('#')[0];
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', errorMsg.format(err.message || err)));
			});
		};

		if (typeof ui !== 'undefined' && ui && ui.changes && ui.changes.apply) {
			var origUiApply = ui.changes.apply;
			ui.changes.apply = function() {
				return runRemoteBatchUci(_('Applying configuration changes'), _('Waiting for changes to be applied...'), 'commit', _('Configuration has been applied.'), _('Failed to apply configuration changes: %s'), function(target, configs) {
					if (configs.length) return callRemoteUci(target.ip, target.user || 'root', 'reload_config', '{}', !!target.legacy_rsa);
				}) || origUiApply.apply(this, arguments);
			};
		}

		if (typeof ui !== 'undefined' && ui && ui.changes && ui.changes.revert) {
			var origUiRevert = ui.changes.revert;
			ui.changes.revert = function() {
				return runRemoteBatchUci(_('Reverting configuration changes'), _('Waiting for changes to be reverted...'), 'revert', _('Configuration changes have been reverted.'), _('Failed to revert configuration changes: %s')) || origUiRevert.apply(this, arguments);
			};
		}

		var wrap = function(origFn, action, mapArgsFn, unwrapFn) {
			return function() {
				var target = self.getActiveTarget();
				var params = mapArgsFn.apply(null, arguments);

				// Keep host's own 'luci' and 'dashboard' UI configs local
				if (!target || (params && (params.config === 'luci' || params.config === 'dashboard')))
					return origFn.apply(null, arguments);

				var paramsJson = JSON.stringify(params || {});
				var label = (params && params.config)
					? ('uci.' + action + ':' + params.config)
					: ('uci.' + action);

				var invoke = function() {
					return callRemoteUci(
						target.ip,
						target.user || 'root',
						action,
						paramsJson,
						!!target.legacy_rsa
					);
				};

				var reqPromise;
				if (READ_UCI_ACTIONS[action]) {
					var cacheKey = 'uci:' + target.ip + ':' + action + ':' + paramsJson;
					reqPromise = state.cachedRemoteCall(cacheKey, label, invoke);
				} else {
					state.clearReadCache();
					reqPromise = state.trackRemoteCall(label, invoke());
				}

				return reqPromise.then(function(res) {
					return unwrapFn ? unwrapFn(res, params) : res;
				});
			};
		};

		if (uci.callLoad) {
			var origCallLoad = uci.callLoad;
			uci.callLoad = wrap(uci.callLoad, 'get',
				function(config) { return { config: config }; },
				function(res, params) {
					if (!res || !res.values || !Object.keys(res.values).length) {
						if (params && params.config === 'attendedsysupgrade')
							return callLocalUciGet('attendedsysupgrade').then(function(lres) {
								return (lres && lres.values) ? lres.values : {};
							}).catch(function() { return {}; });
						if (params && params.config === 'firewall' &&
							window.location.pathname.indexOf('/admin/network/firewall') !== -1 &&
							!document.getElementById('remote-target-init-fw-btn')) {
							var target = self.getActiveTarget();
							if (target) {
								ui.addNotification(_('No /etc/config/firewall found on target'), [
									E('p', _('This target does not have a UCI firewall configuration. Creating one will let LuCI manage and replace the target ruleset on Save & Apply.')),
									E('button', {
										'id': 'remote-target-init-fw-btn',
										'class': 'btn cbi-button-action',
										'click': function(ev) {
											ev.preventDefault();
											this.disabled = true;
											state.clearReadCache();
											callRemoteUci(target.ip, target.user || 'root', 'init_firewall', '{}', !!target.legacy_rsa)
												.then(function(initRes) {
													if (initRes && initRes.error)
														throw new Error(initRes.error);
													window.location.reload();
												})
												.catch(function(err) {
													ui.addNotification(null, E('p', _('Failed to create /etc/config/firewall: %s').format(err.message || err)));
												});
										}
									}, [ _('Create default /etc/config/firewall') ])
								]);
							}
						}
						if (params && (params.config === 'system' || params.config === 'network'))
							return Promise.reject(new Error(_('Failed to load remote UCI config: %s').format(params.config)));
						return {};
					}
					return res.values;
				}
			);
		}

		if (uci.callOrder) {
			uci.callOrder = wrap(uci.callOrder, 'order',
				function(config, sections) { return { config: config, sections: sections }; }
			);
		}
		if (uci.callAdd) {
			uci.callAdd = wrap(uci.callAdd, 'add',
				function(config, type, name, values) { return { config: config, type: type, name: name, values: values }; },
				function(res) { return (res && res.section) ? res.section : ''; }
			);
		}
		if (uci.callSet) {
			uci.callSet = wrap(uci.callSet, 'set',
				function(config, section, values) { return { config: config, section: section, values: values }; }
			);
		}
		if (uci.callDelete) {
			uci.callDelete = wrap(uci.callDelete, 'delete',
				function(config, section, options) { return { config: config, section: section, options: options }; }
			);
		}
		if (uci.callApply) {
			var origCallApply = uci.callApply;
			uci.callApply = function(timeout, rollback) {
				var target = self.getActiveTarget();
				if (!target)
					return origCallApply.apply(this, arguments);

				state.clearReadCache();
				return callRemoteUci(target.ip, target.user || 'root', 'changes', '{}', !!target.legacy_rsa).then(function(chRes) {
					var changes = (chRes && chRes.changes) ? chRes.changes : {};
					var configs = Object.keys(changes).filter(function(cfg) {
						return cfg !== 'luci' && cfg !== 'dashboard';
					});

					if (!configs.length)
						return 0;

					return Promise.all(configs.map(function(cfg) {
						return callRemoteUci(target.ip, target.user || 'root', 'commit', JSON.stringify({ config: cfg }), !!target.legacy_rsa);
					})).then(function() {
						return callRemoteUci(target.ip, target.user || 'root', 'reload_config', '{}', !!target.legacy_rsa);
					}).then(function() {
						return 0;
					});
				});
			};
		}
		if (uci.callConfirm) {
			var origCallConfirm = uci.callConfirm;
			uci.callConfirm = function() {
				var target = self.getActiveTarget();
				if (!target)
					return origCallConfirm.apply(this, arguments);

				return Promise.resolve(0);
			};
		}
		if (uci.callChanges) {
			uci.callChanges = wrap(uci.callChanges, 'changes',
				function() { return {}; },
				function(res) { return (res && res.changes) ? res.changes : {}; }
			);
		}
		if (uci.callRevert) {
			uci.callRevert = wrap(uci.callRevert, 'revert',
				function(config) { return { config: config }; }
			);
		}
	}
});
