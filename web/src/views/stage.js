// 指挥台：一台设备一页，底部翻页。画面只放身份和状态：会动的形象、名字、模型、一排小圆点（每个点是一个对话）。
// 在做什么留给任务概况和右侧协作路径。任务是沿着连线飞的信鸽，颜色跟着发信的那个 agent。
// 别的电脑在指挥那一页上默认收成一张卡片，点卡片右上角的按钮展开，展开后那块底右上角的按钮收起。
// 节点按 core/layout.js 自动排；按住拖动时显出网格，松手吸附到最近的空格，位置按设备记在本机，“自动排布”清掉。
//
// 这一页分几块，各自按话题重画：
//   head      页头（全部暂停、派活）                 paused
//   pausebar  暂停时舞台顶上的横幅                   paused
//   nodebar   没装 Node 或太旧时舞台顶上的提示条     SETUP
//   view      舞台：场景、每页的节点和连线、悬停提示  设备、指挥、对话、任务、展开收起、外观类设置、图片加载失败；额度只在“一直显示”时
//   pagerbar  底部的设备标签                         设备、对话、暂停
//   overview  顶栏任务概况                           任务、翻页
//   insp      右侧详情                               选中、指挥、对话、任务、设备
// 简洁样式不依赖 skins/ 里的任何模块；选了实验样式才按需加载。
import { html, raw, bool, fill } from '../html.js';
import { t, fmtNum } from '../i18n.js';
import { svg, IC, icon, Brand, brand } from '../icons.js';
import { $, $$, patch, part, mpart, reduce } from '../dom.js';
import { whileVisible } from '../visible.js';
import { AG, agentName, ST, TH, ACT, LIVE, SHORT } from '../core/labels.js';
import { by, kids, worst, shortDev, isPaused, isYou, isLead, online } from '../core/names.js';
import { pagesOf, stateOf, stageRoutes, nodeOf, modelOf, poseOf, pageSessions, waitingOn } from '../core/pages.js';
import { activeRelaysOf } from '../core/channels.js';
import { commandLayout, commandGrid, commandCells, commandWires, pinKey } from '../core/command-layout.js';
import { stagePrefs, stageSizing, leavesOf, deviceZones, cellXY, cellsOf, freeCell, saveCell, nearestCell } from '../core/layout.js';
import { qc } from '../core/quota.js';
import { rst } from '../core/time.js';
import { devIc, quotaDisc, modelTag, LINK, icOf } from './parts.js';
import { setupStatus, nodeState } from '../core/setup.js';
import { drawStageInspector } from './stage-inspector.js';
import { gridFields, initStageGrid, stageStroke } from './stage-grid.js';
import { plainFace, preloadPets } from './faces.js';
import { registerAll, onKey, guard } from '../actions.js';
import { startRename } from './rename.js';
import { toast, after } from './toast.js';
import { stageOverview } from './livebar.js';
import { mountStageSplit } from './stage-split.js';
import { stageFlow } from '../core/stage-flow.js';

let store, st, ui, root = null;
let PAGES = [], flow = null, splitter;
const GEO = [];

// 拖过的位置：{ 设备: { 节点 key: [列比例, 行比例] } }，只记在这台电脑的浏览器存储里
const PIN_KEY = 'pigeon.stage.pins';
let PINS = (() => { try { return JSON.parse(localStorage.getItem(PIN_KEY)) || {}; } catch { return {}; } })();
const savePins = () => { try { localStorage.setItem(PIN_KEY, JSON.stringify(PINS)); } catch {} };
const pinsFor = key => pinKey(key,commandLayout(st.settings));
const hasPins = key => Object.keys(PINS[pinsFor(key)] || {}).length > 0;

// 当前配色里的颜色（连线渐变、鸽子要用实色）
const hex = a => {
  const color = AG[a]?.c;
  if (color && /^#[0-9a-f]{6}$/i.test(color)) return color;
  return getComputedStyle(document.documentElement).getPropertyValue('--' + a).trim() || '#888b92';
};
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
const skinName = () => st.settings.skin || 'plain';

/* ---------- 实验样式：按需加载 skins/ ---------- */
const SKINS = {};
function skinMod(name) {
  if (name === 'plain' || SKINS[name]) return SKINS[name] || null;
  SKINS[name] = null;
  import(`../skins/${name}.js`).then(
    m => { SKINS[name] = m.default; if (root && skinName() === name) drawView(); },
    e => { console.warn('样式没加载出来，先用简洁', e); SKINS[name] = 'bad'; if (root) drawView(); });
  return null;
}
// 当前要用的样式模块；还在加载返回 undefined，用简洁（或加载失败）返回 null
function skinNow() {
  const n = skinName();
  if (n === 'plain') return null;
  if (!(n in SKINS)) skinMod(n);
  const m = SKINS[n];
  return m === 'bad' ? null : m === null ? undefined : m;
}

/* ---------- 节点 ---------- */
const selAttrs = sel => sel.t === 'you' ? html`data-action="select" data-t="you"` : html`data-action="select" data-t="agent" data-a="${sel.a}" data-dev="${sel.d}"`;
const selOf = d => d.t === 'session' ? { t: 'session', id: d.id } : d.t === 'you' ? { t: 'you' } : { t: 'agent', a: d.a, d: d.dev };
// 状态旁边的小标：等你、出错、入口、刚完成
const flagOf = (s, n, err) => s === 'wait' ? html`<i class="flag wait" data-tip="${t('stage.flag.wait')}">!</i>`
  : s === 'error' ? html`<i class="flag err" data-tip="${t('stage.flag.error', { error: err || t('stage.error.details') })}">×</i>`
  : n.gate ? html`<i class="flag gate" data-tip="${t('stage.flag.gate', { name: agentName(n.a) })}">${icon('door')}</i>`
  : s === 'done' ? html`<i class="flag ok" data-tip="${t('stage.flag.done')}">✓</i>` : '';
const errOf = n => n.ids.map(id => by(st, id)).find(x => x.state === 'error')?.error;

const pips = ids => {
  const top = ids.map(id => by(st, id)).filter(s => !ids.includes(s.parent));
  return html`<span class="pips">${top.slice(0, 5).map(s => html`<i class="pip ${s.state}" style="--s:${ST[s.state][1]}"></i>${kids(st, s).filter(k => ids.includes(k.id)).map(k => html`<i class="pip kid ${k.state}" style="--s:${ST[k.state][1]}"></i>`)}`)}${top.length > 5 ? html`<em>+${fmtNum(top.length - 5)}</em>` : ''}</span>`;
};

// 收起来的设备：一张占两格的卡片，里面只有 logo 和框。host 是别的设备那页上，指挥所在那台收成的卡片（不能展开）
function groupHTML(n, k) {
  const s = worst(n.ids.map(id => by(st, id))), L = LINK[n.link], center = k == null, off = !online(st, n.dev);
  const mini = a => {
    const ss = st.S.filter(x => x.dev === n.dev && x.agent === a), s2 = ss.length ? worst(ss) : 'idle', c = st.CONN[n.dev].find(x => x.a === a) || {};
    const leadHere = n.host && isLead(st, a, n.dev);
    const role = n.host ? (leadHere ? t('stage.leader') : a === n.via ? t('stage.group.via') : '') : c.role === 'gate' ? t('stage.group.gate') : '';
    const badge = n.host ? (leadHere ? html`<i class="gdoor glead">${icon('stage')}</i>` : '') : c.role === 'gate' ? html`<i class="gdoor">${icon('door')}</i>` : '';
    const name = agentName(a), state = ST[s2][0];
    const tip = role ? t('stage.group.agentRole', { name, role, state }) : t('stage.group.agent', { name, state });
    return html`<span class="gmini st-${s2}" data-tip="${tip}">${brand(a)}${badge}</span>`;
  };
  return html`<div class="node k-group ${n.host ? 'host' : ''} ${off ? 'offline' : ''} st-${s}" ${center ? raw('data-center') : html`data-k="${k}"`} data-action="go-dev" data-dev="${n.go}" role="button" tabindex="0" aria-label="${t(off ? 'stage.group.offlineAria' : 'stage.group.aria', { name: n.label })}">
    <div class="gcard"><header><span class="gdev">${devIc(st, n.dev)}</span><b data-tip="${n.label}">${n.label}</b><span class="glink" data-tip="${t('common.labelTip', { label: L.label, tip: L.tip })}">${icOf(L)}</span><span class="sp"></span>${off ? html`<i class="flag err" data-tip="${t('common.offline')}">×</i>` : s === 'wait' || s === 'error' ? flagOf(s, n, errOf(n)) : ''}${n.host ? '' : html`<button type="button" class="gx" data-action="open-dev" data-dev="${n.dev}" data-tip="${t('stage.group.expandTip')}" aria-label="${t('stage.group.expand', { name: n.label })}">${icon('unfold')}</button>`}</header>
      <div class="gminis">${n.agents.map(mini)}</div></div></div>`;
}

// 你自己当指挥：中心是那只灰色的像素信鸽（原来停在指挥头上的那只，偶尔低头啄一下），放进卡片里，头上不再另停一只
const youHTML = () => html`<button type="button" class="node k-lead k-you" data-center ${selAttrs({ t: 'you' })} aria-label="${waitAria({ kind: 'you' }, t('stage.you.aria'))}">
    <span class="ava"><span class="youface"><i class="youpet" aria-hidden="true"></i></span></span>
    <span class="nm">${AG.you.name}</span><span class="mdl"><span>${t('stage.you.compose')}</span></span>${waitTag({ kind: 'you' })}</button>`;
function nodeHTML(n, k, sk, multiLead = false) {
  if (n.kind === 'group') return groupHTML(n, k);
  if (n.kind === 'you') return youHTML();
  const s = stateOf(st, n), center = k == null, pose = poseOf(st, n, s);
  const hasArt = Object.hasOwn(Brand().ART || {}, n.a);
  const face = sk && hasArt && !ui.petBad[n.a + ':' + skinName()] ? sk.face(n, s, pose)
    : plainFace(n, pose, ui.petBad);
  const flag = flagOf(s, n, s === 'error' ? errOf(n) : '');
  const away = n.kind === 'relay' || n.remote || (n.remoteOf && n.gate);
  const corner = away ? html`<i class="corner" data-tip="${t('stage.node.atDevice', { name: st.DEV[n.dev].name })}">${devIc(st, n.dev)}</i>` : '';
  const perch = (center || n.kind === 'lead') && !sk ? raw('<i class="perch" aria-hidden="true"></i>') : '';
  return html`<button type="button" class="node k-${n.kind} st-${s} ${n.via ? 'via' : ''} ${n.remoteOf ? 'remote' : ''}" ${center ? raw('data-center') : html`data-k="${k}"`}
      data-agent="${n.a}" ${selAttrs({ t: 'agent', a: n.a, d: n.dev })} aria-label="${waitAria(n, n.label)}">
      <span class="ava">${perch}${face}${flag}${corner}${st.settings.quota === 'always' ? quotaDisc(st, n.a, n.dev || st.home) : ''}</span>
      <span class="node-name"><span class="nm">${n.a === 'dsh' || (n.a === 'claude' && multiLead && n.kind === 'lead') ? SHORT[n.a] : n.label}</span>${multiLead && n.kind === 'lead' ? html`<span class="role">${t('stage.leader')}</span>` : ''}</span>${modelTag(modelOf(st, n))}${pips(n.ids)}${waitTag(n)}
    </button>`;
}
// 派出去还没交回的活：头像下面标“等谁”（短名，等好几家时写家数），悬停列出是哪几件
const nm = a => SHORT[a] || agentName(a);
function waitTag(n) {
  const w = waitingOn(st, n);
  if (!w.length) return '';
  const text = w.length === 1
    ? w[0].n > 1 ? t('stage.wait.agentCount', { name: nm(w[0].a), n: w[0].n }) : t('stage.wait.agent', { name: nm(w[0].a) })
    : t('stage.wait.agents', { n: w.length });
  const tasks = w.flatMap(x => x.titles.map(title => t('stage.wait.taskTitle', { name: agentName(x.a), title: String(title).slice(0, 24) })));
  const tip = t('stage.wait.tip', { tasks: tasks.join(t('stage.wait.separator')) });
  return html`<span class="waitfor" data-tip="${tip}"><i></i><span class="ell">${text}</span></span>`;
}
// 读屏用：在等谁
const waitAria = (n, name) => {
  const w = waitingOn(st, n);
  if (!w.length) return name;
  const tasks = w.map(x => t('stage.wait.taskCount', { name: agentName(x.a), n: x.n }));
  return t('stage.wait.aria', { name, tasks: tasks.join(t('stage.wait.separator')) });
};
const bird = (a, cls, k) => {
  const p = Brand().pigeon(hex(a === 'you' ? 'accent' : a), cls === 'wait' ? 'hover' : 'fly');
  return html`<i class="pg ${cls} route" data-r="${k}" style="--sheet:${p.url};--fw:${p.w * 1.35}px;--fh:${p.h * 1.35}px"></i>`;
};

function pageHTML(p, i, sk) {
  const off = !online(st, p.key), only = PAGES.length === 1, multiLead = p.nodes.some(n => n.kind === 'lead');
  return html`<section class="page ${i === ui.stage.page ? 'on' : ''} ${isPaused(st, p.key) ? 'paused' : ''}" aria-label="${p.title}" data-i="${i}" ${i === ui.stage.page ? '' : raw('inert')}>
    <canvas class="scene" aria-hidden="true"></canvas>
    <div class="stage-meta"><div class="page-title"><span class="g dev">${svg(IC[p.os])}</span><h2 class="ell">${p.title}</h2></div>
      <button class="ghost relayout" type="button" data-action="reset-layout" data-dev="${p.key}" data-tip="${t('stage.layout.resetTip')}" ${hasPins(p.key) ? '' : raw('hidden')}>${icon('undo')}${t('stage.layout.reset')}</button>
      <div class="wire-key" aria-hidden="true"></div>
    </div>
    ${off ? html`<div class="offbar" role="status">${icon('x')}<span>${fill(t('stage.device.offlineNotice'), { heading: html`<b>${t('stage.device.offlineTitle', { name: p.title })}</b>`, reason: t('reason.offline') })}</span><button class="ghost" type="button" data-action="reconnect" data-dev="${p.key}" ${st.mode === 'live' ? html`data-tip="${t('common.reconnectTip')}"` : ''}>${t(st.mode === 'live' ? 'common.reconnect' : 'common.retry')}</button></div>` : ''}
    <div class="map-scroll"><div class="orbit"><svg class="wires" aria-hidden="true"></svg>
      ${nodeHTML(p.center, null, sk, multiLead)}${p.nodes.map((n, k) => nodeHTML(n, k, sk, multiLead))}
    </div></div>
    ${only ? onboardHTML() : ''}</section>`;
}

// 单台设备只显示未完成的连接检查。添加设备统一放在底部标签旁。
function onboardHTML() {
  const S = setupStatus(st);
  if (!S.known || !S.pending) return '';
  return html`<div class="emptyhint onboard" role="status"><b>${t('stage.setup.pendingTitle', { n: S.pending })}</b><small class="mut">${t('stage.setup.pendingDesc')}</small>
    <div class="acts"><button class="btn sm" type="button" data-action="nav" data-v="conn">${icon('conn')}${t('stage.setup.goConn')}</button></div></div>`;
}

// 场景：浅色是白天（太阳、云、偶尔路过的一小群鸽子），深色是夜晚（星星、月亮、偶尔一颗流星）。只在简洁样式里有
function sceneHTML(sk) {
  if (sk || st.settings.scene !== 'on') return '';
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  if (isDark()) {
    const stars = Array.from({ length: 54 }, () => raw(`<i class="star" style="left:${(rnd() * 100).toFixed(1)}%;top:${(rnd() * 82).toFixed(1)}%;--d:${(rnd() * 5).toFixed(2)}s;--sz:${rnd() < .18 ? 3 : 2}px"></i>`));
    return html`<div class="sky night" aria-hidden="true">${stars}<i class="moon"></i><i class="meteor"></i></div>`;
  }
  return raw('<div class="sky day" aria-hidden="true"><i class="sun"></i><i class="cloud c1"></i><i class="cloud c2"></i><i class="cloud c3"></i><i class="flock"><b></b><b></b><b></b><b></b></i></div>');
}
// 场景里用到的几张像素画，颜色读样式表里的 --art-*
const pix = (gr, pal) => { const c = document.createElement('canvas'); c.width = gr[0].length; c.height = gr.length; const x = c.getContext('2d'); gr.forEach((row, y) => [...row].forEach((ch, i) => { if (pal[ch]) { x.fillStyle = pal[ch]; x.fillRect(i, y, 1, 1); } })); return c.toDataURL(); };
const ART = {};
const moonArt = () => ART.moon ??= pix(['....####....', '..###.......', '.###........', '.##.........', '###.........', '###.........', '###.........', '###.........', '.###........', '.####.......', '..######..#.', '....####....'], { '#': hex('art-moon') });
const sunArt = () => ART.sun ??= pix(['......#.......', '..#...#...#...', '...#.....#....', '.....####.....', '....######....', '##.########.##', '...########...', '....######....', '.....####.....', '...#.....#....', '..#...#...#...', '......#.......'], { '#': hex('art-sun') });
const cloudArt = () => ART.cloud ??= pix(['.....####.........', '...########..###..', '.################.', '##################', '.################.'], { '#': hex('art-cloud') });

/* ---------- 排布和连线 ---------- */
function put(G, k) {
  const o = G.b[k]; o.el.style.left = o.x + 'px'; o.el.style.top = o.y + 'px';
  if (k === 0) { G.orbit.style.setProperty('--cx', o.x + 'px'); G.orbit.style.setProperty('--cy', o.y + 'px'); } // 指挥身后那圈光跟着它
}
function layout() {
  $$('.page', root).forEach(pg => {
    const i = +pg.dataset.i, p = PAGES[i], orbit = $('.orbit', pg), scroll = orbit.parentElement;
    if (!scroll.clientWidth || !scroll.clientHeight) return;
    const pref = stagePrefs(st.settings);
    const preset = p.center.kind === 'group' ? 'split' : commandLayout(st.settings);
    const changed = orbit.dataset.layout !== preset;
    orbit.dataset.layout = preset;
    pg.dataset.stroke = stageStroke(st.settings);
    const {icon, x:colDensity, y:rowDensity} = stageSizing(pref);
    const dense = preset !== 'left' && icon <= 64 && (scroll.clientWidth < 610 || pref.cols * 120 > scroll.clientWidth);
    const groupWidth = preset === 'left' ? 184 - 32 * colDensity : dense ? 90 : 112;
    orbit.classList.toggle('dense',dense);
    $('.relayout',pg).hidden = !hasPins(p.key);
    orbit.style.setProperty('--icon', icon + 'px');
    orbit.style.setProperty('--art-scale', icon / 56);
    orbit.style.setProperty('--label-space', (140 - 32 * colDensity) + 'px');
    const all = [p.center, ...p.nodes], els = $$('.node', orbit);
    for (const el of els) if (el.classList.contains('k-group')) {
      el.classList.toggle('compact',preset !== 'left');
      el.style.width = groupWidth + 'px';
    }
    // 同时测指挥、普通节点和设备，预留鸽子和展开设备的标题。上下两行都不能借用对方的高度。
    const maxH = Math.max(...els.map(el => el.offsetHeight));
    const leaders = els.filter(el => el.classList.contains('k-lead'));
    const workers = els.filter(el => !el.classList.contains('k-lead'));
    const workerH = Math.max(54,...workers.map(el => el.offsetHeight));
    const maxW = Math.max(...els.map(el => el.offsetWidth));
    const leads = 1 + p.nodes.filter(n => n.from === -2).length;
    const remote = all.some(n => n.remoteOf);
    const pins = PINS[pinsFor(p.key)] || {};
    const manual = all.some(n => pins[n.key]);
    const spec = { count: all.length, leads, manual, leaves: leavesOf(p),
      cellWidth:maxW + (dense ? 8 : 12), leadWidth:Math.max(0,...leaders.map(el => el.offsetWidth)) + 12,
      leadHeight:maxH + 24,
      cellHeight:(preset === 'left' && !manual ? workerH : maxH) + (remote ? 42 : 18 - 6 * rowDensity) };
    const G = { ...commandGrid(scroll.clientWidth,scroll.clientHeight,pref,spec,all,preset), i,p,orbit,preset };
    if (changed) { scroll.scrollLeft = 0; scroll.scrollTop = 0; }
    orbit.style.width = G.W + 'px'; orbit.style.height = G.H + 'px';
    if (GEO[i]?.orbit === orbit) G.flights = GEO[i].flights;
    const cells = commandCells(G,p,pins,preset);
    G.manual = manual;
    const pad = remote ? 12 : preset === 'left' ? 0 : 5;
    G.b = els.map((el, k) => {
      const { c, span, compact } = cells[k];
      if (el.classList.contains('k-group')) {
        el.classList.toggle('compact', compact);
        el.style.width = (preset === 'left' ? groupWidth : Math.min(218, span * G.cw - (dense ? 7 : 12))) + 'px';
      }
      const [x, y] = cells[k].point || cellXY(G, c, span);
      return { el, c, span, x, y: y + pad, w: el.offsetWidth, h: el.offsetHeight };
    });
    G.oy += pad;
    pg.dataset.grid = `${G.cols}×${G.rows}`;
    GEO[i] = G;
    G.b.forEach((_, k) => put(G, k));
    wire(i);
  });
}

// 箭头指向收件人。进行中和待确认的路线会动，最近完成的保留方向，可派发和跨设备连接单独标示。
function wire(i) {
  const G = GEO[i]; if (!G) return;
  const { p, orbit, z, b, W, H } = G, N = p.nodes, style = st.settings.lines;
  const A = b.map(o => { const av = $('.ava, .gcard', o.el); return { cx: o.x - o.w / 2 + (av.offsetLeft + av.offsetWidth / 2) * z, cy: o.y - o.h / 2 + (av.offsetTop + av.offsetHeight / 2) * z, rx: av.offsetWidth / 2 * z, ry: av.offsetHeight / 2 * z }; });
  const all = [p.center, ...N];
  const focus = all.findIndex(n => selected(n, ui.stage.sel));
  const tracking = focus >= 0 || !!(ui.stage.flow?.id || ui.stage.flow?.chain);
  const routes = stageRoutes(st, p, focus, tracking ? flow?.chain?.rows : [], tracking ? flow?.event : null);
  const {wires:R,junction} = commandWires(all,A,b,routes,{
    layout:G.preset,style,focus,selected:tracking && flow?.step?.id,
    manual:G.manual || orbit.classList.contains('dragging'),height:H,
  });
  const wires = $('svg.wires', orbit);
  wires.setAttribute('viewBox', `0 0 ${W} ${H}`);
  wires.setAttribute('class', `wires ${style === 'pixel' ? 'px' : style === 'direct' ? 'direct' : 'arc'}`);
  const color = a => hex(a === 'you' ? 'accent' : a);
  wires.innerHTML = String(html`<defs>${R.map((r, j) => {
    const [x1, y1, x2, y2] = r.g;
    return html`<marker id="end${i}-${j}" viewBox="0 0 8 8" refX="6.8" refY="4" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto"><polygon points="0,0 8,4 0,8 2,4" fill="${r.state === 'available' ? color(r.from) : r.state === 'return' ? hex('ok') : color(r.to)}"/></marker>
      <linearGradient id="rg${i}-${j}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${color(r.from)}"/><stop offset="1" stop-color="${color(r.state === 'available' ? r.from : r.to)}"/></linearGradient>`;
  })}</defs>${R.map((r,j) => html`<path data-r="${j}" data-from="${r.from}" data-to="${r.stem ? 'junction' : r.to}" data-t="${r.task || ''}" marker-end="${!r.stem && (!r.peer || tracking) && !['wait','queued','bridge'].includes(r.state) ? `url(#end${i}-${j})` : 'none'}" class="route ${r.neutral ? 'peer' : r.state} ${r.stem ? 'stem' : ''} ${r.a === focus || r.b === focus ? 'focused' : ''}" style="stroke:url(#rg${i}-${j})" d="${r.d}"/>`)}
    ${junction ? html`<circle class="junction" cx="${junction[0]}" cy="${junction[1]}" r="4"/>` : ''}`);
  const key = $('.wire-key', orbit.closest('.page'));
  const legend = ['live','wait','queued','return','recent','available','bridge'].filter(state => R.some(r => !r.neutral && r.state === state));
  const keyHTML = String(html`${legend.map(state => html`<span><i class="${state}"></i>${t(state === 'queued' ? 'task.queued' : state === 'live' ? 'grid.active' : 'grid.' + state)}</span>`)}`);
  if (key.innerHTML !== keyHTML) key.innerHTML = keyHTML;
  // 动画只标记当前路径上已经发出的任务。同一路段合用一只信鸽。
  const flown = new Set();
  const flights = R.map((r, j) => {
    if (r.stem || r.state !== 'live' || (tracking && flow?.chain && !flow.chain.rows.some(row => row.id === r.task))) return '';
    // 两个贴近的头像之间只保留线条动画，避免信鸽遮住交回箭头。
    const [x1,y1,x2,y2] = r.g;
    const [sx,sy] = r.birdStart || [x1,y1];
    if (Math.hypot(x1-sx,y1-sy) + Math.hypot(x2-x1,y2-y1) < 96) return '';
    const key = r.hops.slice(0, 2).join('/');
    if (flown.has(key)) return '';
    flown.add(key);
    return String(bird(r.from, r.state, j));
  }).join('');
  if (G.flights !== flights) {
    $$('.pg', orbit).forEach(el => el.remove());
    wires.insertAdjacentHTML('afterend', flights);
    G.flights = flights;
  }
  $$('.pg', orbit).forEach(el => {
    const k = +el.dataset.r, P = R[k];
    el.style.offsetPath = `path("${P.birdPath || P.d}")`;
    if (!el.style.animationDelay) el.style.animationDelay = `-${(k * 1.31) % 4}s`;
    el.classList.toggle('flip', P.left);
    el.classList.toggle('focused', P.a === focus || P.b === focus);
  });
  // 展开的远程设备：在它的几个 agent 身后铺一块底，标出是哪台电脑，右上角的按钮收起
  $$('.devzone', orbit).forEach(el => el.remove());
  for (const [od, os] of deviceZones(b, all)) {
    const pad = 6 * z, x1 = Math.min(...os.map(o => o.x - o.w / 2)) - pad, x2 = Math.max(...os.map(o => o.x + o.w / 2)) + pad;
    const y1 = Math.min(...os.map(o => o.y - o.h / 2)) - pad - 26, y2 = Math.max(...os.map(o => o.y + o.h / 2)) + pad;
    const el = document.createElement('div'); el.className = 'devzone';
    el.style.cssText = `left:${x1}px;top:${y1}px;width:${x2 - x1}px;height:${y2 - y1}px`;
    el.innerHTML = String(html`<header><span class="gdev">${devIc(st, od)}</span><b>${st.DEV[od].name}</b><button type="button" class="gx" data-action="fold-dev" data-dev="${od}" aria-label="${t('flow.switchDevice', { name: st.DEV[od].name })}" data-tip="${t('common.collapse')}">${icon('fold')}</button></header>`);
    orbit.insertBefore(el, wires);
  }
  // 点路径上的某一步时，对应发件与收件头像同时标出。回复沿原路返回。
  const ids = new Set(tracking ? flow?.chain?.rows.map(r => r.id) : []);
  for (const path of $$('path[data-t]', wires)) {
    path.classList.toggle('in-flow', ids.has(path.dataset.t));
    path.classList.toggle('hot', tracking && !!flow?.step && path.dataset.t === flow.step.id);
  }
  for (let k = 0; k < b.length; k++) {
    const row = tracking && flow?.step;
    b[k].el.classList.toggle('in-step', !!row && (nodeOf(p,row.from.id) === k || nodeOf(p,row.to.id) === k));
  }
}

/* ---------- 实验样式的画布：逐帧画头像、画背景 ---------- */
let anim = [], tickN = 0;
if (!reduce) whileVisible(() => { tickN++; anim.forEach(a => { const ev = a.every || 3; if (tickN % ev === 0) a.draw(Math.floor(tickN / ev)); }); }, 160);
function paintScene(sk) {
  const view = $('.pager-view', root);
  anim = sk && view ? sk.paint(view, { hex, isDark }) : [];
  anim.forEach(a => a.draw(0));
}
// 背景要等节点排好再画，地毯得对准指挥的位置。简洁样式：指挥头上那只鸽子、天上的云和月亮太阳，都用 CSS 变量传给样式表
function paintBg(sk) {
  const view = $('.pager-view', root);
  if (!view) return;
  const rest = Brand().pigeon(hex('bird-rest'), 'rest');
  view.style.setProperty('--rest', rest.url); view.style.setProperty('--rw', rest.w * 1.6 + 'px'); view.style.setProperty('--rh', rest.h * 1.6 + 'px');
  view.style.setProperty('--cloud', `url(${cloudArt()})`);
  view.style.setProperty('--moon', `url(${moonArt()})`); view.style.setProperty('--sun', `url(${sunArt()})`);
  view.style.setProperty('--bird', Brand().pigeon(hex('bird-far'), 'far').url);
  if (sk) sk.bg(view, { hex, isDark });
}

/* ---------- 拖动节点：显出网格，松手吸附到最近的空格 ---------- */
let drag = null, swallowClick = false, redrawLater = false; // 按着节点时数据变了：先不重画（会换掉正按着的节点），松手后画一次
let laterT = 0;
const DRAG_START = 5; // 按下后挪过这么多像素才算拖，不然是点击
const STUCK = 10000; // 按着这么久没动、数据又在等着重画：当成松手那一下丢了
// 按着节点时要重画：记下来，松手后画；松手那一下丢了也不会一直不画（定时看一眼）
function deferDraw() {
  redrawLater = true;
  if (!laterT) laterT = setTimeout(checkLater, STUCK);
}
function checkLater() {
  laterT = 0;
  if (!redrawLater) return;
  if (drag && performance.now() - drag.t < STUCK) { laterT = setTimeout(checkLater, STUCK); return; }
  if (drag) dragLost(true); else undefer();
}
// 收不到松手（窗口外松开、切走、系统打断）：拖开了的放回原处（cancel）或落到目标格；还没拖开的就当没按
function dragLost(cancel) {
  if (!drag) return;
  const on = drag.on;
  if (on) dragEnd(cancel); // 滑到位后自己会补画
  drag = null;
  if (!on) setTimeout(undefer, 0);
}
function takenBy(G, skip) {
  const t = new Set();
  G.b.forEach((o, k) => { if (k !== skip) cellsOf(o.c, o.span).forEach(q => t.add(q)); });
  return t;
}
function dragBegin() {
  const { G, node } = drag;
  drag.on = true;
  showNodeTip(null);
  G.orbit.classList.add('dragging'); node.classList.add('lifting');
  const layer = document.createElement('div'); layer.className = 'gridlayer'; layer.setAttribute('aria-hidden', 'true');
  const taken = takenBy(G, drag.k);
  let dots = '';
  for (let c = 0; c < G.cols; c++) for (let r = 0; r < G.rows; r++) {
    const [x, y] = cellXY(G, [c, r]);
    dots += `<i class="${taken.has(`${c},${r}`) ? 'full' : ''}" style="left:${x}px;top:${y}px"></i>`;
  }
  layer.innerHTML = dots + '<b class="gtarget"></b>';
  G.orbit.insertBefore(layer, G.orbit.firstChild);
  drag.layer = layer;
}
// 松手会落到哪一格：拖到的位置最近的格子，被占了就找最近的空格
function dragTarget() {
  const { G, o } = drag;
  return freeCell(G, nearestCell(G, o.x, o.y, o.span), takenBy(G, drag.k), o.span) || o.c;
}
function dragShowTarget() {
  const { G, o, layer } = drag, c = dragTarget(), [x, y] = cellXY(G, c, o.span), tg = $('.gtarget', layer);
  tg.style.cssText = `left:${x}px;top:${y}px;width:${o.span * G.cw - 10 * G.z}px;height:${G.ch - 10 * G.z}px`;
}
// 节点从当前位置滑到 (x, y)，连线跟着走
function glide(G, i, k, x, y, done) {
  const o = G.b[k], x0 = o.x, y0 = o.y, t0 = performance.now(), dur = reduce ? 0 : 220;
  const step = now => {
    const t = dur ? Math.min(1, (now - t0) / dur) : 1, e = 1 - Math.pow(1 - t, 3);
    o.x = x0 + (x - x0) * e; o.y = y0 + (y - y0) * e; put(G, k); wire(i);
    if (t < 1) requestAnimationFrame(step); else done?.();
  };
  requestAnimationFrame(step);
}
function dragEnd(cancel) {
  const { G, i, k, o, node, layer, home } = drag, p = G.p;
  const c = cancel ? home : dragTarget(), [x, y] = cancel ? drag.origin : cellXY(G, c, o.span);
  o.c = c;
  layer.remove(); G.orbit.classList.remove('dragging');
  glide(G, i, k, x, y, () => { node.classList.remove('lifting'); undefer(); if (root && !cancel) relayout(); });
  if (cancel) return;
  const n = k === 0 ? p.center : p.nodes[k - 1];
  G.manual = true;
  (PINS[pinsFor(p.key)] ??= {})[n.key] = saveCell(G, c);
  savePins();
  $(`.page[data-i="${i}"] .relayout`, root)?.removeAttribute('hidden');
}
function dragDown(e) {
  if (e.button !== 0) return;
  if (drag) { dragLost(true); return; } // 上一次的松手没收到
  const node = e.target.closest('.orbit .node');
  if (!node || e.target.closest('.gx')) return;
  const i = +node.closest('.page').dataset.i, G = GEO[i];
  if (!G || i !== ui.stage.page) return;
  const k = node.hasAttribute('data-center') ? 0 : +node.dataset.k + 1, o = G.b[k], r = G.orbit.getBoundingClientRect();
  drag = { i, k, G, o, node, id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: o.x - (e.clientX - r.left), oy: o.y - (e.clientY - r.top), r, on: false, home: o.c, origin:[o.x,o.y], t: performance.now() };
}
function dragMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  if (e.buttons === 0) { dragLost(false); return; } // 已经松开了，松手那一下没收到：落到目标格
  drag.t = performance.now();
  if (!drag.on) { if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < DRAG_START) return; dragBegin(); }
  const { G, o, r } = drag;
  o.x = Math.max(o.w / 2, Math.min(G.W - o.w / 2, e.clientX - r.left + drag.ox));
  o.y = Math.max(o.h / 2, Math.min(G.H - o.h / 2, e.clientY - r.top + drag.oy));
  put(G, drag.k); wire(drag.i); dragShowTarget();
  e.preventDefault();
}
function dragUp(e) {
  if (!drag || e.pointerId !== drag.id) return;
  if (drag.on) { dragEnd(e.type === 'pointercancel'); swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); }
  else setTimeout(undefer, 0); // 没拖开的是点击：等点击处理完再重画
  drag = null;
}
const undefer = () => { if (redrawLater && !drag) { redrawLater = false; clearTimeout(laterT); laterT = 0; drawView(); } };

/* ---------- 悬停提示：在做什么、模型、订阅额度、今天接了几件 ---------- */
const modelSummary = (model, think) => TH[think] ? t('common.modelThinking', { model, effort: TH[think][0] }) : model;
function tipInfo(n) {
  if (n.kind === 'group' || n.kind === 'you') return '';
  const q = st.SUB[`${n.a}@${n.dev}`], m = modelOf(st, n), c = (st.CONN[n.dev] || []).find(x => x.a === n.a), rows = [];
  const err = n.ids.map(id => by(st, id)).find(x => x.state === 'error'), act = n.ids.map(id => by(st, id)).find(x => x.state === 'run' && x.activity);
  if (err) rows.push([t('state.error'), err.error || t('stage.error.details'), 'warn'], ['', t('stage.error.retryTip'), 'mut']);
  if (act) rows.push([t('stage.tip.activity'), ACT[act.activity] || t('state.run')]);
  const today = st.T.filter(t => n.ids.includes(t.to)).length;
  if (m && m.m) rows.push([t('common.model'), modelSummary(m.m, m.t)]);
  if (q && q.left != null) {
    rows.push([t('common.quota'), html`<span class="qbar" style="--q:${q.left}%;--qc:${qc(q.left)}"><i></i></span>${t('stage.quota.remaining', { window: q.win, percent: q.left })}`]);
    rows.push(['', t(q.more ? 'stage.quota.planResetMore' : 'stage.quota.planReset', { plan: q.plan, reset: rst(q), more: q.more }), 'mut']);
    if (q.left < st.LOW) rows.push(['', t('stage.quota.low', { percent: st.LOW }), 'warn']);
  } else if (q && q.bal != null) {
    rows.push([t('common.quota'), t('stage.quota.balance', { balance: q.bal }), q.warn ? 'warn' : '']);
    rows.push(['', q.more ? t('stage.quota.planMore', { plan: q.plan, more: q.more }) : q.plan, 'mut']);
  } else if (q) rows.push([t('common.quota'), q.why, 'mut']);
  else if (c) rows.push([t('common.quota'), t('common.noSubscription'), 'mut']);
  if (q && q.src) rows.push(['', t('stage.quota.magpie', { time: st.MPQ.at }), 'mut']);
  else if ((q || c) && st.mode !== 'live' && st.MPQ.state !== 'demo') rows.push(['', t(st.MPQ.state === 'off' ? 'stage.quota.demoOffline' : 'stage.quota.demo'), 'mut']);
  if (today) rows.push([t('common.today'), t('stage.tip.received', { n: today })]);
  if (isPaused(st, n.dev)) rows.push(['', t('stage.tip.paused'), 'warn']);
  return rows.length ? html`<dl class="tipinfo">${rows.map(([t, v, k]) => html`<dt>${t}</dt><dd class="${k || ''}">${v}</dd>`)}</dl>` : '';
}
let tipFor = null;
function showNodeTip(node) {
  tipFor = node;
  const tip = $('#tip', root); if (!tip) return;
  if (!node) return tip.classList.remove('on');
  const p = PAGES[ui.stage.page], n = node.hasAttribute('data-center') ? p.center : p.nodes[+node.dataset.k];
  if (!n) return;
  const ss = n.ids.map(id => by(st, id)).slice(0, 5), here = st.DEV[p.key];
  let sub;
  if (n.kind === 'you') sub = t('stage.tip.you');
  else if (n.host) {
    const where = t(isYou(st) ? 'stage.tip.hostYou' : 'stage.tip.hostLeader');
    sub = n.via ? t('stage.tip.hostVia', { where, agent: agentName(n.via), device: here.name })
      : here.link === 'magpie' ? t('stage.tip.hostMagpie', { where, device: here.name }) : t('stage.tip.host', { where });
  } else if (n.kind === 'group') sub = t('stage.tip.group', { link: LINK[n.link].label });
  else {
    const device = st.DEV[n.dev].name;
    sub = n.kind === 'relay' ? t('stage.tip.relay', { device })
      : n.via ? t('stage.tip.via', { device, agent: agentName(n.via) })
      : n.kind === 'lead' ? t('stage.tip.leader', { device }) : device;
  }
  patch(tip, html`<b>${n.kind === 'group' ? st.DEV[n.dev].name : agentName(n.a)}</b><small>${sub}</small>${tipInfo(n)}
    ${ss.map(s => html`<div class="${s.parent ? 'kid' : ''}"><i class="dot ${s.state}" style="--s:${ST[s.state][1]}"></i><span>${s.title}</span></div>`)}${n.ids.length > 5 ? html`<div class="mut">${t('stage.tip.more', { n: n.ids.length - 5 })}</div>` : ''}`);
  const v = $('.pager-view', root).getBoundingClientRect(), r = $('.ava, .gcard', node).getBoundingClientRect();
  tip.classList.add('on');
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = r.left - v.left + r.width / 2 - tw / 2, y = r.top - v.top - th - 12;
  if (y < 6) y = r.bottom - v.top + 12;
  tip.style.left = Math.max(6, Math.min(v.width - tw - 6, x)) + 'px'; tip.style.top = y + 'px';
}

/* ---------- 右侧详情 ---------- */
function drawInsp() {
  drawStageInspector({ st, ui, root, store, pages: PAGES, flow });
}
// 节点上的选中框
const selected = (n, sel) => sel.t !== 'overview' && n.kind !== 'group' && (sel.t === 'session' ? n.ids.includes(sel.id)
  : sel.t === 'you' ? n.kind === 'you' : n.a === sel.a && n.dev === sel.d);
const mark = () => $$('.page', root).forEach(pg => {
  const p = PAGES[+pg.dataset.i];
  if (!p) return;
  const nodes = [p.center, ...p.nodes];
  $$('.orbit .node', pg).forEach((el, k) => {
    if (el.dataset.action === 'select') el.setAttribute('aria-pressed', selected(nodes[k], ui.stage.sel));
  });
});

/* ---------- 页面的几块 ---------- */
const panelVisible = () => window.innerWidth > 820 ? ui.stage.insp : !!root?.querySelector('#stage-wrap.open');
function syncPanel() {
  const toggle = root && $('[data-action="toggle-insp"]',root);
  if (!toggle) return;
  const open = panelVisible();
  toggle.setAttribute('aria-expanded', String(open));
  toggle.dataset.tip = t(open ? 'stage.insp.close' : 'stage.insp.open');
  toggle.setAttribute('aria-label', toggle.dataset.tip);
}
const headHTML = () => html`<div class="head" data-part="head"><h1>${t('nav.stage')}</h1>${stageOverview(st, PAGES[ui.stage.page]?.key || st.home)}<span class="sp"></span>
    <details class="stage-options">
      <summary class="ghost">${icon('grid')}<span>${t('grid.layout')}</span></summary>
      <div class="grid-pop"><strong>${t('grid.options')}</strong>${gridFields(st.settings,{menu:true})}<p>${t('grid.help')}</p></div>
    </details>
    <button class="ghost pausebtn ${st.paused.all ? 'on' : ''}" type="button" data-action="pause" data-tip="${t(st.paused.all ? 'stage.pause.resumeTip' : 'stage.pause.allTip')}">${icon(st.paused.all ? 'play' : 'pause')}${t(st.paused.all ? 'common.resume' : 'common.pauseAll')}</button>
    <button class="btn" type="button" data-action="compose">${icon('send')}${t('common.assign')}</button>
    <button class="ghost icon-btn" type="button" data-action="toggle-insp" aria-controls="insp" aria-expanded="${bool(panelVisible())}" aria-label="${t(panelVisible() ? 'stage.insp.close' : 'stage.insp.open')}" data-tip="${t(panelVisible() ? 'stage.insp.close' : 'stage.insp.open')}">${icon('panelRight')}</button></div>`;
// 没装 Node 或太旧：派活全靠它，没有它派出去的活不会动，在舞台顶上一直提醒，点了去接入页
const nodebarHTML = () => {
  const n = st.SETUP ? nodeState(st.SETUP) : 'ok';
  return n === 'ok' ? html`<div data-part="nodebar" hidden></div>`
    : html`<div class="pausebar nodebar" data-part="nodebar" role="alert">${icon('x')}<span>${fill(t('stage.setup.nodeBar'), { heading: html`<b>${t(n === 'old' ? 'stage.setup.nodeOld' : 'stage.setup.nodeMissing')}</b>` })}</span><button class="btn sm" type="button" data-action="nav" data-v="conn">${t('stage.setup.fixNode')}</button></div>`;
};
const pausebarHTML = () => st.paused.all
  ? html`<div class="pausebar" data-part="pausebar">${icon('pause')}<span>${fill(t('stage.pause.notice'), { heading: html`<b>${t('ear.paused')}</b>` })}</span><button class="ghost" type="button" data-action="pause">${t('common.resume')}</button></div>`
  : html`<div data-part="pausebar" hidden></div>`;
const pagerbarHTML = () => html`<div class="pagerbar" data-part="pagerbar">
    ${PAGES.map((p, i) => { const w = pageSessions(st, p).filter(s => s.state === 'wait').length;
      return html`<button class="ptab" type="button" data-action="page" data-i="${i}" aria-pressed="${bool(i === ui.stage.page)}" data-tip="${t('stage.pager.rename')}"><span class="g sm dev">${svg(IC[p.os])}</span><span>${p.title}</span>${!st.paused.all && st.paused.dev[p.key] ? html`<i class="ppause" data-tip="${t('stage.pager.paused')}">${icon('pause')}</i>` : ''}${w ? html`<i class="flag wait">${fmtNum(w)}</i>` : ''}</button>`; })}
    <button class="ptab add" type="button" data-action="adddev" aria-label="${t('common.addDevice')}" data-tip="${t(PAGES.length === 1 ? 'stage.device.only' : 'common.addDevice')}">${icon('plus')}</button></div>`;

// 翻页：只挪轨道、换选中的标签，不重画
function drawOverview() {
  const device = PAGES[ui.stage.page]?.key || st.home;
  mpart(root, 'stage-overview', stageOverview(st, device));
}
function slide() {
  const i = ui.stage.page, track = $('#track', root);
  if (!track) return;
  track.style.transform = `translateX(${-i * 100}%)`;
  $$('.page', root).forEach((p, j) => { p.classList.toggle('on', j === i); p.toggleAttribute('inert', j !== i); });
  $$('.ptab[data-i]', root).forEach((b, j) => b.setAttribute('aria-pressed', j === i));
  drawOverview();
}
// 舞台整个重画：页、节点、连线、场景
function drawView() {
  if (!root) return;
  if (drag) { deferDraw(); return; } // 按着节点（拖开了或者还没拖开）：松手后再画
  const sk = skinNow();
  if (sk === undefined) return; // 实验样式还在加载，加载完会再叫一次
  const scrolls = $$('.map-scroll', root).map(el => [el.scrollLeft, el.scrollTop]);
  PAGES = pagesOf(st);
  if (ui.stage.page > PAGES.length - 1) store.set('ui.stage.page', PAGES.length - 1, true);
  showNodeTip(null);
  part(root, 'view', html`<div class="pager-view" data-part="view" data-skin="${sk ? skinName() : 'plain'}" ${st.paused.all ? raw('data-paused') : ''}>${sceneHTML(sk)}<div class="track" id="track">${PAGES.map((p, i) => pageHTML(p, i, sk))}</div><div class="tip" id="tip" role="tooltip"></div></div>`);
  part(root, 'pagerbar', pagerbarHTML());
  mark(); paintScene(sk); layout(); slide(); paintBg(sk);
  $$('.map-scroll', root).forEach((el,i) => { if (scrolls[i]) el.scrollTo(...scrolls[i]); });
}
// 舞台大小变了（窗口缩放、暂停横幅出现或收起）：节点重新排、连线重画，不重建
function relayout() {
  if (drag) { deferDraw(); return; }
  const sk = skinNow();
  if (sk === undefined || !$('#track', root)) return;
  paintScene(sk); layout(); paintBg(sk);
}
// 暂停：更新页头、横幅、标签和地图上的开关，不重画舞台
function drawPause() {
  part(root, 'head', headHTML());
  part(root, 'pausebar', pausebarHTML());
  part(root, 'pagerbar', pagerbarHTML());
  const view = $('.pager-view', root);
  view?.toggleAttribute('data-paused', st.paused.all);
  $$('.page', root).forEach((pg, i) => pg.classList.toggle('paused', !!PAGES[i] && isPaused(st, PAGES[i].key)));
  relayout(); drawOverview();
}

// 舞台要不要整个重画
const VIEW_TOPICS = ['DEV', 'CONN', 'lead', 'S', 'T', 'SETUP', 'ui.open', 'art', 'settings.theme', 'settings.palette', 'settings.scene', 'settings.skin', 'settings.quota'];

export function mountStage(main) {
  root = main; redrawLater = false;
  patch(main, html`${headHTML()}
    <div class="stage-wrap ${ui.stage.insp ? '' : 'insp-fold'}" id="stage-wrap"><div class="stage-col">
      ${nodebarHTML()}
      ${pausebarHTML()}
      <div class="stage-map"><div class="pager-view" data-part="view"></div></div>
      <div data-part="pagerbar"></div>
    </div><aside class="insp" id="insp" aria-label="${t('stage.insp.selection')}"></aside>
    <div id="stage-grip" role="separator" tabindex="0" aria-orientation="vertical" aria-controls="insp" aria-valuemin="0"
         aria-label="${t('flow.resize')}" data-tip="${t('flow.resizeTip')}"></div></div>`);
  splitter = mountStageSplit(main, store, syncPanel);
  const missingFace = e => {
    if (!e.target.matches?.('.node .clawd img, .node .chibi img')) return;
    const a = e.target.closest('.node').dataset.agent;
    const key = e.target.closest('.chibi') ? a + ':' + skinName() : a;
    if (a && !ui.petBad[key]) store.markPetBad(key);
  };
  main.addEventListener('error', missingFace, true);
  flow = stageFlow(st, ui.stage.sel, ui.stage.flow);
  drawView(); drawInsp();
  const closeGrid = e => {
    const wrap = $('#stage-wrap.open',main);
    if (wrap && window.innerWidth <= 820 && e.type === 'pointerdown' &&
      !e.target.closest('#insp, #stage-grip, .node, [data-action="toggle-insp"], .stage-overview')) {
      wrap.classList.remove('open');
      splitter?.sync();
    }
    for (const menu of $$('.stage-options[open],.so-filter[open],.si-options[open]', main)) {
      if (e.key === 'Escape') { menu.open = false; $('summary', menu).focus(); e.stopPropagation(); }
      else if (!e.key && !menu.contains(e.target)) menu.open = false;
    }
  };
  document.addEventListener('pointerdown', closeGrid, true);
  document.addEventListener('focusin', closeGrid, true);
  document.addEventListener('keydown', closeGrid, true);
  const offs = [
    store.on(['ui.stage.sel','ui.stage.flow','T','S','TRAIL','Q','DEV','CONN','lead'], () => {
      flow = stageFlow(st, ui.stage.sel, ui.stage.flow);
      mark(); drawInsp();
    }),
    store.on(VIEW_TOPICS.concat('SUB'), changed => {
      if (store.touched(changed, ...VIEW_TOPICS) || st.settings.quota === 'always') drawView();
    }),
    store.on(['settings.stageLayout','settings.stageCols','settings.stageRows','settings.stageIcon','settings.lines','settings.stageStroke'], () => {
      const menu = $('.stage-options .grid-fields', main);
      if (menu) mpart(main, 'stage-grid', gridFields(st.settings,{menu:true}));
      relayout();
    }),
    store.on(['paused'], drawPause),
    store.on(['SETUP'], () => { part(main, 'nodebar', nodebarHTML()); relayout(); }),
    store.on(['ui.stage.page'], slide),
    store.on(['ui.stage.sel','ui.stage.flow','Q'], () => { if (GEO[ui.stage.page]) wire(ui.stage.page); }),
    store.on(['Q'], drawOverview),
    store.on(['ui.stage.insp'], () => {
      $('#stage-wrap', main)?.classList.toggle('insp-fold', !ui.stage.insp);
      part(main, 'head', headHTML());
    }),
  ];
  // 右栏收起/展开会让 .pager-view 宽度变化，跟着重排节点与连线
  let rRaf = 0;
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(rRaf);
    rRaf = requestAnimationFrame(() => { if (root) relayout(); });
  });
  // 观察不会随 drawView 替换的容器。进度区展开也会改变网格可用高度。
  ro.observe($('.stage-map', main));
  // 悬停节点出提示；悬停在带小说明的元素上时让给小说明
  const scrollMap = e => { if (e.target.matches?.('.map-scroll')) showNodeTip(null); };
  main.addEventListener('scroll', scrollMap, true);
  const over = e => {
    const t = e.target.closest('[data-tip]'), n = t ? null : e.target.closest('.orbit .node');
    if (n !== tipFor) showNodeTip(n);
  };
  const fin = e => { if (e.target.matches?.('.orbit .node')) showNodeTip(e.target); };
  const fout = e => { if (e.target.matches?.('.orbit .node')) showNodeTip(null); };
  let rz;
  const resize = () => { splitter?.sync(); clearTimeout(rz); rz = setTimeout(() => { if (root) relayout(); }, 150); };
  main.addEventListener('mouseover', over); main.addEventListener('focusin', fin); main.addEventListener('focusout', fout);
  addEventListener('resize', resize);
  // 拖节点：拖完松手的那一下不算点击；Esc 放回原处
  const noClick = e => {
    if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); return; }
    const target = e.target;
    if (target.closest('button, select, input, a, label, summary, details, #insp, #stage-grip, [data-action]')) return;
    if (target.closest('.stage-wrap, .head') && (ui.stage.sel.t !== 'overview' || ui.stage.flow?.id || ui.stage.flow?.chain)) {
      store.select({ t:'overview' });
      showNodeTip(null);
    }
  };
  const esc = e => { if (e.key === 'Escape' && drag?.on) { dragEnd(true); drag = null; e.stopPropagation(); } };
  // 窗口失焦、切到后台：收不到松手了，拖着的放回原处
  const lost = e => { if (e.type === 'blur' ? e.target === window : document.hidden) dragLost(true); };
  main.addEventListener('pointerdown', dragDown); addEventListener('pointermove', dragMove); addEventListener('pointerup', dragUp); addEventListener('pointercancel', dragUp);
  addEventListener('blur', lost); document.addEventListener('visibilitychange', lost);
  main.addEventListener('click', noClick, true); addEventListener('keydown', esc, true);
  return () => {
    main.removeEventListener('scroll', scrollMap, true);
    main.removeEventListener('error', missingFace, true);
    document.removeEventListener('pointerdown', closeGrid, true);
    document.removeEventListener('focusin', closeGrid, true);
    document.removeEventListener('keydown', closeGrid, true);
    splitter.stop(); splitter = null;
    offs.forEach(f => f());
    cancelAnimationFrame(rRaf); ro.disconnect();
    main.removeEventListener('mouseover', over); main.removeEventListener('focusin', fin); main.removeEventListener('focusout', fout);
    removeEventListener('resize', resize);
    main.removeEventListener('pointerdown', dragDown); removeEventListener('pointermove', dragMove); removeEventListener('pointerup', dragUp); removeEventListener('pointercancel', dragUp);
    removeEventListener('blur', lost); document.removeEventListener('visibilitychange', lost);
    main.removeEventListener('click', noClick, true); removeEventListener('keydown', esc, true);
    drag = null; redrawLater = false; clearTimeout(laterT); laterT = 0;
    GEO.length = 0; PAGES = []; flow = null; anim = []; root = null; tipFor = null;
  };
}

// 只做一次：注册动作、按键、预加载宠物、计时与过程轮询
export function initStage(s) {
  store = s; st = s.state; ui = st.ui;
  initStageGrid(store);
  if (st.SETUP?.capabilities?.localPet === false) store.markPetBad('codex');
  else preloadPets(a => store.markPetBad(a));
  whileVisible(() => {
    if (!root || st.mode !== 'live' || !store.loadTrail) return;
    for (const r of activeRelaysOf(st, { trail: st.TRAIL || {} }).slice(0, 4)) {
      if (r.phase === 'run') store.loadTrail(r.t.id);
    }
  }, 3000);
  const pages = () => PAGES.length || 1;
  const showPanel = () => {
    if (window.innerWidth > 820 && !ui.stage.insp) store.toggleStageInsp(true);
    if (window.innerWidth <= 820) $('#stage-wrap')?.classList.add('open');
    splitter?.sync();
    showNodeTip(null);
  };
  registerAll({
    'stage-queue': ({ d,el }) => {
      const i = st.Q.findIndex(q => q.id === d.id);
      el.closest('.so-filter').open = false;
      if (i < 0) return;
      if (st.mode === 'live') after(store.openQueue(d.id));
      else { store.hudSel(i); store.hud('confirm'); }
    },
    'stage-track': ({ d,el }) => {
      const task = st.T.find(x => x.id === d.id);
      if (!task) return;
      const s = by(st,task.to);
      el.closest('.so-filter').open = false;
      if (!s) return;
      store.select(s.id === 'you' ? { t:'you' } : { t:'agent',a:s.agent,d:s.dev }, { id: task.id, reply: task.state === 'home' });
      showPanel();
    },
    select: ({ d }) => {
      store.select(selOf(d));
      showPanel();
    },
    'toggle-insp': () => {
      if (window.innerWidth <= 820) $('#stage-wrap')?.classList.toggle('open');
      else store.toggleStageInsp();
      splitter?.sync();
    },
    // 底部的设备标签：点一下翻过去，双击改名
    page: [({ d, el, type }) => { if (type === 'dblclick') { if (PAGES[+d.i]) startRename(store, PAGES[+d.i].key, el); } else store.setPage(+d.i); }, 'click', 'dblclick'],
    step: ({ d }) => store.setPage((ui.stage.page + +d.n + pages()) % pages()),
    'go-dev': ({ d }) => { const i = PAGES.findIndex(p => p.key === d.dev); if (i >= 0) store.setPage(i); },
    'open-dev': ({ d }) => store.setOpen(d.dev, true),
    'fold-dev': ({ d }) => store.setOpen(d.dev, false),
    // 清掉拖过的位置：按默认重新排，每个节点从原处滑到新格子
    'reset-layout': ({ d }) => {
      delete PINS[pinsFor(d.dev)]; savePins();
      const i = PAGES.findIndex(p => p.key === d.dev), old = GEO[i]?.b.map(o => [o.x, o.y]);
      relayout();
      const G = GEO[i];
      if (old && G && old.length === G.b.length) G.b.forEach((o, k) => { const [x, y] = [o.x, o.y]; [o.x, o.y] = old[k]; glide(G, i, k, x, y); });
      $$(`.relayout[data-dev="${CSS.escape(d.dev)}"]`, root).forEach(b => { b.hidden = true; });
    },
    // 设 / 取消指挥：和接入页的同一把锁，结果回来前再点不算
    lead: guard(({ d }) => after(store.toggleLead(d.a, d.dev), r => { if (r && r.ok) toast(t(r.on ? 'stage.insp.leaderSet' : 'stage.insp.leaderUnset', { name: agentName(d.a), device: shortDev(st, d.dev, true) })); }), ({ d }) => `toggle-lead:${d.a}@${d.dev || ''}:`),
    'retry-session': guard(({ d }) => after(store.retrySession(d.id), ok => toast(t(ok ? 'stage.error.retried' : 'stage.error.retryFailed')))),
  });
  // 左右方向键翻页
  onKey(e => {
    if (!root || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return false;
    if (e.key === 'Escape' && !drag && !e.target.closest('details, #insp, #stage-grip')) {
      store.select({t:'overview'});
      $('#stage-wrap.open',root)?.classList.remove('open');
      splitter?.sync(); return true;
    }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return false;
    store.setPage((ui.stage.page + (e.key === 'ArrowRight' ? 1 : -1) + pages()) % pages());
    return true;
  });
}
