'use strict';
'require view';
'require fs';
'require ui';

const localFile = '/etc/adblock/adblock.blocklist';
let notMsg = false;

/*
	uhttpd limits ubus requests to 64 KB, file.write sends the data JSON-encoded
	plus some RPC overhead - larger lists can't be saved and are not read at all
*/
const maxSize = 65536 - 1024;
const jsonSize = (data) => new TextEncoder().encode(JSON.stringify(data)).length;
let readOnly = false;

/*
	file state at load time, the DNS report may add entries in the meantime (e.g. in another tab),
	so the file is only written if it is still unchanged since then
*/
let loadStat = null;
let loadErr = null;

const resetScroll = () => {
	document.body.scrollTop = document.documentElement.scrollTop = 0;
};

const sameStat = (a, b) => a && b && a.size === b.size && a.mtime === b.mtime;

return view.extend({
	load: function () {
		loadStat = null;
		loadErr = null;
		return L.resolveDefault(fs.stat(localFile), null)
			.then(function (stat) {
				if (!stat) {
					return fs.write(localFile, '').then(function () {
						return fs.stat(localFile);
					}).then(function (stat) {
						loadStat = stat;
						return '';
					});
				}
				if (stat.size > maxSize) {
					loadStat = stat;
					return null;
				}
				return fs.read(localFile).then(function (content) {
					loadStat = stat;
					return content;
				});
			}).catch(function (e) {
				loadErr = e;
				return null;
			});
	},

	render: function (content) {
		readOnly = true;
		if (loadErr) {
			resetScroll();
			ui.addNotification(null, E('p', _('Unable to read the blocklist: %s').format(loadErr.message)), 'error');
		} else if ((loadStat && loadStat.size > maxSize) || jsonSize(content || '') > maxSize) {
			resetScroll();
			ui.addNotification(null, E('p', _('The blocklist exceeds the limit of LuCI (64 KB), modifications are only possible on the command line.')), 'error');
		} else {
			readOnly = false;
		}
		return E('div', { 'class': 'cbi-section cbi-section-descr' }, [
			E('p', _('This is the local adblock blocklist to always-block certain domains.<br /> \
				<em><b>Please note:</b></em> add only one domain per line. Comments introduced with \'#\' are allowed - ip addresses, wildcards and regex are not.')),
			E('textarea', {
				'style': 'width: 100% !important; padding: 5px; font-family: monospace; margin-top: .4em',
				'spellcheck': 'false',
				'wrap': 'off',
				'rows': 25,
				'readonly': readOnly ? 'readonly' : null,
				'input': function () { notMsg = false; }
			}, [content || ''])
		]);
	},

	handleSave: function (_ev) {
		if (readOnly) {
			return Promise.resolve();
		}
		const value = ((document.querySelector('textarea').value || '').trim().toLowerCase().replace(/[^a-z0-9.\-# \r\n]/g, '').replace(/\r\n?/g, '\n'));
		if (jsonSize(value + "\n") > maxSize) {
			resetScroll();
			ui.addNotification(null, E('p', _('The blocklist exceeds the limit of LuCI (64 KB), modifications are only possible on the command line.')), 'error');
			return Promise.resolve();
		}
		return L.resolveDefault(fs.stat(localFile), null)
			.then(function (stat) {
				if (!sameStat(stat, loadStat)) {
					resetScroll();
					ui.addNotification(null, E('p', _('The blocklist has been changed in the meantime, e.g. via the DNS report. Please reload the page and redo your modifications.')), 'error');
					return;
				}
				return fs.write(localFile, value + "\n")
					.then(function () {
						return L.resolveDefault(fs.stat(localFile), null);
					}).then(function (stat) {
						loadStat = stat;
						document.querySelector('textarea').value = value + "\n";
						resetScroll();
						if (!notMsg) {
							notMsg = true;
							ui.addNotification(null, E('p', _('Blocklist modifications have been saved, reload adblock that changes take effect.')), 'info');
						}
					});
			}).catch(function (e) {
				resetScroll();
				ui.addNotification(null, E('p', _('Unable to save modifications: %s').format(e.message)), 'error');
			});
	},

	handleSaveApply: null,
	handleReset: null
});
