'use strict';
'require view';
'require poll';
'require ui';
'require routelink.common as rl';
'require routelink.cache as cache';
'require routelink.chart as charts';
'require routelink.table as tbl';

/* Latency to the probe targets, the outage log and the router-side speed test. */

var RANGES = [
	[ 3600, _('1 hour') ],
	[ 6 * 3600, _('6 hours') ],
	[ 86400, _('24 hours') ],
	[ 7 * 86400, _('7 days') ],
	[ 30 * 86400, _('30 days') ],
	[ 90 * 86400, _('90 days') ]
];
var POINTS = 240;
var COLORS = [ '#2f7ef6', '#f39c12', '#2e9e44', '#8e44ad', '#16a085', '#c0392b', '#7f8c8d', '#d35400', '#2c3e50' ];
function ms(v) {
	return v == null ? '-' : (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ms';
}

function pct(v) {
	return v == null ? '-' : (v < 10 && v > 0 ? v.toFixed(1) : Math.round(v)) + '%';
}

/* Speed-test rates come in bit/s. */
function bps(v) {
	if (v == null)
		return '-';
	var units = [ 'bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s' ], i = 0;
	while (v >= 1000 && i < units.length - 1) {
		v /= 1000;
		i++;
	}
	return v.toFixed(i ? 1 : 0) + ' ' + units[i];
}

var CAUSES = {
	wan_down: _('WAN disconnected'),
	redial: _('Reconnect (redial)'),
	upstream: _('Upstream (provider or beyond)')
};

var PHASES = {
	latency: _('Measuring latency'),
	download: _('Download'),
	upload: _('Upload')
};

function targetLabel(t) {
	return t.kind === 'gateway' ? _('WAN next hop') + (t.ip ? ' (' + t.ip + ')' : '') : t.ip;
}

/*
 * Latency lines of the shown targets (average; the worst round trip too when one target is shown) over a
 * strip of loss bars, outages shaded. series: [ { color, points: [ [ts, avg, max, loss] ] } ].
 */
function latencyChart(series, outages, start, end) {
	var h = 170, lossH = 36, W = charts.W;
	var pts = series.length ? series[0].points : [];
	var t0 = pts.length ? pts[0][0] : start, t1 = pts.length > 1 ? pts[pts.length - 1][0] : end;
	var span = Math.max(t1 - t0, 1), step = pts.length > 1 ? span / (pts.length - 1) : span;
	var f = function(ts) { return Math.max(0, Math.min(1, (ts - t0) / span)); };
	var x = function(ts) { return f(ts) * W; };
	var slot = Math.max(step / span * W, 1.5);
	var ticks = charts.timeTicks(t0, t1, 6).map(function(k) { return { f: f(k.t), label: k.label }; });

	/* scale: the averages decide, a spike of the worst round trip is cut at the top */
	var max = 5;
	series.forEach(function(s) {
		s.points.forEach(function(p) { if (p[1] != null) max = Math.max(max, p[1] * 1.5); });
	});
	var scale = charts.niceScale(max, 4);
	var y = function(v) { return h - Math.min(v, scale.top) / scale.top * h; };

	var plot = charts.plot(h), loss = charts.plot(lossH);
	[ [ plot, h ], [ loss, lossH ] ].forEach(function(pane) {
		charts.vLines(pane[0], pane[1], ticks.map(function(k) { return k.f; }));
		outages.forEach(function(o) {
			var a = x(o.start), b = x(o.end);
			pane[0].appendChild(charts.svg('rect', { x: a, y: 0, width: Math.max(b - a, 2), height: pane[1], fill: '#d9534f', 'fill-opacity': '0.15' }));
		});
	});
	charts.gridLines(plot, h, scale.ticks.map(function(v) { return v / scale.top; }));
	charts.gridLines(loss, lossH, [ 0 ]);
	pts.forEach(function(p, i) {
		var none = series.every(function(s) { return s.points[i] && s.points[i][3] == null; });
		if (none)
			plot.appendChild(charts.svg('rect', { x: x(p[0]) - slot / 2, y: 0, width: slot, height: h, fill: 'currentColor', 'fill-opacity': '0.06' }));
	});
	series.forEach(function(s) {
		var lines = series.length === 1 ? [ [ 2, 1, '0.35' ], [ 1, 2, '1' ] ] : [ [ 1, 1.5, '1' ] ];
		lines.forEach(function(l) {
			charts.runs(s.points.map(function(p) { return p[l[0]] == null ? null : [ x(p[0]), y(p[l[0]]) ]; })).forEach(function(r) {
				plot.appendChild(charts.stroke('path', { d: r.length > 1 ? charts.linePath(r) : 'M' + (r[0][0] - 2) + ',' + r[0][1] + 'h4',
					stroke: s.color, 'stroke-opacity': l[2], 'stroke-linejoin': 'round' }, l[1]));
			});
		});
	});

	/* loss: the worst of the shown targets per point */
	pts.forEach(function(p, i) {
		var worst = 0;
		series.forEach(function(s) { if (s.points[i] && s.points[i][3] > worst) worst = s.points[i][3]; });
		if (worst > 0)
			loss.appendChild(charts.svg('rect', { x: x(p[0]) - slot / 2, y: lossH - lossH * worst / 100, width: slot,
				height: lossH * worst / 100, fill: '#d9534f' }));
	});

	return charts.frame({
		panes: [
			{ height: h, plot: plot, y: scale.ticks.map(function(v) { return { f: v / scale.top, label: ms(v) }; }) },
			{ height: lossH, plot: loss, y: [ { f: 1, label: '100%' }, { f: 0.5, label: _('Loss') } ] }
		],
		x: ticks
	});
}

return view.extend({
	load: function() {
		var self = this;
		return cache.check(rl, 'routelink.common', 2).then(function() { return self.loadData(); });
	},

	loadData: function() {
		return Promise.all([ rl.info(), L.resolveDefault(rl.speedtestStatus(), null) ]);
	},

	render: function(data) {
		var info = data[0], self = this;
		this.info = info;
		this.state = { range: 86400, selected: null, run: null };

		var modules = info.modules || [];
		if (modules.indexOf('latency') < 0 && modules.indexOf('speedtest') < 0)
			return E([], [
				E('h2', {}, _('Latency and outages')),
				E('div', { 'class': 'alert-message notice' }, info.roles.indexOf('gateway') < 0
					? _('This router is not a gateway, so there is no WAN to probe.')
					: [ _('Latency probes are switched off.') + ' ',
						E('a', { href: L.url('admin/services/routelink/settings') }, _('Settings')) ])
			]);

		this.rangeBar = E('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px' }, RANGES.map(function(r) {
			return E('button', { 'class': 'btn cbi-button', 'data-range': r[0], click: function() {
				self.state.range = r[0];
				self.markRange();
				self.refresh();
			} }, r[1]);
		}));
		this.markRange();
		this.figures = E('div', { style: 'display:flex;gap:32px;flex-wrap:wrap;margin:8px 0' });
		this.chartBox = E('div');
		this.legend = E('div', { 'class': 'cbi-section-descr' });
		this.targetBox = E('div');
		this.outageBox = E('div');
		this.speedBox = E('div');
		this.speedHistory = E('div');

		var sections = [ E('h2', {}, _('Latency and outages')) ];
		if (modules.indexOf('latency') >= 0) {
			sections.push(E('div', { 'class': 'cbi-section' }, [
				this.rangeBar,
				this.figures,
				this.chartBox,
				this.legend,
				E('p', { 'class': 'cbi-section-descr' },
					_('Every 10 seconds the router pings each target; no answer within 2 seconds counts as lost. An outage is when none of the targets except the WAN next hop answers three rounds in a row. Red bars: loss, red shading: outages, grey: no data.'))
			]));
			sections.push(E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('Targets')), this.targetBox ]));
			sections.push(E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('Outages')), this.outageBox ]));
			poll.add(function() { return self.refresh(); }, 30);
		} else {
			sections.push(E('div', { 'class': 'alert-message notice' }, [ _('Latency probes are switched off.') + ' ',
				E('a', { href: L.url('admin/services/routelink/settings') }, _('Settings')) ]));
		}
		if (modules.indexOf('speedtest') >= 0) {
			sections.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Speed test')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Measured on the router: the latency of TCP handshakes with the server, then parallel downloads and uploads of 10 seconds each. The rates come from the WAN counters, so traffic of other devices at the same time counts too.')),
				this.speedBox,
				this.speedHistory
			]));
			this.renderSpeed(data[1]);
		}
		this.refresh();
		return E([], sections);
	},

	markRange: function() {
		var range = this.state.range;
		this.rangeBar.querySelectorAll('button').forEach(function(b) {
			b.classList.toggle('cbi-button-action', +b.getAttribute('data-range') === range);
		});
	},

	refresh: function() {
		var self = this, range = this.state.range, end = Math.floor(Date.now() / 1000), start = end - range;
		if (!this.chartBox)
			return Promise.resolve();
		return Promise.all([
			rl.latency(start, end + 60, undefined, POINTS),
			rl.outages(start, end + 60)
		]).then(function(r) {
			if (self.state.range !== range)
				return;
			self.renderLatency(r[0], r[1], start, end);
		}).catch(function(e) {
			self.chartBox.replaceChildren(E('p', {}, [ e.message ]));
		});
	},

	renderLatency: function(lat, out, start, end) {
		var self = this;
		var color = {};
		lat.targets.forEach(function(t, i) { color[t.id] = COLORS[i % COLORS.length]; });
		if (this.state.selected != null && !lat.targets.some(function(t) { return t.id === self.state.selected; }))
			this.state.selected = null;
		var shown = lat.series.filter(function(s) { return self.state.selected == null || s.target === self.state.selected; });

		this.figures.replaceChildren(
			E('div', {}, [ E('div', { style: 'font-size:200%' }, out.availability != null ? out.availability.toFixed(2) + '%' : '-'),
				E('small', {}, _('Availability')) ]),
			E('div', {}, [ E('div', { style: 'font-size:200%' }, String(out.count)), E('small', {}, _('Outages')) ]),
			E('div', {}, [ E('div', { style: 'font-size:200%' }, out.total_sec ? rl.formatDuration(out.total_sec) : '0'),
				E('small', {}, _('Time without internet')) ])
		);

		this.chartBox.replaceChildren(lat.targets.length
			? latencyChart(shown.map(function(s) { return { color: color[s.target], points: s.points }; }), out.outages, start, end)
			: E('p', {}, _('No latency data in this range yet.')));
		this.legend.replaceChildren(E([], lat.targets.filter(function(t) {
			return self.state.selected == null || t.id === self.state.selected;
		}).map(function(t) {
			return E('span', { style: 'margin-right:16px;white-space:nowrap' }, [
				E('span', { style: 'display:inline-block;width:12px;height:3px;vertical-align:middle;margin-right:6px;background:' + color[t.id] }),
				targetLabel(t)
			]);
		}).concat([ _('One point per %s.').format(rl.formatDuration(lat.step)) ])));

		var sum = {};
		lat.summary.forEach(function(s) { sum[s.target] = s; });
		var rows = lat.targets.map(function(t) {
			var s = sum[t.id] || {};
			return { t: t, s: s, loss: s.sent ? s.lost / s.sent * 100 : null };
		});
		if (!this.targetTable)
			this.targetTable = tbl.create({
				id: 'latency-targets',
				empty: _('No targets yet.'),
				rowAttrs: function(r) {
					return { style: 'cursor:pointer' + (self.state.selected === r.t.id ? ';font-weight:bold' : ''), click: function() {
						self.state.selected = self.state.selected === r.t.id ? null : r.t.id;
						self.renderLatency(self.lastLat, self.lastOut, self.lastStart, self.lastEnd);
					} };
				},
				columns: [
					{ title: _('Target'), value: function(r) { return r.t.kind === 'gateway' ? '' : tbl.ipKey(r.t.ip); }, render: function(r) {
						return [ E('span', { style: 'display:inline-block;width:10px;height:10px;border-radius:5px;margin-right:6px;background:' +
							self.colorOf[r.t.id] }), targetLabel(r.t) ];
					} },
					{ title: _('Average'), desc: true, value: function(r) { return r.s.avg_ms; }, render: function(r) { return ms(r.s.avg_ms); } },
					{ title: _('Worst'), desc: true, value: function(r) { return r.s.max_ms; }, render: function(r) { return ms(r.s.max_ms); } },
					{ title: _('Loss'), desc: true, value: function(r) { return r.loss; }, attrs: function(r) {
						return { 'class': 'td left', style: r.loss >= 1 ? 'color:#d9534f' : '' };
					}, render: function(r) { return pct(r.loss); } },
					{ title: _('Probes'), desc: true, value: function(r) { return r.s.sent; }, render: function(r) {
						return r.s.sent != null ? String(r.s.sent) : '-';
					} }
				]
			});
		this.colorOf = color;
		this.lastLat = lat;
		this.lastOut = out;
		this.lastStart = start;
		this.lastEnd = end;
		this.targetTable.setRows(rows);
		this.targetBox.replaceChildren(E([], [
			this.targetTable.node,
			E('p', { 'class': 'cbi-section-descr' }, [ _('Click a target to show only its curve (with its worst round trip).') + ' ',
				E('a', { href: L.url('admin/services/routelink/settings') }, _('Change the targets')) ])
		]));

		if (!this.outageTable)
			this.outageTable = tbl.create({
				id: 'latency-outages',
				sort: [ 0, true ],
				empty: _('No outages in this range.'),
				columns: [
					{ title: _('Start'), desc: true, value: function(o) { return o.start; }, render: function(o) { return rl.formatTime(o.start); } },
					{ title: _('End'), desc: true, value: function(o) { return o.ongoing ? Infinity : o.end; }, render: function(o) {
						return o.ongoing ? E('strong', { style: 'color:#d9534f' }, _('Ongoing')) : rl.formatTime(o.end);
					} },
					{ title: _('Duration'), desc: true, value: function(o) { return o.duration; }, render: function(o) { return rl.formatDuration(o.duration); } },
					{ title: _('Cause'), value: function(o) { return CAUSES[o.cause] || o.cause; }, render: function(o) { return [ CAUSES[o.cause] || o.cause ]; } }
				]
			});
		this.outageTable.setRows(out.outages, true);
		this.outageBox.replaceChildren(this.outageTable.node);
	},

	/* ---- speed test ---- */

	renderSpeed: function(st) {
		var self = this;
		if (!st)
			return;
		var running = this.state.run;
		var button = E('button', { 'class': 'btn cbi-button cbi-button-action', disabled: running ? '' : null,
			click: ui.createHandlerFn(this, 'startSpeedtest') }, _('Start speed test'));
		var progress = running ? E('div', { style: 'flex:1;min-width:200px' }, [
			E('div', {}, [ '%s · %d%%'.format(PHASES[running.phase] || running.phase, Math.round(running.progress * 100)) ]),
			rl.bar(running.progress * 100, 100)
		]) : E([]);
		this.speedBox.replaceChildren(E('div', { style: 'display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:8px' }, [
			button, progress,
			E('a', { href: L.url('admin/services/routelink/settings') }, _('Choose the server'))
		]));

		if (!this.speedTable)
			this.speedTable = tbl.create({
				id: 'latency-speedtests',
				sort: [ 0, true ],
				empty: _('No speed tests yet.'),
				columns: [
					{ title: _('Time'), desc: true, value: function(r) { return r.ts; }, render: function(r) { return rl.formatTime(r.ts); } },
					{ title: _('Server'), value: function(r) { return r.server || 'Cloudflare'; }, render: function(r) { return [ r.server || 'Cloudflare' ]; } },
					{ title: _('Latency'), value: function(r) { return r.latency_ms; }, render: function(r) { return ms(r.latency_ms); } },
					{ title: _('Jitter'), value: function(r) { return r.jitter_ms; }, render: function(r) { return ms(r.jitter_ms); } },
					{ title: _('Download'), desc: true, value: function(r) { return r.down_bps; }, render: function(r) { return bps(r.down_bps); } },
					{ title: _('Upload'), desc: true, value: function(r) { return r.up_bps; }, render: function(r) { return bps(r.up_bps); } },
					{ title: '', render: function(r) { return r.error ? E('span', { style: 'color:#d9534f' }, [ r.error ]) : ''; } }
				]
			});
		this.speedTable.setRows(st.results || []);
		this.speedHistory.replaceChildren(this.speedTable.node);

		/* a test started elsewhere (the app) is followed too */
		if (st.running && st.current != null && !running)
			this.follow(st.current);
	},

	startSpeedtest: function() {
		var self = this;
		return rl.speedtestStart().then(function(r) {
			self.follow(r.id);
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, [ _('The speed test could not start: %s').format(e.message) ]), 'error');
		});
	},

	follow: function(id) {
		var self = this;
		this.state.run = { id: id, phase: 'latency', progress: 0 };
		var step = function() {
			return rl.speedtestStatus(id).then(function(r) {
				if (r.running) {
					self.state.run = r;
					return L.resolveDefault(rl.speedtestStatus(), null).then(function(st) {
						self.renderSpeed(st);
						window.setTimeout(step, 1000);
					});
				}
				self.state.run = null;
				if (r.error)
					ui.addNotification(null, E('p', {}, [ _('The speed test failed: %s').format(r.error) ]), 'warning');
				return L.resolveDefault(rl.speedtestStatus(), null).then(function(st) { self.renderSpeed(st); });
			}).catch(function() {
				self.state.run = null;
			});
		};
		return L.resolveDefault(rl.speedtestStatus(), null).then(function(st) {
			self.renderSpeed(st);
			window.setTimeout(step, 1000);
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
