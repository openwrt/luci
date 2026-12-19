'use strict';
'require fs';
'require poll';
'require view';

const LOGREAD = '/sbin/logread';
const UC = '/usr/sbin/unbound-control';
const UC_CONF = '/var/lib/unbound/unbound.conf';
const MAX_SIZE = 262144;

/*
 * Cut text to MAX_SIZE at the last line break, used in the progress
 * handler and on success, as the response may complete before a
 * progress event above MAX_SIZE is handled.
 */
function capText(text) {
	if (text == null || text.length <= MAX_SIZE)
		return [text, false];

	text = text.substring(0, MAX_SIZE);

	return [text.substring(0, text.lastIndexOf('\n') + 1), true];
}

/*
 * Run unbound-control and stop reading after MAX_SIZE bytes.
 * Aborting the request closes the cgi-exec pipe, so unbound-control
 * terminates early instead of streaming huge local-zone or cache dumps.
 */
function ucExec(cmd) {
	let partial = null;

	return fs.exec_direct(UC, ['-c', UC_CONF, cmd], 'text', false, false, (ev) => {
		const xhr = ev.target;

		if (partial === null && ev.loaded > MAX_SIZE) {
			partial = capText(xhr.responseText)[0];
			xhr.abort();
		}
	}).then((res) => capText(res), (err) => {
		if (partial === null)
			throw err;

		return [partial, true];
	});
}

function setOutput(node, result, empty, scroll = true) {
	const [res, truncated] = result || [];

	if (!node)
		return;

	if (!res || !res.trim())
		node.value = empty;
	else if (truncated)
		node.value = res.trim() + '\n\n' + _('Output truncated after %d KiB.').format(MAX_SIZE / 1024);
	else
		node.value = res.trim();

	if (scroll)
		node.scrollTop = node.scrollHeight;
}

function textarea(id, rows, placeholder) {
	return E('textarea', {
		'id': id,
		'style': 'width: 100% !important; padding: 5px; font-family: monospace',
		'readonly': 'readonly',
		'wrap': 'off',
		'rows': rows,
		'placeholder': placeholder
	});
}

function pollUc(id, cmd, empty, scroll) {
	poll.add(() => {
		return L.resolveDefault(ucExec(cmd), null).then((res) => {
			setOutput(document.getElementById(id), res, empty, scroll);
		});
	});
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(fs.stat(LOGREAD), null),
			L.resolveDefault(fs.stat(UC), null)
		]);
	},

	render([logread, uc]) {
		const view = E('div', [
			!uc ?
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _('This could display more statistics with the unbound-control package.')),
				]) : '',
			uc ?
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _('This shows Unbound self reported performance statistics.')),
					textarea('stats', 10, _('Statistics'))
				]) : '',
			uc ?
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _("This shows Unbound 'local-data:' entries from default, .conf, or control.")),
					textarea('local_data', 10, _('Local Data'))
				]) : '',
			uc ?
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _("This shows Unbound 'local-zone:' entries from default, .conf, or control.")),
					textarea('zones_data', 10, _('Local Zones'))
				]) : '',
			uc ?
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _("This shows 'unbound-control dump_cache' for auditing records including DNSSEC.")),
					textarea('cache_dump', 10, _('DNS Cache'))
				]) : '',
			E('div', { class: 'cbi-map' },
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' }, _('This shows syslog filtered for events involving Unbound.')),
					textarea('logfile', 25, _('Log'))
				])
			)
		]);

		if (logread) {
			poll.add(() => {
				return L.resolveDefault(fs.exec_direct(LOGREAD, ['-e', 'unbound:']), null).then((res) => {
					setOutput(document.getElementById('logfile'), [res, false], _('No related logs yet!'));
				});
			});
		}

		if (uc) {
			pollUc('stats', 'stats_noreset', _('No stats yet!'), false);
			pollUc('local_data', 'list_local_data', _('No local data yet!'));
			pollUc('zones_data', 'list_local_zones', _('No zones data yet!'));
			pollUc('cache_dump', 'dump_cache', _('No cache dump yet!'));
		}

		return view;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
