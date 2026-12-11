/* Wit-Switch — managed L2 UI for DSA bridge ports (VLAN matrix, mirror, QoS, STP, security, LLDP). */

'use strict';
'require dom';
'require poll';
'require rpc';
'require ui';
'require view';


const isReadonlyView = !L.hasViewPermission() || null;

function rpcErrorText(err) {
	if (err == null)
		return _('Unknown error');
	if (typeof err === 'string')
		return err;
	if (err.message)
		return err.message;
	return String(err);
}

function rejectIfRpcBodyError(res) {
	if (res != null && typeof res === 'object' && res.error)
		return Promise.reject(new Error(String(res.error)));
	return res;
}

function guardWrite(fn) {
	return function() {
		if (isReadonlyView)
			return Promise.reject(new Error(_('Permission denied')));
		return Promise.resolve(fn.apply(null, arguments)).then(rejectIfRpcBodyError);
	};
}

const callPortStatus = rpc.declare({
	object: 'wit-switch',
	method: 'port_status'
});

const callPortList = rpc.declare({
	object: 'wit-switch',
	method: 'port_list'
});

const callVlanList = rpc.declare({
	object: 'wit-switch',
	method: 'vlan_list',
	params: ['bridge']
});

const callVlanSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'vlan_set',
	params: ['bridge', 'vid', 'tagged_ports', 'access_ports'],
	reject: true
}));

const callVlanDel = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'vlan_del',
	params: ['bridge', 'vid'],
	reject: true
}));

const callBridgesList = rpc.declare({
	object: 'wit-switch',
	method: 'bridges_list'
});

const callGetConfig = rpc.declare({
	object: 'wit-switch',
	method: 'get_config'
});

const callSetConfig = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'set_config',
	params: ['bridge', 'mgmt_vlan'],
	reject: true
}));

const callMirrorList = rpc.declare({
	object: 'wit-switch',
	method: 'mirror_list'
});

const callMirrorSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'mirror_set',
	params: ['source', 'dest', 'direction'],
	reject: true
}));

const callMirrorDel = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'mirror_del',
	params: ['source'],
	reject: true
}));

const callQosList = rpc.declare({
	object: 'wit-switch',
	method: 'qos_list'
});

const callQosSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'qos_set',
	params: ['port', 'rate_ingress', 'rate_egress', 'burst'],
	reject: true
}));

const callQosDel = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'qos_del',
	params: ['port'],
	reject: true
}));

const callStpStatus = rpc.declare({
	object: 'wit-switch',
	method: 'stp_status'
});

const callStpSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'stp_set',
	params: ['bridge', 'enabled', 'priority', 'forward_delay', 'hello_time', 'max_age'],
	reject: true
}));

const callPortLabelSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'port_label_set',
	params: ['port', 'label'],
	reject: true
}));

const callIsolationList = rpc.declare({
	object: 'wit-switch',
	method: 'isolation_list',
	params: ['bridge']
});

const callIsolationSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'isolation_set',
	params: ['bridge', 'port', 'isolated'],
	reject: true
}));

const callPortAdminSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'port_admin_set',
	params: ['port', 'admin_up'],
	reject: true
}));

const callSecurityCaps = rpc.declare({
	object: 'wit-switch',
	method: 'security_caps'
});

const callDhcpGuardGet = rpc.declare({
	object: 'wit-switch',
	method: 'dhcp_guard_get',
	params: ['bridge']
});

const callDhcpGuardSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'dhcp_guard_set',
	params: ['bridge', 'enabled', 'trusted_ports'],
	reject: true
}));

const callMulticastGet = rpc.declare({
	object: 'wit-switch',
	method: 'multicast_get',
	params: ['bridge']
});

const callMulticastSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'multicast_set',
	params: ['bridge', 'snooping', 'querier'],
	reject: true
}));

const callStormList = rpc.declare({
	object: 'wit-switch',
	method: 'storm_list'
});

const callStormSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'storm_set',
	params: ['port', 'enabled', 'rate_kbps'],
	reject: true
}));

const callLldpStatus = rpc.declare({
	object: 'wit-switch',
	method: 'lldp_status'
});

const callLldpNeighbors = rpc.declare({
	object: 'wit-switch',
	method: 'lldp_neighbors'
});

const callLldpSet = guardWrite(rpc.declare({
	object: 'wit-switch',
	method: 'lldp_set',
	params: ['enabled', 'tx_interval'],
	reject: true
}));

function howToList(steps) {
	return E('ol', { 'class': 'cbi-section-desc', 'style': 'margin:0.5em 0 0 1.5em' },
		steps.map(function(s) { return E('li', {}, [ s ]); }));
}

function renderSectionHelp(sectionId, steps) {
	return E('div', {
		'class': 'ws-section-help',
		'id': 'ws-help-' + sectionId,
		'style': 'margin-bottom:0.5em'
	}, [ howToList(steps) ]);
}

function howToSettings() {
	return [
		_('Optional: set Management VLAN to the VLAN ID you use for router access (lockout warnings only; does not change the IP).'),
		_('Use Save & Apply at the bottom of the page when saving VLAN or management VLAN changes.')
	];
}

function howToPortStatus() {
	return [
		_('Use this table to check link, speed, duplex, and packet counters (refreshes every 5 seconds).'),
		_('To rename ports, use Port Labels. To disable a port, use Port Control.')
	];
}

function howToPortLabels() {
	return [
		_('Enter a display name for each port and click Save labels.'),
		_('Labels appear in Port Status only; they do not rename interfaces or change VLANs.')
	];
}

function howToPortControl() {
	return [
		_('Check Admin up for ports that should be active; uncheck to bring a port administratively down.'),
		_('Click Apply port admin. Avoid disabling wan or your only management port without alternate access.')
	];
}

function howToVlanMatrix() {
	return [
		_('Enter a VLAN ID (1–4094) and click Add VLAN to add a column.'),
		_('For each port and VLAN: Access = untagged (client port); Trunk = tagged (uplink to another switch).'),
		_('Assign at least one port per VLAN, then click Save & Apply at the page bottom.'),
		_('Read the confirmation dialog carefully — wrong VLANs can disconnect LuCI. Keep serial or alternate access ready.')
	];
}

function howToMirroring() {
	return [
		_('Choose source port, destination (monitor) port, and direction, then click Add mirror.'),
		_('Connect your analyzer PC to the destination port. Click × to remove a mirror.')
	];
}

function howToQos() {
	return [
		_('Select a port, set Ingress and/or Egress limit in kbit/s (0 = no limit in that direction).'),
		_('Optionally set Burst (kB), then click Apply limit. Click × to remove a limit.')
	];
}

function howToIsolation(bridge) {
	return [
		_('Check Isolated for ports on %s that must not exchange traffic with other bridge ports.').format(bridge),
		_('Click Apply isolation. Isolated ports can still use hairpin on the same port if the driver allows it.')
	];
}

function howToDhcpGuard() {
	return [
		_('Enable DHCP guard, then mark Trusted only ports where a legitimate DHCP server is connected.'),
		_('All other ports block rogue DHCP replies. Click Apply DHCP guard.')
	];
}

function howToIgmp() {
	return [
		_('Enable IGMP snooping to reduce multicast flooding on the bridge.'),
		_('Enable IGMP querier only if no other querier exists on the LAN. Click Apply IGMP settings.')
	];
}

function howToStorm() {
	return [
		_('Check Limit broadcast for ports that need storm protection.'),
		_('Set Rate (kbit/s) per port (default 512 when enabled). Click Apply storm control.')
	];
}

function howToLldp() {
	return [
		_('Enable LLDP, adjust TX interval if needed, click Apply LLDP.'),
		_('Click Refresh neighbors to update the table after links come up.')
	];
}

function howToStp() {
	return [
		_('Enable STP when the bridge may have loops (multiple paths between switches).'),
		_('Adjust Priority and timers if needed (values are centiseconds: 1500 = 15 s). Click Apply STP.')
	];
}

function vlanHasMembers(matrix, vid) {
	var modes = matrix.cells[vid] || {};
	for (var port in modes) {
		if (modes[port])
			return true;
	}
	return false;
}

function formatBytes(n) {
	n = Number(n) || 0;
	if (n < 1024)
		return n + ' B';
	if (n < 1048576)
		return (n / 1024).toFixed(1) + ' KiB';
	return (n / 1048576).toFixed(1) + ' MiB';
}

function formatSpeed(speed) {
	speed = String(speed);
	if (speed === '-1' || speed === 'unknown')
		return _('Unknown');
	return speed + ' Mbps';
}

function parseVlanMode(mode) {
	if (!mode)
		return '';
	if (mode.charAt(0) === 'u')
		return 'u';
	if (mode === 't')
		return 't';
	return '';
}

function buildMatrix(vlans, switchPorts) {
	var vids = [];
	var cells = {};
	var key, entry, port, mode;

	for (key in (vlans || {})) {
		entry = vlans[key];
		if (!entry || entry.vid == null)
			continue;
		vids.push(String(entry.vid));
		cells[String(entry.vid)] = {};
		for (port in (entry.ports || {})) {
			mode = parseVlanMode(entry.ports[port]);
			if (mode && switchPorts.indexOf(port) !== -1)
				cells[String(entry.vid)][port] = mode;
		}
	}

	vids.sort(function(a, b) { return Number(a) - Number(b); });
	switchPorts.forEach(function(port) {
		vids.forEach(function(vid) {
			if (!cells[vid][port])
				cells[vid][port] = '';
		});
	});

	return { vids: vids, cells: cells };
}

function portOptions(ports, selected) {
	return (ports || []).map(function(port) {
		return E('option', {
			value: port,
			selected: selected === port ? 'selected' : null
		}, [ port ]);
	});
}

function readNumberInput(id, fallback) {
	var el = document.querySelector(id);
	if (!el || el.value === '')
		return fallback;
	var n = Number(el.value);
	return isNaN(n) ? fallback : n;
}

function sortSwitchPorts(ports) {
	var names = Object.keys(ports || {});
	names.sort(function(a, b) {
		if (a === 'wan')
			return -1;
		if (b === 'wan')
			return 1;
		return a.localeCompare(b, undefined, { numeric: true });
	});
	return names;
}

return view.extend({
	load: function() {
		return Promise.all([
			callGetConfig(),
			callPortStatus(),
			callPortList(),
			callBridgesList(),
			callMirrorList(),
			callQosList(),
			callStpStatus()
		]).then(function(data) {
			var bridge = (data[0] && data[0].bridge) || 'br-lan';
			var switchPorts = sortSwitchPorts(data[2].ports || {});

			return Promise.all([
				callVlanList(bridge),
				callIsolationList(bridge),
				callSecurityCaps(),
				callDhcpGuardGet(bridge),
				callMulticastGet(bridge),
				callStormList(),
				callLldpStatus(),
				callLldpNeighbors()
			]).then(function(extra) {
				var vlans = extra[0];
				var matrix = buildMatrix(vlans.vlans || {}, switchPorts);

				return {
					config: data[0] || {},
					ports: data[1].ports || {},
					switchPorts: switchPorts,
					bridges: data[3].bridges || {},
					vlans: vlans.vlans || {},
					matrix: matrix,
					origVids: matrix.vids.slice(),
					mirrors: (data[4] && data[4].mirrors) || {},
					qos: (data[5] && data[5].ports) || {},
					stp: (data[6] && data[6].bridges) || {},
					isolation: (extra[1] && extra[1].ports) || {},
					securityCaps: extra[2] || {},
					dhcpGuard: extra[3] || {},
					multicast: extra[4] || {},
					storm: (extra[5] && extra[5].ports) || {},
					stormBackend: (extra[5] && extra[5].backend) || 'none',
					lldp: extra[6] || {},
					lldpNeighbors: extra[7] || {}
				};
			});
		});
	},

	renderPortLabelsSection: function(data) {
		var self = this;
		var ports = data.switchPorts || [];
		var portList = data.ports || {};
		var rows = ports.map(function(name) {
			var label = (portList[name] && portList[name].label) || '';
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'class': 'cbi-input-text port-label-input',
						'type': 'text',
						'data-port': name,
						'placeholder': _('optional'),
						'value': label,
						'disabled': isReadonlyView
					})
				])
			]);
		});

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '2' }, [_('No switch ports available')])
			]));

		return E('div', { 'id': 'port-labels-wrap' }, [
			renderSectionHelp('port-labels', howToPortLabels()),
			E('table', { 'class': 'table', 'id': 'port-labels-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Label')])
				])
			].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleSavePortLabels),
					'disabled': isReadonlyView
				}, [ _('Save labels') ])
			])
		]);
	},

	handleSavePortLabels: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var inputs = document.querySelectorAll('.port-label-input');
		var chain = Promise.resolve();
		var count = 0;

		inputs.forEach(function(input) {
			var port = input.getAttribute('data-port');
			var label = String(input.value || '').trim();
			if (!port)
				return;
			count++;
			chain = chain.then(function(p, l) {
				return callPortLabelSet(p, l || '');
			}.bind(null, port, label));
		});

		if (!count) {
			ui.addNotification(null, E('p', {}, _('No ports to label.')), 'warning');
			return;
		}

		return chain.then(function() {
			return callPortStatus();
		}).then(function(res) {
			self.data.ports = res.ports || {};
			var table = document.querySelector('#port-status-table');
			if (table) {
				var rows = self.renderPortRows(self.data.ports);
				while (table.rows.length > 1)
					table.deleteRow(1);
				rows.forEach(function(row) { table.appendChild(row); });
			}
			ui.addNotification(null, E('p', {}, _('Port labels saved.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Save labels failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	renderPortControlSection: function(data) {
		var self = this;
		var ports = data.switchPorts || [];
		var portList = data.ports || {};
		var rows = ports.map(function(name) {
			var p = portList[name] || {};
			var modes = p.link_modes || '\u2014';
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'type': 'checkbox',
						'class': 'port-admin-input',
						'data-port': name,
						'checked': p.admin_up !== false ? 'checked' : null,
						'disabled': isReadonlyView
					})
				]),
				E('td', { 'class': 'td' }, [ modes ])
			]);
		});

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '3' }, [_('No switch ports available')])
			]));

		return E('div', { 'id': 'port-control-wrap' }, [
			renderSectionHelp('port-control', howToPortControl()),
			E('table', { 'class': 'table', 'id': 'port-control-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Admin up')]),
					E('th', { 'class': 'th' }, [_('Supported modes')])
				])
			].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handlePortAdminApply),
					'disabled': isReadonlyView
				}, [ _('Apply port admin') ])
			])
		]);
	},

	handlePortAdminApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var inputs = document.querySelectorAll('.port-admin-input');
		var chain = Promise.resolve();
		var count = 0;

		inputs.forEach(function(input) {
			var port = input.getAttribute('data-port');
			if (!port)
				return;

			if (!input.checked && port === 'wan' &&
			    !confirm(_('Bring WAN port admin down? This may disconnect access to the router.')))
				return;

			count++;
			chain = chain.then(function(p, up) {
				return callPortAdminSet(p, up);
			}.bind(null, port, !!input.checked));
		});

		if (!count) {
			ui.addNotification(null, E('p', {}, _('No port changes to apply.')), 'warning');
			return;
		}

		return chain.then(function() {
			return callPortStatus();
		}).then(function(res) {
			self.data.ports = res.ports || {};
			var wrap = document.querySelector('#port-control-wrap');
			if (wrap) {
				var parent = wrap.parentNode;
				parent.replaceChild(self.renderPortControlSection(self.data), wrap);
			}
			var table = document.querySelector('#port-status-table');
			if (table) {
				var rows = self.renderPortRows(self.data.ports);
				while (table.rows.length > 1)
					table.deleteRow(1);
				rows.forEach(function(row) { table.appendChild(row); });
			}
			ui.addNotification(null, E('p', {}, _('Port admin state applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Port admin failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	renderPortRows: function(ports) {
		var rows = [];

		for (var name in (ports || {})) {
			var p = ports[name];
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ name ]),
				E('td', { 'class': 'td' }, [ p.label || '\u2014' ]),
				E('td', { 'class': 'td' }, [
					E('span', {
						'class': p.admin_up === false ? 'label' : 'label success'
					}, [ p.admin_up === false ? _('Down') : _('Up') ])
				]),
				E('td', { 'class': 'td' }, [
					E('span', {
						'class': p.link ? 'label success' : 'label'
					}, [ p.link ? _('Linked') : _('No link') ])
				]),
				E('td', { 'class': 'td' }, [ formatSpeed(p.speed) ]),
				E('td', { 'class': 'td' }, [ p.duplex || '\u2014' ]),
				E('td', { 'class': 'td' }, [ formatBytes(p.rx_bytes) ]),
				E('td', { 'class': 'td' }, [ formatBytes(p.tx_bytes) ])
			]));
		}

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '8' }, [_('No DSA switch ports detected')])
			]));

		return rows;
	},

	renderPortTable: function(ports) {
		return E('table', { 'class': 'table', 'id': 'port-status-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [_('Port')]),
				E('th', { 'class': 'th' }, [_('Label')]),
				E('th', { 'class': 'th' }, [_('Admin')]),
				E('th', { 'class': 'th' }, [_('Link')]),
				E('th', { 'class': 'th' }, [_('Speed')]),
				E('th', { 'class': 'th' }, [_('Duplex')]),
				E('th', { 'class': 'th' }, [_('RX')]),
				E('th', { 'class': 'th' }, [_('TX')])
			])
		].concat(this.renderPortRows(ports)));
	},

	renderVlanMatrix: function(data) {
		var self = this;
		var matrix = data.matrix;
		var switchPorts = data.switchPorts;
		var headerCells = [
			E('th', { 'class': 'th' }, [_('Port')])
		];

		matrix.vids.forEach(function(vid) {
			headerCells.push(E('th', { 'class': 'th' }, [
				E('span', {}, [ 'VLAN ' + vid + ' ' ]),
				E('button', {
					'class': 'btn cbi-button cbi-button-remove',
					'type': 'button',
					'title': _('Remove VLAN'),
					'click': ui.createHandlerFn(self, self.handleRemoveVlan, vid),
					'disabled': isReadonlyView
				}, [ '\u00d7' ])
			]));
		});

		var rows = [ E('tr', { 'class': 'tr table-titles' }, headerCells) ];

		switchPorts.forEach(function(port) {
			var cells = [ E('td', { 'class': 'td' }, [ E('strong', {}, [ port ]) ]) ];

			matrix.vids.forEach(function(vid) {
				var value = (matrix.cells[vid] && matrix.cells[vid][port]) || '';
				cells.push(E('td', { 'class': 'td' }, [
					E('select', {
						'class': 'vlan-cell',
						'data-vid': vid,
						'data-port': port,
						'disabled': isReadonlyView
					}, [
						E('option', { value: '', selected: value === '' ? 'selected' : null }, [ '\u2014' ]),
						E('option', { value: 'u', selected: value === 'u' ? 'selected' : null }, [ _('Access') ]),
						E('option', { value: 't', selected: value === 't' ? 'selected' : null }, [ _('Trunk') ])
					])
				]));
			});

			rows.push(E('tr', { 'class': 'tr' }, cells));
		});

		if (!switchPorts.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': String(Math.max(matrix.vids.length + 1, 2)) },
					[_('No switch ports available for VLAN assignment')])
			]));

		return E('div', { 'id': 'vlan-matrix-wrap' }, [
			renderSectionHelp('vlan-matrix', howToVlanMatrix()),
			E('table', { 'class': 'table', 'id': 'vlan-matrix' }, rows),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('div', { 'class': 'left' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'new-vlan-id',
						'type': 'text',
						'inputmode': 'numeric',
						'pattern': '[0-9]*',
						'maxlength': '4',
						'placeholder': _('VLAN ID'),
						'disabled': isReadonlyView,
						'keydown': function(ev) {
							if (ev.key !== 'Enter')
								return;
							ev.preventDefault();
							self.handleAddVlan(ev);
						}
					}),
					' ',
					E('button', {
						'class': 'btn cbi-button-action',
						'type': 'button',
						'click': ui.createHandlerFn(self, self.handleAddVlan),
						'disabled': isReadonlyView
					}, [ _('Add VLAN') ])
				])
			])
		]);
	},

	collectMatrixFromDom: function() {
		var matrix = this.data.matrix;
		var selects = document.querySelectorAll('#vlan-matrix select.vlan-cell');

		selects.forEach(function(sel) {
			var vid = sel.getAttribute('data-vid');
			var port = sel.getAttribute('data-port');
			if (!matrix.cells[vid])
				matrix.cells[vid] = {};
			matrix.cells[vid][port] = sel.value;
		});

		var mgmtInput = document.querySelector('#mgmt-vlan-input');
		if (mgmtInput)
			this.mgmtVlanInput = mgmtInput.value.trim();
	},

	parseVlanIdInput: function(input) {
		var vid = input ? String(input.value || '').trim() : '';
		var n = Number(vid);

		if (!vid || !/^\d+$/.test(vid) || n < 1 || n > 4094)
			return null;

		return vid;
	},

	ensurePendingVlanFromInput: function() {
		var input = document.querySelector('#new-vlan-id');
		var vid = this.parseVlanIdInput(input);

		if (!vid || this.data.matrix.vids.indexOf(vid) !== -1)
			return false;

		this.addVlanToMatrix(vid);

		if (input)
			input.value = '';

		return true;
	},

	addVlanToMatrix: function(vid) {
		var self = this;

		this.collectMatrixFromDom();
		this.data.matrix.vids.push(String(vid));
		this.data.matrix.vids.sort(function(a, b) { return Number(a) - Number(b); });
		this.data.matrix.cells[String(vid)] = {};
		this.data.switchPorts.forEach(function(port) {
			self.data.matrix.cells[String(vid)][port] = '';
		});
		this.rerenderVlanMatrix();
	},

	handleAddVlan: function(ev) {
		if (ev)
			ev.preventDefault();

		if (isReadonlyView) {
			ui.addNotification(null, E('p', {}, _('Permission denied')), 'danger');
			return;
		}

		var input = document.querySelector('#new-vlan-id');
		var vid = this.parseVlanIdInput(input);
		var n = Number(vid);

		if (!vid) {
			ui.addNotification(null, E('p', {}, _('Enter a valid VLAN ID (1–4094).')), 'danger');
			return;
		}

		if (this.data.matrix.vids.indexOf(vid) !== -1) {
			ui.addNotification(null, E('p', {}, _('VLAN %d already exists.').format(n)), 'warning');
			return;
		}

		this.addVlanToMatrix(vid);

		if (input)
			input.value = '';
	},

	handleRemoveVlan: function(vid, ev) {
		if (ev) {
			ev.preventDefault();
			ev.stopPropagation();
		}

		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var wasOrig = this.data.origVids.indexOf(String(vid)) !== -1;

		var doRemove = function() {
			self.collectMatrixFromDom();
			self.data.matrix.vids = self.data.matrix.vids.filter(function(v) {
				return String(v) !== String(vid);
			});
			delete self.data.matrix.cells[vid];
			self.data.origVids = self.data.origVids.filter(function(v) {
				return String(v) !== String(vid);
			});
			self.rerenderVlanMatrix();
		};

		if (!wasOrig) {
			doRemove();
			return;
		}

		return new Promise(function(resolve, reject) {
			ui.showModal(_('Remove VLAN %s').format(vid), [
				E('p', {}, [_('Delete this VLAN from UCI and reload the network?')]),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn',
						'type': 'button',
						'click': function(ev) {
							ev.preventDefault();
							ui.hideModal();
							reject(new Error('cancelled'));
						}
					}, [ _('Cancel') ]),
					' ',
					E('button', {
						'class': 'btn cbi-button-action important',
						'type': 'button',
						'click': function(ev) {
							ev.preventDefault();
							ui.hideModal();
							resolve();
						}
					}, [ _('Delete') ])
				])
			]);
		}).then(function() {
			return callVlanDel(bridge, Number(vid));
		}).then(function() {
			return self.waitForNetwork(1500);
		}).then(function() {
			return self.refreshMatrixFromServer();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('VLAN %s removed.').format(vid)), 'info');
		}).catch(function(err) {
			if (err && err.message === 'cancelled')
				return;
			ui.addNotification(null, E('p', {}, _('Failed to remove VLAN %s: %s').format(vid, rpcErrorText(err))), 'danger');
		});
	},

	rerenderVlanMatrix: function() {
		var wrap = document.querySelector('#vlan-matrix-wrap');
		if (!wrap)
			return;
		var parent = wrap.parentNode;
		var next = this.renderVlanMatrix(this.data);
		parent.replaceChild(next, wrap);
	},

	refreshMatrixFromServer: function() {
		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';

		return Promise.all([
			callVlanList(bridge),
			callBridgesList()
		]).then(function(res) {
			self.data.vlans = res[0].vlans || {};
			self.data.bridges = res[1].bridges || {};
			self.data.matrix = buildMatrix(self.data.vlans, self.data.switchPorts);
			self.data.origVids = self.data.matrix.vids.slice();
			self.rerenderVlanMatrix();
		});
	},

	waitForNetwork: function(ms) {
		return new Promise(function(resolve) {
			window.setTimeout(resolve, ms || 2000);
		});
	},

	checkSafeApply: function() {
		var warnings = [];
		var matrix = this.data.matrix;
		var switchPorts = this.data.switchPorts;
		var bridge = this.data.config.bridge || 'br-lan';
		var vlanFiltering = !!(this.data.bridges[bridge] && this.data.bridges[bridge].vlan_filtering);
		var mgmt = this.mgmtVlanInput != null
			? this.mgmtVlanInput
			: (this.data.config.mgmt_vlan || '');
		var hasMembers = false;

		matrix.vids.forEach(function(vid) {
			var modes = matrix.cells[vid] || {};
			var hasAccess = false;
			var memberCount = 0;

			for (var port in modes) {
				if (!modes[port])
					continue;
				memberCount++;
				if (modes[port] === 'u')
					hasAccess = true;
			}

			if (memberCount) {
				hasMembers = true;
				if (!hasAccess)
					warnings.push(_('VLAN %s has no access port — clients need one untagged port per VLAN.').format(vid));
			}
		});

		if (hasMembers && !vlanFiltering)
			warnings.push(_('VLAN filtering will be enabled on %s. Incorrect assignments can disconnect this LuCI session; keep serial or alternate access ready.').format(bridge));

		if (mgmt && matrix.vids.indexOf(String(mgmt)) === -1 && this.data.origVids.indexOf(String(mgmt)) !== -1)
			warnings.push(_('The configured management VLAN %s is being removed.').format(mgmt));

		switchPorts.forEach(function(port) {
			var inAny = false;
			var hasAccess = false;

			matrix.vids.forEach(function(vid) {
				var mode = (matrix.cells[vid] || {})[port];
				if (mode) {
					inAny = true;
					if (mode === 'u')
						hasAccess = true;
				}
			});

			if (inAny && !hasAccess)
				warnings.push(_('Port %s participates only as trunk — it will not pass untagged traffic.').format(port));
		});

		return warnings;
	},

	confirmWarnings: function(warnings) {
		return new Promise(function(resolve, reject) {
			ui.showModal(_('Confirm VLAN changes'), [
				E('div', { 'class': 'alert-message warning' }, [
					E('p', {}, [_('Please review before applying:')])
				]),
				E('ul', {}, warnings.map(function(w) {
					return E('li', {}, [ w ]);
				})),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn',
						'type': 'button',
						'click': function(ev) {
							ev.preventDefault();
							ui.hideModal();
							reject(new Error('cancelled'));
						}
					}, [ _('Cancel') ]),
					' ',
					E('button', {
						'class': 'btn cbi-button-action important',
						'type': 'button',
						'click': function(ev) {
							ev.preventDefault();
							ui.hideModal();
							resolve();
						}
					}, [ _('Apply anyway') ])
				])
			]);
		});
	},

	saveSettings: function() {
		var bridge = this.data.config.bridge || 'br-lan';
		var mgmt = this.mgmtVlanInput != null
			? this.mgmtVlanInput
			: (this.data.config.mgmt_vlan || '');

		return callSetConfig(bridge, mgmt ? Number(mgmt) : undefined);
	},

	saveVlans: function() {
		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var matrix = this.data.matrix;
		var chain = Promise.resolve();
		var ops = 0;

		function portModes(vid) {
			var tagged = [];
			var access = [];
			var modes = matrix.cells[vid] || {};

			for (var port in modes) {
				if (modes[port] === 't')
					tagged.push(port);
				else if (modes[port] === 'u')
					access.push(port);
			}
			return { tagged: tagged, access: access };
		}

		this.data.origVids.forEach(function(vid) {
			if (matrix.vids.indexOf(vid) === -1) {
				ops++;
				chain = chain.then(function(v) {
					return callVlanDel(bridge, Number(v));
				}.bind(null, vid));
			}
		});

		matrix.vids.forEach(function(vid) {
			var pm = portModes(vid);

			if (!pm.tagged.length && !pm.access.length) {
				if (self.data.origVids.indexOf(vid) !== -1) {
					ops++;
					chain = chain.then(function(v) {
						return callVlanDel(bridge, Number(v));
					}.bind(null, vid));
				}
				return;
			}

			ops++;
			chain = chain.then((function(v, tagged, access) {
				return function() {
					return callVlanSet(
						bridge,
						Number(v),
						tagged.join(' '),
						access.join(' ')
					);
				};
			})(vid, pm.tagged, pm.access));
		});

		return chain.then(function() { return ops; });
	},

	performSave: function() {
		var self = this;

		if (isReadonlyView) {
			ui.addNotification(null, E('p', {}, _('Permission denied')), 'danger');
			return Promise.reject(new Error(_('Permission denied')));
		}

		self.ensurePendingVlanFromInput();
		self.collectMatrixFromDom();

		var empty = self.data.matrix.vids.filter(function(vid) {
			return !vlanHasMembers(self.data.matrix, vid);
		});

		if (empty.length === self.data.matrix.vids.length && self.data.matrix.vids.length) {
			ui.addNotification(null, E('p', {}, [
				_('Assign at least one port (Access or Trunk) for each VLAN before saving.')
			]), 'danger');
			return Promise.reject(new Error('validation'));
		}

		if (empty.length)
			ui.addNotification(null, E('p', {}, [
				_('Skipping VLAN(s) with no ports assigned: %s').format(empty.join(', '))
			]), 'warning');

		var warnings = self.checkSafeApply();
		var confirm = warnings.length
			? self.confirmWarnings(warnings)
			: Promise.resolve();

		return confirm.then(function() {
			return self.saveVlans();
		}).then(function(ops) {
			if (!ops) {
				ui.addNotification(null, E('p', {}, _('No VLAN changes to apply.')), 'warning');
				return Promise.reject(new Error('noop'));
			}
			return self.saveSettings();
		}).then(function() {
			return self.waitForNetwork(2000);
		}).then(function() {
			return self.refreshMatrixFromServer();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('VLAN configuration saved. Network reloaded.')), 'info');
		}).catch(function(err) {
			if (err && err.message === 'cancelled') {
				ui.addNotification(null, E('p', {}, _('Save cancelled.')), 'warning');
				return;
			}
			if (err && err.message === 'noop')
				return;
			ui.addNotification(null, E('p', {}, _('Save failed: %s').format(rpcErrorText(err))), 'danger');
			throw err;
		});
	},

	refreshFeatureSections: function() {
		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';

		return Promise.all([
			callMirrorList(),
			callQosList(),
			callStpStatus()
		]).then(function(res) {
			self.data.mirrors = (res[0] && res[0].mirrors) || {};
			self.data.qos = (res[1] && res[1].ports) || {};
			self.data.stp = (res[2] && res[2].bridges) || {};
			self.rerenderFeatureSection('mirror');
			self.rerenderFeatureSection('qos');
			self.rerenderFeatureSection('stp');
		});
	},

	rerenderFeatureSection: function(name) {
		var wrap = document.querySelector('#' + name + '-section-wrap');
		if (!wrap)
			return;
		var parent = wrap.parentNode;
		var next;
		if (name === 'mirror')
			next = this.renderMirrorSection(this.data);
		else if (name === 'qos')
			next = this.renderQosSection(this.data);
		else if (name === 'isolation')
			next = this.renderIsolationSection(this.data);
		else if (name === 'security')
			next = this.renderSecuritySection(this.data);
		else if (name === 'lldp')
			next = this.renderLldpSection(this.data);
		else
			next = this.renderStpSection(this.data);
		parent.replaceChild(next, wrap);
	},

	renderMirrorSection: function(data) {
		var self = this;
		var mirrors = data.mirrors || {};
		var ports = data.switchPorts || [];
		var rows = [];
		var src;

		for (src in mirrors) {
			var m = mirrors[src];
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ m.source || src ]),
				E('td', { 'class': 'td' }, [ m.dest || '\u2014' ]),
				E('td', { 'class': 'td' }, [ m.direction || 'both' ]),
				E('td', { 'class': 'td' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'type': 'button',
						'title': _('Remove mirror'),
						'click': ui.createHandlerFn(self, self.handleMirrorDelete, src),
						'disabled': isReadonlyView
					}, [ '\u00d7' ])
				])
			]));
		}

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '4' }, [_('No port mirrors configured')])
			]));

		return E('div', { 'id': 'mirror-section-wrap' }, [
			renderSectionHelp('mirroring', howToMirroring()),
			E('table', { 'class': 'table', 'id': 'mirror-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Source')]),
					E('th', { 'class': 'th' }, [_('Destination')]),
					E('th', { 'class': 'th' }, [_('Direction')]),
					E('th', { 'class': 'th' }, [_('Actions')])
				])
			].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('div', { 'class': 'left' }, [
					E('select', { 'class': 'cbi-input-select', 'id': 'mirror-src', 'disabled': isReadonlyView },
						[E('option', { value: '' }, [_('Source port')])].concat(portOptions(ports))),
					' ',
					E('select', { 'class': 'cbi-input-select', 'id': 'mirror-dst', 'disabled': isReadonlyView },
						[E('option', { value: '' }, [_('Destination port')])].concat(portOptions(ports))),
					' ',
					E('select', { 'class': 'cbi-input-select', 'id': 'mirror-dir', 'disabled': isReadonlyView }, [
						E('option', { value: 'both' }, [_('Both')]),
						E('option', { value: 'ingress' }, [_('Ingress')]),
						E('option', { value: 'egress' }, [_('Egress')])
					]),
					' ',
					E('button', {
						'class': 'btn cbi-button-action',
						'type': 'button',
						'click': ui.createHandlerFn(self, self.handleMirrorAdd),
						'disabled': isReadonlyView
					}, [ _('Add mirror') ])
				])
			])
		]);
	},

	renderQosSection: function(data) {
		var self = this;
		var qos = data.qos || {};
		var ports = data.switchPorts || [];
		var rows = [];
		var port;

		for (port in qos) {
			var q = qos[port];
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ port ]),
				E('td', { 'class': 'td' }, [ q.rate_ingress || 0 ]),
				E('td', { 'class': 'td' }, [ q.rate_egress || 0 ]),
				E('td', { 'class': 'td' }, [ q.burst || 32 ]),
				E('td', { 'class': 'td' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'type': 'button',
						'title': _('Remove rate limit'),
						'click': ui.createHandlerFn(self, self.handleQosDelete, port),
						'disabled': isReadonlyView
					}, [ '\u00d7' ])
				])
			]));
		}

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '5' }, [_('No per-port rate limits configured')])
			]));

		return E('div', { 'id': 'qos-section-wrap' }, [
			renderSectionHelp('qos', howToQos()),
			E('table', { 'class': 'table', 'id': 'qos-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Ingress kbit/s')]),
					E('th', { 'class': 'th' }, [_('Egress kbit/s')]),
					E('th', { 'class': 'th' }, [_('Burst kB')]),
					E('th', { 'class': 'th' }, [_('Actions')])
				])
			].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('div', { 'class': 'left' }, [
					E('select', { 'class': 'cbi-input-select', 'id': 'qos-port', 'disabled': isReadonlyView },
						[E('option', { value: '' }, [_('Port')])].concat(portOptions(ports))),
					' ',
					E('input', {
						'class': 'cbi-input-text',
						'id': 'qos-ingress',
						'type': 'text',
						'inputmode': 'numeric',
						'placeholder': _('Ingress kbit/s'),
						'size': '8',
						'disabled': isReadonlyView
					}),
					' ',
					E('input', {
						'class': 'cbi-input-text',
						'id': 'qos-egress',
						'type': 'text',
						'inputmode': 'numeric',
						'placeholder': _('Egress kbit/s'),
						'size': '8',
						'disabled': isReadonlyView
					}),
					' ',
					E('input', {
						'class': 'cbi-input-text',
						'id': 'qos-burst',
						'type': 'text',
						'inputmode': 'numeric',
						'placeholder': _('Burst kB'),
						'value': '32',
						'size': '5',
						'disabled': isReadonlyView
					}),
					' ',
					E('button', {
						'class': 'btn cbi-button-action',
						'type': 'button',
						'click': ui.createHandlerFn(self, self.handleQosAdd),
						'disabled': isReadonlyView
					}, [ _('Apply limit') ])
				])
			])
		]);
	},

	renderIsolationSection: function(data) {
		var self = this;
		var bridge = data.config.bridge || 'br-lan';
		var ports = data.switchPorts || [];
		var iso = data.isolation || {};
		var rows = ports.map(function(name) {
			var on = !!(iso[name] && iso[name].isolated);
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'type': 'checkbox',
						'class': 'port-isolated-input',
						'data-port': name,
						'checked': on ? 'checked' : null,
						'disabled': isReadonlyView
					})
				])
			]);
		});

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '2' }, [_('No bridge member ports available')])
			]));

		return E('div', { 'id': 'isolation-section-wrap' }, [
			renderSectionHelp('isolation', howToIsolation(bridge)),
			E('table', { 'class': 'table', 'id': 'isolation-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Isolated')])
				])
			].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleIsolationApply),
					'disabled': isReadonlyView
				}, [ _('Apply isolation') ])
			])
		]);
	},

	handleIsolationApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var inputs = document.querySelectorAll('.port-isolated-input');
		var chain = Promise.resolve();
		var count = 0;

		inputs.forEach(function(input) {
			var port = input.getAttribute('data-port');
			if (!port)
				return;
			count++;
			chain = chain.then(function(p, isolated) {
				return callIsolationSet(bridge, p, isolated);
			}.bind(null, port, !!input.checked));
		});

		if (!count) {
			ui.addNotification(null, E('p', {}, _('No ports to configure.')), 'warning');
			return;
		}

		return chain.then(function() {
			return callIsolationList(bridge);
		}).then(function(res) {
			self.data.isolation = (res && res.ports) || {};
			self.rerenderFeatureSection('isolation');
			ui.addNotification(null, E('p', {}, _('Port isolation applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Isolation failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	renderSecuritySection: function(data) {
		var self = this;
		var bridge = data.config.bridge || 'br-lan';
		var caps = data.securityCaps || {};
		var dhcp = data.dhcpGuard || {};
		var mc = data.multicast || {};
		var storm = data.storm || {};
		var ports = data.switchPorts || [];
		var dhcpPorts = dhcp.ports || {};
		var dhcpEnabled = !!dhcp.enabled;
		var mcSupported = mc.supported !== false;

		var capParts = [];
		if (caps.dhcp_guard && caps.dhcp_guard !== 'none')
			capParts.push(_('DHCP guard: %s').format(caps.dhcp_guard));
		else
			capParts.push(_('DHCP guard: unavailable (install kmod-nft-bridge or ebtables)'));
		if (caps.igmp_snooping === 'yes')
			capParts.push(_('IGMP snooping: kernel bridge'));
		else
			capParts.push(_('IGMP snooping: unavailable'));
		if (caps.storm_control && caps.storm_control !== 'none')
			capParts.push(_('Storm control: %s').format(caps.storm_control));
		else
			capParts.push(_('Storm control: unavailable (install kmod-sched-flower)'));

		var dhcpRows = ports.map(function(name) {
			var trusted = !!(dhcpPorts[name] && dhcpPorts[name].trusted);
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'type': 'checkbox',
						'class': 'dhcp-trust-input',
						'data-port': name,
						'checked': trusted ? 'checked' : null,
						'disabled': isReadonlyView
					})
				])
			]);
		});

		if (!dhcpRows.length)
			dhcpRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '2' }, [_('No switch ports available')])
			]));

		var stormRows = ports.map(function(name) {
			var s = storm[name] || {};
			var on = !!s.enabled;
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'type': 'checkbox',
						'class': 'storm-enable-input',
						'data-port': name,
						'checked': on ? 'checked' : null,
						'disabled': isReadonlyView
					})
				]),
				E('td', { 'class': 'td' }, [
					E('input', {
						'type': 'text',
						'class': 'cbi-input-text storm-rate-input',
						'data-port': name,
						'inputmode': 'numeric',
						'size': '6',
						'value': String(s.rate_kbps != null ? s.rate_kbps : 512),
						'disabled': isReadonlyView
					})
				])
			]);
		});

		if (!stormRows.length)
			stormRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '3' }, [_('No switch ports available')])
			]));

		return E('div', { 'id': 'security-section-wrap' }, [
			E('p', { 'class': 'cbi-section-desc' }, [
				E('strong', {}, [_('Runtime capabilities:')]), ' ', capParts.join(' · ')
			]),

			E('h4', {}, [_('DHCP Guard (rogue server block)')]),
			renderSectionHelp('dhcp-guard', howToDhcpGuard()),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('Enable DHCP guard')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'type': 'checkbox',
						'id': 'dhcp-guard-enabled',
						'checked': dhcpEnabled ? 'checked' : null,
						'disabled': isReadonlyView || (caps.dhcp_guard === 'none') || null
					})
				])
			]),
			E('table', { 'class': 'table', 'id': 'dhcp-guard-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Trusted (allow DHCP server)')])
				])
			].concat(dhcpRows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleDhcpGuardApply),
					'disabled': isReadonlyView
				}, [ _('Apply DHCP guard') ])
			]),

			E('h4', {}, [_('IGMP Snooping')]),
			renderSectionHelp('igmp', howToIgmp()),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('IGMP snooping')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'type': 'checkbox',
						'id': 'igmp-snooping-enabled',
						'checked': mc.snooping ? 'checked' : null,
						'disabled': isReadonlyView || !mcSupported || null
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('IGMP querier')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'type': 'checkbox',
						'id': 'igmp-querier-enabled',
						'checked': mc.querier ? 'checked' : null,
						'disabled': isReadonlyView || !mcSupported || null
					})
				])
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleMulticastApply),
					'disabled': isReadonlyView
				}, [ _('Apply IGMP settings') ])
			]),

			E('h4', {}, [_('Broadcast Storm Control')]),
			renderSectionHelp('storm', howToStorm()),
			E('table', { 'class': 'table', 'id': 'storm-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Limit broadcast')]),
					E('th', { 'class': 'th' }, [_('Rate (kbit/s)')])
				])
			].concat(stormRows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleStormApply),
					'disabled': isReadonlyView || (data.stormBackend === 'none') || null
				}, [ _('Apply storm control') ])
			])
		]);
	},

	handleDhcpGuardApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var enabledEl = document.querySelector('#dhcp-guard-enabled');
		var enabled = !!(enabledEl && enabledEl.checked);
		var trusted = [];
		document.querySelectorAll('.dhcp-trust-input').forEach(function(input) {
			if (input.checked)
				trusted.push(input.getAttribute('data-port'));
		});

		return callDhcpGuardSet(bridge, enabled, trusted.join(',')).then(function() {
			return callDhcpGuardGet(bridge);
		}).then(function(res) {
			self.data.dhcpGuard = res || {};
			self.rerenderFeatureSection('security');
			ui.addNotification(null, E('p', {}, _('DHCP guard applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('DHCP guard failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleMulticastApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var snoopingEl = document.querySelector('#igmp-snooping-enabled');
		var querierEl = document.querySelector('#igmp-querier-enabled');
		var snooping = !!(snoopingEl && snoopingEl.checked);
		var querier = !!(querierEl && querierEl.checked);

		return callMulticastSet(bridge, snooping, querier).then(function() {
			return callMulticastGet(bridge);
		}).then(function(res) {
			self.data.multicast = res || {};
			self.rerenderFeatureSection('security');
			ui.addNotification(null, E('p', {}, _('IGMP settings applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('IGMP settings failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleStormApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var inputs = document.querySelectorAll('.storm-enable-input');
		var chain = Promise.resolve();
		var count = 0;

		inputs.forEach(function(input) {
			var port = input.getAttribute('data-port');
			if (!port)
				return;
			var rateEl = document.querySelector('.storm-rate-input[data-port="' + port + '"]');
			var rate = rateEl ? parseInt(rateEl.value, 10) : 512;
			if (isNaN(rate) || rate < 1)
				rate = 512;
			count++;
			chain = chain.then(function(p, on, r) {
				return callStormSet(p, on, r);
			}.bind(null, port, !!input.checked, rate));
		});

		if (!count) {
			ui.addNotification(null, E('p', {}, _('No ports to configure.')), 'warning');
			return;
		}

		return chain.then(function() {
			return callStormList();
		}).then(function(res) {
			self.data.storm = (res && res.ports) || {};
			self.data.stormBackend = (res && res.backend) || 'none';
			self.rerenderFeatureSection('security');
			ui.addNotification(null, E('p', {}, _('Storm control applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Storm control failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	renderLldpSection: function(data) {
		var self = this;
		var lldp = data.lldp || {};
		var neighbors = data.lldpNeighbors || {};
		var ports = data.switchPorts || {};
		var portData = neighbors.ports || {};
		var rows = [];
		var available = lldp.available !== false;
		var running = !!neighbors.running || !!lldp.running;
		var enabled = !!lldp.enabled;

		ports.forEach(function(name) {
			var plist = (portData[name] && portData[name].neighbors) || [];
			if (!Array.isArray(plist))
				plist = Object.keys(plist).map(function(k) { return plist[k]; });
			if (!plist.length) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, [ E('strong', {}, [ name ]) ]),
					E('td', { 'class': 'td', 'colspan': '5' }, [_('No neighbor')])
				]));
				return;
			}
			plist.forEach(function(n, idx) {
				rows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, [ idx === 0 ? E('strong', {}, [ name ]) : '' ]),
					E('td', { 'class': 'td' }, [ n.sysname || n.chassis_id || '\u2014' ]),
					E('td', { 'class': 'td' }, [ n.port_id || '\u2014' ]),
					E('td', { 'class': 'td' }, [ n.chassis_id || '\u2014' ]),
					E('td', { 'class': 'td' }, [ n.via || 'LLDP' ]),
					E('td', { 'class': 'td' }, [ n.age || '\u2014' ])
				]));
			});
		});

		if (!rows.length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '6' }, [_('No switch ports available')])
			]));

		return E('div', { 'id': 'lldp-section-wrap' }, [
			renderSectionHelp('lldp', howToLldp()),
			E('p', { 'class': 'cbi-section-desc' }, [
				E('strong', {}, [_('Daemon status:')]), ' ',
				available
					? (running ? _('running') : _('stopped'))
					: _('lldpd not installed — install luci-app-wit-switch with LLDP dependency')
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('LLDP enabled')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'type': 'checkbox',
						'id': 'lldp-enabled',
						'checked': enabled ? 'checked' : null,
						'disabled': isReadonlyView || !available || null
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('TX interval (sec)')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'lldp-tx-interval',
						'type': 'text',
						'inputmode': 'numeric',
						'size': '5',
						'value': String(lldp.tx_interval != null ? lldp.tx_interval : 30),
						'disabled': isReadonlyView || !available || null
					})
				])
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleLldpApply),
					'disabled': isReadonlyView || !available || null
				}, [ _('Apply LLDP') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleLldpRefresh)
				}, [ _('Refresh neighbors') ])
			]),
			E('table', { 'class': 'table', 'id': 'lldp-neighbors-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [_('Port')]),
					E('th', { 'class': 'th' }, [_('Neighbor')]),
					E('th', { 'class': 'th' }, [_('Remote port')]),
					E('th', { 'class': 'th' }, [_('Chassis ID')]),
					E('th', { 'class': 'th' }, [_('Via')]),
					E('th', { 'class': 'th' }, [_('Age')])
				])
			].concat(rows))
		]);
	},

	handleLldpApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var enabledEl = document.querySelector('#lldp-enabled');
		var intervalEl = document.querySelector('#lldp-tx-interval');
		var enabled = !!(enabledEl && enabledEl.checked);
		var tx = intervalEl ? parseInt(intervalEl.value, 10) : 30;
		if (isNaN(tx) || tx < 1)
			tx = 30;

		return callLldpSet(enabled, tx).then(function() {
			return Promise.all([ callLldpStatus(), callLldpNeighbors() ]);
		}).then(function(res) {
			self.data.lldp = res[0] || {};
			self.data.lldpNeighbors = res[1] || {};
			self.rerenderFeatureSection('lldp');
			ui.addNotification(null, E('p', {}, _('LLDP settings applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('LLDP failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleLldpRefresh: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		return callLldpNeighbors().then(function(res) {
			self.data.lldpNeighbors = res || {};
			self.rerenderFeatureSection('lldp');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('LLDP refresh failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	renderStpSection: function(data) {
		var self = this;
		var bridge = data.config.bridge || 'br-lan';
		var stp = (data.stp && data.stp[bridge]) || {};
		var enabled = Number(stp.stp_state) === 1;

		return E('div', { 'id': 'stp-section-wrap' }, [
			renderSectionHelp('stp', howToStp()),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('STP enabled')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'type': 'checkbox',
						'id': 'stp-enabled',
						'checked': enabled ? 'checked' : null,
						'disabled': isReadonlyView
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('Priority')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'stp-priority',
						'type': 'text',
						'inputmode': 'numeric',
						'value': String(stp.priority != null ? stp.priority : 32768),
						'disabled': isReadonlyView
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('Forward delay')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'stp-forward-delay',
						'type': 'text',
						'inputmode': 'numeric',
						'value': String(stp.forward_delay != null ? stp.forward_delay : 1500),
						'disabled': isReadonlyView
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('Hello time')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'stp-hello-time',
						'type': 'text',
						'inputmode': 'numeric',
						'value': String(stp.hello_time != null ? stp.hello_time : 200),
						'disabled': isReadonlyView
					})
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [_('Max age')]),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'class': 'cbi-input-text',
						'id': 'stp-max-age',
						'type': 'text',
						'inputmode': 'numeric',
						'value': String(stp.max_age != null ? stp.max_age : 2000),
						'disabled': isReadonlyView
					})
				])
			]),
			stp.root_id ? E('p', {}, [
				E('strong', {}, [_('Root bridge ID:')]), ' ', stp.root_id
			]) : '',
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'type': 'button',
					'click': ui.createHandlerFn(self, self.handleStpApply),
					'disabled': isReadonlyView
				}, [ _('Apply STP') ])
			])
		]);
	},

	handleMirrorAdd: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var source = (document.querySelector('#mirror-src') || {}).value || '';
		var dest = (document.querySelector('#mirror-dst') || {}).value || '';
		var direction = (document.querySelector('#mirror-dir') || {}).value || 'both';

		if (!source || !dest) {
			ui.addNotification(null, E('p', {}, _('Select source and destination ports.')), 'danger');
			return;
		}

		if (source === dest) {
			ui.addNotification(null, E('p', {}, _('Source and destination must differ.')), 'danger');
			return;
		}

		return callMirrorSet(source, dest, direction).then(function() {
			return self.refreshFeatureSections();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('Port mirror saved.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Mirror failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleMirrorDelete: function(source, ev) {
		if (ev) {
			ev.preventDefault();
			ev.stopPropagation();
		}

		if (!confirm(_('Remove mirror for port %s?').format(source)))
			return;

		var self = this;
		return callMirrorDel(source).then(function() {
			return self.refreshFeatureSections();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('Mirror removed.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Mirror delete failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleQosAdd: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var port = (document.querySelector('#qos-port') || {}).value || '';
		var ingress = readNumberInput('#qos-ingress', 0);
		var egress = readNumberInput('#qos-egress', 0);
		var burst = readNumberInput('#qos-burst', 32);

		if (!port) {
			ui.addNotification(null, E('p', {}, _('Select a port.')), 'danger');
			return;
		}

		if (!ingress && !egress) {
			ui.addNotification(null, E('p', {}, _('Set at least one non-zero rate.')), 'danger');
			return;
		}

		return callQosSet(port, ingress, egress, burst).then(function() {
			return self.refreshFeatureSections();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('Rate limit saved.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('QoS failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleQosDelete: function(port, ev) {
		if (ev) {
			ev.preventDefault();
			ev.stopPropagation();
		}

		if (!confirm(_('Remove rate limit for port %s?').format(port)))
			return;

		var self = this;
		return callQosDel(port).then(function() {
			return self.refreshFeatureSections();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('Rate limit removed.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('QoS delete failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	handleStpApply: function(ev) {
		if (ev)
			ev.preventDefault();

		var self = this;
		var bridge = this.data.config.bridge || 'br-lan';
		var enabledEl = document.querySelector('#stp-enabled');
		var enabled = !!(enabledEl && enabledEl.checked);

		return callStpSet(
			bridge,
			enabled,
			readNumberInput('#stp-priority', 32768),
			readNumberInput('#stp-forward-delay', 1500),
			readNumberInput('#stp-hello-time', 200),
			readNumberInput('#stp-max-age', 2000)
		).then(function() {
			return self.refreshFeatureSections();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('STP settings applied.')), 'info');
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('STP failed: %s').format(rpcErrorText(err))), 'danger');
		});
	},

	pollPortStatus: function() {
		var self = this;
		return callPortStatus().then(function(res) {
			var table = document.querySelector('#port-status-table');
			if (!table)
				return;

			var rows = self.renderPortRows(res.ports || {});
			while (table.rows.length > 1)
				table.deleteRow(1);

			rows.forEach(function(row) {
				table.appendChild(row);
			});
		});
	},

	render: function(data) {
		if (data.error)
			return E('div', { 'class': 'alert-message error' }, [ data.error ]);

		this.data = data;

		var bridge = data.config.bridge || 'br-lan';
		var bridgeInfo = data.bridges[bridge] || null;
		var platform = data.config.platform_label || data.config.target || '';
		var self = this;

		poll.add(this.pollPortStatus.bind(this), 5);

		return E('div', { 'class': 'cbi-map', 'id': 'wit-switch-map' }, [
			E('h2', {}, [_('Wit-Switch')]),
			isReadonlyView ? E('div', { 'class': 'alert-message warning' }, [
				_('This account has read-only access. Changes cannot be saved.')
			]) : E([]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-platform' }, [
				E('h3', {}, [_('Platform')]),
				E('div', { 'class': 'cbi-section-node' }, [
					E('p', {}, [
						E('strong', {}, [_('Detected:')]), ' ',
						platform || _('Unknown'),
						data.config.switch_family ? (' (' + data.config.switch_family + ')') : ''
					]),
					data.config.dsa_driver ?
						E('p', {}, [
							E('strong', {}, [_('DSA driver:')]), ' ', data.config.dsa_driver
						]) : '',
					data.config.target_supported === false ?
						E('p', { 'class': 'alert-message warning' }, [
							_('This target may not be a supported MT/IPQ DSA platform. Features may not work correctly.')
						]) : ''
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-settings' }, [
				E('h3', {}, [_('Settings')]),
				E('div', { 'class': 'cbi-section-node' }, [
					renderSectionHelp('settings', howToSettings()),
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, [_('Bridge')]),
						E('div', { 'class': 'cbi-value-field' }, [ bridge ])
					]),
					E('div', { 'class': 'cbi-value' }, [
						E('label', { 'class': 'cbi-value-title' }, [_('Management VLAN')]),
						E('div', { 'class': 'cbi-value-field' }, [
							E('input', {
								'class': 'cbi-input-text',
								'id': 'mgmt-vlan-input',
								'type': 'number',
								'min': '1',
								'max': '4094',
								'placeholder': _('optional'),
								'value': data.config.mgmt_vlan || '',
								'disabled': isReadonlyView
							})
						])
					]),
					E('p', {}, [
						_('VLAN filtering: '),
						bridgeInfo && bridgeInfo.vlan_filtering ?
							E('span', { 'class': 'label success' }, [_('enabled')]) :
							E('span', { 'class': 'label' }, [_('disabled')])
					])
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-port-status' }, [
				E('h3', {}, [_('Port Status')]),
				E('div', { 'class': 'cbi-section-node' }, [
					renderSectionHelp('port-status', howToPortStatus()),
					this.renderPortTable(data.ports)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-port-labels' }, [
				E('h3', {}, [_('Port Labels')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderPortLabelsSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-port-control' }, [
				E('h3', {}, [_('Port Control')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderPortControlSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-vlan-matrix' }, [
				E('h3', {}, [_('VLAN Matrix')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderVlanMatrix(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-mirroring' }, [
				E('h3', {}, [_('Port Mirroring')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderMirrorSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-qos' }, [
				E('h3', {}, [_('Rate Limits (QoS)')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderQosSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-isolation' }, [
				E('h3', {}, [_('Port Isolation')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderIsolationSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-l2-security' }, [
				E('h3', {}, [_('L2 Security')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderSecuritySection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-lldp' }, [
				E('h3', {}, [_('LLDP Neighbors')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderLldpSection(data)
				])
			]),

			E('div', { 'class': 'cbi-section', 'id': 'ws-stp' }, [
				E('h3', {}, [_('Spanning Tree (STP)')]),
				E('div', { 'class': 'cbi-section-node' }, [
					this.renderStpSection(data)
				])
			])
		]);
	},

	handleSave: function(ev) {
		if (ev)
			ev.preventDefault();
		return this.performSave();
	},

	handleSaveApply: function(ev) {
		if (ev)
			ev.preventDefault();
		return this.performSave();
	},

	handleReset: null
});
