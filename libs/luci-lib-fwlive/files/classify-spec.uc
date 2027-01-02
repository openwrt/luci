// SPDX-License-Identifier: Apache-2.0
// Generated classifier snapshot.
export const CLASSIFY_SPEC = {
	"glueKeys": [
		"IN",
		"OUT",
		"SRC",
		"DST",
		"PROTO",
		"SPT",
		"DPT",
		"LEN",
		"MAC",
		"TYPE",
		"CODE",
		"TTL",
		"TOS",
		"PREC",
		"DF"
	],
	"trimWhitespace": [
		" ",
		"\t",
		"\n",
		"\r",
		" "
	],
	"nonFirewallPrefixes": [
		"dnsmasq",
		"procd",
		"ubusd",
		"netifd",
		"odhcpd",
		"logd",
		"dropbear",
		"uhttpd",
		"hostapd",
		"wpad"
	],
	"nonFirewallPrefixHyphenContinuation": true,
	"firewallHints": [
		"fw4",
		"nft",
		"iptables",
		"kernel",
		"firewall"
	],
	"actionWords": [
		"ACCEPT",
		"ALLOW",
		"PASS",
		"DROP",
		"REJECT",
		"DENY",
		"BLOCK"
	],
	"rules": [
		{
			"or": [
				{
					"and": [
						{
							"kv": [
								"SRC"
							]
						},
						{
							"kv": [
								"DST"
							]
						}
					]
				},
				{
					"and": [
						{
							"kvAny": [
								"IN",
								"OUT"
							]
						},
						{
							"kvAny": [
								"SRC",
								"DST",
								"PROTO",
								"SPT",
								"DPT"
							]
						}
					]
				},
				{
					"and": [
						{
							"action": "known"
						},
						{
							"kvAny": [
								"IN",
								"OUT",
								"PROTO",
								"SRC",
								"DST"
							]
						}
					]
				}
			]
		},
		{
			"and": [
				{
					"hint": true
				},
				{
					"action": "known"
				}
			]
		},
		{
			"and": [
				{
					"hint": true
				},
				{
					"kvAny": [
						"IN",
						"OUT",
						"SRC",
						"DST",
						"PROTO"
					]
				}
			]
		}
	]
};
