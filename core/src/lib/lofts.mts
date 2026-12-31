// 设备（电脑）和上面的对话。本机现读 sqlite，远程的来自上一次经中继站刷新的缓存（数据目录的 lofts.json）。
import path from 'node:path';
import { aliasOf } from './acp-resume.mjs';
import { t as tr } from './i18n.mjs';
import {
  loftsFile, readJson, readJsonStrict, backupBad, writeJsonAtomic, withLockSync, LockBusy,
  LOCAL, LOCAL_NAME, waitIfStorageMovingSync, followMovedDir, readMovedMarker, ensureDataDir, isBand, isPeer,
} from './common.mjs';
import { listThreads, listProjects, searchThreads, getThread } from './codex-state.mjs';
import { DSH, AGY, dshSessions, agySessions, agyHub, agyCliSessions } from './agents.mjs';
import { recent, getNote } from './journal.mjs';
import { isAcp } from './acp-agents.mjs';
import { isRunId, readRunMeta, runOfThread } from './proc.mjs';

import type { AgentSession } from './agents.mjs';
import type { DiskNote } from './journal.mjs';
import type { Thread } from './codex-state.mjs';
import type { RemoteHello } from './remote.mjs';

export type LoftProject = { id?: string; name?: string; path?: string };
export type LoftSession = Partial<Omit<AgentSession, 'agent'>> & { agent?: string; relay?: boolean; projectId?: string };
export type Loft = {
  id?: string; name?: string; online?: boolean; sessions?: LoftSession[]; projects?: LoftProject[];
  via?: 'ssh'; os?: RemoteHello['os'] | 'unix'; agents?: RemoteHello['agents']; checked?: number; error?: string;
};
export type LoftCache = { version?: number; updated?: number; remoteUpdated?: number; lofts: Loft[] };
type Relays = string | string[];
type LoftOptions = { relays?: Relays; remote?: Loft[] | null; peers?: ((old: Loft[]) => Loft[]) | null };
type Candidate = { id?: string; name?: string; title?: string };
type Ambiguous = { error: string; id?: never; name?: never; sessions?: never; projects?: never };
export type Target = {
  loft?: string; loft_name?: string; session?: string; title: string; cwd: string; via?: 'cli' | 'app'; agent?: string;
  approval?: string; rollout?: string; archived?: boolean; source?: string;
};
export type TargetResult = { ok: true; target: Target; ambiguousDevice?: never }
  | { ok: false; error: string; notFound?: true; ambiguousDevice?: true; candidates?: Candidate[] };
export type ProjectResult = { ok: true; project: LoftProject | null } | { ok: false; error: string };

// 本机 DSH、Antigravity 的对话。正有消息在等它回的标成在干活（它们没有 hook 告诉 Pigeon）
export function otherSessions({ limit = 15, agy }: { limit?: number; agy?: AgentSession[] } = {}) {
  const busy = new Set(recent(50).filter(n => ['flying', 'delivered'].includes(n.state!) && n.to && n.to!.session).map(n => n.to!.session));
  const mark: (s: AgentSession) => AgentSession = s => (busy.has(s.id) ? { ...s, state: 'run' } : s);
  let out: AgentSession[] = [];
  try { out = out.concat(dshSessions({ limit })); } catch {}
  try { out = out.concat(agy ?? agySessions(agyHub(), { limit })); } catch {}
  try { out = out.concat(agyCliSessions({ limit })); } catch {}
  return out.map(mark);
}

export function readLofts(file = loftsFile()): LoftCache {
  const j = readJson(file, null) as Partial<LoftCache> | null;
  if (!j || !Array.isArray(j.lofts)) return { version: 1, updated: 0, lofts: [] };
  return j as LoftCache;
}

// relays：现在在用的中继站对话 id（一个或几个），在对话列表里标出来
export function localLoft(relays: Relays = [], agy?: AgentSession[]): { loft: Loft; error: string } {
  const isRelay = new Set(([] as (string | undefined)[]).concat(relays || []).filter(Boolean));
  const t = listThreads({ limit: 40 });
  return {
    loft: {
      id: LOCAL, name: LOCAL_NAME, online: true,
      sessions: [...t.rows.map(r => ({ id: r.id, agent: 'codex', title: r.title, cwd: r.cwd, updated: r.updated, relay: isRelay.has(r.id) })), ...otherSessions({ agy })],
      projects: listProjects(),
    },
    error: t.ok ? '' : t.error,
  };
}

// remote 只换经中继站读到的那些；peers 只换经 SSH 直连的那些，两边互不影响
const merge = (old: LoftCache, loft: Loft, remote?: Loft[] | null, peers: Loft[] | null = null) => {
  const kept = old.lofts.filter(l => l.id !== LOCAL);
  const out: LoftCache = { version: 1, updated: Date.now(), lofts: [loft, ...(remote || kept.filter(l => !isPeer(l.id))), ...(peers || kept.filter(l => isPeer(l.id)))] };
  if (remote) out.remoteUpdated = Date.now();
  else if (old.remoteUpdated) out.remoteUpdated = old.remoteUpdated;
  return out;
};
// 只读：本机部分现读，远程部分用缓存，不写文件
export function buildLofts({ relays = [], agy }: Pick<LoftOptions, 'relays'> & { agy?: AgentSession[] } = {}, file = loftsFile()) {
  const { loft, error } = localLoft(relays, agy);
  return { lofts: merge(readLofts(file), loft, null), error };
}
// 写缓存：本机部分每次重建，远程部分用传进来的（没传就沿用旧缓存）。
// 读旧缓存和写回放在同一把锁里，免得刷新远程和别处顺手更新本机时互相盖掉
// peers：(原来的 SSH 设备) => 新的 SSH 设备，在锁里算
export function saveLofts({ relays = [], remote = null, peers = null }: LoftOptions = {}, file: string | null = null): { lofts: LoftCache; error: string } {
  const dynamic = !file;
  const { loft, error } = localLoft(relays);
  const resolveTarget = () => {
    if (dynamic) return loftsFile();
    const movedDir = followMovedDir(path.dirname(file));
    return path.join(movedDir, path.basename(file));
  };
  // 锁一时拿不到不让命令崩掉：这次只用内存里的结果，说一声没存上（刚经中继站读回来的远程列表也一样，别为存不上丢掉）；
  // 别的错误（磁盘满、没权限、坏文件留不了底）照样报出来
  let out, err = '';
  try {
    for (let attempt = 0; attempt <= 5; attempt++) {
      waitIfStorageMovingSync();
      const target = path.resolve(resolveTarget());
      const targetDir = path.dirname(target);
      ensureDataDir(targetDir);
      const step = withLockSync(target, () => {
        if (dynamic) {
          if (path.resolve(loftsFile()) !== target) return { __retryMoved: true };
        } else {
          const moved = readMovedMarker(targetDir);
          if (moved && path.resolve(moved.to) !== targetDir) return { __retryMoved: true };
        }
        ensureDataDir(targetDir);
        // 缓存坏了先改名留底（远程部分要经中继站才能重建，别直接盖掉）；这会儿读不了就不写
        const r = readJsonStrict(target);
        if (r.io) throw new Error('读不了设备缓存，这次没有写入：' + r.error);
        if (r.bad && !backupBad(target)) throw new Error('设备缓存坏了，也没能改名留底，这次没有写入');
        const old = readLofts(target);
        const o = merge(old, loft, remote, peers && peers(old.lofts.filter(l => isPeer(l.id)))); writeJsonAtomic(target, o); return { __ok: true, value: o };
      });
      if (step && step.__retryMoved) {
        if (attempt === 5) throw new Error('数据目录连续变更，未能写入设备缓存。');
        continue;
      }
      out = step.value;
      break;
    }
  } catch (e) { if (!(e instanceof LockBusy) && !remote) throw e; out = merge(readLofts(resolveTarget()), loft, remote); err = '设备缓存没存上：' + (e as Error).message; }
  return { lofts: out!, error: [error, err].filter(Boolean).join('；') };
}

export function findLoft(lofts: Loft[], term: unknown): Loft | Ambiguous | null {
  const t = String(term || '').trim().toLowerCase();
  if (!t || t === LOCAL || t === LOCAL_NAME.toLowerCase()) return lofts.find(l => l?.id === LOCAL) || { id: LOCAL, name: LOCAL_NAME, sessions: [], projects: [] };
  return matchDevice(lofts.filter(l => l?.id !== LOCAL), term);
}

// 完整编号优先。名称和编号尾段一起匹配，同一台只计一次。
export function matchDevice<T extends Candidate>(devices: T[], term: unknown): T | Ambiguous | null {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return null;
  const valid = devices.filter((d): d is T & { id: string } => typeof d?.id === 'string' && !!d.id.trim());
  const exact = valid.find(d => d.id.toLowerCase() === t);
  if (exact) return exact;
  const hits = valid.filter(d => (typeof d.name === 'string' && d.name.toLowerCase() === t) || d.id.toLowerCase().endsWith(t));
  if (hits.length > 1) return { error: tr('cli.remote.device.ambiguous', { term, ids: hits.map(d => d.id).join(', ') }) };
  return hits[0] || null;
}

const pick = <T extends Candidate,>(cands: T[], term: string, key: 'title' | 'name' = 'title') => {
  const exact = cands.filter(c => c.id === term || (c[key] || '') === term || (c.name || '') === term);
  if (exact.length) return exact;
  const pre = cands.filter(c => term.length >= 6 && c.id!.startsWith(term));
  if (pre.length) return pre;
  return cands.filter(c => (c[key] || '').includes(term));
};

// 任务记录里的那条对话：to 里有对话 id 才算，标题用 Pigeon 记下的（new 时给的 --title）
const targetOfNote: (n: DiskNote) => Target = n => ({
  loft: n.to!.loft, loft_name: n.to!.loft_name || '', session: n.to!.session, title: n.to!.title || '',
  cwd: n.to!.cwd || (n.track && n.track.cwd) || '',
  ...(n.to!.agent && n.to!.agent !== 'codex' ? { agent: n.to!.agent } : {}),
  ...(n.track && (n.track.method === 'agycli' || n.track.method === 'agy') ? { via: n.track.method === 'agycli' ? 'cli' : 'app' } : {}),
});
// 用任务记录里的对话 id 再走一遍正常的解析（拿到归档、权限这些）；对方的列表里找不到时就照记录发
function resolveFromNote(n: DiskNote, lofts: Loft[]): TargetResult {
  const spec = n.to!.loft && n.to!.loft !== LOCAL ? `${n.to!.session}@${n.to!.loft}` : n.to!.session;
  const r = resolveTarget(spec, lofts, { noJournal: true });
  if (r.ambiguousDevice) return r;
  if (r.ok) return { ok: true, target: { ...r.target, title: n.to!.title || r.target.title } };
  return { ok: true, target: targetOfNote(n) };
}
// 这条对话是 Pigeon 开的：开的时候给的标题（pigeon new 的 --title，或 pigeon run 的 --title）。
// 本机新开、run 开的对话在 Codex 那边没有名字，标题是任务说明的第一行，几件都一样，所以先看 Pigeon 自己记下的
export function pigeonTitleOf(session?: string) {
  if (!session) return '';
  const n = recent(500).find(x => x.kind === 'new' && x.to && x.to.session === session && x.to.title);
  if (n) return n.to!.title!;
  const r = runOfThread(session);
  return r && r.title ? r.title : '';
}
// Pigeon 新开对话时给的标题（--title）：对方那边的标题可能是它自己起的，按这个找
function findByPigeonTitle(who: string) {
  const ns = recent(500).filter(n => n.kind === 'new' && n.to && n.to!.session && n.to!.title && !isAcp(n.to!.agent));
  const exact = ns.filter(n => n.to!.title === who);
  const hit = exact.length ? exact : who.length >= 2 ? ns.filter(n => n.to!.title!.includes(who)) : [];
  const bySession = new Map(hit.map(n => [n.to!.session, n]));
  return [...bySession.values()];
}

// 解析 --to：<对话id|标题|任务编号>[@<设备名或id>]
// 返回 { ok, target? , error?, candidates? }
// target = { loft, loft_name, session, title, cwd, approval?, rollout? }
export function resolveTarget(spec: unknown, lofts = readLofts().lofts, { noJournal = false } = {}): TargetResult {
  const s = String(spec || '').trim();
  if (!s) return { ok: false, error: '缺少收件人：用 --to <对话id、标题或任务编号>，远程写成 <对话>@<设备>' };
  // pigeon run 的任务号（pg-…）：接着那件活开的 Codex 对话说
  if (!noJournal && isRunId(s)) {
    const m = readRunMeta(s);
    if (!m) return { ok: false, notFound: true, error: tr('cli.send.noRun', { id: s }) };
    if (!m.thread) return { ok: false, error: tr(m.temp ? 'cli.send.runTemp' : 'cli.send.runNoThread', { id: s }) };
    const r = resolveTarget(m.thread, lofts, { noJournal: true });
    if (r.ok) return { ok: true, target: { ...r.target, title: m.title || r.target.title } };
    return { ok: false, notFound: true, error: tr('cli.send.runThreadGone', { id: s }) };
  }
  // 任务编号（b-…）：接着那件活所在的对话说
  if (!noJournal && isBand(s)) {
    const n = getNote(s);
    if (!n) return { ok: false, notFound: true, error: `任务记录里没有 ${s}。` };
    if (isPeer(n.to?.loft)) return { ok: false, error: tr('cli.remote.single') };
    if (n.to?.agent === 'opencode' && aliasOf(n)) return { ok:true, target:targetOfNote(n) };
    if (isAcp(n.to?.agent)) return { ok: false, error: tr('cli.acp.single', { agent: n.to!.agent }) };
    if (n.to?.agent === 'minimax') return { ok: false, error: 'MiniMax 只接单次文本任务。请用 pigeon new --agent minimax 发新任务。' };
    if (!n.to || !n.to!.session) return { ok: false, error: `${s} 还没拿到对话 id（可能还在开对话，或者没发出去）。稍等再发，或者先 pigeon read ${s} 看看。` };
    return resolveFromNote(n, lofts);
  }
  const at = s.lastIndexOf('@');
  const who = at > 0 ? s.slice(0, at).trim() : s;
  const where = at > 0 ? s.slice(at + 1).trim() : '';

  if (where) {
    const loft = findLoft(lofts, where);
    if (loft?.error) return { ok: false, ambiguousDevice: true, error: loft.error };
    if (!loft) return { ok: false, notFound: true, error: `没找到设备「${where}」。先跑 pigeon lofts 看看有哪些；远程设备要先 pigeon lofts --refresh` };
    if (isPeer(loft.id)) return { ok: false, error: tr('cli.remote.single') };
    if (loft.id !== LOCAL) {
      const c = pick(loft.sessions || [], who);
      if (c.length > 1) return { ok: false, error: `「${who}」在 ${loft.name} 上对上了 ${c.length} 条对话，请用对话 id`, candidates: c };
      if (c.length === 1) return { ok: true, target: { loft: loft.id, loft_name: loft.name, session: c[0].id, title: c[0].title || '', cwd: c[0].cwd || '' } };
      // 缓存里没有，但看起来是完整的对话 id：照样交给中继站，让对方那边判断
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(who)) return { ok: true, target: { loft: loft.id, loft_name: loft.name, session: who, title: '', cwd: '' } };
      return { ok: false, notFound: true, error: `${loft.name} 上没找到对话「${who}」。缓存可能旧了，可以 pigeon lofts --refresh（有 token 成本）` };
    }
  }

  // 本机：Codex 的对话，加上 DSH、Antigravity 的
  const c = pick<LoftSession & Partial<Thread> & Pick<Thread, 'title' | 'cwd'>>([...searchThreads(who), ...otherSessions({ limit: 40 })], who);
  if (c.length > 1) return { ok: false, error: `「${who}」对上了 ${c.length} 条本机对话，请用对话 id`, candidates: c };
  if (c.length === 1) {
    const t = c[0];
    if (t.agent === DSH || t.agent === AGY) return { ok: true, target: { loft: LOCAL, loft_name: LOCAL_NAME, session: t.id, title: t.title, cwd: t.cwd || '', agent: t.agent, ...(t.via ? { via: t.via } : {}) } };
    // source 是 exec 的：pigeon run、本机 pigeon new 开的对话，桌面应用不替它接排队的消息，发的时候换一条路（见 post.mjs 的 sendCmd）
    return { ok: true, target: { loft: LOCAL, loft_name: LOCAL_NAME, session: t.id, title: t.title, cwd: t.cwd, approval: t.approval, rollout: t.rollout, archived: t.archived, source: t.source || '' } };
  }
  if (!where) {
    // 没写设备，但 id 在某个远程设备的缓存里
    for (const l of lofts.filter(x => x.id !== LOCAL)) {
      const r = (l.sessions || []).filter(x => x.id === who);
      if (r.length === 1) return { ok: true, target: { loft: l.id, loft_name: l.name, session: r[0].id, title: r[0].title || '', cwd: r[0].cwd || '' } };
    }
    // 对方那边的标题和 new 时给的不一样（DSH、agy 自己起标题，Codex 用第一行）：按 Pigeon 记下的标题找
    if (!noJournal) {
      const hit = findByPigeonTitle(who);
      if (hit.length === 1) return resolveFromNote(hit[0], lofts);
      if (hit.length > 1) return { ok: false, error: `「${who}」对上了 ${hit.length} 条 Pigeon 开过的对话，请用任务编号或对话 id`, candidates: hit.map(n => ({ id: n.to!.session, title: `${n.to!.title}（${n.band}）` })) };
    }
  }
  return { ok: false, notFound: true, error: `本机没找到对话「${who}」。用 pigeon lofts 看看有哪些，也可以写任务编号（b-…）；远程对话写成 <对话>@<设备>` };
}

// 解析 new 的 --project
export function resolveProject(loft: Loft, term: unknown, { exact = false } = {}): ProjectResult {
  const ps = loft.projects || [];
  const t = String(term || '').trim();
  if (!t) {
    if (loft.id === LOCAL) return { ok: true, project: null };
    return { ok: false, error: ps.length ? `${loft.name} 上有 ${ps.length} 个项目，请用 --project 指定：${ps.map(p => p.name).join('、')}` : `${loft.name} 上没有已知的项目。先 pigeon lofts --refresh` };
  }
  // 应用及新保存的重发请求用稳定 id。旧 id 不能在另一项目被改成同名时转指它。
  const hit = ps.filter(p => p.id === t || (!exact && (p.name === t || p.path === t)));
  if (hit.length === 1 && (loft.id === LOCAL || (typeof hit[0].id === 'string' && hit[0].id.trim())))
    return { ok: true, project: hit[0] };
  if (hit.length > 1) return { ok: false, error: `项目「${t}」不唯一，请用项目 id：${hit.map(p => p.id).join('、')}` };
  if (loft.id === LOCAL) return { ok: true, project: { id: '', name: t, path: t } };
  return { ok: false, error: `${loft.name} 上没找到项目「${t}」。已知的项目：${ps.map(p => p.name).join('、') || '无'}` };
}

export { getThread };
