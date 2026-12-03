'use strict';
/* global hmUi */
'require baseclass';
'require fs';
'require haproxy-manager.ui as hmUi';

var file = '/etc/haproxy.cfg';
var helper = '/usr/libexec/haproxy-manager/apply-raw-file';

function revision() {
	return hmUi.exec('/usr/libexec/haproxy-manager/status', [ '--config-revision' ]).then(function(result) {
		var fields = result.stdout.trim().split('\t');
		if (fields.length !== 2 || !/^(?:[0-9a-f]{64}|missing)$/.test(fields[1]))
			throw new Error(_('Could not read the HAProxy configuration revision.'));
		return { mode: fields[0], hash: fields[1] };
	});
}

function load() {
	return revision().then(function(before) {
		var read = before.hash === 'missing' ? Promise.resolve('') : fs.read(file);
		return read.then(function(source) {
			return revision().then(function(after) {
				if (before.hash !== after.hash || before.mode !== after.mode)
					throw new Error(_('HAProxy configuration changed while loading. Reload the page.'));
				return { source: source, mode: after.mode, hash: after.hash };
			});
		});
	});
}

function submit(source, hash) {
	var bytes = window.crypto.getRandomValues(new Uint8Array(16));
	var token = Array.from(bytes, function(value) { return value.toString(16).padStart(2, '0'); }).join('');
	var path = '/tmp/haproxy-manager-draft-' + token + '.cfg';
	var args = hash == null ? [ '--check', path ] : [ path, hash ];

	if (new TextEncoder().encode(source).length >= 262144)
		return Promise.reject(new Error(_('HAProxy draft is too large.')));

	return fs.write(path, source, 384).then(function() {
		return hmUi.exec(helper, args);
	}).finally(function() {
		return fs.remove(path).catch(function() {});
	});
}

return baseclass.extend({
	load: load,
	revision: revision,
	submit: submit
});
