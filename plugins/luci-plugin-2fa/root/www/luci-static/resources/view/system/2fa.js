'use strict';
'require view';
'require dom';
'require rpc';
'require uqr';
'require ui';

/*
 * Page to manage the 2FA keys. Every call goes to the rpcd object
 * luci.2fa, which works on the user of the current session. Only root
 * gets the list of all users and may select one of them to set up or
 * remove the key.
 */

var rpcMethods = {
	status: rpc.declare({
		object: 'luci.2fa',
		method: 'status',
		params: { username: null },
		reject: true
	}),
	generate: rpc.declare({
		object: 'luci.2fa',
		method: 'generate',
		params: { username: null, type: null, step: null, code: null },
		reject: true
	}),
	confirm: rpc.declare({
		object: 'luci.2fa',
		method: 'confirm',
		params: { username: null, code: null },
		reject: true
	}),
	remove: rpc.declare({
		object: 'luci.2fa',
		method: 'remove',
		params: { username: null, code: null },
		reject: true
	}),
	enable: rpc.declare({
		object: 'luci.2fa',
		method: 'enable',
		params: { username: null, enabled: null, code: null },
		reject: true
	})
};

/*
 * Call a method of luci.2fa. Errors of the backend come back as
 * object with the member error, turn them into a rejected promise.
 */
function callAction(action, params) {
	return rpcMethods[action](params || {}).then(function(res) {
		if (!L.isObject(res))
			throw new Error(_('Invalid reply'));

		if (res.error)
			throw new Error(res.error);

		return res;
	});
}

function otpAuthURI(data) {
	var issuer = 'OpenWrt';
	var option;

	if (data.type == 'hotp')
		option = 'counter=0';
	else
		option = 'period=' + data.step;

	return 'otpauth://' + data.type + '/' +
		encodeURIComponent(issuer) + ':' + encodeURIComponent(data.username) +
		'?secret=' + data.key + '&issuer=' + encodeURIComponent(issuer) +
		'&' + option;
}

/* Explain how the app shows the code of a key of the given type */
function otpTypeInfo(type, step) {
	if (type == 'hotp')
		return [
			_('This is a counter-based key (HOTP).'), ' ',
			_('Tap the entry in the app to show the next code.')
		];

	return [
		_('This is a time-based key (TOTP).'), ' ',
		_('The code changes every %d seconds.').format(step || 30)
	];
}

function codeInput() {
	return E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'inputmode': 'numeric',
		'autocomplete': 'one-time-code',
		'maxlength': 6,
		'placeholder': '123456'
	});
}

return view.extend({
	load() {
		return callAction('status');
	},

	showError(err) {
		ui.addNotification(null, E('p', {}, [
			_('The action failed.'), ' ', err.message
		]), 'error');
	},

	/*
	 * Show the settings of the given user again. Scroll to the top, as
	 * the form and error messages are there, while the user table of
	 * root is at the bottom.
	 */
	reload(username) {
		return callAction('status', {
			username: username
		}).then(L.bind(function(status) {
			dom.content(this.node, this.renderPage(status));
		}, this)).catch(L.bind(this.showError, this)).finally(function() {
			window.scrollTo(0, 0);
		});
	},

	/*
	 * Ask for a code of the existing key and run the given action
	 * with it. Used to replace and to remove the own key.
	 */
	askCurrentCode(status, title, onCode) {
		var input = codeInput();

		ui.showModal(title, [
			E('p', {}, [
				_('Enter the current 6-digit code of your existing OpenWrt entry in the authenticator app.'), ' ',
				_('This confirms that you still have access to the key.')
			]),
			E('p', {}, otpTypeInfo(status.type, status.step)),
			input,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, function() {
						return onCode(input.value.trim());
					})
				}, [ _('Continue') ])
			])
		]);

		input.focus();
	},

	handleGenerate(status, code) {
		var params = {
			username: status.username,
			type: document.getElementById('tfa-type').value,
			step: +(document.getElementById('tfa-step').value || 30)
		};

		if (code != null)
			params.code = code;

		return callAction('generate', params).then(L.bind(function(data) {
			ui.hideModal();

			if (data.stored)
				this.showStored(data);
			else
				this.showPending(data);
		}, this)).catch(L.bind(this.showError, this));
	},

	/* QR code, URL and secret key of a new key */
	renderKey(data) {
		var uri = otpAuthURI(data);

		return [
			E('div', { 'style': 'max-width:260px' }, [
				E(uqr.renderSVG(uri, { pixelSize: 4 }))
			]),
			E('p', {}, [ _('Secret key'), ': ', E('code', {}, data.key) ]),
			E('p', {}, [
				_('URL'), ': ',
				E('code', { 'style': 'word-break:break-all' }, uri)
			])
		];
	},

	/*
	 * Root has set up the key of another user, it is stored already.
	 * Show it, so it can be handed over to the user.
	 */
	showStored(data) {
		ui.showModal(_('Key stored'), [
			E('p', {}, _('The new key of the user %s is stored.').format(data.username)),
			E('p', {}, _('Give the QR code, the URL or the secret key to the user to add the key to the authenticator app.')),
			E('p', {}, _('The user needs a code from this key at the next login.')),
			...this.renderKey(data),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn',
					'click': ui.createHandlerFn(this, function() {
						ui.hideModal();
						return this.reload(data.username);
					})
				}, [ _('Close') ])
			])
		]);
	},

	/*
	 * Show the new key and ask for a code from it. The key is only
	 * stored after this code was accepted, so a key that was never
	 * added to the app can not lock the user out.
	 */
	showPending(data) {
		var input = codeInput();
		var step2 = [
			E('strong', {}, '2. '),
			_('The app now shows a new OpenWrt entry with a 6-digit code.'), ' ',
			...otpTypeInfo(data.type, data.step)
		];

		ui.showModal(_('Set up authenticator app'), [
			E('p', {}, [
				E('strong', {}, '1. '),
				_('Scan the QR code with the authenticator app on your phone.'), ' ',
				_('If scanning is not possible, add the secret key or the URL manually in the app.')
			]),
			...this.renderKey(data),
			E('p', {}, step2),
			E('p', {}, [
				E('strong', {}, '3. '),
				_('Enter the code of this new entry below and press Activate.'), ' ',
				_('Codes of older OpenWrt entries are not accepted.'), ' ',
				_('The key is only stored after the code was accepted.')
			]),
			input,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-positive',
					'click': ui.createHandlerFn(this, function() {
						return callAction('confirm', {
							username: data.username,
							code: input.value.trim()
						}).then(L.bind(function() {
							ui.hideModal();
							return this.reload(data.username);
						}, this)).catch(L.bind(this.showError, this));
					})
				}, [ _('Activate') ])
			])
		]);

		input.focus();
	},

	handleRemove(username, code) {
		var params = { username: username };

		if (code != null)
			params.code = code;

		return callAction('remove', params).then(L.bind(function() {
			ui.hideModal();
			return this.reload(username);
		}, this)).catch(L.bind(this.showError, this));
	},

	/* Root removes the key of another user without a code */
	confirmRemove(username) {
		ui.showModal(_('Remove key'), [
			E('p', {}, _('Remove the key of the user %s?').format(username)),
			E('p', {}, _('The user can log in without a code afterwards.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleRemove', username, null)
				}, [ _('Remove key') ])
			])
		]);
	},

	/*
	 * Root replaces the key of another user, the new key is stored
	 * right away
	 */
	confirmReplace(status) {
		ui.showModal(_('Generate new key'), [
			E('p', {}, _('Replace the key of the user %s?').format(status.username)),
			E('p', {}, _('The old key stops working right away.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleGenerate', status, null)
				}, [ _('Replace') ])
			])
		]);
	},

	/*
	 * List all users for root, with buttons to select a user and to
	 * remove the key of a user who lost access to the app.
	 */
	renderUsers(status) {
		var table = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [ _('User') ]),
				E('th', { 'class': 'th' }, [ _('Status') ]),
				E('th', { 'class': 'th cbi-section-actions' }, [ ' ' ])
			])
		]);
		var rows = (status.users || []).map(L.bind(function(user) {
			var state = _('No key');
			var selected = (user.username == status.username);
			var name = user.username;
			var actions = [
				E('button', {
					'class': 'btn cbi-button-edit',
					'disabled': selected || null,
					'click': ui.createHandlerFn(this, 'reload', user.username)
				}, [ _('Edit') ])
			];

			/* Mark the user whose settings are shown above */
			if (selected)
				name = E('strong', {}, user.username);

			if (user.configured) {
				if (user.type == 'hotp')
					state = _('HOTP (Counter-based)');
				else
					state = _('TOTP (Time-based)');

				if (!user.enabled)
					state = E('span', {}, [ state, ' ', _('(disabled)') ]);
			}

			if (user.configured && user.username != 'root') {
				actions.push(' ');
				actions.push(E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'confirmRemove', user.username)
				}, [ _('Remove key') ]));
			}

			return [ name, state, E('div', {}, actions) ];
		}, this));

		cbi_update_table(table, rows, E('em', {}, _('No users found.')));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Users')),
			table
		]);
	},

	renderPage(status) {
		var body = [];
		var typeSelect;
		var stepInput;
		var stepRow;
		var updateStepRow;
		var removeHandler;
		var generateHandler;

		body.push(E('h2', {}, _('Two-Factor Authentication')));
		body.push(E('div', { 'class': 'cbi-map-descr' }, [
			_('Settings for the user %s.').format(status.username)
		]));

		/*
		 * The page is also shown while 2FA is not active, so keys can be
		 * set up before. Tell the user that they are not used yet.
		 */
		if (!status.active) {
			body.push(E('div', { 'class': 'alert-message warning' }, [
				E('p', {}, [
					_('Two-factor authentication is not active.'), ' ',
					_('The plugins, the authentication plugins and the 2FA plugin must be enabled under System > Plugins.')
				]),
				E('p', {}, _('A configured key is not used at login until it is enabled.'))
			]));
		}

		typeSelect = E('select', { 'id': 'tfa-type', 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'totp', 'selected': (status.type != 'hotp') || null }, [ _('TOTP (Time-based)') ]),
			E('option', { 'value': 'hotp', 'selected': (status.type == 'hotp') || null }, [ _('HOTP (Counter-based)') ])
		]);

		stepInput = E('input', {
			'id': 'tfa-step',
			'type': 'number',
			'class': 'cbi-input-text',
			'min': 10,
			'max': 300,
			'value': status.step || 30
		});

		stepRow = E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, [ _('TOTP Time Step') ]),
			E('div', { 'class': 'cbi-value-field' }, [
				stepInput,
				E('div', { 'class': 'cbi-value-description' }, [
					_('Time step in seconds for TOTP. Default is 30 seconds.')
				])
			])
		]);

		/* The time step only applies to TOTP, hide it for HOTP */
		updateStepRow = function() {
			stepRow.style.display = (typeSelect.value == 'hotp') ? 'none' : '';
		};

		typeSelect.addEventListener('change', updateStepRow);
		updateStepRow();

		body.push(E('div', { 'class': 'cbi-section' }, [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ _('Status') ]),
				E('div', { 'class': 'cbi-value-field' }, this.renderState(status))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ _('OTP Type') ]),
				E('div', { 'class': 'cbi-value-field' }, [ typeSelect ])
			]),
			stepRow
		]));

		/*
		 * Replacing or removing the own key requires a code from it,
		 * root works on other users without their code.
		 */
		if (status.configured && status.self) {
			removeHandler = function() {
				this.askCurrentCode(status, _('Remove key'), L.bind(this.handleRemove, this, status.username));
			};
			generateHandler = function() {
				this.askCurrentCode(status, _('Generate new key'), L.bind(this.handleGenerate, this, status));
			};
		}
		else {
			removeHandler = function() {
				this.confirmRemove(status.username);
			};
			generateHandler = function() {
				if (status.configured)
					return this.confirmReplace(status);

				return this.handleGenerate(status, null);
			};
		}

		if (status.configured) {
			body.push(E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, removeHandler)
				}, [ _('Remove key') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleToggle', status)
				}, [ status.enabled ? _('Disable OTP') : _('Enable OTP') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, generateHandler)
				}, [ _('Generate new key') ])
			]));
		}
		else {
			body.push(E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, generateHandler)
				}, [ _('Generate new key') ])
			]));
		}

		if (status.root)
			body.push(this.renderUsers(status));

		return body;
	},

	/* Status text of the shown user: key configured and enabled */
	renderState(status) {
		if (!status.configured)
			return [ _('No key is configured.') ];

		if (!status.enabled)
			return [ _('A key is configured.'), ' ', _('OTP is disabled for this user.') ];

		return [ _('A key is configured.'), ' ', _('OTP is enabled for this user.') ];
	},

	/*
	 * Turn OTP on or off for the shown user. Turning it off for the own
	 * user requires a code from the key, like removing it.
	 */
	handleToggle(status) {
		var enable = !status.enabled;
		var run = L.bind(function(code) {
			var params = { username: status.username, enabled: enable };

			if (code != null)
				params.code = code;

			return callAction('enable', params).then(L.bind(function() {
				ui.hideModal();
				return this.reload(status.username);
			}, this)).catch(L.bind(this.showError, this));
		}, this);

		if (!enable && status.self)
			return this.askCurrentCode(status, _('Disable OTP'), run);

		return run(null);
	},

	render(status) {
		this.node = E('div', { 'class': 'cbi-map' }, this.renderPage(status));

		return this.node;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
