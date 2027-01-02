'use strict';
'require view';
'require poll';
'require ui';
'require routelink.common as rl';
'require routelink.cache as cache';
'require routelink.table as tbl';

/* Signal history ranges: the first one reads the in-memory samples of the last minutes. */
var RANGES = [
	[ 300, _('5 minutes') ],
	[ 3600, _('1 hour') ],
	[ 86400, _('24 hours') ],
	[ 7 * 86400, _('7 days') ],
	[ 30 * 86400, _('30 days') ]
];

return view.extend({
	load: function() {
		var self = this;
		return cache.check(rl, 'routelink.common', 2).then(function() { return self.loadData(); });
	},

	loadData: function() {
		return Promise.all([
			rl.info(),
			L.resolveDefault(rl.devices(), []),
			L.resolveDefault(rl.stations(true), null),
			L.resolveDefault(rl.survey(), null)
		]);
	},

	render: function(data) {
		var info = data[0], self = this;
		this.byMac = {};
		(data[1] || []).forEach(function(d) { self.byMac[d.mac] = d; });
		this.state = { selected: null, range: 300 };
		this.clockOffset = 0; /* router clock minus browser clock: ranges must use the router's time */

		if (info.modules.indexOf('wifi') < 0)
			return E([], [
				E('h2', {}, _('Wireless')),
				E('div', { 'class': 'alert-message notice' }, info.roles.indexOf('ap') < 0
					? _('This router has no access point interface, so there is nothing to sample.')
					: [ _('Wireless sampling is switched off.') + ' ',
						E('a', { href: L.url('admin/services/routelink/settings') }, _('Settings')) ])
			]);

		this.ifaceBox = E('div');
		this.stationBox = E('div');
		this.historyTitle = E('h3', {}, _('Signal history'));
		this.historyBox = E('div', {}, E('p', { 'class': 'cbi-section-descr' }, _('Select a station to see its signal history.')));
		this.surveyBox = E('div');
		this.rangeBar = E('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px' }, RANGES.map(function(r) {
			return E('button', { 'class': 'btn cbi-button', 'data-range': r[0], click: function() {
				self.state.range = r[0];
				self.markRange();
				self.refreshHistory();
			} }, r[1]);
		}));
		this.markRange();

		this.renderStations(data[2]);
		this.renderSurvey(data[3]);

		/* every call renews the live lease: stations are sampled each second while the page is open */
		poll.add(function() {
			return L.resolveDefault(rl.stations(true), null).then(function(st) {
				self.renderStations(st);
				if (self.state.selected && self.state.range <= 300)
					return self.refreshHistory();
			});
		}, 3);
		poll.add(function() {
			return L.resolveDefault(rl.survey(), null).then(function(sv) { self.renderSurvey(sv); });
		}, 30);

		return E([], [
			E('h2', {}, _('Wireless')),
			E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('Access points')), this.ifaceBox ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Stations')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Signal as this router hears each device. Excellent from -60 dBm, good from -70, fair from -80; a signal-to-noise ratio under 20 dB lowers the grade by one.')),
				this.stationBox
			]),
			E('div', { 'class': 'cbi-section' }, [ this.historyTitle, this.rangeBar, this.historyBox ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Channel utilisation')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Share of the time the channel was busy during the last minute. Other channels show what the driver measured during the last scan.')),
				this.surveyBox
			])
		]);
	},

	label: function(mac) {
		var d = this.byMac[mac];
		return d ? (d.name || d.hostname || mac) : mac;
	},

	ipOf: function(mac) {
		var d = this.byMac[mac];
		return d && d.ipv4 && d.ipv4.length ? d.ipv4[0] : null;
	},

	markRange: function() {
		var range = this.state.range;
		this.rangeBar.querySelectorAll('button').forEach(function(b) {
			b.classList.toggle('cbi-button-action', +b.getAttribute('data-range') === range);
		});
	},

	renderStations: function(st) {
		var self = this;
		if (!st)
			return;
		this.clockOffset = st.ts - Math.floor(Date.now() / 1000);
		var noiseOf = {};
		st.interfaces.forEach(function(i) { noiseOf[i.ifname] = i.noise; });
		if (!this.ifaceTable)
			this.ifaceTable = tbl.create({
				id: 'wireless-interfaces',
				empty: _('No access point interface is up.'),
				columns: [
					{ title: _('SSID'), value: function(i) { return i.ssid; }, render: function(i) { return [ i.ssid || '-' ]; } },
					{ title: _('Interface'), value: function(i) { return i.ifname; }, render: function(i) { return [ '%s (%s)'.format(i.ifname, i.phy) ]; } },
					{ title: _('Channel'), value: function(i) { return i.freq; }, render: function(i) {
						return '%d (%s, %d MHz)'.format(i.channel, rl.bandOf(i.freq), i.freq);
					} },
					{ title: _('Width'), value: function(i) { return i.width; }, render: function(i) { return i.width ? i.width + ' MHz' : '-'; } },
					{ title: _('Noise'), value: function(i) { return i.noise; }, render: function(i) { return i.noise != null ? i.noise + ' dBm' : '-'; } },
					{ title: _('Stations'), desc: true, value: function(i) { return i.stations; }, render: function(i) { return String(i.stations); } }
				]
			});
		this.ifaceTable.setRows(st.interfaces);
		this.ifaceBox.replaceChildren(this.ifaceTable.node);

		var noise = function(s) { return s.noise != null ? s.noise : noiseOf[s.ifname]; };
		var snr = function(s) { var n = noise(s); return n != null && s.signal != null ? s.signal - n : null; };
		var retries = function(s) {
			return s.tx_retries != null && s.tx_packets ? s.tx_retries / (s.tx_retries + s.tx_packets) * 100 : null;
		};
		if (!this.stationTable)
			this.stationTable = tbl.create({
				id: 'wireless-stations',
				sort: [ 2, false ], /* weakest first */
				empty: _('No wireless stations connected.'),
				rowAttrs: function(s) {
					return { style: 'cursor:pointer' + (self.state.selected === s.mac ? ';font-weight:bold' : ''), click: function() { self.select(s.mac); } };
				},
				columns: [
					{ title: _('Device'), value: function(s) { var l = self.label(s.mac); return l === s.mac ? '\uffff' + l : l; }, render: function(s) {
						return [ self.label(s.mac), E('br'), E('small', {}, [ s.mac ]) ];
					} },
					{ title: _('IP address'), value: function(s) { return tbl.ipKey(self.ipOf(s.mac)); }, render: function(s) { return [ self.ipOf(s.mac) || '-' ]; } },
					{ title: _('Signal'), value: function(s) { return s.signal; }, render: function(s) { return rl.gradeBadge(s.signal, noise(s)); } },
					{ title: _('SNR'), value: snr, render: function(s) { var v = snr(s); return v != null ? v + ' dB' : '-'; } },
					{ title: _('Interface'), value: function(s) { return s.ifname; }, render: function(s) { return [ '%s (%s)'.format(s.ifname, rl.bandOf(s.freq)) ]; } },
					{ title: _('Rate (to / from device)'), desc: true, value: function(s) { return s.tx_rate; }, render: function(s) {
						return '↓ %s / ↑ %s'.format(rl.formatKbit(s.tx_rate), rl.formatKbit(s.rx_rate));
					} },
					{ title: _('Mode'), render: function(s) {
						return [ [ s.mode ? s.mode.toUpperCase() : null, s.tx_mcs != null ? 'MCS ' + s.tx_mcs : null,
							s.tx_nss ? s.tx_nss + 'x' : null, s.width ? s.width + ' MHz' : null ].filter(function(v) { return v; }).join(' · ') || '-' ];
					} },
					{ title: _('Retries'), desc: true, value: retries, render: function(s) { var v = retries(s); return v != null ? v.toFixed(1) + '%' : '-'; } },
					{ title: _('Connected'), desc: true, value: function(s) { return s.connected_sec; }, render: function(s) { return rl.formatDuration(s.connected_sec); } }
				]
			});
		this.stationTable.setRows(st.stations);
		this.stationBox.replaceChildren(this.stationTable.node);
	},

	select: function(mac) {
		this.state.selected = mac;
		this.historyTitle.textContent = _('Signal history') + ': ' + this.label(mac);
		return this.refreshHistory();
	},

	refreshHistory: function() {
		var self = this, mac = this.state.selected, now = Math.floor(Date.now() / 1000) + this.clockOffset;
		if (!mac)
			return Promise.resolve();
		return rl.signal(mac, now - this.state.range, now + 60, 300).then(function(h) {
			if (self.state.selected !== mac)
				return;
			var have = h.points.some(function(p) { return p[1] != null; });
			var last = null;
			h.points.forEach(function(p) { if (p[1] != null) last = p; });
			self.historyBox.replaceChildren(E([], [
				have ? rl.signalChart(h.points, 160) : E('p', {}, _('No signal data in this range.')),
				E('p', { 'class': 'cbi-section-descr' }, [
					_('Dark line: average signal, light line: weakest sample.') + ' ',
					h.tier === 'live' ? _('Every sample of the last minutes.') : _('One point per %s.').format(rl.formatDuration(h.step)),
					last && last[3] != null ? ' ' + _('Latest rate to the device: %s.').format(rl.formatKbit(last[3])) : ''
				])
			]));
		}).catch(function(e) {
			self.historyBox.replaceChildren(E('p', {}, [ e.message ]));
		});
	},

	renderSurvey: function(sv) {
		if (!sv)
			return;
		var rows = sv.radios.map(function(r) {
			return { phy: '%s (%s)'.format(r.phy, r.ifname), channel: r.channel, freq: r.freq, used: true, noise: r.noise, busy: r.busy_pct };
		}).concat(sv.channels.map(function(c) {
			return { phy: c.phy, channel: c.channel, freq: c.freq, used: false, noise: c.noise, busy: c.busy_pct };
		}));
		if (!this.surveyTable)
			this.surveyTable = tbl.create({
				id: 'wireless-survey',
				sort: [ 1, false ],
				empty: _('No channel data yet.'),
				columns: [
					{ title: _('Radio'), value: function(r) { return r.phy; }, render: function(r) { return [ r.phy ]; } },
					{ title: _('Channel'), value: function(r) { return r.freq; }, render: function(r) {
						return '%d (%s, %d MHz)'.format(r.channel, rl.bandOf(r.freq), r.freq);
					} },
					{ title: _('Status'), value: function(r) { return r.used ? 0 : 1; }, render: function(r) { return r.used ? _('In use') : _('Scanned'); } },
					{ title: _('Noise'), value: function(r) { return r.noise; }, render: function(r) { return r.noise != null ? r.noise + ' dBm' : '-'; } },
					{ title: _('Busy'), desc: true, value: function(r) { return r.busy; }, attrs: { 'class': 'td left', style: 'min-width:140px' },
						render: function(r) {
							if (r.busy == null)
								return '-';
							var color = r.busy >= 70 ? '#d9534f' : r.busy >= 40 ? '#f39c12' : '#2e9e44';
							return [ r.busy + '%', rl.bar(r.busy, 100, color) ];
						} }
				]
			});
		this.surveyTable.setRows(rows);
		this.surveyBox.replaceChildren(this.surveyTable.node);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
