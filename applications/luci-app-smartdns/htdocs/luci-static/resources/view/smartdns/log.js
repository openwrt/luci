'use strict';
'require fs';
'require poll';
'require ui';
'require view';

function readLog(target) {
	return fs.exec('/usr/libexec/smartdns-log', ['tail']).then(result => {
		if (result.code === 2)
			target.textContent = _('Log file does not exist.');
		else if (result.code === 0)
			target.textContent = result.stdout || _('The log is empty.');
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

		if (L.hasViewPermission()) {
			actions.push(E('button', {
				'class': 'cbi-button cbi-button-remove',
				'click': ui.createHandlerFn(this, () =>
					fs.exec('/usr/libexec/smartdns-log', ['clear']).then(result => {
						if (result.code !== 0)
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
