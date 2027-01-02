'use strict';
'require view';
'require rpc';
'require ui';
'require uci';
'require fs';
'require tools.power-schedule as powerSchedule';

var callReboot = rpc.declare({
	object: 'system',
	method: 'reboot',
	expect: { result: 0 }
});

return view.extend({
	load: function() {
		return Promise.all([
			uci.changes(),
			L.resolveDefault(fs.lstat('/sbin/poweroff'), null),
			powerSchedule.getPowerOffInfo(),
			L.resolveDefault(uci.load('power_schedule'), null)
		]);
	},

	render: function(data) {
		var changes = data[0],
		    poweroffSupported = data[1] != null,
		    wakealarmSupported = L.hasSystemFeature('rtc_wakealarm'),
		    powerInfo = data[2],
		    armedDate = powerInfo.wakeDate,
		    wolSupported = powerInfo.wolSupported,
		    wolEnabled = powerInfo.wolEnabled,
		    wakeMac = powerInfo.wakeMac,
		    wakeIfname = powerInfo.wakeIfname;

		var body = E([
			E('h2', _('Reboot')),
			E('p', {}, _('Reboots the operating system of your device'))
		]);

		this.unsavedWarning = E('p', {
			'class': 'alert-message warning',
			'style': (changes && Object.keys(changes).length) ? '' : 'display:none'
		}, _('Warning: There are unsaved changes that will get lost on reboot!'));

		body.appendChild(this.unsavedWarning);

		body.appendChild(E('hr'));
		body.appendChild(E('button', {
			'class': 'cbi-button cbi-button-action important',
			'click': ui.createHandlerFn(this, 'handleReboot')
		}, _('Perform reboot')));

		var finishWithoutForm = L.bind(function() {
			this.map = null;
			this.handleSaveApply = null;
			this.handleSave = null;
			this.handleReset = null;
			return body;
		}, this);

		if (!poweroffSupported)
			return finishWithoutForm();

		body.appendChild(E('hr'));
		body.appendChild(E('h2', _('Power Off')));
		body.appendChild(E('p', {}, _('Shuts down the operating system and powers off the device.')));

		if (armedDate) {
			body.appendChild(E('p', { 'class': 'alert-message notice' },
				_('An RTC wake-up alarm is currently scheduled for %s.').format(armedDate.toLocaleString())));
		}

		this.armedDate = armedDate;
		this.wolEnabled = wolSupported && wolEnabled;
		this.wolWakeMac = wakeMac;

		if (this.wolEnabled) {
			body.appendChild(E('p', { 'class': 'alert-message notice' },
				_('Wake-on-LAN (Magic Packet) is enabled.')));
		}

		if (wolSupported && !wolEnabled) {
			var ifCode = E('code', {}, wakeIfname || 'eth0').outerHTML,
			    devLink = E('a', { 'href': L.url('admin', 'network', 'network') }, _('Network → Interfaces → Devices')).outerHTML;

			body.appendChild(E('p', { 'class': 'alert-message warning' },
				_('Wake-on-LAN is supported by this device but currently disabled. To wake the device remotely after power-off, enable Magic Packet (\'g\') for %s under %s before shutting down.')
					.format(ifCode, devLink)));
		}

		body.appendChild(E('hr'));

		var wakeMode = 'off',
		    wakeInput = null;

		this.refreshScheduleOption = null;

		if (wakealarmSupported) {
			var minDate = new Date(Date.now() + 60000),
			    nextScheduled = powerSchedule.getNextScheduledWakeup(uci.sections('power_schedule', 'schedule'));

			wakeMode = armedDate ? 'at' : (nextScheduled ? 'schedule' : 'off');

			wakeInput = E('input', {
				'type': 'datetime-local',
				'class': 'cbi-input-text',
				'min': powerSchedule.formatDateTimeLocal(minDate),
				'value': armedDate ? powerSchedule.formatDateTimeLocal(armedDate) : '',
				'disabled': wakeMode === 'at' ? null : '',
				'required': wakeMode === 'at' ? '' : null
			});

			var makeRadio = function(value, id, label, extra, disabled) {
				var el = E('input', {
					'type': 'radio',
					'name': 'rtc-wakeup-mode',
					'id': id,
					'value': value,
					'checked': wakeMode === value ? '' : null,
					'disabled': disabled ? '' : null
				});

				el.addEventListener('change', function() {
					if (!el.checked)
						return;

					wakeMode = value;
					wakeInput.disabled = (wakeMode !== 'at');
					wakeInput.required = (wakeMode === 'at');

					if (wakeMode === 'at') {
						if (!wakeInput.value) {
							var now = powerSchedule.formatDateTimeLocal(new Date(Date.now() + 60000));
							wakeInput.min = now;
							wakeInput.value = now;
						}
						wakeInput.focus();
					}
				});

				var nodes = [ el, ' ', E('label', { 'for': id }, label) ];
				if (extra)
					nodes.push(' ', extra);

				return E('p', {}, nodes);
			};

			var formatScheduleLabel = function(dt) {
				return dt
					? _('Power off and wake up according to schedule (%s)').format(powerSchedule.formatDateTimeLocal(dt).replace('T', ' '))
					: _('Power off and wake up according to schedule (no enabled schedule)');
			};

			var schedRow = makeRadio('schedule', 'rtc-wakeup-schedule', formatScheduleLabel(nextScheduled), null, !nextScheduled),
			    schedRadio = schedRow.querySelector('input'),
			    schedLabel = schedRow.querySelector('label');

			this.refreshScheduleOption = function() {
				var next = powerSchedule.getNextScheduledWakeup(uci.sections('power_schedule', 'schedule')),
				    wasDisabled = schedRadio.disabled;
				schedLabel.textContent = formatScheduleLabel(next);
				schedRadio.disabled = !next;
				if (!next && wakeMode === 'schedule') {
					wakeMode = 'off';
					var offRadio = body.querySelector('#rtc-wakeup-off');
					if (offRadio)
						offRadio.checked = true;
				}
				else if (next && wasDisabled && wakeMode === 'off' && !armedDate) {
					wakeMode = 'schedule';
					schedRadio.checked = true;
				}
			};

			body.appendChild(E('div', { 'class': 'cbi-value-field' }, [
				makeRadio('off', 'rtc-wakeup-off', _('Power off and stay off')),
				schedRow,
				makeRadio('at', 'rtc-wakeup-at', _('Power off and wake up at'), wakeInput)
			]));
		}

		body.appendChild(E('p', {}, [
			E('button', {
				'class': 'cbi-button cbi-button-negative important',
				'click': L.bind(function(ev) {
					return this.handlePowerOff(wakeMode, wakeInput, ev);
				}, this)
			}, _('Perform power off...'))
		]));

		if (!wakealarmSupported)
			return finishWithoutForm();

		body.appendChild(E('hr'));
		this.scheduleForm = powerSchedule.createScheduleForm();
		this.map = this.scheduleForm.map;

		return this.scheduleForm.render().then(function(mapEl) {
			body.appendChild(mapEl);
			return body;
		});
	},

	handlePowerOff: function(wakeMode, wakeInput, ev) {
		var wakeEpoch = null;

		if (wakeMode === 'at' || wakeMode === 'schedule') {
			var targetMs = NaN,
			    errMsg = _('Please select a valid future wake-up date and time.');

			if (wakeMode === 'at') {
				wakeInput.min = powerSchedule.formatDateTimeLocal(new Date(Date.now() + 60000));
				if (!wakeInput.reportValidity())
					return;

				targetMs = Date.parse(wakeInput.value);
			} else {
				var next = powerSchedule.getNextScheduledWakeup(uci.sections('power_schedule', 'schedule'));
				targetMs = next ? next.getTime() : NaN;
				errMsg = _('No upcoming scheduled wake-up time is available.');
			}

			wakeEpoch = Number.isFinite(targetMs) ? Math.floor(targetMs / 1000) : 0;

			if (!powerSchedule.parseWakeDate(wakeEpoch)) {
				ui.addNotification(null, E('p', errMsg), 'error');
				return;
			}
		}

		powerSchedule.confirmAndPowerOff({
			wakeEpoch: wakeEpoch,
			armedDate: this.armedDate,
			wolEnabled: this.wolEnabled,
			wakeMac: this.wolWakeMac
		});
	},

	handleReboot: function(ev) {
		return callReboot().then(function(res) {
			if (res != 0) {
				ui.addNotification(null, E('p', _('The reboot command failed with code %d').format(res)));
				L.raise('Error', 'Reboot failed');
			}

			ui.showModal(_('Rebooting…'), [
				E('p', { 'class': 'spinning' }, _('Waiting for device...'))
			]);

			window.setTimeout(function() {
				ui.showModal(_('Rebooting…'), [
					E('p', { 'class': 'spinning alert-message warning' },
						_('Device unreachable! Still waiting for device...'))
				]);
			}, 150000);

			ui.awaitReconnect();
		})
		.catch(function(e) { ui.addNotification(null, E('p', e.message)) });
	},

	refreshUnsavedWarning: function() {
		if (!this.unsavedWarning)
			return Promise.resolve();

		return uci.changes().then(L.bind(function(c) {
			this.unsavedWarning.style.display = (c && Object.keys(c).length) ? '' : 'none';
		}, this));
	},

	saveValidatedMap: function(silent) {
		if (!this.scheduleForm)
			return Promise.resolve();

		return this.scheduleForm.validateAndSave(silent).then(L.bind(function() {
			if (this.refreshScheduleOption)
				this.refreshScheduleOption();
			return this.refreshUnsavedWarning();
		}, this));
	},

	handleReset: function(ev) {
		if (!this.scheduleForm)
			return null;

		return this.scheduleForm.reset().then(L.bind(function() {
			if (this.refreshScheduleOption)
				this.refreshScheduleOption();
			return this.refreshUnsavedWarning();
		}, this));
	},

	handleSaveApply: function(ev, mode) {
		return this.saveValidatedMap(true).then(L.bind(function() {
			return ui.changes.apply(mode == '0');
		}, this)).then(L.bind(function() {
			return this.refreshUnsavedWarning();
		}, this)).catch(function() {});
	},

	handleSave: function(ev) {
		return this.saveValidatedMap(false).catch(function() {});
	},

	addFooter: function() {
		return this.map ? this.super('addFooter', arguments) : E([]);
	}
});
