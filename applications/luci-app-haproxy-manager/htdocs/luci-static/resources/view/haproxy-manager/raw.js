'use strict';
/* global rawFile, hosts, FileServices */
'require view';
'require haproxy-manager.raw-file as rawFile';
'require haproxy-manager.host-hints as hosts';
'require haproxy-manager.file-services as FileServices';

return view.extend({
	load: function() {
		return Promise.all([ rawFile.load(), hosts.load() ]);
	},

	render: function(data) {
		return FileServices.create(data[0], data[1], true).render();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
