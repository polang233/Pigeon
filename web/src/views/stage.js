// 指挥台：一台设备一页，底部翻页。画面只放身份和状态：会动的形象、名字、模型、一排小圆点（每个点是一个对话）。
// 在做什么留给悬停提示、右侧详情和底部轮播。任务是沿着连线飞的信鸽，颜色跟着发信的那个 agent。
// 别的电脑在指挥那一页上默认收成一张卡片，点卡片右上角的按钮展开，展开后那块底右上角的按钮收起。
// 节点按 core/layout.js 自动排；按住拖动时显出网格，松手吸附到最近的空格，位置按设备记在本机，“自动排布”清掉。
//
// 这一页分几块，各自按话题重画：
//   head      页头（全部暂停、派活）                 paused
//   pausebar  暂停时舞台顶上的横幅                   paused
//   nodebar   没装 Node 或太旧时舞台顶上的提示条     SETUP
//   view      舞台：场景、每页的节点和连线、悬停提示  设备、指挥、对话、任务、展开收起、外观类设置、图片加载失败；额度只在“一直显示”时
//   pagerbar  底部的设备标签                         设备、对话、暂停
//   ticker    底部轮播                               任务、对话、暂停、翻页
//   insp      右侧详情                               选中、指挥、对话、任务、设备
// 简洁样式不依赖 skins/ 里的任何模块；选了实验样式才按需加载。
import { html, raw, bool, fill } from '../html.js';
import { t, fmtNum } from '../i18n.js';
import { svg, IC, icon, Brand, brand } from '../icons.js';
import { $, $$, patch, part, mpart, reduce } from '../dom.js';
import { whileVisible } from '../visible.js';
import { AG, ST, TS, TH, ACT, LIVE, SHORT } from '../core/labels.js';
import { by, cross, kids, worst, shortDev, jumpLabel, isPaused, isYou, isLead, canLead, canTake, online } from '../core/names.js';
import { pagesOf, stateOf, parentOf, edgeOf, routesOf, routeOf, modelOf, poseOf, pageSessions, events, leadSessions, waitingOn } from '../core/pages.js';
import { activeRelaysOf } from '../core/channels.js';
import { zoomOf, gridOf, leavesOf, placeCells, cellXY, edgePath, routePath, cellsOf, freeCell, saveCell, loadCell, nearestCell } from '../core/layout.js';
import { qc } from '../core/quota.js';
import { rst } from '../core/time.js';
import { g, stTag, taskSt, devIc, devBadge, quotaDisc, modelTag, LINK, icOf } from './parts.js';
import { setupStatus, nodeState } from '../core/setup.js';
import { tryHTML, leadName } from './conn.js';
import { plainFace, preloadPets } from './faces.js';
import { registerAll, onKey } from '../actions.js';
import { startRename } from './rename.js';
import { toast, after } from './toast.js';
import { livebarHTML, tickLivebarTimes } from './livebar.js';

let store, st, ui, root = null;
let PAGES = [];
const GEO = [];

// 拖过的位置：{ 设备: { 节点 key: [列比例, 行比例] } }，只记在这台电脑的浏览器存储里
const PIN_KEY = 'pigeon.stage.pins';
let PINS = (() => { try { return JSON.parse(localStorage.getItem(PIN_KEY)) || {}; } catch { return {}; } })();
const savePins = () => { try { localStorage.setItem(PIN_KEY, JSON.stringify(PINS)); } catch {} };
const hasPins = key => Object.keys(PINS[key] || {}).length > 0;

// 当前配色里的颜色（连线渐变、鸽子要用实色）
const hex = a => getComputedStyle(document.documentElement).getPropertyValue('--' + a).trim() || '#999999';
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
const selAttrs = sel => sel.t === 'session' ? html`data-action="select" data-t="session" data-id="${sel.id}"` : sel.t === 'you' ? html`data-action="select" data-t="you"` : html`data-action="select" data-t="agent" data-a="${sel.a}" data-dev="${sel.d}"`;
const selOf = d => d.t === 'session' ? { t: 'session', id: d.id } : d.t === 'you' ? { t: 'you' } : { t: 'agent', a: d.a, d: d.dev };
const sameSel = (a, b) => a.t === b.t && (a.t === 'session' ? a.id === b.id : a.t === 'you' || (a.a === b.a && a.d === b.d));
// 状态旁边的小标：等你、出错、入口、刚完成
const flagOf = (s, n, err) => s === 'wait' ? html`<i class="flag wait" data-tip="${t('stage.flag.wait')}">!</i>`
  : s === 'error' ? html`<i class="flag err" data-tip="${t('stage.flag.error', { error: err || t('stage.error.details') })}">×</i>`
  : n.gate ? html`<i class="flag gate" data-tip="${t('stage.flag.gate', { name: AG[n.a].name })}">${icon('door')}</i>`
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
    const name = AG[a].name, state = ST[s2][0];
    const tip = role ? t('stage.group.agentRole', { name, role, state }) : t('stage.group.agent', { name, state });
    return html`<span class="gmini st-${s2}" data-tip="${tip}">${brand(a)}${badge}</span>`;
  };
  return html`<div class="node k-group ${n.host ? 'host' : ''} ${off ? 'offline' : ''} st-${s}" ${center ? raw('data-center') : html`data-k="${k}"`} data-action="go-dev" data-dev="${n.go}" role="button" tabindex="0" aria-label="${t(off ? 'stage.group.offlineAria' : 'stage.group.aria', { name: n.label })}">
    <div class="gcard"><header><span class="gdev">${devIc(st, n.dev)}</span><b>${n.label}</b><span class="glink" data-tip="${t('common.labelTip', { label: L.label, tip: L.tip })}">${icOf(L)}</span><span class="sp"></span>${off ? html`<i class="flag err" data-tip="${t('common.offline')}">×</i>` : s === 'wait' || s === 'error' ? flagOf(s, n, errOf(n)) : ''}${n.host ? '' : html`<button type="button" class="gx" data-action="open-dev" data-dev="${n.dev}" data-tip="${t('stage.group.expandTip')}" aria-label="${t('stage.group.expand', { name: n.label })}">${icon('unfold')}</button>`}</header>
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
  const face = sk ? sk.face(n, s, pose) : plainFace(n, pose, ui.petBad);
  const flag = flagOf(s, n, s === 'error' ? errOf(n) : '');
  const away = n.kind === 'relay' || n.remote || (n.remoteOf && n.gate);
  const corner = away ? html`<i class="corner" data-tip="${t('stage.node.atDevice', { name: st.DEV[n.dev].name })}">${devIc(st, n.dev)}</i>` : '';
  const perch = (center || n.kind === 'lead') && !sk ? raw('<i class="perch" aria-hidden="true"></i>') : '';
  return html`<button type="button" class="node k-${n.kind} st-${s} ${n.via ? 'via' : ''} ${n.remoteOf ? 'remote' : ''}" ${center ? raw('data-center') : html`data-k="${k}"`}
      ${selAttrs(n.sel)} aria-label="${waitAria(n, n.label)}">
      <span class="ava">${perch}${face}${flag}${corner}${st.settings.quota === 'always' ? quotaDisc(st, n.a, n.dev || st.home) : ''}</span>
      <span class="nm">${n.label}</span>${multiLead && n.kind === 'lead' ? html`<span class="role">${t('stage.leader')}</span>` : ''}${modelTag(modelOf(st, n))}${pips(n.ids)}${waitTag(n)}
    </button>`;
}
// 派出去还没交回的活：头像下面标“等谁”（短名，等好几家时写家数），悬停列出是哪几件
const nm = a => SHORT[a] || AG[a].name;
function waitTag(n) {
  const w = waitingOn(st, n);
  if (!w.length) return '';
  const text = w.length === 1
    ? w[0].n > 1 ? t('stage.wait.agentCount', { name: nm(w[0].a), n: w[0].n }) : t('stage.wait.agent', { name: nm(w[0].a) })
    : w.length === 2 ? t('stage.wait.twoAgents', { first: nm(w[0].a), second: nm(w[1].a) }) : t('stage.wait.agents', { n: w.length });
  const tasks = w.flatMap(x => x.titles.map(title => t('stage.wait.taskTitle', { name: AG[x.a].name, title: String(title).slice(0, 24) })));
  const tip = t('stage.wait.tip', { tasks: tasks.join(t('stage.wait.separator')) });
  return html`<span class="waitfor" data-tip="${tip}"><i></i><span class="ell">${text}</span></span>`;
}
// 读屏用：在等谁
const waitAria = (n, name) => {
  const w = waitingOn(st, n);
  if (!w.length) return name;
  const tasks = w.map(x => t('stage.wait.taskCount', { name: AG[x.a].name, n: x.n }));
  return t('stage.wait.aria', { name, tasks: tasks.join(t('stage.wait.separator')) });
};
// 一只鸽子：会自己动的 SVG 做背景
// k 是连到第 k 个节点的那段线；route 为真时 k 是第几条整条路线（routesOf）
const bird = (a, cls, k, route = false) => { const p = Brand().pigeon(hex(a === 'you' ? 'accent' : a), cls === 'wait' ? 'hover' : 'fly'); return html`<i class="pg ${cls} ${route ? 'route' : ''}" ${route ? html`data-r="${k}"` : html`data-k="${k}"`} style="--sheet:${p.url};--fw:${p.w * 1.6}px;--fh:${p.h * 1.6}px"></i>`; };

function pageHTML(p, i, sk) {
  const off = !online(st, p.key), only = PAGES.length === 1, multiLead = p.nodes.some(n => n.kind === 'lead');
  return html`<section class="page ${i === ui.stage.page ? 'on' : ''} ${isPaused(st, p.key) ? 'paused' : ''}" aria-label="${p.title}" data-i="${i}" ${i === ui.stage.page ? '' : raw('inert')}>
    <canvas class="scene" aria-hidden="true"></canvas>
    <div class="page-title"><span class="g dev">${svg(IC[p.os])}</span><h2>${p.title}</h2></div>
    <button class="ghost relayout" type="button" data-action="reset-layout" data-dev="${p.key}" data-tip="${t('stage.layout.resetTip')}" ${hasPins(p.key) ? '' : raw('hidden')}>${icon('undo')}${t('stage.layout.reset')}</button>
    ${off ? html`<div class="offbar" role="status">${icon('x')}<span>${fill(t('stage.device.offlineNotice'), { heading: html`<b>${t('stage.device.offlineTitle', { name: p.title })}</b>`, reason: t('reason.offline') })}</span><button class="ghost" type="button" data-action="reconnect" data-dev="${p.key}" ${st.mode === 'live' ? html`data-tip="${t('common.reconnectTip')}"` : ''}>${t(st.mode === 'live' ? 'common.reconnect' : 'common.retry')}</button></div>` : ''}
    ${only ? onboardHTML() : ''}
    <div class="orbit"><svg class="wires" aria-hidden="true"></svg>
      ${p.nodes.map((n, k) => { const e = edgeOf(st, p, k); return e.st ? bird(e.a, e.st, k) : ''; })}
      ${routesOf(st, p).map((r, j) => bird(r.a, r.st, j, true))}
      ${nodeHTML(p.center, null, sk, multiLead)}${p.nodes.map((n, k) => nodeHTML(n, k, sk, multiLead))}
    </div></section>`;
}

// 只有本机一台时舞台左下角：必须的几步没做完，叫人去接入页做完；做完了、还没派过活，叫人去指挥那里说一句试试；
// 都有了只留“添加设备”。“添加设备”是加另一台电脑，一直只当次要按钮
function onboardHTML() {
  const S = setupStatus(st), add = cls => html`<button class="ghost ${cls}" type="button" data-action="adddev" data-tip="${t('stage.device.only')}">${icon('plus')}${t('common.addDevice')}</button>`;
  if (S.known && S.pending) {
    return html`<div class="emptyhint onboard" role="status"><b>${t('stage.setup.pendingTitle', { n: S.pending })}</b><small class="mut">${t('stage.setup.pendingDesc')}</small>
      <div class="acts"><button class="btn sm" type="button" data-action="nav" data-v="conn">${icon('conn')}${t('stage.setup.goConn')}</button>${add('sm')}</div></div>`;
  }
  if (S.known && !S.tried) {
    return html`<div class="emptyhint onboard"><b>${t('stage.setup.tryTitle', { name: leadName(st) })}</b>${tryHTML(false)}
      <div class="acts">${add('sm')}</div></div>`;
  }
  return html`<div class="emptyhint">${add('')}</div>`;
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
    const i = +pg.dataset.i, p = PAGES[i], orbit = $('.orbit', pg), W = orbit.clientWidth, H = orbit.clientHeight;
    if (!W || !H) return;
    const z = zoomOf(W, H); // 舞台大时节点跟着放大一点
    orbit.style.setProperty('--z', z.toFixed(3));
    const all = [p.center, ...p.nodes];
    const els = [$('.node[data-center]', orbit), ...$$('.node[data-k]', orbit)];
    const rest = els.slice(1).filter(el => !el.classList.contains('k-group') && !el.classList.contains('k-lead'));
    const nw = rest.length ? Math.max(...rest.map(el => el.offsetWidth)) * z : 118 * z, nh = rest.length ? Math.max(...rest.map(el => el.offsetHeight)) * z : 120 * z;
    const G = { ...gridOf(W, H, nw, nh, z, leavesOf(p)), i, p, orbit };
    els.forEach(el => { if (el.classList.contains('k-group')) { el.classList.remove('compact'); el.style.width = (2 * G.cw - 20 * z) / z + 'px'; } });
    const pins = PINS[p.key] || {};
    const cells = placeCells(G, p, all.map(n => (n.kind === 'group' ? 2 : 1)), all.map(n => pins[n.key] ? loadCell(G, pins[n.key]) : null));
    // 地方不够放两格：卡片缩成一格，里面的 logo 变小
    G.b = els.map((el, k) => {
      const { c, span, compact } = cells[k];
      if (compact) { el.classList.add('compact'); el.style.width = (G.cw - 16 * z) / z + 'px'; }
      const [x, y] = cellXY(G, c, span);
      return { el, c, span, x, y, w: el.offsetWidth * z, h: el.offsetHeight * z };
    });
    GEO[i] = G;
    G.b.forEach((_, k) => put(G, k));
    wire(i);
  });
}

// 连线。像素折线：一格一格的小方块，颜色从发的一方渐变到收的一方；有任务在送时方块往前走，回信往回走，等你确认的那段变红
function wire(i) {
  const G = GEO[i]; if (!G) return;
  const { p, orbit, z, b, W, H } = G, N = p.nodes, arc = st.settings.lines === 'arc';
  const A = b.map(o => { const av = $('.ava, .gcard', o.el); return { cx: o.x - o.w / 2 + (av.offsetLeft + av.offsetWidth / 2) * z, cy: o.y - o.h / 2 + (av.offsetTop + av.offsetHeight / 2) * z, rx: av.offsetWidth / 2 * z, ry: av.offsetHeight / 2 * z }; });
  const E = N.map((n, k) => (n.from === -2 ? null : edgePath(A[n.from + 1], A[k + 1], z, arc)));
  // 整条的路线：别的 agent 或其他指挥发的活，从发信方一路连到收信方
  const R = routesOf(st, p).map(r => ({ ...r, ...routePath(A, r.hops, r.peer, z, arc) }));
  const colA = a => hex(a === 'you' ? 'accent' : a);
  const col = n => n.kind === 'group' ? hex('accent') : hex(n.a);
  const wires = $('svg.wires', orbit);
  wires.setAttribute('viewBox', `0 0 ${W} ${H}`);
  wires.setAttribute('class', `wires ${arc ? 'arc' : 'px'}`);
  wires.innerHTML = String(html`<defs>${N.map((n, k) => { if (!E[k]) return ''; const [x1, y1, x2, y2] = E[k].g; return html`<linearGradient id="gr${i}-${k}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${col(parentOf(p, k))}"/><stop offset="1" stop-color="${col(n)}"/></linearGradient>`; })}${R.map((r, j) => { if (!r.d) return ''; const [x1, y1, x2, y2] = r.g; return html`<linearGradient id="rg${i}-${j}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${colA(r.a)}"/><stop offset="1" stop-color="${colA(r.b)}"/></linearGradient>`; })}</defs>${N.map((n, k) => { if (!E[k]) return ''; const crossing = n.dev !== parentOf(p, k).dev; return html`<path data-k="${k}" ${arc ? '' : html`style="stroke:url(#gr${i}-${k})"`} class="${edgeOf(st, p, k).st} ${crossing ? 'cross' : ''} ${n.from >= 0 && !crossing ? 'dotted' : ''}" d="${E[k].d}"/>`; })}${R.map((r, j) => (r.d ? html`<path data-r="${j}" data-t="${r.t}" class="route ${r.st} ${r.peer >= 0 ? 'peer' : ''}" style="stroke:url(#rg${i}-${j})" d="${r.d}"/>` : ''))}`);
  $$('.pg', orbit).forEach(el => {
    const route = el.dataset.r != null, k = route ? +el.dataset.r : +el.dataset.k, P = route ? R[k] : E[k];
    if (!P || !P.d) return;
    el.style.offsetPath = `path("${P.d}")`; if (!el.style.animationDelay) el.style.animationDelay = `${(k * .41) % 1.8}s, 0s`;
    // 路线中途会拐回头，鸽子朝着整条路线的大方向
    el.classList.toggle('flip', el.classList.contains('back') ? !P.left : P.left);
  });
  // 跨设备的那一段，靠收信那头标出是怎么连的
  $$('.linkb', orbit).forEach(el => el.remove());
  N.forEach((n, k) => {
    const lk = n.link && LINK[n.link]; if (!E[k] || !lk || n.dev === parentOf(p, k).dev) return;
    const path = $(`path[data-k="${k}"]`, wires), pt = path.getPointAtLength(path.getTotalLength() * .72);
    const el = document.createElement('i'); el.className = 'linkb'; el.dataset.tip = t('common.labelTip', { label: lk.label, tip: lk.tip }); el.innerHTML = String(icOf(lk));
    el.style.left = pt.x + 'px'; el.style.top = pt.y + 'px'; orbit.append(el);
  });
  // 展开的远程设备：在它的几个 agent 身后铺一块底，标出是哪台电脑，右上角的按钮收起
  $$('.devzone', orbit).forEach(el => el.remove());
  const zones = {};
  N.forEach((n, k) => { if (n.remoteOf) (zones[n.remoteOf] ??= []).push(b[k + 1]); });
  for (const [od, os] of Object.entries(zones)) {
    const pad = 12 * z, x1 = Math.min(...os.map(o => o.x - o.w / 2)) - pad, x2 = Math.max(...os.map(o => o.x + o.w / 2)) + pad;
    const y1 = Math.min(...os.map(o => o.y - o.h / 2)) - pad - 26, y2 = Math.max(...os.map(o => o.y + o.h / 2)) + pad;
    const el = document.createElement('div'); el.className = 'devzone';
    el.style.cssText = `left:${x1}px;top:${y1}px;width:${x2 - x1}px;height:${y2 - y1}px`;
    el.innerHTML = String(html`<header><span class="gdev">${devIc(st, od)}</span><b>${st.DEV[od].name}</b><button type="button" class="gx" data-action="fold-dev" data-dev="${od}" data-tip="${t('common.collapse')}">${icon('fold')}</button></header>`);
    orbit.insertBefore(el, wires);
  }
  if (hot.i === i) { hot.ks.forEach(k => $(`path[data-k="${k}"]`, wires)?.classList.add('hot')); if (hot.t) $(`path[data-t="${hot.t}"]`, wires)?.classList.add('hot'); }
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
  const c = cancel ? home : dragTarget(), [x, y] = cellXY(G, c, o.span);
  o.c = c;
  layer.remove(); G.orbit.classList.remove('dragging');
  glide(G, i, k, x, y, () => { node.classList.remove('lifting'); undefer(); });
  if (cancel) return;
  const n = k === 0 ? p.center : p.nodes[k - 1];
  (PINS[p.key] ??= {})[n.key] = saveCell(G, c);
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
  drag = { i, k, G, o, node, id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: o.x - (e.clientX - r.left), oy: o.y - (e.clientY - r.top), r, on: false, home: o.c, t: performance.now() };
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

/* ---------- 底部轮播：一次一件正在发生的事，对应的连线跟着亮起来 ---------- */
let tkI = 0, tkTimer, hot = { i: -1, ks: [] }, tkHold = false;
function ticker(reset) {
  clearTimeout(tkTimer);
  if (!root || !$('#ticker', root)) return;
  const pi = ui.stage.page, p = PAGES[pi]; if (!p) return;
  const ev = events(st, p), ss = pageSessions(st, p);
  const cnt = [[ss.filter(s => s.state === 'run').length, t('state.run'), 'run'], [ss.filter(s => s.state === 'wait').length, t('state.wait'), 'wait'], [st.T.filter(t => t.state === 'home').length, t('stage.ticker.replies'), 'ok']];
  patch($('#tk-count', root), html`${cnt.map(([v, l, c]) => html`<span data-tip="${l}"><i class="dot ${c === 'run' && v ? 'run' : ''}" style="--s:var(--${c})"></i><b>${fmtNum(v)}</b></span>`)}`);
  const orbit = $(`.page[data-i="${pi}"] .orbit`, root);
  $$('.hot', root).forEach(el => el.classList.remove('hot'));
  const el = $('#tk-text', root);
  if (st.paused.all || !ev.length) {
    el.innerHTML = String(html`<span class="mut">${t(st.paused.all ? 'stage.ticker.paused' : 'stage.ticker.quiet')}</span>`);
    return;
  }
  if (reset) tkI = 0;
  const { t: task, at } = ev[tkI % ev.length], a = by(st, task.from), b2 = by(st, task.to);
  hot = { i: pi, ks: [], t: '' };
  const hl = k => { if (k === 0) { $('.node[data-center]', orbit)?.classList.add('hot'); return; } if (k < 0) return; const n = p.nodes[k - 1]; hot.ks.push(k - 1); $(`path[data-k="${k - 1}"]`, orbit)?.classList.add('hot'); $(`.node[data-k="${k - 1}"]`, orbit)?.classList.add('hot'); hl(n.from + 1); };
  const rt = routeOf(st, p, task);
  if (rt) {
    // 别的 agent 发的：亮起整条路线和沿路的节点
    hot.t = task.id; $(`path[data-t="${task.id}"]`, orbit)?.classList.add('hot');
    rt.hops.forEach(k => (k ? $(`.node[data-k="${k - 1}"]`, orbit) : $('.node[data-center]', orbit))?.classList.add('hot'));
  } else { hl(at); }
  el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
  patch(el, html`<button type="button" data-action="open-task" data-id="${task.id}"><span class="g sm">${brand(a.agent)}</span><span class="arr">→</span><span class="g sm">${brand(b2.agent)}</span>${cross(st, task) ? html`<span class="badge">${devIc(st, b2.dev)}${shortDev(st, b2.dev)}</span>` : ''}<span class="ell">${task.title}</span><i class="dot ${LIVE.includes(task.state) ? 'run' : ''}" style="--s:${TS[task.state][1]}" data-tip="${TS[task.state][0]}" role="img" aria-label="${TS[task.state][0]}"></i></button>`);
  tkI++;
  if (ev.length > 1 && !reduce) tkTimer = setTimeout(next, 3400);
}
// 鼠标停在轮播上、或者焦点在里面时不换下一条
function next() { if (tkHold) tkTimer = setTimeout(next, 1000); else ticker();
}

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
    sub = n.via ? t('stage.tip.hostVia', { where, agent: AG[n.via].name, device: here.name })
      : here.link === 'magpie' ? t('stage.tip.hostMagpie', { where, device: here.name }) : t('stage.tip.host', { where });
  } else if (n.kind === 'group') sub = t('stage.tip.group', { link: LINK[n.link].label });
  else {
    const device = st.DEV[n.dev].name;
    sub = n.kind === 'relay' ? t('stage.tip.relay', { device })
      : n.via ? t('stage.tip.via', { device, agent: AG[n.via].name })
      : n.kind === 'lead' ? t('stage.tip.leader', { device }) : device;
  }
  patch(tip, html`<b>${n.kind === 'group' ? st.DEV[n.dev].name : AG[n.a].name}</b><small>${sub}</small>${tipInfo(n)}
    ${ss.map(s => html`<div class="${s.parent ? 'kid' : ''}"><i class="dot ${s.state}" style="--s:${ST[s.state][1]}"></i><span>${s.title}</span></div>`)}${n.ids.length > 5 ? html`<div class="mut">${t('stage.tip.more', { n: n.ids.length - 5 })}</div>` : ''}`);
  const v = $('.pager-view', root).getBoundingClientRect(), r = $('.ava, .gcard', node).getBoundingClientRect();
  tip.classList.add('on');
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = r.left - v.left + r.width / 2 - tw / 2, y = r.top - v.top - th - 12;
  if (y < 6) y = r.bottom - v.top + 12;
  tip.style.left = Math.max(6, Math.min(v.width - tw - 6, x)) + 'px'; tip.style.top = y + 'px';
}

/* ---------- 右侧详情 ---------- */
function taskRow(t) {
  const a = by(st, t.from), b = by(st, t.to);
  return html`<button type="button" class="item" data-action="open-task" data-id="${t.id}">${g(b.agent, 'sm')}<div><b>${t.title}</b><small>${AG[a.agent].name} → ${AG[b.agent].name}${cross(st, t) ? ' @ ' + st.DEV[b.dev].name : ''}</small></div>${taskSt(t)}</button>`;
}
function drawInsp() {
  const sel = ui.stage.sel;
  let h;
  // 设为/取消指挥：支持多个指挥，能发出的 agent 都能切换
  const leadBtn = (a, d) => {
    const on = isLead(st, a, d);
    if (!on && !canLead(st, a, d)) return '';
    return html`<button class="ghost" type="button" data-action="lead" data-a="${a}" data-dev="${d}">${t(on ? 'stage.insp.unsetLeader' : 'stage.insp.setLeader')}</button>`;
  };
  // 能不能给它派活：开着、能接收的（第一版里本机的 Claude Code 还不能接收）
  const takes = (a, d) => canTake((st.CONN[d] || []).find(c => c.a === a));
  if (sel.t === 'session' && by(st, sel.id)) {
    // 指挥那台上它的每个对话都算指挥；选中其中一个时，下面列出另外几个，好点过去
    const s = by(st, sel.id), ts = st.T.filter(t => t.from === s.id || t.to === s.id), ks = kids(st, s), LS = leadSessions(st), isLead = LS.includes(s), others = isLead ? LS.filter(x => x !== s) : [];
    h = html`<div class="who">${g(s.agent, '', s.state)}<div><b>${s.title}</b><small>${AG[s.agent].name} · ${st.DEV[s.dev].name}</small></div></div>
      <div class="acts">${stTag(s.state)}${isLead ? html`<span class="badge">${t('stage.leader')}</span>` : ''}${s.state === 'run' && s.activity ? html`<span class="badge">${ACT[s.activity]}</span>` : ''}${s.model ? html`<span class="badge">${modelSummary(s.model, s.think)}</span>` : ''}</div>
      ${s.state === 'error' ? html`<div class="errbox" role="alert"><span>${s.error || t('stage.error.session')}</span>${st.mode === 'live' ? '' : html`<button class="ghost" type="button" data-action="retry-session" data-id="${s.id}">${t('common.retry')}</button>`}</div>` : ''}
      <p class="note">${s.note}${s.via ? t('stage.insp.sessionVia', { name: AG[s.via].name }) : ''}${s.parent ? t('stage.insp.sessionParent', { title: by(st, s.parent).title }) : ''}</p>
      ${ks.length ? html`<h3>${t('stage.insp.children', { n: ks.length })}</h3><div class="list">${ks.map(k => html`<button type="button" class="item" ${selAttrs({ t: 'session', id: k.id })}>${g(k.agent, 'sm')}<div><b>${k.title}</b><small>${k.note}</small></div>${stTag(k.state)}</button>`)}</div>` : ''}
      <div class="acts">${takes(s.agent, s.dev) && !s.stub ? html`<button class="ghost" type="button" data-action="msg" data-s="${s.id}">${icon('send')}${t('stage.insp.message')}</button>` : ''}${s.stub && st.mode === 'live' ? '' : html`<button class="ghost" type="button" data-action="jump" data-s="${s.id}">${icon('jump')}${jumpLabel(st, s)}</button>`}${s.parent ? '' : leadBtn(s.agent, s.dev)}</div>
      <h3>${t('stage.insp.history', { n: ts.length })}</h3><div class="list">${ts.length ? ts.map(taskRow) : html`<p class="note">${t('stage.insp.noHistory')}</p>`}</div>
      ${others.length ? html`<h3>${t('stage.insp.otherLeaderSessions', { n: others.length })}</h3><div class="list">${others.map(o => html`<button type="button" class="item" ${selAttrs({ t: 'session', id: o.id })}>${g(o.agent, 'sm')}<div><b>${o.title}</b><small>${o.state === 'error' ? o.error : o.note}</small></div>${stTag(o.state)}</button>`)}</div>` : ''}`;
  } else if (sel.t === 'you') {
    const ts = st.T.filter(t => t.from === 'you');
    h = html`<div class="who"><span class="g">${brand('you')}</span><div><b>${AG.you.name}</b><small class="who-sub">${t('stage.you.role')}<i class="htip" data-tip="${t('stage.you.replyTip', { replies: t('hud.state.reply') })}">${icon('help')}</i></small></div></div>
      <div class="acts"><button class="btn" type="button" data-action="compose">${icon('send')}${t('common.assign')}</button><button class="ghost" type="button" data-action="nav" data-v="conn">${icon('via')}${t('common.changeLeader')}</button></div>
      <h3>${t('stage.you.history', { n: ts.length })}</h3><div class="list">${ts.length ? ts.map(taskRow) : html`<p class="note">${t('stage.you.noHistory', { compose: t('common.assign') })}</p>`}</div>`;
  } else {
    const a = sel.a, d = sel.d, ss = st.S.filter(s => s.agent === a && (!d || s.dev === d));
    h = html`<div class="who">${g(a, '', worst(ss))}<div><b>${AG[a].name}</b><small>${t('stage.insp.sessionCount', { device: d ? st.DEV[d].name : t('stage.insp.allDevices'), n: ss.length })}</small></div></div>
      <div class="acts">${takes(a, d || st.home) ? html`<button class="ghost" type="button" data-action="new" data-a="${a}" data-dev="${d || st.home}">${icon('plus')}${t('stage.insp.newSession')}</button>` : ''}<button class="ghost" type="button" data-action="nav" data-v="conn">${icon('conn')}${t('stage.insp.connection')}</button>${d ? leadBtn(a, d) : ''}</div>
      <h3>${t('stage.insp.sessions')}</h3><div class="list">${ss.length ? ss.map(s => html`<button type="button" class="item" ${selAttrs({ t: 'session', id: s.id })}>${g(s.agent, 'sm')}<div><b>${s.title}</b><small>${s.state === 'error' ? s.error : s.note}</small></div>${d ? stTag(s.state) : devBadge(st, s.dev)}</button>`) : html`<p class="note">${t('stage.insp.noSessions', { action: t('stage.insp.newSession') })}</p>`}</div>`;
  }
  const live = st.T.filter(t => t.state === 'asking' || LIVE.includes(t.state));
  patch($('#insp', root), html`<button class="close" type="button" data-action="close-insp" aria-label="${t('stage.insp.close')}" data-tip="${t('stage.insp.close')}">${icon('x')}</button>${h}<h3>${t('stage.insp.inProgress', { n: live.length })}</h3><div class="list">${live.map(taskRow)}</div>`);
}
// 节点上的选中框
const mark = () => $$('.node[data-action="select"]', root).forEach(n => n.setAttribute('aria-pressed', sameSel(selOf(n.dataset), ui.stage.sel)));

/* ---------- 页面的几块 ---------- */
const headHTML = () => html`<div class="head" data-part="head"><h1>${t('nav.stage')}</h1><span class="sp"></span>
    <button class="ghost pausebtn ${st.paused.all ? 'on' : ''}" type="button" data-action="pause" data-tip="${t(st.paused.all ? 'stage.pause.resumeTip' : 'stage.pause.allTip')}">${icon(st.paused.all ? 'play' : 'pause')}${t(st.paused.all ? 'common.resume' : 'common.pauseAll')}</button>
    <button class="btn" type="button" data-action="compose">${icon('send')}${t('common.assign')}</button>
    <button class="ghost icon-btn" type="button" data-action="toggle-insp" aria-expanded="${bool(ui.stage.insp)}" aria-label="${t(ui.stage.insp ? 'stage.insp.close' : 'stage.insp.open')}" data-tip="${t(ui.stage.insp ? 'stage.insp.close' : 'stage.insp.open')}">${icon('panelRight')}</button></div>`;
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
    <button class="ptab add" type="button" data-action="adddev" data-tip="${t('common.addDevice')}">${icon('plus')}</button></div>`;

// 翻页：只挪轨道、换选中的标签，不重画
function slide() {
  const i = ui.stage.page, track = $('#track', root);
  if (!track) return;
  track.style.transform = `translateX(${-i * 100}%)`;
  $$('.page', root).forEach((p, j) => { p.classList.toggle('on', j === i); p.toggleAttribute('inert', j !== i); });
  $$('.ptab[data-i]', root).forEach((b, j) => b.setAttribute('aria-pressed', j === i));
  ticker(true);
}
// 舞台整个重画：页、节点、连线、场景
function drawView() {
  if (!root) return;
  if (drag) { deferDraw(); return; } // 按着节点（拖开了或者还没拖开）：松手后再画
  const sk = skinNow();
  if (sk === undefined) return; // 实验样式还在加载，加载完会再叫一次
  PAGES = pagesOf(st);
  if (ui.stage.page > PAGES.length - 1) store.set('ui.stage.page', PAGES.length - 1, true);
  showNodeTip(null);
  part(root, 'view', html`<div class="pager-view" data-part="view" data-skin="${sk ? skinName() : 'plain'}" ${st.paused.all ? raw('data-paused') : ''}>${sceneHTML(sk)}<div class="track" id="track">${PAGES.map((p, i) => pageHTML(p, i, sk))}</div><div class="tip" id="tip" role="tooltip"></div></div>`);
  part(root, 'pagerbar', pagerbarHTML());
  slide(); mark(); paintScene(sk); layout(); paintBg(sk);
}
// 舞台大小变了（窗口缩放、暂停横幅出现或收起）：节点重新排、连线重画，不重建
function relayout() {
  if (drag) { deferDraw(); return; }
  const sk = skinNow();
  if (sk === undefined || !$('#track', root)) return;
  paintScene(sk); layout(); paintBg(sk);
}
// 暂停：页头、横幅、标签、轮播、舞台上的几个开关，不重画舞台
function drawPause() {
  part(root, 'head', headHTML());
  part(root, 'pausebar', pausebarHTML());
  part(root, 'pagerbar', pagerbarHTML());
  const view = $('.pager-view', root);
  view?.toggleAttribute('data-paused', st.paused.all);
  $$('.page', root).forEach((pg, i) => pg.classList.toggle('paused', !!PAGES[i] && isPaused(st, PAGES[i].key)));
  relayout(); ticker(true);
}

// 舞台要不要整个重画
const VIEW_TOPICS = ['DEV', 'lead', 'S', 'T', 'SETUP', 'ui.open', 'art', 'settings.theme', 'settings.palette', 'settings.scene', 'settings.lines', 'settings.skin', 'settings.quota'];

export function mountStage(main) {
  root = main; redrawLater = false;
  patch(main, html`${headHTML()}
    <div class="stage-wrap ${ui.stage.insp ? '' : 'insp-fold'}" id="stage-wrap"><div class="stage-col">
      ${nodebarHTML()}
      ${pausebarHTML()}
      ${livebarHTML()}
      <div class="pager-view" data-part="view"></div>
      <div class="ticker" id="ticker"><span class="tk-text" id="tk-text"></span><span class="tk-count num" id="tk-count"></span></div>
      <div data-part="pagerbar"></div>
    </div><aside class="insp" id="insp" aria-label="${t('stage.insp.selection')}"></aside></div>`);
  drawView(); drawInsp();
  // 轮播：鼠标停在上面或者焦点在里面时不换
  const tk = $('#ticker', main), hold = v => () => { tkHold = v; };
  tk.addEventListener('mouseenter', hold(true)); tk.addEventListener('mouseleave', hold(false));
  tk.addEventListener('focusin', hold(true)); tk.addEventListener('focusout', hold(false));

  const offs = [
    store.on(VIEW_TOPICS.concat('SUB'), changed => {
      if (store.touched(changed, ...VIEW_TOPICS) || st.settings.quota === 'always') drawView();
    }),
    store.on(['paused'], drawPause),
    store.on(['SETUP'], () => { part(main, 'nodebar', nodebarHTML()); relayout(); }),
    store.on(['ui.stage.page'], slide),
    store.on(['ui.stage.sel', 'S', 'T', 'DEV', 'lead'], () => { mark(); drawInsp(); }),
    store.on(['T', 'S', 'TRAIL', 'DEV', 'lead'], () => mpart(main, 'livebar', livebarHTML())),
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
  const pv = $('[data-part="view"]', main);
  if (pv) ro.observe(pv);
  // 悬停节点出提示；悬停在带小说明的元素上时让给小说明
  const over = e => {
    const t = e.target.closest('[data-tip]'), n = t ? null : e.target.closest('.orbit .node');
    if (n !== tipFor) showNodeTip(n);
  };
  const fin = e => { if (e.target.matches?.('.orbit .node')) showNodeTip(e.target); };
  const fout = e => { if (e.target.matches?.('.orbit .node')) showNodeTip(null); };
  let rz;
  const resize = () => { clearTimeout(rz); rz = setTimeout(() => { if (root) relayout(); }, 150); };
  main.addEventListener('mouseover', over); main.addEventListener('focusin', fin); main.addEventListener('focusout', fout);
  addEventListener('resize', resize);
  // 拖节点：拖完松手的那一下不算点击；Esc 放回原处
  const noClick = e => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } };
  const esc = e => { if (e.key === 'Escape' && drag?.on) { dragEnd(true); drag = null; e.stopPropagation(); } };
  // 窗口失焦、切到后台：收不到松手了，拖着的放回原处
  const lost = e => { if (e.type === 'blur' ? e.target === window : document.hidden) dragLost(true); };
  main.addEventListener('pointerdown', dragDown); addEventListener('pointermove', dragMove); addEventListener('pointerup', dragUp); addEventListener('pointercancel', dragUp);
  addEventListener('blur', lost); document.addEventListener('visibilitychange', lost);
  main.addEventListener('click', noClick, true); addEventListener('keydown', esc, true);
  return () => {
    offs.forEach(f => f());
    cancelAnimationFrame(rRaf); ro.disconnect();
    main.removeEventListener('mouseover', over); main.removeEventListener('focusin', fin); main.removeEventListener('focusout', fout);
    removeEventListener('resize', resize);
    main.removeEventListener('pointerdown', dragDown); removeEventListener('pointermove', dragMove); removeEventListener('pointerup', dragUp); removeEventListener('pointercancel', dragUp);
    removeEventListener('blur', lost); document.removeEventListener('visibilitychange', lost);
    main.removeEventListener('click', noClick, true); removeEventListener('keydown', esc, true);
    drag = null; redrawLater = false; clearTimeout(laterT); laterT = 0;
    clearTimeout(tkTimer); anim = []; root = null; tipFor = null;
  };
}

// 只做一次：注册动作、按键、预加载宠物、计时与过程轮询
export function initStage(s) {
  store = s; st = s.state; ui = st.ui;
  preloadPets(a => store.markPetBad(a));
  whileVisible(() => { if (root) tickLivebarTimes(root); }, 1000);
  whileVisible(() => {
    if (!root || st.mode !== 'live' || !store.loadTrail) return;
    for (const r of activeRelaysOf(st, { trail: st.TRAIL || {} }).slice(0, 4)) {
      if (r.phase === 'run') store.loadTrail(r.t.id);
    }
  }, 3000);
  const pages = () => PAGES.length || 1;
  registerAll({
    select: ({ d }) => {
      store.select(selOf(d));
      if (window.innerWidth > 1080 && !ui.stage.insp) store.toggleStageInsp(true);
      $('#stage-wrap')?.classList.add('open'); showNodeTip(null);
    },
    'close-insp': () => {
      if (window.innerWidth <= 1080) $('#stage-wrap')?.classList.remove('open');
      else store.toggleStageInsp(false);
    },
    'toggle-insp': () => {
      if (window.innerWidth <= 1080) $('#stage-wrap')?.classList.toggle('open');
      else store.toggleStageInsp();
    },
    // 底部的设备标签：点一下翻过去，双击改名
    page: [({ d, el, type }) => { if (type === 'dblclick') { if (PAGES[+d.i]) startRename(store, PAGES[+d.i].key, el); } else store.setPage(+d.i); }, 'click', 'dblclick'],
    step: ({ d }) => store.setPage((ui.stage.page + +d.n + pages()) % pages()),
    'go-dev': ({ d }) => { const i = PAGES.findIndex(p => p.key === d.dev); if (i >= 0) store.setPage(i); },
    'open-dev': ({ d }) => store.setOpen(d.dev, true),
    'fold-dev': ({ d }) => store.setOpen(d.dev, false),
    // 清掉拖过的位置：按默认重新排，每个节点从原处滑到新格子
    'reset-layout': ({ d }) => {
      delete PINS[d.dev]; savePins();
      const i = PAGES.findIndex(p => p.key === d.dev), old = GEO[i]?.b.map(o => [o.x, o.y]);
      relayout();
      const G = GEO[i];
      if (old && G && old.length === G.b.length) G.b.forEach((o, k) => { const [x, y] = [o.x, o.y]; [o.x, o.y] = old[k]; glide(G, i, k, x, y); });
      $$(`.relayout[data-dev="${CSS.escape(d.dev)}"]`, root).forEach(b => { b.hidden = true; });
    },
    lead: ({ d }) => after(store.toggleLead(d.a, d.dev), r => { if (r && r.ok) toast(t(r.on ? 'stage.insp.leaderSet' : 'stage.insp.leaderUnset', { name: AG[d.a].name, device: shortDev(st, d.dev, true) })); }),
    'retry-session': ({ d }) => after(store.retrySession(d.id), ok => toast(t(ok ? 'stage.error.retried' : 'stage.error.retryFailed'))),
  });
  // 左右方向键翻页
  onKey(e => {
    if (!root || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return false;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return false;
    store.setPage((ui.stage.page + (e.key === 'ArrowRight' ? 1 : -1) + pages()) % pages());
    return true;
  });
}
