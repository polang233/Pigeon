// 全部任务（频道页里的“全部”，见 views/channels.js）：agent 之间发出的每一件事，谁给谁、什么状态、走到哪一步、回信、为什么给它、交出去多少上下文。
// 跨设备的任务在这里放行或拦下；没回音、没人理、连不上的可以重发。几块：head 页头和筛选、list 列表、drawer 展开的那件。
// 状态和原因照契约：asking / queued / flying / delivered / home / refused（reason）/ lost / stopped，暂停是 paused 叠在上面。
// 还没结束的能停下（先点一下“停止”，再点一下“确认停止”才停）。
import { whenOf, takes } from '../core/route.js';
import { html, fill, raw } from '../html.js';
import { t, tk, lazy, fmtNum } from '../i18n.js';
import { icon } from '../icons.js';
import { part, patch } from '../dom.js';
import { AG, REASON, tsOf, LIVE, STOPPABLE } from '../core/labels.js';
import { by, cross, keyOf, keyOfEnd, nameOf, jumpLabel, tById, ruleById, taskError } from '../core/names.js';
import { g, taskSt, secretBody, secretNote, accessTag, decideHTML, leftHTML, cutHTML } from './parts.js';
import { registerAll, guard } from '../actions.js';
import { toast, after } from './toast.js';
import { durZh } from '../core/time.js';
import { mdToHtml, looksMd, mdPreview } from '../core/md.js';
import { askSnoozed, anySnoozed } from './snooze.js';
import { changeOverlap } from './channel-details.js';
import { failureLine, failureDetail } from '../core/failure.js';
import { outputsHTML } from './outputs.js';
import { fromWire } from '../backend/adapt.js';

let store, st, ui, shown = '';

const FILTERS = lazy([['all', tk('common.all'), () => true], ['mine', tk('tasks.filter.mine'), t => t.state === 'asking'], ['cross', tk('queue.kind.cross'), t => cross(st, t)]]);
const listOf = () => st.T.filter(FILTERS.find(f => f[0] === ui.tasks.filter)[2]);
// 能重发的：没回音、没人理、连不上、停下了、跑失败了。应用模式下要有存下的派活原文（retryable：插件存在数据目录里，命令行派的、重启以前派的都算）
export function canRetry(task) {
  if (!task || task.unsure || task.via === 'ssh' || (st.mode === 'live' && !task.retryable)) return false;
  const to = by(st, task.to);
  if (to?.agent === 'claude' && (to.dev !== st.home || cross(st, task) || !takes(st, keyOf(to)))) return false;
  return ['lost', 'stopped', 'failed'].includes(task.state) || (task.state === 'refused' && ['timeout', 'offline', 'snoozed'].includes(task.reason));
}
// 频道和全部任务共享同一份重发状态；核对只解锁，不会触发请求。
export function retryBtn(task, cls = 'btn') {
  if (!canRetry(task)) return '';
  const pending = ui.tasks.retries.get(task.id);
  if (pending === 'unknown') return html`<span class="co-uncertain" role="status">${t('chan.order.unknown')}
    <button class="${cls}" type="button" data-action="confirm-retry" data-id="${task.id}" data-tip="${t('chan.order.checkFirst')}">${t('chan.order.checked')}</button></span>`;
  if (pending) return html`<button class="${cls}" type="button" disabled>${t('compose.sending')}</button>`;
  return html`<button class="${cls}" type="button" data-action="retry-task" data-id="${task.id}">${t(task.reason === 'snoozed' ? 'snooze.ask.once' : 'common.resend')}</button>`;
}
// 能停下的：排队、进行中、已送达
export const canStop = t => STOPPABLE.includes(t.state) || !!t.unsure || (t.via === 'ssh' && t.state === 'lost');
// 停止按钮：点一下先变成“确认停止”（几秒内再点才停），免得误点。armed 是等确认的那件
let armed = '', armTimer = 0;
export function stopBtn(task, cls = 'ghost') {
  if (!canStop(task) || (task.via === 'ssh' && st.DEV[by(st, task.to)?.dev]?.configured === false)) return '';
  const on = armed === task.id;
  return html`<button class="${cls} stopbtn ${on ? 'armed' : ''}" type="button" data-action="stop-task" data-id="${task.id}" data-tip="${t('tasks.stop.tip')}">${icon('x')}${t(on ? 'tasks.stop.confirm' : 'tasks.stop')}</button>`;
}
export function recoverBtn(task, cls = 'ghost') {
  if (task.via !== 'ssh' || task.state !== 'lost' || st.DEV[by(st, task.to)?.dev]?.configured === false) return '';
  const busy = fullOf(task.id)?.busy;
  return html`<button class="${cls}" type="button" data-action="recover-task" data-id="${task.id}" ${busy ? raw('disabled') : ''}>${t(busy ? 'common.readFullBusy' : 'tasks.ssh.retrieve')}</button>`;
}
// 最后几步：pigeon run 的活记下的最后几条命令、改了哪些文件（超时、停下时看做到哪了）
const STEP_KIND = lazy({ cmd: tk('tasks.steps.cmd'), edit: tk('tasks.steps.edit') });
export const lastStepsHTML = task => (task.steps && task.steps.length
  ? html`<h4>${t('tasks.steps.title')}</h4><ol class="laststeps">${task.steps.map(s => html`<li><b>${STEP_KIND[s.k] || STEP_KIND.cmd}</b><code>${s.text}</code></li>`)}</ol>` : '');
// 用了多久：应用模式下还在路上的按现在算
const durOf = t => (st.mode === 'live' && t.created && (LIVE.includes(t.state) || t.state === 'asking') ? durZh(store.clock() - t.created) : t.dur);
const isReply = t => !t.why && t.kind === '回信';

// 为什么交给它：一个小标签放在任务那一行，详细的写在下面。why.kind：rule、quota、override、lead
export function whyChip(task) {
  const w = task.why; if (!w) return '';
  const r = w.rule && ruleById(st, w.rule), sug = w.suggested && keyOfEnd(w.suggested), you = task.from === 'you';
  if (w.kind === 'override') return html`<i class="why over" data-tip="${t('tasks.why.overrideTip', { suggested: nameOf(st, sug), who: t(you ? 'tasks.who.you' : 'tasks.who.lead') })}">${t(you ? 'tasks.why.overrideYou' : 'tasks.why.overrideLead')}</i>`;
  if (w.kind === 'quota') return html`<i class="why fb" data-tip="${t('tasks.why.quotaTip', { suggested: nameOf(st, sug) })}">${t('tasks.why.quotaLabel')}</i>`;
  if (w.kind === 'snooze') return html`<i class="why fb" data-tip="${t('snooze.why.tip', { suggested: nameOf(st, sug) })}">${t('snooze.why.label')}</i>`;
  if (w.kind === 'rule' && r) {
    const index = st.RULES.indexOf(r) + 1;
    return html`<i class="why" data-tip="${t('tasks.why.ruleTip', { index, rule: whenOf(r) })}">${t('tasks.why.ruleLabel', { index })}</i>`;
  }
  if (w.kind === 'lead') return html`<i class="why lead" data-tip="${t(you ? 'tasks.why.leadTipYou' : 'tasks.why.leadTip')}">${t(you ? 'tasks.why.leadYou' : 'tasks.why.leadLabel')}</i>`;
  return '';
}
// 应用自己写进任务记录的理由（mac/Sources/Pigeon/NotchBridge.swift，存的是简体）：显示时换成当前语言
const APP_REASON = { '你在 Pigeon 里自己派的': 'demo.why.assignedByYou', '你在频道里派的': 'tasks.why.channel' };
export function whyHTML(task) {
  const w = task.why;
  if (!w) return isReply(task) ? html`<h4>${t('tasks.why.title')}</h4><p class="why-p">${t('tasks.why.reply')}</p>` : '';
  const to = keyOf(by(st, task.to)), r = w.rule && ruleById(st, w.rule), sug = w.suggested && keyOfEnd(w.suggested);
  // 句子中间提到的“你”“指挥”（英文要小写、带冠词），和单独显示的 agent.you、stage.leader 分开
  const who = t(task.from === 'you' ? 'tasks.who.you' : 'tasks.who.lead');
  let p;
  if (w.kind === 'override') p = t(r ? 'tasks.why.overrideRule' : 'tasks.why.override', { rule: whenOf(r), suggested: nameOf(st, sug), who, to: nameOf(st, to) });
  else if (w.kind === 'quota') {
    const q = st.SUB[sug], vars = { rule: whenOf(r), suggested: nameOf(st, sug), to: nameOf(st, to), threshold: st.LOW };
    p = q?.left != null
      ? t(r ? 'tasks.why.quotaLeftRule' : 'tasks.why.quotaLeft', { ...vars, window: q.win, pct: q.left })
      : t(r ? 'tasks.why.quotaRule' : 'tasks.why.quota', vars);
  } else if (w.kind === 'snooze') p = t('snooze.why.full', { suggested: nameOf(st, sug), to: nameOf(st, to) });
  else if (w.kind === 'rule') p = t(r ? 'tasks.why.matchedRule' : 'tasks.why.matched', { rule: whenOf(r), to: nameOf(st, to) });
  else p = t('tasks.why.noMatch', { who });
  if (w.reason && !['quota', 'snooze', 'rule'].includes(w.kind)) p = t('tasks.why.withReason', { detail: p, reason: APP_REASON[w.reason] ? t(APP_REASON[w.reason]) : w.reason });
  const act = r ? html`<button class="ghost" type="button" data-action="see-rule" data-id="${task.id}">${t('tasks.why.seeRule')}</button>`
    : w.kind === 'lead' ? html`<button class="ghost" type="button" data-action="rule-from" data-id="${task.id}">${t('tasks.why.addRule')}</button>` : '';
  return html`<h4>${t('tasks.why.title')}</h4><p class="why-p">${p}</p>${act ? html`<div class="acts">${act}</div>` : ''}`;
}
export function ctxHTML(task) {
  if (!task.ctx) return '';
  const { tokens, files } = task.ctx, b = by(st, task.to), win = task.ctx.window || (st.CTXW || {})[b.model] || 0, k = +(tokens / 1000).toFixed(1);
  const pct = win ? Math.round(tokens / win * 100) : 0, big = pct >= 25;
  const model = b.model || AG[b.agent].name;
  return html`<h4>${t('tasks.ctx.title')}</h4><div class="ctx">${win ? html`<span class="ctxbar ${big ? 'big' : ''}" style="--p:${Math.max(2, pct)}%"><i></i></span><span>${t(pct < 1 ? 'tasks.ctx.underOne' : 'tasks.ctx.share', { n: k, model, pct })}</span>` : html`<span>${t('tokens.about', { n: `${fmtNum(k)}k` })}</span>`}</div>
    <div class="cfiles">${files.length ? files.map(f => html`<code>${f}</code>`) : html`<span class="mut">${t('tasks.ctx.noFiles')}</span>`}</div>
    ${big ? html`<p class="warn-p">${fill(t('tasks.ctx.big', { pct }), { action: st.mode === 'live' ? '' : html`<button class="ghost" type="button" data-action="slim">${t('tasks.ctx.slim')}</button>` })}</p>` : ''}`;
}

const headHTML = () => {
  const n = Object.fromEntries(FILTERS.map(([k, , f]) => [k, st.T.filter(f).length]));
  return html`<div class="head" data-part="head"><h1>${t('tasks.title')}</h1><i class="htip" data-tip="${t('tasks.desc')}">${icon('help')}</i><span class="sp"></span>
    <div class="seg">${FILTERS.map(([k, l]) => html`<button type="button" data-action="task-filter" data-f="${k}" aria-pressed="${ui.tasks.filter === k ? 'true' : 'false'}">${l} <span class="num mut">${fmtNum(n[k])}</span></button>`)}</div></div>`;
};
function listHTML(list) {
  const row = t => { const a = by(st, t.from), b = by(st, t.to);
    return html`<button type="button" class="trow ${t.id === shown ? 'hl' : ''}" data-action="open-task" data-id="${t.id}"><span class="num mut">${t.time}</span>
      <span class="who2">${g(a.agent, 'sm')}<span class="arrowto">→</span>${g(b.agent, 'sm')}<span class="ell"><b>${AG[b.agent].name}</b>${cross(st, t) ? html` <small style="display:inline">@ ${st.DEV[b.dev].name}</small>` : ''}</span></span>
      <span class="tcell"><span class="ell">${mdPreview(t.title)}</span>${whyChip(t)}</span>${taskSt(t)}<span class="num mut">${durOf(t)}</span></button>`; };
  // 筛选后没有：说一句，给回到全部的按钮
  const empty = ui.tasks.filter === 'all'
    ? html`<div class="empty pad"><p>${t('tasks.empty.all')}</p><button class="ghost" type="button" data-action="compose">${icon('send')}${t('common.assign')}</button></div>`
    : html`<div class="empty pad"><p>${t(ui.tasks.filter === 'mine' ? 'tasks.empty.mine' : 'tasks.empty.cross')}</p><button class="ghost" type="button" data-action="task-filter" data-f="all">${t('tasks.filter.seeAll')}</button></div>`;
  return html`<div class="panel t-tasks" data-part="list"><div class="trow head-row"><span>${t('tasks.col.time')}</span><span>${t('tasks.col.parties')}</span><span>${t('tasks.col.content')}</span><span>${t('tasks.col.state')}</span><span>${t('tasks.col.duration')}</span></div>${list.length ? list.map(row) : empty}</div>`;
}
// 走到哪一步：跨设备的多一步“你确认”。failed 是经 pigeon run 交出去的活跑失败了，停在“送达”
const STEPS = lazy({
  asking: [tk('tasks.step.confirm'), tk('tasks.step.confirmTip')],
  queued: [tk('task.queued'), tk('tasks.step.queueTip')],
  flying: [tk('tasks.step.send'), tk('tasks.step.sendTip')],
  delivered: [tk('tasks.step.deliver'), tk('tasks.step.deliverTip')],
  home: [tk('notch.over.reply'), ''],
});
export function stepsHTML(task, x) {
  const order = [...(x ? ['asking'] : []), 'queued', 'flying', 'delivered', 'home'];
  // 没发出停在哪一步：拦下、没人理停在“你确认”，其余停在“排队”；没回音停在“送达”
  const bad = task.state === 'refused' ? (['blocked', 'timeout'].includes(task.reason) && x ? 0 : order.indexOf('queued')) : ['lost', 'failed', 'stopped'].includes(task.state) ? order.indexOf('delivered') : -1;
  const at = bad >= 0 ? bad : order.indexOf(task.state);
  const failure = task.state === 'refused' && REASON[task.reason] ? REASON[task.reason] : tsOf(task)?.[0];
  return html`<div class="steps">${order.map((k, i) => html`<div class="${i === bad ? 'bad' : i < at || task.state === 'home' ? 'done' : i === at ? 'now' : ''}"><b>${STEPS[k][0]}</b>${i === bad ? failure : i === at && task.paused ? t('tasks.step.paused') : STEPS[k][1]}</div>`)}</div>`;
}
// 全文：像 Markdown 的按 Markdown 画，不像的照原样（保留换行）
export const mdBlock = s => html`<div class="md ${looksMd(s) ? '' : 'plain'}">${looksMd(s) ? mdToHtml(s) : s}</div>`;
export const fullOf = id => (st.FULL || {})[id];

// 只复制本机能执行的读回指令。路径可能含空格、单引号和 shell 元字符。
export function readCommand(id, script) {
  if (!/^(?:b-[a-f0-9]{10}|pg-[a-z0-9]{6,24})$/.test(id)) return '';
  const local = typeof script === 'string' && script.startsWith('/') && !/[\0\r\n]/.test(script);
  const cli = local ? `node '${script.replaceAll("'", "'\\''")}'` : 'pigeon';
  return `${cli} read ${id}`;
}

export const changeKind = lazy({ added: tk('tasks.changes.added'), modified: tk('tasks.changes.modified'), deleted: tk('tasks.changes.deleted') });
function changesHTML(task, section) {
  if (task.verification) {
    const v = task.verification, ready = task.state === 'home';
    const result = ready ? !v.retrieved ? 'check.waiting' : v.matched ? 'check.matched' : 'check.state.mismatch' : 'check.isolated';
    return html`<h4>${t('check.title')}</h4><div class="task-changes"><b>${v.via === 'mcp' ? 'MCP' : 'CLI'}</b>
      <span class="mut">${t(result)}</span></div>`;
  }
  const c = task.changes;
  if (!c && task.state !== 'home') return '';
  const recorded = c && c.state !== 'unavailable';
  const files = recorded ? c.files.filter(f => f && typeof f.path === 'string' && f.path && typeof f.kind === 'string' && Object.hasOwn(changeKind, f.kind)) : [];
  const partial = recorded && (c.state === 'partial' || files.length !== c.files.length);
  const { ids, overlaps, notice } = changeOverlap(task, st.T);
  const sep = t('common.listSeparator');
  const summary = !recorded ? t('tasks.changes.unavailable') : files.length ? t('tasks.changes.count', { n: files.length })
    : partial || c.truncated ? '' : t('tasks.changes.none');
  const warning = c?.truncated ? t('tasks.changes.truncated') : partial ? t('tasks.changes.partial') : '';
  const list = () => html`<div class="task-changes">
    ${summary ? html`<span class="mut">${summary}</span>` : ''}
    ${warning ? html`<p>${warning}</p>` : ''}
    ${ids.size && !(section && files.length) ? html`<p>${notice}</p>` : ''}
    ${files.length ? html`<ul>${files.map(f => html`<li><span>${changeKind[f.kind]}</span><div><code>${f.path}</code>
      ${f.preexisting ? html`<small>${t('tasks.changes.preexisting')}</small>` : ''}
      ${overlaps.has(f.path) ? html`<small>${t('tasks.changes.overlap', { ids: overlaps.get(f.path).join(sep) })}</small>` : ''}</div></li>`)}</ul>` : ''}
  </div>`;
  if (section && files.length) return html`${section('files',t('tasks.changes.title'),[summary,warning].filter(Boolean).join(' · '),list)}
    ${ids.size ? html`<p class="note">${notice}</p>` : ''}`;
  return html`<h4>${t('tasks.changes.title')}</h4>${list()}`;
}
export function reviewLabel(review) {
  if (review?.accepted === true) {
    const agent = fromWire(review.agent);
    return review.by === 'lead' && agent
      ? t('tasks.review.leadAccepted', { name: AG[agent]?.name || agent }) : t('tasks.review.accepted');
  }
  return review?.by === 'lead' && review.accepted === false ? t('tasks.review.returned') : '';
}

// 频道、任务抽屉共用。验收不改变“已回信”状态，也不触发派活或握手。
export function taskResultHTML(task, { compact = false, section } = {}) {
  const changes = compact && !task.changes && !task.verification ? '' : changesHTML(task, section), accepted = task.review?.accepted === true;
  const label = reviewLabel(task.review), reason = !accepted && label && task.review.reason;
  const answer = fullOf(task.id)?.answer || (st.mode !== 'live' ? task.reply : '');
  const reply = (answer || task.reply || '').trim();
  if (task.state !== 'home' || (!reply && !label)) return changes;
  const cmd = task.via === 'ssh' ? '' : readCommand(task.id, st.SETUP?.pigeonScript);
  return html`${changes}<h4>${t('tasks.review.title')}</h4><div class="task-review">
    ${label ? html`<strong class="${accepted ? '' : 'review-returned'}">${accepted ? icon('check') : ''}${label}</strong>` : ''}
    ${reason ? html`<span class="review-reason">${reason}</span>` : ''}
    ${(reply || accepted) ? html`<button type="button" class="ghost sm" data-action="review-task" data-id="${task.id}" data-accept="${accepted ? 'no' : 'yes'}">${t(accepted ? 'tasks.review.undo' : 'tasks.review.accept')}</button>` : ''}
    ${cmd ? html`<button type="button" class="ghost sm" data-action="copy-read" data-id="${task.id}" data-tip="${t('tasks.review.readTip')}">${t('tasks.review.copyRead')}</button>` : ''}
    ${reply ? html`<button type="button" class="ghost sm" data-action="copy-reply" data-id="${task.id}">${t(answer ? 'tasks.review.copyReply' : 'tasks.review.copyPreview')}</button>` : ''}
  </div>`;
}

async function copyResult(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t(message));
  } catch { toast(t('common.cantCopy')); }
}
// 没读过、或者读的时候任务还是别的状态（比如那时还没回信），就去读一次
export function wantFull(t) {
  if (!t || !store.loadFull) return;
  const f = fullOf(t.id);
  if (!f || (!f.busy && !f.err && f.state !== t.state)) store.loadFull(t.id);
}
// 发出去的内容和回信的全文；还在读时先用预览
export function fullHTML(task, { body = true, reply = true, section } = {}) {
  const F = fullOf(task.id);
  const original = F?.body || (st.mode === 'demo' && task.state !== 'asking' && task.body !== task.title ? task.body : '');
  const sent = body ? (original ? section
    ? section('body', t('tasks.full.sent'), original, () => mdBlock(original))
    : html`<h4>${t('tasks.full.sent')}</h4>${mdBlock(original)}` : F && F.busy ? html`<p class="note mut">${t('common.readFullBusy')}</p>`
    : F && !F.err ? html`<h4>${t('tasks.full.sent')}</h4>${task.preview ? mdPreview(task.preview) : ''}<p class="note mut">${t('tasks.full.previewOnly')}</p>` : '') : '';
  const answer = F?.answer || task.reply;
  const ans = reply && answer ? html`<h4>${t(task.state === 'failed' ? 'tasks.full.failure' : task.state === 'stopped' ? 'tasks.full.stopped' : 'notch.over.reply')}</h4>${F?.answer || st.mode !== 'live' ? mdBlock(answer) : mdPreview(answer)}` : '';
  return html`${sent}${F && F.err ? html`<p class="note">${F.err}</p>` : ''}${ans}`;
}
function drawerHTML(task) {
  if (!task) return html`<div data-part="drawer" hidden></div>`;
  const a = by(st, task.from), b = by(st, task.to), x = cross(st, task), q = st.Q.find(q => q.band === task.id);
  const ask = decideHTML(st, task, q);
  const body = task.body || (q && q.text) || '';
  const from = a.id === 'you' ? AG[a.agent].name : t('tasks.meta.session', { agent: AG[a.agent].name, title: a.title });
  const to = b.agent === 'claude' && b.stub && b.dev === st.home && !task.access ? `Claude Code · ${t('agents.claude.once')}` : t('tasks.meta.session', { agent: AG[b.agent].name, title: b.title });
  return html`<div class="panel drawer" data-part="drawer"><h3>${mdPreview(task.title)}</h3><p class="meta">${task.via === 'ssh' ? '' : html`<span class="mono">${task.id}</span> · `}${from}${task.fromDevice ? html` (${task.fromDevice})` : ''} → ${to}${x ? html` · ${t('tasks.meta.cross', { device: st.DEV[b.dev].name })}` : ''}${task.via === 'run' ? html` · ${t('tasks.meta.run')}` : ''}${task.access ? html` · ${accessTag(task)}` : ''}${task.retry_of ? html` · ${fill(t('tasks.meta.retryOf'), { link: html`<button class="linkbtn mono" type="button" data-action="open-task" data-id="${task.retry_of}">${task.retry_of}</button>` })}` : ''}</p>
    ${stepsHTML(task, x)}
    ${q && leftHTML(q, store.clock(), true) ? html`<p class="note">${leftHTML(q, store.clock(), true)}</p>` : ''}
    ${body && task.state === 'asking' ? html`<h4>${t('tasks.full.toSend')}</h4><div class="reply">${secretBody(st, body)}</div>${secretNote(st, body)}${cutHTML(q)}` : task.state === 'asking' && q?.secrets?.length ? html`<p class="snote">${icon('key')}<span>${t('tasks.secretsFound', { kinds: q.secrets.join(t('common.listSeparator')) })}</span></p>` : ''}
    ${task.failure ? html`<p class="note">${failureLine(task)}${failureDetail(task) ? html` <span class="mut">${failureDetail(task)}</span>` : ''}</p>` : taskError(task) && ['refused', 'lost', 'failed', 'stopped'].includes(task.state) ? html`<p class="note">${taskError(task)}</p>` : task.stale ? html`<p class="note">${t('tasks.stale')}</p>` : ''}
    ${LIVE.includes(task.state) && task.error ? html`<p class="note warn">${task.error}</p>` : ''}${LIVE.includes(task.state) && task.doing ? html`<p class="note">${t('tasks.progress', { doing: mdPreview(task.doing) })}</p>` : ''}
    ${task.state === 'asking' ? (task.reply ? html`<h4>${t('notch.over.reply')}</h4>${mdPreview(task.reply)}` : '') : fullHTML(task)}
    ${taskResultHTML(task)}
    ${lastStepsHTML(task)}
    ${(o => (o ? html`<h4>${t('outputs.title')}</h4>${o}` : ''))(outputsHTML(task))}
    ${whyHTML(task)}${ctxHTML(task)}
    <div class="insp" style="border:0;padding:0"><div class="acts">${ask}${recoverBtn(task)}${stopBtn(task)}${retryBtn(task)}${task.via === 'ssh' || st.SETUP?.capabilities?.agentWindow === false || b.id === 'you' || b.agent === 'claude' || (b.stub && st.mode === 'live') ? '' : html`<button class="ghost" type="button" data-action="jump" data-s="${b.id}">${icon('jump')}${jumpLabel(st, b)}</button>`}${task.state === 'home' && st.mode !== 'live' ? html`<button class="ghost" type="button" data-action="fwd">${t('tasks.forwardReply')}</button>` : ''}</div></div>
  </div>`;
}

export function mountTasks(main) {
  const draw = () => {
    const list = listOf();
    // 要展开的那件不在列表里（筛掉了，或者刚重发、应用的推送还没到）就先展开第一件，记着的不改，到了就换过去
    const open = list.find(x => x.id === ui.tasks.open) || list[0];
    shown = open?.id || '';
    part(main, 'head', headHTML());
    part(main, 'list', listHTML(list));
    part(main, 'drawer', drawerHTML(open));
    wantFull(open);
  };
  patch(main, html`<div data-part="head"></div><div class="body"><div data-part="list"></div><div data-part="drawer"></div></div>`);
  draw();
  const off = store.on(['T', 'S', 'Q', 'DEV', 'RULES', 'SUB', 'lead', 'settings.secrets', 'ui.tasks', 'FULL', 'OUTS'], draw);
  return () => off();
}

export function initTasks(s) {
  store = s; st = s.state; ui = st.ui;
  const RETRIED = lazy({
    asking: tk('tasks.retry.asking'), flying: tk('tasks.retry.done'), paused: tk('tasks.retry.paused'),
    offline: tk('tasks.retry.offline'), no_target: tk('tasks.retry.noTarget'), snoozed: tk('snooze.refused'), sent: tk('tasks.retry.sent'), unknown: tk('tasks.retry.unknown'),
  });
  registerAll({
    // 点开一件任务：在看“全部”就展开它，在看某个频道就翻到它所在的频道、滚过去
    'open-task': ({ d }) => { store.openTask(d.id); store.chanFocus(d.id, d.step); if (ui.view !== 'tasks') store.setView('tasks'); },
    'task-filter': ({ d }) => store.setTaskFilter(d.f),
    // 采纳 / 不采纳：结果回来前同一件再点不算
    'review-task': guard(({ d }) => after(store.reviewTask(d.id, d.accept === 'yes'))),
    'copy-read': ({ d }) => {
      const cmd = readCommand(d.id, st.SETUP?.pigeonScript);
      if (cmd) copyResult(cmd, 'tasks.review.readCopied');
    },
    'copy-reply': ({ d }) => {
      const task = tById(st, d.id);
      const text = fullOf(d.id)?.answer || task?.reply || (task && isReply(task) ? fullOf(d.id)?.body || task.preview || task.title : '');
      if (text) copyResult(task?.via === 'ssh' ? text : `${d.id}\n${text}`, 'tasks.review.copied');
    },
    'confirm-retry': ({ d }) => store.confirmRetry?.(d.id),
    'recover-task': guard(({ d }) => after(store.recoverTask(d.id), state => {
      if (state) toast(t(state === 'lost' ? 'tasks.ssh.noReply' : `task.${state}`));
    }), ({ d }) => `recover-task:${d.id}`),
    // 重发给还停用着的：先问一句。没停用的不带照派标记，照常走
    'retry-task': async ({ d }) => {
      const task = tById(st, d.id), to = task && by(st, task.to);
      if (!canRetry(task)) return;
      const snoozeOk = !!to && anySnoozed(st, [to.agent]);
      if (snoozeOk && !await askSnoozed(st, [to.agent])) return;
      after(store.retryTask(d.id, { snoozeOk }), r => { if (!r) return; if (r.result === 'asking') store.hud('confirm'); toast(RETRIED[r.result] || RETRIED.flying); });
    },
    // 停下：第一下只是“确认停止”，几秒内再点一下才真停
    'stop-task': guard(({ d }) => {
      clearTimeout(armTimer);
      if (armed !== d.id) {
        armed = d.id; store.emit('T');
        armTimer = setTimeout(() => { if (armed === d.id) { armed = ''; store.emit('T'); } }, 4000);
        return;
      }
      armed = ''; store.emit('T');
      return after(store.stopTask(d.id), r => {
        if (r) toast((r.unsure || tById(st, d.id)?.via === 'ssh') && r.detail ? r.detail : r.detail ? t('tasks.stop.doneWith', { detail: r.detail }) : t('tasks.stop.done'));
      });
    }),
    // 在分派规则里看：把这件的标题填进试算框
    'see-rule': ({ d }) => { store.setTry(tById(st, d.id).title); store.setView('route'); },
    // 照这件加一条规则：交给的就是这件交给的那家，接着去写“当任务是”和关键词
    'rule-from': ({ d }) => {
      const r = store.addRule(keyOf(by(st, tById(st, d.id).to)));
      ui.route.edit = r.id;
      store.setTry(''); store.setView('route'); store.flush();
      document.querySelector(`[data-focus="rule-when:${r.id}"]`)?.focus();
      toast(t('tasks.ruleAdded'));
    },
    slim: () => toast(t('tasks.ctx.slimDone')),
  });
}
