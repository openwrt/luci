'use strict';
'require ui';
'require form';
'require network';
'require firewall';
'require fs';
'require uci';
'require baseclass';
'require dom';

/**
 * Get users found in `/etc/passwd`.
 * @returns {string[]}
 */
function getUsers() {
    return fs.lines('/etc/passwd').then(function(lines) {
        return lines.map(function(line) { return line.split(/:/)[0] });
    });
}

/**
 * Get users found in `/etc/group`.
 * @returns {string[]}
 */
function getGroups() {
    return fs.lines('/etc/group').then(function(lines) {
        return lines.map(function(line) { return line.split(/:/)[0] });
    });
}

/**
 * Get bridge devices or Layer 3 devices of a network object.
 * @param {object} network
 * @returns {string[]}
 */
function getDevices(network) {
	if (network.isBridge()) {
		var devices = network.getDevices();
		return devices ? devices : [];
	} else {
		return L.toArray(network.getL3Device());
	}
}

var CBIZoneSelect = form.ListValue.extend({
	__name__: 'CBI.ZoneSelect',

	load(section_id) {
		return Promise.all([ firewall.getZones(), network.getNetworks() ]).then(L.bind(function(zn) {
			this.zones = zn[0];
			this.networks = zn[1];

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	lookupZone(name) {
		return this.zones.filter(function(zone) { return zone.getName() == name })[0];
	},

	lookupNetwork(name) {
		return this.networks.filter(function(network) { return network.getName() == name })[0];
	},

	renderWidget(section_id, option_index, cfgvalue) {
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		let isOutputOnly = false;
		const choices = {};
		let datatype_str = 'ucifw4zonename';
		if (!L.hasSystemFeature('firewall4'))
			datatype_str = `and(${datatype_str},maxlength(11))`;
		if (this.allowany && this.nocreate)
			datatype_str = `or(${datatype_str},"*")`;
		if (this.multiple)
			datatype_str = `list(${datatype_str})`;

		if (this.option == 'dest') {
			for (let c of this.section.children) {
				const opt = c;
				if (opt.option == 'src') {
					const val = opt.cfgvalue(section_id) || opt.default;
					isOutputOnly = (val == null || val == '');
					break;
				}
			}

			this.title = isOutputOnly ? _('Output zone') :  _('Destination zone');
		}

		if (this.allowlocal) {
			choices[''] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, [
				E('strong', _('Device')),
				(this.allowany || this.allowlocal)
					? E('span', ' (%s)'.format(this.option != 'dest' ? _('output') : _('input'))) : ''
			]);
		}
		else if (!this.multiple && (this.rmempty || this.optional)) {
			choices[''] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, E('em', _('unspecified')));
		}

		if (this.allowany) {
			choices['*'] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(null)
			}, [
				E('strong', _('Any zone')),
				(this.allowany && this.allowlocal && !isOutputOnly) ? E('span', ' (%s)'.format(_('forward'))) : ''
			]);
		}

		for (let zone of this.zones) {
			const name = zone.getName();
			const networks = zone.getNetworks();
			const zoneDevices = zone.getDevices();
			const subnets = zone.getSubnets();
			const ifaces = [];

			if (!this.filter(section_id, name))
				continue;

			for (let n of networks) {
				const network = this.lookupNetwork(n);

				if (!network) {
					ifaces.push(E('span', { 'class': 'ifacebadge' }, [ n ]));
					continue;
				}

				const span = E('span', {
					'class': 'ifacebadge' + (network.isUp() ? ' ifacebadge-active' : '')
				}, network.getName() + ': ');

				const devices = getDevices(network);

				for (let d of devices) {
					span.appendChild(E('img', {
						'title': d.getI18n(),
						'src': L.resource('icons/%s%s.svg'.format(d.getType(), d.isUp() ? '' : '_disabled'))
					}));
				}

				if (!devices.length)
					span.appendChild(E('em', _('(empty)')));

				ifaces.push(span);
			}

			if (zoneDevices.length)
				ifaces.push(E('span', { 'class': 'ifacebadge' }, [ _('Devices'), ': ', zoneDevices.join(', ') ]));

			if (subnets.length)
				ifaces.push(E('span', { 'class': 'ifacebadge' }, [ _('Subnets'), ': ', subnets.join(', ') ]));

			if (!ifaces.length)
				ifaces.push(E('em', _('(empty)')));

			choices[name] = E('span', {
				'class': 'zonebadge',
				'style': firewall.getZoneColorStyle(zone)
			}, [ E('strong', name) ].concat(ifaces));
		}

		const widget = new ui.Dropdown(values, choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			validate: L.bind(this.validate, this, section_id),
			datatype: datatype_str,
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<span class="zonebadge" style="background:repeating-linear-gradient(45deg,rgba(204,204,204,0.5),rgba(204,204,204,0.5) 5px,rgba(255,255,255,0.5) 5px,rgba(255,255,255,0.5) 10px)">' +
						'<strong>{{value}}:</strong> <em>('+_('create')+')</em>' +
					'</span>' +
				'</li>'
		});

		const elem = widget.render();

		if (this.option == 'src') {
			elem.addEventListener('cbi-dropdown-change', L.bind(function(ev) {
				const opt = this.map.lookupOption('dest', section_id);
				const val = ev.detail.instance.getValue();

				if (opt == null)
					return;

				const cbid = opt[0].cbid(section_id);
				const label = document.querySelector('label[for="widget.%s"]'.format(cbid));
				const node = document.getElementById(cbid);

				dom.content(label, val == '' ? _('Output zone') : _('Destination zone'));

				if (val == '') {
					if (dom.callClassMethod(node, 'getValue') == '')
						dom.callClassMethod(node, 'setValue', '*');

					const emptyval = node.querySelector('[data-value=""]');
					const anyval = node.querySelector('[data-value="*"]');

					dom.content(anyval.querySelector('span'), E('strong', _('Any zone')));

					if (emptyval != null)
						emptyval.parentNode.removeChild(emptyval);
				}
				else {
					const anyval = node.querySelector('[data-value="*"]');
					let emptyval = node.querySelector('[data-value=""]');

					if (!emptyval && anyval) {
						emptyval = anyval.cloneNode(true);
						emptyval.removeAttribute('display');
						emptyval.removeAttribute('selected');
						emptyval.setAttribute('data-value', '');
					}

					if (opt[0]?.allowlocal && emptyval)
						dom.content(emptyval.querySelector('span'), [
							E('strong', _('Device')), E('span', ' (%s)'.format(_('input')))
						]);
					if (opt[0]?.allowany && anyval && emptyval) {
						dom.content(anyval.querySelector('span'), [
							E('strong', _('Any zone')), E('span', ' (%s)'.format(_('forward')))
						]);

						anyval.parentNode.insertBefore(emptyval, anyval);
					}
				}

			}, this));
		}
		else if (isOutputOnly) {
			const emptyval = elem.querySelector('[data-value=""]');
			emptyval.parentNode.removeChild(emptyval);
		}

		return elem;
	},
});

var CBIZoneForwards = form.DummyValue.extend({
	__name__: 'CBI.ZoneForwards',

	load(section_id) {
		return Promise.all([
			firewall.getDefaults(),
			firewall.getZones(),
			network.getNetworks(),
			network.getDevices()
		]).then(L.bind(function(dznd) {
			this.defaults = dznd[0];
			this.zones = dznd[1];
			this.networks = dznd[2];
			this.devices = dznd[3];

			return this.super('load', section_id);
		}, this));
	},

	renderZone(zone) {
		const name = zone.getName();
		const networks = zone.getNetworks();
		const devices = zone.getDevices();
		const subnets = zone.getSubnets();
		const ifaces = [];

		for (let n of networks) {
			const network = this.networks.filter(function(net) { return net.getName() == n })[0];

			if (!network)
				continue;

			const span = E('span', {
				'class': 'ifacebadge' + (network.isUp() ? ' ifacebadge-active' : '')
			}, network.getName() + ': ');

			const subdevs = getDevices(network);

			for (let s of subdevs) {
				span.appendChild(E('img', {
					'title': s.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(s.getType(), s.isUp() ? '' : '_disabled'))
				}));
			}

			if (!subdevs.length)
				span.appendChild(E('em', _('(empty)')));

			ifaces.push(span);
		}

		for (let d of devices) {
			const device = this.devices.filter(function(dev) { return dev.getName() == d })[0];
			const title = device ? device.getI18n() : _('Absent Interface');
			const type = device ? device.getType() : 'ethernet';
			const up = device ? device.isUp() : false;

			ifaces.push(E('span', { 'class': 'ifacebadge' }, [
				E('img', {
					'title': title,
					'src': L.resource('icons/%s%s.svg'.format(type, up ? '' : '_disabled'))
				}),
				device ? device.getName() : d
			]));
		}

		if (subnets.length > 0)
			ifaces.push(E('span', { 'class': 'ifacebadge' }, [ '{ %s }'.format(subnets.join('; ')) ]));

		if (!ifaces.length)
			ifaces.push(E('span', { 'class': 'ifacebadge' }, E('em', _('(empty)'))));

		return E('label', {
			'class': 'zonebadge cbi-tooltip-container',
			'style': firewall.getZoneColorStyle(zone)
		}, [
			E('strong', name),
			E('div', { 'class': 'cbi-tooltip' }, ifaces)
		]);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		const value = (cfgvalue != null) ? cfgvalue : this.default;
		const zone = this.zones.filter(function(z) { return z.getName() == value })[0];

		if (!zone)
			return E([]);

		const forwards = zone.getForwardingsBy('src');
		const dzones = [];

		for (var i = 0; i < forwards.length; i++) {
			const dzone = forwards[i].getDestinationZone();

			if (!dzone)
				continue;

			dzones.push(this.renderZone(dzone));
		}

		if (!dzones.length)
			dzones.push(E('label', { 'class': 'zonebadge zonebadge-empty' },
				E('strong', this.defaults.getForward())));
		else
			dzones.push(E('label', { 'class': 'zonebadge zonebadge-empty' },
				E('strong', '%s %s'.format(this.defaults.getForward(), ('all others')))));

		return E('div', { 'class': 'zone-forwards' }, [
			E('div', { 'class': 'zone-src' }, this.renderZone(zone)),
			E('span', '⇒'),
			E('div', { 'class': 'zone-dest' }, dzones)
		]);
	},
});

const CBIIPSelect = form.ListValue.extend({
	__name__: 'CBI.IPSelect',

	load(section_id) {
		return network.getDevices().then(L.bind(function(devices) {
			this.devices = devices;
			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderIfaceBadge(device, ip) {
		return E('div', {}, [
			ip,
			' ',
			E('span', { 'class': 'ifacebadge', }, [ device.getName(),
				E('img', {
					'title': device.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(device.getType(), device.isUp() ? '' : '_disabled'))
				})
			]),
		]);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		let values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const choices = {};
		const checked = {};

		for (const val of values)
			checked[val] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', _('unspecified'));


		for (const device of (this.devices || [])) {
			const name = device.getName();

			if (name == this.exclude || !this.filter(section_id, name))
				continue;

			if (name == 'loopback' && !this.loopback)
				continue;

			if (this.novirtual && device.isVirtual())
				continue;

			for (const ip of [...device.getIPAddrs(), ...device.getIP6Addrs()]) {
				const iponly = ip.split('/')?.[0]
				if (checked[iponly])
					values.push(iponly);
				choices[iponly] = this.renderIfaceBadge(device, iponly);
			}
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 2,
			dropdown_items: this.dropdown_size || this.size || 5,
			datatype: this.multiple ? 'list(ipaddr)' : 'ipaddr',
			validate: L.bind(this.validate, this, section_id),
			create: false,
		});

		return widget.render();
	},

	textvalue(section_id) {
		const cfgvalue = this.cfgvalue(section_id);
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const rv = E([]);

		for (const device of (this.devices || [])) {
			for (const ip of [...device.getIPAddrs(), ...device.getIP6Addrs()]) {
				const iponly = ip.split('/')[0];
				if (values.indexOf(iponly) === -1)
					continue;

				if (rv.childNodes.length)
					rv.appendChild(document.createTextNode(' '));

				rv.appendChild(this.renderIfaceBadge(device, iponly));
			}
		}

		if (!rv.firstChild)
			rv.appendChild(E('em', _('unspecified')));

		return rv;
	},
});


/* Style of badges for networks that don't exist (yet) */
const unknownBadgeStyle = 'background:repeating-linear-gradient(45deg,rgba(204,204,204,0.5),rgba(204,204,204,0.5) 5px,rgba(255,255,255,0.5) 5px,rgba(255,255,255,0.5) 10px)';

var CBINetworkSelect = form.ListValue.extend({
	__name__: 'CBI.NetworkSelect',

	load(section_id) {
		return network.getNetworks().then(L.bind(function(networks) {
			this.networks = networks;

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderIfaceBadge(network) {
		const span = E('span', { 'class': 'ifacebadge' }, network.getName() + ': ');
		const devices = getDevices(network);

		for (let d of devices) {
			span.appendChild(E('img', {
				'title': d.getI18n(),
				'src': L.resource('icons/%s%s.svg'.format(d.getType(), d.isUp() ? '' : '_disabled'))
			}));
		}

		if (!devices.length) {
			span.appendChild(E('em', { 'class': 'hide-close' }, _('(no interfaces attached)')));
			span.appendChild(E('em', { 'class': 'hide-open' }, '-'));
		}

		return span;
	},

	/* Render the badge of a configured or typed network that doesn't exist */
	renderUnknownBadge(name) {
		return E('span', { 'class': 'ifacebadge', 'style': unknownBadgeStyle }, [
			name + ': ', E('em', '(%s)'.format(this.createlabel || _('create')))
		]);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		let values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const choices = {};
		const checked = {};

		for (var i = 0; i < values.length; i++)
			checked[values[i]] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', this.emptylabel || _('unspecified'));

		for (let network of this.networks) {
			const name = network.getName();

			if (name == this.exclude || !this.filter(section_id, name))
				continue;

			if (name == 'loopback' && !this.loopback)
				continue;

			if (this.novirtual && network.isVirtual())
				continue;

			if (checked[name])
				values.push(name);

			choices[name] = this.renderIfaceBadge(network);
		}

		if (this.keepunknown) {
			for (const name in checked) {
				if (name && !choices.hasOwnProperty(name)) {
					const network = this.networks.find(n => n.getName() == name);

					values.push(name);
					choices[name] = network ? this.renderIfaceBadge(network)
						: this.renderUnknownBadge(name);
				}
			}
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: true,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', this.emptylabel || _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			datatype: this.dropdownDatatype ?? (this.multiple ? 'list(uciname)' : 'uciname'),
			validate: L.bind(this.validate, this, section_id),
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<span class="ifacebadge" style="' + unknownBadgeStyle + '">' +
						'{{value}}: <em>('+(this.createlabel || _('create'))+')</em>' +
					'</span>' +
				'</li>'
		});

		return widget.render();
	},

	textvalue(section_id) {
		const cfgvalue = this.cfgvalue(section_id);
		const values = L.toArray((cfgvalue != null) ? cfgvalue : this.default);
		const rv = E([]);
		const shown = [];

		for (let network of this.networks) {
			const name = network.getName();

			if (values.indexOf(name) == -1)
				continue;

			if (rv.firstChild)
				dom.append(rv, ' ');

			dom.append(rv, this.renderIfaceBadge(network));
			shown.push(name);
		}

		if (this.keepunknown) {
			for (const name of values.filter(v => !shown.includes(v))) {
				if (rv.firstChild)
					dom.append(rv, ' ');

				dom.append(rv, this.renderUnknownBadge(name));
			}
		}

		if (!rv.firstChild)
			rv.appendChild(E('em', this.emptylabel || _('unspecified')));

		return rv;
	},
});

var CBIDeviceSelect = form.ListValue.extend({
	__name__: 'CBI.DeviceSelect',

	load(section_id) {
		return Promise.all([
			network.getDevices(),
			this.noaliases ? null : network.getNetworks()
		]).then(L.bind(function(data) {
			this.devices = data[0];
			this.networks = data[1];

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},

	renderWidget(section_id, option_index, cfgvalue) {
		var values = L.toArray((cfgvalue != null) ? cfgvalue : this.default),
		    choices = {},
		    checked = {},
		    order = [];

		for (var i = 0; i < values.length; i++)
			checked[values[i]] = true;

		values = [];

		if (!this.multiple && (this.rmempty || this.optional))
			choices[''] = E('em', _('unspecified'));

		for (let device of this.devices) {
			const name = device.getName();
			const type = device.getType();

			if (name == 'lo' || name == this.exclude || !this.filter(section_id, name))
				continue;

			if (this.noaliases && type == 'alias')
				continue;

			if (this.nobridges && type == 'bridge')
				continue;

			if (this.noinactive && device.isUp() == false)
				continue;

			const item = E([
				E('img', {
					'title': device.getI18n(),
					'src': L.resource('icons/%s%s.svg'.format(type, device.isUp() ? '' : '_disabled'))
				}),
				E('span', { 'class': 'hide-open' }, [ name ]),
				E('span', { 'class': 'hide-close'}, [ device.getI18n() ])
			]);

			const networks = device.getNetworks();

			if (networks.length > 0)
				dom.append(item.lastChild, [ ' (', networks.map(function(n) { return n.getName() }).join(', '), ')' ]);

			if (checked[name])
				values.push(name);

			choices[name] = item;
			order.push(name);
		}

		if (this.networks != null) {
			for (let net of this.networks) {
				const device = network.instantiateDevice('@%s'.format(net.getName()), net);
				const name = device.getName();

				if (name == '@loopback' || name == this.exclude || !this.filter(section_id, name))
					continue;

				if (this.noinactive && net.isUp() == false)
					continue;

				const item = E([
					E('img', {
						'title': device.getI18n(),
						'src': L.resource('icons/alias%s.svg'.format(device.isUp() ? '' : '_disabled'))
					}),
					E('span', { 'class': 'hide-open' }, [ name ]),
					E('span', { 'class': 'hide-close'}, [ device.getI18n() ])
				]);

				if (checked[name])
					values.push(name);

				choices[name] = item;
				order.push(name);
			}
		}

		if (this.includeips) {
			this.devices.forEach(net_dev => {
				['getIPAddrs', 'getIP6Addrs'].forEach(fn => {
					net_dev[fn]().forEach(addr => {
						const name = addr.split('/')[0];
						if (checked[name]) values.push(name);

						choices[name] = E([], [name, ' (', E('strong', net_dev.getName()), ')']);
						order.push(name);
					});
				});
			});
		}

		if (!this.nocreate) {
			const keys = Object.keys(checked).sort(L.naturalCompare);

			for (let k of keys) {
				if (choices.hasOwnProperty(k))
					continue;

				/*
				 * Named fw4 device prefix ("zt+" or inverted "!wlan+"): optional
				 * leading "!", a name, then trailing "+". Not "+", "!+", or extra +/! in the name.
				 */
				const isPattern = this.firewallPatterns && /^!?[^!+]+\+$/.test(k);

				choices[k] = E([
					E('img', {
						'title': isPattern ? _('Interface pattern') : _('Absent Interface'),
						'src': L.resource('icons/ethernet_disabled.svg')
					}),
					E('span', { 'class': 'hide-open' }, [ k ]),
					E('span', { 'class': 'hide-close'}, [ '%s: "%h"'.format(isPattern ? _('Interface pattern') : _('Absent Interface'), k) ])
				]);

				values.push(k);
				order.push(k);
			}
		}

		const widget = new ui.Dropdown(this.multiple ? values : values[0], choices, {
			id: this.cbid(section_id),
			sort: order,
			multiple: this.multiple,
			optional: this.optional || this.rmempty,
			disabled: (this.readonly != null) ? this.readonly : this.map.readonly,
			select_placeholder: E('em', _('unspecified')),
			display_items: this.display_size || this.size || 3,
			dropdown_items: this.dropdown_size || this.size || 5,
			validate: L.bind(this.validate, this, section_id),
			create: !this.nocreate,
			create_markup: '' +
				'<li data-value="{{value}}">' +
					'<img title="'+_('Custom Interface')+': &quot;{{value}}&quot;" src="'+L.resource('icons/ethernet_disabled.svg')+'" />' +
					'<span class="hide-open">{{value}}</span>' +
					'<span class="hide-close">'+_('Custom Interface')+': "{{value}}"</span>' +
				'</li>'
		});

		return widget.render();
	},
});

var CBIFolderSelect = form.Value.extend({
	__name__: 'CBI.FolderSelect',

	rootPath: '/',
	allowCreate: true,

	renderWidget(section_id, option_index, cfgvalue) {
		var inputEl = this.super('renderWidget', [section_id, option_index, cfgvalue]);

		inputEl.style.flex = '1 1 auto';
		inputEl.style.minWidth = '0';
		if (inputEl.tagName !== 'INPUT') {
			var textInput = inputEl.querySelector('input[type="text"]');
			if (textInput)
				textInput.style.width = '100%';
		}

		var browseBtn = E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-action',
			'title': _('Browse…'),
			'aria-label': _('Browse…'),
			'style': 'flex: 0 0 auto; padding: 0 .6em;',
			'click': ui.createHandlerFn(this, function() {
				var uiEl = this.getUIElement(section_id);
				var currentVal = ((uiEl ? uiEl.getValue() : '') || '').trim();
				var startPath = currentVal || this.rootPath || '/';

				this.openBrowserModal(startPath, function(selectedPath) {
					if (uiEl)
						uiEl.setValue(selectedPath);
				});
			})
		}, '…');

		return E('div', { 'style': 'display: flex; align-items: center; gap: 4px; width: 100%;' }, [
			inputEl,
			browseBtn
		]);
	},

	openBrowserModal(initialPath, onSelect) {
		var self = this;
		var currentPath = initialPath;
		var prevModal = document.body.classList.contains('modal-overlay-active')
			? document.querySelector('#modal_overlay .modal') : null;
		var prevChildren = prevModal ? Array.prototype.slice.call(prevModal.childNodes) : null;
		var prevClass = prevModal ? prevModal.className : null;
		var prevStyle = prevModal ? prevModal.getAttribute('style') : null;

		var restoreOrHideModal = function() {
			if (prevChildren && prevModal) {
				prevModal.className = prevClass;
				if (prevStyle !== null)
					prevModal.setAttribute('style', prevStyle);
				else
					prevModal.removeAttribute('style');

				while (prevModal.firstChild)
					prevModal.removeChild(prevModal.firstChild);
				prevChildren.forEach(function(node) {
					prevModal.appendChild(node);
				});
			} else {
				ui.hideModal();
			}
		};

		var listContainer = E('div', {
			'class': 'cbi-section',
			'style': 'max-height: 300px; overflow-y: auto; border: 1px solid var(--border-color-medium, #ccc); margin: 8px 0;'
		});
		var pathDisplay = E('code', {}, currentPath);

		var renderDirectory = function(targetPath) {
			return fs.list(targetPath).catch(function() {
				targetPath = self.rootPath || '/';
				return fs.list(targetPath);
			}).then(function(entries) {
				currentPath = targetPath;
				pathDisplay.textContent = currentPath;

				var resolved = entries.filter(function(e) {
					return e.type === 'directory' ||
						(e.type === 'symlink' && e.target && e.target.type === 'directory');
				});

				var items = [];

				if (currentPath !== '/') {
					var parentPath = currentPath.replace(/\/+$/, '').replace(/\/[^/]+$/, '') || '/';
					items.push(E('div', {
						'style': 'padding: 6px 10px; cursor: pointer; border-bottom: 1px solid var(--border-color-low, #eee);',
						'click': function() { renderDirectory(parentPath); }
					}, '..'));
				}

				var dirs = resolved
					.sort(function(a, b) { return a.name.localeCompare(b.name); });

				if (dirs.length === 0) {
					items.push(E('div', {
						'style': 'padding: 8px 10px; opacity: 0.6;'
					}, _('No subdirectories')));
				}

				dirs.forEach(function(dir) {
					var nextPath = (currentPath === '/' ? '' : currentPath) + '/' + dir.name;
					items.push(E('div', {
						'style': 'padding: 6px 10px; cursor: pointer; border-bottom: 1px solid var(--border-color-low, #eee);',
						'click': function() { renderDirectory(nextPath); }
					}, dir.name + '/'));
				});

				while (listContainer.firstChild)
					listContainer.removeChild(listContainer.firstChild);

				items.forEach(function(item) {
					listContainer.appendChild(item);
				});
			});
		};

		var modalContent = [
			E('p', {}, [ _('Current directory: '), pathDisplay ]),
			listContainer
		];

		if (this.allowCreate) {
			var newDirInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'placeholder': _('New folder name')
			});
			var createBtn = E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-add',
				'click': ui.createHandlerFn(this, function() {
					var name = newDirInput.value.trim();
					if (!name || name === '.' || name === '..' || name.indexOf('/') !== -1)
						return;
					var fullPath = (currentPath === '/' ? '' : currentPath) + '/' + name;
					return fs.exec('/bin/mkdir', ['-p', fullPath]).then(function(res) {
						if (res.code !== 0) {
							ui.addNotification(null, E('p', {}, _('Failed to create directory: %s').format(res.stderr || _('Unknown error'))), 'danger');
							return;
						}
						newDirInput.value = '';
						return renderDirectory(fullPath);
					});
				})
			}, _('Create Folder'));

			modalContent.push(E('div', { 'style': 'display: flex; gap: 6px; margin-top: 8px;' }, [
				newDirInput,
				createBtn
			]));
		}

		modalContent.push(E('div', { 'class': 'right', 'style': 'margin-top: 12px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn',
				'click': restoreOrHideModal
			}, _('Cancel')),
			' ',
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button-positive',
				'click': function() {
					restoreOrHideModal();
					onSelect(currentPath);
				}
			}, _('Select Folder'))
		]));

		renderDirectory(initialPath).then(function() {
			ui.showModal(_('Select Directory'), modalContent);
		});
	}
});

var CBIUserSelect = form.ListValue.extend({
	__name__: 'CBI.UserSelect',

	load(section_id) {
		return Promise.all([
			getUsers(),
			this.groups ? getGroups() : []
		]).then(L.bind(function(res) {
			var users = res[0],
			    groups = res[1],
			    prefixes = L.toArray(this.groups === true ? '@' : this.groups);

			delete this.keylist;
			delete this.vallist;

			for (var i = 0; i < users.length; i++)
				this.value(users[i]);

			for (var p = 0; p < prefixes.length; p++)
				for (var j = 0; j < groups.length; j++)
					this.value(prefixes[p] + groups[j]);

			return this.super('load', section_id);
		}, this));
	},

	renderWidget(section_id, option_index, cfgvalue) {
		if (this.multiple)
			return form.MultiValue.prototype.renderWidget.apply(this, arguments);

		return this.super('renderWidget', section_id, option_index, cfgvalue);
	},

	cfgvalue(section_id, set_value) {
		const val = this.super('cfgvalue', arguments);

		if (!this.multiple)
			return val;

		return L.toArray(val).join(' ').split(/[\s,]+/).filter(Boolean);
	},

	write(section_id, formvalue) {
		if (!this.multiple)
			return this.super('write', section_id, formvalue);

		var list = L.toArray(formvalue).map(function(u) { return u.trim(); }).filter(Boolean);
		if (list.length === 0)
			return this.remove(section_id);
		return this.super('write', section_id, list.join(this.delimiter || ' '));
	},

	filter(section_id, value) {
		return true;
	},
});

var CBIGroupSelect = form.ListValue.extend({
	__name__: 'CBI.GroupSelect',

	load(section_id) {
		return getGroups().then(L.bind(function(groups) {
			delete this.keylist;
			delete this.vallist;
			for (var i = 0; i < groups.length; i++) {
				this.value(groups[i]);
			}

			return this.super('load', section_id);
		}, this));
	},

	filter(section_id, value) {
		return true;
	},
});

const PERM_ROLES = [
	{ label: _('Owner'),  shift: 6 },
	{ label: _('Group'),  shift: 3 },
	{ label: _('Others'), shift: 0 }
];

const PERM_BITS = [
	{ label: 'r', title: _('Read'),    bit: 4 },
	{ label: 'w', title: _('Write'),   bit: 2 },
	{ label: 'x', title: _('Execute'), bit: 1 }
];

const ACCESS_LABELS = [
	null,
	_('execute-only'),
	_('write-only'),
	_('write/execute'),
	_('read-only'),
	_('read/execute'),
	_('read/write'),
	_('read/write/execute')
];

function parseOctalMask(str) {
	const m = String(str ?? '').trim().match(/^([0-7]?)([0-7]{3})$/);
	return m ? { special: m[1] || '0', perms: parseInt(m[2], 8) } : null;
}

function parseMasks(str, singleMode) {
	const parts = String(str ?? '').trim().split('/');
	if (parts.length !== (singleMode ? 1 : 2))
		return null;

	const file = parseOctalMask(parts[0]);
	const dir = singleMode ? null : parseOctalMask(parts[1]);
	return (file && (singleMode || dir)) ? { file, dir } : null;
}

function formatOctalMask({ special, perms }) {
	return special + (perms & 0o777).toString(8).padStart(3, '0');
}

function formatMasks(parsed, singleMode) {
	return singleMode
		? formatOctalMask(parsed.file)
		: '%s/%s'.format(formatOctalMask(parsed.file), formatOctalMask(parsed.dir));
}

function addDirExecute(perms) {
	return (perms | ((perms & 0o444) >> 2) | ((perms & 0o222) >> 1)) & 0o777;
}

function describePermissions(perms) {
	const o = (perms >> 6) & 7;
	const g = (perms >> 3) & 7;
	const a = perms & 7;

	if (!o && !g && !a)
		return _('No access');
	if (o === g && g === a)
		return '%s: %s'.format(_('Everyone'), ACCESS_LABELS[o]);
	if (!g && !a)
		return '%s: %s'.format(_('Owner only'), ACCESS_LABELS[o]);
	if (!o && !a)
		return '%s: %s'.format(_('Group only'), ACCESS_LABELS[g]);
	if (!o && !g)
		return '%s: %s'.format(_('Others only'), ACCESS_LABELS[a]);
	if (o === g && !a)
		return '%s: %s'.format(_('Owner & group'), ACCESS_LABELS[o]);
	if (o === g)
		return '%s: %s, %s: %s'.format(_('Owner & group'), ACCESS_LABELS[o], _('others'), ACCESS_LABELS[a]);

	const parts = [];
	if (o) parts.push('%s: %s'.format(_('Owner'), ACCESS_LABELS[o]));
	if (g) parts.push('%s: %s'.format(parts.length ? _('group') : _('Group'), ACCESS_LABELS[g]));
	if (a) parts.push('%s: %s'.format(_('others'), ACCESS_LABELS[a]));
	return parts.join(', ');
}

function describeMaskPair(filePerms, dirPerms) {
	const base = describePermissions(filePerms);
	if (dirPerms == null || dirPerms === addDirExecute(filePerms))
		return base;
	if (dirPerms === filePerms)
		return '%s (%s)'.format(base, _('directories not browsable'));

	return '%s: %s · %s: %s'.format(
		_('Files'), base,
		_('Directories'), describePermissions(dirPerms)
	);
}

function isCoupledDir(file, dir) {
	return dir.special === file.special &&
		(dir.perms === file.perms || dir.perms === addDirExecute(file.perms));
}

function derivePermissionState(rawVal, singleMode, presetKeys) {
	const val = String(rawVal || '').trim();
	const parsed = parseMasks(val, singleMode);

	if (!parsed) {
		return {
			valid: false,
			normalized: val,
			parsed: null,
			filePerms: 0,
			dirX: { checked: false, indeterminate: false, disabled: false },
			summary: ''
		};
	}

	const normalized = formatMasks(parsed, singleMode);
	const filePerms = parsed.file.perms;
	let dirX = { checked: false, indeterminate: false, disabled: false };

	if (!singleMode) {
		const withDirX = addDirExecute(filePerms);
		const coupled = isCoupledDir(parsed.file, parsed.dir);
		const redundant = coupled && (withDirX === filePerms);

		dirX = {
			disabled: redundant,
			indeterminate: !coupled,
			checked: coupled
				? (parsed.dir.perms === withDirX && (!redundant || (filePerms & 0o111) !== 0))
				: (parsed.dir.perms & 0o111) !== 0
		};
	}

	const summary = presetKeys?.includes(normalized)
		? normalized
		: describeMaskPair(filePerms, parsed.dir?.perms ?? null);

	return {
		valid: true,
		normalized,
		parsed,
		filePerms,
		dirX,
		summary
	};
}

function applyMatrixChange(rawVal, nextFilePerms, dirXChecked, defaults, source) {
	const { singleMode, defaultFileMask, defaultDirMask } = defaults;
	const parsed = parseMasks(rawVal, singleMode) || {
		file: parseOctalMask(defaultFileMask),
		dir: singleMode ? null : parseOctalMask(defaultDirMask)
	};

	const prevFile = { ...parsed.file };
	parsed.file.perms = nextFilePerms & 0o777;

	if (!singleMode && (isCoupledDir(prevFile, parsed.dir) || source === 'dirX')) {
		parsed.dir.special = parsed.file.special;
		parsed.dir.perms = dirXChecked ? addDirExecute(parsed.file.perms) : parsed.file.perms;
	}

	return formatMasks(parsed, singleMode);
}

/**
 * @class FilePermissions
 * @memberof LuCI.tools.widgets
 * @augments LuCI.form.Value
 * @description
 *
 * Provides a preset combobox and expandable `rwx` permission matrix for
 * configuring Unix file and directory permission masks.
 *
 * @property {string} [fileOption=create_mask]
 * Name of the UCI option storing the file permission mask.
 *
 * @property {string} [dirOption=dir_mask]
 * Name of the UCI option storing the directory permission mask. Ignored when
 * `singleMode` is enabled.
 *
 * @property {string} [defaultFileMask=0666]
 * Fallback octal file permission mask used when the UCI option is unset.
 *
 * @property {string} [defaultDirMask=0777]
 * Fallback octal directory permission mask used when the UCI option is unset.
 * Ignored when `singleMode` is enabled.
 *
 * @property {boolean} [singleMode=false]
 * When set to `true`, configures a single file permission mask instead of a
 * paired `file/directory` mask.
 *
 * @property {boolean} [inlineMatrix=false]
 * When set to `true`, displays the `rwx` permission matrix inline by default
 * instead of hiding it behind a toggle button.
 */
const CBIFilePermissions = form.Value.extend({
	__name__: 'CBI.FilePermissions',

	fileOption: 'create_mask',
	dirOption: 'dir_mask',
	defaultFileMask: '0666',
	defaultDirMask: '0777',
	singleMode: false,
	inlineMatrix: false,

	__init__(/* ... */) {
		this.super('__init__', arguments);

		this.rmempty = false;
		this.forcewrite = true;
	},

	initPresets() {
		if (this._presetsInitialized)
			return;

		this._presetsInitialized = true;

		const presets = [
			[ '0666', '0777', _('Everyone: read/write') ],
			[ '0664', '0775', _('Owner & group: read/write, others: read-only') ],
			[ '0660', '0770', _('Owner & group: read/write') ],
			[ '0644', '0755', _('Owner: read/write, others: read-only') ],
			[ '0600', '0700', _('Owner only: read/write') ]
		];

		for (const [ fileMask, dirMask, label ] of presets)
			this.value(this.singleMode ? fileMask : '%s/%s'.format(fileMask, dirMask), label);

		this.default ??= this.singleMode
			? this.defaultFileMask
			: '%s/%s'.format(this.defaultFileMask, this.defaultDirMask);
	},

	cfgvalue(section_id) {
		this.initPresets();
		const cm = uci.get(this.config, section_id, this.fileOption) || this.defaultFileMask;
		return (!this.singleMode && this.dirOption)
			? '%s/%s'.format(cm, uci.get(this.config, section_id, this.dirOption) || this.defaultDirMask)
			: cm;
	},

	renderWidget(section_id, option_index, cfgvalue) {
		this.initPresets();
		const widget = this.super('renderWidget', [section_id, option_index, cfgvalue]);
		const boxes = [];
		let uiEl = null;
		const resolveUIElement = () => uiEl || (uiEl = this.getUIElement(section_id));

		const dirXCheckbox = this.singleMode ? null : E('input', {
			'type': 'checkbox',
			'change': () => applyMatrixToInput('dirX')
		});

		const summaryEl = E('div', {
			'style': 'font-size:85%; opacity:0.75; margin-top:0.2em;'
		});

		const syncUI = (rawVal) => {
			const state = derivePermissionState(rawVal, this.singleMode, this.keylist);

			boxes.forEach(item => {
				item.cb.checked = Boolean(state.filePerms & item.mask);
			});

			if (dirXCheckbox) {
				dirXCheckbox.disabled = state.dirX.disabled;
				dirXCheckbox.indeterminate = state.dirX.indeterminate;
				dirXCheckbox.checked = state.dirX.checked;
			}

			summaryEl.textContent = state.summary;
		};

		const applyMatrixToInput = (source) => {
			const inst = resolveUIElement();
			if (!inst)
				return;

			const cur = inst.getValue?.() ?? '';
			const nextFilePerms = boxes.reduce((acc, item) => acc | (item.cb.checked ? item.mask : 0), 0);
			const nextValue = applyMatrixChange(cur, nextFilePerms, Boolean(dirXCheckbox?.checked), this, source);

			inst.setValue?.(nextValue);
			inst.triggerValidation?.();

			syncUI(nextValue);
		};

		const rows = [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, ''),
				...PERM_BITS.map(b => E('th', {
					'class': 'th center',
					'title': b.title,
					'style': 'text-align:center; min-width:2.2em;'
				}, b.label))
			]),
			...PERM_ROLES.map(role => E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'style': 'padding:0.25em 0.6em; white-space:nowrap;' }, role.label),
				...PERM_BITS.map(b => {
					const cb = E('input', {
						'type': 'checkbox',
						'title': '%s: %s'.format(role.label, b.title),
						'change': () => applyMatrixToInput()
					});
					boxes.push({ cb, mask: b.bit << role.shift });
					return E('td', { 'class': 'td center', 'style': 'padding:0.25em 0.4em; text-align:center;' }, cb);
				})
			]))
		];

		if (!this.singleMode) {
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', {
					'class': 'td',
					'colspan': '4',
					'style': 'padding:0.35em 0.6em; white-space:nowrap;'
				}, [
					E('label', {
						'title': _('Add execute permission to directories'),
						'style': 'display:inline-flex; align-items:center; gap:0.4em; cursor:pointer; margin:0;'
					}, [
						dirXCheckbox,
						_('Allow browsing directories')
					])
				])
			]));
		}

		const matrixPanel = E('div', {
			'hidden': this.inlineMatrix ? null : '',
			'style': 'margin-top:0.4em;'
		}, [
			E('table', { 'class': 'table', 'style': 'width:auto;' }, rows)
		]);

		const toggleBtn = this.inlineMatrix ? null : E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-neutral',
			'title': _('Customize permissions'),
			'aria-expanded': 'false',
			'click': (ev) => {
				ev.preventDefault();
				matrixPanel.hidden = !matrixPanel.hidden;
				toggleBtn.setAttribute('aria-expanded', String(!matrixPanel.hidden));
			}
		}, '…');

		(this._syncers ||= new Map()).set(section_id, syncUI);
		syncUI(cfgvalue);

		return E('div', {}, [
			toggleBtn
				? E('div', { 'class': 'control-group' }, [ widget, toggleBtn ])
				: widget,
			summaryEl,
			matrixPanel
		]);
	},

	onchange(ev, section_id, value) {
		const state = derivePermissionState(value, this.singleMode, this.keylist);
		const nextVal = state.valid ? state.normalized : value;

		if (state.valid && value !== state.normalized)
			this.getUIElement(section_id)?.setValue(state.normalized);

		this._syncers?.get(section_id)?.(nextVal);
	},

	write(section_id, formvalue) {
		const parsed = parseMasks(formvalue, this.singleMode);
		if (!parsed)
			return;

		uci.set(this.config, section_id, this.fileOption, formatOctalMask(parsed.file));
		if (!this.singleMode && this.dirOption)
			uci.set(this.config, section_id, this.dirOption, formatOctalMask(parsed.dir));
	},

	remove(section_id) {
		uci.unset(this.config, section_id, this.fileOption);
		if (!this.singleMode && this.dirOption)
			uci.unset(this.config, section_id, this.dirOption);
	},

	validate(section_id, value) {
		if (parseMasks(value, this.singleMode))
			return true;

		return this.singleMode
			? _('Expecting a preset or octal permission mask (e.g. 0640)')
			: _('Expecting a preset or "file/directory" octal pair (e.g. 0640/0750)');
	}
});

function attachEnterSubmit(opt, input) {
	if (!opt.submitOnEnter || !input)
		return;

	input.addEventListener('keydown', function(ev) {
		if (ev.key !== 'Enter' || ev.currentTarget.classList.contains('cbi-input-invalid'))
			return;

		var modal = ev.currentTarget.closest('.modal');
		var saveBtn = modal
			? modal.querySelector('.button-row .cbi-button-positive')
			: document.querySelector('.cbi-page-actions .cbi-button-save');

		if (saveBtn && !saveBtn.disabled) {
			ev.preventDefault();
			saveBtn.click();
		}
	});
}

var CBIPassword = form.Value.extend({
	__init__: function(/* ... */) {
		this.super('__init__', arguments);
		this.password = true;
		this.maxlength = 128;
		this.strength = true;
	},

	cfgvalue: function(section_id) {
		return '';
	},

	getConfirmOption: function() {
		var children = (this.section && Array.isArray(this.section.children)) ? this.section.children : [];
		var idx = children.indexOf(this);

		if (idx !== -1 && children[idx + 1] instanceof CBIPasswordConfirm)
			return children[idx + 1];

		return children.find(function(opt) {
			return opt instanceof CBIPasswordConfirm;
		}) || null;
	},

	updateStrength: function(strengthEl, value) {
		if (!strengthEl)
			return;

		if (!value) {
			strengthEl.replaceChildren();
			return;
		}

		var strongRegex = /^(?=.{8,})(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])(?=.*\W).*$/,
		    mediumRegex = /^(?=.{7,})(((?=.*[A-Z])(?=.*[a-z]))|((?=.*[A-Z])(?=.*[0-9]))|((?=.*[a-z])(?=.*[0-9]))).*$/,
		    enoughRegex = /(?=.{6,}).*/,
		    label, color;

		if (!enoughRegex.test(value)) {
			label = _('More Characters');
			color = 'red';
		}
		else if (strongRegex.test(value)) {
			label = _('Strong');
			color = 'green';
		}
		else if (mediumRegex.test(value)) {
			label = _('Medium');
			color = 'orange';
		}
		else {
			label = _('Weak');
			color = 'red';
		}

		strengthEl.replaceChildren(
			_('Password strength') + ': ',
			E('span', { 'style': 'color:' + color }, label)
		);
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		var node = this.super('renderWidget', [ section_id, option_index, cfgvalue ]);
		var input = node.querySelector('input');
		var confirmOpt = this.getConfirmOption();
		var strengthEl = null;

		if (confirmOpt) {
			confirmOpt._revealed = false;
			if (this.submitOnEnter && confirmOpt.submitOnEnter === undefined)
				confirmOpt.submitOnEnter = true;
		}

		if (this.strength) {
			strengthEl = E('div', { 'class': 'cbi-value-description' });
			node.appendChild(strengthEl);
		}

		if (input) {
			input.setAttribute('autocomplete', 'new-password');
			attachEnterSubmit(this, input);

			if (strengthEl || confirmOpt) {
				input.addEventListener('input', L.bind(function() {
					var confirmEl = confirmOpt ? confirmOpt.getUIElement(section_id) : null;

					if (strengthEl)
						this.updateStrength(strengthEl, input.value);

					if (confirmEl)
						confirmEl.triggerValidation();
				}, this));
			}

			if (confirmOpt) {
				new MutationObserver(function() {
					var revealed = (input.type !== 'password');
					var confirmEl = confirmOpt.getUIElement(section_id);
					var confirmRow = confirmEl ? confirmEl.node.closest('.cbi-value') : null;

					confirmOpt._revealed = revealed;
					if (confirmRow)
						confirmRow.style.display = revealed ? 'none' : '';

					if (confirmEl) {
						if (confirmEl.options)
							confirmEl.options.optional = revealed ? true : (confirmOpt.optional || confirmOpt.rmempty);

						if (revealed)
							confirmEl.setValue('');

						confirmEl.triggerValidation();
					}
				}).observe(input, { attributes: true, attributeFilter: [ 'type' ] });
			}
		}

		return node;
	}
});

var CBIPasswordConfirm = form.Value.extend({
	__init__: function(/* ... */) {
		this.super('__init__', arguments);
		this.password = true;
		this.maxlength = 128;
	},

	cfgvalue: function(section_id) {
		return '';
	},

	getPasswordOption: function() {
		if (typeof this.passwordOption === 'string' && this.section)
			return this.section.getOption(this.passwordOption);

		if (this.passwordOption)
			return this.passwordOption;

		var children = (this.section && Array.isArray(this.section.children)) ? this.section.children : [];
		var idx = children.indexOf(this);

		for (var i = idx - 1; i >= 0; i--) {
			if (children[i] instanceof CBIPassword)
				return children[i];
		}

		return children.find(function(opt) {
			return opt instanceof CBIPassword;
		}) || null;
	},

	renderWidget: function(section_id, option_index, cfgvalue) {
		var node = this.super('renderWidget', [ section_id, option_index, cfgvalue ]);
		var input = node.querySelector('input');
		var pwdOpt = this.getPasswordOption();

		if (this.submitOnEnter === undefined && pwdOpt && pwdOpt.submitOnEnter)
			this.submitOnEnter = true;

		if (input) {
			input.setAttribute('autocomplete', 'new-password');
			attachEnterSubmit(this, input);
		}

		return node;
	},

	validate: function(section_id, value) {
		if (this._revealed)
			return true;

		var valid = this.super('validate', [ section_id, value ]);
		if (valid !== true)
			return valid;

		var pwdOpt = this.getPasswordOption();
		var pwdEl = pwdOpt ? pwdOpt.getUIElement(section_id) : null;
		var expected = pwdEl ? pwdEl.getValue() : '';

		return ((value || '') === (expected || '')) ? true : _('Passwords do not match.');
	},

	parse: function(section_id) {
		if (this._revealed)
			return Promise.resolve();

		return this.super('parse', [ section_id ]);
	},

	write: function() {},
	remove: function() {}
});

return baseclass.extend({
	ZoneSelect: CBIZoneSelect,
	ZoneForwards: CBIZoneForwards,
	IPSelect: CBIIPSelect,
	NetworkSelect: CBINetworkSelect,
	DeviceSelect: CBIDeviceSelect,
	FolderSelect: CBIFolderSelect,
	UserSelect: CBIUserSelect,
	GroupSelect: CBIGroupSelect,
	FilePermissions: CBIFilePermissions,
	Password: CBIPassword,
	PasswordConfirm: CBIPasswordConfirm,
});
