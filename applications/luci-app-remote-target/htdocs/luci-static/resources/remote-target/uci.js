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
				hasPkgMgr: !!(res && res.has_pkg_mgr)
			};
		});
	},

	install: function(controller) {
		var self = controller;

		if (typeof ui !== 'undefined' && ui && ui.changes && ui.changes.apply) {
			var origUiApply = ui.changes.apply;
			ui.changes.apply = function(checked) {
				var target = self.getActiveTarget();
				if (!target)
					return origUiApply.apply(this, arguments);

				ui.showModal(_('Applying configuration changes'), [
					E('p', { 'class': 'spinning' }, _('Waiting for changes to be applied...'))
				]);

				return callRemoteUci(target.ip, target.user || 'root', 'changes', '{}', !!target.legacy_rsa).then(function(chRes) {
					var changes = (chRes && chRes.changes) ? chRes.changes : {};
					var configs = Object.keys(changes).filter(function(cfg) { return cfg !== 'luci' && cfg !== 'dashboard'; });
					return Promise.all(configs.map(function(cfg) {
						return callRemoteUci(target.ip, target.user || 'root', 'commit', JSON.stringify({ config: cfg }), !!target.legacy_rsa);
					})).then(function() {
						if (configs.length)
							return callRemoteUci(target.ip, target.user || 'root', 'reload_config', '{}', !!target.legacy_rsa);
					});
				}).then(function() {
					ui.hideModal();
					ui.addTimeLimitedNotification(null, E('p', _('Configuration has been applied.')), 5000);
					return (typeof ui.changes.init === 'function')
						? ui.changes.init()
						: ui.changes.setIndicator(0);
				}).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('Failed to apply configuration changes: %s').format(err.message || err)));
				});
			};
		}

		if (typeof ui !== 'undefined' && ui && ui.changes && ui.changes.revert) {
			var origUiRevert = ui.changes.revert;
			ui.changes.revert = function() {
				var target = self.getActiveTarget();
				if (!target)
					return origUiRevert.apply(this, arguments);

				ui.showModal(_('Reverting configuration changes'), [
					E('p', { 'class': 'spinning' }, _('Waiting for changes to be reverted...'))
				]);

				return callRemoteUci(target.ip, target.user || 'root', 'changes', '{}', !!target.legacy_rsa).then(function(chRes) {
					var changes = (chRes && chRes.changes) ? chRes.changes : {};
					var configs = Object.keys(changes).filter(function(cfg) {
						return cfg !== 'luci' && cfg !== 'dashboard';
					});

					return Promise.all(configs.map(function(cfg) {
						return callRemoteUci(target.ip, target.user || 'root', 'revert', JSON.stringify({ config: cfg }), !!target.legacy_rsa);
					}));
				}).then(function() {
					ui.hideModal();
					ui.addTimeLimitedNotification(null, E('p', _('Configuration changes have been reverted.')), 5000);
					return (typeof ui.changes.init === 'function')
						? ui.changes.init()
						: ui.changes.setIndicator(0);
				}).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('Failed to revert configuration changes: %s').format(err.message || err)));
				});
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
	}
});
