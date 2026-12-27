// 频道时间线。每段图和它对应的记录放在同一行，换行、打开详情都不需要重测坐标。
import { html, bool } from '../html.js';
import { brand, icon } from '../icons.js';
import { $, morph } from '../dom.js';
import { t, fmtDay, fmtTime, fmtNum } from '../i18n.js';
import { AG, SHORT, tsOf, REASON } from '../core/labels.js';
import { devName, shortDev, taskError } from '../core/names.js';
import { outputsView } from '../core/outputs.js';
import { mdPreview } from '../core/md.js';
import { durZh } from '../core/time.js';
import { timelineOf, timelineGraph } from '../core/timeline.js';
import { devIc } from './parts.js';
import { failureLine } from '../core/failure.js';
import { reviewLabel } from './tasks.js';

const color = agent => AG[agent]?.c || 'var(--mut)';
const name = agent => AG[agent]?.name || agent;
const short = agent => SHORT[agent] || name(agent);
const statusText = row => row.status === 'relay' ? t('chan.timeline.handedOff')
  : row.status === 'held' ? t('parts.held')
  : row.status === 'run' && row.task.state !== 'queued' ? t('chan.phase.run')
  : tsOf(row.task)?.[0] || t('task.failed');

export const timelineShell = c => html`<div class="tl-view" data-part="stream" role="region" aria-label="${t('chan.timeline.region', { name: c.name })}">
  <div class="tl-rows" data-part="tl-rows"></div>
</div>`;

function historyHTML(history, expanded) {
  const counts = new Map();
  for (const row of history) counts.set(statusText(row), (counts.get(statusText(row)) || 0) + 1);
  const stats = [...counts].map(([status, n]) => t('chan.timeline.historyCount', { status, n })).join(t('common.sep'));
  return html`<div class="tl-fold" id="tl-fold">
    <button type="button" data-action="chan-timeline-history" aria-expanded="${bool(expanded)}" data-tip="${stats}">
      ${icon('history')}${t(expanded ? 'chan.timeline.collapse' : 'chan.timeline.expand', { n: history.length })}${icon('down')}
      <small class="ell">${stats}</small>
    </button>
  </div>`;
}

function thumbHTML(task, outputUrl) {
  const { imgs } = outputsView(task.out);
  if (!imgs.length) return '';
  const url = outputUrl?.(task.id, imgs[0]);
  if (!url) return '';
  return html`<span class="othumb tl-thumb" aria-hidden="true"><img src="${url}" alt="" loading="lazy" decoding="async">
    ${imgs.length > 1 ? html`<span class="tl-thumb-count num">+${fmtNum(imgs.length - 1)}</span>` : ''}</span>`;
}

// 纵线随行高伸缩。只在交叉处留出细缝，分叉、汇合处都连到实线。
// 列数超过六时只收紧间距，圆点、悬停区域和正文保留尺寸。
export const trackPitch = width => Math.min(21, 126 / Math.max(1, width));
const x = (column, pitch) => 12 + Math.round(column * pitch);
function rail({ row, column }, pitch, start = '0', end = '100%', up = 0) {
  return html`<line class="tl-rail ${row.status === 'run' ? 'tl-flow' : ''}" data-chain="${row.chain}"
    x1="${x(column, pitch)}" x2="${x(column, pitch)}" y1="${start}" y2="${end}" stroke="${color(row.to.agent)}"
    ${up ? html`transform="translate(0 -${up})"` : ''}/>`;
}
const rails = (tracks, pitch) => html`<svg class="tl-svg" aria-hidden="true">${tracks.map(tr => rail(tr, pitch))}</svg>`;

export function graphHTML({ row, reply, back, source, from, to, before, after, detached }, pitch = 21) {
  const a = x(from, pitch), b = x(to, pitch), dir = Math.sign(b - a);
  const c = color(reply && !back ? row.from.agent : row.to.agent);
  const dest = color(back ? row.from.agent : row.to.agent);
  const path = Math.abs(to - from) > 1
    ? `M ${a} -16 Q ${a} -8 ${a + dir * 8} -8 H ${b - dir * 8} Q ${b} -8 ${b} 0`
    : `M ${a} -16 C ${a} -5 ${b} -11 ${b} 0`;
  const spans = before.map(tr => {
    if (after.includes(tr)) return rail(tr, pitch);
    // WebKit 会把 SVG 的 y2="calc(50% - 16px)" 解析为 0。改画到行中点再整体上移。
    return tr.row.id === source ? rail(tr, pitch, '16', '50%', 16) : rail(tr, pitch, '0', '50%');
  });
  const next = after.find(tr => tr.row === row);
  const status = row.status;
  return html`<svg class="tl-svg" aria-hidden="true">
    ${spans}${next ? rail(next, pitch, '50%') : ''}
    <svg y="50%" width="1" height="1" overflow="visible" class="tl-node" data-chain="${row.chain}">
      ${!detached ? html`${Math.abs(to - from) > 1 ? html`<path class="tl-halo" d="M ${a + dir * 9} -8 H ${b - dir * 9}"/>` : ''}
        <path class="tl-edge ${reply ? 'tl-merge' : ''}" d="${path}" stroke="${c}"/>
        ${!source ? html`<circle class="tl-start" cx="${a}" cy="-16" r="3.5" fill="${color(row.from.agent)}"/>` : ''}` : ''}
      <g transform="translate(${b} 0)" class="tl-mark st-${status}" style="--c:${dest}">
        ${status === 'stop' ? html`<rect x="-4.5" y="-4.5" width="9" height="9" rx="1.5"/>`
          : reply ? html`<circle class="tl-join" r="4.5" fill="${dest}"/>`
          : html`<circle class="tl-ring" r="4.8"/>
            ${status === 'fail' ? html`<path d="M-2 -2L2 2M-2 2L2 -2"/>`
            : status === 'held' ? html`<path d="M-1.6 -2V2M1.6 -2V2"/>`
            : status === 'ask' ? html`<path d="M0 -2.6V0M0 2.4v.1"/>`
            : status === 'run' ? html`<circle r="2.2" fill="${dest}"/>` : ''}`}
        <circle class="tl-hit" data-id="${row.id}" r="10"/>
      </g>
    </svg>
  </svg>`;
}

function nowHTML(live, rows, pitch) {
  const blocked = [
    ['ask', t('task.asking'), 'chan.timeline.approvals'],
    ['held', t('ear.paused'), 'chan.timeline.paused'],
    ['queued', t('task.queued'), 'chan.timeline.queued'],
  ];
  const phase = row => row.status === 'run' && row.task.state === 'queued' ? 'queued' : row.status;
  const running = rows.filter(r => phase(r) === 'run').length;
  const extra = rows.filter(r => r.status === 'run').length - live.length;
  return html`<div class="tl-now tl-inset" id="tl-now">
    <svg class="tl-svg" aria-hidden="true">${live.map(tr => html`${rail(tr, pitch, '0', '50%')}
      <circle data-chain="${tr.row.chain}" class="tl-head" cx="${x(tr.column, pitch)}" cy="50%" r="4.5" fill="${color(tr.row.to.agent)}"/>`)}
      ${extra ? html`<text class="tl-overflow" x="100%" dx="-4" y="50%" dy="4" text-anchor="end">+${fmtNum(extra)}</text>` : ''}
    </svg>
    <span>${running ? t('chan.timeline.running', { n: running }) : t('chan.now')}</span>
    ${blocked.map(([status, label, key]) => {
      const tasks = rows.filter(r => phase(r) === status);
      return !tasks.length ? '' : html`<button type="button" class="st-${status}" data-action="board-go" data-id="${tasks[0].id}"
        data-tip="${t('common.labelTip', { label, tip: mdPreview(tasks[0].task.title) })}">${t(key, { n: tasks.length })}${icon('up')}</button>`;
    })}
  </div>`;
}

// 同一客户端的两个会话要能分清。只给有独立运行记录的本机 Codex 标出原会话和执行角色。
export function runParty(row, session) {
  if (row.task.via !== 'run' || row.from.agent !== 'codex' || row.to.agent !== 'codex' ||
      row.from.dev !== row.to.dev || row.from.id === row.to.id) return '';
  return t(session === row.from ? 'chan.run.origin' : row.branches ? 'chan.run.lead' : 'chan.run.child');
}

function partyHTML(st, session, reply, row) {
  const { agent, dev } = session;
  const source = session === row.from ? row.task.fromDevice : '';
  const show = agent !== 'you' && dev !== st.home;
  const role = runParty(row, session);
  return html`<span class="tl-party${role ? ' tl-role' : ''}" style="--c:${color(agent)}" data-tip="${[name(agent), agent !== 'you' && devName(st, dev), session.title].filter(Boolean).join(t('common.sep'))}">
    ${reply && !role ? '' : html`<span class="tl-brand" aria-hidden="true">${brand(agent)}</span>`}<b class="ell">${role || short(agent)}</b>
    ${source || show ? html`<span class="tl-device">${show ? devIc(st, dev) : ''}<span class="ell">${source || shortDev(st, dev)}</span></span>` : ''}
  </span>`;
}

export function cardHTML(st, event, options) {
  const { row, reply, back } = event, { task, status, id, chain } = row;
  const open = options.detailId === id && !!options.detailBack === !!back;
  const from = back ? row.to : row.from, to = back ? row.from : row.to;
  const title = mdPreview(task.title), result = mdPreview(task.reply);
  const text = back ? result || t('task.home') : title;
  const trail = st.TRAIL?.[id]?.steps?.at(-1);
  const review = reply && reviewLabel(task.review);
  const returned = review && task.review.accepted === false;
  const sub = returned && task.review.reason || mdPreview(status === 'run' ? trail?.text || task.doing
    : (task.failure && failureLine(task)) || taskError(task) || REASON[task.reason] || (task.stale && t('tasks.stale')) || (reply && !back && task.reply));
  // 展开后详情里已有这句原因，行上就不再说一遍
  const told = open && !reply && !!task.failure;
  const showStatus = review || (status !== 'ok' && status !== 'relay');
  const person = s => {
    const role = runParty(row, s);
    if (role) return [name(s.agent), role].join(' · ');
    if (s === row.from && task.fromDevice) return t('names.agentAt', { name: name(s.agent), device: task.fromDevice });
    return s.dev === st.home || s.agent === 'you' ? name(s.agent)
      : t('names.agentAt', { name:name(s.agent), device:devName(st, s.dev) });
  };
  const state = review || statusText(row);
  const label = t('chan.timeline.task', { title: text, from: person(from), to: person(to), status: state });
  const stamp = back ? task.ended : task.created;
  const time = stamp ? fmtTime(stamp) : back ? '' : task.time;
  const timer = status === 'run' && (task.created || st.mode === 'demo');
  return html`<div class="tl-event" id="${back ? 'tl-back-' : 'tl-'}${id}">
    <div class="tl-row st-${status} ${reply ? 'tl-reply' : ''}" data-chain="${chain}" data-row="${id}">
      <button type="button" class="${back ? 'tl-back' : 'tl-card'} tl-entry tl-inset" data-action="msg-more" data-id="${id}" data-back="${bool(!!back)}"
        aria-expanded="${bool(open)}" aria-label="${label}">
        ${graphHTML(event, options.pitch)}
        <span class="tl-route">${partyHTML(st, from, reply, row)}
          <span class="tl-via">${reply ? t('chan.timeline.toParent') : task.retry_of ? t('common.resend') : row.parent ? t('chan.timeline.delegate') : '→'}</span>
          ${partyHTML(st, to, reply, row)}</span>
        <span class="tl-copy">
          <span class="tl-title" ${text.length > 24 || back ? html`data-tip="${back ? title : text}"` : ''}>${text}</span>
          ${sub && sub !== text && !told ? html`<span class="tl-sub ell" data-tip="${sub}">${sub}</span>` : ''}
        </span>
        ${!back ? thumbHTML(task, options.outputUrl) : ''}
        <span class="tl-meta num">
          ${showStatus ? html`<span class="tl-status ${returned ? 'review-returned' : ''}">${state}</span>` : ''}
          ${timer ? html`<span class="tl-time" data-tl-timer="${id}">${task.dur || '0:00'}</span>`
            : html`<time class="tl-time" data-tip="${task.dur ? t('common.labelTip', { label: t('tasks.col.duration'), tip: task.dur }) : time}">${time || (task.dur ? html`${icon('history')}${task.dur}` : '')}</time>`}
        </span>
        <span class="tl-caret">${icon('down')}</span>
      </button>
    </div>
    ${open ? html`<div class="tl-detail tl-inset" id="tl-detail-${id}">${rails(event.after, options.pitch)}${options.detail(row, !!back)}</div>` : ''}
  </div>`;
}

function* records(st, model, graph, options, now) {
  if (model.history.length) yield ['tl-fold', () => historyHTML(model.history, options.expanded)];
  const today = new Date(now).toDateString();
  let day;
  for (const [i, event] of graph.events.entries()) {
    const { row, note, before, seq, back } = event;
    // 首尾保留一屏，Home、End、频道切换和从其他页面跳来的焦点都有落脚处。
    const lazy = graph.events.length > 100 && i >= 24 && i < graph.events.length - 24;
    if (note) {
      const key = 'tl-note-' + note.id;
      yield [key, () => html`<div class="tl-note tl-inset" id="${key}">${rails(before, options.pitch)}${options.note(note)}</div>`, lazy];
      continue;
    }
    const date = row.task.created ? new Date(seq).toDateString() : today;
    const id = (back ? 'tl-back-' : 'tl-') + row.id;
    if (day !== date) {
      const key = 'tl-day-' + id;
      yield [key, () => html`<div class="tl-day tl-inset" id="${key}">${rails(before, options.pitch)}${date === today ? t('common.today') : fmtDay(seq)}</div>`];
      day = date;
    }
    const pinned = options.detailId === row.id || options.focusId === row.id;
    yield [id, () => cardHTML(st, event, options), lazy && !pinned];
  }
  if (graph.events.length) yield ['tl-now', () => nowHTML(graph.live, model.rows, options.pitch)];
  else yield ['tl-empty', () => html`<div class="empty pad" id="tl-empty"><p>${t('chan.empty')}</p></div>`];
}

// 长历史仅在视口附近创建图标、文案和连线。保留行高，跨越日期或展开详情时也能按编号定位。
function rowList(view, list, refresh) {
  const tpl = document.createElement('template');
  let items = new Map();
  function paint(item) {
    const markup = String(item.draw());
    if (markup === item.markup) return;
    tpl.innerHTML = markup;
    morph(item.el, tpl.content.firstElementChild);
    item.markup = markup;
  }
  function space(item, height) {
    item.el.replaceChildren();
    item.el.className = 'tl-space';
    if (height) item.el.style.height = height + 'px';
    item.markup = null;
  }
  const observer = new IntersectionObserver(entries => {
    if (!view.isConnected) return;
    const changes = [];
    for (const e of entries) {
      const item = items.get(e.target.id);
      if (!item?.lazy || item.el !== e.target) continue;
      item.near = e.isIntersecting;
      if (item.near === !!item.markup || item.el.contains(document.activeElement)) continue;
      changes.push([item, e.boundingClientRect.height]);
    }
    if (!changes.length) return;
    // 向上滚动时，新出现的多行标题可能高于预估。补回窗口上方的高度差。
    const box = view.getBoundingClientRect();
    const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const anchor = middle?.closest('.tl-rows > *');
    const y = anchor?.getBoundingClientRect().top;
    for (const [item, height] of changes) {
      if (item.near) paint(item);
      else space(item, height);
    }
    if (anchor?.parentElement === list) {
      const change = anchor.getBoundingClientRect().top - y;
      if (change) view.scrollTop += change;
    }
    refresh();
  }, { root: view, rootMargin: '800px 0px' });
  return {
    update(records) {
      const next = new Map(), updates = [...records];
      const keep = new Set(updates.map(([id]) => id));
      // 先移除退出历史窗口的行，避免为补齐空位移动正在操作的按钮、丢失焦点。
      for (const [key, { el }] of items) if (!keep.has(key)) {
        observer.unobserve(el);
        el.remove();
      }
      let at = list.firstElementChild;
      for (const [id, draw, lazy] of updates) {
        const item = items.get(id) || { el: document.createElement('div') };
        const { el } = item;
        if (el.id !== id) el.id = id;
        item.draw = draw;
        if (item.lazy !== lazy) {
          if (lazy) observer.observe(el);
          else observer.unobserve(el);
          item.lazy = lazy;
        }
        if (!lazy || item.near || el.contains(document.activeElement)) paint(item);
        else if (item.markup !== null) space(item);
        if (el !== at) list.insertBefore(el, at);
        at = el.nextElementSibling;
        next.set(id, item);
      }
      items = next;
      refresh();
    },
    stop: () => observer.disconnect(),
  };
}

export function mountTimeline(view) {
  const list = $('.tl-rows', view);
  let links = new Map(), active = '', timers = new Map();
  const events = new AbortController();
  function highlight(chain = '') {
    if (chain === active) return;
    for (const el of links.get(active) || []) el.classList.remove('hot');
    for (const el of links.get(chain) || []) el.classList.add('hot');
    list.classList.toggle('tracing', !!chain);
    active = chain;
  }
  const chainOf = el => el?.closest?.('.tl-row')?.dataset.chain;
  const pointed = e => highlight(chainOf(e.type === 'pointerout' ? e.relatedTarget : e.target)
    || chainOf(document.activeElement?.matches(':focus-visible') && document.activeElement));
  const focused = e => highlight(chainOf(e.type === 'focusout' ? e.relatedTarget : e.target));
  const listen = (type, fn) => view.addEventListener(type, fn, { signal: events.signal });
  for (const type of ['pointerover', 'pointerout']) listen(type, pointed);
  for (const type of ['focusin', 'focusout']) listen(type, focused);
  listen('keydown', e => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.isComposing) return;
    const entry = e.target.closest('.tl-entry');
    if (e.key === 'Escape' && e.target.closest('.tl-event')) {
      if (e.target.closest('.tl-event')?.querySelector('.td-menu')) return;
      const card = $('.tl-entry[aria-expanded="true"]', e.target.closest('.tl-event'));
      if (!card) return;
      card.click();
      card.focus();
    } else if (entry && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const keys = [...list.querySelectorAll('.tl-entry')];
      const i = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : keys.indexOf(entry) + (e.key === 'ArrowUp' ? -1 : 1);
      keys[i]?.focus();
    } else return;
    e.preventDefault(); e.stopPropagation();
  });

  let clocks = [];
  function tick(now = Date.now()) {
    if (document.hidden) return;
    for (const el of clocks) {
      const start = timers.get(el.dataset.tlTimer);
      if (start == null) continue;
      const dur = durZh(now - start);
      if (el.textContent !== dur) el.textContent = dur;
    }
  }
  const rows = rowList(view, list, () => {
    links = new Map();
    for (const el of list.querySelectorAll('[data-chain]')) {
      const key = el.dataset.chain;
      if (!links.has(key)) links.set(key, []);
      links.get(key).push(el);
    }
    highlight('');
    highlight(chainOf($('.tl-entry:focus-visible, .tl-entry:hover', view)));
    clocks = list.querySelectorAll('[data-tl-timer]');
    tick();
  });
  const clock = setInterval(tick, 1000);
  const syncHeight = () => { if (view.clientHeight) view.style.setProperty('--tl-h', view.clientHeight + 'px'); };
  const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncHeight) : null;
  sizeObserver?.observe(view);
  syncHeight();
  return {
    update(st, channel, options) {
      syncHeight();
      const now = Date.now(), model = timelineOf(st, channel, { now });
      const expanded = options.expanded || model.history.some(r => r.id === options.focusId);
      const graph = timelineGraph(model, { expanded, notes: options.notes });
      const pitch = trackPitch(graph.width);
      view.style.setProperty('--rail-w', (x(graph.width, pitch) + 18) + 'px');
      const live = new Map();
      for (const { task, status } of model.rows) {
        if (status !== 'run') continue;
        const ms = String(task.dur || '').split(':').reduce((s, n) => s * 60 + Number(n), 0) * 1000;
        live.set(task.id, task.created || timers.get(task.id) || now - (ms || 0));
      }
      timers = live;
      rows.update(records(st, model, graph, { ...options, expanded, pitch }, now));
      return expanded;
    },
    stop() { clearInterval(clock); sizeObserver?.disconnect(); events.abort(); rows.stop(); },
  };
}
