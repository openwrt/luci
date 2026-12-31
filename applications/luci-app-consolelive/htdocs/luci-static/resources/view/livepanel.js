'use strict';
'require view';
'require form';
'require tools.widgets as widgets';
'require rpc';
'require poll';
'require uci';
'require consolelive.setup as setup';
'require consolelive.studio as studio';

const hostStatus = rpc.declare({ object:'consolelive', method:'status', expect:{ '':{} } });
const getComments = rpc.declare({ object:'consolelive', method:'comments', expect:{ '':{} } });
const getStatus = rpc.declare({ object:'livepanel', method:'status', expect:{ '':{} } });
const canAccess = rpc.declare({
	object:'session', method:'access', params:['scope','object','function'], expect:{ access:false }
});
const act = rpc.declare({
	object:'livepanel', method:'control', params:['action', 'input'], expect:{ '':{} }
});
const errors = {
	certificate:_('Cannot read the default HTTPS certificate. Use a trusted browser to verify the first 32 characters of the SHA-256 certificate fingerprint. Only enter the pairing code if they match.'),
	main_offline:_('The main broadcast has ended or changed. Verify the current session and try again.'),
	ps5_offline:_('The PS5 chat connection changed. Check the broadcast and try again.'),
	ps5_changed:_('Chat sources changed. Check the sources for this broadcast before sending to PS5.'),
	stopped:_('The dashboard service is stopped. Check the settings for extra sources and second screens.'),
	changed:_('The device request or chat sources changed. Request a new connection on the device and check its address.'),
	permission:_('Check your permissions for this broadcast and the scope of platform authorization.'),
	network:_('No private IPv4 address available on the selected network. Check network settings.'),
	peer:_('Enter the IPv4 address of another device on the selected LAN.'),
	no_source:_('Try sample chat first or connect chat for this broadcast in Live Management.'),
	demo_busy:_('End the demo before enabling live sources. Demo pairing will end as well.'),
	busy:_('End the current session and wait a few seconds before trying again.'),
	expired:_('Authorization for this broadcast expired. Authorize again.'),
	callback:_('Callback URL or verification code mismatch. Paste the full URL from this authorization.'),
	plaintext:_('Plain RTMP requires extra confirmation. Use RTMPS whenever possible.'),
	port:_('Cannot open the receiving port. Check the selected LAN and whether the port is in use.'),
	invalid:_('Check all required fields and address formats.')
};
const labels = {
	off:_('Disabled'), pending:_('Waiting for authorization'), connecting:_('Connecting'), live:_('Connected'), waiting:_('Waiting for a connection'),
	timeout:_('Connection timed out'), expired:_('Access expired'), ended:_('This broadcast has ended'), offline:_('Offline or restricted'),
	close_failed:_('Screen cleared. Check whether the project has ended'), wrong_room:_('Authorized channel mismatch'), permission:_('Check platform permissions'), upstream:_('Cannot connect to the platform'),
	missing:_('Required connection component missing'), invalid:_('Unexpected response format'), starting:_('Reading video'), sending:_('Streaming'),
	ffmpeg:_('Relay interrupted. Check the input format and destination'), port:_('Port unavailable')
};
const names = { bili:_('Bilibili Live'), douyin:_('Douyin'), ext:_('Live Management'), demo:_('Sample') };

const samples = [
	_('The picture and sound are clear'),
	_('What a turn!'),
	_('One more round!'),
	_('Can you slow down a bit here?'),
	_('I want to see the next level'),
	_('Those background sounds are great on headphones'),
	_('Which route are you taking today?'),
	_('How does the controller vibration feel?')
];

function txt(tag, content, cls) {
	const el = E(tag, cls ? { class:cls } : {});
	el.textContent = content;
	return el;
}
function box(cls, children) { return E('div', { class:cls }, children); }
function button(name, cls, callback) {
	const el = txt('button', name, 'cbi-button lp-button ' + (cls || ''));
	el.type = 'button';
	el.addEventListener('click', callback);
	return el;
}
let serialField = 0;
function field(label, placeholder, type) {
	const input = E('input', { class:'cbi-input-text', type:type || 'text',
		placeholder:placeholder || '', dir:'ltr', spellcheck:'false', autocomplete:type === 'password' ? 'new-password' : 'off' });
	input.id = 'lp-input-' + (++serialField);
	const caption = txt('label', label);
	caption.htmlFor = input.id;
	const node = E('div', { class:'lp-field' }, [caption, input]);
	return { input, node, val:() => input.value.trim() };
}
function confirmBox(content) {
	const input = E('input', { type:'checkbox', autocomplete:'off' });
	const caption = txt('span', content);
	return { input, caption, node:E('label', { class:'lp-check' }, [input, caption]) };
}
function disclosure(label, children, cls) {
	return E('details', {class:'lp-fold ' + (cls || '')}, [
		txt('summary', label), box('lp-stack', children)
	]);
}

function dashboard(write, enabled, settings, canConfigure) {
	const secure = window.location.protocol === 'https:';
	const canAct = write && secure;
	const banner = txt('span', _('Connecting'), 'lp-badge');
	banner.setAttribute('role', 'status');
	banner.hidden = true;
	const head = box('lp-head', [
		E('h2', {}, [setup.emblem(), setup.wordmark(), txt('span', _('Live Dashboard'), 'lp-title')])
	]);
	const hint = txt('p', '');
	const mode = box('lp-intro', [hint]);
	const notice = E('div', {class:'lp-notice', role:'alert', tabindex:'-1'});
	const actions = [];
	const protectedInputs = [];
	let busy = false, status = {}, serial = 0, current = '';
	const manage = L.url('admin', 'services', 'consolelive', 'main');
	const watchPage = E('a', {class:'lp-url', href:manage + '#media'}, _('Set up LAN video playback'));
	const httpsPage = E('a', {class:'lp-url', href:'https://' + location.hostname +
		L.url('admin', 'services', 'consolelive', 'panel')}, _('Open dashboard settings over HTTPS'));

	function message(content) {
		notice.textContent = content;
		if (content) notice.focus?.();
	}
	function action(name, kind, fn) {
		const el = button(name, kind, fn);
		actions.push(el);
		return el;
	}
	function copyable(field, label) {
		const copy = button(_('Copy'), 'lp-copy', async () => {
			const value = field.input.value;
			if (!value) return;
			try {
				await navigator.clipboard.writeText(value);
				if (field.input.value !== value) return;
				copy.textContent = _('Copied');
				window.setTimeout(() => { copy.textContent = _('Copy'); }, 1800);
			} catch {
				if (field.input.value !== value) return;
				field.input.focus();
				field.input.select();
				notice.textContent = _('Use the system copy command to copy the selection.');
			}
		});
		copy.setAttribute('aria-label', _('Copy %s').format(label));
		field.input.readOnly = true;
		field.node.appendChild(box('lp-copyrow', [field.input, copy]));
	}
	function temporary(label, placeholder) {
		const f = field(label, placeholder, 'password');
		protectedInputs.push(f.input);
		return f;
	}
	async function call(key, data, done) {
		if (busy || !canAct || !status.ok) return;
		busy = true;
		const id = ++serial;
		actions.forEach(el => el.disabled = true);
		message('');
		try {
			const answer = await act(key, JSON.stringify(data || {}));
			if (id !== serial) return;
			if (!answer.ok) message(errors[answer.error] || _('Action incomplete. Check the service status.'));
			else if (done) done(answer);
		} catch {
			if (id === serial) message(_('Cannot reach the dashboard service. Check your connection and permissions.'));
		} finally {
			busy = false;
			await refresh();
		}
	}

	// Native PS5 comments belong to the relay. They never require a second
	// screen, a PIN, or a running livepanel service.
	const ps5State = txt('span', _('Connecting'), 'lp-badge');
	ps5State.setAttribute('role', 'status');
	const ps5Hint = txt('p', '');
	const ps5Next = E('a', {class:'lp-url'});
	const title = E('h3', {id:'lp-console-title'});
	const ps5Note = txt('p', '', 'lp-muted');
	const direct = action('', '', () => {
		if (status.ps5_forwarding) return call('ps5_stop');
		if (!current || !directSources.length) return;
		return call('ps5_start', {session:current, sources:directSources, revision:status.revision, approved:true});
	});
	const consoleActions = box('lp-actions', [ps5Next, httpsPage]);
	const directRow = box('lp-actions lp-direct', [ps5Note, direct]);
	const consoleTask = E('section', {class:'lp-console', 'aria-labelledby':'lp-console-title'}, [
		box('lp-row', [title, ps5State]),
		ps5Hint, directRow, consoleActions
	]);
	// This page owns the current session. Only Live Management saves
	// persistent settings, including the choice of PS5 as a display.
	let directSources = [];
	function updateConsole(host) {
		const native = host.enabled && host.ps5_redirect;
		const on = native && host.ps5_chat;
		const configured = host.chat_sources === true;
		const joined = on && host.irc === 'ready' && host.irc_clients > 0;
		const active = joined && !!current;
		const forwarding = !!status.ps5_forwarding && active;
		const sources = status.states || {};
		directSources = ['bili','douyin'].filter(key => sources[key] === 'live');
		const standalone = canAct && status.ok && !status.demo && directSources.length > 0;
		const ready = host.chat === 'ready' || forwarding;
		const software = host.enabled && !host.ps5_redirect;
		title.textContent = software ? _('Chat for this broadcast') : _('Show chat on PS5');
		let label = _('Off'), tone = '', next = '', tab = 'chat';
		let advice = _('On PS5, open Control Center, select the broadcast card and turn on Display Chat.');
		if (!secure) {
			label = _('HTTPS required');
			advice = _('Use a trusted HTTPS connection to manage PS5 chat.');
		} else if (typeof host.enabled !== 'boolean') {
			label = _('Status unavailable');
			advice = _('Cannot read Live Management status. Retrying automatically.');
		} else if (software) {
			const live = host.chat === 'ready' || standalone;
			label = live ? _('Chat connected') : configured ? _('Waiting for chat') : _('Off');
			tone = live ? 'lp-on' : configured ? 'lp-wait' : '';
			advice = '';
			if (!live) next = configured ? _('Check chat settings') : _('Choose chat sources');
		} else if (!native) {
			label = _('Video relay is off');
			next = host.ps5_redirect ? _('Check video relay') : _('Set up PS5 broadcast');
			tab = 'media';
			advice = '';
		} else if (host.state === 'stopped' || host.installed === false) {
			label = _('Relay unavailable');
			tone = 'lp-error';
			tab = 'media';
			next = _('Check video relay');
			advice = _('Check the PS5 address and relay settings in Live Management.');
		} else if (!on) {
			next = !configured && !standalone ? _('Choose chat sources') : _('Set up PS5 chat');
			advice = '';
		} else if (host.irc !== 'ready') {
			label = _('PS5 chat unavailable');
			tone = 'lp-error';
			advice = host.irc === 'error' ? _('Could not open the PS5 chat port')
				: _('Check the PS5 chat settings in Live Management. This page will retry automatically.');
			next = _('Check chat settings');
		} else if (!configured && !standalone) {
			label = _('Waiting for a chat source');
			tone = 'lp-wait';
			next = _('Choose chat sources');
			advice = '';
		} else if (!current) {
			label = host.state === 'stalled' ? _('Video stalled') : _('Waiting for PS5 broadcast');
			tone = 'lp-wait';
			advice = host.state === 'stalled' ? _('Chat delivery pauses until the PS5 video resumes.')
				: _('Start broadcasting on PS5. In Control Center, open the broadcast card and turn on Display Chat.');
		} else if (!joined) {
			label = _('Waiting for PS5 chat');
			tone = 'lp-wait';
		} else if (!ready) {
			label = _('PS5 chat connected');
			tone = 'lp-wait';
			advice = standalone ? '' : _('No chat source is connected. Check its authorization or connection.');
			if (!standalone) next = _('Check chat settings');
		} else {
			label = host.ps5_sent ? _('Chat sent to PS5') : _('PS5 chat connected');
			tone = 'lp-on';
			advice = host.ps5_sent ? ''
				: _('Waiting for the next message…');
		}
		if (secure && (software || on) && current && !ready && !standalone && configured) {
			const failure = {
				permission:_('The Bilibili app does not have permission to read chat.'),
				login:_('Authorize the Bilibili broadcaster under Platforms'),
				wrong_room:_('Chat stopped because the channel does not match the authorized account'),
				restricted:_('Chat stopped because this channel is restricted'),
				config:_('Check your Bilibili app settings'),
				missing:_('Chat component missing'),
				unavailable:_('Chat service stopped')
			}[host.chat];
			if (failure) {
				label = _('Chat source unavailable');
				tone = 'lp-error';
				advice = failure;
				next = host.chat === 'login' ? _('Platforms') : _('Check chat settings');
				tab = host.chat === 'login' ? 'accounts' : 'chat';
			}
		}
		if (ps5State.textContent !== label) ps5State.textContent = label;
		ps5State.className = 'lp-badge ' + tone;
		ps5Next.textContent = next;
		ps5Next.href = manage + '#' + tab;
		ps5Next.hidden = !canAct || !canConfigure || !next;
		httpsPage.hidden = secure;
		if (secure && !canConfigure && next)
			advice = _('Ask an administrator to check Live Management.');
		ps5Hint.textContent = advice;
		ps5Hint.hidden = !advice;
		ps5Next.className = 'lp-button lp-main';
		consoleActions.hidden = ps5Next.hidden && httpsPage.hidden;
		directRow.hidden = !standalone || !active;
		const sourceNames = directSources.length === 2 ? _('Bilibili and Douyin') : names[directSources[0]] || '';
		ps5Note.textContent = forwarding ? _('Also sending %s chat for this broadcast.').format(sourceNames)
			: (status.ps5_interrupted ? _('Sending stopped. Check the current sources before restarting.') : '');
		ps5Note.hidden = !ps5Note.textContent;
		direct.textContent = forwarding ? _('Stop sending dashboard chat') : _('Send %s chat to PS5 for this broadcast').format(sourceNames);
		direct.className = 'cbi-button lp-button' + (forwarding ? '' : ' lp-main');
		direct.disabled = busy || directRow.hidden;
	}

	const demo = action(_('Try sample chat'), '', () => call('demo'));
	const endDemo = action(_('End demo'), '', () => call('demo_stop'));
	const start = box('lp-actions', [demo]);
	const clear = action(_('Clear chat'), '', () => call('clear'));
	const latest = box('lp-scroll', []);
	const previewHeading = txt('h3', _('Recent chat'));
	const preview = box('lp-preview', [box('lp-row', [previewHeading, endDemo, clear]), latest]);

	// Opening the public URL or requesting a connection never grants access.
	const displayURL = field(_('Dashboard URL'));
	copyable(displayURL, _('Dashboard URL'));
	const qr = box('lp-qr', []);
	const manualHint = _('Open this URL on a phone or TV browser on the same LAN, then select Request connection.');
	const addressHint = txt('p', manualHint);
	let qrURL = '';
	async function showAddress(url) {
		if (qrURL === url) return;
		qrURL = url;
		qr.replaceChildren();
		qr.hidden = true;
		addressHint.textContent = manualHint;
		if (!url) return;
		try {
			const result = await act('display_qr', JSON.stringify({url}));
			if (url !== qrURL || !result.ok) return;
			const canvas = studio.codeMatrix(result.qr);
			if (canvas) {
				canvas.setAttribute('aria-label', _('Scan to open the dashboard'));
				qr.replaceChildren(canvas);
				qr.hidden = false;
				addressHint.textContent = _('On the same LAN, scan with your phone or open the URL below in a TV browser. Select Request connection.');
			}
		} catch { /* The address can always be opened manually. */ }
	}
	const viewer = field(_('IP address shown on the device'), _('Phone or TV IP address'));
	const pairConsent = confirmBox('');
	viewer.input.addEventListener('input', () => { pairConsent.input.checked = false; });
	const pin = txt('output', '', 'lp-pin');
	pin.setAttribute('dir', 'ltr');
	const paired = txt('h3', '');
	const expiry = txt('p', '');
	let pinRevision = '';
	function grant(peer, requested, revision) {
		if (!requested && !viewer.val()) {
			message(_('Enter the IP address shown on the display.'));
			viewer.input.focus?.();
			return;
		}
		if (!requested && !pairConsent.input.checked) {
			message(_('Check the address and confirm that this device may view chat.'));
			pairConsent.input.focus?.();
			return;
		}
		return call('pair', {peer, requested, revision, approved:true}, data => {
			pinRevision = data.revision;
			pin.replaceChildren(txt('span', data.pin.slice(0, 4)), txt('span', data.pin.slice(4)));
		});
	}
	const pairButton = action(_('Generate pairing code'), 'lp-main', () => grant(viewer.val(), false, status.revision));
	const revoke = action(_('Revoke pairing'), '', () => call('revoke', {revision:status.revision}));
	const mark = txt('output', '', 'lp-fingerprint');
	const gateway = txt('strong', '');
	const compare = action(_('Show certificate fingerprint'), '', () => {
		mark.textContent = '';
		call('tv_identity', {}, res => { mark.textContent = res.fingerprint || ''; });
	});
	const android = disclosure(_('I use the Android TV app'), [
		txt('p', _('Open the ConsoleLive dashboard on your TV. Check the router address below and select Check router.')),
		gateway, box('lp-actions', [compare, mark]),
		txt('p', _('Compare all 8 groups of characters. Only request a connection on the TV if they match.')),
		txt('small', _('For a custom certificate, check the first 32 characters of its SHA-256 fingerprint in a trusted browser.'))
	]);
	const manual = disclosure(_('Enter device address manually'), [viewer.node, pairConsent.node, box('lp-actions', [pairButton])]);
	const requests = box('lp-requests', []);
	const requestNote = txt('p', '');
	const requestBox = box('lp-stack', [requestNote, requests]);
	const addresses = box('lp-address', [qr, box('lp-stack', [
		addressHint, displayURL.node
	])]);
	const pairForm = box('lp-pair', [
		txt('h3', _('Connect a phone or TV')), requestBox, addresses, android, manual
	]);
	const result = box('lp-pair', [paired, pin, expiry, box('lp-actions', [revoke])]);
	const pairChanged = txt('p', '', 'lp-changed');
	pairChanged.setAttribute('role', 'status');
	let lastRequests = '';
	function showRequests(peers) {
		const key = [status.revision, ...peers].join('/');
		if (lastRequests === key) return;
		lastRequests = key;
		requestBox.hidden = !peers.length;
		const revision = status.revision;
		requests.replaceChildren(...peers.map(ip => {
			const allow = button(_('Allow and generate code'), 'lp-main', () => grant(ip, true, revision));
			allow.setAttribute('aria-label', _('Allow %s to view chat for this broadcast and generate a pairing code').format(ip));
			return box('lp-request', [txt('strong', ip), allow]);
		}));
	}

	const follow = action(_('End with this broadcast'), '', () => {
		if (status.linked) call('unlink');
		else if (current) call('follow', {session:current});
	});
	const hostNote = txt('span', '', 'lp-muted');
	const hostRow = box('lp-actions lp-follow', [follow, hostNote]);

	const client = field(_('App Client ID'), _('Bilibili Open Platform web app'));
	const secret = temporary(_('App Client Secret'), _('Only for this broadcast'));
	const redirect = field(_('Registered HTTPS callback URL'), 'https://…');
	const biliRoom = field(_('Your channel ID'), _('Full numeric channel ID'));
	const json = confirmBox(_('This app requires JSON heartbeats (form data by default)'));
	const approved = confirmBox(_('The app has permission to read channel information and receive chat over a persistent connection. I may view this chat locally.'));
	const link = E('a', { target:'_blank', rel:'noopener noreferrer', class:'lp-url' }, _('Authorize on Bilibili ↗'));
	const callback = temporary(_('Full callback URL after authorization'), _('Paste the full URL including code and state'));
	const begin = action(_('Generate authorization link'), 'lp-main', () => {
		const args = { client:client.val(), secret:secret.val(), redirect:redirect.val(), room:biliRoom.val(),
			approved:approved.input.checked, encoding:json.input.checked ? 'json' : 'form' };
		call('bili_login', args, answer => {
			secret.input.value = '';
			if (answer.login.startsWith('https://account.bilibili.com/')) link.href = answer.login;
			approved.input.checked = false;
		});
	});
	const finish = action(_('Complete authorization and connect'), 'lp-main', () => {
		call('bili_finish', {callback:callback.val()}, () => { callback.input.value = ''; });
	});
	const authForm = box('lp-stack', [box('lp-grid', [client.node, secret.node, redirect.node, biliRoom.node]),
		disclosure(_('Advanced settings'), [json.node]),
		approved.node, box('lp-actions', [begin])]);
	const loginHint = txt('p', '');
	const authNext = box('lp-stack', [loginHint, link, callback.node, box('lp-actions', [finish])]);
	const projectID = field(_('Live project ID'), _('Approved live tools project'));
	const projectRoom = field(_('Channel ID'), _('Your full numeric channel ID'));
	const accessKey = temporary(_('Access Key ID'), _('Live Open Platform Access Key ID'));
	const accessSecret = temporary(_('Access Key Secret'), _('Only for this broadcast'));
	const identity = temporary(_('Broadcaster identity code'), _('Get this from the Bilibili interactive app center'));
	const allowProject = confirmBox(_('This project is approved, I am live in this channel and I allow chat to appear on my own devices.'));
	const runProject = action(_('Connect with identity code'), 'lp-main', () => {
		const fields = {app_id:projectID.val(), room:projectRoom.val(), access_key:accessKey.val(),
			access_secret:accessSecret.val(), identity:identity.val(), approved:allowProject.input.checked};
		call('bili_project', fields, () => {
			accessKey.input.value = accessSecret.input.value = identity.input.value = '';
			allowProject.input.checked = false;
		});
	});
	const projectForm = box('lp-stack', [box('lp-grid', [projectID.node, projectRoom.node, accessKey.node,
		accessSecret.node, identity.node]), allowProject.node, box('lp-actions', [runProject]),
		txt('small',_('Identity codes are for approved live tools projects. Starting the project receives chat for this broadcast only. Ending this session leaves the broadcast running.'))]);
	const website = button(_('Web authorization'),'', () => method(false));
	const project = button(_('Broadcaster identity code'),'', () => method(true));
	let useProject;
	function method(flag) {
		if (flag === useProject) return;
		useProject = flag;
		accessKey.input.value = accessSecret.input.value = identity.input.value = secret.input.value = '';
		approved.input.checked = allowProject.input.checked = false;
		project.setAttribute('aria-pressed', String(flag));
		website.setAttribute('aria-pressed', String(!flag));
		authForm.hidden = flag;
		projectForm.hidden = !flag;
	}
	const methods = box('lp-actions lp-methods', [website, project]);
	method(false);
	const endBili = action(_('Disconnect Bilibili chat'), '', () => call('bili_stop'));

	for (const el of [client.input, secret.input, redirect.input, biliRoom.input, json.input])
		el.addEventListener('input', () => { approved.input.checked = false; });
	for (const field of [projectID, projectRoom, accessKey, accessSecret, identity])
		field.input.addEventListener('input', () => { allowProject.input.checked = false; });
	const biliIntro = txt('p', _('For a separate connection to this broadcast, go live on Bilibili first, then select an approved web app or live tool. Chat from Live Management appears automatically.'));
	const biliState = txt('strong', '');
	const biliPanel = disclosure(_('Receive chat with an approved Bilibili app'), [
		biliState, biliIntro, methods, authForm, projectForm, authNext, box('lp-actions', [endBili])
	]);

	const host = field(_('IPv4 address of the device running the approved app'), _('Address on this LAN'));
	const dyRoom = field(_('Authorized channel ID'), _('Full numeric channel ID'));
	const dyOk = confirmBox(_('The app is approved for comments from this broadcast and for display on a LAN dashboard.'));
	for (const field of [host, dyRoom])
		field.input.addEventListener('input', () => { dyOk.input.checked = false; });
	const receive = field(_('Local HTTPS endpoint'));
	const dyKey = temporary(_('Access token for this broadcast'), _('Shown once'));
	copyable(receive, _('Receiving URL'));
	copyable(dyKey, _('Access token'));
	const dyStart = action(_('Allow access for this broadcast'), 'lp-main', () => call('dy_start',
		{peer:host.val(), room:dyRoom.val(), approved:dyOk.input.checked}, answer => {
			dyKey.input.value = answer.secret;
			dyOk.input.checked = false;
		}));
	const dyForm = box('lp-stack', [
		txt('p', _('Only accepts Douyin chat sent by your own approved app. A channel ID or account alone cannot provide chat.')),
		box('lp-grid', [host.node, dyRoom.node]), dyOk.node, box('lp-actions', [dyStart])
	]);
	const dyHint = txt('small', '');
	const dyDetails = box('lp-stack', [box('lp-grid', [receive.node, dyKey.node]), dyHint]);
	const dyStop = action(_('Stop receiving'), '', () => call('dy_stop'));

	const dyState = txt('strong', '');
	const dyPanel = disclosure(_('Receive Douyin chat from your own app'), [
		dyState, dyForm, dyDetails, box('lp-actions', [dyStop])
	]);

	const sender = field(_('IP address of the streaming computer or encoder'), _('Select one device on the same subnet'));
	const address = field(_('Server URL for your streaming software'));
	copyable(address, _('Encoder server URL'));
	const destination = temporary(_('Platform server URL'), _('Prefer rtmps://…'));
	const streamKey = temporary(_('Platform stream key'), _('Leave blank if the URL includes the key'));
	const plain = confirmBox(_('The platform only supports plain RTMP. I understand the risk of an unencrypted connection.'));
	const own = confirmBox(_('I have the right to share this video and audio. The platform allows third-party streaming for this broadcast.'));
	function updateDestination() {
		own.input.checked = plain.input.checked = false;
		plain.node.hidden = !destination.val().startsWith('rtmp://');
	}
	for (const field of [sender, destination, streamKey])
		field.input.addEventListener('input', updateDestination);
	updateDestination();
	const startVideo = action(_('Prepare to receive video'), 'lp-main', () => {
		const data = { peer:sender.val(), url:destination.val(), key:streamKey.val(),
			approved:own.input.checked, plain:plain.input.checked };
		call('video_start', data, () => {
			destination.input.value = streamKey.input.value = '';
			updateDestination();
		});
	});
	const endVideo = action(_('Stop relay'), 'lp-stop', () => call('video_stop'));
	const counter = txt('span', '');

	const videoForm = box('lp-stack', [
		txt('p', _('Temporarily relay video from another device to one platform. Use a trusted LAN. This action does not connect chat.')),
		sender.node, box('lp-grid', [destination.node, streamKey.node]),
		plain.node, own.node, box('lp-actions', [startVideo])
	]);
	const videoState = txt('strong', '');
	const videoNext = box('lp-stack', [
		address.node, txt('p', _('Enter the address above and use game as the stream key in your streaming software. Start streaming directly within 5 minutes.')),
		txt('small', _('Each broadcast can last up to 4 hours. After stopping the relay, check that the broadcast ended on the destination platform.'))
	]);
	const videoPanel = disclosure(_('Temporary video relay'), [
		videoState, videoForm, videoNext, box('lp-actions', [endVideo, counter])
	]);
	const stop = action(_('Stop all'), 'lp-stop', () => call('stop', {}, wipe));
	const stopNote = txt('small', _('Chat from Live Management will resume automatically. To stop syncing, disable the source in Live Management.'));
	const stopAll = box('lp-actions', [stop, stopNote]);
	const tools = disclosure(_('More tools'), [biliPanel, dyPanel, hostRow, videoPanel, stopAll, watchPage], 'lp-tools');
	const showSettings = button(_('Open settings'), '', () => {
		settings.open = true;
		settings.querySelector('summary')?.focus();
	});
	const task = box('lp-task', [mode, start, showSettings]);

	function wipe() {
		for (const field of protectedInputs) field.value = '';
		updateDestination();
		for (const option of [pairConsent, approved, allowProject, dyOk, plain, own]) option.input.checked = false;
		link.removeAttribute('href');
		pin.textContent = mark.textContent = latest.textContent = viewer.input.value = '';
		paired.textContent = expiry.textContent = gateway.textContent = displayURL.input.value = '';
		receive.input.value = address.input.value = '';
		pinRevision = '';
		showAddress('');
		showRequests([]);
	}

	function updatePair(previous, ready) {
		const pending = status.pair === 'pending';
		const granted = pending || status.pair === 'paired';
		const changed = previous.revision !== status.revision || previous.host !== status.host;
		if (changed || !ready || granted) {
			pairConsent.input.checked = false;
			mark.textContent = viewer.input.value = '';
		}
		if (!pending || pinRevision !== status.revision) pin.textContent = '';
		if (granted || !ready || status.requests?.length) pairChanged.textContent = '';
		else if (previous.pair === 'paired' || previous.pair === 'pending')
			pairChanged.textContent = _('Previous pairing expired. Request a new connection on the display.');
		pairChanged.hidden = !pairChanged.textContent;
		pairForm.hidden = !ready || granted;
		result.hidden = !ready || !granted;
		requestNote.textContent = status.demo ? _('Check the address on the device. Only this device can view sample chat. It disconnects when the demo ends.')
			: _('Check the address on the device. Only allow your own device to view chat for this broadcast, for up to 2 hours.');
		pairConsent.caption.textContent = status.demo ? _('I checked the address and allow only this device to view the demo.')
			: _('I checked the address and allow only this device to view chat for this broadcast.');
		const port = location.port ? ':' + location.port : '';
		const base = status.host ? 'https://' + status.host + port : '';
		const origin = location.hostname !== 'localhost' && /^[a-z0-9.-]*[a-z][a-z0-9.-]*$/i.test(location.hostname)
			? location.origin : base;
		const url = !pairForm.hidden ? origin + '/livepanel/' : '';
		if (displayURL.input.value !== url) displayURL.input.value = url;
		gateway.textContent = (status.host || '') + port;
		showAddress(secondary.open ? url : '');
		showRequests(pairForm.hidden ? [] : status.requests || []);
		if (!granted || !ready) paired.textContent = expiry.textContent = '';
		else {
			revoke.textContent = pending ? _('Cancel pairing code') : _('Disconnect device');
			const minutes = Math.ceil(status.remain / 60);
			paired.textContent = pending ? _('Enter the pairing code on %s').format(status.viewer) : _('Connected to %s').format(status.viewer);
			expiry.textContent = pending ? (pin.textContent ? _('Pairing code expires in %d s.').format(status.remain)
				: _('This page cannot show the code again. Cancel the current code and generate a new one.'))
				: status.demo ? _('The device will disconnect when the demo ends. Pair again to view live chat.')
				: _('Access is limited to this broadcast for another %d min. Reconnect after adding sources.').format(minutes);
		}
		receive.input.value = base ? base + '/cgi-bin/livepanel-feed' : '';
		address.input.value = base ? 'rtmp://' + status.host + ':11945/livepanel' : '';
	}

	function updateTools(previous, available) {
		const s = status.states || {};
		const activeBili = ['pending','connecting','live'].includes(s.bili);
		const activeApp = ['waiting','live'].includes(s.douyin);
		const sending = ['waiting','starting','sending'].includes(s.video);
		const chat = activeBili || activeApp || s.ext === 'live';
		tools.hidden = !available || !!status.demo;
		const before = previous.states || {};
		for (const [id, group, state] of [['bili', biliPanel, biliState], ['douyin', dyPanel, dyState],
			['video', videoPanel, videoState]]) {
			const show = s[id] && !['off', 'ended'].includes(s[id]);
			state.hidden = !show;
			state.textContent = show ? labels[s[id]] || _('Connection failed. Check settings and try again.') : '';
			if (show && before[id] !== s[id]) {
				group.open = true;
				if (s[id] !== 'live' && s[id] !== 'connecting') tools.open = true;
			}
		}
		if (s.bili !== 'pending') {
			link.removeAttribute('href');
			callback.input.value = '';
		}
		methods.hidden = biliIntro.hidden = activeBili;
		authForm.hidden = activeBili || useProject;
		projectForm.hidden = activeBili || !useProject;
		authNext.hidden = s.bili !== 'pending';
		link.hidden = !link.hasAttribute('href');
		loginHint.textContent = link.hidden ? _('Paste the URL from the authorization you just completed. Cancel authorization first if you need a new link.')
			: _('Authorize on Bilibili and paste the full redirect URL here within 5 minutes.');
		endBili.hidden = !activeBili;
		endBili.textContent = s.bili === 'pending' ? _('Cancel authorization request') : _('Disconnect Bilibili chat');
		dyForm.hidden = activeApp;
		dyDetails.hidden = dyStop.hidden = !activeApp;
		if (s.douyin !== 'waiting') dyKey.input.value = '';
		dyKey.node.hidden = !dyKey.input.value;
		dyHint.textContent = s.douyin === 'live' ? _('Receiving chat from the app.')
			: dyKey.input.value ? _('Copy the token into the approved app, then clear the clipboard. Send the first heartbeat within 2 minutes, then one every 10 seconds.')
			: _('The token is only shown once. To get another token, stop receiving and request access again.');
		videoForm.hidden = sending || !!status.linked;
		videoNext.hidden = s.video !== 'waiting';
		endVideo.hidden = !sending;
		if (status.linked) {
			videoState.hidden = false;
			videoState.textContent = _('Turn off End with this broadcast before starting a temporary video relay.');
		}
		counter.textContent = status.bytes_out ? _('Sent %s MiB in %d s').format((status.bytes_out / 1048576).toFixed(1), status.seconds) : '';
		stopAll.hidden = !(s.ext === 'live' || (chat && sending) || (activeBili && activeApp));
		stop.textContent = sending ? _('Clear dashboard and stop temporary relay') : activeBili || activeApp
			? _('Disconnect all dashboard sources and devices') : _('Clear screen and disconnect device');
		stopNote.hidden = s.ext !== 'live';
		hostRow.hidden = !available || (!status.linked && !status.link_ended &&
			(!current || !(activeBili || activeApp) || sending));
		follow.hidden = !status.linked && (!current || !chat || sending);
		follow.textContent = status.linked ? _('Cancel automatic end') : _('End with this broadcast');
		hostNote.textContent = status.linked ? _('The screen will clear and the device will disconnect if the broadcast stops or changes.')
			: status.link_ended ? _('The original broadcast ended or was interrupted. The screen has been cleared and the device disconnected.')
			: _('The screen can clear and the device can disconnect automatically when this broadcast ends.');
		return sending;
	}

	function update(data, host = {}, comments = null) {
		const previous = status;
		status = data || {};
		const s = status.states || {};
		const ok = !!status.ok;
		const available = canAct && ok && !!status.host;
		const live = [s.ext, s.bili, s.douyin].includes('live');
		const ready = available && (status.demo || live || status.pair === 'paired' || status.pair === 'pending');
		const connecting = s.bili === 'connecting' || s.douyin === 'waiting';
		const pending = s.bili === 'pending';
		const running = status.demo || live || connecting || pending;
		current = host.state === 'streaming' && host.enabled === true && typeof host.session === 'string'
			? host.session : '';
		for (const el of actions) el.disabled = busy || !available;
		if ((previous.ok && !ok) || (previous.host && previous.host !== status.host)) wipe();
		const sending = updateTools(previous, available);
		updateConsole(host);
		if (ready && ((status.pair !== previous.pair && ['pending', 'paired'].includes(status.pair)) ||
		    (!previous.demo && status.demo)))
			secondary.open = true;
		const summary = !ok ? (write && status.error === 'stopped' && !enabled ? _('Disabled') : _('Service unavailable'))
			: !status.host ? _('Network unavailable') : status.requests?.length ? _('Device requesting access')
			: status.pair === 'paired' ? _('Connected') : status.pair === 'pending' ? _('Waiting for a connection')
			: status.demo ? _('Demo active') : live ? _('Chat ready')
			: connecting ? _('Connecting') : pending ? _('Waiting for authorization') : _('Waiting for chat');
		if (banner.textContent !== summary) banner.textContent = summary;
		updateBanner();
		banner.className = 'lp-badge ' + (ok && live ? 'lp-on' : ok && status.host ? 'lp-wait' : '');
		mode.hidden = !!ready;
		hint.textContent = _('Chat from Live Management appears automatically. Try the 5-minute demo without going live.');
		if (!secure) hint.textContent = _('Pairing needs a trusted HTTPS connection. Check the router certificate.');
		else if (!write) hint.textContent = (sending ? _('Temporary video relay — %s.').format(labels[s.video]) + ' ' : '') +
			_('This account can only view status. Pairing a device requires administrator permissions.');
		else if (!ok && status.error === 'stopped' && !enabled)
			hint.textContent = _('To use a second screen, enable the dashboard service and select Save & Apply.');
		else if (!ok) hint.textContent = _('Cannot reach the dashboard service. Check its settings. This page will retry automatically.');
		else if (!status.host) hint.textContent = errors.network;
		else if (pending) hint.textContent = _('Complete Bilibili authorization below. You can pair a device once connected.');
		else if (connecting) hint.textContent = s.douyin === 'waiting'
			? _('Waiting for data from the approved app. You can pair a device once data arrives.') : _('Connecting to Bilibili. You can pair a device once connected.');
		else if (sending) hint.textContent = _('The temporary relay only sends video. Set up a chat source to view messages on another screen.');
		else if (host.chat === 'ready') hint.textContent = _('Waiting for chat from Live Management. You can pair a device once connected.');
		else if (host.chat === 'waiting') hint.textContent = host.state === 'streaming'
			? _('No chat connected yet. Check the chat sources or try the demo.')
			: _('Configured chat will appear when you go live. You can try the demo for 5 minutes now.');
		demo.hidden = !available || !!running || sending || host.chat === 'ready';
		endDemo.hidden = !available || !status.demo;
		demo.disabled = demo.disabled || demo.hidden;
		start.hidden = demo.hidden;
		showSettings.hidden = !canAct || (ok && !!status.host);
		task.hidden = mode.hidden && start.hidden && showSettings.hidden;
		updatePair(previous, ready);
		// A paired screen must never be a prerequisite for seeing a message.
		// Keep the demo and temporary sources scoped to the dashboard ACL.
		const fromPanel = available && (status.demo || live);
		const local = !fromPanel && current && comments && comments.session === current &&
			comments.feed === host.feed && Array.isArray(comments.rows);
		const rows = (fromPanel ? status.rows || [] : local ? comments.rows : []).slice(status.demo ? -1 : -5);
		preview.hidden = !fromPanel && !local;
		clear.hidden = !fromPanel || !!status.demo || !rows.length;
		previewHeading.textContent = !status.demo ? _('Recent chat') : status.demo_seconds == null ? _('Sample chat')
			: _('Sample chat (%d min left)').format(Math.ceil(status.demo_seconds / 60));
		latest.replaceChildren();
		if (!preview.hidden) {
			for (const item of rows.reverse()) {
				const t = new Date(item.at * 1000).toTimeString().slice(0,5);
				const line = [txt('time', t)];
				if (!status.demo && !local) line.push(txt('span', names[item.source], 'lp-tag'));
				const message = status.demo && item.source === 'demo' && Number.isInteger(item.sample)
					? samples[item.sample] || item.text : item.text;
				line.push(txt('span', message, 'lp-content'));
				latest.appendChild(box('lp-line', line));
			}
			if (!rows.length) latest.appendChild(txt('p', _('Waiting for the next message…'), 'lp-placeholder'));
		}
	}

	async function refresh() {
		if (busy || document.hidden) return;
		const id = ++serial;
		const [value, host] = await Promise.all([
			(canAct ? act('preview', '{}') : getStatus()).catch(() => ({})),
			secure ? hostStatus().catch(() => ({})) : {}
		]);
		if (id !== serial || document.hidden) return;
		const mirrored = canAct && value?.ok && value.host &&
			(value.demo || ['ext', 'bili', 'douyin'].some(k => value.states?.[k] === 'live'));
		const comments = !mirrored && secure && host?.state === 'streaming' && host.chat === 'ready' &&
			host.session && host.feed ? await getComments().catch(() => null) : null;
		if (id === serial && !document.hidden) update(value, host || {}, comments);
	}
	const secondary = E('details', {class:'lp-fold lp-secondary'}, [
		E('summary', {}, [txt('span', _('Read chat on a separate phone or TV (optional)')), banner]),
		box('lp-stack', [task, result, pairChanged, pairForm])
	]);
	function updateBanner() {
		banner.hidden = !secondary.open && !status.requests?.length &&
			!status.demo && !['pending', 'paired'].includes(status.pair);
	}
	secondary.addEventListener('toggle', () => {
		updateBanner();
		if (!secondary.open) showAddress('');
		else if (!pairForm.hidden) showAddress(displayURL.input.value);
	});
	const page = box('lp-dashboard', [head, consoleTask, notice, preview, secondary, tools, settings]);
	for (const node of [consoleActions, directRow, task, preview, result, pairForm, pairChanged, hostRow, tools]) node.hidden = true;
	window.addEventListener('pagehide', () => { ++serial; wipe(); });
	document.addEventListener('visibilitychange', () => {
		if (document.hidden) {
			++serial;
			latest.textContent = '';
		} else if (page.isConnected) refresh();
	});
	poll.add(refresh, 2);
	refresh();
	return page;
}

return view.extend({
	async load() {
		if (location.protocol !== 'https:') return false;
		const read = await canAccess('uci', 'livepanel', 'read').catch(() => false);
		if (read !== true) return false;
		return uci.load('livepanel').then(() => !!uci.get('livepanel', 'main')).catch(() => false);
	},

	addFooter() {
		// Keep the native LuCI save, rollback and validation behaviour, but
		// only show the settings actions alongside the form they affect.
		const footer = setup.formActions(this.super('addFooter', []));
		const settings = document.querySelector('.lp-settings');
		if (settings) {
			const actions = footer.querySelector('.cbi-page-actions');
			if (actions) settings.appendChild(actions);
		}
		return footer;
	},

	async render(settings) {
		const enabled = settings && uci.get('livepanel', 'main', 'enabled') === '1';
		const assemble = (write, node, canConfigure = false) => box('lp-root', [
			E('link', {rel:'stylesheet',href:L.resource('consolelive/consolelive.css')}),
			E('link', {rel:'stylesheet',href:L.resource('livepanel/panel.css')}),
			dashboard(write, enabled, node, canConfigure)
		]);
		const readonly = () => {
			this.handleSave = this.handleSaveApply = this.handleReset = null;
			return assemble(false, E('div'));
		};
		if (!settings || !await canAccess('ubus', 'livepanel', 'control').catch(() => false)) return readonly();
		const m = new form.Map('livepanel');
		const s = m.section(form.NamedSection, 'main', 'panel');
		s.addremove = false;
		let o = s.option(form.Flag, 'enabled', _('Enable dashboard service'),
			_('For extra chat sources, temporary relays and second screens. PS5 chat from Live Management works without this service.'));
		o.rmempty = false;
		o = s.option(widgets.NetworkSelect, 'network', _('Allowed LAN'), _('Only devices you approve on the same LAN can connect.'));
		o.nocreate = true;
		o.multiple = false;
		o.rmempty = false;
		o.keepunknown = true;
		o.filter = (id, name) => !['loopback','wan','wan6'].includes(name);
		o.depends('enabled', '1');
		o.retain = true;
		o = s.option(form.ListValue, 'size', _('Initial font size'));
		for (const n of [24,32,40,52,64]) o.value(String(n), _('%d px').format(n));
		o.rmempty = false;
		o = s.option(form.ListValue, 'retention', _('Message display time'), _('Shows up to 30 messages. Stopping the source clears the screen.'));
		for (const n of [30,60,90,180]) o.value(String(n), _('%d s').format(n));
		o.rmempty = false;
		o = s.option(form.DynamicList, 'blocked', _('Blocked words'), _('Up to 30 entries of 32 characters each.'));
		o.datatype = 'maxlength(32)';
		o.validate = (sectionID, value) => !Array.isArray(value) || value.length <= 30 || _('Add up to 30 entries');
		const render = s.renderOptions.bind(s);
		s.renderOptions = async function(...args) {
			const nodes = await render(...args);
			nodes.querySelector('[data-name="enabled"]')?.classList.add('cl-flag');
			const network = nodes.querySelector('[data-name="network"]');
			if (network) nodes.appendChild(box('cl-fields', [network]));
			const fields = Array.from(nodes.children).filter(n => ['size','retention','blocked'].includes(n.dataset.name));
			const display = disclosure(_('Font size, display time and blocked words'), fields, 'lp-display cl-fields');
			display.addEventListener('validation-failure', () => { display.open = true; });
			nodes.appendChild(display);
			return nodes;
		};
		const node = await m.render();
		if (m.readonly) return readonly();
		const content = enabled
			? [txt('p', _('Applying changes disconnects the display and stops the current dashboard session and temporary relay.')), node] : [node];
		const section = disclosure(_('Extra sources and second screen settings'), content, 'lp-settings cl-page');
		section.addEventListener('validation-failure', () => { section.open = true; });
		return assemble(true, section, await canAccess('uci', 'consolelive', 'write').catch(() => false) === true);
	}
});
