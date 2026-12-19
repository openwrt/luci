'use strict';
'require baseclass';

var DEVICES_STORAGE_KEY = 'luci_target_devices_cache';
var USERS_STORAGE_KEY = 'luci_target_users_cache';
var ACTIVE_PROFILE_KEY = 'luci_target_profile';

return baseclass.extend({
	isSwitching: false,

	getUsedUsers: function() {
		try {
			var list = JSON.parse(localStorage.getItem(USERS_STORAGE_KEY));
			return Array.isArray(list) ? list : [];
		} catch (e) {
			return [];
		}
	},

	recordUsedUser: function(user, ip) {
		var u = (user || '').trim();
		if (!u)
			return;
		var users = this.getUsedUsers();
		if (users.indexOf(u) === -1) {
			users.push(u);
			try {
				localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
			} catch (e) {}
		}

		if (ip) {
			var cached = this.getCachedDevices();
			var idx = cached.findIndex(function(d) { return d && d.ip === ip; });
			if (idx >= 0) {
				cached[idx] = Object.assign({}, cached[idx], { user: u });
				this.setCachedDevices(cached);
			}
		}
	},

	getDefaultUser: function() {
		var users = this.getUsedUsers();
		return (users.length === 1) ? users[0] : 'root';
	},

	getLandingUrl: function() {
		var hasDashboard = !!document.querySelector('#topmenu a[href*="/admin/dashboard"], .nav a[href*="/admin/dashboard"], #mainmenu a[href*="/admin/dashboard"]');
		return hasDashboard ? L.url('admin', 'dashboard') : L.url('admin', 'system', 'system');
	},

	getCachedDevices: function() {
		try {
			return JSON.parse(localStorage.getItem(DEVICES_STORAGE_KEY)) || [];
		} catch (e) {
			return [];
		}
	},

	setCachedDevices: function(devices) {
		try {
			localStorage.setItem(DEVICES_STORAGE_KEY, JSON.stringify(devices || []));
		} catch (e) {}
	},

	buildChoicesMap: function(devices) {
		var keys = [];
		var choices = {};
		(devices || []).forEach(function(dev) {
			keys.push(dev.ip);
			var label = dev.hostname
				? '%s (%s)'.format(dev.hostname, dev.ip)
				: dev.ip;

			choices[dev.ip] = dev.user
				? '%s@%s'.format(dev.user, label)
				: label;
		});
		return { keys: keys, choices: choices };
	},

	getActiveTarget: function() {
		try {
			return JSON.parse(sessionStorage.getItem(ACTIVE_PROFILE_KEY));
		} catch (e) {
			return null;
		}
	},

	isLegacyTarget: function(target) {
		if (!target)
			return false;
		var majorVer = parseInt(String(target.release || '').replace(/^[^0-9]+/, ''), 10);
		return !!target.legacy_rsa || (!isNaN(majorVer) && majorVer < 21);
	},

	isPathAllowedForTarget: function(path, target) {
		var allowedPaths = [
			'/admin/dashboard',
			'/admin/network/dhcp',
			'/admin/network/diagnostics',
			'/admin/network/firewall',
			'/admin/network/hosts',
			'/admin/network/remote-wireless',
			'/admin/network/routes',
			'/admin/network/wireless',
			'/admin/status/logs',
			'/admin/system/admin',
			'/admin/system/attendedsysupgrade',
			'/admin/status/connections',
			'/admin/system/crontab',
			'/admin/system/flash',
			'/admin/system/leds',
			'/admin/system/mounts',
			'/admin/status/overview',
			'/admin/status/processes',
			'/admin/status/realtime',
			'/admin/system/reboot',
			'/admin/status/routes',
			'/admin/system/startup',
			'/admin/system/system'
		];

		if (this.isLegacyTarget(target)) {
			allowedPaths.push('/admin/network/switch');
		} else {
			allowedPaths.push(
				'/admin/system/plugins',
				'/admin/system/package-manager',
				'/admin/network/network'
			);
		}

		return allowedPaths.some(function(p) {
			return path.indexOf(p) !== -1;
		});
	},

	abortPendingRequests: function() {
		this.isSwitching = true;

		if (L.Poll && typeof L.Poll.stop === 'function')
			L.Poll.stop();

		if (L.Request && Array.isArray(L.Request.requests)) {
			L.Request.requests.slice().forEach(function(req) {
				try {
					if (req && req.xhr && typeof req.xhr.abort === 'function')
						req.xhr.abort();
				} catch (e) {}
			});
		}
	},

	setActiveTarget: function(profile) {
		this.abortPendingRequests();

		if (profile) {
			sessionStorage.setItem(ACTIVE_PROFILE_KEY, JSON.stringify(profile));

			var cached = this.getCachedDevices();
			var idx = cached.findIndex(function(d) { return d && d.ip === profile.ip; });
			var entry = {
				ip: profile.ip,
				mac: (idx >= 0 && cached[idx].mac) ? cached[idx].mac : '',
				hostname: profile.hostname || ((idx >= 0 && cached[idx].hostname) ? cached[idx].hostname : ''),
				user: profile.user || 'root',
				legacy_rsa: !!profile.legacy_rsa,
				ssh: true
			};

			if (idx >= 0)
				cached[idx] = Object.assign({}, cached[idx], entry);
			else
				cached.push(entry);

			this.setCachedDevices(cached);
		} else {
			sessionStorage.removeItem(ACTIVE_PROFILE_KEY);
		}

		if (L.env && L.env.features) {
			L.env.features.wifi = profile ? true : false;
		}

		var currentPath = window.location.pathname;
		if (profile) {
			if (currentPath.indexOf('/admin/network/wireless') !== -1) {
				window.location.replace(L.url('admin', 'network', 'remote-wireless'));
			} else if (!this.isPathAllowedForTarget(currentPath, profile)) {
				window.location.replace(this.getLandingUrl());
			} else {
				window.location.reload();
			}
		} else if (currentPath.indexOf('/admin/network/remote-wireless') !== -1) {
			var hasLocalWifi = !!document.querySelector('#topmenu a[href*="/admin/network/wireless"], .nav a[href*="/admin/network/wireless"], #mainmenu a[href*="/admin/network/wireless"]');
			window.location.replace(hasLocalWifi ? L.url('admin', 'network', 'wireless') : this.getLandingUrl());
		} else {
			window.location.reload();
		}
	}
});
