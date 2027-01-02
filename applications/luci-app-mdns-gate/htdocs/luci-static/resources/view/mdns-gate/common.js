'use strict';
'require baseclass';
'require fs';
'require uci';
'require ui';

let message = null;

return baseclass.extend({
	// Only show the latest error, don't pile them up.
	showError: function (text) {
		message?.remove();
		message = text ? ui.addNotification(null, E('p', {}, [text]), 'error') : null;
	},

	isRunning: function () {
		return fs.exec('/etc/init.d/mdns-gate', ['running'])
			.then((res) => res.code === 0)
			.catch(() => null);
	},

	// Applied changes only reach a running service, a stopped one has to be started.
	applyRestart: function () {
		return Promise.all([uci.changes(), this.isRunning()]).then(([changes, running]) => {
			const pending = Object.keys(changes || {}).length > 0;

			if (pending && running) {
				ui.changes.apply();
				return;
			}

			return (pending ? uci.apply() : Promise.resolve())
				.then(() => {
					if (pending)
						ui.changes.setIndicator(0);

					return fs.exec('/etc/init.d/mdns-gate', ['restart']);
				})
				.then((res) => {
					if (res.code !== 0)
						throw new Error((res.stderr || '').trim() || _('exit code %d').format(res.code));
				});
		});
	},

	showRestartError: function (e) {
		this.showError(_('Restart failed: %s').format(e ? e.message || e : _('invalid settings')));
	}
});
