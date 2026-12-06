'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require view.system.lib.mounts as mntlib';

function findFstabMountSection(tm, devices) {
	const devInfo = Object.values(devices || {}).find(d => d.dev === tm.device) || null;
	const normTarget = (tm.mount && tm.mount.length > 1) ? tm.mount.replace(/\/+$/, '') : tm.mount;

	for (let s of uci.sections('fstab', 'mount')) {
		const target = (s.target && s.target.length > 1) ? s.target.replace(/\/+$/, '') : s.target;
		if ((target && target === normTarget) || (s.device && s.device === tm.device))
			return s['.name'];
		if (devInfo && ((s.uuid && devInfo.uuid && devInfo.uuid.toLowerCase() === s.uuid.toLowerCase()) ||
		    (s.label && devInfo.label === s.label) || (s.device && devInfo.dev === s.device)))
			return s['.name'];
	}
	return null;
}

return view.extend({
	handleMountAll() {
		return mntlib.callMountAll()
			.then(res => {
				if (!res || !res.success)
					ui.addNotification(null, E('p', _('The <em>block mount</em> command failed with code %d').format(res ? res.code : -1)));
				else
					window.location.reload();
			})
			.catch(e => ui.addNotification(null, E('p', [ e.message ]), 'danger'));
	},

	handleUmount(path) {
		return this.handleUmountAll([ path ]);
	},

	handleUmountAll(paths) {
		if (!paths.length)
			return Promise.resolve();

		let chain = Promise.resolve();
		paths.forEach(path => {
			chain = chain.then(() => fs.exec('/bin/umount', [ path ])).then(res => {
				if (res.code != 0)
					throw new Error((res.stderr || '').trim() || _('Failed to unmount %s').format(path));
			});
		});

		return chain
			.then(() => window.location.reload())
			.catch(e => ui.addNotification(null, E('p', [ e.message ]), 'danger'));
	},

	load() {
		return Promise.all([
			L.resolveDefault(mntlib.callMountPoints(), []),
			L.resolveDefault(mntlib.callBlockDevices(), {}),
			uci.load('fstab'),
			L.resolveDefault(fs.list('/mnt'), []),
			L.resolveDefault(uci.load('samba4'), null),
			L.resolveDefault(uci.load('ksmbd'), null)
		]);
	},

	render([mounts, devices, _fstab, mntEntries]) {
		const readonly = !L.hasViewPermission();
		const staleBanner = E('div', { 'class': 'alert-message warning', 'style': 'display:none;' });
		mntlib.renderStaleBanner(this, staleBanner, mntEntries, mounts, readonly);
		const table = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Filesystem')),
				E('th', { 'class': 'th' }, _('Mount Point')),
				E('th', { 'class': 'th center' }, _('Available')),
				E('th', { 'class': 'th center' }, _('Used')),
				E('th', { 'class': 'th cbi-section-actions' }, '')
			])
		]);

		const unmountTargets = [];
		const rows = (Array.isArray(mounts) ? mounts : []).map(tm => {
			const used = tm.size - tm.free;
			const umount = !/^\/(overlay|rom|tmp(?:\/.+)?|dev(?:\/.+)?|)$/.test(tm.mount);
			if (umount)
				unmountTargets.push(tm.mount);
			const isBlockDev = tm.device && tm.device.indexOf('/dev/') === 0 && !/^\/dev\/(root$|mtdblock|ubi|ubiblock|loop|zram|ram)/.test(tm.device);
			const devCell = isBlockDev
				? E('a', { 'href': L.url('admin/system/mounts/devices') + '#' + encodeURIComponent(tm.device.slice(5)), 'title': _('Show in Backing Devices') }, [ tm.device ])
				: E('span', [ tm.device ]);
			const secId = findFstabMountSection(tm, devices);
			const mountCell = secId
				? E('a', { 'href': L.url('admin/system/mounts/fstab') + '#' + encodeURIComponent(secId), 'title': _('Show in Mount Points configuration') }, [ tm.mount ])
				: E('span', [ tm.mount ]);

			return [
				devCell,
				mountCell,
				'%1024.2mB / %1024.2mB'.format(tm.avail, tm.size),
				'%.2f%% (%1024.2mB)'.format(tm.size > 0 ? (100 / tm.size * used) : 0, used),
				umount ? E('button', { 'class': 'btn cbi-button-remove', 'click': ui.createHandlerFn(this, 'handleUmount', tm.mount), 'disabled': readonly || null }, [ _('Unmount') ]) : '—'
			];
		});

		cbi_update_table(table, rows, E('em', _('Unable to obtain mount information')));

		const container = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Mounted File Systems')),
			staleBanner,
			E('div', { 'class': 'cbi-section' }, [
				table,
				E('div', { 'class': 'cbi-section-create' }, [
					E('button', {
						'class': 'btn cbi-button-reload',
						'click': ui.createHandlerFn(this, 'handleMountAll'),
						'disabled': readonly || null
					}, [ _('Mount attached devices') ]),
					' ',
					E('button', {
						'class': 'btn cbi-button-remove',
						'click': ui.createHandlerFn(this, 'handleUmountAll', unmountTargets),
						'disabled': (readonly || !unmountTargets.length) ? true : null
					}, [ _('Unmount All') ])
				])
			])
		]);

		const targetMount = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : '';
		if (targetMount) {
			window.history.replaceState(null, '', window.location.pathname + window.location.search);
			requestAnimationFrame(() => {
				const matchRow = Array.from(container.querySelectorAll('tr.tr')).find(tr => tr.children[1] && tr.children[1].textContent.trim() === targetMount);
				if (matchRow)
					mntlib.highlightElements(matchRow);
			});
		}

		return container;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
