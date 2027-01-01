'use strict';
'require view';
'require dom';
'require form';
'require fs';
'require network';
'require poll';
'require rpc';
'require tools.widgets as widgets';
'require uci';
'require ui';

const getPackages = rpc.declare({
	object: 'rpc-sys',
	method: 'packagelist',
	params: ['all'],
	expect: { packages: {} }
});

function isRunning() {
	return fs.exec('/etc/init.d/mdns-gate', ['running'])
		.then((res) => res.code === 0)
		.catch(() => null);
}

const css = `
#mdns-gate-status {
	--mdns-gate-ok: #1f8a5f;
	--mdns-gate-muted: GrayText;
	display: grid;
	gap: .75em;
	grid-template-columns: repeat(auto-fit, minmax(min(12em, 100%), 1fr));
	margin-bottom: .75em;
}
@media (prefers-color-scheme: dark) {
	#mdns-gate-status { --mdns-gate-ok: #63c79b; }
}
#mdns-gate-status .mdns-gate-card {
	background: rgba(128,128,128,.07);
	border: 1px solid rgba(128,128,128,.28);
	border-radius: 8px;
	padding: .7em .9em;
	min-width: 0;
	overflow-wrap: break-word;
}
#mdns-gate-status .mdns-gate-label { font-size: .85em; color: var(--mdns-gate-muted); margin-bottom: .3em; }
#mdns-gate-status .mdns-gate-value { font-size: 1.5em; line-height: 1.3; }
#mdns-gate-status .mdns-gate-sub { font-size: .8em; color: var(--mdns-gate-muted); }
#mdns-gate-status .mdns-gate-state { display: flex; align-items: center; gap: .5em; }
#mdns-gate-status .mdns-gate-dot {
	width: .6em;
	height: .6em;
	border-radius: 50%;
	flex: 0 0 auto;
	background: var(--mdns-gate-muted);
}
#mdns-gate-status .mdns-gate-dot-ok { background: var(--mdns-gate-ok); }
`;

function card(label, value, attrs, sub) {
	return E('div', { 'class': 'mdns-gate-card' }, [
		E('div', { 'class': 'mdns-gate-label' }, [label]),
		E('div', Object.assign({ 'class': 'mdns-gate-value' }, attrs), value),
		sub ? E('div', { 'class': 'mdns-gate-sub' }, [sub]) : ''
	]);
}

function renderState(running) {
	return E('div', { 'class': 'mdns-gate-state' }, [
		E('span', { 'class': running ? 'mdns-gate-dot mdns-gate-dot-ok' : 'mdns-gate-dot' }),
		E('span', {}, [running == null ? _('unknown') : running ? _('running') : _('stopped')])
	]);
}

// The device of every network, resolved in the same way as the init script does it.
function renderNetworks(networks, option) {
	const names = L.toArray(uci.get('mdns-gate', 'global', option));

	if (!names.length)
		return [E('div', {}, ['-'])];

	return names.map((name) => {
		const net = networks.find((n) => n.getName() === name);
		const dev = (net && net.isUp()) ? net.getL3Device() : null;

		return E('div', {}, [
			name, ' ',
			E('span', { 'class': 'mdns-gate-sub' }, [dev ? dev.getName() : _('not available')])
		]);
	});
}

function updateState() {
	return isRunning().then((running) => {
		const el = document.getElementById('mdns-gate-state');

		if (el)
			dom.content(el, renderState(running));

		return running;
	});
}

function restart() {
	return fs.exec('/etc/init.d/mdns-gate', ['restart']).then((res) => {
		if (res.code !== 0)
			throw new Error((res.stderr || '').trim() || _('exit code %d').format(res.code));
	});
}

return view.extend({
	load: function () {
		return Promise.all([
			isRunning(),
			network.getNetworks(),
			uci.load('mdns-gate'),
			L.resolveDefault(getPackages(true), {})
		]);
	},

	// Applied changes only reach a running service, a stopped one has to be started.
	handleRestart: function (m) {
		return m.save(null, true)
			.then(() => Promise.all([uci.changes(), isRunning()]))
			.then(([changes, running]) => {
				const pending = Object.keys(changes || {}).length > 0;

				if (pending && running) {
					ui.changes.apply();
					return;
				}

				return (pending ? uci.apply() : Promise.resolve()).then(() => {
					if (pending)
						ui.changes.setIndicator(0);

					return restart();
				});
			})
			.then(updateState)
			.catch((e) => {
				ui.addNotification(null, E('p', {}, [
					_('Restart failed: %s').format(e ? e.message || e : _('invalid settings'))
				]), 'error');
			});
	},

	// The init script reports an error if there is nothing to stop, only the result counts.
	handleStop: function () {
		return L.resolveDefault(fs.exec('/etc/init.d/mdns-gate', ['stop']))
			.then(updateState)
			.then((running) => {
				if (running !== false)
					ui.addNotification(null, E('p', {}, [_('Stop failed')]), 'error');
			});
	},

	render: function ([running, networks, , packages]) {
		const readonly = L.hasViewPermission() === false || null;

		let m, s, o;

		m = new form.Map('mdns-gate', _('mDNS Gate'),
			_('Directional mDNS reflector: clients find services in other networks, but not the other way round. For further information please check the %s.')
				.format(`<a href="https://github.com/openwrt/packages/blob/master/net/mdns-gate/README.md" target="_blank" rel="noreferrer noopener">${_('online documentation')}</a>`));

		s = m.section(form.NamedSection, 'global', 'mdns-gate');
		s.render = () => E('div', { 'class': 'cbi-section' }, [
			E('style', { 'type': 'text/css' }, [css]),
			E('div', { 'id': 'mdns-gate-status' }, [
				card(_('Service'), [renderState(running)], { 'id': 'mdns-gate-state' },
					'%s: %s / %s'.format(_('Version'), packages['luci-app-mdns-gate'] || _('n/a'), packages['mdns-gate'] || _('n/a'))),
				card(_('Client Networks'), renderNetworks(networks, 'client')),
				card(_('Service Networks'), renderNetworks(networks, 'service'))
			])
		]);

		s = m.section(form.NamedSection, 'global', 'mdns-gate', _('Settings'));

		o = s.option(form.Flag, 'enabled', _('Enabled'),
			_('Enable the mdns-gate service.'));
		o.rmempty = false;

		o = s.option(widgets.NetworkSelect, 'client', _('Client Networks'),
			_('Networks which look for services, e.g. the LAN with your phones and notebooks.'));
		o.multiple = true;
		o.nocreate = true;
		o.keepunknown = true;
		o.createlabel = _('not available');
		o.rmempty = false;

		o = s.option(widgets.NetworkSelect, 'service', _('Service Networks'),
			_('Networks which offer services, e.g. an IoT network with your speakers and printers.'));
		o.multiple = true;
		o.nocreate = true;
		o.keepunknown = true;
		o.createlabel = _('not available');
		o.rmempty = false;

		o = s.option(form.DynamicList, 'filter', _('Service Filter'),
			_('Only forward these service types, leave it empty to forward all services.') + '<br />' +
			_('Many apps need more than one type.'));
		o.placeholder = _('all services');
		o.value('_airplay._tcp', '_airplay._tcp (AirPlay)');
		o.value('_raop._tcp', '_raop._tcp (AirPlay Audio)');
		o.value('_googlecast._tcp', '_googlecast._tcp (Google Cast)');
		o.value('_spotify-connect._tcp', '_spotify-connect._tcp (Spotify Connect)');
		o.value('_sonos._tcp', '_sonos._tcp (Sonos)');
		o.value('_heos-audio._tcp', '_heos-audio._tcp (HEOS)');
		o.value('_linkplay._tcp', '_linkplay._tcp (LinkPlay, WiiM)');
		o.value('_androidtvremote2._tcp', '_androidtvremote2._tcp (Android TV)');
		o.value('_ipp._tcp', '_ipp._tcp (IPP)');
		o.value('_ipps._tcp', '_ipps._tcp (IPP over TLS)');
		o.value('_uscan._tcp', '_uscan._tcp (AirScan)');
		o.value('_hap._tcp', '_hap._tcp (HomeKit)');
		o.value('_matter._tcp', '_matter._tcp (Matter)');
		o.value('_matterc._udp', '_matterc._udp (Matter Commissioning)');
		o.value('_hue._tcp', '_hue._tcp (Philips Hue)');
		o.value('_shelly._tcp', '_shelly._tcp (Shelly)');
		o.value('_esphomelib._tcp', '_esphomelib._tcp (ESPHome)');
		o.validate = (section_id, value) => !value || /^_[A-Za-z0-9_-]+\._(tcp|udp)(\.local\.?)?$/.test(value) ||
			_('Expecting: a service type like %s').format('_ipp._tcp');

		o = s.option(form.Flag, 'firewall', _('Firewall Rules'),
			_('Add dynamic firewall rules to accept mDNS (UDP port 5353) from the zones of these networks, they only exist while the service is running.') + '<br />' +
			_('Connections from the client to the service networks still have to be allowed in the firewall settings.'));

		s = m.section(form.NamedSection, 'global', 'mdns-gate');
		s.render = () => E('div', { 'class': 'cbi-page-actions' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-negative important',
				'style': 'float:none;margin-right:.4em;',
				'disabled': readonly,
				'click': ui.createHandlerFn(this, 'handleStop')
			}, [_('Stop')]),
			E('button', {
				'class': 'btn cbi-button cbi-button-positive important',
				'style': 'float:none',
				'disabled': readonly,
				'click': ui.createHandlerFn(this, 'handleRestart', m)
			}, [_('Save & Restart')])
		]);

		poll.add(updateState, 5);

		return m.render();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
