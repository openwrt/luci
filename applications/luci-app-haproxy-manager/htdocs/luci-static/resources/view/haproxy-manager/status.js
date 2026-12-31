'use strict';
/* global hmUi */
'require view';
'require dom';
'require ui';
'require haproxy-manager.ui as hmUi';

function parseStatus(output) {
	var status = { listeners: [], traffic: [] };

	String(output || '').split(/\r?\n/).forEach(function(line) {
		var fields = line.split('\t');
		if (fields[0] == 'listener') {
			status.listeners.push({
				protocol: fields[1] || '',
				address: fields[2] || '',
				process: fields.slice(3).join('\t') || ''
			});
		}
		else if (fields[0] == 'traffic')
			status.traffic.push({ name: fields[1], tcp: +fields[2], http: +fields[3], errors: +fields[4] });
		else if (fields[0])
			status[fields[0]] = fields.slice(1).join('\t');
	});

	return status;
}

function parseBackups(output) {
	return String(output || '').split(/\r?\n/).map(function(line) {
		var fields = line.split('\t');
		return fields[0] == 'backup' ? { id: fields[1], latest: fields[2] == '1', files: fields[3] } : null;
	}).filter(Boolean);
}

function parseIncidents(output) {
	return String(output || '').split(/\r?\n/).map(function(line) {
		var fields = line.split('\t');
		return fields[0] == 'incident' ? {
			id: fields[1],
			latest: fields[2] == '1',
			result: fields[3] || '',
			action: fields[4] || '',
			interface: fields[5] || '',
			reason: fields[6] || ''
		} : null;
	}).filter(Boolean);
}

function parseFirewall(output) {
	var result = { conflicts: '0', enabled: '0', policy: '' };
	String(output || '').split(/\r?\n/).forEach(function(line) {
		var fields = line.split('\t');
		if (fields[0] && fields[0] != 'conflict' && fields[0] != 'port')
			result[fields[0]] = fields.slice(1).join('\t');
	});
	return result;
}

function backupDate(id) {
	var match = String(id || '').match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
	return match ? '%s-%s-%s %s:%s:%s'.format(match[1], match[2], match[3], match[4], match[5], match[6]) : id;
}

function statusItem(label, value) {
	return E('div', { 'class': 'hm-wb-metric' }, [
		E('dt', {}, label), E('dd', {}, value)
	]);
}

function statusTable(labels, rows) {
	return E('table', { 'class': 'hm-wb-table' }, [
		E('thead', {}, [ E('tr', {}, labels.map(function(label) { return E('th', { 'scope': 'col' }, label); })) ]),
		E('tbody', {}, rows)
	]);
}

function reportBlocks(text) {
	var sections = [], part = { title: '', lines: [] };
	String(text || _('Not available')).split(/\r?\n/).forEach(function(line) {
		var title = /^== ([^=]+) ==$/.exec(line);
		if (!title) {
			part.lines.push(line);
			return;
		}
		sections.push(part);
		part = { title: title[1], lines: [] };
	});
	sections.push(part);
	return sections.filter(function(s) { return s.title || s.lines.join('').trim(); }).map(function(s) {
		var block = E('pre', { 'class': 'hm-incident-report' }, s.lines.join('\n').trim());
		return s.title ? E('details', { 'class': 'hm-wb-details' }, [ E('summary', {}, s.title), block ]) : block;
	});
}

function trafficPanel(status) {
	if (status.log_available !== '1')
		return E('p', {}, _('System log unavailable'));
	var labels = [ _('TCP connections'), _('HTTP requests'), _('HTTP 5xx') ];
	var totals = [0, 0, 0];
	var rows = status.traffic.sort(function(a, b) {
		return (b.tcp + b.http) - (a.tcp + a.http) || a.name.localeCompare(b.name);
	}).map(function(row) {
		var values = [row.tcp, row.http, row.errors];
		return E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', 'data-title': _('Frontend') }, row.name) ].concat(
			values.map(function(value, i) {
				totals[i] += value;
				return E('td', { 'class': 'td', 'data-title': labels[i] }, value.toLocaleString());
			})));
	});
	return E('div', {}, [
		E('p', {}, [_('Last 500 system log messages'), status.log_start ? ': ' + status.log_start + ' – ' + status.log_end : ''].join('')),
		E('dl', { 'class': 'hm-wb-metrics' }, labels.map(function(label, i) { return statusItem(label, totals[i].toLocaleString()); })),
		rows.length ? statusTable([_('Frontend')].concat(labels), rows) : E('p', {}, _('No recognized traffic records in this sample.'))
	]);
}

return view.extend({
	load: function() {
		return Promise.all([
			hmUi.exec('/usr/libexec/haproxy-manager/status', []).catch(function(err) {
				return { stdout: '', stderr: err.message || String(err), code: 1 };
			}),
			hmUi.exec('/usr/libexec/haproxy-manager/backups', []).catch(function() { return { stdout: '', code: 1 }; }),
			hmUi.exec('/usr/libexec/haproxy-manager/firewall-plan', []).catch(function() { return { stdout: '', code: 1 }; }),
			hmUi.exec('/usr/libexec/haproxy-manager/incidents', []).catch(function() { return { stdout: '', code: 1 }; })
		]);
	},

	showIncident: function(incidentId) {
		return hmUi.exec('/usr/libexec/haproxy-manager/incident', [ incidentId ]).then(function(result) {
			ui.showModal(_('Incident diagnostics'), [
				E('p', _('Diagnostic report for %s.').format(backupDate(incidentId))),
				...reportBlocks(result.stdout),
				E('div', { 'class': 'right' }, E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': ui.hideModal
				}, _('Close')))
			], 'hm-editor-modal');
		}).catch(function(err) {
			hmUi.notifyError(err);
		});
	},

	showRestore: function(backupId) {
		ui.showModal(_('Restore configuration?'), [
			E('p', _('HAProxy, firewall, and LuCI settings will be restored from %s.').format(backupDate(backupId))),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button',
					'type': 'button',
					'click': ui.hideModal
				}, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-negative important',
					'type': 'button',
					'click': ui.createHandlerFn(this, function() {
						return hmUi.exec('/usr/libexec/haproxy-manager/rollback', [ backupId ]).then(function(r) {
							ui.hideModal();
							hmUi.notify(r.stdout || _('Restored'), 'info');
							hmUi.reloadAfterApply(3500);
						}).catch(function(err) {
							ui.hideModal();
							hmUi.notifyError(err);
						});
					})
				}, _('Restore'))
			])
		], 'hm-editor-modal');
	},

	render: function(data) {
		var res = data[0];
		var status = parseStatus(res.stdout);
		var backups = parseBackups(data[1].stdout);
		var firewall = parseFirewall(data[2].stdout);
		var incidents = parseIncidents(data[3].stdout);
		var running = status.service == 'running';
		var autoRecovery = status.auto_recovery === '1';
		var writable = L.hasViewPermission() === true;
		var recoveryResults = {
			'recovered': _('Recovered'),
			'failed': _('Failed'),
			'invalid-config': _('Invalid configuration'),
			'backup-failed': _('Recovery point failed'),
			'detected': _('In progress')
		};
		recoveryResults.reconciled = _('WAN address reconciled');
		recoveryResults['rolled-back'] = _('Failed, configuration restored');
		recoveryResults['rollback-failed'] = _('Failed, restore also failed');
		recoveryResults['address-unavailable'] = _('WAN address unavailable');
		recoveryResults['invalid-generated-config'] = _('Generated configuration is invalid');
		recoveryResults['install-failed'] = _('Configuration installation failed');
		var lastRecovery = res.code ? _('Not available') : status.last_incident ? '%s - %s%s'.format(
			backupDate(status.last_incident),
			recoveryResults[status.last_incident_result] || status.last_incident_result,
			status.last_incident_interface ? ' (%s)'.format(status.last_incident_interface) : ''
		) : _('No incidents recorded');
		var firewallText = firewall.enabled != '1' ? _('Manual') : +firewall.conflicts > 0 ?
			_('%d conflicts').format(+firewall.conflicts) : _('Managed');
		var modes = {
			generated: _('Generated routes'),
			raw: _('Raw configuration'),
			none: _('Not managed')
		};
		var listeners = status.listeners.map(function(listener) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': _('Protocol') }, listener.protocol),
				E('td', { 'class': 'td', 'data-title': _('Address') }, E('code', listener.address)),
				E('td', { 'class': 'td', 'data-title': _('Process') }, listener.process)
			]);
		});
		var backupRows = backups.map(function(backup) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': _('Created') }, [
					E('span', backupDate(backup.id)),
					backup.latest ? E('span', { 'class': 'hm-badge hm-backup-latest' }, _('Latest')) : ''
				]),
				E('td', { 'class': 'td', 'data-title': _('Contents') }, _('%d configuration files').format(+backup.files || 0)),
				E('td', { 'class': 'td cbi-section-actions' }, writable ? E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(this, function() { this.showRestore(backup.id); })
				}, _('Restore')) : '')
			]);
		}.bind(this));
		var incidentRows = incidents.map(function(incident) {
			var result = recoveryResults[incident.result] || incident.result || _('Not available');
			var context = [ incident.action, incident.interface ].filter(Boolean).join(' / ');
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': _('Created') }, [
					E('span', backupDate(incident.id)),
					incident.latest ? E('span', { 'class': 'hm-badge hm-backup-latest' }, _('Latest')) : ''
				]),
				E('td', { 'class': 'td', 'data-title': _('Result') }, result),
				E('td', { 'class': 'td', 'data-title': _('Trigger') }, E('div', { 'class': 'hm-wb-stack' }, [
					E('span', {}, incident.reason || context || '-'),
					incident.reason && context ? E('small', {}, context) : ''
				])),
				E('td', { 'class': 'td cbi-section-actions' }, E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(this, function() { return this.showIncident(incident.id); })
				}, _('View')))
			]);
		}.bind(this));

		hmUi.ensureStyles();

		if (!listeners.length) {
			listeners.push(E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': '3' }, res.code ? _('Not available') : _('No HAProxy or LuCI listeners detected.'))
			]));
		}

		if (!backupRows.length) {
			backupRows.push(E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': '3' }, data[1].code ? _('Not available') : _('No recovery points yet.'))
			]));
		}

		if (!incidentRows.length) {
			incidentRows.push(E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': '4' }, data[3].code ? _('Not available') : _('No incidents recorded'))
			]));
		}

		var service = res.code ? _('Not available') : running ? _('Running') : _('Stopped');
		var statusBadge = E('span', { 'class': 'hm-wb-tag ' + (res.code ? '' : running ? 'hm-wb-tag-ok' : 'hm-wb-tag-draft') }, service);
		var metrics = E('dl', { 'class': 'hm-wb-metrics' }, [
				statusItem(_('WAN address'), status.wan_ip || _('Not set')),
				statusItem(_('HAProxy version'), status.version || _('Not available')),
				statusItem(_('Automatic recovery'), E('span', {
					'class': 'hm-state %s'.format(autoRecovery ? 'hm-state-on' : 'hm-state-off')
				}, res.code ? _('Not available') : autoRecovery ? _('Enabled') : _('Disabled'))),
				statusItem(_('Configuration mode'), modes[status.active_mode] || status.active_mode || modes.none),
				statusItem(_('Last recovery'), lastRecovery),
				statusItem(_('Firewall'), E('span', {
					'class': 'hm-state %s'.format(+firewall.conflicts > 0 ? 'hm-state-danger' : firewall.enabled == '1' ? 'hm-state-on' : 'hm-state-off')
				}, data[2].code ? _('Not available') : firewallText))
		]);
		var panel = E('div', { 'id': 'hm-wb-status-content', 'class': 'hm-wb-block' });
		var backup = E('button', {
						'class': 'btn cbi-button cbi-button-add',
						'type': 'button',
						'click': ui.createHandlerFn(this, function() {
							return hmUi.exec('/usr/libexec/haproxy-manager/backup', []).then(function() {
								window.location.reload();
							}).catch(function(err) { hmUi.notifyError(err); });
						})
		}, _('Create recovery point'));
		var pages = [
			{ label: _('Traffic'), hash: '#traffic', render: function() { return trafficPanel(status); } },
			{ label: _('Active listeners'), hash: '#listeners', render: function() {
				return statusTable([ _('Protocol'), _('Address'), _('Process') ], listeners);
			} },
			{ label: _('Recovery incidents'), hash: '#incidents', render: function() {
				return statusTable([ _('Created'), _('Result'), _('Trigger'), _('Actions') ], incidentRows);
			} },
			{ label: _('Recovery points'), hash: '#recovery', render: function() {
				return statusTable([ _('Created'), _('Contents'), _('Actions') ], backupRows);
			} }
		];
		var tabs = pages.map(function(page, index) {
			return E('button', { 'class': 'btn cbi-button', 'type': 'button', 'aria-controls': panel.id,
				'click': function() {
					window.history.replaceState(null, '', page.hash);
					show(index);
				} }, page.label);
		});
		function show(index) {
			tabs.forEach(function(tab, i) { tab.setAttribute('aria-pressed', String(i === index)); });
			dom.content(panel, [ E('div', { 'class': 'hm-wb-section-heading' }, [ E('h3', {}, pages[index].label),
				pages[index].hash === '#recovery' && writable ? backup : '' ]), pages[index].render() ]);
		}
		show(Math.max(0, pages.findIndex(function(page) { return page.hash === window.location.hash; })));
		var refresh = E('button', { 'class': 'btn cbi-button cbi-button-action', 'type': 'button',
			'click': function() { window.location.reload(); } }, _('Refresh'));
		return hmUi.workspace(_('HAProxy Status'), statusBadge, [ refresh ], [
			res.code && res.stderr ? E('div', { 'class': 'alert-message error' }, res.stderr) : '',
			metrics, E('div', { 'class': 'hm-wb-subnav' }, tabs), panel
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
