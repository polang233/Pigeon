import os from 'node:os';
import { sleep, loadSettings, pidAlive } from '../common.mjs';
import { getNote, patchNote, updateJournal, TERMINAL, STATE_ZH } from '../journal.mjs';
import { readFrom, localProgress } from '../rollout.mjs';
import { AGENT_NAME } from '../agents.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, groupStatus, ownsGroup, killGroup, signalPigeon } from '../proc.mjs';
import { Link, METHOD as REMOTE, VIA as SSH, RemoteError, deviceOf } from '../remote.mjs';
import { report } from './message.mjs';
import { OWN_WATCH, move, unsureStop } from './state.mjs';
import { askStatus, takeRemote } from './remote.mjs';
import type { DiskNote, NoteState, NoteTrack } from '../journal.mjs';
import type { Handoff } from './delivery.mjs';

export type StopOutcome = Handoff | 'killed' | 'withdrawn' | 'unconfirmed' | 'handoff_pending' |
  'remote_pending' | 'remote_stopped' | 'remote_left' | 'remote_unknown' | 'remote_ended';
type StopProblem = { ok: false; code: 'not_found' | 'ended' | 'elsewhere'; error: string; state?: NoteState };
type StopInfo = { outcome: StopOutcome; detail: string };
export type StopResult = StopProblem | (StopInfo & { ok: true; id: string; state: NoteState; killed: boolean });
type StopClaim = StopProblem | (StopInfo & { ok: true; note: DiskNote; priorState?: NoteState; priorUpdated?: number });

function stopOutcome(note: DiskNote, track: Partial<NoteTrack>): StopOutcome {
  const method = track.method || '';
  // Codex 的接收证据可能先于 queue ACK 和 Pigeon 的状态更新。
  if (track.handoff === 'queued_codex' && track.rollout) {
    try {
      const lines = readFrom(track.rollout, track.offset || 0)?.lines || [];
      if (localProgress(lines, note.band!).turn) return 'queued_codex';
    } catch {} // 记录不可读时保留交接待确认的结果。
  }
  if (method === REMOTE && (track.handoff || note.state !== 'queued')) return note.state === 'asking' ? 'withdrawn' : 'remote_pending';
  if (track.handoff) return note.state === 'delivered' ? track.handoff as Handoff : 'handoff_pending';
  if (note.state === 'asking' || (note.state === 'queued' && (note.paused || (!track.queue_id && !OWN_WATCH.includes(method))))) return 'withdrawn';
  if (method === 'agy') return 'agy_app';
  if (OWN_WATCH.includes(method)) return 'killed';
  return note.via === 'relay' ? 'relay' : 'queued_codex';
}

// pigeon stop b-…：停下一条还没结束的消息。先记成已停止（之后看护进程、发件命令再写什么都会被拦下），
// 再停后台进程和它起的进程组。已经交出去、Pigeon 收不回的（排进了 Codex 的队列、经中继站转出去、交给了 Antigravity 应用）照实说。
// 返回 { ok, id, state, outcome, detail } 或 { ok: false, code, error }
export async function stopNote(band: string): Promise<StopResult> {
  const missing: StopProblem = { ok: false, code: 'not_found', error: tr('cli.stop.noNote', { id: band }) };
  if (!getNote(band)) return missing;
  const stopped = await updateJournal<StopClaim>(notes => {
    const note = notes.find(n => n.band === band);
    if (!note) return missing;
    if (TERMINAL.has(note.state) && !(note.state === 'lost' && (note.via === SSH || note.stop_unconfirmed)))
      return { ok: false, code: 'ended', state: note.state, error: tr('cli.stop.ended', { id: band, state: STATE_ZH[note.state!] || note.state }) };
    const track = note.track || {};
    if (track.machine && track.machine !== os.hostname()) return { ok: false, code: 'elsewhere', error: tr('cli.stop.elsewhere', { id: band, host: track.machine }) };
    const outcome = stopOutcome(note, track);
    const detail = tr(`cli.stop.outcome.${outcome}`, { name: AGENT_NAME[note.to!.agent!] || 'Codex', host: note.to!.loft_name || note.to!.loft });
    const priorState = note.state, now = Date.now();
    // 上次没能确认的，updated 已经不是登记进程的时间，不能再拿来认进程
    const priorUpdated = note.stop_unconfirmed ? 0 : note.updated;
    delete note.stop_unconfirmed;
    Object.assign(note, { state: outcome === 'remote_pending' ? 'lost' : 'stopped', paused: false, progress: '', error: detail, updated: now, ended: now });
    if (track.inbound) {
      const waiting = outcome === 'killed' && (track.watcher || track.pgid);
      note.track = { ...track, stop_outcome: waiting ? 'unconfirmed' : outcome };
    }
    return { ok: true, note, priorState, priorUpdated, outcome, detail };
  });
  if (!stopped.ok) return stopped;
  const { note, priorState, priorUpdated } = stopped;
  let { outcome, detail } = stopped;
  const t = note.track || {};
  // 要停进程的，核对完再告诉应用，免得先写已停止又改口
  const reporting = outcome === 'killed' ? null : report(note);
  const watching = pidAlive(t.watcher);
  // 发件的命令还在等你确认、还没把正文交出去：停掉它，免得它放行以后接着发
  if (['asking', 'queued'].includes(priorState!) && t.asker) signalPigeon(t.asker);
  // 看护进程：它收到 SIGTERM 会先停掉自己起的进程组再退出
  if (t.watcher) signalPigeon(t.watcher);
  // 兜底：看护进程没了或者没来得及，按记下的组号直接停
  let killed = false;
  const group = { pgid: t.pgid, spawnedAt: t.spawnedAt, updated: priorUpdated };
  if (ownsGroup(group)) { try { killed = (await killGroup(t.pgid)).was; } catch {} }
  if (t.inbound && t.stop_outcome === 'unconfirmed') {
    if (killed && !groupAlive(t.pgid)) await patchNote(band, { track: { stop_outcome: 'killed' } });
    const end = Date.now() + 3500;
    while (getNote(band)?.track?.stop_outcome === 'unconfirmed' && Date.now() < end) await sleep(80);
    outcome = getNote(band)?.track?.stop_outcome as StopOutcome | undefined || 'unconfirmed';
  } else if (outcome === 'killed' && !killed && t.watcher && t.pgid) {
    // 调用方无法核对进程组时，由看护进程按日志停止；给它一点时间收尾。
    const end = Date.now() + 3500;
    while (groupAlive(t.pgid) && Date.now() < end) await sleep(80);
  } else if (outcome === 'killed' && !t.pgid && watching) {
    // 还没登记进程组：看护进程退了，它起的也就停了
    const end = Date.now() + 3500;
    while (pidAlive(t.watcher) && Date.now() < end) await sleep(80);
  }
  // 别的电脑派来的，上面已经核对过
  if (outcome === 'killed' && !t.inbound) {
    const late = getNote(band)?.track || t, left = groupStatus({ ...group, pgid: late.pgid, spawnedAt: late.spawnedAt });
    const gone = left === 'none' ? (watching || priorState === 'queued') && !pidAlive(t.watcher) : left === 'gone';
    if (!gone) outcome = 'unconfirmed';
  }
  if (outcome === 'unconfirmed') {
    const unsure = unsureStop(note);
    detail = unsure.error;
    // 停止途中先占了“已停止”好拦住后台进程，核对不到就改回来
    await updateJournal(notes => {
      const n = notes.find(x => x.band === band);
      if (n?.state === 'stopped') Object.assign(n, unsure, { updated: Date.now() });
    });
  }
  if (!reporting) await report(getNote(band) || note);
  await reporting;
  // 已经交给那台电脑：去让它停，照实写停没停成
  if (outcome === 'remote_pending') {
    ({ outcome, detail } = await stopRemote(note));
    if (outcome === 'remote_stopped' || outcome === 'remote_left' || outcome === 'withdrawn')
      await move(band, { state: 'stopped', error: detail, track: { handoff: '' } }, undefined, true);
    else if (outcome === 'remote_unknown')
      await move(band, { error: detail }, undefined, true);
  }
  return { ok: true, id: band, state: getNote(band)?.state || 'stopped', outcome, detail, killed: outcome === 'killed' };
}

async function stopRemote(note: DiskNote): Promise<StopInfo> {
  const name = note.to!.loft_name!, { raw } = await loadSettings(), device = deviceOf(raw, note.to!.loft!);
  const said = (outcome: StopOutcome, extra: object = {}) => ({ outcome, detail: tr('cli.stop.outcome.' + outcome, { name: AGENT_NAME[note.to!.agent!] || note.to!.agent, host: name, id: note.band!, ...extra }) });
  if (!device) return said('remote_unknown');
  const link = new Link(device);
  try {
    const r = await askStatus(link, raw, note, 'stop', {}, 25000);
    if (!r.found) return said(r.void && !note.track?.remote_received ? 'withdrawn' : 'remote_unknown');
    if (r.state === 'stopped') {
      if (!r.outcome || r.outcome === 'unconfirmed') return said('remote_unknown');
      return said(['killed', 'withdrawn'].includes(r.outcome) ? 'remote_stopped' : 'remote_left');
    }
    if (TERMINAL.has(r.state as NoteState)) {
      await takeRemote(note.band!, r, name);
      return said('remote_ended', { state: STATE_ZH[r.state as NoteState] || r.state });
    }
    return said('remote_unknown');
  } catch (e) {
    if (!(e instanceof RemoteError)) throw e;
    return said('remote_unknown');
  } finally { link.close(); }
}
