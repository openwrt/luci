'use strict';
'require baseclass';
'require ui';
'require remote-target.profiles as profiles';
'require remote-target.discovery as discovery';

function ensureRemoteTargetStyles() {
	if (document.getElementById('remote-target-style'))
		return;

	var style = document.createElement('style');
	style.id = 'remote-target-style';
	style.textContent = [
		'html[data-remote-target="1"] #indicators .cbi-dropdown.remote-target-dropdown {',
		'	background: var(--fs-warn-base, var(--warn-color-high, #f0ad4e)) !important;',
		'	color: var(--fs-on-warn, #fff) !important;',
		'	border-color: var(--fs-warn-base, var(--warn-color-medium, #eea236)) !important;',
		'	text-transform: none;',
		'}',
		'html[data-remote-target="1"] #indicators .cbi-dropdown.remote-target-dropdown input {',
		'	background: transparent !important;',
		'	color: inherit !important;',
		'	border-color: transparent !important;',
		'	text-transform: none;',
		'	font-weight: bold;',
		'}',
		'html[data-remote-target="1"] #indicators .cbi-dropdown.remote-target-dropdown > ul.dropdown {',
		'	color: var(--fs-text, var(--text-color-high, #333));',
		'	text-shadow: none;',
		'}',
		'html[data-remote-target="1"] #indicators .cbi-dropdown.remote-target-dropdown > ul.dropdown > li {',
		'	background: var(--fs-surface, inherit);',
		'	color: var(--fs-text, inherit);',
		'}',
		'html[data-remote-target="1"] header,',
		'html[data-remote-target="1"] header > .fill {',
		'	background: #9a3412 !important;',
		'	border-bottom: 2px solid #f59e0b !important;',
		'}',
		'html[data-remote-target="1"] nav.fs-sidebar {',
		'	background-color: color-mix(in srgb, var(--fs-warn-base, #f0ad4e) 14%, var(--fs-surface, #ffffff)) !important;',
		'	border-right: 2px solid var(--fs-warn-base, #f59e0b) !important;',
		'}'
	].join('\n');

	document.head.appendChild(style);
}

function syncRemoteTargetThemeState(isRemote) {
	ensureRemoteTargetStyles();

	if (isRemote) {
		document.documentElement.setAttribute('data-remote-target', '1');
	} else {
		document.documentElement.removeAttribute('data-remote-target');
	}
}

return baseclass.extend({
	switcherCombo: null,
	isResetting: false,
	isUserTyping: false,

	resetSelection: function() {
		this.isUserTyping = false;
		var target = profiles.getActiveTarget();
		syncRemoteTargetThemeState(!!target);
		if (!this.switcherCombo)
			return;

		if (target) {
			var activeUser = target.user || 'root';
			var label = target.name || target.model_name || target.ip;
			var display = (label !== target.ip)
				? '%s@%s (%s)'.format(activeUser, label, target.ip)
				: '%s@%s'.format(activeUser, target.ip);

			if (this.switcherCombo.choices && !this.switcherCombo.choices[target.ip]) {
				var entry = {};
				entry[target.ip] = display;
				this.switcherCombo.addChoices([ target.ip ], entry);
			}
		}

		this.isResetting = true;
		try {
			this.switcherCombo.setValue(target ? target.ip : '__local__');
		} finally {
			this.isResetting = false;
		}
	},

	applyHeaderStyle: function(target, onFilterUI) {
		syncRemoteTargetThemeState(!!target);

		var brand = document.querySelector('header .brand, nav.fs-sidebar .brand, .fs-brand');
		if (brand && target) {
			var origBrand = brand.textContent.trim();
			if (origBrand.indexOf('[REMOTE]') !== 0)
				brand.textContent = '[REMOTE] ' + origBrand;

			brand.title = _('Managing remote target %s (%s) — Local host untouched').format(
				target.model_name || target.name || 'Remote Device',
				target.ip
			);
		}

		if (onFilterUI)
			onFilterUI(target);
	},

	render: function(onFilterUI) {
		var self = this;
		var indicators = document.querySelector('#indicators') || document.querySelector('header .pull-right');
		if (!indicators)
			return;

		var target = profiles.getActiveTarget();

		if (!target) {
			var rwLink = document.querySelector('#topmenu a[href*="/admin/network/wireless"], .nav a[href*="/admin/network/wireless"], #mainmenu a[href*="/admin/network/wireless"]');
			if (rwLink && rwLink.closest('li'))
				rwLink.closest('li').style.display = 'none';
		}

		var sshDevices = profiles.getCachedDevices() || [];
		var cachedMap = profiles.buildChoicesMap(sshDevices);

		var choices = Object.assign({ '__local__': _('Host: Local') }, cachedMap.choices);

		if (target) {
			var activeUser = target.user || 'root';
			var activeLabel = target.name || target.model_name || target.ip;
			choices[target.ip] = (activeLabel !== target.ip)
				? '%s@%s (%s)'.format(activeUser, activeLabel, target.ip)
				: '%s@%s'.format(activeUser, target.ip);
		}

		var currentValue = target ? target.ip : '__local__';

		var ipCombo = new ui.Combobox(currentValue, choices, {
			placeholder: _('Local or user@ip...'),
			custom_placeholder: _('user@ip...'),
			create: true
		});
		ipCombo.options.optional = false;
		this.switcherCombo = ipCombo;

		var probingIp = null;
		var handleSelect = function(val) {
			if (self.isResetting)
				return;

			val = (val || '').trim();
			if (!val)
				return;

			if (val === '__local__' || val === _('Host: Local')) {
				if (target)
					profiles.setActiveTarget(null);
				return;
			}

			var defaultUser = profiles.getDefaultUser();
			var explicitUser = null;
			var ip = val;
			var atIdx = val.indexOf('@');
			if (atIdx > 0) {
				explicitUser = val.slice(0, atIdx).trim() || defaultUser;
				ip = val.slice(atIdx + 1).trim();
			}

			if (ip.charAt(0) === '[' && ip.charAt(ip.length - 1) === ']')
				ip = ip.slice(1, -1).trim();

			if (!ip)
				return;

			var latestDevices = profiles.getCachedDevices() || sshDevices;
			var matched = latestDevices.find(function(d) { return d.ip === ip; });
			var user = explicitUser || (matched && matched.user) || defaultUser;
			var probeKey = user + '@' + ip;

			if ((target && target.ip === ip && (target.user || defaultUser) === user) || probingIp === probeKey)
				return;

			probingIp = probeKey;
			window.setTimeout(function() { probingIp = null; }, 500);

			if (isDiscovering) {
				profiles.abortPendingRequests();
				sessionStorage.removeItem('remote_target_last_scan');
				window.setTimeout(function() {
					profiles.isSwitching = false;
				}, 0);
			}

			discovery.runProbe(ip, user, matched && matched.hostname, matched && matched.legacy_rsa, function() {
				self.resetSelection();
			});
		};

		var comboEl = ipCombo.render();
		comboEl.classList.add('remote-target-dropdown');
		syncRemoteTargetThemeState(!!profiles.getActiveTarget());

		var inputEl = comboEl.querySelector('input');
		if (inputEl) {
			inputEl.addEventListener('input', function() {
				self.isUserTyping = true;
			});
			inputEl.style.height = '1.8em';
			inputEl.style.lineHeight = '1.4';
			inputEl.style.fontSize = '0.85em';
			inputEl.style.padding = '1px 6px';

			inputEl.addEventListener('focus', function() {
				inputEl.select();
			});

			inputEl.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					ev.stopPropagation();
					handleSelect(inputEl.value);
				}
			});
		}

		comboEl.addEventListener('cbi-dropdown-change', function() {
			handleSelect(ipCombo.getValue());
		});

		indicators.insertBefore(comboEl, indicators.firstChild);

		if (target) {
			this.applyHeaderStyle(target, onFilterUI);

			var menuRoot = document.querySelector('header, #mainmenu');
			if (menuRoot && typeof MutationObserver !== 'undefined') {
				var obs = new MutationObserver(function() {
					if (document.querySelector('#topmenu a, #mainmenu a, .nav a')) {
						if (onFilterUI)
							onFilterUI(target);
						obs.disconnect();
					}
				});
				obs.observe(menuRoot, { childList: true, subtree: true });
			}
		}

		var isDiscovering = false;
		var lastDiscoverAt = 0;
		var pausedPoll = false;

		var triggerDiscover = function() {
			var now = Date.now();
			if (isDiscovering || (now - lastDiscoverAt) < 15000)
				return;

			isDiscovering = true;
			lastDiscoverAt = now;
			discovery.refreshNeighbors(
				profiles.getCachedDevices() || sshDevices,
				function(freshDevices) {
					if (self.isUserTyping || profiles.isSwitching)
						return;

					var wasOpen = comboEl.classList.contains('open') || (document.activeElement === inputEl);
					var freshMap = profiles.buildChoicesMap(freshDevices);
					var allKeys = ['__local__'].concat(freshMap.keys);
					var allChoices = Object.assign({ '__local__': _('Host: Local') }, freshMap.choices);

					if (typeof ipCombo.clearChoices === 'function') {
						ipCombo.clearChoices();
					} else if (ipCombo.choices) {
						ipCombo.choices = {};
						var listEl = ipCombo.node && ipCombo.node.querySelector('ul.dropdown');
						if (listEl) listEl.innerHTML = '';
					}

					ipCombo.addChoices(allKeys, allChoices);
					self.resetSelection();

					if (wasOpen && !profiles.isSwitching) {
						if (typeof ipCombo.openDropdown === 'function') {
							ipCombo.openDropdown();
						} else {
							comboEl.classList.add('open');
							if (inputEl)
								inputEl.focus();
						}
					}
				}
			).finally(function() {
				isDiscovering = false;
			});
		};

		var syncPollWithDropdown = function() {
			var isOpen = comboEl.classList.contains('open');
			if (isOpen) {
				if (!pausedPoll && L.Poll && typeof L.Poll.stop === 'function') {
					L.Poll.stop();
					pausedPoll = true;
				}
				triggerDiscover();
			} else {
				self.isUserTyping = false;
				if (pausedPoll && !profiles.isSwitching) {
					pausedPoll = false;
 				if (L.Poll && typeof L.Poll.start === 'function')
						L.Poll.start();
				}
			}
		};

		if (typeof MutationObserver !== 'undefined') {
			var dropdownObs = new MutationObserver(syncPollWithDropdown);
			dropdownObs.observe(comboEl, { attributes: true, attributeFilter: ['class'] });
		}

		comboEl.addEventListener('focus', triggerDiscover, true);
		comboEl.addEventListener('mousedown', triggerDiscover, true);
	}
});
