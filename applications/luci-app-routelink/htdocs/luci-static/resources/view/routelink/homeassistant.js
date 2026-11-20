'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require poll';
'require routelink.common as rl';
'require routelink.cache as cache';
'require routelink.devsections as devsections';

/* Home Assistant over MQTT: the broker, which devices it gets, the connection's state. */

var TOPIC_RE = /^[^\/#+\s][^#+\s]*[^\/#+\s]$|^[^\/#+\s]$/;

return view.extend({
	load: function() {
		var self = this;
		return cache.check(rl, 'routelink.common', 2).then(function() { return self.loadData(); });
	},

	loadData: function() {
		return Promise.all([
			L.resolveDefault(rl.mqttStatus(), {}),
			L.resolveDefault(rl.devices(), []),
			uci.load('routelink')
		]).then(function(r) {
			if (!uci.get('routelink', 'mqtt'))
				uci.add('routelink', 'mqtt', 'mqtt');
			return r;
		});
	},

	statusNode: function(st) {
		if (!st || !st.enabled)
			return E('span', {}, _('Off'));
		if (st.connected)
			return E('span', { style: 'color:#2e9e44' },
				[ _('Connected since %s: %d devices, %d entities.').format(rl.formatTime(st.since), st.devices, st.entities) ]);
		if (st.last_error)
			return E('span', { style: 'color:#d9534f' },
				[ _('Not connected: %s (%s)').format(st.last_error, rl.formatTime(st.last_error_ts)) ]);
		return E('span', {}, _('Connecting…'));
	},

	refresh: function() {
		var self = this;
		return L.resolveDefault(rl.mqttStatus(), {}).then(function(st) {
			var el = document.querySelector('[data-rl-mqtt]');
			if (el)
				el.replaceChildren(self.statusNode(st));
		});
	},

	render: function(data) {
		var status = data[0], devices = data[1] || [], self = this;
		var byMac = {};
		devices.forEach(function(d) { byMac[d.mac] = d; });

		var m = new form.Map('routelink', _('Home Assistant'),
			_('The router sends its state and that of the chosen devices to an MQTT broker (such as the Mosquitto add-on of Home Assistant); Home Assistant finds them through MQTT discovery. Plain MQTT: use a broker on the LAN.'));

		var s = m.section(form.NamedSection, 'mqtt', 'mqtt', _('Broker'));
		s.addremove = false;

		var o = s.option(form.DummyValue, '_status', _('Status'));
		o.cfgvalue = function() { return ''; };
		o.render = function() {
			return E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Status')),
				E('div', { 'class': 'cbi-value-field', 'data-rl-mqtt': '' }, self.statusNode(status))
			]);
		};

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;

		o = s.option(form.Value, 'host', _('Broker address'), _('The IP address of Home Assistant (or of the broker).'));
		o.datatype = 'host';
		o.placeholder = '192.168.1.10';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			var on = this.section.formvalue(section_id, 'enabled') === '1';
			return !on || value ? true : _('Enter the broker address');
		};

		o = s.option(form.Value, 'port', _('Port'));
		o.datatype = 'port';
		o.placeholder = '1883';

		o = s.option(form.Value, 'username', _('User name'), _('A user of the broker; for the Mosquitto add-on a Home Assistant user works.'));
		o = s.option(form.Value, 'password', _('Password'));
		o.password = true;

		o = s.option(form.ListValue, 'devices', _('Devices'),
			_('Each device gets presence (home / away), its rates and today\'s use. A device\'s own setting below wins.'));
		o.value('marked', _('Trusted and watched devices'));
		o.value('watched', _('Watched devices'));
		o.value('all', _('All devices (at most 128)'));
		o.value('selected', _('Only devices set to Show below'));
		o.default = 'marked';

		o = s.option(form.Value, 'base_topic', _('Base topic'));
		o.placeholder = 'routelink';
		o.validate = function(section_id, value) {
			return !value || TOPIC_RE.test(value) ? true : _('No wildcards, spaces or leading and trailing /');
		};
		o = s.option(form.Value, 'discovery_prefix', _('Discovery prefix'), _('As set in Home Assistant\'s MQTT integration.'));
		o.placeholder = 'homeassistant';
		o.validate = function(section_id, value) {
			return !value || TOPIC_RE.test(value) ? true : _('No wildcards, spaces or leading and trailing /');
		};
		o = s.option(form.Value, 'node_id', _('Router ID'),
			_('Empty: from the LAN\'s MAC address. Changing it makes Home Assistant see a new router.'));
		o.datatype = 'and(minlength(1),maxlength(23))';
		o.validate = function(section_id, value) {
			return !value || /^[a-z0-9_-]+$/.test(value) ? true : _('Lowercase letters, digits, _ and - only');
		};

		s = m.section(form.GridSection, 'device', _('Devices in Home Assistant'),
			_('Show or hide single devices regardless of the choice above.'));
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;
		/* shares the device sections with the push message page */
		devsections.setup(m, s, 'ha');
		o = s.option(form.Value, 'mac', _('Device'));
		o.datatype = 'macaddr';
		o.rmempty = false;
		rl.deviceChoices(o, devices);
		o.textvalue = function(section_id) {
			var mac = (this.cfgvalue(section_id) || '').toUpperCase();
			return mac ? '%h'.format(rl.deviceLabel(byMac[mac] || { mac: mac })) : '-';
		};
		o.write = function(section_id, value) {
			return form.Value.prototype.write.call(this, section_id, String(value).toUpperCase());
		};
		o = s.option(form.ListValue, 'ha', _('Home Assistant'));
		o.value('1', _('Show'));
		o.value('0', _('Hide'));
		o.default = '1';
		o.editable = true;
		o.rmempty = false;

		return m.render().then(function(node) {
			poll.add(function() { return self.refresh(); }, 5);
			return node;
		});
	}
});
