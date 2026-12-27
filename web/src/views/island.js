// Windows 悬浮胶囊（独立模式 ?island=1 与设置页 Windows 预览共用渲染）。
// 三种状态：collapsed（收起，空闲时更小更安静）、notice（有事时短暂变宽写一句话，几秒收回；待确认保持醒目不闪）、
// expanded（鼠标移上或点击展开，复用 hud.js 的总览、等你处理、回信、快速派活四页，移开或 Esc 收起）。
// 尺寸变化通过 postHost({ width, height, radius, state }) 报给外壳（window.chrome?.webview?.postMessage），
// 放大立即报一次、收缩等过渡结束报一次，动画期间不逐帧发消息。
import { html, bool, raw } from '../html.js';
import { t, tk, lazy, fmtNum } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, patch, part } from '../dom.js';
import { AG, TH, SHORT, agentName } from '../core/labels.js';
import { by, agOf, dvOf } from '../core/names.js';
import { takes } from '../core/route.js';
import { barColor, barSegs } from '../core/notch.js';
import {
  ISLAND_NOTICE_MS,
  ISLAND_SETTLE_MS,
  islandSummary,
  latestReply,
  eventSnapshot,
  detectIslandEvent,
  noticeFromQueue,
  noticeFromReply,
  islandRadius,
  createBoundsController,
} from '../core/island.js';
import {
  hudOverviewHTML,
  hudQueueHTML,
  hudReplyHTML,
  hudComposeHTML,
  hudCgridHTML,
  hudCsugHTML,
  hudCfootHTML,
} from './hud.js';
import { registerAll, onKey } from '../actions.js';
import { toast, after } from './toast.js';
import { askSnoozed, anySnoozed } from './snooze.js';
import { doQ as doQueue } from './shared.js';

const SENT = lazy({
  paused: tk('hud.sent.paused'),
  offline: tk('hud.sent.offline'),
  no_target: tk('tasks.retry.noTarget'),
  snoozed: tk('snooze.refused'),
});

const reducedMotion = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ---------- 胶囊各段标记（独立页和设置页预览共用） ---------- */
function stripHTML(summary, bars) {
  if (summary.quiet || summary.waiting > 0) return '';
  const segs = barSegs({ agents: summary.agents, waiting: summary.waiting }, bars);
  if (!segs.length) return '';
  return html`<span class="isl-strip" aria-hidden="true">${segs.map(x => html`<i class="${x.state}" style="--c:${barColor(bars, x.a)}"></i>`)}</span>`;
}

function collapsedBarHTML(summary, bars, { preview = false } = {}) {
  const expandAct = preview ? '' : html`data-action="isl-toggle"`;
  const waitAct = preview ? '' : html`data-action="hud" data-state="confirm"`;
  if (summary.quiet) {
    return html`<div class="isl-bar-in">
      <button class="isl-main quiet" type="button" ${expandAct} aria-expanded="false" aria-label="${t('island.expand')} · ${t('island.idle')}">
        <span class="isl-mark" aria-hidden="true"></span>
        <i class="isl-quiet-dot" aria-hidden="true"></i>
      </button>
    </div>`;
  }
  const shown = summary.busyAgents.slice(0, 4);
  const more = summary.busyAgents.length - shown.length;
  const busyText = summary.busyCount > 0 ? t('island.busy', { n: summary.busyCount }) : t('island.idle');
  return html`<div class="isl-bar-in">
    <button class="isl-main" type="button" ${expandAct} aria-expanded="false" aria-label="${t('island.expand')} · ${busyText}">
      <span class="isl-mark" aria-hidden="true"></span>
      ${summary.paused
        ? html`<span class="isl-paused">${icon('pause')}<span>${t('ear.paused')}</span></span>`
        : shown.length
          ? html`<span class="isl-ags" aria-hidden="true">${shown.map(a => html`<span class="isl-ag" style="--c:${barColor(bars, a)}" title="${AG[a]?.name || agentName(a)}">${brand(a)}</span>`)}${more > 0 ? html`<span class="isl-more num">+${more}</span>` : ''}</span><span class="isl-cnt num">${fmtNum(summary.busyCount)}</span>`
          : summary.flying > 0
            ? html`<span class="isl-fly num">${icon('send')}${fmtNum(summary.flying)}</span>`
            : ''}
    </button>
    ${summary.waiting > 0
      ? html`<button class="isl-wait num" type="button" ${waitAct} aria-label="${t('ear.wait', { n: summary.waiting })}">${icon('hand')}<b>${fmtNum(summary.waiting)}</b></button>`
      : ''}
  </div>`;
}

function noticeBarHTML(summary, notice, bars, { preview = false } = {}) {
  const openAct = preview ? '' : html`data-action="isl-notice-open"`;
  const waitAct = preview ? '' : html`data-action="hud" data-state="confirm"`;
  const ag = notice?.agent || 'unknown';
  return html`<div class="isl-bar-in notice">
    <button class="isl-main isl-notice-btn" type="button" ${openAct} aria-expanded="false">
      <span class="isl-mark" aria-hidden="true"></span>
      <span class="isl-ag" style="--c:${barColor(bars, ag)}" aria-hidden="true">${brand(ag)}</span>
      <span class="isl-ntext">${notice?.text || ''}</span>
    </button>
    ${summary.waiting > 0
      ? html`<button class="isl-wait num" type="button" ${waitAct} aria-label="${t('ear.wait', { n: summary.waiting })}">${icon('hand')}<b>${fmtNum(summary.waiting)}</b></button>`
      : html`<span class="isl-chev" aria-hidden="true">›</span>`}
  </div>`;
}

function expandedBarHTML(st, summary, panelState, { preview = false, hasReply = false } = {}) {
  const tabAction = preview ? 'win-prev-tab' : 'hud';
  const waitingCount = preview ? (summary.waiting || st.Q.length) : summary.waiting;
  const tabs = [
    ['overview', t('island.tab.overview'), 0],
    ...(waitingCount > 0 || panelState === 'confirm' ? [['confirm', t('island.tab.confirm'), waitingCount]] : []),
    ...(hasReply || panelState === 'reply' ? [['reply', t('island.tab.reply'), 0]] : []),
    ['compose', t('island.tab.compose'), 0],
  ];
  return html`<div class="isl-head">
    <span class="isl-mark" aria-hidden="true"></span>
    <div class="isl-tabs" role="tablist" aria-label="${t('island.aria')}">
      ${tabs.map(([k, label, count]) => html`<button class="isl-tab" type="button" role="tab" data-action="${tabAction}" data-state="${k}" aria-selected="${bool(panelState === k)}" aria-pressed="${bool(panelState === k)}"><span>${label}</span>${count > 0 ? html`<b class="isl-tcnt num">${fmtNum(count)}</b>` : ''}</button>`)}
    </div>
    ${preview ? '' : html`<button class="isl-close" type="button" data-action="hud" data-state="idle" aria-label="${t('island.collapse')}" title="${t('island.collapse')}">${icon('x')}</button>`}
  </div>`;
}

export function islandBodyHTML(store, panelState, { preview = false, replyId = '', shown = null } = {}) {
  const openAction = preview ? 'win-prev-noop' : 'island-open';
  const composeAction = preview ? 'win-prev-compose' : 'island-compose';
  const hudAction = preview ? 'win-prev-tab' : 'hud';
  if (panelState === 'overview') return hudOverviewHTML(store, { openAction, composeAction, hudAction, island: true });
  if (panelState === 'confirm') return hudQueueHTML(store, { openAction, composeAction, shown });
  if (panelState === 'reply') return hudReplyHTML(store, { replyId });
  if (panelState === 'compose') return hudComposeHTML(store);
  return '';
}

// 渲染完整的 Windows 胶囊（独立页与设置页预览共用）
export function islandMarkup(store, {
  summary,
  islandState = 'collapsed',
  panelState = 'overview',
  notice = null,
  preview = false,
  replyId = '',
  shown = null,
} = {}) {
  const st = store.state;
  const sum = summary || islandSummary(st);
  const bars = st.settings?.bars;
  const open = islandState === 'expanded';
  const quiet = islandState === 'collapsed' && sum.quiet;
  const urgent = sum.waiting > 0;
  const hasReply = !!latestReply(st, replyId);
  const top = open
    ? expandedBarHTML(st, sum, panelState, { preview, hasReply })
    : islandState === 'notice'
      ? noticeBarHTML(sum, notice, bars, { preview })
      : collapsedBarHTML(sum, bars, { preview });
  const body = open ? islandBodyHTML(store, panelState, { preview, replyId, shown }) : '';
  const openWidth = st.SRV?.perch?.expandedWidth === 'compact' ? '360px' : '420px';
  const livePolite = islandState === 'notice' ? 'polite' : 'off';
  return html`<div class="island${preview ? ' is-preview' : ''}" id="${preview ? '' : 'island'}" data-state="${islandState}" data-panel="${open ? panelState : ''}" ${quiet ? html`data-quiet="1"` : ''} ${urgent ? html`data-urgent="1"` : ''} style="--open-width:${openWidth}" role="region" aria-label="${t('island.aria')}">
    <div class="isl-bar" aria-live="${livePolite}">${top}</div>
    <div class="isl-body">
      <div class="isl-body-in" ${preview ? raw('inert') : ''}>${body ? html`<div class="isl-pad">${body}</div>` : ''}</div>
    </div>
    ${open ? '' : stripHTML(sum, bars)}
  </div>`;
}

/* ---------- 独立窗口模式（?island=1） ---------- */
export function mountIsland(store, { postHost = () => {}, initialState = '' } = {}) {
  const st = store.state, ui = st.ui;
  const host = document.createElement('div');
  host.className = 'isl-stage';
  host.innerHTML = '<div class="isl-backdrop" data-action="isl-backdrop" aria-hidden="true"></div><div id="isl-root"></div>';
  $('.desk')?.prepend(host);
  const root = $('#isl-root');

  let notice = null;
  let noticeTimer = null;
  let hoverTimer = null;
  let leaveTimer = null;
  let lastReplyId = '';
  let over = false;
  let snap = eventSnapshot(st);
  const shown = { id: undefined, index: undefined };

  const bounds = createBoundsController({
    post: box => postHost(box),
    reducedMotion,
    settleMs: ISLAND_SETTLE_MS,
  });

  const islandEl = () => $('#island', root);
  const currentIslandState = () => (ui.hud.state !== 'idle' ? 'expanded' : notice ? 'notice' : 'collapsed');

  function clearNoticeTimer() {
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
  }
  function scheduleNoticeRetract() {
    clearNoticeTimer();
    if (!notice || over || islandEl()?.contains(document.activeElement)) return;
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (notice) { notice = null; render(); }
    }, ISLAND_NOTICE_MS);
  }
  function showNotice(ev) {
    if (!ev) return;
    notice = ev;
    if (ev.kind === 'reply' && ev.id) lastReplyId = ev.id;
    render();
    scheduleNoticeRetract();
  }
  function dismissNotice() {
    clearNoticeTimer();
    if (!notice) return;
    notice = null;
    render();
  }

  // 计算目标盒子尺寸：放大时用目标尺寸立即报外壳，避免过渡被小窗口裁切；收缩时由 bounds 等过渡结束再报一次
  function measureTarget(el, state) {
    if (!el) return null;
    const vw = Math.max(240, window.innerWidth || 480);
    if (state === 'expanded') {
      const want = st.SRV?.perch?.expandedWidth === 'compact' ? 360 : 420;
      const width = Math.min(want, vw - 24);
      const head = el.querySelector('.isl-bar');
      const pad = el.querySelector('.isl-pad');
      const height = Math.max(96, Math.ceil((head?.offsetHeight || 42) + (pad?.offsetHeight || 0) + 2));
      return { width, height, radius: islandRadius('expanded', height), state: 'expanded' };
    }
    const barIn = el.querySelector('.isl-bar-in');
    const quiet = el.hasAttribute('data-quiet');
    const height = quiet ? 32 : 36;
    const maxW = state === 'notice' ? Math.min(360, vw - 24) : Math.min(320, vw - 24);
    const minW = quiet ? 62 : 96;
    const rawW = barIn ? Math.ceil(barIn.scrollWidth) + 2 : Math.ceil(el.getBoundingClientRect().width);
    const width = Math.max(minW, Math.min(maxW, rawW));
    return { width, height, radius: islandRadius(state, height), state };
  }

  function measureActual(el, state) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const height = Math.ceil(r.height);
    return { width: Math.ceil(r.width), height, radius: islandRadius(state, height), state };
  }

  let ro = null;
  function bindElement(el) {
    if (!el || el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('mouseenter', () => {
      over = true;
      clearTimeout(leaveTimer);
      clearNoticeTimer();
      if (ui.hud.state === 'idle') {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          if (!over || ui.hud.state !== 'idle') return;
          const next = notice?.targetState || 'overview';
          notice = null;
          store.hud(next, false);
        }, 120);
      }
    });
    el.addEventListener('mouseleave', () => {
      over = false;
      clearTimeout(hoverTimer);
      if (ui.hud.state !== 'idle' && !ui.hud.pinned && !el.contains(document.activeElement)) {
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => {
          leaveTimer = null;
          if (!over && ui.hud.state !== 'idle' && !ui.hud.pinned && !el.contains(document.activeElement)) {
            store.hud('idle');
          }
        }, 180);
      } else if (notice) {
        scheduleNoticeRetract();
      }
    });
    el.addEventListener('focusin', () => {
      clearTimeout(leaveTimer);
      clearNoticeTimer();
    });
    el.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!el.contains(document.activeElement)) {
          if (ui.hud.state !== 'idle' && !ui.hud.pinned && !over) store.hud('idle');
          else if (notice && !over) scheduleNoticeRetract();
        }
      }, 60);
    });
    el.addEventListener('transitionend', e => {
      if (e.target !== el && !e.target.classList?.contains('isl-body')) return;
      if (e.target === el && e.propertyName !== 'width') return;
      if (e.target.classList?.contains('isl-body') && e.propertyName !== 'grid-template-rows') return;
      const box = measureActual(el, currentIslandState());
      if (box) bounds.settle(box);
    });
    if (typeof ResizeObserver === 'function') {
      ro?.disconnect();
      ro = new ResizeObserver(() => {
        const box = measureActual(el, currentIslandState());
        if (box) bounds.observe(box);
      });
      ro.observe(el);
    }
  }

  function render({ animating = true } = {}) {
    if (ui.hud.state !== 'confirm' || !st.Q.length) { shown.id = undefined; shown.index = undefined; }
    if (ui.hud.state !== 'idle' && notice) { clearNoticeTimer(); notice = null; }
    if (notice?.kind === 'confirm' && !st.Q.some(q => q.id === notice.id)) { clearNoticeTimer(); notice = null; }

    const summary = islandSummary(st);
    const islandState = currentIslandState();
    const panelState = ui.hud.state === 'idle' ? 'overview' : ui.hud.state;
    const prevEl = islandEl();
    if (!prevEl) {
      patch(root, islandMarkup(store, { summary, islandState, panelState, notice, replyId: lastReplyId, shown }));
      bindElement(islandEl());
    } else {
      // 保留外层 .island 节点，CSS 宽度和高度过渡才能顺滑衔接
      const el = prevEl;
      const open = islandState === 'expanded';
      const quiet = islandState === 'collapsed' && summary.quiet;
      const bars = st.settings?.bars;
      const hasReply = !!latestReply(st, lastReplyId);
      el.dataset.state = islandState;
      el.dataset.panel = open ? panelState : '';
      if (quiet) el.dataset.quiet = '1'; else delete el.dataset.quiet;
      if (summary.waiting > 0) el.dataset.urgent = '1'; else delete el.dataset.urgent;
      el.style.setProperty('--open-width', st.SRV?.perch?.expandedWidth === 'compact' ? '360px' : '420px');

      const bar = $('.isl-bar', el);
      bar.setAttribute('aria-live', islandState === 'notice' ? 'polite' : 'off');
      patch(bar, open
        ? expandedBarHTML(st, summary, panelState, { hasReply })
        : islandState === 'notice'
          ? noticeBarHTML(summary, notice, bars)
          : collapsedBarHTML(summary, bars));

      const bodyIn = $('.isl-body-in', el);
      const bodyMarkup = open ? islandBodyHTML(store, panelState, { replyId: lastReplyId, shown }) : '';
      patch(bodyIn, bodyMarkup ? html`<div class="isl-pad">${bodyMarkup}</div>` : '');

      const oldStrip = $('.isl-strip', el);
      const nextStrip = open ? '' : stripHTML(summary, bars);
      if (nextStrip) {
        if (oldStrip) patch(oldStrip, nextStrip, true);
        else {
          const tpl = document.createElement('template');
          tpl.innerHTML = String(nextStrip).trim();
          if (tpl.content.firstElementChild) el.append(tpl.content.firstElementChild);
        }
      } else oldStrip?.remove();
    }

    if (ui.hud.state === 'confirm' && st.Q.length) {
      shown.index = ui.hud.q;
      shown.id = st.Q[shown.index]?.id;
    }

    const el = islandEl();
    const target = measureTarget(el, islandState);
    if (target) {
      if (islandState !== 'expanded') el.style.setProperty('--isl-w', target.width + 'px');
      else el.style.removeProperty('--isl-w');
      bounds.update(target, { animating });
    }
  }

  // 监测新待确认 / 新回信事件，触发短暂变宽的“有事”提示
  function onActivity() {
    const ev = detectIslandEvent(snap, st);
    snap = eventSnapshot(st);
    if (ev && ui.hud.state === 'idle') {
      showNotice(ev);
      return;
    }
    render();
  }

  store.on(['Q', 'T'], onActivity);
  store.on(['ui.hud', 'SRV', 'paused', 'S', 'DEV', 'SUB', 'RULES', 'RULES2', 'lead', 'settings', 'lang'], () => render());
  store.on(['hudTarget'], () => {
    if (ui.hud.state === 'compose') {
      const el = islandEl();
      part(el, 'cgrid', hudCgridHTML(store));
      part(el, 'csug', hudCsugHTML(store));
      part(el, 'cfoot', hudCfootHTML(store));
    }
  });
  store.on(['draft'], () => {
    if (ui.hud.state === 'compose') part(islandEl(), 'csug', hudCsugHTML(store));
  });

  // 应用模式走现有网页派活接口（store.chanSend → POST /api/send），演示模式走 store.send；绝不调 /api/notch
  let sending = false;
  async function sendTask() {
    if (sending) return; // 按钮和回车共用，等这一单有结果再收下一次
    sending = true;
    try { await sendOnce(); } finally { sending = false; }
  }
  async function sendOnce() {
    const k = store.target();
    if (!takes(st, k)) return toast(t('chan.pick.unavailable'));
    const draft = ui.hud.draft;
    if (!draft.trim()) return toast(t('compose.needText'));
    const a = agOf(k), d = dvOf(k);
    const snoozeOk = anySnoozed(st, [a]);
    if (snoozeOk) {
      const saved = JSON.stringify(st.SRV?.snooze);
      if (!await askSnoozed(st, [a]) || store.target() !== k || ui.hud.draft !== draft || JSON.stringify(st.SRV?.snooze) !== saved) return;
    }
    const p = store.pickOf(k);
    const model = p.t ? t('common.modelThinking', { model: p.m, effort: TH[p.t][0] }) : p.m || SHORT[a] || agentName(a);
    if (st.mode === 'live') {
      const msgTo = ui.hud.mode === 'msg' && by(st, ui.hud.session);
      const target = {
        k,
        agent: a,
        dev: d,
        fresh: !msgTo,
        session: msgTo ? msgTo.id : '',
        order: { model: p.m, effort: p.t },
        picked: true,
      };
      const chan = { id: '', key: '', name: '', paths: [] };
      return after(store.chanSend({ targets: [target], text: draft.trim(), chan, snoozeAgents: snoozeOk ? [a] : [] }), res => {
        const r = res?.results?.[0];
        if (!r) return;
        if (['flying', 'queued', 'delivered', 'asking'].includes(r.result)) {
          ui.hud.draft = '';
          ui.hud.suggest = '';
          store.emit('draft');
          if (r.result === 'asking') store.hud('confirm');
          else store.hud('idle');
          toast(r.result === 'asking' ? t('hud.sent.asking', { model }) : t('hud.sent.fresh', { model, title: draft.trim().slice(0, 18) }));
        } else {
          toast(r.error || SENT[r.result] || t('notch.notSent'));
        }
      });
    }
    const r = store.send({ snoozeOk });
    if (r.empty) return toast(t('compose.needText'));
    if (r.result === 'flying') return toast(r.fresh ? t('hud.sent.fresh', { model, title: r.task.title.slice(0, 18) }) : t('hud.sent.existing', { title: by(st, r.task.to).title }));
    toast(r.result === 'asking' ? t('hud.sent.asking', { model }) : SENT[r.result]);
  }

  const decide = (ok, auto = false) => ({ d, e }) => {
    if (e.detail > 1 || d.qid !== shown.id) return;
    doQueue(store, d.qid, ok, { mask: !!d.mask, raw: !!d.raw, auto });
  };

  registerAll({
    hud: ({ d }) => {
      if (d.state === 'idle') { dismissNotice(); store.hud('idle'); }
      else { clearNoticeTimer(); notice = null; store.hud(d.state, true); }
    },
    'isl-toggle': () => {
      clearTimeout(hoverTimer);
      clearNoticeTimer();
      notice = null;
      store.hud(ui.hud.state === 'idle' ? 'overview' : 'idle', true);
    },
    'isl-notice-open': () => {
      let next = notice?.targetState || (st.Q.length ? 'confirm' : 'reply');
      if (notice?.kind === 'confirm' || next === 'confirm') {
        // 展开的必须是提示里说的那一件，已经处理掉的不顺手换成别的
        const i = st.Q.findIndex(q => q.id === notice?.id);
        shown.index = undefined;
        if (i >= 0) store.hudSel(i);
        else if (notice?.id) { next = 'overview'; toast(t('island.notice.gone')); }
      }
      clearNoticeTimer();
      notice = null;
      store.hud(next, true);
    },
    'isl-backdrop': () => {
      if (ui.hud.state !== 'idle') store.hud('idle');
      else dismissNotice();
    },
    'island-compose': () => {
      clearNoticeTimer();
      notice = null;
      store.hud('compose', true);
    },
    'island-open': ({ d }) => {
      store.hud('idle');
      postHost({ action: 'open', page: d.v || 'stage' });
    },
    'hud-q': ({ d }) => {
      const i = st.Q.findIndex(q => q.id === d.qid);
      if (i < 0) return;
      shown.index = undefined;
      store.hudSel(i);
      store.hud('confirm', true);
    },
    qyes: decide(true),
    qno: decide(false),
    qauto: decide(true, true),
    dismiss: () => store.hud('idle'),
    fwd: () => { store.hud('idle'); toast(t('hud.reply.forwarded')); },
    target: ({ d }) => { store.setTarget(d.k); store.hud('compose', true); },
    'pick-model': ({ d }) => { store.pickModel(d.m); store.hud('compose', true); },
    'pick-think': ({ d }) => { store.pickThink(d.t); store.hud('compose', true); },
    draft: [({ value }) => store.setDraft(value), 'input'],
    send: () => sendTask(),
  });

  // 键盘支持：Esc 收起/关提示；待确认页上下选、回车放行、退格/删除拦下；派活输入框回车发送
  onKey(e => {
    if (e.key === 'Escape') {
      if (ui.hud.state !== 'idle') { store.hud('idle'); return true; }
      if (notice) { dismissNotice(); return true; }
      return false;
    }
    if (ui.hud.state === 'compose' && e.key === 'Enter' && e.target?.id === 'hud-input' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) sendTask();
      return true;
    }
    const el = islandEl();
    const inPanel = over || el?.contains(document.activeElement);
    if (ui.hud.state !== 'confirm' || !st.Q.length || !inPanel || e.isComposing || e.target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); store.hudStep(e.key === 'ArrowDown' ? 1 : -1); store.hud('confirm', true); return true; }
    if (e.repeat && ['Enter', 'Backspace', 'Delete'].includes(e.key)) { e.preventDefault(); return true; }
    if (e.key === 'Enter') {
      if (e.target.closest?.('button, a, [role="button"]')) return false;
      e.preventDefault(); doQueue(store, shown.id, true); return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); doQueue(store, shown.id, false); return true; }
    return false;
  });

  window.addEventListener('blur', () => {
    if (ui.hud.state !== 'idle') store.hud('idle');
  });
  window.addEventListener('resize', () => {
    const el = islandEl();
    const box = measureTarget(el, currentIslandState());
    if (box) bounds.update(box, { animating: false });
  });

  // 演示初始化状态（如 ?island=1&state=notice / overview / confirm / reply / compose）
  if (st.mode === 'demo' && initialState) {
    if (initialState === 'notice') {
      notice = st.Q.length ? noticeFromQueue(st, st.Q[0]) : noticeFromReply(st, latestReply(st));
    } else if (['overview', 'confirm', 'reply', 'compose'].includes(initialState)) {
      ui.hud.state = initialState;
      ui.hud.pinned = true;
    }
  }

  render({ animating: false });
  if (notice) scheduleNoticeRetract();

  // 便于调试与自动化验证
  globalThis.PigeonIsland = {
    getBounds: () => bounds.last(),
    getState: () => currentIslandState(),
    triggerNotice: kind => {
      const ev = kind === 'reply' ? noticeFromReply(st, latestReply(st)) : noticeFromQueue(st, st.Q[0]);
      if (ev) showNotice(ev);
    },
    expand: (panel = 'overview') => { clearNoticeTimer(); notice = null; store.hud(panel, true); },
    collapse: () => { dismissNotice(); store.hud('idle'); },
  };
}
