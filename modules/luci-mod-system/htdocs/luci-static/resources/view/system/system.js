'use strict';
'require view';
'require poll';
'require ui';
'require uci';
'require rpc';
'require form';
'require fs';
'require tools.widgets as widgets';

const callRcList = rpc.declare({
	object: 'rc',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} },
	filter(res) {
		for (var k in res)
			return +res[k].enabled;
		return null;
	}
});

const callRcInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: [ 'name', 'action' ],
	expect: { result: false }
});

const callGetUnixtime = rpc.declare({
	object: 'luci',
	method: 'getUnixtime',
	expect: { result: 0 }
});

const callSetLocaltime = rpc.declare({
	object: 'luci',
	method: 'setLocaltime',
	params: [ 'localtime' ],
	expect: { result: 0 }
});

const callTimezone = rpc.declare({
	object: 'luci',
	method: 'getTimezones',
	expect: { '': {} }
});

function formatTime(epoch) {
	const date = new Date(epoch * 1000);
	let zn = uci.get('system', '@system[0]', 'zonename')?.replaceAll(' ', '_') || 'UTC';
	const ts = uci.get('system', '@system[0]', 'clock_timestyle') || 0;
	const hc = uci.get('system', '@system[0]', 'clock_hourcycle') || 0;

	/* this browser may not know the zone */
	try { new Intl.DateTimeFormat(undefined, { timeZone: zn }); } catch (e) { zn = 'UTC'; }

	return new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: (ts == 0) ? 'long' : 'full',
		hourCycle: (hc == 0) ? undefined : hc,
		timeZone: zn
	}).format(date);
}

const CBILocalTime = form.DummyValue.extend({
	renderWidget(section_id, option_id, cfgvalue) {
		return E([], [
			E('input', {
				'id': 'localtime',
				'type': 'text',
				'readonly': true,
				'value': formatTime(cfgvalue)
			}),
			E('br'),
			E('span', { 'class': 'control-group' }, [
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, function() {
						return callSetLocaltime(Math.floor(Date.now() / 1000));
					}),
					'disabled': (this.readonly != null) ? this.readonly : this.map.readonly
				}, _('Sync with browser')),
				' ',
				this.ntpd_support ? E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, function() {
						return callRcInit('sysntpd', 'restart');
					}),
					'disabled': (this.readonly != null) ? this.readonly : this.map.readonly
				}, _('Sync with NTP-Server')) : ''
			])
		]);
	},
});

return view.extend({
	load() {
		return Promise.all([
			callRcList('sysntpd'),
			callTimezone(),
			callGetUnixtime(),
			L.hasSystemFeature('zram') ? L.resolveDefault(fs.trimmed('/sys/devices/virtual/block/zram0/comp_algorithm'), '') : '',
			uci.load('luci'),
			uci.load('system')
		]);
	},

	render([ntpd_enabled, timezones, unixtime, zram_algos]) {
		let m, s, o;

		m = new form.Map('system',
			_('System'),
			_('Here you can configure the basic aspects of your device like its hostname or the timezone.'));

		m.chain('luci');

		s = m.section(form.TypedSection, 'system', _('System Properties'));
		s.anonymous = true;
		s.addremove = false;

		s.tab('general', _('General Settings'));
		s.tab('logging', _('Logging'));
		s.tab('timesync', _('Time Synchronization'));
		s.tab('language', _('Language and Style'));

		/*
		 * System Properties
		 */

		o = s.taboption('general', CBILocalTime, '_systime', _('Local Time'));
		o.cfgvalue = function() { return unixtime };
		o.ntpd_support = ntpd_enabled;

		o = s.taboption('general', form.Value, 'hostname', _('Hostname'));
		o.datatype = 'hostname';

		/* could be used also as a default for LLDP, SNMP "system description" in the future */
		o = s.taboption('general', form.Value, 'description', _('Description'), _('An optional, short description for this device'));
		o.optional = true;

		o = s.taboption('general', form.TextValue, 'notes', _('Notes'), _('Optional, free-form notes about this device'));
		o.optional = true;

		/* Keep a zone that is not in the list, or saving would change it to UTC */
		const configured = uci.get('system', '@system[0]', 'zonename');
		if (configured && configured != 'UTC' && !timezones[configured])
			timezones[configured] = { tzstring: uci.get('system', '@system[0]', 'timezone') };

		o = s.taboption('general', form.ListValue, 'zonename', _('Timezone'));
		o.value('UTC');

		const zones = Object.keys(timezones || {}).sort();
		for (let zone of zones)
			o.value(zone);

		o.write = function(section_id, formvalue) {
			const tz = formvalue == 'UTC' ? 'GMT0' : (timezones[formvalue] ? timezones[formvalue].tzstring : null);
			uci.set('system', section_id, 'zonename', formvalue);
			uci.set('system', section_id, 'timezone', tz);
		};

		o = s.taboption('general', form.Flag, 'clock_timestyle', _('Full TimeZone Name'), _('Unchecked means the timezone offset (E.g. GMT+1) is displayed'));

		o = s.taboption('general', form.ListValue, 'clock_hourcycle', _('Time Format'));
		o.value('', _('Default'));
		o.value('h12', _('12-Hour Clock'));
		o.value('h23', _('24-Hour Clock'));

		/*
		 * Logging
		 */

		o = s.taboption('logging', form.Value, 'log_size', _('System log size'), _('kiB: Sets maximum log file and maximum log buffer size, unless maximum log buffer size is specified separately'));
		o.optional    = true;
		o.placeholder = 128;
		o.datatype    = 'uinteger';

		o = s.taboption('logging', form.Value, 'log_buffer_size', _('System log buffer size'), _('kiB: Sets maximum log buffer size independently of maximum log file size; default is the same maximum as for the log file size'));
		o.optional    = true;
		o.datatype    = 'uinteger';
		o.depends('log_file', /.+/);

		o = s.taboption('logging', form.Value, 'log_ip', _('External system log server'));
		o.optional    = true;
		o.placeholder = '0.0.0.0';
		o.datatype    = 'host';

		o = s.taboption('logging', form.Value, 'log_port', _('External system log server port'));
		o.optional    = true;
		o.placeholder = 514;
		o.datatype    = 'port';

		o = s.taboption('logging', form.ListValue, 'log_proto', _('External system log server protocol'));
		o.value('udp', 'UDP');
		o.value('tcp', 'TCP');

		o = s.taboption('logging', form.Value, 'log_file', _('Write system log to file'));
		o.optional    = true;
		o.placeholder = '/tmp/system.log';

		o = s.taboption('logging', form.ListValue, 'conloglevel', _('Log output level'), _('Only affects dmesg kernel log'));
		o.value(8, _('Debug'));
		o.value(7, _('Info'));
		o.value(6, _('Notice'));
		o.value(5, _('Warning'));
		o.value(4, _('Error'));
		o.value(3, _('Critical'));
		o.value(2, _('Alert'));
		o.value(1, _('Emergency'));

		o = s.taboption('logging', form.ListValue, 'cronloglevel', _('Cron Log Level'));
		o.default = 7;
		o.value(7, _('Normal'));
		o.value(9, _('Disabled'));
		o.value(5, _('Debug'));

		/*
		 * Zram Properties
		 */

		if (L.hasSystemFeature('zram')) {
			const algos = zram_algos
				? zram_algos.replaceAll('[', '').replaceAll(']', '').split(/\s+/).filter(Boolean)
				: [ 'lzo-rle', 'lzo', 'lz4', 'zstd' ];

			s.tab('zram', _('ZRam Settings'));

			o = s.taboption('zram', form.Value, 'zram_size_mb', _('ZRam Size'), _('Size of the ZRam device in megabytes'));
			o.optional    = true;
			o.placeholder = 16;
			o.datatype    = 'uinteger';

			o = s.taboption('zram', form.ListValue, 'zram_comp_algo', _('ZRam Compression Algorithm'));
			o.optional    = true;
			o.default     = 'lzo';
			for (let algo of algos)
				o.value(algo, algo);
		}

		/*
		 * Language & Style
		 */

		o = s.taboption('language', form.ListValue, '_lang', _('Language'))
		o.uciconfig = 'luci';
		o.ucisection = 'main';
		o.ucioption = 'lang';
		o.value('auto', _('auto'));

		const l = Object.assign({ en: 'English' }, uci.get('luci', 'languages'));
		const keys = Object.keys(l).sort();
		for (let k of keys)
			if (k.charAt(0) != '.')
				o.value(k, l[k]);

		o = s.taboption('language', form.ListValue, '_mediaurlbase', _('Design'))
		o.uciconfig = 'luci';
		o.ucisection = 'main';
		o.ucioption = 'mediaurlbase';

		const th = Object.keys(uci.get('luci', 'themes') || {}).sort();
		for (let t of th)
			if (t.charAt(0) != '.')
				o.value(uci.get('luci', 'themes', t), t);

		o = s.taboption('language', form.Flag, '_tablefilters', _('Table Filters'));
		o.default = o.disabled;
		o.uciconfig = 'luci';
		o.ucisection = 'main';
		o.ucioption = 'tablefilters';

		/*
		 * NTP
		 */

		if (L.hasSystemFeature('sysntpd')) {
			var default_servers = [
				'0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org',
				'2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org'
			];

			o = s.taboption('timesync', form.Flag, 'enabled', _('Enable NTP client'));
			o.rmempty = false;
			o.ucisection = 'ntp';
			o.default = o.disabled;
			o.write = function(section_id, value) {
				ntpd_enabled = +value;

				if (ntpd_enabled && !uci.get('system', 'ntp')) {
					uci.add('system', 'timeserver', 'ntp');
					uci.set('system', 'ntp', 'server', default_servers);
				}

				if (!ntpd_enabled)
					uci.set('system', 'ntp', 'enabled', 0);
				else
					uci.unset('system', 'ntp', 'enabled');

				return callRcInit('sysntpd', 'enable');
			};
			o.load = function(section_id) {
				return (ntpd_enabled == 1 &&
				        uci.get('system', 'ntp') != null &&
				        uci.get('system', 'ntp', 'enabled') != 0) ? '1' : '0';
			};

			o = s.taboption('timesync', form.Flag, 'enable_server', _('Provide NTP server'));
			o.ucisection = 'ntp';
			o.retain = true;
			o.depends('enabled', '1');

			o = s.taboption('timesync', widgets.NetworkSelect, 'interface',
				_('Bind NTP server'),
				_('Provide the NTP server to the selected interface or, if unspecified, to all interfaces'));
			o.ucisection = 'ntp';
			o.retain = true;
			o.depends('enable_server', '1');
			o.multiple = false;
			o.nocreate = true;
			o.optional = true;

			o = s.taboption('timesync', form.Flag, 'use_dhcp', _('Use DHCP advertised servers'));
			o.ucisection = 'ntp';
			o.retain = true;
			o.default = o.enabled;
			o.depends('enabled', '1');

			o = s.taboption('timesync', form.DynamicList, 'server', _('NTP server candidates'),
				_('List of upstream NTP server candidates with which to synchronize.'));
			o.datatype = 'host(0)';
			o.ucisection = 'ntp';
			o.retain = true;
			o.depends('enabled', '1');
			o.load = function(section_id) {
				return uci.get('system', 'ntp', 'server');
			};
		}

		return m.render().then(function(mapEl) {
			poll.add(function() {
				return callGetUnixtime().then(function(t) {
					mapEl.querySelector('#localtime').value = formatTime(t);
				});
			});

			return mapEl;
		});
	}
});
