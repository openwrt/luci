'use strict';
'require view';
'require uci';
'require rpc';
'require form';
'require fs';

const callLeds = rpc.declare({
	object: 'luci',
	method: 'getLEDs',
	expect: { '': {} }
});

const colorLabels = {
	red: _('Red'),
	green: _('Green'),
	blue: _('Blue'),
	yellow: _('Yellow'),
	amber: _('Amber'),
	white: _('White'),
	purple: _('Purple'),
	violet: _('Violet'),
	pink: _('Pink'),
	ir: _('Infrared'),
	uv: _('Ultraviolet')
};

return view.extend({
	load() {
		return Promise.all([
			callLeds(),
			L.resolveDefault(fs.list('/www' + L.resource('view/system/led-trigger')), [])
		]).then(function([leds, plugins]) {
			const tasks = [];

			for (let p of plugins) {
				const m = p.name.match(/^(.+)\.js$/);

				if (p.type != 'file' || m == null)
					continue;

				tasks.push(L.require('view.system.led-trigger.' + m[1]).then(L.bind(function(name){
					return L.resolveDefault(L.require('view.system.led-trigger.' + name)).then(function(form) {
						return {
							name: name,
							form: form,
						};
					});
				}, this, m[1])));
			}

			return Promise.all(tasks).then(function(plugins) {
				return [leds, plugins];
			});
		});
	},

	render([leds, plugins]) {
		let m, s, o;
		const triggers = [];

		for (let k in leds)
			for (let t of leds[k].triggers)
				triggers.push(t);

		m = new form.Map('system',
			_('<abbr title="Light Emitting Diode">LED</abbr> Configuration'),
			_('Customizes the behaviour of the device <abbr title="Light Emitting Diode">LED</abbr>s if possible.'));

		s = m.section(form.GridSection, 'led', '');
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.addbtntitle = _('Add LED action');
		s.nodescriptions = true;

		s.option(form.Value, 'name', _('Name'));

		o = s.option(form.ListValue, 'sysfs', _('<abbr title="Light Emitting Diode">LED</abbr> Name'));
		Object.keys(leds).sort().forEach(function(name) {
			o.value(name)
		});

		o = s.option(form.ListValue, 'trigger', _('Trigger'));
		o.default = 'none';
		for (let plugin of plugins) {
			if ( plugin.form.kernel == false ) {
				o.value(plugin.name, plugin.form.trigger);
			}
			else {
				if (triggers.indexOf(plugin.name) >= 0)
					o.value(plugin.name, plugin.form.trigger);
			}
		}
		o.onchange = function(ev, section, value) {
			const nes = this.map.findElement('id', 'cbid.system.%s.trigger'.format(section)).nextElementSibling;
			for (let plugin of plugins) {
				if ( plugin.name === value && nes )
					nes.innerText = plugin.form.description || '';
			}
		}
		o.load = function(section_id) {
			const trigger = uci.get('system', section_id, 'trigger');
			for (let plugin of plugins) {
				if ( plugin.name === (trigger ?? this.default))
					this.description = plugin.form.description || ' ';
			}
			return trigger;
		};

		s.addModalOptions = function(s) {
			for (let name in leds) {
				const idx = leds[name].multi_index;
				if (!Array.isArray(idx) || !idx.length)
					continue;

				const max = leds[name].max_brightness || 1;
				const o = s.option(form.ListValue, '_color_' + name.replace(/[^a-zA-Z0-9_]/g, '_'), _('Color'));
				o.depends('sysfs', name);
				o.rmempty = true;
				o.value('', _('-- default --'));

				for (let color of idx)
					o.value(color, colorLabels[color] || color);

				o.cfgvalue = function(section_id) {
					for (let color of idx) {
						const v = uci.get('system', section_id, 'color_' + color);
						if (v != null && +v > 0)
							return color;
					}
					return '';
				};

				o.write = function(section_id, value) {
					for (let color of idx) {
						if (color === value)
							uci.set('system', section_id, 'color_' + color, String(max));
						else
							uci.unset('system', section_id, 'color_' + color);
					}
				};

				o.remove = function(section_id) {
					const sysfs = this.section.formvalue(section_id, 'sysfs');
					const activeIdx = (sysfs && sysfs !== name && leds[sysfs] && Array.isArray(leds[sysfs].multi_index))
						? leds[sysfs].multi_index : [];

					for (let color of idx) {
						if (!activeIdx.includes(color))
							uci.unset('system', section_id, 'color_' + color);
					}
				};
			}

			for (let plugin of plugins) {
				plugin.form.addFormOptions(s);
			}
			const led_names = Object.keys(leds);
			for (let i = 0; i < led_names.length; i++) {
				let led = leds[led_names[i]];
				o = s.option(form.Value, `${led_names[i]}_brightness`, _('Brightness'));
				o.depends('sysfs', led_names[i]);
				o.ucioption = 'brightness';
				o.datatype = `range(0,${led.max_brightness})`;
				o.placeholder = led.max_brightness;
				o.modalonly = true;
				if (led.multi_channel) {
					for (let channel in led.channels) {
						o = s.option(form.Value, `${led_names[i]}_color_${channel}`, channel);
						o.ucioption = `color_${channel}`;
						o.depends('sysfs', led_names[i]);
						o.datatype = `range(0,${led.max_brightness})`;
						o.placeholder = led.channels[channel];
						o.modalonly = true;
					}
				}
			}

			/* conditions under which the LED init script applies brightness */
			const brightness_depends = [
				{ trigger: 'none', default: '1' }
			];

			const led_names = Object.keys(leds).sort();
			for (let i = 0; i < led_names.length; i++) {
				const max = leds[led_names[i]].max_brightness;

				/* only offer brightness for LEDs supporting more than on/off */
				if (!(max > 1))
					continue;

				const o = s.option(form.Value, '_brightness_%d'.format(i), _('Brightness'),
					_('Leave empty to use the maximum brightness supported by the LED.'));
				o.ucioption = 'brightness';
				o.rmempty = true;
				o.modalonly = true;
				o.datatype = 'range(1,%d)'.format(max);
				o.placeholder = max;
				for (let dep of brightness_depends)
					o.depends(Object.assign({ sysfs: led_names[i] }, dep));
			}

			const opts = s.getOption();

			const removeIfNoneActive = function(original_remove_fn, section_id) {
				let isAnyActive = false;

				for (let optname in opts) {
					if (opts[optname].ucioption != this.ucioption)
						continue;

					if (!opts[optname].isActive(section_id))
						continue;

					isAnyActive = true;
					break;
				}

				if (!isAnyActive)
					original_remove_fn.call(this, section_id);
			};

			for (let optname in opts) {
				if (!opts[optname].ucioption || optname == opts[optname].ucioption)
					continue;
				opts[optname].remove = removeIfNoneActive.bind(opts[optname], opts[optname].remove);
			}
		};

		return m.render();
	}
});
