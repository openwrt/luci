'use strict';
'require baseclass';
'require dom';
'require fs';
'require rpc';
'require ui';
'require uci';

const callRefresh = rpc.declare({
	object: 'shunt',
	method: 'refresh',
	reject: true
});

// The init script runs through ubus (file exec), not cgi-io: cgi-io answers
// sporadically with 403, the same as seen in banIP, adblock and travelmate.
function initAction(ev) {
	return fs.exec('/etc/init.d/shunt', [ev]).then(function (res) {
		if (res.code !== 0)
			throw ((res.stderr || '').trim() || _('exit code %d').format(res.code));

		return res;
	});
}

// The rules the daemon applies to a domain pattern, see match.uc: an
// optional leading `*.` and nothing else of the kind, label aligned, the
// same charset per label.
function validateDomain(section_id, value) {
	let v = String(value || '').trim().toLowerCase().replace(/\.+$/, '');

	if (!v)
		return true;
	if (v.indexOf('*.') === 0)
		v = v.substring(2);
	if (v.indexOf('*') !== -1)
		return _('A wildcard is only allowed as a leading *. label');
	if (v.length > 253 || !/^[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})*$/.test(v))
		return _('Expecting a domain like example.com or *.example.com');
	return true;
}

// The notification on screen. Every message here is the outcome of the last
// action, so a new one takes the place of the previous one instead of piling
// up above the view; messages of LuCI itself are left alone.
let lastNote = null;

function clearNote() {
	if (lastNote)
		lastNote.remove();
	lastNote = null;
}

function notify(content, type) {
	clearNote();
	lastNote = ui.addNotification(null, content, type);
}

// Shared by the views.
return baseclass.extend({
	notify: notify,
	clearNote: clearNote,
	validateDomain: validateDomain,

	handleAction: function (ev) {
		clearNote();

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
							return initAction(ev);
						});
					}
					return initAction(ev);
				})
				.catch(function (e) {
					notify(E('p', {}, [_('Apply failed: %s').format(e)]), 'error');
				});
		}
		return initAction(ev)
			.catch(function (e) {
				notify(E('p', {}, [_('Action failed: %s').format(e)]), 'error');
			});
	},

	// Has the running daemon re-read the domain and address files, the same as
	// `shunt refresh`, and reports the outcome. A line in `headline` goes above
	// it, e.g. what has been saved before.
	handleRefresh: function (headline) {
		const head = headline ? [E('p', {}, [headline])] : [];

		clearNote();

		return callRefresh().then(function (res) {
			if (!L.isObject(res) || res.error)
				throw new Error((res && res.error) || _('no answer from the backend'));

			const issues = L.toArray(res.issues);

			notify(head.concat([
				E('p', {}, [_('Active from all list files: %d domain entries, %d address entries.')
					.format(res.entries || 0, res.addresses || 0)])
			], issues.map((i) => E('p', {}, [
				_('Policy %s, %s: %s').format(i.policy, i.entry, i.reason)
			]))), issues.length ? 'warning' : 'info');
		}).catch(function (e) {
			// uhttpd's code for an ubus object that is not there
			if (/-32000\b/.test(e.message)) {
				notify(head.concat([
					E('p', {}, [_('shunt is not running, the list files are read at its next start.')])
				]), 'warning');
				return;
			}

			notify(head.concat([
				E('p', {}, [_('Refresh failed: %s').format(e.message)])
			]), 'error');
		});
	},

	// What the session may not do, it is not offered: the action buttons
	// save the form and run the init script, both of which need the write
	// half of the ACL. LuCI's own Save & Apply goes by the same check.
	readOnly: function (m) {
		return !!m.readonly || L.hasViewPermission() === false;
	}
});
