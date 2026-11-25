'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require network';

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

var callValidateSchedule = rpc.declare({
	object: 'luci',
	method: 'validatePowerSchedule',
	params: [ 'schedules' ],
	expect: {}
});

return baseclass.extend({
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
