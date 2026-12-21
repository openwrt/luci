'use strict';
'require view';
'require form';
'require rpc';
'require uci';

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

function getServiceStatus() {
	return L.resolveDefault(callServiceList('frpc'), {}).then(function (res) {
		var isRunning = false;
		try {
			isRunning = res['frpc']['instances']['instance1']['running'];
		} catch (e) { }
		return isRunning;
	});
}

function renderStatus(isRunning) {
	var spanTemp = '<em><span style="color:%s"><strong>frpc %s</strong></span></em>';
	if (isRunning)
		return String.format(spanTemp, 'green', _('Running'));
	else
		return String.format(spanTemp, 'red', _('Not Running'));
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('frpc')
		]);
	},

	render: function () {
		var m, s, o;

		m = new form.Map('frpc', _('frp Client (Lite)'));

		s = m.section(form.TypedSection);
		s.anonymous = true;
		s.render = function () {
			return L.resolveDefault(getServiceStatus()).then(function (res) {
				return E('p', {}, renderStatus(res));
			});
		};

		s = m.section(form.TypedSection, 'init', _('Startup Settings'));
		s.anonymous = true;
		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;

		s = m.section(form.NamedSection, 'common', 'conf', _('Common Settings'));
		s.dynamic = true;

		o = s.option(form.Value, 'server_addr', _('Server address'));
		o.datatype = 'host';
		o.rmempty = false;

		o = s.option(form.Value, 'server_port', _('Server port'));
		o.datatype = 'port';
		o.rmempty = false;

		o = s.option(form.Value, 'token', _('Token'));
		o.password = true;

		o = s.option(form.ListValue, 'protocol', _('Protocol'));
		o.value('websocket', 'websocket');
		o.default = 'websocket';
		o.rmempty = false;

		s = m.section(form.TypedSection, 'conf', _('Proxy Settings'));
		s.anonymous = true;
		s.addremove = true;
		s.filter = function (section_id) {
			return section_id !== 'common';
		};

		o = s.option(form.Value, 'name', _('Proxy name'));
		o.rmempty = false;

		o = s.option(form.Value, 'custom_domains', _('Custom domains'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'type', _('Proxy type'));
		o.value('http', 'http');
		o.default = 'http';
		o.rmempty = false;

		o = s.option(form.Value, 'local_ip', _('Local IP'));
		o.datatype = 'ipaddr';
		o.default = '127.0.0.1';
		o.rmempty = false;

		o = s.option(form.Value, 'local_port', _('Local port'));
		o.datatype = 'port';
		o.rmempty = false;

		return m.render();
	}
});
