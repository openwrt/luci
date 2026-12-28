'use strict';
'require view';
'require rpc';
'require request';
'require ui';

const callPersisted = rpc.declare({
	object: 'session',
	method: 'persisted',
	expect: { tokens: [] }
});

const callUnpersist = rpc.declare({
	object: 'session',
	method: 'unpersist',
	params: [ 'selector', 'keep' ]
});

return view.extend({
	load() {
		return Promise.all([
			callPersisted(),
			request.get(L.url('admin/session')).then(res => res.ok ? res.json() : {}).catch(() => ({}))
		]);
	},

	handleRevoke(selector, ev) {
		return callUnpersist(selector, null).then(() => location.reload());
	},

	handleRevokeOthers(current, ev) {
		return callUnpersist(null, current ?? '').then(() => location.reload());
	},

	render([ tokens, session ]) {
		const current = session?.persistent;
		const table = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Browser')),
				E('th', { 'class': 'th' }, _('User')),
				E('th', { 'class': 'th' }, _('Created')),
				E('th', { 'class': 'th' }, _('Used since boot')),
				E('th', { 'class': 'th cbi-section-actions' }, '')
			])
		]);

		tokens.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));

		cbi_update_table(table, tokens.map(t => [
			E('span', {}, [
				t.label ?? '?',
				(t.selector == current) ? E('em', {}, [ ' (', _('this browser'), ')' ]) : ''
			]),
			t.username,
			t.created ? new Date(t.created * 1000).toLocaleString() : '-',
			t.used ? _('yes') : _('no'),
			E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'click': ui.createHandlerFn(this, 'handleRevoke', t.selector),
				'disabled': !L.hasViewPermission() || null
			}, _('Revoke'))
		]), E('em', _('No logins are remembered.')));

		return E([], [
			E('h2', _('Remembered Logins')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Browsers on this device that chose "Stay logged in" open LuCI without a login until they log out, the password changes or the login is revoked here.')),
			E('div', { 'class': 'cbi-section' }, [
				table,
				E('div', { 'class': 'right' },
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						'click': ui.createHandlerFn(this, 'handleRevokeOthers', current),
						'disabled': !L.hasViewPermission() || !tokens.length || null
					}, _('Revoke all others')))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
