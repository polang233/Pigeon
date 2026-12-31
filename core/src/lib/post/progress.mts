import os from 'node:os';
import { sleep, oneLine, pidAlive } from '../common.mjs';
import { getNote, readJournal, canMove, TERMINAL } from '../journal.mjs';
import { readTurns, findRollout, localProgress } from '../rollout.mjs';
import { relayProgress } from '../relay.mjs';
import { getThread } from '../codex-state.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, ownsGroup, killGroupSync } from '../proc.mjs';
import { discardChanges } from '../changes.mjs';
import { VIA as SSH } from '../remote.mjs';
import { pollMs, elapsed, OTHER_WATCH, OWN_CODEX, move, failExecution, finishReply, unsureStop } from './state.mjs';
import type { DiskNote, NotePatch, NoteState, NoteTarget, NoteTrack, Refusal } from '../journal.mjs';

export type Progress = {
  turn?: string; relayTurn?: string; threadId?: string; hostId?: string; rollout?: string; error?: string; detail?: unknown;
} & ({ state: '' | 'delivered' | 'flying' } | { state: 'home'; answer: string } |
  { state: 'refused'; reason?: Refusal } | { state: 'lost'; error: string; waiting?: boolean });
export type ReadProgress = Progress | { state?: NoteState; answer?: never; error?: never; detail?: never; turn?: never;
  relayTurn?: never; threadId?: never; rollout?: never; reason?: never };

/* ---------- 看进展 ---------- */
// 读记录，算出这条消息现在的进展（不写日志）
export function progressOf(note: DiskNote): Progress {
  const t = note.track || {};
  // DSH、Antigravity 由看护进程直接写状态，这里没有记录可读
  if (OTHER_WATCH.includes(t.method!)) return { state: '' };
  if (note.via === 'relay') {
    const file = t.relay_rollout || (getThread(t.relay_thread!) || {}).rollout || findRollout(t.relay_thread);
    const r = file ? readTurns(file, t.relay_offset || 0) : null;
    if (!r) return { state: '' };
    return relayProgress(r, t.fetch_band || note.band!, { fetched: !!t.fetch_band, threadId: note.to!.session });
  }
  if (!note.to!.session || t.exec_failed) return { state: '' };
  const file = t.rollout || (getThread(note.to!.session) || {}).rollout || findRollout(note.to!.session);
  const r = file ? readTurns(file, t.offset || 0) : null;
  if (!r) return { state: '' };
  const p = localProgress(r, note.band!);
  if (OWN_CODEX.includes(t.method!) && p.state === 'home') {
    // Codex 的 task_complete 也可能带本轮终态错误。
    const unsuccessful = r.failures.get(p.turn);
    if (unsuccessful) {
      return { state: 'lost', turn: p.turn, error: unsuccessful.error?.message || unsuccessful.reason || tr('cli.post.turnFailed'), detail: unsuccessful.error || unsuccessful.reason };
    }
    if (typeof p.answer !== 'string' || !p.answer.trim()) return { state: '', turn: p.turn };
  }
  return { ...p, rollout: file };
}

// 把进展写进日志，状态变了就上报
export async function applyProgress(note: DiskNote, p: ReadProgress): Promise<DiskNote | null> {
  if (!p || !p.state) return note;
  if (p.state !== note.state && !canMove(note.state, p.state, note)) return note;
  // 本机队列的超时记录只在收到回信时更新，等待期间保留原来的说明和时间。
  if (note.state === 'lost' && note.via === 'queue' && p.state !== 'home') return note;
  const patch: NotePatch = { state: p.state };
  if (p.state === 'lost' && note.kind === 'new' && note.track?.method === 'exec')
    return failExecution(note, p.detail, { error: p.error });
  if (p.error) patch.error = p.error;
  if (p.state === 'lost' && 'waiting' in p && p.waiting) patch.waiting = true;
  if (p.state === 'refused') patch.reason = p.reason || 'offline'; // 中继站说没发出去：对方不在了（no_target），或那台连不上、不收（offline）
  const to: Partial<NoteTarget> = {};
  if (note.via === 'relay' && p.threadId && !note.to!.session) to.session = p.threadId;
  if (Object.keys(to).length) patch.to = to;
  const track: Partial<NoteTrack> = {};
  if (p.turn && p.turn !== note.track?.turn) track.turn = p.turn;
  if (p.relayTurn && p.relayTurn !== note.track?.relay_turn) track.relay_turn = p.relayTurn;
  if (p.rollout && p.rollout !== note.track?.rollout) track.rollout = p.rollout;
  if (p.state === 'home' && note.track?.handoff) track.handoff = '';
  if (Object.keys(track).length) patch.track = track;
  if (p.state === note.state && !patch.to && !patch.track) return note;
  // 回信存一份到 answers/（只在本机、只有自己能读；任务记录里不放正文）：应用列任务时读开头，刷新、重启后频道卡片上照样看得到
  if (p.state === 'home') return finishReply(note.band!, p.answer!, patch);
  return move(note.band!, patch);
}

// 看护进程刚起来、刚写完状态的那一小会儿不收尸
const REAP_GRACE_MS = 15000, ASKER_GRACE_MS = 120000;
// 整本扫描只筛候选。真正回收前仍用最新记录检查一次。
function orphanKind(note: DiskNote, now: number) {
  const t = note.track || {};
  if (t.machine && t.machine !== os.hostname()) return;
  if (note.state === 'asking') return t.asker && !pidAlive(t.asker) ? 'asking' : undefined;
  if (!['queued', 'flying', 'delivered'].includes(note.state!)) return;
  // 看护还没登记时才看发件进程，给它更久的启动时间。
  const age = now - (note.updated || note.created || 0);
  const keeper = t.watcher || (age > ASKER_GRACE_MS ? t.asker : 0);
  if (!keeper || keeper === process.pid) return;
  if (note.paused) return note.state === 'queued' && !pidAlive(keeper) ? 'paused' : undefined;
  if (age > REAP_GRACE_MS && !pidAlive(keeper)) return 'running';
}

// 发送的进程或看护进程没了，消息却还停着：
// - 停在“等确认”“暂停排着”：正文只在那个进程的内存里，已经发不出去了，记成没发出；
// - 已经送出、还在路上：先照记录看一眼有没有结果，还没有就记成没回音（之后真等到回信，还能改成已回信）。
export async function reapOrphan(note: DiskNote, now = Date.now()): Promise<DiskNote | null> {
  const latest = getNote(note.band!);
  if (!latest) return null;
  note = latest;
  const kind = orphanKind(note, now);
  if (!kind) return note;
  const t = note.track || {};
  // 等日志锁期间可能又登记了看护或已交接。锁内不覆盖新进展，留给下一轮重查。
  const finish = (patch: NotePatch, expected = note) => move(note.band!, patch, undefined, false, current =>
    current.state === expected.state && current.updated === expected.updated && current.paused === expected.paused &&
    current.track?.watcher === t.watcher && current.track?.asker === t.asker && current.track?.machine === t.machine &&
    current.track?.handoff === expected.track?.handoff);
  if (kind === 'asking') {
    return finish({ state: 'refused', reason: 'timeout', error: tr('cli.post.askGone') });
  }
  if (kind === 'paused') {
    return finish({ state: 'refused', reason: 'timeout', paused: false, error: tr('cli.post.pauseGone') });
  }
  discardChanges(note.band!);
  // 看护进程没了，它起的进程（codex exec、dsh、agy）却还在跑：没人收结果了，整组停掉，记成已停止
  if (ownsGroup({ pgid: t.pgid, updated: t.spawnedAt || note.updated })) {
    killGroupSync(t.pgid);
    if (groupAlive(t.pgid)) return finish(unsureStop(note));
    return finish({ state: 'stopped', progress: '', error: tr('cli.stop.orphan') });
  }
  // 还在排队就没了：正文没交出去，算没发出，不算没回音
  if (note.state === 'queued' && !t.handoff) return finish({ state: 'refused', reason: 'timeout', error: tr('cli.post.sendGone') });
  if (note.via === SSH) return finish({ state: 'lost', progress: '', error: tr('cli.remote.orphan', { id: note.band! }) });
  let n = note;
  try { n = await applyProgress(note, progressOf(note)) || note; } catch {}
  if (TERMINAL.has(n.state)) return n;
  return finish({ state: 'lost', waiting: true, error: tr('cli.post.watchGone') }, n);
}
// 把整本任务记录里没人管了的消息都收一遍（命令行每次读记录前、应用定时都会跑）
export async function reapAll(now = Date.now()) {
  let n = 0;
  for (const note of readJournal().notes) {
    if (TERMINAL.has(note.state) || !orphanKind(note, now)) continue;
    const after = await reapOrphan(note, now);
    if (after && after.state !== note.state) n++;
  }
  return n;
}

export async function step(band: string) {
  let note = getNote(band);
  if (!note) return null;
  note = await reapOrphan(note) || note;
  if (TERMINAL.has(note.state) && note.state !== 'lost') return note;
  return applyProgress(note, progressOf(note));
}

// 排进 Codex 队列的消息：照着对话记录跟到有回信，或者到点记成没回音
export async function followQueued(band: string, deadline: number) {
  for (;;) {
    const note = await step(band);
    if (!note || TERMINAL.has(note.state)) return 0;
    if (Date.now() > deadline) {
      await move(band, { state: 'lost', waiting: true, error: tr('cli.post.wait', { time: elapsed(note), id: band }) });
      return 0;
    }
    await sleep(pollMs());
  }
}

// 应用定时调用：把没人管了的消息收掉。只输出一行 JSON
export async function reapCmd() {
  let n = 0;
  try { n = await reapAll(); } catch (e) { console.log(JSON.stringify({ ok: false, error: oneLine((e as Error).message, 200) })); return 1; }
  console.log(JSON.stringify({ ok: true, reaped: n }));
  return 0;
}
