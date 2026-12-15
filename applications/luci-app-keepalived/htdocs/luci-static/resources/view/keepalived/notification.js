'use strict';
'require view';
'require fs';
'require ui';

var isReadonlyView = !L.hasViewPermission() || null;

return view.extend({
	load() {
		return fs.read('/etc/keepalived.user').then(
			contents => ({ contents }),
			error => ({ error })
		);
	},

	handleSave(ev) {
		const value = (document.querySelector('textarea').value || '').trim().replace(/\r\n/g, '\n') + '\n';

		return fs.write('/etc/keepalived.user', value).then(function(rc) {
			document.querySelector('textarea').value = value;
			document.getElementById('keepalived-notification-read-error')?.remove();
			ui.addNotification(null, E('p', _('Contents have been saved.')), 'info');
		}).catch(function(e) {
			ui.addNotification(null, E('p', _('Unable to save contents: %s').format(e.message)));
		});
	},

	render({ contents, error }) {
		const nodes = [ E('h2', _('Keepalived.user')) ];

		if (error) {
			nodes.push(E('div', { 'class': 'alert-message error', 'id': 'keepalived-notification-read-error' }, [
				_('Unable to read %s: %s').format('/etc/keepalived.user', error.message.split('\n', 1)[0])
			]));

			if (error.name !== 'NotFoundError') {
				this.handleSave = null;
				return E(nodes);
			}
		}

		return E(nodes.concat([
			E('p', { 'class': 'cbi-section-descr' }, _('This is the /etc/keepalived.user file in which custom commands can be defined.')),
			E('p', {}, E('textarea', { 'style': 'width:100%', 'rows': 25, 'disabled': isReadonlyView }, [ contents ?? '' ]))
		]));
	},

	handleSaveApply: null,
	handleReset: null
});


