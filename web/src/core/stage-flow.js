// 指挥台选中的一件协作。由时间线已核对的交接关系分组，不能靠“同一个人最近做的”推测两件任务的因果。
import { taskRows, timelineOf, timelineGraph } from './timeline.js';
import { by, isLead } from './names.js';
import { doingOf } from './channels.js';

export const pending = row => ['run', 'ask', 'held'].includes(row.status);
export const needsApproval = row => row.status === 'ask' || row.status === 'held';
const at = r => r.task.ended || r.seq;

// 总览按当前设备显示路径，只有点选头像或对话才收窄范围。
export function stageScope(st, sel) {
  if (!sel || sel.t === 'overview') return { t: 'overview', d: Object.keys(st.DEV)[st.ui?.stage?.page || 0] || st.home };
  if (sel.t !== 'session') return sel;
  const session = by(st, sel.id);
  if (!session) return { t: 'missing' };
  const { agent: a, dev: d } = session;
  if (session.stub || (!sel.detail && !session.parent && isLead(st, a, d))) return { t: 'agent', a, d };
  return { t: 'session', a, d, session };
}

export function matchesScope(scope, s) {
  if (scope.t === 'overview') return s.dev === scope.d;
  if (scope.t === 'you') return s.id === 'you';
  if (scope.session) return s.id === scope.session.id;
  return s.agent === scope.a && (!scope.d || s.dev === scope.d);
}

export function stageFlow(st, sel, choice = {}) {
  const scope = stageScope(st, sel);
  const all = taskRows(st), chains = new Map(), owner = new Map(), running = new Map();
  const held = new Set(st.Q?.filter(q => q.paused).map(q => q.band || q.id));
  const matches = s => matchesScope(scope, s);
  for (const row of all.values()) {
    if (row.status === 'ask' && held.has(row.id)) row.status = 'held';
    if (row.status === 'run' && row.task.state !== 'queued')
      running.set(row.to.id, (running.get(row.to.id) || 0) + 1);
    const retry = all.get(row.task.retry_of);
    const sameRoute = retry && retry.from.agent === row.from.agent && retry.to.agent === row.to.agent &&
      retry.from.dev === row.from.dev && retry.to.dev === row.to.dev;
    const root = owner.get(row.parent) || (sameRoute && owner.get(retry.id)) || row.id;
    owner.set(row.id, root);
    if (!chains.has(root)) chains.set(root, { id: root, rows: [], mine: [], active: [], updated: 0 });
    const chain = chains.get(root);
    chain.rows.push(row);
    if (matches(row.from) || matches(row.to)) chain.mine.push(row);
    if (pending(row)) chain.active.push(row);
    chain.updated = Math.max(chain.updated, at(row));
  }
  const related = [...chains.values()].filter(c => c.mine.length);
  // 先看仍在接力的任务，同等条件下优先展示有上下游的，再按更新时间排序。
  related.sort((a,b) => Number(!!b.active.length) - Number(!!a.active.length) ||
    (a.active.length && b.active.length ? Number(b.rows.length > 1) - Number(a.rows.length > 1) : 0) ||
    b.updated - a.updated);
  const chain = related.find(c => c.id === owner.get(choice.id || choice.chain)) || related[0];
  const active = [...all.values()].filter(pending);
  const result = { scope, related, chain, active, current: active.filter(r => matches(r.from) || matches(r.to)) };
  if (!chain) return result;
  const model = timelineOf(st, { tasks: chain.rows.map(r => r.id) }, { all });
  const graph = timelineGraph(model, { expanded: true });
  for (const row of chain.active) {
    if (row.parent && row.status === 'run') all.get(row.parent).awaiting = true;
    const s = row.to;
    if (row.status === 'run' && row.task.state !== 'queued' && running.get(s.id) === 1 && !s.stub && s.state === 'run')
      row.activity = doingOf(s);
  }
  const ordered = [...chain.active].reverse();
  const selected = chain.rows.find(r => r.id === choice.id);
  const step = selected || ordered.find(needsApproval) || ordered.find(r => matches(r.to)) ||
    ordered.find(r => matches(r.from)) || ordered[0] || graph.events.at(-1).row;
  const event = graph.events.find(e => e.row.id === step.id && e.reply === choice.reply) ||
    graph.events.findLast(e => e.row.id === step.id);
  return { ...result, graph, step, event };
}

// 计数单位是任务，不混用会话数或把显式回信再算成一件任务。
export function stageCounts(st, dev) {
  const groups = { ask: [], run: [], error: [], done: [] };
  for (const row of taskRows(st).values()) {
    if (row.from.dev !== dev && row.to.dev !== dev) continue;
    if (row.kind === 'reply' && row.status === 'ok') continue;
    const key = needsApproval(row) ? 'ask' : row.status === 'run' ? 'run'
      : ['fail','lost'].includes(row.status) ? 'error' : row.status === 'ok' && !row.forwarded ? 'done' : '';
    if (key) groups[key].push(row);
  }
  for (const list of Object.values(groups)) list.sort((a,b) => at(b) - at(a));
  return groups;
}
