'use strict';
'require baseclass';
'require ui';
'require remote-target.profiles as profiles';
'require remote-target.state as state';
'require remote-target.uci as uciProxy';
'require remote-target.transfer as transferProxy';
'require remote-target.ubus as ubusProxy';

return baseclass.extend({
	install: function(controller) {
		var self = controller;
		state.init(controller);

		window.addEventListener('beforeunload', function() {
			self.isSwitching = true;
		});

		window.addEventListener('pageshow', function(ev) {
			if (ev.persisted)
				self.isSwitching = false;
		});

		var origAddNotification = ui.addNotification;
		ui.addNotification = function(title, children) {
			if (self.isSwitching) {
				var msg = (typeof children === 'string') ? children
					: (children && children.textContent) ? children.textContent
					: Array.isArray(children) ? children.map(function(c) {
						return (typeof c === 'string') ? c : (c && c.textContent) || '';
					}).join(' ') : '';

				if (/XHR request aborted by browser/i.test(msg))
					return null;
			}
			return origAddNotification.apply(ui, arguments);
		};

		document.addEventListener('click', function(ev) {
			var link = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
			if (!link || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey)
				return;

			var href = link.getAttribute('href') || '';
			if (href && href.charAt(0) !== '#' && link.target !== '_blank')
				profiles.abortPendingRequests();
		}, true);

		uciProxy.install(controller);
		transferProxy.install(controller);
		ubusProxy.install(controller);

		var origAwaitReconnect = ui.awaitReconnect;
		ui.awaitReconnect = function() {
			var target = self.getActiveTarget();
			if (!target)
				return origAwaitReconnect.apply(ui, arguments);

			var hosts = Array.prototype.slice.call(arguments);
			var hasFallbackHosts = hosts.some(function(h) {
				return h && h !== window.location.host;
			});

			var showReconnectFallback = function(reasonText) {
				if (self.isSwitching)
					return;

				var targetLabel = (target.user || 'root') + '@' + target.ip;
				var switchLocalBtn = E('button', {
					'class': 'btn cbi-button cbi-button-action important',
					'click': function() {
						self.isSwitching = true;
						profiles.setActiveTarget(null);
					}
				}, [ _('Switch to Local Host') ]);

				ui.showModal(_('Target Reconnection Required'), [
					E('p', {}, [ reasonText ]),
					E('p', {}, [
						_('Switch back to the local host and re-select or enter %s in the target selector to verify and authorize it again.').format(targetLabel)
					]),
					E('div', { 'class': 'right' }, [ switchLocalBtn ])
				]);

				switchLocalBtn.focus();
			};

			if (hasFallbackHosts && !transferProxy.wasAccessPreservedForUpgrade()) {
				window.setTimeout(function() {
					showReconnectFallback(
						_('The target device (%s) is rebooting with reset or restored configuration. Its SSH authorized keys or IP address may have changed, so automatic SSH reconnection has been stopped.').format(target.ip)
					);
				}, 3000);
				return;
			}

			var progress = ui.createReconnectProgress ? ui.createReconnectProgress() : null;
			var sawOffline = false;
			var attempts = 0;
			var MAX_ATTEMPTS = 40;
			var markOffline = function() {
				sawOffline = true;
				if (progress)
					progress.setDisconnected();
			};

			var scheduleNext = function() {
				if (self.isSwitching) {
					if (progress)
						progress.stop();
					return;
				}

				if (attempts >= MAX_ATTEMPTS) {
					if (progress)
						progress.stop();
					showReconnectFallback(
						_('Timed out waiting for %s to reconnect over SSH after reboot.').format(target.ip)
					);
					return;
				}

				window.setTimeout(checkTarget, 3000);
			};

			var checkTarget = function() {
				if (self.isSwitching) {
					if (progress)
						progress.stop();
					return;
				}

				attempts++;
				ubusProxy.callHwCall(
					target.ip,
					target.user || 'root',
					'system',
					'board',
					'{}',
					!!target.legacy_rsa
				).then(function(res) {
					if (res && typeof res === 'object' && !res._unreachable && res.release) {
						if (sawOffline || attempts >= 6) {
							if (progress)
								progress.setReconnected();
							window.setTimeout(function() {
								window.location.href = L.url('admin', 'status', 'overview');
							}, 500);
							return;
						}
					} else {
						markOffline();
					}
					scheduleNext();
				}).catch(function() {
					markOffline();
					scheduleNext();
				});
			};

			window.setTimeout(checkTarget, 3000);
		};

		var activeTarget = self.getActiveTarget();
		if (activeTarget) {
			var remoteFeatures = null;

			// Override host L.env metadata used by Attended Sysupgrade and system views
			if (L.env && typeof L.env === 'object') {
				if (activeTarget.model_id)
					L.env.board = activeTarget.model_id;
				if (activeTarget.release)
					L.env.version = activeTarget.release;
				if (activeTarget.target)
					L.env.target = activeTarget.target;
			}

			if (typeof L.hasSystemFeature === 'function') {
				var origHasSystemFeature = L.hasSystemFeature;
				L.hasSystemFeature = function(feature, subfeature) {
					if (remoteFeatures !== null) {
						var val = remoteFeatures[feature];
						if (subfeature !== undefined)
							return Boolean(val && typeof val === 'object' && val[subfeature]);
						return Boolean(val);
					}
					if (feature === 'wifi')
						return true;
					return origHasSystemFeature.apply(this, arguments);
				};
			}

			try {
				for (var k in sessionStorage) {
					if (k.indexOf('features') !== -1)
						sessionStorage.removeItem(k);
				}
			} catch (e) {}

			var callHwCallCached = function(obj, method) {
				var label = obj + '.' + method;
				var ttl = state.STATIC_HW_CALLS[label] ? 30000 : 4000;
				var cacheKey = 'hw:' + activeTarget.ip + ':' + label + ':{}';
				return state.cachedRemoteCall(cacheKey, label, function() {
					return ubusProxy.callHwCall(activeTarget.ip, activeTarget.user || 'root', obj, method, '{}', !!activeTarget.legacy_rsa);
				}, ttl);
			};

			if (window.location.pathname.indexOf('/admin/system/flash') !== -1) {
				callHwCallCached('system', 'info').then(function(info) {
					var totalMem = info && info.memory && info.memory.total;
					var isLowMem = (typeof totalMem === 'number' && totalMem > 0 && totalMem <= 67108864);
					transferProxy.injectFlashRamOption(isLowMem);
				});
			}

			// Fetch actual hardware feature flags and full board release info from the remote target
			var featuresReady = callHwCallCached('luci', 'getFeatures').then(function(feats) {
				if (feats && typeof feats === 'object')
					remoteFeatures = feats;
			}).catch(function() {});

			callHwCallCached('system', 'board').then(function(board) {
				if (board && typeof board === 'object' && L.env) {
					if (board.board_name)
						L.env.board = board.board_name;
					if (board.release && typeof board.release === 'object') {
						if (board.release.version)
							L.env.version = board.release.version;
						if (board.release.revision)
							L.env.revision = board.release.revision;
						if (board.release.target)
							L.env.target = board.release.target;
						if (board.release.distribution)
							L.env.distribution = board.release.distribution;
					}
				}
			});

			L.require('network').then(function(net) {
				if (net && typeof net.flushCache === 'function')
					net.flushCache();
				if (net && typeof net.getWifiDevices === 'function') {
					var origGetWifiDevices = net.getWifiDevices;
					net.getWifiDevices = function() {
						var selfNet = this, args = arguments;
						return featuresReady.then(function() {
							return origGetWifiDevices.apply(selfNet, args);
						});
					};
				}
			});
		}
	}
});
