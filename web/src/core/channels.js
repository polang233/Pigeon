// 频道（设计见 docs/CHANNELS.md）。纯逻辑，不碰 DOM（测试见 test/channels.test.mjs、test/conversation-channels.test.mjs）。
// 不存新数据，频道从任务记录推出来，有两种：
// - 对话频道（id 以 c: 开头）：发起的那条顶层对话。它派出的活、接活方再转派的活、它的子对话派的活都在里面，项目只是属性。
// - 目录频道（id 以 p: 开头）：你直接派的活，和没有会话号的记录。目录末段相同的算同一个项目（本机的 ~/Code/pigeon 和
//   Windows 上的 F:\Code\pigeon 是一个频道），任务归进干活那一方所在的频道。
// 手动拉进来的成员按频道记在 extra 里。
import { pathKey, pinRecipient, canResumeTask, resumableInChannel, sameSession } from './destination.js';
import { taskRows, seqOf } from './timeline.js';
import { AG, LIVE, isAcp, catText } from './labels.js';
import { by, leadSession, leadSessionFor, leadsOf, isLead, keyOf, isYou, canTake, customModelsOf } from './names.js';
import { t, tk, lazy, LANGS, table } from '../i18n.js';

// 目录的最后一段，Windows 路径也认
export const baseName = p => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
export const projectKey = p => baseName(p).toLowerCase();
export const chanIdOf = key => `p:${key}`;
// 只收文本的本机 Claude Code 没有工作目录。发件侧只记频道名，单独归档，不把它当成路径。
export function channelName(ch, home) {
  const name = ch?.conv ? ch.project.name : ch?.key ? ch.name : baseName(ch?.paths?.find(p => p.dev === home)?.path);
  return typeof name === 'string' && name && name !== '.' && name !== '..' &&
    !/[\\/\x00-\x1f\x7f]/.test(name) && name.length <= 255 ? name : '';
}
// 没有项目目录的任务放在这个频道里
export const LOOSE = chanIdOf('');

// 对话的目录：子对话跟着父对话
export function cwdOf(st, s) {
  let x = s;
  for (let i = 0; x && !x.cwd && x.parent && i < 6; i++) x = by(st, x.parent);
  return x?.cwd || '';
}
// 顶层对话：子对话算在父对话头上
export function topOf(st, s) {
  let x = s;
  for (let i = 0; x?.parent && i < 6; i++) x = by(st, x.parent) || x;
  return x;
}

const isReply = task => !task.parent_id && task.kind === '回信' && !task.why;

// 一件任务归哪个频道：看干活的那一方。发件的是 Pigeon 或指挥，就看收件的；收件的是 Pigeon 或指挥（比如回信），就看发件的
export function workerOf(st, t) {
  const f = by(st, t.from), to = by(st, t.to);
  const boss = s => {
    if (!s || s.id === 'you') return true;
    const top = topOf(st, s);
    return isLead(st, top.agent, top.dev);
  };
  if (isReply(t)) return f;
  if (boss(f)) return to;
  if (boss(to)) return f;
  return to;
}
// 一件任务在哪个目录：干活那一方的目录；它没有目录（比如经 pigeon run 新开、对话列表里没有的占位对话），就用另一头的
function taskPlace(st, t, worker) {
  if (t.imageCheck) return { cwd: '' };
  // 子任务可以在单独的工作目录里执行，接力仍归原任务的频道。保留实际目录供详情使用。
  if (t.parent_id) {
    const visited = new Set([t.id]);
    let root = t;
    while (root.parent_id && !visited.has(root.parent_id)) {
      const parent = st.T.find(x => x.id === root.parent_id);
      if (!parent) break;
      visited.add(parent.id);
      root = parent;
    }
    if (root !== t) {
      const place = endpointPlace(st, root, workerOf(st, root));
      if (place.cwd) return place;
    }
  }
  return endpointPlace(st, t, worker);
}
function endpointPlace(st, t, worker) {
  // 会话后来可能切换目录，以这一件派活记录的端点为准。
  const other = by(st, worker?.id === t.from ? t.to : t.from);
  for (const s of [worker, other]) {
    if (!s || s.id === 'you') continue;
    const cwd = (s.id === t.from ? t.fromCwd : t.toCwd) || cwdOf(st, s);
    if (cwd) return { dev: s.dev, cwd };
  }
  return { cwd: '' };
}
export const taskCwd = (st, t) => taskPlace(st, t, workerOf(st, t)).cwd;

/* ---------- 对话频道 ---------- */
// 没有会话号的占位对话（adapt.js 给的编号是“agent@设备#…”）认不出是哪一条，不能当频道
const known = s => !!s && s.id !== 'you' && !s.relay && !(s.stub && !s.wireSession && s.id.startsWith(`${s.agent}@${s.dev}#`));
export const convIdOf = s => `c:${s.dev}/${s.agent}/${s.wireSession || s.id}`;
// 在对话频道里派活时交给应用的对话编号。只供归类，发件人仍是你。编号的格式和应用、插件核对的一致
export function originOfChan(st, ch) {
  const s = ch?.conv && topOf(st, by(st, ch.conv)), session = known(s) ? s.wireSession || s.id : '';
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(session) ? { loft: s.dev, agent: s.agent, session, root: session } : null;
}
const fresh = t => t.kind === '新开对话' || t.kind === 'new';

// 每件任务由哪条顶层对话发起：Map(任务编号 → 对话 id)，认不出的是空串。
// 沿父任务、回信、重发和链首往上找到最早那一件，看它的发件人。发件的对话若是别的对话派活时新开的，再往上归。
// 你在对话频道里派的活记着频道的对话（conv）。没记的跟着收件的对话走，那条对话自己没有发起过活时留在目录频道。
export function originsOf(st) {
  const tasks = new Map(st.T.map(t => [t.id, t])), opened = new Map(), out = new Map(), first = new Map();
  const top = id => { const s = id && id !== 'you' && by(st, id), x = s && topOf(st, s); return known(x) ? x.id : ''; };
  const up = t => [t.parent_id, t.reply_to, t.retry_of, t.chain].map(id => id !== t.id && tasks.get(id)).find(Boolean);
  const rootTask = t => {
    const seen = new Set([t]);
    for (let p; (p = up(t)) && !seen.has(p); t = p) seen.add(p);
    return t;
  };
  for (const t of st.T) first.set(t.id, rootTask(t));
  // 同一条对话只可能新开一次。T 从新到旧，留最早的
  for (const t of st.T) if (fresh(t) && top(t.to) && top(t.to) !== top(t.from)) opened.set(top(t.to), t);
  const starters = new Set(st.T.filter(t => first.get(t.id) === t && t.from !== 'you' && !isReply(t)).map(t => top(t.from)));
  const conv = (t, seen) => {
    const r = first.get(t.id);
    if (out.has(r.id)) return out.get(r.id);
    let id = top(r.conv);
    if (!id && r.from === 'you') id = starters.has(top(r.to)) ? top(r.to) : '';
    else {
      id ||= top(isReply(r) ? r.to : r.from) || (isReply(r) ? top(r.from) : '');
      const by0 = opened.get(id);
      if (by0 && !seen.has(id) && first.get(by0.id) !== r) id = conv(by0, new Set([...seen, id])) || id;
    }
    out.set(r.id, id);
    return id;
  };
  for (const t of st.T) out.set(t.id, conv(t, new Set()));
  return out;
}
const sentFolder = (st, task) => task.via === 'ssh' ? st.ui?.chan?.taskFolders?.[task.id] : undefined;
const folderOf = (st, t) => sentFolder(st, t) ?? (t.channel || t.project || taskCwd(st, t));
export function taskChan(st, t, origins = originsOf(st)) {
  const s = origins.get(t.id) && by(st, origins.get(t.id));
  return s ? convIdOf(s) : chanIdOf(projectKey(folderOf(st, t)));
}

export { seqOf };
// 现在发一条留言该排在哪：比所有已有的都靠后
export const seqNow = (st, now) => (st.mode === 'live' ? now : st.T.length + 0.5);

// 全部频道，最近有动静的在前。extra：{ 频道 id: [手动拉进来的对话 id] }
// 每个：{ id, key, name, paths: [{ dev, path }], lead（指挥那个对话的 id，你当指挥是 'you'）, members（不含指挥）, tasks, waiting, running, live（在路上的活）, last,
//   boss（这个频道里最近一次派活的是谁：对话 id，你派的是 'you'；没派过活就是 lead） }
// 有活在路上的排最前面
export function channelsOf(st, extra = {}) {
  const map = new Map(), origins = originsOf(st), LS = leadsOf(st), L = leadSession(st);
  const isLeadSess = s => !!s && s.id !== 'you' && isLead(st, s.agent, s.dev);
  const leadIds = LS.map(l => leadSessionFor(st, l)?.id).filter(Boolean);
  const get = (key, path) => {
    const id = chanIdOf(key);
    if (!map.has(id)) map.set(id, { id, key, name: key ? baseName(path) : t('chan.noProject'), paths: [], lead: isYou(st) ? 'you' : L?.id || '', leadAgent: LS[0] || null, leads: [...leadIds], recentLead: '', recentLeadAt: -Infinity, members: [], tasks: [], waiting: 0, running: 0, live: 0, last: 0, boss: '', bossAt: -Infinity });
    return map.get(id);
  };
  const join = (c, s) => {
    if (!s || s.id === 'you' || s.relay) return;
    s = topOf(st, s);
    if ((s === L && !c.conv) || c.leads.includes(s.id) || c.members.includes(s.id)) return;
    c.members.push(s.id);
  };
  const addPath = (c, s) => { const p = cwdOf(st, s); if (p && !c.paths.some(x => x.dev === s.dev && pathKey(x.path) === pathKey(p))) c.paths.push({ dev: s.dev, path: p }); };
  // 对话频道：指挥和发起人就是那条对话。收件人仍按每个目标自己的设备和完整目录核对，频道的 key 不参与
  const convOf = s => {
    const id = convIdOf(s);
    if (!map.has(id)) {
      map.set(id, { id, key: id, conv: s.id, name: s.title, project: null, places: [], paths: [], lead: s.id, leadAgent: { agent: s.agent, dev: s.dev }, leads: [s.id],
        recentLead: '', recentLeadAt: -Infinity, members: [], tasks: [], waiting: 0, running: 0, live: 0, last: 0, boss: s.id, bossAt: Infinity });
      addPath(map.get(id), s);
    }
    return map.get(id);
  };
  // 别的对话派活时开出来的对话算在那条对话的频道里，不再另立目录频道
  const hired = new Set();
  for (const t of st.T) if (origins.get(t.id)) { const s = by(st, t.to); if (s && fresh(t)) hired.add(topOf(st, s).id); }
  for (const s of st.S) {
    if (s.parent || s.relay || !s.cwd || hired.has(s.id)) continue;
    const c = get(projectKey(s.cwd), s.cwd);
    addPath(c, s);
    if (isLeadSess(s)) { if (!c.leads.includes(s.id)) c.leads.push(s.id); }
    else join(c, s);
  }
  st.T.forEach((t, i) => {
    const owner = by(st, origins.get(t.id)), w = owner ? by(st, isReply(t) ? t.from : t.to) : workerOf(st, t);
    const place = owner ? endpointPlace(st, t, w) : taskPlace(st, t, w);
    const location = sentFolder(st, t) ?? (t.channel || t.project || place.cwd);
    const c = owner ? convOf(owner) : get(projectKey(location), location);
    if (place.cwd && (owner || !t.channel || projectKey(place.cwd) === c.key)) addPath(c, place);
    if (owner && (t.project || place.cwd)) c.places.push(t.project || place.cwd);
    c.tasks.push(t.id);
    const seq = seqOf(st, t, i);
    c.last = Math.max(c.last, seq);
    // 回信（kind 回信、没有 why）是接活的那方发回来的，不算派活
    if (!isReply(t)) {
      const f = by(st, t.from);
      if (f) {
        // 旧任务中的发件会话可能只记了编号。它仍然可以被明确选中，但不会自动跨项目续聊。
        if (st.mode === 'live' && !cwdOf(st, f)) join(c, f);
        const fid = f.id === 'you' ? 'you' : topOf(st, f).id;
        if (seq > c.bossAt) { c.boss = fid; c.bossAt = seq; }
        // 多个指挥时：记下这个频道里最近派过活的那个指挥
        if (!owner && fid !== 'you' && isLeadSess(topOf(st, f)) && seq > c.recentLeadAt) {
          c.recentLead = fid; c.recentLeadAt = seq;
          if (!c.leads.includes(fid)) c.leads.unshift(fid);
        }
      }
    }
    join(c, w);
    if (t.state === 'asking') c.waiting++;
    if (LIVE.includes(t.state)) c.live++;
  });
  if (st.SETUP?.capabilities?.projectChannels) {
    for (const path of st.ui?.chan?.folders || []) addPath(get(projectKey(path), path), { dev: st.home, cwd: path });
  }
  for (const [id, ids] of Object.entries(extra)) {
    const c = map.get(id);
    if (c) ids.forEach(sid => join(c, by(st, sid)));
  }
  // 转派等你点头的那几件，算在发起转派的那个对话所在的频道
  for (const q of st.Q) {
    if (q.kind === 'cross' || (q.band && st.T.some(t => t.id === q.band))) continue;
    const s = by(st, q.from.session), top = s && topOf(st, s);
    const c = s && (map.get(convIdOf(top)) || map.get(chanIdOf(projectKey(cwdOf(st, s)))));
    if (c) c.waiting++;
  }
  const canStartLoose = (st.CONN[st.home] || []).some(c => c.a === 'claude' && canTake(c)) ||
    Object.keys(st.DEV).some(d => st.DEV[d].link === 'ssh' && st.DEV[d].online !== false && (st.CONN[d] || []).some(canTake));
  if (canStartLoose) get('', '');
  const out = [...map.values()].filter(c => c.key || c.tasks.length || canStartLoose);
  out.forEach(c => {
    // 项目：派活时记下的仓库根，多数决定；没记仓库根的子目录并到同一条对话用过的上级目录。都没有才看对话自己的目录
    if (c.conv) {
      const n = new Map();
      const above = p => c.places.reduce((a, q) => (pathKey(p).startsWith(pathKey(q) + '/') && q.length < a.length ? q : a), p);
      for (const p of c.places.map(above)) { const k = projectKey(p), x = n.get(k) || { key: k, name: baseName(p), n: 0 }; x.n++; n.set(k, x); }
      const best = [...n.values()].sort((a, b) => b.n - a.n)[0], cwd = cwdOf(st, by(st, c.conv));
      c.project = best ? { key: best.key, name: best.name } : { key: projectKey(cwd), name: baseName(cwd) };
      delete c.places;
    } else c.project = { key: c.key, name: c.key ? c.name : '' };
    if (!c.conv && !isYou(st) && c.recentLead) c.lead = c.recentLead;
    c.paths.sort((a, b) => (b.dev === st.home) - (a.dev === st.home) || a.dev.localeCompare(b.dev) || a.path.localeCompare(b.path));
    c.boss ||= c.lead;
    delete c.bossAt; delete c.recentLeadAt;
    const seenRun = new Set([...c.members, ...(c.lead && c.lead !== 'you' ? [c.lead] : []), ...c.leads]);
    c.running = [...seenRun].filter(id => by(st, id)?.state === 'run').length;
  });
  return out.sort((a, b) => (b.live > 0) - (a.live > 0) || b.last - a.last || a.name.localeCompare(b.name));
}

/* ---------- 频道顶上的“现在” ---------- */
// 这一场协作里谁在做什么：按发起人分组，每组下面是它派出去的活。都在命令行里跑，这里是人能看到的地方。
// 只放还没收尾的组：有活在路上或等你确认；都交回了以后，发起人还在接着做、或者刚交回不久（RECENT），也留着
export const RECENT = 15 * 60e3;
// 每件活在哪一步：排队、在做（送出、送达都算，对方在干活）、等你放行、已交回、没做完。fail 再分 why：没发出、没回音、出错
const PHASE = { asking: 'ask', queued: 'queue', flying: 'run', delivered: 'run', home: 'back' };
const FAIL = lazy({ refused: tk('task.refused'), lost: tk('task.lost'), failed: tk('task.failed') });
const MAX_ROWS = 8;
// trail：{ 编号: { steps } }，有就拿最后一步当“在做什么”
// 返回一组组：{ boss, rows: [{ t, w, phase, why?, doing, sub? }], going, back, done, lastBack, at }。
// 接活的又往下派了活（Claude → Codex → DSH），下一层那组挂在派给它的那一行的 sub 上，不单独成组
export function boardOf(st, ch, { now = Date.now(), trail = {} } = {}) {
  if (!ch) return [];
  const ids = new Set(ch.tasks), groups = new Map(), workers = new Map();
  for (const row of taskRows(st).values()) {
    const { task: t } = row;
    if (!ids.has(t.id) || (row.kind === 'reply' && t.state === 'home')) continue;
    const f = by(st, t.from), boss = f && f.id !== 'you' ? topOf(st, f) : null;
    // 同一个会话可能同时接几件活。按父任务分组，旧数据只在先前有唯一在途任务时推断。
    let parent = row.parent;
    if (!parent && !t.parent_id && !t.reply_to && !t.chain && !t.retry_of) parent = workers.get(t.from);
    const key = parent ? `parent:${parent}` : `boss:${boss?.id || 'you'}`;
    if (!groups.has(key)) groups.set(key, { key, boss, parent, tasks: [] });
    groups.get(key).tasks.push(t);
    if (row.status === 'run' && row.kind === 'dispatch') workers.set(t.to, workers.has(t.to) ? null : t.id);
  }
  const order = (a, b) => (a.created || 0) - (b.created || 0) || st.T.indexOf(b) - st.T.indexOf(a);
  const built = [];
  for (const g of groups.values()) {
    const open = g.tasks.filter(t => t.state === 'asking' || LIVE.includes(t.state)).sort(order);
    // 交回了的：应用里看它什么时候交回的；演示里没有时间，只在这组还有活在路上时带上
    const recent = t => (t.ended ? now - t.ended < RECENT : st.mode !== 'live' && open.length > 0);
    const fresh = g.tasks.filter(t => !open.includes(t) && recent(t)).sort(order);
    if (!open.length && !fresh.length) continue;
    // 在路上的一件都不能少；交回了的只留最近几件
    const keep = fresh.slice(-Math.max(2, MAX_ROWS - open.length));
    const rows = [...open, ...keep].sort(order).map(task => {
      const w = by(st, task.to), steps = trail[task.id]?.steps || [], last = steps[steps.length - 1];
      const phase = PHASE[task.state] || 'fail';
      const doing = phase === 'run' ? (last ? last.text : task.doing || (w && w.state === 'run' ? doingOf(w) : '') || '') : phase === 'fail' ? task.error || '' : '';
      return { t: task, w, phase, ...(phase === 'fail' ? { why: FAIL[task.state] || t('chan.phase.fail') } : {}), doing: String(doing).replace(/\s+/g, ' ').trim() };
    });
    const back = rows.filter(r => r.phase === 'back');
    built.push({ key: g.key, parent: g.parent, boss: g.boss, rows, going: open.length, back: back.length, done: !open.length,
      lastBack: back.length ? back[back.length - 1] : null, at: Math.max(...g.tasks.map(t => t.created || 0)) });
  }
  const nested = new Set(), visible = new Map();
  for (const g of built) for (const r of g.rows) visible.set(r.t.id, r);
  for (const g of built) {
    const parent = visible.get(g.parent);
    if (parent) { parent.sub = g; nested.add(g); }
  }
  return built.filter(g => !nested.has(g)).sort((a, b) => (a.done - b.done) || b.at - a.at);
}
// 发起人那一行写什么：在执行、在等几件、收到谁的结果在接着做
// 对话在做什么：Claude Code 报来的是工具名（Bash、mcp__xx__yy）时换成“在跑命令”“在用 yy”这种
const TOOL = lazy({
  Bash: tk('chan.tool.bash'), Read: tk('chan.tool.read'), Edit: tk('chan.tool.edit'), Write: tk('chan.tool.write'),
  Grep: tk('chan.tool.grep'), Glob: tk('chan.tool.glob'), Agent: tk('chan.tool.agent'), Task: tk('chan.tool.agent'),
  WebFetch: tk('chan.tool.webFetch'), WebSearch: tk('chan.tool.webSearch'),
});
export function doingOf(s) {
  const n = String(s?.note || '').trim();
  if (!n || LANGS.some(lang => n === table(lang)['state.run'])) return '';
  if (TOOL[n]) return TOOL[n];
  if (/^mcp__/.test(n)) return t('chan.tool.using', { name: n.split('__').pop().replace(/_/g, ' ') });
  return n;
}
export function bossLine(st, g) {
  const s = g.boss, run = s && s.state === 'run', note = doingOf(s);
  const name = r => (r.w ? AG[r.w.agent].name : '');
  if (!s) return g.going ? t('chan.boss.waitingForReturn', { n: g.going }) : t('chan.now.roundReturned');
  if (s.state === 'wait') return t('chan.boss.awaitingYou');
  if (run && g.lastBack) return [t('chan.boss.received', { name: name(g.lastBack) }), note].filter(Boolean).join(' · ');
  if (run) return [t('chan.boss.executing'), note, g.going ? t('chan.boss.stillOut', { n: g.going }) : ''].filter(Boolean).join(' · ');
  if (g.going) return t('chan.boss.waitingForTasks', { n: g.going });
  return t('chan.boss.roundDone');
}

// 实时交接状态条：列出当前还在做（排队、发送中、已送达、待放行）的任务，以及刚交回（recentMs 内）的任务。
// 明确指出“谁在做、在做什么、做完后发回给谁”。ch 为 null 时汇总全部频道。
export function activeRelaysOf(st, { ch = null, trail = {}, now = Date.now(), recentMs = 8000 } = {}) {
  const ids = ch ? new Set(ch.tasks) : null;
  const rows = [];
  st.T.forEach((task, i) => {
    if (ids && !ids.has(task.id)) return;
    if (isReply(task)) return;
    const isLive = task.state === 'asking' || LIVE.includes(task.state);
    const isRecentBack = task.state === 'home' && !!task.ended && now - task.ended < recentMs;
    if (!isLive && !isRecentBack) return;
    const worker = by(st, task.to);
    const from = by(st, task.from);
    const boss = from && from.id !== 'you' ? (topOf(st, from) || from) : null;
    const phase = PHASE[task.state] || 'run';
    const steps = trail[task.id]?.steps || [];
    const last = steps[steps.length - 1];
    const doing = phase === 'run'
      ? (last ? last.text : task.doing || (worker && worker.state === 'run' ? doingOf(worker) : '') || '')
      : phase === 'queue'
        ? t('task.queued')
        : phase === 'ask'
          ? t('task.asking')
          : '';
    rows.push({
      t: task,
      worker,
      boss,
      phase,
      doing: String(doing).replace(/\s+/g, ' ').trim(),
      at: task.created || i,
    });
  });
  return rows.sort((a, b) => ((a.phase === 'back') - (b.phase === 'back')) || (b.at - a.at));
}

export const chanById = (st, id, extra) => channelsOf(st, extra).find(c => c.id === id) || null;

// 一个频道里的消息，从旧到新。kind：task 派活、reply 回信、note 留言。
// 派活取回了回信的，回信紧跟在它后面（thread 指回那件派活）；本来就是回信的任务（kind 回信、没有 why）单独算一条回信
export function streamOf(st, ch, notes = []) {
  const ids = new Set(ch.tasks), out = [];
  st.T.forEach((t, i) => {
    if (!ids.has(t.id)) return;
    const seq = seqOf(st, t, i);
    if (isReply(t) && t.state === 'home') { out.push({ kind: 'reply', id: t.id, t, seq, from: t.from, own: true }); return; }
    out.push({ kind: 'task', id: t.id, t, seq });
    if (t.reply && !t.separateReply && t.state === 'home') out.push({ kind: 'reply', id: `${t.id}:r`, t, seq: seq + 0.01, from: t.to, thread: t.id });
  });
  for (const n of notes) out.push({ kind: 'note', id: n.id, seq: n.seq, text: n.text, time: n.time });
  return out.sort((a, b) => a.seq - b.seq);
}

// 未读：回信算，派活和留言不算（是你或指挥自己发的）
export const replyCount = msgs => msgs.filter(m => m.kind === 'reply').length;

const connOf = (st, s) => s && st.CONN?.[s.dev]?.find(c => c.a === s.agent);
// 旧演示中的远程 Cursor 对话经 Codex 中继，不是本机的 ACP 单轮任务。
export function singleTurn(st, s) {
  if (!s) return false;
  if (st.DEV[s.dev]?.link === 'ssh') return true;
  if (s.agent === 'opencode' || (s.agent === 'claude' && s.acpResume === true)) return !canResumeTask(st, s.session && s.acpResume === true ? sameSession(st, s) : s);
  return !!s.noResume || s.agent === 'claude' || (isAcp(s.agent) && s.dev === st.home) || s.agent === 'minimax' || !!connOf(st, s)?.singleTurn;
}
// “本机单次”一类说明只对本机成立，SSH 设备上的一律写新开对话
const newLabel = (st, a, dev) => t(st.DEV[dev]?.link === 'ssh' ? 'common.newSession' : a === 'claude' ? 'agents.claude.once' : isAcp(a) ? 'agents.acp.once' : 'common.newSession');
const asNew = (st, m) => ({ ...m, session: '', sub: newLabel(st, m.agent, m.dev), fresh: true });

// 每个收件人单独带 order，随频道草稿保留。已有会话、DSH、Claude 和 ACP 都不接受模型参数。
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export function channelOrder(st, target) {
  const { agent, dev, order } = target, conn = connOf(st, target);
  if (st.DEV[dev]?.link === 'ssh') return null;
  if (!canTake(conn) || (!target.fresh && target.session && !singleTurn(st, target))) return null;
  if (agent !== 'codex' && (dev !== st.home || !['antigravity', 'minimax'].includes(agent))) return null;
  const model = (order?.model ?? conn.model ?? '').trim();
  const list = st.MODELS?.[agent] || [];
  const models = new Map(list.map(([id, , label]) => [id, label || id]));
  const groups = agent === 'codex' && st.MAGPIE?.on ? st.MAGPIE.groups.map(([id]) => id) : [];
  for (const id of [...customModelsOf(st, agent, dev), ...groups, conn.model, model]) {
    if (id && !models.has(id)) models.set(id, id);
  }
  // 只列接收端公布的档位。CODEXM 还保留了通用模型表没有的 none / minimal。
  const known = list.find(([id]) => id === model);
  const codex = agent === 'codex' && st.CODEXM?.find(x => x.slug === model);
  const advertised = codex?.efforts ?? (known?.[1] || '').split(' ');
  const tunable = agent !== 'minimax' && !model.startsWith('group/');
  const levels = tunable ? EFFORTS.filter(e => advertised.includes(e)) : [];
  const saved = model === (conn.model || '') && tunable ? conn.think : '';
  const fallback = levels.includes(saved) || (!known && !codex && EFFORTS.includes(saved)) ? saved : '';
  const effort = levels.includes(order?.effort) ? order.effort : fallback;
  return { models, model, effort, steps: levels.length && !fallback ? ['', ...levels] : levels };
}

export function channelParams(st, target) {
  const choice = channelOrder(st, target);
  return { ...(choice?.model ? { model: choice.model } : {}), ...(choice?.effort ? { effort: choice.effort } : {}) };
}

// 全局指挥可能正好在另一个项目里，不能把它的会话当作本项目的默认工作目录。
function belongs(st, ch, s) {
  if (st.mode !== 'live' || !ch?.id || !s) return true;
  if (st.ui?.chan?.extra?.[ch.id]?.includes(s.id)) return true;
  const path = cwdOf(st, s);
  return !path ? !ch.key : (ch.paths || []).some(p => p.dev === s.dev && pathKey(p.path) === pathKey(path));
}

// @ 的候选：先是频道里的对话（发给它），再是能接活、还不在频道里的 agent（新开一个对话）。q 是 @ 后面打的字
export function mentionsOf(st, ch, q = '') {
  const out = [], seen = new Set();
  for (const id of [ch.lead, ...(ch.leads || []), ...ch.members]) {
    if (!id || id === 'you' || seen.has(id)) continue;
    seen.add(id);
    const s = by(st, id);
    if (!s || s.relay || st.DEV[s.dev]?.link === 'ssh' || !canTake(connOf(st, s))) continue;
    const resume = s.agent === 'opencode' || (s.agent === 'claude' && s.acpResume === true);
    if (resume) {
      if (!resumableInChannel(st, ch, s)) continue;
    } else {
      if (singleTurn(st, s)) continue;
      // 历史只能补出缺失的目录。已知的当前位置不属于这个项目时，不能从旧任务串过去。
      if (!belongs(st, ch, s) && (cwdOf(st, s) || !(ch.tasks || []).some(id => {
        const task = st.T.find(x => x.id === id);
        return task?.from === s.id || task?.to === s.id;
      }))) continue;
    }
    const sub = resume ? [catText('chan.opencode.resume', '续聊'), s.title, s.wireSession || s.id, s.cwd].join(' · ') : s.title;
    out.push({ k: keyOf(s), session: s.id, agent: s.agent, dev: s.dev, label: AG[s.agent].name, sub, lead: isLead(st, s.agent, s.dev), fresh: false,
      ...(resume ? { acpResume:true, cwd:s.cwd } : {}) });
  }
  for (const d of Object.keys(st.DEV)) for (const c of st.CONN[d] || []) {
    const ssh = st.DEV[d].link === 'ssh';
    if (!canTake(c) || (ssh && st.DEV[d].online === false) || (c.a === 'claude' && d !== st.home && !ssh)) continue;
    const sub = st.mode === 'live' && c.a === 'opencode' ? t('common.newSession') : newLabel(st, c.a, d);
    out.push({ k: `${c.a}@${d}`, session: '', agent: c.a, dev: d, label: AG[c.a].name, sub, lead: false, fresh: true });
  }
  const w = q.trim().toLowerCase();
  const candidates = out.map(m => pinRecipient(st, ch, m));
  if (!w) return candidates;
  return candidates.filter(m => [m.label, m.sub, AG[m.agent].name, st.DEV[m.dev]?.name || ''].some(x => String(x).toLowerCase().includes(w)));
}

// 输入框里光标前面是不是正在打一个 @：返回 { at: @ 的位置, q: 后面打的字 }，不是返回 null
export function mentionAt(text, caret) {
  const before = text.slice(0, caret), i = before.lastIndexOf('@');
  if (i < 0) return null;
  if (i > 0 && /[\w@]/.test(before[i - 1])) return null; // 邮箱这种不算
  const q = before.slice(i + 1);
  if (/\s/.test(q) || q.length > 16) return null;
  return { at: i, q };
}

// 发出去交给谁：选了 @ 的就是那几个；一个都没选就交给指挥（多个指挥时交给本频道最近派过活的，没有就第一个；没有 agent 指挥时返回空，要 @ 一个）
// 同一设备上的新对话可以分别发到不同目录。已有对话以它的真实端点去重。
export const recipientId = m => JSON.stringify([m.k, m.endpoint || m.session || '', m.fresh ? m.destinationId || '' : '']);
export function targetsOf(st, ch, picks) {
  if (picks.length) {
    const renew = m => !m.endpoint && !m.acpResume && !(st.mode === 'live' && m.agent === 'opencode' && m.session)
      && singleTurn(st, m) && (!m.fresh || m.session);
    return picks.some(renew) ? picks.map(m => renew(m) ? asNew(st, m) : m) : picks;
  }
  const locked = st.ui?.chan?.draftTargets?.[ch.id];
  if (locked) return locked;
  if (st.ui?.chan?.requirePick?.[ch.id] || st.ui?.chan?.unchecked?.[ch.id]?.size) return [];
  const s = ch.lead && ch.lead !== 'you' ? by(st, ch.lead) : null;
  // 只接了 MCP 的指挥能派活，但不能默认把频道消息交给它。
  const lead = s || ch.leadAgent;
  if ((lead?.agent === 'claude' || isAcp(lead?.agent)) && (lead.dev !== st.home || !canTake(connOf(st, lead)))) return [];
  if (s) {
    const target = { k: keyOf(s), session: s.id, agent: s.agent, dev: s.dev, label: AG[s.agent].name, sub: s.title, lead: true, fresh: false };
    // 对话频道的指挥就是那一条对话，不会错投到同名目录里的另一条
    const ambiguous = !ch.conv && (ch.paths || []).filter(p => p.dev === s.dev).length > 1;
    const fresh = s.agent === 'opencode' || s.acpResume === true || singleTurn(st, s) || !belongs(st, ch, s) || ambiguous;
    return [pinRecipient(st, ch, fresh ? asNew(st, target) : target)];
  }
  const la = ch.leadAgent;
  if (la && !isYou(st) && AG[la.agent]) return [pinRecipient(st, ch, { k: `${la.agent}@${la.dev}`, session: '', agent: la.agent, dev: la.dev, label: AG[la.agent].name, sub: newLabel(st, la.agent, la.dev), lead: true, fresh: true })];
  return [];
}

// 输入框要不要换成草稿，换成什么（null 是不动）：输入法正在组合时不动；只在新挂上（fresh）、草稿被明确清掉（cleared）时换，
// 平时打字两边本来就一样，每次重画都去比会把组合中的字盖掉
export const draftSync = ({ value, draft, fresh = false, cleared = false, composing = false }) => !composing && (fresh || cleared) && value !== draft ? draft : null;
// 发完要不要清输入框：框里还是发出去的那段字才清，发的时候又改过的留着
export const clearsSent = (value, text) => !!text && String(value).trim() === text;

// 一次发给几个对象之后：results 和 targets（点发出那一刻抄下的那份）一一对应。没发出的（failed、offline、no_target）记进 bad；
// 太久没回、不知道发没发出的（unknown）记进 unsure，不算发出了。
// “交给”里去掉发出了的（和接不了活被跳过的），只剩 bad 和 unsure；都发出了才清输入框
const NOT_SENT = ['failed', 'offline', 'no_target'];
export function afterSend(picks, targets, results) {
  const bad = targets.filter((m, i) => !results[i] || NOT_SENT.includes(results[i].result));
  const unsure = targets.filter((m, i) => results[i]?.result === 'unknown');
  // 停止等待并不撤销发单。显式保留目标（包括默认指挥），核对前不能再次发出。
  const remaining = picks.filter(p => !targets.includes(p) || bad.includes(p));
  for (const p of unsure) remaining.push({ ...p, uncertain:true });
  return { bad, unsure, picks: remaining, clear: !bad.length && !unsure.length };
}
