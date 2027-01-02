'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require poll';
'require dom';

const MAX_TARGETS = 64;
const targetPattern = /^(http|https|tcp):\/\/(?:\[([0-9a-fA-F:]+)\]|([0-9.]+)):([1-9]\d{0,4})$/;

// Validate literal addresses only. Never resolve user-entered hostnames.
function targetKey(protocol, address, port) {
	if (!/^(http|https|tcp)$/.test(protocol) || !/^[1-9]\d{0,4}$/.test(port) || +port > 65535)
		return null;

	if (/^[0-9a-fA-F:]+$/.test(address) && address.includes(':')) {
		try {
			address = new URL('http://[' + address + ']/').hostname;
		}
		catch {
			return null;
		}
		if (/^\[(?:::ffff:|ff[0-9a-f]{2}:|fe[89ab][0-9a-f]:|::\])/.test(address))
			return null;
	}
	else {
		const parts = address.split('.');
		if (parts.length !== 4 || !parts.every(v => /^(0|[1-9]\d{0,2})$/.test(v) && +v <= 255))
			return null;
		if (+parts[0] === 0 || +parts[0] >= 224 || address.startsWith('169.254.'))
			return null;
	}

	return protocol + '://' + address + ':' + port;
}

const LocalTargets = form.Value.extend({
	renderWidget(sectionId, optionIndex, cfgvalue) {
		const disabled = this.readonly ?? this.map.readonly;
		const list = E('div', { id: this.cbid(sectionId) });
		const rows = E('div');
		const empty = E('p', {}, [ _('No local services allowed.') ]);
		const add = E('button', {
			'type': 'button', 'data-action': 'add-rule', 'class': 'cbi-button cbi-button-add',
		}, [ _('Add service') ]);
		const update = () => {
			empty.hidden = rows.childElementCount !== 0;
			add.disabled = disabled || rows.childElementCount >= MAX_TARGETS;
		};
		const appendRow = value => {
			const match = typeof value === 'string' && targetPattern.exec(value);
			const protocol = E('select', {
				'data-protocol': '', 'aria-label': _('Protocol'), 'disabled': disabled || null,
				'class': 'cbi-input-select', 'style': 'width:6em;min-width:0;font-size:inherit',
			}, [ 'http', 'https', 'tcp' ].map(p => E('option', { value: p }, [ p.toUpperCase() ])));
			protocol.value = match ? match[1] : 'http';
			const address = E('input', {
				'data-address': '', 'aria-label': _('Destination IP'), 'class': 'cbi-input-text',
				'type': 'text', 'placeholder': '192.168.5.10', 'disabled': disabled || null,
				'style': 'flex:1 1 8em;min-width:8em;width:auto;font-size:inherit',
				'value': match ? (match[2] || match[3]) : '',
			});
			const port = E('input', {
				'data-port': '', 'aria-label': _('Port'), 'class': 'cbi-input-text',
				'type': 'text', 'inputmode': 'numeric', 'placeholder': _('Port'),
				'style': 'width:5em;min-width:0;font-size:inherit', 'disabled': disabled || null,
				'value': match ? match[4] : '',
			});
			const remove = E('button', {
				'type': 'button', 'data-action': 'remove-rule', 'class': 'cbi-button cbi-button-remove',
				'disabled': disabled || null, 'title': _('Remove service'), 'aria-label': _('Remove service'),
			}, [ '×' ]);
			const row = E('div', {
				'data-rule': '', 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:.4em;margin-bottom:.5em',
			}, [ protocol, address, port, remove ]);
			remove.addEventListener('click', () => {
				row.remove();
				update();
			});
			rows.appendChild(row);
			update();
			return address;
		};

		// Only a real UCI list grants access. Never turn a legacy scalar into rules.
		const rules = Array.isArray(cfgvalue) ? cfgvalue : (cfgvalue ? [ null ] : []);
		for (const rule of rules)
			appendRow(rule);
		add.addEventListener('click', () => appendRow('').focus());
		update();
		dom.append(list, [ empty, rows, add ]);
		return list;
	},

	formvalue(sectionId) {
		const root = this.map.findElement('id', this.cbid(sectionId));
		const targets = new Set();
		for (const row of root.querySelectorAll('[data-rule]')) {
			const target = targetKey(row.querySelector('[data-protocol]').value,
				row.querySelector('[data-address]').value.trim(), row.querySelector('[data-port]').value.trim());
			if (!target || targets.has(target) || targets.size >= MAX_TARGETS)
				return null;
			targets.add(target);
		}
		return Array.from(targets);
	},

	isValid(sectionId) {
		return this.formvalue(sectionId) !== null;
	},

	getValidationError() {
		return _('Use up to 64 unique services with an exact IPv4 or IPv6 address and a port from 1 to 65535. Remove incomplete rows.');
	},
});

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} },
});

const callLocalStatus = rpc.declare({
	object: 'luci.51ddns',
	method: 'status',
	expect: { '': {} },
});

const callAgentInfo = rpc.declare({
	object: 'luci.51ddns',
	method: 'info',
	expect: { '': {} },
});

function serviceState(data) {
	const instances = data?.['51ddns-agent']?.instances || {};
	const running = Object.values(instances).some(instance => instance?.running);

	return {
		running,
		label: running ? _('Running') : _('Not running'),
		className: running ? 'alert-message success' : 'alert-message warning',
	};
}

function formatDate(value) {
	const date = new Date(value || '');

	if (Number.isNaN(date.getTime()))
		return _('Synchronizing');

	return date.toLocaleString([], {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
	});
}

function remainingState(value) {
	const expires = new Date(value || '');

	if (Number.isNaN(expires.getTime()))
		return { label: _('Synchronizing'), className: 'alert-message notice' };

	const milliseconds = expires.getTime() - Date.now();
	if (milliseconds <= 0)
		return { label: _('Expired'), className: 'alert-message error' };

	const hours = Math.ceil(milliseconds / 3600000);
	const days = Math.ceil(hours / 24);
	const label = hours > 48
		? N_(days, 'About %d day', 'About %d days').format(days)
		: N_(hours, '%d hour', '%d hours').format(hours);

	return {
		label,
		className: milliseconds <= 3 * 86400000
			? 'alert-message warning'
			: 'alert-message success',
	};
}

function forwardingStatus(running, report) {
	const states = {
		starting: _('Starting'),
		empty: _('No services allowed'),
		waiting: _('Waiting for configuration'),
		active: _('Forwarding'),
		partial: _('Some services blocked'),
		denied: _('Forwarding blocked'),
		invalid: _('Invalid configuration'),
		offline: report.active_count > 0 ? _('Using the last authorized configuration') : _('Waiting for configuration'),
		expired: _('Offline time limit reached'),
		error: _('Forwarding unavailable'),
		stopped: _('Stopped'),
	};
	const reasons = {
		no_rules: _('Add a local service below to allow forwarding.'),
		router_blocked: _('Access to this router requires separate permission.'),
		not_allowed: _('A requested service has no matching local permission.'),
		invalid_config: _('The configuration did not pass validation.'),
		unreachable: _('The control service could not be reached.'),
		access_revoked: _('The service revoked access.'),
		lease_expired: _('Existing tunnels stopped after the offline time limit.'),
		process_failed: _('The tunnel client failed to run.'),
		interface_changed: _('Router addresses changed. Permissions must be checked again.'),
	};
	const state = running ? report.policy_state : 'stopped';
	const reason = running ? report.reason : '';
	const current = [ 'active', 'partial', 'offline' ].includes(state);
	const showTargets = current && report.active_count > 0;
	const summary = E('div', { 'data-policy-state': state || 'unknown', 'aria-live': 'polite' }, [
		E('strong', {}, [ Object.hasOwn(states, state) ? states[state] : _('Status unavailable') ]),
	]);

	if (Object.hasOwn(reasons, reason))
		summary.appendChild(E('div', {}, [ reasons[reason] ]));
	if (!running || state === 'stopped')
		return summary;

	if (report.denied_count > 0)
		summary.appendChild(E('div', {}, [ _('Blocked requests: %d').format(report.denied_count) ]));
	if (showTargets) {
		const targets = E('div', { 'style': 'overflow-wrap:anywhere' });
		for (const value of report.active_targets || []) {
			const match = targetPattern.exec(value);
			if (match && targetKey(match[1], match[2] || match[3], match[4]))
				targets.appendChild(E('div', {}, [ E('code', {}, [ value ]) ]));
		}
		if (targets.childElementCount)
			summary.appendChild(targets);
		summary.appendChild(E('small', {}, [ _('Sent to the tunnel client. Public access has not been verified.') ]));
	}
	if (current && report.lease_until > 0) {
		const until = new Date(report.lease_until * 1000).toLocaleString();
		summary.appendChild(E('div', {}, [ _('Offline deadline: %s').format(until) ]));
	}
	if (typeof report.no_new_privs === 'boolean')
		summary.appendChild(E('div', {}, [ report.no_new_privs
			? _('Process protection: NoNewPrivs enabled')
			: _('NoNewPrivs is off. Check whether ujail is installed.') ]));

	return summary;
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('51ddns'),
			L.resolveDefault(callServiceList('51ddns-agent'), {}),
			L.resolveDefault(callLocalStatus(), {}),
			L.resolveDefault(callAgentInfo(), {}),
		]);
	},

	render(data) {
		let state = serviceState(data[1]);
		let local = data[2] || {};
		const info = data[3] || {};
		const map = new form.Map(
			'51ddns',
			_('51DDNS Remote Access'),
			_('51DDNS is a commercial, cloud-hosted service. Enabling it sends your token, device identity and public address to the provider. The provider selects relays and requests tunnels. Only allow services you intend to share.'),
		);
		const section = map.section(form.NamedSection, 'main', 'agent', _('Local permissions'));
		section.addremove = false;

		const status = section.option(form.DummyValue, '_status', _('Service status'));
		const forwarding = section.option(form.DummyValue, '_forwarding', _('Forwarding status'));
		const mapStatus = () => E('span', { 'class': state.className }, [ E('strong', {}, [ state.label ]) ]);
		const statusNode = E('div');
		const forwardingNode = E('div');
		const refresh = () => {
			dom.content(statusNode, mapStatus());
			dom.content(forwardingNode, forwardingStatus(state.running, local));
		};
		status.renderWidget = () => statusNode;
		forwarding.renderWidget = () => forwardingNode;
		refresh();

		const targets = section.option(LocalTargets, 'allow_forward', _('Allowed services'));
		targets.description = _('Enter an exact IP address and port. An empty list blocks all forwarding. Remove a row and choose Save & Apply to revoke access.');
		targets.rmempty = true;

		const router = section.option(form.Flag, 'allow_router', _('Allow access to this router'));
		router.default = router.disabled;
		router.rmempty = false;
		router.description = _('Router and loopback addresses still need an exact service above. Enable only if you intend to expose a router service such as LuCI.');

		const offline = section.option(form.Value, 'offline_seconds', _('Offline time limit (seconds)'));
		offline.default = '300';
		offline.datatype = 'and(uinteger,range(10,3600))';
		offline.rmempty = false;
		offline.description = _('Existing tunnels stop after this many seconds without a verified refresh. Choose 10 to 3600 seconds.');

		const enabled = section.option(form.Flag, 'enabled', _('Enable'));
		enabled.rmempty = false;
		enabled.default = enabled.disabled;
		enabled.description = _('To stop all managed tunnels, clear this option and choose Save & Apply.');

		const token = section.option(form.Value, 'account_token', _('Account token'));
		token.password = true;
		token.rmempty = true;
		token.placeholder = '51d_...';
		token.description = _('Use HTTPS. This token is shared by your account and stored on this router. Protect configuration backups.');
		token.isValid = sid => enabled.formvalue(sid) !== enabled.enabled || !!token.formvalue(sid)?.trim();
		token.getValidationError = () => _('An account token is required to enable the service.');

		const consoleButton = section.option(form.Button, '_console', _('Console'));
		consoleButton.inputtitle = _('Open 51DDNS Console');
		consoleButton.inputstyle = 'apply';
		consoleButton.onclick = () =>
			window.open('https://console.51ddns.com/console#/workbench', '_blank', 'noopener,noreferrer');

		const version = section.option(form.DummyValue, '_version', _('Agent version'));
		version.cfgvalue = () => info.version || _('Unavailable');

		const planName = section.option(form.DummyValue, '_plan_name', _('Current plan'));
		planName.cfgvalue = () => local.plan?.product_name || _('No active plan');

		const expiresAt = section.option(form.DummyValue, '_expires_at', _('Expires at'));
		expiresAt.cfgvalue = () => local.plan ? formatDate(local.plan.expires_at) : _('Not bound');

		const remainingTime = section.option(form.DummyValue, '_remaining_time', _('Time remaining'));
		remainingTime.renderWidget = () => {
			const remaining = local.plan
				? remainingState(local.plan.expires_at)
				: { label: _('Bind or purchase a plan'), className: 'alert-message warning' };
			return E('span', { 'class': remaining.className }, [ E('strong', {}, [ remaining.label ]) ]);
		};

		poll.add(async () => {
			const [ services, report ] = await Promise.all([
				L.resolveDefault(callServiceList('51ddns-agent'), {}),
				L.resolveDefault(callLocalStatus(), {}),
			]);
			state = serviceState(services);
			local = report;
			refresh();
		}, 5);

		return map.render();
	},
});
