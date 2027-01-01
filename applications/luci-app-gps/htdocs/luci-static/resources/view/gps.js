'use strict';
'require view';
'require poll';
'require rpc';
'require dom';

const callGpsStatus = rpc.declare({
	object: 'gpsdui',
	method: 'status',
	expect: { }
});

// gpsd gnssid values, see gpsd_json(5)
const constellations = {
	0: [ 'GPS', '#1f77b4' ],
	1: [ 'SBAS', '#7f7f7f' ],
	2: [ 'Galileo', '#2ca02c' ],
	3: [ 'BeiDou', '#d62728' ],
	4: [ 'IMES', '#8c564b' ],
	5: [ 'QZSS', '#9467bd' ],
	6: [ 'GLONASS', '#ff7f0e' ],
	7: [ 'NavIC', '#17becf' ]
};

function constellation(gnssid) {
	return constellations[gnssid] ?? [ _('Unknown'), '#999999' ];
}

function num(v, digits, unit) {
	if (v == null || isNaN(v))
		return '-';

	return (+v).toFixed(digits) + (unit ? (unit == '°' ? '' : ' ') + unit : '');
}

function dms(v, pos, neg) {
	if (v == null || isNaN(v))
		return '-';

	const a = Math.abs(v);
	const d = Math.floor(a);
	const mf = (a - d) * 60;
	const m = Math.floor(mf);
	const s = (mf - m) * 60;

	return '%d° %02d\' %06.3f" %s'.format(d, m, s, v < 0 ? neg : pos);
}

// A plain link: the position only leaves the router when the user clicks it.
function mapLink(t) {
	if (t.lat == null || t.lon == null || (t.mode ?? 0) < 2)
		return '-';

	const lat = (+t.lat).toFixed(6);
	const lon = (+t.lon).toFixed(6);

	return E('a', {
		'href': 'https://www.openstreetmap.org/?mlat=%s&mlon=%s#map=17/%s/%s'.format(lat, lon, lat, lon),
		'target': '_blank',
		'rel': 'noopener noreferrer'
	}, [ _('View on OpenStreetMap') ]);
}

function fixMode(mode) {
	switch (mode) {
	case 2: return _('2D fix', 'GNSS position fix type');
	case 3: return _('3D fix', 'GNSS position fix type');
	case 1: return _('No fix', 'GNSS position fix type');
	default: return _('Unknown');
	}
}

function kvTable(rows) {
	return E('table', { 'class': 'table' }, rows.map(([ label, value ]) =>
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, [ label ]),
			E('td', { 'class': 'td left' }, [ value ])
		])
	));
}

function section(title, content) {
	return E('div', { 'class': 'cbi-section' }, [ E('h3', {}, [ title ]), content ]);
}

// gpsd reports 0 for satellites that are predicted but not tracked.
function snrBar(ss) {
	if (!ss)
		return '-';

	const pct = Math.min(Math.max(ss, 0), 50) * 2;
	const color = ss >= 35 ? '#2ca02c' : (ss >= 25 ? '#ffbf00' : '#d62728');

	return E('div', { 'style': 'display:flex;align-items:center;gap:.5em' }, [
		E('div', { 'style': 'flex:0 0 6em;height:.8em;background:rgba(127,127,127,.25);border-radius:2px' }, [
			E('div', { 'style': 'height:100%%;width:%d%%;background:%s;border-radius:2px'.format(pct, color) })
		]),
		E('span', {}, [ num(ss, 0, 'dB-Hz') ])
	]);
}

// Polar plot: centre = zenith, rim = horizon, north up, azimuth clockwise.
function skyPlot(sats) {
	const size = 300, c = size / 2, rmax = c - 20;
	let svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" style="width:100%%;max-width:%dpx">'.format(size, size, size);

	svg += '<g fill="none" stroke="currentColor" stroke-opacity=".3">';
	for (const el of [ 0, 30, 60 ])
		svg += '<circle cx="%d" cy="%d" r="%.1f"/>'.format(c, c, rmax * (90 - el) / 90);
	svg += '<line x1="%d" y1="%d" x2="%d" y2="%d"/>'.format(c, c - rmax, c, c + rmax);
	svg += '<line x1="%d" y1="%d" x2="%d" y2="%d"/>'.format(c - rmax, c, c + rmax, c);
	svg += '</g><g fill="currentColor" font-size="12" text-anchor="middle">';
	svg += '<text x="%d" y="12">N</text><text x="%d" y="%d">S</text>'.format(c, c, size - 2);
	svg += '<text x="%d" y="%d">W</text><text x="%d" y="%d">E</text></g>'.format(8, c + 4, size - 8, c + 4);

	for (const s of sats) {
		if (s.el == null || s.az == null || s.el < 0)
			continue;

		const r = rmax * (90 - s.el) / 90;
		const a = s.az * Math.PI / 180;
		const x = c + r * Math.sin(a);
		const y = c - r * Math.cos(a);
		const [ name, color ] = constellation(s.gnssid);
		const id = s.svid ?? s.PRN;

		svg += '<circle cx="%.1f" cy="%.1f" r="7" stroke="%s" stroke-width="2" fill="%s"><title>%s %d: el %d°, az %d°, %s dB-Hz%s</title></circle>'.format(
			x, y, color, s.used ? color : 'none', name, id, s.el, s.az, s.ss || '-', s.used ? ', ' + _('used', 'satellite is used in the position fix') : '');
		svg += '<text x="%.1f" y="%.1f" font-size="9" text-anchor="middle" fill="currentColor">%d</text>'.format(x, y - 10, id);
	}

	svg += '</svg>';

	const legend = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:1em;margin-top:.5em' },
		Object.values(constellations).map(([ name, color ]) => E('span', {}, [
			E('span', { 'style': 'display:inline-block;width:.8em;height:.8em;border-radius:50%%;background:%s;margin-right:.3em'.format(color) }),
			name
		])).concat([ E('em', {}, [ _('Filled = used in fix', 'sky plot legend: filled dots are satellites used in the position fix') ]) ]));

	const box = E('div', { 'style': 'max-width:320px' });
	box.innerHTML = svg;

	return E('div', {}, [ box, legend ]);
}

function renderStatus(st) {
	if (!st?.running)
		return E('div', { 'class': 'cbi-section' }, [
			E('p', { 'class': 'alert-message warning' }, [ _('No data from gpsd. Is the gpsd service running?') ])
		]);

	const t = st.tpv ?? {}, sky = st.sky ?? {}, g = st.gst ?? {}, sats = sky.satellites ?? [];
	const dev = st.devices?.[0] ?? {};

	const fix = kvTable([
		[ _('Fix', 'GNSS position fix type: none, 2D or 3D'), fixMode(t.mode) + (t.status ? ' (' + _('status') + ' ' + t.status + ')' : '') ],
		[ _('Time (UTC)'), t.time ?? '-' ],
		[ _('Latitude'), t.lat != null ? '%s (%.7f)'.format(dms(t.lat, 'N', 'S'), t.lat) : '-' ],
		[ _('Longitude'), t.lon != null ? '%s (%.7f)'.format(dms(t.lon, 'E', 'W'), t.lon) : '-' ],
		[ _('Map'), mapLink(t) ],
		[ _('Altitude (MSL / ellipsoid)'), '%s / %s'.format(num(t.altMSL, 1, 'm'), num(t.altHAE, 1, 'm')) ],
		[ _('Geoid separation', 'height of the geoid (mean sea level) above the WGS 84 ellipsoid'), num(t.geoidSep, 1, 'm') ],
		[ _('Speed', 'ground speed of the receiver'), t.speed != null ? '%s (%s)'.format(num(t.speed, 2, 'm/s'), num(t.speed * 3.6, 1, 'km/h')) : '-' ],
		[ _('Course (true / magnetic)', 'direction of travel relative to true north and to magnetic north'), '%s / %s'.format(num(t.track, 1, '°'), num(t.magtrack, 1, '°')) ],
		[ _('Magnetic variation', 'angle between true north and magnetic north'), num(t.magvar, 1, '°') ],
		[ _('Climb'), num(t.climb, 2, 'm/s') ]
	]);

	const quality = kvTable([
		[ _('Satellites used / visible', 'number of satellites used in the fix / number in view'), '%s / %s'.format(sky.uSat ?? '-', sky.nSat ?? sats.length) ],
		[ _('DOP (H / V / P)', 'GNSS dilution of precision: horizontal / vertical / position; lower is better'), '%s / %s / %s'.format(num(sky.hdop, 2), num(sky.vdop, 2), num(sky.pdop, 2)) ],
		[ _('DOP (T / G / X / Y)', 'GNSS dilution of precision: time / geometric / east-west / north-south; lower is better'), '%s / %s / %s / %s'.format(num(sky.tdop, 2), num(sky.gdop, 2), num(sky.xdop, 2), num(sky.ydop, 2)) ],
		[ _('Estimated error (horizontal / vertical / 3D)', 'gpsd estimates of the position error'), '%s / %s / %s'.format(num(t.eph, 1, 'm'), num(t.epv, 1, 'm'), num(t.sep, 1, 'm')) ],
		[ _('Estimated error (lat / lon / time)', 'gpsd estimates of the latitude, longitude and time error'), '%s / %s / %s'.format(num(t.epy, 1, 'm'), num(t.epx, 1, 'm'), num(t.ept, 3, 's')) ],
		[ _('GST RMS / ellipse (major / minor / orientation)', 'NMEA GST: RMS of the range residuals and the error ellipse axes and orientation'), '%s / %s / %s / %s'.format(num(g.rms, 1, 'm'), num(g.major, 1, 'm'), num(g.minor, 1, 'm'), num(g.orient, 1, '°')) ],
		[ _('GST error (lat / lon / alt)', 'NMEA GST: standard deviation of the latitude, longitude and altitude error'), '%s / %s / %s'.format(num(g.lat, 1, 'm'), num(g.lon, 1, 'm'), num(g.alt, 1, 'm')) ]
	]);

	const satTable = E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, [ _('System') ]),
			E('th', { 'class': 'th' }, [ _('SVID', 'GNSS satellite ID within its constellation') ]),
			E('th', { 'class': 'th' }, [ _('PRN', 'GNSS satellite pseudo-random noise code number') ]),
			E('th', { 'class': 'th' }, [ _('Elevation', 'satellite angle above the horizon') ]),
			E('th', { 'class': 'th' }, [ _('Azimuth', 'satellite compass direction') ]),
			E('th', { 'class': 'th' }, [ _('Signal', 'satellite signal-to-noise ratio in dB-Hz') ]),
			E('th', { 'class': 'th' }, [ _('Used', 'table column: satellite is used in the position fix') ])
		])
	]);

	cbi_update_table(satTable, sats.slice()
		.sort((a, b) => (a.gnssid - b.gnssid) || (a.svid - b.svid))
		.map(s => [
			constellation(s.gnssid)[0],
			s.svid ?? '-',
			s.PRN ?? '-',
			num(s.el, 0, '°'),
			num(s.az, 0, '°'),
			snrBar(s.ss),
			s.used ? _('yes') : _('no')
		]), E('em', {}, [ _('No satellites in view') ]));

	const receiver = kvTable([
		[ _('Device'), dev.path ?? '-' ],
		[ _('Driver', 'gpsd driver used for the receiver'), dev.driver ?? '-' ],
		[ _('Speed', 'serial line speed of the receiver connection'), dev.bps ? '%d bps, 8%s%d'.format(dev.bps, dev.parity ?? 'N', dev.stopbits ?? 1) : '-' ],
		[ _('Report cycle', 'gpsd: interval between receiver reports'), num(dev.cycle, 2, 's') ],
		[ _('Activated'), dev.activated ?? '-' ],
		[ _('gpsd version'), st.version ?? '-' ],
		[ _('NMEA sentences', 'NMEA 0183 message types received from the receiver'), st.nmea?.sentences?.length ? st.nmea.sentences.join(' ') : '-' ]
	]);

	const nodes = [
		section(_('Position'), fix),
		section(_('Accuracy'), quality),
		section(_('Sky view'), skyPlot(sats)),
		section(_('Satellites'), satTable),
		section(_('Receiver'), receiver)
	];

	if (st.chrony) {
		const trk = st.chrony.tracking ?? {};
		const rows = (st.chrony.sources ?? [])
			.filter(s => s.mode == '#')
			.map(s => [
				_('Reference clock %s', 'chrony reference clock such as GPS; %s is its name').format(s.name),
				_('state %s, reach %s, offset %s, error %s', 'chrony source status: state flag, reach = octal bitmask of the last 8 polls, offset and estimated error').format(s.state, s.reach,
					num(s.offset * 1000, 3, 'ms'), num(s.error * 1000, 3, 'ms'))
			]);

		rows.push([ _('System clock synchronised to', 'chrony: the time source the system clock currently follows'), _('%s (stratum %s)', 'chrony: time source name and its stratum, the number of hops from a reference clock (1 = directly attached to one)').format(trk.ref_name ?? '-', trk.stratum ?? '-') ]);
		rows.push([ _('System clock offset', 'chrony: difference between the system clock and the time source'), num(trk.system_offset * 1000, 3, 'ms') ]);
		nodes.push(section(_('Time synchronisation (chrony)'), kvTable(rows)));
	}

	if (st.nmea?.lines?.length)
		nodes.push(E('div', { 'class': 'cbi-section' }, [
			E('details', {}, [
				E('summary', {}, [ _('Raw NMEA (last %d lines)').format(st.nmea.lines.length) ]),
				E('pre', { 'style': 'white-space:pre;overflow:auto;max-height:30em' }, [ st.nmea.lines.join('\n') ])
			])
		]));

	return E('div', {}, nodes);
}

return view.extend({
	load() {
		return callGpsStatus();
	},

	render(st) {
		const container = E('div', {}, [ renderStatus(st) ]);

		poll.add(() => callGpsStatus().then((data) => {
			// keep the raw NMEA panel open across refreshes
			const open = container.querySelector('details[open]') != null;

			dom.content(container, renderStatus(data));

			if (open)
				container.querySelector('details')?.setAttribute('open', '');
		}), 3);

		return E('div', {}, [
			E('h2', {}, [ _('GPS') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('Live GNSS receiver status from gpsd.') ]),
			container
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
