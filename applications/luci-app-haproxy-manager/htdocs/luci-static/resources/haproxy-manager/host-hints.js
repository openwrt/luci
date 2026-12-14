'use strict';
'require baseclass';
'require rpc';

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} },
	reject: true
});

return baseclass.extend({
	load: function() {
		return callHostHints().then(function(hosts) {
			var values = new Map();
			Object.keys(hosts).forEach(function(mac) {
				var host = hosts[mac];
				var label = host.name || mac;
				L.toArray(host.ipaddrs || host.ipv4).concat(L.toArray(host.ip6addrs || host.ipv6)).forEach(function(ip) {
					values.set(ip, '%s (%s)'.format(label, ip));
				});
			});
			return Array.from(values).sort(function(a, b) { return L.naturalCompare(a[1], b[1]); });
		}).catch(function() { return []; });
	},

	widget: function(value, hints, id) {
		var list = id + '-choices';
		var input = E('input', { 'id': id, 'type': 'text', 'class': 'cbi-input-text',
			'value': value || '', 'placeholder': '192.168.1.10', 'list': hints.length ? list : null,
			'autocomplete': 'off', 'spellcheck': 'false' });
		return {
			getValue: function() { return input.value.trim(); },
			render: function() {
				if (!hints.length)
					return input;
				return E('div', { 'class': 'hm-host-field' }, [ input,
					E('datalist', { 'id': list }, hints.map(function(pair) {
						return E('option', { 'value': pair[0], 'label': pair[1] });
					}))
				]);
			}
		};
	}
});
