// 频道：按项目分的群聊（设计见 docs/CHANNELS.md，现在是 0.3a 的原型）。
// 左边频道列表，中间消息流和输入框，右边成员。列表最下面的“全部任务”就是原来的任务页（views/tasks.js），嵌在中间那一栏。
// 在输入框里 @ 谁就是派活给谁，回信回到频道；没 @ 谁交给指挥；切成“留言”只记在频道里，不送给任何 agent。
// 几块各自就地更新（dom.js 的 mpart，滚动位置、悬停都不丢）：chlist 频道列表、chhead 频道头（带“现在”）、stream 消息流、picks 交给谁、people 成员。
// 输入框只在换频道时重画，打字不重画。
// agent 都在命令行里跑，人看不到它们在做什么：频道头右上的“现在”（悬停展开）按发起人列出这一场谁在做什么，
// 消息流里一件派活一张卡片：还在做时有一行“正在做什么、第几步”，详情里有进度、过程（接活那一方一步步做了什么）和全文；回信接在下面。
// 有活在路上时每几秒读一次过程（store.loadTrail）。
import { html, raw, fill } from '../html.js';
import { t, tk, lazy, fmtNum } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, part, patch, mpart, reduce } from '../dom.js';
import { AG, LIVE } from '../core/labels.js';
import { by, cross, shortDev, jumpLabel, isYou, leadsOf, canTake } from '../core/names.js';
import { channelsOf, streamOf, replyCount, mentionsOf, mentionAt, targetsOf, singleTurn, boardOf, bossLine, afterSend, draftSync, clearsSent } from '../core/channels.js';
import { g, taskSt, stTag, devIc, secretBody, secretNote, modelTag, decideHTML, leftHTML, cutHTML } from './parts.js';
import { whyChip, whyHTML, ctxHTML, canRetry, stopBtn, lastStepsHTML, mountTasks, mdBlock, fullOf, fullHTML, wantFull } from './tasks.js';
import { outputsHTML, initOutputs } from './outputs.js';
import { mountTimeline, timelineShell } from './timeline.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';

let store, st, ui, root = null, unTasks = null, CH = [], cur = null;
const opened = new Set(); // 消息流里展开了详情的任务
const trailAll = new Set(); // 过程看全部的（默认只看最后几步）
const replyFull = new Set(); // 回信展开了全文的（太长的默认收着）
let nowPin = false; // “现在”点了按钮钉住展开（不点只在悬停、键盘聚焦时展开）
const TRAIL_TAIL = 6;
let poll = null;
// 正在发的频道 → 停止等待：双击、按住 ⌘↩ 不会再发一次；“交给”也改不了（结果要和点发出那一刻的对上）。只锁正在发的那个频道
const sending = new Map();
const busy = (id = current()?.id) => !!id && sending.has(id);
let composing = false; // 输入法正在组合：这时不往输入框里写草稿
let menu = { open: false, list: [], i: 0, at: -1 }; // @ 的候选框
// 频道列宽：拖右边那条线调，58（只剩头像）到 184（原来的宽度）；拖到只剩头像再往左，就收成频道区顶上一行（chw 记成 0）。
// 只是这台电脑上看着顺手的设置，存在浏览器里，存不了就只在这次有效
const CHW_KEY = 'pigeon.chw', CHW_MAX = 184, CHW_MIN = 58, CHW_SLIM = 120, CHW_TOP = 34;
const VIEW_KEY = 'pigeon.chan.view';
let timeline = null, timelineHistory = false, timelineDetail = '';
const isTimeline = () => ui.chan.view === 'timeline';
let chw = (() => { try { const v = localStorage.getItem(CHW_KEY); return v === null ? CHW_MAX : Math.min(CHW_MAX, Math.max(0, Number(v) || 0)); } catch { return CHW_MAX; } })();
const saveChw = () => { try { localStorage.setItem(CHW_KEY, String(chw)); } catch {} };
const chTop = () => chw === 0;
const chSlim = () => !chTop() && chw < CHW_SLIM;
const clampW = x => Math.min(CHW_MAX, Math.max(CHW_MIN, Math.round(x)));
function applyChw(w = chw) {
  const el = root && $('#chan', root);
  if (!el) return;
  el.style.setProperty('--chw', `${chTop() ? CHW_MIN : w}px`);
  el.classList.toggle('top', chTop());
  el.classList.toggle('slim', !chTop() && w < CHW_SLIM);
}
const chwText = () => chTop() ? t('chan.width.top') : chSlim() ? t('chan.width.slim') : t('chan.width.pixels', { n: chw });
function syncGrip() { const g = root && $('.chgrip', root); if (g) { g.setAttribute('aria-valuenow', String(chw)); g.setAttribute('aria-valuetext', chwText()); } }
function setChw(w) {
  const was = [chTop(), chSlim()], focused = document.activeElement?.closest?.('.chgrip');
  chw = w; saveChw(); applyChw(); syncGrip();
  // 收成一行、只剩头像，列表的写法不一样，重画一下
  if (root && (was[0] !== chTop() || was[1] !== chSlim())) mpart(root, 'chlist', chlistHTML());
  // 用键盘收成一行后那条线藏起来了：焦点挪到“展开频道列”上，按一下就能回去
  if (focused && chTop()) $('[data-action="chan-wide"]', root)?.focus();
}
// 拖那条线：按下后跟着鼠标走，松手才定；拖到最窄再往左（离左边不到 34）先淡一下，松手就收成一行
function gripDown(e) {
  const grip = e.target.closest?.('.chgrip');
  if (!grip || e.button !== 0) return;
  const el = $('#chan', root), left = el.getBoundingClientRect().left;
  e.preventDefault();
  try { grip.setPointerCapture(e.pointerId); } catch {}
  grip.classList.add('on'); el.classList.add('dragging');
  let x = chw || CHW_MIN, ended = false;
  const move = ev => {
    // 松手的消息丢了（窗口外松开、切到别的应用）：鼠标没按着就当松手
    if (!(ev.buttons & 1)) return end();
    x = ev.clientX - left;
    el.classList.toggle('totop', x < CHW_TOP);
    applyChw(clampW(x));
  };
  const hide = () => { if (document.hidden) end(); };
  function end() {
    if (ended) return; ended = true;
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    removeEventListener('blur', end); document.removeEventListener('visibilitychange', hide); grip.removeEventListener('lostpointercapture', end);
    grip.classList.remove('on'); el.classList.remove('dragging', 'totop');
    setChw(x < CHW_TOP ? 0 : clampW(x));
  }
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  addEventListener('blur', end); document.addEventListener('visibilitychange', hide); grip.addEventListener('lostpointercapture', end);
}
// 键盘：聚焦那条线后左右键调宽窄，Home 收成一行，End 回到最宽
function gripKey(e) {
  if (!e.target.closest?.('.chgrip')) return;
  const step = e.shiftKey ? 40 : 16;
  if (e.key === 'ArrowLeft') setChw(chw <= CHW_MIN ? 0 : clampW(chw - step));
  else if (e.key === 'ArrowRight') setChw(clampW((chw || CHW_MIN - step) + step));
  else if (e.key === 'Home') setChw(0);
  else if (e.key === 'End') setChw(CHW_MAX);
  else return;
  e.preventDefault(); e.stopPropagation();
}
const live = () => st.mode === 'live';

const chans = () => (CH = channelsOf(st, ui.chan.extra));
// 没选过频道时进有活在路上的那个
const current = () => ui.chan.id === 'all' ? null : CH.find(c => c.id === ui.chan.id) || CH.find(c => c.live) || CH.find(c => c.tasks.length) || CH[0] || null;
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

/* ---------- 左边：频道列表 ---------- */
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
    const label = [c.name, waiting, n ? t('notch.over.replies', { n }) : ''].filter(Boolean).join(t('common.sep'));
    // 悬停提示总带上名字：只剩头像、窗口窄、顶上一行截断时都看得到
    return html`<button type="button" class="chi" id="chi-${c.id}" data-action="chan" data-id="${c.id}" ${on ? raw('aria-current="page"') : ''} data-tip="${[c.name, tip].filter(Boolean).join(' · ')}" aria-label="${label}">
      <span class="chface">${face}</span><span class="chn ell">${c.name}</span>
      ${status ? html`<i class="chrun" data-tip="${status}"></i>` : ''}
      ${c.waiting ? html`<i class="flag wait" data-tip="${waiting}">${fmtNum(c.waiting)}</i>` : n && !on ? html`<i class="chun num">${fmtNum(n)}</i>` : ''}</button>`;
  };
  const all = html`<button type="button" class="chi all" data-action="chan" data-id="all" ${ui.chan.id === 'all' ? raw('aria-current="page"') : ''} data-tip="${t('chan.allTasks.count', { n: st.T.length })}"><span class="chic">${icon('tasks')}</span><span class="chn">${t('tasks.title')}</span><span class="num mut">${fmtNum(st.T.length)}</span></button>`;
  // 收成顶上一行：有活的频道排一排（正在看的没活频道也放进来），其余收在“+N”里，点了展开回频道列
  if (chTop()) {
    const row = c0 && !busy.includes(c0) && CH.includes(c0) ? [...busy, c0] : busy, rest = CH.length - row.length;
    return html`<aside class="chlist" data-part="chlist"><button class="ghost icon-btn" type="button" data-action="chan-wide" data-tip="${t('chan.list.expand')}" aria-label="${t('chan.list.expand')}">${icon('unfold')}</button>
      <div class="chis">${row.map(item)}</div>${rest > 0 ? html`<button type="button" class="chmore" data-action="chan-wide" data-tip="${t('chan.list.expandIdle')}">+${fmtNum(rest)}</button>` : ''}${all}</aside>`;
  }
  const idleCount = t('chan.idleProjects.count', { n: idle.length });
  const idleLabel = fill(idleCount, { labelStart: html`<span class="lbl">`, labelEnd: html`</span>` });
  const idleTip = t('chan.idleProjects.count', { labelStart: '', labelEnd: '', n: idle.length });
  return html`<aside class="chlist" data-part="chlist"><div class="chlist-h" data-drag><b>${t('nav.tasks')}</b><span class="sp"></span>${live() ? '' : html`<button class="ghost icon-btn" type="button" data-action="chan-new" data-tip="${t('chan.list.create')}">${icon('plus')}</button>`}</div>
    <div class="chis">${busy.map(item)}${idle.length ? html`<details class="chidle" ${idle.some(c => c0 && c0.id === c.id) ? raw('open') : ''}><summary data-tip="${idleTip}">${idleLabel}</summary>${idle.map(item)}</details>` : ''}</div>
    ${all}</aside>`;
}

/* ---------- 中间：频道头 ---------- */
function chheadHTML(c) {
  const n = c.members.filter(id => !singleTurn(st, by(st, id))).length + (c.lead ? 1 : 0);
  const hint = live()
    ? (c.key ? t('chan.intro.liveProject', { name: c.name }) : t('chan.intro.liveNoProject'))
    : (c.key ? t('chan.intro.demoProject', { name: c.name }) : t('chan.intro.demoNoProject'));
  return html`<div class="head chhead" data-part="chhead"><span class="chic big" data-tip="${hint}">${icon('folder')}</span><div class="chtitle"><h1>${c.name}</h1>
      <p>${c.paths.length ? c.paths.map(p => html`<span class="chpath" data-tip="${t('common.labelTip', { label: st.DEV[p.dev]?.name || p.dev, tip: p.path })}">${devIc(st, p.dev)}<span class="mono">${shortPath(p.path)}</span></span>`) : html`<span class="mut">${t('chan.noProjectSessions')}</span>`}</p></div>
    <span class="sp"></span><div class="seg sm chview" role="group" aria-label="${t('chan.timeline.switch')}">${[['list', 'tasks'], ['timeline', 'route']].map(([view, glyph]) =>
      html`<button type="button" data-action="chan-view" data-view="${view}" aria-pressed="${ui.chan.view === view ? 'true' : 'false'}">${icon(glyph)}${t(view === 'list' ? 'chan.timeline.list' : 'chan.timeline.title')}</button>`)}</div>
    ${nowHTML(c)}<button class="ghost num" type="button" data-action="chan-people" aria-pressed="${ui.chan.people ? 'true' : 'false'}" data-tip="${t('chan.people.count', { n })}">${icon('users')}<span>${fmtNum(n)}</span></button></div>`;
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
      <span class="btitle ell">${r.t.title}</span><span class="bphase">${r.why || PHASE[r.phase]}</span><span class="bdo ell">${r.doing}</span><time class="num">${r.t.dur || ''}</time></button>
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
  return html`<li class="tstep k-${x.k} s-${x.s}"><i class="sic" aria-hidden="true">${x.s === 'run' ? '' : STEP_IC[x.k] || '›'}</i><span class="stx" ${x.text.length > 60 ? raw('tabindex="0"') : ''} data-tip="${x.text.length > 60 ? x.text.slice(0, 400) : ''}">${x.text.replace(/\s+/g, ' ')}</span>${x.out ? html`<small class="sout">${x.out}</small>` : ''}</li>`;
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
  const head = task.state === 'refused' ? t('notch.notSent') : task.state === 'lost' ? t('chan.track.noReply') : task.state === 'stopped' ? t('task.stopped') : t('task.failed');
  // 这一行可能被截：字多一点就给悬停提示，也能用键盘聚焦看全
  const ln = (text, cls = '', working = false) => {
    const full = working ? t('chan.track.doing', { emStart: '', emEnd: '', step: text }) : text;
    const content = working ? fill(t('chan.track.doing'), { emStart: html`<em>`, emEnd: html`</em>`, step: text }) : text;
    const tip = full.length > 20;
    return html`<span class="tln ${cls}" ${tip ? raw('tabindex="0"') : ''} data-tip="${tip ? text.slice(0, 400) : ''}">${content}</span>`;
  };
  const shown = last ? last.text.replace(/\s+/g, ' ') : T?.note || t('chan.track.notStarted');
  const line = task.state === 'asking' ? ln(task.paused ? t('parts.heldLong') : t('chan.phase.ask'))
    : task.state === 'queued' ? ln(task.paused ? t('chan.track.queuedPaused') : t('chan.track.queued'))
    : live ? ln(shown, '', !!last)
    : badAt ? ln(task.error ? t('common.labelTip', { label: head, tip: task.error }) : head, 'bad')
    : html`<span class="tln"></span>`;
  const meta = [n ? t(live ? 'chan.track.step' : 'chan.trail.steps', { n }) : '', task.dur || ''].filter(Boolean).join(' · ');
  const label = segs.map(([, phase], i) => cls(i) ? t('chan.track.phaseStatus', { phase, status: TRACK_WORD[cls(i)] }) : phase).join(t('common.sep'));
  return html`<div class="mtrack ${live && !task.paused ? 'live' : ''} ${task.paused ? 'paused' : ''} ${badAt ? 'bad' : ''} ${task.state === 'stopped' ? 'stopped' : ''}"><span class="tbar" role="img" aria-label="${label}">${segs.map(seg)}</span>${line}${meta ? html`<span class="tmeta num">${meta}</span>` : ''}</div>`;
}
// 详情里的“过程”：默认最后几步，可以看全部
function trailBody(task) {
  if (!hasTrail(task)) return '';
  const T = (st.TRAIL || {})[task.id], live = LIVE.includes(task.state);
  const steps = T?.steps || [], n = T ? T.total || steps.length : 0;
  const all = trailAll.has(task.id), from = all ? 0 : Math.max(0, steps.length - TRAIL_TAIL), hidden = from + (n - steps.length);
  const body = !T || (T.busy && !steps.length) ? html`<p class="mut">${t('data.loading')}</p>`
    : T.err && !steps.length ? html`<p class="note">${T.err}</p>`
    : !steps.length ? html`<p class="mut">${T.note || (live ? t('chan.trail.notStarted') : t('chan.trail.noRecord'))}</p>`
    : html`<ol class="tsteps">${steps.slice(from).map(stepHTML)}</ol>${hidden > 0 ? html`<button type="button" class="linkbtn more" data-action="trail-all" data-id="${task.id}">${t('chan.trail.showAll', { n: hidden })}</button>` : ''}${T.note ? html`<p class="mut">${T.note}</p>` : ''}`;
  const heading = n
    ? fill(t('chan.trail.heading', { n }), { countStart: html`<span class="num">`, countEnd: html`</span>` })
    : t('chan.trail');
  return html`<h4>${heading}</h4><div class="trail ${live ? 'live' : ''}" id="tr-${task.id}">${body}</div>`;
}

/* ---------- 中间：消息流。一件派活一张卡片：谁交给谁、要做什么、过程、回信 ---------- */
// 谁：头像、名字，对话标题小字跟在后面（悬停看全的）
const who = (s, title) => s.id === 'you' ? html`<span class="who"><span class="g you sm bare">${brand('you')}</span><b>${t('agent.you')}</b></span>`
  : html`<span class="who">${g_(s)}<b>${AG[s.agent].name}</b>${title ? html`<small class="ell" data-tip="${s.title}">${s.title}</small>` : ''}</span>`;
const devTag = s => s.dev !== st.home ? html`<span class="badge">${devIc(st, s.dev)}${devShort(s.dev)}</span>` : '';
// 状态做成小牌子：颜色跟着状态
const PILL = { asking: 'wait', queued: 'queue', flying: 'run', delivered: 'run', home: 'ok', refused: 'bad', lost: 'bad', failed: 'bad', stopped: 'stop' };
const pill = t => html`<span class="spill p-${PILL[t.state] || 'queue'}">${taskSt(t)}</span>`;
// 回信太长时收着，点了才看全的
const LONG = 600; // 大致宽度：汉字算 2、其余算 1；约 6 行多，超过 9em 才折
const wide = s => { let n = 0; for (const c of String(s)) n += c.charCodeAt(0) > 0x2e7f ? 2 : 1; return n; };
function replyBlock(task, s, text, own) {
  const F = fullOf(task.id), whole = F && F.answer;
  const once = singleTurn(st, s);
  const cut = !whole && st.mode === 'live' && !own;
  const key = own ? task.id : `${task.id}:r`, long = wide(text) > LONG || String(text).split('\n').length > 6, full = replyFull.has(key);
  return html`<section class="mreply" id="r-${key}">
    <header>${who(s, own)}<span class="rtag">${t('notch.over.reply')}</span>${modelTag(mdlOf(task, s))}${devTag(s)}<span class="sp"></span>${own ? html`<time class="num">${task.time}</time>` : ''}</header>
    <div class="rbody ${long && !full ? 'fold' : ''}">${mdBlock(text)}</div>
    <footer class="mbar">${long ? html`<button type="button" class="act tog" data-action="reply-more" data-k="${key}" aria-expanded="${full ? 'true' : 'false'}">${t(full ? 'common.collapse' : 'chan.reply.expandAll')}</button>` : ''}
      ${cut ? html`<button class="act" type="button" data-action="msg-full" data-id="${task.id}">${F?.busy ? t('common.readFullBusy') : F?.err ? t('chan.retryRead', { error: F.err }) : t('chan.reply.readFull')}</button>` : ''}
      <span class="sp"></span>${once ? '' : html`<button class="act ic" type="button" data-action="chan-ask" data-s="${s.id}" aria-label="${t('chan.reply.askAgain')}" data-tip="${t('chan.reply.askAgain')}">${icon('at')}</button>`}<button class="act ic" type="button" data-action="chan-fwd" data-id="${task.id}" data-s="${s.id}" aria-label="${t('chan.reply.forward')}" data-tip="${t('chan.reply.forward')}">${icon('send')}</button>${once || s.wireSession || (s.stub && live()) ? '' : html`<button class="act ic" type="button" data-action="jump" data-s="${s.id}" aria-label="${jumpLabel(st, s)}" data-tip="${jumpLabel(st, s)}">${icon('jump')}</button>`}</footer>
  </section>`;
}
function taskMsg(m) {
  const task = m.t, a = by(st, task.from), b = by(st, task.to);
  if (!a || !b) return '';
  const x = cross(st, task), q = st.Q.find(q => q.band === task.id), more = opened.has(task.id), asking = task.state === 'asking';
  const ask = html`${leftHTML(q, store.clock())}${decideHTML(st, task, q, { pri: 'act pri', sec: 'act' })}`;
  // 接活那边的对话标题常常就是这件活的开头，重复的不写
  const bt = b.title && !String(task.title).startsWith(String(b.title).slice(0, 12)) ? b.title : '';
  const F = fullOf(task.id), noPrev = !m.reply && !task.separateReply && task.state === 'home' && !!store.loadFull;
  const R = m.reply ? by(st, m.reply.from) : noPrev && F?.answer ? b : null;
  const seeReply = noPrev && !R ? html`<button class="act" type="button" data-action="msg-full" data-id="${task.id}">${F?.busy ? t('chan.reply.loading') : F?.err ? t('chan.retryRead', { error: F.err }) : t(F ? 'chan.reply.none' : 'chan.reply.read')}</button>` : '';
  return html`<article class="msg card ${task.state} ${LIVE.includes(task.state) ? 'going' : ''}" id="m-${task.id}" data-id="${task.id}">
    <header class="mh">${who(a, a.id !== 'you')}<span class="arrowto" aria-hidden="true">→</span>${who(b, false)}${bt ? html`<small class="ell" data-tip="${b.title}">${bt}</small>` : ''}${x ? devTag(b) : ''}
      <span class="sp"></span>${pill(task)}<time class="num">${task.time}</time></header>
    <div class="mtext ${more ? '' : 'clamp'}">${task.body && asking ? secretBody(st, task.body) : task.title}</div>${task.body && asking ? secretNote(st, task.body) : ''}${cutHTML(q)}
    ${trackHTML(task, x)}${outputsHTML(task)}
    <footer class="mbar"><button class="act tog" type="button" data-action="msg-more" data-id="${task.id}" aria-expanded="${more ? 'true' : 'false'}">${t('chan.details')}</button>
      ${seeReply}<span class="sp"></span>${whyChip(task)}${modelTag(mdlOf(task, b))}${ask}${stopBtn(task, 'act')}${canRetry(task) ? html`<button class="act pri" type="button" data-action="retry-task" data-id="${task.id}">${t('common.resend')}</button>` : ''}</footer>
    ${more ? html`<div class="mdetail">${task.error && ['refused', 'lost', 'failed', 'stopped'].includes(task.state) ? html`<p class="note">${task.error}</p>` : ''}${trailBody(task)}${lastStepsHTML(task)}${asking ? '' : fullHTML(task, { reply: false })}${whyHTML(task)}${ctxHTML(task)}</div>` : ''}
    ${R ? replyBlock(task, R, F?.answer || task.reply, false) : ''}
  </article>`;
}
// 单独一条回信（本来就是回信的任务）
function replyMsg(m) {
  const t = m.t, s = by(st, m.from);
  if (!s) return '';
  const text = fullOf(t.id)?.answer || (t.reply ? `${t.title}\n${t.reply}` : t.title);
  return html`<article class="msg card solo" id="m-${m.id}">${replyBlock(t, s, text, true)}</article>`;
}
const noteMsg = m => html`<article class="msg card note" id="m-${m.id}"><header class="mh">${who({ id: 'you' }, false)}<span class="rtag">${t('chan.note')}</span><span class="sp"></span><time class="num">${m.time}</time></header><div class="mtext">${m.text}</div></article>`;

function streamHTML(c) {
  const all = streamOf(st, c, notesOf(c));
  // 派活的回信放进派活那张卡片里
  const replies = new Map(all.filter(m => m.thread).map(m => [m.thread, m]));
  const msgs = all.filter(m => !m.thread).map(m => m.kind === 'task' && replies.has(m.id) ? { ...m, reply: replies.get(m.id) } : m);
  const body = msgs.length ? msgs.map(m => m.kind === 'task' ? taskMsg(m) : m.kind === 'reply' ? replyMsg(m) : noteMsg(m))
    : html`<div class="empty pad" id="empty"><p>${t('chan.empty')}</p></div>`;
  return html`<div class="stream" data-part="stream" role="log" aria-label="${t('chan.stream.aria', { name: c.name })}">${body.length ? html`<div class="dayline" id="day"><span>${t('common.today')}</span></div>` : ''}${body}</div>`;
}

/* ---------- 中间：输入框 ---------- */
function picksHTML(c) {
  const picked = store.picksOf(c.id), picks = picked.length ? targetsOf(st, c, picked) : [], note = !live() && ui.chan.mode === 'note';
  const auto = targetsOf(st, c, []);
  const autoCanTake = auto.length && canTake((st.CONN[auto[0].dev] || []).find(x => x.a === auto[0].agent));
  const multiLead = leadsOf(st).length > 1;
  const autoReason = auto[0]?.fresh ? t('common.newSession') : multiLead ? t(c.recentLead ? 'chan.pick.recentLead' : 'chan.pick.firstLead') : t('chan.pick.auto');
  const chip = (m, i) => html`<span class="pick">${g(m.agent, 'sm')}<b>${m.label}</b><small>${m.fresh ? t('common.newSession') : m.sub}${m.dev !== st.home ? ` · ${devShort(m.dev)}` : ''}</small><button type="button" class="px" data-action="chan-unpick" data-i="${i}" ${busy(c.id) ? raw('disabled') : ''} aria-label="${t('chan.pick.remove', { name: m.label })}">${icon('x')}</button></span>`;
  const autoChip = auto.length ? html`<span class="pick auto" data-tip="${t('chan.pick.autoTip')}">${g(auto[0].agent, 'sm')}<b>${t('chan.boss.named', { name: auto[0].label })}</b><small>${autoReason}</small></span>` : '';
  const who = note ? html`<span class="mut">${t('chan.note.onlyHere')}</span>`
    : picks.length ? picks.map(chip)
    : live() && !autoCanTake ? html`<span class="mut">${fill(t('chan.pick.liveHint'), { at: html`<code>@</code>` })}</span>`
    : auto.length ? autoChip
    : html`<span class="warn-t">${t('chan.pick.youLeadHint')}</span>`;
  const single = picks.some(p => singleTurn(st, p));
  return html`<div class="cmp-top" data-part="picks"><span class="mut">${t(note ? 'chan.note' : 'common.assignTo')}</span>${who}${!note && single ? html`<small class="mut" data-tip="${t('agents.minimax.blurb')}">${t('chan.singleText')}</small>` : ''}<span class="sp"></span>
    ${live() ? '' : html`<div class="seg sm">${[['task', 'common.assign'], ['note', 'chan.note']].map(([k, key]) => html`<button type="button" data-action="chan-mode" data-m="${k}" aria-pressed="${ui.chan.mode === k ? 'true' : 'false'}">${t(key)}</button>`)}</div>`}</div>`;
}
const composerHTML = c => html`<div class="composer" data-part="composer">${picksHTML(c)}
  <div class="cmp-box"><textarea id="chan-input" data-focus="chan-input" rows="2" placeholder="${t(!live() && ui.chan.mode === 'note' ? 'chan.input.note' : live() ? 'chan.input.live' : 'chan.input.demo')}" aria-label="${t('chan.input.aria', { name: c.name })}"></textarea>
    <div class="mention" id="mention" role="listbox" hidden></div>
    <div class="cmp-act"><span class="mut kbd">${t('chan.input.sendShortcut', { keys: '⌘↩' })}</span><button class="ghost icon-btn" type="button" data-action="chan-at" data-tip="${t('chan.pick.at')}">${icon('at')}</button><button class="ghost" type="button" data-action="chan-stop" data-tip="${t('chan.send.stopTip')}" hidden>${t('chan.send.stop')}</button><button class="btn" type="button" data-action="chan-send">${icon('send')}${t('compose.send')}</button></div></div></div>`;

/* ---------- 右边：成员 ---------- */
function peopleHTML(c) {
  if (!c || !ui.chan.people) return html`<aside class="people" data-part="people" hidden></aside>`;
  const leadIds = [...new Set([c.lead, ...(c.leads || [])].filter(id => id && id !== 'you'))];
  const leadSessionsList = leadIds.map(id => by(st, id)).filter(s => s && !singleTurn(st, s));
  const row = (s, role) => html`<div class="prow">${ava(s, s.state)}<button type="button" class="pmain" data-action="chan-mention" data-s="${s.id}" data-tip="${t('chan.people.mention')}">
      <b>${AG[s.agent].name}${role ? html`<i class="role">${role}</i>` : ''}</b><small class="ell">${s.title}</small>${modelTag(mdlOf(null, s))}</button>
      ${stTag(s.state)}</div>`;
  const byDev = {};
  c.members.map(id => by(st, id)).filter(s => s && !singleTurn(st, s)).forEach(s => (byDev[s.dev] ??= []).push(s));
  const devs = Object.keys(byDev).sort((a, b) => (a === st.home ? -1 : b === st.home ? 1 : 0));
  const rest = st.S.filter(s => !singleTurn(st, s) && !s.parent && !s.relay && !leadIds.includes(s.id) && !c.members.includes(s.id));
  return html`<aside class="people" data-part="people" aria-label="${t('chan.people')}">
    <div class="people-h"><b>${t('chan.people')}</b><span class="sp"></span><button class="px" type="button" data-action="chan-people" aria-label="${t('chan.people.close')}">${icon('x')}</button></div>
    <h3>${t('stage.leader')}</h3>${leadSessionsList.length ? leadSessionsList.map(s => row(s, '')) : html`<div class="prow"><span class="g you">${brand('you')}</span><div class="pmain"><b>${t('agent.you')}</b><small>${t('chan.people.youLead')}</small></div></div>`}
    ${devs.map(d => html`<h3>${devIc(st, d)}${t('chan.people.deviceCount', { name: st.DEV[d]?.name || d, n: byDev[d].length })}</h3>${byDev[d].map(s => row(s, ''))}`)}
    ${!leadSessionsList.length ? '' : html`<h3>${t('agent.you')}</h3><div class="prow"><span class="g you">${brand('you')}</span><div class="pmain"><b>${t('agent.you')}</b><small>${t(live() ? 'chan.people.youLive' : 'chan.people.youDemo')}</small></div></div>`}
    ${live() ? '' : html`<details class="pull"><summary class="ghost">${icon('plus')}${t('chan.people.add')}</summary>
      ${rest.length ? rest.map(s => html`<button type="button" class="prow pick-in" data-action="chan-pull" data-s="${s.id}">${ava(s, s.state)}<span class="pmain"><b>${AG[s.agent].name}</b><small class="ell">${s.title} · ${devShort(s.dev)}</small></span></button>`) : html`<p class="mut">${t('chan.people.allHere')}</p>`}
    </details>`}</aside>`;
}

function stopTimeline() {
  timeline?.stop(); timeline = null;
}
function updateStream(main, c) {
  if (!isTimeline()) { mpart(main, 'stream', streamHTML(c)); return; }
  timeline ||= mountTimeline($('[data-part="stream"]', main));
  timelineHistory = timeline.update(st, c, {
    expanded: timelineHistory, focusId: ui.chan.focus,
    detailId: opened.has(timelineDetail) ? timelineDetail : '',
    detail: row => taskMsg({ t: row.task, reply: row.kind === 'dispatch' && row.status === 'ok' && !row.returned && row.task.reply ? { from: row.task.to } : null }),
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
  chans();
  const c = current();
  if (c && ui.chan.id !== c.id && ui.chan.id !== 'all') ui.chan.id = c.id;
  mpart(root, 'chlist', chlistHTML());
  const main = $('#chmain', root);
  if (!c) { // 全部任务
    if (!unTasks) { stopTimeline(); main.className = 'chmain all'; main.innerHTML = ''; unTasks = mountTasks(main); cur = null; nowPin = false; }
    mpart(root, 'people', peopleHTML(null));
    return;
  }
  if (unTasks) { unTasks(); unTasks = null; }
  const fresh = !cur || cur !== c.id || !$('[data-part="stream"]', main);
  if (fresh) {
    main.className = 'chmain';
    nowPin = false; composing = false;
    stopTimeline(); timelineHistory = false; timelineDetail = '';
    patch(main, html`${chheadHTML(c)}${isTimeline() ? timelineShell(c) : streamHTML(c)}${composerHTML(c)}`);
    if (isTimeline()) updateStream(main, c);
    cur = c.id;
    busyBtn();
    toBottom(true);
  } else {
    // 就地改，不整块换掉：换掉的话新的那块从顶上开始，看着像整页又滚了一遍。贴着底的，有新内容时直接留在底上
    const sv = $('[data-part="stream"]', main), near = sv.scrollHeight - sv.scrollTop - sv.clientHeight < 80, h = sv.scrollHeight;
    mpart(main, 'chhead', chheadHTML(c));
    if (isTimeline() !== sv.classList.contains('tl-view')) {
      stopTimeline();
      part(main, 'stream', isTimeline() ? timelineShell(c) : streamHTML(c));
      if (isTimeline()) updateStream(main, c);
      toBottom(true);
    } else {
      updateStream(main, c);
      if (near && sv.scrollHeight !== h) sv.scrollTop = sv.scrollHeight;
    }
    part(main, 'picks', picksHTML(c));
  }
  // 输入框里的字就是这个频道的草稿：打字时一直相同；重挂载、换频道回来由这里换上（发完清草稿走 ui.chan.draft）
  const ta = $('#chan-input', main), v = ta && draftSync({ value: ta.value, draft: store.draftOf(c.id), fresh, composing });
  if (v != null) { ta.value = v; autosize(ta); }
  mpart(root, 'people', peopleHTML(c));
  prune();
  store.chanSeen(c.id, replyCount(streamOf(st, c, [])));
  flashFocus();
  wantTrails(c);
}
// 要读过程的：在路上的活每隔 POLL 读一次；展开了的、做完的读一次（状态变了再读一次）
const POLL = 3000;
const STATIC = ['relay', 'agy'];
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
// 从别处点开的那件：滚过去亮一下
function flashFocus() {
  const id = ui.chan.focus;
  if (!id) return;
  ui.chan.focus = '';
  const key = CSS.escape(id);
  const el = $(`#m-${key}, #tl-${key}`, root);
  if (!el) return;
  requestAnimationFrame(() => { el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); });
}
// 展开、收起这些只留还在任务列表里的那几件（键是任务编号，或者“编号:第几步”“编号:r”）
function prune() {
  const ids = new Set(st.T.map(t => t.id)), keep = k => ids.has(k) || ids.has(String(k).slice(0, String(k).lastIndexOf(':')));
  for (const xs of [opened, trailAll, replyFull]) for (const k of [...xs.keys()]) if (!keep(k)) xs.delete(k);
}
// 输入框跟着字数长高，最多 160；空着时回到两行。宽度还是 0（刚挂上、换页动画里）时量不准，留到下一帧再量；已经不在页面上了就不量
const autosize = ta => {
  if (!ta.isConnected) return;
  if (!ta.value) { ta.style.height = ''; return; }
  if (!ta.clientWidth) { requestAnimationFrame(() => autosize(ta)); return; }
  ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px';
};

/* ---------- @ 候选框 ---------- */
function showMenu(list, at, i = 0) {
  const box = $('#mention', root);
  if (!box) return;
  menu = { open: list.length > 0, list, i, at };
  if (!menu.open) { box.hidden = true; return; }
  const row = (m, i) => html`<button type="button" class="mopt ${i === menu.i ? 'on' : ''}" role="option" aria-selected="${i === menu.i ? 'true' : 'false'}" data-action="chan-pick" data-i="${i}">${g(m.agent, 'sm')}<b>${m.label}</b><small class="ell">${m.sub}</small>${m.dev !== st.home ? html`<span class="badge">${devIc(st, m.dev)}${devShort(m.dev)}</span>` : ''}${m.lead ? html`<i class="role">${t('stage.leader')}</i>` : ''}</button>`;
  const inChan = list.filter(m => !m.fresh), fresh = list.filter(m => m.fresh);
  patch(box, html`${inChan.length ? html`<h4>${t('chan.mention.existing')}</h4>${inChan.map(m => row(m, list.indexOf(m)))}` : ''}${fresh.length ? html`<h4>${t('compose.newSession')}</h4>${fresh.map(m => row(m, list.indexOf(m)))}` : ''}`);
  box.hidden = false;
  $('.mopt.on', box)?.scrollIntoView({ block: 'nearest' });
}
const hideMenu = () => { menu.open = false; const b = $('#mention', root); if (b) b.hidden = true; };
function onInput(e) {
  const ta = e.target; if (ta.id !== 'chan-input') return;
  const c = current(); store.chanDraft(ta.value, c?.id); autosize(ta);
  const hit = c && !busy(c.id) && mentionAt(ta.value, ta.selectionStart);
  if (hit) showMenu(mentionsOf(st, c, hit.q).slice(0, 12), hit.at); else hideMenu();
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
  // 把打了一半的 @xxx 从输入框里去掉，换成上面的一个标签
  if (menu.at >= 0) { const end = ta.selectionStart; ta.value = ta.value.slice(0, menu.at) + ta.value.slice(end).replace(/^\s/, ''); ta.setSelectionRange(menu.at, menu.at); store.chanDraft(ta.value, current()?.id); }
  hideMenu();
  store.chanPick({ ...m, picked: true });
  ta.focus();
}
function onKeydown(e) {
  if (e.key === 'Escape' && e.target.closest?.('#now')) { e.preventDefault(); nowPin = false; e.target.blur(); const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); return; }
  if (e.target.id !== 'chan-input') return;
  if (menu.open) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); showMenu(menu.list, menu.at, (menu.i + (e.key === 'ArrowDown' ? 1 : -1) + menu.list.length) % menu.list.length); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menu.i); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenu(); return; }
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); send(); return; }
  // 输入框空着时按退格，去掉最后一个 @ 的标签
  const n = store.picksOf(current()?.id).length;
  if (e.key === 'Backspace' && !e.target.value && n && !busy()) { e.preventDefault(); store.chanUnpick(n - 1, current().id); }
}

/* ---------- 发出 ---------- */
// 发出按钮、@ 按钮：这个频道正在发时按不了，换成可以点“停止等待”
const busyBtn = () => {
  const on = busy(), r = root || document;
  const b = $('[data-action="chan-send"]', r); if (b) { b.disabled = on; b.setAttribute('aria-busy', on ? 'true' : 'false'); }
  const a = $('[data-action="chan-at"]', r); if (a) a.disabled = on;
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
  part($('#chmain', root), 'picks', picksHTML(c));
};
const toName = x => {
  const name = x.label;
  if (x.lead && !x.picked) return t('chan.boss.named', { name });
  if (!x.fresh) return t('notch.queue.fromIn', { name, title: x.sub });
  return x.dev !== st.home ? t('chan.send.targetRemote', { name, dev: devShort(x.dev) }) : t('chan.send.targetLocal', { name });
};
const WHY_NOT = lazy({ offline: tk('chan.send.offline'), no_target: tk('reason.no_target'), unknown: tk('common.sendUnknown') });
function send() {
  const c = current(), ta = $('#chan-input', root);
  if (!c || !ta || busy(c.id)) return;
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
  // 对话撞号时，界面编号只用于定位，送出仍用该设备的原编号。
  const wireTargets = targets.map(m => {
    const session = m.session && by(st, m.session)?.wireSession;
    return session ? { ...m, session } : m;
  });
  if (!targets.length || (live() && !targets.some(m => canTake((st.CONN[m.dev] || []).find(x => x.a === m.agent))))) {
    toast(t(live() ? 'chan.send.mentionFirst' : 'chan.send.mentionAsLead'));
    ta.focus();
    return;
  }
  // 每个对象各算各的：发出了的从“交给”里去掉；有没发出的、不知道发没发出的，字留着，“交给”里只剩它们
  const got = r => {
    if (!r || r.empty) return;
    const rs = r.results || [], { bad, unsure, picks, clear } = afterSend(picked.length ? targets : [], targets, rs);
    if (clear) done(); else store.setPicks(picks, cid);
    const ok = targets.filter((x, i) => rs[i] && !bad.includes(x) && !unsure.includes(x) && rs[i].result !== 'skip'), asking = rs.filter(x => x.result === 'asking').length;
    const sent = ok.length ? t(asking ? 'chan.send.confirmCross' : 'chan.send.sent', { names: ok.map(toName).join(t('common.listSep')), n: asking }) : '';
    const why = x => {
      const e = rs[targets.indexOf(x)] || {};
      return t('common.labelTip', { label: toName(x), tip: WHY_NOT[e.result] || e.error || t('task.refused') });
    };
    const sep = t('chan.send.reasonSeparator');
    const msg = [
      sent,
      bad.length ? t('chan.send.notSent', { reasons: bad.map(why).join(sep) }) : '',
      unsure.length ? t('chan.send.checkTasks', { reasons: unsure.map(why).join(sep) }) : '',
    ].filter(Boolean).join(t('chan.send.sentenceSeparator'));
    toast(bad.length ? t('chan.send.keepForRetry', { msg }) : unsure.length ? t('chan.send.keepDraft', { msg }) : msg || t('chan.send.noTargets'));
    if (asking) store.hud('confirm');
  };
  // 点“停止等待”：不再等，还没回的记成不确定（不当发出了），字留着
  let stopIt;
  const stop = new Promise(r => { stopIt = r; });
  lock(cid, () => stopIt());
  const unlock = () => lock(cid, null);
  let res;
  try { res = after(store.chanSend({ targets: wireTargets, text, chan: c, stop }), got); } finally { if (!res?.then) unlock(); }
  if (res?.then) res.then(unlock, unlock);
}

export function mountChannels(main) {
  root = main; cur = null; menu = { open: false, list: [], i: 0, at: -1 };
  // 窗口窄、成员栏只能盖在消息上时，默认不打开
  if (main.clientWidth && main.clientWidth < 1000) ui.chan.people = false;
  // 从并排布局缩到浮层时先收起成员，别把正在看的任务盖住。仍可手动展开。
  let narrow = main.clientWidth <= 820;
  const resize = new ResizeObserver(() => {
    const next = main.clientWidth <= 820;
    if (next && !narrow && ui.chan.people) store.togglePeople();
    narrow = next;
  });
  resize.observe(main);
  patch(main, html`<div class="chan" id="chan"><aside data-part="chlist"></aside><div class="chgrip" role="separator" aria-orientation="vertical" aria-label="${t('chan.width.aria')}" aria-valuemin="0" aria-valuemax="${CHW_MAX}" aria-valuenow="${chw}" aria-valuetext="${chwText()}" tabindex="0" data-tip="${t('chan.width.tip')}"></div><section class="chmain" id="chmain"></section><aside data-part="people"></aside></div>`);
  applyChw();
  draw();
  const off = store.on(['T', 'S', 'Q', 'DEV', 'NOTES', 'lead', 'RULES', 'SUB', 'paused', 'ui.chan', 'settings.secrets', 'FULL', 'TRAIL', 'OUTS'], draw);
  clearInterval(poll);
  poll = setInterval(() => { if (root && !document.hidden) wantTrails(current(), true); }, POLL);
  // 草稿被清掉了（发完）：输入框跟着清。输入法正在组合时不动
  const offDraft = store.on(['ui.chan.draft'], () => {
    const c = current(), ta = root && $('#chan-input', root);
    const v = c && ta && draftSync({ value: ta.value, draft: store.draftOf(c.id), cleared: true, composing });
    if (v != null) { ta.value = v; autosize(ta); }
  });
  const offPicks = store.on(['ui.chan.picks'], () => { const c = current(); if (c) { part($('#chmain', root), 'picks', picksHTML(c)); const ta = $('#chan-input', root); if (ta) ta.placeholder = t(ui.chan.mode === 'note' ? 'chan.input.note' : 'chan.input.demo'); } });
  const blur = e => {
    if (!e.target.closest?.('#mention, #chan-input')) hideMenu();
    if (nowPin && !e.target.closest?.('#now')) { nowPin = false; const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); }
    // 成员栏盖在消息上（窗口窄）时，点外面收起
    const pp = $('.chan > .people:not([hidden])', root);
    if (pp && getComputedStyle(pp).position === 'absolute' && !e.target.closest?.('.people, [data-action="chan-people"]')) store.togglePeople();
  };
  main.addEventListener('input', onInput); main.addEventListener('keydown', onKeydown); document.addEventListener('mousedown', blur);
  main.addEventListener('compositionstart', onCompose); main.addEventListener('compositionend', onCompose);
  main.addEventListener('pointerdown', gripDown); main.addEventListener('keydown', gripKey, true);
  return () => {
    resize.disconnect();
    off(); offDraft(); offPicks(); clearInterval(poll); poll = null; composing = false;
    main.removeEventListener('input', onInput); main.removeEventListener('keydown', onKeydown); document.removeEventListener('mousedown', blur);
    main.removeEventListener('compositionstart', onCompose); main.removeEventListener('compositionend', onCompose);
    main.removeEventListener('pointerdown', gripDown); main.removeEventListener('keydown', gripKey, true);
    if (unTasks) { unTasks(); unTasks = null; }
    stopTimeline();
    root = null; cur = null;
  };
}

export function initChannels(s) {
  store = s; st = s.state; ui = st.ui;
  ui.chan.view = 'list';
  try { if (localStorage.getItem(VIEW_KEY) === 'timeline') ui.chan.view = 'timeline'; } catch {}
  initOutputs(s); // 卡片和任务详情里的产出（缩略图、大图、复制到项目）
  registerAll({
    chan: ({ d }) => store.setChan(d.id),
    'chan-wide': () => setChw(CHW_MAX),
    'chan-new': () => toast(t('chan.list.createUnavailable')),
    'chan-people': () => store.togglePeople(),
    'chan-view': ({ d }) => {
      if (!['list', 'timeline'].includes(d.view) || ui.chan.view === d.view) return;
      ui.chan.view = d.view;
      try { localStorage.setItem(VIEW_KEY, d.view); } catch {}
      draw();
    },
    'chan-timeline-history': () => { timelineHistory = !timelineHistory; redrawStream(); },
    'chan-mode': ({ d }) => { store.chanMode(d.m); $('#chan-input')?.focus(); },
    'chan-unpick': ({ d }) => { if (!locked()) store.chanUnpick(+d.i, current()?.id); },
    'chan-pick': ({ d }) => choose(+d.i),
    'chan-send': () => send(),
    'chan-stop': () => sending.get(current()?.id)?.(),
    // 点 @ 按钮：在光标处插一个 @，弹出候选
    'chan-at': () => {
      const ta = $('#chan-input'); if (!ta || locked()) return;
      const p = ta.selectionStart ?? ta.value.length, pre = p > 0 && !/\s/.test(ta.value[p - 1]) ? ' @' : '@';
      ta.value = ta.value.slice(0, p) + pre + ta.value.slice(p); ta.focus(); ta.setSelectionRange(p + pre.length, p + pre.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    },
    // 成员栏里点一个对话：@ 它
    'chan-mention': ({ d }) => {
      if (locked()) return;
      const c = current(), m = c && mentionsOf(st, c).find(x => x.session === d.s);
      if (m) store.chanPick({ ...m, picked: true }, c.id); else toast(t('chan.pick.unavailable'));
      $('#chan-input')?.focus();
    },
    'chan-ask': ({ d }) => {
      if (locked()) return;
      const c = current(), m = c && mentionsOf(st, c).find(x => x.session === d.s);
      if (!m) { toast(t('chan.pick.unavailable')); return; }
      ui.chan.mode = 'task'; store.setPicks([{ ...m, picked: true }], c.id);
      $('#chan-input')?.focus();
    },
    // 转给…：把回信引在输入框里，弹出 @ 候选选给谁
    'chan-fwd': ({ d }) => {
      const t = st.T.find(x => x.id === d.id), s = by(st, d.s), ta = $('#chan-input');
      if (!t || !ta || locked()) return;
      const quote = (t.reply || t.title).split('\n').map(l => '> ' + l).join('\n');
      ui.chan.mode = 'task'; store.setPicks([], current()?.id);
      ta.value = `${AG[s?.agent]?.name || '它'}的回信，你接着处理：\n${quote}\n@`;
      store.chanDraft(ta.value, current()?.id); autosize(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    },
    'chan-pull': ({ d }) => { const c = current(); if (c) { store.chanPull(c.id, d.s); toast(t('chan.people.added')); } },
    // 展开或收起一件的详情：只重画消息流，滚动位置不动
    // 回信看全文：读完 FULL 话题会重画
    'msg-full': ({ d }) => { const t = st.T.find(x => x.id === d.id); if (t && store.loadFull) store.loadFull(t.id); },
    // 过程：看全部。只重画消息流，滚动位置不动
    'trail-all': ({ d }) => { trailAll.add(d.id); redrawStream(); },
    'reply-more': ({ d }) => { if (replyFull.has(d.k)) replyFull.delete(d.k); else replyFull.add(d.k); redrawStream(); },
    // “现在”：点按钮钉住展开，再点收起
    'now-pin': () => { nowPin = !nowPin; const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c)); if (!nowPin) document.activeElement?.blur(); },
    // 点“现在”里的一件：展开它的详情（过程在里面），滚过去
    // 点完“现在”收起，免得盖着消息
    'board-go': ({ d }) => {
      opened.add(d.id); ui.chan.focus = d.id; nowPin = false; document.activeElement?.blur();
      if (isTimeline()) timelineDetail = d.id;
      const c = current(); if (c) mpart($('#chmain', root), 'chhead', chheadHTML(c));
      redrawStream(); flashFocus(); wantTrails(c);
    },
    'msg-more': ({ d, el }) => {
      const closing = opened.has(d.id) && (!isTimeline() || timelineDetail === d.id);
      if (closing) opened.delete(d.id); else { opened.add(d.id); wantFull(st.T.find(x => x.id === d.id)); }
      if (isTimeline()) timelineDetail = closing ? '' : d.id;
      redrawStream(); wantTrails(current());
      if (isTimeline()) {
        const key = CSS.escape(d.id), card = $(`#tl-${key} .tl-card`, root);
        if (el !== card) card?.focus({ preventScroll: true });
        if (!closing) $(`#tl-detail-${key}`, root)?.scrollIntoView({ block: 'nearest' });
      }
    },
  });
}
