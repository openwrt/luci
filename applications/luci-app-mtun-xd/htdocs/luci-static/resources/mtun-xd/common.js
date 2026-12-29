'use strict';
'require fs';
'require baseclass';

/*
 * Mihomo 管理套件 —— 三个页面（控制面板 / 配置工具 / 维护中心）的公共件。
 * 注意：顶上标签用主题原生的 `#tabmenu`（menu.d 正好是「一个父节点挂三个 view 子节点」），
 * 不要自绘、也不要隐藏；另外 LuCI 的 require 只认类，必须 baseclass.extend（否则整页空白）。
 */

// 只调用后端随包提供的固定动作包装器；ACL 不再授予 /usr/sbin/mtun-xd 整体执行权限。
// 包装器在 /usr/libexec/mtun-xd/，前端只能触发各自被授权的动作。
var EXEC = '/usr/libexec/mtun-xd';
var themeMo = null;
var themeQ = null;
var themeOnQ = null;

return baseclass.extend({
	EXEC: EXEC,
	LOG: '/tmp/mtun-xd.log',
	DONE: '/tmp/mtun-xd.done',

	// 把这一页撑满到「页脚上方」：页脚（Powered by LuCI …）就始终落在底边。
	// 主题那层还有自己的 margin/padding，撑完要按超出量缩回来（不然多 16px 撑出滚动条）。
	// 三个页面共用的版式：标签条/页脚 margin、内容顶部偏移、撑满页脚上方
	layout: function (root) {
		var st = document.getElementById('mh-layout-css');
		if (!st) {
			st = document.createElement('style');
			st.id = 'mh-layout-css';
			document.head.appendChild(st);
		}
		// footer 的 -17px 只在 Argon 成立（它的 footer 在 #maincontent 里、自己带 17px 顶部 padding）；
		// bootstrap 的 footer 是 #maincontent 外面的 body 子元素，照搬会把页脚压进面板底部。只给 Argon 用。
		st.textContent = 'body[data-page^="admin-services-mtun-xd"] #tabmenu{margin-top:-7px} ' +
			'html[data-argon-mode] body[data-page^="admin-services-mtun-xd"] footer{margin-top:-17px} ' +
			'body[data-page^="admin-services-mtun-xd"] #maincontent .container{padding:0}';
		// Argon 的标签条比检测卡片高，-13px 刚好；bootstrap 的标签条在 shared CSS 里加高了 20px
		// 把 44px 卡片收进去，内容起点按 5px 的间隔接在标签条下面。
		root.style.marginTop = document.documentElement.hasAttribute('data-argon-mode') ? '-13px' : '5px';
		this.fill(root);
		this.connTests();
		return root;
	},

	fill: function (node) {

		var apply = function () {
			// Argon 的页脚在 #maincontent 里；bootstrap 的 <footer> 是 body 的直接子元素。
			// 后者还要扣掉 body 的底部 padding，否则页面会比视口多出 5px 滚动条。
			var f = document.querySelector('#maincontent footer');
			var fh = f ? f.getBoundingClientRect().height : 0;
			var pad = 0;
			if (!f) {
				f = document.querySelector('footer');
				if (f) {
					fh = f.getBoundingClientRect().height;
					pad = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
				}
			}
			// 注意：夹到 0 —— 页面滚下去之后 top 是负的，不夹的话每 resize 一次高度就多长一截。
			var top = Math.max(0, node.getBoundingClientRect().top);
			// iOS Safari 的底部工具栏会盖住布局视口下沿；window.innerHeight 仍包含被盖住的部分。
			// 用 visualViewport.height 把 iframe 收到真正可见的底边，避免最后一张卡被浏览器栏遮住。
			var vh = window.innerHeight;
			if (window.visualViewport && window.visualViewport.height) {
				vh = Math.min(vh, window.visualViewport.height);
			}
			var h = Math.max(200, Math.floor(vh - top - fh - pad));
			node.style.minHeight = h + 'px';
			var sc = document.querySelector('.main');
			var over = sc ? (sc.scrollHeight - sc.clientHeight) : 0;
			if (over > 0) node.style.minHeight = Math.max(200, Math.floor(h - over)) + 'px';
		};
		node.style.display = 'flex';
		node.style.flexDirection = 'column';
		apply();
		if (this._mhFillRaf && window.cancelAnimationFrame) window.cancelAnimationFrame(this._mhFillRaf);
		this._mhFillRaf = window.requestAnimationFrame ? window.requestAnimationFrame(apply) : 0;
		if (this._mhFillTimer) clearTimeout(this._mhFillTimer);
		this._mhFillTimer = setTimeout(apply, 300);
		// 同一个页面重渲染时会再进一次 fill —— 老的监听先摘掉，别越攒越多
		// 用 window 级单例：LuCI 进页是新实例，挂在 this 上的监听摘不掉，切三次页就攒三个
		if (window.__mhFillApply) window.removeEventListener('resize', window.__mhFillApply);
		window.__mhFillApply = apply;
		window.addEventListener('resize', apply);
		if (window.visualViewport && window.visualViewport.addEventListener) {
			if (window.__mhFillVVApply) window.visualViewport.removeEventListener('resize', window.__mhFillVVApply);
			window.__mhFillVVApply = apply;
			window.visualViewport.addEventListener('resize', apply);
		}
	},

	// 顶部标签栏右侧的三个连通性检测：百度 / 谷歌 / GitHub。
	// 由路由器主机侧执行（`mtun-xd nettest`）：远程管理时看到的是路由器自己的出网延迟，
	// 不会把访问者电脑 / 手机的网络算进来。进入页面自动检测一次；点击卡片可随时复测。
	// 注入 Argon 原生 #tabmenu 的 ul.tabs 尾部（不重绘标签栏、不改变 menu.d）。
	connTests: function () {
		var ICON_BAIDU = '<svg viewBox="0 0 40 40" aria-hidden="true"><g fill="#2932e1"><ellipse cx="7.5" cy="15" rx="3.4" ry="4.7" transform="rotate(-28 7.5 15)"/><ellipse cx="15.5" cy="9.5" rx="3.5" ry="4.8" transform="rotate(-8 15.5 9.5)"/><ellipse cx="24.5" cy="9.5" rx="3.5" ry="4.8" transform="rotate(8 24.5 9.5)"/><ellipse cx="32.5" cy="15" rx="3.4" ry="4.7" transform="rotate(28 32.5 15)"/><path d="M20 17.5c-5.2 0-11.5 6.3-11.5 12.1 0 4.1 3 6.4 6.1 6.4 2 0 3.3-.9 5.4-.9s3.4.9 5.4.9c3.1 0 6.1-2.3 6.1-6.4 0-5.8-6.3-12.1-11.5-12.1z"/></g></svg>';
		var ICON_GOOGLE = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
		var ICON_GITHUB = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>';
		var ITEMS = [
			{ key: 'baidu', label: _('Baidu'), icon: ICON_BAIDU },
			{ key: 'google', label: _('Google'), icon: ICON_GOOGLE },
			{ key: 'github', label: _('GitHub'), icon: ICON_GITHUB }
		];
		var start = function (btn) {
			if (btn.getAttribute('data-busy') === '1') return false;
			btn.setAttribute('data-busy', '1');
			btn.setAttribute('data-state', 'busy');
			btn.querySelector('.mh-conn-state').textContent = _('Checking…');
			return true;
		};
		var finish = function (btn, val) {
			var ok = (typeof val === 'number' && isFinite(val) && val >= 0);
			btn.removeAttribute('data-busy');
			btn.setAttribute('data-state', ok ? 'ok' : 'err');
			btn.querySelector('.mh-conn-state').textContent = ok ? val.toFixed(2) + ' ms' : _('Connection failed');
		};
		var parse = function (res) {
			if (!res || (res.code !== undefined && Number(res.code) !== 0)) return null;
			try {
				var o = JSON.parse(String(res.stdout || '').trim());
				return (o && typeof o === 'object') ? o : null;
			} catch (e) { return null; }
		};
		var run = function (it, btn) {
			if (!start(btn)) return;
			fs.exec(EXEC + '/nettest', [it.key]).then(function (res) {
				var out = parse(res);
				finish(btn, out ? out[it.key] : null);
			}, function () { finish(btn, null); });
		};
		var autoRun = function (li) {
			var btns = Array.prototype.slice.call(li.querySelectorAll('.mh-conn-card'));
			if (!btns.length) return;
			btns.forEach(function (btn) { start(btn); });
			fs.exec(EXEC + '/nettest', ['all']).then(function (res) {
				var out = parse(res) || {};
				btns.forEach(function (btn, i) { finish(btn, out[ITEMS[i].key]); });
			}, function () {
				btns.forEach(function (btn) { finish(btn, null); });
			});
		};
		var mount = function () {
			var tabs = document.querySelector('#tabmenu ul.tabs');
			if (!tabs) return false;
			if (tabs.querySelector('.mh-conn-tests')) return true;
			var li = document.createElement('li');
			li.className = 'mh-conn-tests';
			li.setAttribute('aria-label', _('Network connectivity tests'));
			ITEMS.forEach(function (it) {
				var btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'mh-conn-card';
				btn.title = String.format(_('Probe latency from the router to %s; runs automatically when the page opens, click to re-test (router-side, two HEAD requests on the same connection, lowest wins)'), it.label);
				btn.setAttribute('aria-label', String.format(_('Test %s latency'), it.label));
				btn.innerHTML = '<span class="mh-conn-ico">' + it.icon + '</span>' +
					'<span class="mh-conn-txt"><span class="mh-conn-label">' + it.label + '</span>' +
					'<span class="mh-conn-state" role="status">' + _('Checking…') + '</span></span>';
				btn.addEventListener('click', function () { run(it, btn); });
				li.appendChild(btn);
			});
			tabs.appendChild(li);
			autoRun(li);
			return true;
		};
		if (mount()) return;
		var tries = 0;
		var wait = function () {
			if (mount()) return;
			if (tries++ < 50) setTimeout(wait, 100);
		};
		wait();
	},

	// 面板地址 / 端口 / secret / 外部前缀：交给套件脚本的 `panelinfo` 返回 JSON。
	// 以前直接读 /etc/mihomo/config.yaml —— 那会把节点密码、订阅地址一整套暴露给 ACL，
	// 现在只取这四个字段（用户 2026-11-17 采纳审查建议）。
	readPanel: function () {
		// failed 用来区分「panelinfo 没跑成」和「config.yaml 没写 external-ui」：
		// 两者在界面上是两条完全不同的提示，混用会提示「未安装」。
		var fallback = { host: '127.0.0.1', port: '9090', secret: '', ui: '', failed: true };
		return fs.exec(EXEC + '/panelinfo', []).then(function (res) {
			var out = String((res && res.stdout) || '').trim();
			if (!out) return fallback;
			try {
				var o = JSON.parse(out);
				return {
					host: o.host || fallback.host,
					port: o.port || fallback.port,
					secret: o.secret || '',
					ui: o.ui || '',
					failed: false
				};
			} catch (e) { return fallback; }
		}).catch(function () { return fallback; });
	},

	// 面板静态站在哪个 URL 前缀下 —— 就是 config.yaml 里的 external-ui（默认 ui）。
	// 注意：套件不碰人家已有的配置，那台可能写的是别的名字（dashboard…），页面里别写死 /ui/。
	uiPath: function (panel) {
		var u = String((panel && panel.ui) || 'ui').replace(/^\/+|\/+$/g, '');
		return u ? '/' + u + '/' : '/ui/';
	},

	// 内核的口子从**当前页面的 origin** 能不能打到：不信 `expose status` 的瞬时返回值（会偶发 false、
	// 误报「绑回环」），`/version` 匿名 401 / 认证 200 就足以证明同源反代已经通。
	exposeOn: function () {
		if (!window.fetch || !window.location || !window.location.origin)
			return Promise.resolve(false);
		return window.fetch(window.location.origin + '/version', {
			cache: 'no-store',
			credentials: 'same-origin'
		}).then(function (res) {
			// 只认 200 / 401：401 是内核要求认证（说明反代通了），403 可能是中间层拦的，不能算通
			return res.status === 200 || res.status === 401;
		}).catch(function () { return false; });
	},

	// 监听地址是不是"只有本机能访问"（127.0.0.1 / ::1 / localhost）
	loopbackOnly: function (host) {
		return /^(127\.|::1(?::\d+)?$|\[::1\](?::\d+)?$|localhost(?::\d+)?$)/i.test(String(host || ''));
	},

	// ── 主题：三页只跟路由器 ────────────────────────────────────────────────
	// Argon 把当前明暗写在 <html data-argon-mode>；未使用 Argon 时退回系统的 prefers-color-scheme。
	themeNow: function () {
		var a = document.documentElement.getAttribute('data-argon-mode');
		if (a === 'light' || a === 'dark') return a;
		return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
	},

	themeApply: function () {
		var self = this;
		if (!document.getElementById('mh-luci-theme')) {
			var st = document.createElement('style');
			st.id = 'mh-luci-theme';
			st.textContent =
				':root{--mh-bg:#14181f;--mh-card:#1b2029;--mh-border:#2b323d;--mh-text:#dde3ec;' +
				'--mh-muted:#8b96a7;--mh-accent:#4d94f0;--mh-pre-bg:#0f1217;--mh-pre-fg:#cfd6e0;' +
				'--mh-card-core:#2f80ed;--mh-card-core2:#56b8ff;--mh-card-ui:#8b5cf6;--mh-card-ui2:#c084fc;' +
				'--mh-card-console:#d97706;--mh-card-console2:#f4b942;--mh-page-glow:rgba(47,128,237,.08);' +
				'--mh-empty-art:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 120 88\'%3E%3Crect x=\'20\' y=\'8\' width=\'58\' height=\'68\' rx=\'10\' fill=\'%231c2530\' stroke=\'%2335526e\' stroke-width=\'2\'/%3E%3Crect x=\'32\' y=\'24\' width=\'34\' height=\'4\' rx=\'2\' fill=\'%234f7fa8\'/%3E%3Crect x=\'32\' y=\'35\' width=\'26\' height=\'4\' rx=\'2\' fill=\'%2335526e\'/%3E%3Crect x=\'32\' y=\'46\' width=\'30\' height=\'4\' rx=\'2\' fill=\'%2335526e\'/%3E%3Ccircle cx=\'86\' cy=\'62\' r=\'19\' fill=\'%2314181f\' stroke=\'%234d94f0\' stroke-width=\'3\'/%3E%3Cpath d=\'M86 51v12l8 5\' fill=\'none\' stroke=\'%234d94f0\' stroke-width=\'3\' stroke-linecap=\'round\'/%3E%3C/svg%3E");' +
				'--mh-ok:#67C23A;--mh-ok-bg:rgba(103,194,58,.16);' +
				'--mh-idle:#909399;--mh-idle-bg:rgba(144,147,153,.16);' +
				'--mh-busy:#409EFF;--mh-busy-bg:rgba(64,158,255,.16);' +
				'--mh-err:#F56C6C;--mh-err-bg:rgba(245,108,108,.16);' +
				'--mh-warn:#E6A23C;--mh-warn-bg:rgba(230,162,60,.16);' +
				'--mh-btn-primary:#1b66bd;--mh-btn-start:#1b66bd;--mh-btn-stop:#c03f3d;--mh-btn-run:#15803d;--mh-btn-fg:#ffffff;' +
				'--mh-btn-core-1:#1b66bd;--mh-btn-core-2:#155fa8;' +
				'--mh-btn-ui-1:#6b3fc0;--mh-btn-ui-2:#5a32a8;' +
				'--mh-btn-console-1:#9a5f00;--mh-btn-console-2:#7d4a00;' +
				'--mh-iframe-bg:#0d1014;}' +
				':root[data-mh-theme="light"]{--mh-bg:#f4f6f9;--mh-card:#ffffff;--mh-border:#e5eaf0;' +
				'--mh-text:#1f2937;--mh-muted:#6b7280;--mh-accent:#1b66bd;--mh-pre-bg:#f7f8fa;' +
				'--mh-card-core:#2f80ed;--mh-card-core2:#56b8ff;--mh-card-ui:#8b5cf6;--mh-card-ui2:#c084fc;' +
				'--mh-card-console:#d97706;--mh-card-console2:#f4b942;--mh-page-glow:rgba(47,128,237,.08);' +
				'--mh-empty-art:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 120 88\'%3E%3Crect x=\'20\' y=\'8\' width=\'58\' height=\'68\' rx=\'10\' fill=\'%23eaf3ff\' stroke=\'%2393c5fd\' stroke-width=\'2\'/%3E%3Crect x=\'32\' y=\'24\' width=\'34\' height=\'4\' rx=\'2\' fill=\'%2360a5fa\'/%3E%3Crect x=\'32\' y=\'35\' width=\'26\' height=\'4\' rx=\'2\' fill=\'%2393c5fd\'/%3E%3Crect x=\'32\' y=\'46\' width=\'30\' height=\'4\' rx=\'2\' fill=\'%2393c5fd\'/%3E%3Ccircle cx=\'86\' cy=\'62\' r=\'19\' fill=\'%23ffffff\' stroke=\'%232f80ed\' stroke-width=\'3\'/%3E%3Cpath d=\'M86 51v12l8 5\' fill=\'none\' stroke=\'%232f80ed\' stroke-width=\'3\' stroke-linecap=\'round\'/%3E%3C/svg%3E");' +
				'--mh-ok:#2c7a1c;--mh-ok-bg:#f0f9eb;' +
				'--mh-idle:#5a6470;--mh-idle-bg:#f4f4f5;' +
				'--mh-busy:#1b66bd;--mh-busy-bg:#ecf5ff;' +
				'--mh-err:#c03f3d;--mh-err-bg:#fef0f0;' +
				'--mh-warn:#9a5f00;--mh-warn-bg:#fdf6ec;' +
				'--mh-pre-fg:#24292f;--mh-iframe-bg:#ffffff;}';
			(document.head || document.documentElement).appendChild(st);
		}
		if (!document.getElementById('mh-shared-css')) {
			var shared = document.createElement('style');
			shared.id = 'mh-shared-css';
			shared.textContent =
				'.mh-column{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;}' +
				/* 控制面板的 iframe 底边也留 15px 到页脚分隔线，与其它若干处间距一致
				   （配置工具同款间距在生成器 iframe 自己的 .app padding 里） */
				'body[data-page="admin-services-mtun-xd-panel"] .mh-column{margin-bottom:15px;}' +
				'.mh-iframe{display:block;width:100%;flex:1 1 auto;min-height:320px;border:0;background:var(--mh-iframe-bg);}' +
				/* 配置工具的 iframe 用透明底，透出宿主页面底色（Argon 下是浅灰、Bootstrap 下是白）；
				   否则 iframe 自带白底，Argon 里会跟有底色的维护中心不一致 */
				'body[data-page="admin-services-mtun-xd-config"] .mh-iframe{background:transparent;}' +
				'.mh-hint-box{display:none;padding:28px 32px;line-height:1.9;}' +
				'.mh-hint-box.is-open{display:block;}' +
				'.mh-hint-box h3{margin:0 0 6px;}' +
				'.mh-hint-box h3.mh-hint-plain{margin:0;font-weight:400;}' +
				'.mh-conn-tests{display:flex;align-items:center;gap:8px;}' +
				'#tabmenu{position:relative;}' +
				'#tabmenu ul.tabs > li.mh-conn-tests{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);flex:0 0 auto;margin:0;padding:0;border:0;background:transparent;display:flex;align-items:center;z-index:1;}' +
				'#tabmenu ul.tabs > li.mh-conn-tests:hover{border-bottom-color:transparent;background:transparent;cursor:default;}' +
				'.mh-conn-card{position:relative;display:flex;align-items:center;justify-content:center;gap:8px;min-width:165px;height:36px;padding:0 12px;border:1px solid var(--mh-border);border-radius:999px;background:var(--mh-card);color:var(--mh-text);font:inherit;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.05);transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease;}' +
				'.mh-conn-card:hover{border-color:var(--mh-accent);box-shadow:0 3px 10px rgba(0,0,0,.08);}' +
				'.mh-conn-card:active{transform:translateY(1px);}' +
				'.mh-conn-card:focus-visible{outline:2px solid var(--mh-accent);outline-offset:2px;}' +
				'.mh-conn-ico{display:inline-flex;align-items:center;justify-content:center;flex:0 0 28px;width:28px;height:28px;}' +
				'.mh-conn-ico svg{display:block;width:26px;height:26px;}' +
				'.mh-conn-txt{position:static;display:flex;flex-direction:row;align-items:baseline;gap:5px;min-width:0;line-height:1;white-space:nowrap;text-align:left;}' +
				'.mh-conn-label{font-size:11.5px;font-weight:600;color:var(--mh-muted);letter-spacing:.01em;}' +
				'.mh-conn-state{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--mh-warn);}' +
				'.mh-conn-card[data-state="busy"] .mh-conn-state{color:var(--mh-busy);font-weight:600;}' +
				'.mh-conn-card[data-state="ok"] .mh-conn-state{color:var(--mh-ok);}' +
				'.mh-conn-card[data-state="err"] .mh-conn-state{color:var(--mh-err);}' +
				'@media (max-width:1320px){#tabmenu ul.tabs{flex-wrap:wrap;row-gap:0;}#tabmenu ul.tabs > li.mh-conn-tests{position:static;left:auto;top:auto;transform:none;flex:0 0 100%;width:100%;box-sizing:border-box;justify-content:center;margin:0;padding:4px 0 8px;}}' +
				'@media (max-width:600px){.mh-conn-tests{gap:6px;}.mh-conn-card{flex:1 1 0;min-width:0;gap:4px;padding:0 8px 0 3px;height:36px;justify-content:flex-start;}.mh-conn-txt{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);flex-direction:column;align-items:center;gap:1px;line-height:1.2;text-align:center;}.mh-conn-ico{flex-basis:20px;width:20px;height:20px;}.mh-conn-ico svg{width:20px;height:20px;}.mh-conn-label{font-size:9.5px;}.mh-conn-state{font-size:11px;}}' +
				'@media (max-width:380px){.mh-conn-card{gap:4px;padding:4px 4px 4px 2px;}.mh-conn-ico{flex-basis:18px;width:18px;height:18px;}.mh-conn-ico svg{width:18px;height:18px;}.mh-conn-label{font-size:9px;}.mh-conn-state{font-size:10.5px;}}' +
				/* 非 Argon 时，bootstrap 那条灰色底线是 ul.tabs 的 29px 背景渐变；换行后 ul 变高会重复画线
				   横穿卡片，宽屏加高后也会横穿卡片 —— 一律去掉，改在 #tabmenu 的底边画同一条线 */
				'html:not([data-argon-mode]) #tabmenu{border-bottom:1px solid var(--mh-border);}' +
				'html:not([data-argon-mode]) #tabmenu ul.tabs{background:none;margin-bottom:0;}' +
				/* 非 Argon 主题沿用带主题时的卡片布局与尺寸（154×44，图标 28/26、两行文字 11.5/13px）。
				   bootstrap 的标签条只有 29px 高，44px 卡片会上下探出 —— 上下各加 14px 把标签条加高，
				   标签与卡片都在其中垂直居中（与 Argon 的标签条一样能容纳卡片） */
				'@media (min-width:1321px){' +
				'html:not([data-argon-mode]) #tabmenu{padding:14px 0;}' +
				'html:not([data-argon-mode]) #tabmenu ul.tabs{align-items:center;margin-bottom:0;}' +
				'html:not([data-argon-mode]) #tabmenu ul.tabs > li:not(.mh-conn-tests){margin-top:0;}' +
				'html:not([data-argon-mode]) #tabmenu ul.tabs > li.mh-conn-tests{top:50%;}' +
				'}' +
				/* bootstrap 的 .tabs li 带 max-width:48% / 固定高度，非 Argon 换行时会把卡片挤到标签行上：
				   放开宽度上限并让高度自适应，三张卡片才能在标签下方独占一行 */
				'@media (max-width:1320px){html:not([data-argon-mode]) #tabmenu ul.tabs > li.mh-conn-tests{max-width:none;height:auto;min-height:0;}}' +
				/* Bootstrap 主题给 body 设了 overflow-y:scroll：内容本来刚好放下也永久占 15px 滚动条，
				   满宽时左右留白变成 5px / 20px。MTUN 页面由 fill() 按视口取高，不溢出时无需滚动条；
				   改为 auto 后左右对称，内容真的溢出时仍会自动出现滚动条。 */
				'html:not([data-argon-mode]) body[data-page^="admin-services-mtun-xd"]{overflow-y:auto;}' +
				/* iStoreOS 24.10 的 Bootstrap .container 只有 940px，iframe 不足 MetaCubeXD 的桌面
				   断点时会退化成手机布局（底部导航、无侧栏）；非 Argon 的 MTUN 页面把容器上限统一到
				   与 iStoreOS 25.12 的 Bootstrap 一致的 1180px，宽屏即可展开侧栏桌面布局。 */
				'html:not([data-argon-mode]) body[data-page^="admin-services-mtun-xd"] #maincontent.container{max-width:1180px;}' +
				'.mh-muted{color:var(--mh-muted);}';
			(document.head || document.documentElement).appendChild(shared);
		}
		this._mhFrames = this._mhFrames || [];
		var repaint = function () {
			document.documentElement.setAttribute('data-mh-theme', self.themeNow());
			for (var i = 0; i < self._mhFrames.length; i++) self._mhFrames[i]();
		};
		repaint();
		if (this._mhThemeHooked) return;
		this._mhThemeHooked = true;
		// Argon 切明暗 = 改 <html data-argon-mode> ⇒ 盯着它，跟着变（不用刷新）
		var mo = new MutationObserver(repaint);
		themeMo = mo;
		mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-argon-mode'] });
		if (window.matchMedia) {
			var q = window.matchMedia('(prefers-color-scheme: dark)');
			var onq = function () { repaint(); };
			themeQ = q;
			themeOnQ = onq;
			if (q.addEventListener) q.addEventListener('change', onq);
			else if (q.addListener) q.addListener(onq);
		}
		// LuCI 是 SPA：切页不一定销毁 window，但真实离开/刷新会触发 pagehide。
		// 非 bfcache 离开时断开观察器和监听；bfcache 恢复时保持监听，避免返回后主题失效。
		if (window.addEventListener && !window.__mhThemePageHide) {
			window.__mhThemePageHide = function (ev) {
				if (ev && ev.persisted) return;
				if (themeMo) { themeMo.disconnect(); themeMo = null; }
				if (themeQ && themeOnQ) {
					if (themeQ.removeEventListener) themeQ.removeEventListener('change', themeOnQ);
					else if (themeQ.removeListener) themeQ.removeListener(themeOnQ);
				}
				themeQ = null;
				themeOnQ = null;
				if (window.__mhFillApply) {
					window.removeEventListener('resize', window.__mhFillApply);
					window.__mhFillApply = null;
				}
				if (window.visualViewport && window.__mhFillVVApply) {
					window.visualViewport.removeEventListener('resize', window.__mhFillVVApply);
					window.__mhFillVVApply = null;
				}
			};
			window.addEventListener('pagehide', window.__mhThemePageHide);
		}
	},

	// 子 iframe（配置工具里的生成器）跟着换 data-theme —— 生成器的浅色/深色就是这套
	frameTheme: function (frame) {
		if (!frame) return;
		var self = this;
		var put = function () {
			try {
				var d = frame.contentDocument;
				if (!d || !d.documentElement) return;
				var now = self.themeNow();
				d.documentElement.setAttribute('data-theme', now);
				// 注意：生成器底部那条「就绪」在它的 style.css 里用 --header（浅色下也是深蓝）；新 kit 已改成
				// 跟随主题，但老 kit 还在各台机器上跑（工具升级还会从 CF 拉回来）⇒ 这里补一刀，跟 kit 版本无关。
				var st = d.getElementById('mh-frame-theme');
				if (!st) {
					st = d.createElement('style');
					st.id = 'mh-frame-theme';
					(d.head || d.documentElement).appendChild(st);
				}
				st.textContent = now === 'light'
					? '[data-theme="light"] .statusbar{background:#eef2f7!important;color:#475569!important}' +
					  '[data-theme="light"] .status-right{color:#64748b!important}'
					: '';
			} catch (e) { /* 跨源就当没这回事 */ }
		};
		put();
		frame.addEventListener('load', put);
		// 一页只有一个 iframe —— 直接替换，不要 push（重渲染时旧框已丢弃，
		// 留着只会在每次切主题时对它做无用功）
		this._mhFrames = [put];
	},

	// 控制面板 iframe：MetaCubeXD 在窄屏（<1280）会显示内部的底部固定导航，其卡片自带
	// shadow-lg，阴影正落在 iframe 下沿，视觉上像漏进控制面板下面 15px 的留白。
	// 只去掉这一条底部导航阴影，面板其它样式不动。
	panelFrame: function (frame) {
		if (!frame) return;
		var put = function () {
			try {
				var d = frame.contentDocument;
				if (!d || !d.documentElement) return;
				var st = d.getElementById('mh-panel-frame-css');
				if (!st) {
					st = d.createElement('style');
					st.id = 'mh-panel-frame-css';
					(d.head || d.documentElement).appendChild(st);
				}
				st.textContent = '#__nuxt nav.fixed.bottom-0 > div{box-shadow:none!important;}';
			} catch (e) { /* 跨源就当没这回事 */ }
		};
		put();
		frame.addEventListener('load', put);
	}
});
