// AmneziaWG modifications: Copyright (C) 2026 Karen Khachatryan <karen0734@gmail.com>
'use strict';
'require view';
'require rpc';
'require poll';
'require dom';
'require uci';
'require ui';


var callGetAwgInstances = rpc.declare({
	object: 'luci.amneziawg',
	method: 'getAwgInstances'
});

var callGetUnixtime = rpc.declare({
	object: 'luci',
	method: 'getUnixtime',
	expect: { result: 0 }
});

function timestampToStr(timestamp, unixtime) {
	if (timestamp < 1)
		return _('Never', 'No AmneziaWG peer handshake yet');

	if (unixtime < 1)
		return _('Unknown');

	var seconds = Math.max(0, unixtime - timestamp);
	var ago;

	if (seconds < 60)
		ago = _('%ds ago').format(seconds);
	else if (seconds < 3600)
		ago = _('%dm ago').format(seconds / 60);
	else if (seconds < 86401)
		ago = _('%dh ago').format(seconds / 3600);
	else
		ago = _('over a day ago');

	const date = new Date(timestamp * 1000);
	const sys = uci.get('system', '@system[0]');
	let zn = sys?.zonename?.replaceAll(' ', '_') || 'UTC';

	/* this browser may not know the zone */
	try { new Intl.DateTimeFormat(undefined, { timeZone: zn }); } catch (e) { zn = 'UTC'; }

	return new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: (!sys?.clock_timestyle) ? 'long' : 'full',
		hourCycle: (!sys?.clock_hourcycle) ? undefined : sys.clock_hourcycle,
		timeZone: zn,
	}).format(date) + ' (' + ago + ')';
}

function handleInterfaceDetails(iface) {
	ui.showModal(_('Instance Details'), [
		ui.itemlist(E([]), [
			_('Name'), iface.name,
			_('Public Key'), E('code', [ iface.public_key ]),
			_('Listen Port'), iface.listen_port,
			_('Firewall Mark'), iface.fwmark != 'off' ? iface.fwmark : E('em', _('none')),
			_('Jc'), iface.jc,
			_('Jmin'), iface.jmin,
			_('Jmax'), iface.jmax,
			_('S1'), iface.s1,
			_('S2'), iface.s2,
			_('S3'), iface.s3,
			_('S4'), iface.s4,
			_('H1'), iface.h1,
			_('H2'), iface.h2,
			_('H3'), iface.h3,
			_('H4'), iface.h4,
			_('I1'), iface.i1,
			_('I2'), iface.i2,
			_('I3'), iface.i3,
			_('I4'), iface.i4,
			_('I5'), iface.i5,
			_('HeaderProtectionKey'), iface.header_protection_key == '(hidden)' ? E('em', _('configured')) : E('em', _('none')),
			_('ContentPaddingAddition'), iface.content_padding_addition,
			_('RekeyAfterTime'), iface.rekey_after_time,
			_('RekeyTimeout'), iface.rekey_timeout,
			_('RejectAfterTime'), iface.reject_after_time,
			_('KeepaliveTimeout'), iface.keepalive_timeout,
			_('MaxHandshakeAttempts'), iface.max_handshake_attempts,
			_('RandomTrailers'), iface.random_trailers,
			_('DisableCookies'), iface.disable_cookies,
		]),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn cbi-button',
				'click': ui.hideModal
			}, [ _('Dismiss') ])
		])
	]);
}

function handlePeerDetails(peer, unixtime) {
	ui.showModal(_('Peer Details'), [
		ui.itemlist(E([]), [
			_('Description'), peer.name,
			_('Public Key'), E('code', [ peer.public_key ]),
			_('Endpoint'), peer.endpoint,
			_('Allowed IPs'), (Array.isArray(peer.allowed_ips) && peer.allowed_ips.length) ? peer.allowed_ips.join(', ') : E('em', _('none')),
			_('Received Data'), '%1024mB'.format(peer.transfer_rx),
			_('Transmitted Data'), '%1024mB'.format(peer.transfer_tx),
			_('Latest Handshake'), timestampToStr(+peer.latest_handshake, unixtime),
			_('Keep-Alive'), (peer.persistent_keepalive != 'off') ? _('every %s seconds', 'AmneziaWG keep alive interval').format(peer.persistent_keepalive) : E('em', _('none')),
		]),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn cbi-button',
				'click': ui.hideModal
			}, [ _('Dismiss') ])
		])
	]);
}

function renderPeerTable(instanceName, peers, unixtime) {
	var t = new ui.Table(
		[
			_('Peer'),
			_('Endpoint'),
			_('Data Received'),
			_('Data Transmitted'),
			_('Latest Handshake')
		],
		{
			id: 'peers-' + instanceName
		},
		E('em', [
			_('No peers connected')
		])
	);

	t.update(peers.map(function(peer) {
		return [
			[
				peer.name || '',
				E('div', {
					'style': 'cursor:pointer',
					'click': ui.createHandlerFn(this, handlePeerDetails, peer, unixtime)
				}, [
					E('p', [
						peer.name ? E('span', [ peer.name ]) : E('em', [ _('Untitled peer') ])
					]),
					E('span', {
						'class': 'ifacebadge hide-sm',
						'data-tooltip': _('Public key: %h', 'Tooltip displaying full AmneziaWG peer public key').format(peer.public_key)
					}, [
						E('code', [ peer.public_key.replace(/^(.{5}).+(.{6})$/, '$1…$2') ])
					])
				])
			],
			peer.endpoint,
			[ +peer.transfer_rx, '%1024mB'.format(+peer.transfer_rx) ],
			[ +peer.transfer_tx, '%1024mB'.format(+peer.transfer_tx) ],
			[ +peer.latest_handshake, timestampToStr(+peer.latest_handshake, unixtime) ]
		];
	}));

	return t.render();
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('system'),
		])
	},

	renderIfaces: function(ifaces, unixtime) {
		var res = [
			E('h2', [ _('AmneziaWG Status') ])
		];

		for (var instanceName in ifaces) {
			res.push(
				E('h3', [ _('Instance "%h"', 'AmneziaWG instance heading').format(instanceName) ]),
				E('p', {
					'style': 'cursor:pointer',
					'click': ui.createHandlerFn(this, handleInterfaceDetails, ifaces[instanceName])
				}, [
					E('span', { 'class': 'ifacebadge' }, [
						E('img', { 'src': L.resource('icons', 'amneziawg.svg'), 'style': 'width:32px;height:32px' }),
						'\xa0',
						instanceName
					]),
					E('span', { 'style': 'opacity:.8' }, [
						' · ',
						_('Port %d', 'AmneziaWG listen port').format(ifaces[instanceName].listen_port),
						' · ',
						E('code', { 'click': '' }, [ ifaces[instanceName].public_key ])
					])
				]),
				renderPeerTable(instanceName, ifaces[instanceName].peers, unixtime)
			);
		}

		if (res.length == 1)
			res.push(E('p', { 'class': 'center', 'style': 'margin-top:5em' }, [
				E('em', [ _('No AmneziaWG interfaces configured.') ])
			]));

		return E([], res);
	},

	render: function() {
		poll.add(L.bind(function() {
			return Promise.all([
				callGetAwgInstances(),
				L.resolveDefault(callGetUnixtime(), 0)
			]).then(L.bind(function(result) {
				var ifaces = result[0];
				var unixtime = result[1];

				dom.content(
					document.querySelector('#view'),
					this.renderIfaces(ifaces, unixtime)
				);
			}, this));
		}, this), 5);

		return E([], [
			E('h2', [ _('AmneziaWG Status') ]),
			E('p', { 'class': 'center', 'style': 'margin-top:5em' }, [
				E('em', [ _('Loading data…') ])
			])
		]);
	},

	handleReset: null,
	handleSaveApply: null,
	handleSave: null
});
