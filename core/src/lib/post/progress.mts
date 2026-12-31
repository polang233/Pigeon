import os from 'node:os';
import { sleep, oneLine, fmtDur, pidAlive } from '../common.mjs';
import { getNote, readJournal, canMove, TERMINAL } from '../journal.mjs';
import { readFrom, findRollout, localProgress } from '../rollout.mjs';
import { relayProgress } from '../relay.mjs';
import { getThread } from '../codex-state.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, ownsGroup, killGroupSync } from '../proc.mjs';
import { discardChanges } from '../changes.mjs';
import { VIA as SSH } from '../remote.mjs';
import { pollMs, OTHER_WATCH, OWN_CODEX, move, failExecution, finishReply, unsureStop } from './state.mjs';
import type { DiskNote, NotePatch, NoteState, NoteTarget, NoteTrack, Refusal } from '../journal.mjs';

export type Progress = {
  turn?: string; relayTurn?: string; threadId?: string; hostId?: string; rollout?: string; error?: string; detail?: unknown;
} & ({ state: '' | 'delivered' | 'flying' } | { state: 'home'; answer: string } |
  { state: 'refused'; reason?: Refusal } | { state: 'lost'; error: string });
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
    const r = file ? readFrom(file, t.relay_offset || 0) : null;
    if (!r) return { state: '' };
    return relayProgress(r.lines, t.fetch_band || note.band!, { fetched: !!t.fetch_band, threadId: note.to!.session });
  }
  if (!note.to!.session || t.exec_failed) return { state: '' };
  const file = t.rollout || (getThread(note.to!.session) || {}).rollout || findRollout(note.to!.session);
  const r = file ? readFrom(file, t.offset || 0) : null;
  if (!r) return { state: '' };
  const p = localProgress(r.lines, note.band!);
  if (OWN_CODEX.includes(t.method!) && p.state === 'home') {
    // Codex 的 task_complete 也可能带本轮终态错误。
    const unsuccessful = r.lines.find(ev => {
      const entry = ev?.payload;
      return entry?.turn_id === p.turn && (entry.type === 'turn_aborted' || (entry.type === 'task_complete' && entry.error));
    })?.payload;
    if (unsuccessful) {
      return { state: 'lost', turn: p.turn, error: unsuccessful.error?.message || unsuccessful.reason || 'Codex 报告本轮失败', detail: unsuccessful.error };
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
    return failExecution(note, p.detail || p.error, { error: p.error });
  if (p.error) patch.error = p.error;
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
// 发送的进程或看护进程没了，消息却还停着：
// - 停在“等确认”“暂停排着”：正文只在那个进程的内存里，已经发不出去了，记成没发出；
// - 已经送出、还在路上：先照记录看一眼有没有结果，还没有就记成没回音（之后真等到回信，还能改成已回信）。
export async function reapOrphan(note: DiskNote, now = Date.now()): Promise<DiskNote | null> {
  note = getNote(note.band!) || note; // 用最新的：看护进程可能刚登记上
  const t = note.track || {};
  if (t.machine && t.machine !== os.hostname()) return note;
  if (note.state === 'asking' && t.asker && !pidAlive(t.asker)) {
    return move(note.band!, { state: 'refused', reason: 'timeout', error: '发送的命令在用户确认之前就退出了，消息没有发送。不要自动重发。' });
  }
  // 暂停排着却没有看护进程：看护进程死了，或者发件的命令在“记下暂停”和“起看护进程”之间被杀了
  const pausedKeeper = t.watcher || (now - (note.updated || note.created || 0) > ASKER_GRACE_MS ? t.asker : 0);
  if (note.state === 'queued' && note.paused && pausedKeeper && !pidAlive(pausedKeeper)) {
    return move(note.band!, { state: 'refused', reason: 'timeout', paused: false, error: '暂停期间后台进程退出了，消息没有发送。不要自动重发，需要的话请用户决定。' });
  }
  // 看护进程会自己登记；还没登记时才看发件的命令，而且要等更久（它可能刚把看护进程起来）
  const age = now - (note.updated || note.created || 0);
  const keeper = t.watcher || (age > ASKER_GRACE_MS ? t.asker : 0);
  if (['queued', 'flying', 'delivered'].includes(note.state!) && !note.paused && keeper && keeper !== process.pid
      && !pidAlive(keeper) && age > REAP_GRACE_MS) {
    discardChanges(note.band!);
    // 看护进程没了，它起的进程（codex exec、dsh、agy）却还在跑：没人收结果了，整组停掉，记成已停止
    if (ownsGroup({ pgid: t.pgid, updated: t.spawnedAt || note.updated })) {
      killGroupSync(t.pgid);
      if (groupAlive(t.pgid)) return move(note.band!, unsureStop(note)) || note;
      return move(note.band!, { state: 'stopped', progress: '', error: tr('cli.stop.orphan') }) || note;
    }
    // 还在排队就没了：正文没交出去，算没发出，不算没回音
    if (note.state === 'queued' && !t.handoff) return move(note.band!, { state: 'refused', reason: 'timeout', error: '还没送出去，发送的进程就不在了，消息没有发送。不要自动重发，需要的话请用户决定。' }) || note;
    if (note.via === SSH) return move(note.band!, { state: 'lost', progress: '', error: tr('cli.remote.orphan', { id: note.band! }) }) || note;
    let n = note;
    try { n = await applyProgress(note, progressOf(note)) || note; } catch {}
    if (TERMINAL.has(n.state)) return n;
    return move(note.band!, { state: 'lost', error: '后台跟进的进程不在了，没等到结果，没有自动重发。可以去对方那边看看，或者稍后 pigeon read 再查。' }) || n;
  }
  return note;
}
// 把整本任务记录里没人管了的消息都收一遍（命令行每次读记录前、应用定时都会跑）
export async function reapAll(now = Date.now()) {
  let n = 0;
  for (const note of readJournal().notes) {
    if (TERMINAL.has(note.state)) continue;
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
      await move(band, { state: 'lost', error: `等了 ${fmtDur(Date.now() - note.created!)} 还没有结果，没有自动重发。可以去 Codex 里看看，或者稍后 pigeon read ${band} 再查。` });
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
