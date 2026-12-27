// 设置：单独一页，左边分类、右边一组一组的卡片。改了马上生效。
// 分类：外观（顶上切“界面”和“刘海”）、快捷方式、通知、连接、安全、数据、关于。切到哪记在 ui.set（cat 哪一类，tab 外观里看哪一半）。
// 纯外观的（明暗、配色、场景、连线、场景样式）记在浏览器里（main.js 负责存）；
// 应用模式下其余的存进应用的设置：刘海 perch.notch / light / lightWhen / ears / shape / expandedWidth / bars、额度显示 quota.show、查密钥 secrets.mode、通知 notify.*。
// 刘海那一半最上面有一块预览：一条示意的菜单栏，照现在选的外形、两侧、灯效、横条画，能换机型和场面看（和原生刘海同一套规矩，见 core/notch.js）。
// “数据”一类的内容来自 views/datapanel.js。
import { html, bool, raw, fill } from '../html.js';
import { t, tk, lazy, lang, LANGS, LANG_NAME } from '../i18n.js';
import { demoClock } from '../core/time.js';
import { icon } from '../icons.js';
import { $, patch, part, mpart, reduce } from '../dom.js';
import { PALETTES, SKINS, AG } from '../core/labels.js';
import { online, shortDev } from '../core/names.js';
import { DEFAULT_HOTKEY, normalizeHotkey, formatHotkey, keyEventToSpec } from '../core/hotkey.js';
import { LIGHTS, LIGHT_WHEN, EARS, SHAPES, DEVICES, SCENES, geometry, earPlan, centerWidth, ringPlan, barsVisible, sceneInfo, barList, barsDefault } from '../core/notch.js';
import { ISLAND_PREVIEW_STATES, previewIslandSummary, previewIslandNotice } from '../core/island.js';
import { gridFields, lineFields } from './stage-grid.js';
import { dataHTML, initData } from './datapanel.js';
import { integrationsHTML, initIntegrations } from './integrations.js';
import { checkRelease, startRelease, cancelRelease, updatePlugin, canUpdatePlugin, releaseHTML } from './release.js';
import { earLeftHTML, earRightHTML, ringHTML, barsHTML } from './notchparts.js';
import { islandMarkup } from './island.js';
import { registerAll, guard } from '../actions.js';
import { toast, after } from './toast.js';

// 刘海那一类的演示按钮：看刘海的五种状态（应用里是原生刘海用内置的示例内容演示，不动真数据）
const HUD_DEMO = lazy([['idle', tk('hud.state.idle')], ['overview', tk('hud.state.overview')], ['confirm', tk('hud.state.confirm')], ['reply', tk('hud.state.reply')], ['compose', tk('hud.state.compose')]]);
// 系统通知（设置里的 notify.*，由应用发）。默认值照契约
export const NOTIFY0 = { done: true, failed: true, waiting: true, turnEnd: true, turnMinSec: 60, noteHome: true, noteLost: true };
const NOTIFY = lazy([
  ['noteHome', tk('set.notify.noteHome'), tk('set.notify.noteHome.tip')],
  ['noteLost', tk('set.notify.noteLost'), tk('set.notify.noteLost.tip')],
  ['done', tk('set.notify.done'), tk('set.notify.done.tip')],
  ['failed', tk('set.notify.failed'), ''],
  ['waiting', tk('set.notify.waiting'), tk('set.notify.waiting.tip')],
  ['turnEnd', tk('set.notify.turnEnd'), tk('set.notify.turnEnd.tip')],
]);
// 应用设置里某一项的值：path 是一串键，没有就用默认值
export const srv = (st, path, def) => { let v = st.SRV; for (const k of path) v = v && typeof v === 'object' ? v[k] : undefined; return v === undefined ? def : v; };

// 分类：[id, 名字, 图标]
export const CATS = lazy([
  ['look', tk('set.cat.look'), 'look'],
  ['desk', tk('set.cat.desk'), 'key'],
  ['alert', tk('set.cat.alert'), 'bell'],
  ['integrations', tk('set.cat.integrations'), 'plug'],
  ['safe', tk('set.cat.safe'), 'shield'],
  ['data', tk('set.cat.data'), 'data'],
  ['about', tk('set.cat.about'), 'info'],
]);
// 外观里的两半
const TABS = lazy([['ui', tk('set.tab.ui')], ['notch', tk('set.tab.notch')]]);
// 仓库和几个常用的地址（关于页）
export const REPO = 'https://github.com/polang233/pigeon';

let store, st, ui, recording = false;
const live = () => st.mode === 'live';

/* ---------- 小零件 ---------- */
// 一行：左边名字和一句说明，右边控件
const row = (label, desc, control) => html`<div class="srow"><div class="sl"><b>${label}</b>${desc ? html`<i class="htip" data-tip="${desc}">${icon('help')}</i>` : ''}</div><div class="sc">${control}</div></div>`;
const sec = (title, body, hint) => html`<section class="setsec"><h2>${title}${hint ? html`<i class="htip" data-tip="${hint}">${icon('help')}</i>` : ''}</h2><div class="panel">${body}</div></section>`;
// 分段选择。应用独有的设置直接读写服务端路径。
const seg = (key, opts, label, current = st.settings[key], action = 'set') => html`<div class="seg" role="group" aria-label="${label || ''}">${opts.map(([v, l, tip]) => html`<button type="button" data-action="${action}" data-k="${key}" data-v="${v}" aria-pressed="${bool(current === v)}" ${tip ? html`data-tip="${tip}"` : ''}>${l}</button>`)}</div>`;
// 应用设置里的开关
const sw = (path, on, label, disabled) => html`<button class="sw" type="button" role="switch" aria-checked="${bool(on)}" data-action="srv-sw" data-path="${path}" aria-label="${label}" ${disabled ? 'disabled' : ''}></button>`;
const appOnly = key => html`<p class="hint only">${t(key)}</p>`;

/* ---------- 外观：界面 ---------- */
// 语言：选单里每种语言都用它自己的话写，跟随系统时括号里写现在跟到了哪种
const langHTML = () => {
  const cur = st.settings.lang || 'system', opts = [['system', t('set.lang.system', { name: LANG_NAME[store.sysLang?.() || lang()] })], ...LANGS.map(l => [l, LANG_NAME[l]])];
  return sec(t('set.lang'), row(t('set.lang.ui'), t('set.lang.ui.tip'), html`<select class="pick" data-action="set-lang" aria-label="${t('set.lang.ui')}">${opts.map(([v, l]) => html`<option value="${v}" lang="${v === 'system' ? lang() : v}" ${v === cur ? raw('selected') : ''}>${l}</option>`)}</select>`));
};
const uiHTML = () => html`
  ${langHTML()}
  ${sec(t('set.color'), html`
    ${row(t('set.theme'), '', seg('theme', [['system', t('set.theme.system')], ['light', t('set.theme.light')], ['dark', t('set.theme.dark')]], t('set.theme')))}
    ${row(t('set.palette'), '', html`<div class="pals">${PALETTES.map(([v, l]) => html`<button type="button" class="pal ${st.settings.palette === v ? 'on' : ''}" data-action="set" data-k="palette" data-v="${v}" aria-pressed="${bool(st.settings.palette === v)}"><span class="sw4 sw-${v}"><i></i><i></i><i></i><i></i></span><b>${l}</b></button>`)}</div>`)}`)}
  ${sec(t('nav.stage'), html`
    <div class="srow grid-row"><div class="sl"><b>${t('grid.options')}</b><i class="htip" data-tip="${t('grid.help')}">${icon('help')}</i></div>${gridFields(st.settings)}</div>
    ${row(t('set.scene'), t('set.scene.tip'), seg('scene', [['on', t('set.scene.on')], ['off', t('common.off')]], t('set.scene')))}
    ${row(t('set.lines'), '', lineFields(st.settings))}
    ${row(t('set.quota'), t('set.quota.tip'), seg('quota', [['hover', t('set.quota.hover')], ['always', t('set.quota.always')]], t('set.quota')))}
    ${row(t('set.skin'), '', seg('skin', SKINS, t('set.skin')))}`)}`;

/* ---------- 刘海 ---------- */
// 预览：一条示意的菜单栏。机型的开孔照 DEVICES 画（示意尺寸），上面盖着照设置画出来的黑色形状；
// 切到 Windows 时改为预览 Windows 顶部悬浮胶囊（收起、有事、展开三种状态），Mac 原样不变。
function previewHTML() {
  const S = st.settings, P = ui.set;
  const devButtons = html`${Object.entries(DEVICES).map(([k, d]) => html`<button type="button" data-action="set-prev" data-k="dev" data-v="${k}" aria-pressed="${bool(P.dev === k)}" data-tip="${d.note}">${d.name}</button>`)}<button type="button" data-action="set-prev" data-k="dev" data-v="win" aria-pressed="${bool(P.dev === 'win')}" data-tip="${t('notch.dev.win.note')}">${t('notch.dev.win')}</button>`;
  if (P.dev === 'win') {
    const winState = ['collapsed', 'notice', 'expanded'].includes(P.winState) ? P.winState : 'collapsed';
    const winPanel = ['overview', 'confirm', 'reply', 'compose'].includes(P.winPanel) ? P.winPanel : (P.scene === 'wait' && st.Q.length ? 'confirm' : 'overview');
    const summary = previewIslandSummary(P.scene, S.bars);
    const notice = winState === 'notice' ? previewIslandNotice(st, P.scene) : null;
    return html`<div class="nprev-wrap" data-part="nprev">
      <div class="nprev-win">${islandMarkup(store, { summary, islandState: winState, panelState: winPanel, notice, preview: true })}</div>
      <p class="np-what">${t('set.prev.winLabel')}</p>
      <div class="np-ctl">
        <label><span>${t('set.prev.dev')}</span><span class="seg" role="group" aria-label="${t('set.prev.dev.aria')}">${devButtons}</span></label>
        <label><span>${t('set.prev.winState')}</span><span class="seg" role="group" aria-label="${t('set.prev.winState.aria')}">${ISLAND_PREVIEW_STATES.map(([k, l]) => html`<button type="button" data-action="set-prev" data-k="winState" data-v="${k}" aria-pressed="${bool(winState === k)}">${l}</button>`)}</span></label>
        <label><span>${t('set.prev.scene')}</span><span class="seg" role="group" aria-label="${t('set.prev.scene.aria')}">${SCENES.map(([k, l]) => html`<button type="button" data-action="set-prev" data-k="scene" data-v="${k}" aria-pressed="${bool(P.scene === k)}">${l}</button>`)}</span></label>
      </div>
    </div>`;
  }
  const dev = DEVICES[P.dev] || DEVICES.air, info = sceneInfo(P.scene);
  const G = geometry(dev, S.shape), on = S.notch !== 'off';
  const plan = earPlan(info, S.ears, G.row, false, S.bars), cw = centerWidth(dev, info, false);
  const ring = on && (S.light === 'aurora' || S.light === 'pixel') ? ringPlan(info, S.lightWhen, reduce, S.bars) : null;
  const bars = on && S.light === 'bars' && barsVisible(info, S.lightWhen, S.bars);
  const vars = `--mbh:${dev.h}px;--nw:${cw}px;--cut:${dev.w}px;--row:${G.row}px;--gap:${G.gap}px;--el:${plan.left}px;--er:${plan.right}px;--r:${G.radius}px;--flare:${G.flare}px`;
  // 这块屏幕自己的开孔：刘海贴着上沿，小圆孔悬在菜单栏中间
  const phys = !dev.cut ? '' : dev.w < 110 ? html`<i class="np-phys hole"></i>` : html`<i class="np-phys"></i>`;
  const what = !on ? t('set.prev.off')
    : G.island && dev.cut && dev.w >= 110 ? t('set.prev.uncovered')
    : `${dev.name} · ${G.island ? t('set.prev.island') : dev.cut ? t('set.prev.notch') : t('set.prev.edge')}`;
  return html`<div class="nprev-wrap" data-part="nprev">
    <div class="nprev" data-form="${G.island ? 'island' : 'notch'}" data-on="${bool(on)}" style="${vars}">
      <div class="np-bar"><span class="np-menu"><b>Pigeon</b><span>${t('menu.file')}</span><span>${t('menu.view')}</span><span>${t('menu.window')}</span></span>
        ${phys}
        ${on ? html`<div class="np-notch">${ringHTML(ring, S.light)}<i class="np-bg"></i>
          <div class="np-row"><span class="ear ear-l">${earLeftHTML(plan, S.bars)}</span><span class="np-cut"></span><span class="ear ear-r">${earRightHTML(plan)}</span></div>
          ${bars ? html`<span class="nbars">${barsHTML(info, false, S.bars)}</span>` : ''}</div>` : ''}
        <span class="np-clock">${on ? '' : icon('bird')}${demoClock()}</span></div>
      <div class="np-desk"></div>
    </div>
    <p class="np-what">${what}</p>
    <div class="np-ctl">
      <label><span>${t('set.prev.dev')}</span><span class="seg" role="group" aria-label="${t('set.prev.dev.aria')}">${devButtons}</span></label>
      <label><span>${t('set.prev.scene')}</span><span class="seg" role="group" aria-label="${t('set.prev.scene.aria')}">${SCENES.map(([k, l]) => html`<button type="button" data-action="set-prev" data-k="scene" data-v="${k}" aria-pressed="${bool(P.scene === k)}">${l}</button>`)}</span></label>
    </div>
  </div>`;
}
// 演示模式才有的：来一件要问你的事、那台断开；换成全新安装的样子（?fresh=1，这时没有示例对话，前两样不给）
const demoMoreHTML = () => {
  const remote = Object.keys(st.DEV).find(d => d !== st.home), fresh = !!st.DEMO?.fresh;
  const freshRow = row(t('set.demo.fresh'), t('set.demo.fresh.tip'), html`<span class="demo"><button class="ghost" type="button" data-action="demo-fresh" data-v="${fresh ? '' : '1'}">${t(fresh ? 'set.demo.fresh.off' : 'set.demo.fresh.on')}</button></span>`);
  if (fresh) return freshRow;
  return html`${row(t('set.demo.in'), t('set.demo.in.tip'), html`<span class="demo"><button class="ghost" type="button" data-action="demo-in" data-kind="relay">${t('set.demo.relay')}</button><button class="ghost" type="button" data-action="demo-in" data-kind="edit">${t('set.demo.edit')}</button><button class="ghost" type="button" data-action="demo-in" data-kind="split">${t('set.demo.split')}</button>
    ${remote ? html`<button class="ghost" type="button" role="switch" aria-checked="${bool(!online(st, remote))}" data-action="demo-offline" data-dev="${remote}">${t('set.demo.offline', { dev: shortDev(st, remote) })}</button>` : ''}</span>`)}${freshRow}`;
};
// 横条：每个 agent 一行，开关、颜色、上下挪。颜色先列几种，选“自选”用系统的取色器
const PRESETS = ['#e07d58', '#f5c451', '#3ec79a', '#5ad1e6', '#6f8bff', '#c08cff', '#ff7eb6', '#d9d5cc'];
const barsSecHTML = () => {
  const list = barList(st.settings.bars), here = st.CONN[st.home] || [];
  const rowOf = (x, i) => {
    const name = AG[x.a].name, conn = here.find(c => c.a === x.a);
    const custom = x.c && !PRESETS.includes(x.c);
    return html`<li class="brow ${x.on ? '' : 'off'}" data-a="${x.a}">
      <span class="bname"><i class="bdot" style="--c:${x.c || AG[x.a].c}"></i><b>${name}</b>${conn ? '' : html`<small>${t('set.bars.notHere')}</small>`}</span>
      <span class="bswatches" role="group" aria-label="${t('set.bars.colorOf', { name })}">
        <button type="button" class="bsw dflt" style="--c:${AG[x.a].c}" data-action="bar-color" data-a="${x.a}" data-c="" aria-pressed="${bool(!x.c)}" aria-label="${t('set.bars.default')}" data-tip="${t('set.bars.default')}"></button>
        ${PRESETS.map(c => html`<button type="button" class="bsw" style="--c:${c}" data-action="bar-color" data-a="${x.a}" data-c="${c}" aria-pressed="${bool(x.c === c)}" aria-label="${c}"></button>`)}
        <label class="bsw pick ${custom ? 'on' : ''}" style="${custom ? `--c:${x.c}` : ''}" data-tip="${t('set.bars.custom')}"><input type="color" value="${x.c || '#ffffff'}" data-action="bar-pick" data-a="${x.a}" aria-label="${t('set.bars.customOf', { name })}"></label>
      </span>
      <span class="bmove">
        <button type="button" class="ghost icon" data-action="bar-move" data-a="${x.a}" data-d="-1" aria-label="${t('set.bars.upOf', { name })}" data-tip="${t('set.bars.up')}" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
        <button type="button" class="ghost icon" data-action="bar-move" data-a="${x.a}" data-d="1" aria-label="${t('set.bars.downOf', { name })}" data-tip="${t('set.bars.down')}" ${i === list.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
      </span>
      <button class="sw" type="button" role="switch" aria-checked="${bool(x.on)}" data-action="bar-on" data-a="${x.a}" aria-label="${t('set.bars.showOf', { name })}"></button>
    </li>`;
  };
  return html`<section class="setsec" data-part="barsec"><h2>${t('set.bars')}<i class="htip" data-tip="${t('set.bars.hint')}">${icon('help')}</i></h2>
    <div class="panel"><ol class="barlist">${list.map(rowOf)}</ol>
      <div class="srow bfoot"><div class="sl"><small>${barsDefault(st.settings.bars) ? t('set.bars.isDefault') : t('set.bars.changed')}</small></div><div class="sc"><button type="button" class="ghost sm" data-action="bar-reset" ${barsDefault(st.settings.bars) ? 'disabled' : ''}>${t('common.restoreDefaults')}</button></div></div>
    </div></section>`;
};
const notchHTML = () => {
  const S = st.settings, off = S.notch === 'off', ringish = S.light === 'aurora' || S.light === 'pixel';
  const lightTip = LIGHTS.find(([k]) => k === S.light)?.[2] || '';
  const width = srv(st, ['perch', 'expandedWidth']) === 'compact' ? 'compact' : 'standard';
  return html`
  <section class="setsec"><h2>${t('set.prev')}<i class="htip" data-tip="${t('set.prev.hint')}">${icon('help')}</i></h2><div class="panel">${previewHTML()}</div></section>
  ${sec(t('set.place'), html`
    ${row(t('set.notch'), t('set.notch.tip'), seg('notch', [['on', t('set.notch.on')], ['off', t('set.notch.off')]], t('set.notch')))}
    ${row(t('set.shape'), t('set.shape.tip'), seg('shape', SHAPES, t('set.shape')))}
    ${row(t('set.expandedWidth'), t('set.expandedWidth.tip'), seg('perch.expandedWidth',
      [['compact', t('set.expandedWidth.compact')], ['standard', t('set.expandedWidth.standard')]], t('set.expandedWidth'), width, 'srv-seg'))}`)}
  ${sec(t('set.folded'), html`
    ${row(t('set.ears'), t('set.ears.tip'), seg('ears', EARS, t('set.ears')))}
    ${row(t('set.light'), lightTip, seg('light', LIGHTS, t('set.light')))}
    ${S.light === 'off' ? '' : row(t('set.lightWhen'), ringish ? t('set.lightWhen.ring') : t('set.lightWhen.bars'), seg('lightWhen', LIGHT_WHEN, t('set.lightWhen')))}`, off ? t('set.folded.off') : '')}
  ${barsSecHTML()}
  ${sec(t('set.try'), html`
    ${row(t('set.try.states'), live() ? t('set.try.states.live') : t('set.try.states.demo'), html`<span class="demo" role="group" aria-label="${t('set.try.states.aria')}">${HUD_DEMO.map(([k, l]) => html`<button class="ghost" type="button" data-action="hud-demo" data-state="${k}">${l}</button>`)}</span>`)}
    ${live() ? '' : demoMoreHTML()}`)}`;
};

/* ---------- 外观：顶上切界面和刘海 ---------- */
const tabOf = () => (ui.set.tab === 'notch' ? 'notch' : 'ui');
const lookHTML = () => {
  if (st.SETUP?.capabilities?.notch === false) return uiHTML();
  const tab = tabOf();
  return html`<div class="settabs seg" role="tablist" aria-label="${t('set.tab.aria')}">${TABS.map(([k, l]) => html`<button type="button" role="tab" id="settab-${k}" aria-controls="settab-body" aria-selected="${bool(tab === k)}" aria-pressed="${bool(tab === k)}" tabindex="${tab === k ? '0' : '-1'}" data-action="set-tab" data-tab="${k}">${l}</button>`)}</div>
    <div class="settab-body" id="settab-body" role="tabpanel" aria-labelledby="settab-${tab}">${tab === 'notch' ? notchHTML() : uiHTML()}</div>`;
};

/* ---------- 快捷方式 ---------- */
const deskHTML = () => {
  if (!live()) return html`${sec(t('set.cat.desk'), html`${row(t('set.hotkey.on'), t('set.hotkey.demoTip', { key: formatHotkey(DEFAULT_HOTKEY) }), html`<span class="hk-btn" aria-hidden="true">${formatHotkey(DEFAULT_HOTKEY)}</span>`)}`)}${appOnly('set.demoOnly.desk')}`;
  const auto = st.AUTOSTART;
  const autoTip = !auto?.supported ? t('set.login.unsupported')
    : auto?.requiresApproval ? t('set.login.approve') : t('set.login.tip');
  const hkOn = srv(st, ['perch', 'hotkey'], true) !== false;
  const hkSpec = normalizeHotkey(srv(st, ['perch', 'hotkeySpec'], DEFAULT_HOTKEY)) || DEFAULT_HOTKEY;
  return html`
  ${sec(t('set.hotkey'), html`
    ${row(t('set.hotkey.on'), t('set.hotkey.on.tip'), sw('perch.hotkey', hkOn, t('set.hotkey.on')))}
    ${row(t('set.hotkey.key'), t('set.hotkey.key.tip', { key: formatHotkey(DEFAULT_HOTKEY) }), html`<span class="hk-wrap"><button type="button" class="hk-btn ${recording ? 'rec' : ''}" data-action="hk-rec" aria-pressed="${bool(recording)}">${recording ? t('set.hotkey.recording') : formatHotkey(hkSpec)}</button>${hkSpec !== DEFAULT_HOTKEY ? html`<button type="button" class="ghost sm" data-action="hk-reset" title="${t('set.hotkey.reset.tip', { key: formatHotkey(DEFAULT_HOTKEY) })}">${t('common.restoreDefault')}</button>` : ''}</span>`)}`)}
  ${auto ? sec(t('set.login'), row(auto.requiresApproval ? t('set.login.onApprove') : t('set.login.on'), autoTip, html`<button class="sw" type="button" role="switch" aria-checked="${bool(!!auto.enabled)}" data-action="autostart-sw" aria-label="${t('set.login.on')}" ${auto.supported ? '' : 'disabled'}></button>`)) : ''}`;
};

/* ---------- 通知 ---------- */
const alertHTML = () => {
  if (!live()) return html`${sec(t('set.notify'), html`${NOTIFY.map(([k, l, tip]) => row(l, tip, html`<button class="sw" type="button" role="switch" aria-checked="${bool(NOTIFY0[k])}" aria-label="${l}" disabled></button>`))}`)}${appOnly('set.demoOnly.notify')}`;
  return sec(t('set.notify'), html`
    ${NOTIFY.map(([k, l, tip]) => row(l, tip, sw(`notify.${k}`, srv(st, ['notify', k], NOTIFY0[k]) !== false, l)))}
    ${row(t('set.notify.turnMin'), t('set.notify.turnMin.tip'), html`<span><input class="numin" type="number" min="10" max="3600" step="1" data-action="srv-num" data-path="notify.turnMinSec" data-min="10" data-max="3600" value="${srv(st, ['notify', 'turnMinSec'], NOTIFY0.turnMinSec)}" aria-label="${t('set.notify.turnMin.aria')}"> ${t('unit.sec')}</span>`)}`, t('set.notify.hint'));
};

/* ---------- 安全 ---------- */
const SECRET_TIP = lazy({ warn: tk('set.secrets.warn.tip'), mask: tk('set.secrets.mask.tip'), off: tk('set.secrets.off.tip') });
const safeHTML = () => html`
  ${sec(t('set.cross'), html`
    ${row(t('set.secrets'), t('set.secrets.tip', { tip: SECRET_TIP[st.settings.secrets] || '' }), seg('secrets', [['warn', t('set.secrets.warn')], ['mask', t('set.secrets.mask')], ['off', t('common.off')]], t('set.secrets')))}`)}
  <p class="hint">${fill(t('set.safe.more'), { link: html`<button class="linkbtn" type="button" data-action="nav" data-v="conn" data-side="1">${t('nav.conn')} → ${t('conn.rules2')}</button>` })}</p>`;

/* ---------- 关于 ---------- */
// 版本号比大小：1.10.0 比 1.9.0 新
const cmpVer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); } return 0; };
const credit = () => html`<p class="credit">${fill(t('about.credit'), { link: html`<a href="https://github.com/marciogranzotto/clawd-tank" target="_blank" rel="noopener">clawd-tank</a>` })}</p>`;
// 外链：应用里由 Pigeon 交给系统浏览器打开（mac/Sources/Pigeon/App.swift 的导航代理），演示里就是普通链接
const ext = (href, text, primary = false) => html`<a class="${primary ? 'btn sm' : 'extl'}" href="${href}" target="_blank" rel="noopener">${text}${icon('ext')}</a>`;
// 版本那几行。V 是 GET /api/version 的结果；演示模式、还没读到时 V 是 null
function verHTML(V) {
  if (!live()) return row(t('about.app'), t('about.app.demo'), html`<span class="num mut">${t('common.demo')}</span>`);
  if (!V) return row(t('about.app'), '', html`<span class="mut">${st.VERSION_ERR || t('about.app.reading')}</span>`);
  const inst = st.SETUP?.claudePlugin?.installed;
  const claudeTxt = V.claudePlugin ? 'v' + V.claudePlugin : inst ? t('about.plugin.noVersion') : t('about.plugin.none');
  const d = V.plugin && V.claudePlugin ? cmpVer(V.claudePlugin, V.plugin) : 0;
  return html`${row(t('about.app'), V.app ? '' : t('about.app.source.tip'), html`<span class="num">${V.app ? 'v' + V.app : t('about.app.source')}${V.build ? html` <small class="mut">${t('about.build', { build: V.build })}</small>` : ''}</span>`)}
    ${row(t('about.plugin.bundled'), t('about.plugin.bundled.tip'), html`<span class="num mut">${V.plugin ? 'v' + V.plugin : t('common.notFound')}</span>`)}
    ${row(t('about.plugin.claude'), t('about.plugin.claude.tip'), html`<span class="num ${d ? 'warn-t' : 'mut'}">${claudeTxt}</span>`)}
    ${d < 0 && !canUpdatePlugin(st) ? html`<p class="vnote warn-t">${fill(t('about.plugin.older'), { cmd: html`<code>/plugin</code>` })}</p>` : ''}
    ${d > 0 ? html`<p class="vnote warn-t">${t('about.plugin.newer')}</p>` : ''}`;
}
// 报问题时贴上的一段：版本和系统
const verText = V => [
  `Pigeon ${V?.app ? 'v' + V.app : live() ? t('about.app.source') : t('common.demo')}${V?.build ? ` ${t('about.build', { build: V.build })}` : ''}`,
  V ? t('about.copy.plugins', { bundled: V.plugin || t('common.notFound'), claude: V.claudePlugin || t('common.none') }) : '',
  navigator.userAgent.match(/Mac OS X [\d_]+/)?.[0].replace(/_/g, '.') || '',
].filter(Boolean).join('\n');
const aboutHTML = () => {
  const V = live() ? st.VERSION || st.SETUP?.version || null : null;
  return html`
  <div class="abhead"><div class="ablogo" aria-hidden="true"><i class="ablogo-g"></i></div><div><h2>Pigeon${lang() === 'en' ? '' : html` <span>${t('about.cnName')}</span>`}</h2>
    <p>${t('about.tagline')}</p></div></div>
  ${sec(t('about.version'), html`${verHTML(V)}
    ${live() ? row(t('about.release.auto'), t('about.release.autoTip'), sw('updates.autoCheck', srv(st, ['updates', 'autoCheck'], true), t('about.release.auto'))) : ''}
    ${st.SETUP?.capabilities?.versionCheck === false ? '' : releaseHTML(st, ext)}
    ${row(t('about.report'), t('about.report.tip'), html`<button type="button" class="ghost sm" data-action="copy-ver">${icon('copy')}${t('about.report.copy')}</button>`)}`)}
  ${sec(t('about.project'), html`
    ${row(t('about.source'), '', ext(REPO, 'polang233/pigeon'))}
    ${row(t('about.feedback'), '', ext(REPO + '/issues/new', t('about.feedback.link')))}
    ${row(t('about.changelog'), '', html`<span class="links">${ext(REPO + '/blob/main/CHANGELOG.md', t('about.changelog'))}${ext(REPO + '/releases', t('about.releases'))}</span>`)}
    ${row(t('about.license'), '', ext(REPO + '/blob/main/LICENSE', 'MIT'))}`)}
  ${visible('data') ? html`${sec(t('about.data'), row(t('about.data.where'), t('about.data.where.tip'), html`<button type="button" class="ghost sm" data-action="set-cat" data-cat="data">${icon('storage')}${t('about.data.go')}</button>`))}` : ''}
  ${sec(t('about.credits'), html`<div class="credit-p">${credit()}</div>`)}`;
};

const PAGE = { look: lookHTML, desk: deskHTML, alert: alertHTML, integrations: () => integrationsHTML(st), safe: safeHTML, data: () => dataHTML(), about: aboutHTML };
const visible = k => st.SETUP?.capabilities?.[({ desk:'shortcuts', alert:'notifications', data:'dataReset' })[k]] !== false;
const catOf = () => (PAGE[ui.set.cat] && visible(ui.set.cat) ? ui.set.cat : 'look');
// 刘海那一半在不在眼前（预览、横条只在这时重画）
const notchShown = () => catOf() === 'look' && tabOf() === 'notch';

/* ---------- 横条的改法 ---------- */
const withColor = (x, c) => { const { c: _, ...rest } = x; return /^#[0-9a-f]{6}$/i.test(c || '') ? { ...rest, c: c.toLowerCase() } : rest; };
const setBars = fn => after(store.setSetting('bars', barList(fn(barList(st.settings.bars)))));

/* ---------- 挂载 ---------- */
export function mountSettings(main) {
  const draw = () => {
    const cat = catOf();
    patch(main, html`<div class="head"><h1>${t('set.title')}</h1></div>
      <div class="body setpage">
        <div class="setcats" role="tablist" aria-label="${t('set.cats.aria')}" aria-orientation="vertical">${CATS.filter(([k]) => visible(k)).map(([k, l, ic]) => html`<button type="button" role="tab" id="setcat-${k}" aria-controls="setmain" aria-selected="${bool(cat === k)}" tabindex="${cat === k ? '0' : '-1'}" data-action="set-cat" data-cat="${k}">${icon(ic)}<span>${l}</span></button>`)}</div>
        <div class="setmain" id="setmain" role="tabpanel" aria-labelledby="setcat-${cat}">${PAGE[cat]()}</div>
      </div>`);
  };
  draw();
  // 打开时读一次版本：在 Claude Code 里更新完插件回来就能看到
  if (live() && store.loadVersion) store.loadVersion();
  const offs = [
    store.on(['settings', 'DEV', 'SRV', 'AUTOSTART', 'SETUP', 'VERSION', 'ui.set.cat', 'ui.set.tab', 'lang'], draw),
    store.on(['SUB', 'MP_CHECK'], () => { if (catOf() === 'integrations') draw(); }),
    store.on(['ui.set.release', 'ui.set.releasePlugin'], () => { if (catOf() === 'about') mpart(main, 'release', releaseHTML(st, ext)); }),
    // 换预览的机型、场面、Windows 状态只重画预览那一块
    store.on(['ui.set.dev', 'ui.set.scene', 'ui.set.winState', 'ui.set.winPanel'], () => { if (notchShown()) part(main, 'nprev', previewHTML()); }),
  ];
  return () => { offs.forEach(f => f()); recording = false; };
}

export function initSettings(s) {
  store = s; st = s.state; ui = st.ui;
  initData(s);
  initIntegrations(s);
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
    'bar-reset': () => { after(store.setSetting('bars', [])); toast(t('set.bars.resetDone')); },
    'check-release': () => checkRelease(store),
    'install-release': () => startRelease(store, { fail: !live() && new URLSearchParams(globalThis.location?.search).get('update') === 'fail' }),
    'cancel-release': () => cancelRelease(store),
    'update-release-plugin': () => updatePlugin(store),
    'copy-ver': () => {
      const text = verText(live() ? st.VERSION || st.SETUP?.version : null);
      (navigator.clipboard?.writeText(text) || Promise.reject(new Error(t('common.cantCopy')))).then(() => toast(t('about.report.copied')), () => toast(text));
    },
    'set-prev': ({ d }) => store.set('ui.set.' + d.k, d.v),
    'win-prev-tab': ({ d }) => store.set('ui.set.winPanel', d.state),
    'win-prev-compose': () => store.set('ui.set.winPanel', 'compose'),
    'win-prev-noop': () => {},
    set: ({ d }) => after(store.setSetting(d.k, d.v)),
    // 界面语言：选了马上换（main.js 订阅 settings.lang，换词表、整页重画），应用模式下存进设置文件的 language
    'set-lang': [({ value }) => after(store.setSetting('lang', value)), 'change'],
    // 下面这些写设置的：结果回来前同一个开关再点不算（连点会开了又关、请求排队）
    'hud-demo': guard(({ d }) => st.SETUP?.capabilities?.notch === false ? null : after(store.notchDemo(d.state), msg => { if (msg) toast(msg); }), ({ d }) => `hud-demo:${d.state}`),
    'autostart-sw': guard(({ el }) => after(store.setAutostart(el.getAttribute('aria-checked') !== 'true'), msg => { if (msg) toast(msg); })),
    'hk-rec': () => { recording = !recording; redraw(); },
    'hk-reset': guard(() => {
      recording = false;
      const r = after(store.setServer(['perch', 'hotkeySpec'], DEFAULT_HOTKEY), () => toast(t('set.hotkey.resetDone', { key: formatHotkey(DEFAULT_HOTKEY) })));
      redraw();
      return r;
    }),
    // 演示：那台断开 / 连上
    'demo-offline': ({ d }) => store.setOnline(d.dev, !online(st, d.dev)),
    // 演示：换成全新安装的样子，或者换回示例数据（整页重新打开）
    'demo-fresh': ({ d }) => { const u = new URL(location.href); if (d.v) u.searchParams.set('fresh', '1'); else u.searchParams.delete('fresh'); location.assign(u.href); },
    // 应用设置里的开关、数字、下拉（通知、交给 Codex 的活、中继对话……）：data-path 是“notify.done”这样的路径
    'srv-sw': guard(({ d, el }) => after(store.setServer(d.path.split('.'), el.getAttribute('aria-checked') !== 'true'))),
    'srv-seg': guard(({ d }) => after(store.setServer(d.k.split('.'), d.v)), ({ d }) => `srv-seg:${d.k}:${d.v}`),
    'srv-num': [({ d, el }) => {
      // 可以空着的（比如 Codex 的超时：空着按任务类型）：清空就删掉这一项，用默认
      if (d.optional && !el.value.trim()) { after(store.setServer(d.path.split('.'), null)); return; }
      const n = Math.round(Number(el.value)), v = Number.isFinite(n) ? Math.max(+d.min, Math.min(+d.max, n)) : null;
      if (v == null) { toast(t('common.needNumber')); return; }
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
    if (res.status === 'no_mod') { toast(t('set.hotkey.noMod')); return; }
    if (res.status === 'unsupported') { toast(t('set.hotkey.unsupported')); return; }
    recording = false;
    after(store.setServer(['perch', 'hotkeySpec'], res.spec), () => toast(t('set.hotkey.changed', { key: formatHotkey(res.spec) })));
    redraw();
  }, { capture: true });
}
