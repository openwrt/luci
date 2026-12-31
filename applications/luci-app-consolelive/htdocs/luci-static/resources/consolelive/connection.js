'use strict';
'require baseclass';
'require rpc';
'require uci';
'require consolelive.setup as setup';

const canAccess = rpc.declare({
	object:'session', method:'access', params:['scope', 'object', 'function'],
	filter:result => result?.access, reject:true
});

// The menu depends on the status group, which has no write operation.
// LuCI's form checks the UCI file itself. Use that same scope here and
// keep an inaccessible menu distinct from a visible, read-only menu.
async function access(action) {
	if (L.hasViewPermission() == null) return {denied:true};
	const allowed = await canAccess('uci', 'consolelive', action).catch(() => null);
	if (allowed === true) return null;
	return allowed === false ? {denied:true} : {unavailable:true};
}

function accessMessage(issue) {
	if (issue?.denied)
		return _('This LuCI account cannot edit Live Management settings. Sign in with an account that can edit them and reconnect.');
	if (issue?.unavailable)
		return _('Could not check access to Live Management settings. Refresh LuCI and reconnect.');
	return '';
}

async function accessError() {
	return accessMessage(await access('read') || await access('write'));
}

// A local service can offer a draft for the two existing connections. Only
// accept an explicit, same-origin HTTPS handoff. No secrets in URLs, storage,
// callback links or window-wide messages; the reply uses a single private port.
function receive(blocked = null) {
	if (window.location?.hash !== '#connect') return null;
	if (window.location.protocol !== 'https:' || !window.opener || window.top !== window)
		return { error: true };
	if (blocked) {
		try { window.opener.postMessage({type:'consolelive:settings:1', blocked:true}, window.location.origin); }
		catch { /* The sender may already be closed. */ }
		return blocked;
	}
	return new Promise(resolve => {
		const channel = new MessageChannel();
		const expire = () => finish({ error:true });
		const timer = setTimeout(expire, 15000);
		function finish(value) {
			clearTimeout(timer);
			window.removeEventListener('pagehide', expire);
			channel.port1.close();
			resolve(value);
		}
		window.addEventListener('pagehide', expire);
		channel.port1.onmessage = ev => finish(ev.data || { error:true });
		try {
			window.opener.postMessage({ type:'consolelive:settings:1' }, window.location.origin, [channel.port2]);
		} catch { expire(); }
	});
}

function plan(offer, main, targets) {
	const key = v => typeof v === 'string' && /^[A-Za-z0-9._~-]{32,256}$/.test(v);
	const ref = v => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v);
	const label = offer?.label;
	if (!ref(offer?.ref) || (offer.replaces != null && (!ref(offer.replaces) || offer.replaces === offer.ref)) ||
		typeof label !== 'string' || !label.trim() || label.length > 48 ||
		/[\x00-\x1f\x7f<>\u202a-\u202e\u2066-\u2069]/.test(label) ||
		(!offer.video && !offer.chat) || (offer.chat != null && !key(offer.chat)) ||
		(offer.video != null && (!key(offer.video) || offer.video === offer.chat ||
		!Number.isInteger(offer.port) || offer.port < 1024 || offer.port > 65535)))
		return { error:_('Connection request expired or invalid. Start again from the service.') };
	const endpoint = 'http://127.0.0.1:' + offer.port;
	// A previous reference identifies a candidate, never consent. Only an
	// explicitly selected replacement may change an existing managed entry.
	const previous = value => !!offer.replaces && value === offer.replaces;
	const existing = targets.filter(t => t.kind === 'external' &&
		(t.service_ref === offer.ref || previous(t.service_ref) || t.broker?.replace(/\/+$/, '') === endpoint));
	const target = existing[0];
	const video = !!offer.video;
	const chat = !!offer.chat;
	const result = { label, endpoint, video, chat, target, ref:offer.ref };
	if (video) {
		result.replaceVideo = previous(target?.service_ref);
		const matches = target?.broker_key === offer.video && (!target.service_ref || target.service_ref === offer.ref);
		if (existing.length > 1 || (target && (target.broker?.replace(/\/+$/, '') !== endpoint ||
			(!result.replaceVideo && !matches))))
			result.videoError = _('Another connection uses this address. Review the existing destination first.');
		else if (!target && targets.length >= 8)
			result.videoError = _('Use up to 8 destinations.');
		else if (main.mode && !['http', 'studio'].includes(main.mode))
			result.videoError = _('Your current video output has been kept. Review the video destination before switching.');
		else if (main.mode !== 'studio' && targets.some(t => t.enabled === '1' && t !== target))
			result.videoError = _('Review other automatic destinations before switching video output.');
		else if (main.mode === 'studio' && target?.enabled === '1' && target.service_ref === offer.ref &&
			target.broker === endpoint) result.videoDone = true;
	}
	if (chat) {
		result.replaceChat = previous(main.ext_chat_ref);
		if (!result.replaceChat && ((main.ext_chat_key && main.ext_chat_key !== offer.chat) ||
		    (main.ext_chat_ref && main.ext_chat_ref !== offer.ref)))
			result.chatError = _('A different chat key is already saved. Review that source before replacing it.');
		else if (main.ext_chat === '1' && main.ext_chat_key === offer.chat && main.ext_chat_ref === offer.ref)
			result.chatDone = true;
	}
	return result;
}

// Only stage the fields the administrator selected. LuCI still validates,
// saves and applies the form. Never enable reception or inherit consent.
function fill(data, main, offer, review, video, chat) {
	const set = (id, fields) => {
		for (const [name, value] of Object.entries(fields)) data.set('consolelive', id, name, value);
	};
	if (video && review.video && !review.videoDone && !review.videoError) {
		const name = 'service_' + review.ref;
		if (!review.target && data.get('consolelive', name)) throw new Error('conflict');
		const id = review.target?.['.name'] || data.add('consolelive', 'target', name);
		set(id, { kind:'external', enabled:'1', broker:review.endpoint, broker_key:offer.video,
			service_ref:review.ref, label:review.replaceVideo ? review.label : review.target?.label || review.label });
		set('main', { mode:'studio', approved:'0' });
		// Preserve the selected HTTP viewers, never broaden a LAN permission.
		if (main.mode === 'http') set('main', { preview:'1' });
		else if (main.mode !== 'studio') set('main', { preview:'0' });
	}
	if (chat && review.chat && !review.chatDone && !review.chatError) {
		if (main.ps5_names === '1' && (main.ext_chat_ref !== review.ref || main.ext_chat_key !== offer.chat))
			set('main', {ps5_names:'0'});
		set('main', { ext_chat:'1', ext_chat_key:offer.chat, ext_chat_ref:review.ref, ext_chat_label:review.label });
	}
}

function review(offer, initial, finish) {
	const blocked = accessMessage(offer);
	const main = blocked ? {} : { ...uci.get('consolelive', 'main') };
	const targets = blocked ? [] : uci.sections('consolelive', 'target');
	const config = plan(offer, main, targets);
	const next = E('button', { type:'button', class:'cl-primary' }, _('Review settings'));
	const cancel = E('button', { type:'button' }, _('Back to Live Management'));
	const note = E('p', { role:'alert' });
	const choices = [];
	const active = ['streaming', 'stalled'].includes(initial.state);
	const message = blocked || (offer.pending ? _('Apply or revert pending changes in LuCI, then reconnect.') :
		!initial.state ? _('Could not get status') :
		active ? _('End the current broadcast before changing connections.') : config.error);
	function option(label, reason, done) {
		if (reason || done) {
			choices.push(E('p', {}, reason || done));
			return null;
		}
		const input = E('input', { type:'checkbox' });
		choices.push(E('label', { class:'cl-service-choice' }, [input, label]));
		return input;
	}
	const video = !message && config.video && option(
		config.replaceVideo ? _('Replace video destination “%s” with this one').format(config.target.label || _('External broadcast service')) :
			_('Forward video here automatically when broadcasting'),
		config.videoError, config.videoDone && _('This broadcast destination is already configured.'));
	const chat = !message && config.chat && option(
		config.replaceChat ? _('Replace chat source “%s” with this one').format(main.ext_chat_label || _('External chat')) :
			_('Receive chat from this service'),
		config.chatError, config.chatDone && _('This chat source is already configured.'));
	if (video && main.mode === 'http') choices.push(E('p', {}, _('LAN playback keeps its current audience.')));
	const others = targets.filter(t => t !== config.target && t.enabled === '1');
	if (video && others.length)
		choices.push(E('p', {}, _('Other automatic destinations will remain enabled: %s').format(others.map(t => t.label || t['.name']).join(', '))));
	if (chat && main.ps5_redirect === '1' && main.ps5_chat !== '1')
		choices.push(E('p', {}, _('Choose whether to show chat on PS5 under Chat display.')));
	let expired = false, pending = false;
	const refresh = () => { next.disabled = expired || pending || (!video?.checked && !chat?.checked); };
	for (const input of [video, chat]) if (input) input.addEventListener('change', refresh);
	next.hidden = !video && !chat;
	refresh();
	const cleanup = () => {
		expired = true;
		offer = null;
		next.hidden = true;
		for (const input of [video, chat]) if (input) input.disabled = true;
		clearTimeout(timer);
		window.removeEventListener('pagehide', cleanup);
	};
	const timer = next.hidden ? null : setTimeout(() => {
		cleanup();
		note.textContent = _('Connection request expired or invalid. Start again from the service.');
	}, 120000);
	window.addEventListener('pagehide', cleanup);
	cancel.addEventListener('click', () => { cleanup(); finish(false); });
	next.addEventListener('click', async () => {
		if (expired || next.disabled) return;
		pending = true;
		refresh();
		try {
			const error = await accessError();
			if (expired) return;
			if (error) {
				cleanup();
				note.textContent = error;
				return;
			}
			const changes = await uci.changes();
			if (expired) return;
			if (!changes || Object.keys(changes).length) {
				note.textContent = _('Apply or revert pending changes in LuCI, then reconnect.');
				return;
			}
			fill(uci, main, offer, config, video?.checked, chat?.checked);
			cleanup();
			await finish(true, video?.checked ? 'media' : 'chat');
		} catch {
			note.textContent = _('Could not prepare the connection. Reload and retry.');
		} finally {
			pending = false;
			refresh();
		}
	});
	return E('div', {class:'cl-page cl-connection'}, [
		E('link', {rel:'stylesheet', href:L.resource('consolelive/consolelive.css')}),
		E('div', {class:'cl-header'}, [E('h2', {}, [setup.emblem(), setup.wordmark()])]),
		setup.serviceInfo(config.label || _('Connect a local service'), message ||
			(video || chat ? _('Choose what to use. No streaming address or key is needed.') : '')),
		...choices, note, E('div', {class:'cl-service-actions'}, [next, cancel])
	]);
}

// Ephemeral controls use the signed-in user's own control ACL. No UCI changes.
const control = rpc.declare({
	object:'consolelive', method:'control', params:['action','profile','revision','value'],
	expect:{'':{}}, reject:true
});

async function canBroadcast() {
	return window.location.protocol === 'https:' &&
		await canAccess('ubus', 'consolelive', 'control').catch(() => false) === true;
}

async function broadcast(ref, revision, request) {
	if (!await canBroadcast()) return {ok:false, error:'denied'};
	return control(request ? 'broadcast' : 'end_broadcast', ref, revision,
		request ? JSON.stringify(request) : '');
}

const pair = rpc.declare({
	object:'consolelive', method:'pair_chat', params:['ref','key','approved'], expect:{'':{}}, reject:true
});

async function pairChat(ref, key) {
	if (window.location.protocol !== 'https:' || await accessError() ||
		await canAccess('ubus', 'consolelive', 'pair_chat') !== true)
		return {ok:false, error:'denied'};
	const changes = await uci.changes();
	if (!changes || Object.keys(changes).length) return {ok:false, error:'pending'};
	return pair(ref, key, true);
}

return baseclass.extend({ pairChat, canBroadcast, broadcast, access, accessError, receive, plan, fill, review });
