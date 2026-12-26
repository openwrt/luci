'use strict';
'require baseclass';
'require form';
'require ui';
'require unbound.dns as dns';

return baseclass.extend({
	policies: [
		'static', 'transparent', 'typetransparent', 'deny', 'refuse', 'redirect',
		'inform', 'inform_deny', 'inform_redirect', 'nodefault', 'noview',
		'block_a', 'block_aaaa', 'block_a_wdata', 'block_aaaa_wdata',
		'always_transparent', 'always_deny', 'always_refuse', 'always_nxdomain',
		'always_nodata', 'always_null'
	],

	description: _('All domains in a group share the same settings.'),

	formZones(section, removedId) {
		const zones = [];

		for (const zone of dns.zones(section.map.data)) {
			const id = zone['.name'];
			if (id === removedId)
				continue;

			const values = { ...zone };
			for (const key of [ 'zone_name', 'authoritative', 'policy', 'enabled' ]) {
				if (section.getUIElement(id, key))
					values[key] = section.formvalue(id, key);
			}

			zones.push(values);
		}

		return zones;
	},

	validationError(section) {
		const zones = this.formZones(section);

		for (const zone of zones) {
			if (!section.getUIElement(zone['.name'], 'enabled'))
				continue;

			const names = L.toArray(zone.zone_name);
			if (!names.length || !names.every(name => dns.validZoneName(name)))
				return _('Enter at least one valid domain name.');

			if (zone.authoritative !== '1' && !zone.policy)
				return _('Enable authoritative DNS or select a resolution policy.');
		}

		return dns.zoneChangeError(section.map.data, zones);
	},

	validateSection(s) {
		const parse = s.parse.bind(s);
		let warning;

		s.parse = () => {
			warning?.remove();
			const error = this.validationError(s);
			if (!error)
				return parse();

			if (s.map.parent) {
				warning = E('div', { 'class': 'alert-message warning' }, [ error ]);
				s.map.root.prepend(warning);
			}

			return Promise.reject(new Error(error));
		};
	},

	addOptions(s) {
		let o = s.option(form.DynamicList, 'zone_name', _('Domains'));

		o.rmempty = false;
		o.validate = (section_id, value) => !value || dns.validZoneName(value) || _('Expecting a valid domain name');
		o.textvalue = function(section_id) {
			return E('div', {}, L.toArray(this.cfgvalue(section_id)).map(name => E('div', {}, [ name ])));
		};

		o = s.option(form.Flag, 'authoritative', _('Authoritative'));
		o.default = '0';

		o = s.option(form.ListValue, 'policy', _('Resolution policy'));
		o.value('', _('No policy'));

		for (const policy of this.policies)
			o.value(policy);

		o.textvalue = function(section_id) {
			return '%h'.format(this.cfgvalue(section_id) || _('No policy'));
		};

		o = s.option(form.Value, 'ttl', _('Default TTL'));
		o.datatype = 'range(0,2147483647)';
		o.default = '300';
		o.rmempty = false;

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;
		o.editable = true;

		this.validateSection(s);
	},

	render(m) {
		const s = m.section(form.GridSection, 'local_zone', _('Local Zones'), this.description);

		s.anonymous = true;
		s.addremove = true;
		s.modaltitle = _('Local Zone');
		s.addModalOptions = (section, section_id) => {
			section.description = this.description;

			if (m.addedSection === section_id)
				section.children.find(o => o.option === 'enabled').default = '1';

			this.validateSection(section);
		};

		s.handleRemove = (section_id, ev) => {
			const error = dns.zoneChangeError(m.data, this.formZones(s, section_id));

			if (error) {
				ui.addNotification(null, E('p', {}, error), 'warning');
				return Promise.resolve();
			}

			return form.GridSection.prototype.handleRemove.call(s, section_id, ev);
		};

		this.addOptions(s);

		return s;
	}
});
