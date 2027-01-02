'use strict';
'require baseclass';
'require network';
'require rpc';
'require validation';
'require view.dashboard.lib.system as system';

const callAttachments = rpc.declare({
	object: 'luci.dashboard', method: 'topology', reject: true,
	filter: reply => Array.isArray(reply?.bridges) && Array.isArray(reply?.neighbours) ? reply : null
});
const MAC_RE = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/;

function text(value) {
	return typeof(value) === 'string' ? value.trim() : '';
}

function macAddress(value) {
	const mac = text(value).toUpperCase();
	return MAC_RE.test(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac.slice(0, 2), 16) & 1) ? mac : null;
}

function liveNeighbour(item) {
	if (!item || item.stale === true)
		return false;
	if (typeof(item.state) === 'number')
		return (item.state & 0x1a) !== 0;
	if (typeof(item.state) === 'string') {
		const state = item.state.trim().toUpperCase();
		return !state || state === 'REACHABLE' || state === 'DELAY' || state === 'PROBE';
	}
	return true;
}

// Compare IPv4/IPv6 addresses independently of compression, case and prefix
// length. This is only an identity key; preserve the supplied spelling for display.
function addressKey(value) {
	const scoped = text(value).replace(/\/\d+$/, '').toLowerCase().split('%');
	if (!scoped[0] || scoped.length > 2)
		return null;
	const v4 = !scoped[1] && validation.parseIPv4(scoped[0]);
	if (v4)
		return v4.join('.');
	const v6 = validation.parseIPv6(scoped[0]);
	return v6 ? v6.map(word => word.toString(16)).join(':') + (scoped[1] ? '%' + scoped[1] : '') : null;
}

function addresses(values) {
	return Array.isArray(values) ? values.map(text).filter(value => addressKey(value)) : [];
}

function byId(a, b) {
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function names(values) {
	return Array.isArray(values) ? Array.from(new Set(values.map(text).filter(Boolean))) : [];
}

function modeLabel(mode) {
	if (mode === 'ap' || mode === 'ap-wds')
		return _('Access point');
	if (mode === 'sta' || mode === 'sta-wds')
		return _('Wireless uplink');
	if (mode === 'mesh')
		return _('Mesh peers');
	return _('Wireless peers');
}

return baseclass.extend({
	isMac(value) {
		return MAC_RE.test(text(value));
	},

	loadConnections() {
		// Share network.js and system.js snapshots with the other widgets.
		return Promise.all([
			L.resolveDefault(network.getNetworks(), null),
			L.resolveDefault(network.getHostHints(), null),
			L.resolveDefault(network.getDevices(), []),
			L.resolveDefault(callAttachments(), null),
			L.resolveDefault(network.getWANNetworks(), []),
			L.resolveDefault(network.getWAN6Networks(), []),
			system.board()
		]).then(data => this.collectConnections(data));
	},

	collectConnections([ interfaces, hints, devices, observations, wan, wan6, board ]) {
		const localMACs = new Set(devices.map(dev => dev.getMAC()?.toUpperCase()).filter(Boolean));
		const deviceData = dev => ({
			id: dev.getName?.(),
			type: dev.getType?.(),
			mac: dev.getMAC?.()?.toUpperCase(),
			// getCarrier() turns a missing link record into false. Keep it unknown.
			carrier: typeof(dev.dev?.link?.carrier) === 'boolean' ? dev.dev.link.carrier : null,
			speed: dev.getSpeed?.() ?? null
		});
		const upstreams = [];
		for (const [ family, list ] of [ [ 4, wan ], [ 6, wan6 ] ]) {
			for (const net of list || []) {
				const name = net.getName();
				if (upstreams.some(item => item.family === family && item.network === name))
					continue;
				const gateway = family === 4 ? net.getGatewayAddr() : net.getGateway6Addr();
				upstreams.push({
					family,
					network: name,
					device: net.getL3Device()?.getName() || null,
					gateway: gateway && gateway !== '0.0.0.0' && gateway !== '::' ? gateway : null,
					up: net.isUp()
				});
			}
		}

		return {
			router: {
				hostname: board?.hostname || null,
				model: board?.model || null,
				// This is the endpoint being managed, not an inferred LAN interface.
				managementAddress: typeof(window) === 'object' ? (window.location?.hostname?.replace(/^\[|\]$/g, '') || null) : null,
				upstreams
			},
			observations: observations || null,
			devices: devices.map(deviceData).filter(dev => dev.id),
			interfaces: interfaces?.filter(net => net.getName() !== 'loopback' && net.getL3Device()?.getName() !== 'lo').map(net => {
				const l3 = net.getL3Device(), l2 = net.getL2Device?.(), cfg = net.getDevice(), dev = l3 || l2 || cfg;
				const cfgName = cfg?.getName() || '';
				return {
					id: net.getName(),
					name: net.getName(),
					device: dev?.getName() || '',
					l3Device: l3?.getName() || null,
					alias: cfgName.startsWith('@') ? cfgName.slice(1) : null,
					protocol: net.getProtocol(),
					type: dev?.getType() || '',
					up: net.isUp(),
					ports: (dev?.getPorts() || []).map(deviceData)
				};
			}) || null,
			hosts: hints ? Object.entries(hints.hosts || {}).filter(([ mac ]) => !localMACs.has(mac.toUpperCase())).map(([ mac, hint ]) => ({
				mac: mac.toUpperCase(),
				name: hint.name || mac,
				addresses: L.toArray(hint.ipaddrs || hint.ipv4).concat(L.toArray(hint.ip6addrs || hint.ipv6))
			})) : null
		};
	},

	buildModel(snapshot) {
		const source = snapshot || {};
		const connections = source.connections || {};
		const router = source.router || connections.router || {};
		const wifi = source.wifi || {};
		const groups = new Map();
		const radios = new Map();
		const upstreams = new Map();
		const memberIds = new Set();
		const interfaces = Array.isArray(connections.interfaces) ? connections.interfaces : [];
		const observations = connections.observations || {};
		const devices = new Map((connections.devices || []).map(device => [ device.id, device ]));
		const localMACs = new Set((connections.devices || []).map(device => macAddress(device.mac)).filter(Boolean));
		const accessFor = (group, id, data) => {
			group.accessById ||= new Map();
			let access = group.accessById.get(id);
			if (!access) {
				access = Object.assign({ id, members: [] }, data);
				group.accessById.set(id, access);
			}
			return access;
		};
		const addMember = (group, member) => {
			(group.macs ||= new Set()).add(member.mac);
			group.members.push(member);
		};

		const interfaceById = new Map();
		for (const item of interfaces) {
			const name = text(item?.id);
			if (name && name !== 'loopback' && text(item.device) !== 'lo')
				interfaceById.set(name, item);
		}
		const resolvedInterfaces = new Map();
		for (const [ name, item ] of interfaceById) {
			const seen = new Set([ name ]);
			let cur = item, aliased = false, rootName = name;
			while (cur) {
				const ref = text(cur.alias) || (text(cur.device).startsWith('@') ? text(cur.device).slice(1) : '');
				if (!ref || seen.has(ref))
					break;
				seen.add(ref);
				aliased = true;
				rootName = ref;
				const next = interfaceById.get(ref);
				if (!next)
					break;
				cur = next;
			}
			resolvedInterfaces.set(name, { item, target: cur, rootName, aliased });
		}

		const networkGroups = new Map(), deviceGroups = new Map();
		const orderedInterfaces = Array.from(resolvedInterfaces.values())
			.sort((a, b) => Number(a.aliased) - Number(b.aliased));
		for (const { item, target, rootName, aliased } of orderedInterfaces) {
			const name = text(item.id), displayName = text(item.name) || name;
			const rawDev = text(item.device), targetDev = text(target?.device);
			const concreteDevice = (!rawDev.startsWith('@') && rawDev) ? rawDev
				: (!targetDev.startsWith('@') ? targetDev : '');
			let group = (concreteDevice && deviceGroups.get(concreteDevice)) ||
				(aliased && rootName && networkGroups.get(rootName)) || null;
			if (!group) {
				const effectiveType = (concreteDevice && concreteDevice === targetDev ? target?.type : item.type) || item.type;
				group = {
					id: 'net:' + name, name: displayName, names: [ displayName ], icon: 'devices',
					kind: 'logical', relation: 'logical', network: name, networks: [ name ],
					context: concreteDevice || rawDev || text(item.protocol),
					active: typeof(item.up) === 'boolean' ? item.up : null,
					device: concreteDevice || rawDev, type: effectiveType, protocol: item.protocol,
					members: [], wifiNetworks: [], errors: [], radios: 0
				};
				groups.set(group.id, group);
			}
			else {
				if (!group.networks.includes(name))
					group.networks.push(name);
				if (!group.names.includes(displayName))
					group.names.push(displayName);
				group.name = group.names.join(' / ');
				if (item.up === true)
					group.active = true;
				else if (item.up === false && group.active === null)
					group.active = false;
				if ((!group.device || group.device.startsWith('@')) && (concreteDevice || rawDev)) {
					group.device = concreteDevice || rawDev;
					group.context = concreteDevice || rawDev || group.context;
				}
				if ((!group.type || group.type === 'alias') && item.type && item.type !== 'alias')
					group.type = item.type;
			}
			networkGroups.set(name, group);
			if (concreteDevice && !deviceGroups.has(concreteDevice))
				deviceGroups.set(concreteDevice, group);
		}

		// These are reported default-route links, not Internet reachability or
		// policy-routing decisions. Families share a reported device or interface identity.
		const routes = (Array.isArray(router.upstreams) ? router.upstreams : []).filter(item => item?.family === 4 || item?.family === 6);
		const owners = new Map(), ambiguous = new Set();
		for (const { device, family, network } of routes) {
			if (!device || !network)
				continue;
			const key = family + ':' + device;
			if (owners.has(key) && owners.get(key) !== network)
				ambiguous.add(device);
			owners.set(key, network);
		}
		for (const item of routes) {
			const network = text(item.network), device = text(item.device);
			const gateway = addressKey(item.gateway);
			if (!network && !device)
				continue;
			const id = device && !ambiguous.has(device) ? 'device:' + device : 'network:' + network;
			if (!upstreams.has(id))
				upstreams.set(id, { id, device, names: [], families: [], states: [], gateways: [], gatewayAddresses: [], network, tab: 'internet', icon: 'internet' });
			const up = upstreams.get(id);
			if (network && !up.names.includes(network))
				up.names.push(network);
			if (!up.families.includes(item.family))
				up.families.push(item.family);
			up.states.push(item.up === true);
			if (gateway && ![ '0.0.0.0', '0:0:0:0:0:0:0:0' ].includes(gateway) && !up.gateways.includes(gateway)) {
				up.gateways.push(gateway);
				up.gatewayAddresses.push(text(item.gateway));
			}
		}
		const upstreamList = Array.from(upstreams.values());
		const represented = new Set(upstreamList.flatMap(up => up.names));
		for (const { item, target, rootName, aliased } of resolvedInterfaces.values()) {
			const rawDev = text(item.device);
			const linkDev = item.l3Device || (aliased ? target?.l3Device : null) ||
				(!rawDev.startsWith('@') && rawDev ? rawDev : null);
			const up = (linkDev && upstreams.get('device:' + linkDev)) ||
				(aliased && rootName && upstreams.get('network:' + rootName));
			if (up && item.id && !represented.has(item.id)) {
				(up.linked ||= []).push(item.id);
				represented.add(item.id);
			}
		}
		for (const up of upstreamList) {
			up.name = up.names.concat(up.linked || []).join(' / ') || up.id.slice(7);
			const allUp = up.states.every(Boolean), anyUp = up.states.some(Boolean);
			const state = allUp ? _('Link up') : anyUp ? _('Mixed link state') : _('Link down');
			up.detail = _('Default route: %s').format(up.families.sort().map(family => 'IPv' + family).join(' / '));
			if (!allUp)
				up.detail += ' · ' + state;
			up.hint = [ allUp ? state : null, up.linked ? _('Same link: %s').format(up.linked.join(', ')) : null ].filter(Boolean).join(' · ');
			up.active = anyUp;
			up.status = allUp ? 'up' : anyUp ? 'warn' : 'down';
		}

		const wirelessGroup = radio => {
			const id = 'wifi:' + radio.id;
			if (!groups.has(id))
				groups.set(id, {
					id, name: radio.name, icon: 'wireless', kind: radio.ap ? 'wireless' : 'peer',
					relation: 'logical', tab: 'wifi', network: radio.id,
					context: [ modeLabel(radio.mode), radio.band ].filter(Boolean).join(' · '),
					active: radio.active, members: [], wifiNetworks: [], errors: [], radios: 0
				});
			return groups.get(id);
		};
		const groupFor = (radio, bindings) => {
			if (!radio.ap || !bindings.length)
				return wirelessGroup(radio);
			const targets = Array.from(new Set(bindings.map(name => networkGroups.get(name)?.id || ('net:' + name))));
			if (targets.length !== 1)
				return wirelessGroup(radio);
			const id = targets[0];
			if (!groups.has(id)) {
				const group = {
					id, name: bindings[0], names: [ bindings[0] ], icon: 'devices',
					kind: 'logical', relation: 'logical', tab: 'wifi',
					network: radio.id, networks: bindings.slice(),
					context: _('Reported wireless binding'), active: radio.active,
					members: [], wifiNetworks: [], errors: [], radios: 0
				};
				groups.set(id, group);
				for (const name of bindings)
					networkGroups.set(name, group);
			}
			return groups.get(id);
		};
		const linkRadio = (group, radio) => {
			if (group.accessById?.has('wifi:' + radio.id))
				return;
			accessFor(group, 'wifi:' + radio.id, {
				name: radio.name, network: radio.id, icon: 'wireless', kind: 'wireless', active: radio.active, known: radio.known,
				meta: [ !radio.ap ? modeLabel(radio.mode) : null, radio.band ].filter(Boolean).join(' · ') || null,
				detail: [ modeLabel(radio.mode), radio.band, radio.known ? null : _('Data unavailable') ].filter(Boolean).join(' · ')
			});
			group.wifiNetworks.push(radio.id);
			group.radios++;
			if (!radio.known)
				group.errors.push(radio.id);
		};

		for (const item of Array.isArray(wifi.networks) ? wifi.networks : []) {
			const id = text(item?.id), mode = text(item?.mode) || 'ap';
			if (!id || radios.has(id) || mode === 'monitor')
				continue;
			const radio = {
				id, name: text(item.name) || id, device: text(item.device), mode, ap: mode === 'ap' || mode === 'ap-wds',
				band: text(item.band), active: item.active === true, known: item.clientsKnown !== false,
				bindings: names(item.interfaces)
			};
			radios.set(id, radio);
			linkRadio(groupFor(radio, radio.bindings), radio);
		}

		for (const item of Array.isArray(wifi.clients) ? wifi.clients : []) {
			const radio = radios.get(text(item?.network)), mac = macAddress(item?.mac);
			if (!radio || !mac)
				continue;
			const bindings = Array.isArray(item.interfaces) ? names(item.interfaces) : radio.bindings;
			const group = groupFor(radio, bindings);
			linkRadio(group, radio);
			const id = group.id + '|' + radio.id + '|' + mac;
			if (memberIds.has(id))
				continue;
			memberIds.add(id);
			const ips = addresses(item.addresses), name = text(item.name);
			const associated = radio.mode === 'mesh' ? item.associated === true : item.associated !== false;
			const displayTitle = name && name !== '?' ? name : mac;
			const primaryIp = ips[0]?.replace(/\/\d+$/, '');
			addMember(group, {
				id, name: displayTitle, icon: radio.ap ? 'devices' : 'router',
				tab: 'wifi', network: radio.id, mac, relation: associated ? 'observed' : 'unknown',
				access: 'wifi:' + radio.id, addresses: ips,
				detail: associated ? (primaryIp || (displayTitle.toUpperCase() !== mac ? mac : '')) : _('Peer state unknown'),
				context: [ radio.name, radio.band, modeLabel(radio.mode), associated ? '' : _('Peer state unknown') ].filter(Boolean).join(' · ')
			});
		}

		// Netifd supplies membership and carrier information independently of Wi-Fi.
		const wirelessDevices = new Set(Array.from(radios.values(), radio => radio.device).filter(Boolean));
		const bridgesByName = new Map((observations.bridges || []).map(bridge => [ bridge.device, bridge ]));
		const vlanLinks = new Map();
		for (const item of observations.vlans || []) {
			const dev = text(item?.device), parent = text(item?.parent), vid = Number(item?.id);
			if (dev && parent && Number.isInteger(vid) && vid > 0 && vid < 4095)
				vlanLinks.set(dev, { parent, vlan: vid });
		}
		for (const group of groups.values()) {
			if (!group.device || vlanLinks.has(group.device))
				continue;
			const match = /^(.+)\.(\d+)$/.exec(group.device);
			const vid = match ? Number(match[2]) : 0;
			if (match && bridgesByName.has(match[1]) && vid > 0 && vid < 4095)
				vlanLinks.set(group.device, { parent: match[1], vlan: vid });
		}
		const isBridgeFiltered = bridge => !!bridge && (
			bridge.filtering === true || bridge.vlans != null ||
			(bridge.entries || []).some(entry => Number(entry?.vlan) > 0)
		);
		const bridgeHasVlanSubgroups = new Set();
		for (const group of groups.values()) {
			const vlanInfo = vlanLinks.get(group.device);
			if (vlanInfo && bridgesByName.has(vlanInfo.parent))
				bridgeHasVlanSubgroups.add(vlanInfo.parent);
		}
		const groupBindings = new Map();
		for (const group of groups.values()) {
			if (group.kind !== 'logical' || !group.device)
				continue;
			const vlanInfo = vlanLinks.get(group.device);
			if (vlanInfo && bridgesByName.has(vlanInfo.parent)) {
				groupBindings.set(group, { bridge: bridgesByName.get(vlanInfo.parent), vlan: vlanInfo.vlan });
				continue;
			}
			const bridge = bridgesByName.get(group.device);
			if (!bridge)
				continue;
			if (!isBridgeFiltered(bridge)) {
				groupBindings.set(group, { bridge, vlan: null });
				continue;
			}
			const pvid = Number(bridge.pvid);
			if (Number.isInteger(pvid) && pvid > 0 && pvid < 4095)
				groupBindings.set(group, { bridge, vlan: pvid });
			else if (!bridgeHasVlanSubgroups.has(bridge.device))
				groupBindings.set(group, { bridge, vlan: null });
		}

		const configuredPorts = new Map();
		for (const item of interfaceById.values()) {
			const group = networkGroups.get(text(item.id));
			if (!group)
				continue;
			const list = configuredPorts.get(group) || [];
			for (const port of item.ports || []) {
				devices.set(port.id, port);
				list.push(port.id);
			}
			configuredPorts.set(group, list);
		}
		for (const group of groups.values()) {
			if (group.kind !== 'logical')
				continue;
			const configured = configuredPorts.get(group) || [];
			const binding = groupBindings.get(group);
			let ports;
			if (binding) {
				if (binding.vlan != null) {
					if (binding.bridge.vlans && typeof(binding.bridge.vlans) === 'object') {
						ports = names(binding.bridge.vlans[String(binding.vlan)] || []);
					}
					else {
						const entryPorts = (binding.bridge.entries || [])
							.filter(entry => Number(entry?.vlan) === binding.vlan)
							.map(entry => entry.port);
						ports = names(configured.length ? configured : (entryPorts.length ? entryPorts : (binding.bridge.members || [])));
					}
				}
				else {
					ports = names([ ...configured, ...(binding.bridge.members || []) ]);
				}
			}
			else {
				ports = names(configured);
			}
			if (!ports.length && group.device && !group.device.startsWith('@') &&
			    group.type !== 'bridge' && !bridgesByName.has(group.device))
				ports.push(group.device);
			for (const name of ports) {
				const device = devices.get(name) || {};
				if (device.type === 'wifi' || wirelessDevices.has(name))
					continue;
				const devType = device.type || (name === group.device ? group.type : '');
				const kind = [ 'tunnel', 'wireguard', 'vlan', 'vrf', 'alias' ].includes(devType) ? 'virtual' : 'port';
				const speed = Number(device.speed);
				const speedText = speed > 0
					? '%s %s'.format(speed >= 1000 ? speed / 1000 : speed, speed >= 1000 ? _('Gbit/s') : _('Mbit/s'))
					: null;
				accessFor(group, 'device:' + name, {
					name, meta: speedText, device: name, kind, icon: kind === 'port' ? 'ethernet' : 'devices',
					active: device.carrier === null || device.carrier === undefined ? null : device.carrier,
					detail: [ kind === 'virtual' ? (group.protocol || _('Virtual interface')) : _('Network interface'),
						device.carrier === true ? _('Link up') : device.carrier === false ? _('Link down') : _('Link state unknown'),
						speedText ].filter(Boolean).join(' · ')
				});
			}
		}

		const hosts = new Map();
		const remember = item => {
			const mac = macAddress(item?.mac);
			if (!mac || localMACs.has(mac))
				return null;
			let host = hosts.get(mac);
			if (!host) {
				host = { mac, name: mac, addresses: [], keys: new Set() };
				hosts.set(mac, host);
			}
			if (text(item.name) && item.name !== '?' && item.name.toUpperCase() !== mac)
				host.name = item.name;
			for (const raw of Array.isArray(item.addresses) ? item.addresses : [ item.address ]) {
				const address = text(raw), key = addressKey(address);
				if (key && !host.keys.has(key)) {
					host.keys.add(key);
					host.addresses.push(address);
				}
			}
			return host;
		};
		const liveNeighbours = (observations.neighbours || []).filter(liveNeighbour);
		for (const item of connections.hosts || [])
			remember(item);
		for (const item of liveNeighbours)
			remember(item);
		for (const bridge of observations.bridges || [])
			for (const entry of bridge.entries || [])
				remember(entry);

		const groupsByDevice = new Map();
		for (const group of groups.values()) {
			if (!group.device)
				continue;
			let list = groupsByDevice.get(group.device);
			if (!list)
				groupsByDevice.set(group.device, list = []);
			list.push(group);
		}

		const attach = (group, host, access, relation, evidence) => {
			if (!host || group.macs?.has(host.mac))
				return;
			if (access === 'unlocated')
				accessFor(group, access, { name: _('Interface not identified'), icon: 'devices', kind: 'unknown', detail: _('Network known; interface not identified') });
			const primaryIp = host.addresses[0]?.replace(/\/\d+$/, '');
			addMember(group, {
				id: group.id + '|' + host.mac, mac: host.mac, name: host.name, icon: 'devices',
				network: group.network, access, addresses: host.addresses.slice(), relation,
				detail: primaryIp || (host.name.toUpperCase() !== host.mac ? host.mac : ''), context: evidence
			});
		};
		const bridgeOwners = new Map();
		for (const [ group, binding ] of groupBindings) {
			const key = binding.bridge.device + '#' + (binding.vlan != null ? binding.vlan : '*');
			let list = bridgeOwners.get(key);
			if (!list)
				bridgeOwners.set(key, list = []);
			list.push(group);
		}
		for (const bridge of observations.bridges || []) {
			if (!bridge.available)
				continue;
			const locationsByGroup = new Map();
			for (const entry of bridge.entries || []) {
				const mac = macAddress(entry.mac);
				if (!mac || !entry.port)
					continue;
				const vid = Number(entry.vlan);
				const owners = (Number.isInteger(vid) && vid > 0
					? (bridgeOwners.get(bridge.device + '#' + vid) || bridgeOwners.get(bridge.device + '#*'))
					: bridgeOwners.get(bridge.device + '#*'));
				if (owners?.length !== 1)
					continue;
				const group = owners[0];
				let locations = locationsByGroup.get(group);
				if (!locations)
					locationsByGroup.set(group, locations = new Map());
				if (!locations.has(mac))
					locations.set(mac, entry.port);
				else if (locations.get(mac) !== entry.port)
					locations.set(mac, null); // More than one reported port.
			}
			for (const [ group, locations ] of locationsByGroup) {
				for (const [ mac, port ] of locations) {
					if (port) {
						if (!group.accessById?.has('device:' + port))
							continue;
						attach(group, hosts.get(mac), 'device:' + port, 'observed', _('Discovered via %s').format(port));
					}
					else {
						attach(group, hosts.get(mac), 'unlocated', 'logical', _('Multiple interfaces reported'));
					}
				}
			}
		}
		const isUpstreamOnly = group =>
			group.kind === 'logical' &&
			(group.networks || [ group.network ]).every(name => represented.has(name)) &&
			group.type !== 'bridge' && !bridgesByName.has(group.device) && !group.radios &&
			Array.from(group.accessById?.values() || []).every(access => access.device === group.device);
		for (const neighbour of liveNeighbours) {
			const mac = macAddress(neighbour.mac), addrKey = addressKey(neighbour.address);
			if (mac && addrKey)
				for (const up of upstreamList)
					if ((!up.device || up.device === neighbour.device) && up.gateways.includes(addrKey))
						(up.gatewayMacs ||= new Set()).add(mac);
		}
		for (const neighbour of liveNeighbours) {
			const mac = macAddress(neighbour.mac);
			const owners = mac ? groupsByDevice.get(neighbour.device) : null;
			if (owners?.length !== 1)
				continue;
			const group = owners[0], addrKey = addressKey(neighbour.address);
			if (isUpstreamOnly(group))
				continue;
			if (group.type !== 'bridge' && !group.radios && upstreamList.some(up =>
				(group.networks || [ group.network ]).some(name => up.names.includes(name) || up.linked?.includes(name)) &&
				(up.gateways.includes(addrKey) || up.gatewayMacs?.has(mac))))
				continue;
			const access = 'device:' + neighbour.device;
			const identified = group.type !== 'bridge' && !bridgesByName.has(neighbour.device) &&
				group.accessById?.size === 1 && group.accessById.has(access);
			attach(group, hosts.get(mac), identified ? access : 'unlocated', 'logical', _('Address observed on %s').format(neighbour.device));
		}
		for (const up of upstreamList)
			delete up.gatewayMacs;

		for (const group of groups.values()) {
			// Sort once; each access inherits the same order as the network.
			group.members.sort(byId);
			for (const member of group.members)
				group.accessById.get(member.access).members.push(member);
			group.access = Array.from(group.accessById?.values() || []);
			delete group.accessById;
			delete group.names;
			const deviceCount = group.macs?.size || 0;
			delete group.macs;
			const count = group.members.length;
			const quantity = group.kind === 'peer'
				? N_(count, '%d reported peer', '%d reported peers').format(count)
				: N_(count, '%d wireless association', '%d wireless associations').format(count);
			group.detail = [ group.context, count ? quantity : group.errors.length ? _('Data unavailable') : group.active ? _('Link up') : _('Link down') ].filter(Boolean).join(' · ');
			group.summary = count ? quantity : group.errors.length ? _('Wireless association data unavailable.')
				: group.radios ? _('No wireless associations reported.') : _('Endpoint attachment not reported.');
			const ports = group.access?.filter(access => access.kind === 'port' || access.kind === 'virtual') || [];
			if (ports.length || group.members.some(member => member.access?.startsWith('device:') || member.access === 'unlocated')) {
				group.detail = [
					group.context,
					ports.length ? N_(ports.length, '%d interface', '%d interfaces').format(ports.length) : null,
					deviceCount ? N_(deviceCount, '%d device', '%d devices').format(deviceCount) : null
				].filter(Boolean).join(' · ');
				group.summary = count ? N_(count, '%d device', '%d devices').format(count) : _('No endpoint attachment reported.');
			}
			if (group.kind === 'logical') {
				group.detail = count ? N_(deviceCount, '%d device', '%d devices').format(deviceCount)
					: group.errors.length ? _('Data unavailable') : group.active === true ? _('Link up')
						: group.active === false ? _('Link down') : _('Link state unknown');
				if (!count && !group.errors.length && typeof(group.active) === 'boolean')
					group.status = group.active ? 'up' : 'down';
			}
			if (count && group.errors.length) {
				group.detail = _('%s (partial)').format(group.detail);
				group.summary += ' · ' + _('Some wireless data is unavailable.');
			}
		}

		return {
			router: { id: 'router', name: text(router.hostname) || text(router.model) || _('This device'), detail: text(router.managementAddress) || text(router.model), icon: 'router', tab: 'system' },
			upstreams: upstreamList.sort(byId),
			groups: Array.from(groups.values()).filter(group => !(
				group.kind === 'logical' && (group.networks || [ group.network ]).every(name => represented.has(name)) &&
				!group.radios && !group.members.length && group.access.every(access => access.device === group.device)
			)).sort(byId),
			interfacesAvailable: Array.isArray(connections.interfaces),
			wifiAvailable: source.wifi != null,
			wifiSupported: source.wifiSupported ?? source.wifi != null,
			partial: !connections.observations || !!observations.partial
		};
	}
});
