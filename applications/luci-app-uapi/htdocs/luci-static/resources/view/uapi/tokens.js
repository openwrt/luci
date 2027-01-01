'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require uapi.helpers as h';

const callListTokens = rpc.declare({
	object: 'luci.uapi',
	method: 'list_tokens'
});

const callCreateToken = rpc.declare({
	object: 'luci.uapi',
	method: 'create_token',
	params: [
		'name', 'scopes', 'expires_in_seconds', 'allowed_cidrs', 'rate', 'burst'
	]
});

const callRevokeToken = rpc.declare({
	object: 'luci.uapi',
	method: 'revoke_token',
	params: [ 'name' ]
});

const callListScopes = rpc.declare({
	object: 'luci.uapi',
	method: 'list_scopes'
});

const FLEX_ROW = 'display:flex;gap:.5em;align-items:center';

function splitList(s) {
	return s.split(/[\s,]+/).filter(function (x) {
		return x.length > 0;
	});
}

function field(label, node, help) {
	const children = [ node ];

	if (help)
		children.push(E('div', { 'class': 'cbi-value-description' }, [ help ]));

	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title' }, [ label ]),
		E('div', { 'class': 'cbi-value-field' }, children)
	]);
}

function limitInput() {
	return E('input', {
		'type': 'number',
		'min': '0',
		'class': 'cbi-input-text',
		'style': 'width:7em',
		'placeholder': _('default')
	});
}

function scopeSelect() {
	return E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': '' }, [ _('(none)') ]),
		E('option', { 'value': 'ro' }, [ _('read-only') ]),
		E('option', { 'value': 'rw' }, [ _('read-write') ])
	]);
}

function scopeRow(label, select, indent) {
	let style = 'display:flex;align-items:center;' +
		'justify-content:space-between;gap:1em;padding:3px 0';

	if (indent)
		style += ';padding-left:1.5em';

	return E('div', { 'style': style }, [
		E('code', {}, [ label ]),
		select
	]);
}

/*
 * The scopes come from the installed uapi (uapi-token scopes), so the
 * picker matches its version. It shows one selector per scope, grouped
 * by domain, and fills selects with the selector of each scope.
 */
function scopePicker(known, selects) {
	const box = E('div', {
		'style': 'max-height:38vh;overflow-y:auto;padding:.4em .75em;' +
			'border:1px solid rgba(128,128,128,.35);border-radius:4px'
	});
	const groups = {};
	const order = [];

	if (known.indexOf('*') >= 0) {
		selects['*'] = scopeSelect();
		box.appendChild(scopeRow(_('* (all resources)'), selects['*'], false));
	}

	known.forEach(function (scope) {
		if (scope === '*')
			return;

		const domain = scope.split(':')[0];
		if (!groups[domain]) {
			groups[domain] = [];
			order.push(domain);
		}

		groups[domain].push(scope);
	});

	order.forEach(function (domain) {
		box.appendChild(E('div', {}, [ E('strong', {}, [ domain ]) ]));

		groups[domain].sort().forEach(function (scope) {
			let label = scope.slice(domain.length + 1);
			let indent = true;

			if (scope === domain) {
				label = _('(entire domain)');
				indent = false;
			}

			selects[scope] = scopeSelect();
			box.appendChild(scopeRow(label, selects[scope], indent));
		});
	});

	return box;
}

return view.extend({
	load: function () {
		return Promise.all([
			callListTokens(),
			callListScopes()
		]);
	},

	revoke: function (name) {
		const self = this;
		const question = [
			_('Permanently revoke token <strong>%h</strong>?').format(name),
			_('Any client using it will be denied immediately.')
		].join(' ');

		const revokeBtn = E('button', {
			'class': 'btn cbi-button-negative',
			'click': ui.createHandlerFn(this, function () {
				return callRevokeToken(name).then(function (res) {
					if (res && res.error)
						h.notify(res.error, 'error');
				}).catch(function (e) {
					h.notify(_('Token revocation failed: %s').format(e),
						'error');
				}).then(function () {
					ui.hideModal();
					return self.refresh();
				});
			})
		}, [ _('Revoke') ]);

		ui.showModal(_('Revoke token'), [
			E('p', {}, question),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [
					_('Cancel')
				]),
				' ',
				revokeBtn
			])
		]);
	},

	showBearer: function (name, bearer) {
		const text = [
			_('Token <strong>%h</strong> was created.').format(name),
			_('Copy the bearer value now: it is shown only once and cannot ' +
			  'be retrieved again.')
		].join(' ');

		const bearerEl = E('textarea', {
			'readonly': 'readonly',
			'rows': 2,
			'wrap': 'off',
			'style': 'width:100%;font-family:monospace',
			'click': function (ev) {
				ev.target.select();
			}
		}, [ bearer ]);

		const copyBtn = E('button', {
			'class': 'btn cbi-button-action',
			'click': function () {
				/*
				 * navigator.clipboard exists only on HTTPS and localhost,
				 * and the browser can still deny its permission.
				 */
				bearerEl.select();

				if (!navigator.clipboard) {
					document.execCommand('copy');
					return;
				}

				navigator.clipboard.writeText(bearer).catch(function () {
					document.execCommand('copy');
				});
			}
		}, [ _('Copy') ]);

		const doneBtn = E('button', {
			'class': 'btn cbi-button-positive',
			'click': ui.hideModal
		}, [ _('Done') ]);

		ui.showModal(_('Token created'), [
			E('p', {}, text),
			E('div', { 'class': 'cbi-section' }, [ bearerEl ]),
			E('div', { 'class': 'right' }, [ copyBtn, ' ', doneBtn ])
		]);
	},

	submitCreate: function (el, selects) {
		const self = this;
		const name = el.name.value.trim();
		const cidrs = splitList(el.cidr.value);
		const count = parseInt(el.expires.value, 10) || 0;
		const unit = parseInt(el.unit.value, 10) || 1;
		const rate = parseInt(el.rate.value, 10) || 0;
		const burst = parseInt(el.burst.value, 10) || 0;
		const scopes = [];

		for (const scope in selects) {
			if (selects[scope].value)
				scopes.push(scope + ':' + selects[scope].value);
		}

		if (!/^[A-Za-z0-9_]+$/.test(name)) {
			h.notify(_('Enter a name of letters, digits and underscores.'),
				'warning');
			return;
		}

		if (!scopes.length) {
			h.notify(_('Select at least one scope.'), 'warning');
			return;
		}

		const call = callCreateToken(name, scopes, count * unit, cidrs,
			rate, burst);

		return call.then(function (res) {
			if (res && res.error) {
				h.notify(res.error, 'error');
				return;
			}

			/*
			 * Show the bearer before anything that can fail. A failed
			 * refresh of the token list must not hide it.
			 */
			ui.hideModal();
			self.showBearer(res.name, res.bearer);
			self.refresh();
		}).catch(function (e) {
			h.notify(_('Token creation failed: %s').format(e), 'error');
		});
	},

	create: function () {
		const known = this.knownScopes || [];
		const selects = {};

		if (!known.length) {
			h.notify(_('uapi-token did not return the list of scopes.'),
				'error');
			return;
		}

		/*
		 * Plain DOM inputs, not ui.* widgets, so that the build of the
		 * modal cannot throw. createHandlerFn swallows a synchronous throw
		 * and leaves the button spinning.
		 */
		const el = {
			name: E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'placeholder': 'terraform_prod'
			}),
			expires: E('input', {
				'type': 'number',
				'min': '0',
				'value': '0',
				'class': 'cbi-input-text',
				'style': 'width:6em'
			}),
			unit: E('select', { 'class': 'cbi-input-select' }, [
				E('option', { 'value': '86400' }, [ _('days') ]),
				E('option', { 'value': '3600' }, [ _('hours') ]),
				E('option', { 'value': '60' }, [ _('minutes') ]),
				E('option', { 'value': '1' }, [ _('seconds') ])
			]),
			cidr: E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width:100%',
				'placeholder': '10.0.0.0/24, 192.168.1.0/24'
			}),
			rate: limitInput(),
			burst: limitInput()
		};

		const expiresNode = E('div', { 'style': FLEX_ROW }, [
			el.expires,
			el.unit,
			E('span', {}, [ _('(0 = never)') ])
		]);

		const limitNode = E('div', { 'style': FLEX_ROW }, [
			E('span', {}, [ _('rate') ]),
			el.rate,
			E('span', {}, [ _('req/s, burst') ]),
			el.burst
		]);

		const createBtn = E('button', {
			'class': 'btn cbi-button-positive',
			'click': ui.createHandlerFn(this, 'submitCreate', el, selects)
		}, [ _('Create') ]);

		ui.showModal(_('Create token'), [
			E('p', {}, [
				[
					_('Mints a bearer token via the uapi-token CLI.'),
					_('The cleartext value is shown once, at creation.')
				].join(' ')
			]),
			field(_('Name'), el.name,
				_('Letters, digits and underscores only.')),
			field(_('Scopes'), scopePicker(known, selects), [
				_('Grant read-only or read-write per resource ' +
				  '(read-write includes read).'),
				_('At least one required.')
			].join(' ')),
			field(_('Expires in'), expiresNode),
			field(_('Allowed source CIDRs'), el.cidr, [
				_('Optional, space- or comma-separated.'),
				_('Restrict the token to these source networks.')
			].join(' ')),
			field(_('Rate limit'), limitNode, [
				_('Optional per-token override of the global rate limit.'),
				_('Leave blank to use the Settings value.')
			].join(' ')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [
					_('Cancel')
				]),
				' ',
				createBtn
			])
		]);
	},

	renderRow: function (t) {
		const scopes = t.scopes || [];
		const cidrs = t.allowed_cidrs || [];
		const nameCell = [ E('strong', {}, [ t.name ]) ];

		if (t.expired) {
			nameCell.push(' ');
			nameCell.push(h.warnBadge(_('expired')));
		}

		const scopeCell = [];
		scopes.forEach(function (s) {
			scopeCell.push(E('code', {}, [ s ]));
			scopeCell.push(' ');
		});

		let expires = _('never');
		if (t.expires_at)
			expires = h.fmtTime(t.expires_at);

		let allowed = _('any');
		if (cidrs.length)
			allowed = cidrs.join(', ');

		let limit = _('default');
		if (t.rate || t.burst) {
			const rate = t.rate || _('default');
			const burst = t.burst || _('default');

			limit = '%s/%s'.format(rate, burst);
		}

		let lastUsed = _('never');
		if (t.last_used_at) {
			lastUsed = h.fmtTime(t.last_used_at);
			if (t.last_used_ip)
				lastUsed += ' (' + t.last_used_ip + ')';
		}

		const revokeBtn = E('button', {
			'class': 'btn cbi-button-negative',
			'click': ui.createHandlerFn(this, 'revoke', t.name)
		}, [ _('Revoke') ]);

		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, nameCell),
			E('td', { 'class': 'td' }, scopeCell),
			E('td', { 'class': 'td' }, [ expires ]),
			E('td', { 'class': 'td' }, [ allowed ]),
			E('td', { 'class': 'td' }, [ limit ]),
			E('td', { 'class': 'td' }, [ lastUsed ]),
			E('td', { 'class': 'td right' }, [ revokeBtn ])
		]);
	},

	renderTable: function (tokens) {
		const self = this;
		const rows = (tokens || []).map(function (t) {
			return self.renderRow(t);
		});

		if (!rows.length) {
			rows.push(E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': 7 }, [
					[
						_('No tokens yet.'),
						_('Create one to start using the API.')
					].join(' ')
				])
			]));
		}

		return E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [ _('Name') ]),
				E('th', { 'class': 'th' }, [ _('Scopes') ]),
				E('th', { 'class': 'th' }, [ _('Expires') ]),
				E('th', { 'class': 'th' }, [ _('Allowed CIDRs') ]),
				E('th', { 'class': 'th' }, [ _('Rate limit') ]),
				E('th', { 'class': 'th' }, [ _('Last used') ]),
				E('th', { 'class': 'th right' }, [ _('Actions') ])
			])
		].concat(rows));
	},

	refresh: function () {
		const self = this;

		return callListTokens().then(function (res) {
			const container = document.getElementById('uapi-tokens');
			if (container)
				dom.content(container, self.renderTable((res || {}).tokens));
		}).catch(function (e) {
			h.notify(_('Failed to load tokens: %s').format(e), 'error');
		});
	},

	render: function (data) {
		const tokens = (data[0] || {}).tokens;

		this.knownScopes = (data[1] || {}).scopes || [];

		const createBtn = E('button', {
			'class': 'btn cbi-button-add',
			'click': ui.createHandlerFn(this, 'create')
		}, [ _('Create token') ]);

		return E('div', {}, [
			E('h2', {}, [ _('uAPI Tokens') ]),
			E('div', { 'class': 'cbi-section-descr' }, [
				[
					_('Bearer tokens authenticate API clients.'),
					_('The cleartext value is shown only at creation.'),
					_('The router stores only a salted hash.')
				].join(' ')
			]),
			E('div', {}, [ createBtn ]),
			E('div', { 'id': 'uapi-tokens' }, [ this.renderTable(tokens) ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
