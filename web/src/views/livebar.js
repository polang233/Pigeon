// 实时交接状态条（livebar）：在指挥台与频道顶部实时展示正在执行的委托任务。
// 明确回答三件事：谁正在做（以及当前做到哪一步）、跑了多久、完成后会发回给哪个发起方（或 Pigeon）。
// 动画与行 DOM 挂稳定 id="lb-${id}"，并用 mpart 局部更新；计时数字由 tickLivebarTimes() 每秒原地改 textContent，不重置动画。
import { html, bool } from '../html.js';
import { $$ } from '../dom.js';
import { icon, brand } from '../icons.js';
import { AG } from '../core/labels.js';
import { shortDev } from '../core/names.js';
import { durZh } from '../core/time.js';
import { activeRelaysOf } from '../core/channels.js';
import { registerAll } from '../actions.js';
import { t, fmtNum } from '../i18n.js';

let store, st;
let expanded = false;

// 写出 agent 的名字（“DeepSeek Harness 在做”），对话标题放进悬停提示
const agName = (sess, fallback) => AG[sess?.agent]?.name || AG[fallback]?.name || sess?.title || fallback || '';
const bossInfo = boss => boss
  ? { agent: boss.agent, name: AG[boss.agent]?.name || boss.title || boss.id, title: boss.title || '' }
  : { agent: 'you', name: AG.you.name, title: '' };

function rowHTML(r, extraCount) {
  const { t: task, worker, boss, phase, doing } = r;
  const wAgent = worker?.agent || '';
  const wName = agName(worker, task.to);
  const b = bossInfo(boss);
  const what = doing || (phase === 'back' ? t('livebar.returned') : task.title || t('livebar.working'));
  const returnText = t(phase === 'back' ? 'livebar.backTo' : 'livebar.returnTo', { name: b.name });
  const liveTime = task.created && phase !== 'back';
  const tip = [task.title, worker?.title && worker.title !== wName ? t('common.labelTip', { label: wName, tip: worker.title }) : '',
    b.title ? t('common.labelTip', { label: returnText, tip: b.title }) : returnText].filter(Boolean).join(' · ');
  return html`<div class="lbr is-${phase}" id="lb-${task.id}">
    <button class="lb-hit" type="button" data-action="lb-open" data-t="${task.id}" data-tip="${tip}">
      <span class="lb-dot" aria-hidden="true"></span>
      <span class="g sm">${wAgent ? brand(wAgent) : icon('bird')}</span>
      <span class="lb-who">${wName}${worker?.dev && worker.dev !== st.home ? html`<small class="lb-dev">${shortDev(st, worker.dev)}</small>` : ''}</span>
      <span class="lb-sep" aria-hidden="true">·</span>
      <span class="lb-what">${what}</span>
      ${liveTime ? html`<span class="lb-time num" data-created="${task.created}">${durZh(Math.max(0, Date.now() - task.created))}</span>` : ''}
      <span class="lb-ret ${phase === 'back' ? 'back' : ''}">
        ${icon(phase === 'back' ? 'check' : 'returnTo')}
        <span>${returnText}</span>
        <span class="g xs">${brand(b.agent)}</span>
      </span>
    </button>
    ${extraCount > 0 ? html`<button class="lb-more num" type="button" data-action="lb-more" aria-expanded="${bool(expanded)}" data-tip="${t(expanded ? 'livebar.collapseTip' : 'livebar.moreTip', { n: extraCount })}">${expanded ? icon('up') : html`+${fmtNum(extraCount)}`}</button>` : ''}
    <div class="lb-rail" aria-hidden="true"><i class="lb-fill"></i></div>
  </div>`;
}

export function livebarHTML({ ch = null } = {}) {
  if (!st) return html`<div class="livebar" data-part="livebar" hidden></div>`;
  const items = activeRelaysOf(st, { ch, trail: st.TRAIL || {} });
  if (!items.length) return html`<div class="livebar" data-part="livebar" hidden></div>`;
  const extra = items.length - 1;
  const shown = expanded ? items : [items[0]];
  return html`<div class="livebar" data-part="livebar" role="status" aria-live="polite" aria-label="${t('livebar.aria')}">${shown.map((r, i) => rowHTML(r, i === 0 ? extra : 0))}</div>`;
}

export function tickLivebarTimes(root = document) {
  const now = Date.now();
  for (const el of $$('.lb-time[data-created]', root)) {
    const created = Number(el.dataset.created);
    if (created > 0) el.textContent = durZh(Math.max(0, now - created));
  }
}

export function initLivebar(s) {
  store = s; st = s.state;
  registerAll({
    'lb-open': ({ d }) => {
      if (!d.t) return;
      store.chanFocus(d.t);
      if (st.ui.view !== 'tasks') store.setView('tasks');
    },
    'lb-more': () => {
      expanded = !expanded;
      store.emit('TRAIL');
    },
  });
}
