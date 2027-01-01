'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require shunt.common as common';

// Only files directly in this directory are offered, the ACL covers nothing
// else: lists written by cron or a script live elsewhere, by default in
// /tmp/shunt, and an edit here would be gone with their next run.
const listDir = '/etc/shunt/';

// uhttpd limits ubus requests to 64 KB, file.write sends the data JSON-encoded
// plus some RPC overhead - larger files can't be saved and are not read at all.
const maxSize = 65536 - 1024;
const jsonSize = (data) => new TextEncoder().encode(JSON.stringify(data)).length;

const sameStat = (a, b) => (!a && !b) ||
	!!(a && b && a.size === b.size && a.mtime === b.mtime);

function notify(text, type) {
	common.notify(E('p', {}, [text]), type);
}

// A file that is not there yet is the normal case for a path just entered in
// a policy: null, and the first save creates it. Anything else is an error.
function statFile(path) {
	return fs.stat(path).catch(function (e) {
		if (e.name === 'NotFoundError')
			return null;
		throw e;
	});
}

// The list files the policies name, with the policies that use them and the
// import filter that goes with it - null for a file named as both kinds, which
// no list can serve:
// { path: { uses: [ 'Domains: vpn', 'Domains: kids' ], filter: 'domain' } }
function listFiles() {
	const files = {};

	[['domain_file', _('Domains'), 'domain'], ['dst_file', _('Addresses'), 'address']].forEach(function (kind) {
		uci.sections('shunt', 'policy').forEach(function (p) {
			L.toArray(p[kind[0]]).forEach(function (path) {
				const name = path.startsWith(listDir) ? path.substring(listDir.length) : '';

				if (!name || name === '.' || name === '..' || name.includes('/'))
					return;

				const use = '%s: %s'.format(kind[1], p['.name']);

				files[path] = files[path] || { uses: [], filter: kind[2] };
				if (files[path].filter !== kind[2])
					files[path].filter = null;
				if (!files[path].uses.includes(use))
					files[path].uses.push(use);
			});
		});
	});

	return files;
}

// An address or prefix as the daemon takes it, see addr_family() in nft.uc.
function isAddress(s) {
	const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/);

	if (v4)
		return v4.slice(1, 5).every((n) => +n <= 255) && +(v4[5] || 0) <= 32;

	const v6 = s.match(/^([0-9a-f:]{2,45})(?:\/(\d{1,3}))?$/i);

	if (!v6 || +(v6[2] || 0) > 128)
		return false;

	const halves = v6[1].split('::');
	const groups = halves.flatMap((h) => h ? h.split(':') : []);

	return halves.length <= 2 && groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) &&
		(halves.length === 2 ? groups.length < 8 : groups.length === 8);
}

// The daemon would take an address for a domain made of digits; in a list to
// import it means that this is the wrong kind of list.
function isDomain(s) {
	return !isAddress(s) && common.validateDomain(null, s) === true;
}

// The import filters, one per kind of list: each takes a rule and returns the
// entries it stands for, none if shunt can't use it.
const filters = {
	address: (rule) => isAddress(rule) ? [rule] : [],

	domain: (rule) => isDomain(rule) ? [rule] : [],

	// github.com/v2fly/domain-list-community: a plain name covers its
	// subdomains too, `full:` is that name only, and attributes (@ads) and
	// affiliations (&name) follow a rule. include:, regexp: and keyword: have
	// no counterpart.
	v2fly: function (rule) {
		const m = rule.split(/\s+/)[0].match(/^(full:|domain:)?([^:]+)$/);

		if (!m || !isDomain(m[2]))
			return [];

		return m[1] === 'full:' ? [m[2]] : [m[2], '*.' + m[2]];
	}
};

// Comments and blank lines are kept, and a line without a usable entry stays
// visible as a comment.
function filterText(text, filter) {
	let entries = 0, skipped = 0;

	const lines = text.split('\n').map(function (line) {
		const hash = line.indexOf('#');
		const rule = (hash < 0 ? line : line.substring(0, hash)).trim();
		const note = hash < 0 ? '' : ' ' + line.substring(hash).trimEnd();

		if (!rule)
			return line;

		const got = filter(rule);

		if (!got.length) {
			skipped++;
			return '# ' + line.trim();
		}

		entries += got.length;
		got[0] += note;

		return got.join('\n');
	});

	return { text: lines.join('\n'), entries: entries, skipped: skipped };
}

return view.extend({
	load: function () {
		return uci.load('shunt').catch(() => 0);
	},

	setBusy: function (busy) {
		this.select.disabled = busy;
		this.area.readOnly = busy || !this.writable;
		this.button.disabled = busy || !this.writable;
	},

	// An import only fills the editor, nothing is uploaded: it goes the same
	// way as typed text and is written by Save, or dropped by leaving.
	importText: function (name, text, filter) {
		const res = filterText(text, filters[filter]);

		ui.hideModal();

		if (!res.entries) {
			notify(filter === 'address'
				? _('%s has not been imported, it contains no address or prefix.').format(name)
				: _('%s has not been imported, it contains no usable entry.').format(name), 'error');
			return;
		}

		if (jsonSize(res.text) > maxSize) {
			notify(_('%s exceeds the limit of LuCI (64 KB) and has not been imported.').format(name), 'error');
			return;
		}

		this.area.value = res.text;
		notify(res.skipped
			? _('%s has been imported with %d entries, review and save it. %d line(s) shunt can\'t use are commented out.').format(name, res.entries, res.skipped)
			: _('%s has been imported with %d entries, review and save it.').format(name, res.entries), res.skipped ? 'warning' : 'info');
	},

	handleImport: function (ev) {
		const file = ev.target.files[0];

		// so the same file can be picked again
		ev.target.value = '';
		common.clearNote();

		if (!file || !this.writable || !this.files[this.path].filter)
			return;

		if (file.size > maxSize) {
			notify(_('%s exceeds the limit of LuCI (64 KB) and has not been imported.').format(file.name), 'error');
			return;
		}

		if (this.area.value !== this.saved &&
		    !confirm(_('Discard the unsaved modifications of %s?').format(this.path)))
			return;

		this.setBusy(true);

		return file.text().then(L.bind(function (text) {
			if (text.includes('\0'))
				throw new Error(_('not a text file'));

			text = text.replace(/\r\n?/g, '\n');

			const filter = this.files[this.path].filter;

			if (filter === 'address') {
				this.importText(file.name, text, filter);
				return;
			}

			// showModal() takes the title as HTML, so the file name, which
			// is anybody's text, goes into the body.
			ui.showModal(_('Import List File'), [
				E('p', {}, [E('strong', {}, [file.name])]),
				E('p', {}, [_('A list from v2fly/domain-list-community has a syntax of its own, where a name includes its subdomains. Converting adds a *. entry for each of them.')]),
				E('div', { 'class': 'button-row' }, [
					E('button', {
						'class': 'btn',
						'click': ui.hideModal
					}, [_('Cancel')]),
					' ',
					E('button', {
						'class': 'btn cbi-button-action',
						'click': L.bind(this.importText, this, file.name, text, 'v2fly')
					}, [_('Convert v2fly list')]),
					' ',
					E('button', {
						'class': 'btn cbi-button-positive',
						'click': L.bind(this.importText, this, file.name, text, filter)
					}, [_('Import plain list')])
				])
			]);
		}, this)).catch(function (e) {
			notify(_('Unable to import %s: %s').format(file.name, e.message), 'error');
		}).then(L.bind(this.setBusy, this, false));
	},

	// Takes the file into the editor. It stays read-only until the content
	// is there and is known to fit into a save.
	openFile: function (path) {
		const area = this.area;

		common.clearNote();

		this.path = path;
		this.stat = null;
		this.writable = false;
		this.setBusy(true);
		area.value = '';

		return statFile(path).then(L.bind(function (stat) {
			this.stat = stat;

			if (!stat)
				return '';
			if (stat.type !== 'file')
				throw new Error(_('not a regular file'));

			return (stat.size > maxSize) ? null : fs.read(path);
		}, this)).then(L.bind(function (content) {
			if (content === null || jsonSize(content) > maxSize) {
				notify(_('%s exceeds the limit of LuCI (64 KB), modifications are only possible on the command line.').format(path), 'warning');
				return;
			}

			area.value = content;
			this.writable = L.hasViewPermission() !== false;
		}, this)).catch(function (e) {
			notify(_('Unable to read %s: %s').format(path, e.message), 'error');
		}).then(L.bind(function () {
			this.saved = area.value;
			this.setBusy(false);
		}, this));
	},

	render: function () {
		const files = listFiles();
		const paths = Object.keys(files).sort();
		const descr = E('div', { 'class': 'cbi-map-descr' }, [
			_('The domain and address files in %s that the policies use. One entry per line, # starts a comment, also behind an entry. The file is saved as typed, comments and blank lines included.').format(listDir)
		]);

		if (!paths.length) {
			this.handleSave = null;

			return E('div', { 'class': 'cbi-map' }, [
				E('h2', {}, [_('List File Editor')]),
				descr,
				E('div', { 'class': 'cbi-section' }, [
					E('p', {}, [
						_('No policy uses a file in %s yet. Enter a path like %s under Domain Files or Destination Address Files in a policy, the file is created with the first save here.')
							.format(listDir, listDir + 'streaming.txt')
					])
				])
			]);
		}

		this.files = files;

		this.select = E('select', {
			'class': 'cbi-input-select',
			'style': 'width: auto; max-width: 100%',
			'change': L.bind(function (ev) {
				if (this.area.value !== this.saved &&
				    !confirm(_('Discard the unsaved modifications of %s?').format(this.path))) {
					ev.target.value = this.path;
					return;
				}
				return this.openFile(ev.target.value);
			}, this)
		}, paths.map((path) => E('option', { 'value': path }, [
			'%s (%s)'.format(path.substring(listDir.length), files[path].uses.join(', '))
		])));

		this.area = E('textarea', {
			'style': 'width: 100% !important; padding: 5px; font-family: monospace; margin-top: .4em',
			'spellcheck': 'false',
			'wrap': 'off',
			'rows': 25
		});

		this.picker = E('input', {
			'type': 'file',
			'style': 'display: none',
			'change': L.bind(this.handleImport, this)
		});

		this.button = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'style': 'float:none',
			'click': L.bind(function (ev) {
				ev.preventDefault();
				common.clearNote();

				if (!this.files[this.path].filter) {
					notify(_('%s is used as a domain list and as an address list. Use a file of its own for each to import.').format(this.path), 'error');
					return;
				}
				this.picker.click();
			}, this)
		}, [_('Import...')]);

		return this.openFile(paths[0]).then(L.bind(function () {
			return E('div', { 'class': 'cbi-map' }, [
				E('h2', {}, [_('List File Editor')]),
				descr,
				E('div', { 'class': 'cbi-section' }, [this.select, this.picker, this.area])
			]);
		}, this));
	},

	// The import goes to the page actions, next to Save.
	addFooter: function () {
		const footer = this.super('addFooter', []);
		const save = footer.querySelector('.cbi-button-save');

		if (save) {
			save.before(this.button, ' ');
		}

		return footer;
	},

	handleSave: function (_ev) {
		const path = this.path;
		let value = this.area.value;

		common.clearNote();

		if (!this.writable)
			return Promise.resolve();

		if (value && !value.endsWith('\n'))
			value += '\n';

		if (jsonSize(value) > maxSize) {
			notify(_('%s exceeds the limit of LuCI (64 KB), modifications are only possible on the command line.').format(path), 'error');
			return Promise.resolve();
		}

		this.setBusy(true);

		return statFile(path).then(L.bind(function (stat) {
			if (!sameStat(stat, this.stat)) {
				notify(_('%s has been changed in the meantime. Please reload the page and redo your modifications.').format(path), 'error');
				return;
			}

			return fs.write(path, value).catch(function (e) {
				// A write creates the file, never the directory: not found
				// can only mean the latter.
				if (e.name === 'NotFoundError')
					throw new Error(_('the directory %s does not exist').format(listDir));
				throw e;
			}).then(function () {
				return statFile(path);
			}).then(L.bind(function (stat) {
				this.stat = stat;
				this.area.value = value;
				this.saved = this.area.value;

				return uci.changes();
			}, this)).then(function (changes) {
				// The daemon reads the files of the applied config, so a
				// file only a pending change names is not loaded yet.
				if (changes && changes.shunt) {
					notify(_('%s has been saved. The policies have unapplied changes, use Save & Restart there to load the file.').format(path), 'warning');
					return;
				}
				return common.handleRefresh(_('%s has been saved.').format(path));
			});
		}, this)).catch(function (e) {
			notify(_('Unable to save %s: %s').format(path, e.message), 'error');
		}).then(L.bind(this.setBusy, this, false));
	},

	handleSaveApply: null,
	handleReset: null
});
