'use strict';
'require baseclass';

var readCache = {};
var CACHE_TTL_MS = 4000;
var showAllInFlight = false;
var inFlightLabels = [];
var activeSpinner = null;
var activeController = null;

var STATIC_HW_CALLS = {
	'system.board': true,
	'luci-rpc.getBoardJSON': true,
	'luci.getFeatures': true,
	'file.stat': true,
	'file.lstat': true
};

function describeRemoteCall(raw) {
	if (raw.indexOf('uci.get:') === 0)
		return _('loading %s config').format(raw.slice(8));
	if (raw.indexOf('uci.set:') === 0 || raw.indexOf('uci.add:') === 0 || raw.indexOf('uci.delete:') === 0)
		return _('updating %s config').format(raw.split(':')[1] || 'UCI');
	if (raw.indexOf('uci.commit') === 0 || raw.indexOf('uci.reload_config') === 0)
		return _('applying configuration');
	if (raw.indexOf('upload:') === 0)
		return _('uploading %s').format(raw.slice(7).split('/').pop());
	if (raw.indexOf('exec:/usr/libexec/package-manager-call') === 0 || raw.indexOf('exec:/usr/bin/apk') === 0 || raw.indexOf('exec:/bin/opkg') === 0)
		return _('querying package manager');
	if (raw.indexOf('exec:') === 0)
		return _('running %s').format(raw.slice(5).split('/').pop());

	var labels = {
		'system.board': _('reading device info'),
		'system.info': _('reading system status'),
		'luci-rpc.getBoardJSON': _('reading board info'),
		'luci-rpc.getNetworkDevices': _('reading network devices'),
		'luci-rpc.getWirelessDevices': _('reading wireless devices'),
		'luci-rpc.getHostHints': _('reading connected hosts'),
		'network.interface.dump': _('reading network interfaces'),
		'network.get_proto_handlers': _('reading network protocols'),
		'luci.getFeatures': _('checking hardware features'),
		'luci.getPoweroffStatus': _('checking scheduled power-off'),
		'luci.getWakealarm': _('checking wake-up alarm'),
		'luci.setWakealarm': _('setting wake-up alarm'),
		'luci.validatePowerSchedule': _('validating power schedule'),
		'luci.cancelPoweroff': _('canceling scheduled power-off'),
		'luci.postponePoweroff': _('postponing scheduled power-off'),
		'rc.list': _('reading startup services')
	};
	return labels[raw] || raw;
}

function restoreSpinner(el) {
	if (!el)
		return;
	if (el.dataset.origText !== undefined) {
		el.textContent = el.dataset.origText;
		delete el.dataset.origText;
	}
}

function updateLoadingStatus() {
	var target = activeController ? activeController.getActiveTarget() : null;
	if (!target) {
		restoreSpinner(activeSpinner);
		activeSpinner = null;
		return;
	}

	var spinner = document.querySelector('#maincontent .spinning, .modal .spinning');

	if (activeSpinner && activeSpinner !== spinner) {
		restoreSpinner(activeSpinner);
		activeSpinner = null;
	}

	if (!spinner || spinner.tagName === 'BUTTON' || spinner.classList.contains('btn'))
		return;

	if (!inFlightLabels.length) {
		showAllInFlight = false;
		restoreSpinner(spinner);
		activeSpinner = null;
		return;
	}

	activeSpinner = spinner;
	if (spinner.dataset.origText === undefined)
		spinner.dataset.origText = spinner.textContent.trim();

	var unique = [];
	inFlightLabels.forEach(function(raw) {
		var text = describeRemoteCall(raw);
		if (unique.indexOf(text) === -1)
			unique.push(text);
	});

	var nodes = [ '%s ('.format(spinner.dataset.origText) ];

	if (showAllInFlight || unique.length <= 3) {
		nodes.push(unique.join(', '));
		if (unique.length > 3) {
			nodes.push(' — ', E('a', {
				'href': '#',
				'click': function(ev) {
					ev.preventDefault();
					showAllInFlight = false;
					updateLoadingStatus();
				}
			}, _('show less')));
		}
	} else {
		nodes.push(unique.slice(0, 3).join(', ') + ' ');
		nodes.push(E('a', {
			'href': '#',
			'click': function(ev) {
				ev.preventDefault();
				showAllInFlight = true;
				updateLoadingStatus();
			}
		}, _('+%d more').format(unique.length - 3)));
	}

	nodes.push(')');
	L.dom.content(spinner, nodes);
}

return baseclass.extend({
	STATIC_HW_CALLS: STATIC_HW_CALLS,

	init: function(controller) {
		activeController = controller;
	},

	makeJsonReply: function(payload, rawText) {
		var self = this;
		return {
			status: 200,
			ok: true,
			clone: function() { return self.makeJsonReply(payload, rawText); },
			json: function() { return payload; },
			text: function() { return (rawText !== undefined) ? rawText : JSON.stringify(payload); }
		};
	},

	clearReadCache: function() {
		readCache = {};
	},

	getCachedEntry: function(cacheKey, ttl) {
		var entry = readCache[cacheKey];
		if (!entry)
			return null;
		if (entry.promise)
			return entry;
		if ((Date.now() - entry.time) < (ttl || CACHE_TTL_MS))
			return entry;
		return null;
	},

	setCachedPromise: function(cacheKey, promise) {
		readCache[cacheKey] = { promise: promise, time: Date.now() };
	},

	setCachedValue: function(cacheKey, value) {
		readCache[cacheKey] = { value: value, time: Date.now() };
	},

	deleteCached: function(cacheKey) {
		delete readCache[cacheKey];
	},

	trackRemoteCall: function(label, promise) {
		inFlightLabels.push(label);
		updateLoadingStatus();

		var finish = function() {
			var idx = inFlightLabels.indexOf(label);
			if (idx !== -1) inFlightLabels.splice(idx, 1);
			updateLoadingStatus();
		};

		return promise.then(function(res) {
			finish();
			return res;
		}, function(err) {
			finish();
			if (err && err.message === 'XHR request timed out') {
				var target = activeController ? activeController.getActiveTarget() : null;
				var desc = label.split(', ').map(describeRemoteCall).join(', ');
				err = new Error(_('Remote request to %s timed out while %s').format(
					target ? (target.hostname || target.ip) : 'target',
					desc
				));
			}
			return Promise.reject(err);
		});
	},

	cachedRemoteCall: function(cacheKey, label, fn, ttl) {
		var self = this;
		var entry = this.getCachedEntry(cacheKey, ttl);

		if (entry) {
			if (entry.promise)
				return entry.promise;
			return Promise.resolve(entry.value);
		}

		var p = this.trackRemoteCall(label, fn()).then(function(res) {
			self.setCachedValue(cacheKey, res);
			return res;
		}, function(err) {
			self.deleteCached(cacheKey);
			return Promise.reject(err);
		});

		this.setCachedPromise(cacheKey, p);
		return p;
	}
});
