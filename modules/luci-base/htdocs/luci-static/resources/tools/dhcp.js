'use strict';
'require baseclass';
'require network';
'require rpc';
'require uci';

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

	/* Return the active leases as { dhcp_leases4: [...], dhcp_leases6: [...] } */
	getLeases() {
		return callLeases().then(reply => ({
			dhcp_leases4: Array.isArray(reply.dhcp_leases) ? reply.dhcp_leases : [],
			dhcp_leases6: Array.isArray(reply.dhcp6_leases) ? reply.dhcp6_leases : []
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
