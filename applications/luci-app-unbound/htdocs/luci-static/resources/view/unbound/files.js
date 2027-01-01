'use strict';
'require form';
'require fs';
'require request';
'require rpc';
'require uci';
'require view';

const FILENAMES = {
	adb: ['/var/lib/unbound/adb_list.overall', '/var/lib/unbound/adb_list.adblock-fast'],
	dhcp: '/var/lib/unbound/dhcp.conf',
	edituci: '/etc/config/unbound',
	extended: '/etc/unbound/unbound_ext.conf',
	manual_edit: '/etc/unbound/unbound.conf',
	manual_show: '/var/lib/unbound/unbound.conf',
	server: '/etc/unbound/unbound_srv.conf',
}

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
 * Read a file via cgi-download and stop after MAX_SIZE bytes, rpcd
 * file.read refuses files of 256 KiB and more (e.g. adblock lists).
 */
function readLimited(path) {
	let partial = null;
	const postdata = 'sessionid=%s&path=%s'
		.format(encodeURIComponent(L.env.sessionid), encodeURIComponent(path));

	return request.post(L.env.cgi_base + '/cgi-download', postdata, {
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		responseType: 'text',
		responseProgress: (ev) => {
			const xhr = ev.target;

			if (partial === null && ev.loaded > MAX_SIZE) {
				partial = capText(xhr.responseText)[0];
				xhr.abort();
			}
		}
	}).then((res) => {
		if (!res.ok || res.status != 200)
			throw new Error(res.statusText);

		const [content, truncated] = capText(res.text() || '');

		return { path: path, content: content, truncated: truncated };
	}, (err) => {
		if (partial === null)
			throw err;

		return { path: path, content: partial, truncated: true };
	});
}

function showContent(file) {
	if (!file.truncated)
		return file.content;

	return file.content.trim() + '\n\n' + _('Output truncated after %d KiB.').format(MAX_SIZE / 1024);
}

const GUIDES_URL = 'https://openwrt.org/docs/guide-user/services/dns/unbound';
const HELP_URL = 'https://github.com/openwrt/packages/blob/master/net/unbound/files/README.md';

const callRcInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: ['name', 'action'],
	expect: { result: false }
});

return view.extend({
	load() {
		return Promise.all([
			uci.load('unbound'),
			Promise.all(FILENAMES['adb'].map(path => L.resolveDefault(readLimited(path), null)))
				.then(files => files.find(file => file?.content) || { content: '' }),
			L.resolveDefault(readLimited(FILENAMES['dhcp']), { content: '' }),
			L.resolveDefault(readLimited(FILENAMES['manual_show']), { content: '' }),
		]);
	},

	render([ub_uci, adb_c, dhcp_c, manual_show_c]) {

		const m = new form.Map('unbound', null);
		m.submit = _('Save');


		const fs_write = (file, value) => fs.write(file, value.trim().replace(/\r\n/g, '\n'));
		const fs_read = (file) => fs.read(file).then(content => { return content });

		const manual = uci.get('unbound', 'ub_main', 'manual_conf');

		const s = m.section(form.NamedSection, 'ub_main', 'unbound');

		// Tabs
		if (manual === '0') {

			s.tab('edituci', _('Edit: UCI'));
			const eu_msg = s.taboption('edituci', form.DummyValue, '_eu_msg', '');
			eu_msg.rawhtml = true;
			eu_msg.default = _("Edit '" + FILENAMES['edituci'] + "' and recipes can be found in OpenWrt " +
				'<a href="%s" target="_blank">Guides</a> '.format(GUIDES_URL) +
				'and <a href="%s" target="_blank">Github</a>.'.format(HELP_URL));
			const eu = s.taboption('edituci', form.TextValue, 'edituci');
			eu.rows = 25;
			eu.load = () => fs_read(FILENAMES['edituci']);
			eu.write = function (section, value) {
				fs_write(FILENAMES['edituci'], value);
				return null;
			};

			s.tab('manual', _('Show: Unbound'));
			const man_msg = s.taboption('manual', form.DummyValue, '_man_msg', '');
			man_msg.default = _("This shows '" + FILENAMES['manual_show'] + "' generated from UCI configuration.");
			const man = s.taboption('manual', form.TextValue, 'manual');
			man.rows = 25;
			man.readonly = true;
			man.load = () => showContent(manual_show_c);
			man.write = () => { };

		} else {
			s.tab('manual', _('Edit: Unbound'));
			const man = s.taboption('manual', form.TextValue, 'manual');
			const man_msg = s.taboption('manual', form.DummyValue, '_man_msg', '');
			man_msg.default = _("Edit '" + FILENAMES['manual_edit'] + "' when you do not use UCI.");
			man.rows = 25;
			man.load = () => fs_read(FILENAMES['manual_edit']);
			man.write = function (section, value) {
				fs_write(FILENAMES['manual_edit'], value);
				return null;
			};
		}

		s.tab('server', _('Edit: Server'));
		const serv_msg = s.taboption('server', form.DummyValue, '_serv_msg', '');
		serv_msg.default = _("Edit 'server:' clause options for 'include: " + FILENAMES['server'] + "'");
		const serv = s.taboption('server', form.TextValue, 'server');
		serv.rows = 25;
		serv.load = () => fs_read(FILENAMES['server']);
		serv.write = function (section, value) {
			fs_write(FILENAMES['server'], value);
			return null;
		};

		s.tab('extended', _('Edit: Extended'));
		const ext_msg = s.taboption('extended', form.DummyValue, '_ext_msg', '');
		ext_msg.default = _("Edit clauses such as 'forward-zone:' for 'include:" + FILENAMES['extended'] + "'");
		const ext = s.taboption('extended', form.TextValue, 'extended');
		ext.rows = 25;
		ext.load = () => fs_read(FILENAMES['extended']);
		ext.write = function (section, value) {
			fs_write(FILENAMES['extended'], value);
			return null;
		};

		if (dhcp_c.content) {
			s.tab('dhcp', _('Show: DHCP'));
			const dhcp_msg = s.taboption('dhcp', form.DummyValue, '_dhcp_msg', '');
			dhcp_msg.default = _("This shows '" + FILENAMES['dhcp'] + "' list of hosts from DHCP hook scripts.");
			const dhcp = s.taboption('dhcp', form.TextValue, 'dhcp');
			dhcp.rows = 25;
			dhcp.readonly = true;
			dhcp.load = () => showContent(dhcp_c);
			dhcp.write = () => { return null; };
		}

		if (adb_c.content) {
			s.tab('adb', _('Show: Adblock'));
			const adb_msg = s.taboption('adb', form.DummyValue, '_adb_msg', '');
			adb_msg.default = _("This shows '%s' list of adblock domains").format(adb_c.path);
			const adb = s.taboption('adb', form.TextValue, 'adb');
			adb.rows = 25;
			adb.readonly = true;
			adb.load = () => showContent(adb_c);
			adb.write = () => { return null; };
		}
		return m.render();
	},

	// handleSave(ev) {
	// 	const tasks = [];

	// 	document.getElementById('maincontent')
	// 		.querySelectorAll('.cbi-map').forEach(map => {
	// 			tasks.push(DOM.callClassMethod(map, 'save'));
	// 		});

	// 	return Promise.all(tasks);
	// },

	handleSaveApply(ev, mode) {
		this.handleSave(ev).then(() => {
			// classes.ui.changes.apply(mode == '0');
			mode = '1';
			const enabled = uci.get('unbound', 'ub_main', 'enabled');
			const cmd = enabled ? 'reload' : 'stop';

			var Fn = L.bind(() => {
				callRcInit('unbound', cmd);
				document.removeEventListener('uci-applied', Fn);
			});
			document.addEventListener('uci-applied', Fn);
			this.super('handleSaveApply', [ev, mode]);
		});
	},

	handleReset: null,
});
