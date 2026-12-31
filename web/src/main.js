// Pigeon 网页的入口：先看是谁打开的页面，再建 store、注册各页、挂事件、第一次绘制。
// art/ 下的三个普通脚本（brand.js、loft-art.js、manor.js）在这之前加载，挂在 window.Pigeon 上。
//
// 两种模式，一套代码：
//   - 应用：页面由 Pigeon 应用的本机服务（127.0.0.1:47321）打开，GET /api/lofts 读得到。数据全是真的，后端是 backend/live.js。
//     没有假的菜单栏、刘海和窗口按钮，页面铺满应用的窗口（刘海是原生的）。
//   - 演示：用 tools/serve.py 或普通静态服务打开，/api/lofts 读不到。示例数据（data/mock.js），后端是 backend/demo.js，
//     网页里画一个假的菜单栏和刘海演示交互，侧栏底下写明是演示。
//
// 约定：
// - 本机 id：本机是哪台一律读 store.state.home，别处不写死；示例数据里本机叫 mac，应用里叫 local。
// - 转义：拼页面一律用 html``，插进去的值默认转义（包括属性），可信的标记用 raw()。
// - 动作注册：能点、能输入的元素写 data-action，处理函数用 actions.js 的 register 注册；处理函数调 store 的方法，不直接改数据。
// - 局部重画：每页分几块（data-part），按 store 的话题只重画受影响的那块；重画后焦点还给同一个元素（dom.js 的 patch）。
import { t, setLang, pickLang, lang } from './i18n.js';
import { createMock } from './data/mock.js';
import { startMagpie } from './data/magpie.js';
import { probeLive, connectLive } from './backend/live.js';
import { createStore } from './store.js';
import { LOOKS } from './core/labels.js';
import { listen, setFallback, onKey } from './actions.js';
import { $, $$ } from './dom.js';
import { demoClock } from './core/time.js';
import { toast } from './views/toast.js';
import { initShared } from './views/shared.js';
import { mountTooltip } from './views/tooltip.js';
import { mountNav, NAV } from './views/nav.js';
import { initSettings, mountSettings } from './views/settings.js';
import { mountHud } from './views/hud.js';
import { mountIsland } from './views/island.js';
import { initSnooze } from './views/snooze.js';
import { initStage, mountStage } from './views/stage.js';
import { initTasks } from './views/tasks.js';
import { initChannels, mountChannels } from './views/channels.js';
import { initRoute, mountRoute } from './views/route.js';
import { initConn, mountConn, escTop } from './views/conn.js';
import { initExtensions, mountExtensions } from './views/extensions.js';
import { initGuide, mountGuide } from './views/guide.js';
import { scheduleAutoCheck, releaseNotice, watchRelease, openAbout } from './views/release.js';

/* ---------- 谁打开的页面 ---------- */
let hostPost = () => {};
const lofts = await probeLive();
const live = !!lofts;
document.documentElement.dataset.mode = live ? 'live' : 'demo';
if (live) { $('.menubar')?.remove(); $('.traffic')?.remove(); }
hostPost = msg => { try { window.chrome?.webview?.postMessage?.(msg); } catch (_) {} };

/* ---------- 应用的窗口没有标题栏：标了 data-drag 的空白处和各页标题行，按住拖窗口、双击缩放 ---------- */
const chrome = window.webkit?.messageHandlers?.pigeonWindow;
if (chrome) {
  document.documentElement.dataset.chrome = 'native';
  const dragZone = t => t instanceof Element && t.closest('[data-drag], .head') && !t.closest('button, a, input, select, textarea, label, summary, [data-action], [contenteditable], [role="switch"]');
  document.addEventListener('mousedown', e => { if (e.button === 0 && e.detail === 1 && dragZone(e.target)) chrome.postMessage('drag'); });
  document.addEventListener('dblclick', e => { if (dragZone(e.target)) chrome.postMessage('zoom'); });
}

/* ---------- 浏览器里记住的东西：读不到（隐私模式等）就用默认值 ---------- */
// 演示页加 ?fresh=1：看全新安装、还有几步没做时的样子（示例数据换成 data/mock.js 的 fresh），记的东西和平常的演示分开放
const fresh = !live && new URLSearchParams(location.search).get('fresh') === '1';
// 应用模式只记纯外观的设置和哪些远程设备展开着，别的都以应用里存的为准
const workspace = !live && !fresh && new URLSearchParams(location.search).get('workspace') === '1';
const guide = !live && !workspace && new URLSearchParams(location.search).get('guide') === '1';
const example = workspace && ['export', 'conversation'].find(x => x === new URLSearchParams(location.search).get('example'));
const demoLang = (workspace || guide || fresh) && new URLSearchParams(location.search).get('lang');
const P = example ? `pigeon-${example}` : workspace ? 'pigeon-workspace' : live ? 'pigeon' : fresh ? 'pigeon-fresh' : guide ? 'pigeon-guide' : 'pigeon-demo';
const KEY = { settings: `${P}-settings`, names: `${P}-names`, open: `${P}-open`, lead: `${P}-lead`, connOpen: `${P}-conn-open`, stageInsp: `${P}-stage-insp`, stageWidth: `${P}-stage-width`, guide: `${P}-guide` };
const qs = new URLSearchParams(location.search);
const island = qs.get('island') === '1';
const islandLang = !live && island ? qs.get('lang') : '';
const islandTheme = !live && island ? qs.get('theme') : '';
const islandPalette = !live && island ? qs.get('palette') : '';
const islandState = !live && island ? (qs.get('state') || '') : '';
if (island) {
  document.documentElement.dataset.island = '1';
  $('.menubar')?.remove();
  $('.win')?.remove();
}
const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* 存不了就只在这次有效 */ } };
const looks = s => Object.fromEntries(Object.entries(s || {}).filter(([k]) => LOOKS.includes(k)));

let data, backend;
if (live) {
  const hub = await connectLive(lofts, { notify: m => toast(m) });
  data = hub.data; backend = hub.backend;
} else {
  // 示例数据里的字跟着界面语言：先按存下的设置和浏览器的语言定好语言再建
  setLang(pickLang(load(KEY.settings)?.lang, navigator.languages));
  if (['zh-Hans','zh-Hant','en'].includes(demoLang)) setLang(demoLang);
  if (['zh-Hans','zh-Hant','en'].includes(islandLang)) setLang(islandLang);
  data = createMock(Date.now(), { fresh, workspace, example, guide });
}
// 演示：和 data 同一种语言的一份原样，换语言时拿来比哪些示例字没被动过（动过的照留）
let sample = live ? null : createMock(Date.now(), { fresh, workspace, example, guide });
// 把 cur 里还和 old 一样的字换成 fresh 里的：对象按键、有 id 的数组按 id、别的数组按位置
function relabel(cur, old, fresh) {
  if (typeof old === 'string') return cur === old && typeof fresh === 'string' ? fresh : cur;
  if (!cur || !old || !fresh || typeof cur !== 'object' || typeof old !== 'object') return cur;
  if (Array.isArray(cur)) {
    const byId = a => (Array.isArray(a) && a.every(x => x && typeof x === 'object' && 'id' in x) ? new Map(a.map(x => [x.id, x])) : null);
    const o = byId(old), f = byId(fresh);
    cur.forEach((x, i) => { cur[i] = o && f && x && typeof x === 'object' ? relabel(x, o.get(x.id), f.get(x.id)) : relabel(x, old[i], fresh[i]); });
    return cur;
  }
  for (const k of Object.keys(cur)) {
    const d = Object.getOwnPropertyDescriptor(cur, k);
    if (d && d.get) continue; // 取词的 getter（lazy）本来就跟着语言走
    cur[k] = relabel(cur[k], old[k], fresh[k]);
  }
  return cur;
}
const saved = live ? { settings: looks(load(KEY.settings)), open: load(KEY.open), connOpen: load(KEY.connOpen), stageInsp: load(KEY.stageInsp), guide: load(KEY.guide) } : { settings: load(KEY.settings), names: load(KEY.names), open: load(KEY.open), lead: load(KEY.lead), connOpen: load(KEY.connOpen), stageInsp: load(KEY.stageInsp), guide: guide ? { forced: true } : load(KEY.guide) };
// 演示截图可指定语言，不写入真实应用的偏好。
if (['zh-Hans','zh-Hant','en'].includes(demoLang)) saved.settings = { ...saved.settings, lang:demoLang };
if (['zh-Hans','zh-Hant','en'].includes(islandLang)) saved.settings = { ...saved.settings, lang:islandLang };
if (['light','dark'].includes(islandTheme)) saved.settings = { ...saved.settings, theme:islandTheme };
if (['classic','pigeon'].includes(islandPalette)) saved.settings = { ...saved.settings, palette:islandPalette };
saved.stageWidth = load(KEY.stageWidth);
if (live) saved.taskFolders = load(`${P}-task-folders`);
const store = createStore(data, saved, backend ? { backend } : {});
const st = store.state;
if (workspace && !example) {
  // 只在独立演示中打开三种接收端，便于同时查看双向指挥和单轮文本派发。
  store.addAgent({ agent: 'minimax' });
  store.addAgent({ agent: 'claude', places: ['cli'] });
  store.addAgent({ agent: 'cursor', places: ['acp'] });
}
if (live) st.MPQ.state = 'wait';
if (island && !live && islandState === 'quiet') {
  for (const s of st.S) { s.state = 'idle'; delete s.activity; }
  st.Q = [];
  for (const task of st.T) if (['queued', 'flying', 'delivered', 'asking'].includes(task.state)) task.state = 'home';
}

/* ---------- 界面语言 ---------- */
// 系统的语言：应用模式问应用（它照 macOS 的语言列表算好，和原生的菜单、刘海一致）；演示模式看浏览器。
// 设置里的 lang 是 system 时跟着它，否则用设置的（i18n.js 的 pickLang）
const sysLangs = live ? await fetch('/api/lang').then(r => (r.ok ? r.json() : null)).then(x => (x?.system ? [x.system] : navigator.languages), () => navigator.languages) : navigator.languages;
store.sysLang = () => pickLang('system', sysLangs);
// 页面骨架（index.html）里写死的字：data-i18n 换文字，data-i18n-attr="属性:键;属性:键" 换属性
function applyStatic() {
  document.documentElement.lang = lang();
  document.title = live ? 'Pigeon' : t('demo.title');
  for (const el of $$('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of $$('[data-i18n-attr]')) for (const pair of el.dataset.i18nAttr.split(';')) { const [a, k] = pair.split(':'); el.setAttribute(a, t(k)); }
  const clock = $('#mb-clock'); if (clock) clock.textContent = demoClock();
}
// 换语言：换词表，应用模式下让后端按新语言重新算一遍界面数据，再发 lang 话题让各块整个重画
function applyLang() {
  if (!setLang(pickLang(st.settings.lang, sysLangs))) return;
  applyStatic();
  if (sample) {
    try { const next = createMock(Date.now(), { fresh, workspace, example, guide }); for (const k of Object.keys(sample)) if (k !== 'mode' && k !== 'home') st[k] = relabel(st[k], sample[k], next[k]); sample = next; }
    catch (e) { console.error('示例数据没换成新语言', e); }
  }
  store.relang?.();
  store.emit('lang');
}
if (setLang(pickLang(st.settings.lang, sysLangs))) store.relang?.();
applyStatic();

/* ---------- 设置：写到 <html> 上让样式表用，顺带存起来 ---------- */
function applySettings() {
  const r = document.documentElement, S = st.settings;
  if (S.theme === 'system') delete r.dataset.theme; else r.dataset.theme = S.theme;
  r.dataset.palette = S.palette;
  r.dataset.notch = S.notch;
  save(KEY.settings, live ? looks(S) : S);
}
applySettings();
// 先于各页订阅，各页重画时读到的已经是新配色
store.on(['settings'], applySettings);
store.on(['settings.lang'], applyLang);
if (!live) {
  store.on(['DEV'], () => save(KEY.names, st.NAMES));
  store.on(['lead'], () => save(KEY.lead, st.leads));
}
store.on(['ui.open'], () => save(KEY.open, st.ui.open));
store.on(['ui.conn.open'], () => save(KEY.connOpen, st.ui.conn.open));
store.on(['ui.stage.insp'], () => save(KEY.stageInsp, st.ui.stage.insp));
store.on(['ui.stage.width'], () => save(KEY.stageWidth, st.ui.stage.width));
if (!guide) store.on(['ui.guide'], () => {
  const g = st.ui.guide;
  save(KEY.guide, { skipped: !!g.skipped, lead: g.lead || '', leadPlace: g.leadPlace || '', receiver: g.receiver || '', receiverPlace: g.receiverPlace || '',
    receiverPicked: !!g.receiverPicked, restartHint: g.restartHint || '' });
});
if (live) store.on(['ui.chan.taskFolders'], () => save(`${P}-task-folders`, st.ui.chan.taskFolders));
// 跟随系统时，系统明暗变了也要重画指挥台（场景、连线颜色）
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (st.settings.theme === 'system') store.emit('settings.theme'); });

/* ---------- 动作和按键 ---------- */
listen(document);
// 从访达拖进来的文件：不让窗口把它当网页打开。页面内部的拖动排序不带 Files，照常进行。
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, e => { if (hasFiles(e)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; } });
}
setFallback(() => toast(live ? t('app.notWired') : t('demo.notWired')));
initShared(store);
if (island) {
  initSnooze(store);
  mountTooltip();
  mountIsland(store, { postHost: hostPost, initialState: islandState });
} else {
// Esc 一次只关最上面一层：接入页的浮层（移除确认、添加设备）先关，都没开才收起刘海
onKey(e => {
  if (e.key !== 'Escape') return false;
  if (!escTop()) store.hud('idle');
  return true;
});

/* ---------- 各页 ---------- */
const PAGES = { stage: mountStage, tasks: mountChannels, route: mountRoute, conn: mountConn, ext: mountExtensions, settings: mountSettings };
[initSnooze, initStage, initTasks, initChannels, initRoute, initConn, initExtensions, initGuide, initSettings].forEach(f => f(store));
mountTooltip();
mountNav(store);
if (!live) mountHud(store); // 应用里的刘海是原生的

const main = $('#main');
let unmount = null, shown = null, paging = null, navSeq = 0;
// 设置在侧栏最底下，排在各页后面
const ORDER = [...NAV.map(([v]) => v), 'settings'];
const quiet = matchMedia('(prefers-reduced-motion: reduce)');
// 换页：往下翻（侧栏里更靠下的一页）新页从下面滑进来，往上翻从上面；减少动态效果时直接换
const currentPage = () => (st.ui.guide?.open ? 'guide' : st.ui.view);
const mountCurrent = () => (st.ui.guide?.open ? mountGuide(main) : PAGES[st.ui.view](main)) || null;
function show() {
  // 快速连换时，只让最后一次的 swap 生效（skipTransition 只跳过动画，排着的 swap 照样会跑）
  const seq = ++navSeq;
  const swap = () => { if (seq !== navSeq) return; unmount?.(); unmount = mountCurrent(); main.scrollTop = 0; };
  const from = shown, next = currentPage(); shown = next;
  // WKWebView 隐藏时动画帧会暂停，给新页加淡入效果可能让内容一直停在透明的第一帧。
  if (!from || from === shown || quiet.matches || document.hidden) { paging?.skipTransition(); return swap(); }
  document.documentElement.dataset.nav = ORDER.indexOf(shown) > ORDER.indexOf(from) ? 'down' : 'up';
  // 快速连换几页时先跳过还没播完的那次，免得旧动画的 swap 晚到、把刚挂好的页面又换掉
  if (document.startViewTransition) {
    paging?.skipTransition();
    const vt = paging = document.startViewTransition(swap);
    vt.ready.catch(() => {});
    vt.finished.catch(() => {}).finally(() => { if (paging === vt) paging = null; });
    return;
  }
  swap();
  main.classList.remove('page-in'); void main.offsetWidth; main.classList.add('page-in');
}
store.on(['ui.view'], show);
show();
// 换了语言：当前这页整个重新挂一遍（各页挂载时才读的字也换掉）
store.on(['lang'], () => { unmount?.(); unmount = mountCurrent(); });
// 应用（原生刘海上的“在窗口里看”）让页面翻到某一页：stage 指挥台、tasks 任务、rules 分派规则、devices 接入、settings 设置
window.PigeonApp = {
  open(page) {
    const v = { stage: 'stage', tasks: 'tasks', rules: 'route', devices: 'conn' }[page];
    if (v) store.setView(v); else if (page === 'settings') store.setView('settings');
  },
};
startMagpie(store);
// 启动时恢复更新进度或显示一次重启结果。自动检查只提示可用版本。
watchRelease(store, toast);
let cancelAutoRelease = () => {};
const armAutoRelease = () => {
  cancelAutoRelease();
  cancelAutoRelease = scheduleAutoCheck(store, {
    onFound: r => toast(releaseNotice(r), { singleLine: true, ms: 15000, label: t('about.release.view'), run: () => openAbout(store) }),
  });
};
store.on(['SRV', 'SETUP'], armAutoRelease);
armAutoRelease();
}
