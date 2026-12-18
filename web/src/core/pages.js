// 指挥台一台设备一页：页上有哪些节点、谁连谁、连线上在发生什么、头像该做什么动作。纯函数，不碰 DOM。
// 节点：kind 是 lead（指挥）、you（你自己当指挥）、agent、group（收起的设备卡片）；from 是它挂在哪个节点下（-1 是中心）；ids 是它的对话。
import { AG, agentName, LIVE } from './labels.js';
import { by, canTake, kids, worst, isYou, leadDev, leadSession, leadSessionFor, leadsOf, allLeadSessions, devName } from './names.js';

// 一组对话连同它们拆出的子对话
export const family = (st, ss) => ss.flatMap(s => [s.id, ...kids(st, s).map(k => k.id)]);

// 某个指挥在它那台上的全部对话（不含子对话），最近派过活的排第一
export function leadSessionsFor(st, l) {
  const first = leadSessionFor(st, l);
  // 命令行收件可以只有占位记录。保留连线端点，但不把它推断成指挥发件的会话。
  const others = st.S.filter(s => s !== first && s.agent === l.agent && s.dev === l.dev && !s.parent);
  return first ? [first, ...others] : others;
}
// 所有指挥的全部对话（不含子对话）；只有一个指挥时和之前完全一致
export function leadSessions(st) {
  return allLeadSessions(st);
}

// 一台设备那一页。st.ui.open[设备] 为真时，那台远程设备在指挥那页上是展开的
// 没有有效的 agent 指挥时这一页中心画 Pigeon；多个指挥时全部排在最左列，各自派出去的活连在自己身上
export function devicePage(st, d) {
  const LS = leadsOf(st).filter(l => st.DEV[l.dev] && AG[l.agent]);
  const you = LS.length === 0, LD = you ? st.home : LS[0].dev, D = st.DEV[d], here = d === LD, nodes = [], at = {};
  const localLeads = LS.filter(l => l.dev === d), localLeadSet = new Set(localLeads.map(l => l.agent));
  const L0 = here ? localLeads[0] || null : null;
  const LA = L0 ? L0.agent : null, L = L0 ? leadSessionFor(st, L0) : null;
  const add = n => nodes.push(n) - 1;
  const sess = (dv, a) => st.S.filter(s => s.dev === dv && s.agent === a && !s.parent);
  const on = (st.CONN[d] || []).filter(c => c.on), gate = on.find(c => c.role === 'gate');
  // 其余指挥也是根节点（from: -2），不从第一个指挥拉结构线。
  if (here && localLeads.length > 1) {
    for (const extra of localLeads.slice(1)) {
      const es = leadSessionFor(st, extra);
      at[extra.agent] = add({ kind: 'lead', key: `lead:${extra.agent}`, a: extra.agent, dev: d, label: agentName(extra.agent), ids: family(st, leadSessionsFor(st, extra)), from: -2, sel: es ? { t: 'session', id: es.id } : { t: 'agent', a: extra.agent, d } });
    }
  }
  const root = -1;
  for (const c of on.filter(c => c.role !== 'via')) {
    if (here && localLeadSet.has(c.a)) continue; // 指挥只画一次
    at[c.a] = add({ kind: 'agent', key: `a:${c.a}`, a: c.a, dev: d, label: agentName(c.a), ids: family(st, sess(d, c.a)), from: root, gate: c.role === 'gate', link: here ? '' : D.link, sel: { t: 'agent', a: c.a, d } });
  }
  for (const c of on.filter(c => c.role === 'via'))
    add({ kind: 'agent', key: `v:${c.a}`, via: gate ? gate.a : '', a: c.a, dev: d, label: agentName(c.a), ids: family(st, sess(d, c.a)), from: gate ? at[gate.a] : root, sel: { t: 'agent', a: c.a, d } });
  // 别的设备：经 Codex 连的，线从本机的 Codex 出去；SSH 从指挥直接出去。默认收成一张卡片
  if (here) for (const od of Object.keys(st.DEV)) if (od !== d) {
    const R = st.DEV[od], ron = (st.CONN[od] || []).filter(c => c.on), from = R.link === 'codex' && at.codex != null ? at.codex : -1;
    if (!st.ui.open[od]) { add({ kind: 'group', key: `g:${od}`, dev: od, label: devName(st, od), link: R.link, from, ids: family(st, st.S.filter(s => s.dev === od && !s.parent)), agents: ron.map(c => c.a), go: od }); continue; }
    const rg = ron.find(c => c.role === 'gate'), rat = {};
    for (const c of ron.filter(c => c.role !== 'via'))
      rat[c.a] = add({ kind: 'agent', key: `r:${od}:${c.a}`, a: c.a, dev: od, label: agentName(c.a), ids: family(st, sess(od, c.a)), from, gate: c.role === 'gate', link: R.link, remoteOf: od, sel: { t: 'agent', a: c.a, d: od } });
    for (const c of ron.filter(c => c.role === 'via'))
      add({ kind: 'agent', key: `r:${od}:${c.a}`, via: rg ? rg.a : '', a: c.a, dev: od, label: agentName(c.a), ids: family(st, sess(od, c.a)), from: rg ? rat[rg.a] : from, remoteOf: od, sel: { t: 'agent', a: c.a, d: od } });
  }
  const H = st.DEV[LD] || { link: 'local' }, hon = (st.CONN[LD] || []).filter(c => c.on).map(c => c.a);
  const hostLeads = LS.filter(l => l.dev === LD).map(l => l.agent);
  const center = !here
    ? { kind: 'group', host: true, key: 'host', dev: LD, label: devName(st, LD), link: H.link, go: LD, via: D.link === 'codex' && hon.includes('codex') ? 'codex' : '',
      ids: family(st, st.S.filter(s => s.dev === LD && !s.parent)), agents: hostLeads.length ? [...hostLeads, ...hon.filter(a => !hostLeads.includes(a))] : hon }
    : you || !LA ? { kind: 'you', key: 'you', a: 'you', dev: LD, label: AG.you.name, ids: [], sel: { t: 'you' } }
    : { kind: 'lead', key: 'lead', a: LA, dev: LD, label: agentName(LA), ids: family(st, leadSessionsFor(st, L0)), sel: L ? { t: 'session', id: L.id } : { t: 'agent', a: LA, d: LD } };
  return { key: d, os: D.os, title: devName(st, d), nodes, center };
}
export const pagesOf = st => Object.keys(st.DEV).map(d => devicePage(st, d));

// 一个节点的状态：等你 > 出错 > 在干活 > 刚完成 > 空闲
// 指挥也一样，它的几个对话里有一个在等你，它就是在等你
export const stateOf = (st, n) => n.kind === 'you' ? 'idle' : worst(n.ids.map(id => by(st, id)));
// 第 k 个节点连同挂在它下面的全部节点的对话
export const deepIds = (p, k) => [...p.nodes[k].ids, ...p.nodes.flatMap((o, j) => o.from === k ? deepIds(p, j) : [])];
export const parentOf = (p, k) => p.nodes[k].from < 0 ? p.center : p.nodes[p.nodes[k].from];
// 一个对话画在这一页的哪个节点上：0 是中心，k + 1 是第 k 个节点，-1 是不在这一页
export function nodeOf(p, id) {
  if ((p.center.ids || []).includes(id)) return 0;
  const k = p.nodes.findIndex(n => n.ids.includes(id));
  return k >= 0 ? k + 1 : -1;
}
// 从节点 j 往上一直走到它所在树的根：[j, 它挂在谁下面, …, 根]（0 是中心，peer lead 的 from 是 -2，到它自己就停）
const upTo0 = (p, j) => {
  const out = [j];
  while (j > 0) {
    const f = p.nodes[j - 1].from;
    if (f === -2) break;
    j = f + 1;
    out.push(j);
  }
  return out;
};
// 一件任务在这一页上走的路线。
// 指挥派给自己树下节点的活照旧画在结构边上，返回 null；
// 多个指挥时，一个指挥派给另一个指挥（或其树下节点，如本机 Codex 带的远程卡片）的活画成整条路线，
// 从发信方一路连到收信方，保证 hops 至少有两跳（起点和终点不同）；
// 别的 agent 发的：没有 agent 指挥时经过 Pigeon，有指挥时两个 agent 直接连，不经指挥（发给中心指挥时直接连到中心）。
// hops 是依次经过的节点编号，peer 是直连那一跳在 hops 里的起点（没有是 -1）
export function routeOf(st, p, t) {
  const a = nodeOf(p, t.from), b = nodeOf(p, t.to);
  if (a < 0 || b < 0 || a === b) return null;
  const aIsLead = a === 0 || p.nodes[a - 1].from === -2;
  const ub = upTo0(p, b);
  // 指挥（中心或其他指挥）派给自己树下的节点：走结构边
  if (aIsLead) {
    if (ub.includes(a)) return null;
    // 目标是中心（0）直接连过去；否则若目标挂在中心树下，去掉末尾的 0 不绕经过另一个指挥
    const tail = b === 0 ? [0] : ub[ub.length - 1] === 0 ? ub.slice(0, -1).reverse() : ub.slice().reverse();
    return tail.length ? { hops: [a, ...tail], peer: -1 } : null;
  }
  const ua = upTo0(p, a), top = ua.find(x => ub.includes(x));
  if (top === undefined) {
    const tail = b === 0 ? [0] : ub[ub.length - 1] === 0 ? ub.slice(0, -1).reverse() : ub.slice().reverse();
    return tail.length ? { hops: [a, ...tail], peer: 0 } : null;
  }
  const up = ua.slice(0, ua.indexOf(top) + 1), down = ub.slice(0, ub.indexOf(top)).reverse();
  if (top === 0 && p.center.kind !== 'you' && down.length > 0 && up.length > 1) {
    const hops = [...up.slice(0, -1), ...down];
    return { hops, peer: up.length - 2 };
  }
  const hops = [...up, ...down];
  return hops.length >= 2 ? { hops, peer: -1 } : null;
}
// 这一页上要整条画出来的路线：在送的（live）和停在半路等你确认的（wait）。a 是发信方，鸽子跟它的颜色
export function routesOf(st, p) {
  const out = [];
  for (const t of st.T) {
    const s = t.state === 'asking' ? 'wait' : LIVE.includes(t.state) ? 'live' : '';
    if (!s) continue;
    const r = routeOf(st, p, t);
    if (r) out.push({ ...r, t: t.id, st: s, a: by(st, t.from).agent, b: by(st, t.to).agent });
  }
  return out;
}
// 连到第 k 个节点的那段线上在发生什么：wait 停在跨设备那一段等你确认，live 往外送，back 回信往回走；a 是鸽子的颜色跟谁。
// 整条画成路线的任务（routesOf）不算在这里，鸽子沿着路线飞
export function edgeOf(st, p, k) {
  const n = p.nodes[k];
  if (n.from === -2) return { st: '' };
  const ids = deepIds(p, k), crossing = n.dev !== parentOf(p, k).dev;
  const own = t => !routeOf(st, p, t);
  const t = st.T.find(t => t.state === 'asking' && ids.includes(t.to) && own(t));
  if (t && crossing) return { st: 'wait', a: by(st, t.from).agent };
  const f = st.T.find(t => LIVE.includes(t.state) && ids.includes(t.to) && own(t));
  if (f) return { st: 'live', a: by(st, f.from).agent };
  const done = ids.map(id => by(st, id)).find(s => s.state === 'done');
  if (done) return { st: 'back', a: done.agent };
  return { st: '' };
}

// 这个节点的对话派出去、还没交回的活，按接活的 agent 归：[{ a, n }]。头像下面标“等 Antigravity”，回信到了就没了
// 你自己当指挥时（中心是“你”）算你发的。titles 是那几件的标题，悬停时列出来
export function waitingOn(st, n) {
  if (!n || n.kind === 'group') return [];
  const mine = n.kind === 'you' ? id => id === 'you' : id => (n.ids || []).includes(id);
  const out = new Map();
  for (const t of st.T) {
    if (!LIVE.includes(t.state) || !mine(t.from)) continue;
    const b = by(st, t.to);
    if (!b || mine(b.id)) continue;
    const x = out.get(b.agent) || { a: b.agent, n: 0, titles: [] };
    x.n++; x.titles.push(t.title);
    out.set(b.agent, x);
  }
  return [...out.values()];
}

// 正在用的模型和思考强度：在干活的那个对话的，没有就第一个对话的，再没有就接入里配的默认
export function modelOf(st, n) {
  if (n.kind === 'group' || n.kind === 'you') return null;
  const ss = n.ids.map(id => by(st, id)), s = ss.find(x => x.state === 'run') || ss[0];
  if (s) return { m: s.model, t: s.think, run: s.state === 'run' };
  const c = (st.CONN[n.dev] || []).find(x => x.a === n.a);
  return c && c.model ? { m: c.model, t: c.think, run: false } : null;
}

// 在做什么（契约里的 activity）→ 头像的动作（照 clawd-tank 的十个动作）。reading 没有专门的动作，用最近的“在想”；testing 用“搭建”
const POSE = { thinking: 'working-thinking', reading: 'working-thinking', typing: 'working-typing', building: 'working-building', testing: 'working-building', delegating: 'working-conducting', waiting: 'notification' };
// 头像此刻该做什么动作：等你提醒、出错挠头、完成开心、空闲发呆、还没对话睡觉；在干活时按 activity 挑。
// delegating：指挥是指挥的动作，别的 agent 有子代理在跑时杂耍
export function poseOf(st, n, s) {
  const ss = n.ids.map(id => by(st, id));
  if (s === 'wait') return 'notification';
  if (s === 'error') return 'working-confused';
  if (s === 'done') return 'happy';
  if (s === 'idle') return ss.length ? 'idle-living' : 'sleeping';
  const r = ss.find(x => x.state === 'run');
  if (!r) return 'working-typing';
  if (r.activity === 'delegating' && n.kind !== 'lead' && kids(st, r).some(k => k.state === 'run')) return 'working-juggling';
  return POSE[r.activity] || 'working-typing';
}

// 这一页算谁的对话：指挥那台收成的卡片不算，所以别的设备那页的“等你”和轮播只算这台自己的
export const pageSessions = (st, p) => [...new Set([p.center, ...p.nodes].filter(n => !n.host).flatMap(n => n.ids))].map(id => by(st, id));
// 底部轮播：这一页上正在发生的事，at 是对应的节点（1 起，0 是中心）
export function events(st, p) {
  const where = id => p.nodes.findIndex(n => n.ids.includes(id)) + 1;
  return st.T.filter(t => ['asking', ...LIVE, 'home'].includes(t.state)).map(t => ({ t, at: where(t.to) > 0 ? where(t.to) : where(t.from) })).filter(e => e.at > 0);
}

// 只在聚焦某个非指挥时展示它实际接好的发件入口。权限仍由服务端裁决。
export function outboundPolicy(st, agent, dev) {
  if (dev !== st.home) return '';
  const c = st.CONN[dev]?.find(c => c.a === agent);
  if (!c?.on || !c.how?.includes('mcp') || c.out !== 'yes') return '';
  const f = [...(st.AGS?.list || []), ...(st.AGS?.custom || [])].find(f => f.a === agent);
  if (!f?.added) return '';
  if (f.prefs?.send === 'no') return 'no';
  if (!f.seen) return 'unverified';
  if (f.prefs?.send === 'yes' || st.RULES2?.find(x=>x.id==='relay')?.on === false) return 'yes';
  return 'ask';
}

// 页面树里的 from 仅表示设备拓扑。实际派活的起点来自纸条，尤其不能把第二位指挥的回信算给第一位。
export function stageRoutes(st, p, focus = -1, trace = [], event = null) {
  const nodes = [p.center, ...p.nodes], where = new Map();
  nodes.forEach((n, i) => { for (const id of n.ids) where.set(id, i); });
  if (p.center.kind === 'you') where.set('you', 0);
  const edges = [], used = new Set(), busy = new Set();
  const push = (a, b, state, task, hops = [a, b]) => {
    const key = a + ':' + b + (state === 'wait' ? ':wait' : '');
    if (used.has(key) || a === b) return;
    used.add(key);
    edges.push({ a, b, hops, state, task: task?.id, from: by(st, task?.from)?.agent || nodes[a].a || 'unknown', to: by(st, task?.to)?.agent || nodes[b].a || 'unknown' });
  };
  const recent = [], live = [], path = [], selected = event?.row.id;
  const traced = new Map(trace.map(row => [row.id, row]));
  for (const task of st.T) {
    const a = where.get(task.from), b = where.get(task.to), row = traced.get(task.id);
    const current = selected === task.id;
    if (a == null || b == null || a === b || (!current && (row?.kind === 'reply' || task.kind === '回信'))) continue;
    if (task.state !== 'asking' && !LIVE.includes(task.state) && task.state !== 'home') continue;
    const hops = routeOf(st, p, task)?.hops || upTo0(p, b).reverse();
    const route = hops[0] === a ? hops : [a, b];
    const state = task.state === 'home' ? 'recent' : task.state === 'asking' ? 'wait' : task.state === 'queued' ? 'queued' : 'live';
    const entry = { a, b, state, task, route };
    // 同一对 agent 可能在同时执行多件事。先选当前步骤、再选同一条路径，最后才是其他任务。
    if (current) path.unshift(entry);
    else if (row) path.push(entry);
    else (state === 'recent' ? recent : live).push(entry);
  }
  const lead = nodes[focus]?.kind === 'lead' || nodes[focus]?.kind === 'you';
  const chosen = path[0]?.task.id === selected ? path[0] : null;
  for (const { a, b, state, task, route } of [...path, ...live, ...recent]) {
    const current = task.id === selected;
    if (!current && chosen && ((a === chosen.a && b === chosen.b) || (a === chosen.b && b === chosen.a))) continue;
    if (state === 'recent' && !traced.has(task.id) && ((focus >= 0 && busy.has(b)) || (!lead && focus >= 0 && focus !== a && focus !== b))) continue;
    // 只有时间线合成的原路回信要反转。独立的回信纸条已记录真正的发件人。
    if (current && event.back && state === 'recent') {
      push(b, a, 'return', { ...task, from: task.to, to: task.from }, [...route].reverse());
    } else {
      push(a, b, state, task, route);
    }
    busy.add(b);
  }
  // 总览中每位指挥都有自己的可派发线。A 在忙不影响 B 向同一接收方派活。
  // 区分可派发与实际已发出。同一对端点的真实记录优先，远端保持原设备桥接。
  if (!st.paused?.all && !st.paused?.dev?.[st.home]) {
    const canReceive = new Set((st.CONN[st.home] || []).filter(canTake).map(c => c.a));
    nodes.forEach((source, a) => {
      if (focus >= 0 && focus !== a) return;
      if (source.dev !== st.home) return;
      if (!['lead','you'].includes(source.kind) &&
          (focus !== a || !['ask','yes'].includes(outboundPolicy(st,source.a,source.dev)))) return;
      nodes.forEach((n, b) => {
        if (n.kind === 'group' || n.dev !== st.home || n.via || n.a === source.a || !canReceive.has(n.a)) return;
        if (edges.some(e => (e.a === a && e.b === b) || (e.state === 'return' && e.a === b && e.b === a))) return;
        push(a, b, 'available');
      });
    });
  }
  p.nodes.forEach((n, k) => {
    if (n.from === -2 || (!n.link && !n.via)) return;
    const a = n.from + 1, b = k + 1;
    if (!edges.some(e => e.hops.some((h, i) => (h === a && e.hops[i + 1] === b) || (h === b && e.hops[i + 1] === a)))) push(a, b, 'bridge');
  });
  // 同一个接收方的多条线在头像边缘各占一个入口，焦点线最后画。
  const incoming = new Map();
  for (const edge of edges) {
    if (!incoming.has(edge.b)) incoming.set(edge.b, []);
    incoming.get(edge.b).push(edge);
  }
  for (const set of incoming.values()) {
    set.sort((x,y) => x.a - y.a);
    set.forEach((e, i) => {
      e.lane = set.length === 1 ? 0 : (2*i / (set.length-1) - 1);
    });
  }
  const order = e => e.task && e.task === selected ? 4 : traced.has(e.task) ? 3 :
    ['available','bridge'].includes(e.state) ? 0 : e.state === 'recent' ? 1 : 2;
  return edges.sort((x,y) => order(x) - order(y));
}
