'use strict';
'require baseclass';
'require rpc';
'require uci';
'require view.dashboard.lib.charts as charts';
'require view.dashboard.lib.history as history';
'require dom';
'require tools.storage as storage';

const read = rpc.declare({ object: 'luci.dashboard.temperature', method: 'read', params: [ 'since', 'id' ], expect: { '': {} } });
const temperature = value => Number.isFinite(value) ? '%.1f °C'.format(value) : '—';
const speed = value => Number.isFinite(value) ? '%d RPM'.format(value) : '—';
const STEP = 10000, DEFAULT_LINES = 8, MAX_LINES = 64;
const FAN_PREFIX = 'fan:';

// Rebuild only when sensor metadata changes. Number channels within their
// component, keeping existing numbers when sources reorder or disappear.
// These are sensor labels, not inferred radio bands or physical port numbers.
function nameChannels(channels, components) {
	const groups = new Map();
	for (const channel of channels.values()) {
		const group = groups.get(channel.category) || { count: 0, last: 0, numbered: false };
		group.count++;
		group.last = Math.max(group.last, channel.number || 0);
		group.numbered ||= channel.numbered;
		groups.set(channel.category, group);
	}
	for (const [, channel] of Array.from(channels).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
		const group = groups.get(channel.category);
		channel.number ||= ++group.last;
		channel.numbered = group.count > 1 || group.numbered;
		channel.name = components[channel.category] + (channel.numbered ? ' ' + channel.number : '');
	}
}

function colorChannels(tempChannels, fanChannels) {
	const all = [ ...tempChannels.values(), ...(fanChannels ? fanChannels.values() : []) ];
	const used = new Set(all.map(channel => channel.color).filter(Boolean));
	let color = 1;
	for (const channel of all)
		if (!channel.color) {
			while (used.has(color))
				color++;
			if (color > MAX_LINES)
				break;
			channel.color = color;
			used.add(color++);
		}
}

function channelColor(channel) {
	return channel.color > 8
		? 'hsl(%d, 60%%, var(--dashboard-extra-lightness))'.format((channel.color * 137.508) % 360) : null;
}

function niceRpmStep(maxVal) {
	if (maxVal <= 1000) return 250;
	if (maxVal <= 2000) return 500;
	if (maxVal <= 4000) return 1000;
	if (maxVal <= 8000) return 2000;
	return 5000;
}

// CPU selection priorities come from the same registry as component names.
// Never switch channels merely because the preferred sensor failed a read.
function processorSensor(sensors) {
	let selected, priority = 99;
	for (const sensor of sensors) {
		const value = sensor.category == 'cpu'
			? (Number.isFinite(sensor.priority) ? sensor.priority : 8) : 99;
		if (value < priority || (selected && value == priority &&
		    (sensor.id || sensor.label).localeCompare(selected.id || selected.label, undefined, { numeric: true }) < 0)) {
			selected = sensor;
			priority = value;
		}
	}
	return selected;
}

// A module may expose multiple radios or thermal zones. Keep all channels in
// details, and summarize the hottest available reading for each component.
function componentTemperature(sensors, category, label) {
	let present = false, value = -Infinity;
	for (const sensor of sensors)
		if (sensor.category == category) {
			present = true;
			if (Number.isFinite(sensor.celsius))
				value = Math.max(value, sensor.celsius);
		}
	// Wrap between components, keeping each label and reading together.
	return present ? '%s\u00a0%s'.format(label, temperature(value).replace(' ', '\u00a0')) : null;
}

const HIGHLIGHT_BG = (typeof CSS !== 'undefined' && CSS.supports &&
	CSS.supports('color', 'color-mix(in srgb, red 15%, transparent)'))
	? 'color-mix(in srgb, var(--primary-color-high, #0069d6) 15%, transparent)'
	: 'rgba(0, 105, 214, 0.15)';

const highlightTimers = new WeakMap();
let pendingNav = null;

function clearPendingNav() {
	if (!pendingNav)
		return;
	if (pendingNav.observer)
		pendingNav.observer.disconnect();
	if (pendingNav.timer)
		clearTimeout(pendingNav.timer);
	pendingNav = null;
}

function highlightRows(rows) {
	rows[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
	rows.forEach(function(row) {
		const prev = highlightTimers.get(row);
		if (prev)
			clearTimeout(prev);

		const cells = row.querySelectorAll('td');
		cells.forEach(td => {
			td.style.transition = 'background-color 0.3s ease';
			td.style.setProperty('background-color', HIGHLIGHT_BG, 'important');
		});

		highlightTimers.set(row, setTimeout(function() {
			highlightTimers.delete(row);
			cells.forEach(td => {
				td.style.removeProperty('background-color');
			});
		}, 1800));
	});
}

function jumpToStorageDevice(devName, byDisk, trigger) {
	const scope = (trigger && trigger.closest('.cbi-map')) || document;
	const tabPane = scope.querySelector('.cbi-map-tabbed > [data-tab="storage"]') ||
		scope.querySelector('div[data-tab="storage"]');
	const tabLink = scope.querySelector('.cbi-tabmenu [data-tab="storage"] a');

	if (!tabLink || !tabPane)
		return;

	clearPendingNav();

	const attr = byDisk ? 'data-disk' : 'data-dev';
	const findRows = () => Array.from(tabPane.querySelectorAll('tr[' + attr + ']'))
		.filter(tr => tr.getAttribute(attr) === devName);

	tabLink.click();

	requestAnimationFrame(function() {
		const rows = findRows();
		if (rows.length) {
			highlightRows(rows);
			return;
		}

		const observer = new MutationObserver(function() {
			const nextRows = findRows();
			if (nextRows.length) {
				clearPendingNav();
				highlightRows(nextRows);
			}
		});

		observer.observe(tabPane, { childList: true, subtree: true });
		pendingNav = {
			observer: observer,
			timer: setTimeout(clearPendingNav, 2000)
		};
	});
}

const callMountPoints = rpc.declare({
	object: 'luci',
	method: 'getMountPoints',
	expect: { result: [] }
});

const MountSkipList = [ '/rom', '/tmp', '/dev', '/overlay', '/' ];

function collectTreeDevices(node, set) {
	if (!node)
		return;
	if (node.dev)
		set.add(node.dev);
	if (node.parentDisk)
		set.add(node.parentDisk);
	for (const s of (node.slaves || []))
		collectTreeDevices(s, set);
}

function loadMountedStorageDevices(layout) {
	if (!Array.isArray(layout?.tabs) || !layout.tabs.includes('storage'))
		return Promise.resolve(null);

	return L.resolveDefault(callMountPoints(), []).then(mounts => {
		const storageMounts = (Array.isArray(mounts) ? mounts : []).filter(m =>
			!MountSkipList.includes(m.mount) &&
			m.device && m.device.indexOf('/dev/') === 0 &&
			!/^\/dev\/(mtdblock|ubi)/.test(m.device)
		);

		if (!storageMounts.length)
			return new Set();

		const cache = {};
		return Promise.all(
			storageMounts.map(m => L.resolveDefault(storage.inspectBlockDevice(m.device.slice(5), null, cache), null))
		).then(trees => {
			const devices = new Set();
			trees.forEach(tree => collectTreeDevices(tree, devices));
			return devices;
		});
	});
}

return baseclass.extend({
	widgets: [
		{ id: 'temperature', slot: 'cards', title: _('Temperature'), order: 40 },
		{ id: 'temperature_history', slot: 'charts', title: _('Temperature history'), order: 30 },
		{ id: 'temperatures', slot: 'tabs', title: _('Temperatures'), order: 40 }
	],

	hasFans() {
		return Boolean(this.fan && this.fanData?.status !== 'unsupported' &&
			Array.isArray(this.fanData?.sensors) && this.fanData.sensors.length > 0);
	},

	// All views share channel identities, even when the history chart is hidden
	// or settings are opened first. Selection never changes sensor numbering.
	syncChannels(data, opts) {
		const fallbackLabel = opts?.fallbackLabel ?? _('Sensor');
		const valueKey = opts?.valueKey ?? 'celsius';
		const state = opts?.target ?? this;
		let dirty = false;

		if (data.components && typeof data.components == 'object' && !Array.isArray(data.components)) {
			const components = { other: fallbackLabel, ...Object.fromEntries(Object.entries(data.components)
				.filter(([, label]) => typeof label == 'string').map(([id, label]) => [id, _(label)])) };
			dirty = JSON.stringify(components) !== JSON.stringify(state.components);
			state.components = components;
		}
		const components = state.components ||= { other: fallbackLabel };
		const sensors = Array.isArray(data.sensors) ? data.sensors : [];
		const channels = state.channels ||= new Map();
		const current = new Map(sensors.slice(0, MAX_LINES).map((sensor, index) => [ sensor.id, { sensor, index } ]));

		for (const [id] of channels)
			if (!current.has(id)) {
				channels.delete(id);
				dirty = true;
			}
		for (const [id, { sensor, index }] of current) {
			let channel = channels.get(id);
			if (!channel) {
				channel = { color: 0 };
				channels.set(id, channel);
				dirty = true;
			}
			const category = typeof components[sensor.category] == 'string' ? sensor.category : 'other';
			if (channel.label !== sensor.label || channel.index !== index || channel.category !== category) {
				if (channel.category !== category) {
					channel.category = category;
					channel.number = 0;
					channel.numbered = false;
				}
				dirty = true;
			}
			channel.label = sensor.label;
			channel.index = index;
			channel.current = sensor[valueKey];
		}
		if (dirty) {
			nameChannels(channels, components);
			if (state.trend)
				state.trend.dirty = true;
		}
		if (state === this)
			colorChannels(channels, this.fan?.channels);
		return channels;
	},

	load(layout) {
		const now = performance.now();
		const state = this.history ||= { samples: [], step: STEP, slots: 30, now: 0 };
		const storageEnabled = Array.isArray(layout?.tabs) && layout.tabs.includes('storage');

		if (this.pending)
			return this.pending;
		if (this.data && now < this.nextRead && storageEnabled === (this.data.mountedDevices != null)) {
			this.data.age_ms = this.age == null ? null : this.age + now - this.received;
			state.now = this.receivedNow + now - this.received;
			return Promise.resolve(this.data);
		}

		// Match backend sampling and fetch only new rows after the first load.
		const last = state.samples[state.samples.length - 1];
		const tempPromise = L.resolveDefault(read(last ? last[0] : 0, state.id || ''), { status: 'error', sensors: [] });
		const storagePromise = loadMountedStorageDevices(layout);
		const fanPromise = L.require('view.dashboard.include.14_fan').then(mod => {
			this.fan = mod;
			return mod.load();
		});

		this.pending = Promise.all([
			tempPromise,
			storagePromise,
			fanPromise
		]).then(([ data, mountedDevices, fanData ]) => {
			history.update(state, data);
			data.mountedDevices = mountedDevices;
			this.data = data;
			this.received = performance.now();
			this.receivedNow = state.now;
			this.age = Number.isFinite(data.age_ms) ? data.age_ms : null;
			this.nextRead = this.received + (data.status == 'unsupported' ? 60000
				: this.age != null && this.age < state.step ? state.step - this.age : state.step);
			this.fanData = fanData;
			const w = this.widgets.find(w => w.id === 'temperature_history');
			if (w)
				w.title = this.hasFans() ? _('Temperature and fan history') : _('Temperature history');
			this.pending = null;
			return data;
		});

		return this.pending;
	},

	// The layout form calls this only when opened; normal charts do not load
	// the form library or build any configuration controls.
	addOptions(section, form, ui) {
		return this.load().then(data => {
			const fanChannels = this.hasFans() ? this.fan.syncChannels(this.fanData) : new Map();
			const channels = this.syncChannels(data);
			const chartTitle = this.hasFans() ? _('Temperature and fan history') : _('Temperature history');
			const o = section.option(form.MultiValue, 'temperature_sensors', chartTitle);
			o.retain = true;
			o.forcewrite = true;
			o.depends({ charts: 'temperature_history', '!contains': true });

			const defaultKeys = [
				...Array.from(channels.keys()),
				...Array.from(fanChannels.keys(), id => FAN_PREFIX + id)
			];
			o.cfgvalue = () => {
				const selected = L.toArray(uci.get('dashboard', 'layout', 'temperature_sensors'));
				return selected.length ? selected : defaultKeys.slice(0, DEFAULT_LINES);
			};

			const addChoice = (key, channel, dashed) => o.value(key, E('span', {
				'class': 'dashboard-sensor-choice',
				'title': channel.label
			}, [
				E('i', {
					'class': 'dashboard-series-' + channel.color + (dashed ? ' dashboard-legend-dashed' : ''),
					'style': channelColor(channel) ? 'background-color:' + channelColor(channel) : null,
					'aria-hidden': 'true'
				}),
				channel.name
			]));

			// Keep saved IDs selectable even if a device is temporarily absent.
			for (const [id, channel] of channels)
				addChoice(id, channel, false);
			for (const [id, channel] of fanChannels)
				addChoice(FAN_PREFIX + id, channel, true);

			const validKeys = new Set(defaultKeys);
			for (const id of L.toArray(uci.get('dashboard', 'layout', 'temperature_sensors')))
				if (!validKeys.has(id))
					o.value(id, '%s · %s'.format(_('Unavailable'), id.replace(/^fan:/, '')));
			o.validate = (section_id, value) => !L.toArray(value).length ? _('Select at least one sensor.')
				: L.toArray(value).length <= MAX_LINES || _('Select no more than %d sensors.').format(MAX_LINES);
			o.renderWidget = function(section_id, option_index, cfgvalue) {
				const widget = new ui.Select(L.toArray(cfgvalue), this.transformChoices(), {
					id: this.cbid(section_id), sort: this.keylist, multiple: true,
					widget: 'checkbox', orientation: 'vertical',
					validate: this.getValidator(section_id), disabled: this.map.readonly
				});
				// ui.Select renders checkboxes but its default accessors handle radios.
				widget.getValue = function() {
					return Array.from(this.node.querySelectorAll('input:checked'), input => input.value);
				};
				widget.setValue = function(value) {
					const selected = new Set(L.toArray(value));
					this.node.querySelectorAll('input').forEach(input => input.checked = selected.has(input.value));
				};
				return widget.render();
			};
			return { slot: 'charts', widget: 'temperature_history', title: chartTitle, options: [ o ] };
		});
	},

	renderChart(data, sensors) {
		const hasFans = this.hasFans();
		const fanChannels = hasFans ? this.fan.syncChannels(this.fanData) : new Map();
		const channels = this.syncChannels(data);
		const fanState = this.fan?.history;
		const state = this.history;
		const span = history.span(state);
		const isFresh = (d, s) => Boolean(d && s && !s.failed && Number.isFinite(d.age_ms) && d.age_ms < 15000 &&
			(d.status == 'ok' || d.status == 'partial'));
		const fresh = isFresh(data, state);
		const fanFresh = hasFans && isFresh(this.fanData, fanState);

		let h = this.trend;
		if (!h) {
			h = this.trend = {
				channels, min: 0, max: 100, fanMax: 2000,
				selected: new Set(L.toArray(uci.get('dashboard', 'layout', 'temperature_sensors')).slice(0, MAX_LINES)),
				plot: E('div'), legend: E('div'), message: charts.empty('')
			};
			h.node = charts.card({ title: _('Temperature history'), desc: '°C', body: [ h.plot, h.legend, h.message ] });
		}

		const combinedId = `${state.id || ''}|${fanState?.id || ''}`;
		if (h.id !== combinedId) {
			h.id = combinedId;
			h.min = 0;
			h.max = 100;
			h.fanMax = 2000;
			h.dirty = true;
		}
		const tick = Math.floor(performance.now() / state.step);
		const last = `${state.samples[state.samples.length - 1]?.[0] || 0}|${fanState?.samples[fanState.samples.length - 1]?.[0] || 0}`;
		if (!h.dirty && h.tick === tick && h.drawn === last && h.fresh === fresh && h.fanFresh === fanFresh)
			return h.node;
		h.dirty = false;
		h.tick = tick;
		h.drawn = last;
		h.fresh = fresh;
		h.fanFresh = fanFresh;

		const defaultKeys = [
			...sensors.map(s => s.id),
			...(hasFans ? this.fanData.sensors.map(s => FAN_PREFIX + s.id) : [])
		].slice(0, DEFAULT_LINES);
		const selected = h.selected.size ? h.selected : new Set(defaultKeys);

		const tempSeries = [], fanSeries = [], legend = [];
		const addSeries = (map, srcState, prefix, dashed, live, fmt, target, onValue) => {
			for (const [id, channel] of map) {
				if (!channel.color || !selected.has(prefix + id))
					continue;
				const values = history.series(cur => cur[1] > srcState.now - span * 1000 ? cur[2][channel.index] : null, srcState.samples, srcState.step);
				for (const point of values)
					if (Number.isFinite(point.v))
						onValue(point.v);
				const className = 'dashboard-series-' + channel.color;
				const color = channelColor(channel);
				target.push({ className, color, values, dashed });
				legend.push({ className, color, dashed, label: channel.name, title: channel.label, value: fmt(live ? channel.current : null) });
			}
		};

		addSeries(h.channels, state, '', false, fresh, temperature, tempSeries, v => {
			h.min = Math.min(h.min, Math.floor(v / 20) * 20);
			h.max = Math.max(h.max, Math.ceil(v / 20) * 20);
		});
		if (hasFans && fanState)
			addSeries(fanChannels, fanState, FAN_PREFIX, true, fanFresh, speed, fanSeries, v => {
				if (v > h.fanMax) {
					const step = niceRpmStep(v);
					h.fanMax = Math.ceil(v / step) * step;
				}
			});

		const hasTempSeries = tempSeries.length > 0;
		const hasFanSeries = fanSeries.length > 0;
		const dualAxis = hasTempSeries && hasFanSeries;

		const title = dualAxis ? _('Temperature and fan history')
			: hasFanSeries ? _('Fan history')
			: _('Temperature history');
		const desc = dualAxis ? '°C / RPM'
			: hasFanSeries ? 'RPM'
			: '°C';

		const heading = h.node.querySelector('h3');
		if (heading && heading.textContent !== title)
			heading.textContent = title;
		const descr = h.node.querySelector('.cbi-section-descr');
		if (descr && descr.textContent !== desc)
			descr.textContent = desc;

		for (const s of tempSeries) { s.min = h.min; s.max = h.max; }
		for (const s of fanSeries) { s.min = 0; s.max = h.fanMax; }

		const series = [ ...tempSeries, ...fanSeries ];
		const levels = [ 0, 1, 2, 3, 4 ];
		const leftMin = hasTempSeries || !hasFanSeries ? h.min : 0;
		const leftMax = hasTempSeries || !hasFanSeries ? h.max : h.fanMax;

		h.lines = charts.lines({
			node: h.lines,
			end: state.now,
			span,
			min: leftMin,
			max: leftMax,
			ticks: levels.map(i => ({ value: leftMin + (leftMax - leftMin) * i / 4, label: String(leftMin + (leftMax - leftMin) * i / 4) })),
			rightMin: dualAxis ? 0 : undefined,
			rightMax: dualAxis ? h.fanMax : undefined,
			rightTicks: dualAxis ? levels.map(i => ({ value: h.fanMax * i / 4, label: String(h.fanMax * i / 4) })) : null,
			ariaLabel: title,
			series
		});
		if (h.plot.firstChild !== h.lines)
			dom.content(h.plot, h.lines);
		dom.content(h.legend, charts.legend(legend));
		h.message.textContent = (!fresh && !fanFresh) ? _('Temperature temporarily unavailable')
			: !series.length ? _('Selected sensors are unavailable') : '';
		return h.node;
	},

	render(data, layout) {
		const age = data.age_ms >= 15000 ? Math.floor(data.age_ms / 1000) : 0;
		const storageEnabled = Array.isArray(layout?.tabs) && layout.tabs.includes('storage');
		if (data === this.renderedData && age === this.renderedAge &&
		    storageEnabled === this.renderedStorageEnabled && this.fanData === this.renderedFanData)
			return this.sections;
		this.renderedData = data;
		this.renderedAge = age;
		this.renderedStorageEnabled = storageEnabled;
		this.renderedFanData = this.fanData;

		if (data.status == 'unsupported') {
			this.trend = null;
			return this.sections = { cards: [], charts: [], tabs: [] };
		}

		const mountedDevices = storageEnabled ? data.mountedDevices : null;
		const sensors = Array.isArray(data.sensors) ? data.sensors : [];
		const channels = this.syncChannels(data);
		const components = this.components;
		const processor = processorSensor(sensors);
		const value = processor?.celsius;
		const unavailable = _('Temperature temporarily unavailable');
		const modules = ['nss', 'wifi', 'modem'].map(category => componentTemperature(sensors, category, components[category] || components.other)).filter(Boolean);
		const sub = [];
		for (let i = 0; i < modules.length; i += 2)
			sub.push(modules.slice(i, i + 2).join(' · '));
		if (!processor)
			sub.push(_('Processor temperature unavailable'));
		else if (!Number.isFinite(value))
			sub.push(unavailable);
		if (age)
			sub.push(_('Reading age: %d seconds').format(age));

		let card, tab;
		const hasZone = sensors.some(s => s.zone);
		return this.sections = {
			cards: [{
				id: 'temperature', node: () => card ||= charts.kpi({
					icon: 'temperature', title: _('Temperature'), className: 'dashboard-temperature',
					value: [ '%s %s'.format(components.cpu || _('CPU'), temperature(value)) ], sub, stacked: true
				})
			}],
			charts: [{
				id: 'temperature_history', node: () => this.renderChart(data, sensors)
			}],
			tabs: [{ id: 'temperatures', title: _('Temperatures'), content: () => tab ||= E('div', {}, [
				age ? E('p', {}, [ _('Reading age: %d seconds').format(age) ]) : '',
				data.status == 'partial' ? E('p', {}, [ _('Some temperature sensors are unavailable') ]) : '',
				sensors.length ? charts.table({
					head: hasZone
						? [ _('Component'), _('Sensor'), _('Zone'), _('Temperature') ]
						: [ _('Component'), _('Sensor'), _('Temperature') ],
					rows: sensors.map(s => {
						const label = channels.get(s.id)?.name || components[sensorCategory(s, components)];
						const target = s.dev || s.disk;
						const hasStorageEntry = target && mountedDevices && (
							(s.dev && mountedDevices.has(s.dev)) ||
							(s.disk && mountedDevices.has(s.disk))
						);
						const componentCell = hasStorageEntry
							? E('a', {
								'href': '#storage-' + target,
								'title': _('Show %s in Storage tab').format('/dev/' + target),
								'click': function(ev) {
									ev.preventDefault();
									jumpToStorageDevice(s.dev, s.disk, ev.currentTarget);
								}
							}, label)
							: label;

						return [
							componentCell,
							s.label,
							...(hasZone ? [ s.zone || '—' ] : []),
							temperature(s.celsius)
						];
					})
				}) : charts.empty(unavailable)
			]) }]
		};
	}
});
