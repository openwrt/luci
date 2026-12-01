'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';

const callGetState = rpc.declare({
	object: 'luci.swanctl',
	method: 'get-state',
	expect: { '': {} }
});

return baseclass.extend({
	/**
	 * Resolve to the state of the IPsec service with the properties
	 * 'enabled', 'running' and 'errors'.
	 */
	getState: function () {
		const fallback = {
			enabled: true,
			running: false,
			errors: []
		};

		return L.resolveDefault(callGetState(), fallback);
	},

	/**
	 * Enable the IPsec service and apply the change. The reload trigger of
	 * the init script then starts the service and the page is reloaded.
	 */
	enable: function () {
		return uci.load('ipsec')
			.then(function () {
				uci.set('ipsec', 'globals', 'enabled', '1');
				return uci.save();
			})
			.then(L.bind(ui.changes.init, ui.changes))
			.then(L.bind(ui.changes.apply, ui.changes))
			.catch(e => ui.addNotification(null, E('p', e.message)));
	},

	/**
	 * Return a warning banner with an enable button. The button is omitted
	 * if the banner is shown on a display-only view.
	 */
	disabledBanner: function (description, displayOnly) {
		return E('div', { 'class': 'alert-message warning' }, [
			E('h4', _('The IPsec service is disabled')),
			E('p', description),
			displayOnly ? '' : E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-positive',
					'click': ui.createHandlerFn(this, 'enable')
				}, [_('Enable service')])
			])
		]);
	},

	/**
	 * Return an error banner with the errors reported by the init script.
	 */
	notRunningBanner: function (errors) {
		return E('div', { 'class': 'alert-message error' }, [
			E('h4', _('The IPsec service is not running')),
			E('p', _('The IPsec service is enabled but not running. Check the system log for details.')),
			errors.length ? E('ul', errors.map(e => E('li', e))) : ''
		]);
	},

	/**
	 * Return the banner matching the given service state, or null if the
	 * service is running. The description is shown if the service is
	 * disabled. If displayOnly is set, the banner has no enable button.
	 */
	banner: function (state, description, displayOnly) {
		if (!state.enabled)
			return this.disabledBanner(description, displayOnly);
		if (!state.running)
			return this.notRunningBanner(state.errors);
		return null;
	},

	/**
	 * Insert the banner, if the service is disabled or not running, at the
	 * top of a rendered view node.
	 */
	prepend: function (node, description) {
		return this.getState().then(L.bind(function (state) {
			const banner = this.banner(state, description);
			if (banner)
				node.insertBefore(banner, node.firstChild);
			return node;
		}, this));
	}
});
