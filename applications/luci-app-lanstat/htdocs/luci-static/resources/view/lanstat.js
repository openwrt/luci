'use strict';
'require view';
'require uci';

return view.extend({
	load: function() {
		return L.resolveDefault(uci.load('lanstat'), null);
	},

	render: function() {
		var port = uci.get('lanstat', 'main', 'port') || '6670';
		var host = window.location.hostname;
		if (host.indexOf(':') !== -1 && host.charAt(0) !== '[')
			host = '[' + host + ']';
		var url = 'http://' + host + ':' + port + '/';

		if (window.location.protocol === 'https:') {
			return E('div', { 'class': 'cbi-map' }, [
				E('h2', {}, _('LAN Bandwidth Monitor')),
				E('div', { 'class': 'cbi-map-descr' },
					_('HTTPS LuCI cannot embed the HTTP dashboard directly. Open it in a new tab instead.')),
				E('div', { 'class': 'cbi-section' }, [
					E('p', {}, [
						E('a', {
							'class': 'btn cbi-button cbi-button-action',
							'href': url,
							'target': '_blank',
							'rel': 'noopener noreferrer'
						}, _('Open lanstat Dashboard') + ' (' + url + ')')
					])
				])
			]);
		}

		var iframe = E('iframe', {
			'src': url,
			'title': _('LAN Bandwidth Monitor'),
			'style': [
				'width: 100%',
				'height: calc(100vh - 54px)',
				'border: none',
				'border-radius: 0',
				'margin: 0',
				'padding: 0',
				'display: block'
			].join('; ')
		});

		function syncHeight() {
			var rect = iframe.getBoundingClientRect();
			var top = rect.top > 0 ? Math.ceil(rect.top) : 0;
			iframe.style.height = Math.max(400, window.innerHeight - top) + 'px';
		}

		window.requestAnimationFrame(syncHeight);
		window.addEventListener('resize', syncHeight);

		return E('div', { 'class': 'cbi-map', 'style': 'margin-bottom: 0;' }, [
			iframe
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
