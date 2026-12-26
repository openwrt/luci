'use strict';
'require baseclass';
'require form';
'require rpc';

return baseclass.extend({
	class: 'auth',
	class_i18n: _('Authentication'),

	type: 'login',
	type_i18n: _('Login'),

	name: 'TOTP/HOTP 2FA',
	id: 'bb4ea47fcffb44ec9bb3d3673c9b4ed2',
	title: _('Two-Factor Authentication'),
	description: _('Adds TOTP/HOTP verification as an additional authentication factor for LuCI login.'),

	addFormOptions(s) {
		let o;

		// Tab: Basic Settings
		s.tab('basic', _('Basic Settings'));

		o = s.taboption('basic', form.Flag, 'enabled', _('Enable 2FA'),
			_('Enable two-factor authentication for LuCI login.'));
		o.default = o.disabled;
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'priority', _('Priority'),
			_('Execution order for this plugin. Lower values run earlier.'));
		o.depends('enabled', '1');
		o.datatype = 'integer';
		o.placeholder = '15';
		o.rmempty = true;

		o = s.taboption('basic', form.DummyValue, '_keys', _('User Keys'),
			_('Every user sets up the own key on this page.'));
		o.depends('enabled', '1');
		o.rawhtml = true;
		o.cfgvalue = function() {
			return '<a href="%s">%s</a>'.format(L.url('admin/system/admin/2fa'),
				_('Two-Factor Authentication'));
		};

		// Tab: Security
		s.tab('security', _('Security'));

		o = s.taboption('security', form.Flag, 'rate_limit_enabled', _('Enable Rate Limiting'),
			_('Limit failed OTP attempts to prevent brute-force attacks.'));
		o.depends('enabled', '1');
		o.default = '1';

		o = s.taboption('security', form.Value, 'rate_limit_max_attempts', _('Max Failed Attempts'),
			_('Maximum failed attempts before lockout.'));
		o.depends('rate_limit_enabled', '1');
		o.placeholder = '5';
		o.datatype = 'uinteger';
		o.rmempty = true;

		o = s.taboption('security', form.Value, 'rate_limit_window', _('Rate Limit Window (seconds)'),
			_('Time window for counting failed attempts.'));
		o.depends('rate_limit_enabled', '1');
		o.placeholder = '60';
		o.datatype = 'uinteger';
		o.rmempty = true;

		o = s.taboption('security', form.Value, 'rate_limit_lockout', _('Lockout Duration (seconds)'),
			_('How long to lock out after too many failed attempts.'));
		o.depends('rate_limit_enabled', '1');
		o.placeholder = '300';
		o.datatype = 'uinteger';
		o.rmempty = true;

		o = s.taboption('security', form.Flag, 'strict_mode', _('Strict Mode'),
			_('Block remote access when system time is not calibrated. LAN access is still allowed.'));
		o.depends('enabled', '1');
		o.default = o.disabled;

		// Tab: Advanced
		s.tab('advanced', _('Advanced'));

		o = s.taboption('advanced', form.Flag, 'ip_whitelist_enabled', _('Enable IP Whitelist'),
			_('Allow bypassing 2FA from trusted IP addresses.'));
		o.depends('enabled', '1');
		o.default = o.disabled;

		o = s.taboption('advanced', form.DynamicList, 'ip_whitelist', _('Whitelisted IPs'),
			_('IP addresses or CIDR ranges that bypass 2FA. Example: 192.168.1.0/24'));
		o.depends('ip_whitelist_enabled', '1');
		o.datatype = 'or(ip4addr, ip6addr, cidr4, cidr6)';
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'min_valid_time', _('Minimum Valid Time'),
			_('Unix timestamp before which system time is considered uncalibrated. Default: 2026-01-01.'));
		o.depends('enabled', '1');
		o.placeholder = '1767225600';
		o.datatype = 'uinteger';
		o.rmempty = true;
	},

	configSummary(section) {
		if (section.enabled != '1')
			return null;

		var summary = [];
		
		if (section.rate_limit_enabled == '1')
			summary.push(_('rate limiting on'));
		
		if (section.ip_whitelist_enabled == '1')
			summary.push(_('IP whitelist on'));

		if (section.strict_mode == '1')
			summary.push(_('strict mode'));

		return summary.length ? summary.join(', ') : _('2FA enabled');
	}
});
