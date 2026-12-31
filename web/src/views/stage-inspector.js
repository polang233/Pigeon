// 指挥台右栏。任务先按频道时间线的规则认清转派和回信，再按选中的设备、agent 或对话筛选。
import { html, bool, raw } from '../html.js';
import { $, mpart, patch } from '../dom.js';
import { t, fmtDay, fmtTime, fmtNum } from '../i18n.js';
import { icon } from '../icons.js';
import { AG, agentName, ST, ACT, tsOf, TH, SHORT, REASON } from '../core/labels.js';
import { by, kids, isLead, canLead, canTake, worst, jumpLabel, devName, shortDev } from '../core/names.js';
import { leadSessions, outboundPolicy } from '../core/pages.js';
import { cwdOf, singleTurn, doingOf } from '../core/channels.js';
import { stageFlow, matchesScope, pending, needsApproval } from '../core/stage-flow.js';
import { mdPreview } from '../core/md.js';
import { taskDuration } from './parts.js';
import { graphHTML, trackPitch, runParty } from './timeline.js';
import { g, devIc, stTag } from './parts.js';
import { snoozeTag, snoozeBtn } from './snooze.js';

const name = s => AG[s.agent]?.name || s.agent;
const line = value => mdPreview(value || '');
const takes = (st, a, d) => canTake(st.CONN[d]?.find(c => c.a === a));

// 先看这一棒实际记录的目录。只知道另一端的目录时标明归属，子对话沿用父对话的目录。
function taskPath(st, row) {
  const { from, to, task } = row;
  const ends = [[to, task.toCwd], [from, task.fromCwd]];
  if (row.kind === 'reply') ends.reverse();
  for (const [i, [s, recorded]] of ends.entries()) {
    if (s.id === 'you') continue;
    const path = recorded || cwdOf(st, s);
    if (path) return pathHTML(path, i ? name(s) : '');
  }
  return pending(row) ? pathHTML('') : '';
}

function pathHTML(path, owner = '') {
  const label = owner && t('stage.inspector.path', { name: owner });
  if (!path) return html`<span class="si-path">${icon('folder')}${t('stage.inspector.noPath')}</span>`;
  const content = html`<bdi dir="ltr">${path}</bdi>`;
  if (!owner && path.length <= 26) return html`<span class="si-path">${icon('folder')}${content}</span>`;
  return html`<details class="si-path"><summary>${icon('folder')}${label ? html`<span>${label}</span>` : ''}
    <span class="si-tail">${content}</span>${icon('down')}</summary><code dir="ltr">${path}</code></details>`;
}

function party(st, s, row) {
  const device = s.agent !== 'you' && s.dev !== st.home;
  const role = runParty(row,s);
  const tip = [name(s), device && devName(st, s.dev), !s.stub && s.title].filter(Boolean).join(' · ');
  return html`<span class="si-party" style="--si-agent:${AG[s.agent]?.c || 'var(--mut)'}" data-tip="${tip}">${role ? g(s.agent, 'sm') : ''}${role || SHORT[s.agent] || name(s)}${device ? html`<span> @ ${shortDev(st, s.dev)}</span>` : ''}</span>`;
}

function statusText(row) {
  const { task, status, forwarded } = row;
  if (row.awaiting && status === 'run') return t('flow.gathering');
  if (status === 'held') return t('parts.held');
  if (status === 'relay' || status === 'ok' && forwarded) return t('chan.timeline.handedOff');
  if (status === 'ok' && task.review?.accepted) return t('tasks.review.accepted');
  if (task.state === 'refused' && REASON[task.reason]) return REASON[task.reason];
  return tsOf(task)?.[0] || t('task.failed');
}

// 与频道共用轨道和回程。右侧只显示所选任务的因果关系，工作目录随所选步骤变化。
function stepNote(st, row) {
  const task = row.task;
  const last = st.TRAIL?.[row.id]?.steps?.at(-1) || task.steps?.at(-1);
  return line(row.status === 'run' && task.state !== 'queued'
    ? last?.text || task.doing || row.activity
    : task.error || (task.stale && t('tasks.stale')));
}

function eventHTML(st, event, selected, today, pitch) {
  const { row, reply, back } = event, { id, task } = row;
  const from = back ? row.to : row.from, to = back ? row.from : row.to;
  const action = reply ? t('chan.timeline.toParent') : task.retry_of ? t('common.resend') : row.relay ? t('chan.timeline.delegate') : '→';
  const stamp = back ? task.ended : task.created;
  const when = stamp ? (new Date(stamp).toDateString() === today ? fmtTime(stamp) : fmtDay(stamp)) : back ? task.dur : task.time;
  const caption = reply ? line(task.reply) || (back ? t('flow.received') : line(task.title)) : line(task.title);
  const status = pending(row) || ['fail','stop','lost'].includes(row.status) || (reply && task.review?.accepted)
    ? statusText(row) : row.forwarded ? t('chan.timeline.handedOff') : '';
  return html`<li class="si-step st-${row.status} ${reply ? 'is-return' : ''}" id="si-${back ? 'back' : 'task'}-${id}">
    <button type="button" data-si-step="${id}" data-reply="${bool(reply)}" aria-pressed="${bool(selected)}">
      ${graphHTML(event, pitch)}
      <span class="si-line">${party(st,from,row)}<span class="si-via">${action}</span>${party(st,to,row)}
        ${when ? html`<time class="num">${when}</time>` : ''}</span>
      <span class="si-label"><span class="si-caption">${caption || t('live.note.unsaved')}</span>
        ${status ? html`<small>${status}</small>` : ''}</span>
    </button>
  </li>`;
}

function picker(flow) {
  const { related, chain } = flow;
  const i = related.indexOf(chain);
  const opts = active => {
    const items = related.filter(c => !!c.active.length === active);
    if (!items.length) return '';
    return html`<optgroup label="${t(active ? 'flow.active' : 'flow.past')}">${items.map(c => html`<option
      value="${c.id}" ${c === chain ? raw('selected') : ''}>${line(c.rows[0].task.title) || c.id}</option>`)}</optgroup>`;
  };
  return html`<div class="si-chooser"><label>
    <b>${line(chain.rows[0].task.title) || chain.id}</b>
    ${related.length < 2 ? '' : html`${icon('down')}<select aria-label="${t('flow.chooser')}" data-si-picker>${opts(true)}${opts(false)}</select>`}
    </label>
    ${related.length < 2 ? '' : html`<span class="si-counter num">
      <button type="button" data-si-prev aria-label="${t('flow.previous')}" ${i === 0 ? raw('disabled') : ''}>${icon('up')}</button>
      ${fmtNum(i + 1)}/${fmtNum(related.length)}
      <button type="button" data-si-next aria-label="${t('flow.next')}" ${i === related.length-1 ? raw('disabled') : ''}>${icon('down')}</button></span>`}
  </div>`;
}

function pathHTMLForFlow(st, flow) {
  const { scope, chain, graph, event, step } = flow;
  if (!chain) return html`<p class="si-desc">${scope.t === 'you' ? t('stage.you.noHistory',{compose:t('common.assign')}) : t('stage.insp.noHistory')}</p>`;
  const today = new Date().toDateString();
  const waiting = chain.active.filter(r => r.parent && r.status === 'run');
  const next = waiting.length > 1 ? t('flow.awaitMany',{n:fmtNum(waiting.length)}) : waiting.length
    ? t('flow.await',{name:name(waiting[0].to)}) : '';
  const { task } = step;
  const actor = event.reply && !event.back ? step.from : step.to;
  const note = event.reply ? mdPreview(task.reply || task.title, 420) : stepNote(st, step);
  const pitch = trackPitch(graph.width);
  const scale = Math.min(.87, 77 / (25 + graph.width * pitch));
  const width = Math.ceil((25 + graph.width * pitch) * scale) + 4;
  return html`<section id="si-current" class="si-current">
    ${picker(flow)}
    <ol class="si-graph" aria-label="${t('flow.paths')}" style="--tl-scale:${scale};--rail-w:${width}px">
      ${graph.events.map(e => eventHTML(st,e,e === event,today,pitch))}
    </ol>
    ${graph.live.length ? html`<div class="si-now" style="--tl-scale:${scale};--rail-w:${width}px">
      <svg class="tl-svg" aria-hidden="true">${graph.live.map(({column,row}) => {
        const x = 12 + Math.round(column * pitch), c = AG[row.to.agent]?.c || 'var(--mut)';
        return html`<line class="tl-rail" x1="${x}" y1="0" x2="${x}" y2="50%" stroke="${c}"/>
          <circle class="tl-head" cx="${x}" cy="50%" r="4.5" fill="${c}"/>`;
      })}</svg>
      <span>${t('chan.now')}</span>${next ? html`<span class="si-wait ell">${next}</span>` : ''}</div>` : ''}
    <div class="si-focus" id="si-detail-${step.id}-${event.reply ? 1 : 0}">
      <div class="si-focus-head">${g(actor.agent, 'sm')}
        <b>${name(actor)}</b>
        <span>${statusText(step)}</span>
        ${task.dur ? html`<time class="num">${taskDuration(st, task)}</time>` : ''}
      </div>
      ${note ? html`<p class="si-note">${note}</p>` : ''}
      ${taskPath(st, step)}
      <button type="button" class="linkbtn si-channel" data-action="open-task" data-id="${step.id}" data-step="${needsApproval(step) ? 'confirm' : event.back ? 'back' : 'task'}">${t(needsApproval(step) ? 'flow.confirm' : 'flow.inChannel')}${icon('out')}</button>
    </div>
  </section>`;
}

function fold(id, title, content) {
  return html`<details id="si-${id}" class="si-fold"><summary>${icon('down')}${title}</summary>${content}</details>`;
}

function sessionRow(st, s, device) {
  const note = s.state === 'error' ? s.error : doingOf(s);
  const sub = note && note !== ST[s.state][0] && note !== s.title ? note : cwdOf(st, s);
  // 失败的临时 run 只有任务详情，不能把占位编号当成可以继续的对话。
  const target = s.failedTask ? html`data-action="open-task" data-id="${s.failedTask}" data-step="task"` : html`data-si-session="${s.id}"`;
  return html`<button class="si-session" type="button" id="si-session-${s.id}" ${target}>
    ${g(s.agent, 'sm')}<span><b>${s.title}</b>${device ? html`<small>${devName(st, s.dev)}</small>` : ''}${sub ? html`<small>${sub}</small>` : ''}</span>${stTag(s.state)}
  </button>`;
}

function sessionList(st, id, title, sessions, device = false) {
  if (!sessions.length) return '';
  const rows = ss => ss.map(s => sessionRow(st, s, device));
  const rest = sessions.slice(3);
  return html`<section id="si-${id}"><h3>${title}</h3>${rows(sessions.slice(0, 3))}
    ${rest.length ? fold(id + '-more', t('stage.inspector.moreSessions', { n: rest.length }), rows(rest)) : ''}
  </section>`;
}

function leadButton(st, a, d) {
  const on = isLead(st, a, d);
  if (!on && !canLead(st, a, d)) return '';
  return html`<button class="ghost sm" type="button" data-action="lead" data-a="${a}" data-dev="${d}">${t(on ? 'stage.insp.unsetLeader' : 'stage.insp.setLeader')}</button>`;
}

function deviceHTML(st, d, pages) {
  if (!d) return t('stage.insp.allDevices');
  const label = devName(st, d);
  if (!st.DEV[d]) return label;
  const content = html`${devIc(st, d)}${label}${st.DEV[d].online === false ? html` · ${t('common.offline')}` : ''}`;
  if (pages.length < 2 || !pages.some(p => p.key === d)) return html`<span class="si-device">${content}</span>`;
  return html`<button type="button" class="si-device" data-action="go-dev" data-dev="${d}" data-tip="${t('stage.inspector.device', { name: label })}">${content}</button>`;
}

function sessionInfo(st, s) {
  const once = st.SETUP?.capabilities?.agentWindow === false || singleTurn(st, s), parent = s.parent && by(st, s.parent);
  const act = s.state === 'run' && ACT[s.activity];
  const model = s.model && TH[s.think] ? t('common.modelThinking', { model: s.model, effort: TH[s.think][0] }) : s.model;
  const note = doingOf(s);
  const description = s.state !== 'error' && note !== act && note !== ST[s.state][0] ? note : '';
  return html`
    <div class="si-meta">${stTag(s.state)}${[act, model].filter(Boolean).join(' · ')}</div>
    ${pathHTML(cwdOf(st, s))}
    ${s.state === 'error' ? html`<div class="errbox" role="alert"><span>${s.error || t('stage.error.session')}</span>
      ${st.mode !== 'live' ? html`<button type="button" class="ghost sm" data-action="retry-session" data-id="${s.id}">${t('common.retry')}</button>` : ''}</div>`
      : ''}
    ${description || s.via || parent ? html`<p class="si-desc">${description || ST[s.state][0]}${s.via ? t('stage.insp.sessionVia', { name: AG[s.via]?.name || s.via }) : ''}${parent ? t('stage.insp.sessionParent', { title: parent.title }) : ''}</p>` : ''}
    <div class="acts">
      ${!once && takes(st, s.agent, s.dev) ? html`<button class="ghost sm" type="button" data-action="msg" data-s="${s.id}">${icon('send')}${t('stage.insp.message')}</button>` : ''}
      ${!once ? html`<button class="ghost sm" type="button" data-action="jump" data-s="${s.id}">${icon('jump')}${jumpLabel(st, s)}</button>` : ''}
      ${s.parent ? '' : leadButton(st, s.agent, s.dev)}
    </div>`;
}

function youHTML() {
  const help = t('stage.you.replyTip', { replies: t('hud.state.reply') });
  return html`<div class="si-who">${g('you', 'lg')}<div><h2 tabindex="-1">${AG.you.name}</h2>
    <small>${t('stage.you.role')} <span tabindex="0" data-tip="${help}" aria-label="${help}">${icon('help')}</span></small></div></div>
    <div class="acts"><button class="btn sm" type="button" data-action="compose">${icon('send')}${t('common.assign')}</button>
    <button class="ghost sm" type="button" data-action="nav" data-v="conn">${icon('via')}${t('common.changeLeader')}</button></div>`;
}

function profile(st, pages, { a, d, session }, sessions, current) {
  const lead = d && isLead(st, a, d) && !session?.parent;
  const state = session ? session.state : worst([
    ...sessions,
    ...current.map(r => ({ state: r.status === 'ask' ? 'wait' : r.status === 'run' && r.task.state !== 'queued' ? 'run' : 'idle' })),
  ]);
  const agent = agentName(a);
  const target = d || st.home;
  const policy = !lead && !session && outboundPolicy(st,a,target);
  return html`<div class="si-who">${g(a, 'lg', state)}
    <div><h2 tabindex="-1">${session ? session.title : agent}</h2>
      <div class="si-meta">
        ${session ? html`<button type="button" class="si-agent" data-action="select" data-t="agent" data-a="${a}" data-dev="${d}" data-tip="${t('stage.inspector.overview', { name: agent })}">${icon('returnTo')}${agent}</button>` : ''}
        ${deviceHTML(st, d, pages)}${lead ? t('stage.leader') : ''}${session ? '' : stTag(state)}${snoozeTag(st, a)}
        ${policy ? html`<span data-tip="${t('agents.prefs.sendTip')}">${t(`flow.outbound.${policy}`)}</span>` : ''}
      </div>
    </div>
    ${session ? '' : html`<details class="si-options"><summary aria-label="${t('flow.more')}">${icon('more')}</summary>
      <div class="si-menu">
      ${takes(st, a, target) ? html`<button class="ghost sm" type="button" data-action="new" data-a="${a}" data-dev="${target}">${icon('plus')}${t('stage.insp.newSession')}</button>` : ''}
      ${snoozeBtn(st, a)}
      <button class="ghost sm" type="button" data-action="nav" data-v="conn">${icon('conn')}${t('stage.insp.connection')}</button>
      ${d ? leadButton(st, a, d) : ''}
      </div></details>`}</div>${session ? sessionInfo(st, session) : ''}`;
}

function bodyHTML(st, flow, pages, choice) {
  const { scope, related, current } = flow;
  if (scope.t === 'overview') {
    return html`<header class="si-overview">
      <h2 tabindex="-1">${t('flow.overview')}</h2>
      <small>${t('flow.involved',{n:fmtNum(related.length)})}</small>
    </header>
    ${related.length ? pathHTMLForFlow(st, flow) : html`<p class="si-desc">${t('flow.empty')}</p>`}`;
  }
  if (scope.t === 'missing') return html`<h2 tabindex="-1">${t('stage.inspector.missing')}</h2>`;
  const { a, d, session } = scope, you = scope.t === 'you';
  const scoped = st.S.filter(s => matchesScope(scope, s));
  const sessions = scoped.filter(s => !s.stub);
  const busy = new Set(current.flatMap(r => [r.from.id, r.to.id]));
  const rank = s => ['wait','error'].includes(s.state) ? 0 : busy.has(s.id) || s.state === 'run' ? 1 : 2;
  sessions.sort((x,y) => rank(x) - rank(y) || (y.updated || 0) - (x.updated || 0));
  const children = session ? kids(st,session).filter(s => !s.stub) : [];
  const others = session && !session.parent && isLead(st, a, d)
    ? leadSessions(st).filter(s => s !== session && s.agent === a && s.dev === d && !s.stub) : [];
  const showSessions = !session && !you && sessions.length && (choice.tab === 'sessions' || !related.length);
  // 默认打开的是任务路径。对话本身报错时，直接给出入口，不把该错误归给所选任务。
  const failed = !session && !you && ((!showSessions && sessions.find(s => s.state === 'error')) ||
    scoped.find(s => s.failedTask && (showSessions || s.failedTask !== flow.step?.id)));
  return html`
    ${you ? youHTML() : profile(st, pages, scope, scoped, current)}
    ${failed ? sessionRow(st, failed, !d) : ''}
    ${!session && !you && sessions.length && related.length ? html`<div class="si-tabs">
      <button type="button" data-si-tab="path" aria-pressed="${bool(!showSessions)}">${t('flow.paths')}<small>${fmtNum(related.length)}</small></button>
      <button type="button" data-si-tab="sessions" aria-pressed="${bool(showSessions)}">${t('stage.insp.sessions')}<small>${fmtNum(sessions.length)}</small></button></div>` : ''}
    ${showSessions ? sessionList(st, 'sessions', t('stage.insp.sessions'), sessions, !d) : pathHTMLForFlow(st, flow)}
    ${sessionList(st, 'children', t('stage.insp.children', { n: children.length }), children)}
    ${sessionList(st, 'leaders', t('stage.insp.otherLeaderSessions', { n: others.length }), others, true)}
  `;
}

export function stageInspectorHTML(st, sel, pages = [], flow = stageFlow(st, sel, st.ui?.stage?.flow)) {
  const choice = st.ui?.stage?.flow || {};
  return html`<div class="si-body" data-part="stage-inspector">
    ${bodyHTML(st, flow, pages, choice)}
  </div>`;
}

export function drawStageInspector({ st, ui = st.ui, root, store, pages = [], flow }) {
  const panel = $('#insp', root);
  if (!panel) return;
  const sel = ui.stage.sel, choice = ui.stage.flow || {};
  flow ||= stageFlow(st, sel, choice);
  const key = JSON.stringify(sel);
  const focused = document.activeElement;
  const markup = stageInspectorHTML(st, sel, pages, flow);
  if (panel.dataset.selection !== key) {
    const inside = panel.contains(focused);
    panel.dataset.selection = key;
    patch(panel, markup);
    panel.scrollTop = 0;
    if (inside || focused?.matches('.node[data-action="select"]:focus-visible')) $('h2', panel)?.focus({ preventScroll: true });
  } else mpart(panel, 'stage-inspector', markup);
  // 浏览器会记住用户改过的 select.value，只改 selected 属性可能还停留在上一条路径。
  const picker = $('[data-si-picker]', panel);
  if (picker && flow.chain && picker.value !== flow.chain.id) picker.value = flow.chain.id;
  const change = next => store.set('ui.stage.flow', next);
  panel.onchange = e => {
    if (e.target.matches('[data-si-picker]')) change({ chain: e.target.value });
  };
  panel.onkeydown = e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    const menu = $('.si-options[open]',panel);
    if (menu) { menu.open = false; $('summary',menu).focus(); return; }
    const toggle = $('[data-action="toggle-insp"]', root);
    const back = $('.page.on .node[aria-pressed="true"]', root) || toggle;
    if (toggle?.getAttribute('aria-expanded') === 'true') toggle.click();
    back?.focus({preventScroll:true});
  };
  panel.onclick = e => {
    const hit = s => e.target.closest(s);
    const row = hit('[data-si-session]');
    if (row) { store.select({ t: 'session', id: row.dataset.siSession, detail: true }); return; }
    const tab = hit('[data-si-tab]');
    if (tab) change({ ...choice, tab: tab.dataset.siTab });
    const step = hit('[data-si-step]');
    if (step) change({ id: step.dataset.siStep, reply: step.dataset.reply === 'true' });
    const move = hit('[data-si-next]') ? 1 : hit('[data-si-prev]') ? -1 : 0;
    if (move) {
      const to = flow.related[flow.related.indexOf(flow.chain) + move];
      if (to) change({ chain: to.id });
    }
  };
}
