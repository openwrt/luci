'use strict';
'require baseclass';
'require rpc';
'require request';
'require remote-target.state as state';
'require remote-target.transfer as transfer';

var callHwCall = rpc.declare({
	object: 'remote-target',
	method: 'hw_call',
	params: [ 'ip', 'user', 'object', 'method', 'params_json', 'use_legacy' ],
	timeout: 30000,
	nobatch: true
});

var hwObjects = {
	'network': true,
	'iwinfo': true,
	'luci-rpc': true,
	'rc': true,
	'file': true,
	'system': true,
	'rpc-sys': true,
	'luci': true
};

var writeMethods = {
	'rc.init': true,
	'file.write': true,
	'file.exec': true,
	'file.remove': true,
	'system.reboot': true,
	'rpc-sys.upgrade_start': true,
	'luci.setBlockDetect': true,
	'luci.setInitAction': true,
	'luci.setLocaltime': true,
	'luci.setPassword': true,
	'luci.setWakealarm': true,
	'luci.cancelPoweroff': true,
	'luci.postponePoweroff': true
};

function isUbusUrl(url) {
	return typeof url === 'string' && url.indexOf('/ubus') !== -1;
}

function isTargetCall(obj, method, args) {
	if (obj === 'file' && method === 'list' &&
			(args.path === '/www/luci-static/resources/view/dashboard/include' ||
			args.path === '/www/luci-static/resources/view/status/include'))
		return false;

	if (obj === 'network' && method === 'get_proto_handlers')
		return false;

	return !!(hwObjects[obj] ||
		obj.indexOf('network.') === 0 ||
		obj.indexOf('luci.dashboard.') === 0);
}

function isWriteCall(obj, method) {
	return !!writeMethods[obj + '.' + method] ||
		(obj.indexOf('network.') === 0 &&
		 method !== 'status' && method !== 'dump' && method !== 'get_validate');
}

return baseclass.extend({
	callHwCall: function(ip, user, object, method, paramsJson, useLegacy) {
		return callHwCall(ip, user, object, method, paramsJson, useLegacy);
	},

	install: function(controller) {
		var self = controller;
		var origRequest = request.request;

		function guardSwitching(promise) {
			return promise.then(function(res) {
				return self.isSwitching ? new Promise(function() {}) : res;
			}, function(err) {
				return self.isSwitching ? new Promise(function() {}) : Promise.reject(err);
			});
		}

		function sendUbusRequest(ctx, url, options, contentOverride) {
			var opts = Object.assign({}, options, {
				timeout: Math.max((options && options.timeout) || 0, 25000)
			});

			if (contentOverride !== undefined)
				opts.content = contentOverride;

			return origRequest.call(ctx, url, opts);
		}

		request.request = function(url, options) {
			if (!isUbusUrl(url))
				return origRequest.call(this, url, options);

			if (self.isSwitching)
				return new Promise(function() {});

			var target = self.getActiveTarget();
			if (!target)
				return origRequest.call(this, url, options);

			var remoteLabels = [];
			var hasReadHwCall = false;
			var hasRemotePoweroff = false;
			var isArrayReq = options && Array.isArray(options.content);

			if (options && options.content && typeof options.content === 'object') {
				var items = isArrayReq ? options.content : [ options.content ];

				items.forEach(function(item) {
					if (!item || item.method !== 'call' || !Array.isArray(item.params))
						return;

					var obj = item.params[1];
					var method = item.params[2];
					var args = item.params[3] || {};

					if (obj === 'file' && method === 'exec' &&
					    args.command === '/sbin/poweroff' && (!args.params || !args.params.length))
						hasRemotePoweroff = true;

					if (obj === 'uci' &&
					    (!args.config || (args.config !== 'luci' && args.config !== 'dashboard' && args.config !== 'attendedsysupgrade'))) {
						if (method === 'set' || method === 'add' || method === 'delete' ||
						    method === 'commit' || method === 'revert' || method === 'order' || method === 'rename')
							state.clearReadCache();

						remoteLabels.push('uci.' + method);
						item.params[1] = 'remote-target';
						item.params[2] = 'uci_call';
						item.params[3] = {
							ip: target.ip,
							user: target.user || 'root',
							action: method,
							params_json: JSON.stringify(args),
							use_legacy: !!target.legacy_rsa
						};
					} else if (isTargetCall(obj, method, args)) {
						var writeOp = isWriteCall(obj, method);

						if (writeOp)
							state.clearReadCache();
						else
							hasReadHwCall = true;

						if ((obj === 'rpc-sys' && method === 'upgrade_start') ||
						    (obj === 'file' && method === 'exec' && args.command === '/sbin/sysupgrade')) {
							var preserve = !!transfer.getPreserveAccessOnReset();
							transfer.setAccessPreservedForUpgrade(preserve);
							args = Object.assign({}, args, {
								preserve_access: preserve
							});
						}

						remoteLabels.push(obj + '.' + method);
						item.params[1] = 'remote-target';
						item.params[2] = writeOp ? 'hw_call_write' : 'hw_call';
						item.params[3] = {
							ip: target.ip,
							user: target.user || 'root',
							object: obj,
							method: method,
							params_json: JSON.stringify(args),
							use_legacy: !!target.legacy_rsa
						};
					} else if (obj === 'remote-target' && !args.action &&
					           method !== 'exec' && method !== 'upload_chunk') {
						remoteLabels.push((args.object && args.method)
							? (args.object + '.' + args.method)
							: method);
					}
				});

				if (hasReadHwCall && !hasRemotePoweroff) {
					var selfReq = this;
					var tasks = items.map(function(item) {
						var p = item && item.params;
						if (item && item.method === 'call' && Array.isArray(p) &&
						    p[1] === 'remote-target' && p[2] === 'hw_call') {
							var hwArgs = p[3] || {};
							var hwLabel = hwArgs.object + '.' + hwArgs.method;
							var ttl = state.STATIC_HW_CALLS[hwLabel] ? 30000 : 4000;
							var cacheKey = 'hw:' + hwArgs.ip + ':' + hwLabel + ':' + (hwArgs.params_json || '{}');

							return state.cachedRemoteCall(cacheKey, hwLabel, function() {
								return callHwCall(
									hwArgs.ip,
									hwArgs.user,
									hwArgs.object,
									hwArgs.method,
									hwArgs.params_json,
									hwArgs.use_legacy
								);
							}, ttl).then(function(resObj) {
								if (!resObj || typeof resObj !== 'object' || resObj._unreachable) {
									state.deleteCached(cacheKey);
									return {
										jsonrpc: item.jsonrpc || '2.0',
										id: item.id,
										result: [ 7 ]
									};
								}
								if (typeof resObj._ubus_error === 'number') {
									return {
										jsonrpc: item.jsonrpc || '2.0',
										id: item.id,
										result: [ resObj._ubus_error ]
									};
								}
								return {
									jsonrpc: item.jsonrpc || '2.0',
									id: item.id,
									result: [ 0, resObj ]
								};
							});
						}

						return sendUbusRequest(selfReq, url, options, isArrayReq ? [ item ] : item)
							.then(function(r) { return r.json(); })
							.then(function(frame) { return Array.isArray(frame) ? frame[0] : frame; });
					});

					return guardSwitching(Promise.all(tasks).then(function(frames) {
						return state.makeJsonReply(isArrayReq ? frames : frames[0]);
					}).catch(function(err) {
						if (err && err.message === 'XHR request timed out' && remoteLabels.length > 0) {
							return Promise.reject(new Error(_('Remote request to %s timed out (%s)').format(
								target.ip,
								remoteLabels.join(', ')
							)));
						}
						return Promise.reject(err);
					}));
				}
			}

			var reqPromise = guardSwitching(sendUbusRequest(this, url, options).catch(function(err) {
				if (err && err.message === 'XHR request timed out' && remoteLabels.length > 0) {
					return Promise.reject(new Error(_('Remote request to %s timed out (%s)').format(
						target.ip,
						remoteLabels.join(', ')
					)));
				}
				return Promise.reject(err);
			}));

			return (remoteLabels.length > 0)
				? state.trackRemoteCall(remoteLabels.join(', '), reqPromise)
				: reqPromise;
		};
	}
});
