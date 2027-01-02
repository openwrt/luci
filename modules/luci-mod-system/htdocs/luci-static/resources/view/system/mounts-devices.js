'use strict';
'require view';
'require fs';
'require poll';
'require uci';
'require ui';
'require tools.storage as storage';
'require view.system.lib.mounts as mntlib';

function runSequential(items, fn, title, body) {
	if (!items.length)
		return Promise.resolve();

	ui.showModal(title, [ E('p', { 'class': 'spinning' }, body) ]);

	let chain = Promise.resolve();
	items.forEach(item => {
		chain = chain.then(() => fn(item)).then(res => {
			if (res && res.error)
				throw new Error(res.error);
		});
	});

	return chain.then(() => {
		ui.hideModal();
		window.location.reload();
	}).catch(err => {
		ui.hideModal();
		ui.addNotification(null, E('p', [ _('Operation failed: %s').format(err.message) ]), 'danger');
	});
}

function isBayMounted(bay, mountedDevs) {
	if (!bay || !bay.device)
		return false;
	const suffix = /[0-9]$/.test(bay.device) ? '(p[0-9]+)?' : '[0-9]*';
	const re = new RegExp('^/dev/' + bay.device + suffix + '$');
	for (let dev of mountedDevs) {
		if (re.test(dev))
			return true;
	}
	return false;
}

function powerBays(bays, mountedDevs, action, customTitle) {
	const isOff = (action === 'off');
	const targets = bays.filter(b => isOff
		? (b.device && b.canPowerOff && !(b.holders && b.holders.length) && !isBayMounted(b, mountedDevs))
		: (!b.device && b.canPowerOn));

	return runSequential(
		targets,
		bay => isOff ? mntlib.callPowerOff(bay.bayId) : mntlib.callPowerOn(bay.bayId),
		customTitle || (isOff ? _('Powering off all idle drives') : _('Powering on all offline bays')),
		isOff
			? _('Spinning down platters and cutting bay power…')
			: _('Enabling bay power, scanning storage bus, and activating volumes…')
	);
}

function setVolumesActive(items, active, customTitle) {
	if (active) {
		const ready = items.filter(v => !v.missingDevices);
		return runSequential(
			ready,
			vol => mntlib.callActivateVolumes(vol.id),
			customTitle || _('Activating all volumes'),
			_('Activating volumes and mounting filesystems…')
		);
	}

	return runSequential(
		items,
		tree => mntlib.callDeactivateVolume(tree.dev),
		customTitle || _('Deactivating all volumes'),
		_('Unmounting filesystems and deactivating volumes…')
	);
}

function isVolumeMounted(tree, mountedDevs) {
	return mountedDevs.has('/dev/' + tree.dev) ||
		Boolean(tree.dmName && mountedDevs.has('/dev/mapper/' + tree.dmName));
}

function highlightTargetDevice(container) {
	const devName = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : '';
	if (!devName)
		return;
	window.history.replaceState(null, '', window.location.pathname + window.location.search);
	const shortName = devName.replace(/^mapper\//, '');
	const matches = Array.from(container.querySelectorAll('tr[data-dev], tr[data-disk]')).filter(tr => {
		const d = tr.getAttribute('data-dev');
		const k = tr.getAttribute('data-disk');
		return d === devName || d === shortName || k === devName || k === shortName ||
			(devName.indexOf('mapper/') === 0 && tr.children[1] && tr.children[1].textContent.trim() === shortName);
	});
	if (matches.length)
		mntlib.highlightElements(matches);
}

return view.extend({
	loadPlugins() {
		if (this._plugins)
			return Promise.resolve(this._plugins);

		return L.resolveDefault(fs.list('/www/luci-static/resources/view/system/mounts-devices'), []).then(entries => {
			const names = entries
				.filter(e => e.type === 'file' && e.name.endsWith('.js'))
				.map(e => 'view.system.mounts-devices.' + e.name.slice(0, -3))
				.sort();
			return Promise.all(names.map(n => L.resolveDefault(L.require(n), null)));
		}).then(mods => {
			this._plugins = mods.filter(Boolean);
			if (this._plugins.some(p => typeof p.renderBayEdit === 'function')) {
				this.handleSave = this._doSave;
				this.handleSaveApply = this._doSaveApply;
				this.handleReset = this._doReset;
			}
			return this._plugins;
		});
	},

	refresh(forcePluginReload) {
		if (forcePluginReload)
			this._pluginData = null;
		return this.load().then(nextData => {
			const cur = document.querySelector('.cbi-map');
			if (cur)
				cur.replaceWith(this.render(nextData));
		});
	},

	openEditModal(bay, tree, editSections) {
		const modalSections = [];
		const saveHandlers = [];

		editSections.forEach(ext => {
			modalSections.push(E('div', { 'class': 'cbi-section' }, [
				ext.title ? E('h4', {}, ext.title) : null,
				ext.body
			].filter(Boolean)));
			if (typeof ext.onSave === 'function')
				saveHandlers.push(() => ext.onSave());
		});

		ui.showModal(_('Edit %h').format(bay.label), modalSections.concat([
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-save',
					'click': ui.createHandlerFn(this, () => {
						return Promise.all(saveHandlers.map(fn => fn()))
							.then(() => uci.save())
							.then(() => ui.changes.init())
							.then(() => {
								ui.hideModal();
								return this.refresh(false);
							});
					})
				}, _('Save'))
			])
		]));
	},
	load() {
		return Promise.all([
			L.resolveDefault(mntlib.callListBays(), { bays: [], inactiveVolumes: [] }),
			L.resolveDefault(mntlib.callBlockDevices(), {}),
			L.resolveDefault(mntlib.callMountPoints(), []),
			this.loadPlugins()
		]).then(([bayData, blockDevices, mountList, plugins]) => {
			const mountsByDev = {};
			for (let m of (Array.isArray(mountList) ? mountList : [])) {
				if (!m.device || !m.mount)
					continue;
				(mountsByDev[m.device] = mountsByDev[m.device] || []).push(m.mount);
			}

			const bays = bayData.bays || [];
			const inactiveVolumes = bayData.inactiveVolumes || [];
			const cache = {};
			const activeDevs = bays.map(b => b.device).filter(Boolean);
			const stackedDevs = Object.values(blockDevices)
				.map(d => (d && d.dev && d.dev.indexOf('/dev/') === 0) ? d.dev.slice(5) : null)
				.filter(name => name && !/^(mtdblock|ubi|ubiblock)/.test(name));
			const allNames = Array.from(new Set(activeDevs.concat(stackedDevs)));

			return Promise.all(allNames.map(d => L.resolveDefault(storage.inspectBlockDevice(d, null, cache), null)))
				.then(trees => {
					const inspected = {};
					allNames.forEach((d, idx) => { inspected[d] = trees[idx]; });
					const ctx = { bays, inactiveVolumes, inspected, stackedDevs, mountsByDev };
					return Promise.all(plugins.map((p, i) => {
						if (typeof p.load !== 'function')
							return null;
						if (this._pluginData && p.poll === false)
							return this._pluginData[i];
						return L.resolveDefault(p.load(ctx), null);
					})).then(pluginData => {
						this._pluginData = pluginData;
						return Object.assign(ctx, { plugins, pluginData });
					});
				});
		});
	},

	render(data) {
		const { bays, inactiveVolumes, inspected, stackedDevs, mountsByDev, plugins, pluginData } = data;
		const readonly = !L.hasViewPermission();
		const mountedDevs = new Set(Object.keys(mountsByDev));
		const extraHeaders = [];

		const bayRows = bays.map((bay, bayIdx) => {
			const tree = bay.device ? inspected[bay.device] : null;
			const statusBadge = !bay.device
				? storage.renderBadge('notice', bay.powered ? _('No media') : _('Powered off'))
				: storage.formatNodeStatus(tree || { dev: bay.device });
			const holders = Array.isArray(bay.holders) ? bay.holders : [];
			const links = [];

			holders.forEach((h, idx) => {
				if (idx > 0) links.push(', ');
				links.push(E('a', {
					'href': '#' + encodeURIComponent(h.dev),
					'click': ev => {
						ev.preventDefault();
						const page = ev.currentTarget.closest('.cbi-map');
						const rows = page ? Array.from(page.querySelectorAll('tr[data-dev]')).filter(tr => tr.getAttribute('data-dev') === h.dev) : [];
						if (rows.length) mntlib.highlightElements(rows);
					}
				}, [ h.name ]));
			});

			const bayMounted = isBayMounted(bay, mountedDevs);
			const pluginCells = [];
			const editSections = [];

			plugins.forEach((p, pIdx) => {
				if (typeof p.renderBayColumns === 'function') {
					const cols = p.renderBayColumns(bay, tree, pluginData[pIdx]) || [];
					cols.forEach(col => {
						if (bayIdx === 0)
							extraHeaders.push(E('th', { 'class': 'th' }, col.title));
						pluginCells.push(E('td', { 'class': 'td' }, col.cell));
					});
				}
				if (typeof p.renderBayEdit === 'function') {
					const ext = p.renderBayEdit(bay, tree, pluginData[pIdx]);
					if (ext)
						editSections.push(ext);
				}
			});

			const actionButtons = [];
			if (!readonly && editSections.length) {
				actionButtons.push(E('button', {
					'class': 'btn cbi-button-edit',
					'click': () => this.openEditModal(bay, tree, editSections)
				}, _('Edit')));
			}
			if (bay.device && bay.canPowerOff) {
				actionButtons.push(E('button', {
					'class': 'btn cbi-button-remove',
					'disabled': (readonly || holders.length > 0 || bayMounted) ? true : null,
					'title': holders.length > 0
						? _('Deactivate volume in Volume & RAID Topology first')
						: (bayMounted ? _('Unmount filesystem in Mounted File Systems first') : ''),
					'click': ui.createHandlerFn(this, powerBays, [ bay ], mountedDevs, 'off', _('Powering off %h').format(bay.label))
				}, _('Power Off')));
			}
			else if (!bay.device && bay.canPowerOn) {
				actionButtons.push(E('button', {
					'class': 'btn cbi-button-apply',
					'disabled': readonly ? true : null,
					'click': ui.createHandlerFn(this, powerBays, [ bay ], mountedDevs, 'on', _('Powering on %h').format(bay.label))
				}, _('Power On')));
			}

			return E('tr', { 'class': 'tr', 'data-dev': bay.device || null, 'data-disk': bay.device || null }, [
				E('td', { 'class': 'td' }, E('strong', {}, [ bay.label ])),
				E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, bay.device ? '/dev/' + bay.device : '—'),
				E('td', { 'class': 'td' }, [ (tree && tree.hwModel) || '—' ]),
				E('td', { 'class': 'td' }, (tree && tree.mediaType) || '—'),
				E('td', { 'class': 'td', 'style': 'white-space:nowrap;' }, (tree && tree.size != null) ? '%1024.2mB'.format(tree.size) : '—'),
				E('td', { 'class': 'td' }, links.length ? E('span', {}, links) : '—'),
				E('td', { 'class': 'td' }, statusBadge)
			].concat(pluginCells, [
				E('td', { 'class': 'td cbi-section-actions' }, actionButtons.length
					? E('div', { 'style': 'display:inline-flex; gap:0.4em; white-space:nowrap;' }, actionButtons)
					: '—')
			]));
		});

		const sections = [
			E('h2', {}, _('Backing Devices')),
			E('div', { 'class': 'cbi-map-descr' }, _('Physical storage drives and hot-swappable bays. Unmount filesystems and deactivate volumes before powering off a drive.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Physical Drives & Bays')),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Bay / Port')), E('th', { 'class': 'th' }, _('Device')),
						E('th', { 'class': 'th' }, _('Model')), E('th', { 'class': 'th' }, _('Media')),
						E('th', { 'class': 'th' }, _('Size')), E('th', { 'class': 'th' }, _('In Use')),
						E('th', { 'class': 'th' }, _('Status'))
					].concat(extraHeaders, [
						E('th', { 'class': 'th cbi-section-actions' }, '')
					]))
				].concat(bayRows.length ? bayRows : [ E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', 'colspan': String(8 + extraHeaders.length) }, _('No physical backing devices detected.')) ]) ])),
				bayRows.length ? E('div', { 'class': 'cbi-section-create' }, [
					E('button', {
						'class': 'btn cbi-button-apply',
						'disabled': (readonly || !bays.some(b => !b.device && b.canPowerOn)) ? true : null,
						'click': ui.createHandlerFn(this, powerBays, bays, mountedDevs, 'on', null)
					}, _('Power On All')),
					' ',
					E('button', {
						'class': 'btn cbi-button-remove',
						'disabled': (readonly || !bays.some(b => b.device && b.canPowerOff && !(b.holders && b.holders.length) && !isBayMounted(b, mountedDevs))) ? true : null,
						'click': ui.createHandlerFn(this, powerBays, bays, mountedDevs, 'off', null)
					}, _('Power Off All'))
				]) : null
			].filter(Boolean))
		];

		const childDevs = new Set();
		const markSlaves = node => {
			for (let s of (node.slaves || [])) { childDevs.add(s.dev); markSlaves(s); }
		};
		stackedDevs.forEach(name => { if (inspected[name]) markSlaves(inspected[name]); });

		const seenStacks = new Set();
		const stackTrees = [];
		for (let name of stackedDevs) {
			const t = inspected[name];
			if (!t || !t.slaves || !t.slaves.length || childDevs.has(t.dev)) continue;
			const key = t.dmName || t.dev;
			if (!seenStacks.has(key)) { seenStacks.add(key); stackTrees.push(t); }
		}

		if (stackTrees.length || inactiveVolumes.length) {
			const topoRows = [];
			stackTrees.forEach(tree => {
				const rows = storage.buildDeviceRows(tree, '', true, true);
				const mountPaths = Array.from(new Set(
					(mountsByDev['/dev/' + tree.dev] || []).concat(tree.dmName ? (mountsByDev['/dev/mapper/' + tree.dmName] || []) : [])
				));
				const isMounted = mountPaths.length > 0;

				rows.forEach((tr, idx) => {
					const isRootVol = (idx === 0) && /^(dm-\d+|md\d+)$/.test(tree.dev || '');
					const links = [];
					if (isRootVol && isMounted)
						mountPaths.forEach((mp, i) => {
							if (i > 0) links.push(', ');
							links.push(E('a', { 'href': L.url('admin/system/mounts/mounted') + '#' + encodeURIComponent(mp) }, [ mp ]));
						});
					tr.insertBefore(E('td', { 'class': 'td' }, links.length ? E('span', {}, links) : '—'), tr.lastElementChild);
					tr.appendChild(E('td', { 'class': 'td cbi-section-actions' },
						isRootVol ? E('button', {
							'class': 'btn cbi-button-remove',
							'disabled': (readonly || isMounted) ? true : null,
							'title': isMounted ? _('Unmount filesystem in Mounted File Systems first') : '',
							'click': ui.createHandlerFn(this, setVolumesActive, [ tree ], false, _('Deactivating %h').format(tree.dmName || ('/dev/' + tree.dev)))
						}, _('Deactivate')) : '—'
					));
				});
				topoRows.push(...rows);
			});

			inactiveVolumes.forEach(vol => {
				const statusBadge = vol.missingDevices ? storage.renderBadge('warning', _('Missing disk')) : storage.renderBadge('notice', _('Inactive'));
				topoRows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, '/dev/mapper/' + vol.name),
					E('td', { 'class': 'td' }, vol.name), E('td', { 'class': 'td' }, vol.type),
					E('td', { 'class': 'td', 'style': 'white-space:nowrap;' }, vol.size > 0 ? '%1024.2mB'.format(vol.size) : '—'),
					E('td', { 'class': 'td' }, '—'), E('td', { 'class': 'td' }, statusBadge),
					E('td', { 'class': 'td cbi-section-actions' }, E('button', {
						'class': 'btn cbi-button-apply',
						'disabled': (readonly || vol.missingDevices) ? true : null,
						'title': vol.missingDevices ? _('Power on all backing disks before activating') : '',
						'click': ui.createHandlerFn(this, setVolumesActive, [ vol ], true, _('Activating %s').format(vol.name))
					}, _('Activate')))
				]));
				(vol.slaves || []).forEach((sl, sidx) => {
					const prefix = (sidx === vol.slaves.length - 1) ? '└─ ' : '├─ ';
					topoRows.push(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, [ prefix, E('strong', {}, '/dev/' + sl) ]),
						E('td', { 'class': 'td' }, '—'), E('td', { 'class': 'td' }, _('Partition')),
						E('td', { 'class': 'td' }, '—'), E('td', { 'class': 'td' }, '—'),
						E('td', { 'class': 'td' }, storage.renderBadge('notice', _('Inactive'))),
						E('td', { 'class': 'td cbi-section-actions' }, '—')
					]));
				});
			});

			const unmountedRoots = stackTrees.filter(t => /^(dm-\d+|md\d+)$/.test(t.dev || '') && !isVolumeMounted(t, mountedDevs));
			sections.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Volume & RAID Topology')),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Device')), E('th', { 'class': 'th' }, _('Volume / Model')),
						E('th', { 'class': 'th' }, _('Type')), E('th', { 'class': 'th' }, _('Size')),
						E('th', { 'class': 'th' }, _('In Use')), E('th', { 'class': 'th' }, _('Status')), E('th', { 'class': 'th cbi-section-actions' }, '')
					])
				].concat(topoRows)),
				E('div', { 'class': 'cbi-section-create' }, [
					E('button', { 'class': 'btn cbi-button-apply', 'disabled': (readonly || !inactiveVolumes.some(v => !v.missingDevices)) ? true : null, 'click': ui.createHandlerFn(this, setVolumesActive, inactiveVolumes, true, null) }, _('Activate All')),
					' ',
					E('button', { 'class': 'btn cbi-button-remove', 'disabled': (readonly || !unmountedRoots.length) ? true : null, 'click': ui.createHandlerFn(this, setVolumesActive, unmountedRoots, false, null) }, _('Deactivate All'))
				])
			]));
		}

		const container = E('div', { 'class': 'cbi-map' }, sections);
		requestAnimationFrame(() => highlightTargetDevice(container));
		if (!this._polling) {
			this._polling = true;
			poll.add(() => this.refresh(false), 5);
		}
		return container;
	},

	_doSave(ev) {
		return uci.save()
			.then(() => ui.changes.init())
			.then(() => this.refresh(false));
	},

	_doSaveApply(ev, mode) {
		return this._doSave(ev)
			.then(() => ui.changes.apply(mode == '0'))
			.then(() => this.refresh(true));
	},

	_doReset(ev) {
		const plugins = this._plugins || [];
		return Promise.all(plugins.map(p => typeof p.onReset === 'function' ? p.onReset() : null))
			.then(() => this.refresh(true));
	},

	handleSaveApply: null, handleSave: null, handleReset: null
});
