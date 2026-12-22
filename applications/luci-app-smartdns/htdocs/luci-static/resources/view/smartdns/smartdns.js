/*************************************************************************
 *
 * Copyright (C) 2018-2023 Ruilin Peng (Nick) <pymumu@gmail.com>.
 *
 * smartdns is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * smartdns is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */


'use strict';
'require fs';
'require uci';
'require form';
'require view';
'require poll';
'require rpc';
'require ui';
'require dom';

const callStatus = rpc.declare({
	object: 'luci.smartdns',
	method: 'status',
	reject: true
});

let statusPoll = null;

function validateSpeedCheck(sectionId, value) {
	if (value === '' || value === 'none')
		return true;

	for (const mode of value.split(',')) {
		if (mode === 'ping')
			continue;
		const m = /^(?:tcp|tcp-syn):(\d+)$/.exec(mode);
		if (!m || +m[1] < 1 || +m[1] > 65535)
			return _('Speed check mode is invalid.');
	}
	return true;
}

function validateIpsetNames(sectionId, value) {
	if (value === '')
		return true;
	for (const name of value.split(','))
		if (!/^(#[46]:)?[a-zA-Z0-9_-]+$/.test(name))
			return _('ipset name format error, format: [#[46]:]ipsetname');
	return true;
}

function validateNftsetNames(sectionId, value) {
	if (value === '')
		return true;
	for (const name of value.split(','))
		if (!/^#[46]:[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+$/.test(name))
			return _('NFTset name format error, format: [#[46]:[family#table#set]]');
	return true;
}

function validateClientAddr(sectionId, value) {
	if (value === '')
		return true;
	if (/^((25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(\/([0-9]|[1-2][0-9]|3[0-2]))?$/.test(value) ||
	    /^([a-fA-F0-9]*:){1,7}[a-fA-F0-9]*(\/([0-9]|[1-9][0-9]|1[0-1][0-9]|12[0-8]))?$/.test(value) ||
	    /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(value))
		return true;
	return _('Client address format error, please input IP address or MAC address.');
}

function configureGroupOption(o, groups, validateExists) {
	o.rmempty = true;
	o.placeholder = _('Default');
	o.datatype = 'hostname';
	for (const group of groups)
		o.value(group);
	if (validateExists) {
		o.validate = function (sectionId, value) {
			if (value === '')
				return true;
			for (const server of uci.sections('smartdns', 'server'))
				if (server.server_group === value)
					return true;
			return _('Server Group %s does not exist').format(value);
		};
	}
	return o;
}

function addSpeedCheckOption(o, modalonly) {
	o.rmempty = true;
	o.placeholder = _('Default');
	o.value('', _('Default'));
	o.value('ping,tcp:80,tcp:443');
	o.value('ping,tcp:443,tcp:80');
	o.value('tcp:80,tcp:443,ping');
	o.value('tcp:443,tcp:80,ping');
	o.value('tcp-syn:80,tcp-syn:443,ping');
	o.value('tcp-syn:443,tcp-syn:80,ping');
	o.value('none', _('None'));
	o.modalonly = !!modalonly;
	o.validate = validateSpeedCheck;
	return o;
}

function addDualstackListOption(o, modalonly) {
	o.rmempty = true;
	o.default = '';
	o.modalonly = !!modalonly;
	o.value('', _('Default'));
	o.value('yes', _('Yes'));
	o.value('no', _('No'));
	return o;
}

function addTextFileOption(section, tab, name, title, description, path, rows) {
	const o = tab
		? section.taboption(tab, form.TextValue, name, title, description)
		: section.option(form.TextValue, name, title, description);
	o.rows = rows || 10;
	o.cols = 64;
	o.monospace = true;
	o.cfgvalue = function () {
		return fs.trimmed(path).catch(() => '');
	};
	o.write = function (sectionId, formvalue) {
		const normalized = formvalue.trim().replace(/\r\n/g, '\n');
		return fs.trimmed(path).catch(() => null).then(current => {
			if (current === normalized)
				return;
			return fs.write(path, normalized ? normalized + '\n' : '');
		});
	};
	return o;
}

function addFileUploadOption(section, tab, name, title, description, rootDirectory, modalonly, editable) {
	const o = tab
		? section.taboption(tab, form.FileUpload, name, title, description)
		: section.option(form.FileUpload, name, title, description);
	o.rmempty = true;
	o.datatype = 'file';
	o.editable = !!editable;
	o.modalonly = !!modalonly;
	o.root_directory = rootDirectory;
	return o;
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('smartdns'),
			L.resolveDefault(callStatus(), {})
		]);
	},

	render: function (data) {
		const status = data[1] || {};
		let proxyOption = null;

		const groupNames = new Set();
		for (const server of uci.sections('smartdns', 'server'))
			if (server.server_group)
				groupNames.add(server.server_group);

		const downloadFiles = uci.sections('smartdns', 'download-file');
		const downloadNames = type => downloadFiles
			.filter(file => file.name && file.type === type)
			.map(file => file.name);

		const m = new form.Map('smartdns', _('SmartDNS'));
		m.title = _('SmartDNS Server');
		m.description = _('SmartDNS is a local high-performance DNS server, supports finding fastest IP, ') +
			_('supports ad filtering, and supports avoiding DNS poisoning.');

		/* Status bar */
		const statusBar = m.section(form.NamedSection, '_status');
		statusBar.anonymous = true;
		statusBar.render = function () {
			const self = this;

			const dot = E('span');
			const text = E('span', { 'style': 'flex:1' }, _('Collecting data ...'));
			const restartButton = E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(self, function () {
					return fs.exec('/etc/init.d/smartdns', ['restart'])
						.then(result => {
							if (result.code !== 0)
								throw new Error(result.stderr || _('Failed to restart SmartDNS.'));
							return refresh();
						})
						.catch(err => {
							ui.addNotification(null, E('p', err.message), 'error');
						});
				})
			}, [_('Restart Service')]);

			const box = E('div', {
				'style': 'display:flex;align-items:center;gap:1em;padding:.6em 1em;border:1px solid rgba(128,128,128,.4);' +
					'border-left:4px solid gray;border-radius:3px;background:rgba(128,128,128,.08)'
			}, [dot, text, restartButton]);

			function paint(st) {
				const current = st && st.state ? st : {};

				let color = 'gray', label = _('Status unavailable'), detail = '';
				switch (current.state) {
					case 'working':
						color = 'green'; label = _('Working');
						detail = _('Port %s answers').format(current.port || ''); break;
					case 'starting':
						color = 'blue'; label = _('Starting');
						detail = _('SmartDNS is running and has not answered yet.'); break;
					case 'silent':
						color = 'red'; label = _('Not answering');
						detail = _('Please check the system logs and check if the configuration is valid.'); break;
					case 'unchecked':
						color = 'gray'; label = _('Running');
						detail = _('Bound to a device, the answer cannot be checked from here.'); break;
					case 'disabled':
						color = 'gray'; label = _('Disabled'); break;
				}

				box.style.borderLeftColor = color;
				dom.content(dot, E('span', {
					'style': 'display:inline-block;width:12px;height:12px;border-radius:50%;background:' + color
				}));
				dom.content(text, detail
					? [E('strong', {}, label), ' ', detail]
					: [E('strong', {}, label)]);
			}

			function refresh() {
				return L.resolveDefault(callStatus(), {}).then(paint);
			}

			paint(status);
			if (statusPoll)
				poll.remove(statusPoll);
			statusPoll = refresh;
			refresh();
			poll.add(statusPoll, 10);

			return E('div', { 'class': 'cbi-section' }, [box]);
		};

		/* Main section */
		const ms = m.section(form.TypedSection, 'smartdns');
		ms.anonymous = true;
		ms.tab('general', _('General Settings'));
		ms.tab('domain', _('Domain Rules'));
		ms.tab('ip', _('IP Rules'));
		ms.tab('client', _('Client Rules'));
		ms.tab('advanced', _('Advanced Settings'));
		ms.tab('custom', _('Custom Settings'));

		let o, so;

		/* General tab */
		o = ms.taboption('general', form.Flag, 'enabled', _('Enable'),
			_('Enable or disable the SmartDNS server.'));
		o.rmempty = false;
		o.default = o.disabled;

		o = ms.taboption('general', form.Value, 'port', _('Local Port'),
			_('SmartDNS local server port, SmartDNS will be automatically set as main DNS when the port is 53.'));
		o.placeholder = 53;
		o.default = 53;
		o.datatype = 'port';
		o.rmempty = true;

		o = ms.taboption('general', form.Flag, 'auto_set_dnsmasq', _('Automatically Set dnsmasq'),
			_('With port 53 SmartDNS replaces the DNS of dnsmasq, with another port it is the upstream of dnsmasq.'));
		o.default = o.enabled;
		o.rmempty = true;

		/* Upstream servers */
		o = ms.taboption('general', form.SectionValue, '__servers__', form.GridSection, 'server',
			_('Upstream Servers'),
			_('Upstream DNS servers. UDP, TCP, DoT, DoH, DoQ and DoH3 are supported. Please configure several servers, including foreign ones.'));
		const servers = o.subsection;
		servers.anonymous = true;
		servers.addremove = true;
		servers.sortable = true;
		servers.modaltitle = function (sectionId) {
			const name = uci.get('smartdns', sectionId, 'name');
			return _('Upstream Servers') + (name ? ' » ' + name : '');
		};
		servers.tab('general', _('General Settings'));
		servers.tab('advanced', _('Advanced Settings'));

		so = servers.taboption('general', form.Flag, 'enabled', _('Enable'));
		so.rmempty = false;
		so.default = so.enabled;
		so.editable = true;

		so = servers.taboption('general', form.Value, 'name', _('Name'));
		so.rmempty = true;

		so = servers.taboption('general', form.ListValue, 'type', _('Type'));
		so.default = 'udp';
		so.rmempty = true;
		so.value('udp', _('UDP'));
		so.value('tcp', _('TCP'));
		so.value('tls', _('DoT'));
		so.value('https', _('DoH'));
		so.value('quic', _('DoQ'));
		so.value('h3', _('DoH3'));

		so = servers.taboption('general', form.Value, 'ip', _('Address'));
		so.datatype = 'string';
		so.rmempty = false;
		so.validate = function (sectionId, value) {
			const serverType = this.section.formvalue(sectionId, 'type');
			/* DoH/DoH3 servers are commonly configured with a full URL. */
			if (/^https?:\/\/[^\s]+$/.test(value))
				return (serverType === 'https' || serverType === 'h3') ? true : _('Invalid server address.');
			if (/^(\d{1,3}\.){3}\d{1,3}$/.test(value))
				return true;
			if (/^[0-9a-fA-F:.]+$/.test(value) && value.includes(':'))
				return true;
			if (/^[a-zA-Z0-9_]$/.test(value) || /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*[a-zA-Z0-9_]$/.test(value))
				return true;
			return _('Invalid server address.');
		};

		so = servers.taboption('general', form.Value, 'port', _('Port'));
		so.placeholder = _('Default');
		so.datatype = 'port';
		so.rmempty = true;
		so.retain = true;
		so.modalonly = true;
		for (const type of ['udp', 'tcp', 'tls', 'quic'])
			so.depends('type', type);

		configureGroupOption(
			servers.taboption('general', form.Value, 'server_group', _('Server Group')),
			groupNames, false);

		so = servers.taboption('general', form.DummyValue, '_cert_title');
		so.modalonly = true;
		so.render = function (optionIndex, sectionId) {
			return E('div', {
				'class': 'cbi-value',
				'id': 'cbi-' + this.map.config + '-' + sectionId + '-' + this.option,
				'data-name': this.option,
				'data-field': this.cbid(sectionId),
				'data-depends': this.transformDepList(sectionId)
			}, E('h4', {}, _('Certificate and Host Name')));
		};
		for (const type of ['tls', 'https', 'quic', 'h3'])
			so.depends('type', type);

		const certTypes = ['tls', 'https', 'quic', 'h3'];
		const addCertOption = (ctor, name, title, description, configure, types) => {
			const opt = servers.taboption('general', ctor, name, title, description);
			opt.modalonly = true;
			opt.rmempty = true;
			opt.retain = true;
			for (const type of types || certTypes)
				opt.depends('type', type);
			if (configure)
				configure(opt);
			return opt;
		};

		addCertOption(form.Flag, 'no_check_certificate', _('Skip Certificate Check'),
			_('Do not check certificate.'), opt => { opt.default = opt.disabled; });

		addCertOption(form.Value, 'tls_host_verify', _('TLS Hostname Verify'),
			_('Set TLS hostname to verify.'), opt => {
				opt.placeholder = _('Automatic by address');
				opt.datatype = 'string';
			});

		addCertOption(form.Value, 'host_name', _('TLS SNI Name'),
			_("Set the server name indication (SNI) for queries, '-' disables it."), opt => {
				opt.placeholder = _('Automatic by address');
				opt.validate = function (sectionId, value) {
					if (value === '' || value === '-')
						return true;
					if (/^[a-zA-Z0-9._-]+$/.test(value))
						return true;
					return _('Invalid TLS SNI name.');
				};
			});

		addCertOption(form.Value, 'http_host', _('HTTP Host'),
			_('Set the HTTP host used for the query. Use this parameter when the host of the URL address is an IP address.'),
			opt => {
				opt.placeholder = _('Automatic by address');
				opt.datatype = 'hostname';
			}, ['https', 'h3']);

		addCertOption(form.Value, 'spki_pin', _('TLS SPKI Pinning'),
			_('Used to verify the TLS server. The value is a Base64 encoded SPKI fingerprint, leave it blank to skip this check.'),
			opt => {
				opt.placeholder = _('Automatic by address');
				opt.datatype = 'string';
			});

		so = servers.taboption('advanced', form.Flag, 'exclude_default_group', _('Exclude Default Group'),
			_('Exclude the DNS server from the default group.'));
		so.rmempty = true;
		so.default = so.disabled;
		so.modalonly = true;

		so = servers.taboption('advanced', form.Flag, 'blacklist_ip', _('IP Blacklist Filtering'),
			_('Filter IP addresses with the blacklist.'));
		so.rmempty = true;
		so.default = so.disabled;
		so.modalonly = true;

		so = servers.taboption('advanced', form.Flag, 'check_edns', _('Anti Answer Forgery'),
			_('Detect forged answers. Turn this off if DNS does not work properly.'));
		so.rmempty = true;
		so.retain = true;
		so.default = so.disabled;
		so.modalonly = true;
		so.depends('type', 'udp');

		so = servers.taboption('advanced', form.Value, 'set_mark', _('Marking Packets'),
			_('Set mark on packets.'));
		so.datatype = 'uinteger';
		so.rmempty = true;
		so.modalonly = true;

		so = servers.taboption('advanced', form.Flag, 'use_proxy', _('Use Proxy'),
			_('Use proxy to connect to upstream DNS server.'));
		so.default = so.disabled;
		so.rmempty = true;
		so.optional = true;
		so.modalonly = true;
		so.validate = function (sectionId, value) {
			if (this.formvalue(sectionId) == '0')
				return true;
			const settings = uci.sections('smartdns', 'smartdns')[0];
			const mainSectionId = settings?.['.name'];
			const proxyServer = (proxyOption && mainSectionId)
				? (proxyOption.formvalue(mainSectionId) ?? settings.proxy_server)
				: settings?.proxy_server;
			if (!proxyServer)
				return _('Please set proxy server first.');
			const serverType = this.section.formvalue(sectionId, 'type');
			if ((serverType === 'udp' || serverType === 'quic' || serverType === 'h3') &&
			    !/^socks5:\/\//.test(proxyServer))
				return _('Only socks5 proxy support UDP, QUIC and HTTP3 server.');
			return true;
		};

		so = servers.taboption('advanced', form.Flag, 'fallback', _('Fallback'),
			_('Mark this server as a fallback server, use it only when default servers fail.'));
		so.rmempty = true;
		so.default = so.disabled;
		so.modalonly = true;

		so = servers.taboption('advanced', form.Value, 'addition_arg', _('Additional Server Args'),
			_('Additional arguments for upstream DNS servers.'));
		so.rmempty = true;
		so.modalonly = true;

		/* Domain rules */
		o = ms.taboption('domain', form.SectionValue, '__domain-rule__', form.TypedSection, 'domain-rule',
			_('Domain Rules'), _('Domain Rules Settings'));
		const domainRules = o.subsection;
		domainRules.anonymous = true;
		domainRules.nodescriptions = true;
		domainRules.tab('forwarding', _('DNS Forwarding Settings'));
		domainRules.tab('block', _('DNS Block Settings'));
		domainRules.tab('domain-rule-list', _('Domain Rule List'), _('Set rules for specific domains.'));
		domainRules.tab('domain-address', _('Domain Address'),
			_('Set the IP address of specific domains.'));

		configureGroupOption(
			domainRules.taboption('forwarding', form.Value, 'server_group', _('Server Group'),
				_('DNS server group to use, such as office, home.')),
			groupNames, true);

		addSpeedCheckOption(
			domainRules.taboption('forwarding', form.Value, 'speed_check_mode', _('Speed Check Mode'),
				_('SmartDNS speed check mode.')), false);

		addDualstackListOption(
			domainRules.taboption('forwarding', form.ListValue, 'dualstack_ip_selection',
				_('Dual-stack IP Selection'), _('Select the faster one of IPv4 and IPv6.')));

		so = domainRules.taboption('forwarding', form.Flag, 'force_aaaa_soa', _('Force AAAA SOA'),
			_('Force AAAA SOA.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = domainRules.taboption('forwarding', form.Value, 'ipset_name', _('IPset Name'), _('IPset name.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateIpsetNames;

		so = domainRules.taboption('forwarding', form.Value, 'nftset_name', _('NFTset Name'),
			_('NFTset name, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateNftsetNames;

		so = domainRules.taboption('forwarding', form.Value, 'addition_flag', _('Additional Rule Flags'),
			_('Additional flags for rules, see the help of domain-rule.'));
		so.rmempty = true;
		so.modalonly = true;

		addFileUploadOption(domainRules, 'forwarding', 'forwarding_domain_set_file', _('Domain List File'),
			_('Upload domain list file, or configure automatic download on the Files and Proxy page.'),
			'/etc/smartdns/domain-set', false, true);

		addTextFileOption(domainRules, 'forwarding', 'domain_forwarding_list', _('Domain List'),
			_('Configure forwarding domain name list.'), '/etc/smartdns/domain-forwarding.list', 10);

		addFileUploadOption(domainRules, 'block', 'block_domain_set_file', _('Domain List File'),
			_('Upload domain list file.'), '/etc/smartdns/domain-set', false, true);

		addTextFileOption(domainRules, 'block', 'domain_block_list', _('Domain List'),
			_('Configure block domain list.'), '/etc/smartdns/domain-block.list', 10);

		o = domainRules.taboption('domain-rule-list', form.SectionValue, '__domain-rule-list__',
			form.GridSection, 'domain-rule-list', _('Domain Rule List'), _('Configure domain rule list.'));
		const domainList = o.subsection;
		domainList.anonymous = true;
		domainList.addremove = true;
		domainList.sortable = true;
		domainList.modaltitle = function (sectionId) {
			const name = uci.get('smartdns', sectionId, 'name');
			return _('Domain Rule List') + (name ? ' » ' + name : '');
		};

		so = domainList.option(form.Flag, 'enabled', _('Enable'));
		so.rmempty = false;
		so.default = so.disabled;
		so.editable = true;

		so = domainList.option(form.Value, 'name', _('Domain Rule Name'));
		so.rmempty = true;

		configureGroupOption(
			domainList.option(form.Value, 'server_group', _('Server Group'),
				_('DNS server group to use, such as office, home.')),
			groupNames, true);

		so = domainList.option(form.FileUpload, 'domain_list_file', _('Domain List File'),
			_('Upload domain list file, or configure automatic download on the Files and Proxy page.'));
		so.rmempty = true;
		so.datatype = 'file';
		so.modalonly = true;
		so.root_directory = '/etc/smartdns/domain-set';

		so = domainList.option(form.ListValue, 'block_domain_type', _('Block domain'), _('Block domain.'));
		so.rmempty = true;
		so.retain = true;
		so.modalonly = true;
		so.value('none', _('None'));
		so.value('all', _('IPv4/IPv6'));
		so.value('ipv4', _('IPv4'));
		so.value('ipv6', _('IPv6'));

		addDualstackListOption(domainList.option(form.ListValue, 'dualstack_ip_selection',
			_('Dual-stack IP Selection'), _('Select the faster one of IPv4 and IPv6.')), true);

		addSpeedCheckOption(domainList.option(form.Value, 'speed_check_mode', _('Speed Check Mode'),
			_('SmartDNS speed check mode.')), true);

		so = domainList.option(form.Flag, 'force_aaaa_soa', _('Force AAAA SOA'), _('Force AAAA SOA.'));
		so.rmempty = true;
		so.default = so.disabled;
		so.modalonly = true;

		so = domainList.option(form.Value, 'ipset_name', _('IPset Name'), _('IPset name.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.modalonly = true;
		so.validate = validateIpsetNames;

		so = domainList.option(form.Value, 'nftset_name', _('NFTset Name'),
			_('NFTset name, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.modalonly = true;
		so.validate = validateNftsetNames;

		so = domainList.option(form.Value, 'addition_flag', _('Additional Rule Flags'),
			_('Additional flags for rules, see the help of domain-rule.'));
		so.rmempty = true;
		so.modalonly = true;

		addTextFileOption(domainRules, 'domain-address', 'address_conf', '',
			_('Specify an IP address to return for any host in the given domains, Queries in the domains are never forwarded and always replied to with the specified IP address which may be IPv4 or IPv6.'),
			'/etc/smartdns/address.conf', 20);

		/* IP rules */
		o = ms.taboption('ip', form.SectionValue, '__ip-rule__', form.TypedSection, 'ip-rule',
			_('IP Rules'), _('IP Rules Settings'));
		const ipRules = o.subsection;
		ipRules.anonymous = true;
		ipRules.nodescriptions = true;
		ipRules.tab('ip-rule-list', _('IP Rule List'), _('Set rules for specific IP addresses.'));
		ipRules.tab('blackip-list', _('IP Blacklist'), _('Set the IP blacklist.'));

		o = ipRules.taboption('ip-rule-list', form.SectionValue, '__ip-rule-list__',
			form.GridSection, 'ip-rule-list', _('IP Rule List'), _('Configure IP rule list.'));
		const ipList = o.subsection;
		ipList.anonymous = true;
		ipList.addremove = true;
		ipList.sortable = true;
		ipList.modaltitle = function (sectionId) {
			const name = uci.get('smartdns', sectionId, 'name');
			return _('IP Rule List') + (name ? ' » ' + name : '');
		};

		so = ipList.option(form.Flag, 'enabled', _('Enable'));
		so.rmempty = false;
		so.default = so.disabled;
		so.editable = true;

		so = ipList.option(form.Value, 'name', _('IP Rule Name'));
		so.rmempty = true;
		so.datatype = 'string';

		so = ipList.option(form.FileUpload, 'ip_set_file', _('IP Set File'), _('Upload IP set file.'));
		so.rmempty = true;
		so.datatype = 'file';
		so.modalonly = true;
		so.root_directory = '/etc/smartdns/ip-set';

		so = ipList.option(form.DynamicList, 'ip_addr', _('IP Addresses'), _('IP addresses, CIDR format.'));
		so.datatype = 'or(ipaddr, cidr)';
		so.rmempty = true;
		so.modalonly = true;

		for (const [name, title, description] of [
			['whitelist_ip', _('Whitelist IP'), _('Whitelist IP Rule, Accept IP addresses within the range.')],
			['blacklist_ip', _('Blacklist IP'), _('Blacklist IP Rule, Decline IP addresses within the range.')],
			['ignore_ip', _('Ignore IP'), _('Do not use these IP addresses.')],
			['bogus_nxdomain', _('Bogus nxdomain'), _('Return SOA when the requested result contains a specified IP address.')]
		]) {
			so = ipList.option(form.Flag, name, title, description);
			so.rmempty = true;
			so.default = so.disabled;
			so.modalonly = true;
		}

		so = ipList.option(form.DynamicList, 'ip_alias', _('IP alias'),
			_("IP Address Mapping, Can be used for CDN acceleration with Anycast IP, such as Cloudflare's CDN."));
		so.datatype = 'ipaddr("nomask")';
		so.rmempty = true;
		so.modalonly = true;

		so = ipList.option(form.Value, 'addition_flag', _('Additional Rule Flags'),
			_('Additional flags for rules, see the help of ip-rule.'));
		so.rmempty = true;
		so.modalonly = true;

		addTextFileOption(ipRules, 'blackip-list', 'blackip_ip_conf', '',
			_('Configure IP blacklists that will be filtered from the results of specific DNS server.'),
			'/etc/smartdns/blacklist-ip.conf', 20);

		/* Client rules */
		o = ms.taboption('client', form.SectionValue, '__client-rule__', form.TypedSection, 'client-rule',
			_('Client Rules'), _('Client rules, can be used for parental control.'));
		const clientRules = o.subsection;
		clientRules.anonymous = true;
		clientRules.nodescriptions = true;
		clientRules.tab('basic', _('Basic Settings'));
		clientRules.tab('advanced', _('Advanced Settings'));
		clientRules.tab('block', _('DNS Block Settings'));

		so = clientRules.taboption('basic', form.Flag, 'enabled', _('Enable'));
		so.rmempty = true;
		so.default = so.disabled;

		so = clientRules.taboption('basic', form.DynamicList, 'client_addr', _('Client Address'),
			_('If a client address is specified, only that client will apply this rule. You can enter an IP address, such as 1.2.3.4, or a MAC address, such as aa:bb:cc:dd:ee:ff.'));
		so.rmempty = true;
		so.modalonly = true;
		so.validate = validateClientAddr;

		addFileUploadOption(clientRules, 'basic', 'client_addr_file', _('Client Address File'),
			_('Upload client address file, same as Client Address function.'),
			'/etc/smartdns/ip-set', true);

		configureGroupOption(
			clientRules.taboption('basic', form.Value, 'server_group', _('Server Group'),
				_('DNS server group to use, such as office, home.')),
			groupNames, true);

		addSpeedCheckOption(clientRules.taboption('advanced', form.Value, 'speed_check_mode',
			_('Speed Check Mode'), _('SmartDNS speed check mode.')), false);

		so = clientRules.taboption('advanced', form.Flag, 'dualstack_ip_selection',
			_('Dual-stack IP Selection'), _('Select the faster one of IPv4 and IPv6.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = clientRules.taboption('advanced', form.Flag, 'force_aaaa_soa', _('Force AAAA SOA'),
			_('Force AAAA SOA.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = clientRules.taboption('advanced', form.Flag, 'force_https_soa', _('Force HTTPS SOA'),
			_('Force HTTPS SOA.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = clientRules.taboption('advanced', form.Value, 'ipset_name', _('IPset Name'), _('IPset name.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateIpsetNames;

		so = clientRules.taboption('advanced', form.Value, 'nftset_name', _('NFTset Name'),
			_('NFTset name, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateNftsetNames;

		addFileUploadOption(clientRules, 'block', 'block_domain_set_file', _('Domain List File'),
			_('Upload domain list file.'), '/etc/smartdns/domain-set', false, true);

		/* Advanced (main section) */
		o = ms.taboption('advanced', form.SectionValue, '__advanced__', form.TypedSection, 'smartdns');
		const adv = o.subsection;
		adv.anonymous = true;
		adv.tab('resolution', _('Resolution and Cache'));
		adv.tab('listen', _('Listening Services'));
		adv.tab('seconddns', _('Second Server Settings'));
		adv.tab('localnames', _('Local Names'));
		adv.tab('sets', _('IPset / NFTset'));
		adv.tab('files', _('Files and Proxy'),
			_('Download domain list files for domain-rule and include config files, please refresh the page after download to take effect.'));
		adv.tab('logs', _('Logs'));

		/* Resolution and cache */
		addSpeedCheckOption(adv.taboption('resolution', form.Value, 'speed_check_mode',
			_('Speed Check Mode'), _('SmartDNS speed check mode.')), false);

		so = adv.taboption('resolution', form.ListValue, 'response_mode', _('Response Mode'),
			_('SmartDNS response mode, First Ping: return the first ping IP, Fastest IP: return the fastest IP, Fastest Response: return the fastest DNS response.'));
		so.rmempty = true;
		so.default = '';
		so.value('', _('Default'));
		so.value('first-ping', _('First Ping'));
		so.value('fastest-ip', _('Fastest IP'));
		so.value('fastest-response', _('Fastest Response'));

		so = adv.taboption('resolution', form.Flag, 'dualstack_ip_selection', _('Dual-stack IP Selection'),
			_('Select the faster one of IPv4 and IPv6.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('resolution', form.Flag, 'prefetch_domain', _('Domain Prefetch'),
			_('Enable domain prefetch, accelerate domain response speed.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('resolution', form.Flag, 'serve_expired', _('Serve Expired'),
			_('Attempts to serve old responses from cache with a TTL of 0 in the response without waiting for the actual resolution to finish.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = adv.taboption('resolution', form.Value, 'cache_size', _('Cache Size'),
			_('DNS cache size, 0 disables the cache.'));
		so.datatype = 'uinteger';
		so.rmempty = true;

		so = adv.taboption('resolution', form.Flag, 'cache_persist', _('Cache Persist'),
			_('Write cache to disk on exit and load on startup.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('resolution', form.Value, 'cache_file', _('Cache File'));
		so.datatype = 'string';
		so.placeholder = '/etc/smartdns/smartdns.cache';
		so.rmempty = true;
		so.retain = true;
		so.depends('cache_persist', '1');

		so = adv.taboption('resolution', form.Flag, 'force_aaaa_soa', _('Force AAAA SOA'), _('Force AAAA SOA.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('resolution', form.Flag, 'force_https_soa', _('Force HTTPS SOA'), _('Force HTTPS SOA.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = adv.taboption('resolution', form.Value, 'rr_ttl', _('Domain TTL'), _('TTL for all domain results.'));
		so.datatype = 'uinteger';
		so.rmempty = true;

		so = adv.taboption('resolution', form.Value, 'rr_ttl_min', _('Domain TTL Min'),
			_('Minimum TTL for all domain results.'));
		so.datatype = 'uinteger';
		so.placeholder = '600';
		so.default = 600;
		so.optional = true;

		so = adv.taboption('resolution', form.Value, 'rr_ttl_max', _('Domain TTL Max'),
			_('Maximum TTL for all domain results.'));
		so.datatype = 'uinteger';
		so.rmempty = true;

		so = adv.taboption('resolution', form.Value, 'rr_ttl_reply_max', _('Reply Domain TTL Max'),
			_('Maximum TTL in replies to clients.'));
		so.datatype = 'uinteger';
		so.rmempty = true;

		/* Listening services */
		so = adv.taboption('listen', form.Value, 'server_name', _('Server Name'), _('SmartDNS server name.'));
		so.placeholder = _('Default');
		so.datatype = 'hostname';
		so.rmempty = true;

		so = adv.taboption('listen', form.Flag, 'tcp_server', _('TCP Server'), _('Enable the TCP DNS server.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = adv.taboption('listen', form.Flag, 'ipv6_server', _('IPv6 Server'), _('Enable the IPv6 DNS server.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = adv.taboption('listen', form.Flag, 'tls_server', _('DoT Server'), _('Enable the DoT DNS server.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('listen', form.Value, 'tls_server_port', _('DoT Server Port'),
			_('SmartDNS DoT server port.'));
		so.placeholder = 853;
		so.default = 853;
		so.datatype = 'port';
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');

		so = adv.taboption('listen', form.Flag, 'doh_server', _('DoH Server'), _('Enable the DoH DNS server.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('listen', form.Value, 'doh_server_port', _('DoH Server Port'),
			_('SmartDNS DoH server port.'));
		so.placeholder = 843;
		so.default = 843;
		so.datatype = 'port';
		so.rmempty = true;
		so.retain = true;
		so.depends('doh_server', '1');

		so = adv.taboption('listen', form.Flag, 'ddr', _('DDR'),
			_('Enable Discovery of Designated Resolvers for enabled local DNS services.'));
		so.rmempty = true;
		so.default = so.disabled;

		const bindCertValidate = function (otherOption) {
			return function (sectionId, value) {
				return Boolean(value) === Boolean(this.section.formvalue(sectionId, otherOption)) ||
					_('Specify both a certificate and a private key.');
			};
		};

		so = adv.taboption('listen', form.Value, 'bind_cert', _('Server Cert'), _('Server certificate file path.'));
		so.datatype = 'string';
		so.placeholder = '/etc/smartdns/smartdns-cert.pem';
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');
		so.validate = bindCertValidate('bind_cert_key');

		so = adv.taboption('listen', form.Value, 'bind_cert_key', _('Server Cert Key'),
			_('Server private key file path.'));
		so.datatype = 'string';
		so.placeholder = '/etc/smartdns/smartdns-key.pem';
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');
		so.validate = bindCertValidate('bind_cert');

		so = adv.taboption('listen', form.Value, 'bind_cert_key_pass', _('Server Cert Key Pass'),
			_('Server certificate key file password.'));
		so.datatype = 'string';
		so.password = true;
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');

		so = adv.taboption('listen', form.Value, 'bind_cert_san', _('Certificate SAN'),
			_('Subject Alternative Names for the generated certificate.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');

		so = adv.taboption('listen', form.ListValue, 'bind_cert_generate', _('Generate Certificate'),
			_('Generate a self-signed certificate when no certificate is configured.'));
		so.default = '';
		so.rmempty = true;
		so.retain = true;
		so.value('', _('Default'));
		so.value('yes', _('Yes'));
		so.value('no', _('No'));
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');

		so = adv.taboption('listen', form.Value, 'bind_cert_root_key', _('Root Key File'),
			_('Root key file for the generated certificate.'));
		so.datatype = 'string';
		so.placeholder = '/etc/smartdns/smartdns-root-key.pem';
		so.rmempty = true;
		so.retain = true;
		so.depends('tls_server', '1');
		so.depends('doh_server', '1');

		so = adv.taboption('listen', form.Flag, 'bind_device', _('Bind Device'),
			_('Listen only on the specified interfaces.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('listen', form.Value, 'bind_device_name', _('Bind Device Name'),
			_('Name of the device to listen on.'));
		so.placeholder = _('Default');
		so.datatype = 'string';
		so.rmempty = true;
		so.retain = true;
		so.depends('bind_device', '1');

		so = adv.taboption('listen', form.Value, 'server_flags', _('Additional Server Args'),
			_('Additional server args, refer to the help description of the bind option.'));
		so.rmempty = true;

		/* Second server */
		so = adv.taboption('seconddns', form.Flag, 'seconddns_enabled', _('Enable'),
			_('Enable or disable second DNS server.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('seconddns', form.Value, 'seconddns_port', _('Local Port'),
			_('SmartDNS local server port.'));
		so.placeholder = 6553;
		so.default = 6553;
		so.datatype = 'port';
		so.rmempty = true;

		so = adv.taboption('seconddns', form.Flag, 'seconddns_tcp_server', _('TCP Server'),
			_('Enable the TCP DNS server.'));
		so.rmempty = true;
		so.default = so.enabled;

		configureGroupOption(
			adv.taboption('seconddns', form.Value, 'seconddns_server_group', _('Server Group'),
				_('Query through a specific DNS server group, such as office, home.')),
			groupNames, false);

		for (const [name, title, description] of [
			['seconddns_no_speed_check', _('Skip Speed Check'), _('Do not check speed.')],
			['seconddns_no_rule_addr', _('Skip Address Rules'), _('Skip address rules.')],
			['seconddns_no_rule_nameserver', _('Skip Nameserver Rules'), _('Skip nameserver rules.')],
			['seconddns_no_rule_ipset', _('Skip IPset Rules'), _('Skip IPset rules.')],
			['seconddns_no_rule_soa', _('Skip Address SOA Rules'), _('Skip address SOA rules.')],
			['seconddns_no_dualstack_selection', _('Skip Dual-stack Selection'), _('Skip dual-stack selection.')],
			['seconddns_no_cache', _('Skip Cache'), _('Skip cache.')],
			['seconddns_force_aaaa_soa', _('Force AAAA SOA'), _('Force AAAA SOA.')],
			['seconddns_force_https_soa', _('Force HTTPS SOA'), _('Force HTTPS SOA.')],
			['seconddns_no_ip_alias', _('Skip IP Alias'), '']
		]) {
			so = adv.taboption('seconddns', form.Flag, name, title, description);
			so.rmempty = true;
			so.default = so.disabled;
		}

		so = adv.taboption('seconddns', form.Value, 'seconddns_ipset_name', _('IPset Name'), _('IPset name.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateIpsetNames;

		so = adv.taboption('seconddns', form.Value, 'seconddns_nftset_name', _('NFTset Name'),
			_('NFTset name, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateNftsetNames;

		so = adv.taboption('seconddns', form.Value, 'seconddns_server_flags', _('Additional Server Args'),
			_('Additional server args, refer to the help description of the bind option.'));
		so.rmempty = true;

		for (const child of adv.children) {
			if (child.tab === 'seconddns' && child.option !== 'seconddns_enabled') {
				child.depends('seconddns_enabled', '1');
				child.retain = true;
			}
		}

		/* Local names */
		so = adv.taboption('localnames', form.Flag, 'resolve_local_hostnames', _('Resolve Local Hostnames'),
			_('Resolve local hostnames by reading dnsmasq or odhcpd lease files.'));
		so.rmempty = true;
		so.default = so.enabled;

		so = adv.taboption('localnames', form.Flag, 'mdns_lookup', _('mDNS Lookup'),
			_('Resolve local network hostnames via mDNS.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('localnames', form.DynamicList, 'hosts_files', _('Hosts File'),
			_('Include hosts file.'));
		so.rmempty = true;
		for (const name of downloadNames('other'))
			so.value(name);

		so = adv.taboption('localnames', form.Value, 'dns64', _('DNS64'));
		so.placeholder = '64:ff9b::/96';
		so.datatype = 'ip6addr';
		so.rmempty = true;

		so = adv.taboption('localnames', form.Value, 'ddns_domain', _('DDNS Domain'));
		so.datatype = 'hostname';
		so.rmempty = true;

		so = adv.taboption('localnames', form.Value, 'local_domain', _('Local Domain'));
		so.datatype = 'hostname';
		so.rmempty = true;

		/* IPset / NFTset defaults */
		so = adv.taboption('sets', form.Value, 'ipset_name', _('IPset Name'), _('IPset name.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateIpsetNames;

		so = adv.taboption('sets', form.Value, 'ipset_no_speed', _('No Speed IPset Name'),
			_('IPset name, the domain result is added to this IPset when the speed check fails.'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateIpsetNames;

		so = adv.taboption('sets', form.Value, 'nftset_name', _('NFTset Name'),
			_('NFTset name, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateNftsetNames;

		so = adv.taboption('sets', form.Value, 'nftset_no_speed', _('No Speed NFTset Name'),
			_('NFTset name, the domain result is added to this NFTset when the speed check fails, format: [#[46]:[family#table#set]]'));
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = validateNftsetNames;

		/* Files and proxy */
		so = adv.taboption('files', form.DynamicList, 'conf_files',
			_('Include Config Files<br>/etc/smartdns/conf.d'),
			_('Include other config files from /etc/smartdns/conf.d or custom path, they can be downloaded automatically on the Files and Proxy page.'));
		so.rmempty = true;
		for (const name of downloadNames('config'))
			so.value(name);

		addFileUploadOption(adv, 'files', 'upload_conf_file', _('Upload Config File'),
			_('Upload SmartDNS config file to /etc/smartdns/conf.d'), '/etc/smartdns/conf.d', false);

		addFileUploadOption(adv, 'files', 'upload_list_file', _('Upload Domain List File'),
			_('Upload domain list file to /etc/smartdns/domain-set'), '/etc/smartdns/domain-set', false);

		addFileUploadOption(adv, 'files', 'upload_other_file', _('Upload Other File'), '',
			'/etc/smartdns/download', false);

		so = adv.taboption('files', form.DummyValue, '_update', _('Update Files'));
		so.renderWidget = function () {
			return E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'id': 'btn_update',
				'click': ui.createHandlerFn(this, function () {
					return fs.exec('/etc/init.d/smartdns', ['updatefiles'])
						.then(result => {
							if (result.code !== 0)
								throw new Error(result.stderr || _('Update Files failed.'));
						})
						.catch(err => {
							ui.addNotification(null, E('p', err.message), 'error');
						});
				})
			}, [_('Update')]);
		};

		so = adv.taboption('files', form.Flag, 'enable_auto_update', _('Enable Auto Update'),
			_('Update automatically every day or every week.'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('files', form.ListValue, 'auto_update_week_time', _('Update Time (Every Week)'));
		so.default = '*';
		so.rmempty = true;
		so.retain = true;
		so.value('*', _('Every Day'));
		so.value('1', _('Every Monday'));
		so.value('2', _('Every Tuesday'));
		so.value('3', _('Every Wednesday'));
		so.value('4', _('Every Thursday'));
		so.value('5', _('Every Friday'));
		so.value('6', _('Every Saturday'));
		so.value('0', _('Every Sunday'));
		so.depends('enable_auto_update', '1');

		so = adv.taboption('files', form.ListValue, 'auto_update_day_time', _('Update Time (Every Day)'));
		for (let hour = 0; hour < 24; hour++)
			so.value(String(hour), hour + ':00');
		so.default = '5';
		so.rmempty = true;
		so.retain = true;
		so.depends('enable_auto_update', '1');

		o = adv.taboption('files', form.SectionValue, '__files__', form.GridSection, 'download-file',
			_('Download Files'), _('List of files to download.'));
		const downloadSection = o.subsection;
		downloadSection.addremove = true;
		downloadSection.anonymous = true;
		downloadSection.sortable = true;
		downloadSection.modaltitle = function (sectionId) {
			const name = uci.get('smartdns', sectionId, 'name');
			return _('Download Files') + (name ? ' » ' + name : '');
		};

		so = downloadSection.option(form.Value, 'name', _('File Name'));
		so.rmempty = true;
		so.datatype = 'file';

		so = downloadSection.option(form.Value, 'url', _('URL'));
		so.rmempty = true;
		so.datatype = 'string';
		so.validate = function (sectionId, value) {
			if (value === '')
				return true;
			if (!/^(https?|ftp|sftp):\/\//.test(value))
				return _('URL format error, format: http:// or https://');
			return true;
		};

		so = downloadSection.option(form.ListValue, 'type', _('File Type'));
		so.default = 'list';
		so.rmempty = false;
		so.value('list', _('Domain list (/etc/smartdns/domain-set)'));
		so.value('config', _('SmartDNS config (/etc/smartdns/conf.d)'));
		so.value('ip-set', _('IP set file (/etc/smartdns/ip-set)'));
		so.value('other', _('Other file (/etc/smartdns/download)'));

		so = downloadSection.option(form.Flag, 'use_proxy', _('Use Proxy'),
			_('Download through the configured proxy server.'));
		so.rmempty = true;
		so.default = so.disabled;
		so.modalonly = true;

		so = downloadSection.option(form.Value, 'desc', _('Description'));
		so.rmempty = true;
		so.datatype = 'string';

		so = adv.taboption('files', form.Value, 'proxy_server', _('Proxy Server'),
			_('Proxy Server URL, format: [socks5|http]://user:pass@ip:port.'));
		proxyOption = so;
		so.datatype = 'string';
		so.rmempty = true;
		so.validate = function (sectionId, value) {
			if (value === '')
				return true;
			if (!/^(socks5|http):\/\//.test(value))
				return _('Proxy server URL format error, format: [socks5|http]://user:pass@ip:port.');
			return true;
		};

		/* Logs */
		so = adv.taboption('logs', form.ListValue, 'log_level', _('Log Level'));
		so.default = '';
		so.rmempty = true;
		so.value('', _('default'));
		so.value('debug');
		so.value('info');
		so.value('notice');
		so.value('warn');
		so.value('error');
		so.value('fatal');
		so.value('off');

		so = adv.taboption('logs', form.ListValue, 'log_output_mode', _('Log Output Mode'));
		so.default = 'file';
		so.rmempty = true;
		so.value('file', _('file'));
		so.value('syslog', _('syslog'));

		for (const [name, title, placeholder] of [
			['log_size', _('Log Size'), 'default'],
			['log_num', _('Log Number'), 'default'],
			['log_file', _('Log File'), '/var/log/smartdns/smartdns.log']
		]) {
			so = adv.taboption('logs', form.Value, name, title);
			so.placeholder = placeholder;
			so.rmempty = true;
			so.retain = true;
			so.depends('log_output_mode', 'file');
			if (name === 'log_file') {
				so.validate = function (sectionId, value) {
					if (value === '' || value.startsWith('/var/log/smartdns/'))
						return true;
					return _('Log file must be under /var/log/smartdns/.');
				};
			}
		}

		so = adv.taboption('logs', form.DummyValue, 'view_log', _('View Log'));
		so.depends('log_output_mode', 'file');
		so.renderWidget = function () {
			return E('button', {
				'class': 'btn cbi-button',
				'id': 'btn_view_log',
				'type': 'button',
				'click': ui.createHandlerFn(this, function () {
					window.location.href = L.url('admin', 'services', 'smartdns', 'log');
				})
			}, [_('View Log')]);
		};

		so = adv.taboption('logs', form.Flag, 'enable_audit_log', _('Enable Audit Log'));
		so.rmempty = true;
		so.default = so.disabled;

		so = adv.taboption('logs', form.ListValue, 'audit_log_output_mode', _('Audit Log Output Mode'));
		so.default = 'file';
		so.rmempty = true;
		so.retain = true;
		so.value('file', _('file'));
		so.value('syslog', _('syslog'));
		so.depends('enable_audit_log', '1');

		for (const [name, title, placeholder] of [
			['audit_log_size', _('Audit Log Size'), 'default'],
			['audit_log_num', _('Audit Log Number'), 'default'],
			['audit_log_file', _('Audit Log File'), '/var/log/smartdns/smartdns-audit.log']
		]) {
			so = adv.taboption('logs', form.Value, name, title);
			so.placeholder = placeholder;
			so.rmempty = true;
			so.retain = true;
			so.depends({ enable_audit_log: '1', audit_log_output_mode: 'file' });
		}

		so = adv.taboption('logs', form.Flag, 'coredump', _('Generate Coredump'),
			_('Generate a coredump file when SmartDNS crashes, located at /tmp/smartdns.xxx.core.'));
		so.rmempty = true;
		so.default = so.disabled;

		/* Custom settings */
		addTextFileOption(ms, 'custom', 'custom_conf', '',
			_('SmartDNS custom settings, see the configuration guide for the options.'),
			'/etc/smartdns/custom.conf', 20);

		return m.render();
	}
});
