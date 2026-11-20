'use strict';
'require baseclass';

/*
 * LuCI requests shared modules as <name>.js?v=<luci-base version>. That address stays the same when
 * this app is upgraded, so a browser can keep an older routelink/common.js next to newer views and a
 * view then calls functions the cached module does not have. check() compares the module's apiVersion
 * with what the view needs; when it is older, it fetches the module again past the cache and reloads
 * the page, once per session so a router that really has the old file does not loop.
 */
return baseclass.extend({
	check: function(mod, name, want) {
		if ((mod && mod.apiVersion || 1) >= want)
			return Promise.resolve();

		var key = 'routelink-refresh:' + name + ':' + want;
		try {
			if (sessionStorage.getItem(key))
				return Promise.resolve();
			sessionStorage.setItem(key, '1');
		}
		catch (e) {
			return Promise.resolve();
		}

		var url = L.env.base_url + '/' + name.replace(/\./g, '/') + '.js' +
			(L.env.resource_version ? '?v=' + L.env.resource_version : '');

		return fetch(url, { cache: 'reload', credentials: 'same-origin' }).then(function() {
			location.reload();
			return new Promise(function() {});
		}, function() {});
	}
});
