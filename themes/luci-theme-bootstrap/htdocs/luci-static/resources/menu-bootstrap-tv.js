'use strict';
'require baseclass';
'require ui';
'require focus-bootstrap-tv';

return baseclass.extend({
	__init__() {
		ui.menu.load().then(tree => this.render(tree));
	},

	renderTabs(node, path, level) {
		const children = ui.menu.getChildren(node);
		if (!children.length)
			return;

		const tabs = E('ul', { 'class': 'tabs' });
		let active;

		children.forEach(child => {
			const selected = L.env.dispatchpath[level] === child.name;
			tabs.appendChild(E('li', { 'class': selected ? 'active' : '' }, [
				E('a', { 'href': L.url(path, child.name), 'aria-current': selected ? 'page' : null }, _(child.title))
			]));
			if (selected)
				active = child;
		});

		const container = document.querySelector('#tabmenu');
		container.appendChild(tabs);
		container.hidden = false;
		container.style.display = '';
		if (active)
			this.renderTabs(active, path + '/' + active.name, level + 1);
	},

	renderMenu(node, path) {
		const menu = document.querySelector('#topmenu');
		ui.menu.getChildren(node).forEach(child => {
			const selected = L.env.dispatchpath[1] === child.name;
			const children = ui.menu.getChildren(child);
			const url = path + '/' + child.name;
			const item = E('li', { 'class': selected ? 'active' : '' });

			if (!children.length) {
				item.appendChild(E('a', { 'href': L.url(url) }, _(child.title)));
				menu.appendChild(item);
				return;
			}

			const list = E('ul', { 'id': 'tv-menu-' + child.name });
			list.hidden = !selected;
			const button = E('button', {
				'type': 'button',
				'aria-controls': list.id,
				'aria-expanded': String(selected),
				'click': ev => {
					list.hidden = !list.hidden;
					ev.currentTarget.setAttribute('aria-expanded', String(!list.hidden));
				}
			}, [ _(child.title), E('span', { 'aria-hidden': 'true' }, '›') ]);

			children.forEach(leaf => {
				const current = selected && L.env.dispatchpath[2] === leaf.name;
				list.appendChild(E('li', { 'class': current ? 'active' : '' }, [
					E('a', { 'href': L.url(url, leaf.name), 'aria-current': current ? 'page' : null }, _(leaf.title))
				]));
				if (current)
					this.renderTabs(leaf, url + '/' + leaf.name, 3);
			});

			item.appendChild(button);
			item.appendChild(list);
			menu.appendChild(item);
		});
	},

	render(tree) {
		const modes = ui.menu.getChildren(tree);
		const modeMenu = document.querySelector('#modemenu');

		modes.forEach((mode, index) => {
			const selected = L.env.requestpath.length ? L.env.requestpath[0] === mode.name : index === 0;
			modeMenu.appendChild(E('li', {}, E('a', {
				'href': L.url(mode.name), 'aria-current': selected ? 'page' : null
			}, _(mode.title))));
			if (selected)
				this.renderMenu(mode, mode.name);
		});
		modeMenu.hidden = modes.length < 2;
	}
});
