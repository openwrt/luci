// AmneziaWG modifications: Copyright (C) 2026 Karen Khachatryan <karen0734@gmail.com>
'use strict';
'require fs';
'require ui';
'require dom';
'require uci';
'require rpc';
'require form';
'require network';
'require validation';
'require uqr';
'require tools.widgets as widgets';

var generateKey = rpc.declare({
	object: 'luci.amneziawg',
	method: 'generateKeyPair',
	expect: { keys: {} }
});

var getPublicAndPrivateKeyFromPrivate = rpc.declare({
	object: 'luci.amneziawg',
	method: 'getPublicAndPrivateKeyFromPrivate',
	params: ['privkey'],
	expect: { keys: {} }
});

var generatePsk = rpc.declare({
	object: 'luci.amneziawg',
	method: 'generatePsk',
	expect: { psk: '' }
});

var qrIcon = '<svg viewBox="0 0 29 29" xmlns="http://www.w3.org/2000/svg"><path fill="#fff" d="M0 0h29v29H0z"/><path d="M4 4h1v1H4zM5 4h1v1H5zM6 4h1v1H6zM7 4h1v1H7zM8 4h1v1H8zM9 4h1v1H9zM10 4h1v1h-1zM12 4h1v1h-1zM13 4h1v1h-1zM14 4h1v1h-1zM15 4h1v1h-1zM16 4h1v1h-1zM18 4h1v1h-1zM19 4h1v1h-1zM20 4h1v1h-1zM21 4h1v1h-1zM22 4h1v1h-1zM23 4h1v1h-1zM24 4h1v1h-1zM4 5h1v1H4zM10 5h1v1h-1zM12 5h1v1h-1zM14 5h1v1h-1zM16 5h1v1h-1zM18 5h1v1h-1zM24 5h1v1h-1zM4 6h1v1H4zM6 6h1v1H6zM7 6h1v1H7zM8 6h1v1H8zM10 6h1v1h-1zM12 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM21 6h1v1h-1zM22 6h1v1h-1zM24 6h1v1h-1zM4 7h1v1H4zM6 7h1v1H6zM7 7h1v1H7zM8 7h1v1H8zM10 7h1v1h-1zM12 7h1v1h-1zM13 7h1v1h-1zM14 7h1v1h-1zM15 7h1v1h-1zM18 7h1v1h-1zM20 7h1v1h-1zM21 7h1v1h-1zM22 7h1v1h-1zM24 7h1v1h-1zM4 8h1v1H4zM6 8h1v1H6zM7 8h1v1H7zM8 8h1v1H8zM10 8h1v1h-1zM16 8h1v1h-1zM18 8h1v1h-1zM20 8h1v1h-1zM21 8h1v1h-1zM22 8h1v1h-1zM24 8h1v1h-1zM4 9h1v1H4zM10 9h1v1h-1zM12 9h1v1h-1zM13 9h1v1h-1zM15 9h1v1h-1zM18 9h1v1h-1zM24 9h1v1h-1zM4 10h1v1H4zM5 10h1v1H5zM6 10h1v1H6zM7 10h1v1H7zM8 10h1v1H8zM9 10h1v1H9zM10 10h1v1h-1zM12 10h1v1h-1zM14 10h1v1h-1zM16 10h1v1h-1zM18 10h1v1h-1zM19 10h1v1h-1zM20 10h1v1h-1zM21 10h1v1h-1zM22 10h1v1h-1zM23 10h1v1h-1zM24 10h1v1h-1zM13 11h1v1h-1zM14 11h1v1h-1zM15 11h1v1h-1zM16 11h1v1h-1zM4 12h1v1H4zM5 12h1v1H5zM8 12h1v1H8zM9 12h1v1H9zM10 12h1v1h-1zM13 12h1v1h-1zM15 12h1v1h-1zM19 12h1v1h-1zM21 12h1v1h-1zM22 12h1v1h-1zM23 12h1v1h-1zM24 12h1v1h-1zM5 13h1v1H5zM6 13h1v1H6zM8 13h1v1H8zM11 13h1v1h-1zM13 13h1v1h-1zM14 13h1v1h-1zM15 13h1v1h-1zM16 13h1v1h-1zM19 13h1v1h-1zM22 13h1v1h-1zM4 14h1v1H4zM5 14h1v1H5zM9 14h1v1H9zM10 14h1v1h-1zM11 14h1v1h-1zM15 14h1v1h-1zM18 14h1v1h-1zM19 14h1v1h-1zM20 14h1v1h-1zM21 14h1v1h-1zM22 14h1v1h-1zM23 14h1v1h-1zM7 15h1v1H7zM8 15h1v1H8zM9 15h1v1H9zM11 15h1v1h-1zM12 15h1v1h-1zM13 15h1v1h-1zM17 15h1v1h-1zM18 15h1v1h-1zM20 15h1v1h-1zM21 15h1v1h-1zM23 15h1v1h-1zM4 16h1v1H4zM6 16h1v1H6zM10 16h1v1h-1zM11 16h1v1h-1zM13 16h1v1h-1zM14 16h1v1h-1zM16 16h1v1h-1zM17 16h1v1h-1zM18 16h1v1h-1zM22 16h1v1h-1zM23 16h1v1h-1zM24 16h1v1h-1zM12 17h1v1h-1zM16 17h1v1h-1zM17 17h1v1h-1zM18 17h1v1h-1zM4 18h1v1H4zM5 18h1v1H5zM6 18h1v1H6zM7 18h1v1H7zM8 18h1v1H8zM9 18h1v1H9zM10 18h1v1h-1zM14 18h1v1h-1zM16 18h1v1h-1zM17 18h1v1h-1zM21 18h1v1h-1zM22 18h1v1h-1zM23 18h1v1h-1zM4 19h1v1H4zM10 19h1v1h-1zM12 19h1v1h-1zM13 19h1v1h-1zM15 19h1v1h-1zM16 19h1v1h-1zM19 19h1v1h-1zM21 19h1v1h-1zM23 19h1v1h-1zM24 19h1v1h-1zM4 20h1v1H4zM6 20h1v1H6zM7 20h1v1H7zM8 20h1v1H8zM10 20h1v1h-1zM12 20h1v1h-1zM13 20h1v1h-1zM15 20h1v1h-1zM18 20h1v1h-1zM19 20h1v1h-1zM20 20h1v1h-1zM22 20h1v1h-1zM23 20h1v1h-1zM24 20h1v1h-1zM4 21h1v1H4zM6 21h1v1H6zM7 21h1v1H7zM8 21h1v1H8zM10 21h1v1h-1zM13 21h1v1h-1zM15 21h1v1h-1zM16 21h1v1h-1zM19 21h1v1h-1zM21 21h1v1h-1zM23 21h1v1h-1zM24 21h1v1h-1zM4 22h1v1H4zM6 22h1v1H6zM7 22h1v1H7zM8 22h1v1H8zM10 22h1v1h-1zM13 22h1v1h-1zM15 22h1v1h-1zM18 22h1v1h-1zM19 22h1v1h-1zM20 22h1v1h-1zM21 22h1v1h-1zM22 22h1v1h-1zM4 23h1v1H4zM10 23h1v1h-1zM12 23h1v1h-1zM13 23h1v1h-1zM14 23h1v1h-1zM17 23h1v1h-1zM18 23h1v1h-1zM20 23h1v1h-1zM22 23h1v1h-1zM4 24h1v1H4zM5 24h1v1H5zM6 24h1v1H6zM7 24h1v1H7zM8 24h1v1H8zM9 24h1v1H9zM10 24h1v1h-1zM12 24h1v1h-1zM13 24h1v1h-1zM14 24h1v1h-1zM16 24h1v1h-1zM17 24h1v1h-1zM18 24h1v1h-1zM22 24h1v1h-1zM24 24h1v1h-1z"/></svg>';

function validateBase64(section_id, value) {
	if (value.length == 0)
		return true;

	if (value.length != 44 || !value.match(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/))
		return _('Invalid Base64 key string');

	return true;
}

var stubValidator = {
	factory: validation,
	apply(type, value, args) {
		if (value != null)
			this.value = value;

		return validation.types[type].apply(this, args);
	},
	assert(condition) {
		return !!condition;
	}
};

function buildSVGQRCode(data, code) {
	// pixel size larger than 4 clips right and bottom edges of complex configs
	const options = {
		pixelSize: 4,
		whiteColor: 'white',
		blackColor: 'black'
	};

	// Large configurations may exceed QR code size limits.
	try {
		const svg = uqr.renderSVG(data, options);
		code.style.opacity = '';
		dom.content(code, Object.assign(E(svg), { style: 'width:100%;height:auto' }));
	} catch (e) {
		console.warn('QR generation failed:', e);

		code.style.opacity = '';
		dom.content(code, E('div', {'class': 'alert-message warning', 'style': 'margin:0;text-align:center'}, [_('QR code generation failed. The configuration may be too large.')]));
	}
}

var cbiKeyPairGenerate = form.DummyValue.extend({
	cfgvalue(section_id, value) {
		return E('button', {
			'class': 'btn',
			'click': ui.createHandlerFn(this, function(section_id, ev) {
				var prv = this.section.getUIElement(section_id, 'private_key'),
				    pub = this.section.getUIElement(section_id, 'public_key'),
				    map = this.map;

				return generateKey().then(function(keypair) {
					prv.setValue(keypair.priv);
					pub.setValue(keypair.pub);
					map.save(null, true);
				});
			}, section_id)
		}, [ _('Generate new key pair') ]);
	}
});

function handleWindowDragDropIgnore(ev) {
	ev.preventDefault()
}

return network.registerProtocol('amneziawg', {
	getI18n() {
		return _('AmneziaWG VPN');
	},

	getIfname() {
		return this._ubus('l3_device') || this.sid;
	},

	getPackageName() {
		return 'amneziawg-tools';
	},

	isFloating() {
		return true;
	},

	isVirtual() {
		return true;
	},

	getDevices() {
		return null;
	},

	containsDevice(ifname) {
		return (network.getIfnameOf(ifname) == this.getIfname());
	},

	renderFormOptions(s) {
		var o, ss;

		// -- general ---------------------------------------------------------------------

		o = s.taboption('general', form.Value, 'private_key', _('Private Key'), _('Required. Base64-encoded private key for this interface.'));
		o.password = true;
		o.validate = validateBase64;
		o.rmempty = false;

		o = s.taboption('general', form.Value, 'public_key', _('Public Key'), _('Base64-encoded public key of this interface for sharing.'));
		o.rmempty = false;
		o.write = function() {/* write nothing */};

		o.load = function(section_id) {
			var privKey = s.formvalue(section_id, 'private_key') || uci.get('network', section_id, 'private_key');

			return getPublicAndPrivateKeyFromPrivate(privKey).then(
				function(keypair) {
					return keypair.pub || '';
				},
				function(error) {
					return _('Error getting PublicKey');
			}, this)
		};

		s.taboption('general', cbiKeyPairGenerate, '_gen_server_keypair', ' ');

		o = s.taboption('general', form.Value, 'listen_port', _('Listen Port'), _('Optional. UDP port used for outgoing and incoming packets.'));
		o.datatype = 'port';
		o.placeholder = _('random');
		o.optional = true;

		o = s.taboption('general', form.DynamicList, 'addresses', _('IP Addresses'), _('Recommended. IP addresses of the AmneziaWG interface.'));
		o.datatype = 'ipaddr';
		o.optional = true;

		o = s.taboption('general', form.Flag, 'nohostroute', _('No Host Routes'), _('Optional. Do not create host routes to peers.'));
		o.optional = true;

		o = s.taboption('general', widgets.NetworkSelect, 'tunlink', _('Underlying interface'), _('Optional. Create the host routes to peers via this interface. If empty, the interface with the most specific route to the peer endpoint is used, usually the WAN. It must have a route for the address family of the peer endpoints.'));
		o.exclude = s.section;
		o.nocreate = true;
		o.optional = true;

		o = s.taboption('general', form.Button, '_import', _('Import configuration'), _('Imports settings from an existing AmneziaWG configuration file'));
		o.inputtitle = _('Load configuration…');
		o.onclick = function() {
			return ss.handleConfigImport('full');
		};

		// -- advanced --------------------------------------------------------------------

		o = s.taboption('advanced', form.Value, 'mtu', _('MTU'), _('Optional. Maximum Transmission Unit of tunnel interface.'));
		o.datatype = 'range(0,8940)';
		o.placeholder = '1420';
		o.optional = true;

		o = s.taboption('advanced', form.Value, 'fwmark', _('Firewall Mark'), _('Optional. 32-bit mark for packets during firewall processing. Enter value in hex, starting with <code>0x</code>.'));
		o.optional = true;
		o.validate = function(section_id, value) {
			if (value.length > 0 && !value.match(/^0x[a-fA-F0-9]{1,8}$/))
				return _('Invalid hexadecimal value');

			return true;
		};

		o = s.taboption('advanced', form.DynamicList, 'ip6prefix', _('IPv6 routed prefix'), _('This is the prefix routed to you by your provider for use by clients'));
		o.datatype = 'cidr6';

		// AmneziaWG specific parameters
		try {
			s.tab('amneziawg', _('AmneziaWG Settings'), _('Further information about AmneziaWG interfaces and peers at %s.').format('<a href=\'https://docs.amnezia.org/documentation/amnezia-wg\'>amnezia.org</a>'));
		}
		catch(e) {}

		var awgNames = {
			awg_jc: 'Jc', awg_jmin: 'Jmin', awg_jmax: 'Jmax', awg_s1: 'S1',
			awg_s2: 'S2', awg_s3: 'S3', awg_s4: 'S4', awg_h1: 'H1',
			awg_h2: 'H2', awg_h3: 'H3', awg_h4: 'H4', awg_i1: 'I1',
			awg_i2: 'I2', awg_i3: 'I3', awg_i4: 'I4', awg_i5: 'I5',
			awg_header_protection_key: 'HeaderProtectionKey', awg_content_padding_addition: 'ContentPaddingAddition', awg_rekey_after_time: 'RekeyAfterTime', awg_rekey_timeout: 'RekeyTimeout',
			awg_reject_after_time: 'RejectAfterTime', awg_keepalive_timeout: 'KeepaliveTimeout', awg_max_handshake_attempts: 'MaxHandshakeAttempts', awg_random_trailers: 'RandomTrailers',
			awg_disable_cookies: 'DisableCookies',
		};

		var awgHeaderRange = function(value) {
			var match = String(value || '').match(/^(\d+)(?:-(\d+))?$/);

			if (!match)
				return null;

			var lo = +match[1], hi = (match[2] === undefined) ? lo : +match[2];

			if (lo > hi || hi > 4294967295)
				return null;

			return [lo, hi];
		};

		var awgPaddingBase = { awg_s1: 148, awg_s2: 92, awg_s3: 64, awg_s4: 32 };
		var awgHeaderDefault = { awg_h1: 1, awg_h2: 2, awg_h3: 3, awg_h4: 4 };

		// LuCI uinteger accepts -0 (parseInteger('-0') >= 0); enforce digits here.
		var awgCheckUint16 = function(value) {
			if (value && !/^\d+$/.test(String(value)))
				return _('Expecting a decimal integer between 0 and %d').format(65535);

			return true;
		};

		var awgCheckJmin = function(name, other) {
			return function(section_id, value) {
				var check = awgCheckUint16(value);

				if (check !== true)
					return check;

				var othervalue = s.formvalue(s.section, other);
				var limit = othervalue ? +othervalue : 0;

				if (value && +value > limit)
					return _('%s must not be greater than %s').format(awgNames[name], awgNames[other]);

				return true;
			};
		};

		var awgCheckJmax = function(name, other, jc) {
			return function(section_id, value) {
				var check = awgCheckUint16(value);

				if (check !== true)
					return check;

				var othervalue = s.formvalue(s.section, other);
				var limit = othervalue ? +othervalue : 0;
				var jcvalue = s.formvalue(s.section, jc);

				if (value && +value < limit)
					return _('%s must not be less than %s').format(awgNames[name], awgNames[other]);

				if (jcvalue && +jcvalue > 0 && (!value || +value <= 0))
					return _('%s requires a positive %s').format(awgNames[jc], awgNames[name]);

				return true;
			};
		};

		var awgCheckJc = function(name, other) {
			return function(section_id, value) {
				var check = awgCheckUint16(value);

				if (check !== true)
					return check;

				var limit = s.formvalue(s.section, other);

				if (value && +value > 0 && (!limit || +limit <= 0))
					return _('%s requires a positive %s').format(awgNames[name], awgNames[other]);

				return true;
			};
		};

		var awgCheckPadding = function(name, hpk, paddings) {
			return function(section_id, value) {
				var check = awgCheckUint16(value);

				if (check !== true)
					return check;

				if (s.formvalue(s.section, hpk) && (!value || +value < 12))
					return _('%s must be at least %d when %s is set').format(awgNames[name], 12, awgNames[hpk]);

				var sizes = {};

				for (var i = 0; i < paddings.length; i++) {
					var current = paddings[i];
					var raw = (current === name) ? value : s.formvalue(s.section, current);
					sizes[current] = awgPaddingBase[current] + (raw ? +raw : 0);
				}

				for (var a = 0; a < paddings.length; a++) {
					for (var b = a + 1; b < paddings.length; b++) {
						if (sizes[paddings[a]] === sizes[paddings[b]])
							return _('%s and %s produce the same packet size (%d bytes)').format(awgNames[paddings[a]], awgNames[paddings[b]], sizes[paddings[a]]);
					}
				}

				return true;
			};
		};

		var awgCheckHpk = function(name, paddings) {
			return function(section_id, value) {
				if (!value)
					return true;

				if (validateBase64(section_id, value) !== true)
					return _('Invalid Base64 key string');

				for (var i = 0; i < paddings.length; i++) {
					var size = s.formvalue(s.section, paddings[i]);

					if (!size || +size < 12)
						return _('%s must be at least %d when %s is set').format(awgNames[paddings[i]], 12, awgNames[name]);
				}

				return true;
			};
		};

		var awgCheckHeader = function(name, others) {
			return function(section_id, value) {
				if (!value)
					return true;

				var range = awgHeaderRange(value);

				if (!range)
					return _('%s must be a number or a range, for example 100-200').format(awgNames[name]);

				for (var i = 0; i < others.length; i++) {
					var raw = s.formvalue(s.section, others[i]);
					var other = raw ? awgHeaderRange(raw) : null;
					var fallback = awgHeaderDefault[others[i]];

					if (!raw && fallback != null)
						other = [fallback, fallback];

					if (other && range[0] <= other[1] && other[0] <= range[1])
						return _('%s must not overlap with %s').format(awgNames[name], awgNames[others[i]]);
				}

				return true;
			};
		};

		var awgCheckJunk = function(name) {
			return function(section_id, value) {
				if (!value)
					return true;

				var rest = String(value), size = 0, seen = {};

				while (rest.length) {
					var match = rest.match(/^<([^<>]*)>/);

					if (!match)
						return _('%s must consist of <...> tags, for example <r 128> or <b 0x0102>').format(awgNames[name]);

					var tag = match[1], count, hex = tag.match(/^b 0x([0-9a-fA-F]*)$/);

					if (hex) {
						if (!hex[1].length || hex[1].length % 2)
							return _('%s has an invalid tag: <%s>').format(awgNames[name], tag);

						count = hex[1].length / 2;
					}
					else if (/^[ct]$/.test(tag)) {
						if (seen[tag])
							return _('%s has more than one <%s> tag').format(awgNames[name], tag);
						seen[tag] = true;
						count = 4;
					}
					else if ((hex = tag.match(/^(?:r|rc|rd) (\d+)$/))) {
						count = +hex[1];
					}
					else {
						return _('%s has an invalid tag: <%s>').format(awgNames[name], tag);
					}

					size += count;

					if (size > 65535)
						return _('%s is too long, the packet must not exceed %d bytes').format(awgNames[name], 65535);

					rest = rest.slice(match[0].length);
				}

				return true;
			};
		};

		var awgCheckU16Range = function(section_id, value) {
			if (!value)
				return true;

			var match = String(value).match(/^(\d+)(?:-(\d+))?$/);

			if (!match || +match[1] > 65535 ||
			    (match[2] != null && (+match[2] > 65535 || +match[2] < +match[1])))
				return _('Expecting a value or a range (e.g. 10-20) between 0 and %d').format(65535);

			return true;
		};

		o = s.taboption('amneziawg', form.Value, 'awg_jc', _('Jc'), _('Junk packet count, 0-65535 (recommended 4-12).'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('4');
		o.optional = true;
		o.validate = awgCheckJc('awg_jc', 'awg_jmax');

		o = s.taboption('amneziawg', form.Value, 'awg_jmin', _('Jmin'), _('Junk packet minimum size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('64');
		o.optional = true;
		o.validate = awgCheckJmin('awg_jmin', 'awg_jmax');

		o = s.taboption('amneziawg', form.Value, 'awg_jmax', _('Jmax'), _('Junk packet maximum size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('205');
		o.optional = true;
		o.validate = awgCheckJmax('awg_jmax', 'awg_jmin', 'awg_jc');

		o = s.taboption('amneziawg', form.Value, 'awg_s1', _('S1'), _('Handshake initiation random prefix size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('56');
		o.optional = true;
		o.validate = awgCheckPadding('awg_s1', 'awg_header_protection_key', ['awg_s1', 'awg_s2', 'awg_s3', 'awg_s4']);

		o = s.taboption('amneziawg', form.Value, 'awg_s2', _('S2'), _('Handshake response random prefix size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('48');
		o.optional = true;
		o.validate = awgCheckPadding('awg_s2', 'awg_header_protection_key', ['awg_s1', 'awg_s2', 'awg_s3', 'awg_s4']);

		o = s.taboption('amneziawg', form.Value, 'awg_s3', _('S3'), _('Cookie reply random prefix size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('32');
		o.optional = true;
		o.validate = awgCheckPadding('awg_s3', 'awg_header_protection_key', ['awg_s1', 'awg_s2', 'awg_s3', 'awg_s4']);

		o = s.taboption('amneziawg', form.Value, 'awg_s4', _('S4'), _('Transport packet random prefix size, 0-65535 bytes.'));
		o.datatype = 'and(uinteger,range(0,65535))';
		o.placeholder = _('e.g. %s').format('16');
		o.optional = true;
		o.validate = awgCheckPadding('awg_s4', 'awg_header_protection_key', ['awg_s1', 'awg_s2', 'awg_s3', 'awg_s4']);

		o = s.taboption('amneziawg', form.Value, 'awg_h1', _('H1'), _('Handshake initiation packet type header. Number or range, 0-4294967295. H1-H4 ranges must not overlap.'));
		o.datatype = 'string';
		o.placeholder = _('e.g. %s').format('135792468-135903579');
		o.optional = true;
		o.validate = awgCheckHeader('awg_h1', ['awg_h2', 'awg_h3', 'awg_h4']);

		o = s.taboption('amneziawg', form.Value, 'awg_h2', _('H2'), _('Handshake response packet type header. Number or range, 0-4294967295. H1-H4 ranges must not overlap.'));
		o.datatype = 'string';
		o.placeholder = _('e.g. %s').format('864201357-864312468');
		o.optional = true;
		o.validate = awgCheckHeader('awg_h2', ['awg_h1', 'awg_h3', 'awg_h4']);

		o = s.taboption('amneziawg', form.Value, 'awg_h3', _('H3'), _('Handshake cookie packet type header. Number or range, 0-4294967295. H1-H4 ranges must not overlap.'));
		o.datatype = 'string';
		o.placeholder = _('e.g. %s').format('2198765432-2198876543');
		o.optional = true;
		o.validate = awgCheckHeader('awg_h3', ['awg_h1', 'awg_h2', 'awg_h4']);

		o = s.taboption('amneziawg', form.Value, 'awg_h4', _('H4'), _('Transport packet type header. Number or range, 0-4294967295. H1-H4 ranges must not overlap.'));
		o.datatype = 'string';
		o.placeholder = _('e.g. %s').format('4012345678-4012456789');
		o.optional = true;
		o.validate = awgCheckHeader('awg_h4', ['awg_h1', 'awg_h2', 'awg_h3']);

		o = s.taboption('amneziawg', form.Value, 'awg_i1', _('I1'), _('First special junk packet signature.'));
		o.datatype = 'string';
		o.placeholder = '<r 128>';
		o.optional = true;
		o.validate = awgCheckJunk('awg_i1');

		o = s.taboption('amneziawg', form.Value, 'awg_i2', _('I2'), _('Second special junk packet signature.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckJunk('awg_i2');

		o = s.taboption('amneziawg', form.Value, 'awg_i3', _('I3'), _('Third special junk packet signature.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckJunk('awg_i3');

		o = s.taboption('amneziawg', form.Value, 'awg_i4', _('I4'), _('Fourth special junk packet signature.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckJunk('awg_i4');

		o = s.taboption('amneziawg', form.Value, 'awg_i5', _('I5'), _('Fifth special junk packet signature.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckJunk('awg_i5');

		o = s.taboption('amneziawg', form.Value, 'awg_header_protection_key', _('HeaderProtectionKey'), _('Header protection key shared by both sides. 32-byte Base64 key.'));
		o.datatype = 'string';
		o.optional = true;
		o.password = true;
		o.validate = awgCheckHpk('awg_header_protection_key', ['awg_s1', 'awg_s2', 'awg_s3', 'awg_s4']);

		o = s.taboption('amneziawg', form.Value, 'awg_content_padding_addition', _('ContentPaddingAddition'), _('Content padding addition. Number or range, 0-65535 bytes.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Value, 'awg_rekey_after_time', _('RekeyAfterTime'), _('Rekey after time. Number or range, 0-65535 seconds.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Value, 'awg_rekey_timeout', _('RekeyTimeout'), _('Rekey timeout. Number or range, 0-65535 seconds.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Value, 'awg_reject_after_time', _('RejectAfterTime'), _('Reject after time. Number or range, 0-65535 seconds.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Value, 'awg_keepalive_timeout', _('KeepaliveTimeout'), _('Keepalive timeout. Number or range, 0-65535 seconds.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Value, 'awg_max_handshake_attempts', _('MaxHandshakeAttempts'), _('Maximum handshake attempts. Number or range, 0-65535 attempts.'));
		o.datatype = 'string';
		o.optional = true;
		o.validate = awgCheckU16Range;

		o = s.taboption('amneziawg', form.Flag, 'awg_random_trailers', _('RandomTrailers'), _('Enable random packet trailers.'));
		o.optional = true;

		o = s.taboption('amneziawg', form.Flag, 'awg_disable_cookies', _('DisableCookies'), _('Disable cookie messages.'));
		o.optional = true;

		// -- peers -----------------------------------------------------------------------

		try {
			s.tab('peers', _('Peers'), _('Further information about AmneziaWG interfaces and peers at %s.').format('<a href=\'https://docs.amnezia.org/documentation/amnezia-wg\'>amnezia.org</a>'));
		}
		catch(e) {}

		o = s.taboption('peers', form.SectionValue, '_peers', form.GridSection, 'amneziawg_%s'.format(s.section));
		o.depends('proto', 'amneziawg');

		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;
		ss.addbtntitle = _('Add peer');
		ss.nodescriptions = true;
		ss.modaltitle = _('Edit peer');
		ss.sortable = true;

		ss.handleDragConfig = function(ev) {
			ev.stopPropagation();
			ev.preventDefault();
			ev.dataTransfer.dropEffect = 'copy';
		};

		ss.handleDropConfig = function(mode, ev) {
			var file = ev.dataTransfer.files[0],
			    nodes = ev.currentTarget,
			    input = nodes.querySelector('textarea'),
			    reader = new FileReader();

			if (file) {
				reader.onload = function(rev) {
					input.value = rev.target.result.trim();
					ss.handleApplyConfig(mode, nodes, file.name, ev);
				};

				reader.readAsText(file);
			}

			ev.stopPropagation();
			ev.preventDefault();
		};

		ss.parseConfig = function(data) {
			var lines = String(data).split(/(\r?\n)+/),
			    section = null,
			    config = { peers: [] },
			    s;

			for (var i = 0; i < lines.length; i++) {
				var line = lines[i].replace(/#.*$/, '').trim();

				if (line.match(/^\[(\w+)\]$/)) {
					section = RegExp.$1.toLowerCase();

					if (section == 'peer')
						config.peers.push(s = {});
					else
						s = config;
				}
				else if (section && line.match(/^(\w+)\s*=\s*(.*)$/)) {
					var key = RegExp.$1,
					    val = RegExp.$2.trim();

					// Validate AWG booleans before a repeated directive can overwrite them.
					const flag = section == 'interface' && [['randomtrailers', 'RandomTrailers'], ['disablecookies', 'DisableCookies']].find(entry => entry[0] == key.toLowerCase());
					if (flag) {
						if (!/^(?:on|off|0|1)$/i.test(val))
							return _('%s setting is invalid').format(flag[1]);
						val = /^(?:on|1)$/i.test(val) ? '1' : '0';
					}

					if (val.length) {
						const k = section + '_' + key.toLowerCase();

						/* list-valued directives may be repeated */
						if (/^(address|dns|allowedips)$/.test(key.toLowerCase()) && s[k])
							s[k] += ',' + val;
						else
							s[k] = val;
					}
				}
			}

			if (config.interface_address) {
				config.interface_address = config.interface_address.split(/[, ]+/);

				for (let cfia of config.interface_address)
					if (!stubValidator.apply('ipaddr', cfia))
						return _('Address setting is invalid');
			}

			if (config.interface_dns) {
				config.interface_dns = config.interface_dns.split(/[, ]+/);

				for (let cfid of config.interface_dns)
					if (!stubValidator.apply('ipaddr', cfid, ['nomask']))
						return _('DNS setting is invalid');
			}

			if (!config.interface_privatekey || validateBase64(null, config.interface_privatekey) !== true)
				return _('PrivateKey setting is missing or invalid');

			if (!stubValidator.apply('port', config.interface_listenport || '0'))
				return _('ListenPort setting is invalid');

			for (let pconf of config.peers) {
				if (pconf.peer_publickey != null && validateBase64(null, pconf.peer_publickey) !== true)
					return _('PublicKey setting is invalid');

				if (pconf.peer_presharedkey != null && validateBase64(null, pconf.peer_presharedkey) !== true)
					return _('PresharedKey setting is invalid');

				if (pconf.peer_allowedips) {
					pconf.peer_allowedips = pconf.peer_allowedips.split(/[, ]+/);

					for (var j = 0; j < pconf.peer_allowedips.length; j++)
						if (!stubValidator.apply('ipaddr', pconf.peer_allowedips[j]))
							return _('AllowedIPs setting is invalid');
				}
				else {
					pconf.peer_allowedips = [ '0.0.0.0/0', '::/0' ];
				}

				if (pconf.peer_endpoint) {
					var host_port = pconf.peer_endpoint.match(/^\[([a-fA-F0-9:]+)\]:(\d+)$/) || pconf.peer_endpoint.match(/^(.+):(\d+)$/);

					if (!host_port || !stubValidator.apply('host', host_port[1]) || !stubValidator.apply('port', host_port[2]))
						return _('Endpoint setting is invalid');

					pconf.peer_endpoint = [ host_port[1], host_port[2] ];
				}

				if (pconf.peer_persistentkeepalive == 'off' || pconf.peer_persistentkeepalive == '0')
					delete pconf.peer_persistentkeepalive;

				if (awgCheckU16Range(null, pconf.peer_persistentkeepalive) !== true)
					return _('PersistentKeepAlive setting is invalid');
			}

			return config;
		};

		function getImportPeer(publicKey, comment) {
			const type = 'amneziawg_' + s.section;
			const [peer, ...duplicates] = publicKey
				? uci.sections('network', type).filter(peer => peer.public_key === publicKey)
				: [];

			for (const duplicate of duplicates)
				uci.remove('network', duplicate['.name']);

			if (peer)
				return peer['.name'];

			const sid = uci.add('network', type);
			uci.set('network', sid, 'description', comment || _('Imported peer configuration'));
			return sid;
		}

		ss.handleApplyConfig = function(mode, nodes, comment, ev) {
			const input = nodes.querySelector('textarea').value;
			const error = nodes.querySelector('.alert-message');
			const cancel = nodes.nextElementSibling.querySelector('.btn');
			const config = this.parseConfig(input);

			if (typeof(config) == 'string') {
				error.firstChild.data = _('Cannot parse configuration: %s').format(config);
				error.style.display = 'block';
				return;
			}

			if (mode == 'full') {
				const prv = s.formvalue(s.section, 'private_key');

				if (prv && prv != config.interface_privatekey && !confirm(_('Overwrite the current settings with the imported configuration?')))
					return;

				return getPublicAndPrivateKeyFromPrivate(config.interface_privatekey).then(function(keypair) {
					s.getOption('private_key').getUIElement(s.section).setValue(keypair.priv);
					s.getOption('public_key').getUIElement(s.section).setValue(keypair.pub);
					s.getOption('listen_port').getUIElement(s.section).setValue(config.interface_listenport || '');
					s.getOption('addresses').getUIElement(s.section).setValue(config.interface_address);

					// AmneziaWG specific parameters
					s.getOption('awg_jc').getUIElement(s.section).setValue(config.interface_jc || '');
					s.getOption('awg_jmin').getUIElement(s.section).setValue(config.interface_jmin || '');
					s.getOption('awg_jmax').getUIElement(s.section).setValue(config.interface_jmax || '');
					s.getOption('awg_s1').getUIElement(s.section).setValue(config.interface_s1 || '');
					s.getOption('awg_s2').getUIElement(s.section).setValue(config.interface_s2 || '');
					s.getOption('awg_s3').getUIElement(s.section).setValue(config.interface_s3 || '');
					s.getOption('awg_s4').getUIElement(s.section).setValue(config.interface_s4 || '');
					s.getOption('awg_h1').getUIElement(s.section).setValue(config.interface_h1 || '');
					s.getOption('awg_h2').getUIElement(s.section).setValue(config.interface_h2 || '');
					s.getOption('awg_h3').getUIElement(s.section).setValue(config.interface_h3 || '');
					s.getOption('awg_h4').getUIElement(s.section).setValue(config.interface_h4 || '');
					s.getOption('awg_i1').getUIElement(s.section).setValue(config.interface_i1 || '');
					s.getOption('awg_i2').getUIElement(s.section).setValue(config.interface_i2 || '');
					s.getOption('awg_i3').getUIElement(s.section).setValue(config.interface_i3 || '');
					s.getOption('awg_i4').getUIElement(s.section).setValue(config.interface_i4 || '');
					s.getOption('awg_i5').getUIElement(s.section).setValue(config.interface_i5 || '');
					s.getOption('awg_header_protection_key').getUIElement(s.section).setValue(config.interface_headerprotectionkey || '');
					s.getOption('awg_content_padding_addition').getUIElement(s.section).setValue(config.interface_contentpaddingaddition || '');
					s.getOption('awg_rekey_after_time').getUIElement(s.section).setValue(config.interface_rekeyaftertime || '');
					s.getOption('awg_rekey_timeout').getUIElement(s.section).setValue(config.interface_rekeytimeout || '');
					s.getOption('awg_reject_after_time').getUIElement(s.section).setValue(config.interface_rejectaftertime || '');
					s.getOption('awg_keepalive_timeout').getUIElement(s.section).setValue(config.interface_keepalivetimeout || '');
					s.getOption('awg_max_handshake_attempts').getUIElement(s.section).setValue(config.interface_maxhandshakeattempts || '');
					s.getOption('awg_random_trailers').getUIElement(s.section).setValue(config.interface_randomtrailers === '1' ? '1' : '0');
					s.getOption('awg_disable_cookies').getUIElement(s.section).setValue(config.interface_disablecookies === '1' ? '1' : '0');

					if (config.interface_dns)
						s.getOption('dns').getUIElement(s.section).setValue(config.interface_dns);

					for (let pconf of config.peers) {
						const sid = getImportPeer(pconf.peer_publickey, comment);

						uci.set('network', sid, 'public_key', pconf.peer_publickey);
						uci.set('network', sid, 'preshared_key', pconf.peer_presharedkey);
						uci.set('network', sid, 'allowed_ips', pconf.peer_allowedips);
						uci.set('network', sid, 'persistent_keepalive', pconf.peer_persistentkeepalive);

						uci.set('network', sid, 'endpoint_host', pconf.peer_endpoint?.[0]);
						uci.set('network', sid, 'endpoint_port', pconf.peer_endpoint?.[1]);
					}

					return s.map.save(null, true);
				}).then(function() {
					cancel.click();
				}, function(err) {
					error.firstChild.data = _('Cannot parse configuration: %s').format(err.message);
					error.style.display = 'block';
				});
			}
			else {
				return getPublicAndPrivateKeyFromPrivate(config.interface_privatekey).then(function(keypair) {
					const sid = getImportPeer(keypair.pub, comment);
					const pub = s.formvalue(s.section, 'public_key');
					const pconf = config.peers.find(peer => peer.peer_publickey === pub);

					uci.set('network', sid, 'public_key', keypair.pub);
					uci.set('network', sid, 'private_key', keypair.priv);

					uci.set('network', sid, 'preshared_key', pconf?.peer_presharedkey);
					uci.set('network', sid, 'persistent_keepalive', pconf?.peer_persistentkeepalive);

					/* the peer may use the addresses assigned to the imported interface */
					uci.set('network', sid, 'allowed_ips', config.interface_address?.map(function(addr) {
						const ip = addr.split('/')[0];
						return ip + (ip.indexOf(':') > -1 ? '/128' : '/32');
					}));

					return s.map.save(null, true);
				}).then(function() {
					cancel.click();
				}, function(err) {
					error.firstChild.data = _('Cannot parse configuration: %s').format(err.message);
					error.style.display = 'block';
				});
			}
		};

		ss.handleConfigImport = function(mode) {
			const mapNode = ss.getActiveModalMap();
			const headNode = mapNode.parentNode.querySelector('h4');

			const nodes = E('div', {
				'dragover': this.handleDragConfig,
				'drop': this.handleDropConfig.bind(this, mode)
			}, [
				E([], (mode == 'full') ? [
					E('p', _('Drag or paste a valid <em>*.conf</em> file below to configure the local AmneziaWG interface.'))
				] : [
					E('p', _('Paste or drag an AmneziaWG configuration (commonly <em>awg0.conf</em>) from another system below to create a matching peer entry allowing that system to connect to the local AmneziaWG interface.')),
					E('p', _('To configure fully the local AmneziaWG interface from an existing (e.g. provider supplied) configuration file, use the <strong><a class="full-import" href="#">configuration import</a></strong> instead.'))
				]),
				E('p', [
					E('textarea', {
						'placeholder': (mode == 'full')
							? _('Paste or drag supplied AmneziaWG configuration file…')
							: _('Paste or drag AmneziaWG peer configuration (awg0.conf) file…'),
						'style': 'height:5em;width:100%; white-space:pre'
					})
				]),
				E('div', {
					'class': 'alert-message',
					'style': 'display:none'
				}, [''])
			]);

			const cancelFn = function() {
				nodes.parentNode.removeChild(nodes.nextSibling);
				nodes.parentNode.removeChild(nodes);
				mapNode.classList.remove('hidden');
				mapNode.nextSibling.classList.remove('hidden');
				headNode.removeChild(headNode.lastChild);
				window.removeEventListener('dragover', handleWindowDragDropIgnore);
				window.removeEventListener('drop', handleWindowDragDropIgnore);
			};

			const a = nodes.querySelector('a.full-import');

			if (a) {
				a.addEventListener('click', ui.createHandlerFn(this, function(mode) {
					cancelFn();
					this.handleConfigImport('full');
				}));
			}

			mapNode.classList.add('hidden');
			mapNode.nextElementSibling.classList.add('hidden');

			headNode.appendChild(E('span', [ ' » ', (mode == 'full') ? _('Import configuration') : _('Import as peer') ]));
			mapNode.parentNode.appendChild(E([], [
				nodes,
				E('div', {
					'class': 'right'
				}, [
					E('button', {
						'class': 'btn',
						'click': cancelFn
					}, [ _('Cancel') ]),
					' ',
					E('button', {
						'class': 'btn primary',
						'click': ui.createHandlerFn(this, 'handleApplyConfig', mode, nodes, null)
					}, [ _('Import settings') ])
				])
			]));

			window.addEventListener('dragover', handleWindowDragDropIgnore);
			window.addEventListener('drop', handleWindowDragDropIgnore);
		};

		ss.renderSectionAdd = function(/* ... */) {
			const nodes = this.super('renderSectionAdd', arguments);

			nodes.appendChild(E('button', {
				'class': 'btn',
				'click': ui.createHandlerFn(this, 'handleConfigImport', 'peer')
			}, [ _('Import configuration as peer…') ]));

			return nodes;
		};

		ss.renderSectionPlaceholder = function() {
			return E('em', _('No peers defined yet.'));
		};

		o = ss.option(form.Flag, 'disabled', _('Disabled'), _('Enable / Disable peer. Restart amneziawg interface to apply changes.'));
		o.editable = true;
		o.optional = true;
		o.width = '5%';

		o = ss.option(form.Value, 'description', _('Description'), _('Optional. Description of peer.'));
		o.placeholder = 'My Peer';
		o.datatype = 'string';
		o.optional = true;
		o.width = '30%';
		o.textvalue = function(section_id) {
			const dis = ss.getOption('disabled');
			const pub = ss.getOption('public_key');
			const prv = ss.getOption('private_key');
			const psk = ss.getOption('preshared_key');
			const name = this.cfgvalue(section_id);
			const key = pub.cfgvalue(section_id);

			const desc = [
				E('p', [
					name ? E('span', [ name ]) : E('em', [ _('Untitled peer') ])
				])
			];

			if (dis.cfgvalue(section_id) == '1')
				desc.push(E('span', {
					'class': 'ifacebadge',
					'data-tooltip': _('AmneziaWG peer is disabled')
				}, [
					E('em', [ _('Disabled', 'Label indicating that AmneziaWG peer is disabled') ])
				]), ' ');

			if (!key || !pub.isValid(section_id)) {
				desc.push(E('span', {
					'class': 'ifacebadge',
					'data-tooltip': _('Public key is missing')
				}, [
					E('em', [ _('Key missing', 'Label indicating that AmneziaWG peer lacks public key') ])
				]));
			}
			else {
				desc.push(
					E('span', {
						'class': 'ifacebadge',
						'data-tooltip': _('Public key: %h', 'Tooltip displaying full AmneziaWG peer public key').format(key)
					}, [
						E('code', [ key.replace(/^(.{5}).+(.{6})$/, '$1…$2') ])
					]),
					' ',
					(prv.cfgvalue(section_id) && prv.isValid(section_id))
						? E('span', {
							'class': 'ifacebadge',
							'data-tooltip': _('Private key present')
						}, [ _('Private', 'Label indicating that AmneziaWG peer private key is stored') ]) : '',
					' ',
					(psk.cfgvalue(section_id) && psk.isValid(section_id))
						? E('span', {
							'class': 'ifacebadge',
							'data-tooltip': _('Preshared key in use')
						}, [ _('PSK', 'Label indicating that AmneziaWG peer uses a PSK') ]) : ''
				);
			}

			return E([], desc);
		};

		function handleKeyChange(ev, section_id, value) {
			const prv = this.section.getUIElement(section_id, 'private_key');
			const btn = this.map.findElement('.btn.qr-code');

			btn.disabled = (!prv.isValid() || !prv.getValue());
		}

		o = ss.option(form.Value, 'public_key', _('Public Key'), _('Required. Public key of the AmneziaWG peer.'));
		o.modalonly = true;
		o.validate = validateBase64;
		o.onchange = handleKeyChange;

		o = ss.option(form.Value, 'private_key', _('Private Key'), _('Optional. Private key of the AmneziaWG peer. The key is not required for establishing a connection but allows generating a peer configuration or QR code if available. It can be removed after the configuration has been exported.'));
		o.modalonly = true;
		o.validate = validateBase64;
		o.onchange = handleKeyChange;
		o.password = true;

		o = ss.option(cbiKeyPairGenerate, '_gen_peer_keypair', ' ');
		o.modalonly = true;

		o = ss.option(form.Value, 'preshared_key', _('Preshared Key'), _('Optional. Base64-encoded preshared key. Adds in an additional layer of symmetric-key cryptography for post-quantum resistance.'));
		o.modalonly = true;
		o.validate = validateBase64;
		o.password = true;

		o = ss.option(form.DummyValue, '_gen_psk', ' ');
		o.modalonly = true;
		o.cfgvalue = function(section_id, value) {
			return E('button', {
				'class': 'btn',
				'click': ui.createHandlerFn(this, function(section_id, ev) {
					var psk = this.section.getUIElement(section_id, 'preshared_key'),
					    map = this.map;

					return generatePsk().then(function(key) {
						psk.setValue(key);
						map.save(null, true);
					});
				}, section_id)
			}, [ _('Generate preshared key') ]);
		};

		o = ss.option(form.DynamicList, 'allowed_ips', _('Allowed IPs'), _("Optional. IP addresses and prefixes that this peer is allowed to use inside the tunnel. Usually the peer's tunnel IP addresses and the networks the peer routes through the tunnel."));
		o.datatype = 'ipaddr';
		o.textvalue = function(section_id) {
			const ips = L.toArray(this.cfgvalue(section_id));
			const list = [];

			for (var i = 0; i < ips.length; i++) {
				if (i > 7) {
					list.push(E('em', {
						'class': 'ifacebadge cbi-tooltip-container'
					}, [
						_('+ %d more', 'Label indicating further amount of allowed ips').format(ips.length - i),
						E('span', {
							'class': 'cbi-tooltip'
						}, [
							E('ul', ips.map(function(ip) {
								return E('li', [
									E('span', { 'class': 'ifacebadge' }, [ ip ])
								]);
							}))
						])
					]));

					break;
				}

				list.push(E('span', { 'class': 'ifacebadge' }, [ ips[i] ]));
			}

			if (!list.length)
				list.push('*');

			return E('span', { 'style': 'display:inline-flex;flex-wrap:wrap;gap:.125em' }, list);
		};

		o = ss.option(form.Flag, 'route_allowed_ips', _('Route Allowed IPs'), _('Optional. Create routes for Allowed IPs for this peer.'));
		o.modalonly = true;

		o = ss.option(form.Value, 'endpoint_host', _('Endpoint Host'), _('Optional. Host of peer. Names are resolved prior to bringing up the interface.'));
		o.placeholder = 'vpn.example.com';
		o.datatype = 'host';
		o.textvalue = function(section_id) {
			const host = this.cfgvalue(section_id);
			const port = this.section.cfgvalue(section_id, 'endpoint_port');

			return (host && port)
				? '%h:%d'.format(host, port)
				: (host
					? '%h:*'.format(host)
					: (port
						? '*:%d'.format(port)
						: '*'));
		};

		o = ss.option(form.Value, 'endpoint_port', _('Endpoint Port'), _('Optional. Port of peer.'));
		o.modalonly = true;
		o.placeholder = '51820';
		o.datatype = 'port';

		o = ss.option(form.Value, 'persistent_keepalive', _('Persistent Keep Alive'), _('Optional. Seconds between keep alive messages. Number or range, 0-65535 seconds. Default is 0 (disabled).'));
		o.modalonly = true;
		o.datatype = 'string';
		o.validate = awgCheckU16Range;
		o.placeholder = '0';

		o = ss.option(form.DummyValue, '_keyops', _('Configuration Export'),
			_('Generates a configuration suitable for import on an AmneziaWG peer'));

		o.modalonly = true;

		o.createPeerConfig = function(section_id, endpoint, ips, eips, dns) {
			const pub = s.formvalue(s.section, 'public_key');
			const port = s.formvalue(s.section, 'listen_port') || '51820';

			// AmneziaWG specific parameters
			const jc = s.formvalue(s.section, 'awg_jc');
			const jmin = s.formvalue(s.section, 'awg_jmin');
			const jmax = s.formvalue(s.section, 'awg_jmax');
			const s1 = s.formvalue(s.section, 'awg_s1');
			const s2 = s.formvalue(s.section, 'awg_s2');
			const s3 = s.formvalue(s.section, 'awg_s3');
			const s4 = s.formvalue(s.section, 'awg_s4');
			const h1 = s.formvalue(s.section, 'awg_h1');
			const h2 = s.formvalue(s.section, 'awg_h2');
			const h3 = s.formvalue(s.section, 'awg_h3');
			const h4 = s.formvalue(s.section, 'awg_h4');
			const i1 = s.formvalue(s.section, 'awg_i1');
			const i2 = s.formvalue(s.section, 'awg_i2');
			const i3 = s.formvalue(s.section, 'awg_i3');
			const i4 = s.formvalue(s.section, 'awg_i4');
			const i5 = s.formvalue(s.section, 'awg_i5');
			const headerprotectionkey = s.formvalue(s.section, 'awg_header_protection_key');
			const contentpaddingaddition = s.formvalue(s.section, 'awg_content_padding_addition');
			const rekeyaftertime = s.formvalue(s.section, 'awg_rekey_after_time');
			const rekeytimeout = s.formvalue(s.section, 'awg_rekey_timeout');
			const rejectaftertime = s.formvalue(s.section, 'awg_reject_after_time');
			const keepalivetimeout = s.formvalue(s.section, 'awg_keepalive_timeout');
			const maxhandshakeattempts = s.formvalue(s.section, 'awg_max_handshake_attempts');
			const randomtrailers = s.formvalue(s.section, 'awg_random_trailers');
			const disablecookies = s.formvalue(s.section, 'awg_disable_cookies');
			const prv = this.section.formvalue(section_id, 'private_key');
			const psk = this.section.formvalue(section_id, 'preshared_key');
			const eport = this.section.formvalue(section_id, 'endpoint_port');
			const keep = this.section.formvalue(section_id, 'persistent_keepalive');

			// If endpoint is IPv6 we must escape it with []
			if (endpoint.indexOf(':') > 0) {
				endpoint = '['+endpoint+']';
			}

			return [
				'[Interface]',
				'PrivateKey = ' + prv,
				eips && eips.length ? 'Address = ' + eips.join(', ') : '# Address not defined',
				eport ? 'ListenPort = ' + eport : '# ListenPort not defined',
				dns && dns.length ? 'DNS = ' + dns.join(', ') : '# DNS not defined',
				// AmneziaWG specific parameters
				jc ? 'Jc = ' + jc : '# Jc not defined',
				jmin ? 'Jmin = ' + jmin : '# Jmin not defined',
				jmax ? 'Jmax = ' + jmax : '# Jmax not defined',
				s1 ? 'S1 = ' + s1 : '# S1 not defined',
				s2 ? 'S2 = ' + s2 : '# S2 not defined',
				s3 ? 'S3 = ' + s3 : '# S3 not defined',
				s4 ? 'S4 = ' + s4 : '# S4 not defined',
				h1 ? 'H1 = ' + h1 : '# H1 not defined',
				h2 ? 'H2 = ' + h2 : '# H2 not defined',
				h3 ? 'H3 = ' + h3 : '# H3 not defined',
				h4 ? 'H4 = ' + h4 : '# H4 not defined',
				i1 ? 'I1 = ' + i1 : '# I1 not defined',
				i2 ? 'I2 = ' + i2 : '# I2 not defined',
				i3 ? 'I3 = ' + i3 : '# I3 not defined',
				i4 ? 'I4 = ' + i4 : '# I4 not defined',
				i5 ? 'I5 = ' + i5 : '# I5 not defined',
				headerprotectionkey ? 'HeaderProtectionKey = ' + headerprotectionkey : '# HeaderProtectionKey not defined',
				contentpaddingaddition ? 'ContentPaddingAddition = ' + contentpaddingaddition : '# ContentPaddingAddition not defined',
				rekeyaftertime ? 'RekeyAfterTime = ' + rekeyaftertime : '# RekeyAfterTime not defined',
				rekeytimeout ? 'RekeyTimeout = ' + rekeytimeout : '# RekeyTimeout not defined',
				rejectaftertime ? 'RejectAfterTime = ' + rejectaftertime : '# RejectAfterTime not defined',
				keepalivetimeout ? 'KeepaliveTimeout = ' + keepalivetimeout : '# KeepaliveTimeout not defined',
				maxhandshakeattempts ? 'MaxHandshakeAttempts = ' + maxhandshakeattempts : '# MaxHandshakeAttempts not defined',
				randomtrailers == '1' ? 'RandomTrailers = 1' : '# RandomTrailers not defined',
				disablecookies == '1' ? 'DisableCookies = 1' : '# DisableCookies not defined',
				'',
				'[Peer]',
				'PublicKey = ' + pub,
				psk ? 'PresharedKey = ' + psk : '# PresharedKey not used',
				ips && ips.length ? 'AllowedIPs = ' + ips.join(', ') : '# AllowedIPs not defined',
				endpoint ? 'Endpoint = ' + endpoint + ':' + port : '# Endpoint not defined',
				keep ? 'PersistentKeepAlive = ' + keep : '# PersistentKeepAlive not defined'
			].join('\n');
		};

		o.handleGenerateQR = function(section_id, ev) {
			const mapNode = ss.getActiveModalMap();
			const headNode = mapNode.parentNode.querySelector('h4');
			const configGenerator = this.createPeerConfig.bind(this, section_id);
			const parent = this.map;
			const eips = this.section.formvalue(section_id, 'allowed_ips');

			return Promise.all([
				network.getWANNetworks(),
				network.getWAN6Networks(),
				network.getNetwork('lan'),
				L.resolveDefault(uci.load('ddns')),
				L.resolveDefault(uci.load('system')),
				parent.save(null, true)
			]).then(function([wNets, w6Nets, lnet]) {
				const hostnames = [];

				uci.sections('ddns', 'service', function(s) {
					if (typeof(s?.lookup_host) == 'string' && s?.enabled == '1')
						hostnames.push(s.lookup_host);
				});

				uci.sections('system', 'system', function(s) {
					if (typeof(s?.hostname) == 'string' && s?.hostname?.indexOf('.') > 0)
						hostnames.push(s.hostname);
				});

				for (let wNet of wNets)
					hostnames.push.apply(hostnames, wNet.getIPAddrs().map(function(ip) { return ip.split('/')[0] }));

				for (let w6Net of w6Nets)
					hostnames.push.apply(hostnames, w6Net.getIP6Addrs().map(function(ip) { return ip.split('/')[0] }));

				const ips = [ '0.0.0.0/0', '::/0' ];

				const dns = [];

				if (lnet) {
					const lanIp = lnet.getIPAddr();
					if (lanIp) {
						dns.unshift(lanIp)
					}
				}

				let qrm, qrs, qro;

				qrm = new form.JSONMap({ config: { endpoint: hostnames[0] || '', allowed_ips: ips, addresses: eips, dns_servers: dns } }, null, _('The generated configuration can be imported into an AmneziaWG client application to set up a connection towards this device.'));
				qrm.parent = parent;

				qrs = qrm.section(form.NamedSection, 'config');

				function handleConfigChange(ev, section_id, value) {
					const code = this.map.findElement('.qr-code');
					const conf = this.map.findElement('.client-config');
					const endpoint = this.section.getUIElement(section_id, 'endpoint');
					const ips = this.section.getUIElement(section_id, 'allowed_ips');
					const eips = this.section.getUIElement(section_id, 'addresses');
					const dns = this.section.getUIElement(section_id, 'dns_servers');

					if (this.isValid(section_id)) {
						conf.firstChild.data = configGenerator(endpoint.getValue(), ips.getValue(), eips.getValue(), dns.getValue());
						code.style.opacity = '.5';

						buildSVGQRCode(conf.firstChild.data, code);
					}
				};

				qro = qrs.option(form.Value, 'endpoint', _('Connection endpoint'), _('The public hostname or IP address of this system the peer should connect to. This usually is a static public IP address, a static hostname or a DDNS domain.'));
				qro.datatype = 'or(ipaddr,hostname)';
				hostnames.forEach(function(hostname) { qro.value(hostname) });
				qro.onchange = handleConfigChange;

				qro = qrs.option(form.DynamicList, 'allowed_ips', _('Allowed IPs'), _('IP addresses that are allowed inside the tunnel. The peer will accept tunnelled packets with source IP addresses matching this list and route back packets with matching destination IP.'));
				qro.datatype = 'ipaddr';
				qro.default = ips;
				ips.forEach(function(ip) { qro.value(ip) });
				qro.onchange = handleConfigChange;

				qro = qrs.option(form.DynamicList, 'dns_servers', _('DNS Servers'), _('DNS servers for the remote clients using this tunnel to your openwrt device. Some amneziawg clients require this to be set.'));
				qro.datatype = 'ipaddr';
				qro.default = dns;
				qro.onchange = handleConfigChange;

				qro = qrs.option(form.DynamicList, 'addresses', _('Addresses'), _('IP addresses for the peer to use inside the tunnel. Some clients require this setting.'));
				qro.datatype = 'ipaddr';
				qro.default = eips;
				eips.forEach(function(eip) { qro.value(eip) });
				qro.onchange = handleConfigChange;

				qro = qrs.option(form.DummyValue, 'output');
				qro.renderWidget = function() {
					const peer_config = configGenerator(hostnames[0], ips, eips, dns);

					const node = E('div', {
						'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:.5em;width:100%'
					}, [
						E('div', {
							'class': 'qr-code',
							'style': 'width:320px;flex:0 1 320px;text-align:center'
						}, [
							E('em', { 'class': 'spinning' }, [ _('Generating QR code…') ])
						]),
						E('pre', {
							'class': 'client-config',
							'style': 'flex:1;white-space:pre;overflow:auto',
							'click'(ev) {
								const sel = window.getSelection();
								const range = document.createRange();

								range.selectNodeContents(ev.currentTarget);

								sel.removeAllRanges();
								sel.addRange(range);
							}
						}, [ peer_config ])
					]);

					const linkdiv = E('div', {
						'style': 'width:100%;text-align:center'
					}, [
						E('button', {
							'class': 'btn',
							'click'(ev) {
								ev.preventDefault();

								const current_config = node.querySelector('.client-config').textContent;
								const blob = new Blob([current_config], { type: 'text/plain' });
								const url = URL.createObjectURL(blob);
								const a = document.createElement('a');

								a.href = url;
								a.download = 'amneziawg-peer.conf';
								document.body.appendChild(a);
								a.click();
								document.body.removeChild(a);
								URL.revokeObjectURL(url);
							}
						}, [ _('Download peer configuration file') ])
					]);

					buildSVGQRCode(peer_config, node.firstChild);
					node.appendChild(linkdiv);

					return node;
				};

				return qrm.render().then(function(nodes) {
					// stash the current dialogue style (visible)
					const dStyle = mapNode.style;
					// hide the current modal window
					mapNode.style.display = 'none';
					// stash the current button row style (visible)
					const bRowStyle = mapNode.nextElementSibling.style;
					// hide the [ Dismiss | Save ] button row
					mapNode.nextElementSibling.style.display = 'none';

					headNode.appendChild(E('span', [ ' » ', _('Generate configuration') ]));
					mapNode.parentNode.appendChild(E([], [
						nodes,
						E('div', {
							'class': 'right'
						}, [
							E('button', {
								'class': 'btn',
								'click'() {
									// Remove QR code button (row)
									nodes.parentNode.removeChild(nodes.nextSibling);
									// Remove QR code form
									nodes.parentNode.removeChild(nodes);
									// unhide the WiFi modal dialogue
									mapNode.style = dStyle;
									// Revert button row style to visible again
									mapNode.nextSibling.style = bRowStyle;
									// Remove the H4 span (») title
									headNode.removeChild(headNode.lastChild);
								}
							}, [ _('Back to peer configuration') ])
						])
					]));

					if (!s.formvalue(s.section, 'listen_port')) {
						nodes.appendChild(E('div', { 'class': 'alert-message' }, [
							E('p', [
								_('No fixed interface listening port defined, peers might not be able to initiate connections to this AmneziaWG instance!')
							])
						]));
					}
				});
			});
		};

		o.cfgvalue = function(section_id, value) {
			var privkey = this.section.cfgvalue(section_id, 'private_key');

			return E('button', {
				'class': 'btn qr-code',
				'style': 'display:inline-flex;align-items:center;gap:.5em',
				'click': ui.createHandlerFn(this, 'handleGenerateQR', section_id),
				'disabled': privkey ? null : ''
			}, [
				Object.assign(E(qrIcon), { style: 'width:22px;height:22px' }),
				_('Generate configuration…')
			]);
		};
	},

	deleteConfiguration() {
		uci.sections('network', 'amneziawg_%s'.format(this.sid), function(s) {
			uci.remove('network', s['.name']);
		});
	}
});
