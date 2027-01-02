'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';

const callRcList = rpc.declare({
	object: 'rc',
	method: 'list',
	params: [ 'name' ],
	expect: { unbound: {} }
});

const callRcInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: [ 'name', 'action' ]
});

function run(...actions) {
	return Promise.all(actions.map(action => callRcInit('unbound', action)));
}

function reload() {
	return callRcList('unbound').then(({ enabled, running }) => {
		if (enabled || running)
			return run('reload');
	});
}

return baseclass.extend({
	isEnabled() {
		return L.resolveDefault(callRcList('unbound'), {}).then(({ enabled }) => enabled == true);
	},

	setEnabled(enabled) {
		return callRcList('unbound').then((state) => {
			if (enabled != state.enabled)
				return enabled ? run('enable') : run('stop', 'disable');
		});
	},

	// The views take this as their own method, so "this" is the view
	handleSaveApply(ev, mode) {
		return this.handleSave(ev).then(() => uci.changes()).then((changes) => {
			// Always the same function, so cancelled attempts do not add more listeners
			document.addEventListener('uci-applied', reload, { once: true });

			// A checked apply does nothing if only a file or the switch was changed
			ui.changes.apply(mode == '0' && Object.keys(changes).length > 0);
		});
	}
});
