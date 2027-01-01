'use strict';
'require rpc';
'require fs';
'require baseclass';
'require poll';
'require view';

const callLogRead = rpc.declare({
	object: 'log',
	method: 'read',
	params: ['lines', 'stream', 'oneshot'],
	expect: {}
});

function Logview(logtag, name) {
	return view.extend({
		load: () => Promise.resolve(),

		render: function () {
			const pad = n => String(n).padStart(2, '0');
			const fmt = entry => {
				const d = new Date(entry.time);
				const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
				const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
				return `[${date}-${time}] ${entry.msg}`;
			};

			/* read via logd (ubus), fall back to the logread command e.g. with syslog-ng, null if both fail */
			const fetchLog = () => callLogRead(1000, false, true).then(res =>
				(res?.log ?? []).filter(entry => entry.msg.includes(logtag)).map(fmt)
			).catch(() =>
				fs.exec('/sbin/logread', ['-e', logtag]).then(res =>
					String(res?.stdout ?? '').split('\n').filter(line => line.includes(logtag)).slice(-1000)
				).catch(() => null)
			);

			const pollFn = () => {
				return fetchLog().then(lines => {
					const logEl = document.getElementById('logfile');
					if (!logEl) return;
					const text = lines === null
						? _('Unable to read the system log, neither logd nor logread is available.')
						: lines.length > 0
							? lines.join('\n')
							: _('No %s related logs yet!').format(name);
					/* skip unchanged content, only follow the tail if the view is already at the bottom */
					if (text === logEl.value) return;
					const atBottom = !logEl.value || logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 20;
					const top = logEl.scrollTop;
					logEl.value = text;
					logEl.scrollTop = atBottom ? logEl.scrollHeight : top;
				});
			};

			this._pollFn = pollFn;
			poll.add(pollFn);

			return E('div', { class: 'cbi-map' }, [
				E('div', { class: 'cbi-section' }, [
					E('div', { class: 'cbi-section-descr' },
						_('The syslog output, pre-filtered for messages related to: %s').format(name)),
					E('textarea', {
						id: 'logfile',
						style: 'min-height: 500px; max-height: 90vh; width: 100%; padding: 5px; font-family: monospace; resize: vertical;',
						readonly: 'readonly',
						wrap: 'off'
					})
				])
			]);
		},

		unload: function () {
			if (this._pollFn) {
				poll.remove(this._pollFn);
				this._pollFn = null;
			}
		},

		handleSaveApply: null,
		handleSave: null,
		handleReset: null
	});
}

return baseclass.extend({ Logview });
