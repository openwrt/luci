'use strict';
'require ui';
'require form';
'require network';
'require firewall';
'require fs';
'require uci';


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
 * Get the LuCI logins from the login sections in `/etc/config/rpcd`.
 * A login whose password is `$p$<user>` uses that Unix account's
 * password; `unix` names the account, and is null for a login that
 * keeps its own password hash. The caller's ACL must allow reading the
 * rpcd uci config.
 * @returns {Promise<{username: string, unix: ?string}[]>}
 */
function getLogins() {
    return uci.load('rpcd').then(function() {
        return uci.sections('rpcd', 'login').filter(function(s) {
            return s.username;
        }).map(function(s) {
            var pw = s.password ?? '';

            return {
                username: s.username,
                unix: pw.startsWith('$p$') ? pw.substring(3) : null
            };
        });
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
			const ifaces = [];

			if (!this.filter(section_id, name))
				continue;

			for (let n of networks) {
				const network = this.lookupNetwork(n);

				if (!network)
					continue;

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

				L.dom.content(label, val == '' ? _('Output zone') : _('Destination zone'));

				if (val == '') {
					if (L.dom.callClassMethod(node, 'getValue') == '')
						L.dom.callClassMethod(node, 'setValue', '*');

					const emptyval = node.querySelector('[data-value=""]');
					const anyval = node.querySelector('[data-value="*"]');

					L.dom.content(anyval.querySelector('span'), E('strong', _('Any zone')));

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
						L.dom.content(emptyval.querySelector('span'), [
							E('strong', _('Device')), E('span', ' (%s)'.format(_('input')))
						]);
					if (opt[0]?.allowany && anyval && emptyval) {
						L.dom.content(anyval.querySelector('span'), [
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
			datatype: this.multiple ? 'list(uciname)' : 'uciname',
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
				L.dom.append(rv, ' ');

			L.dom.append(rv, this.renderIfaceBadge(network));
			shown.push(name);
		}

		if (this.keepunknown) {
			for (const name of values.filter(v => !shown.includes(v))) {
				if (rv.firstChild)
					L.dom.append(rv, ' ');

				L.dom.append(rv, this.renderUnknownBadge(name));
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
				L.dom.append(item.lastChild, [ ' (', networks.map(function(n) { return n.getName() }).join(', '), ')' ]);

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

				choices[k] = E([
					E('img', {
						'title': _('Absent Interface'),
						'src': L.resource('icons/ethernet_disabled.svg')
					}),
					E('span', { 'class': 'hide-open' }, [ k ]),
					E('span', { 'class': 'hide-close'}, [ '%s: "%h"'.format(_('Absent Interface'), k) ])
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
			this.userlist == 'rpcd'
				? getLogins().then(function(logins) {
					return logins.map(function(l) { return l.username });
				})
				: getUsers(),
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


return L.Class.extend({
	ZoneSelect: CBIZoneSelect,
	ZoneForwards: CBIZoneForwards,
	IPSelect: CBIIPSelect,
	NetworkSelect: CBINetworkSelect,
	DeviceSelect: CBIDeviceSelect,
	FolderSelect: CBIFolderSelect,
	UserSelect: CBIUserSelect,
	GroupSelect: CBIGroupSelect,
	getLogins: getLogins,
});
