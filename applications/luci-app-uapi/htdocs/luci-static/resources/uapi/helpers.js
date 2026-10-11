'use strict';
'require baseclass';
'require ui';

return baseclass.extend({
	fmtTime: function (epoch) {
		if (!epoch)
			return '-';

		return new Date(epoch * 1000).toLocaleString();
	},

	badge: function (ok, yes, no) {
		if (ok)
			return E('span', { 'class': 'label success' }, [ yes || _('Yes') ]);

		return E('span', { 'class': 'label' }, [ no || _('No') ]);
	},

	warnBadge: function (text) {
		return E('span', { 'class': 'label warning' }, [ text ]);
	},

	row: function (label, value) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, [ label ]),
			E('td', { 'class': 'td left' }, [ value ])
		]);
	},

	notify: function (text, type) {
		ui.addNotification(null, E('p', {}, [ text ]), type);
	}
});
