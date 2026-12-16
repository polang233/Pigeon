// 频道时间线：DOM 负责卡片和键盘操作，SVG 按实际行高对齐泳道与任务节点。
import { html, bool } from '../html.js';
import { brand } from '../icons.js';
import { $, mpart } from '../dom.js';
import { t, fmtDay, fmtTime, fmtNum } from '../i18n.js';
import { AG, SHORT, TS } from '../core/labels.js';
import { devName, shortDev } from '../core/names.js';
import { outputsView } from '../core/outputs.js';
import { durZh } from '../core/time.js';
import { timelineOf } from '../core/timeline.js';
import { devIc } from './parts.js';

// 每多回一层，给汇合点留出一段向下的弯线。
const RETURN_STEP = 15;
const color = agent => AG[agent]?.c || 'var(--mut)';
const name = agent => AG[agent]?.name || agent;
const short = agent => SHORT[agent] || name(agent);
const oneLine = text => String(text || '').replace(/\s+/g, ' ').trim();
const statusText = row => row.status === 'relay' ? t('chan.timeline.handedOff')
  : row.status === 'held' ? t('parts.heldLong')
  : row.status === 'run' ? t('chan.phase.run')
  : TS[row.task.state]?.[0] || t('task.failed');

export const timelineShell = c => html`<div class="tl-view" data-part="stream" role="region" aria-label="${t('chan.timeline.region', { name: c.name })}">
  <div class="tl-canvas">
    <div data-part="tl-head"></div>
    <div class="tl-body">
      <svg class="tl-svg" aria-hidden="true"></svg>
      <div data-part="tl-rows"></div>
    </div>
  </div>
</div>`;

function headHTML(lanes) {
  return html`<header class="tl-head" data-part="tl-head">
    <div class="tl-lanes">${lanes.map(lane => html`<span class="tl-lane ${lane.active ? 'active' : ''}" style="--c:${color(lane.agent)}" data-tip="${name(lane.agent)}">
      <span class="tl-brand">${brand(lane.agent)}</span><span class="ell">${short(lane.agent)}</span><i></i></span>`)}</div>
    <div class="tl-legend" aria-hidden="true">${['dispatch', 'run', 'reply'].map(k => html`<span class="key-${k}"><i></i>${t(`chan.timeline.legend.${k}`)}</span>`)}</div>
  </header>`;
}

function historyHTML(history, expanded) {
  const agents = new Set(history.flatMap(r => [r.from.agent, r.to.agent]));
  const counts = new Map();
  for (const row of history) counts.set(statusText(row), (counts.get(statusText(row)) || 0) + 1);
  const stats = [...counts].map(([status, n]) => t('chan.timeline.historyCount', { status, n })).join(t('common.sep'));
  return html`<div class="tl-fold tl-inset" id="tl-fold">
    <button type="button" data-action="chan-timeline-history" aria-expanded="${bool(expanded)}" data-tip="${stats}">
      <span class="tl-chevron" aria-hidden="true">▸</span>
      <span>${t(expanded ? 'chan.timeline.collapse' : 'chan.timeline.expand', { n: history.length })}</span>
      <span class="tl-fold-dots" aria-hidden="true">${[...agents].map(a => html`<i style="--c:${color(a)}"></i>`)}</span>
      <small>${stats}</small>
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

function cardHTML(st, row, options) {
  const { task, from, to, forwarded, status } = row;
  const open = options.detailId === task.id;
  const route = html`<span class="tl-route"><b style="--c:${color(from.agent)}">${short(from.agent)}</b>
    <span aria-hidden="true">${row.kind === 'reply' ? '↩' : '→'}</span><b style="--c:${color(to.agent)}">${short(to.agent)}</b></span>`;
  // 设备名始终可见于跨设备任务。参与者有多台设备时，本机的任务也标出来以便区分。
  const parties = [from, to].filter(s => s.agent !== 'you' && (s.dev !== st.home || options.devices.get(s.agent)?.size > 1));
  const devices = [...new Set(parties.map(s => s.dev))].map(dev => html`<span class="badge tl-device" data-tip="${devName(st, dev)}">${devIc(st, dev)}${shortDev(st, dev)}</span>`);
  const trail = st.TRAIL?.[task.id]?.steps?.at(-1);
  const sub = oneLine(status === 'run' ? trail?.text || task.doing : task.error || (status === 'ok' || status === 'relay' ? task.reply : ''));
  const title = oneLine(task.title);
  const label = t('chan.timeline.task', { title, from: name(from.agent), to: name(to.agent), status: statusText(row),
    devices: parties.map(s => devName(st, s.dev)).join(t('common.sep')) });
  return html`<div id="tl-${task.id}" class="tl-event" style="padding-bottom:${Math.max(0, (row.levels || 1) - 1) * RETURN_STEP}px">
    <div class="tl-row tl-inset st-${status} ${row.relay ? 'relay-child' : ''}" data-row="${task.id}" data-chain="${row.chain}">
      <button type="button" class="tl-card" data-action="msg-more" data-id="${task.id}" data-tip="${title}"
        aria-expanded="${bool(open)}" aria-label="${label}" style="--c:${color(to.agent)};--next:${forwarded ? color(forwarded) : color(from.agent)}">
        <span class="tl-copy">
          <span class="tl-card-top">${route}${row.relay ? html`<span class="tl-relay-tag">${t('chan.timeline.relay')}</span>` : ''}<strong class="tl-title">${title}</strong></span>
          ${sub || devices.length ? html`<span class="tl-sub">${sub ? html`<span class="ell">${sub}</span>` : ''}${devices}</span>` : ''}
        </span>
        ${thumbHTML(task, options.outputUrl)}
        <span class="tl-meta">
          <span class="spill"><i></i>${statusText(row)}</span>
          <span class="tl-time num">${status === 'run' && (task.created || st.mode === 'demo')
            ? html`<span data-tl-timer="${task.id}">${task.dur || '0:00'}</span>` : task.dur}
            <time>${task.created ? fmtTime(task.created) : task.time}</time></span>
        </span>
      </button>
    </div>
    ${open ? html`<div class="tl-detail tl-inset" id="tl-detail-${task.id}">${options.detail(row)}</div>` : ''}
  </div>`;
}

function rowsHTML(st, model, options, now) {
  const hidden = options.expanded ? [] : model.history;
  const hiddenIds = new Set(hidden.map(r => r.id));
  const entries = [...model.rows.filter(r => !hiddenIds.has(r.id)), ...options.notes].sort((a, b) => a.seq - b.seq);
  const today = new Date(now).toDateString();
  let day;
  return html`<div class="tl-rows" data-part="tl-rows">
    ${model.history.length ? historyHTML(model.history, options.expanded) : ''}
    ${entries.map(row => {
      if (!row.task) return html`<div class="tl-note tl-inset" id="tl-note-${row.id}">${options.note(row)}</div>`;
      const date = row.task.created ? new Date(row.task.created).toDateString() : today;
      const divider = day === date ? '' : html`<div class="tl-day tl-inset" id="tl-day-${row.id}">${date === today ? t('common.today') : fmtDay(row.task.created)}</div>`;
      day = date;
      return html`${divider}${cardHTML(st, row, options)}`;
    })}
    ${entries.length || model.rows.length ? html`<div class="tl-now tl-inset" id="tl-now"><i class="${model.running ? 'on' : ''}"></i>
      ${model.running ? t('chan.timeline.running', { n: model.running }) : t('chan.now')}</div>` :
    html`<div class="empty pad"><p>${t('chan.empty')}</p></div>`}
  </div>`;
}

const line = (cls, x, y1, y2, c) => html`<line class="${cls}" x1="${x}" x2="${x}" y1="${y1}" y2="${y2}" stroke="${c}"/>`;
const dot = (cls, x, y, r, c) => html`<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" style="--c:${c}"/>`;

function graphHTML(view, model) {
  const svg = $('.tl-svg', view), body = $('.tl-body', view), bodyRect = body.getBoundingClientRect();
  const laneEls = [...view.querySelectorAll('.tl-lane')];
  const xs = new Map(model.lanes.map(({ agent }, i) => {
    const r = laneEls[i].getBoundingClientRect();
    return [agent, r.left - bodyRect.left + r.width / 2];
  }));
  const rectOf = el => {
    const r = el.getBoundingClientRect();
    return { top: r.top - bodyRect.top, height: r.height };
  };
  const mid = ({ top, height }) => top + height / 2;
  const nowEl = $('#tl-now', view), fold = $('#tl-fold button[aria-expanded="false"]', view);
  const nowY = nowEl ? mid(rectOf(nowEl)) : bodyRect.height;
  const foldY = fold ? mid(rectOf(fold)) : 0;
  const positions = new Map();
  for (const el of view.querySelectorAll('.tl-row')) {
    const { top, height } = rectOf(el);
    positions.set(el.dataset.row, { start: top + 8, workStart: top + 20, node: top + height / 2,
      workEnd: top + height - 16, return: top + height - 5, now: nowY });
  }
  const xOf = (agent, track) => xs.get(agent) + (track ? 9 : 0);
  const guides = [...xs].map(([agent, x]) => {
    const c = color(agent);
    return foldY ? html`${line('tl-guide', x, 0, foldY - 9, c)}
      ${line('tl-guide gap', x, foldY - 5, foldY + 5, c)}${line('tl-guide', x, foldY + 9, bodyRect.height, c)}`
      : line('tl-guide', x, 0, bodyRect.height, c);
  });
  const yOf = (pos, end) => pos[end.port] + Math.max(0, end.level - 1) * RETURN_STEP;
  const joins = [];
  const edges = model.edges.map(edge => {
    const to = positions.get(edge.to.row);
    if (!to) return '';
    // 折叠的上一棒不可见时，当前行仍要从实际发件泳道画弯线。
    const from = positions.get(edge.from.row), x1 = xOf(edge.from.agent, from ? edge.from.track : 0);
    const y1 = from ? yOf(from, edge.from) : to.start;
    const x2 = xOf(edge.to.agent, edge.to.track), y2 = yOf(to, edge.to), c = color(edge.color);
    const dy = (y2 - y1) * .55;
    const path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
    const work = edge.kind === 'work';
    // 后一程弧线下的留白会盖住上一程的汇合点。画完全部连线，再画回信节点。
    if (edge.to.port === 'return') joins.push(html`<g data-chain="${edge.chain}">${dot('tl-reply-dot', x2, y2, 3.6, c)}</g>`);
    return html`<g data-chain="${edge.chain}" class="tl-link ${work ? 'work' : ''}">
      ${work ? html`${line(`tl-span st-${edge.status}${edge.to.track ? ' subtrack' : ''}`, x2, y1, y2, c)}
        ${edge.status === 'run' ? line(`tl-flow${edge.to.track ? ' subtrack' : ''}`, x2, y1, y2, c) : ''}`
      : html`<path class="tl-halo" d="${path}"/><path class="tl-edge" d="${path}" stroke="${c}"/>
        ${!from || edge.from.port === 'start' ? dot('tl-send-dot', x1, y1, 3.2, c) : ''}`}
    </g>`;
  });
  const nowTracks = new Map();
  const nodes = model.rows.map(row => {
    const at = positions.get(row.id);
    if (!at) return '';
    const { status, to, track, branches } = row, x = xOf(to.agent, track), c = color(to.agent);
    const y = ['lost', 'fail', 'stop'].includes(status) ? at.workEnd : at.node;
    const failed = status === 'fail', lost = status === 'lost', stopped = status === 'stop', replied = row.kind === 'reply' && status === 'ok';
    if (status === 'run') {
      const live = nowTracks.get(x) || [];
      live.push(row);
      nowTracks.set(x, live);
    }
    return html`<g data-chain="${row.chain}" class="tl-node">
      ${branches ? html`<rect class="tl-ring" x="${x - 3.6}" y="${at.workEnd - 3.6}" width="7.2" height="7.2" rx="1.2"
        transform="rotate(45 ${x} ${at.workEnd})" style="--c:${c}"/>` : ''}
      ${failed ? html`${dot('tl-fail-dot', x, y, 6, 'var(--wait)')}<path class="tl-fail-x" d="M ${x - 2.4} ${y - 2.4} l 4.8 4.8 m -4.8 0 l 4.8 -4.8"/>`
        : stopped ? html`<rect class="tl-stop" x="${x - 4.2}" y="${y - 4.2}" width="8.4" height="8.4" rx="1.6"/>`
        : dot(lost ? 'tl-ring lost' : replied ? 'tl-reply-dot' : 'tl-ring', x, y, replied ? 3.6 : 4.2, replied ? color(row.from.agent) : c)}
      <circle class="tl-hit" data-action="msg-more" data-id="${row.id}" cx="${x}" cy="${y}" r="10"/>
    </g>`;
  });
  const heads = [...nowTracks].map(([x, live]) => {
    const [row] = live;
    return html`<g class="tl-node tl-live-head" data-shared-agent="${live.length > 1 ? row.to.agent : ''}" data-chain="${row.chain}">
      ${dot('tl-ping', x, nowY, 4.5, 'var(--run)')}${dot('tl-live-dot', x, nowY, 4.2, 'var(--run)')}
      ${live.length > 1 ? html`<text class="tl-overflow" x="${x + 5}" y="${nowY + 4}">+${fmtNum(live.length - 1)}</text>` : ''}
    </g>`;
  });
  return { svg, markup: String(html`${guides}${edges}${joins}${nodes}${heads}`) };
}

export function mountTimeline(view) {
  let model, markup, frame = 0, hover = '';
  const timers = new Map();
  const highlight = () => {
    const chain = $('.tl-card:focus-visible', view)?.closest('.tl-row').dataset.chain;
    const active = hover || chain;
    const shared = active ? new Set(model.rows.filter(r => r.status === 'run' && r.track && r.chain === active).map(r => r.to.agent)) : new Set();
    for (const el of view.querySelectorAll('[data-chain]')) {
      const same = !!active && (el.dataset.chain === active || shared.has(el.dataset.sharedAgent));
      el.classList.toggle('hot', same);
      el.classList.toggle('dim', !!active && !same);
    }
  };
  const draw = () => {
    frame = 0;
    if (!model || !view.isConnected) return;
    const graph = graphHTML(view, model);
    if (graph.markup !== markup) {
      graph.svg.innerHTML = markup = graph.markup;
      // DOM 更新后鼠标停在原地时，重新确认命中的是哪一条链。
      hover = view.querySelector('.tl-card:hover, .tl-hit:hover')?.closest('[data-chain]')?.dataset.chain || '';
    }
    highlight();
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  const observer = new ResizeObserver(schedule);
  observer.observe($('.tl-body', view));
  const point = e => {
    const el = e.type === 'pointerout' ? e.relatedTarget : e.target;
    const hit = el?.closest?.('.tl-card, .tl-hit');
    hover = hit && view.contains(hit) ? hit.closest('[data-chain]').dataset.chain : '';
    highlight();
  };
  const focus = () => queueMicrotask(() => { if (view.isConnected) highlight(); });
  for (const type of ['pointerover', 'pointerout']) view.addEventListener(type, point);
  for (const type of ['focusin', 'focusout']) view.addEventListener(type, focus);

  function tick(now = Date.now()) {
    if (document.hidden) return;
    for (const el of view.querySelectorAll('[data-tl-timer]')) {
      const start = timers.get(el.dataset.tlTimer);
      if (start != null) el.textContent = durZh(now - start);
    }
  }
  const clock = setInterval(tick, 1000);
  return {
    update(st, channel, options) {
      const now = Date.now();
      model = timelineOf(st, channel, { now });
      const expanded = options.expanded || model.history.some(r => r.id === options.focusId);
      const devices = new Map();
      for (const { from, to } of model.rows) for (const s of [from, to]) {
        if (!devices.has(s.agent)) devices.set(s.agent, new Set());
        devices.get(s.agent).add(s.dev);
      }
      const liveIds = new Set();
      for (const { task, status } of model.rows) {
        if (status !== 'run') continue;
        liveIds.add(task.id);
        if (!timers.has(task.id)) {
          const ms = String(task.dur || '').split(':').reduce((s, n) => s * 60 + Number(n), 0) * 1000;
          timers.set(task.id, task.created || now - (ms || 0));
        }
      }
      for (const id of timers.keys()) if (!liveIds.has(id)) timers.delete(id);
      view.style.setProperty('--lanes', model.lanes.length);
      mpart(view, 'tl-head', headHTML(model.lanes));
      mpart(view, 'tl-rows', rowsHTML(st, model, { ...options, devices, expanded }, now));
      observer.observe($('.tl-lanes', view));
      tick(now);
      schedule();
      return expanded;
    },
    stop() { clearInterval(clock); cancelAnimationFrame(frame); observer.disconnect(); },
  };
}
