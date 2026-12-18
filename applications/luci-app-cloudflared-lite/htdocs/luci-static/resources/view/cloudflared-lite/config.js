/*
 * This is free software, licensed under the Apache License, Version 2.0
 * Copyright (C) 2024 Hilman Maulana <hilman0.0maulana@gmail.com>
 * Copyright (C) 2026 Liao Ying
 */

'use strict';
'require form';
'require rpc';
'require view';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

function getServiceStatus() {
	return L.resolveDefault(callServiceList('cloudflared'), {}).then(function(res) {
		var isRunning = false;
		try {
			isRunning = res['cloudflared']['instances']['cloudflared']['running'];
		} catch (ignored) {}
		return isRunning;
	});
}

return view.extend({
	load: function() {
		return Promise.all([getServiceStatus()]);
	},
	render: function(data) {
		let isRunning = data[0];
		let m, s, o;

		m = new form.Map('cloudflared', _('Cloudflare Tunnel'));

		s = m.section(form.NamedSection, 'config', 'cloudflared');

		o = s.option(form.DummyValue, '_status', _('Status'));
		o.rawhtml = true;
		o.cfgvalue = function(section_id) {
			var span = '<b><span style="color:%s">%s</span></b>';
			return isRunning ? String.format(span, 'green', _('Running')) : String.format(span, 'red', _('Not Running'));
		};

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;

		o = s.option(form.TextValue, 'token', _('Token'));
		o.optional = true;
		o.rmempty = false;
		o.monospace = true;
		o.rows = 8;
		o.cols = 50;
		o.wrap = 'soft';

		return m.render();
	}
});
