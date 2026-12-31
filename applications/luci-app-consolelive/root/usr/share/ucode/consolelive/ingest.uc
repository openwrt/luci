// Only normalized IPv4 hosts on the selected interface may enter nft rules.
import { command } from 'consolelive.descriptors';
import { destination, enabled } from 'consolelive.core';

function address(value) {
	let bytes = type(value) == 'string' ? iptoarr(value) : null;
	if (length(bytes) != 4 || arrtoip(bytes) !== value)
		die('invalid IPv4 address');
	return (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
}

function checkHost(host, base, last) {
	let ip = address(host);
	if (ip <= base || ip >= last)
		die('local host required');
}

export function networkRange(router, subnet) {
	let parts = split(subnet, '/');
	let bits = int(parts[1], 10);
	if (length(parts) != 2 || ('' + bits) !== parts[1] || bits < 8 || bits > 30)
		die('invalid LAN subnet');
	let size = 1 << (32 - bits);
	let base = address(parts[0]) & (0x100000000 - size);
	let last = base + size - 1;
	if (!((base >= 0x0a000000 && last <= 0x0affffff) ||
	      (base >= 0xac100000 && last <= 0xac1fffff) ||
	      (base >= 0xc0a80000 && last <= 0xc0a8ffff)))
		die('private LAN required');
	checkHost(router, base, last);
	return { base, last, subnet: arrtoip([ base >> 24, (base >> 16) & 255, (base >> 8) & 255, base & 255 ]) + '/' + bits };
};

export function localNetwork(router, subnet, publisher, receiver) {
	let range = networkRange(router, subnet);
	for (let host in [ publisher, receiver || publisher ])
		checkHost(host, range.base, range.last);
	if (publisher === router || receiver === router)
		die('invalid host');
	return range.subnet;
};

// Local modes must ignore any saved stream address, even if it is incomplete.
export function settings(main, net) {
	if (!enabled(main.approved) || !main.publisher || !enabled(main.enabled))
		die('confirm authorized input and destinations first');
	let device = net?.l3_device, iface = net?.['ipv4-address']?.[0];
	if (!net?.up || !iface || type(device) != 'string' || !match(device, /^[a-zA-Z0-9_.-]{1,15}$/))
		die('LAN unavailable');
	let router = iface.address, publisher = main.publisher, mode = main.mode;
	let http = mode == 'http' || (mode == 'studio' && enabled(main.preview));
	let scope = http ? (main.http_scope ?? 'device') : 'device';
	let limit = scope == 'subnet' ? (main.http_limit ?? '8') : '4';
	if (index([ 'http', 'studio', 'lan', 'rtmp' ], mode) < 0)
		die('invalid mode');
	if (index([ 'device', 'subnet' ], scope) < 0 ||
	    !match(limit, /^([1-9]|[12][0-9]|3[0-2])$/))
		die('invalid playback scope');
	let single = (http && scope == 'device') || mode == 'lan';
	let receiver = single ? main.pc : '';
	if (single && !receiver)
		die('missing receiver');
	let subnet = localNetwork(router, router + '/' + iface.mask, publisher, receiver);
	let viewers = http ? (scope == 'subnet' ? subnet : receiver) : '';
	let url = '';
	if (mode == 'rtmp')
		url = destination(main.url, main.key ?? '');
	else if (mode == 'lan')
		url = 'udp://' + receiver + ':12340?pkt_size=1316';
	return {
		device, router, publisher, mode, viewers, limit, url,
		redirect: enabled(main.ps5_redirect), chat: enabled(main.ps5_chat),
		reuse: http && enabled(main.reuse_link)
	};
};

export function installRules(config) {
	let device = config.device, router = config.router, publisher = config.publisher;
	let viewers = config.viewers, redirect = config.redirect, chat = config.chat;
	let source = `iifname "${device}" ip saddr ${publisher}`;
	let rules = `table ip consolelive {}
delete table ip consolelive
table ip consolelive {
`;
	if (redirect) {
		let ports = chat ? 'elements = { 6667 };' : '';
		rules += ` set ps5_chat_ports { type inet_service; ${ports} }
 chain redirect_ps5 {
  type nat hook prerouting priority -105; policy accept;
  ${source} tcp dport 1935 redirect to :11935
  ${source} tcp dport @ps5_chat_ports redirect to :6667
 }
 chain block_forward {
  type filter hook forward priority -5; policy accept;
  ${source} tcp dport 1935 reject with tcp reset
  ${source} tcp dport @ps5_chat_ports reject with tcp reset
 }
`;
	}
	// A direct LAN upload must never inherit a console session's permissions.
	let origin = redirect ? 'ct status dnat ct original proto-dst 1935' : 'ct status != dnat';
	rules += ` chain protect {
  type filter hook input priority -5; policy accept;
  ip daddr ${router} tcp dport 11935 ${source} ${origin} counter accept
  ip daddr ${router} tcp dport 11935 drop
`;
	if (redirect)
		rules += `  ip daddr ${router} tcp dport @ps5_chat_ports ${source} ct status dnat ct original proto-dst 6667 counter accept
  ip daddr ${router} tcp dport @ps5_chat_ports drop
`;
	if (viewers)
		rules += `  ip daddr ${router} tcp dport 18080 iifname "${device}" ip saddr ${viewers} ct status != dnat accept
  ip daddr ${router} tcp dport 18080 drop
`;
	rules += ' }\n}\n';
	if (!command([ 'nft', '-f', '-' ], rules))
		die('nft setup failed');
};

// A chat-only change must never reload a running media instance.
export function syncChat(on) {
	let rules = 'flush set ip consolelive ps5_chat_ports\n';
	if (on)
		rules += 'add element ip consolelive ps5_chat_ports { 6667 }\n';
	return !!command([ 'nft', '-f', '-' ], rules);
};
