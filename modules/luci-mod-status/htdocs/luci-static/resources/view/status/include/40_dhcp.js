'use strict';
'require baseclass';
'require uci';
'require network';
'require validation';
'require tools.dhcp as dhcptools';

return baseclass.extend({
	title: _('DHCP Leases'),

	isMACStatic: {},
	isDUIDStatic: {},
	isDUIDIAIDStatic: {},

	load() {
		return Promise.all([
			dhcptools.getLeases(),
			network.getHostHints(),
			network.fetchFingerprints(),
			L.resolveDefault(uci.load('dhcp'))
		]);
	},

	render([dhcp_leases, host_hints, ufp_list]) {
		if (dhcptools.hasDHCPServer())
			return this.renderLeases(dhcp_leases, host_hints, ufp_list);

		return null;
	},

	handleCreateStaticLease(lease, ev) {
		ev.currentTarget.classList.add('spinning');
		ev.currentTarget.disabled = true;
		ev.currentTarget.blur();

		const cfg = uci.add('dhcp', 'host');
		uci.set('dhcp', cfg, 'name', lease.hostname);
		uci.set('dhcp', cfg, 'ip', lease.ipaddr);
		uci.set('dhcp', cfg, 'mac', [lease.macaddr.toLowerCase()]);

		return uci.save()
			.then(L.bind(L.ui.changes.init, L.ui.changes))
			.then(L.bind(L.ui.changes.displayChanges, L.ui.changes));
	},

	handleCreateStaticLease6(lease, ev) {
		ev.currentTarget.classList.add('spinning');
		ev.currentTarget.disabled = true;
		ev.currentTarget.blur();

		const cfg = uci.add('dhcp', 'host');
		const ip6addr = lease.ip6addrs?.[0]?.replace(/\/128$/, '');
		const ip6arr = ip6addr ? validation.parseIPv6(ip6addr) : null;

		// Combine DUID and IAID if both available
		// (note that we know that lease.duid is set here)
		let duid_iaid = lease.duid.toLowerCase();
		if (lease.iaid)
			duid_iaid += `%${lease.iaid}`.toLowerCase();

		uci.set('dhcp', cfg, 'name', lease.hostname);
		uci.set('dhcp', cfg, 'duid', [duid_iaid]);
		if (lease.macaddr)
			uci.set('dhcp', cfg, 'mac', [lease.macaddr.toLowerCase()]);
		if (ip6arr)
			uci.set('dhcp', cfg, 'hostid', (ip6arr[6] * 0x10000 + ip6arr[7]).toString(16));

		return uci.save()
			.then(L.bind(L.ui.changes.init, L.ui.changes))
			.then(L.bind(L.ui.changes.displayChanges, L.ui.changes));
	},

	renderLeases(dhcp_leases, hosts, macaddr) {
		const leases = dhcp_leases.dhcp_leases4;
		const leases6 = dhcp_leases.dhcp_leases6;
		if (leases.length == 0 && leases6.length == 0)
			return E('em', _('No active leases found'));
		const isReadonlyView = !L.hasViewPermission();
		this.isMACStatic = Object.create(null);
		this.isDUIDStatic = Object.create(null);
		this.isDUIDIAIDStatic = Object.create(null);

		for (const host of uci.sections('dhcp', 'host')) {

			for (const mac of L.toArray(host.mac).map(m => m.toLowerCase()))
				this.isMACStatic[mac] = true;

			for (const duid_iaid of L.toArray(host.duid).map(m => m.toLowerCase())) {
				const parts = duid_iaid.split('%').length;

				if (parts == 1)
					this.isDUIDStatic[duid_iaid] = true;
				else if (parts == 2)
					this.isDUIDIAIDStatic[duid_iaid] = true;
			}
		};

		const actions = () => isReadonlyView ? [] : [ E('th', { 'class': 'th cbi-section-actions' }, _('Static Lease')) ];

		const table = dhcptools.leaseTable4({ 'id': 'status_leases', 'class': 'table leases' }, actions());

		cbi_update_table(table, leases.map(L.bind(function(lease) {
			const columns = dhcptools.leaseColumns4(lease, hosts, macaddr);

			if (!isReadonlyView && lease.macaddr != null) {
				columns.push(E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': L.bind(this.handleCreateStaticLease, this, lease),
					'data-tooltip': _('Reserve a specific IP address for this device'),
					'disabled': this.isMACStatic[lease.macaddr.toLowerCase()]
				}, [ _('Reserve IP') ]));
			}

			return columns;
		}, this)), E('em', _('No active leases found')));

		const table6 = dhcptools.leaseTable6({ 'id': 'status_leases6', 'class': 'table leases6' }, actions());

		cbi_update_table(table6, leases6.filter(lease => !lease.self_generated).map(L.bind(function(lease) {
			const columns = dhcptools.leaseColumns6(lease, hosts);
			const duid = lease.duid?.toLowerCase();
			const iaid = lease.iaid?.toLowerCase();

			// Note: "disabled: false" doesn't work
			let disabled = null;
			if (!duid)
				disabled = true;
			else if (duid && this.isDUIDStatic[duid])
				disabled = true;
			else if (duid && iaid && this.isDUIDIAIDStatic[`${duid}%${iaid}`])
				disabled = true;

			if (!isReadonlyView && lease.duid) {
				columns.push(E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': L.bind(this.handleCreateStaticLease6, this, lease),
					'data-tooltip': _('Reserve a specific IP address for this device'),
					'disabled': disabled
				}, [ _('Reserve IP') ]));
			}

			return columns;
		}, this)), E('em', _('No active leases found')));

		let self_generated = E([]);

		if (dhcptools.odhcpdServesDHCPv6()) {
			const table_sg = dhcptools.selfGeneratedTable({ 'id': 'status_self_generated', 'class': 'table leases6' });

			cbi_update_table(table_sg, leases6.filter(lease => lease.self_generated)
				.map(lease => dhcptools.selfGeneratedColumns(lease, hosts)),
				E('em', _('No self-generated addresses found')));

			self_generated = E([
				E('h3', _('Self-generated IPv6 Addresses')),
				table_sg
			]);
		}

		return E([
			E('h3', _('Active DHCPv4 Leases')),
			table,
			E('h3', _('Active DHCPv6 Leases')),
			table6,
			self_generated
		]);
	},

});
