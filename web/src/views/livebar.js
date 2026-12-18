// 顶栏按当前设备统计。用户点哪一类就展开哪一类，不在地图和页尾重复播报。
import { html } from '../html.js';
import { agentName, SHORT, QK } from '../core/labels.js';
import { mdPreview } from '../core/md.js';
import { stageCounts } from '../core/stage-flow.js';
import { t, fmtNum, fmtTime } from '../i18n.js';
import { icon } from '../icons.js';
import { g } from './parts.js';

const label = key => key === 'ask' ? t('flow.attention') : key === 'run' ? t('flow.active')
  : key === 'error' ? t('flow.trouble') : t('stage.ticker.replies');
const displayName = a => SHORT[a] || agentName(a);

export function overviewGroups(st, device) {
  const groups = stageCounts(st, device);
  // 等待用户确认的拆分、转派可能还没有对应任务。单列到确认队列，不能给它们画一条已经发出的边。
  const tasks = new Set(st.T.map(task => task.id));
  for (const q of st.Q || []) {
    if (!q.id || tasks.has(q.band || q.id)) continue;
    if (q.from?.dev !== device && q.to?.dev !== device && !q.parts?.some(p => p.to?.dev === device)) continue;
    groups.ask.push({ queue: q, id: q.id });
  }
  groups.ask.sort((a,b) => (a.queue?.created || a.seq || 0) - (b.queue?.created || b.seq || 0));
  return groups;
}

function item(r) {
  const q = r.queue, to = q ? q.to?.agent || q.parts?.[0]?.to?.agent || 'you' : r.to.agent;
  const title = q ? QK[q.kind] || t('flow.attention') : mdPreview(r.task.title) || t('live.note.unsaved');
  const who = q ? [q.from?.agent && displayName(q.from.agent), (q.parts || [q]).map(p => p.to?.agent && displayName(p.to.agent)).filter(Boolean).join(' · ')].filter(Boolean).join(' → ')
    : displayName(r.from.agent) + ' → ' + displayName(to);
  return html`<button type="button" data-action="${q ? 'stage-queue' : 'stage-track'}" data-id="${r.id}">
    ${g(to, 'sm')}<span><b class="ell">${title}</b><small class="ell">${who}</small></span>
    <time class="num">${q ? q.created && fmtTime(q.created) : r.task.time || ''}</time></button>`;
}

export function stageOverview(st, device) {
  const entries = Object.entries(overviewGroups(st, device)).filter(([,list]) => list.length);
  return html`<div class="stage-overview" role="group" aria-label="${t('flow.tasks')}" data-part="stage-overview">
    ${entries.map(([key,list]) => html`<details class="so-filter" id="so-${key}" name="stage-overview">
      <summary aria-label="${t('flow.count',{n:fmtNum(list.length),status:label(key)})}" data-tip="${label(key)}">
        <span class="so-count so-${key}"><i></i><b class="num">${fmtNum(list.length)}</b><span>${label(key)}</span></span>${icon('down')}
      </summary>
      <div class="so-list">
        <h3>${label(key)} · ${fmtNum(list.length)}</h3>
        ${list.slice(0,8).map(item)}
        ${list.length > 8 ? html`<details><summary>${t('chan.timeline.expand',{n:list.length-8})}</summary>${list.slice(8).map(item)}</details>` : ''}
      </div>
    </details>`)}
  </div>`;
}
