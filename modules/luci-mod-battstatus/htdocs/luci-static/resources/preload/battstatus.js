'use strict';
'require ui';
'require rpc';
'require poll';
'require baseclass';

const callBatteryStatus = rpc.declare({
	object: 'luci.battstatus',
	method: 'getBatteryStatus',
	expect: { '': {} }
});

const devices = {};

return baseclass.extend({
	__init__() {
		this.updateIndicator();
		poll.add(L.bind(this.updateIndicator, this), 5);
	},

	updateIndicator() {
		return callBatteryStatus().then(L.bind(function(devs) {
			for (let dev in devs) {
				let info = devs[dev];
				if (info.valid) {
					info.status = (info.charging ? _('Charging') : _('Not Charging')) + ": " + info.percentage + "%";
					info.state = "active";
					if (info.percentage <= 20)
						info.color = "Red";
					else if (info.percentage <= 30)
						info.color = "GoldenRod";
				} else {
					info.status = info.message;
					info.state = "inactive";
				}

				info.name = "battery-" + dev.replace(/ /g, "-");
				ui.showIndicator(info.name, info.status, null, info.state);
				info.element = document.querySelector(`[data-indicator="${info.name}"]`);
				if (info.element)
					info.element.style.color = info.color ?? '';

				devices[dev] = info;
			}

			for (let dev in devices) {
				if (!devs.hasOwnProperty(dev)) {
					ui.hideIndicator(devices[dev].name);
					delete devices[dev];
				}
			}
		}, this));
	}
});
