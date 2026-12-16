'use strict';
'require baseclass';
'require rpc';
'require tools.storage as storage';
'require view.dashboard.lib.charts as charts';

const callMountPoints = rpc.declare({
	object: 'luci',
	method: 'getMountPoints',
	expect: { result: [] }
});

const MountSkipList = [
	'/rom',
	'/tmp',
	'/dev',
	'/overlay',
	'/'
];

function getStorageMounts(mountList) {
	return (Array.isArray(mountList) ? mountList : []).filter(m => {
		if (MountSkipList.includes(m.mount) || !m.device || m.device.indexOf('/dev/') !== 0)
			return false;
		if (/^\/dev\/(mtdblock|ubi)/.test(m.device))
			return false;
		return true;
	});
}

function getVolumeKey(entry, tree) {
	if (tree && tree.dmName)
		return 'dm:' + tree.dmName;
	if (entry.device.indexOf('/dev/mapper/') === 0)
		return 'dm:' + entry.device.slice(12);
	return 'dev:' + (tree ? tree.dev : entry.device.slice(5));
}

function progressbar(percent, text) {
	return E('div', { 'class': 'cbi-progressbar', 'title': text }, [
		E('div', { 'style': 'width:%.2f%%'.format(Math.max(0, Math.min(100, percent))) })
	]);
}

return baseclass.extend({
	widgets: [
		{ id: 'storage', slot: 'cards', title: _('Storage'), order: 45 },
		{ id: 'storage', slot: 'tabs', title: _('Storage'), order: 45 }
	],

	available() {
		return L.resolveDefault(callMountPoints(), []).then(mounts =>
			getStorageMounts(mounts).length > 0
		);
	},

	load() {
		return L.resolveDefault(callMountPoints(), []).then(mounts => {
			const storageMounts = getStorageMounts(mounts);
			const cache = {};
			const devNames = storageMounts.map(entry => entry.device.slice(5));

			return Promise.all(
				devNames.map(d => L.resolveDefault(storage.inspectBlockDevice(d, null, cache), null))
			).then(results => {
				const trees = {};
				devNames.forEach((d, idx) => { trees[d] = results[idx]; });
				return { mounts: storageMounts, trees: trees };
			});
		});
	},

	renderCard(data) {
		const mounts = data ? data.mounts : [];
		const trees = data ? data.trees : {};
		const issues = [];
		const seenIssues = {};
		const seenVolumes = {};
		let totalSize = 0;
		let totalUsed = 0;

		mounts.forEach(entry => {
			const tree = trees[entry.device.slice(5)];
			const volKey = getVolumeKey(entry, tree);

			if (entry.size > 0 && !seenVolumes[volKey]) {
				seenVolumes[volKey] = true;
				totalSize += entry.size;
				totalUsed += Math.max(0, entry.size - (entry.free || 0));
			}

			if (tree) {
				storage.collectHealthIssues(tree).forEach(issue => {
					if (!seenIssues[issue.detail]) {
						seenIssues[issue.detail] = true;
						issues.push(issue);
					}
				});
			}
		});

		const hasImportant = issues.some(i => i.tone === 'important');
		const value = issues.length
			? [ storage.renderBadge(hasImportant ? 'important' : 'warning', issues[0].label) ]
			: [ totalSize > 0 ? '%d%%'.format(Math.round(100 * totalUsed / totalSize)) : _('Healthy') ];

		const sub = issues.length
			? [ issues.map(i => i.detail).join('; ') ]
			: [ totalSize > 0
				? '%1024.1mB / %1024.1mB'.format(totalUsed, totalSize)
				: N_(mounts.length, '%d volume', '%d volumes').format(mounts.length) ];

		return charts.kpi({
			icon: 'storage',
			title: _('Storage'),
			value: value,
			sub: sub
		});
	},

	renderTab(data) {
		const mounts = data ? data.mounts : [];
		const trees = data ? data.trees : {};

		if (!mounts.length)
			return E('p', {}, E('em', {}, _('No storage devices mounted.')));

		const volumeRows = [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Device')),
				E('th', { 'class': 'th' }, _('Mount Point')),
				E('th', { 'class': 'th' }, _('Usage')),
				E('th', { 'class': 'th' }, _('Status'))
			])
		];

		const seenTrees = {};
		const backingRows = [];

		mounts.forEach(entry => {
			const devName = entry.device.slice(5);
			const tree = trees[devName];
			const used = entry.size > 0 ? Math.max(0, entry.size - (entry.free || 0)) : 0;
			const pct = entry.size > 0 ? (100 * used / entry.size) : 0;
			const usageText = entry.size > 0
				? '%1024.1mB / %1024.1mB (%d%%)'.format(used, entry.size, Math.round(pct))
				: '—';

			const issues = [];
			const seenTabIssues = {};
			if (tree) {
				storage.collectHealthIssues(tree).forEach(issue => {
					if (!seenTabIssues[issue.detail]) {
						seenTabIssues[issue.detail] = true;
						issues.push(issue);
					}
				});
			}

			const statusBadge = issues.length
				? storage.renderBadge(
					issues.some(i => i.tone === 'important') ? 'important' : 'warning',
					issues.map(i => i.detail).join('; ')
				)
				: (tree ? storage.formatNodeStatus(tree) : storage.renderBadge('success', _('Active')));

			const devLabel = [ E('strong', {}, entry.device) ];
			if (tree && tree.dmName)
				devLabel.push(E('span', { 'style': 'opacity:0.75;' }, ' (' + tree.dmName + ')'));

			volumeRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'style': 'white-space:nowrap;' }, devLabel),
				E('td', { 'class': 'td' }, entry.mount),
				E('td', { 'class': 'td' }, entry.size > 0 ? [
					progressbar(pct, usageText),
					E('div', { 'style': 'margin-top:0.25em; font-size:90%;' }, usageText)
				] : '—'),
				E('td', { 'class': 'td' }, statusBadge)
			]));

			if (tree && !seenTrees[tree.dev]) {
				seenTrees[tree.dev] = true;
				backingRows.push(...storage.buildDeviceRows(tree, '', true, true));
			}
		});

		const content = [
			E('table', { 'class': 'table' }, volumeRows)
		];

		if (backingRows.length) {
			content.push(
				E('h4', {}, _('Backing Devices')),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Device')),
						E('th', { 'class': 'th' }, _('Volume / Model')),
						E('th', { 'class': 'th' }, _('Type')),
						E('th', { 'class': 'th' }, _('Size')),
						E('th', { 'class': 'th' }, _('Status'))
					])
				].concat(backingRows))
			);
		}

		return E('div', {}, content);
	},

	render(data) {
		return {
			cards: [
				{ id: 'storage', node: () => this.renderCard(data) }
			],
			tabs: [
				{ id: 'storage', title: _('Storage'), content: () => this.renderTab(data) }
			]
		};
	}
});
