'use strict';
'require poll';
'require rpc';
'require ui';
'require view';

const callReadLog = rpc.declare({ object: 'luci.smartdns', method: 'read_log', reject: true });
const callClearLog = rpc.declare({ object: 'luci.smartdns', method: 'clear_log', reject: true });

function readLog(target) {
	return callReadLog().then(result => {
		if (result?.error === 'missing')
			target.textContent = _('Log file does not exist.');
		else if (typeof result?.log === 'string')
			target.textContent = result.log || _('The log is empty.');
		else
			target.textContent = _('Unable to read the SmartDNS log.');
	}).catch(() => {
		target.textContent = _('Unable to read the SmartDNS log.');
	});
}

return view.extend({
	render() {
		const output = E('pre', {}, _('Loading…'));
		const actions = [
			E('a', { 'href': L.url('admin/services/smartdns') }, _('Back to SmartDNS'))
		];

		// LuCI returns false for a read-only view. rpcd also protects the clear method.
		const writable = L.hasViewPermission();
		if (writable) {
			actions.push(E('button', {
				'class': 'cbi-button cbi-button-remove',
				'click': ui.createHandlerFn(this, () =>
					callClearLog().then(result => {
						if (result?.cleared !== true)
							throw new Error(_('Unable to clear the SmartDNS log.'));
						return readLog(output);
					}))
			}, _('Clear log')));
		}

		poll.add(() => readLog(output));
		return E('div', {}, [E('h2', {}, _('SmartDNS log')), E('div', {}, actions), output]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
