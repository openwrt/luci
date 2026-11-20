'use strict';
'require baseclass';
'require routelink.chart as charts';

/*
 * Rankings and charts of the access log:
 * well-known apps by domain with drawn badges (no logos are fetched), shares, lookups per hour and a strip
 * per app or device with a tick at each lookup.
 */

/* BEGIN SERVICES (generated, do not edit) */
var SERVICES = [
	{"id":"wechat","en":"WeChat","zh":"微信","color":"#07C160","mark":"微","domains":["weixin.qq.com","wx.qq.com","wechat.com","servicewechat.com","weixinbridge.com","wx.qlogo.cn","wxs.qq.com","wechatpay.com"]},
	{"id":"tencentvideo","en":"Tencent Video","zh":"腾讯视频","color":"#FF6022","mark":"腾","domains":["v.qq.com","video.qq.com","vqq.com"]},
	{"id":"qqmusic","en":"QQ Music","zh":"QQ音乐","color":"#31C27C","mark":"♪","domains":["y.qq.com","music.qq.com","stream.qqmusic.qq.com"]},
	{"id":"qq","en":"QQ / Tencent","zh":"QQ / 腾讯","color":"#12B7F5","mark":"Q","domains":["qq.com","qpic.cn","gtimg.cn","gtimg.com","qlogo.cn","tencent.com","tencent-cloud.net","myqcloud.com","tencentcs.com","idqqimg.com"]},
	{"id":"douyin","en":"Douyin","zh":"抖音","color":"#161823","mark":"抖","domains":["douyin.com","douyinpic.com","douyincdn.com","douyinvod.com","douyinstatic.com","amemv.com","iesdouyin.com","snssdk.com","pstatp.com","bytedance.com","byteimg.com","zijieapi.com"]},
	{"id":"tiktok","en":"TikTok","zh":"TikTok","color":"#FE2C55","mark":"T","domains":["tiktok.com","tiktokcdn.com","tiktokv.com","tiktokcdn-us.com","ttwstatic.com","ibytedtos.com","byteoversea.com"]},
	{"id":"kuaishou","en":"Kuaishou","zh":"快手","color":"#FF4906","mark":"快","domains":["kuaishou.com","gifshow.com","kwimgs.com","kwaicdn.com","ksapisrv.com","yximgs.com"]},
	{"id":"bilibili","en":"Bilibili","zh":"哔哩哔哩","color":"#FB7299","mark":"B","domains":["bilibili.com","bilivideo.com","bilivideo.cn","hdslb.com","biliapi.net","biliapi.com","b23.tv","acgvideo.com"]},
	{"id":"iqiyi","en":"iQIYI","zh":"爱奇艺","color":"#00BE06","mark":"爱","domains":["iqiyi.com","iqiyipic.com","qy.net","71.am","iq.com"]},
	{"id":"youku","en":"Youku","zh":"优酷","color":"#1F8FFF","mark":"优","domains":["youku.com","ykimg.com","tudou.com"]},
	{"id":"xiaohongshu","en":"Xiaohongshu","zh":"小红书","color":"#FF2442","mark":"书","domains":["xiaohongshu.com","xhscdn.com","xhslink.com"]},
	{"id":"weibo","en":"Weibo","zh":"微博","color":"#E6162D","mark":"博","domains":["weibo.com","weibo.cn","sinaimg.cn","weibocdn.com","sina.com.cn","sina.cn"]},
	{"id":"zhihu","en":"Zhihu","zh":"知乎","color":"#0066FF","mark":"知","domains":["zhihu.com","zhimg.com"]},
	{"id":"baidu","en":"Baidu","zh":"百度","color":"#2932E1","mark":"百","domains":["baidu.com","bdstatic.com","bdimg.com","baidupcs.com","bcebos.com","baidubce.com","bdurl.net"]},
	{"id":"alipay","en":"Alipay","zh":"支付宝","color":"#1677FF","mark":"支","domains":["alipay.com","alipayobjects.com","alipay.cn","antgroup.com"]},
	{"id":"taobao","en":"Taobao / Tmall","zh":"淘宝 / 天猫","color":"#FF5000","mark":"淘","domains":["taobao.com","tmall.com","alicdn.com","tbcdn.cn","taobaocdn.com","mmstat.com","alibaba.com","1688.com"]},
	{"id":"aliyun","en":"Alibaba Cloud","zh":"阿里云","color":"#FF6A00","mark":"阿","domains":["aliyun.com","aliyuncs.com","alikunlun.com","aliyundrive.com","alipan.com"]},
	{"id":"jd","en":"JD.com","zh":"京东","color":"#E1251B","mark":"京","domains":["jd.com","360buyimg.com","jdcloud.com","jd.hk"]},
	{"id":"pinduoduo","en":"Pinduoduo","zh":"拼多多","color":"#E02E24","mark":"拼","domains":["pinduoduo.com","yangkeduo.com","pddpic.com","pddugc.com"]},
	{"id":"meituan","en":"Meituan","zh":"美团","color":"#FFC300","mark":"美","domains":["meituan.com","meituan.net","dianping.com","sankuai.com"]},
	{"id":"neteasemusic","en":"NetEase Cloud Music","zh":"网易云音乐","color":"#C20C0C","mark":"♫","domains":["music.163.com","music.126.net"]},
	{"id":"netease","en":"NetEase","zh":"网易","color":"#D43C33","mark":"易","domains":["163.com","126.net","126.com","netease.com","127.net"]},
	{"id":"dingtalk","en":"DingTalk","zh":"钉钉","color":"#3296FA","mark":"钉","domains":["dingtalk.com","dingtalkapps.com"]},
	{"id":"feishu","en":"Feishu / Lark","zh":"飞书","color":"#3370FF","mark":"飞","domains":["feishu.cn","feishucdn.com","larksuite.com","larkoffice.com"]},
	{"id":"xiaomi","en":"Xiaomi","zh":"小米","color":"#FF6900","mark":"mi","domains":["xiaomi.com","mi.com","miui.com","xiaomi.net","mi-img.com"]},
	{"id":"huawei","en":"Huawei","zh":"华为","color":"#CF0A2C","mark":"华","domains":["huawei.com","hicloud.com","dbankcloud.com","dbankcloud.cn","vmall.com"]},
	{"id":"apple","en":"Apple / iCloud","zh":"Apple / iCloud","color":"#555555","mark":"A","domains":["apple.com","icloud.com","icloud-content.com","mzstatic.com","cdn-apple.com","aaplimg.com","apple-cloudkit.com","apple.news","me.com"]},
	{"id":"youtube","en":"YouTube","zh":"YouTube","color":"#FF0000","mark":"▶","domains":["youtube.com","googlevideo.com","ytimg.com","youtu.be","youtube-nocookie.com","yt3.ggpht.com"]},
	{"id":"google","en":"Google","zh":"Google","color":"#4285F4","mark":"G","domains":["google.com","googleapis.com","gstatic.com","gvt1.com","gvt2.com","ggpht.com","googleusercontent.com","google.cn","googlesyndication.com","doubleclick.net","android.com"]},
	{"id":"netflix","en":"Netflix","zh":"Netflix","color":"#E50914","mark":"N","domains":["netflix.com","nflxvideo.net","nflximg.net","nflxso.net","nflxext.com","netflix.net"]},
	{"id":"disney","en":"Disney+","zh":"Disney+","color":"#113CCF","mark":"D+","domains":["disneyplus.com","disney-plus.net","bamgrid.com","dssott.com"]},
	{"id":"primevideo","en":"Prime Video","zh":"Prime Video","color":"#00A8E1","mark":"P","domains":["primevideo.com","aiv-cdn.net","aiv-delivery.net","pv-cdn.net"]},
	{"id":"amazon","en":"Amazon","zh":"亚马逊","color":"#FF9900","mark":"a","domains":["amazon.com","amazon.cn","media-amazon.com","ssl-images-amazon.com","amazonvideo.com","a2z.com"]},
	{"id":"aws","en":"Amazon Web Services","zh":"亚马逊云服务","color":"#232F3E","mark":"aws","domains":["amazonaws.com","cloudfront.net","awsstatic.com"]},
	{"id":"spotify","en":"Spotify","zh":"Spotify","color":"#1DB954","mark":"S","domains":["spotify.com","scdn.co","spotifycdn.com","spotify.design"]},
	{"id":"twitch","en":"Twitch","zh":"Twitch","color":"#9146FF","mark":"Tw","domains":["twitch.tv","ttvnw.net","jtvnw.net"]},
	{"id":"facebook","en":"Facebook","zh":"Facebook","color":"#0866FF","mark":"f","domains":["facebook.com","fbcdn.net","facebook.net","fb.com","fbsbx.com","meta.com"]},
	{"id":"instagram","en":"Instagram","zh":"Instagram","color":"#E1306C","mark":"Ig","domains":["instagram.com","cdninstagram.com"]},
	{"id":"whatsapp","en":"WhatsApp","zh":"WhatsApp","color":"#25D366","mark":"W","domains":["whatsapp.com","whatsapp.net"]},
	{"id":"x","en":"X (Twitter)","zh":"X (Twitter)","color":"#14171A","mark":"X","domains":["x.com","twitter.com","twimg.com","t.co"]},
	{"id":"telegram","en":"Telegram","zh":"Telegram","color":"#26A5E4","mark":"Tg","domains":["telegram.org","t.me","telegram.me","telesco.pe"]},
	{"id":"discord","en":"Discord","zh":"Discord","color":"#5865F2","mark":"Dc","domains":["discord.com","discord.gg","discordapp.com","discordapp.net","discord.media"]},
	{"id":"reddit","en":"Reddit","zh":"Reddit","color":"#FF4500","mark":"r","domains":["reddit.com","redd.it","redditmedia.com","redditstatic.com"]},
	{"id":"zoom","en":"Zoom","zh":"Zoom","color":"#0B5CFF","mark":"Z","domains":["zoom.us","zoom.com","zoomgov.com"]},
	{"id":"microsoft","en":"Microsoft","zh":"微软","color":"#737373","mark":"M","domains":["microsoft.com","windowsupdate.com","windows.com","windows.net","live.com","live.net","office.com","office365.com","office.net","outlook.com","msftconnecttest.com","msedge.net","microsoftonline.com","msn.com","bing.com","skype.com","onedrive.com","sharepoint.com","azureedge.net","visualstudio.com","vscode-cdn.net"]},
	{"id":"xbox","en":"Xbox","zh":"Xbox","color":"#107C10","mark":"Xb","domains":["xbox.com","xboxlive.com","xboxservices.com"]},
	{"id":"github","en":"GitHub","zh":"GitHub","color":"#24292F","mark":"GH","domains":["github.com","githubusercontent.com","githubassets.com","github.io","ghcr.io"]},
	{"id":"npm","en":"npm","zh":"npm","color":"#CB3837","mark":"n","domains":["npmjs.org","npmjs.com","npmmirror.com"]},
	{"id":"steam","en":"Steam","zh":"Steam","color":"#1B2838","mark":"St","domains":["steampowered.com","steamcommunity.com","steamcontent.com","steamstatic.com","steamserver.net","steamchina.com","steam-chat.com"]},
	{"id":"epic","en":"Epic Games","zh":"Epic Games","color":"#313131","mark":"E","domains":["epicgames.com","epicgames.dev","unrealengine.com"]},
	{"id":"playstation","en":"PlayStation","zh":"PlayStation","color":"#003791","mark":"PS","domains":["playstation.com","playstation.net","sonyentertainmentnetwork.com","playstation.com.cn"]},
	{"id":"nintendo","en":"Nintendo","zh":"任天堂","color":"#E60012","mark":"Ni","domains":["nintendo.com","nintendo.net","nintendo.co.jp","nintendo-europe.com"]},
	{"id":"mihoyo","en":"miHoYo / HoYoverse","zh":"米哈游","color":"#4E7CFF","mark":"米","domains":["mihoyo.com","hoyoverse.com","yuanshen.com","hoyolab.com","mhyurl.cn"]},
	{"id":"openai","en":"ChatGPT / OpenAI","zh":"ChatGPT / OpenAI","color":"#10A37F","mark":"AI","domains":["openai.com","chatgpt.com","oaiusercontent.com","oaistatic.com"]},
	{"id":"anthropic","en":"Claude / Anthropic","zh":"Claude / Anthropic","color":"#D97757","mark":"C","domains":["anthropic.com","claude.ai","claude.com","claudeusercontent.com"]},
	{"id":"cloudflare","en":"Cloudflare","zh":"Cloudflare","color":"#F38020","mark":"CF","domains":["cloudflare.com","cloudflare-dns.com","cloudflareinsights.com","one.one.one.one"]},
	{"id":"akamai","en":"Akamai CDN","zh":"Akamai CDN","color":"#0096D6","mark":"Ak","domains":["akamaihd.net","akamaized.net","akamai.net","akamaiedge.net","edgekey.net","edgesuite.net"]},
	{"id":"wikipedia","en":"Wikipedia","zh":"维基百科","color":"#636466","mark":"W","domains":["wikipedia.org","wikimedia.org","wikidata.org"]}
];
/* END SERVICES */

var BY_DOMAIN = {};
SERVICES.forEach(function(s) {
	s.domains.forEach(function(d) { BY_DOMAIN[d] = s; });
});

/* Categorical series in fixed order; entries past the last one are grey. */
var SERIES = [ '#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#6a4ce2' ];
var GREY = '#9a9aa0';
var OTHER = 'other', UNKNOWN = 'unknown';
var SAMPLE_MAX = 5000, PAGE_MAX = 1000;
var SECOND_LEVEL = { com: 1, net: 1, org: 1, gov: 1, edu: 1, co: 1, ac: 1, or: 1, ne: 1, go: 1 };
var STEPS = [ 60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400 ];
var SVGNS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs, title) {
	var el = document.createElementNS(SVGNS, tag);
	for (var k in attrs)
		el.setAttribute(k, attrs[k]);
	if (title) {
		var t = document.createElementNS(SVGNS, 'title');
		t.textContent = title;
		el.appendChild(t);
	}
	return el;
}

function clean(host) {
	host = String(host || '').trim().toLowerCase();
	return host.charAt(host.length - 1) === '.' ? host.slice(0, -1) : host;
}

function zh() {
	return (document.documentElement.getAttribute('lang') || '').toLowerCase().indexOf('zh') === 0;
}

/* The service of a host name; the longest matching domain wins (wx.qq.com is WeChat, not QQ). */
function serviceOf(host) {
	if (!host)
		return null;
	var labels = clean(host).split('.');
	for (var i = 0; i < labels.length - 1; i++) {
		var s = BY_DOMAIN[labels.slice(i).join('.')];
		if (s)
			return s;
	}
	return null;
}

/* "a.b.example.com.cn" -> "example.com.cn": what a site registers, to group unknown names. */
function siteOf(host) {
	var name = clean(host);
	if (name.indexOf(':') >= 0 || !name.replace(/[0-9.]/g, ''))
		return name;
	var labels = name.split('.');
	if (labels.length <= 2)
		return name;
	var n = SECOND_LEVEL[labels[labels.length - 2]] && labels[labels.length - 1].length === 2 ? 3 : 2;
	return labels.slice(-n).join('.');
}

function serviceName(s, chinese) {
	return (chinese === undefined ? zh() : chinese) ? s.zh : s.en;
}

/* What a ranking groups a name under: its service, or its site. */
function appOf(host, chinese) {
	var s = serviceOf(host);
	if (s)
		return { key: 'svc:' + s.id, label: serviceName(s, chinese), service: s };
	var site = siteOf(host);
	return { key: 'site:' + site, label: site };
}

/* White marks, black ones on light badges. */
function inkOn(hex) {
	var n = parseInt(hex.slice(1), 16);
	var lin = function(c) {
		var v = c / 255;
		return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	};
	var l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	return l > 0.5 ? '#000' : '#fff';
}

/* Badge of a service, or a grey one with the first letter of an unknown name ('' for none). */
function badge(service, fallback, size) {
	size = size || 22;
	var mark = service ? service.mark : String(fallback || '?').charAt(0).toUpperCase();
	var chars = Array.from ? Array.from(mark).length : mark.length;
	var font = Math.round(size * (chars >= 3 ? 0.36 : chars === 2 ? 0.44 : 0.56));
	return E('span', {
		'class': 'rl-badge',
		title: service ? serviceName(service) : '',
		/* a fixed square that themes cannot stretch: no padding, letter spacing or transforms from outside */
		style: 'display:inline-flex;align-items:center;justify-content:center;flex:none;vertical-align:middle;' +
			'box-sizing:border-box;width:' + size + 'px;min-width:' + size + 'px;max-width:' + size + 'px;height:' + size + 'px;' +
			'padding:0;border-radius:' + Math.round(size * 0.28) + 'px;white-space:nowrap;letter-spacing:0;text-transform:none;' +
			'transform:none;font-style:normal;font-size:' + font + 'px;font-weight:700;line-height:1;margin-right:6px;overflow:hidden;' +
			(service ? 'background:' + service.color + ';color:' + inkOn(service.color) :
				'background:#8883;color:#777')
	}, [ mark ]);
}

/* ---- aggregation ---- */

/* Sums values per key, biggest first: [{ key, label, service, value, share, members }]. */
function rank(items, keyOf, valueOf) {
	var map = {}, order = [], total = 0;
	items.forEach(function(item) {
		var k = keyOf(item), v = valueOf(item);
		total += v;
		if (!map[k.key]) {
			map[k.key] = { key: k.key, label: k.label, service: k.service, value: 0, share: 0, members: 0 };
			order.push(map[k.key]);
		}
		map[k.key].value += v;
		map[k.key].members++;
	});
	order.forEach(function(e) { e.share = total ? e.value / total : 0; });
	return order.sort(function(a, b) {
		return b.value - a.value || String(a.label).localeCompare(b.label);
	});
}

/* The first n entries and the rest folded into "Other". */
function topWithOther(list, n, otherLabel) {
	if (list.length <= n + 1)
		return list.slice();
	var rest = list.slice(n), other = { key: OTHER, label: otherLabel, value: 0, share: 0, members: rest.length };
	rest.forEach(function(r) {
		other.value += r.value;
		other.share += r.share;
	});
	return list.slice(0, n).concat([ other ]);
}

function bucketStep(span, maxBuckets) {
	for (var i = 0; i < STEPS.length; i++)
		if (span / STEPS[i] <= (maxBuckets || 48))
			return STEPS[i];
	return STEPS[STEPS.length - 1];
}

/* Counts per bucket at round local times; buckets ending before loadedFrom have no data (null). */
function activity(times, start, end, loadedFrom, step) {
	step = step || bucketStep(end - start);
	if (end <= start)
		return { step: step, buckets: [] };
	var mid = new Date(start * 1000);
	mid.setHours(0, 0, 0, 0);
	var base = Math.floor(mid.getTime() / 1000), first = base + Math.floor((start - base) / step) * step;
	var n = Math.max(1, Math.ceil((end - first) / step)), counts = [];
	for (var i = 0; i < n; i++)
		counts.push(0);
	times.forEach(function(t) {
		if (t < start || t >= end)
			return;
		var k = Math.floor((t - first) / step);
		if (k >= 0 && k < n)
			counts[k]++;
	});
	if (loadedFrom == null)
		loadedFrom = start;
	return { step: step, buckets: counts.map(function(c, k) {
		var t = first + k * step;
		return { t: t, count: t + step <= loadedFrom ? null : c };
	}) };
}

/* The n keys with most records, each with the times of its records (oldest first). */
function timeline(records, keyOf, n) {
	var map = {}, order = [];
	records.forEach(function(r) {
		var k = keyOf(r);
		if (!map[k.key]) {
			map[k.key] = { key: k.key, label: k.label, service: k.service, times: [] };
			order.push(map[k.key]);
		}
		map[k.key].times.push(r.ts);
	});
	return order.sort(function(a, b) {
		return b.times.length - a.times.length || String(a.label).localeCompare(b.label);
	}).slice(0, n).map(function(row) {
		row.times.sort(function(a, b) { return a - b; });
		return row;
	});
}

/* Color of each ranked key, in ranking order (Other and keys past the palette are grey). */
function colors(keys) {
	var map = {}, k = 0;
	keys.forEach(function(key) {
		if (key !== OTHER && k < SERIES.length && !map[key])
			map[key] = SERIES[k++];
	});
	return function(key) { return map[key] || GREY; };
}

/*
 * The newest SAMPLE_MAX lookups of a range in pages of PAGE_MAX, later pages in parallel.
 * dns: rl.dns(mac, start, end, q, limit, offset). Resolves to { count, records, loadedFrom }.
 */
function loadSample(dns, mac, start, end, q, max) {
	max = max || SAMPLE_MAX;
	return dns(mac, start, end, q, Math.min(PAGE_MAX, max), 0).then(function(first) {
		var wanted = Math.min(first.count || 0, max), calls = [];
		for (var o = (first.records || []).length; o < wanted; o += PAGE_MAX)
			calls.push(dns(mac, start, end, q, Math.min(PAGE_MAX, wanted - o), o));
		return Promise.all(calls).then(function(rest) {
			var records = [ first ].concat(rest).reduce(function(all, p) { return all.concat(p.records || []); }, []);
			var complete = records.length >= (first.count || 0);
			return { count: first.count || 0, records: records,
				loadedFrom: complete || !records.length ? start : records[records.length - 1].ts };
		});
	});
}

/* ---- charts ---- */

function pad2(n) {
	return (n < 10 ? '0' : '') + n;
}

function clock(t) {
	var d = new Date(t * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function day(t) {
	var d = new Date(t * 1000);
	return (d.getMonth() + 1) + '/' + d.getDate();
}

/* "08:00–09:00", with the day for ranges over a day, the day alone for whole-day buckets. */
function bucketText(t, step, span) {
	if (step >= 86400)
		return day(t);
	return (span > 86400 ? day(t) + ' ' : '') + clock(t) + '–' + clock(t + step);
}

/* Ring of shares; slices: [{ key, value, color, label }]. */
function donut(slices, centerValue, centerLabel, size) {
	size = size || 160;
	var stroke = 22, r = (size - stroke) / 2, c = 2 * Math.PI * r, total = 0, shown = 0, at = 0;
	slices.forEach(function(s) {
		total += Math.max(0, s.value);
		if (s.value > 0)
			shown++;
	});
	var root = svg('svg', { width: size, height: size, viewBox: '0 0 ' + size + ' ' + size, role: 'img' });
	root.appendChild(svg('circle', { cx: size / 2, cy: size / 2, r: r, fill: 'none', stroke: '#8882', 'stroke-width': stroke }));
	slices.forEach(function(s) {
		if (!total || s.value <= 0)
			return;
		var len = s.value / total * c, arc = shown > 1 ? Math.max(0.5, len - 2) : len;
		root.appendChild(svg('circle', { cx: size / 2, cy: size / 2, r: r, fill: 'none', stroke: s.color,
			'stroke-width': stroke, 'stroke-dasharray': arc + ' ' + (c - arc),
			transform: 'rotate(' + (at / c * 360 - 90) + ' ' + size / 2 + ' ' + size / 2 + ')' }, s.label));
		at += len;
	});
	var v = svg('text', { x: size / 2, y: size / 2 + (centerLabel ? -2 : 5), 'text-anchor': 'middle', 'font-size': '15',
		'font-weight': '600', fill: 'currentColor' });
	v.textContent = centerValue;
	root.appendChild(v);
	if (centerLabel) {
		var l = svg('text', { x: size / 2, y: size / 2 + 15, 'text-anchor': 'middle', 'font-size': '11', fill: '#888' });
		l.textContent = centerLabel;
		root.appendChild(l);
	}
	return root;
}

/*
 * Ranking as horizontal bars; rows: [{ key, label, valueText, value, color, badge }]. onSelect(key or null)
 * makes rows clickable; selected dims the others.
 */
function rankBars(rows, selected, onSelect) {
	var max = 1;
	rows.forEach(function(r) { max = Math.max(max, r.value); });
	return E('div', { 'class': 'rl-rank' }, rows.map(function(r) {
		return E('div', {
			style: 'display:flex;align-items:center;gap:4px;padding:3px 0;' + (onSelect ? 'cursor:pointer;' : '') +
				(selected && selected !== r.key ? 'opacity:.4;' : ''),
			click: onSelect ? function() { onSelect(selected === r.key ? null : r.key); } : null
		}, [
			r.badge || E([]),
			E('div', { style: 'flex:1;min-width:0' }, [
				E('div', { style: 'display:flex;gap:8px;align-items:baseline' }, [
					E('span', { style: 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, [ r.label ]),
					E('small', { style: 'white-space:nowrap;color:#888' }, [ r.valueText ])
				]),
				E('div', { style: 'background:#8882;border-radius:3px;height:6px;margin-top:3px' }, [
					E('div', { style: 'height:6px;border-radius:3px;background:' + r.color + ';width:' +
						Math.max(1.5, r.value / max * 100) + '%' })
				])
			])
		]);
	}));
}

/* Lookups per bucket as bars; describe(bucket) is the hover text of a bar. */
function activityChart(act, start, end, color, describe) {
	var width = charts.W, h = 120, buckets = act.buckets, n = Math.max(1, buckets.length), max = 1;
	buckets.forEach(function(b) { max = Math.max(max, b.count || 0); });
	var p = Math.pow(10, Math.floor(Math.log10(max)));
	max = ([ 1, 2, 5, 10 ].filter(function(m) { return m * p >= max; })[0] || 10) * p;
	var first = buckets.length ? buckets[0].t : start, span = Math.max(1, n * act.step), slot = width / n;
	var root = charts.plot(h);
	var marks = charts.timeTicks(Math.max(first, start), Math.min(first + span, end), 8).map(function(k) {
		return { f: (k.t - first) / span, label: k.label };
	});
	charts.vLines(root, h, marks.map(function(k) { return k.f; }));
	charts.gridLines(root, h, [ 0, 0.5, 1 ]);
	buckets.forEach(function(b, i) {
		var gap = slot > 6 ? 2 : 0, x = i * slot + gap / 2, w = Math.max(1, slot - gap);
		if (b.count === null) {
			root.appendChild(svg('rect', { x: x, y: h - 6, width: w, height: 6, fill: 'currentColor', 'fill-opacity': '0.12' }, describe(b)));
			return;
		}
		var bh = b.count / max * h;
		root.appendChild(svg('rect', { x: i * slot, y: 0, width: slot, height: h, fill: 'transparent' }, describe(b)));
		if (b.count > 0)
			root.appendChild(svg('rect', { x: x, y: h - bh, width: w, height: bh, fill: color }, describe(b)));
	});
	return charts.frame({
		panes: [ { height: h, plot: root, y: [ { f: 0, label: '0' }, { f: 0.5, label: String(max / 2) }, { f: 1, label: String(max) } ] } ],
		x: marks
	});
}

/*
 * One strip per row with a tick at each lookup; rows: [{ key, label, color, times }]. Busier columns are
 * darker. onSelect(key or null) on a click on a row's label or strip.
 */
function stripTimeline(rows, start, end, selected, onSelect, badgeOf) {
	var width = charts.W, rowH = 26, tickH = 16, span = Math.max(1, end - start), cols = 400;
	var plot = charts.plot(rows.length * rowH);
	var marks = charts.timeTicks(start, end, 8).map(function(k) { return { f: (k.t - start) / span, label: k.label }; });
	charts.vLines(plot, rows.length * rowH, marks.map(function(k) { return k.f; }));
	rows.forEach(function(r, i) {
		var y = i * rowH + (rowH - tickH) / 2, counts = {}, max = 1, dim = selected && selected !== r.key ? 0.25 : 1;
		var g = svg('g', { style: onSelect ? 'cursor:pointer' : '' });
		if (onSelect)
			g.addEventListener('click', function() { onSelect(selected === r.key ? null : r.key); });
		g.appendChild(svg('rect', { x: 0, y: y, width: width, height: tickH, fill: '#8882', opacity: dim },
			r.label + ': ' + r.times.length));
		r.times.forEach(function(t) {
			if (t < start || t >= end)
				return;
			var c = Math.min(cols - 1, Math.floor((t - start) / span * cols));
			counts[c] = (counts[c] || 0) + 1;
			max = Math.max(max, counts[c]);
		});
		var d = [ '', '', '' ];
		Object.keys(counts).forEach(function(c) {
			var level = counts[c] / max > 0.66 ? 2 : counts[c] / max > 0.33 ? 1 : 0;
			d[level] += 'M' + (c * width / cols) + ',' + y + 'v' + tickH + 'h' + (width / cols * 0.8) + 'v' + (-tickH) + 'z';
		});
		[ 0.35, 0.65, 1 ].forEach(function(o, level) {
			if (d[level])
				g.appendChild(svg('path', { d: d[level], fill: r.color, opacity: o * dim }));
		});
		plot.appendChild(g);
	});
	var labels = E('div', { style: 'flex:none;width:150px' }, rows.map(function(r) {
		return E('div', {
			style: 'height:' + rowH + 'px;display:flex;align-items:center;overflow:hidden;white-space:nowrap;' +
				(onSelect ? 'cursor:pointer;' : '') + (selected && selected !== r.key ? 'opacity:.5;' : ''),
			click: onSelect ? function() { onSelect(selected === r.key ? null : r.key); } : null
		}, [ badgeOf ? badgeOf(r) : E([]), E('span', { style: 'overflow:hidden;text-overflow:ellipsis' }, [ r.label ]) ]);
	}));
	return E('div', { style: 'display:flex;gap:8px;align-items:flex-start;font-size:inherit' }, [ labels,
		E('div', { style: 'flex:1;min-width:0;font-size:11px' }, [ plot, charts.xAxis(marks) ]) ]);
}

return baseclass.extend({
	SERVICES: SERVICES,
	SERIES: SERIES,
	OTHER: OTHER,
	UNKNOWN: UNKNOWN,
	SAMPLE_MAX: SAMPLE_MAX,
	serviceOf: serviceOf,
	siteOf: siteOf,
	appOf: appOf,
	serviceName: serviceName,
	badge: badge,
	rank: rank,
	topWithOther: topWithOther,
	bucketStep: bucketStep,
	activity: activity,
	timeline: timeline,
	colors: colors,
	loadSample: loadSample,
	bucketText: bucketText,
	donut: donut,
	rankBars: rankBars,
	activityChart: activityChart,
	stripTimeline: stripTimeline
});
