'use strict';
'require view';
'require dom';
'require ui';
'require uci';
'require rpc';

const getSets = rpc.declare({
	object: 'luci.shunt',
	method: 'sets',
	params: ['policy', 'search'],
	reject: true
});

function loadSets(policy, search) {
	return getSets(policy, search).catch(function (e) {
		// The other lines are a stack trace
		return { error: e.message.split('\n')[0] };
	});
}

function setKind(name) {
	return name.substring(0, 1);
}

// m_ and i_ carry no family digit, every other kind does.
function setPolicy(name) {
	return name.substring('mi'.indexOf(name.substring(0, 1)) >= 0 ? 2 : 3);
}

function fmtExpiry(sec) {
	if (sec == null) {
		return '-';
	}
	if (sec >= 3600) {
		return _('%dh %dm').format(Math.floor(sec / 3600),
			Math.floor((sec % 3600) / 60));
	}
	if (sec >= 60) {
		return _('%dm %ds').format(Math.floor(sec / 60), sec % 60);
	}
	return _('%ds').format(sec);
}

// The set counters see only the packets that open a connection: the
// ruleset returns early for everything past ct state new, so the data of
// an established flow never reaches a set lookup. A hit is such a packet -
// the SYN of a tcp connection, the first datagrams of a udp or QUIC flow
// until the answer - not transferred volume, and its bytes say nothing.
function hits(e) {
	return e.packets
		? E('span', {}, ['%d'.format(e.packets)])
		: E('span', { 'class': 'shunt-muted' }, ['–']);
}

const HITS_HINT = _('Packets that opened a connection to this address - not the volume transferred over it.');

// Sort key for an address: IPv4 before IPv6, each in numeric order, a
// prefix length after its address; anything else (MAC, device) last, as
// text. Text order would put 104.x before 45.x.
function addrKey(addr) {
	const s = String(addr);
	const slash = s.indexOf('/');
	const ip = (slash < 0) ? s : s.substring(0, slash);
	const len = (slash < 0) ? '' : s.substring(slash + 1).padStart(3, '0');

	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
		return '0' + ip.split('.').map(function (o) {
			return o.padStart(3, '0');
		}).join('.') + '/' + len;
	}

	if (/^[0-9a-f:]+$/i.test(ip) && ip.indexOf(':') >= 0) {
		const halves = ip.toLowerCase().split('::');
		const head = halves[0] ? halves[0].split(':') : [];
		const tail = (halves.length > 1 && halves[1]) ? halves[1].split(':') : [];
		const fill = 8 - head.length - tail.length;

		if (halves.length <= 2 && (halves.length === 2 ? fill >= 1 : fill === 0)) {
			const groups = head.concat(new Array(fill).fill('0'), tail);

			return '1' + groups.map(function (g) {
				return g.padStart(4, '0');
			}).join(':') + '/' + len;
		}
	}

	return '2' + s;
}

function addrCmp(a, b) {
	const ka = addrKey(a), kb = addrKey(b);

	return (ka < kb) ? -1 : (ka > kb) ? 1 : 0;
}

// The backend sends at most a fixed number of entries per Set, the ones
// with the most hits, and says how many the Set holds and how many of
// them match the search. What is counted here is what was left out.
function fmtShown(shown, matched) {
	return (shown < matched) ? _('%d of %d shown').format(shown, matched) : null;
}

// Below this many seconds an entry is about to lapse - typically one a DNS
// answer with a short TTL cut down, see the README on entry_ttl.
const SOON = 60;

// Everything the report holds, by policy: the client selectors, the static
// destinations and the learned sets of each address family.
function groupSets(sets, info) {
	const out = {};

	Object.keys(sets).forEach(function (name) {
		const policy = setPolicy(name);
		const kind = setKind(name);
		const g = out[policy] || (out[policy] = {
			clients: [], statics: [], statics_matched: 0, learned: {}
		});
		const i = info[name] || {};

		if (kind === 'c' || kind === 'm' || kind === 'i') {
			g.clients = g.clients.concat(sets[name]);
		}
		else if (kind === 's') {
			g.statics = g.statics.concat(sets[name]);
			g.statics_matched += (i.matched != null) ? i.matched : sets[name].length;
		}
		else if (kind === 'd') {
			g.learned[name.substring(1, 2)] = {
				elems: sets[name],
				total: (i.total != null) ? i.total : sets[name].length,
				matched: (i.matched != null) ? i.matched : sets[name].length
			};
		}
	});

	return out;
}

function meter(label, total, limit) {
	const pct = limit ? Math.min(100, Math.round(total * 100 / limit)) : 0;
	const full = limit && total >= limit;

	return E('div', { 'class': 'shunt-stat' }, [
		E('div', { 'class': 'shunt-muted' }, [label]),
		E('div', { 'class': 'shunt-meter' }, [
			E('span', { 'class': 'shunt-num' }, ['%d'.format(total)]),
			E('div', { 'class': 'shunt-bar' }, [
				E('i', {
					'class': full ? 'shunt-warn-bg' : 'shunt-accent-bg',
					'style': 'width:%d%%'.format(Math.max(pct, total ? 1 : 0))
				})
			]),
			E('span', { 'class': 'shunt-muted' }, [limit ? '%d'.format(limit) : '-'])
		])
	]);
}

function expiry(sec, ttl) {
	if (sec == null) {
		return E('span', { 'class': 'shunt-muted' }, ['-']);
	}

	const soon = sec < SOON;
	const pct = Math.min(100, Math.max(1, Math.round(sec * 100 / ttl)));

	return E('div', { 'class': 'shunt-meter' }, [
		E('div', { 'class': 'shunt-bar' }, [
			E('i', { 'class': soon ? 'shunt-warn-bg' : 'shunt-ok-bg', 'style': 'width:%d%%'.format(pct) })
		]),
		E('span', { 'class': soon ? 'shunt-warn' : '' }, [fmtExpiry(sec)])
	]);
}

// A configured selector is a handful of entries, one from a list file can be
// thousands. Up to CHIPS_MAX are shown as they are; beyond that only the ones
// with the most hits, and the rest on request.
const CHIPS_MAX = 10;

function chips(label, elems, matched) {
	if (!elems.length) {
		return null;
	}

	const chip = function (e) {
		return E('span', { 'class': 'shunt-chip' }, [
			e.addr, e.packets ? ' · ' + _('%d hits').format(e.packets) : ''
		]);
	};
	const all = elems.slice().sort(function (a, b) {
		return addrCmp(a.addr, b.addr);
	});
	const title = E('span', { 'class': 'shunt-muted' }, [label]);

	if (matched <= CHIPS_MAX) {
		return E('div', { 'class': 'shunt-chips' }, [title].concat(all.map(chip)));
	}

	const top = all.filter(function (e) {
		return e.packets;
	}).sort(function (a, b) {
		return b.packets - a.packets;
	}).slice(0, CHIPS_MAX);

	return E('div', {}, [
		E('div', { 'class': 'shunt-chips' }, [
			title,
			E('span', { 'class': 'shunt-muted' }, [_('%d entries').format(matched)])
		].concat(top.length ? top.map(chip) : [
			E('span', { 'class': 'shunt-muted' }, [_('no hits yet')])
		])),
		E('details', { 'class': 'shunt-more' }, [
			E('summary', { 'class': 'shunt-muted' }, [
				fmtShown(elems.length, matched) || _('Show all')
			]),
			E('div', { 'class': 'shunt-chips' }, all.map(chip))
		])
	]);
}

function renderPolicy(name, g, limit, ttl) {
	const p = uci.get('shunt', name) || {};
	const action = p.action || 'route';
	const ifaces = L.toArray(p.interface);
	const learned = [];
	let learned_total = 0, learned_matched = 0;

	['4', '6'].forEach(function (fam) {
		const l = g.learned[fam];

		if (!l) {
			return;
		}

		learned_total += l.total;
		learned_matched += l.matched;
		l.elems.forEach(function (e) {
			learned.push(Object.assign({ fam: 'v' + fam }, e));
		});
	});

	learned.sort(function (a, b) {
		return (b.packets || 0) - (a.packets || 0) || addrCmp(a.addr, b.addr);
	});

	const soon = learned.filter(function (e) {
		return e.expires != null && e.expires < SOON;
	}).length;

	const head = E('div', { 'class': 'shunt-head' }, [
		E('div', {}, [
			E('span', { 'class': 'shunt-name' }, [name]),
			E('span', { 'class': 'shunt-muted' }, [
				(action === 'route' && ifaces.length)
					? '%s · %s'.format(action, ifaces.join(' → '))
					: (action === 'tproxy' && p.tproxy_port)
						? '%s · :%s'.format(action, p.tproxy_port)
						: action
			])
		]),
		(g.learned['4'] || g.learned['6'])
			? E('span', { 'class': 'shunt-muted' }, [_('%d learned').format(learned_total)])
			: ''
	]);

	const stats = [];

	if (g.learned['4'])
		stats.push(meter(_('IPv4'), g.learned['4'].total, limit));
	if (g.learned['6'])
		stats.push(meter(_('IPv6'), g.learned['6'].total, limit));
	if (learned.length)
		stats.push(E('div', { 'class': 'shunt-stat' }, [
			E('div', { 'class': 'shunt-muted' }, [_('Expiring within a minute')]),
			E('div', { 'class': 'shunt-num' + (soon ? ' shunt-warn' : '') }, ['%d'.format(soon)])
		]));

	const clients = chips(_('Clients'), g.clients, g.clients.length) ||
		E('div', { 'class': 'shunt-chips' }, [
			E('span', { 'class': 'shunt-muted' }, [_('Clients')]),
			E('span', { 'class': 'shunt-muted' }, [_('every client')])
		]);
	const statics = chips(_('Destinations'), g.statics, g.statics_matched) || '';

	let table = '';

	if (g.learned['4'] || g.learned['6']) {
		const rows = learned.map(function (e) {
			return E('div', { 'class': 'shunt-row' }, [
				E('span', { 'class': 'shunt-addr' }, [e.addr]),
				E('span', { 'class': 'shunt-fam' }, [e.fam]),
				expiry(e.expires, ttl),
				E('span', { 'class': 'shunt-right' }, [hits(e)])
			]);
		});

		table = E('div', { 'class': 'shunt-rows' }, [
			E('div', { 'class': 'shunt-row shunt-row-head' }, [
				E('span', {}, [_('Address')]),
				E('span', {}, ['']),
				E('span', {}, [_('Expires')]),
				E('span', { 'class': 'shunt-right', 'title': HITS_HINT }, [_('Hits')])
			])
		].concat(rows.length ? rows : [
			E('div', { 'class': 'shunt-muted shunt-empty' }, [
				_('Nothing learned yet. The service fills these from its poll cycle and from observed DNS answers.')
			])
		], fmtShown(learned.length, learned_matched)
			? [E('div', { 'class': 'shunt-muted shunt-empty' }, [fmtShown(learned.length, learned_matched)])]
			: []));
	}

	return E('div', { 'class': 'shunt-card' }, [
		head,
		stats.length ? E('div', { 'class': 'shunt-stats' }, stats) : '',
		clients,
		statics,
		table
	]);
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('shunt').catch(() => 0),
			loadSets('', '')
		]);
	},

	render: function (result) {
		const self = this;
		const ttl = +(uci.get_first('shunt', 'global', 'entry_ttl')) || 1200;

		const render_sets = function (data) {
			const sets = (data && data.sets) || {};
			const info = (data && data.info) || {};
			const target = document.getElementById('shunt-sets');

			if (!target) {
				return;
			}

			if (data && data.error) {
				dom.content(target, E('div', { 'class': 'alert-message warning' }, [
					_('Cannot read the Sets: %s').format(data.error)
				]));
				return;
			}

			const groups = groupSets(sets, info);
			const names = Object.keys(groups).sort();

			dom.content(target, names.length
				? names.map(function (name) {
					return renderPolicy(name, groups[name], data && data.learn_limit, ttl);
				})
				: [E('div', { 'class': 'shunt-muted' }, [_('No sets found - is the service running?')])]);
		};

		let requests = 0;

		const reload = function () {
			const sel = document.getElementById('shunt-policy');
			const search = document.getElementById('shunt-search');
			const request = ++requests;

			return loadSets(sel ? sel.value : '', search ? search.value.trim() : '')
				.then(function (data) {
					// A slow answer must not replace that of a newer search
					if (request === requests) {
						render_sets(data);
					}
				});
		};

		const options = [E('option', { 'value': '' }, _('all policies'))]
			.concat(uci.sections('shunt', 'policy').map(function (p) {
				return E('option', { 'value': p['.name'] }, [p['.name']]);
			}));

		const style = E('style', { 'type': 'text/css' },
			'#shunt-sets, #shunt-filter {' +
			'--shunt-card-bg: rgba(128,128,128,.07);' +
			'--shunt-card-border: rgba(128,128,128,.28);' +
			'--shunt-track: rgba(128,128,128,.22);' +
			'--shunt-muted: GrayText;' +
			'--shunt-ok: #1f8a5f;' +
			'--shunt-warn: #b8860b;' +
			'--shunt-accent: #37c;' +
			'}' +
			'@media (prefers-color-scheme: dark) {' +
			'#shunt-sets { --shunt-ok: #63c79b; --shunt-warn: #e0b458; --shunt-accent: #6aa6e8; }}' +
			'#shunt-filter { display: flex; flex-wrap: wrap; gap: .4em; align-items: center; margin-bottom: 1em; }' +
			'#shunt-sets .shunt-card { background: var(--shunt-card-bg); ' +
			'border: 1px solid var(--shunt-card-border); border-radius: 8px; ' +
			'padding: .9em 1.1em; margin-bottom: 1em; min-width: 0; }' +
			'#shunt-sets .shunt-head { display: flex; justify-content: space-between; ' +
			'align-items: baseline; gap: 1em; margin-bottom: .7em; }' +
			'#shunt-sets .shunt-name { font-weight: bold; font-size: 1.1em; margin-right: .6em; }' +
			'#shunt-sets .shunt-muted { color: var(--shunt-muted); font-size: .85em; }' +
			'#shunt-sets .shunt-warn { color: var(--shunt-warn); }' +
			'#shunt-sets .shunt-stats { display: grid; gap: .6em; margin-bottom: .8em; ' +
			'grid-template-columns: repeat(auto-fit, minmax(min(12em, 100%), 1fr)); }' +
			'#shunt-sets .shunt-stat { border: 1px solid var(--shunt-card-border); ' +
			'border-radius: 6px; padding: .45em .7em; }' +
			'#shunt-sets .shunt-num { font-weight: bold; }' +
			'#shunt-sets .shunt-meter { display: flex; align-items: center; gap: .6em; }' +
			'#shunt-sets .shunt-bar { flex: 1; height: 4px; border-radius: 2px; ' +
			'background: var(--shunt-track); overflow: hidden; min-width: 2em; }' +
			'#shunt-sets .shunt-bar > i { display: block; height: 100%; }' +
			'#shunt-sets .shunt-ok-bg { background: var(--shunt-ok); }' +
			'#shunt-sets .shunt-warn-bg { background: var(--shunt-warn); }' +
			'#shunt-sets .shunt-accent-bg { background: var(--shunt-accent); }' +
			'#shunt-sets .shunt-chips { display: flex; flex-wrap: wrap; gap: .35em; ' +
			'align-items: center; margin-bottom: .6em; }' +
			'#shunt-sets .shunt-chip { font-family: monospace; font-size: .85em; ' +
			'border: 1px solid var(--shunt-card-border); border-radius: 6px; ' +
			'padding: .1em .5em; overflow-wrap: anywhere; }' +
			'#shunt-sets .shunt-more { margin-bottom: .6em; }' +
			'#shunt-sets .shunt-more > summary { cursor: pointer; }' +
			'#shunt-sets .shunt-more > .shunt-chips { max-height: 14em; overflow-y: auto; margin: .4em 0 0; }' +
			'#shunt-sets .shunt-rows { margin-top: .4em; }' +
			'#shunt-sets .shunt-row { display: grid; align-items: center; gap: .8em; ' +
			'grid-template-columns: minmax(0, 2fr) 2.5em minmax(0, 1.6fr) minmax(0, 1.2fr); ' +
			'padding: .35em 0; border-top: 1px solid var(--shunt-card-border); }' +
			'#shunt-sets .shunt-row-head { border-top: 0; color: var(--shunt-muted); font-size: .85em; }' +
			'#shunt-sets .shunt-addr { font-family: monospace; overflow-wrap: anywhere; }' +
			'#shunt-sets .shunt-fam { font-size: .75em; text-align: center; border-radius: 4px; ' +
			'background: var(--shunt-track); padding: .05em .3em; }' +
			'#shunt-sets .shunt-right { text-align: right; }' +
			'#shunt-sets .shunt-empty { padding: .5em 0; }');

		const page = E('div', { 'class': 'cbi-map' }, [
			style,
			E('h2', {}, _('Set Reporting')),
			E('div', { 'class': 'cbi-section-descr' },
				_('What the nftables Sets hold now. Hits count the packets that opened a connection, not the data sent over it, and restart with every refresh of an entry; a large Set shows the entries with the most hits first.')),
			E('div', { 'id': 'shunt-filter' }, [
				E('select', {
					'id': 'shunt-policy',
					'class': 'cbi-input-select',
					'style': 'width:auto;',
					'change': ui.createHandlerFn(self, reload)
				}, options),
				E('input', {
					'id': 'shunt-search',
					'class': 'cbi-input-text',
					'type': 'text',
					'maxlength': 64,
					'placeholder': _('Address or its beginning …'),
					'style': 'flex:1;min-width:10em;max-width:20em;',
					'keydown': function (ev) {
						if (ev.key === 'Enter') {
							ev.preventDefault();
							return reload();
						}
					}
				}),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(self, reload)
				}, [_('Refresh')])
			]),
			E('div', { 'id': 'shunt-sets' }, '')
		]);

		requestAnimationFrame(function () {
			render_sets(result[1]);
		});

		return page;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
