'use strict';
/* global config, routing */
'require baseclass';
'require dom';
'require haproxy-manager.config as config';
'require haproxy-manager.routing-model as routing';

var panels = [
	{ key: 'front', types: [ 'frontend', 'listen' ], label: function() { return _('Frontends and listeners'); } },
	{ key: 'pools', types: [ 'backend' ], label: function() { return _('Backend pools'); } },
	{ key: 'other', label: function() { return _('Other sections'); } }
];

function sectionName(section) {
	return routing.displayName(section, { global: _('Global settings'), defaults: _('Defaults'),
		defaultRoute: _('Default route'), reject: _('Reject') });
}

function code(text) {
	return E('pre', { 'class': 'hm-wb-code' }, text);
}

function stack(lines) {
	return E('div', { 'class': 'hm-wb-stack' }, lines);
}

function badge(value) {
	return E('span', { 'class': 'hm-wb-tag' }, value);
}

function protocol(value) {
	return value === 'tls' ? 'HTTPS / SNI' : value === 'http' ? 'HTTP' : 'TCP';
}

function table(headers, rows, empty) {
	return E('table', { 'class': 'hm-wb-table' }, [
		E('thead', {}, [ E('tr', {}, headers.map(function(header) { return E('th', { 'scope': 'col' }, header); })) ]),
		E('tbody', {}, rows.length ? rows.map(function(row) {
			return E('tr', {}, row.map(function(content, i) {
				return E('td', { 'data-label': headers[i] || null }, content);
			}));
		}) : [ E('tr', { 'class': 'hm-wb-empty' }, [ E('td', { 'colspan': String(headers.length) }, empty) ]) ])
	]);
}

function heading(title, information, actions) {
	return E('div', { 'class': 'hm-wb-detail-heading' }, [
		E('div', { 'class': 'hm-wb-detail-title' }, [ E('h3', { 'tabindex': '-1' }, title), information || '' ]),
		E('div', { 'class': 'hm-wb-actions' }, actions || [])
	]);
}

function sectionBlock(title, contents, controls) {
	return E('section', { 'class': 'hm-wb-block' }, [
		E('div', { 'class': 'hm-wb-section-heading' }, [ E('h4', {}, title), ...(controls || []) ]),
		...contents
	]);
}

function details(title, child) {
	return E('details', { 'class': 'hm-wb-details' }, [ E('summary', {}, title), child ]);
}

function routeName(route) {
	return route.domains.length ? route.domains.join(', ') : route.kind === 'default' ? _('Default route') :
		route.kind === 'direct' ? route.frontend : _('Custom rule');
}

function matches(query, strings) {
	return !query || strings.join(' ').toLowerCase().includes(query);
}

function ruleCondition(rule) {
	var condition = rule.condition;
	var kind = /hdr\(host\)/.test(condition.fetch) ? 'Host' : /sni/.test(condition.fetch) ? 'SNI' : condition.fetch;
	var negation = rule.line.tokens[3]?.value.startsWith('!') ? ' !' : '';
	return stack([
		E('div', { 'class': 'hm-wb-inline' }, [ badge(kind), E('code', {}, rule.line.tokens[2].value + negation) ]),
		E('strong', {}, condition.values.join(', '))
	]);
}

var Workspace = baseclass.extend({
	__init__: function(editor, button) {
		this.editor = editor;
		this.button = button;
		this.query = '';
		this.selected = '';
		this.sourceView = false;
		this.expanded = { front: true };
	},

	open: function(id) {
		this.selected = id;
		this.sourceView = false;
		this.update();
		this.content.querySelector('h3')?.focus();
	},

	link: function(label, id) {
		return E('button', { 'class': 'hm-wb-link', 'type': 'button',
			'click': function() { this.open(id); }.bind(this) }, label);
	},

	groups: function(query) {
		return panels.map(function(panel) {
			return {
				key: panel.key,
				label: panel.label(),
				sections: this.model.sections.filter(function(section) {
					var member = panel.types ? panel.types.includes(section.type) : ![ 'frontend', 'listen', 'backend' ].includes(section.type);
					return member && matches(query, [ sectionName(section), section.name, section.type, ...section.lines.map(function(line) { return line.text; }) ]);
				})
			};
		}, this).filter(function(group) { return group.sections.length; });
	},

	overview: function(query) {
		var workspace = this;
		var editor = this.editor;
		var sectionByName = new Map();
		this.model.sections.filter(function(s) { return s.type === 'frontend' || s.type === 'listen'; }).forEach(function(section) {
			sectionByName.set(section.name, sectionByName.has(section.name) ? null : section.id);
		});
		var groups = this.routes.filter(function(group) {
			return group.some(function(route) {
				return matches(query, [ routeName(route), route.frontend, route.backend, route.directive, ...route.binds, ...route.servers ]);
			});
		});
		var rows = groups.map(function(group) {
			var editable = editor.canWrite && !workspace.model.ambiguous && group.some(function(route) { return route.domainSpan || route.server || route.bind; });
			var removable = editor.canWrite && !editor.busy && editor.snapshot.mode === 'raw' &&
				routing.removableService(workspace.model, group);
			return [
				E('strong', {}, routeName(group[0])),
				stack(group.map(function(route) {
					var target = sectionByName.get(route.frontend);
					var socket = route.binds.join(', ');
					return E('div', { 'class': 'hm-wb-inline' }, [ badge(protocol(route.protocol)),
						target ? workspace.link(socket || route.frontend, target) : E('span', {}, socket || route.frontend) ]);
				})),
				stack(group.map(function(route) {
					var rule = workspace.rulesByLine.get(route.line);
					var label = route.rejects ? _('Reject') : route.servers.join(', ') || route.backend || _('Not available');
					return rule?.targetId ? workspace.link(label, rule.targetId) : E('span', {}, label);
				})),
				E('div', { 'class': 'hm-wb-actions' }, [
					workspace.button(editor, editable ? _('Edit') : _('Details'), 'action', function() { this.edit(group); }),
					removable ? E('button', { 'class': 'hm-wb-link', 'type': 'button',
						'click': function() { editor.removeService(group); } }, _('Delete')) : ''
				])
			];
		});
		var allowAdd = editor.canWrite && !editor.busy && editor.snapshot.mode === 'raw' && !this.model.ambiguous;
		return E('div', {}, [
			heading(_('All routes'), badge(String(groups.length)), [
				editor.canWrite && !editor.busy && editor.snapshot.mode === 'raw' ? this.button(editor, _('Import configuration'), '', editor.importFile) : '',
				allowAdd ? this.button(editor, _('Add service'), 'add', editor.add) : ''
			]),
			table([ _('Service'), _('Public endpoint'), _('Destination'), _('Actions') ], rows, _('No services found in this configuration.'))
		]);
	},

	sectionDetail: function(section, query) {
		var editor = this.editor;
		var workspace = this;
		var writable = editor.canWrite && !editor.busy && editor.snapshot.mode === 'raw';
		var showSource = this.button(this, this.sourceView ? _('Overview') : _('Section source'), 'action', function() {
			this.sourceView = !this.sourceView;
			this.update();
			this.content.querySelector('h3')?.focus();
		});
		var title = heading(sectionName(section), E('div', { 'class': 'hm-wb-inline' }, [
			badge(section.type), section.mode ? badge(section.mode.toUpperCase()) : '',
			section.name && section.name !== sectionName(section) ? E('code', {}, section.name) : '',
			E('small', {}, _('Line') + ' ' + section.header.line)
		]), [ writable && section.canLabel ? this.button(editor, _('Display name'), 'action', function() {
			this.editSectionLabel(section, sectionName(section));
		}) : '', showSource ]);
		var lines = section.lines;
		var source = editor.source.slice(section.header.from, lines[lines.length - 1]?.end || section.header.end);
		if (this.sourceView)
			return E('div', {}, [ title, code(source) ]);

		var focused = query && !matches(query, [ sectionName(section) ]) ? section.rules.filter(function(rule) {
			return matches(query, [ rule.search ]);
		}) : [];
		var rules = focused.length ? focused : section.rules;
		var ruleRows = rules.map(function(rule) {
			var target = rule.targetId ? workspace.link(workspace.names.get(rule.targetId) || rule.targetName, rule.targetId) : '';
			var readable = rule.line.keyword === 'use_backend' && rule.condition;
			var buttons = [];
			if (writable && rule.condition)
				buttons.push(workspace.button(editor, _('Edit condition'), 'action', function() { this.editRoutingCondition(section, rule); }));
			if (writable && rule.destinations?.some(function(name) { return name !== rule.targetName; }))
				buttons.push(workspace.button(editor, _('Change backend pool'), 'action', function() { this.editRoutingTarget(section, rule); }));
			return [ E('small', {}, String(rule.line.line)), readable ? ruleCondition(rule) : E('code', {}, rule.line.text.trim()), target,
				E('div', { 'class': 'hm-wb-actions' }, buttons) ];
		});
		var serverRows = section.servers.map(function(server) {
			return [ E('strong', {}, server.name), E('code', {}, server.address),
				E('small', {}, server.line.tokens.slice(3).map(function(token) { return token.value; }).join(' ')),
				writable && server.editable ? workspace.button(editor, _('Edit'), 'action', function() { this.editRoutingServer(section, server); }) : '' ];
		});
		var links = section.references.map(function(ref) { return workspace.link((workspace.names.get(ref.id) || ref.name) + ' · ' + ref.line, ref.id); });
		var sections = [
			section.fields.length ? sectionBlock(_('Settings'), [
				table([_('Directive'), _('Value'), _('Actions')], section.fields.map(function(entry) {
					return [E('code', {}, entry.key), E('span', {}, entry.token.value),
						writable ? workspace.button(editor, _('Edit'), 'action', function() { this.editSimpleField(section, entry); }) : ''];
				}), '')
			]) : '',
			section.binds.length ? sectionBlock(_('Listeners'), [ E('div', { 'class': 'hm-wb-inline' }, section.binds.map(function(line) {
				var span = routing.bindSpan(section, line);
				return E('div', { 'class': 'hm-wb-inline' }, [E('code', {}, line.text.trim()),
					writable && span ? workspace.button(editor, _('Edit'), 'action', function() { this.editBind(span); }) : '']);
			})) ]) : '',
			ruleRows.length ? sectionBlock(_('Rules in configuration order'), [
				table([ _('Line'), _('Conditions (ACLs)'), _('Backend pool'), _('Actions') ], ruleRows, '')
			]) : '',
			section.servers.length || writable && section.addServer ? sectionBlock(_('Servers'), [
				table([ _('Server name'), _('Address'), _('Server options'), _('Actions') ], serverRows, _('No servers configured.'))
			], writable && section.addServer ? [ this.button(editor, _('Add server'), 'add', function() { this.addRoutingServer(section); }) ] : []) : '',
			section.type === 'backend' || section.type === 'listen' ? sectionBlock(_('Load balancing'), [
				E('div', { 'class': 'hm-wb-inline' }, [ E('code', {}, section.balanceLine?.text.trim() || _('Default')),
					writable && section.editBalance ? this.button(editor, _('Edit'), 'action', function() { this.editRoutingBalance(section); }) : '' ])
			]) : '',
			links.length ? sectionBlock(_('Referenced by'), [ E('div', { 'class': 'hm-wb-inline' }, links) ]) : ''
		];
		if (sections.every(function(item) { return !item; }))
			sections.push(code(source));
		else if (section.acls.length)
			sections.push(details(_('Conditions (ACLs)'), code(section.acls.map(function(line) { return line.text.trim(); }).join('\n'))));
		return E('div', {}, [ title, ...sections ]);
	},

	update: function() {
		var query = this.query.trim().toLowerCase();
		var groups = this.groups(query);
		var current = this.model.sections.find(function(section) { return section.id === this.selected; }, this);
		var allLabel = _('All routes');
		var overviewButton = E('button', { 'type': 'button', 'class': 'hm-wb-nav-item', 'aria-current': !current ? 'page' : null,
			'click': function() { this.open(''); }.bind(this) }, allLabel);
		dom.content(this.nav, [ overviewButton, ...groups.map(function(group) {
			var contains = group.sections.some(function(section) { return section.id === this.selected; }, this);
			return E('details', {
				'open': query || this.expanded[group.key] || contains ? '' : null,
				'toggle': function(event) { if (!this.query) this.expanded[group.key] = event.currentTarget.open; }.bind(this)
			}, [
				E('summary', {}, [ E('span', {}, group.label), E('small', {}, String(group.sections.length)) ]),
				...group.sections.map(function(section) {
					return E('button', { 'type': 'button', 'class': 'hm-wb-nav-item', 'aria-current': section.id === this.selected ? 'page' : null,
						'title': section.name || section.type, 'click': function() { this.open(section.id); }.bind(this) }, this.names.get(section.id));
				}, this)
			]);
		}, this) ]);
		var options = groups.slice();
		if (current && !options.some(function(group) { return group.sections.includes(current); }))
			options.unshift({ label: current.type, sections: [ current ] });
		dom.content(this.picker, [ E('option', { 'value': '' }, allLabel), ...options.map(function(group) {
			return E('optgroup', { 'label': group.label }, group.sections.map(function(section) {
				return E('option', { 'value': section.id }, this.names.get(section.id));
			}, this));
		}, this) ]);
		this.picker.value = current?.id || '';
		dom.content(this.content, current ? this.sectionDetail(current, query) : this.overview(query));
	},

	render: function() {
		this.model = routing.inspect(this.editor.source);
		var titles = new Map(), counts = new Map();
		this.model.sections.forEach(function(s) {
			var title = sectionName(s);
			counts.set(s.type + ':' + title, (counts.get(s.type + ':' + title) || 0) + 1);
		});
		this.model.sections.forEach(function(s) {
			var title = sectionName(s);
			titles.set(s.id, counts.get(s.type + ':' + title) > 1 ? title + ' (' + (s.name || s.header.line) + ')' : title);
		});
		this.names = titles;
		this.routes = config.groups(config.parse(this.editor.source));
		this.rulesByLine = new Map(this.model.sections.flatMap(function(section) {
			return section.rules.map(function(rule) { return [ rule.line.line, rule ]; });
		}));
		var search = E('input', { 'id': 'hm-wb-search', 'type': 'search', 'class': 'cbi-input-text', 'value': this.query,
			'placeholder': _('Domain, address or name'), 'aria-label': _('Find a domain, rule or server'),
			'input': function(event) {
				this.query = event.target.value;
				if (this.selected && !this.groups(this.query.trim().toLowerCase()).some(function(group) {
					return group.sections.some(function(section) { return section.id === this.selected; }, this);
				}, this)) {
					this.selected = '';
					this.sourceView = false;
				}
				this.update();
			}.bind(this) });
		this.nav = E('nav', { 'class': 'hm-wb-nav', 'aria-label': _('Configuration section') });
		this.picker = E('select', { 'id': 'hm-wb-picker', 'class': 'cbi-input-select',
			'change': function(event) { this.open(event.target.value); }.bind(this) });
		this.content = E('div', { 'class': 'hm-wb-content' });
		this.update();
		return E('div', { 'class': 'hm-wb-grid' }, [
			E('aside', { 'class': 'hm-wb-sidebar' }, [
				E('div', { 'class': 'hm-find' }, [ search ]),
				this.nav,
				E('div', { 'class': 'hm-wb-picker' }, [ E('label', { 'for': 'hm-wb-picker' }, _('Configuration section')), this.picker ])
			]),
			E('div', { 'class': 'hm-wb-main' }, [
				this.model.ambiguous ? E('p', { 'class': 'alert-message warning' }, _('Visual editing is disabled for conditional configuration.')) : '',
				this.content
			])
		]);
	}
});

return baseclass.extend({
	create: function(editor, button) { return new Workspace(editor, button); }
});
