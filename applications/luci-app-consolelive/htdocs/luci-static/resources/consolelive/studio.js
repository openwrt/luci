'use strict';
'require baseclass';
'require form';
'require rpc';
'require ui';
'require uci';
'require consolelive.setup as setup';

const readStudio = rpc.declare({
	object: 'consolelive', method: 'studio', expect: { '': {} }
});
const readDiagnostics = rpc.declare({
	object: 'consolelive', method: 'diagnose', expect: { '': {} }
});
const command = rpc.declare({
	object: 'consolelive', method: 'control',
	params: ['action', 'profile', 'revision', 'value'], expect: { '': {} }
});
const kinds = {
	rtmp: _('Fixed streaming URL'), temporary: _('Temporary URL for one broadcast'),
	bili: _('Bilibili app (broadcast permission required)'), douyin: _('Douyin device (requires your own approved app)'), external: _('External broadcast service')
};
const states = {
	input_started: _('Sender started streaming'), input_lost: _('Video interrupted or broadcast ended'), input_error: _('Input error'),
	waiting: _('Waiting for video from the sender'), paused: _('Paused'), checking: _('Checking channel'),
	oauth: _('Waiting for Bilibili broadcaster authorization'), authorizing: _('Obtaining account authorization'), grant: _('Waiting for confirmation to start this broadcast'),
	douyin: _('Waiting for confirmation in the approved Douyin app'), external: _('Waiting for a streaming URL from the external service'), starting: _('Requesting a streaming URL from the platform'),
	connecting: _('Waiting for a keyframe and platform connection'), sending: _('Relaying video'), retry: _('Reconnecting'),
	closing: _('Requesting an end to the broadcast'), grace: _('Keeping this broadcast open while the sender reconnects'), no_address: _('Waiting for a temporary URL'),
	error: _('Action needed')
};
const platform = {
	live: _('Platform reports the channel is live'), offline: _('Platform reports the channel is offline'), started: _('Streaming URL received'),
	ended: _('Platform session ended'), manual: _('End of broadcast confirmed manually'),
	device_offline: _('The authorized device has not checked in recently. Keep the app online so it can end the broadcast')
};
const errors = {
	unavailable: _('Enable multiple destinations and wait for the service to be ready.'),
	action: _('This action is unavailable for the selected destination.'), busy: _('The previous action is still in progress. Try again shortly.'),
	stale: _('Destination settings have changed. Refresh before continuing.'), config: _('Check the destination type, app credentials and callback URL.'),
	uci: _('Cannot read the applied settings.'), profiles: _('Use up to 8 destinations. Names must contain 1 to 48 letters, digits or underscores.'),
	address: _('Enter a valid full RTMP or RTMPS URL.'), no_address: _('Enter a URL for this broadcast first.'),
	no_input: _('Wait for video from the sender before switching.'), area: _('Enter the approved numeric Bilibili category ID.'),
	network: _('Connection failed. Check the network, system time and certificates.'), http: _('Request denied. Check API permissions or the callback service key.'),
	platform: _('Platform API error. Use the error code to check permissions, signature and parameters.'),
	response: _('The platform response differs from the documentation. Check the approved API.'),
	unknown_start: _('Could not confirm that the broadcast started. Check the platform. Clear this record only after confirming the channel is offline.'),
	oauth: _('Account authorization is invalid or has expired. Scan the code again.'), denied: _('Authorization was denied, revoked or expired.'),
	callback: _('The callback does not match this request. Check the full response.'), expired: _('This action timed out. Start again.'),
	already_live: _('This channel is already live. The app will leave the existing broadcast running.'),
	wrong_room: _('The account does not match the Bilibili channel. Check the full channel ID or authorize the correct account.'),
	changed: _('The account or channel status changed during confirmation. This action has been stopped.'),
	duplicate: _('Another active destination uses the same URL or channel. Pause the duplicate first.'),
	banned: _('The platform has restricted broadcasting on this channel.'), ended: _('The platform session ended. Check the channel status.'),
	broker_config: _('An HTTPS callback service and a separate router key are required.'), broker: _('The callback service returned an unexpected response.'),
	close_failed: _('The end of the broadcast is unconfirmed. The service will retry. Check the platform and keep the authorized app online.'),
	orphan: _('An earlier session needs verification. Restore its app settings so the service can end that session.'),
	disconnect: _('Output connection lost.'), slow: _('This output was disconnected due to a backlog to protect other destinations.'),
	no_progress: _('No progress for two minutes. The app has requested an end to the broadcast it started. Check the network and platform permissions.'),
	input: _('Input error. Check the listening port, streaming software settings and FFmpeg.'),
	timeout: _('Connection or media timeout.'), stalled: _('The sender stopped sending video frames.'),
	dns: _('Cannot resolve the streaming server hostname.'), refused: _('Connection refused. Check the server address and port.'),
	rejected: _('The platform rejected the stream. Check your key and broadcast permissions.'), tls: _('Secure connection failed. Check certificates and system time.'),
	ffmpeg: _('FFmpeg or a required protocol is unavailable.'), codec: _('No usable H.264 keyframe found, or the media format is incompatible.'),
	internal: _('Destination error. Check the ConsoleLive service status.')
};

function text(tag, value, attrs = {}) {
	const node = E(tag, attrs);
	node.textContent = value;
	return node;
}

function humanError(data) {
	const message = errors[data.error] || _('Request incomplete. Check the service.');
	return Number.isInteger(data.code) ? _('%s (error code %d)').format(message, data.code) : message;
}

function button(label, fn, cls = '') {
	const node = text('button', label, { type: 'button', class: 'btn ' + cls, style: 'margin:.25em .5em .25em 0' });
	node.addEventListener('click', async () => {
		node.disabled = true;
		try {
			await fn();
		} catch (err) {
			ui.addNotification(null, text('p', err.userMessage || _('Action failed. Check administrator permissions and service status.')), 'error');
		} finally {
			node.disabled = false;
		}
	});
	return node;
}

async function control(row, action, value = '') {
	const result = await command(action, row.id, row.revision, value);
	if (!result.ok) throw { userMessage: humanError(result) };
	return result;
}

function codeMatrix(rows) {
	if (!Array.isArray(rows) || rows.length < 29 || rows.length > 185) return null;
	const side = rows.length;
	const size = Math.max(2, Math.floor(360 / side));
	const canvas = E('canvas', { width: side * size, height: side * size, role: 'img',
		'aria-label': _('Account or broadcast authorization QR code'), style: 'max-width:100%;height:auto;image-rendering:pixelated' });
	const context = canvas.getContext('2d');
	if (!context) return null;
	context.fillStyle = '#fff';
	context.fillRect(0, 0, side * size, side * size);
	context.fillStyle = '#000';
	rows.forEach((line, y) => {
		for (let x = 0; x < side; x++)
			if (line[x] === '#') context.fillRect(x * size, y * size, size, size);
	});
	return canvas;
}

function secureField(label, placeholder) {
	return E('input', { type: 'password', placeholder, 'aria-label': label, autocomplete: 'new-password',
		autocapitalize: 'off', spellcheck: 'false', style: 'width:100%' });
}

function stage(row) {
	const address = secureField(_('Full streaming URL for this broadcast'), 'rtmps://…');
	const clear = () => {
		address.value = '';
		ui.hideModal();
	};
	ui.showModal(_('Set a temporary URL'), [
		text('p', _('Enter the full URL issued by the platform. Saving immediately enables this destination. It waits up to 10 minutes for video and clears the URL on stop or pause.')),
		address,
		E('div', { class: 'right' }, [
			button(_('Cancel'), clear),
			button(_('Enable temporary URL'), async () => {
				await control(row, 'stage', address.value.trim());
				clear();
			}, 'cbi-button-action')
		])
	]);
}

async function authorize(row) {
	const info = await control(row, 'show');
	const oauth = info.kind === 'oauth';
	const input = secureField(_('Authorization callback'), oauth ? _('Paste the entire callback URL including code and state') : _('Paste the verified broadcast callback JSON for this session'));
	const timer = E('p');
	const end = Date.now() + info.seconds * 1000;
	const link = text('a', oauth ? _('Open Bilibili authorization in a browser') : _('Confirm the broadcast in a browser'), {
		target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer'
	});
	const url = new URL(info.desktop || info.link);
	if (url.protocol !== 'https:' || !/(^|\.)bilibili\.com$/i.test(url.hostname))
		throw { userMessage: _('Unexpected domain in the authorization link.') };
	link.href = url.href;
	const close = () => {
		input.value = '';
		link.removeAttribute('href');
		ui.hideModal();
	};
	const qr = codeMatrix(info.qr);
	const children = [
		text('p', oauth ? _('Scan with your phone browser to sign in on the Bilibili authorization page.') : _('Check the channel and category. When you confirm, the router will request a URL and start streaming.')),
		qr || text('p', _('Could not create a QR code. Use the link below.')),
		E('p', {}, [link]), timer,
		text('p', info.automatic ? _('Waiting for the callback service. You can also submit the callback received by the approved app manually.') :
			_('No callback service configured. Manually submit the callback received by the approved app.')),
		input, E('div', { class: 'right' }, [
			button(_('Close window'), close),
			button(_('Submit callback'), async () => {
				await control(row, 'submit', input.value.trim());
				close();
			}, 'cbi-button-action')
		])
	];
	ui.showModal(oauth ? _('Authorize a Bilibili broadcaster') : _('Confirm broadcast'), children);
	const tick = window.setInterval(() => {
		if (!timer.isConnected) {
			window.clearInterval(tick);
			input.value = '';
			return;
		}
		const left = Math.ceil((end - Date.now()) / 1000);
		timer.textContent = _('Authorization time remaining — %d s').format(Math.max(0, left));
		if (left <= 0) close();
	}, 1000);
	return list => {
		if (!timer.isConnected) return false;
		if (list.some(r => r.revision === row.revision && r.challenge === info.kind)) return true;
		close();
		return false;
	};
}

function copyTitle(row) {
	return button(_('Copy title'), async () => {
		try {
			await navigator.clipboard.writeText(row.title);
			ui.addNotification(null, text('p', _('Title copied.')), 'info');
		} catch (err) {
			const field = E('input', { type: 'text', readonly: 'readonly', style: 'width:100%' });
			field.value = row.title;
			ui.showModal(_('Copy the title manually'), [field, button(_('Close'), () => ui.hideModal())]);
			field.select();
		}
	});
}

function trafficGraph() {
	const caption = E('div');
	const canvas = E('canvas', { width: 960, height: 144, tabindex: 0,
		'aria-label': _('Recent input and output bitrates. Use the left and right arrow keys to review earlier readings'),
		style: 'width:100%;height:8rem;display:block;background:#121419;border-radius:8px;cursor:crosshair' });
	const context = canvas.getContext('2d');
	const root = E('details', { hidden: 'hidden', style: 'margin:.75em 0' }, [
		text('summary', _('Live bitrate (last two minutes)')),
		text('div', _('Blue shows incoming video. Green estimates the total outgoing bitrate. Readings are kept only while this page is open.')),
		canvas, caption
	]);
	let publisher = '';
	let points = [];
	let cursor = null;
	const width = canvas.width, height = canvas.height;
	const speed = value => (value / 1000).toFixed(2) + ' Mb/s';
	function draw() {
		if (!context || !points.length || !root.open) return;
		const last = points[points.length - 1];
		const max = Math.max(1000, ...points.map(p => Math.max(p.input, p.output)));
		const x = p => width * (1 - (last.time - p.time) / 120);
		const y = value => height - 8 - (height - 16) * value / max;
		context.clearRect(0, 0, width, height);
		context.fillStyle = '#ffffff27';
		for (let i = 1; i < 4; i++) {
			context.fillRect(0, height * i / 4, width, 1);
			context.fillRect(width * i / 4, 0, 1, height);
		}
		for (const [key, color] of [['input', '#2B9BFF'], ['output', '#2FD18D']]) {
			context.beginPath();
			context.lineWidth = 3;
			context.strokeStyle = color;
			let previous = 0;
			for (const p of points) {
				if (p.time - previous > 6) context.moveTo(x(p), y(p[key]));
				else context.lineTo(x(p), y(p[key]));
				previous = p.time;
			}
			context.stroke();
		}
		const current = points[cursor] || last;
		context.fillStyle = '#ffffffb0';
		context.fillRect(Math.min(width - 2, x(current)), 0, 2, height);
		caption.textContent = [new Date(current.time * 1000).toLocaleTimeString(),
			_('Input %s').format(speed(current.input)), _('Total output %s').format(speed(current.output)),
			_('Chart maximum %s').format(speed(max))].join('  ');
	}
	canvas.addEventListener('pointermove', ev => {
		if (!points.length) return;
		const rect = canvas.getBoundingClientRect();
		const at = points[points.length - 1].time - 120 * (1 - (ev.clientX - rect.left) / rect.width);
		cursor = points.reduce((best, point, i) =>
			Math.abs(point.time - at) < Math.abs(points[best].time - at) ? i : best, 0);
		draw();
	});
	canvas.addEventListener('keydown', ev => {
		if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
		ev.preventDefault();
		const start = cursor == null ? points.length - 1 : cursor;
		cursor = Math.max(0, Math.min(points.length - 1, start + (ev.key === 'ArrowLeft' ? -1 : 1)));
		draw();
	});
	for (const event of ['pointerleave', 'blur'])
		canvas.addEventListener(event, () => { cursor = null; draw(); });
	root.addEventListener('toggle', draw);
	function update(panel, total) {
		if (panel.publisher !== publisher) {
			points = [];
			cursor = null;
			publisher = panel.publisher;
		}
		root.hidden = !publisher || !context;
		if (root.hidden || points[points.length - 1]?.time === panel.updated) return;
		points.push({ time: panel.updated, input: panel.input_kbps || 0, output: total });
		while (points.length > 121 || panel.updated - points[0].time > 120) {
			points.shift();
			if (cursor != null) cursor = Math.max(0, cursor - 1);
		}
		draw();
	}
	return { root, update };
}

// A profile can be complete for chat without being a broadcast destination.
// This is a local configuration check. Only the platform can grant permission.
function missingBroadcastSettings(biz, area) {
	return !biz?.trim() || !biliArea(area);
}
const broadcastHelp = _('For chat only, leave the destination disabled. To broadcast, edit this app under Broadcast destinations and enter your approved business code and category.');

function livePanel(writable) {
	const summary = E('strong', { class: 'cl-studio-summary' });
	const alert = text('div', '', { class: 'cl-studio-alert' });
	const cards = E('div', { class: 'cl-studio-grid' });
	const chart = trafficGraph();
	const events = E('div', { class: 'cl-studio-events' });
	const recent = E('details', { class: 'cl-studio-recent' }, [text('summary', _('Last 20 events since the service started')), events]);
	const root = E('div', { class: 'cl-studio', hidden: 'hidden' }, [summary, alert, chart.root, cards, recent]);
	let current;
	const temporary = E('span', {role:'status'});
	const stopTemporary = button(_('Stop and end broadcast'), async () => {
		const row = current;
		if (row && window.confirm(_('Stop this output and request an end to the broadcast started by the app?')))
			await control({ id:row.service_ref, revision:row.revision }, 'end_broadcast');
	}, 'cbi-button-negative');
	const single = E('div', {class:'cl-service-actions', hidden:'hidden'}, [temporary, stopTemporary]);
	const contents = new Map();
	let autoOpen = null;
	let authVisible = null;

	async function show(row) {
		authVisible = await authorize(row);
	}
	function buttons(row, panel, incomplete) {
		const actions = [];
		const busy = ['starting', 'authorizing', 'closing'].includes(row.state);
		if (!writable) return actions;
		if (row.challenge === 'oauth' || row.challenge === 'grant')
			actions.push(button(_('Show QR code'), () => show(row), 'cbi-button-action'));
		else if (row.pending_start) {
			if (row.authorized && row.state !== 'checking')
				actions.push(button(_('Get channel details'), () => control(row, 'inspect')));
			actions.push(button(_('Confirmed offline or ended'), async () => {
				if (window.confirm(_('Clear this uncertain broadcast record and pause the destination? First confirm on Bilibili that no broadcast is still running.')))
					await control(row, 'ack');
			}));
		}
		else if (!busy && row.kind === 'bili' && !row.owned) {
			actions.push(button(row.authorized ? _('Authorize again') : _('Authorize broadcaster'), async () => {
				await control(row, 'login');
				autoOpen = { revision: row.revision, until: Date.now() + 20000 };
			}));
			if (row.authorized && row.state !== 'checking')
				actions.push(button(_('Get channel details'), () => control(row, 'inspect')));
			if (row.authorized) actions.push(button(_('Clear local authorization'), async () => {
				if (window.confirm(_('Pause this destination and clear the account token stored on the router?'))) await control(row, 'forget');
			}));
		}
		if (row.kind === 'temporary' && !busy)
			actions.push(button(row.staged ? _('Change temporary URL') : _('Enter temporary URL'), () => stage(row)));
		if (!incomplete && !busy && !row.challenge && !row.enabled && row.kind !== 'temporary' && row.error !== 'unknown_start')
			actions.push(button(_('Enable'), () => control(row, 'start'), 'cbi-button-action'));
		if (!incomplete && !row.pending_start && (row.state === 'retry' || row.state === 'error' || row.error === 'close_failed'))
			actions.push(button(row.state === 'closing' ? _('Retry ending broadcast') : _('Retry'), async () => {
				if (row.error !== 'unknown_start' || window.confirm(_('Confirm that the previous broadcast never started or has ended on the platform. Request authorization for this broadcast again?')))
					await control(row, 'retry');
			}));
		if (row.error === 'close_failed' || row.error === 'orphan' ||
				(row.owned && row.error === 'unknown_start'))
			actions.push(button(_('Ended on platform'), async () => {
				if (window.confirm(_('Continue only if you have verified that this broadcast ended. Clearing the record stops automatic attempts to end it.')))
					await control(row, 'ack');
			}));
		if (!incomplete && panel.input && !busy && !row.challenge && row.error !== 'unknown_start' && (row.kind !== 'temporary' || row.staged))
			actions.push(button(_('Switch to this destination'), async () => {
				if (window.confirm(_('Once this output starts, the app will pause other destinations and request an end to other broadcasts it started. Switch now?')))
					await control(row, 'only');
			}));
		if ((row.enabled || row.challenge) && row.state !== 'closing')
			actions.push(button(row.owned ? _('Stop and end broadcast') : _('Pause'), async () => {
				if (!row.owned || window.confirm(_('Stop this output and request an end to the broadcast started by the app?')))
					await control(row, 'stop');
			}, 'cbi-button-negative'));
		if (row.title) actions.push(copyTitle(row));
		return actions;
	}
	function card(row, panel) {
		let view = contents.get(row.id);
		if (!view) {
			view = { heading: E('strong'), metric: E('div', { class: 'cl-telemetry' }),
				room: E('div', { class: 'cl-meta' }), warn: E('div', { class: 'cl-account-error' }),
				controls: E('div', { class: 'cl-studio-actions' }) };
			view.node = E('div', { class: 'cl-studio-card' },
				[view.heading, view.metric, view.room, view.warn, view.controls]);
			contents.set(row.id, view);
			cards.appendChild(view.node);
		}
		view.node.dataset.state = row.state || '';
		view.heading.textContent = row.label + '  (' + (kinds[row.kind] || _('Unknown configuration')) + ')';
		const notes = [states[row.state] || row.state];
		if (panel.switch === row.id) notes.push(_('Waiting for this destination to take over'));
		if (row.bitrate) notes.push(row.bitrate + ' kb/s');
		if (row.duration) notes.push(_('%d s').format(row.duration));
		if (row.sent_kib) notes.push((row.sent_kib / 1024).toFixed(1) + ' MiB');
		if (row.retries) notes.push(_('Reconnect attempts %d').format(row.retries));
		if (row.retry_in) notes.push(_('Reconnecting in %d s').format(row.retry_in));
		if (row.hold) notes.push(_('Hold for %d s').format(row.hold));
		if (row.expires) notes.push(_('URL expires in %d s').format(row.expires));
		view.metric.textContent = notes.join('  ');
		const incomplete = writable && row.kind === 'bili' && !row.owned && !row.pending_start &&
			!row.challenge && !['orphan', 'close_failed', 'unknown_start'].includes(row.error) &&
			missingBroadcastSettings(uci.get('consolelive', row.id, 'biz_code'), row.area);
		view.room.textContent = [row.kind === 'bili' && row.authorized ? _('Broadcaster authorized') : '',
			platform[row.platform], row.room && _('Channel %s').format(row.room), row.room_title,
			row.area && _('Category %s').format(row.area), row.title && _('Preset title %s').format(row.title),
			incomplete && broadcastHelp].filter(Boolean).join('  ');
		view.warn.textContent = row.error ? humanError(row) : '';
		const layout = [row.revision, row.state, row.challenge, row.enabled, row.owned, row.authorized,
			row.staged, row.pending_start, row.error, panel.input, incomplete].join('/');
		if (view.key !== layout) {
			view.controls.replaceChildren(...buttons(row, panel, incomplete));
			view.key = layout;
		}
	}

	async function refresh() {
		const panel = await readStudio().catch(() => ({}));
		current = panel.once?.revision ? panel.once : null;
		single.hidden = !current;
		if (current) {
			const stale = Date.now() / 1000 - panel.updated > 12;
			temporary.textContent = [_('External broadcast service'), stale ?
				_('Status has not updated for a while. Check the service.') : states[current.state],
				errors[current.error]].filter(Boolean).join(' · ');
			stopTemporary.hidden = !writable || ['closing','error'].includes(current.state);
		}
		root.hidden = !panel.active;
		const rows = Array.isArray(panel.targets) ? panel.targets : [];
		if (authVisible && !authVisible(rows)) authVisible = null;
		if (!panel.active) return;
		const sending = rows.filter(row => row.state === 'sending');
		const kbps = sending.reduce((n, row) => n + (row.bitrate || 0), 0);
		chart.update(panel, kbps);
		const log = Array.isArray(panel.events) ? panel.events : [];
		const displayName = id => rows.find(row => row.id === id)?.label ||
			(/^service_[a-f0-9]{24}$/.test(id) ? _('External broadcast service') : id);
		recent.hidden = !log.length;
		events.replaceChildren(...log.map(entry => text('div', [
			new Date(entry.at * 1000).toLocaleTimeString(), displayName(entry.id), states[entry.state],
			errors[entry.error]
		].filter(Boolean).join('  '))));
		summary.textContent = [_('Live Management — %d of %d destinations streaming').format(sending.length, rows.length),
			kbps && _('About %d kb/s total').format(kbps), panel.sessions && _('Connected sessions %d').format(panel.sessions)
		].filter(Boolean).join('  ');
		const warnings = [];
		if (Date.now() / 1000 - panel.updated > 12) warnings.push(_('Status has not updated for a while. Check the service.'));
		if (panel.error) warnings.push(errors[panel.error]);
		if (panel.input_error) warnings.push(errors[panel.input_error]);
		if (panel.http_error) warnings.push(_('LAN playback is unavailable. Check the relay settings. Other destinations still work.'));
		if (panel.closing?.length) warnings.push(_('Check the platform and restore the original settings for these configurations with pending end requests. %s').format(panel.closing.map(displayName).join(', ')));
		if (!rows.length) warnings.push(_('Add destinations below, then save and apply.'));
		alert.textContent = warnings.join(' ');
		for (const [id, item] of contents) {
			if (!rows.some(row => row.id === id)) {
				item.node.remove();
				contents.delete(id);
			}
		}
		for (const row of rows) card(row, panel);
		if (autoOpen && Date.now() >= autoOpen.until) autoOpen = null;
		const login = autoOpen && rows.find(r => r.revision === autoOpen.revision && r.challenge === 'oauth');
		if (login && !authVisible) {
			autoOpen = null;
			try { await show(login); } catch (err) {
				ui.addNotification(null, text('p', err.userMessage || _('Select Show QR code to try again.')), 'error');
			}
		}
	}
	return { root, single, refresh };
}

function diagnostics() {
	const output = E('div', { role: 'status' });
	const panel = E('div', { class: 'cl-diagnostics', id: 'cl-diagnostics', hidden: 'hidden' }, [output]);
	const toggle = button('', async () => {
		panel.hidden = !panel.hidden;
		toggle.setAttribute('aria-expanded', String(!panel.hidden));
		if (panel.hidden) return;
		output.textContent = _('Checking the router…');
		const d = await readDiagnostics().catch(() => null);
		if (!d || d.enabled == null) {
			output.textContent = _('Cannot read diagnostics. Check permissions and try again.');
			return;
		}
		const lines = [];
		if (!d.ffmpeg) lines.push(_('FFmpeg not found.'));
		if (d.openssl === false && d.mode === 'studio') lines.push(_('Secure connections are unavailable. Reinstall ConsoleLive.'));
		if (d.mode === 'studio' && !d.qrencode) lines.push(_('qrencode is missing. Use the link to authorize.'));
		if (d.configured === false) lines.push(_('Enter the LAN IPv4 address of the sender and confirm your permissions.'));
		else if (!d.neighbor) lines.push(_('Check that the sending device is online and its address is correct.'));
		if (d.enabled === false) lines.push(_('The relay is off.'));
		else if (!d.mode) lines.push(_('The relay needs a valid destination. Choose an output, then select Save & Apply.'));
		else {
			if (d.ps5_redirect && d.ps5_chat) lines.push(_('PS5 comments stay on this router. Nothing is posted to Twitch chat.'));
			if (d.matched == null) lines.push(_('No input access rule found. Check the network and service status.'));
			if (d.matched === 0)
				lines.push(_('No incoming connection detected. Check the sender address. The PS5 may still be broadcasting externally. Check Control Center.'));
			else if (d.port === 'connected') lines.push(_('The sending device is connected. Verify the picture and sound at the destination.'));
			if (d.port === 'closed') lines.push(_('The receiver is not running. Check the video relay settings.'));
		}
		lines.push(_('About %d MiB of memory available.').format(d.memory));
		if (d.owned) lines.push(_('Platform session records — %d. If status looks wrong, check the platform for active broadcasts.').format(d.owned));
		output.replaceChildren(...lines.map(line => text('div', line)));
	});
	toggle.append(setup.icon('pulse'), _('Diagnostics'));
	toggle.setAttribute('aria-controls', panel.id);
	toggle.setAttribute('aria-expanded', 'false');
	toggle.classList.add('cl-diagnose');
	return { toggle, panel };
}

function biliArea(value) {
	const valid = /^[1-9][0-9]{0,9}$/;
	if (!value || valid.test(value.trim())) return (value || '').trim();
	try {
		const link = new URL(value);
		const ids = link.searchParams.getAll('areaId');
		if (link.protocol === 'https:' && link.hostname === 'live.bilibili.com' &&
				!link.username && !link.password && ids.length === 1 && valid.test(ids[0]))
			return ids[0];
	} catch (err) { /* A malformed link must not become a saved ID. */ }
	return null;
}

function profiles(main, changed) {
	const container = main.taboption('media', form.SectionValue, '_targets', form.GridSection, 'target', _('Broadcast destinations'),
		_('Each destination is a separate output. Use letters, digits and underscores in configuration names. Editing a live destination interrupts that output.'));
	container.depends('mode', 'studio');
	const section = container.subsection;
	section.anonymous = false;
	section.addremove = true;
	let editing = null;
	const nameOf = id => main.map.data.get('consolelive', id, 'label') ||
		(/^service_[0-9a-f]{24}$/.test(id) ? _('External broadcast service') : id);
	section.sectiontitle = nameOf;
	section.modaltitle = id => editing === 'bili' ? _('Set up a Bilibili app')
		: editing === 'douyin' ? _('Connect a Douyin broadcasting device') : _('Broadcast destination %s').format(nameOf(id));
	section.addbtntitle = _('Add destination');
	const renderTable = section.render.bind(section);
	section.render = async function(...args) {
		const node = await renderTable(...args);
		const name = node.querySelector('thead th:first-child');
		if (name) name.textContent = _('Display name');
		for (const button of node.querySelectorAll('button.cbi-button-edit')) button.textContent = button.title = _('Edit');
		for (const button of node.querySelectorAll('button.cbi-button-remove')) button.textContent = button.title = _('Delete');
		for (const input of node.querySelectorAll('td input[type="checkbox"]')) {
			const id = input.closest('[data-section-id]')?.dataset.sectionId || '';
			input.setAttribute('aria-label', _('Enable %s automatically').format(nameOf(id)));
		}
		const table = node.querySelector('.cbi-section-table');
		if (table && !this.cfgsections().length) table.hidden = true;
		return node;
	};
	const renderModal = section.renderMoreOptionsModal.bind(section);
	section.renderMoreOptionsModal = async function(...args) {
		await renderModal(...args);
		const modal = this.getActiveModalMap()?.closest('.cbi-modal');
		if (modal) {
			modal.classList.add('cl-target-modal');
			setup.passwordButtons(modal);
			if (editing) {
				modal.classList.add('cl-credentials');
				if (editing === 'bili') {
					const options = ['expected_room', 'broker', 'broker_key'].map(k => modal.querySelector('[data-name="' + k + '"]'));
					const details = E('details', { class: 'cl-account-extra' }, [
						text('summary', _('Channel restriction and automatic callbacks (optional)'))
					]);
					options[0].before(details);
					details.append(...options);
					details.open = options.some(row => !!row.querySelector('input').value);
				}
				for (const field of modal.querySelectorAll('.cbi-value')) {
					const input = field.querySelector('input');
					const title = field.querySelector('.cbi-value-title');
					const help = field.querySelector('.cbi-value-description');
					if (!input || !title) continue;
					if (input.classList.contains('cbi-input-invalid') && !input.value)
						input.classList.add('cl-unedited');
					input.addEventListener('input', () => input.classList.remove('cl-unedited'));
					if (help) {
						help.id = input.id + '-help';
						input.setAttribute('aria-describedby', help.id);
					}
				}
				modal.querySelector('.button-row > button:last-child')?.addEventListener('click', () => {
					for (const input of modal.querySelectorAll('.cl-unedited')) input.classList.remove('cl-unedited');
				}, true);
			}
			const enabled = modal.querySelector('[data-name="enabled"] input[type="checkbox"]');
			if (enabled) enabled.setAttribute('aria-label', _('Enable automatically'));
			const cancel = modal.querySelector('.button-row > button:first-child');
			if (cancel) cancel.textContent = _('Cancel');
			const save = modal.querySelector('.button-row > button:last-child');
			if (save && save !== cancel) save.textContent = _('Save');
		}
	};
	const renderAdd = section.renderSectionAdd.bind(section);
	section.renderSectionAdd = function(...args) {
		const row = renderAdd(...args);
		const name = row.querySelector('input');
		if (name) {
			name.setAttribute('aria-label', _('New destination name'));
			name.placeholder = _('Configuration name, e.g. bili_1');
			name.maxLength = 48;
		}
		return row;
	};
	const add = section.handleAdd.bind(section);
	section.handleAdd = function(ev, name) {
		if (!/^[a-zA-Z0-9_]{1,48}$/.test(name || '') || this.cfgsections().length >= 8) {
			ui.addNotification(null, text('p', errors.profiles), 'error');
			return Promise.resolve();
		}
		return add(ev, name);
	};
	// The same UCI profile is used for login, chat and video. In the account
	// dialog expose only credentials, leaving any broadcast settings intact.
	section.addModalOptions = function(s, id) {
		if (!editing) {
			const saved = this.map.data.get('consolelive', id);
			if (saved?.kind === 'external' && saved.service_ref) {
				// Keep changes in the modal until validation succeeds. A manual
				// destination must not continue to report the old service identity.
				s.description = _('Changing the destination type, address or key switches to manual setup. Confirm your streaming permissions again.');
				const keys = ['kind', 'broker', 'broker_key'];
				const original = keys.map(k => saved[k]);
				setup.stageSettings(s.map);
				const parse = s.map.parse;
				s.map.parse = async function(...args) {
					await parse.apply(this, args);
					if (keys.some((k, i) => this.data.get('consolelive', id, k) !== original[i])) {
						this.data.unset('consolelive', id, 'service_ref');
						this.data.set('consolelive', 'main', 'approved', '0');
					}
				};
			}
			// An approved mobile host is not shipped with this package. Only
			// existing device targets can use or edit this integration.
			if (this.map.data.get('consolelive', id, 'kind') !== 'douyin') {
				const type = s.children.find(field => field.option === 'kind');
				type.keylist = [];
				type.vallist = [];
				for (const [key, label] of Object.entries(kinds))
					if (key !== 'douyin') type.value(key, label);
			} else {
				s.description = _('This destination requires your own approved mobile app and companion service. The standard Douyin app cannot respond.');
			}
			return;
		}
		if (this.map.addedSection === id) {
			this.map.data.set('consolelive', id, 'kind', editing);
			this.map.data.set('consolelive', id, 'enabled', '0');
		}
		const names = editing === 'bili'
			? ['label', 'bili_client', 'bili_secret', 'redirect', 'expected_room', 'broker', 'broker_key']
			: ['label', 'broker', 'broker_key'];
		s.children = s.children.filter(o => names.includes(o.option));
		for (const field of s.children) {
			field.deps = [];
			if (editing === 'douyin' && field.option !== 'label') field.rmempty = false;
			if (field.option === 'broker')
				field.description = editing === 'bili'
					? _('Optional. Enter the HTTPS base URL of the companion service for automatic callbacks. Leave blank to submit callbacks manually.')
					: _('Companion service HTTPS base URL, e.g. https://live.example.org.');
			if (field.option === 'broker_key')
				field.description = editing === 'bili'
					? _('Enter ROUTER_KEY for the companion service, at least 32 characters long.') : _('Enter the server ROUTER_KEY, at least 32 characters long.');
			if (!field.rmempty) {
				field.title = _('%s (required)').format(field.title);
				field.placeholder = field.option === 'redirect' ? 'https://live.example.org/bili/oauth' : '';
			}
		}
		s.description = editing === 'bili'
			? _('Enter the app details registered on the Open Platform. Save and apply, then select Authorize broadcaster.')
			: _('Use an approved phone app with the Douyin broadcast SDK. Enter the companion service connection details, save, then select Save & Apply.');
		// LuCI normally resets the entire parent on a modal save. Refresh just
		// the grid so unsaved publisher, chat and other account edits survive.
		s.map.accountDialog = true;
		s.map.parent = null;
	};
	const dismiss = section.handleModalCancel.bind(section);
	section.handleModalCancel = async function(map, ev, saved) {
		const old = this.getActiveModalMap();
		await dismiss(map, ev, saved);
		if (old && !document.body.classList.contains('modal-overlay-active'))
			for (const input of old.querySelectorAll('input.cbi-input-password')) input.value = '';
		if (map.accountDialog && saved) await redraw();
	};
	async function redraw() {
		const old = main.map.root.querySelector('#cbi-consolelive-target');
		const flags = new Map(Array.from(old.querySelectorAll('td input[type="checkbox"]'), el => [el.id, el.checked]));
		await section.load();
		const grid = await section.render();
		for (const flag of grid.querySelectorAll('td input[type="checkbox"]'))
			if (flags.has(flag.id)) flag.checked = flags.get(flag.id);
		old.replaceWith(grid);
		main.map.checkDepends();
		await changed();
	}
	let o = section.option(form.Flag, 'enabled', _('Enable automatically'));
	o.default = '0';
	o.rmempty = false;
	o.editable = true;
	o.validate = function(id) {
		if (this.formvalue(id) !== '1') return true;
		const read = name => this.map.lookupOption(name, id)?.[0]?.formvalue(id) ??
			this.map.data.get('consolelive', id, name);
		return read('kind') !== 'bili' || !missingBroadcastSettings(read('biz_code'), read('area')) || broadcastHelp;
	};
	o = section.option(form.ListValue, 'kind', _('Destination type'));
	Object.entries(kinds).forEach(([key, label]) => o.value(key, label));
	o.textvalue = function(id) { return kinds[this.cfgvalue(id)] || _('Unknown configuration'); };
	o.default = 'rtmp';
	o.rmempty = false;
	function field(option, title, description, choices, required = false, password = false) {
		const f = section.option(form.Value, option, title, description);
		f.modalonly = true;
		f.rmempty = !required;
		f.password = password;
		for (const kind of choices || []) f.depends('kind', kind);
		return f;
	}
	field('label', _('Display name'), _('Leave blank to use the configuration name.')).datatype = 'maxlength(48)';
	field('title', _('Preset title'), _('Used for copying locally, stream metadata and confirmation on mobile. Check the actual title on the platform.')).datatype = 'maxlength(80)';
	field('url', _('Streaming URL'), _('Enter a full RTMP or RTMPS URL, or enter the server URL and provide the stream key below.'), ['rtmp'], true, true)
		.validate = (id, v) => /^rtmps?:\/\/[^\s/@#]+(?:\/[^\s#]*)?$/.test(v) || errors.address;
	field('key', _('Stream key'), null, ['rtmp'], false, true);
	field('bili_client', _('Application ID (Client ID)'), _('Enter the app ID assigned by the Bilibili Open Platform.'), ['bili'], true);
	field('bili_secret', _('App key (Client Secret)'), _('Only enter a secret for an app you manage. The router stores this secret in plain text.'), ['bili'], true, true);
	field('redirect', _('Authorization callback URL'), _('Enter the full HTTPS callback URL registered for this app.'), ['bili'], true)
		.validate = (id, v) => /^https:\/\/[^\s/?#@]+\/[^\s?#]*$/.test(v) || _('Enter an HTTPS callback path without query parameters');
	field('expected_room', _('Restrict to channel (optional)'), _('Enter the full ID shown by Get channel details. A mismatch blocks broadcasting and official chat for this account. Short IDs are unsupported.'), ['bili'])
		.validate = (id, v) => !v || /^[1-9][0-9]{0,19}$/.test(v) || _('Enter the full numeric channel ID');
	field('biz_code', _('Bilibili business code'), _('Obtain this from the platform for one-click broadcasting. For chat only, leave blank and turn off automatic activation.'), ['bili']);
	const area = field('area', _('Broadcast category'),
		_('For Bilibili, enter the approved subcategory ID or paste a category link containing areaId. For other services, enter a category as needed.'), ['bili', 'douyin', 'external']);
	const writeArea = area.write;
	area.validate = function(id, v) {
		const kind = this.map.lookupOption('kind', id)?.[0]?.formvalue(id);
		if (kind === 'bili') return biliArea(v) !== null || errors.area;
		return !v || v.length <= 32 || _('Category names can contain up to 32 characters');
	};
	area.write = function(id, v) {
		const kind = this.map.lookupOption('kind', id)?.[0]?.formvalue(id);
		return writeArea.call(this, id, kind === 'bili' ? biliArea(v) : v);
	};
	o = section.option(form.ListValue, 'encoding', _('Bilibili start and stop request format'), _('Use the format required by the approved API. Start requests are never retried automatically.'));
	o.value('form', _('Form'));
	o.value('json', 'JSON');
	o.default = 'form';
	o.depends('kind', 'bili');
	o.modalonly = true;
	const broker = field('broker', _('Callback service base URL'),
		_('For example, https://live.example.org or local loopback http://127.0.0.1:18087. For Bilibili, leave blank to submit callbacks manually.'), ['bili', 'douyin', 'external']);
	broker.validate = function(id, v) {
		const kind = this.map.lookupOption('kind', id)?.[0]?.formvalue(id) || this.map.data.get('consolelive', id, 'kind');
		const required = kind === 'douyin' || kind === 'external';
		return (!v && !required) || /^(?:https:\/\/[^\s/?#@]+|http:\/\/127\.0\.0\.1(?::\d{1,5})?)(?:\/[^\s?#]*)?$/.test(v) || errors.broker_config;
	};
	field('broker_key', _('Router key for the callback service'), _('Enter the server ROUTER_KEY, at least 32 characters long.'), ['bili', 'douyin', 'external'], false, true)
		.validate = function(id, v) {
			const configured = this.map.lookupOption('broker', id)?.[0]?.formvalue(id);
			return (!configured && !v) || (!!configured && /^[a-zA-Z0-9._~-]{32,256}$/.test(v)) || errors.broker_config;
		};
	return {
		async edit(kind, id) {
			if (editing || !['bili', 'douyin'].includes(kind) || (kind === 'douyin' && !id)) return;
			editing = kind;
			try {
				if (id) return await section.renderMoreOptionsModal(id);
				let name = kind;
				for (let i = 2; main.map.data.get('consolelive', name); i++) name = kind + '_' + i;
				await section.handleAdd(null, name);
			} finally {
				editing = null;
			}
		},
		async remove(id) {
			if (!window.confirm(_('Remove “%s” and its broadcast destination? Applying this change clears local authorization. Select a new chat source if it uses this configuration.').format(id))) return;
			main.map.data.remove('consolelive', id);
			await main.map.data.save();
			await redraw();
		}
	};
}

return baseclass.extend({ livePanel, diagnostics, profiles, codeMatrix, secureField, button, text, humanError });
