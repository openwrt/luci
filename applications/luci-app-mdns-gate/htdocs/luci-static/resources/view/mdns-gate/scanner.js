'use strict';
'require view';
'require dom';
'require fs';
'require network';
'require uci';
'require ui';
'require view.mdns-gate.common as common';

const css = `
#mdns-gate-devices {
	--mdns-gate-ok: #1f8a5f;
	--mdns-gate-ok-bg: rgba(31,138,95,.14);
	--mdns-gate-info: #2f6fb0;
	--mdns-gate-info-bg: rgba(47,111,176,.14);
}
@media (prefers-color-scheme: dark) {
	#mdns-gate-devices { --mdns-gate-ok: #63c79b; --mdns-gate-info: #7fb3e8; }
}
#mdns-gate-devices .td { overflow-wrap: anywhere; }
@media (min-width: 900px) {
	#mdns-gate-devices .mdns-gate-address { white-space: nowrap; }
}
#mdns-gate-devices .mdns-gate-sub { opacity: .7; }
#mdns-gate-devices .mdns-gate-service { display: flex; align-items: baseline; gap: .5em; margin: .25em 0; }
#mdns-gate-devices .mdns-gate-mark {
	box-sizing: border-box;
	flex: 0 0 1.9em;
	width: 1.9em;
	min-width: 0;
	height: auto;
	min-height: 0;
	margin: 0;
	padding: 0;
	border: 1px solid transparent;
	border-radius: 6px;
	box-shadow: none;
	font: inherit;
	font-size: .85em;
	line-height: 1.6;
	text-align: center;
}
#mdns-gate-devices .mdns-gate-on { background: var(--mdns-gate-ok-bg); color: var(--mdns-gate-ok); }
#mdns-gate-devices .mdns-gate-add { background: var(--mdns-gate-info-bg); color: var(--mdns-gate-info); cursor: pointer; }
#mdns-gate-devices .mdns-gate-add:hover, #mdns-gate-devices .mdns-gate-add:focus-visible { border-color: var(--mdns-gate-info); }
`;

// The same notation as in the backend, an optional ".local" and the case don't matter.
function getFilter() {
	return L.toArray(uci.get('mdns-gate', 'global', 'filter'));
}

function hasFilter(type) {
	return getFilter().some((item) => item.replace(/(\.local)?\.?$/, '').toLowerCase() === type.toLowerCase());
}

return view.extend({
	load: function () {
		return Promise.all([
			network.getNetworks(),
			uci.load('mdns-gate')
		]);
	},

	// The change is only staged, it's applied like every other setting.
	handleAdd: function (type) {
		if (!hasFilter(type))
			uci.set('mdns-gate', 'global', 'filter', [...getFilter(), type]);

		return uci.save()
			.then(() => ui.changes.init())
			.then(() => this.update())
			.catch((e) => this.showError(e));
	},

	handleRestart: function () {
		common.showError(null);

		return common.applyRestart().catch((e) => common.showRestartError(e));
	},

	handleScan: function () {
		common.showError(null);

		return fs.exec('/etc/init.d/mdns-gate', ['scan'])
			.then((res) => {
				if (res.code !== 0)
					throw new Error((res.stderr || '').trim() || _('exit code %d').format(res.code));

				this.devices = JSON.parse(res.stdout);
				this.update();
			})
			.catch((e) => this.showError(e));
	},

	// Replaces the previous result or error.
	showError: function (e) {
		dom.content(this.result, E('div', { 'class': 'alert-message error' }, [
			_('Failed: %s').format(e.message || e)
		]));
	},

	update: function () {
		if (this.devices)
			dom.content(this.result, this.renderDevices(this.devices));
	},

	renderService: function (device, service) {
		let mark = E('span', { 'class': 'mdns-gate-mark' });

		// devices can announce anything, only offer what the backend accepts
		if (hasFilter(service.type))
			mark = E('span', { 'class': 'mdns-gate-mark mdns-gate-on', 'title': _('Part of the service filter') }, ['✔']);
		else if (!this.readonly && /^_[A-Za-z0-9_-]+\._(tcp|udp)$/.test(service.type))
			mark = E('button', {
				'class': 'mdns-gate-mark mdns-gate-add',
				'title': _('Add to the service filter'),
				'aria-label': _('Add to the service filter'),
				'click': ui.createHandlerFn(this, 'handleAdd', service.type)
			}, ['+']);

		return E('div', { 'class': 'mdns-gate-service' }, [
			mark,
			E('span', {}, [
				service.type,
				service.name !== device.host ? E('span', { 'class': 'mdns-gate-sub' }, [` ${service.name}`]) : ''
			])
		]);
	},

	// All names and addresses come from other devices, only insert them as text.
	renderDevices: function (devices) {
		if (!devices.length)
			return E('em', {}, [_('No devices found. Is the service running and mDNS accepted by the firewall?')]);

		const names = L.toArray(uci.get('mdns-gate', 'global', 'service'));

		return E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [_('Device')]),
				E('th', { 'class': 'th' }, [_('Network')]),
				E('th', { 'class': 'th' }, [_('Addresses')]),
				E('th', { 'class': 'th' }, [_('Services')])
			]),
			...devices.sort((a, b) => L.naturalCompare(a.host, b.host)).map((device, i) => {
				const net = this.networks.find((n) => names.includes(n.getName()) && n.getL3Device()?.getName() === device.device);
				// link-local addresses can't be used from another network
				const addresses = device.addresses.filter((address) => !/^fe[89ab]/i.test(address));
				const services = device.services.sort((a, b) => L.naturalCompare(a.type, b.type));

				return E('tr', { 'class': `tr cbi-rowstyle-${1 + i % 2}` }, [
					E('td', { 'class': 'td', 'data-title': _('Device') }, [device.host]),
					E('td', { 'class': 'td', 'data-title': _('Network') }, [net ? net.getName() : device.device]),
					E('td', { 'class': 'td', 'data-title': _('Addresses') },
						(addresses.length ? addresses : ['-']).map((address) => E('div', { 'class': 'mdns-gate-address' }, [address]))),
					E('td', { 'class': 'td', 'data-title': _('Services') },
						services.map((service) => this.renderService(device, service)))
				]);
			})
		]);
	},

	render: function ([networks]) {
		this.networks = networks;
		this.readonly = L.hasViewPermission() === false || null;
		this.result = E('div', { 'id': 'mdns-gate-devices' }, [E('em', {}, [_('No scan result yet.')])]);

		return E('div', { 'class': 'cbi-map' }, [
			E('style', { 'type': 'text/css' }, [css]),
			E('h2', {}, [_('Device Scanner')]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Look for devices and their services in the saved service networks, regardless of the filter. This takes a few seconds.'),
				E('br'),
				_('Use "+" to add a service type to the filter. With a filter, only the listed types are forwarded.')
			]),
			E('div', { 'class': 'cbi-section' }, [
				this.result
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action important',
					'style': 'float:none;margin-right:.4em;',
					'disabled': this.readonly,
					'click': ui.createHandlerFn(this, 'handleScan')
				}, [_('Scan')]),
				E('button', {
					'class': 'btn cbi-button cbi-button-positive important',
					'style': 'float:none',
					'disabled': this.readonly,
					'click': ui.createHandlerFn(this, 'handleRestart')
				}, [_('Save & Restart')])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
