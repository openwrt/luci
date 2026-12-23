'use strict';
'require view';
'require form';
'require tools.widgets as widgets';
'require rpc';
'require poll';
'require uci';
'require consolelive.studio as studio';
'require consolelive.setup as setup';
'require consolelive.accounts as accounts';
'require consolelive.connection as connection';

const getStatus = rpc.declare({
	object: 'consolelive', method: 'status', expect: { '': {} }
});
const getComments = rpc.declare({
	object: 'consolelive', method: 'comments', expect: { '': {} }
});
const getHostHints = rpc.declare({
	object: 'luci-rpc', method: 'getHostHints', expect: { '': {} }
});

const changeVolume = rpc.declare({
	object: 'consolelive', method: 'volume', params: ['level'], expect: { '': {} }, reject: true
});

function broadcastVolume() {
	const slider = E('input', { type: 'range', id: 'cl-gain', min: 50, max: 300, step: 10,
		'aria-describedby': 'cl-gain-note' });
	const amount = E('output', { for: 'cl-gain', dir: 'ltr' });
	const reset = E('button', { type: 'button' }, _('Reset to 100%'));
	const note = E('p', { id: 'cl-gain-note', role: 'status' });
	const node = E('div', { class: 'cl-volume', hidden: '' }, [
		E('label', { for: 'cl-gain' }, [setup.icon('volume'), _('Broadcast volume')]),
		slider, amount, reset, note
	]);
	let saved = 100, editing = false, saving = false, error = '', revision = 0, timer;
	function show(level) {
		slider.value = String(level);
		const text = level + '%';
		if (amount.textContent !== text) {
			amount.textContent = text;
			slider.setAttribute('aria-valuetext', text);
			slider.style.setProperty('--cl-level', (level - slider.min) * 100 / (slider.max - slider.min) + '%');
		}
		reset.disabled = saving || level === 100;
		reset.dataset.original = String(level === 100);
	}
	function update(state, version = revision) {
		if (saving || editing || version !== revision) return;
		node.hidden = !state.enabled || !Number.isInteger(state.volume);
		if (node.hidden) return;
		saved = state.volume;
		show(saved);
		let message = _('Auto-saved for all platforms and playback links.');
		if (state.state === 'streaming') {
			if (state.audio_volume === -1)
				message = _('Volume adjustment unavailable. Original audio is playing. Check the input format and router load.');
			else if (state.audio_volume === 0)
				message = _('No audio received yet.');
			else if (state.audio_volume !== saved)
				message = _('Waiting for the router to apply the volume…');
		}
		if (note.textContent !== (error || message)) note.textContent = error || message;
	}
	async function save(level) {
		if (saving) return;
		clearTimeout(timer);
		editing = false;
		const focused = document.activeElement === slider || document.activeElement === reset;
		saving = slider.disabled = true;
		revision++;
		show(level);
		error = '';
		note.textContent = _('Saving volume…');
		const result = await changeVolume(level).catch(() => null);
		if (result?.ok && result.level === level)
			saved = level;
		else
			error = result?.error === 'pending'
				? _('Apply or discard pending settings before adjusting volume.')
				: _('Could not save the volume. Check your permissions and try again.');
		saving = slider.disabled = false;
		if (focused && document.activeElement === document.body) slider.focus();
		revision++;
		show(saved);
		note.textContent = error || _('Volume saved.');
	}
	slider.addEventListener('input', () => {
		clearTimeout(timer);
		editing = Number(slider.value) !== saved;
		show(Number(slider.value));
	});
	// Coalesce keyboard repeats and never write flash while dragging.
	slider.addEventListener('change', () => {
		clearTimeout(timer);
		timer = setTimeout(() => save(Number(slider.value)), 300);
	});
	reset.addEventListener('click', () => save(100));
	return { node, update, version: () => revision };
}

function suggestHosts(field, hints) {
	const choices = new Map();
	for (const [mac, host] of Object.entries(hints || {})) {
		const name = String(host.name || '').replace(/[^a-zA-Z0-9_.\-\u4e00-\u9fff]/g, '').slice(0, 48);
		const label = [name, /^[0-9a-f:]{17}$/i.test(mac) ? mac : ''].filter(Boolean).join(' ');
		for (const ip of L.toArray(host.ipaddrs || host.ipv4)) {
			if (/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(ip))
				choices.set(ip, label);
		}
	}
	for (const [ip, label] of choices)
		field.value(ip, label ? ip + ' (' + label + ')' : ip);
}

const mediaStates = {
	stopped: _('Service stopped'), waiting: _('Waiting for RTMP video on this router'), streaming: _('Receiving video'),
	stalled: _('No video progress for over 20 seconds'), retry: _('The last connection failed. Waiting for a new broadcast')
};
const sourceStates = {
	off: _('Chat is off'), unavailable: _('Chat service stopped'), waiting: _('Waiting for video'),
	connecting: _('Connecting to Bilibili'), ready: _('Chat connected'), config: _('Check your Bilibili app settings'),
	reconnect: _('Connection failed. Waiting to retry'), offline: _('This channel is offline'), ended: _('Broadcast ended'),
	connection_ended: _('Chat connection closed'), restricted: _('Chat stopped because this channel is restricted'),
	login: _('Authorize the Bilibili broadcaster under Platforms'), wrong_room: _('Chat stopped because the channel does not match the authorized account'),
	permission: _('Check permissions for persistent connections, then enable chat again'), missing: _('Chat component missing')
};

function timeOf(seconds) {
	return new Date(seconds * 1000).toLocaleTimeString();
}

function streamLink(label, action) {
	const field = E('input', { type: 'text', readonly: 'readonly', dir: 'ltr',
		'aria-label': label, autocomplete: 'off', spellcheck: 'false' });
	const copy = E('button', { type: 'button', class: 'btn', 'aria-live': 'polite',
		click: async () => {
			const value = field.value;
			if (!value) return;
			try {
				await navigator.clipboard.writeText(value);
				if (field.value === value) copy.textContent = _('Copied');
			} catch (err) {
				if (field.value !== value) return;
				field.focus();
				field.select();
				copy.textContent = _('Selected. Copy it manually');
			}
		}
	}, action);
	const row = E('div', { class: 'cl-link-row' }, [field, copy]);
	const note = E('p');
	const node = E('div', { class: 'cl-link' }, [row, note]);
	function update(value, message) {
		if (field.value !== (value || '')) {
			field.value = value || '';
			copy.textContent = action;
		}
		row.hidden = !value;
		if (note.textContent !== message) note.textContent = message;
	}
	return { node, update };
}

function dashboard(statusOnly) {
	const video = E('span', { class: 'cl-status' }, _('Checking status…'));
	const source = E('span', { class: 'cl-status' });
	const diagnostics = studio.diagnostics();
	const header = E('div', { class: 'cl-header' }, [
		E('h2', { name: 'content' }, [setup.emblem(), setup.wordmark()]),
		E('div', { class: 'cl-statuses' }, [video, source]),
		diagnostics.toggle
	]);
	const hint = E('p');
	const ps5Hint = E('p', { class: 'cl-local-note' });
	const ingest = streamLink(_('Server address for your streaming software'), _('Copy server address'));
	const playback = streamLink(_('HTTP-FLV link for this broadcast'), _('Copy link'));
	const readonlyLink = statusOnly && E('div', { class: 'cl-fields' },
		[E('h3', {}, setup.video.http.heading), playback.node]);
	const comments = E('div', { class: 'cl-chat-list' });
	let expanded = false;
	let lastFeed = '';
	function expand(on) {
		expanded = on;
		chatPanel.classList.toggle('cl-chat-expanded', on);
		toggle.textContent = on ? _('Back to settings') : _('Enlarge');
	}
	const toggle = E('button', { type: 'button', class: 'btn', click: () => expand(!expanded) }, _('Enlarge'));
	const chatPanel = E('div', { class: 'cl-chat-panel', hidden: 'hidden' }, [
		E('div', { class: 'cl-chat-head' }, [E('strong', {}, _('Chat for this broadcast (last 30 messages)')), toggle]), comments
	]);
	function clearComments() {
		if (expanded) expand(false);
		chatPanel.hidden = true;
		comments.textContent = '';
		lastFeed = '';
	}
	async function showComments(r) {
		if (!r.session || r.state !== 'streaming' || r.chat !== 'ready') return clearComments();
		const key = [r.session, r.feed, r.count].join('/');
		if (lastFeed === key) return;
		const response = await getComments();
		if (response.session !== r.session || response.feed !== r.feed || !Array.isArray(response.rows))
			return clearComments();
		const fragment = document.createDocumentFragment();
		for (const row of response.rows.slice().reverse()) {
			const line = E('div', { class: 'cl-chat-row' });
			line.textContent = timeOf(row.at) + '  ' + row.text;
			fragment.appendChild(line);
		}
		comments.replaceChildren(fragment);
		if (!response.rows.length) comments.textContent = _('Waiting for new messages…');
		chatPanel.hidden = false;
		lastFeed = key;
	}
	function update(r) {
		video.textContent = mediaStates[r.state] || _('Could not get status');
		video.dataset.state = r.state || 'error';
		source.dataset.state = r.chat || 'off';
		if (r.state === 'stopped' && r.enabled === false)
			video.textContent = _('Video relay is off');
		else if (r.state === 'waiting' && r.ps5_redirect)
			video.textContent = _('Waiting for PS5 broadcast');
		if (r.state === 'streaming') {
			const parts = [video.textContent];
			if (r.duration > 0) parts.push(_('%d s').format(r.duration));
			if (r.fps > 0) parts.push(_('%d fps').format(r.fps));
			if (r.bitrate > 0) parts.push(_('%d kb/s').format(r.bitrate));
			video.textContent = parts.join('  ');
		}
		const scope = r.http_scope === 'subnet' ? _('Everyone on the selected LAN can watch') : _('Only the selected device can watch');
		const reserved = r.reuse_link && (r.state === 'waiting' || r.state === 'retry');
		const audience = _('%s. Connections in use %d/%d.').format(scope, r.clients || 0, r.http_limit || 4);
		const instructions = reserved ? _('Once the broadcast starts, open the link in a player such as VLC. The link expires when the service restarts.')
			: r.reuse_link ? _('Open the link in a player such as VLC. The link expires when the service restarts.') : _('Open the link in a player such as VLC. The link expires when the broadcast ends.');
		const next = r.enabled === false ? _('Enable the relay and save the settings. You can copy the link when the broadcast starts.')
			: r.state === 'stopped' || !r.state ? _('Link unavailable. Check the relay status.')
			: _('The playback link will appear here when video arrives.');
		playback.update(r.address, r.address
			? instructions + '\n' + audience : next);
		ps5Hint.textContent = r.ps5_redirect && r.ingest && r.state === 'waiting'
			? _('On the PS5, select Broadcast → Twitch to start.')
			: _('After saving and applying, wait for “Waiting for PS5 broadcast” before starting on the console.');
		ps5Hint.hidden = !!r.ps5_redirect && r.state === 'streaming';
		const server = !r.ps5_redirect && r.ingest;
		ingest.update(server, server
			? _('Use consolelive as the stream key. Never enter a platform key here. Do not start a Twitch broadcast on the PS5 in this mode.')
			: _('Save and apply to see the server address for your streaming software.'));
		if (statusOnly) {
			readonlyLink.hidden = !r.address;
			ingest.node.hidden = !server;
		}
		const details = [];
		const consoleChat = r.ps5_redirect && r.ps5_chat && r.enabled;
		if (r.chat === 'waiting') {
			if (r.state === 'streaming') details.push(_('Waiting for a chat source'));
		} else if (r.chat !== 'off' || !consoleChat) {
			details.push(sourceStates[r.chat]);
		}
		if (r.chat === 'ready')
			details.push(_('Messages received %d, filtered %d').format((r.count || 0) + (r.filtered || 0), r.filtered || 0));
		if (consoleChat) {
			if (r.irc === 'error' || r.irc === 'rules') source.dataset.state = 'error';
			else if (r.chat === 'off') source.dataset.state = r.ps5_sent ? 'ready' : 'waiting';
			if (r.irc === 'ready') details.push(r.irc_clients > 0
				? (r.ps5_sent ? _('Chat sent to PS5') : _('PS5 chat connected')) : _('Waiting for the PS5 to connect to chat'));
			else if (r.irc === 'error') details.push(_('Could not open the PS5 chat port'));
			else if (r.irc === 'rules') details.push(_('Check the PS5 chat settings in Live Management. This page will retry automatically.'));
			else details.push(_('PS5 chat bridge stopped'));
		}
		source.textContent = details.filter(Boolean).join('  ');
		source.hidden = !source.textContent;
		const missing = [];
		if (r.low_space) missing.push(_('Router temporary storage is almost full. Check log sizes and free up space. Live status may be delayed.'));
		if (r.http_installed === false) missing.push(_('Video service component missing'));
		if (r.installed === false) missing.push(_('Chat component missing'));
		hint.textContent = missing.join('  ');
		hint.hidden = !hint.textContent;
	}
	return { node: E('div', { class: 'cl-dashboard' },
		[header, diagnostics.panel, hint, chatPanel]),
		ingest: ingest.node, playback: playback.node, readonlyLink, ps5Hint,
		update, showComments, clearComments };
}

return view.extend({
	addFooter() {
		// Without the Map, LuCI would permanently disable the buttons based
		// on the status menu. Let it inspect the mounted settings form.
		if (this.connecting) return document.createDocumentFragment();
		return setup.formActions(this.super('addFooter', []));
	},

	async load() {
		const state = getStatus().catch(() => ({}));
		const blocked = await connection.access('read');
		if (blocked) return [await state, {}, false, await connection.receive(blocked)];
		const data = await Promise.all([state, getHostHints().catch(() => ({})),
			uci.load('consolelive').then(() => !!uci.get('consolelive', 'main')).catch(() => false)]);
		if (window.location?.hash === '#connect') {
			let issue = data[2] ? await connection.access('write') : {unavailable:true};
			if (!issue) {
				const changes = await uci.changes().catch(() => null);
				if (!changes) issue = {unavailable:true};
				else if (Object.keys(changes).length) issue = {pending:true};
				else if (!data[0].state || ['streaming', 'stalled'].includes(data[0].state)) issue = {busy:true};
			}
			data.push(await connection.receive(issue));
		}
		return data;
	},

	render([initial, hints, settings, offer]) {
		if (offer && (settings || offer.denied || offer.unavailable)) {
			this.connecting = true;
			const region = E('div');
			region.appendChild(connection.review(offer, initial, async (filled, tab) => {
				this.prefilled = filled && tab;
				history.replaceState(history.state, '', location.pathname + location.search + '#' + (tab || 'media'));
				const node = await this.render([initial, hints, settings]);
				region.replaceChildren(node);
				this.connecting = false;
				region.after(this.addFooter());
				node.querySelector('.cl-review')?.focus();
			}));
			return region;
		}
		const display = dashboard(!settings);
		const control = settings && !this.prefilled ? broadcastVolume() : null;
		let status = initial, accountPanel;
		display.update(status);

		const assemble = (node, writable) => {
			const manager = studio.livePanel(writable);
			const volume = writable ? control : null;
			volume?.update(status);
			async function update() {
				const version = volume?.version();
				status = await getStatus().catch(() => ({}));
				volume?.update(status, version);
				display.update(status);
				await Promise.all([manager.refresh(), accountPanel?.refresh(),
					display.showComments(status).catch(display.clearComments)]);
			}
			poll.add(update, 2);
			manager.refresh();
			const page = E('div', { class: 'cl-page' }, [
				E('link', { rel: 'stylesheet', href: L.resource('consolelive/consolelive.css') }),
				display.node, manager.single, manager.root, node
			]);
			if (this.prefilled) {
				const draft = E('p', {class:'cl-next cl-review', role:'status', tabindex:'-1'},
					_('Review the settings, then select Save & Apply. Reset discards this draft.'));
				node.before(draft);
				// A grid or account dialog saves independently in LuCI. Keep those
				// editors out of this draft until it is saved or discarded.
				page.classList.add('cl-draft');
				if (this.prefilled === 'chat') page.classList.add('cl-draft-chat');
				const save = m.save.bind(m);
				m.save = async (...args) => {
					if (this.prefilled) {
						const error = await connection.accessError();
						if (error) throw new Error(error);
						const [changes, state] = await Promise.all([uci.changes(), getStatus()]);
						if (!changes || Object.keys(changes).length)
							throw new Error(_('Apply or revert pending changes in LuCI, then reconnect.'));
						if (!state.state) throw new Error(_('Could not get status'));
						if (['streaming', 'stalled'].includes(state.state))
							throw new Error(_('End the current broadcast before changing connections.'));
					}
					const result = await save(...args);
					this.prefilled = false;
					draft.remove();
					page.classList.remove('cl-draft', 'cl-draft-chat');
					return result;
				};
				const reset = m.reset.bind(m);
				m.reset = () => {
					if (!this.prefilled) return reset();
					uci.unload('consolelive');
					location.reload();
					return Promise.resolve();
				};
			}
			return page;
		};
		if (!settings) {
			this.handleSave = this.handleSaveApply = this.handleReset = null;
			return assemble(E('div', { class: 'cl-readonly' }, [display.ingest, display.readonlyLink,
				E('p', {}, _('Status only. You may lack permission to configure the service, or settings may be unavailable.'))]), false);
		}

		const m = new form.Map('consolelive');
		const s = m.section(form.NamedSection, 'main', 'relay');
		s.tab('media', _('Video relay'));
		s.tab('chat', _('Chat display'));
		s.tab('accounts', _('Platforms'));
		const media = (...args) => s.taboption('media', ...args);
		const chat = (...args) => s.taboption('chat', ...args);

		const enabled = media(form.Flag, 'enabled', _('Enable video relay'),
			_('Select Save & Apply to activate your settings. Use only on a trusted LAN.'));
		enabled.rmempty = false;
		const approved = media(form.Flag, 'approved', _('I have the right to share this content and permission to stream to any selected platform'),
			_('Check your permissions again if you change the source or platform.'));
		approved.depends('enabled', '1');
		approved.retain = true;
		approved.rmempty = false;
		// LuCI passes the checkbox's HTML value even when it is unchecked.
		approved.validate = id => enabled.formvalue(id) !== '1' || approved.formvalue(id) === '1' || _('Confirm your permissions first');
		const parseApproved = approved.parse;
		approved.parse = function(id) {
			if (enabled.formvalue(id) === '1' && this.formvalue(id) !== '1')
				return Promise.reject(new TypeError(_('Confirm your permissions below before enabling the relay.')));
			if (enabled.formvalue(id) !== '1' && this.formvalue(id) !== '1' &&
			    this.map?.data.get('consolelive', id, 'approved') === '1')
				this.map.data.set('consolelive', id, 'approved', '0');
			return parseApproved.call(this, id);
		};
		// Allow saving a partial configuration while the relay is off. Perform
		// the final presence check at save time using the current checkbox.
		function requiredForRelay(field, message) {
			field.rmempty = true;
			const parse = field.parse;
			field.parse = function(id) {
				if (this.isActive(id) && enabled.formvalue(id) === '1' && !this.formvalue(id))
					return Promise.reject(new TypeError(message || _('Fill in %s before enabling the relay.').format(this.title)));
				return parse.call(this, id);
			};
		}
		let o = media(form.ListValue, 'ps5_redirect', _('Video source'));
		o.value('1', _('PS5 broadcast'));
		o.value('0', _('OBS or similar (RTMP)'));
		o.default = '1';
		o.rmempty = false;
		// The initial PS5 choice may differ from the packaged (inactive)
		// value. LuCI would otherwise skip it when comparing with cfgvalue().
		o.forcewrite = true;
		o.cfgvalue = function(id) {
			const configured = uci.get('consolelive', id, 'publisher') || uci.get('consolelive', id, 'enabled') === '1';
			const saved = uci.get('consolelive', id, 'ps5_redirect');
			return configured ? (saved === '1' ? '1' : '0') : '1';
		};
		o = media(form.DummyValue, '_ps5_hint');
		o.depends('ps5_redirect', '1');
		o.renderWidget = () => display.ps5Hint;
		o = media(form.DummyValue, '_ingest');
		o.depends('ps5_redirect', '0');
		o.renderWidget = () => display.ingest;
		o = media(widgets.NetworkSelect, 'interface', _('Device network'));
		o.default = 'lan';
		o.nocreate = true;
		o.rmempty = false;
		const publisher = media(form.Value, 'publisher', _('Sender LAN IP address'),
			_('Use a fixed IP address. The router will accept video only from this device.'));
		suggestHosts(publisher, hints);
		publisher.placeholder = _('Select a device or enter a LAN IP address');
		publisher.datatype = 'ip4addr("nomask")';
		const privateIP = (sectionID, v) => !v || /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(v) || _('Enter a private IPv4 address');
		publisher.validate = privateIP;
		requiredForRelay(publisher);
		const mode = media(form.ListValue, 'mode');
		// Offer local playback on a new, inactive installation. Missing output
		// settings on a configured relay still require an explicit choice.
		if (!uci.get('consolelive', 'main', 'publisher') && uci.get('consolelive', 'main', 'enabled') !== '1' &&
			!uci.get('consolelive', 'main', 'mode')) mode.default = 'http';
		const direct = media(form.Flag, '_direct', _('Send directly to one computer (UDP)'),
			_('Only this computer will receive the video. No playback link will be created.'));
		direct.depends('mode', 'http');
		direct.depends('mode', 'lan');
		direct.load = id => uci.get('consolelive', id, 'mode') === 'lan' ? '1' : '0';
		// The switch is part of the mode selector. Only mode writes to UCI.
		direct.parse = () => Promise.resolve();
		const readMode = mode.formvalue.bind(mode);
		const output = (id, v) => v === 'http' && direct.formvalue(id) === '1' ? 'lan' : v;
		mode.formvalue = id => output(id, readMode(id));
		const renderMode = mode.renderWidget.bind(mode);
		mode.renderWidget = (id, index, value) => renderMode(id, index, value === 'lan' ? 'http' : value);
		setup.choices(mode, _('Where should the video go?'), setup.video);
		requiredForRelay(mode, _('Choose a destination before enabling the relay.'));
		if (mode.default === 'http') {
			mode.rmempty = false;
			mode.forcewrite = true;
		}
		mode.validate = (id, v) => !['studio', 'http'].includes(output(id, v)) ||
			(v === 'studio' ? status.studio_installed : status.http_installed) !== false ||
			enabled.formvalue(id) !== '1' || _('Check the video service components before enabling the relay');
		o = media(form.Value, 'grace', _('Seconds to wait for the sender to reconnect'),
			_('Only applies to broadcasts started by this app. The app requests an end to the broadcast on timeout, pause or shutdown. Set to 0 to skip the wait.'));
		o.depends('mode', 'studio');
		o.default = '15';
		o.datatype = 'range(0,90)';
		o.retain = true;
		o = media(form.Flag, 'preview', _('Also provide a LAN playback link'));
		o.depends('mode', 'studio');
		o.default = '0';
		o.retain = true;
		o = media(form.DummyValue, '_playback');
		o.depends('mode', 'http');
		o.depends({mode: 'studio', preview: '1'});
		o.renderWidget = () => display.playback;
		o = media(form.ListValue, 'http_scope', _('Who can watch'),
			_('If you select the entire LAN, anyone on the same subnet with the link can watch. Keep the link private.'));
		o.depends('mode', 'http');
		o.depends({mode: 'studio', preview: '1'});
		o.value('device', _('Selected device only'));
		o.value('subnet', _('Entire selected LAN'));
		o.default = 'device';
		o.rmempty = false;
		o.retain = true;
		o = media(form.Value, 'pc', _('Viewing device LAN IP address'));
		o.depends('mode', 'lan');
		o.depends({mode: 'http', http_scope: 'device'});
		o.depends({mode: 'studio', preview: '1', http_scope: 'device'});
		suggestHosts(o, hints);
		o.placeholder = _('Select a device or enter an address');
		o.retain = true;
		o.datatype = 'ip4addr("nomask")';
		o.validate = privateIP;
		requiredForRelay(o);
		o = media(form.Value, 'http_limit', _('Maximum simultaneous connections'),
			_('Enter 1 to 32. Each connection uses the bandwidth of one video stream.'));
		o.depends({mode: 'http', http_scope: 'subnet'});
		o.depends({mode: 'studio', preview: '1', http_scope: 'subnet'});
		o.default = '8';
		o.datatype = 'and(uinteger,range(1,32))';
		o.validate = (sectionID, value) => /^(?:[1-9]|[12][0-9]|3[0-2])$/.test(value) || _('Enter an integer from 1 to 32');
		o.rmempty = false;
		o.retain = true;
		o = media(form.Flag, 'reuse_link', _('Reuse this link for future broadcasts'),
			_('Copy the link in advance and reuse it until the relay service restarts.'));
		o.depends('mode', 'http');
		o.depends({mode: 'studio', preview: '1'});
		o.default = '0';
		o.retain = true;
		o = media(form.Value, 'url', _('Platform server URL'), _('Prefer an RTMPS URL issued by the platform. Fixed URLs and keys are stored in plain text on this router.'));
		o.depends('mode', 'rtmp');
		o.retain = true;
		o.placeholder = 'rtmp://example.com/live';
		o.password = true;
		o.validate = (sectionID, v) => !v || /^rtmps?:\/\/[^/\s]+(?:\/\S*)?$/.test(v) || _('Enter an RTMP or RTMPS URL');
		requiredForRelay(o);
		o = media(form.Value, 'key', _('Stream key'), _('Leave this blank if the URL above already includes the stream key.'));
		o.depends('mode', 'rtmp');
		o.placeholder = _('Stream key provided separately by the platform');
		o.retain = true;
		o.password = true;

		const chatEnabled = chat(form.Flag, 'bili_chat', _('Official Bilibili chat'),
			_('Requires a Bilibili Open Platform app with permission to read live chat.'));
		chatEnabled.rmempty = false;
		const biliProfile = chat(form.ListValue, 'bili_profile', _('Open Platform app'));
		function populateBiliProfiles(select) {
			if (Array.isArray(biliProfile.keylist)) biliProfile.keylist = [];
			if (Array.isArray(biliProfile.vallist)) biliProfile.vallist = [];
			const choices = [['', _('Select an authorized app')]];
			for (const target of uci.sections('consolelive', 'target'))
				if (target.kind === 'bili') choices.push([target['.name'], target.label || target['.name']]);
			if (choices.length === 1) choices[0][1] = _('No app configured');
			for (const [val, label] of choices) biliProfile.value(val, label);
			if (!select) return;
			const current = select.value;
			select.replaceChildren(...choices.map(([val, label]) => E('option', { value: val }, label)));
			select.value = choices.some(([val]) => val === current) ? current : '';
			select.disabled = !!m.readonly || choices.length === 1;
		}
		populateBiliProfiles();
		o = biliProfile;
		o.depends('bili_chat', '1');
		o.retain = true;
		o.rmempty = false;
		o.validate = (id, v) => chatEnabled.formvalue(id) !== '1' ||
			(/^[a-zA-Z0-9_]{1,48}$/.test(v) && uci.get('consolelive', v, 'kind') === 'bili') ||
			_('Set up a Bilibili app under Platforms and authorize the broadcaster, then select the app here.');
		const extChat = chat(form.Flag, 'ext_chat', _('External chat'),
			_('Receive chat from an authorized service running on this router.'));
		extChat.rmempty = false;
		const extChatKey = chat(form.Value, 'ext_chat_key', _('Access token'),
			_('Use the same token as the local chat service, at least 32 characters long.'));
		extChatKey.depends('ext_chat', '1');
		extChatKey.password = true;
		extChatKey.rmempty = false;
		extChatKey.retain = true;
		extChatKey.validate = (id, v) => extChat.formvalue(id) !== '1' ||
			/^[A-Za-z0-9._~-]{32,256}$/.test(v || '') || _('Enter 32 to 256 characters using letters, digits or . _ ~ -');
		const writeKey = extChatKey.write;
		extChatKey.write = function(id, value) {
			if (this.map.data.get('consolelive', id, 'ext_chat_key') !== value) {
				this.map.data.unset('consolelive', id, 'ext_chat_ref');
				this.map.data.unset('consolelive', id, 'ext_chat_label');
				this.map.data.set('consolelive', id, 'ps5_names', '0');
			}
			return writeKey.call(this, id, value);
		};
		const ps5Chat = chat(form.Flag, 'ps5_chat', _('Show chat on PS5'),
			_('On PS5, open Control Center, select the broadcast card and turn on Display Chat.'));
		ps5Chat.depends('ps5_redirect', '1');
		ps5Chat.default = '0';
		ps5Chat.rmempty = false;
		const names = chat(form.Flag, 'ps5_names', _('Show viewer names on PS5'),
			_('Use public names from external chat on PS5 only. Missing names appear as Viewer.'));
		names.depends({ ps5_redirect: '1', ps5_chat: '1', ext_chat: '1' });
		names.default = '0';
		names.rmempty = false;
		o = chat(form.Value, 'blocked', _('Blocked words'), _('Separate words with commas. Messages containing any of these words will be discarded.'));
		o.depends('bili_chat', '1');
		o.depends('ext_chat', '1');
		o.depends({ ps5_redirect: '1', ps5_chat: '1' });
		o.datatype = 'maxlength(512)';
		o.retain = true;
		const fields = accounts.settings(this, s);
		accountPanel = accounts.manager(s, fields, () => {
			populateBiliProfiles(m.root?.querySelector?.('[data-name="bili_profile"] select'));
		});
		setup.layout(s, accountPanel, accounts.select, control?.node);
		if (this.prefilled === 'chat') {
			// Connecting chat must not persist displayed defaults (or other
			// edits) for an unconfigured video source.
			for (const field of s.children) {
				if (field.tab === 'chat') continue;
				const parse = field.parse;
				field.parse = (...args) => this.prefilled === 'chat' ? Promise.resolve() : parse.apply(field, args);
			}
		}
		return m.render().then(node => {
			accounts.init(node);
			return assemble(node, !m.readonly);
		});
	}
});
