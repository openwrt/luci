'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';

const callRcInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: [ 'name', 'action' ],
	reject: true
});

function restart() {
	const actions = (uci.get('ocserv', 'config', 'enable') === '0')
		? [ 'stop', 'disable' ] : [ 'enable', 'restart' ];

	return Promise.all(actions.map(action => callRcInit('ocserv', action))).then(() => {
		ui.addNotification(null, E('p', _('Configuration has been applied.')), 'info');
	}).catch(function(e) {
		ui.addNotification(null, E('p', _('Failed to apply configuration: %s').format(e.message)), 'error');
	});
}

return baseclass.extend({
	// The views take this as their own method, so "this" is the view
	handleSaveApply(ev, mode) {
		return this.handleSave(ev).then(() => uci.changes()).then((changes) => {
			// Nothing is pending if only the template was edited
			if (!Object.keys(changes).length)
				return restart();

			// Always the same function, so cancelled attempts do not add more listeners
			document.addEventListener('uci-applied', restart, { once: true });
			ui.changes.apply(mode == '0');
		});
	}
});
