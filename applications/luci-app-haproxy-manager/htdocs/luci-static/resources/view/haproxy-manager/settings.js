'use strict';
/* global hmUi, rawFile */
'require view';
'require form';
'require ui';
'require haproxy-manager.ui as hmUi';
'require haproxy-manager.raw-file as rawFile';

return view.extend({
	load: function() {
		return rawFile.revision();
	},

	render: function(revision) {
		var m, s, o;
		var custom = revision.mode === 'raw';

		hmUi.ensureStyles();

		m = new form.Map('haproxy_manager');

		if (!custom)
			this.addGeneratedSettings(m);

		s = m.section(form.NamedSection, 'main', 'settings', _('Recovery'));
		s.anonymous = true;

		o = s.option(form.Flag, 'auto_recover', _('Recover HAProxy after networking becomes ready'));
		o.default = '1';
		o.description = _('Reconciles generated listeners after WAN address changes, retries a stopped service, and retains diagnostics for the seven latest incidents. Raw configurations are never overwritten.');

		o = s.option(form.Flag, 'webhook_enabled', _('Send recovery webhook notifications'));
		o.default = '0';
		o.description = _('Sends only the incident identifier, result, action, interface, and reason. Configuration, addresses, and diagnostic logs are never included.');

		o = s.option(form.Value, 'webhook_url', _('Webhook URL'));
		o.password = true;
		o.rmempty = false;
		o.depends('webhook_enabled', '1');
		o.validate = function(sectionId, value) {
			return /^https?:\/\/[^/\s]+(?:\/\S*)?$/.test(value || '') || _('Enter an HTTP or HTTPS URL without spaces.');
		};

		return m.render().then(function(node) {
			var recovery = E('a', {
					'class': 'btn cbi-button',
					'href': L.url('admin/services/haproxy-manager/status') + '#recovery'
				}, _('Open recovery'));
			var writable = L.hasViewPermission() === true;
			var actions = [ recovery ];
			if (writable) {
				function values() {
					return JSON.stringify(Array.from(node.querySelectorAll('input:not([type="hidden"]), select, textarea'), function(el) {
						return [ el.id || el.name, (el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value ];
					}));
				}
				var initial = values(), busy = false;
				var switchButton;
				if (custom) {
					var routes = m.data.sections('haproxy_manager', 'route').filter(function(route) {
						return route.enabled !== '0';
					});
					actions.push(E('a', { 'class': 'btn cbi-button',
						'href': L.url('admin/services/haproxy-manager/routes') + '#prepare' }, _('Edit UCI routes')));
					switchButton = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'click': function() {
						if (busy || values() !== initial) return;
						if (!routes.length) {
							hmUi.notify(_('Add or enable a UCI route before switching.'), 'warning');
							return;
						}
						ui.showModal(_('Use generated routes?'), [
							E('p', {}, _('This enables managed configuration, replaces the active file with saved UCI routes and restarts HAProxy. A recovery point is created first.')),
							E('ul', {}, routes.map(function(route) {
								return E('li', {}, route.name || route.host || route['.name']);
							})),
							E('div', { 'class': 'right hm-modal-actions' }, [
								E('button', { 'type': 'button', 'class': 'btn cbi-button', 'click': ui.hideModal }, _('Cancel')),
								E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply', 'click': function() {
									if (busy || values() !== initial) return;
									busy = true;
									node.inert = true;
									update();
									ui.hideModal();
									return hmUi.exec('/usr/libexec/haproxy-manager/apply', [ '--replace-raw', revision.hash ]).then(function() {
										hmUi.notifyApplied();
										hmUi.reloadAfterApply();
									}).catch(function(err) {
										busy = false;
										node.inert = false;
										update();
										hmUi.notifyError(err);
									});
								} }, _('Replace configuration'))
							])
						], 'hm-editor-modal');
					} }, _('Use generated routes'));
					actions.push(switchButton);
				}
				var discard = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'hidden': '',
					'click': function() { initial = values(); window.location.reload(); } }, _('Discard draft'));
				var saveButton = E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'type': 'button', 'disabled': '',
					'click': function() {
						if (busy || values() === initial) return;
						busy = true;
						node.inert = true;
						update();
						return Promise.resolve().then(function() {
							return custom ? hmUi.saveSettings(m) : hmUi.saveAndApply(m);
						}).then(function() {
							initial = values();
							if (custom)
								hmUi.notify(_('Settings saved.'), 'info');
							else {
								hmUi.notifyApplied();
								hmUi.reloadAfterApply();
							}
						}).catch(function(err) {
							hmUi.notifyError(err);
						}).finally(function() { busy = false; node.inert = false; update(); });
					}
				}, _('Save settings'));
				function update() {
					var dirty = values() !== initial;
					saveButton.disabled = busy || !dirty;
					discard.hidden = !dirty;
					discard.disabled = busy;
					if (switchButton) switchButton.disabled = busy || dirty;
				}
				node.addEventListener('input', update);
				node.addEventListener('change', update);
				window.addEventListener('beforeunload', function(event) {
					if (node.isConnected && values() !== initial) {
						event.preventDefault();
						event.returnValue = true;
					}
				});
				actions.push(discard, saveButton);
			}
			return hmUi.workspace(_('HAProxy Settings'), E('span', { 'class': 'hm-wb-tag' },
				custom ? _('Raw configuration') : _('Generated routes')), actions, [ node ], 'hm-wb-settings');
		}.bind(this));
	},

	addGeneratedSettings: function(m) {
		var s = m.section(form.NamedSection, 'main', 'settings', _('HAProxy service'));
		var o;
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable managed configuration'));
		o.default = '0';

		o = s.option(form.Value, 'wan_interface', _('WAN network interface'));
		o.default = 'wan';
		o.datatype = 'uciname';
		o.rmempty = false;
		o.description = _('The selected logical interface is monitored for address changes. In multi-WAN setups, select the interface that receives public connections.');

		o = s.option(form.Value, 'wan_bind_ip', _('WAN bind address'));
		o.placeholder = _('Automatic');
		o.default = 'auto';
		o.datatype = 'or(ipaddr,hostname)';
		o.rmempty = false;

		s = m.section(form.NamedSection, 'main', 'settings', _('Web entry ports'));
		s.anonymous = true;
		s.description = _('Every Web service shares these public ports. SSH, Remote Desktop, and Custom TCP services use the ports configured on each service.');

		o = s.option(form.Value, 'http_port', _('Public HTTP port'));
		o.datatype = 'port';
		o.default = '80';
		o.rmempty = false;

		o = s.option(form.Value, 'https_port', _('Public HTTPS port'));
		o.datatype = 'port';
		o.default = '443';
		o.rmempty = false;

		s = m.section(form.NamedSection, 'main', 'settings', _('Router access'));
		s.anonymous = true;

		o = s.option(form.Flag, 'manage_uhttpd_bind', _('Keep LuCI on the LAN address'));
		o.default = '0';
		o.description = _('Recommended when HAProxy uses public ports 80 or 443. LuCI remains available from the local network.');

		o = s.option(form.Value, 'lan_bind_ip', _('LuCI LAN address'));
		o.placeholder = _('Automatic');
		o.default = 'auto';
		o.datatype = 'or(ipaddr,hostname)';
		o.depends('manage_uhttpd_bind', '1');

		s = m.section(form.NamedSection, 'main', 'settings', _('Firewall automation'));
		s.anonymous = true;

		o = s.option(form.Flag, 'manage_firewall', _('Open HAProxy ports on WAN automatically'));
		o.default = '0';
		o.description = _('Creates and updates only firewall rules owned by HAProxy Manager.');

		o = s.option(form.Value, 'firewall_zone', _('WAN firewall zone'));
		o.default = 'wan';
		o.rmempty = false;
		o.depends('manage_firewall', '1');

		o = s.option(form.ListValue, 'firewall_conflict_mode', _('Existing port-forward conflicts'));
		o.value('warn', _('Stop and show conflicts'));
		o.value('disable', _('Disable conflicting forwards during apply'));
		o.default = 'warn';
		o.rmempty = false;
		o.depends('manage_firewall', '1');

	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
