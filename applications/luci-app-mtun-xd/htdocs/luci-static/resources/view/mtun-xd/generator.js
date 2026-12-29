'use strict';
'require view';
'require fs';
'require mtun-xd.common as C';

/*
 * MTUN-XD → 配置工具：生成器是另一个项目的东西，装在 /etc/mihomo/ui/config/ 里，这里原样嵌进来。
 * 注意：生成器的门认工具密码。同源时（expose on）不能把工具密码放进 iframe 的 `#tool=`：
 * 小火箭等代理可能把 fragment 一并送进请求行，HAProxy 严格拒绝含 # 的 URI（400）。同源改用
 * 生成器现有的面板入口（同源 sessionStorage 记号 + panel_entry=1 + ?secret=）；跨源或存不下
 * 才退回 `#tool=`。监听地址写死 127.0.0.1（内核口子已挂到 uhttpd 的同源路径）。
 */
return view.extend({
	render: function () {
		// 主题：只跟路由器（Argon 的明暗）
		C.themeApply();
		return Promise.all([C.readPanel(), C.exposeOn()]).then(function (r) {
			var panel = r[0], viaHttp = r[1];
			var port = panel.port;
			// 内核的口子挂到 uhttpd 上了（`mtun-xd expose on`）→ 走**同源**：没有跨域、没有
			// 混合内容问题（生成器跟这一页同源之后那些 localStorage 也不用再绕）；没挂 → 老那条 (:端口)。
			var baseHttp = window.location.origin + C.uiPath(panel) + 'config/';
			var baseDirect = window.location.protocol + '//' + window.location.hostname + ':' + port + C.uiPath(panel) + 'config/';
			var base = viaHttp ? baseHttp : baseDirect;

			// 同源时优先走生成器已有的「面板入口」信任：先在本标签页的 sessionStorage 留记号，再由
			// URL 的 panel_entry=1 + ?secret= 面板密码走 gate 的 fromPanel 分支。这样 iframe URL 里
			// 没有 #fragment，代理无法把它塞进请求行（HAProxy 不接受含 # 的 URI）；跨源或 sessionStorage
			// 存不下时才退回原来的 #tool= 路径。
			var sameOriginEntry = false;
			if (viaHttp && panel.secret) {
				try {
					window.sessionStorage.setItem('mihomo-gen-from-panel', '1');
					sameOriginEntry = true;
				} catch (e) { /* 存不下就退回 #tool */ }
			}

			// 两把钥匙：`?secret=` 面板密码（生成器据此才显示「载入配置文件」）、`#tool=` 工具密码（门据此放行）。
			// 同源走 panel_entry=1（配合同源 sessionStorage 记号）；跨源/存不下才走 #tool（读完立刻抹掉）。
			var mk = function (b, pw) {
				var src = b;
				if (panel.secret) src += '?secret=' + encodeURIComponent(panel.secret);
				// noframe=1：告诉生成器"虽然嵌在 iframe 里，但宿主是 LuCI、不是面板" —— 否则它会
				// 切成面板那套 postMessage（这里没人接，点了没反应），而不是用它自己的「载入配置文件」。
				src += (src.indexOf('?') >= 0 ? '&' : '?') + 'noframe=1';
				// 第一帧就按宿主的明暗画（app/theme-hint.js 认这个参数），否则会先按系统明暗闪一下。
				src += '&theme=' + C.themeNow();
				// listen **写死 127.0.0.1**：内核口子已经挂到 uhttpd 那个端口（`expose on`），
				// 面板 / 配置工具 / API 全走同源，不必再绑内网地址；生成器只在用户没动过这项时采用。
				src += '&listen=127.0.0.1';
				// 一次性时间戳必须排在 `#tool=` 前面（那截是 fragment，挂后面就成了它的一部分）：
				// mihomo 只发 Last-Modified，浏览器会把生成器那份 index.html 也缓存住（同 panel.js）。
				src += '&_t=' + Date.now();
				if (sameOriginEntry) src += '&panel_entry=1';
				else if (pw) src += '#tool=' + encodeURIComponent(pw);
				return src;
			};

			// 同源走面板入口时不再读取工具密码；仅跨源 / 存不下记号才需要 toolpass 拼 #tool。
			var loadPw = sameOriginEntry ? Promise.resolve('') : fs.exec(C.EXEC + '/toolpass', []).then(function (res) {
				return String((res && res.stdout) || '').trim();
			}).catch(function () {
				return '';
			});
			return loadPw.then(function (pw) {
				var src = mk(base, pw);
				var frame = E('iframe', {
					src: src,
					class: 'mh-iframe',
				});

				// 生成器自己的浅色 / 深色跟着同一份选择走（同源，直接改它 <html> 上的 data-theme）；
				// 它那颗月亮/太阳按钮还在，但只影响生成器内部，下次进这一页又按我们的来。
				C.frameTheme(frame);

				// 与控制面板同理，三种「无法打开」分别说明：未启用面板 / 绑定回环 / 确实未安装
				var readErr = !!panel.failed;          // panelinfo 没跑成（超时 / 权限 / 正忙）
				var noUi = !readErr && !panel.ui;      // 真没写 external-ui 才算「没启用」
				var isLoop = C.loopbackOnly(panel.host);
				var showUrl = 'http://' + String(window.location.hostname) + ':' + String(port) + '/ui/config/';
				var hint = E('div', { class: 'mh-hint-box' }, readErr ? [
					E('h3', {}, _('Unable to read suite information')),
					E('div', {}, [_('Running '), E('code', {}, '/usr/sbin/mtun-xd panelinfo'), _(' failed (timeout / permission / core busy) — refresh this page later.')]),
					E('div', { class: 'mh-muted' }, [_('If you cannot connect, run '), E('code', {}, '/usr/sbin/mtun-xd status'), _(' to check the status.')])
				] : noUi ? [
					E('h3', {}, _('Config tool not enabled')),
					E('div', {}, [_('Add '), E('code', {}, 'external-ui: ui'), _(' to config.yaml, then restart the core.')])
				] : viaHttp ? [
					E('h3', {}, _('Config tool not responding')),
					E('div', {}, [_('The core is not running, or the config tool directory is missing — run '), E('code', {}, '/usr/sbin/mtun-xd status'), _(' to check the status.')]),
					E('div', { class: 'mh-muted' }, [_('If the directory is missing, run '), E('code', {}, '/usr/sbin/mtun-xd tool'), _(' to reinstall.')])
				] : isLoop ? [
					E('h3', { class: 'mh-hint-plain' }, _('The config tool listens on loopback only. Run /usr/sbin/mtun-xd expose on to expose it on port 80.'))
				] : [
					E('h3', {}, _('Unable to connect to the config tool')),
					E('div', {}, [_('The browser cannot reach '), E('code', {}, [ showUrl ]), _(' (port blocked, or not on the LAN).')])
				]);

				// 注意：跨域 iframe 连不上也会触发 load → 只能主动探活（探活带 noframe=1，与 iframe 共用入口校验）；
				// 同源那条读得到状态码，内核没起来时 uhttpd 回 502/504，no-cors 会当成"通"。
				var probe = function () {
					if (viaHttp) {
						// 同源也要有超时：内核半死（uhttpd 等后端）时这一页会一直挂着，连提示都不出
						return Promise.race([
							fetch(base + '?noframe=1', { cache: 'no-store' }).then(function (r) { return r.ok; },
								function () { return false; }),
							new Promise(function (r) { setTimeout(function () { r(false); }, 2500); }),
						]);
					}
					return Promise.race([
						fetch(base + 'index.html', { mode: 'no-cors', cache: 'no-store' })
							.then(function () { return true; }, function () { return false; }),
						new Promise(function (r) { setTimeout(function () { r(false); }, 2500); }),
					]);
				};
				// 注意：`external-ui` 没写 = 内核压根不发这个静态站，一定打不开 —— 连框都不建
				// （没插进文档的 iframe 不会加载 src，等于没请求）。
				if (readErr || noUi) {
					hint.classList.add('is-open');
				} else {
					probe().then(function (ok) {
						// 用 display:none 而不是 remove()：探活回来时这一页多半还没插进文档，
						// 那时候 remove() 是空操作 ⇒ 框还在、照样把 404/502 那页显示出来。
						if (ok) return;
						frame.style.display = 'none';
						hint.classList.add('is-open');
						body.style.overflow = 'auto';   // 框没了，提示可能比窗口高
						// 不自动改 80 端口：如需同源访问，请显式执行 `mtun-xd expose on`。
					});
				}

				var body = E('div', {
					class: 'mh-column'
				}, (readErr || noUi) ? [hint] : [frame, hint]);

				var root = E('div', {}, [body]);


				C.layout(root);
				return root;
			});
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
