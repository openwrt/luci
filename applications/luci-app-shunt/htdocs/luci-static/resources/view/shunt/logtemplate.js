'use strict';
'require rpc';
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
			const pollFn = () => {
				return callLogRead(1000, false, true).then(res => {
					const logEl = document.getElementById('logfile');
					if (!logEl) return;
					const filtered = (res?.log ?? [])
						.filter(entry => !logtag || (logtag instanceof RegExp
							? logtag.test(entry.msg)
							: entry.msg.includes(logtag)))
						.map(entry => {
							const d = new Date(entry.time);
							const pad = n => String(n).padStart(2, '0');
							const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
							const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
							return `[${date}-${time}] ${entry.msg}`;
						});
					const text = filtered.length > 0
						? filtered.join('\n')
						: _('No %s related logs yet!').format(name);

					// Follow the tail only while the view is at it: a reader
					// who scrolled up keeps the position instead of being
					// thrown to the bottom on every poll.
					if (text === logEl.value)
						return;

					const atTail = !logEl.value || logEl.scrollHeight -
						logEl.scrollTop - logEl.clientHeight < 8;
					const top = logEl.scrollTop;

					logEl.value = text;
					logEl.scrollTop = atTail ? logEl.scrollHeight : top;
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
