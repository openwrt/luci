'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require poll';

var callSessionAccess = rpc.declare({
	object: 'session',
	method: 'access',
	params: [ 'scope', 'object', 'function' ],
	expect: { access: false }
});

var callGetPoweroffStatus = rpc.declare({
	object: 'luci',
	method: 'getPoweroffStatus'
});

var callCancelPoweroff = rpc.declare({
	object: 'luci',
	method: 'cancelPoweroff'
});

var callPostponePoweroff = rpc.declare({
	object: 'luci',
	method: 'postponePoweroff',
	params: [ 'delay' ]
});

return baseclass.extend({
	__init__: function() {
		if (!L.hasSystemFeature('rtc_wakealarm'))
			return;

		var banner = null,
		    msgEl = null,
		    tickTimer = null,
		    targetEnd = null,
		    powerOffInfo = null,
		    powerSchedulePromise = null,
		    infoLoading = false,
		    awaitStarted = false;

		var loadPowerSchedule = function() {
			if (!powerSchedulePromise)
				powerSchedulePromise = L.resolveDefault(L.require('tools.power-schedule'), null);

			return powerSchedulePromise;
		};

		var formatCountdown = function(rem) {
			var mins = Math.ceil(rem / 60);
			return rem >= 60
				? N_(mins, 'The system is scheduled to power off in %d minute.', 'The system is scheduled to power off in %d minutes.').format(mins)
				: N_(rem, 'The system is scheduled to power off in %d second.', 'The system is scheduled to power off in %d seconds.').format(rem);
		};

		var clearTickTimer = function() {
			if (tickTimer !== null) {
				window.clearTimeout(tickTimer);
				tickTimer = null;
			}
		};

		var closeBanner = function() {
			if (banner) {
				banner.remove();
				banner = null;
				msgEl = null;
			}
		};

		var triggerAwaitPowerOff = function() {
			if (awaitStarted)
				return;

			awaitStarted = true;
			clearTickTimer();
			closeBanner();
			loadPowerSchedule().then(function(powerSchedule) {
				if (powerSchedule) {
					powerSchedule.awaitPowerOff(powerOffInfo || {});
					return;
				}

				ui.addNotification(
					_('Scheduled Power Off'),
					E('p', _('The system is powering off, but status monitoring could not be loaded. Check the device to confirm it has powered off.')),
					'warning'
				);
			});
		};

		var scheduleTick = function() {
			clearTickTimer();
			if (targetEnd === null || awaitStarted)
				return;

			var msLeft = targetEnd - Date.now();
			if (msLeft <= 60000)
				tickTimer = window.setTimeout(updateCountdown, Math.max(0, msLeft % 1000) || 1000);
		};

		var updateCountdown = function() {
			if (targetEnd === null || awaitStarted)
				return;

			var rem = Math.max(0, Math.ceil((targetEnd - Date.now()) / 1000));
			if (rem === 0) {
				triggerAwaitPowerOff();
				return;
			}

			if (msgEl)
				msgEl.textContent = formatCountdown(rem);

			scheduleTick();
		};

		var resetCountdown = function(clearInfo) {
			clearTickTimer();
			targetEnd = null;
			if (clearInfo)
				powerOffInfo = null;
			closeBanner();
		};

		/* Only poll if power_schedule has at least one enabled schedule */
		Promise.all([
			uci.load('power_schedule'),
			callSessionAccess('ubus', 'luci', 'cancelPoweroff')
		]).then(function(res) {
			var canWrite = res[1] === true;
			var hasEnabled = uci.sections('power_schedule', 'schedule').some(function(s) {
				return s.enabled !== '0';
			});

			if (!hasEnabled)
				return;

			poll.add(function() {
				if (awaitStarted)
					return;

				return callGetPoweroffStatus().then(function(st) {
					if (!st || !st.pending) {
						resetCountdown(false);
						return;
					}

					var rem = Math.max(0, st.remaining || 0),
					    msg = formatCountdown(rem);

					targetEnd = Date.now() + rem * 1000;

					if (rem <= 30 && !infoLoading && !powerOffInfo) {
						infoLoading = true;
						loadPowerSchedule().then(function(powerSchedule) {
							return powerSchedule ? L.resolveDefault(powerSchedule.getPowerOffInfo(), null) : null;
						}).then(function(info) {
							powerOffInfo = info;
							infoLoading = false;
						});
					}

					if (rem === 0) {
						triggerAwaitPowerOff();
						return;
					}

					if (rem <= 60)
						scheduleTick();
					else
						clearTickTimer();

					if (msgEl) {
						msgEl.textContent = msg;
						return;
					}

					msgEl = E('p', {}, msg);

					var content = [ msgEl ];
					if (canWrite) {
						content.push(E('div', { 'class': 'right' }, [
							E('button', {
								'class': 'btn cbi-button-neutral',
								'click': ui.createHandlerFn(this, function() {
									return callPostponePoweroff(900).then(function() {
										resetCountdown(true);
										ui.addNotification(null, E('p', _('Scheduled power off postponed by 15 minutes.')), 'info');
									});
								})
							}, _('Postpone 15 min')),
							' ',
							E('button', {
								'class': 'btn cbi-button-negative',
								'click': ui.createHandlerFn(this, function() {
									return callCancelPoweroff().then(function() {
										resetCountdown(true);
										ui.addNotification(null, E('p', _('Scheduled power off cancelled.')), 'info');
									});
								})
							}, _('Cancel Power Off'))
						]));
					}

					banner = ui.addNotification(
						_('Scheduled Power Off'),
						E('div', {}, content),
						'warning'
					);
				}.bind(this));
			}.bind(this), 5);
		}.bind(this)).catch(function() {
			/* Ignore if power_schedule config does not exist or read permission is denied */
		});
	}
});
