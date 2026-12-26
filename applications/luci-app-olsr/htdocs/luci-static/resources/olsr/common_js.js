'use strict';
'require rpc';
'require uci';
'require view';
'require baseclass';

function etx_color(etx) {
	let color = '#bb3333';
	if (etx === 0) {
		color = '#bb3333';
	} else if (etx < 2) {
		color = '#00cc00';
	} else if (etx < 4) {
		color = '#ffcb05';
	} else if (etx < 10) {
		color = '#ff6600';
	}
	return color;
}

function snr_colors(snr) {
	let color = '#bb3333';
	if (snr === 0) {
		color = '#bb3333';
	} else if (snr > 30) {
		color = '#00cc00';
	} else if (snr > 20) {
		color = '#ffcb05';
	} else if (snr > 5) {
		color = '#ff6600';
	}
	return color;
}

/* The rule stays valid for the rows of a refreshed table */
function toggle_button(proto, hide, show) {
	const style = E('style');

	return E('span', {}, [
		style,
		E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function (ev) {
				const hidden = !style.textContent;
				const button = ev.currentTarget;

				style.textContent = hidden ? `.tr.proto-${proto} { display: none !important }` : '';
				button.textContent = hidden ? show : hide;
				button.classList.toggle('cbi-button-apply', !hidden);
				button.classList.toggle('cbi-button-reset', hidden);
			},
		}, [hide]),
	]);
}

function toggle_buttons(has_v4, has_v6) {
	return E('div', { 'id': 'togglebuttons' }, has_v4 && has_v6 ? [
		toggle_button('4', _('Hide IPv4'), _('Show IPv4')),
		' ',
		toggle_button('6', _('Hide IPv6'), _('Show IPv6')),
	] : []);
}

/* Put the table of a page that was rendered again in place of the old one */
function refresh_table(page) {
	const table = page?.querySelector('.table[id]');
	if (table)
		document.getElementById(table.id)?.replaceWith(table);
}

const olsrview = view.extend({

	callGetJsonStatus: rpc.declare({
		object: 'olsrinfo',
		method: 'getjsondata',
		params: ['otable'],
	}),

	callGetHosts: rpc.declare({
		object: 'olsrinfo',
		method: 'hosts',
	}),

	/* Names from the hosts file of olsrd by address, the tables stay usable without them */
	async fetch_hostnames() {
		const names = new Map();

		if (uci.get('luci_olsr', 'general', 'resolve') !== '1')
			return names;

		const res = await L.resolveDefault(this.callGetHosts(), {});

		for (let line of (res.hosts ?? '').split('\n')) {
			const [ip, name] = line.trim().split(/\s+/);
			if (name && !names.has(ip))
				names.set(ip, name);
		}

		return names;
	},

	fetch_jsoninfo(otable) {
		let jsonreq4 = '';
		let jsonreq6 = '';
		let json;
		let self = this;
		return new Promise(function (resolve, reject) {
			L.resolveDefault(self.callGetJsonStatus(otable), {})
				.then(function (res) {
					json = res;

					if (!json.jsonreq4 && !json.jsonreq6) {
						window.location.href = L.url('admin/olsr/error_olsr');
						reject([null, 0, 0, true]);
						return;
					}


					/* Only one of them has data if olsrd runs for one protocol */
					jsonreq4 = json.jsonreq4 ? JSON.parse(json.jsonreq4) : '';
					jsonreq6 = json.jsonreq6 ? JSON.parse(json.jsonreq6) : '';
					let jsondata4 = {};
					let jsondata6 = {};
					let data4 = [];
					let data6 = [];
					let has_v4 = false;
					let has_v6 = false;

					if (jsonreq4 !== '') {
						has_v4 = true;
						jsondata4 = jsonreq4 || {};
						if (otable === 'status') {
							data4 = jsondata4;
						} else {
							data4 = jsondata4[otable] || [];
						}

						for (var i = 0; i < data4.length; i++) {
							data4[i]['proto'] = '4';
						}
					}

					if (jsonreq6 !== '') {
						has_v6 = true;
						jsondata6 = jsonreq6 || {};
						if (otable === 'status') {
							data6 = jsondata6;
						} else {
							data6 = jsondata6[otable] || [];
						}

						for (var j = 0; j < data6.length; j++) {
							data6[j]['proto'] = '6';
						}
					}

					if (otable === 'gateways') {
						/* Not one list, but one for each protocol */
						data4 = {
							ipv4: [].concat(data4.ipv4 || [], data6.ipv4 || []),
							ipv6: [].concat(data4.ipv6 || [], data6.ipv6 || []),
						};
						data6 = [];
					}

					for (let d6 of data6) {
						data4.push(d6);
					}

					resolve([data4, has_v4, has_v6, false]);
				})
				.catch(function (err) {
					console.error(err);
					reject([null, 0, 0, true]);
				});
		});
	},

});

return baseclass.extend({
	olsrview: olsrview,
	etx_color: etx_color,
	snr_colors: snr_colors,
	refresh_table: refresh_table,
	toggle_buttons: toggle_buttons,
});