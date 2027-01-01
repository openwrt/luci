'use strict';
'require baseclass';
'require network';
'require rpc';

const callDSLMetrics = rpc.declare({
	object: 'dsl',
	method: 'metrics',
	expect: { '': {} }
});

/* Highest "state_num" value of the ubus dsl object that denotes a line
 * without activity: not initialized (0), exception (1), idle (2), silent (3).
 * The values above it denote a line that is being set up. */
const STATE_NUM_SILENT = 3;

const RATE_FORMAT = '%1000.3mb/s';

const icons = {
	modem: '<rect x="3" y="11" width="18" height="7" rx="1.5"/><path d="M6.5 14.5h.01M9.5 14.5h.01M12.5 14.5h.01M17 11V6M7 18v2M17 18v2"/>',
	dslam: '<rect x="5" y="4" width="14" height="15" rx="1"/><path d="M12 4v15M8 8h1.5M8 11h1.5M14.5 8H16M14.5 11H16M3 21h18M7.5 19v2M16.5 19v2"/>',
	up: '<circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/>',
	sync: '<circle cx="12" cy="12" r="10"/><path d="M7.5 12h.01M12 12h.01M16.5 12h.01"/>',
	down: '<circle cx="12" cy="12" r="10"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7"/>'
};

let stylesheetLoaded = false;

function loadStylesheet() {
	if (stylesheetLoaded)
		return;

	stylesheetLoaded = true;

	document.querySelector('head').appendChild(E('link', {
		'rel': 'stylesheet',
		'type': 'text/css',
		'href': L.resource('view/status/css/dsl.css') + (L.env.resource_version ? '?v=' + L.env.resource_version : '')
	}));
}

/* Text is passed to E() in arrays throughout this file: E() inserts array
 * members as text nodes, while a plain string would be parsed as markup. */

/* The icons are decorative; each one is accompanied by its meaning as text */
function renderIcon(name) {
	return E('<svg viewBox="0 0 24 24">%s</svg>'.format(icons[name]), { 'aria-hidden': 'true' });
}

function formatValue(format, val) {
	return (val != null) ? format.format(val) : '-';
}

/* Returns 'up', 'sync' or 'down', or null for a line state that the ubus
 * dsl object does not assign a "state_num" to. */
function lineStatus(dsl) {
	if (dsl.up)
		return 'up';

	if (dsl.state_num == null)
		return null;

	return (dsl.state_num <= STATE_NUM_SILENT) ? 'down' : 'sync';
}

function renderEndpoint(icon, title, detail, far) {
	const content = [ renderIcon(icon), E('strong', [ title ]) ];

	if (detail)
		content.push(E('small', [ detail ]));

	return E('div', { 'class': far ? 'dsl-end dsl-far' : 'dsl-end' }, content);
}

function renderFact(title, value) {
	return E('div', [ E('dt', [ title ]), E('dd', [ value ]) ]);
}

/* The progress bar carries no title attribute: themes differ in where they
 * draw it, so the figures are shown as the regular value of the entry. */
function renderRateFact(title, rate, attainable) {
	const pc = Math.min(100, Math.floor(100 * rate / attainable));
	const fact = renderFact(title, '%s / %s (%d%%)'.format(
		RATE_FORMAT.format(rate), RATE_FORMAT.format(attainable), pc));

	fact.appendChild(E('div', { 'class': 'cbi-progressbar' },
		E('div', { 'style': 'width:%d%%'.format(pc) })));

	return fact;
}

function renderFacts(dsl) {
	const ds = dsl.downstream || {};
	const us = dsl.upstream || {};
	const facts = [
		renderFact(_('Connected for'), '%t'.format(dsl.uptime)),
		renderFact(_('Noise margin'), _('%s down / %s up').format(
			formatValue('%.1f dB', ds.snr),
			formatValue('%.1f dB', us.snr)))
	];

	if (ds.data_rate != null && ds.attndr > 0)
		facts.push(renderRateFact(_('Download speed in use'), ds.data_rate, ds.attndr));

	if (us.data_rate != null && us.attndr > 0)
		facts.push(renderRateFact(_('Upload speed in use'), us.data_rate, us.attndr));

	return E('dl', { 'class': 'dsl-facts' }, facts);
}

function renderLine(dsl) {
	const status = lineStatus(dsl);
	const labels = {
		up: _('Connected'),
		sync: _('Connecting'),
		down: _('Disconnected')
	};
	const ds = dsl.downstream || {};
	const us = dsl.upstream || {};
	const vendor = dsl.atu_c ? dsl.atu_c.vendor : null;
	const middle = [];

	if (status == 'up')
		middle.push(E('div', { 'class': 'dsl-rates' }, [
			E('span', [ '← ', _('Download'), ' ', E('strong', [ formatValue(RATE_FORMAT, ds.data_rate) ]) ]),
			E('span', [ _('Upload'), ' ', E('strong', [ formatValue(RATE_FORMAT, us.data_rate) ]), ' →' ])
		]));

	/* A line state without "state_num" is shown by its name, unclassified */
	middle.push(E('div', { 'class': 'dsl-track' },
		E('span', { 'class': 'dsl-pill' }, status
			? [ renderIcon(status), E('span', [ labels[status] ]) ]
			: [ E('span', [ dsl.state ]) ])));

	if (status == 'up' && dsl.mode)
		middle.push(E('div', { 'class': 'dsl-state' }, [ '%s · %s'.format(dsl.state, dsl.mode) ]));
	else if (status)
		middle.push(E('div', { 'class': 'dsl-state' }, [ dsl.state ]));

	return E('div', { 'class': 'dsl-line dsl-%s'.format(status || 'other') }, [
		renderEndpoint('modem', _('This device'),
			dsl.chipset ? _('%s modem').format(dsl.chipset) : null),
		E('div', { 'class': 'dsl-middle' }, middle),
		renderEndpoint('dslam', _('Provider'),
			(status == 'up' && vendor) ? _('DSLAM (%s)').format(vendor) : null,
			status != 'up')
	]);
}

function renderStatus(dsl) {
	const status = lineStatus(dsl);
	const content = [ renderLine(dsl) ];

	if (status == 'up')
		content.push(renderFacts(dsl));
	else if (status == 'sync')
		content.push(E('div', { 'class': 'dsl-hint' },
			[ _('The modem is negotiating with the provider side.') ]));
	else if (status == 'down')
		content.push(E('div', { 'class': 'dsl-hint' },
			[ _('Check that the DSL cable is plugged into this device and into the wall socket.') ]));

	return content;
}

return baseclass.extend({
	title: _('DSL'),

	load: function() {
		return network.getDSLModemType().then(function(type) {
			if (!type)
				return Promise.reject();

			loadStylesheet();

			return L.resolveDefault(callDSLMetrics(), {});
		});
	},

	render: function(dsl) {
		if (!dsl.state)
			return null;

		return E('div', { 'id': 'dsl_status_table' }, renderStatus(dsl));
	}
});
