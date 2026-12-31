'use strict';
'require baseclass';
'require form';
'require rpc';
'require uci';
'require ui';
'require consolelive.setup as setup';
'require consolelive.studio as studio';

const { button, text } = studio;
const invoke = rpc.declare({
	object: 'consolelive', method: 'account', params: ['action', 'profile', 'revision', 'value'],
	expect: { '': {} }
});
const issues = {
	unavailable: _('Account service not ready. Make sure you saved and applied your settings, then try again.'),
	missing: _('Account management is unavailable. Check the installation.'),
	config: _('Check the app credentials and callback URL.'),
	permission: _('Permission to read account details was not granted. Check app permissions and authorize again.'),
	device_offline: _('No device online. Open the approved app on your phone and keep it in the foreground.'),
	broker_version: _('The device or companion service does not support separate sign-in. Update both.'),
	owned: _('This account is starting or ending a broadcast. Check the session in Live Management first.'),
	oauth: _('No valid authorization received. Check the app settings and permissions, then try again.')
};
const names = { bili: _('Bilibili Live'), douyin: _('Douyin device'), douyin_web: _('Douyin website') };
const keys = {
	douyin_web: ['dy_client', 'dy_secret', 'dy_redirect', 'dy_broker', 'dy_broker_key']
};

function reason(data) {
	if (!issues[data.error]) return studio.humanError(data);
	const message = issues[data.error];
	return Number.isInteger(data.code) ? _('%s (error code %d)').format(message, data.code) : message;
}

async function call(action, row = {}, value = '') {
	const response = await invoke(action, row.profile || '', row.revision || '', value);
	if (!response.ok) throw { userMessage: reason(response) };
	return response;
}

function external(label, url) {
	return text('a', label, {
		href: url, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer'
	});
}

function settings(view, section) {
	const fields = {};
	// Website identity has no role in a broadcast. Keep existing (including
	// incomplete) settings editable so owners can still clear their grant.
	if (!keys.douyin_web.some(key => uci.get('consolelive', 'main', key))) return fields;
	function field(type, key, label, hint) {
		const option = section.taboption('accounts', type, key, label, hint);
		fields[key] = option;
		return option;
	}
	field(form.Value, 'dy_client', _('Douyin Client Key'), _('Use an app approved for website QR sign-in and user_info access.'));
	field(form.Value, 'dy_secret', _('Douyin Client Secret'), _('Stored in plain text in the router configuration.')).password = true;
	field(form.Value, 'dy_redirect', _('Website callback URL'), _('Enter the full registered HTTPS URL. The companion service uses /douyin/oauth.'))
		.validate = (sectionID, v) => !v || /^https:\/\/[^\s/?#@]+\/[^\s?#]*$/.test(v) || _('Enter an HTTPS callback path without query parameters');
	field(form.Value, 'dy_broker', _('Callback service base URL (optional)'), _('Leave blank to paste the callback URL manually. The companion service can complete authorization automatically.'))
		.validate = (sectionID, v) => !v || /^https:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/.test(v) || _('Enter the HTTPS base URL of the service');
	const key = field(form.Value, 'dy_broker_key', _('Router key for the callback service (optional)'), _('Enter ROUTER_KEY if using the companion service.'));
	key.password = true;
	key.validate = (sectionID, v) => !v || /^[a-zA-Z0-9._~-]{32,256}$/.test(v) || _('Check the key. It must contain at least 32 characters');
	for (const name of ['dy_client', 'dy_secret'])
		fields[name].validate = (sectionID, v) => !v || /^[!-~]+$/.test(v) || _('App credentials cannot contain spaces or Chinese characters');

	// Check optional website settings before LuCI mutates its in-memory UCI data, even
	// if the fields are collapsed or the user is on a different tab.
	function check() {
		const has = name => fields[name].formvalue('main');
		const required = {
			douyin_web: keys.douyin_web.slice(3).some(has) ? keys.douyin_web : keys.douyin_web.slice(0, 3)
		};
		for (const [kind, names] of Object.entries(required)) {
			const needed = names.some(has);
			if (!needed) continue;
			const missing = names.find(name => !has(name));
			const bad = missing || keys[kind].find(name => fields[name].isActive('main') && !fields[name].isValid('main'));
			if (!bad) continue;
			const field = fields[bad];
			select('accounts', kind);
			const input = document.getElementById(field.cbid('main'));
			input?.focus();
			const note = missing ? _('Fill in %s or clear all settings in this group.').format(field.title) :
				_('Check %s.').format(field.title) + ' ' + (field.getValidationError('main') || '');
			ui.addNotification(null, text('p', note), 'error');
			return false;
		}
		return true;
	}
	for (const name of ['handleSave', 'handleSaveApply']) {
		if (typeof view[name] !== 'function') continue;
		const run = view[name].bind(view);
		view[name] = (...args) => check() ? run(...args) : Promise.resolve();
	}
	return fields;
}

function select(tab, kind) {
	const link = document.querySelector('.cl-page .cbi-tabmenu [data-tab="' + tab + '"] a');
	if (!link) return;
	if ((tab === 'accounts' && link.closest('.cl-draft')) ||
	    (tab === 'media' && link.closest('.cl-draft-chat'))) return;
	link.click();
	const panel = kind && document.getElementById('cl-settings-' + kind);
	const provider = kind && document.querySelector('.cl-accounts [data-provider="' + kind + '"]');
	const fold = (panel || provider)?.closest('details');
	if (fold) fold.open = true;
	if (panel) {
		if (panel.hidden) document.querySelector('[aria-controls="' + panel.id + '"]')?.click();
		panel.scrollIntoView({ block: 'nearest' });
	} else if (provider) {
		provider.scrollIntoView({ block: 'nearest' });
		(provider.querySelector('[data-login="login"]:enabled, .cl-account-actions button:enabled') ||
			provider.querySelector('.cl-account-edit') || link).focus({ preventScroll: true });
	} else link.focus();
}

function status(row) {
	if (row.locked) return _('In use by a broadcast');
	if (row.state === 'staged') return _('Waiting for app settings');
	if (row.state === 'pending') return row.kind === 'douyin' ? _('Waiting for phone confirmation') : _('Waiting for authorization');
	if (row.state === 'invalid' || row.state === 'incomplete') return _('Check pending');
	if (row.state === 'checking') return _('Checking');
	if (row.state === 'authorizing' || row.state === 'finishing') return _('Completing authorization');
	if (row.state === 'cancelling') return _('Canceling');
	if (row.state === 'network') return _('Connection failed');
	if (row.state === 'saved') return _('Verification pending');
	if (row.error === 'oauth' || row.error === 'changed') return _('Authorization needs verification');
	if (row.kind === 'douyin') return row.confirmed_at ? (row.device_age < 30 ? _('Sign-in confirmed') : _('Sign-in previously confirmed')) : _('Sign-in unconfirmed');
	if (row.authorized) return _('Authorized');
	if (row.expires) return _('Authorization expired');
	return _('Unauthorized');
}

function information(row) {
	const hints = [];
	if (row.nickname) hints.push(_('Nickname %s').format(row.nickname));
	if (row.room) hints.push(_('Channel %s').format(row.room), row.room_title, { live: _('Live'), offline: _('Offline') }[row.platform]);
	if (row.authorized && row.expires) hints.push(_('Valid until %s').format(new Date(row.expires * 1000).toLocaleString()));
	if (row.confirmed_at) hints.push(_('Last confirmed %s').format(new Date(row.confirmed_at * 1000).toLocaleString()));
	if (row.device_age != null) hints.push(row.device_age < 30 ? _('Phone online') : _('No contact with the phone for over 30 seconds'));
	return hints.filter(Boolean).join('  ');
}

function safeLink(raw, kind) {
	const url = new URL(raw);
	const hosts = { bili: ['account.bilibili.com'], douyin_web: ['open.douyin.com'] };
	if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts[kind]?.includes(url.hostname))
		throw { userMessage: _('Could not verify the authorization URL. Start sign-in again.') };
	return url.href;
}

async function dialog(row, update) {
	const result = await call('show', row);
	const device = row.kind === 'douyin';
	const timer = E('p', { class: 'cl-login-time' });
	const error = E('p', { class: 'cl-login-error', role: 'alert' });
	const end = Date.now() + result.seconds * 1000;
	let input, anchor, interval;
	const close = () => {
		if (input) input.value = '';
		if (anchor) anchor.removeAttribute('href');
		window.clearInterval(interval);
		if (timer.isConnected) {
			ui.hideModal();
			timer.closest('.cl-login-modal')?.replaceChildren();
		}
	};
	const send = async (action) => {
		try {
			await call(action, row, action === 'submit' ? input.value.trim() : '');
			close();
			await update();
		} catch (e) {
			error.textContent = e.userMessage || _('Request failed. Try again.');
		}
	};
	const content = [];
	if (device) {
		content.push(text('p', _('Open the connected phone app. Under Sign-in requests, check the configuration name and confirm. This only confirms sign-in. No streaming URL will be requested.')));
	} else {
		const url = safeLink(result.link, row.kind);
		const open = safeLink(result.desktop || url, row.kind);
		const qr = row.kind !== 'douyin_web' && studio.codeMatrix(result.qr);
		const hint = row.kind === 'bili'
			? _('Scan with your phone browser or sign in to Bilibili in a new window. You still need to confirm each broadcast separately after authorizing this account.')
			: _('Open the official Douyin authorization page and scan its QR code with the Douyin app. Only access to your public profile is requested.');
		content.push(text('p', hint));
		if (qr) content.push(E('div', { class: 'cl-login-qr' }, [qr]));
		anchor = external(row.kind === 'bili' ? _('Open Bilibili authorization page') : _('Open Douyin QR sign-in'), open);
		content.push(E('p', {}, [anchor]));
		input = studio.secureField(_('Full callback URL'), _('Paste the full callback URL with code and state'));
		const submit = button(_('Submit callback'), () => send('submit'), 'cbi-button-action');
		const manual = E('div', { class: 'cl-login-manual' }, [
			text('p', _('Copy the full callback URL received by the registered app after authorization. Keep this URL private.')), input, submit
		]);
		if (result.automatic) content.push(text('p', _('Waiting for the callback service to respond.')),
			E('details', {}, [text('summary', _('Submit callback manually')), manual]));
		else content.push(manual);
	}
	content.push(timer, error, E('div', { class: 'button-row' }, [
		button(_('Continue later'), close), button(_('Cancel this request'), () => send('cancel'))
	]));
	ui.showModal(row.kind === 'bili' ? _('Authorize a Bilibili broadcaster') : (device ? _('Confirm sign-in for %s') : _('Authorize sign-in for %s')).format(names[row.kind]), content, 'cl-target-modal', 'cl-login-modal');
	const tick = () => {
		const left = Math.ceil((end - Date.now()) / 1000);
		if (!timer.isConnected || left <= 0) return close();
		timer.textContent = _('Time left for this request — %d s').format(left);
	};
	interval = window.setInterval(tick, 1000);
	tick();
	return rows => {
		if (!rows.some(r => r.profile === row.profile && r.state === 'pending' && r.revision === row.revision))
			close();
		return timer.isConnected;
	};
}

function manager(section, fields, onChange) {
	let root, panels, tip, message, activeModal, want, last, checking = false;
	let staged = false, updates = 0;
	const writable = () => !section.map.readonly;
	const profiles = studio.profiles(section, changed);
	function modified(kind) {
		return keys[kind]?.some(key => {
			const field = fields[key];
			if (!field) return false;
			const value = field.formvalue('main') || '';
			return value !== (field.cfgvalue('main') || field.default || '');
		}) || false;
	}
	function instructions() {
		const changed = staged || Object.keys(keys).some(modified);
		tip.textContent = changed ? _('Platform settings have changed. Save and apply them before authorizing.')
			: _('Watching on your LAN or already have a streaming URL? Go straight to Video relay.');
		for (const panel of Object.values(panels)) {
			const dirty = staged || modified(panel.kind);
			for (const btn of panel.list.querySelectorAll('[data-login]')) btn.disabled = dirty;
		}
	}
	async function changed() {
		onChange?.();
		const changes = await uci.changes().catch(() => ({}));
		staged = !!changes.consolelive?.length;
		last = '';
		await refresh();
	}
	async function act(action, row) {
		if (staged || modified(row.kind)) throw { userMessage: _('Save and apply the account settings first.') };
		if (action === 'show') {
			activeModal = await dialog(row, refresh);
			return;
		}
		if (action === 'forget') {
			const hint = row.kind === 'douyin' ? _('Clear the sign-in confirmation on this router? Your phone will stay signed in.')
				: _('Clear account authorization on this router? Related features will stop using this account. You can manage platform permissions on the platform itself.');
			if (!window.confirm(hint)) return;
		}
		await call(action, row);
		if (action === 'login') want = { profile: row.profile, until: Date.now() + 20000 };
		await refresh();
	}
	function item(row) {
		const id = row.profile.startsWith('target:') && row.profile.slice(7);
		const actions = [];
		const action = (label, name, primary) => {
			const control = button(label, () => act(name, row), primary ? 'cl-primary' : '');
			control.dataset.login = name;
			actions.push(control);
		};
		const busy = ['checking', 'finishing', 'cancelling', 'authorizing'].includes(row.state);
		if (!row.locked && writable() && row.revision && !busy) {
			if (row.state === 'pending') {
				action(row.kind === 'douyin' ? _('View request') : _('Continue authorization'), 'show', true);
				action(_('Cancel authorization'), 'cancel');
			} else if (row.state !== 'incomplete') {
				if (row.kind === 'douyin') {
					action(_('Confirm sign-in on phone'), 'login', true);
					action(_('Check device'), 'inspect');
					if (row.confirmed_at) action(_('Clear record'), 'forget');
				} else {
					if (!row.authorized) action(row.kind === 'bili' ? _('Authorize broadcaster') : _('Scan to check nickname'), 'login', true);
					if (row.authorized || row.expires) {
						action(row.kind === 'bili' ? _('Get channel details') : _('Check nickname again'), 'inspect', true);
						action(_('Clear authorization'), 'forget');
					}
				}
			}
		}
		if (id && !row.locked && writable() && !busy && row.state !== 'pending') {
			actions.push(button(row.kind === 'bili' ? _('Edit app') : _('Settings'), () => profiles.edit(row.kind, id)),
				button(_('Remove'), () => profiles.remove(id)));
		}
		const state = text('span', status(row), { class: 'cl-account-state',
			'data-ok': String(!row.error && !!(row.authorized || (row.confirmed_at && row.device_age < 30))) });
		const note = row.locked ? issues.owned : row.error ? reason(row) : row.state === 'incomplete' ? issues.config :
			row.state === 'network' ? _('Cannot connect to the platform. Try again later.') : '';
		return E('div', { class: 'cl-account-row', 'data-profile': row.profile }, [
			E('div', { class: 'cl-account-data' }, [
				E('div', {}, id ? [text('strong', row.label || id), state] : [state]),
				text('div', information(row)), text('div', note, { class: 'cl-account-error' })
			]), E('div', { class: 'cl-account-actions' }, actions)
		]);
	}

	function configured() {
		const rows = uci.sections('consolelive', 'target')
			.filter(t => ['bili', 'douyin'].includes(t.kind))
			.map(t => ({ profile: 'target:' + t['.name'], label: t.label || t['.name'], kind: t.kind }));
		if (uci.get('consolelive', 'main', 'dy_client')) rows.push({ profile: 'douyin_web', kind: 'douyin_web' });
		return rows;
	}
	async function refresh() {
		if (!root?.isConnected || !root.closest('[data-tab-active="true"]') || checking || !writable()) return;
		const node = root;
		checking = true;
		try {
			const expected = configured();
			const data = expected.length || activeModal ? await call('list') : { accounts: [] };
			if (node !== root) return;
			const rows = expected.map(entry => {
				if (staged) return { ...entry, state: 'staged' };
				const match = data.accounts?.find(row => row.profile === entry.profile && row.kind === entry.kind);
				return match ? { ...match, ...entry } : { ...entry, state: 'invalid', error: 'unavailable' };
			});
			message.textContent = '';
			// Keep keyboard focus, typed inputs and open configuration panels
			// across polls. The dialog owns its own expiry countdown.
			const signature = JSON.stringify(rows, (key, value) => key === 'seconds' ? undefined :
				key === 'device_age' ? value < 30 : value);
			if (signature !== last) {
				for (const panel of Object.values(panels)) {
					const items = rows.filter(row => row.kind === panel.kind);
					panel.list.replaceChildren(...items.map(item));
					panel.list.hidden = !items.length;
					if (panel.kind === 'douyin') panel.node.hidden = !items.length;
				}
				last = signature;
				instructions();
			}
			if (activeModal && !activeModal(rows)) activeModal = null;
			if (want && Date.now() > want.until) want = null;
			if (want && !activeModal) {
				const pending = rows.find(row => row.profile === want.profile && row.state === 'pending');
				if (pending && !document.body.classList.contains('modal-overlay-active')) {
					want = null;
					await act('show', pending);
				}
			}
		} catch (e) {
			message.textContent = e.userMessage || _('Cannot read account status. Check administrator permissions.');
		} finally {
			checking = false;
		}
	}

	function render(take) {
		const first = ++updates;
		last = '';
		panels = {};
		message = E('div', { role: 'alert', class: 'cl-account-error' });
		tip = E('span');
		function group(kind, icon, label, hint, title, url, more) {
			const list = E('div', { class: 'cl-account-list', hidden: 'hidden', 'aria-live': 'polite' });
			panels[kind] = { list, kind };
			const fields = keys[kind] && E('div', { class: 'cl-fields cl-account-fields', hidden: 'hidden',
				id: 'cl-settings-' + kind }, [
				...take(...keys[kind]),
				text('div', _('Save and apply, then return here to complete sign-in. To remove the app configuration, clear all fields in this group.'), { class: 'cl-account-help' })
			]);
			const edit = button(title, async () => {
				if (!fields) return profiles.edit(kind);
				fields.hidden = !fields.hidden;
				edit.setAttribute('aria-expanded', String(!fields.hidden));
				edit.textContent = fields.hidden ? title : _('Collapse settings');
				if (!fields.hidden) fields.querySelector('select,input:not([type="hidden"])')?.focus({ preventScroll: true });
			}, 'cl-account-edit');
			if (kind === 'bili') edit.setAttribute('aria-label', _('Set up a Bilibili app'));
			if (fields) {
				edit.setAttribute('aria-controls', fields.id);
				edit.setAttribute('aria-expanded', 'false');
				fields.addEventListener('input', instructions);
				fields.addEventListener('change', instructions);
			}
			const group = E('div', { class: 'cl-account-group', 'data-provider': kind }, [
				E('div', { class: 'cl-account-head' }, [
					E('span', { class: 'cl-account-icon' }, [setup.icon(icon)]),
					E('div', {}, [text('h3', label), E('div', { class: 'cl-account-hint' },
						[text('span', hint), ' ', external(more, url)])]),
					...(writable() && title ? [edit] : [])
				]), ...(fields ? [fields] : []), list
			]);
			panels[kind].node = group;
			return group;
		}
		root = E('div', { class: 'cl-accounts' }, [
			E('div', { class: 'cl-next', role: 'status' }, [setup.icon('info'), tip]), message,
			group('bili', 'bili', _('Bilibili'), _('Requires an approved Open Platform app. Set up the app, then authorize the broadcaster. Chat and broadcasting need separate permissions.'),
				_('Set up app'), 'https://openhome.bilibili.com/', _('Open Platform')),
			...(configured().some(row => row.kind === 'douyin') ? [
				group('douyin', 'phone', _('Existing Douyin broadcasting devices'), _('Manage connected devices only. You need your own approved mobile app and companion service. The standard Douyin app cannot receive these requests.'),
					'', 'https://developer.open-douyin.com/capacity-center-page/capacity-detail/7205180718773714981', _('Requirements'))
			] : []),
			...(fields.dy_client ? [
				group('douyin_web', 'web', _('Existing Douyin website authorization'), _('Only checks your nickname. It cannot start a broadcast, obtain a streaming URL or read chat.'),
					_('Edit website settings'), 'https://developer.open-douyin.com/docs/resource/zh-CN/dop/ability/open-data/get-user-info-solution', _('Profile access'))
			] : [])
		]);
		requestAnimationFrame(() => {
			if (first !== updates || !root.isConnected) return;
			root.closest('[data-tab]')?.addEventListener('cbi-tab-active', changed);
			if (writable()) {
				instructions();
				if (root.closest('[data-tab-active="true"]')) changed();
			} else tip.textContent = _('Administrator permissions are required to set up platforms.');
		});
		return root;
	}
	return { render, refresh };
}

function init(node) {
	const route = () => {
		if (node.closest('.cl-draft-chat')) select('chat');
		else if (location.hash === '#accounts' && node.closest('.cl-draft')) select('media');
		else if (['#accounts', '#chat', '#media'].includes(location.hash)) select(location.hash.slice(1));
	};
	node.addEventListener('click', ev => {
		const tab = ev.target.closest('.cbi-tabmenu li[data-tab]')?.dataset.tab;
		if (!tab) return;
		const url = new URL(location.href);
		if (tab === 'accounts' || ['#accounts', '#chat', '#media'].includes(url.hash)) {
			url.hash = tab;
			history.replaceState(history.state, '', url);
		}
	});
	window.addEventListener('hashchange', route);
	requestAnimationFrame(route);
}

return baseclass.extend({ settings, manager, select, init });
