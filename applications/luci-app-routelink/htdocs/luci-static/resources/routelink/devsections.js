'use strict';
'require baseclass';
'require uci';

/*
 * The "device" sections of /etc/config/routelink hold one device each and are edited on two
 * pages: push messages (watch, arrive, leave, leave_after, trusted) and Home Assistant (ha).
 * Each page lists the devices that have one of its own options, removing a row there clears
 * only those options, and sections for the same MAC address are merged into one on saving.
 */

var OWN = {
	notify: [ 'watch', 'arrive', 'leave', 'leave_after', 'trusted' ],
	ha: [ 'ha' ]
};

function hasAny(sid, opts) {
	return opts.some(function(o) { return uci.get('routelink', sid, o) != null; });
}

/* later sections win option by option: a row just added on a page comes last */
function merge() {
	var first = {};
	uci.sections('routelink', 'device').forEach(function(s) {
		var mac = String(s.mac || '').toUpperCase();
		if (!mac)
			return;
		if (!first[mac]) {
			first[mac] = s['.name'];
			return;
		}
		for (var k in s)
			if (k.charAt(0) !== '.' && k !== 'mac')
				uci.set('routelink', first[mac], k, s[k]);
		uci.remove('routelink', s['.name']);
	});
}

function mergeOnSave(map) {
	var save = map.save;
	map.save = function(cb, silent) {
		return save.call(this, function() {
			return Promise.resolve(cb ? cb() : null).then(merge);
		}, silent);
	};
}

return baseclass.extend({
	/* page: 'notify' or 'ha'; section: the GridSection of type device on that page's map */
	setup: function(map, section, page) {
		var own = OWN[page], other = OWN[page === 'ha' ? 'notify' : 'ha'];

		section.filter = function(sid) {
			/* a device with neither page's options (all flags off) stays on the notify page */
			return hasAny(sid, own) || (page === 'notify' && !hasAny(sid, other));
		};

		section.handleRemove = function(sid) {
			if (hasAny(sid, other))
				own.forEach(function(o) { uci.unset('routelink', sid, o); });
			else
				uci.remove('routelink', sid);
			return map.save(null, true);
		};

		section.addModalOptions = function(s) {
			mergeOnSave(s.map);
		};

		mergeOnSave(map);
	}
});
