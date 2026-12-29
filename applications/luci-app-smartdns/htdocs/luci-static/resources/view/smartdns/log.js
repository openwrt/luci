'use strict';
'require view';
'require rpc';
'require poll';
'require ui';

const callReadLog = rpc.declare({
	object: 'luci.smartdns',
	method: 'read_log',
	reject: true
});

const callClearLog = rpc.declare({
	object: 'luci.smartdns',
	method: 'clear_log',
	reject: true
});

return view.extend({
	render() {
		const output = E('pre', {}, _('Loading.'));

		const readLog = () => callReadLog().then(result => {
			if (result?.error === 'missing')
				output.textContent = _('Log file does not exist.');
			else if (result?.error === 'invalid')
				output.textContent = _('Invalid log file path.');
			else if (typeof result?.log === 'string')
				output.textContent = result.log || _('The log is empty.');
			else
				output.textContent = _('Unable to read the SmartDNS log.');
		}).catch(() => {
			output.textContent = _('Unable to read the SmartDNS log.');
		});

		const actions = [
			E('a', {
				'class': 'cbi-button cbi-button-action',
				'href': L.url('admin/services/smartdns')
			}, _('Back to SmartDNS'))
		];

		/* The backend rejects clearing without write permission; only
		 * show the button to writable views as a hint. */
		if (L.hasViewPermission()) {
			actions.push(E('button', {
				'class': 'cbi-button cbi-button-remove',
				'click': ui.createHandlerFn(this, () =>
					callClearLog().then(result => {
						if (result?.cleared !== true)
							throw new Error(_('Unable to clear the SmartDNS log.'));
						return readLog();
					}).catch(err => {
						ui.addNotification(null, E('p', err.message), 'error');
					}))
			}, _('Clear log')));
		}

		poll.add(readLog);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('SmartDNS log')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cbi-section-actions' }, actions),
				E('div', { 'class': 'cbi-section-node' }, output)
			])
		]);
	}
});
