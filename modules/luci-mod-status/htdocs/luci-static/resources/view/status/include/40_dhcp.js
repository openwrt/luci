'use strict';
'require baseclass';
'require uci';
'require network';
'require tools.dhcp as dhcptools';

return baseclass.extend({
	title: _('DHCP Leases'),

	load() {
		return Promise.all([
			dhcptools.getLeases(),
			network.getHostHints(),
			network.fetchFingerprints(),
			L.resolveDefault(uci.load('dhcp'))
		]);
	},

	render([leaseinfo, host_hints, ufp_list]) {
		if (dhcptools.hasDHCPServer())
			return this.renderLeases(leaseinfo, host_hints, ufp_list);

		return null;
	},

	renderLeases(leaseinfo, hosts, macaddr) {
		const leases4 = leaseinfo.dhcp_leases4;
		const leases6 = leaseinfo.dhcp_leases6;
		if (leases4.length == 0 && leases6.length == 0)
			return E('em', _('No active leases found'));
		const isReadonlyView = !L.hasViewPermission();

		const actions = () => isReadonlyView ? [] : [ E('th', { 'class': 'th cbi-section-actions' }, _('Actions')) ];

		const table4 = dhcptools.leaseTable4({ 'id': 'status_leases4', 'class': 'table leases' }, actions());

		cbi_update_table(table4, leases4.map(lease => {
			const columns = dhcptools.leaseColumns4(lease, hosts, macaddr);
			const buttons = dhcptools.leaseActions4(lease);

			if (!isReadonlyView && buttons)
				columns.push(buttons);

			return columns;
		}), E('em', _('No active leases found')));

		const table6 = dhcptools.leaseTable6({ 'id': 'status_leases6', 'class': 'table leases6' }, actions());

		cbi_update_table(table6, leases6.filter(lease => !lease.self_generated).map(lease => {
			const columns = dhcptools.leaseColumns6(lease, hosts);
			const buttons = dhcptools.leaseActions6(lease);

			if (!isReadonlyView && buttons)
				columns.push(buttons);

			return columns;
		}), E('em', _('No active leases found')));

		let self_generated = E([]);

		if (dhcptools.odhcpdServesDHCPv6()) {
			const table_sg = dhcptools.selfGeneratedTable({ 'id': 'status_self_generated', 'class': 'table leases6' }, actions());

			cbi_update_table(table_sg, leases6.filter(lease => lease.self_generated).map(lease => {
				const columns = dhcptools.selfGeneratedColumns(lease, hosts);

				if (!isReadonlyView)
					columns.push(dhcptools.selfGeneratedActions(lease));

				return columns;
			}),
				E('em', _('No self-generated addresses found')));

			self_generated = E([
				E('h3', _('Self-generated IPv6 Addresses')),
				table_sg
			]);
		}

		return E([
			E('h3', _('Active DHCPv4 Leases')),
			table4,
			E('h3', _('Active DHCPv6 Leases')),
			table6,
			self_generated
		]);
	},

});
