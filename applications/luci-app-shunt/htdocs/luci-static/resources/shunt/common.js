'use strict';
'require baseclass';
'require dom';
'require fs';
'require ui';
'require uci';

// Shared by the overview and the policies view.
return baseclass.extend({
	handleAction: function (ev) {
		if (ev === 'restart') {
			const map = document.querySelector('.cbi-map');

			return dom.callClassMethod(map, 'save')
				.then(function () {
					return Promise.all([
						uci.changes(),
						fs.exec('/etc/init.d/shunt', ['running'])
					]);
				})
				.then(function (res) {
					const pending = res[0] && Object.keys(res[0]).length;
					const running = res[1] && res[1].code === 0;

					if (pending && running) {
						L.bind(ui.changes.apply, ui.changes)();
						return null;
					}

					if (pending) {
						return uci.apply().then(function () {
							if (ui.changes.setIndicator) {
								ui.changes.setIndicator(0);
							}
							return fs.exec_direct('/etc/init.d/shunt', [ev]);
						});
					}
					return fs.exec_direct('/etc/init.d/shunt', [ev]);
				})
				.catch(function (e) {
					ui.addNotification(null,
						E('p', {}, [_('Apply failed: %s').format(e)]), 'error');
				});
		}
		return fs.exec_direct('/etc/init.d/shunt', [ev])
			.catch(function (e) {
				ui.addNotification(null,
					E('p', {}, [_('Action failed: %s').format(e)]), 'error');
			});
	},

	// What the session may not do, it is not offered: the action buttons
	// save the form and run the init script, both of which need the write
	// half of the ACL. LuCI's own Save & Apply goes by the same check.
	readOnly: function (m) {
		return !!m.readonly || L.hasViewPermission() === false;
	}
});
