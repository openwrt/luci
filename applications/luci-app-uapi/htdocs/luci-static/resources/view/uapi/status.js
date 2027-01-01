'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require uapi.helpers as h';

const callStatus = rpc.declare({
	object: 'luci.uapi',
	method: 'get_status'
});

const callSetInsecure = rpc.declare({
	object: 'luci.uapi',
	method: 'set_insecure',
	params: [ 'enable' ]
});

return view.extend({
	load: function () {
		return callStatus();
	},

	renderService: function (st) {
		let version = _('Unknown');
		if (st.version)
			version = E('strong', {}, [ st.version ]);

		let wired = h.warnBadge(_('No: run the package install hook'));
		if (st.wired)
			wired = h.badge(true, _('Yes, at /api/%s').format(st.api_major));

		const manageBtn = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': function () {
				location.href = L.url('admin/services/uapi/tokens');
			}
		}, [ _('Manage tokens') ]);

		const tokens = E('span', {}, [
			E('strong', {}, [ String(st.token_count || 0) ]),
			' ',
			manageBtn
		]);

		const rows = [
			h.row(_('Handler installed'), h.badge(!!st.installed)),
			h.row(_('API version'), version),
			h.row(_('Wired into uhttpd'), wired),
			h.row(_('Active tokens'), tokens)
		];

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('Service') ]),
			E('table', { 'class': 'table' }, rows)
		]);
	},

	toggleInsecure: function (st) {
		const self = this;
		const enable = !st.insecure;
		const question = [
			_('This disables TLS enforcement: uapi will accept plain HTTP ' +
			  'from any client, not just the loopback.'),
			_('Only do this on a trusted closed network.'),
			_('Continue?')
		].join(' ');

		if (enable && !confirm(question))
			return;

		return callSetInsecure(enable).then(function (res) {
			if (res && res.error)
				h.notify(res.error, 'error');
		}).catch(function (e) {
			h.notify(_('Failed to change the insecure marker: %s').format(e),
				'error');
		}).then(function () {
			return self.refresh();
		});
	},

	renderSecurity: function (st) {
		let https = h.warnBadge(_('Not configured'));
		if (st.https_listen && st.https_listen.length > 0)
			https = h.badge(true, _('Enabled'));

		let bypass = h.badge(false, '', _('Off'));
		let btnClass = 'btn cbi-button-action';
		let btnText = _('Create insecure marker');
		let warning = '';

		if (st.insecure) {
			bypass = h.warnBadge(_('ACTIVE: /etc/uapi.insecure present'));
			btnClass = 'btn cbi-button-negative';
			btnText = _('Remove insecure marker');
			warning = E('div', { 'class': 'alert-message warning' }, [
				[
					_('Plain HTTP is currently accepted from any client.'),
					_('Bearer tokens still apply, but travel in cleartext.'),
					_('Remove the marker for production use.')
				].join(' ')
			]);
		}

		const insecureBtn = E('button', {
			'class': btnClass,
			'click': ui.createHandlerFn(this, 'toggleInsecure', st)
		}, [ btnText ]);

		const rows = [
			h.row(_('HTTPS listener'), https),
			h.row(_('Insecure HTTP bypass'), bypass),
			h.row('', insecureBtn)
		];

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('Security') ]),
			warning,
			E('table', { 'class': 'table' }, rows),
			E('p', { 'class': 'cbi-value-description' }, [
				[
					_('uapi requires TLS for non-loopback clients.'),
					_('The default self-signed certificate of uhttpd is not ' +
					  'adequate for production.'),
					_('Use luci-app-acme for a real certificate.')
				].join(' ')
			])
		]);
	},

	refresh: function () {
		const self = this;

		return callStatus().then(function (st) {
			const container = document.getElementById('uapi-status');
			if (!container)
				return;

			dom.content(container, [
				self.renderService(st),
				self.renderSecurity(st)
			]);
		}).catch(function (e) {
			h.notify(_('Failed to load status: %s').format(e), 'error');
		});
	},

	render: function (st) {
		st = st || {};

		const container = E('div', { 'id': 'uapi-status' }, [
			this.renderService(st),
			this.renderSecurity(st)
		]);

		return E('div', {}, [
			E('h2', {}, [ _('uAPI Status') ]),
			container
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
