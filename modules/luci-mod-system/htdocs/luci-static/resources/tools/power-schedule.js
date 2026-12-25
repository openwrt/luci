'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require network';
'require fs';
'require form';

var DAY_MAP = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function parseHHMM(str) {
	var m = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(str || '');
	return m ? { hour: Number(m[1]), min: Number(m[2]) } : null;
}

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

var callValidateSchedule = rpc.declare({
	object: 'luci',
	method: 'validatePowerSchedule',
	params: [ 'schedules' ],
	expect: {}
});

return baseclass.extend({
	createScheduleForm: function() {
		var scheduleConflicts = {};
		var conflictSnapshots = {};

		var m = new form.Map('power_schedule', _('Recurring Power Schedule'),
			_('Automatically powers off the device on selected weekdays and programs the hardware RTC to wake it up. Managed entries are written to Scheduled Tasks (/etc/crontabs/root).'));

		var s = m.section(form.GridSection, 'schedule');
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

		var triggerRowValidation = function(sid) {
			var row = document.querySelector('.cbi-section-table-row[data-sid="' + sid + '"]');
			if (!row)
				return;

			var msg = scheduleConflicts[sid] || null;
			if (msg) {
				var snap = rowSnapshot(row);
				if (conflictSnapshots[sid] && conflictSnapshots[sid] !== snap) {
					delete scheduleConflicts[sid];
					delete conflictSnapshots[sid];
					msg = null;
				} else {
					conflictSnapshots[sid] = snap;
				}
			}

			row.title = msg || '';
			row.querySelectorAll('[data-name="poweroff_time"], [data-name="wakeup_time"]').forEach(function(cell) {
				cell.classList.toggle('cbi-input-invalid', Boolean(msg));
			});
		};

		var clearConflict = function(ev, section_id) {
			if (scheduleConflicts[section_id]) {
				delete scheduleConflicts[section_id];
				delete conflictSnapshots[section_id];
				triggerRowValidation(section_id);
			}
		};

		var collectSections = function(root) {
			return uci.sections('power_schedule', 'schedule').map(function(sec) {
				var row = (root || document).querySelector('.cbi-section-table-row[data-sid="' + sec['.name'] + '"]');
				var cb = row ? row.querySelector('input[type="checkbox"]') : null;
				return Object.assign({}, sec, {
					enabled: cb ? (cb.checked ? '1' : '0') : (sec.enabled || '1')
				});
			});
		};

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

		return {
			map: m,

			render: L.bind(function() {
				return m.render().then(L.bind(function(mapEl) {
					var table = mapEl.querySelector('.cbi-section-table');
					if (table) {
						new MutationObserver(L.bind(function() {
							var changed = Object.keys(scheduleConflicts).some(function(sid) {
								var row = table.querySelector('.cbi-section-table-row[data-sid="' + sid + '"]');
								return row && conflictSnapshots[sid] && conflictSnapshots[sid] !== rowSnapshot(row);
							});

							if (changed) {
								L.resolveDefault(m.parse(), null).then(L.bind(function() {
									return this.validateSchedules(collectSections(table));
								}, this)).then(function(res) {
									scheduleConflicts = res.valid ? {} : (res.conflicts || {});
									conflictSnapshots = {};
									s.cfgsections().forEach(triggerRowValidation);
								});
							} else {
								Object.keys(scheduleConflicts).forEach(triggerRowValidation);
							}
						}, this)).observe(table, { childList: true, subtree: true });
					}

					return mapEl;
				}, this));
			}, this),

			validateAndSave: L.bind(function(silent) {
				m.checkDepends();

				return m.parse().catch(function(err) {
					ui.showModal(_('Save error'), [
						E('p', {}, _('An error has occurred while trying to save the form: %s').format(err.message || err)),
						E('div', { 'class': 'right' }, [
							E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Dismiss'))
						])
					]);
					return Promise.reject(err);
				}).then(L.bind(function() {
					return this.validateSchedules(collectSections(document));
				}, this)).then(function(res) {
					scheduleConflicts = res.valid ? {} : (res.conflicts || {});
					conflictSnapshots = {};
					s.cfgsections().forEach(triggerRowValidation);

					if (!res.valid) {
						ui.addNotification(null, E('p', res.error), 'error');
						return Promise.reject(new Error(res.error));
					}

					return m.save(null, silent);
				});
			}, this),

			reset: function() {
				scheduleConflicts = {};
				conflictSnapshots = {};

				return m.reset().then(function() {
					s.cfgsections().forEach(triggerRowValidation);
				});
			}
		};
	},

	callPowerOff: function(opts) {
		var cancelAwait = this.awaitPowerOff({
			wakeDate: (opts.wakeDate instanceof Date) ? opts.wakeDate : null,
			wolEnabled: opts.wolEnabled,
			wakeMac: opts.wakeMac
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

	callPowerOffAt: function(epoch, opts) {
		var wakeDate = epoch > 0 ? new Date(epoch * 1000) : null;

		return L.resolveDefault(callGetWakealarm(), 0).then(L.bind(function(prev) {
			var prevEpoch = Number(prev || 0);
			var rollbackEpoch = this.parseWakeDate(prevEpoch) ? prevEpoch : 0;

			return callSetWakealarm(epoch).then(L.bind(function(res) {
				if (!res || res.result !== 0)
					throw new Error((res && res.error) ? res.error :
						(epoch > 0 ? _('Failed to set RTC wake-up alarm.') : _('Failed to clear RTC wake-up alarm.')));

				return this.callPowerOff(Object.assign({}, opts, { wakeDate: wakeDate })).catch(function(err) {
					return L.resolveDefault(callSetWakealarm(rollbackEpoch), null).then(function() {
						throw err;
					});
				});
			}, this));
		}, this));
	},

	confirmAndPowerOff: function(opts) {
		var wakeEpoch = opts.wakeEpoch,
		    wakeDate = (wakeEpoch !== null) ? this.parseWakeDate(wakeEpoch) : null;

		var modalText = wakeDate
			? _('The device will shut down and is scheduled to wake up again at %s.').format(wakeDate.toLocaleString())
			: _('The device will shut down. On hardware without power-off support, the device may reboot or remain powered in a halted state.');

		ui.showModal(_('Power Off Device'), [
			E('p', modalText),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-negative important',
					'click': L.bind(function() {
						var action = (wakeEpoch !== null)
							? this.callPowerOffAt(wakeEpoch, opts)
							: (opts.armedDate ? this.callPowerOffAt(0, opts) : this.callPowerOff(opts));

						action.catch(function(e) {
							ui.addNotification(null, E('p', e.message), 'error');
						});
					}, this)
				}, _('Proceed'))
			])
		]);
	},

	parseWakeDate: function(wakeEpoch) {
		wakeEpoch = Number(wakeEpoch || 0);
		return (Number.isSafeInteger(wakeEpoch) && wakeEpoch > Math.floor(Date.now() / 1000) && wakeEpoch <= 0x7fffffff)
			? new Date(wakeEpoch * 1000)
			: null;
	},

	formatDateTimeLocal: function(d) {
		return '%04d-%02d-%02dT%02d:%02d'.format(
			d.getFullYear(),
			d.getMonth() + 1,
			d.getDate(),
			d.getHours(),
			d.getMinutes()
		);
	},

	getNextScheduledWakeup: function(sections, now) {
		now = now || new Date();
		var minMs = now.getTime() + 60000,
		    next = null;

		for (var sec of sections || []) {
			if (sec.enabled === '0')
				continue;

			var poff = parseHHMM(sec.poweroff_time),
			    wake = parseHHMM(sec.wakeup_time);

			if (!poff || !wake)
				continue;

			var addDays = (wake.hour * 60 + wake.min <= poff.hour * 60 + poff.min) ? 1 : 0;

			for (var d of L.toArray(sec.days)) {
				var poffDay = DAY_MAP[String(d).toLowerCase()];
				if (poffDay === undefined)
					continue;

				var wakeDay = (poffDay + addDays) % 7,
				    dayDelta = (wakeDay - now.getDay() + 7) % 7,
				    cand = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayDelta, wake.hour, wake.min, 0, 0);

				if (cand.getTime() <= minMs)
					cand.setDate(cand.getDate() + 7);

				if (!next || cand < next)
					next = cand;
			}
		}

		return next;
	},

	validateSchedules: function(sections) {
		var clean = (sections || []).map(function(s) {
			return {
				'.name': s['.name'] || '',
				enabled: s.enabled || '1',
				days: L.toArray(s.days),
				poweroff_time: s.poweroff_time || '',
				wakeup_time: s.wakeup_time || ''
			};
		});

		return callValidateSchedule(clean).then(function(res) {
			if (res && res.valid === true)
				return { valid: true, error: null, conflicts: {} };

			var err = (res && res.error) ? res.error : _('Invalid or overlapping power schedules.');
			var conflicts = (res && typeof res.conflicts === 'object' && res.conflicts) ? res.conflicts : {};

			if (Object.keys(conflicts).length === 0) {
				var knownIds = new Set(clean.map(function(s) { return s['.name']; }));
				var matches = err.match(/"([^"]+)"/g) || [];
				matches.forEach(function(m) {
					var sid = m.slice(1, -1);
					if (knownIds.has(sid))
						conflicts[sid] = err;
				});
			}

			return {
				valid: false,
				error: err,
				conflicts: conflicts
			};
		});
	},

	getPowerOffInfo: function() {
		return Promise.all([
			L.resolveDefault(callGetWakealarm(), 0),
			L.resolveDefault(uci.load('network'), null),
			L.resolveDefault(network.getDevices(), {})
		]).then(L.bind(function(data) {
			var wakeDate = this.parseWakeDate(data[0]),
			    devices = Object.values(data[2] || {}),
			    wolEnabled = uci.sections('network', 'device').some(function(d) {
			    	return L.toArray(d.wol).includes('g');
			    }),
			    wolSelectedDev = null,
			    wolSupportedDev = null,
			    wakeMac = null;

			for (var dev of devices) {
				var name = dev.getName();
				var wolInfo = (name && name !== 'lo' && !dev.isBridge() && dev.getWOL) ? dev.getWOL() : null;
				if (!wolInfo)
					continue;

				if (wolInfo.supported.includes('g') && !wolSupportedDev)
					wolSupportedDev = dev;

				if (wolInfo.selected.includes('g')) {
					wolEnabled = true;
					if (!wolSelectedDev)
						wolSelectedDev = dev;
				}
			}

			var targetDev = wolSelectedDev || wolSupportedDev;
			if (targetDev) {
				var mac = targetDev.getMAC();
				if (mac && mac !== '00:00:00:00:00:00')
					wakeMac = mac;
			}

			return {
				wakeDate: wakeDate,
				wolSupported: Boolean(wolSupportedDev || wolEnabled),
				wolEnabled: wolEnabled,
				wakeMac: wakeMac,
				wakeIfname: targetDev ? targetDev.getName() : null
			};
		}, this));
	},

	awaitPowerOff: function(opts) {
		opts = opts || {};
		var cancelled = false;
		var pendingTimer = null;
		var deadline = Date.now() + 60000;
		var consecutiveFailures = 0;
		var wakeDate = opts.wakeDate || null;
		var wolEnabled = Boolean(opts.wolEnabled);
		var wakeMac = opts.wakeMac || null;

		ui.showModal(_('Powering off…'), [
			E('p', { 'class': 'spinning' }, _('Shutting down the operating system…'))
		]);

		var showPoweredOff = function() {
			if (cancelled)
				return;

			var msg = wakeDate
				? _('The device has shut down and is now unreachable. It is scheduled to wake up at %s; this web interface will remain offline until then.').format(wakeDate.toLocaleString())
				: _('The device has shut down and is now unreachable. This web interface will remain offline until the device is powered back on.');

			var modalContent = [ E('p', msg) ];

			if (wolEnabled) {
				var macArg = wakeMac || '&lt;MAC&gt;',
				    wolCmd = E('code', {}, 'wakeonlan ' + macArg).outerHTML,
				    ewCmd = E('code', {}, 'etherwake ' + macArg).outerHTML;

				modalContent.push(E('p', {},
					_('To power the device back on remotely, send a magic packet to %s (e.g. %s or %s).')
						.format(wakeMac || _('its MAC address'), wolCmd, ewCmd)));
			}

			ui.showModal(_('Powered off'), [
				E('div', { 'class': 'alert-message notice' }, modalContent)
			]);
		};

		var check = function() {
			if (cancelled)
				return;

			if (Date.now() >= deadline) {
				ui.showModal(_('Power off initiated'), [
					E('p', _('The shutdown command was sent, but the device is still reachable or did not power off completely.'))
				]);
				return;
			}

			var ctrl = new AbortController(),
			    timer = window.setTimeout(function() { ctrl.abort(); }, 2000);

			fetch(window.location.pathname, {
				method: 'HEAD',
				cache: 'no-store',
				credentials: 'same-origin',
				signal: ctrl.signal
			}).then(function(res) {
				window.clearTimeout(timer);
				if (cancelled)
					return;
				if (res.status >= 500)
					throw new Error('HTTP ' + res.status);

				consecutiveFailures = 0;
				pendingTimer = window.setTimeout(check, 1500);
			}).catch(function() {
				window.clearTimeout(timer);
				if (cancelled)
					return;
				if (++consecutiveFailures >= 3)
					showPoweredOff();
				else
					pendingTimer = window.setTimeout(check, 1500);
			});
		};

		pendingTimer = window.setTimeout(check, 1500);

		return function cancel() {
			cancelled = true;
			if (pendingTimer !== null)
				window.clearTimeout(pendingTimer);
		};
	}
});
