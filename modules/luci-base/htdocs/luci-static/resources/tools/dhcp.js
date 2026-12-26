'use strict';
'require baseclass';
'require network';
'require rpc';
'require uci';
'require ui';
'require validation';

const callLeases = rpc.declare({
	object: 'luci-rpc',
	method: 'getDHCPLeases',
	expect: { '': {} }
});

const callDUIDHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getDUIDHints',
	expect: { '': {} }
});

const callRemoveLease4 = rpc.declare({
	object: 'dhcp',
	method: 'remove_active_lease4',
	params: [ 'interface', 'address', 'mac', 'reconf' ]
});

const callRemoveLease6 = rpc.declare({
	object: 'dhcp',
	method: 'remove_active_lease6',
	params: [ 'interface', 'duid', 'type', 'iaid', 'reconf' ]
});

/* Return the daemon serving DHCPv4 ('dnsmasq' or 'odhcpd'), or null */
function dhcpv4Server() {
	if (L.hasSystemFeature('odhcpd') && uci.get('dhcp', 'odhcpd', 'maindhcp') == '1')
		return L.hasSystemFeature('odhcpd', 'dhcpv4') ? 'odhcpd' : null;

	return L.hasSystemFeature('dnsmasq') ? 'dnsmasq' : null;
}

/* Return the daemon serving DHCPv6 ('dnsmasq' or 'odhcpd'), or null */
function dhcpv6Server() {
	if (L.hasSystemFeature('odhcpd'))
		return 'odhcpd';

	return L.hasSystemFeature('dnsmasq', 'dhcpv6') ? 'dnsmasq' : null;
}

/*
 * Return the lowercase DUID and IAID (or null) of a '<duid>[%<iaid>]' value: a DUID of 10 to
 * 130 bytes (DUID_MAX_LEN) in hex, an IAID of 1 to 8 hex digits; null if the value is invalid
 */
function parseDUIDIAID(value) {
	const m = String(value ?? '').toLowerCase().match(/^((?:[0-9a-f]{2}){10,130})(?:%([0-9a-f]{1,8}))?$/);

	return m ? { duid: m[1], iaid: m[2] ?? null } : null;
}

/* Return the DUID and IAID of a lease like parseDUIDIAID(), or null */
function leaseDUIDIAID(lease) {
	return parseDUIDIAID(lease.iaid ? `${lease.duid}%${lease.iaid}` : lease.duid);
}

/* Return whether a host section (static lease) lists the MAC address of a lease */
function hostHasMAC(host, lease) {
	const mac = lease.macaddr?.toLowerCase();

	return !!mac && L.toArray(host.mac).some(m => m.toLowerCase() == mac);
}

/* Return whether a host section (static lease) lists the DUID of a lease, without or with its IAID */
function hostHasDUID(host, lease) {
	const id = leaseDUIDIAID(lease);

	return !!id && L.toArray(host.duid).some(v => {
		const entry = parseDUIDIAID(v);

		return entry?.duid == id.duid && (entry.iaid == null || entry.iaid == id.iaid);
	});
}

/* Return the remaining time of a lease */
function formatExpiry(lease) {
	if (lease.expires === false)
		return E('em', _('unlimited'));

	if (lease.expires <= 0)
		return E('em', _('expired'));

	return '%t'.format(lease.expires);
}

/* Return a table with a header row of the titles (null ones left out) and the extra header cells */
function leaseTable(attrs, titles, extra) {
	return E('table', Object.assign({ 'class': 'table' }, attrs), [
		E('tr', { 'class': 'tr table-titles' }, [
			...titles.filter(t => t != null).map(t => E('th', { 'class': 'th' }, t)),
			...L.toArray(extra)
		])
	]);
}

/* Return the hostname of a DHCPv4 lease, with the name of its host hint if that differs */
function hostname4(lease, hosts) {
	const name = (lease.macaddr && hosts) ? hosts.getHostnameByMACAddr(lease.macaddr) : null;

	if (name && lease.hostname && lease.hostname != name)
		return '%s (%s)'.format(lease.hostname, name);

	return lease.hostname;
}

/* Return the hostname of a DHCPv6 lease, with the name (or an address) of its host hint if that differs */
function hostname6(lease, hosts) {
	const mac = (lease.macaddr && hosts) ? lease.macaddr : null;
	const name = mac ? (hosts.getHostnameByMACAddr(mac) || hosts.getIPAddrByMACAddr(mac) || hosts.getIP6AddrByMACAddr(mac)) : null;

	if (name && lease.hostname && lease.hostname != name && lease.ip6addr != name)
		return '%s (%s)'.format(lease.hostname, name);

	return lease.hostname || name;
}

/* Return the addresses cell of a DHCPv6 lease */
function addresses6(lease) {
	return lease.ip6addrs ? lease.ip6addrs.join('<br />') : lease.ip6addr;
}

/* The static lease options a reserveURL() can fill in, true for lists */
const reserveOptions = { name: false, ip: false, mac: true, duid: true, hostid: false };

/* Return the sort key of an IPv4 address, '~' (after all keys) if there is none */
function addrKey4(addr) {
	const octets = validation.parseIPv4(addr ?? '');
	return octets ? octets.map(o => '%03d'.format(o)).join('') : '~';
}

/* Return the sort key of an IPv6 address or prefix, null if there is none */
function addrKey6(addr) {
	const words = validation.parseIPv6(String(addr ?? '').split('/')[0]);
	return (words && words.some(w => w)) ? words.map(w => '%04x'.format(w)).join('') : null;
}

/* Return the sort keys of a DHCPv6 lease: its lowest ULA, then its lowest address or prefix */
function addrKeys6(lease) {
	const keys = L.toArray(lease.ip6addrs ?? lease.ip6addr).map(addrKey6).filter(k => k).sort();
	return [ keys.find(k => /^f[cd]/.test(k)) ?? '~', keys[0] ?? '~' ];
}

/* Compare two arrays of sort keys; the first one is the interface name */
function compareKeys(a, b) {
	for (let i = 0; i < a.length; i++) {
		const rv = i ? (a[i] < b[i] ? -1 : a[i] > b[i] ? 1 : 0) : L.naturalCompare(a[i], b[i]);
		if (rv)
			return rv;
	}

	return 0;
}

/* Sort leases by the keys returned by keyFn */
function sortLeases(leases, keyFn) {
	return leases.map(lease => [ keyFn(lease), lease ])
		.sort((a, b) => compareKeys(a[0], b[0]))
		.map(item => item[1]);
}

/*
 * Which daemon serves DHCP, decided as in the dnsmasq init script: odhcpd serves DHCPv6 whenever
 * it is installed, and also DHCPv4 with maindhcp, which leaves dnsmasq no DHCP at all. Daemons
 * are assumed to be enabled; dnsmasq's answers are for the whole system, odhcpd's optionally for
 * a dhcp section. All but hasDHCPServer() need the dhcp config to be loaded.
 */
return baseclass.extend({
	/* Return whether a DHCP server is installed */
	hasDHCPServer() {
		return L.hasSystemFeature('dnsmasq') || L.hasSystemFeature('odhcpd');
	},

	/* Return whether a daemon serves DHCPv4 */
	hasDHCPv4Server() {
		return dhcpv4Server() != null;
	},

	/* Return whether a daemon serves DHCPv6 */
	hasDHCPv6Server() {
		return dhcpv6Server() != null;
	},

	/* Return whether dnsmasq serves DHCPv4 or DHCPv6 */
	dnsmasqServesDHCP() {
		return this.dnsmasqServesDHCPv4() || this.dnsmasqServesDHCPv6();
	},

	/* Return whether dnsmasq serves DHCPv4 */
	dnsmasqServesDHCPv4() {
		return dhcpv4Server() == 'dnsmasq';
	},

	/* Return whether dnsmasq serves DHCPv6 */
	dnsmasqServesDHCPv6() {
		return dhcpv6Server() == 'dnsmasq';
	},

	/* Return whether odhcpd serves DHCPv4 or DHCPv6, on a dhcp section if given */
	odhcpdServesDHCP(section) {
		return this.odhcpdServesDHCPv4(section) || this.odhcpdServesDHCPv6(section);
	},

	/* Return whether odhcpd serves DHCPv4, on a dhcp section if given */
	odhcpdServesDHCPv4(section) {
		return dhcpv4Server() == 'odhcpd' && (!section || section.dhcpv4 == 'server');
	},

	/* Return whether odhcpd serves DHCPv6, on a dhcp section if given; a hybrid downstream acts as server */
	odhcpdServesDHCPv6(section) {
		return dhcpv6Server() == 'odhcpd' && (!section || section.dhcpv6 == 'server' ||
			(section.dhcpv6 == 'hybrid' && section.master != '1'));
	},

	/* Return the [name, label] pair for a dnsmasq instance selector */
	generateDnsmasqInstanceEntry(d) {
		const idx = d['.index'], name = d['.name'], anon = d['.anonymous'];
		const label = anon ? `dnsmasq[${idx}]` : name;
		const parts = [`${idx} (${_('Name')}: ${label}`];
		if (d.domain) parts.push(`${_('Domain')}: ${d.domain}`);
		if (d.local) parts.push(`${_('Local')}: ${d.local}`);
		return [name, parts.join(', ') + ')'];
	},

	/*
	 * Return the active leases as { dhcp_leases4: [...], dhcp_leases6: [...] }, DHCPv4 leases sorted by
	 * interface, address and MAC address, DHCPv6 leases by interface, lowest ULA (leases without one
	 * last), lowest address or prefix, DUID and IAID
	 */
	getLeases() {
		return callLeases().then(reply => ({
			dhcp_leases4: sortLeases(Array.isArray(reply.dhcp_leases) ? reply.dhcp_leases : [],
				lease => [ lease.interface ?? '', addrKey4(lease.ipaddr), lease.macaddr ?? '' ]),
			dhcp_leases6: sortLeases(Array.isArray(reply.dhcp6_leases) ? reply.dhcp6_leases : [],
				lease => [ lease.interface ?? '', ...addrKeys6(lease), lease.duid ?? '', lease.iaid ?? '' ])
		}));
	},

	/* Return the known DHCPv6 clients by '<duid>[%<iaid>]', with their hostname, macaddr and ip6addrs */
	getDUIDHints() {
		return callDUIDHints();
	},

	/*
	 * Remove an odhcpd lease of getLeases(); with reconf, a client which supports it is asked
	 * to renew first and the lease goes when it does (or doesn't react)
	 */
	removeLease(lease, reconf) {
		if (lease.ip6addr)
			return callRemoveLease6(lease.interface, lease.duid, lease.type,
				lease.iaid ? parseInt(lease.iaid, 16) : undefined, reconf);

		return callRemoveLease4(lease.interface, lease.ipaddr, lease.macaddr, reconf);
	},

	/*
	 * Return the URL of the DHCP page which opens a new static lease with values, an object of
	 * host section options (name, ip, mac, duid, hostid)
	 */
	reserveURL(values) {
		const params = new URLSearchParams();

		for (const [key, value] of Object.entries(values))
			for (const item of L.toArray(value ?? []))
				params.append(key, item);

		return L.url('admin/network/dhcp') + '#reserve?' + params;
	},

	/* Return the static lease values (see reserveURL()) of a DHCPv4 lease */
	staticLeaseValues4(lease) {
		return {
			name: lease.hostname,
			ip: lease.ipaddr,
			mac: lease.macaddr ? [ lease.macaddr.toLowerCase() ] : null
		};
	},

	/* Return the static lease values (see reserveURL()) of a DHCPv6 lease */
	staticLeaseValues6(lease) {
		const ip6addr = lease.ip6addrs?.[0]?.replace(/\/128$/, '');
		const ip6arr = ip6addr ? validation.parseIPv6(ip6addr) : null;
		/* odhcpd reports the assigned IID, otherwise derive it from the address */
		const hostid = lease.iid ??
			(ip6arr ? ip6arr.slice(4).map(w => w.toString(16).padStart(4, '0')).join('').replace(/^0+(?=.)/, '') : null);
		const id = leaseDUIDIAID(lease);

		return {
			name: lease.hostname,
			duid: id ? [ id.iaid ? `${id.duid}%${id.iaid}` : id.duid ] : null,
			mac: lease.macaddr ? [ lease.macaddr.toLowerCase() ] : null,
			/* Pad to whole bytes, as the IPv6 token option expects */
			hostid: hostid ? (hostid.length % 2 ? `0${hostid}` : hostid) : null
		};
	},

	/* Return the values of a reserveURL() hash, or null if it isn't one */
	parseReserveURL(hash) {
		if (!hash.startsWith('#reserve?'))
			return null;

		const params = new URLSearchParams(hash.slice('#reserve?'.length));
		const values = {};

		for (const [key, isList] of Object.entries(reserveOptions)) {
			const items = params.getAll(key).filter(item => item);

			if (items.length)
				values[key] = isList ? items : items[0];
		}

		return values;
	},

	/* Return the DUID and IAID of a '<duid>[%<iaid>]' value, see parseDUIDIAID() above */
	parseDUIDIAID(value) {
		return parseDUIDIAID(value);
	},

	/* Return the DUID and IAID of a lease, see leaseDUIDIAID() above */
	leaseDUIDIAID(lease) {
		return leaseDUIDIAID(lease);
	},

	/* Return whether a static lease (host section) lists the MAC address of a DHCPv4 lease */
	hasStaticLease4(lease) {
		return uci.sections('dhcp', 'host').some(host => hostHasMAC(host, lease));
	},

	/* Return whether a static lease (host section) lists the DUID of a DHCPv6 lease */
	hasStaticLease6(lease) {
		return uci.sections('dhcp', 'host').some(host => hostHasDUID(host, lease));
	},

	/*
	 * Return the host section odhcpd reports for a static lease, or null. Anonymous section
	 * names depend on their position, so until odhcpd has reloaded a changed config the name
	 * can refer to another section: only return it if the section matches the lease.
	 */
	staticLeaseSection(lease) {
		const sid = lease.uci_section;
		const host = sid ? uci.get('dhcp', sid) : null;

		if (host?.['.type'] != 'host')
			return null;

		return (hostHasMAC(host, lease) || hostHasDUID(host, lease)) ? sid : null;
	},

	/*
	 * Return the action buttons of a DHCPv4 lease (null if none): "Edit static lease" or "Reserve IP",
	 * and for odhcpd "Renew lease" or "Forget lease". opts.edit(sid) and opts.reserve(values) handle
	 * the first two, by default on the DHCP page.
	 */
	leaseActions4(lease, opts) {
		if (lease.macaddr == null)
			return null;

		return E('div', {}, [
			this.staticLeaseAction(lease, this.staticLeaseValues4(lease), this.hasStaticLease4(lease), opts), ' ',
			this.removeLeaseAction(lease)
		]);
	},

	/* Return the action buttons of a DHCPv6 lease, see leaseActions4() */
	leaseActions6(lease, opts) {
		if (!lease.duid)
			return null;

		return E('div', {}, [
			this.staticLeaseAction(lease, this.staticLeaseValues6(lease), this.hasStaticLease6(lease), opts), ' ',
			this.removeLeaseAction(lease)
		]);
	},

	/* Return the action button of a self-generated address, see leaseActions4() */
	selfGeneratedActions(lease) {
		return this.removeLeaseAction(lease);
	},

	/* Return "Edit static lease" for static leases, "Reserve IP" otherwise, see leaseActions4() */
	staticLeaseAction(lease, values, isStatic, opts) {
		const sid = this.staticLeaseSection(lease);

		if (sid)
			return E('button', {
				'class': 'cbi-button cbi-button-edit',
				'click': () => opts?.edit ? opts.edit(sid) : (location.href = L.url('admin/network/dhcp') + '#host=' + sid),
				'data-tooltip': _('Edit the static lease of this device')
			}, [ _('Edit static lease') ]);

		/* static, but not from (or no longer matching) a UCI host section */
		if (lease.static)
			return E('em', {
				'data-tooltip': _('This lease is static, but its configuration was not found')
			}, [ _('Static') ]);

		return E('button', {
			'class': 'cbi-button cbi-button-apply',
			'click': () => opts?.reserve ? opts.reserve(values) : (location.href = this.reserveURL(values)),
			'data-tooltip': _('Reserve a specific IP address for this device'),
			// Note: "disabled: false" doesn't work
			'disabled': isStatic || null
		}, [ _('Reserve IP') ]);
	},

	/*
	 * Return the button removing an odhcpd lease: clients which support it (accept_reconf) are
	 * asked to renew first, other leases (and leases which are already being reconfigured) can
	 * only be forgotten, as can registered (self-generated) addresses
	 */
	removeLeaseAction(lease) {
		if (!('accept_reconf' in lease) || (lease.ip6addr && !lease.type))
			return E([]);

		if (lease.type == 'self-generated')
			return E('button', {
				'class': 'cbi-button cbi-button-negative',
				'click': ev => this.handleRemoveLease(lease, true, ev),
				'data-tooltip': _('Forget the addresses the device has registered; it registers them again if it still uses them')
			}, [ _('Forget addresses') ]);

		const forget = lease.reconfiguring || !lease.accept_reconf;

		return E('button', {
			'class': 'cbi-button cbi-button-negative',
			'click': ev => this.handleRemoveLease(lease, forget, ev),
			'data-tooltip': lease.reconfiguring
				? _('The device has been asked to renew its lease; forget the lease without waiting for it')
				: forget
					? _('The device does not support being asked to renew; forget the lease')
					: _('Ask the device to renew its lease now; the lease is forgotten if the device does not respond')
		}, [ forget ? _('Forget lease') : _('Renew lease') ]);
	},

	/* Remove a lease (see removeLease()), after a warning if it is forgotten */
	handleRemoveLease(lease, forget, ev) {
		const btn = ev.currentTarget;
		const remove = () => {
			btn.classList.add('spinning');
			btn.disabled = true;
			return this.removeLease(lease, !forget).catch(e => ui.addNotification(null,
				E('p', _('Unable to remove the lease: %s').format(e.message)), 'error'));
		};

		if (!forget || lease.type == 'self-generated')
			return remove();

		ui.showModal(_('Forget lease'), [
			E('p', _('The lease is forgotten at once and its address can be given to another device. The device itself is not told: if it is still connected, it keeps using the address until it renews its lease, which can cause address conflicts.')),
			E('p', _('Only forget leases of devices which are gone.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': () => { ui.hideModal(); remove(); }
				}, _('Forget lease'))
			])
		]);
	},

	/* Return a DHCPv4 lease table with its header row; extra are the headers of the caller's own columns */
	leaseTable4(attrs, extra) {
		return leaseTable(attrs, [
			this.odhcpdServesDHCPv4() ? _('Interface') : null,
			_('Hostname'), _('IPv4 address'), _('MAC address'), _('DUID'), _('IAID'), _('Remaining time')
		], extra);
	},

	/* Return a DHCPv6 lease table with its header row, see leaseTable4() */
	leaseTable6(attrs, extra) {
		return leaseTable(attrs, [
			this.odhcpdServesDHCPv6() ? _('Interface') : null,
			_('Hostname'), _('IPv6 addresses'), _('DUID'), _('IAID'), _('Remaining time')
		], extra);
	},

	/* Return a table of self-generated (RFC 9686) IPv6 addresses with its header row, see leaseTable4() */
	selfGeneratedTable(attrs, extra) {
		return leaseTable(attrs, [
			this.odhcpdServesDHCPv6() ? _('Interface') : null,
			_('Hostname'), _('IPv6 addresses'), _('DUID'), _('Remaining time')
		], extra);
	},

	/*
	 * Return the cells of a DHCPv4 lease table row (see leaseTable4()); hosts is the Hosts object
	 * of network.getHostHints(), fingerprints those of network.fetchFingerprints()
	 */
	leaseColumns4(lease, hosts, fingerprints) {
		return [
			...(this.odhcpdServesDHCPv4() ? [ lease.interface || '-' ] : []),
			'%h'.format(hostname4(lease, hosts) || '-'),
			lease.ipaddr,
			'%h'.format(network.formatMACAddr(lease.macaddr, fingerprints)),
			lease.duid || '-',
			lease.iaid || '-',
			formatExpiry(lease)
		];
	},

	/* Return the cells of a DHCPv6 lease table row, see leaseTable6() and leaseColumns4() */
	leaseColumns6(lease, hosts) {
		return [
			...(this.odhcpdServesDHCPv6() ? [ lease.interface || '-' ] : []),
			'%h'.format(hostname6(lease, hosts) || '-'),
			addresses6(lease),
			lease.duid || '-',
			lease.iaid || '-',
			formatExpiry(lease)
		];
	},

	/* Return the cells of a self-generated address table row, see selfGeneratedTable() and leaseColumns4() */
	selfGeneratedColumns(lease, hosts) {
		return [
			...(this.odhcpdServesDHCPv6() ? [ lease.interface || '-' ] : []),
			'%h'.format(hostname6(lease, hosts) || '-'),
			addresses6(lease),
			lease.duid || '-',
			formatExpiry(lease)
		];
	}
});
