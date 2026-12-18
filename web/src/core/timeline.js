// 参与者按 agent 汇总。交接核对设备和对话，图上的分支按任务分开。
import { AGENTS, LIVE } from './labels.js';

const ORDER = ['you', ...AGENTS];
const laneOrder = a => ORDER.includes(a) ? ORDER.indexOf(a) : ORDER.length;
const statusOf = task => {
  if (task.paused && ['asking', 'queued'].includes(task.state)) return 'held';
  if (task.state === 'asking') return 'ask';
  if (LIVE.includes(task.state)) return 'run';
  if (task.state === 'home') return 'ok';
  if (task.state === 'stopped') return 'stop';
  return task.state === 'lost' ? 'lost' : 'fail';
};

// 应用里按毫秒，演示里按 T 的位置（从新到旧）。
export const seqOf = (st, t, i) => t.created || st.T.length - i;
const pending = r => ['run', 'ask', 'held'].includes(r.status);
const sent = r => ['run', 'ok'].includes(r.status);
const placeholder = s => s.stub && !s.wireSession && s.id.startsWith(`${s.agent}@${s.dev}#`);
// 没有会话编号时，只有明确指向某一棒的记录才能认占位对话。
const sameEnd = (a, b, explicit = false) => a.agent === b.agent && a.dev === b.dev &&
  (a.id === b.id || (explicit && (placeholder(a) || placeholder(b))));

// 频道、列表和时间线共用。先解析整批任务，避免被分页、频道或折叠截断后改认另一棒。
export function taskRows(st) {
  const sessions = new Map(st.S.map(s => [s.id, s]));
  sessions.set('you', { id: 'you', agent: 'you', dev: st.home });
  const rows = [];
  st.T.forEach((task, index) => {
    const from = sessions.get(task.from), to = sessions.get(task.to);
    if (from && to) rows.push({ id: task.id, task, from, to, seq: seqOf(st, task, index), index, status: statusOf(task), track: 0 });
  });
  rows.sort((a, b) => a.seq - b.seq || b.index - a.index);
  const all = new Map(rows.map(r => [r.id, r])), byId = new Map(), chains = new Map();
  // 同一毫秒内的父子、重发可能以任意顺序到达。
  const visited = new Set();
  function add(row) {
    if (!row || visited.has(row.id)) return;
    visited.add(row.id);
    const { task, from, to } = row;
    for (const id of [task.retry_of, task.parent_id, task.reply_to, task.chain]) {
      const dep = all.get(id);
      if (dep?.seq === row.seq) add(dep);
    }
    const retry = byId.get(task.retry_of);
    const child = task.parent_id || (!task.reply_to && retry?.childOf);
    const ref = child || task.reply_to;
    const linked = byId.get(ref);
    row.chain = retry?.chain || linked?.chain || byId.get(task.chain)?.chain ||
      (task.chain && task.chain !== task.id ? task.chain : ref || task.retry_of || task.id);
    if (!chains.has(row.chain)) chains.set(row.chain, []);
    const earlier = chains.get(row.chain), root = byId.get(row.chain) || earlier[0];
    // 旧接力可只带 chain，末棒也可能直接指向链首。对话复用时不能猜最近一件。
    let parent = linked;
    if ((!ref && !task.retry_of && task.chain) ||
        (linked && !child && linked === root && !sameEnd(linked.to, from, true) && sameEnd(linked.from, to))) {
      const matches = earlier.filter(r => r.kind === 'dispatch' && sent(r) && !r.returned && sameEnd(r.to, from));
      parent = matches.length === 1 ? matches[0] : null;
    }
    const connects = parent && parent.kind === 'dispatch' && sameEnd(parent.to, from, parent === linked);
    const reversed = connects && (sameEnd(parent.from, to, !!ref) || sameEnd(root.from, to, !!ref));
    const reply = !child && (reversed || (!parent && (task.reply_to || (task.kind === '回信' && !task.why))));
    row.kind = reply ? 'reply' : 'dispatch';
    if (child) row.childOf = child;
    if (connects && sent(parent)) {
      row.parent = parent.id;
      if (sent(row)) {
        row.previous = parent.id;
        if (reply) parent.returned = true;
        else {
          row.relay = true;
          parent.branches = true;
          // parent_id 分出去的活交回本层。只有旧式转交才替代上一棒自己的回程。
          if (!child) parent.forwarded = to.agent;
        }
      }
    }
    earlier.push(row);
    byId.set(row.id, row);
  }
  rows.forEach(add);
  return byId;
}

export function timelineOf(st, channel, { now = Date.now(), all = taskRows(st) } = {}) {
  const ids = new Set(channel.tasks);
  const rows = [...all.values()].filter(r => ids.has(r.id));
  const liveByAgent = new Map();
  const held = new Set(st.Q?.filter(q => q.paused).map(q => q.band || q.id));
  for (const row of rows) {
    if (row.status === 'ask' && held.has(row.id)) row.status = 'held';
    if (row.status === 'run') {
      const n = liveByAgent.get(row.to.agent) || 0;
      row.track = n ? 1 : 0;
      liveByAgent.set(row.to.agent, n + 1);
    }
    if (row.forwarded && row.status === 'ok') row.status = 'relay';
  }

  const edges = [], replies = new Map();
  const end = (row, agent, port, track = 0, level = 0) => ({ row, agent, port, track, level });
  for (const row of rows) {
    const { id, from, to, chain, previous, track, kind, status } = row;
    const prior = ids.has(previous) && all.get(previous);
    const edge = {
      id, chain, kind: row.relay ? 'relay' : sent(row) ? kind : 'dispatch', color: from.agent,
      from: prior ? end(prior.id, from.agent, 'workEnd', prior.track) : end(id, from.agent, 'start'),
      to: end(id, to.agent, kind === 'reply' && status === 'ok' ? 'node' : 'workStart', track),
    };
    if (kind === 'reply' && status === 'ok' && prior && sameEnd(prior.from, to, true)) {
      replies.set(previous, edge);
      row.track = edge.to.track = all.get(prior.previous)?.track || 0;
    }
    edges.push(edge);
    if (!['ask', 'held'].includes(status) && !(kind === 'reply' && status === 'ok')) {
      edges.push({
        id, chain, kind: 'work', status, color: to.agent,
        from: end(id, to.agent, 'workStart', track),
        to: end(id, to.agent, status === 'run' ? 'now' : 'workEnd', track),
      });
    }
  }

  // 倒序接回程。子任务回到发件人后，父任务从最后一个汇合点继续往上交。
  const indexes = new Map(rows.map((r, i) => [r.id, i]));
  const tails = new Map();
  for (const row of [...rows].reverse()) {
    if (row.kind !== 'dispatch') continue;
    const { id, from, to, previous } = row;
    const tail = tails.get(id), prior = ids.has(previous) && all.get(previous);
    let reply = replies.get(id);
    if (reply && tail && indexes.get(tail.row) < indexes.get(reply.id)) reply.from = tail;
    if (!reply && row.status === 'ok' && !row.returned) {
      const start = tail || end(id, to.agent, 'workEnd');
      const finish = end(start.row, from.agent, 'return', prior?.track, start.level + 1);
      all.get(start.row).levels = finish.level;
      reply = { id, chain: row.chain, kind: 'reply', color: to.agent, from: start, to: finish };
      edges.push(reply);
    }
    if (row.childOf && prior && reply) {
      const last = tails.get(previous);
      if (!last || indexes.get(last.row) < indexes.get(reply.to.row)) tails.set(previous, reply.to);
    }
  }
  const participants = new Set(rows.flatMap(r => [r.from.agent, r.to.agent]));
  const lanes = [...participants].sort((a, b) => laneOrder(a) - laneOrder(b) || a.localeCompare(b))
    .map(agent => ({ agent, active: liveByAgent.get(agent) || 0 }));

  // 没有今天的任务时也保留最近一屏。折叠边界不切断可见任务的交接和回程。
  const today = new Date(now).toDateString();
  const finished = rows.filter(r => !pending(r));
  const recent = finished.slice(-10);
  const first = recent.find(r => !r.task.created || new Date(r.task.created).toDateString() === today);
  let stop = rows.findIndex(r => pending(r) || r === first);
  if (stop < 0) stop = rows.length - recent.length;
  for (let i = rows.length - 1; i >= stop; i--) stop = Math.min(stop, indexes.get(rows[i].parent) ?? stop);
  return { lanes, rows, edges, history: rows.slice(0, stop), running: lanes.reduce((n, l) => n + l.active, 0) };
}

// 一条派活只占用一条分支，从收到任务起，直到转交、交回或“现在”。
// 保留 timelineOf 的端点（设备和对话已核对过），只把隐含的回程也排进时间顺序。
function eventsOf(rows, edges) {
  const index = new Map(rows.map((r, i) => [r.id, i]));
  const returns = new Set(edges.filter(e => e.to.port === 'return').map(e => e.id));
  const entries = [], ends = new Map();
  for (const [i, row] of rows.entries()) {
    const parent = rows[index.get(row.parent)];
    const reply = row.kind === 'reply' && row.status === 'ok';
    // 旧接力的最后一棒有时直接回到最初的发件人，不能画成回到中间那一棒。
    const target = reply && parent && sameEnd(parent.from, row.to, true) && index.has(parent.previous)
      ? parent.previous : undefined;
    entries.push({ row, seq: row.seq, reply, source: parent?.id, target: reply ? target : row.id,
      order: reply ? -(index.get(parent?.id) ?? i) : i });
  }
  // 没有结束时间时，按回程的依赖排序。同一时刻先派再收、先收子任务再交回父任务。
  for (let i = rows.length - 1; i >= 0; --i) {
    const row = rows[i], { source } = entries[i];
    let seq = Math.max(row.seq, ends.get(row.id) || 0);
    if (returns.has(row.id)) {
      if (row.task.created && row.task.ended) seq = Math.max(seq, row.task.ended);
      entries.push({ row, seq, reply: true, back: true, source: row.id, target: source, order: -i });
    }
    if (source) ends.set(source, Math.max(ends.get(source) || 0, seq));
  }
  return entries;
}

// 列只留到这件活的最后一次交接，同会话的并发任务也各走一条线。
// 先找父节点两侧最近的空列，兄弟分支可以分别向左、向右展开。
// 普通任务保留六列。有明确父编号的任务额外预留四列，让并发的兄弟分支仍能接回主线。
const TRACKS = 6, CONNECTED_TRACKS = 10;
function nearest(used, parent, limit) {
  if (parent == null) {
    for (let i = 1; i < limit; i++) if (!used.has(i)) return i;
    return used.has(0) ? undefined : 0;
  }
  for (let distance = 1; distance <= limit; distance++) {
    for (const x of [parent + distance, parent - distance]) {
      if (x >= 0 && x < limit && !used.has(x)) return x;
    }
  }
}

export function timelineGraph(model, { expanded = false, notes = [] } = {}) {
  const rows = expanded ? model.rows : model.rows.slice(model.history.length);
  const events = eventsOf(rows, model.edges);
  for (const note of notes) events.push({ note, seq: note.seq, reply: false, order: rows.length });
  events.sort((a, b) => a.seq - b.seq || a.reply - b.reply || a.order - b.order);
  const last = new Map();
  for (const [index, event] of events.entries()) {
    if (event.source) last.set(event.source, index);
    if (event.target) last.set(event.target, index);
  }
  for (const row of rows) if (row.status === 'run') last.set(row.id, events.length);

  const active = new Map();
  const capacity = rows.some(row => row.parent) ? CONNECTED_TRACKS : TRACKS;
  let width = 0;
  for (const [index, event] of events.entries()) {
    const { row, reply, source, target } = event;
    event.before = [...active.values()];
    if (!row) continue;
    const used = new Set(event.before.map(t => t.column));
    const previous = active.get(source);
    // 独立派活从分支旁边起笔，不横穿别的任务。明确的交接只连对应的编号。
    const branch = reply && source ? previous?.column : nearest(used, previous?.column, previous || row.branches ? capacity : TRACKS);
    const parent = reply ? target : source;
    // 相邻列忙时只用半格，让发件点和经过这里的纵线有明确的间距。
    const start = branch == null || branch === 0 ? 0.55 : branch - (used.has(branch - 1) ? 0.55 : 1);
    // 旧式转交会释放中间一棒的列，回到链首时仍对准最初的发件点。
    const origin = previous?.origin ?? start;
    const trunk = parent ? active.get(parent)?.column : used.has(origin) ? start : origin;
    if (branch == null || trunk == null) {
      // 极端并发时最右侧留给单独的节点，照常显示收发双方，不叠画或串线。
      event.detached = true;
      event.from = event.to = capacity;
    } else {
      event.from = reply ? branch : trunk;
      event.to = reply ? trunk : branch;
    }
    width = Math.max(width, event.from, event.to);
    for (const tr of event.before) if (last.get(tr.row.id) === index) active.delete(tr.row.id);
    if (!reply && !event.detached && last.get(row.id) > index) active.set(row.id, { row, column: event.to, origin });
    event.after = [...active.values()];
  }
  return { events, width, live: [...active.values()] };
}
