'use strict';
'require baseclass';
'require dom';
'require ui';

const selector = 'a[href], button, input:not([type="hidden"]):not([type="file"]), select, textarea, [tabindex], .btn, .cbi-button, #indicators [data-clickable]';
const arrows = [ 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown' ];
const codes = { 13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 166: 'BrowserBack', 461: 'BrowserBack', 10009: 'BrowserBack' };
let lastTarget, lastRect, modal, modalFresh, opener, contentTarget, rangeTarget, picker;
let pending = false;

function visible(node) {
	if (!node || !node.isConnected || node.closest('[hidden], [inert], [aria-hidden="true"], [disabled], .disabled, [aria-disabled="true"], [data-tab-title]:not([data-tab-active="true"])'))
		return false;
	const rect = node.getBoundingClientRect();
	const style = getComputedStyle(node);
	return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
}

function targets(root) {
	return Array.from(root.querySelectorAll(selector)).filter(node =>
		visible(node) && (!node.hasAttribute('tabindex') || node.tabIndex >= 0) &&
		!node.closest('.cbi-dropdown > ul.preview') &&
		!(node.matches('input[type="checkbox"]') && node.closest('.cbi-dropdown')));
}

function focus(node) {
	if (!visible(node))
		return;
	if (!node.matches('a[href], button, input, select, textarea, [tabindex]'))
		node.tabIndex = node.id === 'maincontent' ? -1 : 0;
	node.focus({ preventScroll: true });
	node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function modalRoot() {
	return document.body.classList.contains('modal-overlay-active')
		? document.querySelector('#modal_overlay .modal') : null;
}

function pickerClose() {
	const select = picker.select;
	picker.overlay.remove();
	picker = null;
	focus(select);
}

function pickerOpen(select) {
	const node = E('div', { 'class': 'tv-select-overlay' });
	const list = E('div', { 'class': 'tv-select', 'role': 'dialog', 'aria-modal': 'true' });
	const label = document.querySelector('label[for="' + CSS.escape(select.id) + '"]');
	if (label)
		list.setAttribute('aria-label', label.textContent);

	Array.from(select.options).forEach((option, index) => {
		if (option.hidden)
			return;
		const button = E('button', {
			'type': 'button',
			'class': option.selected ? 'tv-selected' : '',
			'disabled': option.disabled || option.parentElement.disabled ? '' : null,
			'click': () => {
				if (select.multiple) {
					option.selected = !option.selected;
					button.classList.toggle('tv-selected', option.selected);
				}
				else {
					select.selectedIndex = index;
				}
				select.dispatchEvent(new Event('input', { bubbles: true }));
				select.dispatchEvent(new Event('change', { bubbles: true }));
				if (!select.multiple)
					pickerClose();
			}
		}, option.label);
		list.appendChild(button);
	});
	list.appendChild(E('button', {
		'type': 'button', 'class': 'tv-select-close', 'aria-label': _('Dismiss'), 'click': pickerClose
	}, '×'));
	node.appendChild(list);
	document.body.appendChild(node);
	picker = { select, node: list };
	picker.overlay = node;
	focus(list.querySelector('.tv-selected:not(:disabled)') || targets(list)[0]);
}

function rootFor(node) {
	if (picker)
		return picker.node;
	if (modalRoot())
		return modalRoot();
	return node?.closest('#tv-navigation, #maincontent, .tv-header, .tv-footer') ||
		document.querySelector('#maincontent') || document.body;
}

function onScreen(node) {
	const rect = node.getBoundingClientRect();
	const clip = node.closest('#tv-navigation, #maincontent');
	const area = clip ? clip.getBoundingClientRect() :
		{ top: 0, bottom: innerHeight, left: 0, right: innerWidth };
	return rect.bottom > area.top && rect.top < area.bottom &&
		rect.right > area.left && rect.left < area.right;
}

function nearest(rect, nodes, key) {
	const vertical = key === 'ArrowUp' || key === 'ArrowDown';
	const sign = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
	const centre = box => vertical ? (box.top + box.bottom) / 2 : (box.left + box.right) / 2;
	const cross = box => vertical ? (box.left + box.right) / 2 : (box.top + box.bottom) / 2;
	let next, best = Infinity;

	for (const node of nodes) {
		const box = node.getBoundingClientRect();
		const distance = (centre(box) - centre(rect)) * sign;
		if (distance <= 1)
			continue;
		const aligned = vertical ? box.left < rect.right && box.right > rect.left
			: box.top < rect.bottom && box.bottom > rect.top;
		const score = distance + Math.abs(cross(box) - cross(rect)) * (aligned ? 0.25 : 3);
		if (score < best) {
			next = node;
			best = score;
		}
	}
	return next;
}

function anchor(node, key) {
	const rect = node.getBoundingClientRect();
	if (node.id !== 'maincontent')
		return rect;
	if (key === 'ArrowUp' || key === 'ArrowDown') {
		const y = key === 'ArrowUp' ? rect.bottom : rect.top;
		return { top: y, bottom: y, left: rect.left, right: rect.right };
	}
	return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.left };
}

function move(node, key) {
	const root = rootFor(node);
	const nodes = targets(root);
	const nav = document.querySelector('#tv-navigation');
	const main = document.querySelector('#maincontent');
	if (root.matches('.modal.login') && (key === 'ArrowUp' || key === 'ArrowDown')) {
		const index = nodes.indexOf(node);
		return focus(nodes[(index + (key === 'ArrowDown' ? 1 : nodes.length - 1)) % nodes.length]);
	}

	if (root === nav && key === 'ArrowRight') {
		if (node.matches('button[aria-controls]')) {
			if (node.getAttribute('aria-expanded') === 'false')
				node.click();
			return focus(targets(document.getElementById(node.getAttribute('aria-controls')))[0]);
		}
		return focus(visible(contentTarget) ? contentTarget : targets(main)[0] || main);
	}
	if (root === nav && key === 'ArrowLeft') {
		const list = node.closest('ul[id^="tv-menu-"]');
		const button = list ? list.previousElementSibling : node;
		if (button.matches('button[aria-expanded="true"]'))
			button.click();
		return focus(button);
	}

	const rect = anchor(node, key);
	const others = nodes.filter(target => target !== node);
	let next = node === main && key === 'ArrowLeft' ? null :
		nearest(rect, others.filter(onScreen), key) ||
		(key === 'ArrowUp' || key === 'ArrowDown' ? nearest(rect, others, key) : null);
	if (root === main && (key === 'ArrowUp' || key === 'ArrowDown')) {
		const area = main.getBoundingClientRect();
		const box = next?.getBoundingClientRect();
		const down = key === 'ArrowDown';
		const remaining = down ? main.scrollHeight - main.clientHeight - main.scrollTop : main.scrollTop;
		if (remaining > 1 && (!box || (down ? box.top >= area.bottom : box.bottom <= area.top))) {
			main.scrollBy({ top: main.clientHeight / 2 * (down ? 1 : -1) });
			const own = node.getBoundingClientRect();
			if (node !== main && (own.bottom <= area.top || own.top >= area.bottom))
				focus(main);
			return;
		}
	}
	if (!next && root === main && key === 'ArrowLeft' && nav)
		next = nav.querySelector('[aria-current="page"]') || targets(nav)[0];
	if (!next && !modalRoot() && !picker && key === 'ArrowUp')
		next = targets(document.querySelector('.tv-header'))[0];
	if (!next && root === main && key === 'ArrowDown')
		next = targets(document.querySelector('.tv-footer'))[0];
	if (!next && !modalRoot() && !picker && (root.matches('.tv-header, .tv-footer')))
		next = nearest(rect, targets(document.body).filter(target => !root.contains(target) && onScreen(target)), key);
	if (next)
		return focus(next);
	if (key === 'ArrowUp' || key === 'ArrowDown')
		root.scrollBy({ top: root.clientHeight / 2 * (key === 'ArrowUp' ? -1 : 1) });
}

function consume(ev) {
	ev.preventDefault();
	ev.stopImmediatePropagation();
}

function positionDropdown(dropdown) {
	const widget = dom.findClassInstance(dropdown);
	const list = dropdown.querySelector('ul.dropdown');
	if (!list)
		return;
	const bounds = dropdown.getBoundingClientRect();
	const area = widget.getScrollParent(dropdown).getBoundingClientRect();
	const factor = bounds.width / dropdown.offsetWidth;
	const above = Math.max(0, bounds.top - area.top);
	const below = Math.max(0, Math.min(area.bottom, innerHeight) - bounds.bottom);
	const bottom = above > below;
	const styles = {
		top: bottom ? 'auto' : dropdown.offsetHeight + 'px',
		bottom: bottom ? dropdown.offsetHeight + 'px' : 'auto',
		left: '0px', right: 'auto',
		'max-height': Math.max(1, (bottom ? above : below) / factor) + 'px'
	};
	for (const name in styles)
		if (list.style.getPropertyValue(name) !== styles[name] || list.style.getPropertyPriority(name) !== 'important')
			list.style.setProperty(name, styles[name], 'important');
}

function dropdownKey(ev, node, key, dropdown) {
	const widget = dom.findClassInstance(dropdown);
	if (!dropdown.hasAttribute('open')) {
		if (key === 'Enter') {
			consume(ev);
			if (!ev.repeat) {
				widget.openDropdown(dropdown);
				const item = dropdown.querySelector('ul.dropdown > li[selected]:not([unselectable])') ||
					dropdown.querySelector('ul.dropdown > li:not([unselectable])');
				if (item)
					widget.setFocus(dropdown, item, true);
			}
			return;
		}
		consume(ev);
		return move(dropdown, key);
	}
	if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Escape') {
		consume(ev);
		widget.closeDropdown(dropdown);
		return;
	}
	if (node.matches('input') && key === 'Enter')
		return;
	const items = Array.from(dropdown.querySelectorAll('ul.dropdown > li:not([unselectable])'))
		.filter(visible);
	const item = node.closest('li');
	if (key === 'Enter') {
		consume(ev);
		if (ev.repeat || !item)
			return;
		item.click();
		if (!dropdown.hasAttribute('multiple'))
			widget.closeDropdown(dropdown);
		if (widget instanceof ui.ComboButton)
			dropdown.click();
	}
	else {
		consume(ev);
		const index = items.indexOf(item);
		const next = items[Math.max(0, Math.min(items.length - 1, index + (key === 'ArrowUp' ? -1 : 1)))];
		if (next) {
			const input = next.querySelector('input:not([type="checkbox"]):not([type="hidden"])');
			widget.setFocus(dropdown, input || next, true);
		}
	}
}

function back() {
	const dropdown = document.querySelector('.cbi-dropdown[open]');
	const root = modalRoot();

	if (picker)
		pickerClose();
	else if (dropdown)
		dom.findClassInstance(dropdown).closeDropdown(dropdown);
	else if (root)
		root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	else if (history.state?.tvDepth > 1)
		history.back();
	else
		window.close();
}

function depthMark() {
	const login = document.getElementById('luci_password');
	let depth = history.state?.tvDepth;
	if (!depth) {
		depth = (+sessionStorage.getItem('tv-depth') || 0) + 1;
		history.replaceState(Object.assign({}, history.state, { tvDepth: depth }), '');
	}
	sessionStorage.setItem('tv-depth', login ? depth - 1 : depth);
}

function keydown(ev) {
	if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.isComposing)
		return;
	const key = codes[ev.keyCode] || ev.key;
	if (key === 'BrowserBack') {
		consume(ev);
		if (!ev.repeat)
			back();
		return;
	}
	if (!arrows.includes(key) && key !== 'Enter' && key !== 'Escape')
		return;
	let node = document.activeElement;
	const root = rootFor(node);
	if ((modalRoot() || picker) && !root.contains(node)) {
		focus(targets(root)[0] || root);
		node = document.activeElement;
	}
	const dropdown = node.closest('.cbi-dropdown');
	if (dropdown && key !== 'Escape' || dropdown?.hasAttribute('open'))
		return dropdownKey(ev, node, key, dropdown);
	if (key === 'Escape') {
		if (picker) {
			consume(ev);
			pickerClose();
		}
		return;
	}
	if (node === rangeTarget) {
		if (key === 'Enter') {
			consume(ev);
			if (!ev.repeat) {
				rangeTarget.removeAttribute('data-tv-editing');
				rangeTarget = null;
			}
			return;
		}
		if (key === 'ArrowLeft' || key === 'ArrowRight')
			return;
		rangeTarget.removeAttribute('data-tv-editing');
		rangeTarget = null;
	}
	if (key !== 'Enter') {
		consume(ev);
		return move(node, key);
	}
	if (node.matches('select')) {
		consume(ev);
		if (!ev.repeat)
			pickerOpen(node);
		return;
	}
	if (node.matches('input[type="range"]')) {
		consume(ev);
		if (!ev.repeat) {
			rangeTarget = node;
			node.setAttribute('data-tv-editing', '');
		}
		return;
	}
	if (node.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]), textarea, [contenteditable="true"]'))
		return;
	consume(ev);
	if (!ev.repeat && node.id !== 'maincontent' && node.matches(selector))
		node.click();
}

function refresh() {
	pending = false;
	for (const dropdown of document.querySelectorAll('.cbi-dropdown[open]'))
		if (visible(dropdown))
			positionDropdown(dropdown);
	const currentModal = modalRoot();
	if (currentModal !== modal) {
		if (currentModal) {
			opener = lastTarget;
			modalFresh = true;
		}
		else if (opener)
			focus(opener);
		modal = currentModal;
	}
	const root = rootFor(document.activeElement);
	for (const node of root.querySelectorAll('.btn:not([tabindex]), .cbi-button:not([tabindex])'))
		if (!node.matches('input, button, a[href]'))
			node.tabIndex = 0;
	if (visible(document.activeElement) && document.activeElement !== document.body &&
		(!(currentModal || picker) || root.contains(document.activeElement)))
		return;
	const nodes = targets(root);
	let next = lastTarget?.id ? nodes.find(node => node.id === lastTarget.id) : null;
	if (modalFresh && currentModal)
		next = nodes[0];
	if (!next && lastRect && nodes.length)
		next = nodes.reduce((a, b) => {
			const distance = node => {
				const rect = node.getBoundingClientRect();
				return Math.abs(rect.left - lastRect.left) + Math.abs(rect.top - lastRect.top);
			};
			return distance(a) <= distance(b) ? a : b;
		});
	if (!next)
		next = nodes[0];
	if (!next && root.id === 'maincontent') {
		root.tabIndex = -1;
		next = root;
	}
	if (next)
		focus(next);
}

function schedule() {
	if (!pending) {
		pending = true;
		requestAnimationFrame(refresh);
	}
}

function scale() {
	const root = document.documentElement;
	root.style.setProperty('--tv-scale', String(parseFloat(getComputedStyle(root).fontSize) /
		parseFloat(getComputedStyle(document.body).fontSize)));
}

return baseclass.extend({
	__init__() {
		depthMark();
		scale();
		window.addEventListener('resize', scale);
		document.addEventListener('scroll', schedule, true);
		document.addEventListener('keydown', keydown, true);
		document.addEventListener('focusin', ev => {
			if (!visible(ev.target) || ev.target === document.querySelector('#modal_overlay'))
				return;
			lastTarget = ev.target;
			lastRect = ev.target.getBoundingClientRect();
			if (modal?.contains(ev.target))
				modalFresh = false;
			if (ev.target.closest('#maincontent'))
				contentTarget = ev.target;
		});
		new MutationObserver(schedule).observe(document.body, {
			subtree: true, childList: true, attributes: true,
			attributeFilter: [ 'class', 'style', 'hidden', 'disabled', 'open' ]
		});
		if (L.loaded)
			schedule();
		else
			document.addEventListener('luci-loaded', schedule, { once: true });
	}
});
