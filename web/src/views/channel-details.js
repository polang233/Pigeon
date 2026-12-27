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

// 同一件任务的次要信息标签同时只展开一个。
export function toggleSingleSection(expanded, key) {
  if (expanded.has(key)) { expanded.delete(key); return false; }
  const sep = String(key).lastIndexOf(':');
  if (sep > 0) {
    const prefix = String(key).slice(0, sep + 1);
    for (const k of [...expanded]) if (String(k).startsWith(prefix)) expanded.delete(k);
  }
  expanded.add(key);
  return true;
}

export function openSectionOf(expanded, id) {
  const prefix = id + ':';
  for (const k of expanded) if (String(k).startsWith(prefix)) return String(k).slice(prefix.length);
  return '';
}

// 预览超过 3 行或较长时才给展开按钮。
export function textWidth(s) {
  let n = 0;
  for (const c of String(s || '')) n += c.charCodeAt(0) > 0x2e7f ? 2 : 1;
  return n;
}
export function needsExpand(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  let visualLines = 0;
  for (const line of s.split('\n')) {
    visualLines += Math.max(1, Math.ceil(textWidth(line) / 68));
    if (visualLines > 3) return true;
  }
  return false;
}

// 展开时间线里的任务详情后，按相邻交接行的实际高度预留上下空间，保证前后各完整露出一行（首尾除外）。
export function alignTimelineDetail(stream, card, detail) {
  if (!stream || !card || !detail) return;
  const ev = card.closest?.('.tl-event');
  const findEvent = (node, prop) => {
    for (let cur = node?.[prop]; cur; cur = cur[prop]) {
      if (cur.classList?.contains('tl-event')) return cur;
    }
    return null;
  };
  const prevEv = findEvent(ev, 'previousElementSibling');
  const nextEv = findEvent(ev, 'nextElementSibling');
  const sr = stream.getBoundingClientRect();
  const cr = card.getBoundingClientRect();
  const dr = detail.getBoundingClientRect();
  const prevRow = prevEv && (prevEv.querySelector?.('.tl-row') || prevEv);
  const nextRow = nextEv && (nextEv.querySelector?.('.tl-row') || nextEv);
  const cap = Math.max(140, Math.floor(sr.height * 0.4));
  const topNeed = prevRow ? Math.min(cap, Math.max(40, Math.ceil(cr.top - prevRow.getBoundingClientRect().top) + 6)) : 8;
  const bottomNeed = nextRow ? Math.min(cap, Math.max(40, Math.ceil(nextRow.getBoundingClientRect().bottom - dr.bottom) + 6)) : 8;
  if (dr.bottom > sr.bottom - bottomNeed) {
    const need = dr.bottom - (sr.bottom - bottomNeed);
    const maxUp = Math.max(0, cr.top - (sr.top + topNeed));
    stream.scrollTop += maxUp >= need ? need : Math.min(need, Math.max(0, cr.top - sr.top - 8));
  } else if (cr.top < sr.top + topNeed) {
    const wantUp = (sr.top + topNeed) - cr.top;
    const roomBelow = Math.max(0, (sr.bottom - bottomNeed) - dr.bottom);
    stream.scrollTop -= Math.min(wantUp, roomBelow || wantUp);
  }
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

// 频道详情的文件变更摘要：外层只给数量，异常或并发归属说明只在展开文件变更时显示一句短话。
export function filesInfo(task, tasks) {
  if (task.verification) {
    return { verification: true, files: [], hasAny: true, shortNote: '', overlaps: new Map(), ids: new Set() };
  }
  const c = task.changes;
  if (!c) return { verification: false, files: [], hasAny: false, shortNote: '', overlaps: new Map(), ids: new Set() };
  const recorded = c.state !== 'unavailable';
  const files = recorded && Array.isArray(c.files) ? c.files.filter(validFile) : [];
  const partial = recorded && (c.state === 'partial' || (Array.isArray(c.files) && files.length !== c.files.length));
  const truncated = !!c.truncated;
  const { ids, overlaps } = changeOverlap(task, tasks || []);
  const sep = t('common.listSeparator');
  const notes = [];
  if (truncated) notes.push(t('chan.detail.filesNoteTruncated'));
  else if (partial) notes.push(t('chan.detail.filesNotePartial'));
  if (ids.size) notes.push(t('chan.detail.filesNoteOverlap', { ids: [...ids].join(sep) }));
  const hasAny = files.length > 0 || partial || truncated || ids.size > 0;
  return { verification: false, recorded, files, partial, truncated, ids, overlaps, shortNote: notes.join(' '), hasAny };
}
