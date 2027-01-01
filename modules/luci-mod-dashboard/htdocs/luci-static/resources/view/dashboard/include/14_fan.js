'use strict';
'require baseclass';
'require rpc';
'require view.dashboard.lib.charts as charts';
'require view.dashboard.lib.history as history';
'require view.dashboard.include.13_temperature as temperature';

const read = rpc.declare({ object: 'luci.dashboard.fan', method: 'read', params: [ 'since', 'id' ], expect: { '': {} } });
const speed = value => Number.isFinite(value) ? '%d RPM'.format(value) : '—';
const STEP = 10000;

const formatTrips = trips => Array.isArray(trips) && trips.length
	? trips.map(t => (Number.isInteger(t) ? '%d °C' : '%.1f °C').format(t)).join(', ')
	: '—';
function channelName(channels, components, sensor) {
	return channels.get(sensor.id)?.name || components[sensor.category] || components.other;
}

return baseclass.extend({
	widgets: [
		{ id: 'fan', slot: 'cards', title: _('Fan'), order: 45 },
		{ id: 'fans', slot: 'tabs', title: _('Fans'), order: 45 }
	],

	syncChannels(data) {
		return temperature.syncChannels(data, {
			target: this,
			fallbackLabel: _('Fan'),
			valueKey: 'rpm'
		});
	},

	load() {
		const now = performance.now();
		const state = this.history ||= { samples: [], step: STEP, slots: 30, now: 0 };
		if (this.pending)
			return this.pending;
		if (this.data && now < this.nextRead) {
			this.data.age_ms = this.age == null ? null : this.age + now - this.received;
			state.now = this.receivedNow + now - this.received;
			return Promise.resolve(this.data);
		}

		const last = state.samples[state.samples.length - 1];
		this.pending = L.resolveDefault(read(last ? last[0] : 0, state.id || ''), { status: 'error', sensors: [] }).then(data => {
			history.update(state, data);
			this.data = data;
			this.received = performance.now();
			this.receivedNow = state.now;
			this.age = Number.isFinite(data.age_ms) ? data.age_ms : null;
			this.nextRead = this.received + (data.status == 'unsupported' ? 60000
				: this.age != null && this.age < state.step ? state.step - this.age : state.step);
			this.pending = null;
			return data;
		});
		return this.pending;
	},

	render(data) {
		const age = data.age_ms >= 15000 ? Math.floor(data.age_ms / 1000) : 0;
		if (data === this.renderedData && age === this.renderedAge)
			return this.sections;
		this.renderedData = data;
		this.renderedAge = age;

		if (data.status == 'unsupported')
			return this.sections = { cards: [], tabs: [] };

		const sensors = Array.isArray(data.sensors) ? data.sensors : [];
		const channels = this.syncChannels(data);
		const components = this.components;
		const primary = sensors.find(s => s.category == 'cpu') || sensors[0] || null;
		const primaryChannel = primary ? channels.get(primary.id) : null;
		const primaryLabel = primaryChannel && (primaryChannel.numbered || primaryChannel.category !== 'other')
			? primaryChannel.name : null;
		const primaryValue = primaryLabel ? '%s %s'.format(primaryLabel, speed(primary.rpm)) : speed(primary?.rpm);
		const unavailable = _('Fan speed temporarily unavailable');

		const others = sensors
			.filter(s => s !== primary)
			.map(s => '%s\u00a0%s'.format(channelName(channels, components, s), speed(s.rpm).replace(' ', '\u00a0')));
		const sub = [];
		for (let i = 0; i < others.length; i += 2)
			sub.push(others.slice(i, i + 2).join(' · '));
		if (!primary)
			sub.push(_('Fan sensor unavailable'));
		else if (!Number.isFinite(primary.rpm))
			sub.push(unavailable);
		if (age)
			sub.push(_('Reading age: %d seconds').format(age));

		const hasZone = sensors.some(s => s.zone);
		const hasTrips = sensors.some(s => Array.isArray(s.trips) && s.trips.length > 0);
		const hasPwm = sensors.some(s => Number.isFinite(s.pwm));
		let card, tab;
		return this.sections = {
			cards: [{
				id: 'fan', node: () => card ||= charts.kpi({
					icon: 'fan', title: _('Fan'), className: 'dashboard-fan',
					value: [ primaryValue ], sub, stacked: true
				})
			}],
			tabs: [{ id: 'fans', title: _('Fans'), content: () => tab ||= E('div', {}, [
				age ? E('p', {}, [ _('Reading age: %d seconds').format(age) ]) : '',
				data.status == 'partial' ? E('p', {}, [ _('Some fan sensors are unavailable') ]) : '',
				sensors.length ? charts.table({
					head: [
						_('Component'),
						_('Sensor'),
						...(hasZone ? [ _('Zone') ] : []),
						...(hasTrips ? [ _('Trip points') ] : []),
						_('Speed'),
						...(hasPwm ? [ _('PWM') ] : [])
					],
					rows: sensors.map(s => [
						channelName(channels, components, s),
						s.label,
						...(hasZone ? [ s.zone || '—' ] : []),
						...(hasTrips ? [ formatTrips(s.trips) ] : []),
						speed(s.rpm),
						...(hasPwm ? [ Number.isFinite(s.pwm) ? '%d%%'.format(s.pwm) : '—' ] : [])
					])
				}) : charts.empty(unavailable)
			]) }]
		};
	}
});
