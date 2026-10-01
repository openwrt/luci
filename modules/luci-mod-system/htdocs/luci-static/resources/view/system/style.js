'use strict';
'require view';
'require form';
'require uci';
return view.extend({
	load: function() {
		return uci.load('luci');
	},
	render: function() {
		var m, s, o;
		m = new form.Map('luci', _('Language and Style'),
			_('Here you can configure the basic aspects of the web interface like its language or theme.'));

		s = m.section(form.NamedSection, 'main', 'core');
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.ListValue, 'lang', _('Language'));
		o.value('auto', _('auto'));

		const l = Object.assign({ en: 'English' }, uci.get('luci', 'languages'));
		const keys = Object.keys(l).sort();
		for (let k of keys)
			if (k.charAt(0) != '.')
				o.value(k, l[k]);

		o = s.option(form.ListValue, 'mediaurlbase', _('Design'));

		const th = Object.keys(uci.get('luci', 'themes') || {}).sort();
		for (let t of th)
			if (t.charAt(0) != '.')
				o.value(uci.get('luci', 'themes', t), t);

		o = s.option(form.Flag, 'tablefilters', _('Table Filters'),
			_('Show a filter row above tables. A filter written as /pattern/flags is matched as regular expression, anything else as plain text.'));
		o.default = o.disabled;

		return m.render();
	}
});
