'use strict';
'require baseclass';
'require fs';

function resolveParentDiskFallback(devName) {
	const m = devName.match(/^((?:nvme\d+n\d+|mmcblk\d+(?:boot\d+|rpmb)?|md\d+|dm-\d+|loop\d+|nbd\d+))p\d+$/) ||
	          devName.match(/^([a-z]+)\d+$/);
	return m ? m[1] : devName;
}

function resolveParentDisk(devName, cache) {
	cache._blockDisks = cache._blockDisks || L.resolveDefault(fs.list('/sys/block'), null);

	return cache._blockDisks.then(function(entries) {
		if (!Array.isArray(entries))
			return resolveParentDiskFallback(devName);

		const candidates = entries
			.map(e => e.name)
			.filter(name => name && name !== devName && devName.startsWith(name));

		if (!candidates.length)
			return devName;

		return Promise.all(
			candidates.map(name =>
				L.resolveDefault(fs.trimmed('/sys/class/block/' + name + '/' + devName + '/partition'), null)
			)
		).then(parts => {
			const parent = candidates.find((name, i) => parts[i] != null && parts[i] !== '');
			return parent || resolveParentDiskFallback(devName);
		});
	});
}

function detectDmRole(dmName, dmUuid) {
	if (dmUuid && dmUuid.indexOf('CRYPT-') === 0)
		return _('Encrypted');
	if (dmName) {
		if (/_mlog$/.test(dmName))
			return _('Mirror log');
		if (/_mimage_\d+$/.test(dmName))
			return _('Mirror leg');
		if (/_rimage_\d+$/.test(dmName))
			return _('RAID image');
		if (/_rmeta_\d+$/.test(dmName))
			return _('RAID metadata');
	}
	if (dmUuid && dmUuid.indexOf('LVM-') === 0)
		return 'LVM';
	return null;
}

function resolveDmAlias(dmAlias, cache) {
	if (!cache._dmNameMap) {
		cache._blockDisks = cache._blockDisks || L.resolveDefault(fs.list('/sys/block'), null);
		cache._dmNameMap = cache._blockDisks.then(function(entries) {
			if (!Array.isArray(entries))
				return {};

			const dmDevs = entries
				.map(e => e.name)
				.filter(name => name && name.indexOf('dm-') === 0);

			return Promise.all(
				dmDevs.map(name => L.resolveDefault(fs.trimmed('/sys/class/block/' + name + '/dm/name'), null))
			).then(function(names) {
				const map = {};
				dmDevs.forEach(function(dev, i) {
					if (names[i])
						map[names[i]] = dev;
				});
				return map;
			});
		});
	}

	return cache._dmNameMap.then(map => map[dmAlias] || ('mapper/' + dmAlias));
}

function resolveMdAlias(mdAlias, cache) {
	if (/^md\d+(?:p\d+)?$/.test(mdAlias))
		return Promise.resolve(mdAlias);

	if (!cache._mdNameMap) {
		cache._mdNameMap = Promise.all([
			L.resolveDefault(fs.lines('/run/mdadm/map'), []),
			L.resolveDefault(fs.list('/dev/md'), [])
		]).then(function([mapLines, devEntries]) {
			const map = {};

			if (Array.isArray(devEntries)) {
				devEntries.forEach(function(entry) {
					if (entry && entry.name && entry.target) {
						const targetPath = (typeof entry.target === 'object')
							? entry.target.name
							: entry.target;
						const target = (typeof targetPath === 'string')
							? targetPath.split('/').pop()
							: null;
						if (target)
							map[entry.name] = target;
					}
				});
			}

			if (Array.isArray(mapLines)) {
				mapLines.forEach(function(line) {
					const parts = line.trim().split(/\s+/);
					if (parts.length >= 4 && parts[3].indexOf('/dev/md/') === 0)
						map[parts[3].slice(8)] = parts[0];
				});
			}

			return map;
		});
	}

	return cache._mdNameMap.then(map => map[mdAlias] || ('md/' + mdAlias));
}

function resolveDeviceAlias(devName, cache) {
	if (!devName)
		return Promise.resolve(devName);
	if (devName.indexOf('mapper/') === 0)
		return resolveDmAlias(devName.slice(7), cache);
	if (devName.indexOf('md/') === 0)
		return resolveMdAlias(devName.slice(3), cache);

	return Promise.resolve(devName);
}

function inspectBlockDevice(devName, ancestors, cache) {
	ancestors = ancestors || {};
	cache = cache || {};

	if (!devName)
		return Promise.resolve(null);

	return resolveDeviceAlias(devName, cache).then(function(resolvedName) {
		/* Block stacks are DAGs (e.g. a partition shared by mirror log and leg):
		 * track ancestors per branch to prevent cycles while caching sysfs reads. */
		if (!resolvedName || ancestors[resolvedName])
			return null;

		if (cache[resolvedName])
			return cache[resolvedName];

		const nextAncestors = Object.assign({}, ancestors, { [resolvedName]: true });
		const base = '/sys/class/block/' + resolvedName;

		cache[resolvedName] = Promise.all([
			L.resolveDefault(fs.trimmed(base + '/size'), null),
			L.resolveDefault(fs.trimmed(base + '/ro'), null),
			L.resolveDefault(fs.trimmed(base + '/dm/name'), null),
			L.resolveDefault(fs.trimmed(base + '/dm/uuid'), null),
			L.resolveDefault(fs.trimmed(base + '/dm/suspended'), null),
			L.resolveDefault(fs.trimmed(base + '/md/level'), null),
			L.resolveDefault(fs.trimmed(base + '/md/raid_disks'), null),
			L.resolveDefault(fs.trimmed(base + '/md/degraded'), null),
			L.resolveDefault(fs.trimmed(base + '/md/sync_action'), null),
			L.resolveDefault(fs.trimmed(base + '/partition'), null),
			L.resolveDefault(fs.list(base + '/slaves'), [])
		]).then(function(res) {
			const sectors = parseInt(res[0], 10);
			const dmName = res[2] || null;
			const dmUuid = res[3] || null;
			const mdLevel = res[5] || null;
			const partNum = parseInt(res[9], 10);
			const isPartition = !isNaN(partNum) && partNum > 0;
			const slaveEntries = Array.isArray(res[10]) ? res[10] : [];

			const leafInfo = slaveEntries.length
				? Promise.resolve([])
				: (isPartition ? resolveParentDisk(resolvedName, cache) : Promise.resolve(resolvedName)).then(function(parentDisk) {
					if (isPartition && (!parentDisk || parentDisk === resolvedName))
						return [];

					const diskBase = '/sys/class/block/' + parentDisk;
					return Promise.all([
						L.resolveDefault(fs.trimmed(diskBase + '/device/vendor'), null),
						L.resolveDefault(fs.trimmed(diskBase + '/device/model'), null),
						L.resolveDefault(fs.trimmed(diskBase + '/device/state'), null),
						L.resolveDefault(fs.trimmed(diskBase + '/queue/rotational'), null),
						Promise.resolve(parentDisk)
					]);
				});

			return Promise.all([
				leafInfo,
				Promise.all(slaveEntries.map(entry => inspectBlockDevice(entry.name, nextAncestors, cache)))
			]).then(function([hw, slaveNodes]) {
				const hwModel = [hw[0], hw[1]].filter(Boolean).join(' ') || null;
				const mediaType = hw[3] === '0' ? 'SSD' : (hw[3] === '1' ? 'HDD' : null);

				return {
					dev: resolvedName,
					parentDisk: hw[4] || null,
					size: !isNaN(sectors) ? sectors * 512 : null,
					readOnly: res[1] === '1',
					dmName: dmName,
					dmRole: detectDmRole(dmName, dmUuid),
					suspended: res[4] === '1',
					md: mdLevel ? {
						level: mdLevel,
						disks: parseInt(res[6], 10) || 0,
						degraded: parseInt(res[7], 10) || 0,
						syncAction: res[8] || null
					} : null,
					hwModel: hwModel,
					diskState: hw[2] || null,
					mediaType: mediaType,
					slaves: slaveNodes.filter(Boolean)
				};
			});
		});

		return cache[resolvedName];
	});
}

const BADGE_STYLES = {
	important: 'background-color:var(--error-color-high, #c43c35); color:#fff;',
	warning:   'background-color:var(--warn-color-high, #d97706); color:#fff;',
	success:   'background-color:var(--success-color-high, #468847); color:#fff;',
	notice:    'background-color:var(--border-color-high, #6c757d); color:#fff;'
};

function renderBadge(tone, text) {
	return E('span', {
		'class': 'label ' + (tone || 'notice'),
		'style': BADGE_STYLES[tone] || BADGE_STYLES.notice
	}, [ text ]);
}

function getNodeIssue(node) {
	if (node.suspended)
		return { tone: 'important', label: _('Suspended'), detail: _('%s is suspended').format('/dev/' + node.dev) };
	if (node.md && node.md.degraded > 0)
		return { tone: 'important', label: _('Degraded (%d)').format(node.md.degraded), detail: _('%s is degraded').format('/dev/' + node.dev) };
	if (node.diskState && node.diskState !== 'running' && node.diskState !== 'live')
		return { tone: 'important', label: node.diskState, detail: _('%s state: %s').format('/dev/' + node.dev, node.diskState) };
	if (node.md && node.md.syncAction && node.md.syncAction !== 'idle')
		return { tone: 'warning', label: node.md.syncAction, detail: _('%s: %s').format('/dev/' + node.dev, node.md.syncAction) };

	return null;
}

function formatNodeStatus(node) {
	const issue = getNodeIssue(node);
	if (issue)
		return renderBadge(issue.tone, issue.label);
	if (node.readOnly)
		return renderBadge('notice', _('Read-only'));

	return renderBadge('success', _('Active'));
}

function collectHealthIssues(node, issues) {
	issues = issues || [];
	const issue = getNodeIssue(node);
	if (issue)
		issues.push(issue);

	for (const s of (node.slaves || []))
		collectHealthIssues(s, issues);

	return issues;
}

function buildDeviceRows(node, prefix, isLast, isRoot) {
	const connector = isRoot ? '' : (prefix + (isLast ? '└─ ' : '├─ '));
	const nextPrefix = isRoot ? '' : (prefix + (isLast ? '   ' : '│  '));

	const roleParts = [];
	if (node.dmRole)
		roleParts.push(node.dmRole);
	if (node.md && node.md.level) {
		const level = String(node.md.level).toUpperCase();
		roleParts.push(node.md.disks
			? '%s (%d %s)'.format(level, node.md.disks, _('disks'))
			: level);
	}
	if (node.mediaType)
		roleParts.push(node.mediaType);

	const row = E('tr', {
		'class': 'tr',
		'data-dev': node.dev,
		'data-disk': node.parentDisk || null
	}, [
		E('td', { 'class': 'td', 'style': 'white-space:nowrap; font-family:monospace;' }, [
			connector,
			E('strong', {}, '/dev/' + node.dev)
		]),
		E('td', { 'class': 'td' }, [ node.dmName || node.hwModel || '—' ]),
		E('td', { 'class': 'td' }, roleParts.join(' · ') || _('Partition')),
		E('td', { 'class': 'td', 'style': 'white-space:nowrap;' },
			node.size != null ? '%1024.2mB'.format(node.size) : '—'),
		E('td', { 'class': 'td' }, formatNodeStatus(node))
	]);

	const slaves = node.slaves || [];
	return [ row ].concat(...slaves.map((slave, idx) =>
		buildDeviceRows(slave, nextPrefix, idx === slaves.length - 1, false)
	));
}

return baseclass.extend({
	inspectBlockDevice: inspectBlockDevice,
	getNodeIssue: getNodeIssue,
	formatNodeStatus: formatNodeStatus,
	collectHealthIssues: collectHealthIssues,
	renderBadge: renderBadge,
	buildDeviceRows: buildDeviceRows
});
