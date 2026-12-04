// 设置：单独一页，左边分类、右边一组一组的卡片。改了马上生效。
// 分类：外观（顶上切“界面”和“刘海”）、快捷方式、通知、安全、数据、关于。切到哪记在 ui.set（cat 哪一类，tab 外观里看哪一半）。
// 纯外观的（明暗、配色、场景、连线、场景样式）记在浏览器里（main.js 负责存）；
// 应用模式下其余的存进应用的设置：刘海 perch.notch / light / lightWhen / ears / shape / bars、额度显示 quota.show、查密钥 secrets.mode、通知 notify.*。
// 刘海那一半最上面有一块预览：一条示意的菜单栏，照现在选的外形、两侧、灯效、横条画，能换机型和场面看（和原生刘海同一套规矩，见 core/notch.js）。
// “数据”一类的内容来自 views/datapanel.js。
import { html, bool } from '../html.js';
import { icon } from '../icons.js';
import { $, patch, part, reduce } from '../dom.js';
import { PALETTES, SKINS, AG } from '../core/labels.js';
import { online, shortDev } from '../core/names.js';
import { DEFAULT_HOTKEY, normalizeHotkey, formatHotkey, keyEventToSpec } from '../core/hotkey.js';
import { LIGHTS, LIGHT_WHEN, EARS, SHAPES, DEVICES, SCENES, geometry, earPlan, centerWidth, ringPlan, barsVisible, sceneInfo, barList, barsDefault } from '../core/notch.js';
import { dataHTML, initData } from './datapanel.js';
import { earLeftHTML, earRightHTML, ringHTML, barsHTML } from './notchparts.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';

// 刘海那一类的演示按钮：看刘海的五种状态（应用里是原生刘海用内置的示例内容演示，不动真数据）
const HUD_DEMO = [['idle', '收起'], ['overview', '悬停总览'], ['confirm', '等你处理'], ['reply', '回信到了'], ['compose', '快速派活']];
// 系统通知（设置里的 notify.*，由应用发）。默认值照契约
export const NOTIFY0 = { done: true, failed: true, waiting: true, turnEnd: true, turnMinSec: 60, noteHome: true, noteLost: true };
const NOTIFY = [
  ['noteHome', '回信到了', '对方回信取回来时提醒你'],
  ['noteLost', '没发出或没回音', '不会自动重发，要不要再发由你决定'],
  ['done', '交给 Codex 的活做完了', 'Claude Code 经 pigeon run 交出去的活交回结果时'],
  ['failed', '交给 Codex 的活出错了', ''],
  ['waiting', 'Claude Code 等你时', '它要你批准工具或回答问题时'],
  ['turnEnd', 'Claude Code 说完一轮时', '只在这一轮比较长时提醒'],
];
// 应用设置里某一项的值：path 是一串键，没有就用默认值
export const srv = (st, path, def) => { let v = st.SRV; for (const k of path) v = v && typeof v === 'object' ? v[k] : undefined; return v === undefined ? def : v; };

// 分类：[id, 名字, 图标]
export const CATS = [
  ['look', '外观', 'look'],
  ['desk', '快捷方式', 'key'],
  ['alert', '通知', 'bell'],
  ['safe', '安全', 'shield'],
  ['data', '数据', 'data'],
  ['about', '关于', 'info'],
];
// 外观里的两半
const TABS = [['ui', '界面'], ['notch', '刘海']];
// 仓库和几个常用的地址（关于页）
export const REPO = 'https://github.com/polang233/pigeon';

let store, st, ui, recording = false;
const live = () => st.mode === 'live';

/* ---------- 小零件 ---------- */
// 一行：左边名字和一句说明，右边控件
const row = (label, desc, control) => html`<div class="srow"><div class="sl"><b>${label}</b>${desc ? html`<small>${desc}</small>` : ''}</div><div class="sc">${control}</div></div>`;
const sec = (title, body, hint) => html`<section class="setsec"><h2>${title}</h2>${hint ? html`<p class="hint">${hint}</p>` : ''}<div class="panel">${body}</div></section>`;
// 页面上的设置（settings.*）的分段选择
const seg = (key, opts, label) => html`<div class="seg" role="group" aria-label="${label || ''}">${opts.map(([v, l, tip]) => html`<button type="button" data-action="set" data-k="${key}" data-v="${v}" aria-pressed="${bool(st.settings[key] === v)}" ${tip ? html`data-tip="${tip}"` : ''}>${l}</button>`)}</div>`;
// 应用设置里的开关
const sw = (path, on, label, disabled) => html`<button class="sw" type="button" role="switch" aria-checked="${bool(on)}" data-action="srv-sw" data-path="${path}" aria-label="${label}" ${disabled ? 'disabled' : ''}></button>`;
const appOnly = what => html`<p class="hint only">${what}要在 Pigeon 应用里设，这里是演示</p>`;

/* ---------- 外观：界面 ---------- */
const uiHTML = () => html`
  ${sec('颜色', html`
    ${row('明暗', '', seg('theme', [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']], '明暗'))}
    ${row('配色', '', html`<div class="pals">${PALETTES.map(([v, l]) => html`<button type="button" class="pal ${st.settings.palette === v ? 'on' : ''}" data-action="set" data-k="palette" data-v="${v}" aria-pressed="${bool(st.settings.palette === v)}"><span class="sw4 sw-${v}"><i></i><i></i><i></i><i></i></span><b>${l}</b></button>`)}</div>`)}`)}
  ${sec('指挥台', html`
    ${row('场景', '浅色时是白天：太阳、云和路过的鸽群；深色时是夜晚：星星、月亮和偶尔的流星', seg('scene', [['on', '白天黑夜'], ['off', '关']], '场景'))}
    ${row('连线', '', seg('lines', [['pixel', '像素折线'], ['arc', '弧线']], '连线'))}
    ${row('订阅额度', '头像右下角的小圆盘。默认悬停在 agent 上时在提示里看', seg('quota', [['hover', '悬停时看'], ['always', '一直显示']], '订阅额度'))}
    ${row('场景样式', '实验。第一版只做了简洁', seg('skin', SKINS, '场景样式'))}`)}`;

/* ---------- 刘海 ---------- */
// 预览：一条示意的菜单栏。机型的开孔照 DEVICES 画（示意尺寸），上面盖着照设置画出来的黑色形状
function previewHTML() {
  const S = st.settings, P = ui.set, dev = DEVICES[P.dev] || DEVICES.air, info = sceneInfo(P.scene);
  const G = geometry(dev, S.shape), on = S.notch !== 'off';
  const plan = earPlan(info, S.ears, G.row, false, S.bars), cw = centerWidth(dev, info, false);
  const ring = on && (S.light === 'aurora' || S.light === 'pixel') ? ringPlan(info, S.lightWhen, reduce, S.bars) : null;
  const bars = on && S.light === 'bars' && barsVisible(info, S.lightWhen, S.bars);
  const vars = `--mbh:${dev.h}px;--nw:${cw}px;--cut:${dev.w}px;--row:${G.row}px;--gap:${G.gap}px;--el:${plan.left}px;--er:${plan.right}px;--r:${G.radius}px;--flare:${G.flare}px`;
  // 这块屏幕自己的开孔：刘海贴着上沿，小圆孔悬在菜单栏中间
  const phys = !dev.cut ? '' : dev.w < 110 ? html`<i class="np-phys hole"></i>` : html`<i class="np-phys"></i>`;
  const what = !on ? '刘海关着：屏幕顶上不画面板，等你的事在菜单栏的鸽子图标里'
    : G.island && dev.cut && dev.w >= 110 ? '这种屏幕有贴着上沿的刘海，灵动岛外形盖不住它，会露出来'
    : `${dev.name} · ${G.island ? '灵动岛外形' : dev.cut ? '贴着刘海' : '屏幕上沿正中一小段'}`;
  return html`<div class="nprev-wrap" data-part="nprev">
    <div class="nprev" data-form="${G.island ? 'island' : 'notch'}" data-on="${bool(on)}" style="${vars}">
      <div class="np-bar"><span class="np-menu"><b>Pigeon</b><span>文件</span><span>显示</span><span>窗口</span></span>
        ${phys}
        ${on ? html`<div class="np-notch">${ringHTML(ring, S.light)}<i class="np-bg"></i>
          <div class="np-row"><span class="ear ear-l">${earLeftHTML(plan, S.bars)}</span><span class="np-cut"></span><span class="ear ear-r">${earRightHTML(plan)}</span></div>
          ${bars ? html`<span class="nbars">${barsHTML(info, false, S.bars)}</span>` : ''}</div>` : ''}
        <span class="np-clock">${on ? '' : icon('bird')}周四 10:42</span></div>
      <div class="np-desk"></div>
    </div>
    <p class="np-what">${what}</p>
    <div class="np-ctl">
      <label><span>机型</span><span class="seg" role="group" aria-label="预览的机型">${Object.entries(DEVICES).map(([k, d]) => html`<button type="button" data-action="set-prev" data-k="dev" data-v="${k}" aria-pressed="${bool(P.dev === k)}" data-tip="${d.note}">${d.name}</button>`)}</span></label>
      <label><span>场面</span><span class="seg" role="group" aria-label="预览的场面">${SCENES.map(([k, l]) => html`<button type="button" data-action="set-prev" data-k="scene" data-v="${k}" aria-pressed="${bool(P.scene === k)}">${l}</button>`)}</span></label>
    </div>
  </div>`;
}
// 演示模式才有的：来一件要问你的事、那台断开
const demoMoreHTML = () => {
  const remote = Object.keys(st.DEV).find(d => d !== st.home);
  return row('来一件要问你的事', '演示：看转派、拆活进队列，或者那台电脑断开时的样子', html`<span class="demo"><button class="ghost" type="button" data-action="demo-in" data-kind="relay">一件转派</button><button class="ghost" type="button" data-action="demo-in" data-kind="split">一件拆活</button>
    ${remote ? html`<button class="ghost" type="button" role="switch" aria-checked="${bool(!online(st, remote))}" data-action="demo-offline" data-dev="${remote}">${shortDev(st, remote)} 断开</button>` : ''}</span>`);
};
// 横条：每个 agent 一行，开关、颜色、上下挪。颜色先列几种，选“自选”用系统的取色器
const PRESETS = ['#e07d58', '#f5c451', '#3ec79a', '#5ad1e6', '#6f8bff', '#c08cff', '#ff7eb6', '#d9d5cc'];
const barsSecHTML = () => {
  const list = barList(st.settings.bars), here = st.CONN[st.home] || [];
  const rowOf = (x, i) => {
    const name = AG[x.a].name, conn = here.find(c => c.a === x.a);
    const custom = x.c && !PRESETS.includes(x.c);
    return html`<li class="brow ${x.on ? '' : 'off'}" data-a="${x.a}">
      <span class="bname"><i class="bdot" style="--c:${x.c || AG[x.a].c}"></i><b>${name}</b>${conn ? '' : html`<small>本机没接上</small>`}</span>
      <span class="bswatches" role="group" aria-label="${name} 的颜色">
        <button type="button" class="bsw dflt" style="--c:${AG[x.a].c}" data-action="bar-color" data-a="${x.a}" data-c="" aria-pressed="${bool(!x.c)}" aria-label="默认色" data-tip="默认色"></button>
        ${PRESETS.map(c => html`<button type="button" class="bsw" style="--c:${c}" data-action="bar-color" data-a="${x.a}" data-c="${c}" aria-pressed="${bool(x.c === c)}" aria-label="${c}"></button>`)}
        <label class="bsw pick ${custom ? 'on' : ''}" style="${custom ? `--c:${x.c}` : ''}" data-tip="自选颜色"><input type="color" value="${x.c || '#ffffff'}" data-action="bar-pick" data-a="${x.a}" aria-label="${name} 自选颜色"></label>
      </span>
      <span class="bmove">
        <button type="button" class="ghost icon" data-action="bar-move" data-a="${x.a}" data-d="-1" aria-label="${name} 往前挪" data-tip="往前挪" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
        <button type="button" class="ghost icon" data-action="bar-move" data-a="${x.a}" data-d="1" aria-label="${name} 往后挪" data-tip="往后挪" ${i === list.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
      </span>
      <button class="sw" type="button" role="switch" aria-checked="${bool(x.on)}" data-action="bar-on" data-a="${x.a}" aria-label="在灯效里显示 ${name}"></button>
    </li>`;
  };
  return html`<section class="setsec" data-part="barsec"><h2>横条</h2>
    <p class="hint">灯效里显示哪些 agent、按什么顺序（分段横条从左到右，流光照这个顺序取色）；颜色是刘海里这个 agent 用的色，横条、流光、两侧的圆点都跟着换。关掉的 agent 有事等你、出错时，红色和右边的数字照样会出来</p>
    <div class="panel"><ol class="barlist">${list.map(rowOf)}</ol>
      <div class="srow bfoot"><div class="sl"><small>${barsDefault(st.settings.bars) ? '现在是默认：全部显示、默认顺序和颜色' : '改过了'}</small></div><div class="sc"><button type="button" class="ghost sm" data-action="bar-reset" ${barsDefault(st.settings.bars) ? 'disabled' : ''}>恢复默认</button></div></div>
    </div></section>`;
};
const notchHTML = () => {
  const S = st.settings, off = S.notch === 'off', ringish = S.light === 'aurora' || S.light === 'pixel';
  const lightTip = LIGHTS.find(([k]) => k === S.light)?.[2] || '';
  return html`
  <section class="setsec"><h2>预览</h2><p class="hint">照下面选的画出来的样子。机型的尺寸是示意，应用里按系统报的实际尺寸画</p><div class="panel">${previewHTML()}</div></section>
  ${sec('位置和外形', html`
    ${row('放在哪', '关掉后屏幕顶上不再有面板，等你的事改在菜单栏的鸽子图标里，点一下展开同样的面板', seg('notch', [['on', '屏幕顶上'], ['off', '菜单栏图标']], '放在哪'))}
    ${row('外形', '自动：有刘海就贴着刘海，屏幕里是小圆孔（新款 MacBook Pro）就用灵动岛；灵动岛是悬在菜单栏里的胶囊，四角都圆', seg('shape', SHAPES, '外形'))}`)}
  ${sec('收起时', html`
    ${row('两侧', '左边是在干活的 agent，右边是等你、回信、在路上的数量。两侧会盖住一点菜单栏，嫌占地方可以只在有事等你时才长出来', seg('ears', EARS, '两侧'))}
    ${row('灯效', lightTip, seg('light', LIGHTS, '灯效'))}
    ${S.light === 'off' ? '' : row('什么时候亮', ringish ? '一直亮：都闲着时留一圈暗的、不动；有 agent 在干活就流动，有事等你时流得更快、带红色' : '一直亮：空闲的那几段是暗的；有动静才亮：都闲着时整条不画', seg('lightWhen', LIGHT_WHEN, '什么时候亮'))}`, off ? '刘海关着时这几项不起作用' : '')}
  ${barsSecHTML()}
  ${sec('试一试', html`
    ${row('看刘海的几种样子', live() ? '刘海用内置的示例内容演示，不动真数据' : '在屏幕顶上的演示刘海上看', html`<span class="demo" role="group" aria-label="演示刘海的五种状态">${HUD_DEMO.map(([k, l]) => html`<button class="ghost" type="button" data-action="hud-demo" data-state="${k}">${l}</button>`)}</span>`)}
    ${live() ? '' : demoMoreHTML()}`)}`;
};

/* ---------- 外观：顶上切界面和刘海 ---------- */
const tabOf = () => (ui.set.tab === 'notch' ? 'notch' : 'ui');
const lookHTML = () => {
  const t = tabOf();
  return html`<div class="settabs seg" role="tablist" aria-label="外观里看哪一半">${TABS.map(([k, l]) => html`<button type="button" role="tab" id="settab-${k}" aria-controls="settab-body" aria-selected="${bool(t === k)}" aria-pressed="${bool(t === k)}" tabindex="${t === k ? '0' : '-1'}" data-action="set-tab" data-tab="${k}">${l}</button>`)}</div>
    <div class="settab-body" id="settab-body" role="tabpanel" aria-labelledby="settab-${t}">${t === 'notch' ? notchHTML() : uiHTML()}</div>`;
};

/* ---------- 快捷方式 ---------- */
const deskHTML = () => {
  if (!live()) return html`${sec('快捷方式', html`${row('全局快捷派活', '在任何应用里按 ⌥ 空格，弹出或收起刘海上的快速派活', html`<span class="hk-btn" aria-hidden="true">${formatHotkey(DEFAULT_HOTKEY)}</span>`)}`)}${appOnly('快捷键和登录自启')}`;
  const auto = st.AUTOSTART;
  const autoTip = !auto?.supported ? '安装为 Pigeon.app 后可开启登录自启'
    : auto?.requiresApproval ? '请在“系统设置 → 通用 → 登录项与扩展”里允许 Pigeon' : '登录 Mac 后自动在后台运行 Pigeon';
  const hkOn = srv(st, ['perch', 'hotkey'], true) !== false;
  const hkSpec = normalizeHotkey(srv(st, ['perch', 'hotkeySpec'], DEFAULT_HOTKEY)) || DEFAULT_HOTKEY;
  return html`
  ${sec('全局快捷键', html`
    ${row('全局快捷派活', '在任何应用里按快捷键，直接弹出或收起刘海上的快速派活', sw('perch.hotkey', hkOn, '全局快捷派活'))}
    ${row('呼出快捷键', '点一下右边的按钮，再直接按组合键（比如 ⌥ 空格 或 ⌘ ⇧ P）。按 Esc 取消', html`<span class="hk-wrap"><button type="button" class="hk-btn ${recording ? 'rec' : ''}" data-action="hk-rec" aria-pressed="${bool(recording)}">${recording ? '请按组合键…' : formatHotkey(hkSpec)}</button>${hkSpec !== DEFAULT_HOTKEY ? html`<button type="button" class="ghost sm" data-action="hk-reset" title="恢复默认 ⌥ 空格">恢复默认</button>` : ''}</span>`)}`)}
  ${auto ? sec('开机', row(auto.requiresApproval ? '登录时自动启动（需系统允许）' : '登录时自动启动', autoTip, html`<button class="sw" type="button" role="switch" aria-checked="${bool(!!auto.enabled)}" data-action="autostart-sw" aria-label="登录时自动启动" ${auto.supported ? '' : 'disabled'}></button>`)) : ''}`;
};

/* ---------- 通知 ---------- */
const alertHTML = () => {
  if (!live()) return html`${sec('系统通知', html`${NOTIFY.map(([k, l, tip]) => row(l, tip, html`<button class="sw" type="button" role="switch" aria-checked="${bool(NOTIFY0[k])}" aria-label="${l}" disabled></button>`))}`)}${appOnly('系统通知')}`;
  return sec('系统通知', html`
    ${NOTIFY.map(([k, l, tip]) => row(l, tip, sw(`notify.${k}`, srv(st, ['notify', k], NOTIFY0[k]) !== false, l)))}
    ${row('较长一轮是多久', '“说完一轮”的通知只在超过这么久时才发，10–3600 秒', html`<span><input class="numin" type="number" min="10" max="3600" step="1" data-action="srv-num" data-path="notify.turnMinSec" data-min="10" data-max="3600" value="${srv(st, ['notify', 'turnMinSec'], NOTIFY0.turnMinSec)}" aria-label="较长一轮是多少秒"> 秒</span>`)}`, '由 Pigeon 应用发的系统通知');
};

/* ---------- 安全 ---------- */
const SECRET_TIP = { warn: '提醒：把像密钥的字符串标红，放行时可以选原样发还是打码后发', mask: '自动打码：对方收到的是占位符，不是原文', off: '关：不检查' };
const safeHTML = () => html`
  ${sec('跨设备发送', html`
    ${row('发送前查密钥', `消息发到别的电脑之前，检查里面有没有像密钥、token 的字符串。${SECRET_TIP[st.settings.secrets] || ''}`, seg('secrets', [['warn', '提醒'], ['mask', '自动打码'], ['off', '关']], '发送前查密钥'))}`)}
  <p class="hint">跨设备要不要先问你、等多久没人点就不发、转派和拆活问不问，在 <button class="linkbtn" type="button" data-action="nav" data-v="conn" data-side="1">接入 → 协作的规矩</button> 里</p>`;

/* ---------- 关于 ---------- */
// 版本号比大小：1.10.0 比 1.9.0 新
const cmpVer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); } return 0; };
const credit = html`<p class="credit">Claude Code 的动画来自 <a href="https://github.com/marciogranzotto/clawd-tank" target="_blank" rel="noopener">clawd-tank</a>，MIT 许可；DeepSeek 的鲸鱼是照它的动作换了身子；Codex 的宠物是 Codex 应用自带的，没有授权，只在本机放了那个文件时才用</p>`;
// 外链：应用里由 Pigeon 交给系统浏览器打开（mac/Sources/Pigeon/App.swift 的导航代理），演示里就是普通链接
const ext = (href, text) => html`<a class="extl" href="${href}" target="_blank" rel="noopener">${text}${icon('ext')}</a>`;
// 版本那几行。V 是 GET /api/version 的结果；演示模式、还没读到时 V 是 null
function verHTML(V) {
  if (!live()) return row('应用', '演示模式，没有装应用', html`<span class="num mut">演示</span>`);
  if (!V) return row('应用', '', html`<span class="mut">${st.VERSION_ERR || '在读版本…'}</span>`);
  const inst = st.SETUP?.claudePlugin?.installed;
  const claudeTxt = V.claudePlugin ? 'v' + V.claudePlugin : inst ? '装了，读不到版本' : '没装';
  const d = V.plugin && V.claudePlugin ? cmpVer(V.claudePlugin, V.plugin) : 0;
  return html`${row('应用', V.app ? '' : '没打包，是从源码跑的', html`<span class="num">${V.app ? 'v' + V.app : '源码'}${V.build ? html` <small class="mut">（构建 ${V.build}）</small>` : ''}</span>`)}
    ${row('应用里带的插件', '装应用时一起带的 Claude Code 插件，接入页的“一键接入”装的就是它', html`<span class="num mut">${V.plugin ? 'v' + V.plugin : '没找到'}</span>`)}
    ${row('Claude Code 里装的插件', 'Claude Code 现在装着、在用的 Pigeon 插件', html`<span class="num ${d ? 'warn-t' : 'mut'}">${claudeTxt}</span>`)}
    ${d < 0 ? html`<p class="vnote warn-t">Claude Code 里的插件比应用里带的旧：在 Claude Code 里用 <code>/plugin</code> 把 Pigeon 插件更新一下，再重开对话</p>` : ''}
    ${d > 0 ? html`<p class="vnote warn-t">Claude Code 里的插件比应用里带的新：应用该更新了，到仓库的发布页下载新版的 Pigeon.app</p>` : ''}`;
}
// 报问题时贴上的一段：版本和系统
const verText = V => [
  `Pigeon ${V?.app ? 'v' + V.app : live() ? '源码' : '演示'}${V?.build ? ` (构建 ${V.build})` : ''}`,
  V ? `应用里带的插件 ${V.plugin || '没找到'}，Claude Code 里装的 ${V.claudePlugin || '没有'}` : '',
  navigator.userAgent.match(/Mac OS X [\d_]+/)?.[0].replace(/_/g, '.') || '',
].filter(Boolean).join('\n');
const aboutHTML = () => {
  const V = live() ? st.VERSION || st.SETUP?.version || null : null;
  return html`
  <div class="abhead"><img src="assets/mark.png" alt="" width="56" height="56"><div><h2>Pigeon <span>信鸽</span></h2>
    <p>让 Claude Code、Codex 这些 agent 互相派活、发消息，跨工具也跨电脑；派出去的每件活你都看得到、拦得住。</p></div></div>
  ${sec('版本', html`${verHTML(V)}
    ${row('报问题时附上', '版本和系统，复制下来贴进问题里', html`<button type="button" class="ghost sm" data-action="copy-ver">复制版本信息</button>`)}`)}
  ${sec('项目', html`
    ${row('源代码', '公开在 GitHub 上', ext(REPO, 'polang233/pigeon'))}
    ${row('反馈问题', '遇到毛病或者想要什么，在仓库里开一个 issue', ext(REPO + '/issues/new', '开一个 issue'))}
    ${row('更新记录', '每个版本对你来说有什么不同；新版的安装包在发布页', html`<span class="links">${ext(REPO + '/blob/main/CHANGELOG.md', '更新记录')}${ext(REPO + '/releases', '发布页')}</span>`)}
    ${row('许可', '开源，随便用、改、再发，保留版权声明就行', ext(REPO + '/blob/main/LICENSE', 'MIT'))}`)}
  ${sec('你的数据', row('数据放在哪', '派活记录、消息正文和设置都存在这台 Mac 上，具体在哪个文件夹、怎么清，在“数据”里', html`<button type="button" class="ghost sm" data-action="set-cat" data-cat="data">去看“数据”</button>`))}
  ${sec('致谢', html`<div class="credit-p">${credit}</div>`)}`;
};

const PAGE = { look: lookHTML, desk: deskHTML, alert: alertHTML, safe: safeHTML, data: () => dataHTML(), about: aboutHTML };
const catOf = () => (PAGE[ui.set.cat] ? ui.set.cat : 'look');
// 刘海那一半在不在眼前（预览、横条只在这时重画）
const notchShown = () => catOf() === 'look' && tabOf() === 'notch';

/* ---------- 横条的改法 ---------- */
const withColor = (x, c) => { const { c: _, ...rest } = x; return /^#[0-9a-f]{6}$/i.test(c || '') ? { ...rest, c: c.toLowerCase() } : rest; };
const setBars = fn => after(store.setSetting('bars', barList(fn(barList(st.settings.bars)))));

/* ---------- 挂载 ---------- */
export function mountSettings(main) {
  const draw = () => {
    const cat = catOf();
    patch(main, html`<div class="head"><h1>设置</h1></div>
      <div class="body setpage">
        <div class="setcats" role="tablist" aria-label="设置的分类" aria-orientation="vertical">${CATS.map(([k, l, ic]) => html`<button type="button" role="tab" id="setcat-${k}" aria-controls="setmain" aria-selected="${bool(cat === k)}" tabindex="${cat === k ? '0' : '-1'}" data-action="set-cat" data-cat="${k}">${icon(ic)}<span>${l}</span></button>`)}</div>
        <div class="setmain" id="setmain" role="tabpanel" aria-labelledby="setcat-${cat}">${PAGE[cat]()}</div>
      </div>`);
  };
  draw();
  // 打开时读一次版本：在 Claude Code 里更新完插件回来就能看到
  if (live() && store.loadVersion) store.loadVersion();
  const offs = [
    store.on(['settings', 'DEV', 'SRV', 'AUTOSTART', 'SETUP', 'VERSION', 'ui.set.cat', 'ui.set.tab'], draw),
    // 换预览的机型、场面只重画预览那一块
    store.on(['ui.set.dev', 'ui.set.scene'], () => { if (notchShown()) part(main, 'nprev', previewHTML()); }),
  ];
  return () => { offs.forEach(f => f()); recording = false; };
}

export function initSettings(s) {
  store = s; st = s.state; ui = st.ui;
  initData(s);
  const btn = $('#settings');
  const mark = () => { if (ui.view === 'settings') btn?.setAttribute('aria-current', 'page'); else btn?.removeAttribute('aria-current'); };
  store.on(['ui.view'], mark); mark();
  const redraw = () => store.emit('settings');

  registerAll({
    settings: () => { store.hud('idle'); store.setView('settings'); },
    // 以前的“刘海”一类并进了外观：还有人点 data-cat="notch" 时翻到外观的刘海那一半
    'set-cat': ({ d }) => {
      recording = false;
      if (d.cat === 'notch') { store.set('ui.set.tab', 'notch'); store.set('ui.set.cat', 'look'); } else store.set('ui.set.cat', d.cat);
      $('#main').scrollTop = 0;
    },
    'set-tab': ({ d }) => store.set('ui.set.tab', d.tab),
    // 横条：每次都改出完整的一份交给 setSetting（应用模式下存进 perch.bars，和默认一样时删掉这一项）
    'bar-on': ({ d }) => setBars(l => l.map(x => (x.a === d.a ? { ...x, on: !x.on } : x))),
    'bar-color': ({ d }) => setBars(l => l.map(x => (x.a === d.a ? withColor(x, d.c) : x))),
    'bar-pick': [({ d, el }) => setBars(l => l.map(x => (x.a === d.a ? withColor(x, el.value) : x))), 'change'],
    'bar-move': ({ d }) => {
      const moved = setBars(l => { const i = l.findIndex(x => x.a === d.a), j = i + Number(d.d); if (i < 0 || j < 0 || j >= l.length) return l; const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n; });
      // 挪完焦点留在同一个按钮上（到头了就换到另一个方向的），连按几下能一路挪过去
      requestAnimationFrame(() => {
        const b = $(`.brow[data-a="${d.a}"] [data-action="bar-move"][data-d="${d.d}"]`);
        (b && !b.disabled ? b : $(`.brow[data-a="${d.a}"] [data-action="bar-move"]:not([disabled])`))?.focus();
      });
      return moved;
    },
    'bar-reset': () => { after(store.setSetting('bars', [])); toast('横条恢复默认了'); },
    'copy-ver': () => {
      const t = verText(live() ? st.VERSION || st.SETUP?.version : null);
      (navigator.clipboard?.writeText(t) || Promise.reject(new Error('不能复制'))).then(() => toast('版本信息复制好了'), () => toast(t));
    },
    'set-prev': ({ d }) => store.set('ui.set.' + d.k, d.v),
    set: ({ d }) => after(store.setSetting(d.k, d.v)),
    'hud-demo': ({ d }) => after(store.notchDemo(d.state), msg => { if (msg) toast(msg); }),
    'autostart-sw': ({ el }) => after(store.setAutostart(el.getAttribute('aria-checked') !== 'true'), msg => { if (msg) toast(msg); }),
    'hk-rec': () => { recording = !recording; redraw(); },
    'hk-reset': () => {
      recording = false;
      after(store.setServer(['perch', 'hotkeySpec'], DEFAULT_HOTKEY), () => toast('已恢复默认快捷键 ⌥ 空格'));
      redraw();
    },
    // 演示：那台断开 / 连上
    'demo-offline': ({ d }) => store.setOnline(d.dev, !online(st, d.dev)),
    // 应用设置里的开关、数字、下拉（通知、交给 Codex 的活、中继对话……）：data-path 是“notify.done”这样的路径
    'srv-sw': ({ d, el }) => after(store.setServer(d.path.split('.'), el.getAttribute('aria-checked') !== 'true')),
    'srv-num': [({ d, el }) => {
      // 可以空着的（比如 Codex 的超时：空着按任务类型）：清空就删掉这一项，用默认
      if (d.optional && !el.value.trim()) { after(store.setServer(d.path.split('.'), null)); return; }
      const n = Math.round(Number(el.value)), v = Number.isFinite(n) ? Math.max(+d.min, Math.min(+d.max, n)) : null;
      if (v == null) { toast('要填一个数字'); return; }
      el.value = v; after(store.setServer(d.path.split('.'), v));
    }, 'change'],
    'srv-text': [({ d, el }) => after(store.setServer(d.path.split('.'), el.value.trim() || d.def || '')), 'change'],
    'srv-pick': [({ d, value }) => after(store.setServer(d.path.split('.'), d.num ? Number(value) : value)), 'change'],
  });
  // 录快捷键：只在设置页上、点了那个按钮之后接键盘
  document.addEventListener('keydown', e => {
    if (!recording || ui.view !== 'settings') return;
    e.preventDefault();
    e.stopPropagation();
    const res = keyEventToSpec(e);
    if (res.status === 'modifier') return;
    if (res.status === 'cancel') { recording = false; redraw(); return; }
    if (res.status === 'no_mod') { toast('请至少按住 ⌥、⌘、⌃ 里的一个（只按 ⇧ 会挡住打大写字母）'); return; }
    if (res.status === 'unsupported') { toast('不支持这个按键，试试字母、数字、空格或 F1–F12'); return; }
    recording = false;
    after(store.setServer(['perch', 'hotkeySpec'], res.spec), () => toast(`快捷键已改为 ${formatHotkey(res.spec)}`));
    redraw();
  }, { capture: true });
}
