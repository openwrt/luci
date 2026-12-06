'use strict';
'require baseclass';
'require rpc';
'require uci';

const callLeases = rpc.declare({
	object: 'luci-rpc',
	method: 'getDHCPLeases',
	expect: { '': {} }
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

	/* Return the active leases as { dhcp_leases4: [...], dhcp_leases6: [...] } */
	getLeases() {
		return callLeases().then(reply => ({
			dhcp_leases4: Array.isArray(reply.dhcp_leases) ? reply.dhcp_leases : [],
			dhcp_leases6: Array.isArray(reply.dhcp6_leases) ? reply.dhcp6_leases : []
		}));
	}
});
