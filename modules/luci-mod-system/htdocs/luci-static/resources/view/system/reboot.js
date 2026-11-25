'use strict';
'require view';
'require form';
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

var callGetWakealarm = rpc.declare({
	object: 'luci',
	method: 'getWakealarm',
	expect: { wakealarm: 0 }
});

var callSetWakealarm = rpc.declare({
	object: 'luci',
	method: 'setWakealarm',
	params: [ 'epoch' ]
});

return view.extend({
	load: function() {
		return Promise.all([
			uci.changes(),
			L.resolveDefault(fs.lstat('/sbin/poweroff'), null),
			powerSchedule.getPowerOffInfo()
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

			var scheduleLabel = nextScheduled
				? _('Power off and wake up according to schedule (%s)').format(powerSchedule.formatDateTimeLocal(nextScheduled).replace('T', ' '))
				: _('Power off and wake up according to schedule (no enabled schedule)');

			body.appendChild(E('div', { 'class': 'cbi-value-field' }, [
				makeRadio('off', 'rtc-wakeup-off', _('Power off and stay off')),
				makeRadio('schedule', 'rtc-wakeup-schedule', scheduleLabel, null, !nextScheduled),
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
		var m = new form.Map('power_schedule', _('Recurring Power Schedule'),
			_('Automatically powers off the device on selected weekdays and programs the hardware RTC to wake it up. Managed entries are written to Scheduled Tasks (/etc/crontabs/root).'));

		var s = m.section(form.GridSection, 'schedule');
		this.scheduleSection = s;
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;

		var validateTime = function(section_id, value) {
			if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
				return _('Expecting valid 24-hour time (HH:MM)');
			return true;
		};

		var rowSnapshot = function(row) {
			return ['days', 'poweroff_time', 'wakeup_time'].map(function(name) {
				var cell = row.querySelector('[data-name="' + name + '"]');
				return cell ? cell.textContent.trim() : '';
			}).join('|');
		};

		var triggerRowValidation = L.bind(function(sid) {
			var row = document.querySelector('.cbi-section-table-row[data-sid="' + sid + '"]');
			if (!row)
				return;

			var msg = this.scheduleConflicts ? this.scheduleConflicts[sid] : null;
			if (msg) {
				var snap = rowSnapshot(row);
				if (this.conflictSnapshots && this.conflictSnapshots[sid] && this.conflictSnapshots[sid] !== snap) {
					delete this.scheduleConflicts[sid];
					delete this.conflictSnapshots[sid];
					msg = null;
				} else {
					this.conflictSnapshots = this.conflictSnapshots || {};
					this.conflictSnapshots[sid] = snap;
				}
			}

			row.title = msg || '';
			row.querySelectorAll('[data-name="poweroff_time"], [data-name="wakeup_time"]').forEach(function(cell) {
				cell.classList.toggle('cbi-input-invalid', Boolean(msg));
			});
		}, this);
		this.triggerRowValidation = triggerRowValidation;

		var clearConflict = L.bind(function(ev, section_id) {
			if (this.scheduleConflicts && this.scheduleConflicts[section_id]) {
				delete this.scheduleConflicts[section_id];
				if (this.conflictSnapshots)
					delete this.conflictSnapshots[section_id];
				triggerRowValidation(section_id);
			}
		}, this);

		var o;

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.default = '1';
		o.editable = true;
		o.onchange = clearConflict;

		o = s.option(form.MultiValue, 'days', _('Weekdays'));
		o.value('mon', _('Monday'));
		o.value('tue', _('Tuesday'));
		o.value('wed', _('Wednesday'));
		o.value('thu', _('Thursday'));
		o.value('fri', _('Friday'));
		o.value('sat', _('Saturday'));
		o.value('sun', _('Sunday'));
		o.rmempty = false;

		o = s.option(form.Value, 'poweroff_time', _('Power off time'));
		o.placeholder = '23:00';
		o.validate = validateTime;
		o.rmempty = false;

		o = s.option(form.Value, 'wakeup_time', _('Wake-up time'));
		o.placeholder = '06:30';
		o.validate = validateTime;
		o.rmempty = false;

		o = s.option(form.Value, 'grace_period', _('Grace period (s)'));
		o.datatype = 'uinteger';
		o.placeholder = '60';
		o.rmempty = true;

		this.map = m;

		return m.render().then(L.bind(function(mapEl) {
			var table = mapEl.querySelector('.cbi-section-table');
			if (table) {
				new MutationObserver(L.bind(function() {
					var changed = false;
					Object.keys(this.scheduleConflicts || {}).forEach(L.bind(function(sid) {
						var row = table.querySelector('.cbi-section-table-row[data-sid="' + sid + '"]');
						if (row && this.conflictSnapshots && this.conflictSnapshots[sid] && this.conflictSnapshots[sid] !== rowSnapshot(row))
							changed = true;
					}, this));

					if (changed) {
						var sections = uci.sections('power_schedule', 'schedule').map(function(sec) {
							var row = table.querySelector('.cbi-section-table-row[data-sid="' + sec['.name'] + '"]');
							var cb = row ? row.querySelector('input[type="checkbox"]') : null;
							return Object.assign({}, sec, {
								enabled: cb ? (cb.checked ? '1' : '0') : (sec.enabled || '1')
							});
						});

						powerSchedule.validateSchedules(sections).then(L.bind(function(res) {
							this.scheduleConflicts = res.valid ? {} : (res.conflicts || {});
							this.conflictSnapshots = {};
							if (this.scheduleSection && this.triggerRowValidation)
								this.scheduleSection.cfgsections().forEach(this.triggerRowValidation);
						}, this));
					} else {
						Object.keys(this.scheduleConflicts || {}).forEach(triggerRowValidation);
					}
				}, this)).observe(table, { childList: true, subtree: true });
			}

			body.appendChild(mapEl);
			return body;
		}, this));
	},

	callPowerOff: function(wakeDate) {
		var cancelAwait = powerSchedule.awaitPowerOff({
			wakeDate: (wakeDate instanceof Date) ? wakeDate : null,
			wolEnabled: this.wolEnabled,
			wakeMac: this.wolWakeMac
		});

		return fs.exec('/sbin/poweroff').then(function(res) {
			if (res && res.code !== 0)
				throw new Error(_('Power off command failed with exit code %d.').format(res.code));
		}).catch(function(err) {
			cancelAwait();
			ui.hideModal();
			throw err;
		});
	},

	callPowerOffAt: function(epoch) {
		var wakeDate = epoch > 0 ? new Date(epoch * 1000) : null;

		return L.resolveDefault(callGetWakealarm(), 0).then(L.bind(function(prev) {
			var prevEpoch = Number(prev || 0);
			var rollbackEpoch = powerSchedule.parseWakeDate(prevEpoch) ? prevEpoch : 0;

			return callSetWakealarm(epoch).then(L.bind(function(res) {
				if (!res || res.result !== 0)
					throw new Error((res && res.error) ? res.error :
						(epoch > 0 ? _('Failed to set RTC wake-up alarm.') : _('Failed to clear RTC wake-up alarm.')));

				return this.callPowerOff(wakeDate).catch(function(err) {
					return L.resolveDefault(callSetWakealarm(rollbackEpoch), null).then(function() {
						throw err;
					});
				});
			}, this));
		}, this));
	},

	handlePowerOff: function(wakeMode, wakeInput, ev) {
		var wakeEpoch = null,
		    wakeDate = null;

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
			wakeDate = powerSchedule.parseWakeDate(wakeEpoch);

			if (!wakeDate) {
				ui.addNotification(null, E('p', errMsg), 'error');
				return;
			}
		}

		var modalText = wakeDate
			? _('The device will shut down and is scheduled to wake up again at %s.').format(wakeDate.toLocaleString())
			: _('The device will shut down. On hardware without power-off support, the device may reboot or remain powered in a halted state.');

		ui.showModal(_('Power Off Device'), [
			E('p', modalText),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn',
					'click': ui.hideModal
				}, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-negative important',
					'click': L.bind(function() {
						var action = (wakeEpoch !== null)
							? this.callPowerOffAt(wakeEpoch)
							: (this.armedDate ? this.callPowerOffAt(0) : this.callPowerOff(null));

						action.catch(function(e) {
							ui.addNotification(null, E('p', e.message), 'error');
						});
					}, this)
				}, _('Proceed'))
			])
		]);
	},

	handleReboot: function(ev) {
		return callReboot().then(function(res) {
			if (res != 0) {
				L.ui.addNotification(null, E('p', _('The reboot command failed with code %d').format(res)));
				L.raise('Error', 'Reboot failed');
			}

			L.ui.showModal(_('Rebooting…'), [
				E('p', { 'class': 'spinning' }, _('Waiting for device...'))
			]);

			window.setTimeout(function() {
				L.ui.showModal(_('Rebooting…'), [
					E('p', { 'class': 'spinning alert-message warning' },
						_('Device unreachable! Still waiting for device...'))
				]);
			}, 150000);

			L.ui.awaitReconnect();
		})
		.catch(function(e) { L.ui.addNotification(null, E('p', e.message)) });
	},

	refreshUnsavedWarning: function() {
		if (!this.unsavedWarning)
			return Promise.resolve();

		return uci.changes().then(L.bind(function(c) {
			this.unsavedWarning.style.display = (c && Object.keys(c).length) ? '' : 'none';
		}, this));
	},

	saveValidatedMap: function(silent) {
		if (!this.map)
			return Promise.resolve();

		this.map.checkDepends();

		return this.map.parse().catch(L.bind(function(err) {
			ui.showModal(_('Save error'), [
				E('p', {}, _('An error has occurred while trying to save the form: %s').format(err.message || err)),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn',
						'click': ui.hideModal
					}, _('Dismiss'))
				])
			]);
			return Promise.reject(err);
		}, this)).then(L.bind(function() {
			var sections = uci.sections('power_schedule', 'schedule').map(function(sec) {
				var row = document.querySelector('.cbi-section-table-row[data-sid="' + sec['.name'] + '"]');
				var cb = row ? row.querySelector('input[type="checkbox"]') : null;
				return Object.assign({}, sec, {
					enabled: cb ? (cb.checked ? '1' : '0') : (sec.enabled || '1')
				});
			});

			return powerSchedule.validateSchedules(sections);
		}, this)).then(L.bind(function(res) {
			this.scheduleConflicts = res.valid ? {} : (res.conflicts || {});
			this.conflictSnapshots = {};

			if (this.scheduleSection && this.triggerRowValidation)
				this.scheduleSection.cfgsections().forEach(this.triggerRowValidation);

			if (!res.valid) {
				ui.addNotification(null, E('p', res.error), 'error');
				return Promise.reject(new Error(res.error));
			}

			return this.map.save(null, silent);
		}, this)).then(L.bind(function() {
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

	handleReset: function(ev) {
		this.scheduleConflicts = {};
		this.conflictSnapshots = {};

		if (!this.map)
			return null;

		return this.map.reset().then(L.bind(function() {
			if (this.scheduleSection && this.triggerRowValidation)
				this.scheduleSection.cfgsections().forEach(this.triggerRowValidation);

			return this.refreshUnsavedWarning();
		}, this));
	},

	addFooter: function() {
		return this.map ? this.super('addFooter', arguments) : E([]);
	}
});
