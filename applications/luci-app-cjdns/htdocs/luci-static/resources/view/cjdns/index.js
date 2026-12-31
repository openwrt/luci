/* You may redistribute this program and/or modify it under the terms of
 * the GNU General Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later version.
 */

'use strict';
'require form';
'require rpc';
'require uci';
'require ui';
'require view';
'require tools.widgets as widgets';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const callGetConfig = rpc.declare({
	object: 'luci.cjdns',
	method: 'getJSON',
	expect: { '': {} }
});

const callSetConfig = rpc.declare({
	object: 'luci.cjdns',
	method: 'setJSON',
	params: ['config'],
	expect: { '': {} }
});

function getServiceStatus() {
	return L.resolveDefault(callServiceList('cjdns'), {}).then(function (res) {
		let isRunning = false;
		try {
			isRunning = res['cjdns']['instances']['instance1']['running'];
		} catch (ignored) {}
		return isRunning;
	});
}

// cjdns refers to an interface by its 1-based position among the sections of its type
function setInterfaceChoices(option, sectionType, formatLabel) {
	option.load = function(section_id) {
		this.keylist = [];
		this.vallist = [];

		uci.sections('cjdns', sectionType).forEach((iface, i) => {
			this.value(String(i + 1), formatLabel(iface));
		});

		return this.super('load', [ section_id ]);
	};
}

return view.extend({
	load() {
		return Promise.all([
			getServiceStatus(),
			L.resolveDefault(callGetConfig(), {})
		]);
	},

	render([isRunning, cjdroute]) {
		let m, s, o, ss, so;

		m = new form.Map('cjdns', _('cjdns'),
			_('Implements an encrypted IPv6 network using public-key cryptography for address allocation and a distributed hash table for routing.') + '<br />' +
			_('This provides near-zero-configuration networking, and prevents many of the security and scalability issues that plague existing networks.') + '<br />' +
			_('See <a %s>documentation</a>.')
				.format('href="https://github.com/cjdelisle/cjdns/blob/master/README.md" target="_blank"')
		);

		s = m.section(form.NamedSection, 'cjdns', 'config');

		s.tab('overview', _('Overview'));
		s.tab('peers', _('Peers'));
		s.tab('ip_tunnels', _('IP Tunnel'));
		s.tab('settings', _('Settings'));
		s.tab('conf', 'cjdroute.conf');

		o = s.taboption('overview', form.DummyValue, '_status', _('Status'));
		o.rawhtml = true;
		o.cfgvalue = function(section_id) {
			let span = '<b><span style="color:%s">%s</span></b>';
			const renderHTML = isRunning ?
				String.format(span, 'green', _('Running')) :
				String.format(span, 'red', _('Not Running'));
			return renderHTML;
		};

		o = s.taboption('peers', form.SectionValue, '__password__', form.TableSection, 'password', _('Authorized Passwords'),
			_('Anyone offering one of the these passwords will be allowed to peer with you on the existing UDP and Ethernet interfaces.'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'user', _('User/Name'),
			_('Must be unique.') );
		so = ss.option(form.Value, 'contact', _('Contact'),
			_('Optional, for out-of-band communication.') );
		so = ss.option(form.Value, 'password', _('Password'),
			_('Hand out to your peer, in accordance with the peering best practices of the network.') );


		o = s.taboption('peers', form.SectionValue, '__udppeers__', form.TableSection, 'udp_peer', _('Outgoing UDP Peers'),
			_('For peering via public IP networks, the peer handed you their Public Key and IP address/port along with a password.') + '<br />' +
			_('IPv6 addresses should be entered with square brackets, like so:') + '<code>[2001::1]</code>.');
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'user', _('User/Name') );
		so = ss.option(form.ListValue, 'interface', _('UDP interface') );
		setInterfaceChoices(so, 'udp_interface',
			iface => '%s:%s'.format(iface.address || '?', iface.port || '?'));
		so = ss.option(form.Value, 'address', _('IP address') );
		so = ss.option(form.Value, 'port', _('Port') );
		so.datatype = 'portrange';
		so = ss.option(form.Value, 'public_key', _('Public key') );
		so = ss.option(form.Value, 'password', _('Password') );


		o = s.taboption('peers', form.SectionValue, '__ethpeers__', form.TableSection, 'eth_peer', _('Outgoing Ethernet Peers'),
			_('For peering via local Ethernet networks, the peer handed you their Public Key and MAC address along with a password.') );
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.ListValue, 'interface', _('Ethernet interface') );
		setInterfaceChoices(so, 'eth_interface', iface => iface.bind || '?');
		so = ss.option(form.Value, 'address', _('MAC address') );
		so.datatype = 'macaddr';
		so = ss.option(form.Value, 'public_key', _('Public key') );
		so = ss.option(form.Value, 'password', _('Password') );


		o = s.taboption('peers', form.SectionValue, '__supernodes__', form.TableSection, 'supernodes', _('List of Supernodes'),
			_('If none are specified they will be taken from your peers.') );
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'public_key', _('Public key') );


		o = s.taboption('ip_tunnels', form.SectionValue, '__iptunegress__', form.TableSection, 'iptunnel_outgoing', _('Outgoing IP Tunnel Connections'),
			_('Enter the public keys of the nodes that will provide Internet access.'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'public_key', _('Public key') );


		o = s.taboption('ip_tunnels', form.SectionValue, '__iptunallowed__', form.TypedSection, 'iptunnel_allowed', _('Allowed IP Tunnel Connections'),
			_('Enter the public key of the node you will provide Internet access to, along with the IPv4 and/or IPv6 address you will assign them.'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'public_key', _('Public key') );
		so = ss.option(form.Value, 'ipv4', _('IPv4'));
		so.datatype = 'ip4addr';
		so = ss.option(form.Value, 'ipv6', _('IPv6'),
			_('IPv6 addresses should be entered without brackets here, e.g. ') + '<code>2001:123:ab::10</code>.' );
		so.datatype = 'ip6addr';


		o = s.taboption('settings', form.SectionValue, '__identity__', form.NamedSection, 'cjdns', 'config', _('Identity')
		);
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = false;

		so = ss.option(form.Value, 'public_key', _('Public key') );
		so = ss.option(form.Value, 'ipv6', _('IPv6 address'),
			_('This node\'s IPv6 address within the cjdns network. ') );
		so.datatype = 'ip6addr';
		so = ss.option(form.Value, 'private_key', _('Private key'),
			_('Keep this private. When compromised, generate a new keypair and IPv6.') );


		o = s.taboption('settings', form.SectionValue, '__adminapi__', form.NamedSection, 'cjdns', 'config', _('Admin API'),
			_('The Admin API can be used by other applications or services to configure and inspect cjdns\' routing and peering.') + '<br />' +
			_('Documentation <a %s>admin/README.md</a>.')
				.format('href="https://github.com/cjdelisle/cjdns/tree/master/admin#cjdns-admin-api" target="_blank"')
		);
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = false;

		so = ss.option(form.Value, 'admin_address', _('IP Address'));
		so.datatype = 'ip4addr';
		so = ss.option(form.Value, 'admin_port', _('Port'));
		so.datatype = 'port';
		so = ss.option(form.Value, 'admin_password', _('Password'));


		o = s.taboption('settings', form.SectionValue, '__security__', form.NamedSection, 'cjdns', 'config', _('Security'),
			_('Functionality related to hardening the cjdroute process.')
		);
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = false;

		so = ss.option(form.Flag, 'seccomp', _('SecComp sandboxing'));


		o = s.taboption('settings', form.SectionValue, '__tunifs__', form.NamedSection, 'cjdns', 'config', _('Tunnel Interface'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = false;

		so = ss.option(form.Value, 'tun_device', _('Device Name'));
		so.placeholder = 'tun0';


		o = s.taboption('settings', form.SectionValue, '__udpifs__', form.TableSection, 'udp_interface', _('UDP Interfaces'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.Value, 'address', _('IP address') );
		so = ss.option(form.Value, 'port', _('Port') );
		so.datatype = 'port';


		o = s.taboption('settings', form.SectionValue, '__ethifs__', form.TableSection, 'eth_interface', _('Ethernet Interfaces'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		so = ss.option(form.ListValue, 'beacon', _('Beacon') );
		so.datatype = 'uinteger';
		so.optional = true;
		so.value('0', _('0 -- Disabled'));
		so.value('1', _('1 -- Accept beacons'));
		so.value('2', _('2 -- Accept and send beacons'));

		so = ss.option(widgets.DeviceSelect, 'bind', _('Bind') );


		o = s.taboption('conf', form.DummyValue, '_jsonconfh1', _('Edit cjdroute.conf'));
		o.rawhtml = true;
		o.rmempty = true;

		o = s.taboption('conf', form.TextValue, '_jsonconf', null,
			_('JSON interface corresponding to /etc/cjdroute.conf on other systems.') + '<br />' +
			_('Will be parsed and written to UCI by') + ' <code>cjdrouteconf set</code>.');
		o.rows = 25;
		o.monospace = true;
		o.cfgvalue = () => cjdroute.config ?? '';
		o.write = o.remove = () => {};

		o = s.taboption('conf', form.Button, '_import');
		o.inputtitle = _('Apply');
		o.inputstyle = 'apply';
		o.onclick = function(ev, section_id) {
			return callSetConfig(this.section.formvalue(section_id, '_jsonconf')).then(res => {
				if (!res.result)
					throw new Error(res.error);

				window.location.reload();
			}).catch(e => ui.addNotification(null, E('p', [ e.message ]), 'danger'));
		};

		return m.render();
	}
});