'use strict';
'require view';
'require form';
'require uci';

return view.extend({
	/*
	 * The form needs a section to show its options. The section is saved
	 * only with the form.
	 */
	load: function () {
		return uci.load('uapi').then(function () {
			for (let type of [ 'logging', 'ratelimit' ]) {
				if (!uci.sections('uapi', type).length)
					uci.add('uapi', type);
			}
		});
	},

	render: function () {
		let m, s, o;

		const tokensUrl = L.url('admin/services/uapi/tokens');

		m = new form.Map('uapi', _('uAPI Settings'), [
			_('Runtime options uapi reads from <code>/etc/config/uapi</code>.'),
			_('Bearer tokens live in the same file, but you manage them ' +
			  'on the <a href="%s">Tokens</a> tab.').format(tokensUrl),
			_('This page never shows them.')
		].join(' '));

		s = m.section(form.TypedSection, 'logging', _('Logging'), [
			_('uapi always logs the successful writes (AUDIT) and the errors.'),
			_('These options add the high-volume categories.')
		].join(' '));
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Flag, 'access', _('Access log'),
			_('Log every request (INFO).') + ' ' + _('Off by default.'));
		o.rmempty = true;

		o = s.option(form.Flag, 'debug', _('Debug log'),
			_('Log each ubus call (DEBUG).') + ' ' + _('Off by default.'));
		o.rmempty = true;

		s = m.section(form.TypedSection, 'ratelimit', _('Rate limiting'), [
			_('A token bucket limits the requests of each token.'),
			_('Leave blank to use the defaults: 100 req/s, burst 200.'),
			_('This limit adds defense in depth, not a security control.')
		].join(' '));
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Value, 'rate', _('Rate (req/s)'));
		o.datatype = 'uinteger';
		o.placeholder = '100';

		o = s.option(form.Value, 'burst', _('Burst'));
		o.datatype = 'uinteger';
		o.placeholder = '200';

		return m.render();
	}
});
