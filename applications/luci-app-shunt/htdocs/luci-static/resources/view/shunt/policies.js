'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require form';
'require network';
'require tools.widgets as widgets';
'require shunt.common as common';

// `shunt refresh` re-reads the domain and address files in the running
// daemon; its output is the count and the issues, worth showing as is.
// A list file is a bare name under /tmp/shunt or an absolute path.
function validateFile(section_id, value) {
	if (value && (/\s/.test(value) || (value.charAt(0) !== '/' && value.indexOf('/') !== -1))) {
		return _('Expecting a bare file name or an absolute path, without whitespace');
	}
	return true;
}

// The rules the daemon applies to a domain pattern, see match.uc: an
// optional leading `*.` and nothing else of the kind, label aligned, the
// same charset per label.
function validateDomain(section_id, value) {
	let v = String(value || '').trim().toLowerCase().replace(/\.+$/, '');

	if (!v)
		return true;
	if (v.indexOf('*.') === 0)
		v = v.substring(2);
	if (v.indexOf('*') !== -1)
		return _('A wildcard is only allowed as a leading *. label');
	if (v.length > 253 || !/^[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})*$/.test(v))
		return _('Expecting a domain like example.com or *.example.com');
	return true;
}

function handleRefresh() {
	return fs.exec('/usr/sbin/shunt', ['refresh'])
		.then(function (res) {
			const text = ((res.stdout || '') + (res.stderr || '')).trim();

			ui.addNotification(null, E('pre', {}, [text || _('No output')]),
				res.code === 0 ? 'info' : 'warning');
		})
		.catch(function (e) {
			ui.addNotification(null,
				E('p', {}, [_('Refresh failed: %s').format(e)]), 'error');
		});
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('shunt').catch(() => 0),
			uci.load('network').catch(() => 0),
			L.resolveDefault(network.getHostHints(), null)
		]);
	},

	render: function (data) {
		const hosts = data[2];

		if (!uci.sections('shunt').length) {
			ui.addNotification(null, E('p', _('No shunt config found!')), 'error');
			return;
		}

		let m, s, o;

		m = new form.Map('shunt', _('Policies'),
			_('Evaluated top to bottom - the first policy a packet matches \
				wins. Within one policy the selectors are ANDed: source plus domain means only that client, and only to those domains.'));
		s = m.section(form.GridSection, 'policy');
		s.addremove = true;
		s.anonymous = false;
		s.sortable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('Add policy');

		// The section name becomes an nftables identifier, so it is validated
		// where it is typed rather than silently skipped later.
		s.renderSectionAdd = function (extra_class) {
			const el = form.GridSection.prototype.renderSectionAdd.apply(this, arguments);
			const nameEl = el.querySelector('.cbi-section-create-name');

			if (nameEl) {
				ui.addValidator(nameEl, 'and(uciname,maxlength(24))', true);
			}

			return el;
		};

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;
		o.default = '1';
		o.editable = true;

		o = s.option(form.ListValue, 'action', _('Action'),
			_('Route the selected traffic into the interface below, \
				bypass it - a bypass policy marks nothing and exempts the traffic from every policy after it - or hand it to a transparent proxy on the router.'));
		o.value('route', _('Route into a policy interface'));
		o.value('bypass', _('Bypass - leave the traffic alone'));
		o.value('tproxy', _('Transparent proxy on the router'));
		o.default = 'route';
		o.editable = true;

		o = s.option(form.DynamicList, 'interface', _('Interface'),
			_('The device or logical interface this policy routes into. A \
				netifd name is resolved to its device; any other device name is used as entered. \
				Several interfaces are used in order: new connections go to the first one that works and move to the next one when it goes down or, with probe targets set, stops answering; running connections stay where they started.'));
		o.rmempty = false;
		o.depends('action', 'route');
		o.textvalue = function (section_id) {
			const v = L.toArray(this.cfgvalue(section_id));
			return v.length ? v.join(' › ') : '-';
		};

		uci.sections('network', 'interface').forEach(function (n) {
			if (n['.name'] !== 'loopback') {
				o.value(n['.name'], '%s (%s)'.format(n['.name'], _('interface')));
			}
		});

		o = s.option(form.Value, 'tproxy_port', _('Proxy Port'),
			_('The port the transparent proxy listens on, for tcp and udp. \
				It must listen on loopback or on the wildcard address. Needs kmod-nft-tproxy.'));
		o.datatype = 'port';
		o.rmempty = false;
		o.depends('action', 'tproxy');

		o = s.option(form.ListValue, 'fallback', _('Fallback Behavior'),
			_('What new traffic does when the interface is down or, for a \
				transparent proxy, when nothing listens on its port.'));
		o.value('main', _('Fall through to the normal uplink'));
		o.value('block', _('Block the traffic (killswitch)'));
		o.default = 'main';
		o.depends('action', 'route');
		o.depends('action', 'tproxy');

		o = s.option(form.Flag, 'keep_local', _('Keep Local Traffic'),
			_('Traffic to networks the routing table already has a route for \
				- your other subnets, your static routes - stays on the normal path instead of entering the policy interface. Turn this off only for a hermetic killswitch.'));
		o.default = '1';
		o.rmempty = false;
		o.modalonly = true;
		o.depends('action', 'route');

		o = s.option(form.Flag, 'inbound', _('Inbound Connections'),
			_('Connections that come in on this policy\'s interfaces - a port forward, a service on the router - answer back through the same interface, also when the default route is elsewhere. Needs no selector of its own.'));
		o.modalonly = true;
		o.depends('action', 'route');

		o = s.option(form.DynamicList, 'src', _('Source Addresses'),
			_('Client addresses or prefixes this policy applies to. Leave empty to apply to every client.'));
		o.datatype = 'ipaddr';
		o.modalonly = true;

		if (hosts)
			for (const [addr, hint] of hosts.getIPHints())
				o.value(addr, '%s (%s)'.format(addr, hint));

		o = s.option(form.DynamicList, 'src_mac', _('Source MAC Addresses'),
			_('Client MACs this policy applies to, ORed with the addresses above.'));
		o.datatype = 'macaddr';
		o.modalonly = true;

		if (hosts)
			for (const [mac, hint] of hosts.getMACHints())
				o.value(mac, '%s (%s)'.format(mac, hint || '?'));

		o = s.option(widgets.DeviceSelect, 'src_dev', _('Source Devices'),
			_('Everything arriving on these devices, ORed with the client selectors \
				above - a whole guest network or VLAN, in IPv4 and IPv6 alike, whatever prefix it gets. Not the router\'s own traffic. For domains, add the device to the observed devices as well.'));
		o.multiple = true;
		o.noaliases = true;
		o.modalonly = true;

		o = s.option(form.MultiValue, 'proto', _('Protocols'),
			_('Restrict to tcp, udp or both. A port without a protocol covers both.'));
		o.value('tcp', 'tcp');
		o.value('udp', 'udp');
		o.modalonly = true;

		o = s.option(form.DynamicList, 'dport', _('Destination Ports'),
			_('Single ports or ranges like 8000-8080, ANDed with the addresses below. Ports alone select that traffic from every client.'));
		o.datatype = 'or(port, portrange)';
		o.modalonly = true;

		o = s.option(form.DynamicList, 'sport', _('Source Ports'),
			_('Single ports or ranges, the port a connection is opened from. Not the replies of a server - see Inbound Connections for those.'));
		o.datatype = 'or(port, portrange)';
		o.modalonly = true;

		o = s.option(form.DynamicList, 'dst', _('Destination Addresses'),
			_('Destination addresses or prefixes to route into this policy.'));
		o.datatype = 'ipaddr';
		o.modalonly = true;

		o = s.option(form.DynamicList, 'dst_file', _('Destination Address Files'),
			_('Files with one address or prefix per line, IPv4 and IPv6 mixed, \
				for large published ranges. A bare name lives under /tmp/shunt, an absolute path is used as given. After the file changed, refresh below.'));
		o.placeholder = 'ranges.txt';
		o.modalonly = true;
		o.validate = validateFile;

		o = s.option(form.DynamicList, 'domain', _('Domains'),
			_('example.com matches that name only, *.example.com matches its \
				subdomains but not the apex - list both to cover both. A CDN name the domain points to by CNAME matches as well.'));
		o.modalonly = true;
		o.validate = validateDomain;

		o = s.option(form.DynamicList, 'domain_file', _('Domain Files'),
			_('Files with one domain pattern per line, for large or \
				community-maintained lists. A bare name lives under /tmp/shunt, an absolute path is used as given. Entries from a file are learned by the DNS observer only, never polled; after the file changed, refresh below.'));
		o.placeholder = 'community.txt';
		o.modalonly = true;
		o.validate = validateFile;

		o = s.option(form.Value, 'gw4', _('IPv4 Gateway Override'),
			_('Only needed when the gateway discovered from netifd is wrong, and only for a policy with a single interface. \
				Point to point interfaces need no gateway at all.'));
		o.datatype = 'ip4addr';
		o.modalonly = true;

		o = s.option(form.Value, 'gw6', _('IPv6 Gateway Override'),
			_('The same for IPv6: only when the discovered gateway is wrong, and only for a policy with a single interface.'));
		o.datatype = 'ip6addr';
		o.modalonly = true;

		s = m.section(form.TypedSection, 'global');
		s.anonymous = true;
		s.addremove = false;
		s.render = L.bind(function () {
			const ro = common.readOnly(m) || null;

			return E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-positive important',
					'style': 'float:none',
					'disabled': ro,
					'click': ui.createHandlerFn(this, function () {
						return common.handleAction('restart');
					})
				}, [_('Save & Restart')]),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'float:none',
					'disabled': ro,
					'click': ui.createHandlerFn(this, function () {
						return handleRefresh();
					})
				}, [_('Refresh List Files')])
			]);
		});

		return m.render();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
