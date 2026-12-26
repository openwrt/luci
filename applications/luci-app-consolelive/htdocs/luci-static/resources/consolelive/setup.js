'use strict';
'require baseclass';

// Short, task-based labels. The keys are the existing UCI values.
const video = {
	http: {
		title: _('Watch on your LAN'),
		hint: _('Watch on a phone, TV or computer.'),
		heading: _('HTTP-FLV playback link')
	},
	rtmp: {
		title: _('Stream to one platform'),
		hint: _('Use the server URL provided by the platform.'),
		heading: _('Platform streaming details'),
		next: _('Enter the streaming details from the platform. Check the picture and sound there once the broadcast starts.')
	},
	studio: {
		title: _('Multiple platforms or temporary URLs'),
		hint: _('Use a URL for this broadcast or stream to up to 8 authorized destinations.'),
		heading: _('Multiple destinations'),
		next: _('Add and save destinations. Before broadcasting, check which platforms you want to enable.')
	}
};

const directPlayback = {
	heading: _('Send to a computer'),
	next: _('In VLC on the selected computer, open the network stream udp://@:12340 to watch when the broadcast starts.')
};

const paths = {
	volume: 'M3 9h4l5-4v14l-5-4H3ZM16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
	service: 'M4 4h5V3a2.5 2.5 0 0 1 5 0v1h5v5h1a2.5 2.5 0 0 1 0 5h-1v6h-5v-1a2.5 2.5 0 0 0-5 0v1H4v-6h1a2.5 2.5 0 0 0 0-5H4Z',
	bili: 'M3 6h18v14H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM7 2l4 4m6-4-4 4m-6 6 2-1m6 0 2 1M10 15q2 2 4 0',
	phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM10 5h4m-3 14h2M9 12l2 2 4-5',
	web: 'M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM2 9h20M6 6.5h.1m3 0h.1M9 13h6m-6 3h3',
	game: 'M7 6h10c2.2 0 3.3 1.5 3.8 4l1.1 6.5c.5 3-2.3 4-4 2L15.5 16h-7l-2.4 2.5c-1.7 2-4.5 1-4-2L3.2 10C3.7 7.5 4.8 6 7 6ZM6 11h4M8 9v4m7-1h.1M18 10h.1',
	rtmp: 'M12 20V7m-5 5 5-5 5 5M6 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-1',
	http: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 21h8m-4-3v3m-2-13 5 3-5 3Z',
	studio: 'M9 2h6v5H9zM2 17h7v5H2zM15 17h7v5h-7zM12 7v5m-6.5 5v-5h13v5',
	info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-9v.2',
	pulse: 'M2 12h5l3-8 4 16 3-8h5'
};

function icon(name) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	const path = document.createElementNS(ns, 'path');
	path.setAttribute('d', paths[name]);
	for (const [key, value] of Object.entries({
		viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor',
		'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
	})) svg.setAttribute(key, value);
	svg.appendChild(path);
	return svg;
}

// Local vector assets. Keep the mark independent of browser font availability.
let brandSerial = 0;
function vector(tag, attributes) {
	const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
	for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
	return element;
}

function emblem() {
	const svg = vector('svg', { viewBox:'0 0 88 52', width:'38', height:'22', fill:'none',
		class:'cl-emblem', 'aria-hidden':'true', 'stroke-linecap':'round' });
	const id = 'cl-mark-' + (++brandSerial);
	const defs = vector('defs', {});
	for (const [part, mid] of [['arc', '50%'], ['pad', '55%']]) {
		const gradient = vector('linearGradient', {id:id + part, x1:'0%', y1:'0%', x2:'0%', y2:'100%'});
		for (const [index, offset] of ['0%', mid, '100%'].entries())
			gradient.appendChild(vector('stop', {offset, 'stop-color':'var(--mark-' + part + index + ')'}));
		defs.appendChild(gradient);
	}
	svg.appendChild(defs);
	const arcs = [
		'M 11.5 8.5 C 4.2 17.8 4.2 34.2 11.5 43.5',
		'M 18.6 14.0 C 13.4 20.6 13.4 31.4 18.6 38.0',
		'M 76.5 8.5 C 83.8 17.8 83.8 34.2 76.5 43.5',
		'M 69.4 14.0 C 74.6 20.6 74.6 31.4 69.4 38.0'
	];
	for (const [i, d] of arcs.entries())
		svg.appendChild(vector('path', {d, stroke:'url(#' + id + 'arc)', 'stroke-width': i % 2 ? '3.2' : '2.9',
			opacity:i % 2 ? '1' : 'var(--mark-outer)'}));
	svg.appendChild(vector('path', {d:'M 32.0 14.2 C 35.6 14.2 37.6 16.2 44 16.2 C 50.4 16.2 52.4 14.2 56.0 14.2 C 61.1 14.2 64.1 18.0 65.2 23.4 L 66.8 32.4 C 67.6 37.0 64.6 40.4 60.8 40.4 C 58.3 40.4 56.6 38.9 54.6 36.6 L 52.1 33.7 C 50.9 32.3 49.4 31.8 44 31.8 C 38.6 31.8 37.1 32.3 35.9 33.7 L 33.4 36.6 C 31.4 38.9 29.7 40.4 27.2 40.4 C 23.4 40.4 20.4 37.0 21.2 32.4 L 22.8 23.4 C 23.9 18.0 26.9 14.2 32.0 14.2 Z', stroke:'url(#' + id + 'pad)',
		'stroke-width':'3.4', 'stroke-linejoin':'round', class:'cl-emblem-pad'}));
	return svg;
}

// ConsoleLive outlined with Outfit 600 / 350, tracking -0.02 / -0.015 em.
// Outfit project authors, SIL Open Font License 1.1. Only this logo is shipped.
function wordmark() {
	const svg = vector('svg', {class:'cl-wordmark', role:'img', 'aria-label':'ConsoleLive',
		viewBox:'0 0 5250 800', width:'105', height:'16'});
	const prefix = [
		'M398 760Q321 760 255 733Q189 705 139 656Q90 606 63 540Q37 474 37 398Q37 322 63 256Q90 190 139 141Q189 92 254 64Q320 36 398 36Q482 36 546 64Q610 91 659 139L567 231Q538 199 496 181Q454 163 398 163Q349 163 308 180Q268 196 238 228Q208 259 192 303Q176 346 176 398Q176 451 192 494Q208 537 238 569Q268 600 308 617Q349 634 398 634Q457 634 499 616Q542 598 571 565L663 657Q614 706 549 733Q484 760 398 760Z',
		'M951 760Q878 760 819 727Q761 693 726 636Q692 578 692 507Q692 436 726 380Q760 323 819 290Q878 256 950 256Q1024 256 1082 290Q1141 323 1175 380Q1209 436 1209 507Q1209 578 1175 636Q1141 693 1082 727Q1024 760 951 760ZM950 638Q987 638 1015 622Q1044 605 1059 576Q1075 546 1075 508Q1075 470 1059 441Q1043 412 1015 396Q987 379 950 379Q914 379 886 396Q858 412 842 441Q826 470 826 508Q826 546 842 576Q858 605 886 622Q914 638 950 638Z',
		'M1598 750L1598 473Q1598 430 1571 403Q1544 376 1501 376Q1473 376 1451 388Q1429 400 1416 422Q1404 444 1404 473L1353 447Q1353 390 1377 348Q1402 305 1445 281Q1489 257 1544 257Q1597 257 1639 284Q1681 310 1705 353Q1729 395 1729 444L1729 750L1598 750ZM1273 750L1273 267L1404 267L1404 750L1273 750Z',
		'M1981 761Q1940 761 1900 750Q1861 739 1828 720Q1795 700 1771 672L1849 593Q1874 621 1907 635Q1940 649 1980 649Q2012 649 2028 640Q2045 631 2045 613Q2045 593 2027 582Q2010 571 1982 564Q1954 556 1923 547Q1893 537 1865 522Q1837 506 1819 479Q1802 451 1802 407Q1802 361 1824 327Q1847 293 1889 274Q1931 255 1988 255Q2048 255 2096 276Q2145 297 2177 339L2098 418Q2076 391 2048 379Q2021 367 1989 367Q1960 367 1944 376Q1929 385 1929 401Q1929 419 1946 429Q1964 439 1992 447Q2020 454 2050 464Q2081 473 2108 490Q2136 507 2153 535Q2171 563 2171 607Q2171 678 2120 720Q2069 761 1981 761Z',
		'M2466 760Q2393 760 2334 727Q2276 693 2241 636Q2207 578 2207 507Q2207 436 2241 380Q2275 323 2334 290Q2393 256 2465 256Q2539 256 2597 290Q2656 323 2690 380Q2724 436 2724 507Q2724 578 2690 636Q2656 693 2597 727Q2539 760 2466 760ZM2465 638Q2502 638 2530 622Q2559 605 2574 576Q2590 546 2590 508Q2590 470 2574 441Q2558 412 2530 396Q2502 379 2465 379Q2429 379 2401 396Q2373 412 2357 441Q2341 470 2341 508Q2341 546 2357 576Q2373 605 2401 622Q2429 638 2465 638Z',
		'M2788 750L2788 27L2919 27L2919 750L2788 750Z',
		'M3246 760Q3170 760 3111 728Q3052 695 3017 638Q2983 581 2983 508Q2983 436 3016 380Q3050 323 3108 290Q3166 256 3237 256Q3307 256 3360 288Q3414 319 3444 374Q3475 428 3475 497Q3475 510 3473 524Q3472 537 3468 554L3062 555L3062 457L3407 456L3354 497Q3352 454 3338 425Q3325 396 3299 381Q3274 365 3237 365Q3198 365 3169 383Q3140 400 3124 432Q3109 463 3109 506Q3109 550 3125 583Q3142 615 3173 633Q3204 650 3245 650Q3282 650 3312 638Q3342 625 3364 600L3441 677Q3406 718 3355 739Q3305 760 3246 760Z'
	];
	const suffix = [
		'M3563 750L3563 59L3647 59L3647 750L3563 750ZM3619 750L3619 673L3995 673L3995 750L3619 750Z',
		'M4085 750L4085 277L4165 277L4165 750L4085 750ZM4125 179Q4102 179 4087 164Q4073 148 4073 126Q4073 103 4087 88Q4102 72 4125 72Q4148 72 4163 88Q4178 103 4178 126Q4178 148 4163 164Q4148 179 4125 179Z',
		'M4451 750L4233 277L4322 277L4502 684L4450 684L4631 277L4716 277L4498 750L4451 750Z',
		'M5003 760Q4932 760 4875 728Q4819 696 4786 640Q4754 584 4754 513Q4754 443 4786 388Q4818 332 4873 300Q4928 267 4997 267Q5062 267 5112 297Q5162 327 5190 379Q5219 431 5219 498Q5219 507 5218 518Q5217 529 5214 543L4810 543L4810 476L5171 476L5142 501Q5142 452 5124 417Q5107 381 5074 361Q5041 341 4995 341Q4946 341 4909 363Q4873 384 4853 422Q4833 459 4833 511Q4833 563 4854 602Q4875 641 4914 663Q4953 685 5004 685Q5045 685 5079 670Q5114 655 5139 626L5190 678Q5157 718 5108 739Q5059 760 5003 760Z'
	];
	svg.appendChild(vector('path', {class:'cl-wordmark-prefix', d:prefix.join('')}));
	svg.appendChild(vector('path', {class:'cl-wordmark-suffix', d:suffix.join('')}));
	return svg;
}

// Keep LuCI's actual radio inputs, including their bindings, validation and
// read-only state. One label covers each complete choice, including its hint.
function choices(option, title, items) {
	option.widget = 'radio';
	for (const [value, item] of Object.entries(items)) option.value(value, item.title);
	const render = option.renderWidget.bind(option);
	option.renderWidget = function(...args) {
		const widget = render(...args);
		const labels = Array.from(widget.querySelectorAll('input[type="radio"]'), input => {
			const item = items[input.value];
			const name = input.id + '-title';
			const detail = input.id + '-hint';
			input.setAttribute('aria-labelledby', name);
			input.setAttribute('aria-describedby', detail);
			return E('label', { class: 'cl-choice', for: input.id }, [
				input, icon(input.value),
				E('strong', { id: name }, item.title),
				E('span', { id: detail, class: 'cl-hint' }, item.hint)
			]);
		});
		widget.classList.add('cl-choices');
		widget.replaceChildren(...labels);
		return E('fieldset', { class: 'cl-question' }, [E('legend', {}, title), widget]);
	};
}

function disclosure(label, options, open = false) {
	const section = E('details', { class: 'cl-advanced' }, [E('summary', {}, label), ...options]);
	section.open = open;
	section.addEventListener('validation-failure', ev => {
		if (!ev.target.closest('.cbi-value.hidden')) section.open = true;
	});
	return section;
}

function fields(title, options) {
	return E('div', { class: 'cl-fields' }, [E('h3', {}, title), ...options]);
}

function serviceInfo(title, note) {
	const heading = E('strong');
	heading.textContent = title;
	return E('div', {class:'cl-service-info'}, [
		icon('service'), E('div', {}, [heading, E('p', {}, note)])
	]);
}

// A saved selection says who supplies an address or chat. It says nothing
// about whether the service is reachable or a broadcast has started.
function services(data) {
	const get = key => data?.get('consolelive', 'main', key);
	const targets = data?.sections?.('consolelive', 'target') || [];
	const active = targets.filter(t => t.enabled === '1');
	const valid = value => /^[a-zA-Z0-9._~-]{32,256}$/.test(value || '');
	const video = get('mode') === 'studio' ? active.filter(t =>
		t.kind === 'external' && /^(?:https:\/\/[^\s/?#@]+|http:\/\/127\.0\.0\.1(?::\d{1,5})?)(?:\/[^\s?#]*)?$/.test(t.broker || '') && valid(t.broker_key)) : [];
	const chat = get('ext_chat') === '1' && valid(get('ext_chat_key'));
	return { video, chat, chatLabel:get('ext_chat_ref') && get('ext_chat_label'),
		other: active.length > video.length, official: get('bili_chat') === '1',
		apps: targets.some(t => t.kind === 'bili' || t.kind === 'douyin') || !!get('dy_client') || !!get('dy_redirect') || !!get('dy_secret') };
}

// Compare the live inputs, including LuCI's custom network selector. A change
// to the sender invalidates the previous PS5 display choice as well as consent.
function bindConsent(section, id, nodes) {
	const map = section.map;
	const root = () => map.root;
	const trigger = (name) => {
		const flag = root()?.querySelector('[data-name="' + name + '"] input[type="checkbox"]');
		if (!flag?.checked) return false;
		flag.checked = false;
		flag.dispatchEvent(new Event('change', { bubbles: true }));
		return true;
	};
	const warning = E('p', { class:'cl-local-note', role:'status', hidden:'hidden' });
	nodes.appendChild(warning);
	const change = input => {
		const reset = input && trigger('ps5_chat');
		if (trigger('approved') || reset) {
			warning.textContent = reset
				? _('The sender changed. Confirm permission again and choose whether to show chat on this PS5.')
				: _('The source or destination changed. Confirm permission again.');
			warning.hidden = false;
		}
	};
	for (const name of ['publisher', 'interface', 'ps5_redirect', 'mode', '_direct', 'http_scope', 'pc', 'preview', 'url', 'key']) {
		const row = nodes.querySelector('[data-name="' + name + '"]');
		if (!row) continue;
		const read = () => map.lookupOption(name, id)?.[0]?.formvalue(id);
		let previous;
		const check = () => {
			if (!row.isConnected) return;
			const value = read();
			if (value === previous) return;
			previous = value;
			change(['publisher', 'interface', 'ps5_redirect'].includes(name));
		};
		requestAnimationFrame(() => { if (row.isConnected) previous = read(); });
		for (const event of ['input','change','cbi-dropdown-change','widget-update']) row.addEventListener(event, check);
	}
	nodes.querySelector('[data-name="_targets"]')?.addEventListener('change', ev => {
		if (ev.target.matches('input[type="checkbox"]')) change(false);
	});
	nodes.querySelector('[data-name="approved"]')?.addEventListener('change', ev => {
		if (ev.target.checked) warning.hidden = true;
	});
}

function passwordButtons(root) {
	for (const input of root.querySelectorAll('input.cbi-input-password')) {
		input.autocomplete = 'new-password';
		input.autocapitalize = 'off';
		input.spellcheck = false;
		const button = input.parentNode.querySelector('button');
		if (!button) continue;
		const name = input.closest('.cbi-value')?.querySelector('.cbi-value-title')?.textContent || _('Content');
		const caption = shown => {
			button.textContent = shown ? _('Hide') : _('Show');
			button.title = (shown ? _('Hide %s') : _('Show %s')).format(name);
			button.setAttribute('aria-label', button.title);
		};
		caption(false);
		button.addEventListener('click', () => caption(input.type === 'text'));
	}
}

// LuCI parses sibling fields concurrently. If one fails, an earlier write to
// mode or http_scope would otherwise survive a retry with the original value.
function stageSettings(map) {
	const parse = map.parse;
	const data = map.data;
	map.parse = async function(...args) {
		if (this.data !== data) throw new Error(_('Saving. Try again shortly.'));
		const edits = [];
		const draft = Object.create(data);
		for (const method of ['set', 'unset'])
			draft[method] = (...params) => { edits.push(() => data[method](...params)); };
		// Map.save() binds its follow-up while parse() is still pending.
		draft.save = data.save.bind(data);
		this.data = draft;
		try {
			await parse.apply(this, args);
		} finally {
			this.data = data;
		}
		for (const apply of edits) apply();
	};
}

function layout(section, accounts, select, volume) {
	stageSettings(section.map);
	// A focused input may still dispatch validation on blur. Let it do so
	// before LuCI drops the old widget registry on Save or Reset.
	const redraw = section.map.renderContents;
	section.map.renderContents = function(...args) {
		if (this.root?.contains(document.activeElement)) document.activeElement.blur();
		return redraw.apply(this, args);
	};
	// LuCI counts every invalid input in a tab, even after a dependency hides
	// it. Clear only the hidden marker. LuCI revalidates when it shows again.
	const check = section.checkDepends.bind(section);
	section.checkDepends = function(...args) {
		const changed = check(...args);
		if (changed) {
			for (const input of this.map.root.querySelectorAll('.cbi-value.hidden .cbi-input-invalid'))
				input.classList.remove('cbi-input-invalid');
			for (const input of this.map.root.querySelectorAll('.cbi-value.hidden input.cbi-input-password[type="text"]'))
				input.parentNode.querySelector('button')?.click();
		}
		return changed;
	};
	// Group the rendered options, leaving the form map in charge of UCI,
	// dependency checks and validation on every re-render (including Reset).
	const render = section.renderOptions.bind(section);
	section.renderOptions = async function(tab, id) {
		const nodes = await render(tab, id);
		passwordButtons(nodes);
		const options = new Map(Array.from(nodes.children, el => [el.dataset.name, el]));
		const take = (...keys) => keys.map(key => options.get(key));
		const saved = services(section.map.data);
		for (const row of options.values()) {
			const label = row.querySelector(':scope > .cbi-value-title');
			if (!label) continue;
			const checkbox = row.querySelector('.cbi-checkbox input[type="checkbox"]');
			const dropdown = row.querySelector('.cbi-dropdown[tabindex]');
			if (checkbox) {
				row.classList.add(row.dataset.name === 'approved' ? 'cl-consent' : 'cl-flag');
				// LuCI's generated checkbox ID differs from its widget ID.
				if (checkbox.nextElementSibling?.matches('label:empty')) checkbox.nextElementSibling.remove();
				label.replaceWith(E('label', { class: 'cbi-value-title', for: checkbox.id }, label.textContent));
			}
			if (dropdown) {
				label.id = row.id + '-title';
				dropdown.setAttribute('role', 'group');
				dropdown.setAttribute('aria-labelledby', label.id);
				const custom = dropdown.querySelector('input[type="text"]');
				if (custom) custom.setAttribute('aria-label', _('Enter %s manually').format(label.textContent));
			}
			const description = row.querySelector('.cbi-value-description');
			const control = checkbox || dropdown || row.querySelector('select, input:not([type="hidden"])');
			if (description && control) {
				description.id = row.id + '-help';
				control.setAttribute('aria-describedby', description.id);
			}
		}
		if (tab === 'media') {
			const mode = options.get('mode');
			const direct = options.get('_direct');
			const toggle = direct.querySelector('input[type="checkbox"]');
			const source = options.get('ps5_redirect');
			const preview = options.get('preview');
			const singleService = saved.video.length && !saved.other;
			const audio = volume && !section.map.readonly ? E('div', {}, [volume]) : null;
			const targetSettings = disclosure(_('Manage broadcast destinations'), take('_targets', 'grace'));
			targetSettings.classList.add('cl-target-settings');
			const iface = section.map.data?.get('consolelive', id, 'interface');
			const network = disclosure(_('Network settings'), take('interface'), !!iface && iface !== 'lan');
			const previewTitle = E('h3', {}, video.http.heading);
			options.get('_playback').prepend(previewTitle);
			const advanced = disclosure(_('Advanced settings'), take('_direct', 'reuse_link', 'http_limit'), !!toggle?.checked);
			advanced.classList.add('cl-lan-settings');
			const heading = E('span');
			const step = E('span');
			const guidance = E('div', { class: 'cl-next', role: 'status' }, [icon('info'), step]);
			const refresh = () => {
				const value = mode.querySelector('input:checked')?.value;
				const isDirect = value === 'http' && toggle?.checked;
				if (audio) audio.hidden = !!isDirect;
				const item = isDirect ? directPlayback : video[value];
				const localPreview = value === 'studio' && preview.querySelector('input[type="checkbox"]')?.checked;
				previewTitle.hidden = !localPreview;
				advanced.hidden = value !== 'http' && !localPreview;
				heading.textContent = singleService && value === 'studio' ? _('LAN playback') :
					item?.heading || _('Choose how to watch');
				step.textContent = item ? item.next || '' : _('Choose where to send the video.');
				guidance.hidden = !step.textContent || (saved.video.length && value === 'studio');
				targetSettings.hidden = value !== 'studio';
				const ps5 = source.querySelector('select')?.value === '1';
				const label = options.get('publisher').querySelector('.cbi-value-title');
				if (label) label.textContent = ps5 ? _('PS5 LAN IP address') : _('Streaming device LAN IP address');
				const receiver = options.get('pc').querySelector('.cbi-value-title');
				if (receiver) receiver.textContent = isDirect ? _('Receiving computer LAN IP address') : _('Viewing device LAN IP address');
			};
			for (const row of [mode, source, direct, preview]) row.addEventListener('change', refresh);
			refresh();
			const provided = saved.video.length && E('div', {class:'cl-service-output'}, [
				serviceInfo(_('Streaming address supplied by %s').format(saved.video.map(t => t.label || _('External broadcast service')).join(', ')),
					_('No need to enter a streaming URL or configure the same platform again.'))
			]);
			if (provided) {
				nodes.appendChild(provided);
				const sync = () => { provided.hidden = mode.querySelector('input:checked')?.value !== 'studio'; };
				mode.addEventListener('change', sync);
				options.get('_targets').addEventListener('change', () => { provided.hidden = true; });
				sync();
			}
			if (!singleService) targetSettings.open = true;
			const destination = singleService ? disclosure(_('Change video destination'), [mode]) : mode;
			destination.classList.add('cl-change-destination');
			nodes.append(destination, ...(audio ? [audio] : []),
				E('div', { class: 'cl-columns' }, [
					fields(_('Receive video'), [...take('ps5_redirect', 'publisher', '_ps5_hint', '_ingest'), network]),
					fields(heading, [...take('url', 'key', 'preview', '_playback', 'http_scope', 'pc'), advanced])
				]),
				targetSettings, guidance,
				E('div', { class: 'cl-relay-gate' }, take('enabled', 'approved')));
			bindConsent(section, id, nodes);
		}
		else if (tab === 'accounts') {
			const list = accounts.render(take);
			if ((saved.chat || saved.video.length) && !saved.apps && !saved.official) {
				nodes.append(serviceInfo(_('No additional app required'),
					_('Only configure an app here if you want a separate platform connection.')),
					disclosure(_('Set up another connection'), [list]));
			} else nodes.append(list);
		}
		else if (tab === 'chat') {
			const bili = options.get('bili_profile');
			const apps = bili.querySelector('select');
			if (apps && apps.options.length < 2) apps.disabled = true;
			if (!section.map.readonly) {
				const shortcut = E('button', { type: 'button', class: 'btn cl-account-shortcut' }, _('Set up the app and authorize access'));
				shortcut.addEventListener('click', () => select('accounts', 'bili'));
				bili.append(shortcut);
			}
			options.get('ext_chat_key').append(disclosure(_('View connection instructions'), [
				E('p', {}, _('On this router only. Use the same token for Bearer authentication when sending chat messages.')),
				E('code', { dir: 'ltr' }, 'POST http://127.0.0.1:18086/v1/comments')
			]));
			const sources = E('fieldset', { class: 'cl-question cl-chat-sources' }, [
				E('legend', {}, [_('Chat sources'), E('span', { class: 'cl-source-note' }, _('You can enable both'))]),
				E('div', { class: 'cl-columns' }, [
					E('div', { class: 'cl-fields cl-chat-source', role: 'group', 'aria-label': _('Official Bilibili chat') },
						take('bili_chat', 'bili_profile')),
					E('div', { class: 'cl-fields cl-chat-source', role: 'group', 'aria-label': _('External chat') },
						take('ext_chat', 'ext_chat_key'))
				])
			]);
			const consoleOutput = E('div', {class:'cl-fields cl-chat-shared cl-ps5'}, take('ps5_chat', 'ps5_names'));
			const shared = fields(_('Chat filters'), [...take('blocked'),
				E('p', { class: 'cl-local-note' }, _('Filters apply to all active sources. Chat is cleared when the broadcast ends.'))]);
			shared.classList.add('cl-chat-shared');
			if (saved.chat && !saved.official) {
				const summary = serviceInfo(saved.chatLabel ? _('Chat from %s').format(saved.chatLabel) : _('Chat from a local service'),
					_('No app setup is needed for the same chat. You can add another source separately.'));
				const options = disclosure(_('Change or add chat sources'), [sources]);
				options.addEventListener('change', () => {
					summary.hidden = true;
					options.querySelector('summary').textContent = _('Chat sources');
				});
				nodes.append(summary, options, consoleOutput, shared);
			} else nodes.append(sources, consoleOutput, shared);
		}
		return nodes;
	};
}

function formActions(footer) {
	// Keep LuCI's action handlers, confirmation modes and permission checks.
	const actions = footer.querySelector('.cbi-page-actions');
	if (actions) {
		actions.classList.add('cl-actions');
		for (const [selector, label] of Object.entries({
			'.cbi-button-apply li[data-value="0"]': _('Save & Apply'),
			'.cbi-button-apply li[data-value="1"]': _('Apply unchecked'),
			'.cbi-button-save': _('Save'),
			'.cbi-button-reset': _('Reset')
		})) {
			const item = actions.querySelector(selector);
			if (item) item.textContent = label;
		}
		const apply = actions.querySelector('.cbi-button-apply');
		if (apply) {
			apply.setAttribute('role', 'button');
			apply.addEventListener('keydown', ev => {
				if (ev.target !== apply || ev.defaultPrevented || ev.repeat || apply.hasAttribute('open') ||
					apply.hasAttribute('disabled') || !['Enter', ' '].includes(ev.key)) return;
				ev.preventDefault();
				apply.click();
			});
		}
	}
	return footer;
}

return baseclass.extend({ formActions, icon, emblem, wordmark, choices, video, layout, passwordButtons, services, serviceInfo, stageSettings });
