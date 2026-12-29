'use strict';
'require view';
'require fs';
'require mtun-xd.common as C';

/*
 * MTUN-XD → 维护中心：面板 / 核心 / 运行组件放一页，各一个按钮、共用一个输出框，
 * 启动时三个按钮一并禁用；顶部启停合并为一个按运行态切换的按钮；布局与另外两页一致，
 * 颜色全部取自 common.js 的 --mh-*。
 * 安装与首次开机不下载任何运行组件；只有用户在这里显式点击「安装运行组件」/更新按钮后，
 * 后端才联网拉取并校验 SHA-256。套件包本身由包管理器升级，不再提供网页自更新。
 * 升级要好几十秒、rpcd 的 file exec 有超时，所以后端自己后台写日志、页面每 1.5 秒拉一次。
 */

// 颜色全走变量、只跟路由器主题（Argon 的 data-argon-mode）：换明暗只给 <html> 换个
// data-mh-theme、不重建页面（输出框里的日志不会丢）；变量表在 common.js 的 themeApply() 里。
var P = { muted: 'var(--mh-muted)' };

var CARDS = [
	{
		kind: 'core', title: _('Core engine'), btn: _('Update core'),
		desc: 'Mihomo', icon: '⚙️', cmd: 'update-core'
	},
	{
		kind: 'ui', title: _('Dashboard'), btn: _('Update dashboard'),
		desc: 'MetaCubeXD', icon: '🎛️', cmd: 'update-ui'
	},
	{
		kind: 'runtime', title: _('Runtime components'), btn: _('Install runtime'),
		desc: _('Mihomo + MetaCubeXD + config tool'), icon: '📦', cmd: 'setup'
	}
];

// 运行日志：统一格式 [HH:MM:SS] 消息（页面和升级流程共用）
//
// 颜色口径跟状态胶囊一致：运行中=绿、已停止=灰、启动中=蓝、异常=红、更新中=橙。
// 判定顺序：先看行首符号（✔ 成功 / ⚠ 提醒），再判红（失败关键字最具体），
// 然后灰 / 蓝 / 橙，最后才是泛绿的「运行中 / 完成」。顺序即优先级，改规则时一起改这段。
var LINE_COLORS = [
	// 行首符号优先：✔ 表示「操作成功」，即使内容为「已停止」也按绿色显示
	{ re: /^✔/, c: 'var(--mh-ok)' },
	// ⚠️ 开头的提示行优先按「提醒」处理（橙），不因为句子里有「失败」就被染红
	{ re: /^⚠/, c: 'var(--mh-warn)' },
	{ re: /(FAIL|Failed|failed|Error|error|✘|失败|异常|超时|错误|没起来|不支持)/, c: 'var(--mh-err)' },
	{ re: /(已停止|停止服务|Stopped|stopped)/, c: 'var(--mh-idle)' },
	{ re: /(启动中|停止中|Starting|Stopping)/, c: 'var(--mh-busy)' },
	{ re: /(更新中|升级中|获取新版本|下载|正在|Updating|Starting|Downloading|Loading|→|▶)/, c: 'var(--mh-warn)' },
	{ re: /(✔|运行中|完成|已就位|已是|已装|Running|started|Installed|installed|Update available)/, c: 'var(--mh-ok)' }
];
// 把 rpcd / ubus 的错误压成一行可读原因，用于「✘ …（原因）」；空则返回空串。
function errText(e) {
	var s = (e && (e.message || e.msg)) ? String(e.message || e.msg) : (e == null ? '' : String(e));
	s = s.replace(/\s+/g, ' ').trim();
	return s ? ' (' + s.slice(0, 160) + ')' : '';
}
// 解析 `mtun-xd status` 的一行值：未安装 / 已安装但版本无法读取 / 正常（带运行态）。
// 三种情况分开，内核不再只看「未运行」两个字（N-12 的根因就在这）。
function parseSt(raw) {
	raw = String(raw || '');
	var miss = /未安装/.test(raw);
	var nover = !miss && /无法读取/.test(raw);
	var ver = raw.replace(/（运行中）|（未运行）|（配置工具未安装）/g, '').trim();
	var alive = /（运行中）/.test(raw) ? true : (/（未运行）/.test(raw) ? false : null);
	return { miss: miss, nover: nover, ver: ver, alive: alive };
}
function lineColor(line) {
	for (var i = 0; i < LINE_COLORS.length; i++) {
		if (LINE_COLORS[i].re.test(line)) return LINE_COLORS[i].c;
	}
	return '';
}
// 一行拆成几段：时间戳前缀 / 字段名 / 值 —— **只给值上色**，前缀保持正文色。
//   [12:36:00] 状态：运行中   →   "[12:36:00] 状态：" 原色 + "运行中" 绿
//   ✔ 核心：已是1.19.34       →   整行绿（没有时间戳前缀）
function nearBottom(el) {
	return el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
}
function hasSelectionIn(el) {
	var s = window.getSelection();
	if (!s || !s.rangeCount || s.isCollapsed) return false;
	var n = s.anchorNode;
	return !!(n && el.contains(n.nodeType === 1 ? n : n.parentNode));
}
function renderOut(out, text) {
	// ⚠️ 用户正在选中文字或已经上翻看历史时，不重建 DOM、不拽回底部；
	//    把最新内容暂存，等回到底部再渲染（否则流式日志每 1.5 秒清一次选区）。
	if (hasSelectionIn(out) || !nearBottom(out)) { out._pending = text; return; }
	out._pending = null;
	var body = String(text || '').replace(/^\s+|\s+$/g, '');
	out.classList.toggle('is-empty', body === '');
	out.style.color = '';
	out.textContent = '';
	if (body === '') { out.textContent = _('No operations yet'); return; }
	var lines = String(text || '').split('\n');
	while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
	var addText = function (t, color) {
		if (!t) return;
		if (!color) { out.appendChild(document.createTextNode(t)); return; }
		var sp = document.createElement('span');
		sp.style.color = color;
		sp.textContent = t;
		out.appendChild(sp);
	};
	for (var i = 0; i < lines.length; i++) {
		var ln = lines[i];
		var m = /^(\[\d{2}:\d{2}:\d{2}\]\s*)(.*)$/.exec(ln);
		var prefix = m ? m[1] : '';
		var rest = m ? m[2] : ln;
		addText(prefix, P.muted);
		var st = /^(状态：)(.*)$/.exec(rest);
		if (st) {
			addText(st[1], '');
			addText(st[2], lineColor(st[2]));
		} else {
			addText(rest, lineColor(rest));
		}
		if (i < lines.length - 1) out.appendChild(document.createTextNode('\n'));
	}
	if (nearBottom(out)) out.scrollTop = out.scrollHeight;
}
function logLine(out, msg) {
	if (!out) return;
	var d = new Date();
	var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
	var ts = p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
	var t = (out._raw || '').replace(/\s+$/, '');
	var next = t + (t ? '\n' : '') + '[' + ts + '] ' + msg;
	out._raw = next;
	renderOut(out, next);
}

return view.extend({
	render: function () {
		var self = this;
		// 主题：跟面板同一份选择（默认跟随系统），换主题只改变量、不重建页面
		C.themeApply();

		var statusEls = {};
		var btns = [];
		var pills = {};

		// 状态颜色统一口径（跟 common.js 的 --mh-* 变量一致）：
		// 运行中=绿、已停止=灰、启动中=蓝、异常=红、更新中=橙
		var PILL_DEF = {
			running:  { fg: 'var(--mh-ok)',   bg: 'var(--mh-ok-bg)',   dot: 'var(--mh-ok)',   text: _('Running') },
			stopped:  { fg: 'var(--mh-idle)', bg: 'var(--mh-idle-bg)', dot: 'var(--mh-idle)', text: _('Stopped') },
			starting: { fg: 'var(--mh-busy)', bg: 'var(--mh-busy-bg)', dot: 'var(--mh-busy)', text: _('Starting…') },
			stopping: { fg: 'var(--mh-busy)', bg: 'var(--mh-busy-bg)', dot: 'var(--mh-busy)', text: _('Stopping…') },
			updating: { fg: 'var(--mh-warn)', bg: 'var(--mh-warn-bg)', dot: 'var(--mh-warn)', text: _('Updating…') },
			unknown:  { fg: 'var(--mh-warn)', bg: 'var(--mh-warn-bg)', dot: 'var(--mh-warn)', text: _('Version unavailable') },
			error:    { fg: 'var(--mh-err)',  bg: 'var(--mh-err-bg)',  dot: 'var(--mh-err)',  text: _('Error') }
		};
		var makePill = function () {
			var dot = E('span', { class: 'mh-dot' });
			var txt = E('span', {}, '…');
			return [E('span', {
				class: 'mh-pill'
			}, [dot, txt]), dot, txt];
		};
		var setPill = function (kind, state, label) {
			var p = pills[kind]; if (!p) return;
			var d = PILL_DEF[state] || PILL_DEF.stopped;
			p.box.style.color = d.fg;
			p.box.style.background = d.bg;
			p.dot.style.background = d.dot;
			p.txt.textContent = label || d.text;
		};
		var pillOf = function (kind) {
			var box = makePill();
			pills[kind] = { box: box[0], dot: box[1], txt: box[2] };
			return box[0];
		};
		// ⚠️ refreshStatus 是 view 的方法、不在 render 闭包里 —— 状态胶囊必须挂 self
		self._setPill = setPill;

		var out = E('pre', {
			id: 'up-out',
			class: 'mh-log-out is-empty'
		}, _('No operations yet'));
		out.addEventListener('scroll', function () {
			if (nearBottom(out) && out._pending) {
				var t = out._pending;
				out._pending = null;
				renderOut(out, t);
			}
		});

		var cardEls = CARDS.map(function (card) {
			statusEls[card.kind] = E('div', {
				class: 'mh-card-version'
			}, _('Reading current version…'));
			var pillBox = pillOf(card.kind);
			setPill(card.kind, 'stopped', _('Loading…'));

			var btn = E('button', {
				class: 'mh-btn mh-card-btn',
				click: function () { self.start(card, btns, out, statusEls); }
			}, [
				E('span', { class: 'mh-btn-icon', 'aria-hidden': 'true' }, '↻'),
				card.btn
			]);
			btns.push(btn);

			return E('article', { class: 'mh-card mh-card-' + card.kind }, [
				E('div', { class: 'mh-card-top' }, [
					E('div', { class: 'mh-card-icon' }, [ card.icon ]),
					E('div', { class: 'mh-card-heading' }, [
						E('h2', { class: 'mh-card-title' }, [ card.title ]),
						E('p', { class: 'mh-card-desc' }, [ card.desc ])
					])
				]),
				E('div', { class: 'mh-card-state' }, [pillBox, statusEls[card.kind]]),
				btn
			]);
		});

		self._upBtns = btns;   // ⚠️ 必须在此处记录，不能等到 start()：首次升级前 coreAct 无法获取 []
		this.refreshStatus(statusEls);

		var corebarHost = E('div', { class: 'mh-corebar-wrap' });
		var inner = E('div', { class: 'mh-page' }, [
			// 内层这一列居中限宽 —— 别让内容铺到屏幕两边（跟配置工具那页一个观感）
			E('div', { class: 'mh-inner' }, [
				corebarHost,
				E('div', { class: 'mh-optin-note' }, [
					E('strong', {}, _('Runtime components are installed on demand: ')),
					_('Installation and first boot do not download anything. Mihomo, MetaCubeXD and the config tool are downloaded only after you click a button below, and are verified against the official SHA-256; the router needs access to GitHub.')
				]),
				E('div', { class: 'mh-grid' }, cardEls),
				E('section', { class: 'mh-log' }, [
					E('div', { class: 'mh-loghead' }, [
						E('span', { class: 'mh-log-title' }, _('Run log')),
						E('span', { class: 'mh-hint' }, _('(Downloads require an explicit click; updating the core interrupts traffic for a few seconds and rolls back on failure)')),
						E('span', {})
					]),
					out
				])
			])
		]);
		// ── 内核启动/停止（顶部居中一个按钮，按运行态切换启动/停止；结果写进下面「输出」框）────
		var coreLog = function (msg) { logLine(out, msg); };
		var coreState = 'stopped';
		var coreWord = null;
		var coreDot = null;
		var coreSet = function (state) {
			coreState = state === 'running' ? 'running' : 'stopped';
			var running = coreState === 'running';
			btnCore.disabled = false;
			coreWord.textContent = running ? _('Stop') : _('Start');
			coreDot.className = 'mh-core-dot ' + (running ? 'is-running' : 'is-stopped');
			btnCore.dataset.state = running ? 'running' : 'stopped';
			btnCore.className = 'mh-btn mh-core-btn ' + (running ? 'mh-btn-stop' : 'mh-btn-start');
		};
		var coreRefresh = function () {
			fs.exec(C.EXEC + '/core-state', []).then(function (r) {
				var st = ((r && r.stdout) || '').trim();
				coreSet(st);
			}).catch(function () {
				// ⚠️ N-16：升级结束 / 服务正在重启时 core-state 可能查不到。
				//    升级期间启停按钮是被禁用的，保持原状会把按钮永久焊死（只能刷新页面）。
				//    这里放开按钮让用户按最近一次状态再试，胶囊标异常。
				btnCore.disabled = false;
				setPill('core', 'error', _('Error'));
			});
		};
		// ⚠️ poll() 是 view 的方法、不在 render 闭包里 —— 里面要用 coreRefresh 必须挂 self
		self._coreRefresh = coreRefresh;
		var coreAct = function (cmd) {
			// ⚠️ 启停是独立动作：先清掉上一轮升级的日志与 ⚠️ 前缀，
			//    否则上次的风险提示会挂到这次「停止服务」头上。
			out.textContent = '';
			out._raw = '';
			btnCore.disabled = true;
			setBusy(self._upBtns || [], true);   // 启停期间也别让升级按钮能点（互斥）
			setPill('core', cmd === 'core-start' ? 'starting' : 'stopping',
				cmd === 'core-start' ? _('Starting…') : _('Stopping…'));
			coreLog(cmd === 'core-start' ? _('Starting service …') : _('Stopping service …'));
			var waitRun = function (n) {
				fs.exec(C.EXEC + '/core-state', []).then(function (r) {
					var st = ((r && r.stdout) || '').trim();
					if (st === 'running') {
						coreSet(st);
						setPill('core', 'running', _('Running'));
						coreLog(_('✔ Service started'));
						setBusy(self._upBtns || [], false);
						self.refreshStatus(statusEls); return;
					}
					// 注意：开机 5 分钟内启动会先等 40 秒（init 脚本里的开机延迟）→ 等满 90 秒再判超时
					if (n > 90) {
						coreSet(st); setPill('core', 'error', _('Error'));
						coreLog(_('✘ Startup timed out (90 seconds)'));
						coreLog(_('  Log: tail -50 ') + C.LOG);
						setBusy(self._upBtns || [], false); return;
					}
					setTimeout(function () { waitRun(n + 1); }, 1000);
				}).catch(function () {
					setPill('core', 'error', _('Error'));
					coreLog(_('✘ Failed to query status'));
					setBusy(self._upBtns || [], false);
					if (self._coreRefresh) self._coreRefresh();
				});
			};
			fs.exec(C.EXEC + '/' + cmd, []).then(function (r) {
				var st = ((r && r.stdout) || '').trim();
				if (cmd === 'core-start') { waitRun(0); return; }
				coreSet(st);
				setPill('core', st === 'stopped' ? 'stopped' : 'running', st === 'stopped' ? _('Stopped') : _('Running'));
				coreLog(st === 'stopped' ? _('✔ Service stopped') : String.format(_('✔ Current state: %s'), st));
				setBusy(self._upBtns || [], false);   // ⚠️ 停止这条分支也必须解锁
				self.refreshStatus(statusEls);
			}).catch(function (e) {
				// ⚠️ 把真实原因带出来：以前只写「看套件日志」，失败时根本不知道是超时、
				//    被锁、还是 rpcd 拒了 —— 排查全靠猜。
				setPill('core', 'error', _('Error'));
				coreLog(_('✘ Execution failed') + errText(e));
				coreLog(_('  Log: tail -50 ') + C.LOG);
				setBusy(self._upBtns || [], false);
				if (self._coreRefresh) self._coreRefresh();
			});
		};
		// 禁用态必须自己画：按钮的背景是内联样式，浏览器的 button[disabled] 默认灰会被盖住
		var MH_CSS = E('style', { id: 'mh-upgrade-css' }, [
			'.mh-root{background:radial-gradient(1100px 520px at 50% -20%,var(--mh-page-glow),transparent 65%);' +
			'min-height:100%;}' +
			// 间距统一 15px：日志卡下沿到页脚分隔线也留 15px（与卡片间 / 卡片到日志 / 按钮到卡片一致）
			'.mh-page{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;margin:0 -16px;}' +
			'.mh-corebar-wrap{margin:15px 0;}' +
			'.mh-core-actions{display:flex;justify-content:center;align-items:center;gap:12px;flex-wrap:wrap;}' +
			'.mh-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:15px;}' +
			'.mh-card{--card-accent:var(--mh-card-core,#2f80ed);--card-accent2:var(--mh-card-core2,#56b8ff);display:flex;flex-direction:column;min-width:0;padding:20px;' +
			'background:var(--mh-card);' +
			'background:radial-gradient(120% 85% at 100% 0%,color-mix(in srgb,var(--card-accent) 13%,transparent),transparent 62%),var(--mh-card);' +
			'border:1px solid var(--mh-border);' +
			'border:1px solid color-mix(in srgb,var(--card-accent) 20%,var(--mh-border));border-radius:18px;' +
			'box-shadow:0 10px 30px rgba(0,0,0,.06);transition:transform .18s,border-color .18s,box-shadow .18s;}' +
			'.mh-card-core{--card-accent:var(--mh-card-core,#2f80ed);--card-accent2:var(--mh-card-core2,#56b8ff);}' +
			'.mh-card-ui{--card-accent:var(--mh-card-ui,#8b5cf6);--card-accent2:var(--mh-card-ui2,#c084fc);}' +
			'.mh-card-runtime{--card-accent:var(--mh-card-console,#d97706);--card-accent2:var(--mh-card-console2,#f4b942);}' +
			'.mh-card:hover{transform:translateY(-2px);border-color:var(--card-accent);' +
			'box-shadow:0 16px 38px color-mix(in srgb,var(--card-accent) 16%,transparent);}' +
			'.mh-card-top{position:relative;display:block;min-height:48px;text-align:center;}' +
			'.mh-card-icon{position:absolute;left:0;top:0;width:48px;height:48px;display:flex;align-items:center;justify-content:center;' +
			'border-radius:14px;background:linear-gradient(135deg,var(--card-accent),var(--card-accent2));' +
			'box-shadow:0 8px 18px color-mix(in srgb,var(--card-accent) 25%,transparent);font-size:23px;}' +
			'.mh-card-title{margin:0;font-size:17px;line-height:1.35;font-weight:700;color:var(--mh-text);' +
			'background:transparent!important;box-shadow:none!important;padding:0!important;}' +
			'.mh-card-desc{margin:3px 0 0;font-size:12.5px;line-height:1.55;color:var(--mh-muted);}' +
			'.mh-card-state{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;margin:16px 0 14px;padding-top:13px;' +
			'border-top:1px solid color-mix(in srgb,var(--card-accent) 15%,var(--mh-border));}' +
			'.mh-card-version{position:relative;font-size:12px;line-height:1.5;color:var(--mh-muted);min-width:0;}' +
			'.mh-update{position:absolute;left:100%;top:50%;transform:translateY(-50%);margin-left:8px;padding:1px 7px;border-radius:999px;' +
			'background:var(--mh-warn-bg);color:var(--mh-warn);font-size:10.5px;font-weight:700;' +
			'line-height:1.5;white-space:nowrap;}' +
			'.mh-inner{width:100%;max-width:1120px;margin:0 auto;padding:0 16px;' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif;' +
			'display:flex;flex-direction:column;flex:1 1 auto;min-height:0;}' +
			'.mh-pill{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;' +
			'font-size:12.5px;font-weight:600;white-space:nowrap;line-height:1.2;}' +
			'.mh-dot{width:8px;height:8px;border-radius:50%;display:inline-block;}' +
			'.mh-btn.mh-card-btn{margin-top:auto;width:100%;background:linear-gradient(135deg,var(--mh-btn-core-1,#1b66bd),var(--mh-btn-core-2,#155fa8));}' +
			'.mh-card-ui .mh-btn.mh-card-btn{background:linear-gradient(135deg,var(--mh-btn-ui-1,#6b3fc0),var(--mh-btn-ui-2,#5a32a8));}' +
			'.mh-card-runtime .mh-btn.mh-card-btn{background:linear-gradient(135deg,var(--mh-btn-console-1,#9a5f00),var(--mh-btn-console-2,#7d4a00));}' +
			'.mh-optin-note{margin:0 0 15px;padding:11px 14px;border:1px solid var(--mh-border);border-radius:12px;' +
			'background:var(--mh-card);color:var(--mh-text);font-size:12.5px;line-height:1.65;}' +
			'.mh-optin-note strong{font-weight:700;}' +
			'.mh-btn-icon{font-size:16px;line-height:1;margin-right:7px;}' +
			'.mh-btn{display:inline-flex;align-items:center;justify-content:center;height:36px;min-width:92px;' +
			'background:var(--mh-btn-primary,#1b66bd);color:var(--mh-btn-fg,#ffffff);border:0;padding:0 14px;border-radius:10px;font-size:13px;' +
			'font-weight:600;font-family:inherit;line-height:1;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.10);' +
			'transition:transform .16s,box-shadow .16s,opacity .16s;}' +
			'.mh-core-btn{min-width:104px;gap:10px;height:30px;border-radius:999px;}' +
			'.mh-core-btn[data-state="running"]{background:linear-gradient(180deg,var(--mh-btn-run,#15803d) 0%,color-mix(in srgb,var(--mh-btn-run,#15803d) 86%,black) 100%);box-shadow:0 3px 8px color-mix(in srgb,var(--mh-btn-run,#15803d) 28%,transparent),inset 0 1px 0 rgba(255,255,255,.18);}' +
			'.mh-core-btn[data-state="stopped"]{background:linear-gradient(180deg,color-mix(in srgb,var(--mh-idle) 75%,black) 0%,color-mix(in srgb,var(--mh-idle) 55%,black) 100%);box-shadow:0 3px 8px rgba(0,0,0,.16),inset 0 1px 0 rgba(255,255,255,.14);}' +
			'.mh-core-dot{width:15px;height:15px;border-radius:50%;display:inline-block;flex:none;' +
			'background:var(--mh-idle);box-shadow:0 0 0 2px rgba(255,255,255,.24);transition:background .16s;}' +
			'.mh-core-dot.is-running{background:var(--mh-btn-stop,#c03f3d);}' +
			'.mh-core-dot.is-stopped{background:var(--mh-btn-start,#1b66bd);}' +
			'.mh-btn-start{background:var(--mh-btn-start,#1b66bd);}' +
			'.mh-btn-stop{background:var(--mh-btn-stop,#c03f3d);}' +
			'.mh-btn:hover:not([disabled]){transform:translateY(-1px);box-shadow:0 8px 20px rgba(0,0,0,.16)!important;}' +
			'.mh-core-btn[data-state="running"]:hover:not([disabled]){box-shadow:0 5px 13px color-mix(in srgb,var(--mh-btn-run,#15803d) 30%,transparent)!important;}' +
			'.mh-core-btn[data-state="stopped"]:hover:not([disabled]){box-shadow:0 5px 13px rgba(0,0,0,.18)!important;}' +
			'.mh-btn[disabled]{background:var(--mh-idle)!important;opacity:.55;cursor:default;box-shadow:none!important;' +
			'transform:none!important;}' +

			'.mh-log{display:flex;flex-direction:column;min-height:0;flex:1 1 auto;overflow:hidden;' +
			'background:var(--mh-card);' +
			'background:linear-gradient(180deg,color-mix(in srgb,var(--mh-card-core,#2f80ed) 5%,var(--mh-card)),var(--mh-card));' +
			'border:1px solid var(--mh-border);border-radius:18px;' +
			'box-shadow:0 10px 30px rgba(0,0,0,.05);margin:15px 0;}' +
			'.mh-loghead{position:relative;display:flex;align-items:center;padding:13px 18px;}' +
			'.mh-log-title{font-size:12.5px;font-weight:700;color:var(--mh-text);}' +
			'.mh-loghead .mh-hint{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);' +
			'font-size:11px;font-weight:400;color:var(--mh-muted);text-align:center;white-space:nowrap;}' +
			'.mh-log-out{margin:0;padding:18px 20px;background:var(--mh-pre-bg);color:var(--mh-muted);' +
			'border:0;border-top:1px solid var(--mh-border);border-radius:0;' +
			'font-family:ui-monospace,Consolas,Menlo,monospace;font-size:14px;line-height:1.65;' +
			'white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;' +
			'flex:1 1 auto;min-height:132px;overflow:auto;}' +
			'.mh-log-out::-webkit-scrollbar{width:10px;height:10px;}' +
			'.mh-log-out::-webkit-scrollbar-thumb{background:var(--mh-border);border-radius:999px;}' +
			'#up-out.is-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;' +
			'text-align:center;white-space:normal;color:var(--mh-muted)!important;' +
			'background:var(--mh-card)!important;' +
			'background:linear-gradient(180deg,color-mix(in srgb,var(--mh-card-core,#2f80ed) 4%,transparent),transparent 80%)!important;}' +
			'#up-out.is-empty::before{content:"";width:120px;height:88px;margin-bottom:10px;' +
			'background:var(--mh-empty-art,none) center/contain no-repeat;}' +
			'@media (max-width:900px){.mh-grid{grid-template-columns:1fr;}}' +
			'@media (max-width:520px){.mh-corebar-wrap{margin:14px 0 16px;}' +
			'.mh-loghead{display:block;}.mh-log-title{display:block;text-align:left;}' +
			'.mh-loghead .mh-hint{position:static;transform:none;display:block;margin-top:4px;text-align:center;white-space:normal;}' +
			'.mh-loghead>span:empty{display:none;}}']);
		var coreBtn = function (word, cls) {
			// 复用卡片那套 BTN 的字体与配色；启停按已确认样式做成 30px 高胶囊与状态渐变
			// 按钮内只放「启动/停止 + 状态圆点 + 服务」；底色表示运行态（绿=运行中、灰=已停止），
			// 圆点表示动作色（红=停止、蓝=启动）。
			coreWord = E('span', {}, [ word ]);
			coreDot = E('span', { class: 'mh-core-dot is-stopped', 'aria-hidden': 'true' });
			return E('button', {
				type: 'button',
				class: 'mh-btn mh-core-btn ' + cls,
				'data-state': 'stopped',
				click: function () { coreAct(coreState === 'running' ? 'core-stop' : 'core-start'); }
			}, [coreWord, coreDot, E('span', {}, _('Service'))]);
		};
		var btnCore = coreBtn(_('Start'), 'mh-btn-start');
		// ⚠️ start() 是 view 的方法、不在 render 的闭包里 —— 按钮必须挂到 self 上，
		//    否则在 start 里直接写 btnCore 会抛 ReferenceError（点了没反应，按钮还灰着）。
		//    单按钮按真实运行态切换文案/颜色与命令；状态同步都走 coreSet。
		self._btnCore = btnCore;

		var corebar = E('div', { class: 'mh-core-actions' }, [btnCore]);
		corebarHost.appendChild(corebar);
		coreRefresh();

		var root = E('div', { class: 'mh-root' }, [MH_CSS, inner]);



		C.layout(root);
		return root;
	},

	// `mtun-xd status` 输出内核 / 面板 / MTUN-XD 三行；其余行（监听…）一律忽略。
	refreshStatus: function (els) {
		var self = this;
		var setP = function (kind, state, label) {
			if (self._setPill) self._setPill(kind, state, label);
		};
		return fs.exec(C.EXEC + '/status', []).then(function (res) {
			var txt = ((res && res.stdout) || '').replace(/\s+$/, '');
			var map = { '内核': 'core', '面板': 'ui', '运行组件': 'runtime' };
			txt.split('\n').forEach(function (line) {
				var m = /^(内核|面板|运行组件)：\s*(.*)$/.exec(line);
				if (!m) return;
				var el = els[map[m[1]]];
				if (!el) return;
				// 版本行只写版本；状态由胶囊表达。三种情况先分开，再决定文案与颜色：
				//   未安装 → 灰「未安装」；已安装但版本无法读取 → 橙「版本无法读取」；正常 → 版本 + 运行态/安装态
				var st = parseSt(m[2]);
				if (st.miss) {
					el.textContent = _('Current: not installed');
					setP(map[m[1]], 'stopped', _('Not installed'));
				} else if (st.nover) {
					el.textContent = _('Current: installed (version unavailable)');
					setP(map[m[1]], 'unknown', _('Version unavailable'));
				} else {
					el.textContent = String.format(_('Current: %s'), st.ver);
					if (m[1] === '内核') {
						// alive=false / null 都按已停止处理（null = 输出里没有运行态标记）
						var live = st.alive === true;
						setP('core', live ? 'running' : 'stopped', live ? _('Running') : _('Stopped'));
					} else {
						setP(map[m[1]], 'running', _('Installed'));
					}
				}
			});
		}).catch(function () {
			Object.keys(els).forEach(function (k) {
				els[k].textContent = String.format(_('Failed to read (see log: tail -50 %s)'), C.LOG);
				setP(k, 'error', _('Error'));
			});
		}).then(function () {
			self.checkUpdates(els);
		});
	},

	// 维护中心的统一更新提示：当前版本来自 status，最新版本直接查询 GitHub API。
	// 只显示「有更新」，不改任何升级动作；核心 / 面板分别比对（套件包由包管理器更新）。
	checkUpdates: function (els) {
		if (this._updChecking) return;
		this._updChecking = true;
		var self = this;
		var urls = {
			core: 'https://api.github.com/repos/MetaCubeX/mihomo/releases/latest',
			ui: 'https://api.github.com/repos/MetaCubeX/metacubexd/releases/latest'
		};
		var curOf = function (el) {
			var m = /Current:\s*([^\s(]+)/.exec((el && el.textContent) || '');
			return m ? m[1] : '';
		};
		var verParts = function (v) {
			var s = String(v || '').trim().replace(/^v/i, '').replace(/-r\d+$/, '').split('+')[0];
			if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(s)) return null;
			var hyphen = s.indexOf('-');
			var core = (hyphen >= 0 ? s.slice(0, hyphen) : s).split('.').map(function (x) { return parseInt(x, 10); });
			var pre = hyphen >= 0 ? s.slice(hyphen + 1).split('.') : null;
			return { core: core, pre: pre };
		};
		var normalizeVer = function (v) {
			return String(v || '').trim().replace(/^v/i, '').replace(/-r\d+$/, '').split('+')[0];
		};
		var cmpVer = function (a, b) {
			var pa = verParts(a), pb = verParts(b);
			if (!pa || !pb) return 0;
			for (var i = 0; i < 3; i++) {
				if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
			}
			if (!pa.pre && !pb.pre) return 0;
			if (!pa.pre) return 1;
			if (!pb.pre) return -1;
			for (var j = 0; j < Math.max(pa.pre.length, pb.pre.length); j++) {
				if (j >= pa.pre.length) return -1;
				if (j >= pb.pre.length) return 1;
				var x = pa.pre[j], y = pb.pre[j];
				var xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
				if (xn && yn) { if (parseInt(x, 10) !== parseInt(y, 10)) return parseInt(x, 10) - parseInt(y, 10); }
				else if (xn !== yn) return xn ? -1 : 1;
				else if (x !== y) return x < y ? -1 : 1;
			}
			return 0;
		};
		var newer = function (latest, current) {
			var l = normalizeVer(latest), c = normalizeVer(current);
			if (!l || !c) return false;
			return !!(verParts(l) && verParts(c)) && cmpVer(l, c) > 0;
		};
		var jobs = Object.keys(urls).map(function (kind) {
			return fetch(urls[kind], { cache: 'no-store' }).then(function (r) {
				return r.ok ? r.json() : null;
			}).then(function (d) {
				var latest = d && d.tag_name ? String(d.tag_name).replace(/^v/i, '') : '';
				var el = els[kind];
				if (!el || !latest) return;
				var old = el.querySelector('.mh-update');
				if (old) old.remove();
				var cur = curOf(el);
				if (cur && newer(latest, cur)) {
					var b = document.createElement('span');
					b.className = 'mh-update';
					b.textContent = _('Update available');
					b.title = String.format(_('Latest: %s'), latest);
					el.appendChild(b);
				}
			}).catch(function () { /* 查询失败不干扰状态显示 */ });
		});
		return Promise.all(jobs).then(function () { self._updChecking = false; });
	},

	start: function (card, btns, out, statusEls) {
		var self = this;
		self._pollToken = (self._pollToken || 0) + 1;
		var token = self._pollToken;
		if (!self._pollHideHooked && typeof window !== 'undefined' && window.addEventListener) {
			self._pollHideHooked = true;
			window.addEventListener('pagehide', function (ev) {
				if (ev && ev.persisted) return;
				self._pollToken = (self._pollToken || 0) + 1;
			});
		}
		setBusy(btns, true);
		// ⚠️ 升级和启停互斥：升级跑着的时候点「停止服务」会让健康检查判失败、触发回滚
		if (self._btnCore) self._btnCore.disabled = true;
		self._upBtns = btns;
		// 输出框里**只放脚本自己那几行**（→ / ✔ / ✘），页面别再往里塞「【面板更新】启动中…」
		// 这种自己的话（两套文体混在一起最难看）；"跑起来了"由下面那行状态文字表示。
		out.textContent = '';
		out._raw = '';
		self._setPill(card.kind, 'updating', _('Updating…'));

		fs.exec(C.EXEC + '/' + card.cmd, []).then(function () {
			return self.poll(btns, out, statusEls, 0, card.kind, token);
		}).catch(function (e) {
			if (token !== self._pollToken) return Promise.resolve();
			// 注意：rpcd 有可能先超时（它要等管道 EOF 才算命令结束），但后台任务其实已经在跑了
			return new Promise(function (r) { setTimeout(r, 1500); }).then(function () {
				if (token !== self._pollToken) return;
				var why = function () {
					return _('✘ Failed to start') + errText(e) + String.format(_(' (see log: tail -50 %s)'), C.LOG);
				};
				return fs.read(C.LOG).then(function (txt) {
					if (txt && txt.length) {
						out._raw = String(txt).replace(/\s+$/, '');
						renderOut(out, out._raw);
						return self.poll(btns, out, statusEls, 0, card.kind, token);
					}
					out._raw = why();
					renderOut(out, out._raw);
					self._setPill(card.kind, 'error', _('Error'));
					statusEls[card.kind].textContent = _('Failed to read (see log)');
					setBusy(btns, false);
					if (self._coreRefresh) self._coreRefresh();
				}, function () {
					out._raw = why();
					renderOut(out, out._raw);
					self._setPill(card.kind, 'error', _('Error'));
					statusEls[card.kind].textContent = _('Failed to read (see log)');
					setBusy(btns, false);
					if (self._coreRefresh) self._coreRefresh();
				});
			});
		});
	},

	poll: function (btns, out, statusEls, n, kind, token) {
		var self = this;
		if (token !== self._pollToken) return Promise.resolve();

		fs.read(C.LOG).then(function (txt) {
			if (token !== self._pollToken) return;
			txt = String(txt || '').replace(/\s+$/, '');   // 去掉 CLI 收尾的连续换行
			if (txt && txt !== out._raw) {
				out._raw = txt;
				renderOut(out, txt);
			}
		}).catch(function () { /* 还没写出来，正常 */ });

		return fs.read(C.DONE).then(function (code) {
			if (token !== self._pollToken) return;
			var ok = String(code).trim() === '0';
			// 注意：这里**不加「✔ 完成。」**—— 脚本最后一行已经是结果行（✔ 面板：1.274.0 …），
			// 再来一句就是把同一件事说两遍；跑完的信号放进状态行，失败才说话。
			setBusy(btns, false);
			if (self._coreRefresh) self._coreRefresh();   // 升级期间锁掉的启停按钮，按真实状态恢复
			return self.refreshStatus(statusEls).then(function () {
				if (token !== self._pollToken) return;
				if (!ok) self._setPill(kind, 'error', _('Update failed'));
			});
		}).catch(function () {
			if (token !== self._pollToken) return;
			if (n > 600) {
				out._raw = (out._raw || '') + '\n' + String.format(_('(Timed out, log: tail -50 %s)'), C.LOG);
				renderOut(out, out._raw);
				setBusy(btns, false);
				self._setPill(kind, 'error', _('Timeout'));
				if (self._coreRefresh) self._coreRefresh();
				return;
			}
			return new Promise(function (r) {
				setTimeout(function () {
					if (token !== self._pollToken) { r(); return; }
					r(self.poll(btns, out, statusEls, n + 1, kind, token));
				}, 1500);
			});
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

// 按钮是自己刷的样式，禁用态手工做
function setBusy(btns, busy) {
	btns.forEach(function (b) {
		b.disabled = busy;
		b.style.opacity = busy ? '.55' : '1';
		b.style.cursor = busy ? 'default' : 'pointer';
	});
}
