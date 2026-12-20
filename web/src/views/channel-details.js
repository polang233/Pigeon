// 频道卡片只在用户展开时生成长正文。按钮和验收、放行等操作互相独立。
import { html, bool } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { mdPreview } from '../core/md.js';

export function sectionHTML(expanded, id, section, label, summary, content) {
  const key = id + ':' + section;
  const open = expanded.has(key);
  const action = t(open ? 'common.collapse' : 'chan.reply.expandAll');
  return html`<section class="msg-section" id="section-${key}">
    <button type="button" class="msg-toggle" data-action="msg-section" data-k="${key}"
      aria-expanded="${bool(open)}" aria-controls="content-${key}">
      <b>${label}</b><span class="ell">${open ? '' : mdPreview(summary,96)}</span>
      <span class="msg-toggle-end">${action}${icon('down')}</span>
    </button>
    <div class="msg-section-body" id="content-${key}" ${open ? '' : 'hidden'}>${open ? content() : ''}</div>
  </section>`;
}

// 过程、回信等延迟载入不能把用户刚点开的内容推离视口。新消息到达仍按原规则跟随。
export function followBottom(near, before, after, changed) {
  if (!near || before === after) return false;
  return !changed?.size || [...changed].some(k => !['FULL','TRAIL','OUTS'].includes(k));
}

const taskId = id => typeof id === 'string' && /^(?:b-[a-f0-9]{10}|pg-[a-z0-9]{6,24})$/.test(id);
const peers = changes => Array.isArray(changes?.concurrent) ? changes.concurrent : [];
const sampled = changes => ['ok', 'partial'].includes(changes?.state) && Array.isArray(changes.files);
const validFile = f => typeof f?.path === 'string' && f.path && ['added', 'modified', 'deleted'].includes(f.kind);

// concurrent 是工作树采样时登记的直接关系。两个回执都列出同一路径，也不能推断谁写了它。
// 事件可能从任一侧先到。回读时 Hub 还会补上已离开最近任务列表的交集。
export function changeOverlap(task, tasks) {
  const c = task.changes, ids = new Set(), overlaps = new Map();
  if (!taskId(task.id) || task.verification) return { ids, overlaps, notice: '' };
  for (const id of peers(c)) if (id !== task.id && taskId(id)) ids.add(id);
  const paths = new Set();
  function record(path, id) {
    if (!overlaps.has(path)) overlaps.set(path, []);
    const list = overlaps.get(path);
    if (!list.includes(id)) list.push(id);
  }
  if (sampled(c)) for (const f of c.files) {
    if (!validFile(f)) continue;
    paths.add(f.path);
    if (Array.isArray(f.overlap)) for (const id of f.overlap) {
      if (ids.has(id)) record(f.path, id);
    }
  }
  for (const other of tasks) {
    if (!other.changes || other.id === task.id || !taskId(other.id) || other.verification) continue;
    if (peers(other.changes).includes(task.id)) ids.add(other.id);
    if (!paths.size || !ids.has(other.id) || !sampled(other.changes)) continue;
    for (const f of other.changes.files) {
      if (validFile(f) && paths.has(f.path)) record(f.path, other.id);
    }
  }
  const names = [...ids].join(t('common.listSeparator'));
  const notice = overlaps.size ? t('tasks.changes.overlapSummary', { n: overlaps.size, ids: names })
    : ids.size ? t('tasks.changes.concurrent', { ids: names }) : '';
  return { ids, overlaps, notice };
}
