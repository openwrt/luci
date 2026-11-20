'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require routelink.common as rl';
'require routelink.cache as cache';
'require routelink.insights as ins';
'require routelink.table as tbl';

/*
 * Access log: the DNS log (searchable) and where devices go, and the switch that turns both on. Both
 * tabs start with charts (routelink/insights): traffic share by app, lookups over time, a strip per app or
 * device with a tick at each lookup, and the most looked-up apps.
 */

var RANGES = [
	[ 'lastHour', _('Last hour') ],
	[ 'today', _('Today') ],
	[ 'yesterday', _('Yesterday') ],
	[ 'last7d', _('Last 7 days') ]
];

return view.extend({
	load: function() {
		var self = this;
		return cache.check(rl, 'routelink.common', 2).then(function() { return self.loadData(); });
	},

	loadData: function() {
		return Promise.all([ rl.info(), L.resolveDefault(rl.devices(), []), uci.load('routelink') ]).then(function(r) {
			/* a configuration from before 0.4 has no dns section */
			if (!uci.get('routelink', 'dns')) {
				uci.add('routelink', 'dns', 'dns');
				uci.set('routelink', 'dns', 'enabled', '0');
			}
			return r;
		});
	},

	render: function(data) {
		var info = data[0], devices = data[1] || [], self = this;
		this.byMac = {};
		devices.forEach(function(d) { self.byMac[d.mac] = d; });
		this.state = { tab: 'dns', range: 'today', mac: '', q: '', group: 'app', destGroup: 'app', selected: null };

		var m = new form.Map('routelink', _('Access log'),
			_('Which names the devices look up (DNS) and where their internet traffic goes. Devices that use encrypted DNS (DoH, DoT) show up with addresses only.'));
		var s = m.section(form.NamedSection, 'dns', 'dns', _('Settings'));
		s.addremove = false;
		var o = s.option(form.Flag, 'enabled', _('Record DNS lookups and destinations'),
			_('Off by default. When on, the router keeps every name each device looks up, with the answer, and per hour the 100 busiest destinations of each device, for the days set below. Only on a gateway.'));
		o.rmempty = false;
		o = s.option(form.Value, 'keep_days', _('Keep (days)'));
		o.datatype = 'and(uinteger,range(1,365))';
		o.placeholder = '7';
		o = s.option(form.Value, 'max_records', _('At most (DNS records)'));
		o.datatype = 'and(uinteger,range(1000,1000000))';
		o.placeholder = '100000';

		var deviceSelect = E('select', { 'class': 'cbi-input-select', change: function(ev) {
			self.state.mac = ev.target.value;
			self.refresh();
		} }, [ E('option', { value: '' }, _('All devices')) ].concat(devices.filter(function(d) {
			return d.mac.indexOf(':') > 0;
		}).map(function(d) {
			var label = rl.deviceLabel(d);
			return E('option', { value: d.mac }, [ label === d.mac ? d.mac : '%s (%s)'.format(label, d.mac) ]);
		})));
		var rangeSelect = E('select', { 'class': 'cbi-input-select', change: function(ev) {
			self.state.range = ev.target.value;
			self.refresh();
		} }, RANGES.map(function(r) { return E('option', { value: r[0], selected: r[0] === 'today' ? '' : null }, r[1]); }));
		this.search = E('input', { type: 'search', 'class': 'cbi-input-text', placeholder: _('Name contains…'), keydown: function(ev) {
			if (ev.key === 'Enter') {
				self.state.q = this.value.trim();
					self.refresh();
			}
		} });
		this.searchRow = E('span', {}, [ ' ', this.search, ' ',
			E('button', { 'class': 'btn cbi-button', click: function() {
				self.state.q = self.search.value.trim();
					self.refresh();
			} }, _('Search')) ]);

		this.tabs = E('ul', { 'class': 'cbi-tabmenu' }, [
			E('li', { 'class': 'cbi-tab', 'data-tab': 'dns' }, E('a', { href: '#', click: function(ev) { ev.preventDefault(); self.setTab('dns'); } }, _('DNS lookups'))),
			E('li', { 'class': 'cbi-tab-disabled', 'data-tab': 'dest' }, E('a', { href: '#', click: function(ev) { ev.preventDefault(); self.setTab('dest'); } }, _('Destinations')))
		]);
		this.charts = E('div', { style: 'margin:8px 0 16px' });
		this.summary = E('p', { 'class': 'cbi-section-descr' });
		this.table = E('div');

		var log = E('div', { 'class': 'cbi-section' }, [
			this.tabs,
			E('div', { style: 'margin:8px 0' }, [ _('Device') + ': ', deviceSelect, ' ', _('Range') + ': ', rangeSelect, this.searchRow ]),
			this.charts,
			this.summary,
			this.table
		]);

		return m.render().then(function(node) {
			/* the 0.1 daemon lists no capabilities and has no log to show */
			if ((info.capabilities || []).indexOf('dns') < 0) {
				node.appendChild(E('div', { 'class': 'alert-message notice' }, _('This plugin version cannot record DNS lookups.')));
				return node;
			}
			if (!info.dns_enabled)
				node.appendChild(E('div', { 'class': 'alert-message notice' },
					_('DNS logging is off. What was recorded before is still shown below.')));
			node.appendChild(log);
			self.refresh();
			return node;
		});
	},

	setTab: function(tab) {
		this.state.tab = tab;
		this.state.selected = null;
		this.tabs.querySelectorAll('li').forEach(function(li) {
			li.className = li.getAttribute('data-tab') === tab ? 'cbi-tab' : 'cbi-tab-disabled';
		});
		this.searchRow.style.display = tab === 'dns' ? '' : 'none';
		this.refresh();
	},

	badgeOf: function(host) {
		return ins.badge(ins.serviceOf(host), host ? ins.siteOf(host) : '?');
	},

	refresh: function() {
		var self = this, st = this.state, r = rl.resolvePreset(st.range, new Date());
		var badgeOf = function(host) { return self.badgeOf(host); };
		if (st.tab === 'dest') {
			if (!st.mac) {
				this.charts.replaceChildren();
				this.summary.textContent = '';
				this.table.replaceChildren(E('p', {}, _('Choose a device to see where it goes.')));
				return Promise.resolve();
			}
			return L.resolveDefault(rl.destinations(st.mac, r[0], r[1], 200), { destinations: [] }).then(function(res) {
				self.destinations = res.destinations || [];
				self.summary.textContent = _('Busiest destinations, %s – %s.').format(rl.formatTime(r[0]), rl.formatTime(r[1]));
				self.renderDestinations(badgeOf);
			});
		}
		var key = [ st.mac, r[0], r[1], st.q ].join('|');
		var charts = this.sampleKey === key ? Promise.resolve(this.sample) :
			ins.loadSample(rl.dns, st.mac || undefined, r[0], r[1], st.q || undefined).then(function(sample) {
				self.sampleKey = key;
				self.sample = sample;
				st.selected = null;
				return sample;
			});
		return charts.then(function(sample) {
			self.renderDnsCharts(sample, r[0], r[1]);
			self.renderDnsLog(sample, r, badgeOf);
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, [ _('Query failed: %s').format(e.message) ]), 'error');
		});
	},

	/*
	 * The log. When the sample holds every lookup of the range it is sorted and paged here, by any column;
	 * otherwise pages come from the router, newest or oldest first.
	 */
	renderDnsLog: function(sample, r, badgeOf) {
		var self = this, st = this.state, records = sample.records || [];
		var complete = records.length >= sample.count, byMac = st.mac ? null : this.byMac;
		this.dnsQuery = { mac: st.mac || undefined, start: r[0], end: r[1], q: st.q || undefined, count: sample.count };
		var layout = [ complete, !!byMac ].join('|');
		if (!this.dnsLog || this.dnsLayout !== layout) {
			this.dnsLayout = layout;
			this.dnsLog = tbl.create({
				id: 'dns-log',
				sort: [ 0, true ],
				empty: _('No lookups in this range.'),
				columns: rl.dnsColumns(byMac, badgeOf, !complete),
				rows: complete ? records : null,
				fetch: complete ? null : function(q) { return self.fetchDnsPage(q); }
			});
		}
		this.summary.textContent = complete ? _('%d lookups.').format(sample.count) :
			_('%d lookups. Sorting by a column other than the time needs at most %d lookups in the range: narrow it down or search.')
				.format(sample.count, ins.SAMPLE_MAX);
		this.table.replaceChildren(this.dnsLog.node);
		return complete ? this.dnsLog.setRows(records, true) : this.dnsLog.reload(true);
	},

	/* A page of the log from the router, which serves it newest first: oldest-first pages count from the end. */
	fetchDnsPage: function(q) {
		var d = this.dnsQuery, n = d.count, offset = q.page * q.size, limit = q.size;
		if (!q.desc) {
			var to = Math.min(n, (q.page + 1) * q.size);
			offset = Math.max(0, n - to);
			limit = Math.max(1, to - q.page * q.size);
		}
		return rl.dns(d.mac, d.start, d.end, d.q, limit, offset).then(function(res) {
			var rows = res.records || [];
			return { total: res.count, rows: q.desc ? rows : rows.slice().reverse() };
		});
	},

	/* Share of the device's traffic by app (ring and bars), then the list by app or by domain. */
	renderDestinations: function(badgeOf) {
		var self = this, st = this.state, list = this.destinations || [];
		if (!list.length) {
			this.charts.replaceChildren();
			this.table.replaceChildren(this.domainTable(list, badgeOf).node);
			return;
		}
		var apps = ins.rank(list, function(d) {
			return d.host ? ins.appOf(d.host) : { key: ins.UNKNOWN, label: _('Unknown name') };
		}, function(d) { return d.rx + d.tx; });
		var color = ins.colors(apps.slice(0, 5).map(function(a) { return a.key; }));
		var slices = ins.topWithOther(apps, 5, _('Other'));
		var total = 0;
		list.forEach(function(d) { total += d.rx + d.tx; });
		var active = slices.filter(function(s) { return s.key === st.selected; })[0];
		var pct = function(share) { return Math.round(share * 100) + '%'; };
		var select = function(key) {
			st.selected = key;
			self.renderDestinations(badgeOf);
		};
		this.charts.replaceChildren(E('div', {}, [
			E('h4', {}, _('Traffic by app')),
			E('div', { style: 'display:flex;flex-wrap:wrap;gap:24px;align-items:center' }, [
				ins.donut(slices.map(function(s) {
					return { key: s.key, value: s.value, label: s.label + ' ' + pct(s.share),
						color: st.selected && st.selected !== s.key ? color(s.key) + '55' : color(s.key) };
				}), rl.formatBytes(active ? active.value : total), active ? active.label : _('Total')),
				E('div', { style: 'flex:1 1 280px;max-width:520px' }, [
					ins.rankBars(slices.map(function(s) {
						return { key: s.key, label: s.label, value: s.value, color: color(s.key),
							valueText: rl.formatBytes(s.value) + ' · ' + pct(s.share),
							badge: s.key === ins.OTHER ? ins.badge(null, '…') : ins.badge(s.service, s.label) };
					}), st.selected, select)
				])
			]),
			E('div', { style: 'margin-top:12px' }, [ _('List') + ': ', E('select', { 'class': 'cbi-input-select', change: function(ev) {
				st.destGroup = ev.target.value;
				self.renderDestinations(badgeOf);
			} }, [
				E('option', { value: 'app', selected: st.destGroup === 'app' ? '' : null }, _('By app')),
				E('option', { value: 'domain', selected: st.destGroup === 'domain' ? '' : null }, _('By domain'))
			]) ])
		]));
		if (st.destGroup === 'domain') {
			this.table.replaceChildren(this.domainTable(list, badgeOf).node);
			return;
		}
		var rows = apps.map(function(a) {
			var hosts = list.filter(function(d) { return (d.host ? ins.appOf(d.host).key : ins.UNKNOWN) === a.key; });
			var conns = 0;
			hosts.forEach(function(d) { conns += d.conns; });
			return { app: a, hosts: hosts, conns: conns };
		});
		if (!this.appTable) {
			this.appTotal = 0;
			this.appTable = tbl.create({
				id: 'destinations-app',
				sort: [ 2, true ],
				empty: _('No destinations in this range.'),
				columns: [
					{ title: _('App'), value: function(r) { return r.app.label; }, render: function(r) {
						return E('div', { style: 'display:flex;align-items:center' }, [
							r.app.key === ins.UNKNOWN ? ins.badge(null, '?') : ins.badge(r.app.service, r.app.label), E('strong', {}, [ r.app.label ]) ]);
					} },
					{ title: _('Domains'), value: function(r) { return r.hosts.length; }, desc: true,
						attrs: { 'class': 'td left', style: 'word-break:break-all' }, render: function(r) {
							return [ E('small', {}, [ r.hosts.map(function(d) { return d.host || d.ip; }).join(', ') ]) ];
						} },
					{ title: _('Traffic'), desc: true, value: function(r) { return r.app.value; }, render: function(r) { return rl.formatBytes(r.app.value); } },
					{ title: _('Connections'), desc: true, value: function(r) { return r.conns; }, render: function(r) { return String(r.conns); } },
					{ title: _('Share'), attrs: { 'class': 'td left', width: '18%' }, render: function(r) { return rl.bar(r.app.value, self.appTotal || 1); } }
				]
			});
		}
		this.appTotal = total;
		this.appTable.setRows(rows);
		this.table.replaceChildren(this.appTable.node);
	},

	/* The destinations one per domain (kept between renders, so the sort and page stay). */
	domainTable: function(list, badgeOf) {
		if (!this.domains)
			this.domains = rl.destinationTable(list, { id: 'destinations-domain', badgeOf: badgeOf });
		else
			this.domains.setRows(list);
		return this.domains;
	},

	/* Lookups per hour (or finer), a strip per app or device with a tick at each lookup, and the ranking. */
	renderDnsCharts: function(sample, start, end) {
		var self = this, st = this.state, records = sample.records || [];
		if (!sample.count) {
			this.charts.replaceChildren();
			return;
		}
		var by = st.mac ? 'app' : st.group;
		var keyOf = function(r) {
			return by === 'device' ? { key: 'mac:' + r.mac, label: rl.deviceLabel(self.byMac[r.mac] || { mac: r.mac }) } : ins.appOf(r.name);
		};
		var ranking = ins.rank(records, keyOf, function() { return 1; });
		var color = ins.colors(ranking.map(function(r) { return r.key; }));
		var rows = ins.timeline(records, keyOf, 6);
		var active = ranking.filter(function(r) { return r.key === st.selected; })[0];
		var times = records.filter(function(r) { return !active || keyOf(r).key === active.key; }).map(function(r) { return r.ts; });
		var act = ins.activity(times, start, end, sample.loadedFrom);
		var select = function(key) {
			st.selected = key;
			self.renderDnsCharts(sample, start, end);
		};
		var badgeOf = function(row) {
			return row.key.indexOf('mac:') === 0 ? E([]) : ins.badge(row.service, row.label, 18);
		};
		var describe = function(b) {
			return [ ins.bucketText(b.t, act.step, end - start), active ? active.label : null,
				b.count === null ? _('not loaded') : _('%d lookups').format(b.count) ].filter(function(x) { return x; }).join(' · ');
		};
		this.charts.replaceChildren(E('div', {}, [
			st.mac ? E([]) : E('div', {}, [ _('Group by') + ': ', E('select', { 'class': 'cbi-input-select', change: function(ev) {
				st.group = ev.target.value;
				st.selected = null;
				self.renderDnsCharts(sample, start, end);
			} }, [
				E('option', { value: 'app', selected: st.group === 'app' ? '' : null }, _('App')),
				E('option', { value: 'device', selected: st.group === 'device' ? '' : null }, _('Device'))
			]) ]),
			E('div', { style: 'display:flex;flex-wrap:wrap;gap:24px;margin-top:8px' }, [
				E('div', { style: 'flex:2 1 420px;min-width:0' }, [
					E('h4', {}, [ _('Activity'), ' ', E('small', { style: 'font-weight:normal;color:#888' }, [
						(active ? active.label + ' · ' : '') + _('%d lookups').format(times.length) ]) ]),
					ins.activityChart(act, start, end, active ? color(active.key) : ins.SERIES[0], describe),
					sample.loadedFrom > start ? E('p', { 'class': 'cbi-section-descr' }, [
						_('The charts use the newest %d of %d lookups, from %s on.').format(records.length, sample.count,
							rl.formatTime(sample.loadedFrom)) ]) : E([])
				]),
				E('div', { style: 'flex:1 1 260px;min-width:0' }, [
					E('h4', {}, _('Most looked up')),
					ins.rankBars(ranking.slice(0, 8).map(function(r) {
						return { key: r.key, label: r.label, value: r.value, color: color(r.key),
							valueText: _('%d lookups').format(r.value) + ' · ' + Math.round(r.share * 100) + '%', badge: badgeOf(r) };
					}), st.selected, select)
				])
			]),
			E('h4', {}, _('Lookup timeline')),
			E('p', { 'class': 'cbi-section-descr' }, _('One tick per lookup, darker where busier. Click a row to see only its activity.')),
			ins.stripTimeline(rows.map(function(r) {
				return { key: r.key, label: r.label, service: r.service, color: color(r.key), times: r.times };
			}), start, end, st.selected, select, badgeOf)
		]));
	}
});
