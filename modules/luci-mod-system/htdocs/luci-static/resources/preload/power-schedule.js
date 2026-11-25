'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require poll';

var callGetPoweroffStatus = rpc.declare({
	object: 'luci',
	method: 'getPoweroffStatus',
	expect: { '': {} }
});

var callCancelPoweroff = rpc.declare({
	object: 'luci',
	method: 'cancelPoweroff',
	expect: { '': {} }
});

var callPostponePoweroff = rpc.declare({
	object: 'luci',
	method: 'postponePoweroff',
	params: [ 'delay' ],
	expect: { '': {} }
});

return baseclass.extend({
	__init__: function() {
		if (!L.hasSystemFeature('rtc_wakealarm'))
			return;

		var banner = null;

		/* Only poll if power_schedule has at least one enabled schedule */
		uci.load('power_schedule').then(function() {
			var sections = uci.sections('power_schedule', 'schedule');
			var hasEnabled = sections.some(function(s) { return s.enabled !== '0'; });
			if (!hasEnabled)
				return;

			poll.add(function() {
				return callGetPoweroffStatus().then(function(st) {
					if (st && st.pending) {
						var rem = Math.max(0, st.remaining || 0);
						var msg = rem >= 60
							? N_(Math.ceil(rem / 60), 'The system is scheduled to power off in %d minute.', 'The system is scheduled to power off in %d minutes.').format(Math.ceil(rem / 60))
							: N_(rem, 'The system is scheduled to power off in %d second.', 'The system is scheduled to power off in %d seconds.').format(rem);

						if (!banner) {
							banner = ui.addNotification(
								_('Scheduled Power Off'),
								E('div', {}, [
									E('p', { 'id': 'luci-poweroff-msg' }, msg),
									E('div', { 'class': 'right' }, [
										E('button', {
											'class': 'btn cbi-button-neutral',
											'click': ui.createHandlerFn(this, function() {
												return callPostponePoweroff(900).then(function() {
													ui.addNotification(null, E('p', _('Scheduled power off postponed by 15 minutes.')), 'info');
												});
											})
										}, _('Postpone 15 min')),
										' ',
										E('button', {
											'class': 'btn cbi-button-negative',
											'click': ui.createHandlerFn(this, function() {
												return callCancelPoweroff().then(function() {
													if (banner) {
														banner.remove();
														banner = null;
													}
													ui.addNotification(null, E('p', _('Scheduled power off cancelled.')), 'info');
												});
											})
										}, _('Cancel Power Off'))
									])
								]),
								'warning'
							);
						} else {
							var el = banner.querySelector('#luci-poweroff-msg');
							if (el)
								el.textContent = msg;
						}
					} else if (banner) {
						banner.remove();
						banner = null;
					}
				});
			}, 5);
		}).catch(function() {
			/* Ignore if power_schedule config does not exist */
		});
	}
});
