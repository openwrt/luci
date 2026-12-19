'use strict';
'require baseclass';
'require network';
'require request';
'require rpc';
'require uci';
'require ui';

var callRemoteHw = rpc.declare({
	object: 'remote-target',
	method: 'hw_call',
	params: [ 'ip', 'object', 'method', 'params_json' ]
});

var callDiscover = rpc.declare({
	object: 'remote-target',
	method: 'discover',
	nobatch: true
});

var callProbe = rpc.declare({
	object: 'remote-target',
	method: 'probe',
	params: [ 'ip', 'user' ],
	nobatch: true
});

var callAuthorize = rpc.declare({
	object: 'remote-target',
	method: 'authorize',
	params: [ 'ip', 'user', 'password' ]
});

var callRemoteUci = rpc.declare({
	object: 'remote-target',
	method: 'uci_call',
	params: [ 'ip', 'user', 'action', 'params_json' ],
	reject: true
});

return baseclass.extend({
	__init__: function() {
		this.installSimulationProxies();
		if (document.readyState === 'loading') {
			document.addEventListener('DOMContentLoaded', this.renderSwitcher.bind(this));
		} else {
			this.renderSwitcher();
		}
	},

	filterSimulationUI: function(target) {
		// Only keep menu routes backed by UCI configuration (or hide host-only status/hardware pages)
		var allowedPaths = [
			'/admin/system/system',
			'/admin/system/leds',
			'/admin/system/crontab',
			'/admin/network/network',
			'/admin/network/wireless',
			'/admin/network/firewall',
			'/admin/network/dhcp',
			'/admin/network/routes',
			'/admin/network/hosts'
		];

		var currentPath = window.location.pathname;
		var isAllowed = allowedPaths.some(function(p) {
			return currentPath.indexOf(p) !== -1;
		});

		// If the host lacks Wi-Fi hardware (e.g., wired NAS), inject the "Wireless" menu link when simulating a target
		var networkMenuLink = document.querySelector('#topmenu a[href*="/admin/network/network"], .nav a[href*="/admin/network/network"]');
		var wirelessMenuLink = document.querySelector('#topmenu a[href*="/admin/network/wireless"], .nav a[href*="/admin/network/wireless"]');

		if (networkMenuLink && !wirelessMenuLink) {
			var interfacesLi = networkMenuLink.closest('li');
			if (interfacesLi && interfacesLi.parentNode) {
				var wirelessLi = E('li', {}, [
					E('a', {
						'href': L.url('admin/network/wireless')
					}, [ _('Wireless') ])
				]);
				// Insert right after "Interfaces"
				interfacesLi.parentNode.insertBefore(wirelessLi, interfacesLi.nextSibling);
			}
		}

		// If user is on a host-only page (like Status -> Overview), redirect immediately to System -> System
		if (!isAllowed) {
			window.location.replace(L.url('admin/system/system'));
			return;
		}

		// Hide non-whitelisted links and empty dropdown menus in the top navigation bar
		document.querySelectorAll('#topmenu a, .nav a').forEach(function(link) {
			var href = link.getAttribute('href') || '';
			if (!href || href === '#')
				return;

			var keep = allowedPaths.some(function(p) {
				return href.indexOf(p) !== -1;
			});

			if (!keep) {
				var li = link.closest('li');
				if (li) li.style.display = 'none';
			}
		});

		// Hide any top-level category dropdowns whose child items are all hidden (e.g. "Status", "VPN", "NAS")
		document.querySelectorAll('#topmenu > li, .nav > li').forEach(function(topLi) {
			var subLinks = topLi.querySelectorAll('ul li');
			if (subLinks.length > 0) {
				var anyVisible = Array.from(subLinks).some(function(sub) {
					return sub.style.display !== 'none';
				});
				if (!anyVisible) {
					topLi.style.display = 'none';
				}
			}
		});
	},

	installSimulationProxies: function() {
		var self = this;

		if (typeof ui !== 'undefined' && ui && ui.changes && ui.changes.apply) {
			var origUiApply = ui.changes.apply;
			ui.changes.apply = function(checked) {
				var target = self.getActiveTarget();
				if (!target)
					return origUiApply.apply(this, arguments);

				ui.showModal(_('Applying configuration changes'), [
					E('p', { 'class': 'spinning' }, _('Waiting for changes to be applied...'))
				]);

				return uci.callApply(0, false).then(function() {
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

				return uci.callChanges().then(function(changes) {
					var configs = Object.keys(changes || {}).filter(function(cfg) {
						return cfg !== 'luci';
					});

					return Promise.all(configs.map(function(cfg) {
						return uci.callRevert(cfg);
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

				// Keep host's own 'luci' config (themes, pollinterval, etc.) local
				if (!target || (params && params.config === 'luci'))
					return origFn.apply(this, arguments);

				return callRemoteUci(
					target.ip,
					target.user || 'root',
					action,
					JSON.stringify(params || {})
				).then(function(res) {
					return unwrapFn ? unwrapFn(res, params) : res;
				});
			};
		};

		if (uci.callLoad) {
			uci.callLoad = wrap(uci.callLoad, 'get',
				function(config) { return { config: config }; },
				function(res, params) {
					if (!res || !res.values) {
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
		if (uci.callChanges) {
			uci.callChanges = wrap(uci.callChanges, 'changes',
				function(config) { return config ? { config: config } : {}; },
				function(res) { return (res && res.changes) ? res.changes : {}; }
			);
		}
		if (uci.callCommit) {
			uci.callCommit = wrap(uci.callCommit, 'commit',
				function(config) { return config ? { config: config } : {}; }
			);
		}
		if (uci.callRevert) {
			uci.callRevert = wrap(uci.callRevert, 'revert',
				function(config) { return config ? { config: config } : {}; }
			);
		}
		if (uci.callApply) {
			var origCallApply = uci.callApply;
			uci.callApply = function(timeout, rollback) {
				var target = self.getActiveTarget();
				if (!target)
					return origCallApply.apply(this, arguments);

				return uci.callChanges().then(function(changes) {
					var configs = Object.keys(changes || {}).filter(function(cfg) {
						return cfg !== 'luci';
					});

					if (!configs.length)
						return 0;

					return Promise.all(configs.map(function(cfg) {
						return uci.callCommit(cfg);
					})).then(function() {
						// Trigger config reload on the remote target after committing
						return callRemoteUci(target.ip, target.user || 'root', 'reload_config', '{}');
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

		var hwObjects = {
			'network.wireless': true,
			'network.device': true,
			'network.interface': true,
			'iwinfo': true,
			'luci-rpc': true
		};

		var origRequest = request.request;
		request.request = function(url, options) {
			var target = self.getActiveTarget();
			if (target && options && options.content && typeof options.content === 'object' && typeof url === 'string' && url.indexOf('/ubus') !== -1) {
				var items = Array.isArray(options.content) ? options.content : [ options.content ];
				items.forEach(function(item) {
					if (item && item.method === 'call' && Array.isArray(item.params)) {
						var obj = item.params[1];
						var method = item.params[2];
						var args = item.params[3] || {};

						if (hwObjects[obj] ||
							(obj === 'luci-rpc' && method === 'getBoardJSON') ||
							(obj === 'luci' && method === 'getFeatures')) {
							item.params[1] = 'remote-target';
							item.params[2] = 'hw_call';
							item.params[3] = {
								ip: target.ip,
								user: target.user || 'root',
								object: obj,
								method: method,
								params_json: JSON.stringify(args)
							};
						}
					}
				});
			}
			return origRequest.call(this, url, options);
		};

		if (self.getActiveTarget()) {
			if (L.env && L.env.features)
				L.env.features.wifi = true;
			try {
				for (var k in sessionStorage) {
					if (k.indexOf('features') !== -1)
						sessionStorage.removeItem(k);
				}
			} catch (e) {}

			L.require('network').then(function(net) {
				if (net && typeof net.flushCache === 'function')
					net.flushCache();
			});
		}
	},

	getCachedDevices: function() {
		try {
			return JSON.parse(localStorage.getItem('luci_target_devices_cache')) || [];
		} catch (e) {
			return [];
		}
	},

	setCachedDevices: function(devices) {
		try {
			localStorage.setItem('luci_target_devices_cache', JSON.stringify(devices || []));
		} catch (e) {}
	},

	buildChoicesMap: function(devices) {
		var keys = [];
		var choices = {};
		(devices || []).forEach(function(dev) {
			var parts = [ dev.ip ];
			if (dev.hostname) parts.push('(' + dev.hostname + ')');
			parts.push('[' + dev.mac + ']');
			keys.push(dev.ip);
			choices[dev.ip] = parts.join(' ');
		});
		return { keys: keys, choices: choices };
	},

	getActiveTarget: function() {
		try {
			return JSON.parse(sessionStorage.getItem('luci_target_profile'));
		} catch (e) {
			return null;
		}
	},

	setActiveTarget: function(profile) {
		if (profile) {
			sessionStorage.setItem('luci_target_profile', JSON.stringify(profile));
		} else {
			sessionStorage.removeItem('luci_target_profile');
		}

		if (L.env && L.env.features) {
			L.env.features.wifi = profile ? true : false;
		}

		// Redirect to Overview so target-specific pages (like wireless) don't 404 on localhost
		window.location.href = profile ? L.url('admin', 'system', 'system') : L.url('admin', 'status', 'overview');
	},

	renderSwitcher: function() {
		var indicators = document.querySelector('#indicators') || document.querySelector('header .pull-right');
		if (!indicators)
			return;

		var target = this.getActiveTarget();

		if (!target) {
			var rwLink = document.querySelector('#topmenu a[href*="/admin/network/wireless"], .nav a[href*="/admin/network/wireless"]');
			if (rwLink && rwLink.closest('li'))
				rwLink.closest('li').style.display = 'none';
		}

		var badge = E('span', {
			'class': target ? 'label warning' : 'label',
			'style': 'cursor: pointer; margin-right: 6px; user-select: none;',
			'title': _('Switch between Local Host and Remote Target'),
			'click': ui.createHandlerFn(this, 'openTargetModal')
		}, [
			target
				? _('Target: %s (%s) ▾').format(target.name || target.model_name || 'Remote', target.ip)
				: _('Host: Local ▾')
		]);

		indicators.insertBefore(badge, indicators.firstChild);

		if (target) {
			this.applySimulationHeaderStyle(target);
		}
	},

	applySimulationHeaderStyle: function(target) {
		var header = document.querySelector('header');
		if (header) {
			header.style.setProperty('background', '#9a3412', 'important');
			header.style.setProperty('border-bottom', '2px solid #f59e0b', 'important');
		}

		var brand = document.querySelector('header .brand');
		if (brand) {
			brand.textContent = '[SIM] ' + (target.name || target.ip);
			brand.title = _('Simulating %s (%s) — Local host untouched').format(
				target.model_name || 'Remote Device',
				target.ip
			);
		}

		this.filterSimulationUI(target);
	},

	runProbe: function(ip, user, fallbackHostname) {
		user = user || 'root';

		var statusEl = E('p', { 'class': 'spinning' }, [
			_('Connecting to %s@%s via SSH...').format(user, ip)
		]);

		ui.showModal(_('Probing Target Device'), [ statusEl ]);

		var stepTimer1 = window.setTimeout(function() {
			statusEl.textContent = _('Reading board and release information from %s...').format(ip);
		}, 600);

		var stepTimer2 = window.setTimeout(function() {
			statusEl.textContent = _('Querying installed packages and flash layout on %s...').format(ip);
		}, 1400);

		var clearTimers = function() {
			window.clearTimeout(stepTimer1);
			window.clearTimeout(stepTimer2);
		};

		callProbe(ip, user).then(L.bind(function(res) {
			clearTimers();

			if (!res || res.error) {
				var errMsg = (res && res.error) ? res.error : _('Unknown probe error');
				if (/Permission denied|No auth methods|Interrupted|not authorized|Host key|Connection closed/i.test(errMsg)) {
					this.promptAuthorizeAndProbe(ip, user, fallbackHostname);
					return;
				}
				ui.hideModal();
				ui.addNotification(null, E('p', {}, [ errMsg ]), 'danger');
				return;
			}

			statusEl.textContent = _('Connected to %s (%s). Loading overview...').format(
				res.hostname || fallbackHostname || ip,
				res.model_name || res.target || 'OpenWrt'
			);

			ui.hideModal();
			this.setActiveTarget({
				ip: ip,
				user: res.user || user,
				name: res.hostname || fallbackHostname || res.model_name || ip,
				hostname: res.hostname || fallbackHostname || '',
				model_id: res.model_id,
				model_name: res.model_name,
				target: res.target,
				release: res.release,
				firmware_max_bytes: res.firmware_max_bytes,
				packages: res.packages || []
			});
		}, this)).catch(L.bind(function(err) {
			clearTimers();
			ui.hideModal();
			ui.addNotification(null, E('p', {}, [ (err && err.message) ? err.message : String(err) ]), 'danger');
		}, this));
	},

	promptAuthorizeAndProbe: function(ip, user, fallbackHostname) {
		user = user || 'root';

		var pwWidget = new ui.Textfield('', {
			password: true,
			placeholder: _('Password for %s@%s').format(user, ip)
		});

		var submitBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action important',
			'click': ui.createHandlerFn(this, function() {
				var pw = pwWidget.getValue();
				if (!pw) return;

				ui.showModal(_('Authorizing...'), [
					E('p', { 'class': 'spinning' }, [ _('Installing host SSH key for %s@%s...').format(user, ip) ])
				]);

				callAuthorize(ip, user, pw).then(L.bind(function(authRes) {
					if (!authRes || authRes.error) {
						ui.addNotification(null, E('p', {}, [ authRes ? authRes.error : _('Authorization failed') ]), 'danger');
						ui.hideModal();
						return;
					}
					this.runProbe(ip, user, fallbackHostname);
				}, this));
			})
		}, [ _('Authorize & Probe') ]);

		var pwField = pwWidget.render();
		var modalEl = ui.showModal(_('Authorize Target Device'), [
			E('p', {}, [
				_('Host SSH key is not yet authorized for %s@%s. Enter its password once to install the key:').format(user, ip)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ _('Password (%s)').format(user) ]),
				E('div', { 'class': 'cbi-value-field' }, [ pwField ])
			]),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-right: 8px;',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				submitBtn
			])
		]);

		modalEl.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				ev.stopPropagation();
				submitBtn.click();
			}
		}, true);

		var inputEl = pwField.querySelector('input');
		if (inputEl) inputEl.focus();
	},

	openTargetModal: function() {
		var target = this.getActiveTarget();
		var sshDevices = this.getCachedDevices();
		var cachedMap = this.buildChoicesMap(sshDevices);

		var defaultIp = target ? target.ip : (sshDevices.length ? sshDevices[0].ip : '');
		var ipCombo = new ui.Combobox(defaultIp, cachedMap.choices, {
			placeholder: _('Select SSH-enabled device or type IP...'),
			datatype: 'ipaddr',
			create: true
		});

		var userInput = new ui.Textfield(target ? (target.user || 'root') : 'root', {
			placeholder: 'root'
		});

		var scanStatus = E('span', {
			'class': 'spinning',
			'style': 'display: inline-block; margin-top: 6px; font-size: 12px; color: #666;'
		}, [
			sshDevices.length
				? _('Showing %d cached device(s) — refreshing in background...').format(sshDevices.length)
				: _('Scanning local network for SSH-enabled devices...')
		]);

		var submitBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action important',
			'click': ui.createHandlerFn(this, function() {
				var ip = (ipCombo.getValue() || '').trim();
				var user = (userInput.getValue() || '').trim() || 'root';
				if (!ip) return;
				var matched = sshDevices.find(function(d) { return d.ip === ip; });
				this.runProbe(ip, user, matched && matched.hostname);
			})
		}, [ _('Probe & Simulate') ]);

		var comboEl = ipCombo.render();
		var modalEl = ui.showModal(_('Select Target Device'), [
			E('p', {}, [ _('Select an SSH-enabled neighbor or type an IP address directly.') ]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ _('Target Device / IP') ]),
				E('div', { 'class': 'cbi-value-field' }, [
					comboEl,
					E('div', {}, [ scanStatus ])
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ _('SSH Username') ]),
				E('div', { 'class': 'cbi-value-field' }, [ userInput.render() ])
			]),
			E('div', { 'class': 'right' }, [
				target ? E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'style': 'margin-right: 8px;',
					'click': ui.createHandlerFn(this, function() {
						ui.hideModal();
						this.setActiveTarget(null);
					})
				}, [ _('Return to Local Host') ]) : '',
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-right: 8px;',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				submitBtn
			])
		]);

		modalEl.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				ev.stopPropagation();
				if (ev.target && ev.target.tagName === 'INPUT' && comboEl.contains(ev.target) && ev.target.value.trim()) {
					ipCombo.setValue(ev.target.value.trim());
				}
				submitBtn.click();
			}
		}, true);

		var inputEl = comboEl.querySelector('input');
		if (inputEl) inputEl.focus();

		// Background refresh
		Promise.all([
			callDiscover(),
			L.require('network').then(function(net) {
				return net.getHostHints ? net.getHostHints() : {};
			}).catch(function() {
				return {};
			})
		]).then(L.bind(function(results) {
			var discRes = results[0];
			var devices = Array.isArray(discRes) ? discRes : (discRes && Array.isArray(discRes.devices) ? discRes.devices : []);
			var hints = results[1] || {};

			var nameByMac = {};
			var nameByIp = {};
			Object.keys(hints).forEach(function(mac) {
				var entry = hints[mac];
				if (entry && entry.name) {
					nameByMac[mac.toLowerCase()] = entry.name;
					if (Array.isArray(entry.ipaddrs)) {
						entry.ipaddrs.forEach(function(ip) {
							nameByIp[ip] = entry.name;
						});
					}
				}
			});

			var knownIps = {};
			sshDevices.forEach(function(d) { knownIps[d.ip] = true; });

			var freshDevices = devices.filter(function(dev) {
				return dev.ssh;
			}).map(function(dev) {
				if (!dev.hostname) {
					var macKey = (dev.mac || '').toLowerCase();
					dev.hostname = nameByMac[macKey] || nameByIp[dev.ip] || '';
				}
				return dev;
			});

			freshDevices.sort(function(a, b) {
				return a.ip.localeCompare(b.ip, undefined, { numeric: true });
			});

			var newOnly = freshDevices.filter(function(d) { return !knownIps[d.ip]; });
			if (newOnly.length) {
				var newMap = this.buildChoicesMap(newOnly);
				ipCombo.addChoices(newMap.keys, newMap.choices);
			}

			sshDevices = freshDevices;
			this.setCachedDevices(freshDevices);

			if (!ipCombo.getValue() && freshDevices.length) {
				ipCombo.setValue(freshDevices[0].ip);
			}

			scanStatus.classList.remove('spinning');
			scanStatus.textContent = freshDevices.length
				? _('Found %d SSH-enabled device(s).').format(freshDevices.length)
				: _('No SSH neighbors discovered; enter an IP manually.');
		}, this)).catch(L.bind(function(err) {
			scanStatus.classList.remove('spinning');
			scanStatus.textContent = _('Discovery failed: %s').format((err && err.message) ? err.message : String(err));
		}, this));
	}
});
