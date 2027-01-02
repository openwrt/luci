'use strict';
'require baseclass';
'require ui';
'require remote-target.proxy as proxy';
'require remote-target.profiles as profiles';
'require remote-target.switcher as switcher';
'require remote-target.uci as uciProxy';

function isMenuFeatureEnabled(href, target, feat) {
	if (!profiles.isPathAllowedForTarget(href, target))
		return false;

	if (!feat || !Array.isArray(feat.configs))
		return true;

	var hasCfg = {};
	feat.configs.forEach(function(c) { hasCfg[c] = true; });

	if ((href.indexOf('/admin/network/wireless') !== -1 || href.indexOf('/admin/network/remote-wireless') !== -1) && !hasCfg['wireless'])
		return false;
	if (href.indexOf('/admin/network/firewall') !== -1 && !hasCfg['firewall'] && !feat.hasFirewallEngine)
		return false;
	if (href.indexOf('/admin/status/nftables') !== -1 && (!hasCfg['firewall'] || feat.hasNftJson === false))
		return false;
	if (href.indexOf('/admin/network/dhcp') !== -1 && !hasCfg['dhcp'])
		return false;
	if (href.indexOf('/admin/system/mounts') !== -1 && !hasCfg['fstab'])
		return false;
	if ((href.indexOf('/admin/system/package-manager') !== -1 || href.indexOf('/admin/system/plugins') !== -1) && feat.hasPkgMgr === false)
		return false;

	return true;
}

function pruneMenuTree(children, basePath, target, feat) {
	if (!children || typeof children !== 'object')
		return;

	Object.keys(children).forEach(function(key) {
		var node = children[key];
		if (!node || typeof node !== 'object')
			return;

		var fullPath = basePath + '/' + key;
		if (node.children && typeof node.children === 'object') {
			pruneMenuTree(node.children, fullPath, target, feat);
			if (!Object.keys(node.children).length && !node.action)
				delete children[key];
		} else if (!isMenuFeatureEnabled(fullPath, target, feat)) {
			delete children[key];
		}
	});
}

function applyMenuDom(target, feat) {
	var containers = document.querySelectorAll('#topmenu, #mainmenu, #tabmenu');
	if (!containers.length)
		return;

	var hasCfg = {};
	if (feat && Array.isArray(feat.configs))
		feat.configs.forEach(function(c) { hasCfg[c] = true; });

	containers.forEach(function(root) {
		var netLink = root.querySelector('a[href*="/admin/network/network"]');
		var wifiLink = root.querySelector('a[href*="/admin/network/wireless"], a[href*="/admin/network/remote-wireless"]');

		if (hasCfg['wireless'] && netLink && !wifiLink) {
			var netLi = netLink.closest('li');
			if (netLi && netLi.parentNode) {
				netLi.parentNode.insertBefore(
					E('li', {}, [ E('a', { 'href': L.url('admin/network/remote-wireless') }, [ _('Wireless') ]) ]),
					netLi.nextSibling
				);
			}
		}

		root.querySelectorAll('a[href]').forEach(function(link) {
			var href = link.getAttribute('href') || '';
			if (!href || href === '#')
				return;

			var li = link.closest('li');
			if (li)
				li.style.display = isMenuFeatureEnabled(href, target, feat) ? '' : 'none';
		});

		root.querySelectorAll(':scope > li').forEach(function(topLi) {
			var subItems = topLi.querySelectorAll('ul li');
			if (subItems.length > 0) {
				var anyVisible = Array.from(subItems).some(function(sub) {
					return sub.style.display !== 'none';
				});
				topLi.style.display = anyVisible ? '' : 'none';
			}
		});
	});
}

function findMenuNode(tree, segments) {
	var node = tree;
	for (var i = 0; i < segments.length; i++) {
		if (!node || !node.children || !node.children[segments[i]])
			return null;
		node = node.children[segments[i]];
	}
	return node;
}

function hasMenuPrefix(tree, segments) {
	for (var len = segments.length; len >= 2; len--) {
		var node = findMenuNode(tree, segments.slice(0, len));
		if (node && (node.action || (node.children && Object.keys(node.children).length > 0)))
			return true;
	}
	return false;
}

return baseclass.extend({
	get isSwitching() {
		return profiles.isSwitching;
	},

	set isSwitching(val) {
		profiles.isSwitching = !!val;
	},

	getActiveTarget: function() {
		return profiles.getActiveTarget();
	},

	setActiveTarget: function(profile) {
		profiles.setActiveTarget(profile);
	},

	__init__: function() {
		if (!this.getActiveTarget() && ui.menu && typeof ui.menu.load === 'function') {
			var relPath = window.location.pathname.replace(/^.*\/cgi-bin\/luci\/?/, '').replace(/^\/+|\/+$/g, '');
			var segments = relPath ? relPath.split('/') : [];
			if (segments.length >= 2) {
				ui.menu.load().then(L.bind(function(tree) {
					if (this.getActiveTarget())
						return;
					var isRemoteOnly = segments.some(function(seg) { return seg.indexOf('remote-') === 0; });
					if (isRemoteOnly || !hasMenuPrefix(tree, segments)) {
						this.isSwitching = true;
						var dest = findMenuNode(tree, ['admin', 'dashboard'])
							? L.url('admin', 'dashboard')
							: L.url('admin', 'status', 'overview');
						window.location.replace(dest);
					}
				}, this)).catch(function() {});
			}
		}

		proxy.install(this);

		var initUI = L.bind(function() {
			switcher.render(L.bind(this.filterSimulationUI, this));
			this.checkInstallOpenSshHint();
		}, this);

		if (document.readyState === 'loading')
			document.addEventListener('DOMContentLoaded', initUI);
		else
			initUI();
	},

	checkInstallOpenSshHint: function() {
		if (window.location.hash !== '#install-openssh')
			return;

		ui.addNotification(_('Enable Legacy SSH Support (ssh-rsa)'), E('div', {}, [
			E('p', {}, _('To manage legacy OpenWrt targets with this router:')),
			E('ol', {}, [
				E('li', {}, [ _('Click '), E('strong', {}, _('Update lists...')), _(' if no packages are shown yet.') ]),
				E('li', {}, [ _('Search for '), E('code', {}, 'openssh'), _(' and install '), E('code', {}, 'openssh-client'), _(' and '), E('code', {}, 'openssh-keygen'), '.' ])
			])
		]), 'info');
	},

	filterSimulationUI: function(target) {
		var currentPath = window.location.pathname;
		if (!profiles.isPathAllowedForTarget(currentPath, target)) {
			this.isSwitching = true;
			if (L.Poll && typeof L.Poll.stop === 'function')
				L.Poll.stop();
			window.location.replace(profiles.getLandingUrl());
			return;
		}

		var targetName = target.hostname || target.name || target.ip;
		if (targetName) {
			var brandEl = document.querySelector('header .brand, .navbar-brand, a.brand');
			if (brandEl)
				brandEl.textContent = targetName;

			if (document.title)
				document.title = document.title.replace(/^[^-]+/, targetName + ' ');
		}

		var featCacheKey = 'rt_features:' + target.ip;
		var cachedFeat = null;
		try {
			var raw = sessionStorage.getItem(featCacheKey);
			if (raw) {
				var parsed = JSON.parse(raw);
				if (parsed && Array.isArray(parsed.configs) && typeof parsed.hasFirewallEngine === 'boolean')
					cachedFeat = parsed;
			}
		} catch (e) {}

		var syncAll = L.bind(function(feat) {
			if (!isMenuFeatureEnabled(window.location.pathname, target, feat)) {
				this.isSwitching = true;
				if (L.Poll && typeof L.Poll.stop === 'function')
					L.Poll.stop();
				window.location.replace(profiles.getLandingUrl());
				return;
			}
			applyMenuDom(target, feat);
			if (ui.menu && typeof ui.menu.load === 'function') {
				ui.menu.load().then(function(tree) {
					var admin = tree && tree.children && tree.children.admin && tree.children.admin.children;
					if (admin)
						pruneMenuTree(admin, '/admin', target, feat);
				}).catch(function() {});
			}
		}, this);

		if (cachedFeat && Array.isArray(cachedFeat.configs) && cachedFeat.configs.length > 0) {
			syncAll(cachedFeat);
		} else {
			applyMenuDom(target, null);
			uciProxy.getTargetFeatures(target).then(function(feat) {
				if (feat && Array.isArray(feat.configs) && feat.configs.length > 0)
					try { sessionStorage.setItem(featCacheKey, JSON.stringify(feat)); } catch (e) {}
				syncAll(feat);
			}).catch(function() {});
		}
	}
});
