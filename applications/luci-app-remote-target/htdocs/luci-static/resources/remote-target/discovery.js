'use strict';
'require baseclass';
'require rpc';
'require ui';
'require remote-target.profiles as profiles';

var callDiscover = rpc.declare({
	object: 'remote-target',
	method: 'discover',
	params: [ 'users' ],
	nobatch: true
});

var callProbe = rpc.declare({
	object: 'remote-target',
	method: 'probe',
	params: [ 'ip', 'user', 'use_legacy' ],
	nobatch: true
});

var callAuthorize = rpc.declare({
	object: 'remote-target',
	method: 'authorize',
	params: [ 'ip', 'user', 'password' ]
});

var callHostKey = rpc.declare({
	object: 'remote-target',
	method: 'host_key',
	params: [ 'ip' ],
	nobatch: true
});

var callTrustHostKey = rpc.declare({
	object: 'remote-target',
	method: 'trust_host_key',
	params: [ 'ip', 'fingerprints_json' ],
	nobatch: true
});

function bindModalKey(modalEl, keys, action) {
	function onKeyDown(ev) {
		if (keys.indexOf(ev.key) !== -1) {
			ev.preventDefault();
			ev.stopPropagation();
			action();
		}
	}

	modalEl.addEventListener('keydown', onKeyDown, true);

	return function() {
		modalEl.removeEventListener('keydown', onKeyDown, true);
	};
}

function showErrorModal(title, content, onDismiss) {
	var body = Array.isArray(content) ? content : [ content ];
	var unbindKey = function() {};

	function dismiss() {
		unbindKey();
		ui.hideModal();
		if (onDismiss)
			onDismiss();
	}

	var dismissBtn = E('button', {
		'class': 'btn cbi-button cbi-button-neutral',
		'click': dismiss
	}, [ _('Dismiss') ]);

	var modalEl = ui.showModal(title, [
		E('p', {}, body),
		E('div', { 'class': 'right' }, [ dismissBtn ])
	]);

	unbindKey = bindModalKey(modalEl, [ 'Enter', 'Escape' ], dismiss);
	dismissBtn.focus();

	return dismiss;
}

function showProgressModal(title, statusNode, onCancel) {
	var unbindKey = function() {};

	function cancel() {
		unbindKey();
		ui.hideModal();
		if (onCancel)
			onCancel();
	}

	var cancelBtn = E('button', {
		'class': 'btn cbi-button cbi-button-neutral',
		'click': cancel
	}, [ _('Cancel') ]);

	var modalEl = ui.showModal(title, [
		statusNode,
		E('div', { 'class': 'right' }, [ cancelBtn ])
	]);

	unbindKey = bindModalKey(modalEl, [ 'Escape' ], cancel);
	cancelBtn.focus();

	return function() {
		unbindKey();
	};
}

function notifyLegacySshError(ip, onDismiss, detailMsg) {
	var isOnSoftwarePage = (L.env && Array.isArray(L.env.dispatchpath) &&
		L.env.dispatchpath.join('/') === 'admin/system/package-manager') ||
		window.location.pathname.indexOf('/admin/system/package-manager') !== -1;

	var closeModal = null;
	var locationNode = isOnSoftwarePage
		? E('strong', {}, _('System → Software'))
		: E('a', {
			'href': L.url('admin', 'system', 'package-manager'),
			'click': function() {
				if (closeModal)
					closeModal();
			}
		}, _('System → Software'));

	var body = detailMsg
		? [
			detailMsg,
			' ',
			_('You can also check installed SSH packages under '),
			locationNode,
			'.'
		]
		: [
			_('Legacy SSH algorithm (ssh-rsa) required by %s, which is disabled in this host\'s SSH client. ').format(ip),
			_('Upgrade the target firmware or rebuild Dropbear with '),
			E('code', {}, 'CONFIG_DROPBEAR_RSA_SHA1=y'),
			_(' (check '),
			locationNode,
			_(' for available SSH packages).')
		];

	closeModal = showErrorModal(_('Enable Legacy SSH Support (ssh-rsa)'), body, onDismiss);
}

return baseclass.extend({
	refreshNeighbors: function(existingDevices, onUpdated) {
		var lastScan = parseInt(sessionStorage.getItem('remote_target_last_scan') || '0', 10);
		var now = Date.now();

		// Skip scan if we already have cached devices scanned within the last 60 seconds
		if (existingDevices.length > 0 && (now - lastScan) < 60000)
			return Promise.resolve();

		sessionStorage.setItem('remote_target_last_scan', String(now));

		var prevByIp = {};
		(existingDevices || []).forEach(function(d) {
			if (d && d.ip)
				prevByIp[d.ip] = d;
		});
		var active = profiles.getActiveTarget();
		if (active && active.ip)
			prevByIp[active.ip] = active;

		var usedUsers = profiles.getUsedUsers();
		if (usedUsers.indexOf('root') === -1)
			usedUsers.unshift('root');

		return Promise.all([
			callDiscover(usedUsers),
			L.require('network').then(function(net) {
				return net.getHostHints ? net.getHostHints() : {};
			}).catch(function() {
				return {};
			})
		]).then(function(results) {
			var discRes = results[0];
			var devices = Array.isArray(discRes) ? discRes : (discRes && Array.isArray(discRes.devices) ? discRes.devices : []);
			var hints = results[1] || {};

			var nameByMac = {};
			var nameByIp = {};
			Object.keys(hints).forEach(function(mac) {
				var entry = hints[mac];
				if (entry && entry.name) {
					nameByMac[mac.toLowerCase()] = entry.name;
					var addrs = (Array.isArray(entry.ipaddrs) ? entry.ipaddrs : [])
						.concat(Array.isArray(entry.ip6addrs) ? entry.ip6addrs : []);
					addrs.forEach(function(ip) {
						nameByIp[ip] = entry.name;
					});
				}
			});

			var freshDevices = devices.filter(function(dev) {
				return dev.ssh;
			}).map(function(dev) {
				if (!dev.hostname) {
					var macKey = (dev.mac || '').toLowerCase();
					dev.hostname = nameByMac[macKey] || nameByIp[dev.ip] || '';
				}
				var prev = prevByIp[dev.ip];
				if (prev) {
					if (prev.user)
						dev.user = prev.user;
					if (prev.legacy_rsa)
						dev.legacy_rsa = true;
				}
				return dev;
			});

			freshDevices.sort(function(a, b) {
				return a.ip.localeCompare(b.ip, undefined, { numeric: true });
			});

			profiles.setCachedDevices(freshDevices);
			if (onUpdated)
				onUpdated(freshDevices);
		}).catch(function() {
			sessionStorage.removeItem('remote_target_last_scan');
		});
	},

	_probeSeq: 0,

	runProbe: function(ip, user, fallbackHostname, useLegacy, onCancel) {
		var self = this;
		user = user || 'root';
		var seq = ++this._probeSeq;
		var cancelled = false;
		var isCancelled = function() { return cancelled || self._probeSeq !== seq; };
		var handleCancel = function() {
			if (cancelled)
				return;
			cancelled = true;
			if (self._probeSeq === seq)
				self._probeSeq++;
			if (onCancel)
				onCancel();
		};

		var unbindEscape = showProgressModal(
			_('Checking SSH Host Key'),
			E('p', { 'class': 'spinning' }, [
				_('Reading the SSH host key for %s...').format(ip)
			]),
			handleCancel
		);

		callHostKey(ip).then(function(res) {
			unbindEscape();
			if (isCancelled())
				return;
			if (!res || res.error) {
				showErrorModal(
					_('Target Connection Failed'),
					(res && res.error) ? res.error : _('Failed to read the SSH host key'),
					handleCancel
				);
				return;
			}

			if (res.trusted) {
				ui.hideModal();
				self.probeTarget(ip, user, fallbackHostname, useLegacy, handleCancel, isCancelled);
				return;
			}

			ui.hideModal();
			self.confirmHostKey(ip, user, fallbackHostname, useLegacy, res, handleCancel, isCancelled);
		}).catch(function(err) {
			unbindEscape();
			if (isCancelled())
				return;
			showErrorModal(
				_('Target Connection Failed'),
				(err && err.message) ? err.message : String(err),
				handleCancel
			);
		});
	},

	confirmHostKey: function(ip, user, fallbackHostname, useLegacy, hostKey, onCancel, isCancelled) {
		var self = this;
		isCancelled = isCancelled || function() { return false; };
		var fingerprints = hostKey.fingerprints || [];
		var list = E('ul', {}, fingerprints.map(function(key) {
			return E('li', {}, [
				E('code', {}, key.fingerprint),
				' (%s)'.format(key.keytype)
			]);
		}));

		var cleanup = function() {};
		var isSubmitting = false;
		var trustBtn = E('button', {
			'class': hostKey.changed
				? 'btn cbi-button cbi-button-negative important'
				: 'btn cbi-button cbi-button-action important',
			'click': function() {
				if (isSubmitting)
					return;
				isSubmitting = true;
				trustBtn.disabled = true;

				var confirmed = fingerprints.map(function(key) { return key.fingerprint; });
				callTrustHostKey(ip, JSON.stringify(confirmed)).then(function(res) {
					cleanup();
					if (isCancelled())
						return;
					if (!res || res.error) {
						showErrorModal(
							_('Target Connection Failed'),
							(res && res.error) ? res.error : _('Failed to trust the SSH host key'),
							onCancel
						);
						return;
					}

					ui.hideModal();
					self.probeTarget(ip, user, fallbackHostname, useLegacy, onCancel, isCancelled);
				}).catch(function(err) {
					cleanup();
					if (isCancelled())
						return;
					showErrorModal(
						_('Target Connection Failed'),
						(err && err.message) ? err.message : String(err),
						onCancel
					);
				});
			}
		}, [ hostKey.changed ? _('Trust Changed Host Key') : _('Trust Host Key & Continue') ]);

		var message = hostKey.changed
			? _('The SSH host key for %s has changed. Only continue if you verified every fingerprint through a trusted channel.').format(ip)
			: _('Before sending credentials, verify every fingerprint for %s through a trusted channel, such as the device console.').format(ip);

		var modalEl = ui.showModal(_('Verify SSH Host Key'), [
			E('p', {}, [ message ]),
			E('p', {}, [
				_('On the target console, compare these with the fingerprints from the target SSH host keys.')
			]),
			list,
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-right: 8px;',
					'click': function() {
						cleanup();
						ui.hideModal();
						if (onCancel)
							onCancel();
					}
				}, [ _('Cancel') ]),
				trustBtn
			])
		]);

		cleanup = bindModalKey(modalEl, [ 'Enter' ], function() {
			if (!trustBtn.disabled)
				trustBtn.click();
		});

		trustBtn.focus();
	},

	probeTarget: function(ip, user, fallbackHostname, useLegacy, onCancel, isCancelled) {
		var self = this;
		user = user || profiles.getDefaultUser();
		isCancelled = isCancelled || function() { return false; };

		var statusEl = E('p', { 'class': 'spinning' }, [
			_('Connecting to %s@%s via SSH...').format(user, ip)
		]);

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

		var unbindEscape = showProgressModal(_('Probing Target Device'), statusEl, function() {
			clearTimers();
			if (onCancel)
				onCancel();
		});

		var savedProfile = (profiles.getCachedDevices() || []).find(function(d) { return d && d.ip === ip; });
		var isLegacy = !!(useLegacy || (savedProfile && savedProfile.legacy_rsa));

		callProbe(ip, user, isLegacy).then(function(res) {
			clearTimers();
			unbindEscape();
			if (isCancelled())
				return;

			if (!res || res.error) {
				if (res && res.code === 'dropbear_legacy_algo') {
					notifyLegacySshError(ip, onCancel, res.error);
					return;
				}
				var errMsg = (res && res.error) ? res.error : _('Unknown probe error');
				if (!/Host key mismatch/i.test(errMsg) &&
				    !/not running OpenWrt|ubus unavailable|not an OpenWrt device/i.test(errMsg) &&
				    /Authentication failed|legacy ssh-rsa host key|Permission denied|No auth methods|Interrupted|Connection closed/i.test(errMsg)) {
					self.promptAuthorizeAndProbe(ip, user, fallbackHostname, onCancel, isCancelled);
					return;
				}
				if (/not running OpenWrt|ubus unavailable|not an OpenWrt device/i.test(errMsg))
					profiles.recordUsedUser(user, ip);
				showErrorModal(_('Target Connection Failed'), errMsg, onCancel);
				return;
			}

			statusEl.textContent = _('Connected to %s (%s). Loading overview...').format(
				res.hostname || fallbackHostname || ip,
				res.model_name || res.target || 'OpenWrt'
			);

			ui.hideModal();
			profiles.recordUsedUser(res.user || user, ip);
			profiles.setActiveTarget({
				ip: ip,
				user: res.user || user,
				legacy_rsa: !!(isLegacy || res.usedLegacy),
				name: res.hostname || fallbackHostname || res.model_name || ip,
				hostname: res.hostname || fallbackHostname || '',
				model_id: res.model_id,
				model_name: res.model_name,
				target: res.target,
				release: res.release,
				firmware_max_bytes: res.firmware_max_bytes,
				packages: res.packages || []
			});
		}).catch(function(err) {
			clearTimers();
			unbindEscape();
			if (isCancelled())
				return;
			showErrorModal(
				_('Target Connection Failed'),
				(err && err.message) ? err.message : String(err),
				onCancel
			);
		});
	},

	promptAuthorizeAndProbe: function(ip, user, fallbackHostname, onCancel, isCancelled) {
		var self = this;
		isCancelled = isCancelled || function() { return false; };
		var defaultUser = profiles.getDefaultUser();
		Promise.all([
			L.require('form'),
			L.require('tools.widgets')
		]).then(function(mods) {
			if (isCancelled())
				return;
			var form = mods[0];
			var widgets = mods[1];

			var data = {
				credentials: {
					user: user || defaultUser,
					password: ''
				}
			};

			var m = new form.JSONMap(data, null,
				_('Host SSH key is not yet authorized for %s. Enter credentials once to install the key, or leave password empty to retry with an existing SSH key:').format(ip));

			var s = m.section(form.NamedSection, 'credentials');

			var oUser = s.option(form.Value, 'user', _('SSH Username'));
			oUser.placeholder = defaultUser;
			oUser.rmempty = false;

			var oPass = s.option(widgets.Password, 'password', _('SSH Password'));
			oPass.strength = false;
			oPass.rmempty = true;
			oPass.placeholder = _('Leave empty to use existing SSH key');

			return m.render().then(function(formEl) {
				var cleanup = function() {};
				var isSubmitting = false;
				var submitBtn = E('button', {
					'class': 'btn cbi-button cbi-button-action important',
					'click': function() {
						if (isSubmitting)
							return;
						isSubmitting = true;
						submitBtn.disabled = true;

						m.save().then(function() {
							cleanup();
							var finalUser = (data.credentials.user || '').trim() || defaultUser;
							var pw = data.credentials.password || '';

							if (!pw) {
								profiles.recordUsedUser(finalUser, ip);
								self.probeTarget(ip, finalUser, fallbackHostname, false, onCancel, isCancelled);
								return;
							}

							var unbindAuthEscape = showProgressModal(
								_('Authorizing...'),
								E('p', { 'class': 'spinning' }, [ _('Installing host SSH key for %s@%s...').format(finalUser, ip) ]),
								onCancel
							);

							callAuthorize(ip, finalUser, pw).then(function(authRes) {
								unbindAuthEscape();
								if (isCancelled())
									return;
								if (!authRes || authRes.error) {
									if (authRes && authRes.code === 'dropbear_legacy_algo') {
										notifyLegacySshError(ip, onCancel, authRes.error);
									} else {
										showErrorModal(
											_('Target Connection Failed'),
											authRes ? authRes.error : _('Authorization failed'),
											onCancel
										);
									}
									return;
								}
								profiles.recordUsedUser(finalUser, ip);
								self.probeTarget(ip, finalUser, fallbackHostname, !!authRes.usedLegacy, onCancel, isCancelled);
							}).catch(function(err) {
								unbindAuthEscape();
								if (isCancelled())
									return;
								showErrorModal(
									_('Target Connection Failed'),
									(err && err.message) ? err.message : String(err),
									onCancel
								);
							});
						}).catch(function() {
							isSubmitting = false;
							submitBtn.disabled = false;
						});
					}
				}, [ _('Connect & Probe') ]);

				var modalEl = ui.showModal(_('Authorize Target Device'), [
					formEl,
					E('div', { 'class': 'right' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'style': 'margin-right: 8px;',
							'click': function() {
								cleanup();
								ui.hideModal();
								if (onCancel) onCancel();
							}
						}, [ _('Cancel') ]),
						submitBtn
					])
				]);

				cleanup = bindModalKey(modalEl, [ 'Enter' ], function() {
					if (!submitBtn.disabled)
						submitBtn.click();
				});

				var passInput = modalEl.querySelector('input[type="password"]');
				if (passInput) passInput.focus();
			});
		}).catch(function(err) {
			showErrorModal(
				_('Target Connection Failed'),
				(err && err.message) ? err.message : String(err),
				onCancel
			);
		});
	}
});
