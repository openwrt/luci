'use strict';
'require baseclass';
'require rpc';
'require ui';
'require routelink.chart as charts';
'require routelink.table as tbl';

/* ubus object "routelink" (API 1) and helpers shared by the RouteLink views. */

var callInfo = rpc.declare({ object: 'routelink', method: 'info' });
var callDevices = rpc.declare({ object: 'routelink', method: 'devices', expect: { devices: [] } });
var callLive = rpc.declare({ object: 'routelink', method: 'live' });
var callHistory = rpc.declare({
	object: 'routelink', method: 'history',
	params: [ 'mac', 'start', 'end', 'class', 'hours', 'max_points' ]
});
var callSummary = rpc.declare({
	object: 'routelink', method: 'summary',
	params: [ 'start', 'end', 'class', 'hours', 'sort', 'limit', 'offset' ]
});
var callEvents = rpc.declare({
	object: 'routelink', method: 'events',
	params: [ 'start', 'end', 'types', 'mac', 'limit', 'offset' ]
});
var callStations = rpc.declare({ object: 'routelink', method: 'stations', params: [ 'live' ] });
var callSignal = rpc.declare({ object: 'routelink', method: 'signal', params: [ 'mac', 'start', 'end', 'max_points' ] });
var callSurvey = rpc.declare({ object: 'routelink', method: 'survey' });
var callLatency = rpc.declare({ object: 'routelink', method: 'latency', params: [ 'start', 'end', 'target', 'max_points' ] });
var callOutages = rpc.declare({ object: 'routelink', method: 'outages', params: [ 'start', 'end' ] });
var callSpeedtestStart = rpc.declare({ object: 'routelink', method: 'speedtest_start', params: [ 'server' ] });
var callSpeedtestStatus = rpc.declare({ object: 'routelink', method: 'speedtest_status', params: [ 'id' ] });
var callQuotas = rpc.declare({ object: 'routelink', method: 'quotas', expect: { quotas: [] } });
var callQuotaAllow = rpc.declare({ object: 'routelink', method: 'quota_allow', params: [ 'section', 'until' ] });
var callDestinations = rpc.declare({
	object: 'routelink', method: 'destinations',
	params: [ 'mac', 'start', 'end', 'limit' ]
});
var callDns = rpc.declare({ object: 'routelink', method: 'dns', params: [ 'mac', 'start', 'end', 'q', 'limit', 'offset' ] });
var callNotifyTest = rpc.declare({ object: 'routelink', method: 'notify_test', params: [ 'section' ] });
var callNotifyStatus = rpc.declare({ object: 'routelink', method: 'notify_status' });
var callMqttStatus = rpc.declare({ object: 'routelink', method: 'mqtt_status' });
var callReset = rpc.declare({ object: 'routelink', method: 'reset', params: [ 'scope' ] });
var callCommit = rpc.declare({ object: 'routelink', method: 'commit' });
var callInit = rpc.declare({ object: 'rc', method: 'init', params: [ 'name', 'action' ] });

function startOfDay(d) {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function secs(d) {
	return Math.floor(d.getTime() / 1000);
}

/* Same presets as the app, in the browser's time zone. */
var PRESETS = [
	[ 'lastHour', _('Last hour') ],
	[ 'today', _('Today') ],
	[ 'yesterday', _('Yesterday') ],
	[ 'last7d', _('Last 7 days') ],
	[ 'thisMonth', _('This month') ],
	[ 'lastMonth', _('Last month') ],
	[ 'last30d', _('Last 30 days') ]
];

function resolvePreset(id, now) {
	var t = secs(now), today = startOfDay(now);
	switch (id) {
	case 'lastHour':
		return [ t - 3600, t ];
	case 'yesterday':
		return [ secs(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)), secs(today) ];
	case 'last7d':
		return [ t - 7 * 86400, t ];
	case 'thisMonth':
		return [ secs(new Date(now.getFullYear(), now.getMonth(), 1)), t ];
	case 'lastMonth':
		return [ secs(new Date(now.getFullYear(), now.getMonth() - 1, 1)), secs(new Date(now.getFullYear(), now.getMonth(), 1)) ];
	case 'last30d':
		return [ t - 30 * 86400, t ];
	default:
		return [ secs(today), t ];
	}
}

/* 24-bit mask of local hours from..to (exclusive); from > to wraps past midnight. */
function hoursMask(from, to) {
	var mask = 0;
	for (var h = from; h !== to; h = (h + 1) % 24)
		mask |= 1 << h;
	return mask >>> 0;
}

function formatBytes(n) {
	if (n == null)
		return '-';
	var units = [ 'B', 'KB', 'MB', 'GB', 'TB' ], i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return (i ? n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) : n) + ' ' + units[i];
}

function formatRate(bytesPerSec) {
	var bits = (bytesPerSec || 0) * 8, units = [ 'bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s' ], i = 0;
	while (bits >= 1000 && i < units.length - 1) {
		bits /= 1000;
		i++;
	}
	return bits.toFixed(i ? 1 : 0) + ' ' + units[i];
}

function formatTime(ts, withDate) {
	var d = new Date(ts * 1000), pad = function(n) { return (n < 10 ? '0' : '') + n; };
	var time = pad(d.getHours()) + ':' + pad(d.getMinutes());
	return withDate === false ? time : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
}

function deviceLabel(d) {
	if (!d)
		return '-';
	if (d.mac === 'unknown')
		return _('Unidentified devices');
	if (d.mac === 'router')
		return _('Router itself');
	return d.name || d.hostname || d.mac;
}

/* A rate on an axis: round values without a needless ".0" ("2 Mbit/s", "250 kbit/s"). */
function formatRateTick(bytesPerSec) {
	var bits = (bytesPerSec || 0) * 8, units = [ 'bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s' ], i = 0;
	if (!bits)
		return '0';
	while (bits >= 1000 && i < units.length - 1) {
		bits /= 1000;
		i++;
	}
	return +bits.toFixed(bits < 10 ? 2 : 1) + ' ' + units[i];
}

var RX_COLOR = '#3d8bfd', TX_COLOR = '#f59e0b';

/* The x position (0..1) of time t in [t0, t1]. */
function frac(t, t0, t1) {
	return Math.max(0, Math.min(1, (t - t0) / Math.max(1, t1 - t0)));
}

/*
 * Download/upload chart. points: [ [ts, rx, tx] ] with null for missing data (drawn as a gap). Values are
 * bytes per point; the y axis shows the average rate over the step. opts: { domain: [ t0, t1 ] (default: the
 * points), values: [ rx text, tx text ] shown in the legend }.
 */
function chart(points, step, height, opts) {
	opts = opts || {};
	step = step || 1;
	var h = height || 160, W = charts.W;
	var t0 = opts.domain ? opts.domain[0] : points.length ? points[0][0] : 0;
	var t1 = opts.domain ? opts.domain[1] : points.length > 1 ? points[points.length - 1][0] : t0 + step;
	var max = 0;
	points.forEach(function(p) {
		if (p[1] != null)
			max = Math.max(max, p[1], p[2] || 0);
	});
	var scale = charts.niceScale(max / step * 8, 4); /* round values in bit/s */
	var x = function(t) { return frac(t, t0, t1) * W; };
	var y = function(v) { return h - Math.min(v / step * 8, scale.top) / scale.top * h; };
	var ticks = charts.timeTicks(t0, t1, 6).map(function(k) { return { f: frac(k.t, t0, t1), label: k.label }; });

	var root = charts.plot(h);
	charts.vLines(root, h, ticks.map(function(k) { return k.f; }));
	charts.gridLines(root, h, scale.ticks.map(function(v) { return v / scale.top; }));
	points.forEach(function(p) {
		if (p[1] == null)
			root.appendChild(charts.svg('rect', { x: x(p[0] - step / 2), y: 0, width: Math.max(1, step / Math.max(1, t1 - t0) * W),
				height: h, fill: 'currentColor', 'fill-opacity': '0.06' }));
	});
	var series = [ [ 1, RX_COLOR ], [ 2, TX_COLOR ] ].map(function(s) {
		return { color: s[1], runs: charts.runs(points.map(function(p) {
			return p[1] == null ? null : [ x(p[0]), y(p[s[0]] || 0) ];
		})) };
	});
	/* both areas under both lines, so neither line hides behind the other's fill */
	series.forEach(function(s) {
		var fill = charts.gradient(root, s.color, '0.30', '0.02');
		s.runs.forEach(function(r) {
			if (r.length > 1)
				root.appendChild(charts.svg('path', { d: charts.areaPath(r, h), fill: fill }));
		});
	});
	series.forEach(function(s) {
		s.runs.forEach(function(r) {
			if (r.length > 1)
				root.appendChild(charts.stroke('path', { d: charts.linePath(r), stroke: s.color,
					'stroke-linejoin': 'round' }, 2));
		});
	});

	var values = opts.values || [];
	return charts.frame({
		panes: [ { height: h, plot: root, y: scale.ticks.map(function(v) {
			return { f: v / scale.top, label: formatRateTick(v / 8) };
		}) } ],
		x: ticks,
		legend: [
			{ color: RX_COLOR, label: '↓ ' + _('Download'), value: values[0] },
			{ color: TX_COLOR, label: '↑ ' + _('Upload'), value: values[1] }
		]
	});
}

/* ---- wireless ---- */

/* Signal grades: >= -60 dBm excellent, >= -70 good, >= -80 fair, else poor;
 * a signal-to-noise ratio under 20 dB costs a grade. */
var GRADES = [
	[ _('Excellent'), '#2e9e44' ],
	[ _('Good'), '#7cb342' ],
	[ _('Fair'), '#f39c12' ],
	[ _('Poor'), '#d9534f' ]
];

function signalGrade(signal, noise) {
	var g = signal >= -60 ? 0 : signal >= -70 ? 1 : signal >= -80 ? 2 : 3;
	if (noise != null && noise < 0 && signal - noise < 20 && g < 3)
		g++;
	return g;
}

function gradeBadge(signal, noise) {
	if (signal == null)
		return E('span', {}, '-');
	var g = GRADES[signalGrade(signal, noise)];
	return E('span', { style: 'white-space:nowrap' }, [
		E('span', { style: 'display:inline-block;width:10px;height:10px;border-radius:5px;margin-right:6px;background:' + g[1] }),
		'%d dBm '.format(signal),
		E('span', { style: 'color:' + g[1] }, g[0])
	]);
}

function bandOf(freq) {
	return freq >= 5925 ? '6 GHz' : freq >= 4900 ? '5 GHz' : freq >= 2400 ? '2.4 GHz' : '-';
}

/* Negotiated rates come in kbit/s. */
function formatKbit(kbit) {
	if (kbit == null)
		return '-';
	return kbit >= 1000 ? (kbit / 1000).toFixed(kbit >= 100000 ? 0 : 1) + ' Mbit/s' : kbit + ' kbit/s';
}

function formatDuration(sec) {
	if (sec == null)
		return '-';
	var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	return d ? '%dd %dh'.format(d, h) : h ? '%dh %dm'.format(h, m) : m ? '%dm'.format(m) : '%ds'.format(sec);
}

/*
 * Signal history line chart. points: [ [ts, avg, min, ...] ] from the signal method, null for no data
 * (drawn as a gap). Dashed lines at -60/-70/-80 dBm in the grade colours mark the grades.
 */
function signalChart(points, height) {
	var h = height || 160, top = -10, bottom = -100, W = charts.W;
	var t0 = points.length ? points[0][0] : 0, t1 = points.length > 1 ? points[points.length - 1][0] : t0 + 60;
	var f = function(v) { return (Math.max(bottom, Math.min(top, v)) - bottom) / (top - bottom); };
	var x = function(t) { return frac(t, t0, t1) * W; };
	var y = function(v) { return (1 - f(v)) * h; };
	var ticks = charts.timeTicks(t0, t1, 6).map(function(k) { return { f: frac(k.t, t0, t1), label: k.label }; });
	var root = charts.plot(h);
	charts.vLines(root, h, ticks.map(function(k) { return k.f; }));
	charts.gridLines(root, h, [ 0, f(-20), f(-40) ]);
	[ [ -60, 0 ], [ -70, 1 ], [ -80, 2 ] ].forEach(function(l) {
		root.appendChild(charts.stroke('line', { x1: 0, x2: W, y1: y(l[0]), y2: y(l[0]), stroke: GRADES[l[1]][1],
			'stroke-opacity': '0.7', 'stroke-dasharray': '4 4' }));
	});
	var step = points.length > 1 ? (t1 - t0) / (points.length - 1) : 60;
	points.forEach(function(p) {
		if (p[1] == null)
			root.appendChild(charts.svg('rect', { x: x(p[0] - step / 2), y: 0, width: Math.max(1, step / Math.max(1, t1 - t0) * W),
				height: h, fill: 'currentColor', 'fill-opacity': '0.06' }));
	});
	[ [ 2, '1', '0.45' ], [ 1, '2', '1' ] ].forEach(function(series) {
		charts.runs(points.map(function(p) { return p[series[0]] == null ? null : [ x(p[0]), y(p[series[0]]) ]; }))
			.forEach(function(r) {
				root.appendChild(charts.stroke('path', { d: r.length > 1 ? charts.linePath(r) : 'M' + (r[0][0] - 2) + ',' + r[0][1] + 'h4',
					stroke: '#3d8bfd', 'stroke-opacity': series[2], 'stroke-linejoin': 'round' }, +series[1]));
			});
	});
	return charts.frame({
		panes: [ { height: h, plot: root, y: [ -20, -40, -60, -70, -80, -100 ].map(function(v) {
			return { f: f(v), label: v + ' dBm' };
		}) } ],
		x: ticks
	});
}

/* Rate sparkline from an array of numbers. */
function sparkline(values, color) {
	var width = 120, h = 24, max = Math.max.apply(null, values.concat([ 1 ]));
	var root = charts.svg('svg', { viewBox: '0 0 ' + width + ' ' + h, width: width, height: h });
	var d = values.map(function(v, i) {
		return (i ? 'L' : 'M') + (i * width / Math.max(values.length - 1, 1)) + ',' + (h - v / max * (h - 2));
	}).join('');
	root.appendChild(charts.svg('path', { d: d, fill: 'none', stroke: color || '#2f7ef6', 'stroke-width': '1.5' }));
	return root;
}

/* Horizontal share bar. */
function bar(value, total, color) {
	var pct = total > 0 ? Math.max(1, Math.round(value / total * 100)) : 0;
	return E('div', { style: 'background:#8882;border-radius:3px;height:6px;min-width:80px' }, [
		E('div', { style: 'width:' + pct + '%;height:6px;border-radius:3px;background:' + (color || '#2f7ef6') })
	]);
}

/* ---- limits, DNS log, destinations ---- */

/* Limit rates are configured in kbit/s. */
function formatKbps(kbps) {
	kbps = +kbps || 0;
	if (!kbps)
		return _('unlimited');
	return kbps >= 1000 ? (kbps / 1000).toFixed(kbps % 1000 ? 1 : 0) + ' Mbit/s' : kbps + ' kbit/s';
}

/* Known devices as choices of a MAC field (it still takes any address). */
function deviceChoices(o, devices) {
	(devices || []).forEach(function(d) {
		var label = deviceLabel(d);
		if (d.mac && d.mac.indexOf(':') > 0)
			o.value(d.mac, label === d.mac ? d.mac : '%s (%s)'.format(label, d.mac));
	});
}

/* A device's name for sorting: its label, unnamed devices (a bare MAC) after the named ones. */
function deviceSortKey(d) {
	var label = deviceLabel(d);
	return d && label === d.mac ? '\uffff' + label : label;
}

/*
 * Busiest destinations: host or address, traffic, connections; opts: { badgeOf(host) puts an app badge first,
 * id, paged }. Returns the table (routelink/table) with setRows().
 */
function destinationTable(list, opts) {
	opts = opts || {};
	var total = 0, sum = function(l) {
		total = 0;
		l.forEach(function(d) { total += d.rx + d.tx; });
	};
	sum(list);
	var t = tbl.create({
		id: opts.id || 'destinations',
		paged: opts.paged,
		rows: list,
		sort: [ 3, true ],
		empty: _('No destinations in this range.'),
		columns: [
			{ title: _('Destination'), value: function(d) { return d.host || tbl.ipKey(d.ip); }, render: function(d) {
				return E('div', { style: 'display:flex;align-items:center' }, [
					opts.badgeOf ? opts.badgeOf(d.host) : E([]),
					E('div', { style: 'min-width:0;word-break:break-all' }, d.host ? [ E('strong', {}, [ d.host ]), E('br'), E('small', {}, [ d.ip ]) ] : [ d.ip ])
				]);
			} },
			{ title: _('Download'), desc: true, value: function(d) { return d.rx; }, render: function(d) { return formatBytes(d.rx); } },
			{ title: _('Upload'), desc: true, value: function(d) { return d.tx; }, render: function(d) { return formatBytes(d.tx); } },
			{ title: _('Total'), desc: true, value: function(d) { return d.rx + d.tx; }, render: function(d) { return formatBytes(d.rx + d.tx); } },
			{ title: _('Connections'), desc: true, value: function(d) { return d.conns; }, render: function(d) { return String(d.conns); } },
			{ title: _('Share'), attrs: { 'class': 'td left', width: '18%' }, render: function(d) { return bar(d.rx + d.tx, total); } }
		]
	});
	var setRows = t.setRows;
	t.setRows = function(l) {
		sum(l || []);
		return setRows(l);
	};
	return t;
}

/*
 * Columns of DNS records; byMac labels the devices (omit to leave the device column out), badgeOf(name) puts
 * an app badge before the name. timeOnly: only the time sorts (records that come a page at a time).
 */
function dnsColumns(byMac, badgeOf, timeOnly) {
	var sortable = function(fn) { return timeOnly ? null : fn; };
	return [
		{ title: _('Time'), desc: true, value: function(r) { return r.ts; }, attrs: { 'class': 'td left', style: 'white-space:nowrap' },
			render: function(r) { return formatTime(r.ts); } },
		byMac ? { title: _('Device'), value: sortable(function(r) { return deviceSortKey(byMac[r.mac] || { mac: r.mac }); }),
			render: function(r) { return [ deviceLabel(byMac[r.mac] || { mac: r.mac }) ]; } } : null,
		{ title: _('Name'), value: sortable(function(r) { return r.name; }), attrs: { 'class': 'td left', style: 'word-break:break-all' },
			render: function(r) { return badgeOf ? [ badgeOf(r.name), r.name ] : [ r.name ]; } },
		{ title: _('Type'), value: sortable(function(r) { return r.type; }), render: function(r) { return [ r.type ]; } },
		{ title: _('Answer'), attrs: { 'class': 'td left', style: 'word-break:break-all' }, render: function(r) {
			return [ r.rcode !== 'NOERROR' ? r.rcode : r.answers.length ? r.answers.join(', ') : _('no address') ];
		} }
	].filter(function(c) { return c; });
}

/* DNS records, newest first, all on one page (the device popup). */
function dnsTable(records, byMac, badgeOf) {
	return tbl.create({ id: 'dns-popup', paged: false, rows: records, sort: [ 0, true ], columns: dnsColumns(byMac, badgeOf),
		empty: _('No lookups in this range.') }).node;
}

function csv(rows) {
	var bom = String.fromCharCode(0xfeff); /* Excel only reads UTF-8 with a BOM */
	return bom + rows.map(function(r) {
		return r.map(function(c) {
			c = c == null ? '' : String(c);
			/* jsmin in the LuCI build reads a regular expression right after return as a division */
			var quote = /[",\r\n]/.test(c);
			return quote ? '"' + c.replace(/"/g, '""') + '"' : c;
		}).join(',');
	}).join('\r\n') + '\r\n';
}

function download(name, text) {
	var a = E('a', { href: URL.createObjectURL(new Blob([ text ], { type: 'text/csv' })), download: name });
	document.body.appendChild(a);
	a.click();
	a.remove();
}

return baseclass.extend({
	/* raised when views need something new from this module; see routelink/cache.js */
	apiVersion: 2,

	info: callInfo,
	devices: callDevices,
	live: callLive,
	history: callHistory,
	summary: callSummary,
	events: callEvents,
	stations: callStations,
	signal: callSignal,
	survey: callSurvey,
	latency: callLatency,
	outages: callOutages,
	speedtestStart: callSpeedtestStart,
	speedtestStatus: callSpeedtestStatus,
	quotas: callQuotas,
	quotaAllow: callQuotaAllow,
	destinations: callDestinations,
	dns: callDns,
	notifyTest: callNotifyTest,
	notifyStatus: callNotifyStatus,
	mqttStatus: callMqttStatus,
	reset: callReset,
	commit: callCommit,
	initAction: callInit,

	PRESETS: PRESETS,
	resolvePreset: resolvePreset,
	hoursMask: hoursMask,
	formatBytes: formatBytes,
	formatRate: formatRate,
	formatTime: formatTime,
	deviceLabel: deviceLabel,
	deviceSortKey: deviceSortKey,
	formatRateTick: formatRateTick,
	RX_COLOR: RX_COLOR,
	TX_COLOR: TX_COLOR,
	chart: chart,
	sparkline: sparkline,
	bar: bar,
	csv: csv,
	download: download,
	GRADES: GRADES,
	signalGrade: signalGrade,
	gradeBadge: gradeBadge,
	bandOf: bandOf,
	formatKbit: formatKbit,
	formatDuration: formatDuration,
	signalChart: signalChart,
	formatKbps: formatKbps,
	deviceChoices: deviceChoices,
	destinationTable: destinationTable,
	dnsColumns: dnsColumns,
	dnsTable: dnsTable,

	/* nlbwmon zeroes conntrack counters: offer to stop it. */
	stopNlbwmon: function() {
		return callInit('nlbwmon', 'stop')
			.then(function() { return callInit('nlbwmon', 'disable'); })
			.then(function() { location.reload(); })
			.catch(function(e) { ui.addNotification(null, E('p', {}, [ e.message ]), 'error'); });
	},

	/* Warnings shared by the overview and traffic pages. */
	warnings: function(info, onStopNlbwmon) {
		var list = [];
		if (!info.conntrack_accounting)
			list.push(E('p', {}, _('Connection accounting (nf_conntrack_acct) is off: device traffic reads 0.')));
		if (info.offload_warning)
			list.push(E('p', {}, _('Hardware offloading is on: offloaded traffic may not be counted.')));
		if (!info.time_synced)
			list.push(E('p', {}, _('The router clock is not synchronised yet; data is kept in memory until it is.')));
		if (info.nlbwmon_running)
			list.push(E('p', {}, [
				_('nlbwmon is running and resets the connection counters this plugin reads.') + ' ',
				E('button', { 'class': 'btn cbi-button cbi-button-negative', click: onStopNlbwmon }, _('Stop and disable nlbwmon'))
			]));
		return list.length ? E('div', { 'class': 'alert-message warning' }, list) : E([]);
	}
});
