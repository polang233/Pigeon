// 频道：一条发起的对话一个，你直接派的活和认不出发起对话的记录按目录归（设计见 docs/CHANNELS.md）。
// 左边是时间线、消息列表或全部任务，右边是可收起的频道列表。成员从频道头打开。
// 在输入框里 @ 谁就是派活给谁，回信回到频道；没 @ 谁交给指挥；切成“留言”只记在频道里，不送给任何 agent。
// 几块各自就地更新（dom.js 的 mpart，滚动位置、悬停都不丢）：chlist 频道列表、chhead 频道头（带“现在”和成员）、stream 消息流、picks 交给谁。
// 输入框只在换频道时重画，打字不重画。
// agent 都在命令行里跑，人看不到它们在做什么：频道头右上的“现在”（悬停展开）按发起人列出这一场谁在做什么，
// 消息流里一件派活一张卡片：还在做时有一行“正在做什么、第几步”，详情里有进度、过程（接活那一方一步步做了什么）和全文；回信接在下面。
// 有活在路上时每几秒读一次过程（store.loadTrail）。
import { html, raw, fill, bool } from '../html.js';
import { t, tk, lazy, fmtNum } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, part, patch, mpart, reduce } from '../dom.js';
import { followBottom, toggleSingleSection, openSectionOf, needsExpand, filesInfo, alignTimelineDetail } from './channel-details.js';
import { failureCode, failureText, failureDetail } from '../core/failure.js';
import { mdPreview } from '../core/md.js';
import { AG, LIVE, isAcp, REASON } from '../core/labels.js';
import { by, cross, shortDev, jumpLabel, leadsOf, canTake, taskError, ruleById, keyOfEnd, nameOf } from '../core/names.js';
import { whenOf } from '../core/route.js';
import { channelsOf, streamOf, replyCount, mentionsOf, mentionAt, targetsOf, channelOrder, singleTurn, boardOf, bossLine, afterSend, draftSync, clearsSent } from '../core/channels.js';
import { g, taskDuration, taskSt, stTag, devIc, modelTag, accessTag, decideHTML, leftHTML, cutHTML } from './parts.js';
import { whyHTML, ctxHTML, retryBtn, stopBtn, recoverBtn, lastStepsHTML, mountTasks, mdBlock, fullOf, wantFull, readCommand, changeKind, reviewLabel } from './tasks.js';
import { outputsHTML, initOutputs } from './outputs.js';
import { mountTimeline, timelineShell } from './timeline.js';
import { registerAll, guard } from '../actions.js';
import { forwardDialog, quotedDraft } from './forward.js';
import { destination, pathKey, recipientIssue, sameSession } from '../core/destination.js';
import { recipientId, recipientsHTML, editRecipient } from './channel-composer.js';
import { askSnoozed, anySnoozed } from './snooze.js';
import { toast, after } from './toast.js';
import { ASSISTANT } from '../core/assistant.js';
import { mountAssistant } from './assistant.js';

let unAssistant = null;

let store, st, ui, root = null, unTasks = null, CH = [], cur = null;
const opened = new Set(); // 消息流里展开了详情的任务
const expandedSections = new Set(); // 每一件任务独立记住打开的次要标签（同时只开一个）
const replyFull = new Set(); // “发出”或“回信”单独展开了全文的（键：id:s / id:r）
let openMenu = ''; // 当前打开“⋯”菜单的任务 id
let nowPin = false; // 点击或键盘明确展开，选定任务后即使鼠标仍在面板上也能收起。
let poll = null;
// 正在发的频道 → 停止等待：双击、按住 ⌘↩ 不会再发一次；“交给”也改不了（结果要和点发出那一刻的对上）。只锁正在发的那个频道
const sending = new Map();
const busy = (id = current()?.id) => !!id && sending.has(id);
let composing = false; // 输入法正在组合：这时不往输入框里写草稿
let menu = { open: false, list: [], i: 0, at: -1 }; // @ 的候选框
const VIEW_KEY = 'pigeon.chan.view', GROUP_KEY = 'pigeon.chan.group';
let grouped = true; // 频道列表按项目分组，关掉就按最近有动静的排
let timeline = null, timelineHistory = false, timelineDetail = '', timelineBack = false;
const isTimeline = () => ui.chan.view === 'timeline';

// 宽窗保留上次的列宽和开关，窄窗只临时展开抽屉。旧版宽度 0 表示已收起。
const CHW_KEY = 'pigeon.chw', CLOSED_KEY = 'pigeon.chan.closed';
const CHW_MAX = 360, CHW_MIN = 64, CHW_SLIM = 136, CHW_DEFAULT = 224, DRAWER_AT = 760;
const clampW = x => Math.min(CHW_MAX, Math.max(CHW_MIN, Math.round(x)));
let chw = CHW_DEFAULT, closed = false, sidebar;
try {
  const saved = localStorage.getItem(CHW_KEY), width = Number(saved);
  if (Number.isFinite(width) && width > 0) chw = clampW(width);
  closed = localStorage.getItem(CLOSED_KEY) === '1' || saved === '0';
} catch {}

function mountSidebar(main) {
  const el = $('#chan', main), rail = $('.chrail', el), grip = $('.chgrip', el);
  const toggle = $('.ch-toggle', el), content = $('#chmain', el);
  const events = new AbortController(), opts = { signal: events.signal };
  let narrow = main.clientWidth < DRAWER_AT, drawer = false, cancelDrag;
  const expanded = () => narrow ? drawer : !closed;

  function size(w) {
    el.style.setProperty('--chw', w + 'px');
    el.classList.toggle('slim', !narrow && w < CHW_SLIM);
    grip.setAttribute('aria-valuenow', String(w));
    grip.setAttribute('aria-valuetext', w < CHW_SLIM ? t('chan.width.slim') : t('chan.width.pixels', { n: w }));
  }
  function sync() {
    const open = expanded(), label = t(open ? 'chan.list.collapse' : 'chan.list.expand');
    el.classList.toggle('ch-narrow', narrow);
    el.classList.toggle('ch-closed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', label);
    toggle.dataset.tip = label;
    if (!open && rail.contains(document.activeElement)) toggle.focus();
    rail.inert = !open;
    content.inert = drawer;
    size(chw);
  }
  function setWidth(w) {
    if (narrow) drawer = !!w;
    else {
      closed = !w;
      if (w) chw = clampW(w);
      try {
        localStorage.setItem(CHW_KEY, String(chw));
        localStorage.setItem(CLOSED_KEY, closed ? '1' : '0');
      } catch {}
    }
    sync();
  }
  function closeDrawer() {
    if (drawer) setWidth(0);
  }
  function toggleList() {
    if (expanded()) { setWidth(0); toggle.focus(); return; }
    setWidth(chw);
    const selected = $('.chi[aria-current]', rail) || $('.chi', rail);
    const group = selected?.closest('details');
    if (group) group.open = true;
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // 分隔线在右栏左沿。拖动只预览，松手保存，取消或离开页面退回原宽度。
  function gripDown(e) {
    if (narrow || e.button !== 0 || cancelDrag) return;
    e.preventDefault();
    grip.focus({ preventScroll: true });
    const drag = new AbortController(), options = { signal: drag.signal };
    const start = rail.getBoundingClientRect().width;
    let width = chw;
    el.classList.add('dragging');
    function move(ev) {
      if (ev.pointerId !== e.pointerId) return;
      const w = start + e.clientX - ev.clientX;
      width = w < CHW_MIN / 2 ? 0 : clampW(w);
      el.classList.toggle('ch-folding', !width);
      size(width || CHW_MIN);
    }
    function finish(ev) {
      if (ev?.pointerId != null && ev.pointerId !== e.pointerId) return;
      drag.abort(); cancelDrag = null;
      if (grip.hasPointerCapture?.(e.pointerId)) grip.releasePointerCapture(e.pointerId);
      el.classList.remove('dragging', 'ch-folding');
      if (ev?.type === 'pointerup') setWidth(width);
      else sync();
    }
    cancelDrag = finish;
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', finish, options);
    window.addEventListener('pointercancel', finish, options);
    window.addEventListener('blur', finish, options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); }, options);
    grip.addEventListener('lostpointercapture', finish, options);
    try { grip.setPointerCapture(e.pointerId); } catch {}
  }
  function key(e) {
    if (e.isComposing) return;
    if (e.key === 'Escape' && cancelDrag) cancelDrag();
    else if (e.key === 'Escape' && drawer) { closeDrawer(); toggle.focus(); }
    else if (e.target === grip && !cancelDrag) {
      const step = e.shiftKey ? 40 : 16;
      if (e.key === 'ArrowLeft') setWidth(chw + step);
      else if (e.key === 'ArrowRight') setWidth(chw <= CHW_MIN ? 0 : clampW(chw - step));
      else if (e.key === 'Home' || e.key === 'Enter') setWidth(0);
      else if (e.key === 'End') setWidth(CHW_MAX);
      else return;
    } else if (e.target.matches('.chi, .chidle summary') && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      const rows = [...rail.querySelectorAll('.chi, .chidle summary')].filter(x => x.getClientRects().length);
      const i = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : rows.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1);
      rows[i]?.focus();
    } else return;
    e.preventDefault(); e.stopPropagation();
  }
  grip.addEventListener('pointerdown', gripDown, opts);
  $('.ch-shade', el).addEventListener('click', closeDrawer, opts);
  el.addEventListener('keydown', key, opts);
  document.addEventListener('focusin', e => { if (!el.contains(e.target)) closeDrawer(); }, opts);
  const resize = new ResizeObserver(() => {
    const next = main.clientWidth < DRAWER_AT;
    if (next === narrow) return;
    cancelDrag?.();
    narrow = next; drawer = false; sync();
  });
  resize.observe(main);
  sync();
  return { toggleList, closeDrawer, stop() { cancelDrag?.(); events.abort(); resize.disconnect(); } };
}
const live = () => st.mode === 'live';

const chans = () => (CH = channelsOf(st, ui.chan.extra));
// 没选过频道时进有活在路上的那个
let cancelForward = null;
const current = () => ui.chan.id === 'all' || ui.chan.id === ASSISTANT ? null : CH.find(c => c.id === ui.chan.id) || CH.find(c => c.live) || CH.find(c => c.tasks.length) || CH[0] || null;
const notesOf = c => (c && st.NOTES[c.id]) || [];
const unreadOf = c => Math.max(0, replyCount(streamOf(st, c, [])) - (ui.chan.seen[c.id] ?? 0));

// 头像：agent 用它的像素标志，你用信鸽
// 频道里的头像只画 logo，不加底色、细边和状态外环（状态看右边的点和标签）
const ava = s => s.id === 'you' ? html`<span class="g you bare">${brand('you')}</span>` : g(s.agent, 'bare');
const devShort = d => st.DEV[d] ? shortDev(st, d) : d;
// 用的模型和思考强度：这件任务新开对话时指定的优先，没有就用接活那个对话自己的；都不知道就不画
const mdlOf = (t, s) => t && t.model ? { m: t.model, t: t.think } : s && s.model ? { m: s.model, t: s.think, run: s.state === 'run' } : null;
// 路径只留最后两段，悬停看全的
const shortPath = p => { const xs = String(p).split(/[\\/]/).filter(Boolean); return (xs.length > 2 ? '…/' : '') + xs.slice(-2).join(p.includes('\\') ? '\\' : '/'); };

/* ---------- 右边：频道列表 ---------- */
// 有任务（或手动拉过人）的频道排上面；只是有对话、还没派过活的项目收进底下的折叠组，免得列表太长
function chlistHTML() {
  const c0 = current(), active = c => c.tasks.length || (ui.chan.extra[c.id] || []).length;
  const busy = CH.filter(active), idle = CH.filter(c => !active(c));
  const item = c => {
    const n = unreadOf(c), on = c0 && c0.id === c.id;
    const b = c.boss && c.boss !== 'you' ? by(st, c.boss) : null;
    // 头像是这个频道的指挥（最近派活的那个），标题是项目名
    const face = b ? ava(b) : c.boss === 'you' ? html`<span class="g you bare">${brand('you')}</span>` : html`<span class="chic">${icon(c.key ? 'folder' : 'more')}</span>`;
    const tip = b ? t('chan.boss.tip', { name: AG[b.agent].name, title: b.title }) : c.boss === 'you' ? t('chan.boss.you') : '';
    const waiting = c.waiting ? t('ear.wait', { n: c.waiting }) : '';
    const status = [
      c.live ? t('chan.list.inFlight', { n: c.live }) : '',
      c.running ? t('chan.list.running', { n: c.running }) : '',
    ].filter(Boolean).join(t('common.sep'));
    // 对话频道的名字是对话标题，不分组时项目名写在下面一行。目录频道说明为什么在这里
    const under = !grouped && c.conv && c.project.name;
    const label = [c.name, under, waiting, n ? t('notch.over.replies', { n }) : ''].filter(Boolean).join(t('common.sep'));
    // 悬停提示总带上名字：只剩头像或项目名截断时也看得到
    return html`<button type="button" class="chi" id="chi-${c.id}" data-action="chan" data-id="${c.id}" ${on ? raw('aria-current="page"') : ''} data-tip="${c.conv ? [c.name, AG[by(st, c.conv).agent].name, c.project.name].filter(Boolean).join(' · ') : [c.name, tip, c.key ? t('chan.dir.tip') : ''].filter(Boolean).join(' · ')}" aria-label="${label}">
      <span class="chface">${c.conv ? face : html`<span class="chic">${icon(c.key ? 'folder' : 'more')}</span>`}</span><span class="chn"><span class="ell">${c.name}</span>${under ? html`<small class="ell">${under}</small>` : ''}</span>
      ${status ? html`<i class="chrun" data-tip="${status}"></i>` : ''}
      ${c.waiting ? html`<i class="flag wait" data-tip="${waiting}">${fmtNum(c.waiting)}</i>` : n && !on ? html`<i class="chun num">${fmtNum(n)}</i>` : ''}</button>`;
  };
  // 组的先后跟着组里最近有动静的频道，组内保持原来的顺序
  // 项目里没有对话频道的那些目录收成一组，免得组名和频道名重复
  const convs = new Set(busy.filter(c => c.conv && c.project.key).map(c => c.project.key));
  const groups = grouped && busy.length ? [...busy.reduce((m, c) => {
    const k = convs.has(c.project.key) ? c.project.key : '';
    if (!m.has(k)) m.set(k, { name: k ? c.project.name : t('chan.group.other'), list: [] });
    m.get(k).list.push(c);
    return m;
  }, new Map()).values()] : null;
  const all = html`<button type="button" class="chi all" data-action="chan" data-id="all" aria-label="${t('chan.allTasks.count', { n: st.T.length })}" ${!c0 && ui.chan.id !== ASSISTANT ? raw('aria-current="page"') : ''} data-tip="${t('chan.allTasks.count', { n: st.T.length })}"><span class="chic">${icon('tasks')}</span><span class="chn">${t('tasks.title')}</span><span class="num mut">${fmtNum(st.T.length)}</span></button>`;
  const idleCount = t('chan.idleProjects.count', { n: idle.length });
  const idleLabel = fill(idleCount, { labelStart: html`<span class="lbl">`, labelEnd: html`</span>` });
  const idleTip = t('chan.idleProjects.count', { labelStart: '', labelEnd: '', n: idle.length });
  return html`<aside class="chlist" data-part="chlist" aria-label="${t('nav.tasks')}"><div class="chlist-h" data-drag><b>${t('nav.tasks')}</b><span class="sp"></span><button class="ghost icon-btn" type="button" data-action="chan-group" aria-pressed="${grouped ? 'true' : 'false'}" aria-label="${t('chan.list.byProject')}" data-tip="${t('chan.list.byProject')}">${icon('folder')}</button>${st.SETUP?.capabilities?.projectChannels ? html`<button type="button" class="ghost sm" data-action="chan-new" aria-label="${t('chan.project.open')}" data-tip="${t('chan.project.open')}">${icon('folder')}<span>${t('chan.project.open')}</span></button>` : live() ? '' : html`<button class="ghost icon-btn" type="button" data-action="chan-new" aria-label="${t('chan.list.create')}" data-tip="${t('chan.list.create')}">${icon('plus')}</button>`}</div>
    <button class="chi pa-pin" type="button" data-action="chan" data-id="${ASSISTANT}" aria-label="${t('assistant.title')}"
      ${ui.chan.id === ASSISTANT ? raw('aria-current="page"') : ''} data-tip="${t('assistant.title')}">
      <span class="chface">${brand('you')}</span><span class="chn">Pigeon</span>${icon('gear')}</button>
    <div class="chis">${groups ? groups.map(g => html`<section class="chgroup" aria-label="${g.name}"><h3 class="ell" data-tip="${g.name}">${g.name}</h3>${g.list.map(item)}</section>`) : busy.map(item)}${idle.length ? html`<details class="chidle" id="ch-idle" ${idle.some(c => c0 && c0.id === c.id) ? raw('open') : ''}><summary aria-label="${idleTip}" data-tip="${idleTip}">${idleLabel}</summary>${idle.map(item)}</details>` : ''}</div>
    ${all}</aside>`;
}

/* ---------- 左边：频道头 ---------- */
function chheadHTML(c) {
  const n = c.members.filter(id => !singleTurn(st, by(st, id))).length + (c.lead ? 1 : 0);
  const peopleLabel = t('chan.people.count', { n });
  const hint = c.conv ? t('chan.conv.intro', { title: c.name }) : live()
    ? (c.key ? t('chan.intro.liveProject', { name: c.name }) : t('chan.intro.liveNoProject'))
    : (c.key ? t('chan.intro.demoProject', { name: c.name }) : t('chan.intro.demoNoProject'));
  return html`<div class="head chhead" data-part="chhead"><span class="chic big" data-tip="${hint}">${c.conv ? ava(by(st, c.conv)) : icon('folder')}</span><div class="chtitle"><h1>${c.name}</h1>
      <p>${c.conv && c.project.name ? html`<span class="chpath" data-tip="${t('chan.conv.project', { name: c.project.name })}">${icon('folder')}${c.project.name}</span>` : ''}${c.conv && c.paths.length > 1 ? html`<span class="chpath" tabindex="0" data-tip="${c.paths.map(p => p.path).join('\n')}">${t('chan.conv.dirs', { n: c.paths.length })}</span>` : c.paths.length ? c.paths.map(p => html`<span class="chpath" data-tip="${t('common.labelTip', { label: st.DEV[p.dev]?.name || p.dev, tip: p.path })}">${devIc(st, p.dev)}<span class="mono">${shortPath(p.path)}</span></span>`) : html`<span class="mut">${t('chan.noProjectSessions')}</span>`}</p></div>
    <span class="sp"></span><div class="seg sm chview" role="group" aria-label="${t('chan.timeline.switch')}">${[['timeline', 'route'], ['list', 'tasks']].map(([view, glyph]) =>
      html`<button type="button" data-action="chan-view" data-view="${view}" aria-pressed="${ui.chan.view === view ? 'true' : 'false'}">${icon(glyph)}${t(view === 'list' ? 'chan.timeline.list' : 'chan.timeline.title')}</button>`)}</div>
    ${nowHTML(c)}<button class="ghost num" type="button" id="ch-members" data-action="chan-people" aria-expanded="${ui.chan.people ? 'true' : 'false'}" aria-controls="ch-people" aria-haspopup="dialog" aria-label="${peopleLabel}" data-tip="${peopleLabel}">${icon('users')}<span>${fmtNum(n)}</span></button>
    ${peopleHTML(c)}</div>`;
}

/* ---------- 频道头右上的“现在”：一个小按钮，悬停（或点一下钉住）展开成一张卡 ---------- */
const PHASE = lazy({ ask: tk('chan.phase.ask'), queue: tk('task.queued'), run: tk('chan.phase.run'), back: tk('chan.phase.back'), fail: tk('chan.phase.fail') }); // 没做完的写 why：没发出、没回音、出错了
const agName = a => (a === 'dsh' ? 'DSH' : AG[a]?.name || a);
function nowHTML(c) {
  const gs = boardOf(st, c, { trail: st.TRAIL || {} });
  if (!gs.length) { nowPin = false; return html`<div class="now" id="now" hidden></div>`; }
  // 按钮上带几个正在做的头像
  const rows = [], walk = r => { rows.push(r); r.sub?.rows.forEach(walk); };
  gs.forEach(g => g.rows.forEach(walk));
  const active = rows.filter(r => ['run', 'ask', 'queue'].includes(r.phase));
  const going = active.length, faces = active.filter(r => r.w).slice(0, 3);
  const boss = g => g.boss ? html`${ava(g.boss)}<b>${agName(g.boss.agent)}</b><small class="ell">${g.boss.title}</small>`
    : html`<span class="g you bare">${brand('you')}</span><b>${t('agent.you')}</b>`;
  // 一件活一行；接活的又往下派了活，下一层缩进挂在它下面
  const row = (r, depth) => html`<button type="button" class="brow kid ph-${r.phase}" id="b-${r.t.id}" style="--d:${depth}" data-action="board-go" data-id="${r.t.id}" data-tip="${r.w ? t('chan.now.seeSteps', { name: agName(r.w.agent) }) : t('chan.now.seeUnknownSteps')}">
      <span class="tree" aria-hidden="true"></span>${r.w ? g_(r.w) : ''}<b>${r.w ? agName(r.w.agent) : ''}</b>${r.w && r.w.dev !== st.home ? html`<span class="badge">${devIc(st, r.w.dev)}${devShort(r.w.dev)}</span>` : ''}
      <span class="btitle ell">${mdPreview(r.t.title)}</span><span class="bphase">${r.why || PHASE[r.phase]}</span><span class="bdo ell">${mdPreview(r.doing)}</span><time class="num">${taskDuration(st, r.t, store.clock())}</time></button>
    ${r.sub ? r.sub.rows.map(x => row(x, depth + 1)) : ''}`;
  const label = going ? t('chan.now.stillOut', { n: going }) : t('chan.now.returned');
  return html`<div class="now ${nowPin ? 'pin' : ''} ${going ? 'on' : ''}" id="now">
    <button type="button" class="nowbtn" data-action="now-pin" aria-expanded="${nowPin ? 'true' : 'false'}" aria-controls="board" aria-label="${t('chan.now.aria', { status: label })}">
      <i class="blive ${going ? 'on' : ''}"></i><b>${t('chan.now')}</b>${faces.length ? html`<span class="faces">${faces.map(r => g_(r.w))}</span>` : ''}<span class="num">${label}</span></button>
    <section class="board" id="board" aria-label="${t('chan.now.title')}">
      <header><b>${t('chan.now.title')}</b><span class="mut">${going ? t('chan.now.seeProgress', { n: going }) : t('chan.now.roundReturned')}</span></header>
      ${gs.map(g => html`<div class="bgroup ${g.done ? 'done' : ''}">
        <div class="brow boss">${boss(g)}<i class="role">${t('chan.now.initiator')}</i><span class="bdo ell ${g.boss?.state === 'run' ? 'on' : ''}">${bossLine(st, g)}</span></div>
        ${g.rows.map(r => row(r, 0))}
      </div>`)}
    </section></div>`;
}
const g_ = s => g(s.agent, 'sm bare');

/* ---------- 派活卡片里的“过程” ---------- */
const hasTrail = t => !(t.state === 'asking' || (t.state === 'refused' && !t.ended));
const STEP_IC = { tool: '›', say: '“', think: '…' };
// 过程不求细：一步一行，长的截断，悬停看全的
function stepHTML(x) {
  return html`<li class="tstep k-${x.k} s-${x.s}"><i class="sic" aria-hidden="true">${x.s === 'run' ? '' : STEP_IC[x.k] || '›'}</i><span class="stx" ${x.text.length > 60 ? raw('tabindex="0"') : ''} data-tip="${x.text.length > 60 ? x.text.slice(0, 400) : ''}">${x.k === 'say' ? mdPreview(x.text,400) : x.text.replace(/\s+/g, ' ')}</span>${x.out ? html`<small class="sout">${x.out}</small>` : ''}</li>`;
}
// 卡片上的进度条：一条彩条看出走到哪一段（放行、排队、在做、交回），在做那段一步一小格，旁边一行写现在怎样
const TRACK = lazy([['asking', tk('queue.btn.release')], ['queued', tk('task.queued')], ['run', tk('chan.phase.run')], ['home', tk('chan.track.return')]]);
const TRACK_WORD = lazy({ done: tk('chan.track.done'), now: tk('chan.track.now'), bad: tk('chan.track.bad') });
const TICKS = 40;
function trackHTML(task, x) {
  const T = (st.TRAIL || {})[task.id], steps = T?.steps || [], n = T ? T.total || steps.length : 0, last = steps[steps.length - 1];
  const live = LIVE.includes(task.state), segs = TRACK.filter(([k]) => k !== 'asking' || x || task.state === 'asking');
  const pos = { asking: 'asking', queued: 'queued', flying: 'run', delivered: 'run', home: 'home' }[task.state] || 'queued'; // 不认识的状态按排队画，不至于整条灰
  const badAt = task.state === 'refused' ? (['blocked', 'timeout'].includes(task.reason) && segs[0][0] === 'asking' ? 'asking' : 'queued') : ['lost', 'failed', 'stopped'].includes(task.state) ? 'run' : '';
  const at = segs.findIndex(([k]) => k === (badAt || pos));
  const cls = i => i === at ? (badAt ? 'bad' : task.state === 'home' ? 'done' : 'now') : i < at ? 'done' : '';
  // 在做那段：读到过程时一步一小格（最多画最后 40 步），颜色按动手、说话、想；没读到就是一整条
  const ticks = steps.length ? steps.slice(-TICKS).map((s, i, a) => html`<i class="tk k-${s.k} s-${s.s} ${live && i === a.length - 1 ? 'cur' : ''}"></i>`) : '';
  const seg = ([k, name], i) => html`<span class="tseg g-${k} ${cls(i)} ${k === 'run' && ticks && i <= at ? 'ticks' : ''}" data-tip="${cls(i) ? t('common.labelTip', { label: name, tip: TRACK_WORD[cls(i)] }) : name}">${k === 'run' && i <= at ? ticks : ''}</span>`;
  const head = task.state === 'refused' ? t('notch.notSent') : task.unsure ? t('task.unconfirmed') : task.state === 'lost' ? t('chan.track.noReply') : task.state === 'stopped' ? t('task.stopped') : t('task.failed');
  // 这一行可能被截：字多一点就给悬停提示，也能用键盘聚焦看全
  const ln = (text, cls = '', working = false) => {
    const full = working ? t('chan.track.doing', { emStart: '', emEnd: '', step: text }) : text;
    const content = working ? fill(t('chan.track.doing'), { emStart: html`<em>`, emEnd: html`</em>`, step: text }) : text;
    const tip = full.length > 20;
    return html`<span class="tln ${cls}" ${tip ? raw('tabindex="0"') : ''} data-tip="${tip ? text.slice(0, 400) : ''}">${content}</span>`;
  };
  const shown = last ? mdPreview(last.text) : task.doing || T?.note || t('chan.track.notStarted');
  const line = task.state === 'asking' ? ln(task.paused ? t('parts.heldLong') : t('chan.phase.ask'))
    : task.state === 'queued' ? ln(task.paused ? t('chan.track.queuedPaused') : t('chan.track.queued'))
    : live ? ln(shown, '', !!(last || task.doing))
    : badAt ? ln(!task.failure && taskError(task) ? t('common.labelTip', { label: head, tip: taskError(task) }) : head, 'bad')
    : html`<span class="tln"></span>`;
  const elapsed = taskDuration(st, task, store.clock());
  const meta = n ? html`${t(live ? 'chan.track.step' : 'chan.trail.steps', { n })}${elapsed ? ' · ' : ''}${elapsed}` : elapsed;
  const label = segs.map(([, phase], i) => cls(i) ? t('chan.track.phaseStatus', { phase, status: TRACK_WORD[cls(i)] }) : phase).join(t('common.sep'));
  return html`<div class="mtrack ${live && !task.paused ? 'live' : ''} ${task.paused ? 'paused' : ''} ${badAt ? 'bad' : ''} ${task.state === 'stopped' ? 'stopped' : ''}"><span class="tbar" role="img" aria-label="${label}">${segs.map(seg)}</span>${line}${meta ? html`<span class="tmeta num">${meta}</span>` : ''}</div>`;
}
function trailPanelHTML(task, x) {
  const T = st.TRAIL?.[task.id], isLive = LIVE.includes(task.state);
  const steps = T?.steps || [], n = T?.total || steps.length;
  const fallback = task.steps || [];
  const rawErr = failureDetail(task);
  const track = trackHTML(task, x);
  const rawBlock = rawErr ? html`<p class="td-sec-note td-fail-raw-block">${rawErr}</p>` : '';
  if (!n && !fallback.length) {
    const tip = T?.err || T?.note || (!T || T.busy ? t('data.loading') : isLive ? t('chan.trail.notStarted') : '');
    return html`${track}${rawBlock}${tip ? html`<p class="mut td-sec-note">${tip}</p>` : ''}`;
  }
  return html`${track}${rawBlock}<div class="trail ${isLive ? 'live' : ''}" id="tr-${task.id}">
    ${steps.length ? html`<ol class="tsteps">${steps.map(stepHTML)}</ol>` : lastStepsHTML(task)}
    ${n > steps.length ? html`<p class="mut">${t('chan.trail.partial', { n: steps.length })}</p>` : ''}
    ${T?.note ? html`<p class="mut">${T.note}</p>` : ''}</div>`;
}

function whyChipInfo(task) {
  const w = task.why;
  if (!w) return task.ctx ? { label: t('chan.handoff'), tip: t('tasks.ctx.title'), cls: '' } : null;
  const r = w.rule && ruleById(st, w.rule), sug = w.suggested && keyOfEnd(w.suggested), you = task.from === 'you';
  if (w.kind === 'override') return { label: t(you ? 'tasks.why.overrideYou' : 'tasks.why.overrideLead'), tip: t('tasks.why.overrideTip', { suggested: nameOf(st, sug), who: t(you ? 'tasks.who.you' : 'tasks.who.lead') }), cls: 'over' };
  if (w.kind === 'quota') return { label: t('tasks.why.quotaLabel'), tip: t('tasks.why.quotaTip', { suggested: nameOf(st, sug) }), cls: 'fb' };
  if (w.kind === 'snooze') return { label: t('snooze.why.label'), tip: t('snooze.why.tip', { suggested: nameOf(st, sug) }), cls: 'fb' };
  if (w.kind === 'rule' && r) {
    const index = st.RULES.indexOf(r) + 1;
    return { label: t('tasks.why.ruleLabel', { index }), tip: t('tasks.why.ruleTip', { index, rule: whenOf(r) }), cls: '' };
  }
  if (w.kind === 'lead') return { label: t(you ? 'tasks.why.leadYou' : 'tasks.why.leadLabel'), tip: t(you ? 'tasks.why.leadTipYou' : 'tasks.why.leadTip'), cls: 'lead' };
  return { label: t('chan.handoff'), tip: w.reason || t('chan.handoff'), cls: '' };
}

function filesPanelHTML(task, fInfo) {
  if (task.verification) {
    const v = task.verification, ready = task.state === 'home';
    const result = ready ? !v.retrieved ? 'check.waiting' : v.matched ? 'check.matched' : 'check.state.mismatch' : 'check.isolated';
    return html`<div class="task-changes"><b>${v.via === 'mcp' ? 'MCP' : 'CLI'}</b> <span class="mut">${t(result)}</span></div>`;
  }
  const sep = t('common.listSeparator');
  return html`<div class="task-changes">
    ${fInfo.shortNote ? html`<p class="td-files-note">${fInfo.shortNote}</p>` : ''}
    ${fInfo.files.length ? html`<ul>${fInfo.files.map(f => html`<li><span>${changeKind[f.kind]}</span><div><code>${f.path}</code>
      ${f.preexisting ? html`<small>${t('tasks.changes.preexisting')}</small>` : ''}
      ${fInfo.overlaps.has(f.path) ? html`<small>${t('tasks.changes.overlap', { ids: fInfo.overlaps.get(f.path).join(sep) })}</small>` : ''}</div></li>`)}</ul>`
      : html`<span class="mut">${t(fInfo.recorded === false ? 'tasks.changes.unavailable' : 'tasks.changes.none')}</span>`}
  </div>`;
}

function modelPanelHTML(task, b, mdl) {
  return html`<div class="td-model-info">
    ${mdl ? html`<div class="td-kv"><span class="mut">${t('common.model')}</span>${modelTag(mdl)}</div>` : ''}
    ${task.access ? html`<div class="td-kv"><span class="mut">${t('chan.access.label', { name: AG[b.agent]?.name || b.agent })}</span>${accessTag(task)}</div>` : ''}
    ${b && b.title && !b.stub ? html`<div class="td-kv"><span class="mut">${t('chan.detail.model')}</span><span class="ell">${AG[b.agent]?.name || b.agent} · ${b.title}${b.dev !== st.home ? ` @ ${devShort(b.dev)}` : ''}</span></div>` : ''}
    ${task.via !== 'ssh' ? html`<div class="td-kv"><span class="mut">ID</span><code class="mono">${task.id}</code></div>` : ''}
    ${!task.why && task.ctx ? ctxHTML(task) : ''}
  </div>`;
}

function secondaryPanelHTML(task, openSec, b, x, mdl, fInfo) {
  if (!openSec) return '';
  let inner = '';
  if (openSec === 'trail') inner = trailPanelHTML(task, x);
  else if (openSec === 'context') inner = html`${whyHTML(task)}${ctxHTML(task)}`;
  else if (openSec === 'model') inner = modelPanelHTML(task, b, mdl);
  else if (openSec === 'files') inner = filesPanelHTML(task, fInfo);
  if (!inner) return '';
  return html`<div class="td-sec-body" id="td-sec-${task.id}" data-sec="${openSec}">${inner}</div>`;
}

/* ---------- 左边：消息流与紧凑任务详情 ---------- */
// 谁：头像、名字，对话标题小字跟在后面（悬停看全的）
const who = (s, title) => s.id === 'you' ? html`<span class="who"><span class="g you sm bare">${brand('you')}</span><b>${t('agent.you')}</b></span>`
  : html`<span class="who">${g_(s)}<b>${AG[s.agent].name}</b>${title && s.title && !s.stub && s.title !== AG[s.agent].name ? html`<small class="ell" data-tip="${s.title}">${s.title}</small>` : ''}</span>`;
const devTag = s => s.dev !== st.home ? html`<span class="badge">${devIc(st, s.dev)}${devShort(s.dev)}</span>` : '';
// 状态做成小牌子：颜色跟着状态
const PILL = { asking: 'wait', queued: 'queue', flying: 'run', delivered: 'run', home: 'ok', refused: 'bad', lost: 'bad', failed: 'bad', stopped: 'stop' };
const pill = t => html`<span class="spill p-${PILL[t.state] || 'queue'}">${taskSt(t)}</span>`;

function statusSummaryHTML(task, q, T, F) {
  if (task.state === 'asking') {
    return task.paused ? html`<span class="td-st">${taskSt(task)}</span><span class="mut">${t('parts.heldLong')}</span>` : html`<span class="td-st">${taskSt(task)}</span>`;
  }
  if (task.state === 'queued') return html`<span class="td-st">${taskSt(task)}</span><span class="mut">${t(task.paused ? 'chan.track.queuedPaused' : 'chan.track.queued')}</span>`;
  if (LIVE.includes(task.state)) {
    const last = T?.steps?.at(-1);
    const doing = mdPreview(last?.text || task.doing || T?.note || '');
    return html`<span class="td-st">${taskSt(task)}</span>${doing ? html`<span class="mut ell" data-tip="${doing}">${doing}</span>` : ''}`;
  }
  if (task.state === 'home') {
    if (F?.busy) return html`<span class="mut">${t('chan.reply.loading')}</span>`;
    if (F?.err) return html`<span class="mut">${F.err}</span> <button type="button" class="linkbtn" data-action="msg-full" data-id="${task.id}">${t('common.retry')}</button>`;
    if (!F && store?.loadFull) return html`<button type="button" class="linkbtn" data-action="msg-full" data-id="${task.id}">${t('chan.reply.read')}</button>`;
    return html`<span class="mut">${t('chan.reply.none')}</span>`;
  }
  const err = taskError(task) || REASON[task.reason] || (task.stale ? t('tasks.stale') : '');
  return html`<span class="td-st">${taskSt(task)}</span>${err ? html`<span class="td-err-inline ell" data-tip="${err}">${err}</span>` : ''}`;
}

export function taskCardHTML(task, { inTimeline = false, soloReply = false } = {}) {
  const a = by(st, task.from), b = by(st, task.to);
  if (!a || !b) return '';
  const x = cross(st, task), q = st.Q.find(item => item.band === task.id);
  const F = fullOf(task.id), T = st.TRAIL?.[task.id], asking = task.state === 'asking';
  const replySender = soloReply ? a : b;
  const mdl = mdlOf(task, replySender);
  const fInfo = filesInfo(task, st.T);

  // 1. “发出”预览（独立回信不画发出块；列表视图在顶上保留标题）
  const titleText = mdPreview(task.title);
  const sentRaw = asking ? (task.body || task.preview || task.title || '') : (F?.body || task.body || task.preview || task.title || '');
  const sentKey = `${task.id}:s`, sentOpen = replyFull.has(sentKey);
  const sentNeedsLoad = !asking && !F?.body && st.mode === 'live' && !!store?.loadFull;
  const sentExpandable = needsExpand(sentRaw) || sentNeedsLoad;
  const sentPreview = mdPreview(sentRaw, 260);
  const showSent = !soloReply && (inTimeline || asking || sentExpandable || sentPreview !== titleText);

  // 2. “回信”预览（有 failure 时用一句话说清原因，并保留原始报错细节；没回信时写当前状态）
  const replyRaw = soloReply ? (F?.body || F?.answer || task.preview || task.reply || task.title || '') : (F?.answer || task.reply || '');
  const hasReply = !!replyRaw.trim();
  const hasFailure = !!task.failure;
  const rawErr = failureDetail(task);
  const failCode = hasFailure ? failureCode(task.failure) : '';
  const showRawInline = hasFailure && !hasReply && failCode === 'unknown' && !!taskError(task);
  const replyKey = `${task.id}:r`, replyOpen = replyFull.has(replyKey);
  const replyNeedsLoad = !soloReply && !F?.answer && st.mode === 'live' && !!store?.loadFull && task.state === 'home';
  const replyExpandable = (hasReply && (needsExpand(replyRaw) || replyNeedsLoad)) || (showRawInline && needsExpand(taskError(task)));

  // 3. 次要信息合成一行可点小标签（同时只开一个，默认全收）
  const openSec = openSectionOf(expandedSections, task.id);
  const stepsN = T?.total || T?.steps?.length || (task.steps?.length || 0);
  const showTrailChip = !soloReply && hasTrail(task) && (stepsN > 0 || !!task.dur || LIVE.includes(task.state) || (hasFailure && !!rawErr));
  const elapsed = taskDuration(st, task, store.clock());
  const trailLabel = stepsN ? html`${t('chan.detail.steps', { n: stepsN })}${elapsed ? ' · ' : ''}${elapsed}` : elapsed || t('chan.trail');
  const whyInfo = !soloReply ? whyChipInfo(task) : null;
  const showModelChip = !!mdl || !!task.access;
  const showFilesChip = fInfo.hasAny;
  const chip = (sec, label, tip = '', cls = '') => html`<button type="button" class="td-chip ${cls}" data-action="msg-section" data-k="${task.id}:${sec}" aria-expanded="${bool(openSec === sec)}" aria-controls="td-sec-${task.id}" ${tip ? html`data-tip="${tip}"` : ''}>${label}</button>`;

  // 4. 操作：当下要处理的留在明面；复制回信、转交、再问用图标；验收和接回指令收进“⋯”菜单
  const ask = html`${leftHTML(q, store.clock())}${decideHTML(st, task, q, { pri: 'act pri', sec: 'act' })}`;
  const reroute = hasFailure ? html`<button type="button" class="act pri" data-action="task-reroute" data-id="${task.id}">${t('chan.detail.reroute')}</button>` : '';
  const once = singleTurn(st, replySender);
  const canJump = !once && replySender.id !== 'you' && st.SETUP?.capabilities?.agentWindow !== false && !replySender.wireSession && !(replySender.stub && live());
  const accepted = task.review?.accepted === true;
  const review = task.state === 'home' && reviewLabel(task.review);
  const reviewReason = !accepted && review && task.review.reason;
  const cmd = task.via === 'ssh' ? '' : readCommand(task.id, st.SETUP?.pigeonScript);
  const showMoreMenu = task.state === 'home' && (hasReply || accepted);
  const menuOpen = showMoreMenu && openMenu === task.id;

  const bt = !inTimeline && !soloReply && task.kind !== '新开对话' && !b.stub && b.title && !String(task.title).startsWith(String(b.title).slice(0, 12)) ? b.title : '';
  return html`<article class="msg card td-card ${task.state} ${LIVE.includes(task.state) ? 'going' : ''} ${inTimeline ? 'in-tl' : ''} ${soloReply ? 'solo' : ''}" id="m-${task.id}" data-id="${task.id}">
    ${!inTimeline ? html`<header class="mh">${soloReply
      ? html`${who(a, true)}<span class="rtag">${t('notch.over.reply')}</span>${devTag(a)}<span class="sp"></span><time class="num">${task.time}</time>`
      : html`${who(a, a.id !== 'you')}${task.fromDevice ? html`<span class="badge">${task.fromDevice}</span>` : ''}<span class="arrowto" aria-hidden="true">→</span>${who(b, false)}${bt ? html`<small class="ell" data-tip="${b.title}">${bt}</small>` : ''}${x ? devTag(b) : ''}<span class="sp"></span>${pill(task)}<time class="num">${task.time}</time>`}</header>` : ''}
    ${!inTimeline && !soloReply ? html`<div class="td-title">${titleText}</div>` : ''}
    <div class="td-main">
      <div class="td-pair">
        ${showSent ? html`<div class="td-blk td-sent" id="s-${task.id}">
          <span class="td-lbl">${t('chan.detail.sent')}</span>
          <div class="td-val">
            ${asking
              ? html`<div class="td-text pre ${sentOpen ? 'full' : 'clamp'}">${sentRaw}</div>${cutHTML(q)}`
              : sentOpen
                ? html`<div class="td-text full">${F?.busy ? html`<span class="mut">${t('common.readFullBusy')}</span>` : mdBlock(sentRaw)}</div>`
                : html`<div class="td-text clamp">${sentPreview}</div>`}
            ${F?.err ? html`<p class="td-err">${F.err} <button type="button" class="linkbtn" data-action="msg-full" data-id="${task.id}">${t('common.retry')}</button></p>` : ''}
          </div>
          ${sentExpandable ? html`<button type="button" class="td-exp" data-action="reply-more" data-k="${sentKey}" data-id="${task.id}" aria-expanded="${bool(sentOpen)}">${t(sentOpen ? 'common.collapse' : 'chan.detail.expand')}</button>` : ''}
        </div>` : ''}
        <div class="td-blk td-reply ${hasFailure && !hasReply ? 'is-fail' : !hasReply ? 'is-status' : ''}" id="r-${task.id}">
          <span class="td-lbl">${t(hasFailure && !hasReply ? 'chan.detail.failed' : 'chan.detail.reply')}</span>
          <div class="td-val">
            ${hasFailure && !hasReply
              ? (showRawInline
                ? html`<div class="td-text td-fail-msg ${replyOpen ? 'full' : 'clamp'}"><span class="td-fail-raw">${taskError(task)}</span></div>`
                : html`<div class="td-text td-fail-msg"><span>${failureText(task.failure)}</span>${rawErr ? html`<i class="htip td-fail-tip" tabindex="0" data-tip="${rawErr.slice(0, 400)}" aria-label="${rawErr.slice(0, 400)}">${icon('help')}</i>` : ''}</div>`)
              : hasReply
                ? (replyOpen
                  ? html`<div class="td-text full">${F?.busy ? html`<span class="mut">${t('common.readFullBusy')}</span>` : mdBlock(replyRaw)}</div>`
                  : html`<div class="td-text clamp">${mdPreview(replyRaw, 260)}</div>`)
                : html`<div class="td-status-line">${statusSummaryHTML(task, q, T, F)}</div>`}
          </div>
          ${replyExpandable ? html`<button type="button" class="td-exp" data-action="reply-more" data-k="${replyKey}" data-id="${task.id}" aria-expanded="${bool(replyOpen)}">${t(replyOpen ? 'common.collapse' : 'chan.detail.expand')}</button>` : ''}
        </div>
      </div>
      ${outputsHTML(task)}
    </div>
    <footer class="td-foot">
      <div class="td-chips">
        ${showTrailChip ? chip('trail', trailLabel, t('chan.trail')) : ''}
        ${whyInfo ? chip('context', whyInfo.label, whyInfo.tip, whyInfo.cls) : ''}
        ${showModelChip ? chip('model', mdl ? mdl.m : accessTag(task), mdl ? t('chan.detail.model') : '') : ''}
        ${showFilesChip ? chip('files', fInfo.verification ? t('check.title') : fInfo.files.length ? t('chan.detail.files', { n: fInfo.files.length }) : t('tasks.changes.title')) : ''}
        ${review ? html`<span class="td-acc ${accepted ? '' : 'review-returned'}">${accepted ? icon('check') : ''}${review}</span>` : ''}
        ${reviewReason ? html`<span class="review-reason">${reviewReason}</span>` : ''}
      </div>
      <div class="td-acts">
        ${ask}${reroute}${recoverBtn(task, 'act pri')}${stopBtn(task, 'act')}${retryBtn(task, hasFailure ? 'act' : 'act pri')}
        ${hasReply ? html`<button type="button" class="act ic" data-action="copy-reply" data-id="${task.id}" aria-label="${t(F?.answer ? 'tasks.review.copyReply' : 'tasks.review.copyPreview')}" data-tip="${t(F?.answer ? 'tasks.review.copyReply' : 'tasks.review.copyPreview')}">${icon('copy')}</button>` : ''}
        ${hasReply ? html`<button type="button" class="act ic" data-action="chan-fwd" data-own="${soloReply ? 'true' : 'false'}" data-id="${task.id}" data-s="${replySender.id}" aria-label="${t('chan.reply.forward')}" data-tip="${t('chan.reply.forward')}">${icon('send')}</button>` : ''}
        ${!once && replySender.id !== 'you' ? html`<button type="button" class="act ic" data-action="chan-ask" data-s="${replySender.id}" data-id="${task.id}" aria-label="${t('chan.reply.askAgain')}" data-tip="${t('chan.reply.askAgain')}">${icon('at')}</button>` : ''}
        ${canJump ? html`<button type="button" class="act ic" data-action="jump" data-s="${replySender.id}" aria-label="${jumpLabel(st, replySender)}" data-tip="${jumpLabel(st, replySender)}">${icon('jump')}</button>` : ''}
        ${showMoreMenu ? html`<span class="td-more-wrap">
          <button type="button" class="act ic td-more-btn" id="td-more-${task.id}" data-action="td-more" data-id="${task.id}" aria-haspopup="menu" aria-expanded="${bool(menuOpen)}" aria-controls="td-menu-${task.id}" aria-label="${t('chan.detail.more')}" data-tip="${t('chan.detail.more')}">${icon('more')}</button>
          ${menuOpen ? html`<div class="td-menu" id="td-menu-${task.id}" role="menu" aria-labelledby="td-more-${task.id}">
            <button type="button" role="menuitem" class="td-mi" data-action="review-task" data-id="${task.id}" data-accept="${accepted ? 'no' : 'yes'}">${icon('check')}<span>${t(accepted ? 'tasks.review.undo' : 'tasks.review.accept')}</span></button>
            ${cmd ? html`<button type="button" role="menuitem" class="td-mi" data-action="copy-read" data-id="${task.id}" data-tip="${t('tasks.review.readTip')}">${icon('copy')}<span>${t('tasks.review.copyRead')}</span></button>` : ''}
          </div>` : ''}
        </span>` : ''}
      </div>
    </footer>
    ${secondaryPanelHTML(task, openSec, replySender, x, mdl, fInfo)}
  </article>`;
}
function taskMsg(m) {
  return taskCardHTML(m.t, { inTimeline: false, soloReply: false });
}
// 单独一条回信（本来就是回信的任务）
function replyMsg(m) {
  return taskCardHTML(m.t, { inTimeline: false, soloReply: true });
}
const noteMsg = m => html`<article class="msg card note" id="m-${m.id}"><header class="mh">${who({ id: 'you' }, false)}<span class="rtag">${t('chan.note')}</span><span class="sp"></span><time class="num">${m.time}</time></header><div class="mtext">${mdBlock(m.text)}</div></article>`;

function streamHTML(c) {
  const all = streamOf(st, c, notesOf(c));
  // 派活的回信放进派活那张卡片里
  const replies = new Map(all.filter(m => m.thread).map(m => [m.thread, m]));
  const msgs = all.filter(m => !m.thread).map(m => m.kind === 'task' && replies.has(m.id) ? { ...m, reply: replies.get(m.id) } : m);
  const body = msgs.length ? msgs.map(m => m.kind === 'task' ? taskMsg(m) : m.kind === 'reply' ? replyMsg(m) : noteMsg(m))
    : html`<div class="empty pad" id="empty"><p>${t('chan.empty')}</p></div>`;
  return html`<div class="stream" data-part="stream" role="log" aria-label="${t('chan.stream.aria', { name: c.name })}">${body.length ? html`<div class="dayline" id="day"><span>${t('common.today')}</span></div>` : ''}${body}</div>`;
}

/* ---------- 左边：输入框 ---------- */
const takeable = m => canTake((st.CONN[m.dev] || []).find(x => x.a === m.agent));
const noteMode = () => !live() && ui.chan.mode === 'note';
function picksHTML(c) {
  if (st.SETUP?.capabilities?.projectChannels && !store.picksOf(c.id).length && !mentionsOf(st, c).length) {
    return html`<div class="cmp-top" data-part="picks"><span class="mut">${t('chan.order.empty')}</span>
      <button type="button" class="ghost sm" data-action="nav" data-v="conn">${t('conn.agents.add')}</button></div>`;
  }
  const who = noteMode() ? html`<span class="mut">${t('chan.note.onlyHere')}</span>`
    : recipientsHTML(st, c, store.picksOf(c.id), busy(c.id));
  return html`<div class="cmp-top" data-part="picks">${who}
    ${live() ? '' : html`<div class="seg sm">${[['task', 'common.assign'], ['note', 'chan.note']].map(([k, key]) => html`<button type="button" data-action="chan-mode" data-m="${k}" aria-pressed="${ui.chan.mode === k ? 'true' : 'false'}" ${busy(c.id) ? raw('disabled') : ''}>${t(key)}</button>`)}</div>`}</div>`;
}
// 实时更新时留下原生控件，尤其不能在拖动途中换掉滑块。已操作过的表单值不会自动跟随属性变化。
function updatePicks(c) {
  const box = mpart(root, 'picks', picksHTML(c));
  if (!box) return;
  for (const el of box.querySelectorAll('select, input')) {
    const value = el.tagName === 'SELECT' ? el.querySelector('option[selected]')?.value : el.getAttribute('value');
    if (value != null && el.value !== value) el.value = value;
  }
  const ta = $('#chan-input', root);
  ta.placeholder = inputHint();
  $('[data-action="chan-at"]', root).hidden = noteMode();
}
function changeRecipient({ d, value }) {
  const c = current(), i = +d.i;
  if (!c || locked() || noteMode()) return;
  const action = d.action, picks = editRecipient(st, c, store.picksOf(c.id), i, action, value);
  if (!picks) { updatePicks(c); return; }
  store.setPicks(picks, c.id);
  if (action === 'chan-reset' || (action === 'chan-model' && value === 'custom')) {
    queueMicrotask(() => root && $(`#co-${action === 'chan-reset' ? 'model' : 'custom'}-${i}`, root)?.focus());
  }
}
const inputHint = () => t(noteMode() ? 'chan.input.note' : 'chan.order.task');
const composerHTML = c => html`<div class="composer" data-part="composer">${picksHTML(c)}
  <div class="cmp-box"><textarea id="chan-input" data-focus="chan-input" aria-controls="mention" aria-autocomplete="list" rows="2" placeholder="${inputHint()}" aria-label="${t('chan.input.aria', { name: c.name })}"></textarea>
    <div class="mention" id="mention" role="listbox" hidden></div>
    <div class="cmp-act"><span class="mut kbd">${t('chan.input.sendShortcut', { keys: st.SETUP?.platform === 'windows' ? 'Ctrl+Enter' : '⌘↩' })}</span><button class="ghost icon-btn" type="button" data-action="chan-at" aria-label="${t('chan.pick.at')}" data-tip="${t('chan.pick.at')}">${icon('at')}</button><button class="ghost" type="button" data-action="chan-stop" data-tip="${t('chan.send.stopTip')}" hidden>${t('chan.send.stop')}</button><button class="btn" type="button" data-action="chan-send">${icon('send')}${t('compose.send')}</button></div></div></div>`;

/* ---------- 频道头：成员弹层 ---------- */
function setPeople(open, restore = false) {
  const c = current();
  if (!c || ui.chan.people === open) return;
  ui.chan.people = open;
  if (open) { nowPin = false; hideMenu(); }
  mpart(root, 'chhead', chheadHTML(c));
  if (open) $('#ch-people .people-h button', root)?.focus();
  else if (restore) $('#ch-members', root)?.focus();
}

function peopleHTML(c) {
  if (!ui.chan.people) return html`<aside class="people" id="ch-people" hidden></aside>`;
  const leadIds = [...new Set([c.lead, ...(c.leads || [])].filter(id => id && id !== 'you'))];
  const leadSessionsList = leadIds.map(id => by(st, id)).filter(s => s && !singleTurn(st, s));
  // ACP 不提供可续聊的对话。已接入 MCP 的指挥仍按身份展示。
  const acpLeads = leadsOf(st).filter(l => isAcp(l.agent) && l.dev === st.home);
  const hasLead = leadSessionsList.length || acpLeads.length;
  const row = (s, role) => html`<div class="prow">${ava(s, s.state)}<button type="button" class="pmain" data-action="chan-mention" data-s="${s.id}" data-tip="${t('chan.people.mention')}">
      <b>${AG[s.agent].name}${role ? html`<i class="role">${role}</i>` : ''}</b><small class="ell">${s.title}</small>${modelTag(mdlOf(null, s))}</button>
      ${stTag(s.state)}</div>`;
  const byDev = {};
  c.members.map(id => by(st, id)).filter(s => s && !singleTurn(st, s)).forEach(s => (byDev[s.dev] ??= []).push(s));
  const devs = Object.keys(byDev).sort((a, b) => (a === st.home ? -1 : b === st.home ? 1 : 0));
  const rest = st.S.filter(s => !singleTurn(st, s) && !s.parent && !s.relay && !leadIds.includes(s.id) && !c.members.includes(s.id));
  return html`<aside class="people" id="ch-people" role="dialog" aria-label="${t('chan.people')}">
    <div class="people-h"><b>${t('chan.people')}</b><span class="sp"></span><button class="px" type="button" data-action="chan-people" aria-label="${t('chan.people.close')}">${icon('x')}</button></div>
    <h3>${t('stage.leader')}</h3>${leadSessionsList.map(s => row(s, ''))}
    ${acpLeads.map(l => html`<div class="prow">${ava(l)}<div class="pmain"><b>${AG[l.agent].name}</b><small>${t('agents.acp.send')}</small></div></div>`)}
    ${hasLead ? '' : html`<div class="prow"><span class="g you">${brand('you')}</span><div class="pmain"><b>${t('agent.you')}</b><small>${t('chan.people.youLead')}</small></div></div>`}
    ${devs.map(d => html`<h3>${devIc(st, d)}${t('chan.people.deviceCount', { name: st.DEV[d]?.name || d, n: byDev[d].length })}</h3>${byDev[d].map(s => row(s, ''))}`)}
    ${!hasLead ? '' : html`<h3>${t('agent.you')}</h3><div class="prow"><span class="g you">${brand('you')}</span><div class="pmain"><b>${t('agent.you')}</b><small>${t(live() ? 'chan.people.youLive' : 'chan.people.youDemo')}</small></div></div>`}
    ${live() ? '' : html`<details class="pull"><summary class="ghost">${icon('plus')}${t('chan.people.add')}</summary>
      ${rest.length ? rest.map(s => html`<button type="button" class="prow pick-in" data-action="chan-pull" data-s="${s.id}">${ava(s, s.state)}<span class="pmain"><b>${AG[s.agent].name}</b><small class="ell">${s.title} · ${devShort(s.dev)}</small></span></button>`) : html`<p class="mut">${t('chan.people.allHere')}</p>`}
    </details>`}</aside>`;
}

function stopTimeline() {
  timeline?.stop(); timeline = null;
}
// 时间线里展开任务：直接展示“发出”和“回信”两块预览，不重复时间线那一行的双方名字和标题。
function timelineContent(row, back) {
  const task = row.task;
  return taskCardHTML(task, { inTimeline: true, soloReply: !back && row.kind === 'reply' });
}

function updateStream(main, c) {
  if (!isTimeline()) { mpart(main, 'stream', streamHTML(c)); return; }
  timeline ||= mountTimeline($('[data-part="stream"]', main));
  timelineHistory = timeline.update(st, c, {
    expanded: timelineHistory, focusId: ui.chan.focus,
    detailId: opened.has(timelineDetail) ? timelineDetail : '',
    detailBack: timelineBack, detail: timelineContent,
    outputUrl: (id, path) => store.outputUrl?.(id, path), notes: notesOf(c), note: noteMsg,
  });
}
// 就地改消息流：元素都留着，滚动位置不动
function redrawStream() {
  const c = current(); if (c && root) updateStream($('#chmain', root), c);
}

/* ---------- 画 ---------- */
function draw(changed) {
  if (!root) return;
  if (changed?.size === 1 && changed.has('ui.chan.picks')) {
    const c = current();
    if (c) updatePicks(c);
    return;
  }
  chans();
  const c = current();
  if (c && ui.chan.id !== c.id && ui.chan.id !== 'all') ui.chan.id = c.id;
  if (!c || cur !== c.id) { ui.chan.people = false; menu.open = false; openMenu = ''; }
  mpart(root, 'chlist', chlistHTML());
  const main = $('#chmain', root);
  if (ui.chan.id === ASSISTANT) {
    if (!unAssistant) {
      stopTimeline();
      if (unTasks) { unTasks(); unTasks=null; }
      cur=null; nowPin=false;
      unAssistant=mountAssistant(main,store);
    }
    return;
  }
  if (unAssistant) { unAssistant(); unAssistant=null; main.className='chmain'; main.innerHTML=''; }
  if (!c) { // 全部任务
    if (!unTasks) { stopTimeline(); main.className = 'chmain all'; main.innerHTML = ''; unTasks = mountTasks(main); cur = null; nowPin = false; }
    return;
  }
  if (unTasks) { unTasks(); unTasks = null; }
  const fresh = !cur || cur !== c.id || !$('[data-part="stream"]', main);
  const confirming = ui.chan.focusKind === 'confirm' && c.tasks.includes(ui.chan.focus);
  if (confirming) {
    opened.add(ui.chan.focus);
    timelineDetail = ui.chan.focus; timelineBack = false;
  }
  if (fresh) {
    main.className = 'chmain';
    nowPin = false; composing = false;
    stopTimeline(); timelineHistory = false; timelineDetail = confirming ? ui.chan.focus : ''; timelineBack = false;
    patch(main, html`${chheadHTML(c)}${isTimeline() ? timelineShell(c) : streamHTML(c)}${composerHTML(c)}`);
    if (isTimeline()) updateStream(main, c);
    cur = c.id;
    busyBtn();
    if (!ui.chan.focus) toBottom(true);
  } else {
    // 就地改，不整块换掉：换掉的话新的那块从顶上开始，看着像整页又滚了一遍。贴着底的，有新内容时直接留在底上
    const sv = $('[data-part="stream"]', main), near = sv.scrollHeight - sv.scrollTop - sv.clientHeight < 80, h = sv.scrollHeight;
    mpart(main, 'chhead', chheadHTML(c));
    if (isTimeline() !== sv.classList.contains('tl-view')) {
      stopTimeline();
      part(main, 'stream', isTimeline() ? timelineShell(c) : streamHTML(c));
      if (isTimeline()) updateStream(main, c);
      if (!ui.chan.focus) toBottom(true);
    } else {
      updateStream(main, c);
      if (followBottom(near,h,sv.scrollHeight,changed)) sv.scrollTop = sv.scrollHeight;
    }
    updatePicks(c);
  }
  // 输入框里的字就是这个频道的草稿：打字时一直相同；重挂载、换频道回来由这里换上（发完清草稿走 ui.chan.draft）
  const ta = $('#chan-input', main), v = ta && draftSync({ value: ta.value, draft: store.draftOf(c.id), fresh, composing });
  if (v != null) { ta.value = v; autosize(ta); }
  prune();
  store.chanSeen(c.id, replyCount(streamOf(st, c, [])));
  flashFocus();
  wantTrails(c);
}
// 要读过程的：在路上的活每隔 POLL 读一次；展开了的、做完的读一次（状态变了再读一次）
const POLL = 3000;
const STATIC = ['relay', 'agy', 'ssh'];
function wantTrails(c, tick = false) {
  if (!c || !store.loadTrail) return;
  const T = st.TRAIL || {}, board = new Set();
  const collect = r => { board.add(r.t.id); r.sub?.rows.forEach(collect); };
  for (const group of boardOf(st, c)) group.rows.forEach(collect);
  for (const id of c.tasks) {
    const t = st.T.find(x => x.id === id); if (!t || t.state === 'asking') continue;
    const f = T[id], live = LIVE.includes(t.state);
    if (f && f.busy) continue;
    // 读一次就知道的：经中继站、经 Antigravity 应用的读不到过程，排队的还没开始，不用每几秒再读
    const still = f && (STATIC.includes(f.source) || t.state === 'queued') && f.state === t.state;
    if (live ? (!f || (tick && !still)) : (opened.has(id) || board.has(id)) && (!f || f.state !== t.state)) store.loadTrail(id);
  }
}

function toBottom(instant) {
  const sv = $('[data-part="stream"]', root);
  if (sv) sv.scrollTo({ top: sv.scrollHeight, behavior: instant || reduce ? 'auto' : 'smooth' });
}
// 只滚动消息区。回复定位在回程，长详情按标题定位。等频道列与内容排好后再对齐一次。
let focusFrame = 0;
function flashFocus() {
  const id = ui.chan.focus, back = ui.chan.focusKind === 'back';
  if (!id) return;
  ui.chan.focus = ''; ui.chan.focusKind = '';
  const key = CSS.escape(id), stream = $('[data-part="stream"]',root);
  if (!stream) return;
  const el = (back && $(`#tl-back-${key}`,stream)) || $(`#tl-${key}`,stream) || $(`#m-${key}`,stream);
  if (!el) return;
  const align = () => {
    if (!el.isConnected || !stream.contains(el)) return;
    const entry = $('.tl-entry',el) || el;
    const target = entry.getBoundingClientRect(), frame = stream.getBoundingClientRect();
    const expanded = entry.getAttribute('aria-expanded') === 'true' || target.height > frame.height * .65;
    const inset = expanded ? 12 : Math.max(8, (frame.height - target.height) / 2);
    stream.scrollTop += target.top - frame.top - inset;
    return entry;
  };
  cancelAnimationFrame(focusFrame);
  align();
  focusFrame = requestAnimationFrame(() => {
    const entry = align();
    if (!entry) return;
    if (entry.matches('button')) entry.focus({ preventScroll:true });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  });
}
// 展开、收起这些只留还在任务列表里的那几件（键是任务编号，或者“编号:第几步”“编号:r”）
function prune() {
  const ids = new Set(st.T.map(t => t.id)), keep = k => ids.has(k) || ids.has(String(k).slice(0, String(k).lastIndexOf(':')));
  for (const xs of [opened, expandedSections, replyFull]) for (const k of [...xs.keys()]) if (!keep(k)) xs.delete(k);
  if (openMenu && !ids.has(openMenu)) openMenu = '';
}
// 输入框跟着字数长高，最多 160；空着时回到两行。宽度还是 0（刚挂上、换页动画里）时量不准，留到下一帧再量；已经不在页面上了就不量
const autosize = ta => {
  if (!ta.isConnected) return;
  if (!ta.value) { ta.style.height = ''; return; }
  if (!ta.clientWidth) { requestAnimationFrame(() => autosize(ta)); return; }
  ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px';
};

/* ---------- @ 候选框 ---------- */
function remainingMentions(c, q) {
  const used = new Set(store.picksOf(c.id).map(recipientId));
  return mentionsOf(st, c, q).filter(m => {
    if (used.has(recipientId(m))) return false;
    const choices = m.fresh && destination(st, c, m)?.choices;
    return !choices?.length || choices.some(d => !used.has(recipientId({ ...m, destinationId:d.id })));
  });
}
function showMenu(list, at, i = 0) {
  const box = $('#mention', root);
  if (!box) return;
  menu = { open: list.length > 0, list, i, at };
  if (!menu.open) { hideMenu(); return; }
  const row = (m, i) => html`<button type="button" class="mopt ${i === menu.i ? 'on' : ''}" id="mention-${i}" role="option" tabindex="-1" aria-selected="${i === menu.i ? 'true' : 'false'}" data-action="chan-pick" data-i="${i}">${g(m.agent, 'sm')}<b>${m.label}</b><small class="ell">${m.sub}</small>${m.dev !== st.home ? html`<span class="badge">${devIc(st, m.dev)}${devShort(m.dev)}</span>` : ''}${m.lead ? html`<i class="role">${t('stage.leader')}</i>` : ''}</button>`;
  const inChan = list.filter(m => !m.fresh), fresh = list.filter(m => m.fresh);
  patch(box, html`${inChan.length ? html`<h4>${t('chan.mention.existing')}</h4>${inChan.map(m => row(m, list.indexOf(m)))}` : ''}${fresh.length ? html`<h4>${t('compose.newSession')}</h4>${fresh.map(m => row(m, list.indexOf(m)))}` : ''}`);
  box.hidden = false;
  $('#chan-input', root).setAttribute('aria-activedescendant', 'mention-' + i);
  $('.mopt.on', box)?.scrollIntoView({ block: 'nearest' });
}
function hideMenu() {
  menu.open = false;
  const box = $('#mention', root);
  if (box) box.hidden = true;
  $('#chan-input', root)?.removeAttribute('aria-activedescendant');
}
function onInput(e) {
  const ta = e.target; if (ta.id !== 'chan-input') return;
  const c = current(); store.chanDraft(ta.value, c?.id); autosize(ta);
  const hit = c && !noteMode() && !busy(c.id) && mentionAt(ta.value, ta.selectionStart);
  if (hit) showMenu(remainingMentions(c, hit.q), hit.at); else hideMenu();
}
// 输入法组合开始、结束：结束时把定下来的字记进草稿（有的浏览器组合结束后不再发 input）
function onCompose(e) {
  if (e.target.id !== 'chan-input') return;
  composing = e.type === 'compositionstart';
  if (!composing) store.chanDraft(e.target.value, current()?.id);
}
function choose(i) {
  const m = menu.list[i], ta = $('#chan-input', root);
  if (!m || !ta || locked()) return;
  if (!takeable(m)) { hideMenu(); toast(t('chan.pick.unavailable')); return; }
  // 把打了一半的 @xxx 从输入框里去掉，换成上面的一个标签
  if (menu.at >= 0) { const end = ta.selectionStart; ta.value = ta.value.slice(0, menu.at) + ta.value.slice(end).replace(/^\s/, ''); ta.setSelectionRange(menu.at, menu.at); store.chanDraft(ta.value, current()?.id); }
  hideMenu();
  store.chanPick({ ...m, picked: true });
  ta.focus();
}
function onKeydown(e) {
  if (ui.chan.id===ASSISTANT) return;
  if (e.isComposing || composing) return;
  if (e.key === 'Escape' && openMenu) {
    e.preventDefault(); e.stopPropagation();
    const id = openMenu; openMenu = ''; redrawStream();
    $(`#td-more-${CSS.escape(id)}`, root)?.focus();
    return;
  }
  if (openMenu && e.target.closest?.('.td-menu') && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
    const items = [...e.target.closest('.td-menu').querySelectorAll('[role="menuitem"]')];
    const i = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (items.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    if (items[i]) { e.preventDefault(); items[i].focus(); }
    return;
  }
  if (e.key === 'Escape' && ui.chan.people) {
    e.preventDefault(); e.stopPropagation(); setPeople(false, true); return;
  }
  if (e.key === 'Escape' && e.target.closest?.('#now')) { e.preventDefault(); nowPin = false; e.target.blur(); const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); return; }
  if (e.target.closest?.('.co-rows')) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
    return;
  }
  if (e.target.id !== 'chan-input') return;
  if (menu.open) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); showMenu(menu.list, menu.at, (menu.i + (e.key === 'ArrowDown' ? 1 : -1) + menu.list.length) % menu.list.length); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menu.i); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenu(); return; }
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); return; }
  // 输入框空着时按退格，去掉最后一个 @ 的标签
  const n = store.picksOf(current()?.id).length;
  if (e.key === 'Backspace' && !e.target.value && n && !busy() && !noteMode()) { e.preventDefault(); store.chanUnpick(n - 1, current().id); }
}

/* ---------- 发出 ---------- */
// 发出按钮、@ 按钮：这个频道正在发时按不了，换成可以点“停止等待”
const busyBtn = () => {
  const on = busy(), r = root || document;
  const b = $('[data-action="chan-send"]', r); if (b) { b.disabled = on; b.setAttribute('aria-busy', on ? 'true' : 'false'); }
  const a = $('[data-action="chan-at"]', r); if (a) { a.disabled = on; a.hidden = noteMode(); }
  const x = $('[data-action="chan-stop"]', r); if (x) x.hidden = !on;
};
// 这个频道正在发：改“交给”的地方都先拦下
const locked = () => { const on = busy(); if (on) toast(t('chan.send.locked')); return on; };
// stop 是停止等待的函数，给了就是锁上，不给就是解开。别的频道照常能发
const lock = (cid, stop) => {
  if (stop) sending.set(cid, stop); else sending.delete(cid);
  const c = current();
  if (!root || c?.id !== cid) return;
  busyBtn(); if (stop) hideMenu();
  updatePicks(c);
};
const toName = x => {
  const name = x.label;
  if (x.lead && !x.picked) return t('chan.boss.named', { name });
  if (!x.fresh) return t('notch.queue.fromIn', { name, title: x.sub });
  return x.dev !== st.home ? t('chan.send.targetRemote', { name, dev: devShort(x.dev) }) : t('chan.send.targetLocal', { name });
};
const WHY_NOT = lazy({ offline: tk('chan.send.offline'), no_target: tk('reason.no_target'), snoozed: tk('snooze.refused'), unknown: tk('common.sendUnknown') });
async function send(approved) {
  const c = current(), ta = $('#chan-input', root);
  if (!c || !ta || busy(c.id) || composing) return;
  const text = ta.value.trim(), cid = c.id;
  if (!text) { ta.focus(); return; }
  // 发完：草稿和“交给”都记在 store 里（按频道），清草稿发 ui.chan.draft，输入框跟着清；发的时候又改过字的不清。
  // 还在这个频道、框里还是发出去的那段字：马上清掉，免得再按 ⌘↩ 又发一遍
  const done = () => {
    if (store.draftOf(cid).trim() === text) store.clearDraft(cid);
    store.setPicks([], cid);
    const ta = root && current()?.id === cid ? $('#chan-input', root) : null;
    if (ta && !composing && clearsSent(ta.value, text)) { ta.value = ''; autosize(ta); }
  };
  if (!live() && ui.chan.mode === 'note') { store.chanNote(cid, text); done(); return; }
  // 抄一份：发的这段时间“交给”变了，结果也和这一份对上
  const picked = [...store.picksOf(cid)];
  const targets = targetsOf(st, c, picked);
  const blocked = targets.findIndex(m => m.uncertain);
  if (blocked >= 0) {
    toast(t('chan.order.checkFirst'));
    $(`[data-action="chan-checked"][data-i="${blocked}"]`,root)?.focus();
    return;
  }
  const issues = targets.map(m => recipientIssue(st, c, m) || (!takeable(m) ? 'chan.pick.unavailable' : ''));
  const unresolved = issues.findIndex(Boolean);
  if (unresolved >= 0) {
    toast(t(issues[unresolved]));
    ($('#co-destination-' + unresolved, root) || $('#co-agent-' + unresolved, root))?.focus();
    return;
  }
  const invalid = targets.findIndex(m => {
    if (!m.order?.custom || !channelOrder(st, m)) return false;
    const id = m.order.model.trim();
    return !id || (m.agent === 'minimax' && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(id));
  });
  if (invalid >= 0) { toast(t('chan.order.invalid')); $('#co-custom-' + invalid, root)?.focus(); return; }
  // 对话撞号时，界面编号只用于定位，送出仍用该设备的原编号。
  const wireTargets = targets.map(m => {
    const session = m.session && (m.endpoint || sameSession(st, m)?.wireSession);
    return session ? { ...m, session } : m;
  });
  if (!targets.some(takeable)) {
    toast(t(mentionsOf(st, c).length ? 'chan.order.agent' : 'chan.order.empty'));
    $('#co-agent-0', root)?.focus();
    return;
  }
  // 点名派给暂时停用中的：先问用户这一次照不照派。问的时候草稿、收件人可能变了，答应后从头再核对一遍
  const paused = [...new Set(targets.filter(m => takeable(m) && (!m.lead || m.picked)).map(m => m.agent))]
    .filter(a => anySnoozed(st, [a]));
  const signature = JSON.stringify([cid, text, wireTargets, paused, st.SRV?.snooze]);
  if (approved && approved !== signature) return;
  if (paused.length && !approved) {
    if (await askSnoozed(st, paused)) return send(signature);
    return;
  }
  // 每个对象各算各的：发出了的从“交给”里去掉；有没发出的、不知道发没发出的，字留着，“交给”里只剩它们
  const got = r => {
    if (!r || r.empty) return;
    const rs = r.results || [], { bad, unsure, picks, clear } = afterSend(picked.length ? targets : [], targets, rs);
    if (clear) done(); else store.setPicks(!picked.length && bad.length ? bad : picks, cid);
    const ok = targets.filter((x, i) => rs[i] && !bad.includes(x) && !unsure.includes(x) && rs[i].result !== 'skip'), asking = rs.filter(x => x.result === 'asking').length;
    const sent = ok.length ? t(asking ? 'chan.send.confirmPending' : 'chan.send.sent', { names: ok.map(toName).join(t('common.listSep')), n: asking }) : '';
    const why = x => {
      const e = rs[targets.indexOf(x)] || {};
      return t('common.labelTip', { label: toName(x), tip: (e.result === 'snoozed' && e.error) || WHY_NOT[e.result] || e.error || t('task.refused') });
    };
    const sep = t('chan.send.reasonSeparator');
    const msg = [
      sent,
      bad.length ? t('chan.send.notSent', { reasons: bad.map(why).join(sep) }) : '',
      unsure.length ? t('chan.send.checkTasks', { reasons: unsure.map(why).join(sep) }) : '',
    ].filter(Boolean).join(t('chan.send.sentenceSeparator'));
    toast(unsure.length ? t('chan.send.keepDraft', { msg }) : bad.length ? t('chan.send.keepForRetry', { msg }) : msg || t('chan.send.noTargets'));
    if (asking) store.hud('confirm');
  };
  // 点“停止等待”：不再等，还没回的记成不确定（不当发出了），字留着
  let stopIt;
  const stop = new Promise(r => { stopIt = r; });
  lock(cid, () => stopIt());
  const unlock = () => lock(cid, null);
  let res;
  try { res = after(store.chanSend({ targets: wireTargets, text, chan: c, stop, snoozeAgents: paused }), got); } finally { if (!res?.then) unlock(); }
  if (res?.then) res.then(unlock, unlock);
}

export function mountChannels(main) {
  // 新设备没有项目时，先展示可直接检查接入的 Pigeon 频道。
  if (!ui.chan.id && !channelsOf(st, ui.chan.extra).some(c=>c.tasks.length || c.members.length)) ui.chan.id=ASSISTANT;
  root = main; cur = null; menu = { open: false, list: [], i: 0, at: -1 };
  ui.chan.people = false;
  patch(main, html`<div class="chan ch-init" id="chan">
    <button class="ghost ch-toggle" type="button" data-action="chan-sidebar" aria-controls="ch-rail">${icon('panelRight')}<span>${t('nav.tasks')}</span></button>
    <div class="ch-shade" aria-hidden="true"></div>
    <div class="chrail" id="ch-rail">
      <div class="chgrip" role="separator" aria-orientation="vertical" aria-controls="ch-rail" aria-label="${t('chan.sidebar.width')}" aria-valuemin="0" aria-valuemax="${CHW_MAX}" tabindex="0" data-tip="${t('chan.sidebar.resize')}"></div>
      <aside data-part="chlist"></aside>
    </div>
    <section class="chmain" id="chmain"></section>
  </div>`);
  sidebar = mountSidebar(main);
  // 初次进入就按保存的列宽排版。若先从默认宽度过渡，窄列换行会在定位之后把目标挤出视口。
  const shell = $('#chan',main);
  void shell.offsetWidth;
  shell.classList.remove('ch-init');
  draw();
  const off = store.on(['T', 'S', 'Q', 'DEV', 'NOTES', 'lead', 'RULES', 'SUB', 'paused', 'ui.chan', 'ui.tasks', 'FULL', 'TRAIL', 'OUTS'], draw);
  clearInterval(poll);
  poll = setInterval(() => { if (root && !document.hidden) wantTrails(current(), true); }, POLL);
  // 草稿被清掉了（发完）：输入框跟着清。输入法正在组合时不动
  const offDraft = store.on(['ui.chan.draft'], () => {
    const c = current(), ta = root && $('#chan-input', root);
    const v = c && ta && draftSync({ value: ta.value, draft: store.draftOf(c.id), cleared: true, composing });
    if (v != null) { ta.value = v; autosize(ta); }
  });
  const blur = e => {
    if (menu.open && !e.target.closest?.('#mention, #chan-input')) hideMenu();
    if (nowPin && !e.target.closest?.('#now')) { nowPin = false; const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); }
    if (ui.chan.people && !e.target.closest?.('#ch-people, #ch-members')) setPeople(false);
    if (openMenu && !e.target.closest?.('.td-more-wrap')) { openMenu = ''; redrawStream(); }
  };
  const closeMenuAfterPick = e => {
    if (openMenu && e.target.closest?.('.td-mi')) {
      const id = openMenu; openMenu = '';
      queueMicrotask(() => { redrawStream(); $(`#td-more-${CSS.escape(id)}`, root)?.focus({ preventScroll: true }); });
    }
  };
  main.addEventListener('input', onInput); main.addEventListener('keydown', onKeydown);
  main.addEventListener('click', closeMenuAfterPick);
  document.addEventListener('pointerdown', blur); document.addEventListener('focusin', blur);
  main.addEventListener('compositionstart', onCompose); main.addEventListener('compositionend', onCompose);
  return () => {
    cancelForward?.(); cancelForward = null;
    cancelAnimationFrame(focusFrame);
    sidebar.stop(); sidebar = null;
    if (unAssistant) { unAssistant(); unAssistant=null; }
    off(); offDraft(); clearInterval(poll); poll = null; composing = false; openMenu = '';
    main.removeEventListener('input', onInput); main.removeEventListener('keydown', onKeydown);
    main.removeEventListener('click', closeMenuAfterPick);
    main.removeEventListener('compositionstart', onCompose); main.removeEventListener('compositionend', onCompose);
    document.removeEventListener('pointerdown', blur); document.removeEventListener('focusin', blur);
    if (unTasks) { unTasks(); unTasks = null; }
    stopTimeline();
    root = null; cur = null;
  };
}

export function initChannels(s) {
  store = s; st = s.state; ui = st.ui;
  ui.chan.view = 'timeline';
  try { if (localStorage.getItem(VIEW_KEY) === 'list') ui.chan.view = 'list'; grouped = localStorage.getItem(GROUP_KEY) !== 'off'; } catch {}
  initOutputs(s); // 卡片和任务详情里的产出（缩略图、大图、复制到项目）
  registerAll({
    chan: ({ d }) => { store.setChan(d.id); sidebar.closeDrawer(); },
    'chan-sidebar': () => sidebar.toggleList(),
    // 和“派活”同一把锁：打开派活面板的请求回来前再点不算
    'chan-new': guard(() => {
      if (!st.SETUP?.capabilities?.projectChannels) return toast(t('chan.list.createUnavailable'));
      return after(store.compose(), msg => {
        if (ui.view === 'tasks' && ui.chan.id) sidebar?.closeDrawer();
        if (msg) toast(msg, { label:t('conn.agents.add'), run:() => store.setView('conn') });
      });
    }, 'compose:'),
    'chan-people': () => setPeople(!ui.chan.people, true),
    'chan-group': () => {
      grouped = !grouped;
      try { localStorage.setItem(GROUP_KEY, grouped ? 'on' : 'off'); } catch {}
      if (root) mpart(root, 'chlist', chlistHTML());
    },
    'chan-view': ({ d }) => {
      if (!['list', 'timeline'].includes(d.view) || ui.chan.view === d.view) return;
      ui.chan.view = d.view;
      try { localStorage.setItem(VIEW_KEY, d.view); } catch {}
      draw();
    },
    'chan-timeline-history': () => { timelineHistory = !timelineHistory; redrawStream(); },
    'chan-mode': ({ d }) => { store.chanMode(d.m); $('#chan-input')?.focus(); },
    'chan-agent': [changeRecipient, 'change'],
    'chan-fresh-model': ({d}) => {
      changeRecipient({d:{...d,action:'chan-agent'},value:d.value});
      queueMicrotask(() => root && $(`#co-model-${d.i}`, root)?.focus());
    },
    'chan-destination': [changeRecipient, 'change'],
    'chan-model': [changeRecipient, 'change'],
    'chan-custom': [changeRecipient, 'input'],
    'chan-reset': changeRecipient,
    'chan-access': [changeRecipient, 'change'],
    'chan-effort': [changeRecipient, 'input'],
    'chan-unpick': ({ d }) => {
      if (locked()) return;
      store.chanUnpick(+d.i, current()?.id);
      $('#chan-input', root)?.focus();
    },
    'chan-pick': ({ d }) => choose(+d.i),
    'chan-checked': ({ d }) => {
      const c=current();
      if (!c || locked()) return;
      store.confirmRecipient(Number(d.i), c.id);
    },
    'chan-send': () => send(),
    'chan-stop': () => sending.get(current()?.id)?.(),
    // 按钮直接打开候选，取消时不在草稿里留一个 @。
    'chan-at': () => {
      const c = current(), ta = $('#chan-input');
      if (!c || !ta || locked() || noteMode()) return;
      const list = remainingMentions(c);
      if (!list.length) { toast(t(store.picksOf(c.id).length ? 'chan.order.allPicked' : 'chan.order.empty')); return; }
      ta.focus();
      showMenu(list, -1);
    },
    // 成员弹层里点一个对话：@ 它
    'chan-mention': ({ d }) => {
      if (locked()) return;
      const c = current(), m = c && mentionsOf(st, c).find(x => x.session === d.s);
      if (!m) { toast(t('chan.pick.unavailable')); return; }
      setPeople(false);
      store.chanPick({ ...m, picked: true }, c.id);
      $('#chan-input')?.focus();
    },
    'chan-ask': ({ d }) => {
      if (locked()) return;
      const c = current(), m = c && mentionsOf(st, c).find(x => x.session === d.s);
      const task = d.id && c?.tasks.includes(d.id) && st.T.find(x => x.id === d.id);
      const prior = task && (task.to === d.s ? task.toCwd : task.from === d.s ? task.fromCwd : '');
      if (!m || (d.id && !task) || (live() && prior && pathKey(prior) !== m.sessionPath)) {
        // 追问失效时，接下来的输入不能悄悄交给默认指挥。
        if (c && !store.picksOf(c.id).length) {
          delete ui.chan.draftTargets[c.id];
          ui.chan.requirePick[c.id] = true;
          store.setPicks([], c.id);
        }
        toast(t('chan.destination.session')); return;
      }
      ui.chan.mode = 'task'; store.setPicks([{ ...m, picked: true }], c.id);
      $('#chan-input')?.focus();
    },
    // 转交只插入用户检查过的内容。打开时和确认时都要核对频道、任务及草稿。
    'chan-fwd': ({ d, el }) => {
      const task = st.T.find(x=>x.id===d.id), c=current(), ta=$('#chan-input');
      if (!task || !c?.tasks.includes(task.id) || !ta || locked() || cancelForward) return;
      const f=fullOf(task.id), own=d.own==='true', full=own ? f?.body || f?.answer : f?.answer;
      const message=full || (own ? task.preview || task.reply || task.title : task.reply);
      if (!message) return;
      const selection=window.getSelection(), source=el.closest('.msg, .td-card')?.querySelector('.td-reply .td-text, .rbody');
      const selected=source && selection?.rangeCount && source.contains(selection.anchorNode) && source.contains(selection.focusNode)
        ? selection.toString() : '';
      const name=AG[by(st,d.s)?.agent]?.name || t('agent.you'), draft=ta.value;
      cancelForward=forwardDialog({name,message,selected,preview:!full && live(),done:()=>{cancelForward=null;},insert:value=>{
        if (current()?.id !== c.id || !current()?.tasks.includes(task.id) || ta !== $('#chan-input') || locked() || draft!==ta.value) {
          toast(t('forward.stale')); return;
        }
        const text=quotedDraft(draft,name,value);
        ui.chan.mode='task';
        store.setPicks([],c.id);
        // 即使按 Esc 关闭 @ 菜单，也不能把引用自动派给默认指挥。
        ui.chan.requirePick[c.id]=true;
        ta.value=text;store.chanDraft(text,c.id);autosize(ta);ta.focus();ta.setSelectionRange(text.length,text.length);
        ta.dispatchEvent(new Event('input',{bubbles:true}));
      }});
    },
    'chan-pull': ({ d }) => { const c = current(); if (c) { store.chanPull(c.id, d.s); toast(t('chan.people.added')); } },
    // 展开或收起一件的详情：只重画消息流，滚动位置不动
    // 回信看全文：读完 FULL 话题会重画
    'msg-full': ({ d }) => { const t = st.T.find(x => x.id === d.id); if (t && store.loadFull) store.loadFull(t.id); },
    // 次要信息标签：同一件任务同时只开一个，默认都收着
    'msg-section': ({ d }) => {
      const openedNow = toggleSingleSection(expandedSections, d.k);
      const id = String(d.k).slice(0, String(d.k).lastIndexOf(':'));
      if (openedNow && String(d.k).endsWith(':trail')) {
        if (store.loadTrail && !st.TRAIL?.[id]) store.loadTrail(id);
      }
      redrawStream();
      if (openedNow && isTimeline() && id && root) {
        const key = CSS.escape(id), detail = $(`#tl-detail-${key}`, root);
        const card = detail?.closest('.tl-event')?.querySelector('.tl-entry');
        alignTimelineDetail(detail?.closest('.tl-view'), card, detail);
      }
    },
    // “发出”与“回信”各自单独展开或收起
    'reply-more': ({ d }) => {
      const willOpen = !replyFull.has(d.k);
      if (willOpen) {
        replyFull.add(d.k);
        if (d.id) wantFull(st.T.find(x => x.id === d.id));
      } else replyFull.delete(d.k);
      redrawStream();
      if (willOpen && isTimeline() && d.id && root) {
        const key = CSS.escape(d.id), detail = $(`#tl-detail-${key}`, root);
        const card = detail?.closest('.tl-event')?.querySelector('.tl-entry');
        alignTimelineDetail(detail?.closest('.tl-view'), card, detail);
      }
    },
    // “⋯”菜单：标为已验收、复制接回指令
    'td-more': ({ d }) => {
      const next = openMenu === d.id ? '' : d.id;
      openMenu = next;
      redrawStream();
      if (next) queueMicrotask(() => $(`#td-menu-${CSS.escape(next)} [role="menuitem"]`, root)?.focus());
    },
    // 失败时“换一家再发”：把原文带进底部输入框，清空并要求重选收件人，不自动发送
    'task-reroute': guard(async ({ d }) => {
      const c = current(), ta = $('#chan-input', root);
      const task = st.T.find(x => x.id === d.id);
      if (!c || !ta || !task || locked()) return;
      if (st.mode === 'live' && !fullOf(task.id)?.body) await store.loadFull?.(task.id);
      const text = fullOf(task.id)?.body || (st.mode === 'live' ? '' : task.body || task.title);
      if (!text) return toast(t('chan.detail.rerouteMissing'));
      // 读原文时可能已经换了频道
      if (current()?.id !== c.id || !ta.isConnected) return;
      const fill = () => {
      ui.chan.mode = 'task';
      ui.chan.requirePick[c.id] = true;
      ta.value = text;
      store.chanDraft(text, c.id);
      store.setPicks([], c.id);
      autosize(ta);
      toast(t('chan.detail.rerouteHint'));
      queueMicrotask(() => {
        const pick = $('#co-agent-0', root);
        if (pick && !pick.disabled) pick.focus();
        else ta.focus();
      });
      };
      const draft = ta.value.trim();
      if (draft && draft !== text.trim()) return toast(t('chan.detail.rerouteKeep'), { label: t('chan.detail.rerouteReplace'), run: () => { if (current()?.id === c.id && ta.isConnected) fill(); } });
      fill();
    }, 'task-reroute'),
    // “现在”：点按钮钉住展开，再点收起
    'now-pin': () => { nowPin = !nowPin; const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); if (!nowPin) document.activeElement?.blur(); },
    // 点“现在”里的一件：展开它的详情（过程在里面），滚过去
    // 点完“现在”收起，免得盖着消息
    'board-go': ({ d }) => {
      opened.add(d.id); ui.chan.focus = d.id; ui.chan.focusKind = 'task'; nowPin = false; document.activeElement?.blur();
      if (isTimeline()) { timelineDetail = d.id; timelineBack = false; }
      const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c));
      redrawStream(); flashFocus(); wantTrails(c);
    },
    'msg-more': ({ d, el }) => {
      const back = d.back === 'true';
      const closing = opened.has(d.id) && (!isTimeline() || (timelineDetail === d.id && timelineBack === back));
      openMenu = '';
      if (closing) opened.delete(d.id); else { opened.add(d.id); wantFull(st.T.find(x => x.id === d.id)); }
      if (isTimeline()) { timelineDetail = closing ? '' : d.id; timelineBack = !closing && back; }
      redrawStream(); wantTrails(current());
      if (isTimeline()) {
        const key = CSS.escape(d.id), card = $(`#tl-${back ? 'back-' : ''}${key} .tl-entry`, root);
        if (el !== card) card?.focus({ preventScroll: true });
        if (!closing && card) {
          alignTimelineDetail(card.closest('.tl-view'), card, $(`#tl-detail-${key}`, root));
        }
      }
    },
  });
}
