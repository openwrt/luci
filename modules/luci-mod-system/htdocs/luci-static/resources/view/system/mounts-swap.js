'use strict';
'require view';
'require uci';
'require form';
'require view.system.lib.mounts as mntlib';

return view.extend({
	load() {
		return Promise.all([
			mntlib.callBlockDevices(),
			uci.load('fstab')
		]);
	},

	render([devices]) {
		if (!uci.sections('fstab', 'global').length)
			uci.add('fstab', 'global');

		const m = new form.Map('fstab', _('Swap'));

		const g = m.section(form.TypedSection, 'global', _('General Settings'));
		g.addremove = false;
		g.anonymous = true;

		let o = g.option(form.Flag, 'anon_swap', _('Anonymous Swap'), _('Mount swap not specifically configured'));
		o.default = o.disabled;
		o.rmempty = false;

		o = g.option(form.Flag, 'auto_swap', _('Automount Swap'), _('Automatically mount swap on hotplug'));
		o.default = o.enabled;
		o.rmempty = false;

		const s = m.section(form.GridSection, 'swap', _('Swap'),
			_('If your physical memory is insufficient unused data can be temporarily swapped to a swap-device resulting in a higher amount of usable <abbr title="Random Access Memory">RAM</abbr>. Be aware that swapping data is a very slow process as the swap-device cannot be accessed with the high datarates of the <abbr title="Random Access Memory">RAM</abbr>.'));
		s.modaltitle = _('Mount Points - Swap Entry');
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.devices = {};

		s.renderHeaderRows = function(/* ... */) {
			const trEls = form.GridSection.prototype.renderHeaderRows.apply(this, arguments);
			trEls.childNodes[0].childNodes[1].style.width = '90%';
			return trEls.childNodes[0];
		};

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.rmempty = false;
		o.editable = true;

		o = s.option(form.DummyValue, '_device', _('Device'));
		o.modalonly = false;
		o.textvalue = mntlib.deviceTextvalue.bind(o, devices);

		mntlib.addDeviceOptions(s, devices, null, { skipMtd: true });

		return m.render();
	}
});
