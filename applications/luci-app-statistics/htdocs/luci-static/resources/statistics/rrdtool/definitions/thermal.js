/* Licensed to the public under the Apache License 2.0. */

'use strict';
'require baseclass';

return baseclass.extend({
	title: _('Thermal'),

	rrdargs(graph, host, plugin, plugin_instance, dtype) {
		const isCooling = plugin === 'thermal' &&
			plugin_instance.startsWith('cooling_device');

		const type = isCooling ? 'gauge' : 'temperature';

		return {
			title: isCooling
				? "%H: Cooling state of %pi"
				: "%H: Temperature of %pi",

			vlabel: isCooling ? "Cooling state" : "Celsius",

			number_format: isCooling ? "%3.0lf" : "%3.1lf%s",

			alt_autoscale: true,

			data: {
				types: [type],
				options: {
					[type]: {
						color: isCooling ? "0000ff" : "ff0000",
						title: isCooling ? "Cooling state" : "Temperature",
						noarea: true
					}
				}
			}
		};
	}
});
