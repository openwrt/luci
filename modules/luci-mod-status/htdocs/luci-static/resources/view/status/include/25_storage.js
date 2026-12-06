'use strict';
'require baseclass';
'require rpc';
'require tools.storage as storage';

var callSystemInfo = rpc.declare({
	object: 'system',
	method: 'info'
});

var callMountPoints = rpc.declare({
	object: 'luci',
	method: 'getMountPoints',
	expect: { result: [] }
});

var MountSkipList = [
	"/rom",
	"/tmp",
	"/dev",
	"/overlay",
	"/",
];

function progressbar(value, max, byte) {
	var vn = parseInt(value) || 0,
	    mn = parseInt(max) || 100,
	    fv = byte ? String.format('%1024.2mB', value) : value,
	    fm = byte ? String.format('%1024.2mB', max) : max,
	    pc = Math.floor((100 / mn) * vn);

	return E('div', {
		'class': 'cbi-progressbar',
		'title': '%s / %s (%d%%)'.format(fv, fm, pc)
	}, E('div', { 'style': 'width:%.2f%%'.format(pc) }));
}

return baseclass.extend({
	title: _('Storage'),

	load: function() {
		return Promise.all([
			L.resolveDefault(callSystemInfo(), {}),
			L.resolveDefault(callMountPoints(), [])
		]).then(function(data) {
			var mounts = Array.isArray(data[1]) ? data[1] : [],
			    cache = {},
			    inspections = {};

			mounts.forEach(function(entry) {
				if (MountSkipList.includes(entry.mount))
					return;

				if (entry.device && entry.device.indexOf('/dev/') === 0) {
					var devName = entry.device.slice(5);
					if (!inspections[devName])
						inspections[devName] = L.resolveDefault(storage.inspectBlockDevice(devName, null, cache), null);
				}
			});

			var devNames = Object.keys(inspections);
			return Promise.all(devNames.map(function(d) { return inspections[d]; })).then(function(results) {
				var trees = {};
				devNames.forEach(function(d, idx) {
					trees[d] = results[idx];
				});
				return [ data[0], mounts, trees ];
			});
		});
	},

	render: function(data) {
		var systeminfo = data[0],
		    mounts = data[1],
		    trees = data[2] || {},
		    root = L.isObject(systeminfo.root) ? systeminfo.root : {},
		    tmp = L.isObject(systeminfo.tmp) ? systeminfo.tmp : {};

		const existenceChk = function(fields, name, values) {
			if (!fields.hasOwnProperty(name))
				fields[name] = values;
		};

		var fields = {};
		existenceChk(fields, _('Disk space'), { used: root.used * 1024, size: root.total * 1024 });
		existenceChk(fields, _('Temp space'), { used: tmp.used * 1024, size: tmp.total * 1024 });

		for (var i = 0; i < mounts.length; i++) {
			var entry = mounts[i];

			if (MountSkipList.includes(entry.mount))
				continue;

			var name = entry.device + ' (' + entry.mount + ')',
			    used = entry.size - entry.free,
			    devName = (entry.device && entry.device.indexOf('/dev/') === 0) ? entry.device.slice(5) : null;

			existenceChk(fields, name, {
				used: used,
				size: entry.size,
				tree: devName ? trees[devName] : null
			});
		}

		var table = E('table', { 'class': 'table' });

		Object.keys(fields).forEach(function(key) {
			var field = fields[key],
			    issues = field.tree ? storage.collectHealthIssues(field.tree) : [],
			    cells = [
			    	(field.used != null) ? progressbar(field.used, field.size, true) : '?'
			    ];

			if (issues.length) {
				var tone = issues.some(function(i) { return i.tone === 'important'; }) ? 'important' : 'warning',
				    text = issues.map(function(i) { return i.detail; }).join('; ');

				cells.push(E('div', { 'style': 'margin-top:0.3em;' }, [
					storage.renderBadge(tone, text)
				]));
			}

			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '33%' }, [ key ]),
				E('td', { 'class': 'td left' }, cells)
			]));
		});

		return table;
	}
});
