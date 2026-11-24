'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require rpc';
'require uci';
'require ui';

const pollInterval = 2;
const chartHeight = 300;
/* Ten minutes of samples at the poll interval, with a grid line each minute. */
const windowMinutes = 10;
const samplesPerMinute = 60 / pollInterval;
const historyPoints = windowMinutes * samplesPerMinute;
const SVG_NS = 'http://www.w3.org/2000/svg';
/* The two series of a chart: solid blue, dashed green; readable on light and dark themes. */
const seriesColours = [ '#3b82f6', '#22a35a' ];
/*
 * The page's own styles. Nothing borrows a theme's markup (themes restyle
 * Realtime Graphs' frame each in their own way): text, grid and reference
 * lines take the theme's text colour (currentColor), so any theme, light or
 * dark, fits without rules of its own.
 */
const pageStyle = `
.cake-adapt-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6em; padding: 0.4em 0 0.75em }
.cake-adapt-summary > strong { font-size: 120% }
.cake-adapt-actions { display: flex; gap: 0.4em; margin-left: auto }
.cake-adapt-actions > .btn { margin: 0 }
.cake-adapt-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; margin: 1.25em 0 0.4em }
.cake-adapt-header > strong { font-size: 110% }
.cake-adapt-legend { margin-left: 1.5em; white-space: nowrap }
.cake-adapt-chart { border: 1px solid rgba(128, 128, 128, 0.4); margin-bottom: 0.5em }
.cake-adapt-chart svg { display: block; width: 100%; height: ${chartHeight}px }
.cake-adapt-chart text { fill: currentColor; font-size: 9pt }
.cake-adapt-chart .grid { stroke: currentColor; stroke-opacity: 0.15 }
.cake-adapt-chart .mark { stroke: currentColor; stroke-opacity: 0.6; stroke-dasharray: 6 4 }
.cake-adapt-chart .series { fill: none; stroke-width: 2 }
.cake-adapt-chart .series-0 { stroke: ${seriesColours[0]} }
.cake-adapt-chart .series-1 { stroke: ${seriesColours[1]}; stroke-dasharray: 6 4 }
`;
const DAEMON = '/usr/sbin/cake-adapt';
/* What the installed build supports, one word a line (mqtt, tls). */
const FEATURES_FILE = '/usr/share/cake-adapt/features';
const unavailable = '–';
const isReadonlyView = !L.hasViewPermission();
/*
 * Text goes into the page only inside an array: LuCI's E() and dom.content()
 * insert a plain string as HTML, but each string in an array as a text node.
 * Saved values, the daemon's answers and command output are never markup.
 */

/* One instance's live status; each instance's call is declared once, at its first poll. */
const statusCalls = {};
const callStatus = (section) => (statusCalls[section] ??= rpc.declare({
	object: `cake-adapt.${section}`,
	method: 'status',
	expect: { '': {} }
}))();

/* procd's own record of the service: each instance with running and pid. */
const callProcessList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

/* The router's clock, so the uptime does not depend on the browser's. */
const callUnixtime = rpc.declare({
	object: 'luci',
	method: 'getUnixtime',
	expect: { result: 0 }
});

/* What the init script's config_get_bool takes as true. */
const enabledValues = [ '1', 'yes', 'on', 'true', 'enabled' ];

/* Runs one instance's action: the init script takes a section after start, stop and restart. */
const initScript = '/etc/init.d/cake-adapt';

/*
 * The state as a theme label (a pill) next to the instance's name: success is
 * green, warning amber, important the theme's accent, the plain label grey.
 */
const stateClasses = {
	running: 'label success',
	unanswered: 'label warning',
	stopped: 'label important',
	disabled: 'label',
	unknown: 'label'
};

return view.extend({
	load() {
		return Promise.all([
			uci.load('cake-adapt'),
			L.resolveDefault(callProcessList('cake-adapt'), null),
			/* What the daemon uses for an option left empty, for the reference lines. */
			L.resolveDefault(fs.exec_direct(DAEMON, [ '-D' ]), ''),
			/* The build, once by the title: "cake-adapt 1.0.8-r1" and its features. */
			L.resolveDefault(fs.exec_direct(DAEMON, [ '-v' ]), ''),
			L.resolveDefault(fs.read(FEATURES_FILE), ''),
			L.resolveDefault(callUnixtime(), 0).then((routerNow) => this.clockOffset(routerNow, Date.now() / 1000))
		]);
	},

	/*
	 * Seconds to add to the browser's clock to read the router's: the daemon's
	 * start time is the router's. Without the router's time (0), the browser's.
	 */
	clockOffset(routerNow, browserNow) {
		return Number.isFinite(routerNow) && routerNow > 0 ? routerNow - browserNow : 0;
	},

	/* The installed build: cake-adapt -v's line, then MQTT and SSL when the build has them. */
	buildText(version, features) {
		const words = String(features ?? '').split(/\s+/);

		return [
			String(version ?? '').split('\n')[0].trim(),
			words.includes('mqtt') ? _('MQTT') : null,
			words.includes('tls') ? _('SSL') : null
		].filter((part) => part).join(' · ');
	},

	/* The page description, ending with the installed build when known. */
	description(build) {
		const text = _('Live state of each instance, its CAKE qdiscs and its reflectors.');

		return build ? _('%s Installed: %s.').format(text, build) : text;
	},

	/* cake-adapt -D: one "name=value" line per option. */
	parseDefaults(text) {
		const parsed = {};

		for (const line of String(text ?? '').split('\n')) {
			const index = line.indexOf('=');

			if (index > 0)
				parsed[line.slice(0, index)] = line.slice(index + 1);
		}
		return parsed;
	},

	/*
	 * A direction's min, base and max shaper rates in bit/s, as dashed lines.
	 * setting(name) is the saved value or the daemon's default. The scale
	 * always reaches min and base (fit); max only shows once it does.
	 */
	rateMarks(setting, dir) {
		const labels = { min: _('min'), base: _('base'), max: _('max') };

		return [ 'min', 'base', 'max' ].map((level) => ({
			label: labels[level],
			value: Number(setting(`${level}_${dir}_shaper_rate_kbps`)) * 1000,
			fit: level != 'max'
		})).filter((mark) => Number.isFinite(mark.value) && mark.value > 0);
	},

	/* The bufferbloat thresholds in microseconds: one line when both directions share it. */
	delayMarks(setting) {
		const dl = Number(setting('dl_owd_delta_delay_thr_ms')) * 1000;
		const ul = Number(setting('ul_owd_delta_delay_thr_ms')) * 1000;
		const marks = (dl == ul) ? [ { label: _('threshold'), value: dl, fit: true } ] : [
			{ label: _('download threshold'), value: dl, fit: true },
			{ label: _('upload threshold'), value: ul, fit: true }
		];

		return marks.filter((mark) => Number.isFinite(mark.value) && mark.value > 0);
	},

	rate(bps) {
		return '%1000.2mbit/s'.format(bps || 0);
	},

	/* Rounded first, so a few negative microseconds read 0.0, not -0.0. */
	delay(us) {
		return '%.1f ms'.format(Math.round((us || 0) / 100) / 10 || 0);
	},

	/* One table cell: a dash unless the direction is available and has the value (a number or a flag). */
	cell(direction, key, format) {
		const value = direction && direction.available ? direction[key] : undefined;

		return (typeof value == 'boolean' || Number.isFinite(value)) ? format(value) : unavailable;
	},

	/* A series value to draw: unavailable directions and negative delays are zero. */
	sample(direction, key) {
		const value = direction && direction.available ? direction[key] : 0;
		return Number.isFinite(value) ? Math.max(0, value) : 0;
	},

	/* Append a sample, keeping the newest `wanted` ones. */
	push(series, value, wanted) {
		series.push(value);
		while (series.length > wanted)
			series.shift();
	},

	/*
	 * The chart's top: the peak with a tenth of headroom, rounded up to 1, 2,
	 * 4, 8 or 10 times a power of ten, so the quarter lines are round numbers
	 * (30 Mbit/s -> 40, lines at 10, 20, 30) and nothing sits on the top edge.
	 */
	scale(peak) {
		const padded = Math.max(1, peak) * 1.1;
		const decade = Math.pow(10, Math.floor(Math.log10(padded)));

		return [ 1, 2, 4, 8, 10 ].map((factor) => factor * decade).find((top) => top >= padded);
	},

	/*
	 * A line, newest sample at the right edge and older ones to its left, so a
	 * short history starts part-way across.
	 */
	points(values, scale, width, height, step) {
		const last = values.length - 1;

		return values.map((value, j) =>
			`${width - (last - j) * step},${height - Math.floor(value * height / scale)}`).join(' ');
	},

	/* An SVG element with these attributes and, for text, its content. */
	svgElement(tag, attrs, text) {
		const el = document.createElementNS(SVG_NS, tag);

		for (const [ name, value ] of Object.entries(attrs))
			el.setAttribute(name, value);
		if (text != null)
			el.appendChild(document.createTextNode(text));
		return el;
	},

	/* One chart: the grid and marks below, the two series on top; styled by pageStyle. */
	newChart() {
		const svg = this.svgElement('svg', {});
		const grid = this.svgElement('g', {});
		const series = [ 0, 1 ].map((i) => this.svgElement('polyline', { 'class': `series series-${i}`, points: '' }));

		svg.appendChild(grid);
		series.forEach((line) => svg.appendChild(line));
		return { node: E('div', { 'class': 'cake-adapt-chart' }, svg), svg, grid, series };
	},

	/*
	 * Draw the history: the two series as lines, newest at the right edge;
	 * behind them quarter lines labelled with their value, a line each minute
	 * labelled with its age, and the marks as dashed lines labelled at the
	 * right. A chart without a width (in a hidden tab) waits for the next poll.
	 */
	updateChart(chart, history, format, marks) {
		const width = chart.svg.clientWidth;
		const height = chartHeight;

		if (!width)
			return;

		const step = width / (historyPoints - 1);
		const fitted = (marks || []).filter((mark) => mark.fit).map((mark) => mark.value);
		const scale = this.scale(Math.max(...history.flat(), ...fitted));
		const y = (value) => height - Math.floor(value * height / scale);
		const drawn = [];

		for (const quarter of [ 1, 2, 3 ]) {
			const value = scale * quarter / 4;

			drawn.push(this.svgElement('line', { 'class': 'grid', x1: 0, y1: y(value), x2: width, y2: y(value) }));
			drawn.push(this.svgElement('text', { x: 10, y: y(value) - 4 }, format(value)));
		}
		for (let minute = 1; minute <= windowMinutes; minute++) {
			const x = Math.max(0, width - minute * samplesPerMinute * step);

			drawn.push(this.svgElement('line', { 'class': 'grid', x1: x, y1: 0, x2: x, y2: height }));
			drawn.push(this.svgElement('text', { x: x + 5, y: height - 5 }, `${minute}m`));
		}
		for (const mark of (marks || []).filter((m) => m.value <= scale)) {
			/* Above its line, or below it when the line is too near the top for the text. */
			const labelY = y(mark.value) - 4 < 14 ? y(mark.value) + 14 : y(mark.value) - 4;

			drawn.push(this.svgElement('line', { 'class': 'mark', x1: 0, y1: y(mark.value), x2: width, y2: y(mark.value) }));
			drawn.push(this.svgElement('text', { x: width - 5, y: labelY, 'text-anchor': 'end' },
				`${mark.label} ${format(mark.value)}`));
		}
		chart.grid.replaceChildren(...drawn);
		chart.series.forEach((line, i) => line.setAttribute('points', this.points(history[i], scale, width, height, step)));
	},

	/* Time since the start, coarsely: "2d 13h", "4h 7m", "12m"; null when unknown. */
	uptime(started, now) {
		/* A zero means the daemon could not read the wall clock. */
		if (!Number.isFinite(started) || started <= 0 || !Number.isFinite(now) || now < started)
			return null;

		const minutes = Math.floor((now - started) / 60);
		const hours = Math.floor(minutes / 60);
		const days = Math.floor(hours / 24);

		if (days)
			return _('%dd %dh').format(days, hours % 24);
		if (hours)
			return _('%dh %dm').format(hours, minutes % 60);
		return _('%dm').format(minutes);
	},

	/* The daemon's activity, as a word for the summary line. */
	activityText(activity) {
		return { running: _('Active'), idle: _('Idle'), stall: _('Stalled') }[activity] || activity;
	},

	/* How many reflectors are pinged at a time, of how many listed. */
	reflectorText(listed, active) {
		const pinged = Math.min(listed, active > 0 ? active : listed);

		return pinged == listed ? _('%d reflectors').format(listed) : _('%d of %d reflectors').format(pinged, listed);
	},

	/* procd's instances by name; null when procd did not answer. */
	instances(reply) {
		return reply ? ((reply['cake-adapt'] || {}).instances || {}) : null;
	},

	/* Instances start only when the section is enabled, as the daemon reads the flag. */
	isEnabled(value) {
		return enabledValues.includes(String(value).toLowerCase());
	},

	/*
	 * What the process is doing, from procd and not from the daemon's answer:
	 * running, unanswered (running but its live status did not answer),
	 * stopped, disabled (not running and disabled in the configuration) or
	 * unknown (procd did not answer).
	 */
	instanceState(instances, name, enabled, status) {
		if (instances == null)
			return 'unknown';

		const instance = instances[name];

		if (instance && instance.running)
			return status ? 'running' : 'unanswered';
		return enabled ? 'stopped' : 'disabled';
	},

	stateTitle(state) {
		return {
			running: _('Running'),
			unanswered: _('No answer'),
			stopped: _('Stopped'),
			disabled: _('Disabled'),
			unknown: _('Unknown')
		}[state];
	},

	stateClass(state) {
		return stateClasses[state];
	},

	/*
	 * The summary after the state pill, its parts joined by dots: what the
	 * daemon is doing, its pinger and reflectors, uptime and version; or why
	 * it does not run. config holds the pinger and the reflector counts.
	 */
	instanceText(instances, name, state, status, config, now) {
		switch (state) {
		case 'running': {
			const up = this.uptime(status.started, now);

			return [
				this.activityText(status.state),
				config.pinger,
				this.reflectorText(config.reflectors, config.active),
				up ? _('up %s').format(up) : null
			].filter((part) => part).join(' · ');
		}
		case 'unanswered':
			return _('pid %s; the daemon did not answer the status request.').format(instances[name].pid);
		case 'stopped':
			return _('Not running.');
		case 'disabled':
			return _('Not running: the instance is disabled in the configuration.');
		default:
			return _('procd did not report the process state.');
		}
	},

	/*
	 * Which actions are offered: Start only when the instance does not run and
	 * is enabled, Stop only when it runs, Restart when it runs or could start.
	 * Unknown offers what the configuration allows; read-only offers nothing.
	 */
	actionsOffered(state, enabled, readonly) {
		if (readonly)
			return { start: false, stop: false, restart: false };

		const running = state == 'running' || state == 'unanswered';
		const unknown = state == 'unknown';

		return {
			start: (unknown || !running) && enabled,
			stop: unknown || running,
			restart: unknown ? enabled : (running || enabled)
		};
	},

	/* One instance's start, stop or restart through the init script; true when it exited 0. */
	handleAction(name, action) {
		return fs.exec(initScript, [ action, name ]).then((res) => {
			if (res.code !== 0)
				throw (res.stderr || res.stdout || _('exit status %d').format(res.code)).trim();
			return true;
		}).catch((e) => {
			ui.addNotification(null, E('p', [ _('Failed to execute "%s %s %s": %s').format(initScript, action, name, e) ]));
			return false;
		});
	},

	/*
	 * What a start or restart that exited 0 did not do, from procd's record of
	 * the instance before and after it: not running means it did not start;
	 * a restart that left the same pid kept the previous configuration, as the
	 * init script does when the new one is refused. Null when nothing is wrong.
	 */
	actionProblem(name, action, before, after) {
		if (action == 'stop')
			return null;
		if (!after || !after.running)
			return _('Instance %s did not start. See the system log (logread -e cake-adapt).').format(name);
		if (action == 'restart' && before && before.running && before.pid == after.pid)
			return _('The configuration of instance %s was refused; it keeps running its previous configuration. See the system log (logread -e cake-adapt).').format(name);
		return null;
	},

	/* A table's heading row and its body rows, with the theme's table classes. */
	titleRow(titles) {
		return E('tr', { 'class': 'tr table-titles' }, titles.map((title) => E('th', { 'class': 'th' }, [ title ])));
	},

	tableRow(cells) {
		return E('tr', { 'class': 'tr' }, cells.map((cell) => E('td', { 'class': 'td' }, [ cell ])));
	},

	/* The rows after the heading row, replaced. */
	replaceRows(table, rows) {
		while (table.rows.length > 1)
			table.deleteRow(1);
		for (const row of rows)
			table.appendChild(row);
	},

	renderRow(title, d) {
		return this.tableRow([
			title,
			this.cell(d, 'shaper_bps', (v) => this.rate(v)),
			this.cell(d, 'achieved_bps', (v) => this.rate(v)),
			this.cell(d, 'load_e6', (v) => '%d %%'.format(Math.round(v / 10000))),
			this.cell(d, 'delay_us', (v) => this.delay(v)),
			this.cell(d, 'bufferbloat', (v) => v ? _('Yes') : _('No')),
			this.cell(d, 'tcp_queue_us', (v) => this.delay(v))
		]);
	},

	/* How long ago a reply came, from its age in microseconds. */
	replyAge(us) {
		if (us < 1e6)
			return _('%d ms ago').format(Math.round(us / 1000));
		if (us < 60e6)
			return _('%d s ago').format(Math.floor(us / 1e6));
		if (us < 3600e6)
			return _('%d min ago').format(Math.floor(us / 60e6));
		return _('%d h ago').format(Math.floor(us / 3600e6));
	},

	/*
	 * A reflector's row: an active one has its missed health checks of the
	 * window; the reply values are its latest reply, kept while it stands by,
	 * and a dash for one never heard.
	 */
	reflectorCells(r, window) {
		const replied = Number.isFinite(r.rtt_us);
		const value = (key, format) => replied && Number.isFinite(r[key]) ? format(r[key]) : unavailable;

		return [
			String(r.address ?? ''),
			r.active ? _('Active') : _('Standby'),
			value('rtt_us', (v) => this.delay(v)),
			value('baseline_rtt_us', (v) => this.delay(v)),
			replied ? _('%s / %s').format(this.delay(r.download_delay_us), this.delay(r.upload_delay_us)) : unavailable,
			value('reply_age_us', (v) => this.replyAge(v)),
			r.active && Number.isFinite(r.missed) ? _('%d of %d').format(r.missed, window) : unavailable
		];
	},

	/* A legend entry: the series name underlined as its line is drawn, then its current value. */
	legendEntry(name, index) {
		const value = E('span', {}, [ unavailable ]);
		const underline = `border-bottom:2px ${index ? 'dashed' : 'solid'} ${seriesColours[index]}`;

		return { value, node: E('span', { 'class': 'cake-adapt-legend' }, [
			E('strong', { 'style': underline }, [ name ]), ' ', value
		]) };
	},

	/* A chart's header: its title on the left, the legend with current values on the right. */
	chartHeader(title, entries) {
		return E('div', { 'class': 'cake-adapt-header' }, [
			E('strong', {}, [ title ]), E('div', {}, entries.map((entry) => entry.node))
		]);
	},

	render([ , , defaultsText, versionText, featuresText, clockOffset ]) {
		const defaults = this.parseDefaults(defaultsText);
		const sections = uci.sections('cake-adapt', 'cake_adapt').map((s) => s['.name']);
		const enabled = {};
		/*
		 * The instance tabs sit one level inside the map: initTabGroup puts the
		 * tab menu before the panes' parent, so that parent needs a parent too.
		 */
		const panes = E('div');
		/*
		 * The title and description as form.Map renders the Configuration
		 * page's (an h2 named content, then .cbi-map-descr), so every theme
		 * draws both pages' headers alike.
		 */
		const build = this.buildText(versionText, featuresText);
		const body = E('div', { 'class': 'cbi-map' }, [
			E('h2', { 'name': 'content' }, [ _('CAKE Adapt') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ this.description(build) ]),
			panes
		]);
		const labels = { start: _('Start'), restart: _('Restart'), stop: _('Stop') };
		/*
		 * Start is the positive action and Stop the destructive one, filled red
		 * as LuCI's own (Apply unchecked in ui.js, an interface's Stop in
		 * luci-mod-network interfaces.js).
		 */
		const buttonClasses = {
			start: 'btn cbi-button-positive',
			restart: 'btn cbi-button-action',
			stop: 'btn cbi-button-negative important'
		};

		if (!sections.length)
			body.appendChild(E('div', { 'class': 'alert-message' }, [
				_('No instance is configured. '),
				E('a', { 'href': L.url('admin/services/cake-adapt/config') }, [ _('Configure cake-adapt') ])
			]));

		const views = {};
		let update;

		for (const name of sections) {
			enabled[name] = this.isEnabled(uci.get('cake-adapt', name, 'enabled'));

			/* One line: name, state pill, then the summary, as a dashboard row. */
			const title = E('span', { 'class': 'label' }, [ _('Waiting for status…') ]);
			const details = E('span', {});
			const state = E('div', { 'class': 'cake-adapt-summary' }, [ E('strong', {}, [ name ]), title, details ]);
			const buttons = {};
			/*
			 * The buttons stay disabled while the action runs, whatever a poll
			 * shows meanwhile; the state after it sets them again.
			 */
			const act = (action) => {
				const view = views[name];
				const before = view.instance;

				view.busy = true;
				for (const button of Object.values(buttons))
					button.disabled = true;
				buttons[action].classList.add('spinning');
				return this.handleAction(name, action).then((done) => {
					buttons[action].classList.remove('spinning');
					view.busy = false;
					return update().then((instances) => {
						const problem = done && instances != null ? this.actionProblem(name, action, before, instances[name]) : null;

						if (problem)
							ui.addNotification(null, E('p', [ problem ]));
					});
				});
			};

			for (const action of [ 'start', 'restart', 'stop' ])
				buttons[action] = E('button', {
					'class': buttonClasses[action],
					'click': () => act(action),
					'disabled': true
				}, [ labels[action] ]);
			/* On the summary line, at its right end. */
			state.appendChild(E('span', { 'class': 'cake-adapt-actions' }, Object.values(buttons)));

			const table = E('table', { 'class': 'table' }, [ this.titleRow([
				_('Direction'), _('Shaper rate'), _('Achieved'), _('Load'), _('Added delay'), _('Bufferbloat'), _('TCP queue')
			]) ]);
			const reflectorTable = E('table', { 'class': 'table' }, [ this.titleRow([
				_('Reflector'), _('Role'), _('RTT'), _('Baseline RTT'), _('Added delay (down / up)'), _('Last reply'), _('Missed checks')
			]) ]);
			const reflectorBox = E('div', { 'hidden': '' }, [
				E('div', { 'class': 'cake-adapt-header' }, [ E('strong', {}, [ _('Reflectors') ]) ]), reflectorTable
			]);
			const charts = { download: this.newChart(), upload: this.newChart(), delay: this.newChart() };
			const history = { download: [ [], [] ], upload: [ [], [] ], delay: [ [], [] ] };
			/* The saved value, or the daemon's default when the option is empty. */
			const setting = (option) => {
				const value = uci.get('cake-adapt', name, option);

				return (value == null || value === '') ? defaults[option] : value;
			};
			const marks = {
				download: this.rateMarks(setting, 'dl'),
				upload: this.rateMarks(setting, 'ul'),
				delay: this.delayMarks(setting)
			};
			const rateLegend = () => [ this.legendEntry(_('Shaper rate'), 0), this.legendEntry(_('Achieved'), 1) ];
			const legends = {
				download: rateLegend(),
				upload: rateLegend(),
				delay: [ this.legendEntry(_('Download'), 0), this.legendEntry(_('Upload'), 1) ]
			};
			const headings = { download: E('span', {}, [ _('Download') ]), upload: E('span', {}, [ _('Upload') ]) };

			/*
			 * Each instance is a tab (ui.tabs.initTabGroup below). The card holds
			 * one plain box with everything in it, so a theme's rules for what sits
			 * directly in a .cbi-section (stretching a chart across the card, for
			 * one) reach none of the page's own layout.
			 */
			panes.appendChild(E('div', { 'class': 'cbi-section', 'data-tab': name, 'data-tab-title': name }, E('div', {}, [
				state,
				table,
				this.chartHeader(headings.download, legends.download), charts.download.node,
				this.chartHeader(headings.upload, legends.upload), charts.upload.node,
				this.chartHeader(_('Added delay'), legends.delay), charts.delay.node,
				reflectorBox,
				E('div', { 'class': 'right' }, E('small', {},
					[ _('(%d minute window, %d second interval)').format(windowMinutes, pollInterval) ]))
			])));

			/* The summary's settings: the pinger and how many reflectors are listed and pinged at a time. */
			const config = {
				pinger: setting('pinger_method'),
				reflectors: [].concat(uci.get('cake-adapt', name, 'reflectors') ?? []).length,
				active: Number(setting('no_pingers'))
			};

			views[name] = {
				state, title, details, config, buttons, table, charts, history, marks, legends, headings,
				reflectorTable, reflectorBox, busy: false, instance: null
			};
		}

		/* One poll: procd's record of every instance, then the status of the running ones. */
		const showStatus = (name, instances, status) => {
			const view = views[name];
			const { title, details, config, buttons, table, charts, history, marks, legends, headings, reflectorTable, reflectorBox } = view;
			const current = this.instanceState(instances, name, enabled[name], status);
			const offered = this.actionsOffered(current, enabled[name], isReadonlyView);

			title.className = this.stateClass(current);
			dom.content(title, [ this.stateTitle(current) ]);
			title.title = instances && instances[name] && instances[name].pid ? _('pid %s').format(instances[name].pid) : '';
			dom.content(details, [ this.instanceText(instances, name, current, status, config, Date.now() / 1000 + clockOffset) ]);
			view.instance = instances ? instances[name] : null;
			if (!view.busy)
				for (const action of Object.keys(buttons))
					buttons[action].disabled = !offered[action];
			buttons.start.title = enabled[name] ? '' : _('The instance is disabled in the configuration.');

			this.replaceRows(table, [
				this.renderRow(_('Download'), status ? status.download : null),
				this.renderRow(_('Upload'), status ? status.upload : null)
			]);

			/* The reflectors, while the daemon reports them (from 1.0.9). */
			const reflectors = status && Array.isArray(status.reflectors) ? status.reflectors : [];

			this.replaceRows(reflectorTable, reflectors.map((r) => this.tableRow(this.reflectorCells(r, status.health_window))));
			reflectorBox.hidden = reflectors.length == 0;

			if (!status)
				return;

			const d = status.download, u = status.upload;
			const samples = {
				download: [ this.sample(d, 'shaper_bps'), this.sample(d, 'achieved_bps') ],
				upload: [ this.sample(u, 'shaper_bps'), this.sample(u, 'achieved_bps') ],
				delay: [ this.sample(d, 'delay_us'), this.sample(u, 'delay_us') ]
			};

			for (const key of Object.keys(samples))
				samples[key].forEach((v, i) => this.push(history[key][i], v, historyPoints));
			this.updateChart(charts.download, history.download, (v) => this.rate(v), marks.download);
			this.updateChart(charts.upload, history.upload, (v) => this.rate(v), marks.upload);
			this.updateChart(charts.delay, history.delay, (v) => this.delay(v), marks.delay);

			/* The headers: each direction's interface, and the current values. */
			for (const [ key, label ] of [ [ 'download', _('Download') ], [ 'upload', _('Upload') ] ]) {
				const dir = status[key];

				dom.content(headings[key], [ dir && dir.interface ? _('%s (%s)').format(label, dir.interface) : label ]);
				dom.content(legends[key][0].value, [ this.cell(dir, 'shaper_bps', (v) => this.rate(v)) ]);
				dom.content(legends[key][1].value, [ this.cell(dir, 'achieved_bps', (v) => this.rate(v)) ]);
			}
			dom.content(legends.delay[0].value, [ this.cell(d, 'delay_us', (v) => this.delay(v)) ]);
			dom.content(legends.delay[1].value, [ this.cell(u, 'delay_us', (v) => this.delay(v)) ]);
		};

		update = () => L.resolveDefault(callProcessList('cake-adapt'), null).then((reply) => {
			const instances = this.instances(reply);

			return Promise.all(sections.map((name) => {
				const live = instances != null && instances[name] && instances[name].running;

				return (live ? L.resolveDefault(callStatus(name), null) : Promise.resolve(null)).then((status) =>
					showStatus(name, instances, status && status.download && status.upload ? status : null));
			})).then(() => instances);
		});
		poll.add(update, pollInterval);
		if (sections.length)
			ui.tabs.initTabGroup(panes.childNodes);

		return E([], [ E('style', {}, [ pageStyle ]), body ]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
