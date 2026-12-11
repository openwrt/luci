'use strict';
'require baseclass';
'require uci';
'require network';
'require validation';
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

	handleCreateStaticLease4(lease, ev) {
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
		// odhcpd reports the assigned IID, otherwise derive it from the address
		const hostid = lease.iid ??
			(ip6arr ? ip6arr.slice(4).map(w => w.toString(16).padStart(4, '0')).join('').replace(/^0+(?=.)/, '') : null);

		// Combine DUID and IAID if both available
		const id = dhcptools.leaseDUIDIAID(lease);

		uci.set('dhcp', cfg, 'name', lease.hostname);
		if (id)
			uci.set('dhcp', cfg, 'duid', [ id.iaid ? `${id.duid}%${id.iaid}` : id.duid ]);
		if (lease.macaddr)
			uci.set('dhcp', cfg, 'mac', [lease.macaddr.toLowerCase()]);
		if (hostid)
			uci.set('dhcp', cfg, 'hostid', hostid);

		return uci.save()
			.then(L.bind(L.ui.changes.init, L.ui.changes))
			.then(L.bind(L.ui.changes.displayChanges, L.ui.changes));
	},

	/* "Edit static lease" for static leases, "Reserve IP" otherwise */
	renderStaticLeaseAction(lease, handler, isStatic) {
		const sid = dhcptools.staticLeaseSection(lease);

		if (sid)
			return E('button', {
				'class': 'cbi-button cbi-button-edit',
				'click': () => { location.href = L.url('admin/network/dhcp') + '#host=' + sid },
				'data-tooltip': _('Edit the static lease of this device')
			}, [ _('Edit static lease') ]);

		/* static, but not from (or no longer matching) a UCI host section */
		if (lease.static)
			return E('em', {
				'data-tooltip': _('This lease is static, but its configuration was not found')
			}, [ _('Static') ]);

		return E('button', {
			'class': 'cbi-button cbi-button-apply',
			'click': L.bind(handler, this, lease),
			'data-tooltip': _('Reserve a specific IP address for this device'),
			// Note: "disabled: false" doesn't work
			'disabled': isStatic || null
		}, [ _('Reserve IP') ]);
	},

	renderLeases(leaseinfo, hosts, macaddr) {
		const leases4 = leaseinfo.dhcp_leases4;
		const leases6 = leaseinfo.dhcp_leases6;
		if (leases4.length == 0 && leases6.length == 0)
			return E('em', _('No active leases found'));
		const isReadonlyView = !L.hasViewPermission();

		const actions = () => isReadonlyView ? [] : [ E('th', { 'class': 'th cbi-section-actions' }, _('Static Lease')) ];

		const table4 = dhcptools.leaseTable4({ 'id': 'status_leases4', 'class': 'table leases' }, actions());

		cbi_update_table(table4, leases4.map(L.bind(function(lease) {
			const columns = dhcptools.leaseColumns4(lease, hosts, macaddr);

			if (!isReadonlyView && lease.macaddr != null)
				columns.push(this.renderStaticLeaseAction(lease, this.handleCreateStaticLease4, dhcptools.hasStaticLease4(lease)));

			return columns;
		}, this)), E('em', _('No active leases found')));

		const table6 = dhcptools.leaseTable6({ 'id': 'status_leases6', 'class': 'table leases6' }, actions());

		cbi_update_table(table6, leases6.filter(lease => !lease.self_generated).map(L.bind(function(lease) {
			const columns = dhcptools.leaseColumns6(lease, hosts);

			if (!isReadonlyView && lease.duid)
				columns.push(this.renderStaticLeaseAction(lease, this.handleCreateStaticLease6, dhcptools.hasStaticLease6(lease)));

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
			table4,
			E('h3', _('Active DHCPv6 Leases')),
			table6,
			self_generated
		]);
	},

});
