// SPDX: Apache-2.0
// Karl Palsson <karlp@etactica.com> 2021
'use strict';
'require form';
'require uci';
'require fs';
'require rpc';
'require ui';
'require validation';
'require view';

var testlibssl = function() {
	return L.resolveDefault(fs.exec('/usr/bin/ldd', [ '/usr/sbin/snmpd' ]), null).then(function (res) {
		return !!(res && res.code === 0 && res.stdout && res.stdout.includes('libssl'));
	});
};

var testsnmptrapd = function() {
	return L.resolveDefault(fs.stat('/usr/sbin/snmptrapd'), null).then(function(st) {
		return st != null && st.type == 'file';
	});
};

return L.view.extend({
	load: function() {
		return Promise.all([
			testlibssl(),
			testsnmptrapd(),
			uci.load('snmpd').then(function() {
				// The section is optional for snmpd.init, add it to make the page editable
				if (!uci.get_first('snmpd', 'snmpd'))
					uci.add('snmpd', 'snmpd', 'general');
			}),
		]);
	},

	__init__: function() {
		this.super('__init__', arguments);

		this.oid = null;
		this.ip_protocol = null;
		this.snmp_version = null;
	},

	testPassLength: function(section_id, value) {
			if (value.length < 8)
				return _('Password must be at least 8 characters');

			return true;
		},

	hasStoredValue: function(type, option, values) {
		return uci.sections('snmpd', type).some(function(s) {
			return values.includes(s[option]);
		});
	},

	securityLevelCfgValue: function(section_id) {
		const sec = uci.get('snmpd', section_id, 'security_level');
		if (sec)
			return sec;

		// Without security_level, snmpd.init infers it from the set options
		const auth_pass = uci.get('snmpd', section_id, 'auth_pass');
		const priv_pass = uci.get('snmpd', section_id, 'privacy_pass');
		const priv_type = uci.get('snmpd', section_id, 'privacy_type');

		if (!auth_pass)
			return 'noAuthNoPriv';

		return (priv_pass && priv_type) ? 'authPriv' : 'authNoPriv';
	},

	restrictOIDCfgValue: function(section_id) {
		return uci.get('snmpd', section_id, 'RestrictOID') ||
			(uci.get('snmpd', section_id, 'RestrictedOID') ? 'yes' : 'no');
	},

	getAgentAddress: function() {
		const s = uci.get_first('snmpd', 'agent');
		const addr = s ? uci.get('snmpd', s['.name'], 'agentaddress') : null;

		return Array.isArray(addr) ? addr.join(',') : (addr || '');
	},

	parseAgentAddress: function() {
		const entries = this.getAgentAddress().split(/[\s,]+/).filter(Boolean);
		const res = { ip_protocol: null, port: null };
		const p = [];

		for (const entry of entries) {
			const m = entry.match(/^(udp6?):(\d+)$/i);
			if (!m)
				return null;

			const proto = (m[1].toLowerCase() == 'udp6') ? 'ipv6' : 'ipv4';
			if (p.includes(proto) || (res.port && res.port != m[2]))
				return null;

			p.push(proto);
			res.port = m[2];
		}

		if (p.length)
			res.ip_protocol = p.sort().join('/');

		return res;
	},

	writeAgentAddress: function(listener, ip_protocol, port) {
		const s = uci.get_first('snmpd', 'agent');
		if (!s || !ip_protocol || !port)
			return;

		if (listener.ip_protocol == ip_protocol && listener.port == port)
			return;

		const addr = [];

		if (ip_protocol.match(/ipv4/))
			addr.push('UDP:%d'.format(port));

		if (ip_protocol.match(/ipv6/))
			addr.push('UDP6:%d'.format(port));

		if (addr.length > 0)
			uci.set('snmpd', s['.name'], 'agentaddress', addr.join(','));
	},

	hasIPv6Listener: function() {
		const s = uci.get_first('snmpd', 'snmpd');
		const proto = (s && this.ip_protocol && !this.ip_protocol.readonly)
			? this.ip_protocol.formvalue(s['.name']) : null;

		if (proto)
			return proto.includes('ipv6');

		return /(^|[\s,])(udp6|tcp6|udpv6|tcpv6|udpipv6|tcpipv6):/i
			.test(this.getAgentAddress());
	},

	isV3Active: function() {
		const s = uci.get_first('snmpd', 'snmpd');
		if (!s)
			return false;

		const version = (this.snmp_version && this.snmp_version.formvalue(s['.name'])) ||
			uci.get('snmpd', s['.name'], 'snmp_version');

		return version == 'v3' || version == 'v1/v2c/v3';
	},

	updateVersionWarnings: function() {
		const active = this.isV3Active();

		document.querySelectorAll('.snmpd-v3-inactive').forEach(function(node) {
			node.style.display = active ? 'none' : '';
		});
	},

	populateGlobalSettings: function(tab, s) {
		let go, g, o;

		o = s.taboption('general', form.SectionValue, '__general__',
			form.TypedSection, 'snmpd', null,
			_('Here you can configure agent settings'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = false;

		go = g.option(form.Flag, 'enabled', _('Enable SNMP'),
			_('Enable to use SNMP'));
		// snmpd.init treats a missing enabled option as enabled
		go.default = '1';

		const listener = this.parseAgentAddress();
		const listener_desc = listener ? null :
			_('The listening address "%s" cannot be edited here and is kept unchanged.')
				.format(this.getAgentAddress());

		this.ip_protocol = g.option(form.ListValue, 'ip_protocol', _('IP version'),
			listener_desc);
		this.ip_protocol.value('ipv4', _('Only IPv4'));
		this.ip_protocol.value('ipv6', _('Only IPv6'));
		this.ip_protocol.value('ipv4/ipv6', _('IPv4 and IPv6'));
		this.ip_protocol.optional = false;
		this.ip_protocol.default = 'ipv4';
		this.ip_protocol.rmempty = false;
		this.ip_protocol.readonly = !listener;
		this.ip_protocol.cfgvalue = function(section_id) {
			if (listener && listener.ip_protocol)
				return listener.ip_protocol;

			return uci.get('snmpd', section_id, 'ip_protocol') || this.default;
		};

		go = g.option(form.Value, 'snmp_port', _('Port'), listener_desc);
		go.rmempty = false;
		go.default = '161';
		go.datatype = 'port';
		go.readonly = !listener;
		go.cfgvalue = function(section_id) {
			if (listener && listener.port)
				return listener.port;

			return uci.get('snmpd', section_id, 'snmp_port') || this.default;
		};

		const view = this, port = go;
		const writeListener = function(section_id, value) {
			if (!listener)
				return;

			view.writeAgentAddress(listener,
				view.ip_protocol.formvalue(section_id),
				port.formvalue(section_id));

			return form.Value.prototype.write.apply(this, [section_id, value]);
		};

		this.ip_protocol.write = writeListener;
		go.write = writeListener;

		this.snmp_version = g.option(form.ListValue, 'snmp_version',
			_('SNMP version'),
			_('SNMP version used to monitor and control the device'));
		this.snmp_version.default = 'v1/v2c';
		this.snmp_version.rmempty = false;
		this.snmp_version.onchange = L.bind(this.updateVersionWarnings, this);
		this.snmp_version.value('v1/v2c', _('SNMPv1 and SNMPv2c'));
		this.snmp_version.value('v1/v2c/v3', _('SNMPv1, SNMPv2c and SNMPv3'));
		this.snmp_version.value('v3', _('Only SNMPv3'));

		go = g.option(form.Value, '__agentxsocket', _('AgentX socket path'),
			_('Empty for disable AgentX'));
		go.rmempty = true;
		go.forcewrite = true;
		go.cfgvalue = function(section_id) {
			const s = uci.get_first('snmpd', 'agentx');
			if (!s)
				return null;

			return uci.get('snmpd', s['.name'], 'agentxsocket') || this.default;
		};

		go.remove = function(section_id) {
			const s = uci.get_first('snmpd', 'agentx');
			if (s)
				uci.remove('snmpd', s['.name']);
		};

		go.write = function(section_id, value) {
			const s = uci.get_first('snmpd', 'agentx');
			var sid = s ? s['.name'] : uci.add('snmpd', 'agentx');
			return uci.set('snmpd', sid, 'agentxsocket', value);
		};
	},

	populateSystemSettings: function(tab, s) {
		let g, go, o;

		o = s.taboption('general', form.SectionValue, '__general__',
			form.TypedSection, 'system', null,
			_('Here you can configure system settings'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = false;

		function snmpd_sys_cfgvalue(section) {
			const s = uci.get_first('snmpd', 'system');
			return s && uci.get('snmpd', s['.name'], this.option || '');
		};

		function snmpd_sys_remove(section) {
			const s = uci.get_first('snmpd', 'system');
			if (s)
				uci.unset('snmpd', s['.name'], this.option);
		};

		function snmpd_sys_write(section, value) {
			const s = uci.get_first('snmpd', 'system');
			const sid = s ? s['.name'] : uci.add('snmpd', 'system');
			uci.set('snmpd', sid, this.option, value);
		};

		go = g.option(form.Value, 'sysName', _('Name'),
			_('System Name'));
		go.cfgvalue = snmpd_sys_cfgvalue;
		go.write = snmpd_sys_write;
		go.remove = snmpd_sys_remove;

		go = g.option(form.Value, 'sysContact', _('Contact'),
			_('System contact'));
		go.cfgvalue = snmpd_sys_cfgvalue;
		go.write = snmpd_sys_write;
		go.remove = snmpd_sys_remove;

		go = g.option(form.Value, 'sysLocation', _('Location'),
			_('System location'));
		go.cfgvalue = snmpd_sys_cfgvalue;
		go.write = snmpd_sys_write;
		go.remove = snmpd_sys_remove;
	},

	populateAdvancedSettings(tab, s) {
		let o, g, go;

		o = s.taboption('advanced', form.SectionValue, '__advanced__',
			form.GridSection, 'com2sec', null,
			_('Here you can configure com2sec options'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = 'com2sec Settings';

		go = g.option(form.Value, 'secname', _('Secname'),
			_('Arbitrary label for use in group settings'));
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.Value, 'source', _('Source'),
			_('Source describes a host or network'));
		go.rmempty = false;

		go = g.option(form.Value, 'community', _('Community'),
			_('The community name that is used'));
		go.optional = false;
		go.rmempty = false;

		o = s.taboption('advanced', form.SectionValue, '__advanced__',
			form.GridSection, 'group', null,
			_('Here you can configure group options'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = 'Group Settings';

		go = g.option(form.Value, 'group', _('Group'),
			_('A group maps com2sec names to access names'));
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.ListValue, 'version', _('Version'),
			_('The used version for the group'));
		go.value('v1', _('SNMPv1'));
		go.value('v2c', _('SNMPv2c'));
		go.value('usm', _('SNMPv3'));
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.Value, 'secname', _('Secname'),
			_('Here you define which secname is mapped to the group'));
		go.optional = false;
		go.rmempty = false;

		o = s.taboption('advanced', form.SectionValue, '__advanced__',
			form.GridSection, 'access', null,
			_('Here you can configure access options'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = 'Access Settings';

		go = g.option(form.Value, 'group', _('Group'),
			_('The group that is mapped to the views (Read, Write, Notify)'));
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.Value, 'context', _('Context'),
			_('The context of the request'));
		go.value('none', _('None'));
		go.default = 'none';
		go.modalonly = true;
		go.rmempty = false;

		go = g.option(form.ListValue, 'version', _('Version'),
			_('The used version for access configuration'));
		go.value('any', _('Any version'));
		go.value('v1', _('SNMPv1'));
		go.value('v2c', _('SNMPv2c'));
		go.value('usm', _('SNMPv3'));
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.ListValue, 'level', _('Level'),
			_('Level of security'));
		go.value('noauth', _('No authentication'));
		go.value('auth', _('Authentication'));
		go.value('priv', _('Authentication and encryption'));
		go.default = 'noauth';
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.ListValue, 'prefix', _('Prefix'),
			_('Specification how context of requests is matched to context'));
		go.value('exact', _('Exact'));
		go.value('prefix', _('Prefix'));
		go.optional = false;
		go.default = 'exact';
		go.rmempty = false;

		go = g.option(form.Value, 'read', _('Read'),
			_('Read access modification for groups'));
		go.value('all', _('All'));
		go.value('none', _('None'));
		go.default = 'none';
		go.rmempty = false;
		go.modalonly = true;
		go.optional = false;

		go = g.option(form.Value, 'write', _('Write'),
			_('Write access modification for groups'));
		go.value('all', _('All'));
		go.value('none', _('None'));
		go.default = 'none';
		go.rmempty = false;
		go.modalonly = true;
		go.optional = false;

		go = g.option(form.Value, 'notify', _('Notify'),
			_('Notify access modification for groups'));
		go.value('all', _('All'));
		go.value('none', _('None'));
		go.default = 'none';
		go.rmempty = false;
		go.modalonly = true;
		go.optional = false;
	},

	populateV1V2CSettings: function(subsection, desc, access, s) {
		let g, go, o, community, community_src, mode, mask;
		const view = this;

		o = s.taboption('v1/v2c', form.SectionValue, '__v1/v2c__',
			form.GridSection, subsection, null, desc);

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = desc;

		mode = g.option(form.ListValue, 'Mode', _('Access Control'),
			_('Access restriction to readonly or Read/Write'));
		mode.value('rwcommunity', _('Read/Write'));
		mode.value('rocommunity', _('Readonly'));
		mode.value('rwcommunity6', _('Read/Write (IPv6)'));
		mode.value('rocommunity6', _('Readonly (IPv6)'));
		mode.validate = function(section_id, value) {
			const is6 = /6$/.test(value || '');
			const src = community_src ? (community_src.formvalue(section_id) || '') : '';

			if (is6 && !view.hasIPv6Listener())
				return _('IPv6 access modes require snmpd to listen on IPv6, see "IP version"');

			if (access !== null && src) {
				if (src.includes(':') && !is6)
					return _('IPv6 sources require an IPv6 access mode');

				if (validation.parseIPv4(src) && is6)
					return _('IPv4 sources require an IPv4 access mode');
			}

			return true;
		};

		community = g.option(form.Value, 'CommunityName',
			_('Community Name'),
			_('Community that is used for SNMP'));
		community.datatype = 'string';
		community.default = '';
		community.optional = false;
		community.rmempty = false;

		if (access !== null) {
			if (access == 'HostIP') {
				community_src = g.option(form.Value, access,
					_('Community source'),
					_('Trusted source for SNMP read community access (IP)'));
				community_src.datatype = 'ipaddr(1)';
			} else {
				community_src = g.option(form.Value, access,
					_('Community source'),
					_('Trusted source for SNMP read community access (hostname or IP)'));
				community_src.value('default', _('any (default)'));
				community_src.value('localhost', _('localhost'));
				community_src.default = 'default';
				community_src.datatype = 'host(0)';
			}
			community_src.optional = false;
			community_src.rmempty = false;
			community_src.validate = function(section_id, value) {
				if (value && value.includes(':') && !view.hasIPv6Listener())
					return _('IPv6 sources require snmpd to listen on IPv6, see "IP version"');

				return true;
			};

			if (access == 'HostIP') {
				mask = g.option(form.Value, 'IPMask',
					_('IPMask'),
					_('Prefix'));
				mask.rmempty = false;
				mask.datatype = 'or(ip6prefix, ip4prefix)';
				mask.size = 3;
				mask.validate = function(section_id, value) {
					const ip = community_src.formvalue(section_id) || '';

					if (value && !ip.includes(':') && +value > 32)
						return _('valid IPv4 prefix value (0-32)');

					return true;
				};
			}
		}

		go = g.option(form.ListValue, 'RestrictOID',
			_('OID-Restriction'),
			_('Restriction to specific OID'));
		go.value('no', _('No'));
		go.value('yes', _('Yes'));
		go.default = 'no';
		go.optional = false;
		go.rmempty = false;
		go.cfgvalue = this.restrictOIDCfgValue;

		this.oid = g.option(form.Value,
			'RestrictedOID',
			_('OID'),
			_('Restrict to the following OID node/branch'));
		this.oid.datatype = 'string';
		this.oid.rmempty = false;
		this.oid.depends('RestrictOID', 'yes');
	},

	populateV3Credentials: function(g, havessl) {
		const view = this;
		let go;

		go = g.option(form.ListValue, 'security_level',
			_('Security level'),
			_('Define security level for SNMPv3'));
		go.value('noAuthNoPriv', _('without authentication and privacy (noAuthNoPriv)'));
		go.value('authNoPriv', _('with authentication but without privacy (authNoPriv)'));
		// Without OpenSSL, Net-SNMP only has internal MD5 and no privacy
		if (havessl || uci.sections('snmpd', g.sectiontype).some(function(s) {
			return view.securityLevelCfgValue(s['.name']) == 'authPriv';
		}))
			go.value('authPriv', _('with authentication and privacy (authPriv)'));
		go.optional = false;
		go.cfgvalue = L.bind(this.securityLevelCfgValue, this);

		go = g.option(form.ListValue, 'auth_type',
			_('Authentication type'));
		if (havessl || this.hasStoredValue(g.sectiontype, 'auth_type',
				[ 'SHA-512', 'SHA-384', 'SHA-256', 'SHA-224', 'SHA' ])) {
			go.value('SHA-512', _('SHA-512'));
			go.value('SHA-384', _('SHA-384'));
			go.value('SHA-256', _('SHA-256'));
			go.value('SHA-224', _('SHA-224'));
			go.value('SHA', _('SHA'));
		}
		go.value('MD5', _('MD5'));
		go.default = havessl ? 'SHA-256' : 'MD5';
		go.modalonly = true;
		go.rmempty = false;
		go.depends({'security_level': 'noAuthNoPriv', '!reverse': true});

		// SNMPv3 auth pass
		go = g.option(form.Value, 'auth_pass',
			_('Authentication passphrase'));
		go.password = true;
		go.rmempty = true;
		go.modalonly = true;
		go.optional = false;
		go.validate = this.testPassLength;
		go.depends({'security_level': 'noAuthNoPriv', '!reverse': true});

		// SNMPv3 privacy/encryption type
		go = g.option(form.ListValue, 'privacy_type',
			_('Encryption type'));
		go.value('AES-256', _('AES-256'));
		go.value('AES-192', _('AES-192'));
		go.value('AES', _('AES'));
		go.value('DES', _('DES'));
		go.default = 'AES';
		go.modalonly = true;
		go.rmempty = false;
		go.depends('security_level', 'authPriv');

		// SNMPv3 privacy/encryption pass
		go = g.option(form.Value, 'privacy_pass',
			_('Encryption passphrase'));
		go.password = true;
		go.rmempty = true;
		go.modalonly = true;
		go.optional = false;
		go.validate = this.testPassLength;
		go.depends('security_level', 'authPriv');
	},

	populateV3Settings: function(tab, s, havessl) {
		let g, go, o;
		const view = this;

		o = s.taboption(tab, form.SectionValue, '__v3__',
			form.GridSection, 'v3',
			null, _('Here you can configure SNMPv3 settings'));

		const renderWidget = o.renderWidget;
		o.renderWidget = function() {
			return Promise.resolve(renderWidget.apply(this, arguments)).then(function(node) {
				return E('div', {}, [
					E('div', {
						'class': 'alert-message warning snmpd-v3-inactive',
						'style': view.isV3Active() ? 'display:none' : ''
					}, _('SNMPv3 users are inactive while "SNMP version" is set to SNMPv1 and SNMPv2c.')),
					node
				]);
			});
		};

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = 'SNMPv3';

		go = g.option(form.Value, 'username',
			_('username'),
			_('Define username'));
		go.rmempty = false;
		go.optional = false;

		this.populateV3Credentials(g, havessl);

		go = g.option(form.ListValue, 'RestrictOID',
			_('OID-Restriction'));
		go.value('no', _('No'));
		go.value('yes', _('Yes'));
		go.default = 'no';
		go.optional = false;
		go.rmempty = false;
		go.cfgvalue = this.restrictOIDCfgValue;

		this.oid = g.option(form.Value,
			'RestrictedOID',
			_('OID'));
		this.oid.datatype = 'string';
		this.oid.depends('RestrictOID', 'yes');

		go = g.option(form.Flag, 'allow_write',
			_('Allow write'));
		go.rmempty = false;
		go.default = '0';
	},

	populateTrapsSettings: function(subsection, desc, s, type) {
		let g, go, o;

		o = s.taboption('traps', form.SectionValue, '__traps__',
			form.GridSection, subsection, null, desc);

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = desc;

		go = g.option(form.Value,
			type,
			_(type));
		if (type == 'HostIP'){
			go.datatype = 'ipaddr';
		}else{
			go.datatype = 'hostname';
		}
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.Value,
			'Port',
			_('Port'));
		go.datatype = 'port'
		go.default = '162'
		go.optional = true;
		go.rmempty = false;

		go = g.option(form.Value,
			'Community',
			_('Community'));
		go.datatype = 'string';
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.ListValue,
			'Type',
			_('Type'));
		go.value('trapsink', _('SNMPv1 Trap Receiver'));
		go.value('trap2sink', _('SNMPv2c Trap Receiver'));
		go.value('informsink', _('SNMPv2c Inform Receiver'));
		go.default = 'trapsink';
		go.optional = false;
		go.rmempty = false;
	},

	populateV3TrapsSettings: function(subsection, desc, s, havessl) {
		let g, go, o;

		o = s.taboption('traps', form.SectionValue, '__traps__',
			form.GridSection, subsection, null, desc);

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = desc;

		go = g.option(form.Value, 'host',
			_('Host'),
			_('Hostname or IP address of the trap receiver'));
		go.datatype = 'host(0)';
		go.optional = false;
		go.rmempty = false;

		go = g.option(form.Value, 'port',
			_('Port'));
		go.datatype = 'port';
		go.default = '162';
		go.placeholder = '162';
		go.optional = true;

		go = g.option(form.Flag, 'inform',
			_('Inform'),
			_('Send notifications as acknowledged informs instead of traps'));
		go.default = '0';
		go.rmempty = false;

		go = g.option(form.Value, 'username',
			_('username'),
			_('Define username'));
		go.rmempty = false;
		go.optional = false;

		this.populateV3Credentials(g, havessl);

		go = g.option(form.Value, 'engineid',
			_('Engine ID'),
			_('Engine ID in hexadecimal notation, e.g. 0x80001f8880...'));
		go.datatype = 'string';
		go.modalonly = true;
		go.optional = true;
		go.validate = function(section_id, value) {
			if (value && !value.match(/^(0x)?[0-9a-fA-F]+$/))
				return _('Engine ID must be a hexadecimal string');

			return true;
		};
	},

	populateLogSettings: function(tab, s) {
		let g, go, o;

		o = s.taboption(tab, form.SectionValue, '__log__',
			form.GridSection, tab, null,
			_('Here you can configure Logging settings'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;

		go = g.option(form.Value, 'log_file',
			_('Path to log file'),
			_('Empty to disable logging to file'));
		go.placeholder = '/var/log/snmpd.log';

		go = g.option(form.ListValue, 'log_file_priority',
			_('Priority for file logging'),
			_('Will log messages of selected priority and above.'));
		go.default = 'i';
		go.value('!', 'LOG_EMERG');
		go.value('a', 'LOG_ALERT');
		go.value('c', 'LOG_CRIT');
		go.value('e', 'LOG_ERR');
		go.value('w', 'LOG_WARNING');
		go.value('n', 'LOG_NOTICE');
		go.value('i', 'LOG_INFO');
		go.value('d', 'LOG_DEBUG');
		go.depends({'log_file': '', '!reverse': true});

		go = g.option(form.Flag, 'log_syslog',
			_('Enable logging to syslog'));
		go.default = '0';
		go.rmempty = false;
		go.optional = false;

		go = g.option(form.ListValue, 'log_syslog_facility',
			_('Syslog facility'));
		go.default = 'd';
		go.value('d', 'LOG_DAEMON');
		go.value('u', 'LOG_USER');
		go.value('0', 'LOG_LOCAL0');
		go.value('1', 'LOG_LOCAL1');
		go.value('2', 'LOG_LOCAL2');
		go.value('3', 'LOG_LOCAL3');
		go.value('4', 'LOG_LOCAL4');
		go.value('5', 'LOG_LOCAL5');
		go.value('6', 'LOG_LOCAL6');
		go.value('7', 'LOG_LOCAL7');
		go.depends('log_syslog', '1');
	},

	populateTrapdV3Settings: function(tab, s, havessl) {
		let g, go, o;

		o = s.taboption(tab, form.SectionValue, '__trapd_v3__',
			form.GridSection, 'snmptrapd_v3', null,
			_('Here you can configure SNMPv3 users which are accepted by the trap receiver'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;
		g.modaltitle = _('Trap receiver SNMPv3 user');

		go = g.option(form.Value, 'username',
			_('username'),
			_('Define username'));
		go.rmempty = false;
		go.optional = false;

		this.populateV3Credentials(g, havessl);

		go = g.option(form.Value, 'engineid',
			_('Engine ID'),
			_('Engine ID of the sending agent in hexadecimal notation, required to receive traps but not informs'));
		go.datatype = 'string';
		go.modalonly = true;
		go.optional = true;
		go.validate = function(section_id, value) {
			if (value && !value.match(/^(0x)?[0-9a-fA-F]+$/))
				return _('Engine ID must be a hexadecimal string');

			return true;
		};

		go = g.option(form.MultiValue, 'access',
			_('Access'),
			_('Actions allowed for notifications received from this user'));
		go.value('log', _('Log'));
		go.value('execute', _('Execute'));
		go.value('net', _('Forward'));
		go.default = 'log execute net';
		go.rmempty = false;
		go.cfgvalue = function(section_id) {
			const access = uci.get('snmpd', section_id, 'access');
			return access ? access.split(',') : null;
		};
		go.write = function(section_id, value) {
			return uci.set('snmpd', section_id, 'access',
				L.toArray(value).join(','));
		};
	},

	populateTrapdLogSettings: function(tab, s) {
		let g, go, o;

		o = s.taboption(tab, form.SectionValue, '__trapd_log__',
			form.GridSection, 'snmptrapd_logging', null,
			_('Here you can configure logging of received notifications'));

		g = o.subsection;
		g.anonymous = true;
		g.addremove = true;
		g.nodescriptions = true;

		go = g.option(form.Value, 'log_file',
			_('Path to log file'),
			_('Empty to disable logging to file'));
		go.placeholder = '/var/log/snmptrapd.log';

		go = g.option(form.ListValue, 'log_file_priority',
			_('Priority for file logging'),
			_('Will log messages of selected priority and above.'));
		go.default = 'i';
		go.value('!', 'LOG_EMERG');
		go.value('a', 'LOG_ALERT');
		go.value('c', 'LOG_CRIT');
		go.value('e', 'LOG_ERR');
		go.value('w', 'LOG_WARNING');
		go.value('n', 'LOG_NOTICE');
		go.value('i', 'LOG_INFO');
		go.value('d', 'LOG_DEBUG');
		go.depends({'log_file': '', '!reverse': true});

		go = g.option(form.Flag, 'log_syslog',
			_('Enable logging to syslog'));
		go.default = '0';
		go.rmempty = false;
		go.optional = false;

		go = g.option(form.ListValue, 'log_syslog_facility',
			_('Syslog facility'));
		go.default = 'd';
		go.value('d', 'LOG_DAEMON');
		go.value('u', 'LOG_USER');
		go.value('0', 'LOG_LOCAL0');
		go.value('1', 'LOG_LOCAL1');
		go.value('2', 'LOG_LOCAL2');
		go.value('3', 'LOG_LOCAL3');
		go.value('4', 'LOG_LOCAL4');
		go.value('5', 'LOG_LOCAL5');
		go.value('6', 'LOG_LOCAL6');
		go.value('7', 'LOG_LOCAL7');
		go.depends('log_syslog', '1');
	},

	render: function([havessl, havesnmptrapd]) {
		let m, s, o, g, go;

		m = new form.Map('snmpd',
			_('SNMP Settings'),
			_('On this page you may configure SNMP settings'));

		s = m.section(form.TypedSection, 'snmpd');
		s.anonymous = true;
		s.addremove = false;

		s.tab('general', _('General'));
		this.populateSystemSettings('general', s);
		this.populateGlobalSettings('general', s);

		s.tab('advanced', _('Advanced Settings'));
		this.populateAdvancedSettings('advanced', s);

		s.tab('v1/v2c', _('SNMPv1/SNMPv2c'));
		this.populateV1V2CSettings('access_default',
			_('Communities for any hosts'), null, s);
		this.populateV1V2CSettings('access_HostName',
			_('Communities via hostname'), 'HostName', s);
		this.populateV1V2CSettings('access_HostIP',
			_('Communities via IP-Address range'), 'HostIP', s);

		s.tab('v3', _('SNMPv3'));
		this.populateV3Settings('v3', s, havessl);

		s.tab('traps', _('Traps', 'SNMP'));
		this.populateTrapsSettings('trap_HostName', 'Traps via Hostname',
			s, 'HostName');
		this.populateTrapsSettings('trap_HostIP', 'Traps via IP-Address',
			s, 'HostIP');
		this.populateV3TrapsSettings('trapsess_v3',
			_('Traps via SNMPv3'), s, havessl);

		s.tab('log', _('Logging'));
		this.populateLogSettings('log', s);

		if (havesnmptrapd) {
			s.tab('trapd', _('Trap Receiver'));
			this.populateTrapdV3Settings('trapd', s, havessl);
			this.populateTrapdLogSettings('trapd', s);
		}

		return m.render();
	}
});
