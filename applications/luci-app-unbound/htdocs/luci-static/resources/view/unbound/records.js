'use strict';
'require form';
'require validation';
'require unbound.dns as dns';
'require unbound.ptr as ptr';
'require view';

const RecordGridSection = form.GridSection.extend({
	renderContents(...args) {
		const node = this.super('renderContents', args);
		node.id += '-' + this.recordTab;
		node.setAttribute('data-tab', this.recordTab);

		return node;
	}
});

return view.extend({
	addRecordSection(m, tab, title, types) {
		const s = m.section(RecordGridSection, 'record', title);
		s.recordTab = tab;
		s.modaltitle = _('DNS Record');
		s.anonymous = true;
		s.addremove = true;
		s.filter = function(section_id) {
			const type = this.map.data.get('unbound', section_id, 'type');

			if (tab === 'ptr')
				return type?.toUpperCase() === 'PTR';

			return types.includes(type);
		};

		const o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = false;
		o.validate = function(section_id, value) {
			const type = this.section.formvalue(section_id, 'type') ??
				this.map.data.get('unbound', section_id, 'type') ?? types[0];

			return dns.validateRecordName(this.map.data, section_id, value, type);
		};

		if (types.length === 1) {
			o.write = function(section_id, value) {
				this.map.data.set('unbound', section_id, 'name', value);
				this.map.data.set('unbound', section_id, 'type', types[0]);
			};
		}

		return s;
	},

	addTTLOption(s) {
		const o = s.option(form.Value, 'ttl', _('TTL'));
		o.datatype = 'uinteger';
		// backend will default to 300
		o.placeholder = '300';
		o.rmempty = true;
	},

	addTypeOption(s, types) {
		const o = s.option(form.ListValue, 'type', _('Type'));

		for (const type of types)
			o.value(type, type);

		o.default = types[0];
		o.rmempty = false;
		o.onchange = function(ev, section_id) {
			this.section.children.find(option => option.option === 'value').triggerValidation(section_id);
			this.section.children.find(option => option.option === 'name').triggerValidation(section_id);
		};
	},

	addAddressOption(s) {
		const o = s.option(form.Value, 'value', _('Address'));
		o.rmempty = false;
		o.validate = function(section_id, value) {
			const type = this.section.formvalue(section_id, 'type');

			if (type === 'AAAA')
				return validation.parseIPv6(value)
					? true : _('Expecting a valid IPv6 address');

			return validation.parseIPv4(value)
				? true : _('Expecting a valid IPv4 address');
		};
	},

	addSourceOption(s) {
		const o = s.option(form.DummyValue, '_backend', _('Resolution source'));
		o.modalonly = false;
		o.cfgvalue = function(section_id) {
			const name = this.map.data.get('unbound', section_id, 'name') || '';
			const zone = dns.matchingZone(name, dns.zones(this.map.data));

			if (zone)
				return _('Authoritative zone (%s)').format(zone.domain);

			return name.startsWith('*.') ? _('No matching local authoritative zone') : _('Local data');
		};
	},

	ptrError(data, id, address) {
		const reverse = ptr.reverseName(address);
		if (!reverse)
			return null;

		const result = dns.validateRecordName(data, id, reverse, 'PTR');
		return result === true ? null : result;
	},

	addPtrOption(section, id) {
		const data = section.map.data;
		const previous = { ...data.get('unbound', id) };
		const paired = ptr.matchingPTRs(data, previous).length > 0;
		const flag = section.option(form.Flag, '_ptr', _('Reverse DNS (PTR)'),
			_('Keep a matching PTR record for this address and name.'));

		flag.depends({ name: /^\*\./, '!reverse': true });
		flag.cfgvalue = () => paired ? '1' : '0';
		flag.parse = () => Promise.resolve();

		const mapping = () => ({
			name: section.formvalue(id, 'name'),
			value: section.formvalue(id, 'value')
		});

		let selected = paired;
		flag.onchange = (ev, sid, value) => { selected = value === '1'; };

		for (const field of section.children) {
			if (field.option !== 'name' && field.option !== 'value')
				continue;

			field.onchange = () => {
				const match = ptr.matchingPTRs(data, mapping()).length > 0;
				flag.getUIElement(id).setValue(selected || match ? '1' : '0');
			};
		}

		const parse = section.parse.bind(section);
		let warning;

		section.parse = async () => {
			warning?.remove();

			const current = mapping();
			const wildcard = current.name.startsWith('*.');
			const checked = !wildcard && flag.formvalue(id) === '1';

			const error = checked ? this.ptrError(data, id, current.value) : null;
			if (error) {
				warning = E('div', { 'class': 'alert-message warning' }, [ error ]);
				section.map.root.prepend(warning);
				throw new Error(error);
			}

			await parse();

			const address = data.get('unbound', id);
			if (checked) {
				ptr.sync(data, previous, address);
				return;
			}

			ptr.sync(data, previous, null);

			if (!wildcard && ptr.matchingPTRs(data, address).length)
				ptr.sync(data, address, null);
		};
	},

	addAddressRecords(m) {
		const s = this.addRecordSection(m, 'address', _('A and AAAA'), [ 'A', 'AAAA' ]);

		this.addTypeOption(s, [ 'A', 'AAAA' ]);
		this.addAddressOption(s);

		s.addModalOptions = (section, id) => this.addPtrOption(section, id);

		s.handleRemove = function(id, ev) {
			const data = this.map.data;
			ptr.sync(data, data.get('unbound', id), null);

			return form.GridSection.prototype.handleRemove.call(this, id, ev);
		};

		this.addTTLOption(s);
		this.addSourceOption(s);
	},

	addPtrRecords(m) {
		const s = this.addRecordSection(m, 'ptr', _('PTR'), [ 'PTR' ]);
		const address = s.children[0];

		address.title = _('Address');
		address.cfgvalue = function(id) {
			const name = this.map.data.get('unbound', id, 'name');
			return ptr.address(name) ?? name;
		};

		address.validate = function(id, value) {
			const name = ptr.reverseName(value);
			if (!name)
				return _('Expecting a valid IPv4 or IPv6 address');

			return dns.validateRecordName(this.map.data, id, name, 'PTR');
		};

		address.write = function(id, value) {
			this.map.data.set('unbound', id, 'name', ptr.reverseName(value));
			this.map.data.set('unbound', id, 'type', 'PTR');
		};

		const target = s.option(form.Value, 'value', _('Target'));
		target.rmempty = false;
		target.validate = function(id, value) {
			if (!dns.validRecordName(value))
				return _('Expecting a valid domain name');

			const name = ptr.reverseName(this.section.formvalue(id, 'name'));
			const duplicate = this.map.data.sections('unbound', 'record').some(record =>
				record['.name'] !== id && ptr.matches(record, name, value));

			return !duplicate || _('This PTR record already exists.');
		};

		address.onchange = function(ev, id) {
			this.section.children.find(o => o.option === 'value').triggerValidation(id);
		};

		this.addTTLOption(s);

		const match = s.option(form.DummyValue, '_matching', _('Matching address record'));
		match.modalonly = false;
		match.cfgvalue = function(id) {
			const data = this.map.data;
			return ptr.hasAddress(data, data.get('unbound', id)) ? _('Yes') : _('No');
		};
	},

	addCnameRecords(m) {
		const s = this.addRecordSection(m, 'cname', _('CNAME'), [ 'CNAME' ]);
		const o = s.option(form.Value, 'value', _('Target'));

		o.datatype = 'hostname';
		o.rmempty = false;

		this.addTTLOption(s);
		this.addSourceOption(s);
	},

	addServiceRecords(m) {
		const types = [ 'SRV', 'MX', 'TXT' ];
		const s = this.addRecordSection(m, 'service', _('SRV, MX and TXT'), types);

		this.addTypeOption(s, types);

		s.addModalOptions = function(section, section_id) {
			const type = section.children.find(o => o.option === 'type');
			const value = section.children.find(o => o.option === 'value');
			const label = recordType => recordType === 'TXT' ? _('Value') : _('Target');

			value.title = label(this.map.data.get('unbound', section_id, 'type') ?? type.default);

			const onchange = type.onchange;
			type.onchange = function(ev, id, recordType) {
				const field = this.map.findElement('data-field', value.cbid(id));
				field.querySelector('.cbi-value-title').textContent = label(recordType);
				onchange.call(this, ev, id);
			};
		};

		let o = s.option(form.Value, 'value', _('Value'));

		o.rmempty = false;
		o.validate = function(section_id, value) {
			const type = this.section.formvalue(section_id, 'type');
			return type === 'TXT' || value === '.' || dns.validHostname(value) ||
				_('Expecting a valid hostname');
		};

		o = s.option(form.Value, 'priority', _('Priority'));
		o.depends('type', 'MX');
		o.depends('type', 'SRV');
		o.datatype = 'and(uinteger,max(65535))';
		o.rmempty = true;

		o = s.option(form.Value, 'weight', _('Weight'));
		o.depends('type', 'SRV');
		o.datatype = 'and(uinteger,max(65535))';
		o.rmempty = true;

		o = s.option(form.Value, 'port', _('Port'));
		o.depends('type', 'SRV');
		o.datatype = 'port';
		o.rmempty = false;

		this.addTTLOption(s);
		this.addSourceOption(s);
	},

	render() {
		const m = new form.Map('unbound', _('DNS Records'));
		m.tabbed = true;

		this.addAddressRecords(m);
		this.addPtrRecords(m);
		this.addCnameRecords(m);
		this.addServiceRecords(m);

		return m.render();
	}
});
