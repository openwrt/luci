'use strict';
'require view';
'require dom';
'require ui';
'require fs';
'require uci';
'require form';
'require rpc';
'require tools.password as pwtool';
'require tools.widgets as widgets';

var formData = {
	data: {
		rpc_user: null,
		user: null,
		rpcd: null,
		oldpw: null,
		pw: null
	}
};

var callSetPassword = rpc.declare({
	object: 'luci',
	method: 'setPassword',
	params: [ 'username', 'password', 'oldpassword', 'rpcd' ],
	expect: { result: 1 }
});

return view.extend({
	checkPassword: function(section_id, value) {
		const pw_enabled = uci.get('rpcd', 'policy', 'enabled');
		const pw_length = uci.get('rpcd', 'policy', 'pw_length');
		const pw_digits = uci.get('rpcd', 'policy', 'digits');
		const pw_ul = uci.get('rpcd', 'policy', 'uc_lc');
		const special = uci.get('rpcd', 'policy', 'special_characters');

		if (!pw_enabled)
			return true;

		if (pw_length && !pwtool.checkLength(value, pw_length))
			return _('Policy: min. length of %s characters').format(pw_length);

		if (pw_digits && !pwtool.checkDigits(value))
			return _('Policy: contain digits');

		if (pw_ul && !pwtool.checkUpperLower(value))
			return _('Policy: contain uppercase/lowercase');

		if (special && !pwtool.checkSpecialChars(value))
			return _('Policy: contain special characters');

		return true;
	},

	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/usr/sbin/uhttpd'), null),
			fs.lines('/etc/passwd'),
			uci.load('rpcd'),
			uci.load('luci')
		]);
	},

	render: function([has_uhttpd, passwd]) {
		var m, s, o, rpcd;

		const known_unix_users = {};

		for (let p of passwd) {
			const parts = p.split(/:/);

			if (parts.length >= 7)
				known_unix_users[parts[0]] = true;
		}

		m = new form.JSONMap(formData, _('Password'), _('Changes the password for accessing the device as (rpcd) user'));
		m.readonly = !L.hasViewPermission();

		s = m.section(form.NamedSection, 'data', 'data');

		if (has_uhttpd) {
			let logins = [];

			uci.sections('rpcd', 'login', s => logins.push(s.username));

			rpcd = s.option(form.Flag, 'rpcd', _('Change password for rpcd user'));
			rpcd.default = false;

			o = s.option(form.Value, 'rpc_user', _('rpcd username'));
			for (let user of logins) {
				if (user == 'root')
					continue;

				o.value(user, _('%s').format(user));
			}
			o.rmempty = false;
			o.depends({ 'rpcd': '1' });

			o = s.option(form.Value, 'user', _('Router username'));
			for (let user in known_unix_users)
				o.value(user, _('%s').format(user));
			o.rmempty = false;
			o.depends({ 'rpcd': '0' });

			o = s.option(form.Value, 'oldpw', _('Old Password'));
			o.password = true;
			o.depends({ 'rpcd': '1' });
		}

		if (!has_uhttpd) {
			o = s.option(form.Value, 'user', _('Router username'));
			for (let user in known_unix_users)
				o.value(user);
			o.rmempty = false;
		}

		o = s.option(widgets.Password, 'pw', _('Password'));
		o.validate = this.checkPassword;

		s.option(widgets.PasswordConfirm, 'confirm', _('Confirmation'));

		return m.render();
	},

	handleSave: function() {
		var map = document.querySelector('.cbi-map');

		return dom.callClassMethod(map, 'save').then(function() {
			let rpc_user = formData.data.rpc_user;
			let user = formData.data.user;
			let rpcd = formData.data.rpcd;
			let oldpw = formData.data.oldpw;

			if (rpc_user && (oldpw == null || oldpw.length == 0))
				return;

			if (formData.data.pw == null || formData.data.pw.length == 0)
				return;

			return callSetPassword(
				rpc_user ? rpc_user : user,
				formData.data.pw,
				oldpw ? oldpw : '',
				rpcd ? true : false
			).then(function(success) {
				if (success)
					ui.addNotification(null, E('p', _('The system password has been successfully changed.')), 'info');
				else
					ui.addNotification(null, E('p', _('Failed to change the system password.')), 'danger');

				formData.data.rpc_user = null;
				formData.data.user = null;
				formData.data.rpcd = null;
				formData.data.pw = null;
				formData.data.oldpw = null;

				dom.callClassMethod(map, 'render');
			});
		});
	},

	handleSaveApply: null,
	handleReset: null
});
