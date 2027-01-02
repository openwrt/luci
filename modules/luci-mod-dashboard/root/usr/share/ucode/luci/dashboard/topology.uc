'use strict';

import { basename, glob, readfile } from 'fs';
import * as rtnl from 'rtnl';

const rtnl_const = rtnl.const;

const LIVE_NEIGH = rtnl_const.NUD_REACHABLE | rtnl_const.NUD_DELAY | rtnl_const.NUD_PROBE;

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

// Linux's bridge sysfs ABI uses 16-byte records. It does not expose VLAN IDs,
// so never use this provider to locate clients on a VLAN-filtering bridge.
function decode_fdb(data, size, ports) {
	const entries = [];
	for (let offset = 0; offset + 16 <= size; offset += 16) {
		const number = ord(data, offset + 6) | (ord(data, offset + 12) << 8);
		if (ord(data, offset + 7) || (ord(data, offset) & 1) || !ports[number])
			continue;
		const b0 = ord(data, offset), b1 = ord(data, offset + 1), b2 = ord(data, offset + 2),
		      b3 = ord(data, offset + 3), b4 = ord(data, offset + 4), b5 = ord(data, offset + 5);
		if (b0 | b1 | b2 | b3 | b4 | b5)
			push(entries, {
				mac: sprintf('%02X:%02X:%02X:%02X:%02X:%02X', b0, b1, b2, b3, b4, b5),
				port: ports[number]
			});
	}
	return entries;
}

export function collect() {
	const root = '/sys/class/net';
	// One credit per bridge, port, raw FDB record or live neighbour. Kernel
	// device names and IP/MAC fields are bounded, so this bounds the ubus reply.
	let remaining = 2048, partial = false;
	const bridges = [], neighbours = [];
	for (let path in glob(`${root}/*/bridge`) ?? []) {
		if (!remaining) {
			partial = true;
			break;
		}
		remaining--;
		const device = basename(substr(path, 0, length(path) - 7));
		const filtering = trim(readfile(`${path}/vlan_filtering`) ?? '');
		const ports = {}, members = [];
		for (let member in glob(`${root}/${device}/brif/*`) ?? []) {
			if (!remaining) {
				partial = true;
				break;
			}
			remaining--;
			const name = basename(member);
			push(members, name);
			if (filtering == '0') {
				const number = int(trim(readfile(`${member}/port_no`) ?? ''), 16);
				if (number > 0)
					ports[number] = name;
			}
		}
		// Read one extra whole record to distinguish truncation from EOF.
		const limit = remaining * 16;
		const data = filtering == '0' ? readfile(`${root}/${device}/brforward`, limit + 16) : null;
		const available = type(data) == 'string';
		const size = available ? min(length(data), limit) : 0;
		// Skipping a known VLAN-filtering bridge is intentional; an unreadable flag is not.
		if (filtering != '1' && (!available || length(data) > limit || size % 16))
			partial = true;
		remaining -= int((size + 15) / 16);
		push(bridges, { device, members, available, entries: decode_fdb(data, size, ports) });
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
	return { bridges, neighbours, partial };
};
