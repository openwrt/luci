'use strict';
'require baseclass';
'require fs';
'require uci';

function formatInterval(interval, unit) {
	const val = parseInt(interval, 10);
	if (!val || val <= 0)
		return _('Disabled');

	const labels = {
		'seconds': _('%d s').format(val),
		'minutes': _('%d min').format(val),
		'hours': _('%d h').format(val),
		'days': _('%d d').format(val)
	};
	return labels[unit] || _('%d min').format(val);
}

function resolveDiskLinks(dir, devInodes) {
	return L.resolveDefault(fs.list(dir), []).then(entries => {
		const map = {};
		for (let e of entries) {
			if (e.type !== 'symlink' || /-part\d+$/.test(e.name) || !e.target)
				continue;

			const dev = (e.target.inode && devInodes[e.target.inode]) ||
				(e.target.name && e.target.name.split('/').pop());
			if (dev)
				(map[dev] = map[dev] || []).push(dir + '/' + e.name);
		}
		return map;
	});
}

function findMatchingSection(bay, byIdMap, byPathMap) {
	if (!bay || !bay.device)
		return null;

	const candidates = new Set([
		bay.device,
		'/dev/' + bay.device,
		...(byIdMap[bay.device] || []),
		...(byPathMap[bay.device] || [])
	]);

	let match = null;
	uci.sections('hd-idle', 'hd-idle', s => {
		if (!match && s.disk && candidates.has(s.disk))
			match = s;
	});
	return match;
}

return baseclass.extend({
	poll: false,

	onReset() {
		return uci.unload('hd-idle');
	},

	load(ctx) {
		const activeDevs = (ctx.bays || []).map(b => b.device).filter(Boolean);
		return Promise.all([
			uci.load('hd-idle'),
			Promise.all(activeDevs.map(d =>
				L.resolveDefault(fs.stat('/dev/' + d), null).then(st => [d, st && st.inode])
			))
		]).then(([_, statPairs]) => {
			const devInodes = {};
			for (let [dev, inode] of statPairs) {
				if (inode) devInodes[inode] = dev;
			}
			return Promise.all([
				resolveDiskLinks('/dev/disk/by-id', devInodes),
				resolveDiskLinks('/dev/disk/by-path', devInodes)
			]).then(([byIdMap, byPathMap]) => ({ byIdMap, byPathMap }));
		});
	},

	renderBayColumns(bay, tree, state) {
		if (!bay.device || !state)
			return [{ title: _('Idle Time'), cell: '—' }];

		const sec = findMatchingSection(bay, state.byIdMap, state.byPathMap);
		const text = (sec && sec.enabled !== '0')
			? formatInterval(sec.idle_time_interval || 10, sec.idle_time_unit || 'minutes')
			: _('Disabled');

		return [{ title: _('Idle Time'), cell: text }];
	},

	renderBayEdit(bay, tree, state) {
		if (!bay.device || !state)
			return null;

		const existing = findMatchingSection(bay, state.byIdMap, state.byPathMap);
		const isEnabled = existing ? (existing.enabled !== '0') : false;

		const enabledCb = E('input', {
			'type': 'checkbox',
			'checked': isEnabled ? true : null
		});

		const intervalInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'min': '1',
			'style': 'width: 6em;',
			'value': (existing && existing.idle_time_interval) || '10'
		});

		const unitSelect = E('select', { 'class': 'cbi-input-select', 'style': 'width: auto;' }, [
			E('option', { 'value': 'seconds', 'selected': (existing && existing.idle_time_unit === 'seconds') ? true : null }, _('Seconds')),
			E('option', { 'value': 'minutes', 'selected': (!existing || !existing.idle_time_unit || existing.idle_time_unit === 'minutes') ? true : null }, _('Minutes')),
			E('option', { 'value': 'hours', 'selected': (existing && existing.idle_time_unit === 'hours') ? true : null }, _('Hours')),
			E('option', { 'value': 'days', 'selected': (existing && existing.idle_time_unit === 'days') ? true : null }, _('Days'))
		]);

		const body = E('div', {}, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Enable spin-down')),
				E('div', { 'class': 'cbi-value-field' }, [ enabledCb ])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Idle time')),
				E('div', { 'class': 'cbi-value-field' }, [ intervalInput, ' ', unitSelect ])
			])
		]);

		return {
			title: _('Idle Spin-Down (hd-idle)'),
			body,
			onSave: () => {
				const preferredDisk = (existing && existing.disk) ||
					(state.byIdMap[bay.device] && state.byIdMap[bay.device][0]) ||
					bay.device;

				const sid = existing ? existing['.name'] : uci.add('hd-idle', 'hd-idle');
				uci.set('hd-idle', sid, 'disk', preferredDisk);
				uci.set('hd-idle', sid, 'enabled', enabledCb.checked ? '1' : '0');
				uci.set('hd-idle', sid, 'idle_time_interval', String(Math.max(1, parseInt(intervalInput.value, 10) || 10)));
				uci.set('hd-idle', sid, 'idle_time_unit', unitSelect.value);
			}
		};
	}
});
