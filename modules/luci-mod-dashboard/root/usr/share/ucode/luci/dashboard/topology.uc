'use strict';

import * as rtnl from 'rtnl';

const rtnl_const = rtnl.const;

const LIVE_NEIGH = rtnl_const.NUD_REACHABLE | rtnl_const.NUD_DELAY | rtnl_const.NUD_PROBE;
const LIVE_FDB = rtnl_const.NUD_REACHABLE | rtnl_const.NUD_NOARP;
const RTEXT_FILTER_BRVLAN = 1 << 1;

function dump_rtnl(cmd, payload) {
	rtnl.error();
	const reply = rtnl.request(cmd, rtnl_const.NLM_F_DUMP, payload);
	if (type(reply) == 'array')
		return reply;
	return (reply == null && !rtnl.error()) ? [] : null;
}

function unicast_mac(value) {
	if (type(value) != 'string' || length(value) != 17)
		return null;
	const mac = uc(value);
	return (mac != '00:00:00:00:00:00' && !(int(substr(mac, 0, 2), 16) & 1)) ? mac : null;
}

export function collect() {
	// Bound emitted bridges, ports, VLAN mappings, FDB entries and live
	// neighbours so the ubus reply stays bounded on large networks.
	let remaining = 2048, partial = false;
	const bridges = [], vlans = [], neighbours = [];
	const bridge_map = {}, port_bridge = {};
	let any_filtering = false;

	const links = dump_rtnl(rtnl_const.RTM_GETLINK, {});
	if (links) {
		for (let link in links) {
			const name = link.dev;
			if (type(name) != 'string' || name == '' || link.linkinfo?.type != 'bridge')
				continue;
			if (!remaining) {
				partial = true;
				break;
			}
			remaining--;
			const filtering = link.linkinfo.vlan_filtering == 1;
			if (filtering)
				any_filtering = true;
			const item = {
				device: name,
				filtering,
				pvid: null,
				members: [],
				available: false,
				entries: []
			};
			if (filtering)
				item.vlans = {};
			bridge_map[name] = {
				item,
				ports: {},
				vlan_ports: {},
				seen: {}
			};
			push(bridges, item);
		}

		for (let link in links) {
			const name = link.dev;
			if (type(name) != 'string' || name == '')
				continue;
			if (type(link.master) == 'string' && bridge_map[link.master] && name != link.master) {
				if (!remaining) {
					partial = true;
					break;
				}
				remaining--;
				const state = bridge_map[link.master];
				state.ports[name] = true;
				port_bridge[name] = link.master;
				push(state.item.members, name);
			}
			const vid = int(link.linkinfo?.id ?? 0);
			if (link.linkinfo?.type == 'vlan' && type(link.link) == 'string' &&
			    link.link != '' && vid > 0 && vid < 4095) {
				if (!remaining) {
					partial = true;
					break;
				}
				remaining--;
				push(vlans, { device: name, parent: link.link, id: vid });
			}
		}
	}
	else {
		partial = true;
	}

	if (any_filtering) {
		const br_links = dump_rtnl(rtnl_const.RTM_GETLINK, {
			family: rtnl_const.AF_BRIDGE,
			ext_mask: RTEXT_FILTER_BRVLAN
		});
		if (br_links) {
			for (let item in br_links) {
				const name = item.dev;
				const bridge_info = item.af_spec?.bridge;
				if (type(name) != 'string' || !bridge_info ||
				    (bridge_info.bridge_flags & rtnl_const.BRIDGE_FLAGS_SELF))
					continue;
				const infos = bridge_info.bridge_vlan_info;
				if (type(infos) != 'array')
					continue;
				if (bridge_map[name] && bridge_map[name].item.filtering) {
					for (let info in infos) {
						const vid = int(info.vid ?? 0);
						if ((info.flags & rtnl_const.BRIDGE_VLAN_INFO_PVID) && vid > 0 && vid < 4095)
							bridge_map[name].item.pvid = vid;
					}
				}
				else if (type(item.master) == 'string' && bridge_map[item.master]) {
					const state = bridge_map[item.master];
					if (!state.item.filtering || !state.ports[name])
						continue;
					for (let info in infos) {
						const start = int(info.vid ?? 0);
						const stop = int(info.vid_end ?? start);
						if (start <= 0 || stop < start || stop >= 4095)
							continue;
						for (let vid = start; vid <= stop; vid++) {
							const key = '' + vid;
							state.vlan_ports[key] ??= {};
							if (state.vlan_ports[key][name])
								continue;
							if (!remaining) {
								partial = true;
								break;
							}
							remaining--;
							state.vlan_ports[key][name] = true;
							state.item.vlans[key] ??= [];
							push(state.item.vlans[key], name);
						}
						if (!remaining && partial)
							break;
					}
				}
				if (!remaining && partial)
					break;
			}
		}
		else {
			partial = true;
		}
	}

	if (length(bridges) > 0) {
		const fdb = dump_rtnl(rtnl_const.RTM_GETNEIGH, { family: rtnl_const.AF_BRIDGE });
		if (fdb) {
			for (let name in keys(bridge_map))
				bridge_map[name].item.available = true;
			for (let entry in fdb) {
				const port = entry.dev;
				const mac = unicast_mac(entry.lladdr);
				if (!mac || type(port) != 'string' || port == '' ||
				    (entry.state & rtnl_const.NUD_PERMANENT))
					continue;
				let bridge_name = null;
				if (type(entry.master) == 'string' && bridge_map[entry.master]) {
					if (!(entry.state & LIVE_FDB) || port == entry.master)
						continue;
					bridge_name = entry.master;
				}
				else if ((entry.flags & rtnl_const.NTF_SELF) && port_bridge[port]) {
					if (!(entry.state & rtnl_const.NUD_REACHABLE))
						continue;
					bridge_name = port_bridge[port];
				}
				if (!bridge_name)
					continue;
				const state = bridge_map[bridge_name];
				if (!state.ports[port])
					continue;
				let vlan = null;
				if (state.item.filtering) {
					const vid = int(entry.vlan ?? 0);
					if (vid <= 0 || vid >= 4095)
						continue;
					if (length(keys(state.vlan_ports)) > 0 && !state.vlan_ports['' + vid]?.[port])
						continue;
					vlan = vid;
				}
				const dedup = `${mac}|${port}|${vlan ?? ''}`;
				if (state.seen[dedup])
					continue;
				if (!remaining) {
					partial = true;
					break;
				}
				remaining--;
				state.seen[dedup] = true;
				push(state.item.entries, vlan ? { mac, port, vlan } : { mac, port });
			}
		}
		else {
			partial = true;
		}
	}

	const neigh = dump_rtnl(rtnl_const.RTM_GETNEIGH, {});
	if (neigh) {
		const link_local = [];
		for (let item in neigh) {
			if ((item.family != rtnl_const.AF_INET && item.family != rtnl_const.AF_INET6) ||
			    !(item.state & LIVE_NEIGH) || (item.flags & rtnl_const.NTF_PROXY))
				continue;
			const mac = unicast_mac(item.lladdr);
			if (!mac || type(item.dev) != 'string' || item.dev == '' ||
			    type(item.dst) != 'string' || item.dst == '')
				continue;
			const record = { address: item.dst, mac, device: item.dev };
			if (item.family == rtnl_const.AF_INET6 && lc(substr(item.dst, 0, 5)) == 'fe80:') {
				push(link_local, record);
				continue;
			}
			if (!remaining) {
				partial = true;
				break;
			}
			remaining--;
			push(neighbours, record);
		}
		for (let record in link_local) {
			if (!remaining) {
				partial = true;
				break;
			}
			remaining--;
			push(neighbours, record);
		}
	}
	else {
		partial = true;
	}
	return { bridges, vlans, neighbours, partial };
};
