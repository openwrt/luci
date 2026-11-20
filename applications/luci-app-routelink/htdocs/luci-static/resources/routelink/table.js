'use strict';
'require baseclass';

/*
 * Tables of the RouteLink views. A click on a column title sorts by that column (numbers by their raw
 * value, text in the browser's collation, blanks last), again to reverse. A pager below offers the page
 * size, first / previous / next / last, numbered pages and a jump-to-page field, with "showing X–Y of Z".
 * Rows live in the browser (setRows) or come from the router a page at a time (fetch).
 */

var SIZES = [ 10, 25, 50, 100 ];
var collator = typeof Intl !== 'undefined' && Intl.Collator ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) : null;

function blank(v) {
	return v == null || v === '' || (typeof v === 'number' && isNaN(v));
}

/* MAC addresses (and other hex with colons), which natural order would read as numbers ("12:41" after "9e:bb"). */
var HEX = /^\uffff?[0-9a-f]{1,4}(:[0-9a-f]{0,4})+$/i;

/* Numbers by value, hex by character, other text naturally ("device 2" before "device 10"). */
function compare(a, b) {
	if (typeof a === 'number' && typeof b === 'number')
		return a - b;
	a = String(a);
	b = String(b);
	if (HEX.test(a) && HEX.test(b)) {
		a = a.toLowerCase();
		b = b.toLowerCase();
		return a < b ? -1 : a > b ? 1 : 0;
	}
	return collator ? collator.compare(a, b) : a < b ? -1 : a > b ? 1 : 0;
}

/* Rows ordered by value(row); blanks stay last in both directions and ties keep their order. */
function sortRows(rows, value, desc) {
	return rows.map(function(r, i) { return { r: r, v: value(r), i: i }; }).sort(function(a, b) {
		var x = blank(a.v), y = blank(b.v);
		if (x || y)
			return x === y ? a.i - b.i : x ? 1 : -1;
		var c = compare(a.v, b.v);
		return (desc ? -c : c) || a.i - b.i;
	}).map(function(e) { return e.r; });
}

/* An address as text that sorts like the number: IPv4 (zero-padded) before IPv6 (expanded). */
function ipKey(ip) {
	if (blank(ip))
		return null;
	ip = String(ip).toLowerCase();
	if (ip.indexOf(':') < 0) {
		var parts = ip.split('.');
		return parts.length !== 4 ? ip : '4:' + parts.map(function(n) { return ('00' + (+n)).slice(-3); }).join('.');
	}
	var halves = ip.split('::');
	var head = halves[0] ? halves[0].split(':') : [], tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
	while (head.length + tail.length < 8)
		head.push('0');
	return '6:' + head.concat(tail).map(function(g) { return ('0000' + g).slice(-4); }).join(':');
}

/* Page numbers (from 0) to offer, null for a gap: 0 … 4 5 6 … 19. Seven entries at most. */
function pageList(page, pages) {
	var out = [], i;
	if (pages <= 7) {
		for (i = 0; i < pages; i++)
			out.push(i);
		return out;
	}
	var from = Math.max(1, page - 1), to = Math.min(pages - 2, page + 1);
	if (page <= 3) {
		from = 1;
		to = 4;
	} else if (page >= pages - 4) {
		from = pages - 5;
		to = pages - 2;
	}
	out.push(0);
	if (from > 1)
		out.push(null);
	for (i = from; i <= to; i++)
		out.push(i);
	if (to < pages - 2)
		out.push(null);
	out.push(pages - 1);
	return out;
}

/* The page size remembered for a table, or the default. */
function storedSize(id, fallback) {
	try {
		var n = id && +window.localStorage.getItem('routelink.pagesize.' + id);
		return SIZES.indexOf(n) >= 0 ? n : fallback;
	} catch (e) {
		return fallback;
	}
}

function storeSize(id, size) {
	try {
		if (id)
			window.localStorage.setItem('routelink.pagesize.' + id, String(size));
	} catch (e) {}
}

function attrsOf(a, row) {
	return typeof a === 'function' ? a(row) || {} : a || {};
}

/*
 * opts: {
 *   id: remembers the page size under this name,
 *   columns: [ { title, value(row): raw sort value (leave out: not sortable), render(row): cell content,
 *     attrs: td attributes (or a function of the row), desc: sort descending on the first click } ],
 *   sort: [ column index, descending ] to start with, or null for the order the rows come in,
 *   rows: [] (local) | fetch({ page, size, column, desc }): Promise<{ total, rows }> (rows from the router),
 *   rowAttrs(row): tr attributes, empty: text for no rows, pageSize: 25, paged: false shows every row
 * }
 * Returns { node, setRows(rows, firstPage), reload(firstPage), state }; a table with fetch() draws on its first reload().
 */
function create(opts) {
	var columns = opts.columns, rows = opts.rows || [], seq = 0;
	var st = {
		column: opts.sort ? opts.sort[0] : null,
		desc: opts.sort ? !!opts.sort[1] : false,
		page: 0,
		size: storedSize(opts.id, opts.pageSize || 25)
	};
	var node = E('div', { 'class': 'rl-table' });

	function sortBy(i) {
		if (st.column === i)
			st.desc = !st.desc;
		else {
			st.column = i;
			st.desc = !!columns[i].desc;
		}
		st.page = 0;
		render();
	}

	function header() {
		return E('tr', { 'class': 'tr table-titles' }, columns.map(function(c, i) {
			if (!c.value)
				return E('th', { 'class': 'th' }, [ c.title ]);
			var active = st.column === i;
			return E('th', {
				'class': 'th rl-sortable',
				style: 'cursor:pointer;user-select:none;white-space:nowrap',
				tabindex: '0',
				title: _('Sort by this column'),
				'aria-sort': active ? (st.desc ? 'descending' : 'ascending') : 'none',
				click: function() { sortBy(i); },
				keydown: function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						sortBy(i);
					}
				}
			}, [ c.title, E('span', { 'class': 'rl-sort', style: 'margin-left:4px;font-size:.85em;' + (active ? '' : 'opacity:.35') },
				[ active ? (st.desc ? '▼' : '▲') : '↕' ]) ]);
		}));
	}

	function body(list) {
		if (!list.length)
			return [ E('tr', { 'class': 'tr placeholder' }, E('td', { 'class': 'td' }, [ opts.empty || _('No data.') ])) ];
		return list.map(function(row) {
			var tr = attrsOf(opts.rowAttrs, row);
			tr['class'] = 'tr' + (tr['class'] ? ' ' + tr['class'] : '');
			return E('tr', tr, columns.map(function(c) {
				var td = attrsOf(c.attrs, row);
				td['class'] = td['class'] || 'td left';
				if (typeof c.title === 'string' && c.title)
					td['data-title'] = c.title; /* the column title of LuCI's narrow-screen table layout */
				return E('td', td, c.render(row));
			}));
		});
	}

	function go(page) {
		st.page = page;
		render();
	}

	function pager(total) {
		var pages = Math.max(1, Math.ceil(total / st.size));
		if (opts.paged === false || total <= SIZES[0])
			return E([]);
		var from = st.page * st.size, to = Math.min(total, from + st.size);
		var button = function(label, page, title, current) {
			var off = !current && (page < 0 || page >= pages || page === st.page);
			return E('button', {
				'class': 'btn cbi-button' + (current ? ' cbi-button-action' : ''),
				style: 'min-width:2.4em;padding-left:.5em;padding-right:.5em' + (current ? ';font-weight:bold' : ''),
				title: title || null,
				'aria-label': title || null,
				'aria-current': current ? 'page' : null,
				disabled: off ? '' : null,
				click: function() { go(page); }
			}, [ label ]);
		};
		var jump = E('input', { type: 'number', 'class': 'cbi-input-text', min: 1, max: pages, value: st.page + 1,
			style: 'width:5em', 'aria-label': _('Go to page'), keydown: function(ev) {
				if (ev.key === 'Enter')
					jumpTo();
			} });
		var jumpTo = function() {
			var p = Math.round(+jump.value);
			if (p >= 1 && p <= pages)
				go(p - 1);
			else
				jump.value = st.page + 1;
		};
		var size = E('select', { 'class': 'cbi-input-select', style: 'width:auto', 'aria-label': _('Rows per page'),
			change: function(ev) {
				st.size = +ev.target.value;
				st.page = Math.floor(from / st.size);
				storeSize(opts.id, st.size);
				render();
			} }, SIZES.map(function(n) {
			return E('option', { value: n, selected: n === st.size ? '' : null }, [ String(n) ]);
		}));

		return E('div', { 'class': 'rl-pager', style: 'display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin-top:8px' }, [
			E('span', { 'class': 'rl-pager-range' }, [ _('Showing %d–%d of %d').format(from + 1, to, total) ]),
			E('label', { style: 'display:inline-flex;align-items:center;gap:6px;white-space:nowrap' }, [ _('Rows per page'), size ]),
			pages > 1 ? E('span', { 'class': 'rl-pager-pages', style: 'display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px' },
				[ button('«', 0, _('First page')), button('‹', st.page - 1, _('Previous page')) ].concat(
					pageList(st.page, pages).map(function(p) {
						return p === null ? E('span', { style: 'padding:0 2px;opacity:.6' }, [ '…' ]) :
							button(String(p + 1), p, null, p === st.page);
					}),
					[ button('›', st.page + 1, _('Next page')), button('»', pages - 1, _('Last page')) ])) : E([]),
			pages > 1 ? E('span', { style: 'display:inline-flex;align-items:center;gap:6px;white-space:nowrap' }, [
				_('Go to page'), jump, E('button', { 'class': 'btn cbi-button', click: jumpTo }, [ _('Go') ])
			]) : E([])
		]);
	}

	function draw(list, total) {
		node.replaceChildren(E('table', { 'class': 'table' }, [ header() ].concat(body(list))), pager(total));
	}

	function render() {
		if (opts.fetch) {
			var mine = ++seq;
			return Promise.resolve(opts.fetch({ page: st.page, size: st.size, column: st.column, desc: st.desc })).then(function(res) {
				if (mine !== seq)
					return;
				var pages = Math.max(1, Math.ceil(res.total / st.size));
				if (st.page >= pages && st.page > 0) {
					st.page = pages - 1;
					return render();
				}
				draw(res.rows || [], res.total || 0);
			}, function(e) {
				if (mine === seq)
					node.replaceChildren(E('p', {}, [ _('Query failed: %s').format(e.message) ]));
			});
		}
		var list = st.column != null && columns[st.column] && columns[st.column].value ?
			sortRows(rows, columns[st.column].value, st.desc) : rows;
		var pages = Math.max(1, Math.ceil(list.length / st.size));
		st.page = Math.min(st.page, pages - 1);
		draw(opts.paged === false ? list : list.slice(st.page * st.size, (st.page + 1) * st.size), list.length);
		return Promise.resolve();
	}

	/* rows from the router wait for the first reload(), when the caller has its query ready */
	if (!opts.fetch)
		render();
	return {
		node: node,
		state: st,
		/* new rows: a refresh keeps the sort and the page, other data (firstPage) starts on page 1 */
		setRows: function(list, firstPage) {
			rows = list || [];
			if (firstPage)
				st.page = 0;
			return render();
		},
		reload: function(firstPage) {
			if (firstPage)
				st.page = 0;
			return render();
		}
	};
}

return baseclass.extend({
	SIZES: SIZES,
	compare: compare,
	sortRows: sortRows,
	ipKey: ipKey,
	pageList: pageList,
	create: create
});
