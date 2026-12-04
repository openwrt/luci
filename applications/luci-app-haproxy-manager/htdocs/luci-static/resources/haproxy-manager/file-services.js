'use strict';
/* global config, hosts, rawFile, hmUi, routing, routingView */
'require baseclass';
'require dom';
'require ui';
'require haproxy-manager.config as config';
'require haproxy-manager.host-hints as hosts';
'require haproxy-manager.raw-file as rawFile';
'require haproxy-manager.ui as hmUi';
'require haproxy-manager.routing-model as routing';
'require haproxy-manager.routing-view as routingView';

function button(context, label, style, handler) {
	return E('button', {
		'type': 'button',
		'class': 'btn cbi-button' + (style ? ' cbi-button-' + style : ''),
		'click': ui.createHandlerFn(context, handler)
	}, label);
}

function field(label, id, widget, wide) {
	return E('div', { 'class': 'hm-modal-field' + (wide ? ' hm-modal-full' : '') }, [
		E('label', { 'for': id }, label),
		widget
	]);
}

function modalGroup(title, fields, details) {
	return E('section', { 'class': 'hm-modal-group', 'role': 'group', 'aria-label': title }, [
		E('h5', {}, title),
		fields.length ? E('div', { 'class': 'hm-modal-grid' }, fields) : '',
		details || ''
	]);
}

function modalActions(buttons) {
	return E('div', { 'class': 'right hm-modal-actions' }, buttons);
}

function protocol(route) {
	if (route.protocol === 'tls')
		return _('HTTPS / SNI');
	if (route.protocol === 'http')
		return _('HTTP');
	return _('TCP');
}

function tcpError(key) {
	var errors = { name: _('Enter a unique service name.'), bind: _('Enter a local IP address and a port from 1 to 65535.'),
		destination: _('Enter a valid destination host and port.'), occupied: _('This port is already in use in the configuration.'),
		opaque: _('An existing bind cannot be checked for conflicts.'), conditional: _('Visual editing is disabled for conditional configuration.') };
	return errors[key];
}

function routeLabel(route) {
	if (route.domains.length)
		return route.domains.join(', ');
	if (route.kind === 'default')
		return _('Default route');
	if (route.kind === 'direct')
		return route.frontend;
	return _('Custom rule');
}

function targetLabel(route) {
	if (route.rejects)
		return _('Reject');
	return route.servers.join(', ') || route.backend || _('Not available');
}

function diagnosticLine(message, count) {
	var match = /\/tmp\/haproxy-manager-raw\.[A-Za-z0-9]+\/config:(\d+)\b/.exec(String(message));
	return match && +match[1] > 0 && +match[1] <= count ? +match[1] : null;
}

function readConfigBytes(bytes) {
	if (!bytes.byteLength || bytes.byteLength >= 262144)
		throw new Error(_('Choose a non-empty configuration file smaller than 256 KiB.'));
	var source;
	try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (error) {}
	if (!source || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source))
		throw new Error(_('Choose a UTF-8 text configuration file.'));
	var model = routing.inspect(source);
	if (!model.sections.length)
		throw new Error(_('No HAProxy sections found.'));
	return { source: source, model: model };
}

function changedLines(before, after) {
	var oldLines = before.split(/\r?\n/);
	var newLines = after.split(/\r?\n/);
	var first = 0, oldEnd = oldLines.length, newEnd = newLines.length;
	while (first < oldEnd && first < newEnd && oldLines[first] === newLines[first])
		first++;
	while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	var a = oldLines.slice(first, oldEnd), b = newLines.slice(first, newEnd);
	var width = b.length + 1, cells = (a.length + 1) * width;
	var result = [], i = 0, j = 0;
	function record(sign, text, line) { result.push({ sign: sign, text: text, line: line + first + 1 }); }
	if (cells > 1000000) {
		a.forEach(function(line, offset) { record('-', line, offset); });
		b.forEach(function(line, offset) { record('+', line, offset); });
		return result;
	}
	// Bounded LCS keeps isolated edits small without allocating for a whole large document.
	var lcs = new Uint32Array(cells);
	for (i = a.length - 1; i >= 0; i--) {
		for (j = b.length - 1; j >= 0; j--) {
			var slot = i * width + j;
			lcs[slot] = a[i] === b[j] ? 1 + lcs[slot + width + 1] : Math.max(lcs[slot + width], lcs[slot + 1]);
		}
	}
	i = 0;
	j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			i++;
			j++;
		}
		else if (i < a.length && (j === b.length || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]))
			record('-', a[i], i++);
		else
			record('+', b[j], j++);
	}
	return result;
}

var Editor = baseclass.extend({
	__init__: function(snapshot, hints, startWithText) {
		this.snapshot = snapshot;
		this.source = snapshot.source;
		this.hints = hints;
		this.showText = startWithText;
		this.busy = false;
		this.canWrite = L.hasViewPermission() === true;
	},

	edit: function(group) {
		if (this.busy)
			return;
		var changes = [];
		var routes = config.parse(this.source);
		var writable = this.canWrite && !this.routing.model.ambiguous;
		var message = E('div', { 'class': 'hm-modal-error alert-message danger', 'role': 'alert', 'hidden': '' });
		var paired = group.length > 1 && writable && group.every(function(route) { return route.domainSpan; });

		function domainField(entries, id) {
			var input = E('input', {
				'id': id, 'type': 'text', 'class': 'cbi-input-text',
				'value': entries[0].domains.join(' ')
			});
			entries.forEach(function(route) {
				changes.push(function() {
					var update = config.domainPatch(route.domainSpan, input.value);
					if (!update)
						throw new Error(_('Enter one or more domain names separated by spaces.'));
					var existing = routes.filter(function(entry) {
						return entry.line !== route.line && entry.frontend === route.frontend;
					}).flatMap(function(entry) { return entry.domains; });
					if (!update.unchanged && update.value.toLowerCase().split(' ').some(function(value) {
						return existing.some(function(other) { return value === other.toLowerCase(); });
					}))
						throw new Error(_('This domain already has a route on the selected frontend.'));
					return update;
				});
			});
			return field(_('Domains'), id, input, true);
		}

		var sharedDomain = paired ? domainField(group, 'hm-route-domains') : '';
		var elements = group.map(function(route, index) {
			var fields = [];
			var domainId = 'hm-route-domain-' + index;
			var hostId = 'hm-route-host-' + index;
			var portId = 'hm-route-port-' + index;

			if (writable && route.domainSpan && !paired)
				fields.push(domainField([ route ], domainId));

			if (writable && route.bind) {
				var listenHost = E('input', { 'id': 'hm-edit-bind-host-' + index, 'class': 'cbi-input-text', 'type': 'text', 'value': route.bind.host });
				var listenPort = E('input', { 'id': 'hm-edit-bind-port-' + index, 'class': 'cbi-input-text', 'type': 'number', 'min': '1', 'max': '65535', 'value': route.bind.port });
				fields.push(field(_('Local IP address'), listenHost.id, listenHost), field(_('Port'), listenPort.id, listenPort));
				changes.push(function() {
					var update = config.bindPatch(this.source, route.bind, listenHost.value, listenPort.value);
					if (update.error)
						throw new Error(tcpError(update.error));
					return update;
				}.bind(this));
			}

			if (writable && route.server) {
				var host = hosts.widget(route.server.host, this.hints, hostId);
				var port = E('input', {
					'id': portId, 'type': 'number', 'min': '1', 'max': '65535',
					'class': 'cbi-input-text', 'value': route.server.port
				});
				fields.push(field(_('Destination host'), hostId, host.render()),
					field(_('Destination port'), portId, port));
				changes.push(function() {
					var value = config.formatEndpoint({ host: host.getValue(), port: port.value });
					if (!value)
						throw new Error(_('Enter a valid destination host and port.'));
					return {
						from: route.server.from, to: route.server.to, value: value,
						unchanged: value === this.source.slice(route.server.from, route.server.to)
					};
				}.bind(this));
			}

			var details = E('div', { 'class': 'hm-modal-details' }, [
				E('div', {}, targetLabel(route)),
				E('pre', { 'class': 'hm-notification' }, route.directive)
			]);
			if (fields.length)
				details = E('details', { 'class': 'hm-modal-details' }, [ E('summary', {}, _('Details')), details ]);
			return modalGroup(protocol(route) + ' · ' + route.frontend, fields, details);
		}, this);

		ui.showModal(routeLabel(group[0]), [
			sharedDomain,
			...elements,
			message,
			modalActions([
				button(this, changes.length ? _('Cancel') : _('Close'), '', ui.hideModal),
				changes.length ? button(this, _('Save to draft'), 'apply', function() {
					try {
						this.source = config.patch(this.source, changes.map(function(change) { return change(); }));
						ui.hideModal();
						this.refresh();
					}
					catch (error) {
						dom.content(message, error.message);
						message.hidden = false;
					}
				}) : ''
			])
		], 'hm-editor-modal');
	},

	routingDialog: function(title, fields, update, invalid) {
		if (this.busy || !this.canWrite || this.snapshot.mode !== 'raw')
			return;
		var original = this.source;
		var message = E('div', { 'class': 'hm-modal-error alert-message danger', 'role': 'alert', 'hidden': '' });
		ui.showModal(title, [
			...fields,
			message,
			modalActions([
				button(this, _('Cancel'), '', ui.hideModal),
				button(this, _('Save to draft'), 'apply', function() {
					var candidate;
					try { candidate = this.source === original ? update(original) : null; }
					catch (error) { dom.content(message, error.message); message.hidden = false; return; }
					if (candidate == null) {
						dom.content(message, invalid);
						message.hidden = false;
						return;
					}
					this.source = candidate;
					ui.hideModal();
					this.refresh();
				})
			])
		], 'hm-editor-modal');
	},

	editRoutingServer: function(section, server) {
		var host = hosts.widget(server.endpoint.host, this.hints, 'hm-routing-server-host');
		var port = E('input', { 'id': 'hm-routing-server-port', 'type': 'number', 'min': '1', 'max': '65535',
			'class': 'cbi-input-text', 'value': server.endpoint.port });
		var fields = [ E('div', { 'class': 'hm-modal-grid' }, [
			field(_('Destination host'), 'hm-routing-server-host', host.render()),
			field(_('Destination port'), 'hm-routing-server-port', port)
		]) ];
		var weight, check;
		if (server.options) {
			weight = E('input', { 'id': 'hm-routing-server-weight', 'type': 'number', 'min': '0', 'max': '256',
				'class': 'cbi-input-text', 'value': server.options.get('weight')?.value || '' });
			check = E('input', { 'id': 'hm-routing-server-check', 'type': 'checkbox',
				'checked': server.options.has('check') ? '' : null });
			fields.push(modalGroup(_('Server options'), [
				field(_('Health check (server option)'), 'hm-routing-server-check', check),
				field(_('Weight'), 'hm-routing-server-weight', weight)
			]));
		}
		this.routingDialog(server.name, fields, function(source) {
			return routing.editServer(source, section.id, server.line.line, {
				host: host.getValue(), port: port.value, weight: weight?.value || null, check: check?.checked
			});
		}, _('Enter a valid destination host, port and weight.'));
	},

	editSimpleField: function(section, entry) {
		var input = E('input', { 'id': 'hm-section-value', 'type': 'text', 'class': 'cbi-input-text', 'value': entry.token.value });
		this.routingDialog(entry.key, [field(entry.key, input.id, input)],
			function(source) { return routing.editField(source, section.id, entry.line, input.value.trim()); },
			_('The selected change cannot be applied to this section.'));
	},

	editBind: function(span) {
		var host = E('input', { 'id': 'hm-listen-ip', 'type': 'text', 'class': 'cbi-input-text', 'value': span.host });
		var port = E('input', { 'id': 'hm-listen-port', 'type': 'number', 'min': '1', 'max': '65535', 'class': 'cbi-input-text', 'value': span.port });
		this.routingDialog(_('Listen on'), [E('div', { 'class': 'hm-modal-grid' }, [
			field(_('Local IP address'), host.id, host), field(_('Port'), port.id, port)
		])], function(source) {
			var change = config.bindPatch(source, span, host.value, port.value);
			if (change.error) throw new Error(tcpError(change.error));
			return config.patch(source, [change]);
		}, _('The selected change cannot be applied to this section.'));
	},

	editSectionLabel: function(section, title) {
		var input = E('input', { 'id': 'hm-section-label', 'type': 'text', 'class': 'cbi-input-text',
			'maxlength': '160', 'value': section.label || '', 'placeholder': title });
		this.routingDialog(section.name || section.type, [ field(_('Display name'), input.id, input) ],
			function(source) { return routing.editLabel(source, section.id, input.value); },
			_('Enter a single-line name of up to 160 characters.'));
	},

	editRoutingBalance: function(section) {
		var select = E('select', { 'id': 'hm-routing-balance', 'class': 'cbi-input-select' },
			routing.balanceMethods.map(function(method) { return E('option', { 'value': method }, method); }));
		if (section.balance)
			select.value = section.balance;
		this.routingDialog(_('Load balancing'), [ field(_('Algorithm'), 'hm-routing-balance', select) ], function(source) {
			return routing.editBalance(source, section.id, select.value);
		}, _('The selected change cannot be applied to this section.'));
	},

	editRoutingTarget: function(section, rule) {
		var select = E('select', { 'id': 'hm-routing-target', 'class': 'cbi-input-select' },
			rule.destinations.map(function(target) {
				var pool = this.routing.model.sections.find(function(s) { return s.type === 'backend' && s.name === target; });
				return E('option', { 'value': target }, this.routing.names.get(pool?.id) || target);
			}, this));
		select.value = rule.targetName;
		this.routingDialog(_('Change backend pool'), [ field(_('Backend pool'), 'hm-routing-target', select) ], function(source) {
			return routing.editTarget(source, section.id, rule.line.line, select.value);
		}, _('The selected change cannot be applied to this section.'));
	},

	editRoutingCondition: function(section, rule) {
		var input = E('input', { 'id': 'hm-routing-condition', 'type': 'text', 'class': 'cbi-input-text',
			'value': rule.condition.values.join(' ') });
		this.routingDialog(_('Edit condition'), [ field(_('Match values'), 'hm-routing-condition', input) ], function(source) {
			return routing.editCondition(source, section.id, rule.line.line, input.value);
		}, _('Enter valid match values separated by spaces.'));
	},

	addRoutingServer: function(section) {
		var name = E('input', { 'id': 'hm-routing-new-name', 'type': 'text', 'class': 'cbi-input-text' });
		var host = hosts.widget('', this.hints, 'hm-routing-new-host');
		var port = E('input', { 'id': 'hm-routing-new-port', 'type': 'number', 'class': 'cbi-input-text', 'min': '1', 'max': '65535' });
		var check = E('input', { 'id': 'hm-routing-new-check', 'type': 'checkbox', 'checked': '' });
		this.routingDialog(_('Add server'), [
			field(_('Server name'), 'hm-routing-new-name', name),
			E('div', { 'class': 'hm-modal-grid' }, [
				field(_('Destination host'), 'hm-routing-new-host', host.render()),
				field(_('Destination port'), 'hm-routing-new-port', port)
			]),
			field(_('Health check (server option)'), 'hm-routing-new-check', check)
		], function(source) {
			return routing.addServer(source, section.id, { name: name.value, host: host.getValue(), port: port.value, check: check.checked });
		}, _('Enter a unique server name and a valid destination.'));
	},

	add: function() {
		if (!this.canWrite || this.busy || this.snapshot.mode !== 'raw')
			return;
		var targets = config.serviceTargets(this.source);
		var domainInput = E('input', {
			'id': 'hm-add-domain', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': 'example.org'
		});
		var host = hosts.widget('', this.hints, 'hm-add-host');
		var message = E('div', { 'class': 'hm-modal-error alert-message danger', 'role': 'alert', 'hidden': '' });
		var options = [ 'http', 'tls' ].flatMap(function(kind) {
			var choices = targets.filter(function(target) { return target.protocol === kind; });
			if (!choices.length)
				return [];
			var id = 'hm-add-' + kind;
			var select = E('select', { 'id': id, 'class': 'cbi-input-select' }, [
				E('option', { 'value': '' }, _('Disabled')),
				...choices.map(function(choice) {
					return E('option', { 'value': choice.id }, choice.id + ' (' + choice.binds.join(', ') + ')');
				})
			]);
			if (choices.length === 1)
				select.value = choices[0].id;
			var port = E('input', {
				'id': id + '-port', 'type': 'number', 'min': '1', 'max': '65535',
				'class': 'cbi-input-text', 'value': kind === 'http' ? '80' : '443'
			});
			port.disabled = !select.value;
			select.addEventListener('change', function() { port.disabled = !select.value; });
			return [{
				select: select, port: port,
				element: modalGroup(protocol({ protocol: kind }), [
					field(_('Frontend'), id, select),
					field(_('Destination port'), id + '-port', port)
				])
			}];
		});

		var web = E('div', {}, [
			E('div', { 'class': 'hm-modal-identity' }, [
				field(_('Domain'), 'hm-add-domain', domainInput),
				field(_('Destination host'), 'hm-add-host', host.render())
			]),
			...options.map(function(option) { return option.element; })
		]);
		function input(id, type, placeholder) {
			return E('input', { 'id': 'hm-tcp-' + id, 'type': type, 'class': 'cbi-input-text',
				'placeholder': placeholder, 'min': type === 'number' ? '1' : null,
				'max': type === 'number' ? '65535' : null });
		}
		var name = input('name', 'text', 'mqtt');
		var bind = input('bind', 'text', '192.168.1.1');
		var port = input('port', 'number', '1883');
		var target = hosts.widget('', this.hints, 'hm-tcp-host');
		var endPort = input('destination', 'number', '1883');
		var check = E('input', { 'type': 'checkbox', 'id': 'hm-tcp-check' });
		var tcp = E('div', { 'class': 'hm-tcp-fields' }, [
			field(_('Service name'), name.id, name),
			modalGroup(_('Listen on'), [ field(_('Local IP address'), bind.id, bind), field(_('Port'), port.id, port) ]),
			modalGroup(_('Destination'), [ field(_('Destination host'), 'hm-tcp-host', target.render()),
				field(_('Port'), endPort.id, endPort) ]),
			E('label', { 'class': 'hm-check-row' }, [ check, _('Health check (server option)') ])
		]);
		var kind = targets.length ? 'web' : 'tcp';
		var mode = E('div', { 'class': 'hm-service-kind', 'role': 'radiogroup', 'aria-label': _('Service type') },
			[ ['web', _('Web domain')], ['tcp', _('TCP port')] ].map(function(pair) {
				var disabled = pair[0] === 'web' && !targets.length;
				return E('label', { 'title': disabled ? _('No compatible web frontend.') : null }, [
					E('input', { 'name': 'hm-service-kind', 'type': 'radio', 'value': pair[0],
						'checked': kind === pair[0] ? '' : null, 'disabled': disabled ? '' : null,
						'change': function() { kind = pair[0]; display(); } }), pair[1]
				]);
			}));
		function display() {
			web.hidden = kind !== 'web';
			tcp.hidden = kind !== 'tcp';
			message.hidden = true;
		}
		display();
		ui.showModal(_('Add service'), [
			mode, web, tcp,
			message,
			modalActions([
				button(this, _('Cancel'), '', ui.hideModal),
				button(this, _('Save to draft'), 'apply', function() {
					if (kind === 'tcp') {
						var candidate = config.tcpService(this.source, { name: name.value, bindHost: bind.value,
							bindPort: port.value, host: target.getValue(), port: endPort.value, check: check.checked });
						if (candidate.error) {
							dom.content(message, tcpError(candidate.error));
							message.hidden = false;
							return;
						}
						this.source = candidate.source;
						ui.hideModal();
						this.routing.query = '';
						this.refresh();
						return;
					}
					var destination = host.getValue();
					var selections = options.filter(function(option) { return option.select.value; }).map(function(option) {
						return { id: option.select.value, host: destination, port: option.port.value };
					});
					var result = config.addService(this.source, domainInput.value, selections);
					if (!result) {
						dom.content(message, _('Enter a new domain and a valid destination, then select at least one frontend.'));
						message.hidden = false;
						return;
					}
					this.source = result;
					ui.hideModal();
					this.refresh();
				})
			])
		], 'hm-editor-modal');
	},

	removeService: function(group) {
		if (!this.canWrite || this.busy || this.snapshot.mode !== 'raw') return;
		var before = this.source, first = group[0], plan;
		var names = first.domains, isWeb = first.kind !== 'direct';
		var workspace = this.routing;
		function poolTag(name, withAddress) {
			var pool = workspace.model.sections.find(function(s) { return s.name === name && ['backend', 'listen'].includes(s.type); });
			var addresses = withAddress && pool ? pool.servers.map(function(s) { return s.address; }).filter(Boolean) : [];
			return E('span', { 'title': name }, addresses.length ? addresses.join(', ') : workspace.names.get(pool?.id) || name);
		}
		function poolList(label, list) {
			return list.length ? E('div', { 'class': 'hm-wb-stack' }, [E('strong', {}, label + ':'),
				...list.map(function(name) { return poolTag(name, false); })]) : '';
		}
		var choices = E('select', { 'id': 'hm-delete-domain', 'class': 'cbi-input-select' }, [
			...(group.every(function(r) { return r.domainSpan; }) ? names.map(function(name) {
				return E('option', { 'value': name }, name);
			}) : []),
			E('option', { 'value': '' }, _('All domains in this service'))
		]);
		var summary = E('div', { 'class': 'hm-modal-details', 'aria-live': 'polite' });
		var clean = E('input', { 'type': 'checkbox', 'checked': '' });
		var cleanLabel = E('label', { 'class': 'hm-check-row' }, [clean, _('Also remove unused server pools')]);
		var confirm = button(this, _('Remove from draft'), 'negative', function() {
			if (!plan || this.busy || !this.canWrite || before !== this.source) return;
			this.lastRemoval = { before: before, after: plan.source, label: names.length > 1 && choices.value ? choices.value : routeLabel(first) };
			this.source = plan.source;
			this.diagnostic = null;
			ui.hideModal();
			this.refresh();
		});
		function update() {
			var one = names.length > 1 ? choices.value : '';
			var available = routing.removalPlan(before, group, one, true);
			cleanLabel.hidden = !available?.pools.length;
			plan = clean.checked || cleanLabel.hidden ? available : routing.removalPlan(before, group, one, false);
			confirm.disabled = !plan;
			if (!plan) { dom.content(summary, _('The selected change cannot be applied to this section.')); return; }
			dom.content(summary, [
				...plan.paths.map(function(path) {
					return E('p', { 'class': 'hm-wb-stack', 'title': path.frontend }, [
						E('strong', {}, protocol(path) + ' · ' + path.binds.join(', ')),
						path.fallback ? E('small', {}, [_('Default route') + ': ', poolTag(path.fallback, true)]) : '']);
				}),
				poolList(_('Remove pools'), plan.pools), poolList(_('Keep pools'), plan.kept),
				isWeb ? E('p', {}, _('Removing a route does not block the domain. Other rules or the default backend may still receive its traffic.')) : ''
			]);
		}
		choices.addEventListener('change', update);
		clean.addEventListener('change', update);
		update();
		if (!plan && names.length <= 1) return;
		ui.showModal(_('Delete service?'), [
			names.length > 1 ? field(_('Domain'), choices.id, choices) : E('strong', {}, routeLabel(first)),
			summary, cleanLabel, modalActions([button(this, _('Cancel'), '', ui.hideModal), confirm])
		], 'hm-editor-modal');
	},

	importFile: function() {
		if (!this.canWrite || this.busy || this.snapshot.mode !== 'raw') return;
		var before = this.source, candidate;
		var input = E('input', { 'id': 'hm-import-file', 'type': 'file', 'accept': '.cfg,.conf,.txt,text/plain' });
		var summary = E('div', { 'class': 'hm-import-summary', 'role': 'status' });
		var adopt = button(this, _('Open in Services'), 'apply', function() {
			if (!candidate || this.busy || this.source !== before) return;
			this.source = candidate.source;
			this.diagnostic = null;
			this.routing.selected = this.routing.query = '';
			this.routing.sourceView = false;
			ui.hideModal();
			if (this.showText) {
				var path = L.url('admin', 'services', 'haproxy-manager', 'routes');
				var link = Array.from(document.querySelectorAll('a[href]')).find(function(a) { return a.pathname === path && !a.hash && !a.search; });
				if (link) link.click();
			}
			this.refresh();
		});
		adopt.disabled = true;
		input.addEventListener('change', async function() {
			candidate = null;
			adopt.disabled = true;
			dom.content(summary, '');
			var file = input.files[0];
			if (!file) return;
			try {
				if (!file.size || file.size >= 262144)
					throw new Error(_('Choose a non-empty configuration file smaller than 256 KiB.'));
				var loaded = readConfigBytes(await file.arrayBuffer());
				if (input.files[0] !== file) return;
				candidate = loaded;
				var counts = new Map();
				loaded.model.sections.forEach(function(s) { counts.set(s.type, (counts.get(s.type) || 0) + 1); });
				dom.content(summary, [ E('strong', {}, file.name), E('p', {}, Array.from(counts, function(pair) {
					return pair[0] + ': ' + pair[1];
				}).join(' · ')), loaded.model.ambiguous ? E('p', {}, _('Visual editing is disabled for conditional configuration.')) : '' ]);
				adopt.disabled = false;
			} catch (error) {
				if (input.files[0] === file) dom.content(summary, error.message);
			}
		});
		ui.showModal(_('Import configuration'), [
			field(_('Configuration file'), input.id, input),
			E('p', {}, before !== this.snapshot.source ? _('Import replaces your current draft, not the active file.') :
				_('Import opens a local draft. Only validate and apply files you trust.')),
			summary, modalActions([ button(this, _('Cancel'), '', ui.hideModal), adopt ])
		], 'hm-editor-modal');
	},

	exportFile: function() {
		var url = URL.createObjectURL(new Blob([this.source], { type: 'text/plain;charset=utf-8' }));
		var link = E('a', { 'href': url, 'download': this.source === this.snapshot.source ? 'haproxy.cfg' : 'haproxy-draft.cfg' });
		link.click();
		window.setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
	},

	submit: function(apply) {
		this.busy = true;
		this.diagnostic = null;
		this.updateActions();
		return rawFile.submit(this.source, apply ? this.snapshot.hash : null).then(function(result) {
			hmUi.notify(result.stdout || (apply ? _('Applied') : _('Config is valid')), 'info');
			if (apply)
				return rawFile.load().then(function(snapshot) {
					this.snapshot = snapshot;
					this.source = snapshot.source;
					this.lastRemoval = null;
				}.bind(this));
		}.bind(this)).catch(function(error) {
			var message = error.message || String(error);
			var line = diagnosticLine(message, this.source.split(/\r\n|\n|\r/).length);
			if (line && this.showText)
				this.diagnostic = { line: line, message: message, source: this.source };
			else
				hmUi.notifyError(error);
		}.bind(this)).finally(function() {
			this.busy = false;
			this.refresh();
		}.bind(this));
	},

	confirm: function() {
		var diff = changedLines(this.snapshot.source, this.source);
		var preview = diff.length ? diff.map(function(row) {
			return E('span', { 'class': row.sign === '+' ? 'hm-wb-diff-added' : 'hm-wb-diff-removed',
				'title': _('Line') + ' ' + row.line }, row.sign + ' ' + row.text);
		}) : _('Whitespace or line endings changed.');
		ui.showModal(_('Review changes'), [
			E('pre', { 'class': 'hm-wb-code hm-config-diff' }, preview),
			E('small', _('The file will be validated and backed up before HAProxy restarts.')),
			modalActions([
				button(this, _('Cancel'), '', ui.hideModal),
				button(this, _('Apply'), 'apply', function() {
					ui.hideModal();
					return this.submit(true);
				})
			])
		], 'hm-editor-modal', 'hm-editor-review');
	},

	updateActions: function() {
		var changed = this.source !== this.snapshot.source;
		this.resetButton.disabled = this.busy || !changed;
		this.resetButton.hidden = !changed;
		this.applyButton.disabled = this.busy || !changed;
		this.checkButton.disabled = this.busy || !this.source;
		this.badge.textContent = changed ? _('Unapplied draft') : _('Active configuration');
		this.badge.classList.toggle('hm-wb-tag-draft', changed);
		this.heading.textContent = this.showText ? _('Raw Config') : _('HAProxy Services');
	},

	refresh: function() {
		this.updateActions();
		if (this.lastRemoval && this.source !== this.lastRemoval.after) this.lastRemoval = null;
		if (!this.showText) {
			var last = this.lastRemoval;
			dom.content(this.panel, [last ? E('div', { 'class': 'hm-wb-removal-notice', 'role': 'status' }, [
				E('span', {}, _('Removed from draft') + ': ' + last.label),
				button(this, _('Undo removal'), '', function() {
					if (this.busy || !this.canWrite || this.source !== last.after) return;
					this.lastRemoval = null;
					this.source = last.before;
					this.refresh();
				})
			]) : '', this.routing.render()]);
			return;
		}
		var source = this.source;
		var newlines = /\r\n/.test(source) && !/(^|[^\r])\n/.test(source) ? '\r\n' : '\n';
		var textarea = E('textarea', {
			'class': 'cbi-input-textarea hm-raw-editor',
			'aria-label': _('Raw HAProxy configuration'),
			'spellcheck': 'false',
			'readonly': this.canWrite ? null : '',
			'disabled': this.busy ? true : null,
			'input': function(event) {
				this.source = event.target.value.replace(/\n/g, newlines);
				if (this.diagnostic) {
					this.diagnostic = null;
					this.diagnosticBox.hidden = true;
				}
				this.updateLineCount();
				this.updateActions();
			}.bind(this)
		}, source);
		this.lineCount = E('span', { 'class': 'hm-wb-tag' });
		this.updateLineCount();
		var error = this.diagnostic && this.diagnostic.source === source ? this.diagnostic : null;
		this.diagnosticBox = E('div', { 'class': 'hm-wb-diagnostic', 'role': 'alert', 'hidden': error ? null : '' }, error ? [
			button(this, _('Line') + ' ' + error.line, 'action', function() {
				var lines = textarea.value.split('\n'), index = error.line - 1;
				var start = index ? lines.slice(0, index).join('\n').length + 1 : 0;
				textarea.focus();
				textarea.setSelectionRange(start, start + lines[index].length);
				// Textarea selection does not scroll into view in every browser.
				var height = parseFloat(window.getComputedStyle(textarea).lineHeight);
				if (height && textarea.wrap === 'off')
					textarea.scrollTop = Math.max(0, index * height - textarea.clientHeight / 3);
			}),
			E('pre', { 'class': 'hm-notification' }, error.message)
		] : []);
		textarea.wrap = 'off';
		dom.content(this.panel, E('div', { 'class': 'hm-wb-raw' }, [
			E('div', { 'class': 'hm-wb-editor-bar' }, [ E('code', {}, '/etc/haproxy.cfg'), this.lineCount,
				E('div', { 'class': 'hm-wb-actions' }, [
					this.canWrite && !this.busy && this.snapshot.mode === 'raw' ? button(this, _('Import configuration'), '', this.importFile) : '',
					button(this, _('Download configuration'), '', this.exportFile)
				]) ]),
			this.diagnosticBox, textarea
		]));
	},

	updateLineCount: function() {
		this.lineCount.textContent = _('Line') + ': ' + this.source.split(/\r\n|\n|\r/).length;
	},

	attachNavigation: function() {
		var paths = [ 'routes', 'raw' ].map(function(page) {
			return L.url('admin', 'services', 'haproxy-manager', page);
		});
		var labels = [ _('Services'), _('Raw Config') ];
		function pageIndex(link) {
			if (!link || link.origin !== window.location.origin || link.hash || link.search ||
			    link.target || link.hasAttribute('download'))
				return -1;
			return paths.indexOf(link.pathname);
		}
		var select = function(index) {
			document.querySelectorAll('.tabs li > a[href], .cbi-tabmenu li > a[href]').forEach(function(link) {
				var page = pageIndex(link);
				if (page < 0)
					return;
				var selected = page === index;
				var active = link.closest('.cbi-tabmenu') ? 'cbi-tab' : 'active';
				link.parentElement.classList.toggle(active, selected);
				if (selected)
					link.setAttribute('aria-current', 'page');
				else
					link.removeAttribute('aria-current');
			});
			document.title = document.title.replace(/^[^|]+(?= \| )/, labels[index]);
			if (this.showText !== !!index) {
				this.showText = !!index;
				this.refresh();
			}
		}.bind(this);

		// Use the LuCI menu for both views without leaving the shared file draft.
		document.addEventListener('click', function(event) {
			if (this.snapshot.mode !== 'raw' || !this.panel.isConnected || event.defaultPrevented || event.button !== 0 ||
			    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
				return;
			var link = event.target.closest('a[href]');
			var index = pageIndex(link);
			if (index < 0)
				return;
			event.preventDefault();
			if (window.location.pathname !== link.pathname)
				window.history.pushState(null, '', link.href);
			select(index);
		}.bind(this));

		window.addEventListener('popstate', function() {
			if (this.snapshot.mode === 'raw' && this.panel.isConnected)
				select(window.location.pathname === paths[1] ? 1 : 0);
		}.bind(this));

		window.addEventListener('beforeunload', function(event) {
			if (this.panel.isConnected && this.source !== this.snapshot.source) {
				event.preventDefault();
				event.returnValue = true;
			}
		}.bind(this));
	},

	render: function() {
		hmUi.ensureStyles();
		this.panel = E('div', { 'class': 'hm-wb-file-panel' });
		this.badge = E('span', { 'class': 'hm-wb-tag', 'aria-live': 'polite' });
		this.heading = E('h2', {});
		this.routing = routingView.create(this, button);
		this.resetButton = button(this, _('Discard draft'), 'reset', function() {
			this.lastRemoval = null;
			this.diagnostic = null;
			this.source = this.snapshot.source;
			this.refresh();
		});
		this.checkButton = button(this, _('Validate'), '', function() { return this.submit(false); });
		this.applyButton = button(this, _('Apply changes') + '\u2026', 'apply', this.confirm);
		var node = hmUi.workspace(this.heading, this.badge,
			this.canWrite ? [ this.resetButton, this.checkButton, this.applyButton ] : [], [ this.panel ]);
		this.attachNavigation();
		this.refresh();
		return node;
	}
});

return baseclass.extend({
	readConfigBytes: readConfigBytes,
	diagnosticLine: diagnosticLine,
	changedLines: changedLines,
	create: function(snapshot, hints, startWithText) {
		return new Editor(snapshot, hints, startWithText);
	}
});
