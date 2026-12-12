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
		    msgEl = null;

		var closeBanner = function() {
			if (banner) {
				banner.remove();
				banner = null;
				msgEl = null;
			}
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
				return callGetPoweroffStatus().then(function(st) {
					if (!st || !st.pending) {
						closeBanner();
						return;
					}

					var rem = Math.max(0, st.remaining || 0),
					    mins = Math.ceil(rem / 60),
					    msg = rem >= 60
					    	? N_(mins, 'The system is scheduled to power off in %d minute.', 'The system is scheduled to power off in %d minutes.').format(mins)
					    	: N_(rem, 'The system is scheduled to power off in %d second.', 'The system is scheduled to power off in %d seconds.').format(rem);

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
										closeBanner();
										ui.addNotification(null, E('p', _('Scheduled power off postponed by 15 minutes.')), 'info');
									});
								})
							}, _('Postpone 15 min')),
							' ',
							E('button', {
								'class': 'btn cbi-button-negative',
								'click': ui.createHandlerFn(this, function() {
									return callCancelPoweroff().then(function() {
										closeBanner();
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
