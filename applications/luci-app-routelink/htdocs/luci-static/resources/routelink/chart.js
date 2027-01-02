'use strict';
'require baseclass';

/*
 * Chart frame shared by the RouteLink views. A plot is an SVG stretched over its box
 * (preserveAspectRatio="none"), so it holds shapes only, with strokes that do not scale; every label is
 * HTML laid over or around it. Text therefore keeps its shape at any width and takes the theme's text
 * colour, which makes the charts read in light and dark LuCI themes alike.
 */

var SVGNS = 'http://www.w3.org/2000/svg';
var W = 1000; /* plot coordinate width; plot heights are in pixels */
var TIME_STEPS = [ 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400,
	172800, 604800 ];
var gradients = 0;

function svg(tag, attrs, title) {
	var el = document.createElementNS(SVGNS, tag);
	for (var k in attrs)
		if (attrs[k] != null)
			el.setAttribute(k, attrs[k]);
	if (title) {
		var t = document.createElementNS(SVGNS, 'title');
		t.textContent = title;
		el.appendChild(t);
	}
	return el;
}

/* A line or outline that stays `width` pixels wide however far the plot is stretched. */
function stroke(tag, attrs, width) {
	attrs['vector-effect'] = 'non-scaling-stroke';
	attrs['stroke-width'] = width || 1;
	if (!attrs.fill)
		attrs.fill = 'none';
	return svg(tag, attrs);
}

/* The smallest 1, 2, 2.5 or 5 × 10^n at or above v. */
function niceStep(v) {
	if (!(v > 0))
		return 1;
	var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10)), m = v / p;
	return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

/* A scale from 0 to a round top in at most `count` steps: { top, step, ticks: [ 0, step, ..., top ] }. */
function niceScale(max, count) {
	count = count || 4;
	max = max > 0 ? max : 1;
	var step = niceStep(max / count), n = Math.ceil(max / step - 1e-9), ticks = [];
	for (var i = 0; i <= n; i++)
		ticks.push(+(i * step).toPrecision(12));
	return { top: ticks[n], step: step, ticks: ticks };
}

function pad2(n) {
	return (n < 10 ? '0' : '') + n;
}

/* "11:58:30" below a minute, "11:58" below a day, "12/25" for days (and for midnight on hourly ticks). */
function timeLabel(t, step) {
	var d = new Date(t * 1000);
	if (step >= 86400 || (step >= 3600 && !d.getHours() && !d.getMinutes()))
		return (d.getMonth() + 1) + '/' + d.getDate();
	var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
	return step < 60 ? hm + ':' + pad2(d.getSeconds()) : hm;
}

/* Round local times from start to end, at most `count` of them: [ { t, label } ]. */
function timeTicks(start, end, count) {
	count = count || 6;
	var span = Math.max(1, end - start), step = TIME_STEPS[TIME_STEPS.length - 1];
	for (var i = 0; i < TIME_STEPS.length; i++)
		if (span / TIME_STEPS[i] <= count) {
			step = TIME_STEPS[i];
			break;
		}
	var mid = new Date(start * 1000);
	mid.setHours(0, 0, 0, 0);
	var base = Math.floor(mid.getTime() / 1000), out = [];
	for (var t = base + Math.ceil((start - base) / step) * step; t <= end; t += step)
		out.push({ t: t, label: timeLabel(t, step) });
	return out;
}

/* An empty plot `height` pixels high, x from 0 to W; draw into it and pass it to frame(). */
function plot(height) {
	return svg('svg', { viewBox: '0 0 ' + W + ' ' + height, preserveAspectRatio: 'none', width: '100%', height: height,
		role: 'img', 'aria-hidden': 'true', style: 'display:block;overflow:visible' });
}

/* Horizontal gridlines at fractions of the height (0 = bottom, drawn darker as the baseline). */
function gridLines(root, height, fractions) {
	fractions.forEach(function(f) {
		var y = (1 - f) * height;
		root.appendChild(stroke('line', { x1: 0, x2: W, y1: y, y2: y, stroke: 'currentColor',
			'stroke-opacity': f ? '0.12' : '0.35' }));
	});
}

/* Vertical gridlines at fractions of the width. */
function vLines(root, height, fractions) {
	fractions.forEach(function(f) {
		root.appendChild(stroke('line', { x1: f * W, x2: f * W, y1: 0, y2: height, stroke: 'currentColor',
			'stroke-opacity': '0.08' }));
	});
}

/* A vertical gradient of `color` from `top` to `bottom` opacity; returns the fill reference. */
function gradient(root, color, top, bottom) {
	var id = 'rl-grad-' + (++gradients);
	var defs = svg('defs', {}), g = svg('linearGradient', { id: id, x1: 0, x2: 0, y1: 0, y2: 1 });
	g.appendChild(svg('stop', { offset: '0', 'stop-color': color, 'stop-opacity': top }));
	g.appendChild(svg('stop', { offset: '1', 'stop-color': color, 'stop-opacity': bottom }));
	defs.appendChild(g);
	root.appendChild(defs);
	return 'url(#' + id + ')';
}

/* Time labels under a plot; ticks: [ { f: 0..1, label } ]. The outer ones stay inside the box. */
function xAxis(ticks) {
	return E('div', { 'class': 'rl-chart-x', style: 'position:relative;height:1.4em;margin-top:3px' }, ticks.map(function(k) {
		var shift = k.f < 0.03 ? '0' : k.f > 0.97 ? '-100%' : '-50%';
		return E('span', { style: 'position:absolute;top:0;white-space:nowrap;opacity:.75;left:' + (k.f * 100) + '%;' +
			'transform:translateX(' + shift + ')' }, [ k.label ]);
	}));
}

/* Colour key; items: [ { color, label, value?, line? } ] (line: a stroke instead of a square). */
function legend(items) {
	return E('div', { 'class': 'rl-chart-legend', style: 'display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:6px' },
		items.map(function(i) {
			return E('span', { style: 'display:inline-flex;align-items:center;gap:6px;white-space:nowrap' }, [
				E('span', { style: 'flex:none;display:inline-block;width:12px;height:' + (i.line ? '3px' : '12px') +
					';border-radius:' + (i.line ? '2px' : '3px') + ';background:' + i.color }),
				E('span', {}, [ i.label ]),
				i.value != null ? E('strong', {}, [ i.value ]) : E([])
			]);
		}));
}

/*
 * A chart: panes stacked over one time axis, the y labels in a margin on the left.
 * opts: { panes: [ { height, plot, y: [ { f: 0..1 from the bottom, label } ] } ], x: [ { f, label } ], legend }
 */
function frame(opts) {
	var grid = E('div', { 'class': 'rl-chart', style: 'display:grid;grid-template-columns:auto minmax(0,1fr);' +
		'column-gap:8px;row-gap:8px;padding-top:.7em;font-size:11px;line-height:1.2' });
	opts.panes.forEach(function(p) {
		var labels = p.y || [];
		grid.appendChild(E('div', { style: 'position:relative;height:' + p.height + 'px;text-align:right;white-space:nowrap' }, [
			/* invisible copies give the margin the width of the longest label */
			E('div', { 'aria-hidden': 'true', style: 'visibility:hidden;height:0;overflow:hidden' },
				labels.map(function(l) { return E('div', {}, [ l.label ]); }))
		].concat(labels.map(function(l) {
			return E('span', { style: 'position:absolute;right:0;top:' + ((1 - l.f) * 100) + '%;transform:translateY(-50%);' +
				'opacity:.75' }, [ l.label ]);
		}))));
		grid.appendChild(E('div', { style: 'position:relative;min-width:0;height:' + p.height + 'px' }, [ p.plot ]));
	});
	if (opts.x) {
		grid.appendChild(E('div'));
		grid.appendChild(xAxis(opts.x));
	}
	return E('div', { 'class': 'rl-chart-box' }, [ grid, opts.legend ? legend(opts.legend) : E([]) ]);
}

/* Paths of a series: one per run of non-null points. pts: [ [x, y] or null ]. */
function runs(pts) {
	var out = [], cur = [];
	pts.forEach(function(p) {
		if (p)
			cur.push(p);
		else if (cur.length) {
			out.push(cur);
			cur = [];
		}
	});
	if (cur.length)
		out.push(cur);
	return out;
}

function linePath(run) {
	return run.map(function(p, i) { return (i ? 'L' : 'M') + p[0] + ',' + p[1]; }).join('');
}

/* The line of a run, closed down to `base` for an area. */
function areaPath(run, base) {
	return linePath(run) + 'L' + run[run.length - 1][0] + ',' + base + 'L' + run[0][0] + ',' + base + 'Z';
}

return baseclass.extend({
	W: W,
	svg: svg,
	stroke: stroke,
	niceStep: niceStep,
	niceScale: niceScale,
	timeLabel: timeLabel,
	timeTicks: timeTicks,
	plot: plot,
	gridLines: gridLines,
	vLines: vLines,
	gradient: gradient,
	xAxis: xAxis,
	legend: legend,
	frame: frame,
	runs: runs,
	linePath: linePath,
	areaPath: areaPath
});
