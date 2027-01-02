'use strict';
'require baseclass';
'require rpc';
'require ui';
'require request';
'require remote-target.state as state';
'require remote-target.profiles as profiles';

var callRemoteExec = rpc.declare({
	object: 'remote-target',
	method: 'exec',
	params: [ 'ip', 'user', 'command', 'args', 'use_legacy' ],
	timeout: 35000,
	nobatch: true,
	expect: { code: 1, stdout: '', stderr: '' }
});

var callUploadChunk = rpc.declare({
	object: 'remote-target',
	method: 'upload_chunk',
	params: [ 'ip', 'user', 'path', 'data', 'append', 'finalize', 'use_legacy', 'free_ram' ],
	timeout: 45000,
	nobatch: true,
	expect: {}
});

var callRemoteBackup = rpc.declare({
	object: 'remote-target',
	method: 'backup',
	params: [ 'ip', 'user', 'use_legacy' ],
	nobatch: true
});

var callRemoteDownloadMtd = rpc.declare({
	object: 'remote-target',
	method: 'download_mtd',
	params: [ 'ip', 'user', 'mtd', 'offset', 'use_legacy' ],
	timeout: 30000,
	nobatch: true
});

var freeRamBeforeUpload = false;
var preserveAccessOnReset = true;
var accessPreservedForUpgrade = false;

function uint8ToBase64(bytes) {
	var bin = '';
	var step = 0x8000;
	for (var i = 0; i < bytes.length; i += step) {
		bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
	}
	return btoa(bin);
}

function decodeBase64Bytes(b64Data) {
	var b64 = b64Data.replace(/\s+/g, '');
	var bin = atob(b64);
	var bytes = new Uint8Array(bin.length);
	for (var i = 0; i < bin.length; i++)
		bytes[i] = bin.charCodeAt(i);
	return bytes;
}

function triggerBlobDownload(parts, mimeType, fileName) {
	var blob = new Blob(parts, { type: mimeType });
	var url = URL.createObjectURL(blob);

	var a = document.createElement('a');
	a.href = url;
	a.download = fileName;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

function uploadRemoteFirmware(ip, user, fileBlob, destPath, useLegacy, onProgress) {
	var targetPath = destPath || '/tmp/firmware.bin';

	return fileBlob.arrayBuffer().then(function(buf) {
		var bytes = new Uint8Array(buf);
		var totalSize = bytes.byteLength;
		var chunkSize = 32 * 1024;
		var remoteSha256 = '';
		var chain = Promise.resolve();

		if (totalSize === 0) {
			return callUploadChunk(ip, user, targetPath, '', false, true, !!useLegacy, freeRamBeforeUpload).then(function(res) {
				if (!res || res.error)
					return Promise.reject(new Error((res && res.error) ? res.error : _('Upload failed')));
				if (typeof onProgress === 'function')
					onProgress({ lengthComputable: true, loaded: 0, total: 0 });
				return {
					size: 0,
					sha256sum: res.sha256sum || ''
				};
			});
		}

		for (var offset = 0; offset < totalSize; offset += chunkSize) {
			(function(start, isAppend, isLast) {
				chain = chain.then(function() {
					var slice = bytes.subarray(start, Math.min(start + chunkSize, totalSize));
					var b64 = uint8ToBase64(slice);
					return callUploadChunk(ip, user, targetPath, b64, isAppend, isLast, !!useLegacy, !isAppend && freeRamBeforeUpload).then(function(res) {
						if (!res || res.error)
							return Promise.reject(new Error((res && res.error) ? res.error : _('Upload failed')));
						if (typeof onProgress === 'function')
							onProgress({
								lengthComputable: true,
								loaded: Math.min(start + chunkSize, totalSize),
								total: totalSize
							});
						if (isLast && res.sha256sum)
							remoteSha256 = res.sha256sum;
					});
				});
			})(offset, offset > 0, offset + chunkSize >= totalSize);
		}

		return chain.then(function() {
			return {
				size: totalSize,
				sha256sum: remoteSha256
			};
		});
	});
}

return baseclass.extend({
	setFreeRamBeforeUpload: function(val) {
		freeRamBeforeUpload = !!val;
	},

	getFreeRamBeforeUpload: function() {
		return freeRamBeforeUpload;
	},

	getPreserveAccessOnReset: function() {
		return preserveAccessOnReset;
	},

	setAccessPreservedForUpgrade: function(val) {
		accessPreservedForUpgrade = !!val;
	},

	wasAccessPreservedForUpgrade: function() {
		return accessPreservedForUpgrade;
	},

	injectFlashRamOption: function(isLowMem) {
		var self = this;
		freeRamBeforeUpload = !!isLowMem;

		var injectFlashCheckbox = function() {
			var main = document.getElementById('maincontent');
			if (!main)
				return false;
			if (document.getElementById('remote-target-free-ram-opt'))
				return true;

			var actionsBtns = main.querySelectorAll('[data-tab="actions" i] button');
			if (!actionsBtns.length)
				return false;

			var flashBtn = actionsBtns[actionsBtns.length - 1];
			var cb = E('input', {
				'id': 'remote-target-free-ram-cb',
				'type': 'checkbox',
				'checked': isLowMem ? 'checked' : null,
				'change': function() { self.setFreeRamBeforeUpload(this.checked); }
			});

			flashBtn.parentNode.insertBefore(E('div', {
				'id': 'remote-target-free-ram-opt',
				'style': 'margin-bottom: 0.75em;'
			}, [
				E('label', { 'style': 'display: inline-flex; align-items: center; gap: 0.4em; cursor: pointer;' }, [
					cb,
					_('Stop non-essential services before upload (frees RAM on small devices)')
				])
			]), flashBtn);
			return true;
		};

		if (!injectFlashCheckbox() && typeof MutationObserver !== 'undefined') {
			var obs = new MutationObserver(function() {
				if (injectFlashCheckbox())
					obs.disconnect();
			});
			obs.observe(document.body, { childList: true, subtree: true });
		}
	},

	install: function(controller) {
		var self = controller;

		if (typeof MutationObserver !== 'undefined') {
			var modalObs = new MutationObserver(function() {
				var target = self.getActiveTarget();
				if (!target)
					return;

				if (window.location.pathname.indexOf('/admin/system/flash') === -1 &&
				    window.location.pathname.indexOf('/admin/system/attendedsysupgrade') === -1)
					return;

				var modal = document.querySelector('.modal');
				if (!modal)
					return;

				if (!document.getElementById('remote-target-cancel-reconnect')) {
					var heading = modal.querySelector('h4');
					var isFlashingModal = heading && (
						heading.textContent.indexOf(_('Flashing…')) !== -1 ||
						heading.textContent.indexOf(_('Rebooting…')) !== -1 ||
						modal.textContent.indexOf(_('The system is flashing now.')) !== -1
					);

					if (isFlashingModal) {
						var btnRow = modal.querySelector('.right') || E('div', {
							'class': 'right',
							'style': 'margin-top: 1em;'
						});

						var cancelBtn = E('button', {
							'id': 'remote-target-cancel-reconnect',
							'class': 'btn cbi-button',
							'click': function(ev) {
								ev.preventDefault();
								ui.hideModal();
								profiles.setActiveTarget(null);
							}
						}, [ _('Cancel and return to local host') ]);

						btnRow.appendChild(cancelBtn);
						if (!btnRow.parentNode)
							modal.appendChild(btnRow);
						return;
					}
				}

				if (document.getElementById('remote-target-preserve-access-opt'))
					return;

				var cbs = modal.querySelectorAll('input[type="checkbox"]');
				if (!cbs.length || !modal.querySelector('.cbi-value, label'))
					return;

				preserveAccessOnReset = true;
				var keepCb = cbs[0];
				var keepLabel = keepCb.closest('label') || keepCb.parentNode;
				var keepWrap = keepLabel.parentNode;

				var rowWrap = null;
				if (cbs.length > 1) {
					var nextLabel = cbs[1].closest('label') || cbs[1].parentNode;
					if (nextLabel.parentNode && nextLabel.parentNode !== keepWrap && nextLabel.parentNode !== modal)
						rowWrap = nextLabel.parentNode;
				}

				var preserveCb = E('input', {
					'type': 'checkbox',
					'checked': 'checked',
					'disabled': keepCb.checked ? 'disabled' : null,
					'change': function() { preserveAccessOnReset = this.checked; }
				});

				var preserveLabel = E('label', {
					'class': keepLabel.className || 'btn',
					'style': keepLabel.getAttribute('style') || ''
				}, [
					preserveCb,
					' ',
					_('Preserve management network & SSH access after reset')
				]);

				var syncDisabledState = function() {
					preserveCb.disabled = keepCb.checked;
					preserveLabel.classList.toggle('disabled', keepCb.checked);
				};
				syncDisabledState();

				var wrap;
				if (rowWrap) {
					var cs = window.getComputedStyle(rowWrap);
					var gap = (cs.marginBottom && cs.marginBottom !== '0px') ? cs.marginBottom : '0.5em';
					wrap = E(rowWrap.tagName.toLowerCase(), {
						'id': 'remote-target-preserve-access-opt',
						'class': rowWrap.className || '',
						'style': 'margin-top: ' + gap + ';' + (rowWrap.getAttribute('style') || '')
					}, [ preserveLabel ]);
				} else {
					preserveLabel.id = 'remote-target-preserve-access-opt';
					wrap = preserveLabel;
				}

				keepCb.addEventListener('change', syncDisabledState);
				keepLabel.parentNode.insertBefore(wrap, keepLabel.nextSibling);
			});
			modalObs.observe(document.body, { childList: true, subtree: true });
		}

		var origFormSubmit = HTMLFormElement.prototype.submit;
		HTMLFormElement.prototype.submit = function() {
			var target = self.getActiveTarget();
			if (target && typeof this.action === 'string' && this.action.indexOf('/cgi-backup') !== -1) {
				ui.showModal(_('Generating backup…'), [
					E('p', { 'class': 'spinning' }, _('Creating configuration archive on %s…').format(target.hostname || target.ip))
				]);

				callRemoteBackup(target.ip, target.user || 'root', !!target.legacy_rsa)
					.then(function(res) {
						ui.hideModal();
						if (!res || !res.data) {
							ui.addNotification(null, E('p', (res && res.error) ? res.error : _('Failed to generate backup archive.')));
							return;
						}

						var host = (target.hostname || target.ip).replace(/[^a-zA-Z0-9._-]+/g, '-');
						var date = new Date().toISOString().slice(0, 10);
						triggerBlobDownload([ decodeBase64Bytes(res.data) ], 'application/x-gzip', 'backup-' + host + '-' + date + '.tar.gz');
					})
					.catch(function(err) {
						ui.hideModal();
						ui.addNotification(null, E('p', err.message || _('Failed to generate backup archive.')));
					});
				return;
			}

			if (target && typeof this.action === 'string' && this.action.indexOf('/cgi-download') !== -1) {
				var pathInput = this.querySelector('input[name="path"]');
				var nameInput = this.querySelector('input[name="filename"]');
				var devPath = pathInput ? pathInput.value : '';
				var fileName = (nameInput && nameInput.value) ? nameInput.value : 'mtdblock.bin';
				var m = devPath.match(/^\/dev\/mtdblock(\d+)$/);

				if (!m) {
					ui.addNotification(null, E('p', _('Unsupported download path for remote target.')));
					return;
				}

				var mtdNum = parseInt(m[1], 10);
				var chunks = [];
				var totalBytes = 0;
				var totalSize = 0;

				var statusEl = E('p', { 'class': 'spinning' }, _('Reading %s from %s…').format(devPath, target.hostname || target.ip));
				ui.showModal(_('Downloading mtdblock…'), [ statusEl ]);

				var fetchNextChunk = function(offset) {
					return callRemoteDownloadMtd(target.ip, target.user || 'root', mtdNum, offset, !!target.legacy_rsa)
						.then(function(res) {
							if (!res || typeof res !== 'object' || res.error) {
								var detail = (res && res.error) ? res.error : JSON.stringify(res);
								throw new Error(detail || _('Failed to download mtdblock'));
							}

							if (offset === 0 && typeof res.size === 'number' && res.size > 0)
								totalSize = res.size;

							if (res.data) {
								var bytes = decodeBase64Bytes(res.data);
								chunks.push(bytes);
								totalBytes += bytes.length;

								if (totalSize > 0) {
									var pct = Math.min(100, Math.round((totalBytes / totalSize) * 100));
									statusEl.textContent = _('Reading %s from %s (%d KB / %d KB, %d%%)…').format(
										devPath, target.hostname || target.ip,
										Math.round(totalBytes / 1024), Math.round(totalSize / 1024), pct
									);
								} else {
									statusEl.textContent = _('Reading %s from %s (%d KB)…').format(
										devPath, target.hostname || target.ip, Math.round(totalBytes / 1024)
									);
								}
							}

							if (!res.eof)
								return fetchNextChunk(offset + 1);

							ui.hideModal();
							triggerBlobDownload(chunks, 'application/octet-stream', fileName);
						});
				};

				fetchNextChunk(0).catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', _('Failed to download mtdblock: %s').format(err && err.message ? err.message : String(err))));
				});
				return;
			}

			return origFormSubmit.apply(this, arguments);
		};

		var origRequest = request.request;
		request.request = function(url, options) {
			var target = self.getActiveTarget();

			// Proxy /cgi-bin/cgi-upload (used by Attended Sysupgrade and Backup/Flash Firmware)
			if (target && typeof url === 'string' && url.indexOf('/cgi-bin/cgi-upload') !== -1 &&
				options && typeof FormData !== 'undefined' && options.content instanceof FormData) {
				var destPath = options.content.get('filename');
				var fileBlob = options.content.get('filedata');
				if ((destPath === '/tmp/firmware.bin' || destPath === '/tmp/backup.tar.gz') && fileBlob) {
					state.clearReadCache();
					return state.trackRemoteCall(
						'upload:' + destPath,
						uploadRemoteFirmware(target.ip, target.user || 'root', fileBlob, destPath, !!target.legacy_rsa, options.progress)
					).then(state.makeJsonReply.bind(state));
				}
			}

			// Proxy /cgi-bin/cgi-exec (used by fs.exec_direct in Package Manager) to the active remote target
			if (target && typeof url === 'string' && url.indexOf('/cgi-bin/cgi-exec') !== -1 && options && options.content) {
				var cmd = '';
				var args = '';
				if (typeof options.content === 'string') {
					var sp = new URLSearchParams(options.content);
					cmd = sp.get('command') || '';
					args = sp.get('filename') || '';
				} else if (typeof options.content === 'object') {
					cmd = options.content.command || '';
					args = options.content.filename || '';
				}

				if (!args && cmd) {
					var parts = cmd.match(/(?:\\.|[^\s])+/g) || [];
					if (parts.length > 0) {
						cmd = parts[0].replace(/\\(.)/g, '$1');
						args = parts.slice(1).map(function(s) {
							return s.replace(/\\(.)/g, '$1');
						}).join(' ');
					}
				}

				if (cmd === '/usr/libexec/package-manager-call' &&
					window.location.pathname.indexOf('/admin/system/package-manager') === -1 &&
					window.location.pathname.indexOf('/admin/system/plugins') === -1) {
					return Promise.resolve(state.makeJsonReply({
						code: 0,
						stdout: '{}',
						stderr: ''
					}, '{}'));
				}

				state.clearReadCache();
				return state.trackRemoteCall(
					'exec:' + cmd,
					callRemoteExec(target.ip, target.user || 'root', cmd, args, !!target.legacy_rsa)
				).then(function(res) {
					var stdout = (res && res.stdout) ? res.stdout : '';
					var code = (res && typeof res.code === 'number') ? res.code : 1;
					return state.makeJsonReply({
						code: code,
						stdout: stdout,
						stderr: (res && res.stderr) ? res.stderr : ''
					}, stdout);
				});
			}

			return origRequest.apply(this, arguments);
		};
	}
});
