'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require uci';
'require ui';

const SOURCE = '/tmp/hotspot-failover/source';
const MEMBER = '/tmp/hotspot-failover/member';

function parse(data) {
	try {
		return JSON.parse(data) || {};
	}
	catch (e) {
		return {};
	}
}

function headline(info) {
	switch (info.source) {
	case 'main':
		return info.proto == 'pppoe' ? _('Main uplink (PPPoE)')
			: info.proto ? _('Main uplink (%s)').format(info.proto) : _('Main uplink');
	case 'hotspot':
		return info.host ? _('%s through %s').format(info.ssid || _('Source'), info.host)
			: info.ssid || _('Source');
	case 'none':
		// What is going on until traffic flows through a source.
		switch (info.phase) {
		case 'joining':
			return _('Internet down: %s joins %s').format(info.host || _('an access point'), info.ssid || _('a source'));
		case 'out_of_range':
			return _('Internet down: no source in range');
		case 'disabled':
			return _('Internet down: no source enabled');
		default:
			return _('Internet down: searching for a source');
		}
	default:
		return _('Unknown: the service is not running');
	}
}

function short(seconds) {
	seconds = Math.max(0, Math.floor(seconds));
	const d = Math.floor(seconds / 86400), h = Math.floor(seconds % 86400 / 3600), m = Math.floor(seconds % 3600 / 60);
	return d ? '%dd %dh'.format(d, h) : h ? '%dh %dm'.format(h, m) : m ? '%dm'.format(m) : '%ds'.format(seconds);
}

function when(timestamp) {
	const date = new Date(timestamp * 1000);
	return '%02d.%02d %02d:%02d'.format(date.getDate(), date.getMonth() + 1, date.getHours(), date.getMinutes());
}

function mbit(value) {
	return value >= 10 ? '%.0f'.format(value) : '%.1f'.format(value);
}

// One line per group, the details of the current source first.
function facts(info) {
	const now = info.now || Math.floor(Date.now() / 1000);
	const current = [];
	if (info.since)
		current.push(_('for %s').format(short(now - info.since)));
	if (info.rate)
		current.push('↓ %s  ↑ %s Mbit/s'.format(mbit(info.rate.down), mbit(info.rate.up)));
	if (info.rtt != null)
		current.push('%.0f ms'.format(info.rtt));
	if (info.source == 'hotspot') {
		if (info.signal)
			current.push('%d dBm'.format(info.signal));
		if (info.bitrate)
			current.push(_('Wi-Fi %d Mbit/s').format(info.bitrate));
		if (info.rx != null)
			current.push(_('%1024.1mB used').format((info.rx || 0) + (info.tx || 0)));
	}
	const history = [ _('Outages: %d').format(info.outages || 0) ];
	if (info.last_outage_start) {
		const end = info.last_outage_end || (info.source != 'main' ? now : null);
		history.push(_('last %s').format(when(info.last_outage_start)) + (end ? ' (%s)'.format(short(end - info.last_outage_start)) : ''));
	}
	if (info.hotspot_seconds)
		history.push(_('on sources %s').format(short(info.hotspot_seconds)));
	return [ current.join(' · '), history.join(' · ') ];
}

// Download as a filled area, upload as a line, time on a source shaded.
function chart(history) {
	const samples = (history || []).filter(item => Array.isArray(item));
	if (samples.length < 2)
		return E('div', { 'style': 'opacity:.6;font-size:.9em;margin:.5em 0' }, _('Collecting data…'));
	const W = 600, H = 80;
	const t0 = samples[0][0], span = Math.max(1, samples[samples.length - 1][0] - t0);
	const max = Math.max(1, ...samples.map(item => Math.max(item[1] || 0, item[2] || 0)));
	const x = t => ((t - t0) / span * W).toFixed(1);
	const y = v => (H - (v || 0) / max * (H - 6)).toFixed(1);
	let bands = '', down = '', up = '';
	samples.forEach((item, i) => {
		const next = samples[i + 1];
		if (item[3] == 'hotspot' && next)
			bands += '<rect x="%s" y="0" width="%s" height="%d" fill="rgba(230,126,34,.15)"/>'.format(x(item[0]), (x(next[0]) - x(item[0])).toFixed(1), H);
		down += (i ? 'L' : 'M') + x(item[0]) + ',' + y(item[1]);
		up += (i ? 'L' : 'M') + x(item[0]) + ',' + y(item[2]);
	});
	const area = down + 'L%s,%dL%s,%dZ'.format(x(samples[samples.length - 1][0]), H, x(t0), H);
	const node = E('div', { 'style': 'position:relative;margin:.6em 0 .2em' });
	node.innerHTML = ('<svg viewBox="0 0 %d %d" preserveAspectRatio="none" style="width:100%%;height:%dpx;display:block;border-bottom:1px solid rgba(128,128,128,.4)">' +
		'%s<path d="%s" fill="rgba(52,152,219,.25)" stroke="none"/><path d="%s" fill="none" stroke="#3498db" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
		'<path d="%s" fill="none" stroke="#e67e22" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>')
		.format(W, H, H, bands, area, down, up);
	node.appendChild(E('div', { 'style': 'position:absolute;top:0;left:.3em;font-size:.8em;opacity:.7' }, [ '%s Mbit/s'.format(mbit(max)) ]));
	return node;
}

// The same badge as the Wi-Fi page: -90 dBm is 0 %, -40 dBm is 100 %.
function render_signal_badge(entry, disabled, outage) {
	const signal = entry?.signal;
	const percent = disabled ? -1 : signal == null ? 0 : Math.max(0, Math.min(100, (signal + 90) * 2));
	let icon = 'signal-075-100', title, value;

	switch (true) {
	case (percent < 0): icon = 'signal-none'; break;
	case (percent == 0): icon = 'signal-000-000'; break;
	case (percent < 25): icon = 'signal-000-025'; break;
	case (percent < 50): icon = 'signal-025-050'; break;
	case (percent < 75): icon = 'signal-050-075'; break;
	}

	if (percent < 0) {
		value = E('em', {}, E('small', {}, [ _('disabled') ]));
		title = _('Source is disabled');
	}
	else if (signal != null) {
		value = `${signal}\xa0${_('dBm')}`;
		title = `${_('Signal')} ${signal} ${_('dBm')}`;
	}
	else {
		value = `---\xa0${_('dBm')}`;
		title = outage ? _('Not in range') : _('Searched only when the internet is down');
	}

	return E('div', { 'class': 'ifacebadge', 'title': title, 'data-signal': signal }, [
		E('img', { 'src': L.resource('icons/%s.svg'.format(icon)) }),
		E('span', {}, [ ' ', value ])
	]);
}

// Sources are searched for only during an outage, so outside one there is
// no signal to show and nothing to say about the range.
function render_source_status(ssid, entry, disabled, outage) {
	let status_text = null;
	if (disabled)
		status_text = E('em', _('Source is disabled'));
	else if ((!entry || entry.signal == null) && !outage)
		status_text = E('em', _('Searched only when the internet is down'));
	else if (!entry || entry.signal == null)
		status_text = E('em', _('Source is not in range'));

	// Pairs are joined by ' | ' and <br> in turn, as on the Wi-Fi page.
	const heard = !disabled && entry?.signal != null;
	return ui.itemlist(E('div'), [
		_('SSID'),          ssid || '?',
		_('Mode'),          'Master', // untranslated, the Wi-Fi page shows the driver's mode name
		_('Access point'),  heard ? entry.host : null,
		_('State'),         heard ? (entry.active ? _('In use') : _('In range')) : null,
		'',                 status_text
	], [ ' | ', E('br') ]);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(fs.read(SOURCE), '{}'),
			L.resolveDefault(fs.read(MEMBER), '{}'),
			uci.load('hotspot_failover')
		]);
	},

	update(info) {
		const [ current, history ] = facts(info);
		this.headline.textContent = headline(info);
		this.current.textContent = current;
		this.history.textContent = history;
		this.chart.replaceChildren(chart(info.history));
		this.sources = info.sources || {};
		this.outage = !!info.source && info.source != 'main';
		this.refreshIndicators();
		if (this.pairing) {
			const left = (info.pairing_until || 0) - (info.now || 0);
			this.pairing.textContent = left > 0
				? _('Access points that register in the next %d min are approved automatically.').format(Math.ceil(left / 60)) : '';
			this.pairing.style.display = left > 0 ? '' : 'none';
		}
	},

	refreshRow(row) {
		const entry = this.sources?.[row.ssid];
		row.badge.replaceChildren(render_signal_badge(entry, row.disabled, this.outage));
		row.stat.replaceChildren(render_source_status(row.ssid, entry, row.disabled, this.outage));
	},

	refreshIndicators() {
		for (const row of Object.values(this.rows || {}))
			this.refreshRow(row);
	},

	render([ data, member_data ]) {
		const enabled = uci.get('hotspot_failover', 'settings', 'enabled') == '1';
		const member = parse(member_data);
		this.headline = E('div', { 'style': 'font-size:1.2em;font-weight:bold;margin:.4em 0 .2em' });
		this.current = E('div');
		this.chart = E('div');
		const legend = E('div', { 'style': 'font-size:.8em;opacity:.7' }, [
			E('span', { 'style': 'color:#3498db' }, '■'), ' ', _('download'), '  ',
			E('span', { 'style': 'color:#e67e22' }, '■'), ' ', _('upload'), '  ',
			E('span', { 'style': 'color:rgba(230,126,34,.5)' }, '■'), ' ', _('source'), '  · ', _('last 15 minutes')
		]);
		this.history = E('div', { 'style': 'font-size:.9em;opacity:.8;margin-top:.4em' });
		this.rows = {};
		const status = E('div', { 'class': 'cbi-section', 'style': 'margin-top:1.5em;margin-bottom:2.5em' }, [ this.headline, this.current, this.chart, legend, this.history ]);
		this.pairing = E('div', { 'style': 'font-size:.9em;margin-top:.4em;display:none' });
		status.appendChild(this.pairing);
		if (enabled) {
			this.update(parse(data));
			poll.add(() => L.resolveDefault(fs.read(SOURCE), '{}').then(data => this.update(parse(data))), 10);
		}

		const m = new form.Map('hotspot_failover', _('Hotspot failover'),
			_('Backup internet over a Wi-Fi hotspot when the main uplink is down. Enable it on the router with the main uplink only, access points with this package join it by themselves.'));

		// Enabled on one device only, the one with the main uplink. The other
		// devices with this package join it by themselves. The switch sits in
		// the title and saves at once, like the buttons of the sources.
		const toggle = E('button', {
			'class': 'cbi-button ' + (enabled ? 'cbi-button-neutral' : 'cbi-button-apply'),
			'title': enabled ? _('Turn hotspot failover off on this device')
				: _('Turn on only on the router with the main uplink. Access points with this package join it by themselves.'),
			'click': ui.createHandlerFn(this, () => {
				uci.set('hotspot_failover', 'settings', 'enabled', enabled ? '0' : '1');
				return uci.save().then(() => ui.changes.apply(false));
			})
		}, enabled ? _('Disable') : _('Enable'));
		// Title and switch share one row. The switch stays outside the heading,
		// so it has the same size as every other button.
		const decorate = node => {
			const title = node.querySelector('h2');
			if (title && enabled)
				title.appendChild(E('span', {
					'title': _('Enabled'),
					'style': 'display:inline-block;width:.45em;height:.45em;border-radius:50%;background:#2ecc40;margin-left:.4em;vertical-align:middle'
				}));
			if (title) {
				const row = E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:1em' });
				title.parentNode.insertBefore(row, title);
				row.appendChild(title);
				row.appendChild(toggle);
			}
			return node;
		};

		let s, o;
		if (!enabled) {
			// An array makes text nodes: the address is never parsed as markup.
			const note = member.coordinator ? E('p', {}, [ !member.enabled
				? _('Waiting for %s to enable hotspot failover.').format(member.coordinator)
				: member.approved ? _('This device is an access point of %s.').format(member.coordinator)
				: _('This device waits for approval on %s.').format(member.coordinator) ]) : null;
			return m.render().then(node => {
				if (note)
					node.appendChild(note);
				return decorate(node);
			});
		}

		// Access points that registered outside the pairing window.
		s = m.section(form.GridSection, 'access_point', _('Access points waiting for approval'));
		s.anonymous = true;
		s.filter = section_id => uci.get('hotspot_failover', section_id, 'approved') != '1';
		s.render = function() {
			return this.cfgsections().length ? form.GridSection.prototype.render.apply(this, arguments) : E([]);
		};
		o = s.option(form.DummyValue, 'host', _('Name'));
		o = s.option(form.DummyValue, 'address', _('Address'));
		o = s.option(form.DummyValue, 'mac', _('MAC address'));
		s.renderRowActions = function(section_id) {
			return E('td', { 'class': 'td cbi-section-table-cell nowrap cbi-section-actions' }, E('div', [
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, () => {
						uci.set('hotspot_failover', section_id, 'approved', '1');
						return this.map.save(null, true).then(() => ui.changes.apply(false));
					})
				}, _('Approve')),
				' ',
				E('button', {
					'class': 'cbi-button cbi-button-remove',
					'click': ui.createHandlerFn(this, () => {
						uci.remove('hotspot_failover', section_id);
						return this.map.save(null, true).then(() => ui.changes.apply(false));
					})
				}, _('Remove'))
			]));
		};

		s = m.section(form.GridSection, 'hotspot', _('Sources'));
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;

		o = s.option(form.Value, 'ssid', _('Hotspot name'), _('The Wi-Fi network name (SSID) of the hotspot'));
		o.rmempty = false;
		o.modalonly = true;

		o = s.option(form.Value, 'key', _('Password'));
		o.password = true;
		o.modalonly = true;
		o.rmempty = false;
		o.datatype = 'wpakey';

		// The table looks like the Wi-Fi page: a signal badge and a status line.
		// Only the nodes are kept. Name and state are read again on every call,
		// so an edit in the modal shows up without a reload.
		const row = section_id => {
			if (!this.rows[section_id])
				this.rows[section_id] = {
					badge: E('div', { 'style': 'text-align:left' }),
					stat: E('div')
				};
			const item = this.rows[section_id];
			item.ssid = uci.get('hotspot_failover', section_id, 'ssid') || '';
			item.disabled = uci.get('hotspot_failover', section_id, 'disabled') == '1';
			this.refreshRow(item);
			return item;
		};

		o = s.option(form.DummyValue, '_badge');
		o.modalonly = false;
		o.textvalue = section_id => row(section_id).badge;

		o = s.option(form.DummyValue, '_stat');
		o.modalonly = false;
		o.textvalue = section_id => row(section_id).stat;

		// One click turns a source on or off and saves it right away.
		s.renderRowActions = function(section_id) {
			const cell = form.GridSection.prototype.renderRowActions.call(this, section_id);
			const off = uci.get('hotspot_failover', section_id, 'disabled') == '1';
			cell.lastChild.insertBefore(E('button', {
				'class': 'cbi-button ' + (off ? 'cbi-button-apply' : 'cbi-button-neutral'),
				'title': off ? _('Use this source during an outage') : _('Do not use this source'),
				'click': ui.createHandlerFn(this, () => {
					uci.set('hotspot_failover', section_id, 'disabled', off ? null : '1');
					return this.map.save(null, true).then(() => ui.changes.apply(false));
				})
			}, off ? _('Enable') : _('Disable')), cell.lastChild.firstChild);
			return cell;
		};

		return m.render().then(node => {
			const first = node.querySelector('.cbi-section');
			first.parentNode.insertBefore(status, first);
			this.refreshIndicators();
			return decorate(node);
		});
	}
});
