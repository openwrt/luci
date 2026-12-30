'use strict';
'require view';
'require rpc';
'require poll';
'require dom';
'require uci';
'require ui';

const callGetStatus = rpc.declare({
	object: 'luci.openvpn',
	method: 'getStatus',
	reject: true
});

/* Names, addresses and states come from the other side of the tunnel. E()
 * inserts a string as HTML, but the strings of an array as text. */
function text(value) {
	return E('span', [ (value != null && value !== '') ? String(value) : '-' ]);
}

function formatBytes(value) {
	return (value != null) ? '%1024mB'.format(value) : '-';
}

function formatTraffic(rx, tx) {
	return _('%s received, %s sent').format(formatBytes(rx), formatBytes(tx));
}

function formatAddress(addr, port) {
	if (!port)
		return addr;

	return (addr.includes(':') ? '[%s]:%d' : '%s:%d').format(addr, port);
}

function formatTime(timestamp) {
	const sys = uci.get('system', '@system[0]');
	let zn = sys?.zonename?.replaceAll(' ', '_') || 'UTC';

	/* this browser may not know the zone */
	try { new Intl.DateTimeFormat(undefined, { timeZone: zn }); } catch (e) { zn = 'UTC'; }

	return new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: (!sys?.clock_timestyle) ? 'long' : 'full',
		hourCycle: (!sys?.clock_hourcycle) ? undefined : sys.clock_hourcycle,
		timeZone: zn,
	}).format(new Date(timestamp * 1000));
}

function formatAge(seconds) {
	if (seconds < 60)
		return _('%ds ago').format(seconds);
	else if (seconds < 3600)
		return _('%dm ago').format(seconds / 60);
	else if (seconds < 86401)
		return _('%dh ago').format(seconds / 3600);

	return _('over a day ago');
}

function renderDetails(iface, now) {
	const rows = [];

	function add(title, value) {
		rows.push(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, [ title ]),
			E('td', { 'class': 'td left' }, [ text(value) ])
		]));
	}

	if (!iface.up) {
		add(_('State'), iface.pending ? _('Starting') : _('Stopped'));

		return E('table', { 'class': 'table' }, rows);
	}

	if (iface.role)
		add(_('Role'), (iface.role == 'server') ? _('Server') : _('Client or point-to-point'));

	add(_('State'), iface.state ?? _('Running'));

	/* the clock may have been set after the connection */
	const connected = (iface.state == 'CONNECTED') ? Math.max(0, now - iface.since) : iface.uptime;

	add(_('Uptime'), '%t'.format(Math.min(iface.uptime, connected)));
	add(_('Device'), iface.device);

	if (iface.remote)
		add(_('Remote address'), formatAddress(iface.remote, iface.port));

	if (iface.local_addr)
		add(_('Local address'), formatAddress(iface.local_addr, iface.local_port));

	add(_('Tunnel addresses'), [ ...iface.addr4, ...iface.addr6 ].join(', '));

	if (iface.dco != null)
		add(_('Data channel offload'), iface.dco ? _('Yes') : _('No'));

	add(_('Tunnel traffic'), formatTraffic(iface.rx, iface.tx));

	if (iface.link_rx != null)
		add(_('Transport traffic'), formatTraffic(iface.link_rx, iface.link_tx));

	if (iface.mgmt_failed)
		add(_('Management interface'), _('No answer, it may be in use by another program'));

	/* the status file is empty at first, and the user can choose another one */
	add(_('OpenVPN status'), iface.role
		? _('Updated %s').format(formatAge(Math.max(0, now - iface.updated)))
		: _('Not available'));

	return E('table', { 'class': 'table' }, rows);
}

function renderClients(name, clients) {
	const table = new ui.Table([
		_('Common Name'),
		_('Real Address'),
		_('Virtual IPv4'),
		_('Virtual IPv6'),
		_('Data Received'),
		_('Data Transmitted'),
		_('Connected Since'),
		_('Cipher')
	], { id: 'clients-' + name });

	table.update(clients.map(client => [
		text(client.cn),
		text(client.real),
		text(client.vaddr4),
		text(client.vaddr6),
		[ client.rx, text(formatBytes(client.rx)) ],
		[ client.tx, text(formatBytes(client.tx)) ],
		/* status version 1 has a date here instead of a timestamp */
		(typeof(client.since) == 'number') ? [ client.since, text(formatTime(client.since)) ] : text(client.since),
		text(client.cipher)
	]), E('em', [ _('No clients connected') ]));

	return table.render();
}

return view.extend({
	load() {
		return Promise.all([
			callGetStatus(),
			uci.load('system')
		]);
	},

	renderStatus(status) {
		const names = Object.keys(status.interfaces).sort(L.naturalCompare);
		const res = [ E('h2', [ _('OpenVPN Status') ]) ];

		for (const name of names) {
			const iface = status.interfaces[name];

			res.push(E('h3', [ name ]), renderDetails(iface, status.now));

			if (iface.clients)
				res.push(renderClients(name, iface.clients));
		}

		if (!names.length)
			res.push(E('p', { 'class': 'center', 'style': 'margin-top:5em' }, [
				E('em', [ _('No OpenVPN interfaces configured.') ])
			]));

		return E([], res);
	},

	render(data) {
		poll.add(() => callGetStatus().then(status => {
			dom.content(document.querySelector('#view'), this.renderStatus(status));
		}), 5);

		return this.renderStatus(data[0]);
	},

	handleReset: null,
	handleSaveApply: null,
	handleSave: null
});
