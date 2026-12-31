import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  oneLine, loadSettings, readSettingsFile, codexBin, codexAppRunning, isPaused, isPeer, watcherEnv,
  receiverEnv, dispatchPermission,
} from '../common.mjs';
import { getNote, patchNote, updateJournal, TERMINAL } from '../journal.mjs';
import { readFrom, fileSize, findRollout, digest, turnForBand } from '../rollout.mjs';
import { getThread } from '../codex-state.mjs';
import { relayFor } from '../relays.mjs';
import { t as tr } from '../i18n.mjs';
import { VIA as SSH } from '../remote.mjs';
import { OWN_WATCH, move } from './state.mjs';
import { disabledMessage, stoppedDispatch, receiverAllowed, refuseIfSnoozed } from './policy.mjs';
import type { ChildProcess } from 'node:child_process';
import type { DispatchContext, PostSettings } from '../common.mjs';
import type { DiskNote, NewNote, NoteTrack, Refusal } from '../journal.mjs';
import type { Thread } from '../codex-state.mjs';
import type { DshSelection, ReceiverId } from '../agents.mjs';
import type { AcpId } from '../acp-agents.mjs';
import type { DispatchCheck } from '../verification.mjs';
import type { ClaudeAccess } from '../claude.mjs';
import type { Approval, Refused } from './policy.mjs';

export type AdoptChild = (band: string, child: ChildProcess) => void;
export type QueueAccepted = { ok: true; queueId?: string; uncertain?: never; error?: never };
export type QueueUncertain = { ok: false; uncertain: true; error: string };
export type QueueRejected = { ok: false; uncertain?: never; error: string };
export type QueueResult = QueueAccepted | QueueUncertain | QueueRejected;
type Started = { ok: true; paused?: true; uncertain?: never };
type LaunchResult = Started | QueueUncertain | Refused;
export type Handoff = 'queued_codex' | 'relay' | 'agy_app' | 'remote';
type PausedSender = DispatchContext & { approval?: Approval };
type Job = { snoozeApproval?: string; pausedSender?: PausedSender; dispatchCheck?: DispatchCheck };
export type CodexJob = Job & { message: string; cwd: string; sandbox?: string; kind?: string; model?: string; effort?: string } &
  ({ type: 'exec' } | { type: 'resume'; session: string });
export type QueueJob = Job & { track?: Partial<NoteTrack> } & (
  | { type: 'local'; session: string; message: string; instr?: never }
  | { type: 'relay'; instr: string; session?: never }
);

export type OtherJob = Job & { message: string; cwd?: string; session?: string } & (
  | { type: 'claude-code'; agent: 'claude'; access?: ClaudeAccess }
  | { type: 'acp'; agent: AcpId }
  | { type: 'mmx'; agent: 'minimax'; model?: string }
  | { type: 'dsh'; agent: 'deepseek'; mode?: string; dshModel?: DshSelection; attachMcp?: boolean }
  | { type: 'agy'; agent: 'antigravity'; via: 'app'; model?: string; title?: string }
  | { type: 'agycli'; agent: 'antigravity'; via: 'cli'; model?: string; mode?: string }
);
export type RemoteJob = Job & { type: 'remote'; message: string; project?: string };
type OwnedJob = CodexJob | OtherJob | RemoteJob;
export type WatchInput = QueueJob | OwnedJob;
// 账本中的 method 决定分派。旧进程的输入可能缺字段，仍由原来的各分支检查。
export type Wire<T> = T extends WatchInput ? Partial<T> & { agent?: ReceiverId; cwd?: string; sandbox?: string } : never;
export type WatchPacket = Wire<WatchInput>;
export type Packet<K extends WatchInput['type']> = Wire<Extract<WatchInput, { type: K }>>;

type RelayStatus = { ok: true; thread: Thread } | { ok: false; thread?: Thread; error: string };

export const PIGEON_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'pigeon.mjs');

export const HINT_APP = 'Codex 桌面应用没开：请先打开 ChatGPT 应用（里面的 Codex），再重新发送。';
export const HINT_RELAY_UNSET = '还没有设置中继站：请在 Codex 应用里手动新建一条对话（随便发一句“中转用”），然后运行 pigeon relay use latest。';

export const HINT_RELAY_NEVER = '中继站对话的审批策略是 never（多半是 codex exec 建的），不能替你发到远程。请在 Codex 应用里手动新建一条对话，再运行 pigeon relay use <对话id>。';

/* ---------- 跑 codex queue ---------- */
// 排进队列的消息，只有 Codex 桌面应用已经载入那条对话时才会被接手。
// 实测（2026-11-11）：没在应用里打开过的对话会一直排着；用唤醒链接让应用载入它，十几秒内就会开工。
// -g：不把 Codex 应用拉到前台。
export function wakeThread(threadId: string) {
  if (process.env.PIGEON_NO_WAKE || process.platform !== 'darwin') return;
  try { spawn('open', ['-g', `codex://threads/wake/${threadId}`], { stdio: 'ignore', detached: true }).unref(); } catch {}
}

export function codexQueue(bin: string, threadId: string, message: string, { band, rollout, offset }: { band?: string; rollout?: string; offset?: number } = {}): QueueResult {
  const r = spawnSync(bin, ['queue', '--thread', threadId, '--message', message], {
    env: receiverEnv('codex'), encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const m = /Queued message (\S+) for thread (\S+)/.exec(out);
  if (!r.error && !r.signal && r.status === 0 && m) {
    wakeThread(threadId);
    return { ok: true, queueId: m[1] };
  }
  if (r.signal || (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.status === 0) {
    // ACK 丢失，不能再发一次。只认本次交接以后带同一编号的用户消息。
    try {
      const appended = band && readFrom(rollout || findRollout(threadId), offset);
      if (appended && turnForBand(digest(appended.lines), band)) return { ok: true };
    } catch {} // 记录暂时读不到，仍可稍后按原编号查。
    return { ok: false, uncertain: true, error: tr('cli.codex.queueUncertain') };
  }
  const why = (r.error && r.error.message) || out.split('\n').map(s => s.trim()).filter(s => s && !/unrecognized configuration|rmcp/i.test(s)).slice(-1)[0] || `退出码 ${r.status}`;
  return { ok: false, error: 'codex queue 没排上：' + oneLine(why, 200) };
}

// 后台看护进程。body 是要交给它的东西（JSON 文字，只走标准输入，不落盘）：暂停中排着的、本机新开对话的，都靠它。
function spawnWatcher(band: string, body?: string, agent?: string): Promise<number> {
  const env = watcherEnv(agent);
  const child = spawn(process.execPath, [PIGEON_SCRIPT, '_watch', band], {
    windowsHide: true,
    detached: true, stdio: [body == null ? 'ignore' : 'pipe', 'ignore', 'ignore'], env,
  });
  child.unref();
  // 起不来（spawn 出错）或者管道断了，不能让发件的命令整个崩掉：pid 记成 0，之后由收尸那一步记成没回音
  child.on('error', () => {});
  if (body == null) return Promise.resolve(child.pid || 0);
  return new Promise(r => {
    child.stdin!.on('error', () => r(0));
    child.stdin!.end(body, () => r(child.pid || 0));
  });
}

/* ---------- 中继站 ---------- */
// host：往哪台远程主机发。那台单独指定了中继站就用它的，没有用共用的
export function relayStatus(post: PostSettings, host = ''): RelayStatus {
  const id = relayFor(post, host);
  if (!id) return { ok: false, error: HINT_RELAY_UNSET };
  const t = getThread(id);
  if (!t) return { ok: false, error: `中继站对话 ${id} 在本机没找到（可能删了）。` + HINT_RELAY_UNSET.slice(HINT_RELAY_UNSET.indexOf('请')) };
  if (t.archived) return { ok: false, thread: t, error: `中继站对话「${t.title}」已经归档。请换一条：pigeon relay use <对话id>` };
  if (t.approval === 'never') return { ok: false, thread: t, error: HINT_RELAY_NEVER };
  return { ok: true, thread: t };
}

// 外部应用可能在命令回 ACK 之前就接手。先在 stop 使用的同一把日志锁下登记交接，再调用外部命令。
export async function beginHandoff(note: DiskNote, handoff: Handoff, track: Partial<NoteTrack> = {}): Promise<Started | Refused> {
  const { raw } = await loadSettings();
  if (!await receiverAllowed(note, raw)) return { ok: false, reason: 'blocked', error: disabledMessage };
  const resting = await refuseIfSnoozed(note, raw, getNote(note.band!)?.track?.snoozeApproval);
  if (resting) return resting;
  const started = await updateJournal(notes => {
    const current = notes.find(n => n.band === note.band);
    if (!current || TERMINAL.has(current.state) || current.state === 'asking' || current.paused || current.track?.handoff) return false;
    current.track = { ...current.track, ...track, handoff };
    current.updated = Date.now();
    return true;
  });
  const current = started && getNote(note.band!);
  return current && !TERMINAL.has(current.state) ? { ok: true } : stoppedDispatch;
}

// d 说明送什么、送去哪：
//   { type: 'local', session, message }   本机已有对话，codex queue
//   { type: 'relay', instr, track }       经中继站，instr 是给中继站的完整指令
//   { type: 'exec', message, cwd, model, effort }  本机新开对话，由看护进程跑 codex exec（不走这里）
// 确认丢失且找不到接收证据时记 lost，明确失败才记 refused。
export async function deliver(note: DiskNote, d: Wire<QueueJob>, post: PostSettings): Promise<LaunchResult> {
  const band = note.band!;
  const fail = async (reason: Refusal, error: string): Promise<Refused> => { await move(band, { state: 'refused', reason, error }); return { ok: false, reason, error }; };
  const bin = codexBin();
  if (!bin) return fail('offline', '没找到 codex 命令（ChatGPT 应用里自带的也没有）。');
  const local = d.type === 'local';
  let threadId = d.session, rollout;
  if (local) rollout = note.track?.rollout || getThread(threadId!)?.rollout || findRollout(threadId);
  else {
    const rs = relayStatus(post, note.to!.loft);
    if (!rs.ok) return fail('offline', rs.error);
    if (!codexAppRunning()) return fail('offline', HINT_APP);
    threadId = rs.thread.id;
    rollout = rs.thread.rollout || findRollout(threadId);
  }
  const offset = fileSize(rollout);
  const started = await beginHandoff(note, local ? 'queued_codex' : 'relay', local
    ? { ...d.track, rollout, offset }
    : { ...d.track, relay_thread: threadId, relay_rollout: rollout, relay_offset: offset });
  if (!started.ok) return started;
  const q = codexQueue(bin, threadId!, local ? d.message! : d.instr!, { band, rollout, offset });
  if (q.uncertain) {
    await move(band, { state: 'lost', error: q.error });
    return q;
  }
  if (!q.ok) return fail(local ? 'no_target' : 'offline', (q satisfies QueueRejected).error);
  await move(band, { state: 'flying', track: { queue_id: q.queueId, handoff: '' } });
  return { ok: true };
}

// 看护进程没起来（或者没收下正文）：正文还没交出去，记成没发出
async function noWatcher(band: string, paused = false): Promise<Refused> {
  const error = '后台看护进程没起来，消息没有发送。不要自动重发，需要的话请用户决定。';
  await move(band, { state: 'refused', reason: 'offline', ...(paused ? { paused: false } : {}), error });
  return { ok: false, reason: 'offline', error };
}

// 排好的消息放出去：暂停中就记成 queued + paused 交给看护进程等；否则马上送。
// 返回 { ok: true } | { ok: true, paused: true } | { ok: false, reason, error }
const watcherAgent: (note: NewNote) => string = note => (note.via === SSH ? SSH : note.to.agent);
export function launch(note: NewNote, d: OwnedJob, post: PostSettings, approval: Approval): Promise<Started | Refused>;
export function launch(note: NewNote, d: WatchInput, post: PostSettings, approval: Approval): Promise<LaunchResult>;

export async function launch(note: NewNote, d: WatchInput, post: PostSettings, approval: Approval): Promise<LaunchResult> {
  const band = note.band!;
  if (TERMINAL.has(getNote(band)?.state)) return stoppedDispatch;
  const { raw } = readSettingsFile();
  const incoming = isPeer(note.from.loft);
  const resting = await refuseIfSnoozed(note, raw, d.snoozeApproval);
  if (resting) return resting;
  if (incoming) {
    const policy = dispatchPermission(note.from, raw);
    if (policy === 'no' || (policy === 'ask' && !approval) || !await receiverAllowed(note, raw)) {
      const error = tr('cli.remote.in.off');
      await move(band, { state: 'refused', reason: 'blocked', error });
      return { ok: false, reason: 'blocked', error };
    }
  }
  if (!incoming && d.snoozeApproval) {
    // 看护进程只从这件任务的记录取授权。
    const saved = await patchNote(band, { track: { snoozeApproval: d.snoozeApproval } });
    if (saved?.note.state !== 'queued') return stoppedDispatch;
  }
  delete d.snoozeApproval;
  if (isPaused(note.to.loft)) {
    // 看护进程不继承发件人的客户端环境。只经本次标准输入传递重验所需的入口和放行类型。
    d.pausedSender = {
      viaMcp: process.env.PIGEON_VIA_MCP === '1',
      source: process.env.PIGEON_FROM_SOURCE === 'config' ? 'config' : '',
      place: process.env.PIGEON_FROM_PLACE || '',
      approval,
    };
    const queued = await move(band, { state: 'queued', paused: true, track: { pause_until: Date.now() + post.pauseMaxMin * 60000 } }, undefined, true);
    if (queued?.state !== 'queued') return stoppedDispatch;
    const pid = await spawnWatcher(band, JSON.stringify(d), watcherAgent(note));
    if (!pid) return noWatcher(band, true);
    await patchNote(band, { track: { watcher: pid } });
    return { ok: true, paused: true };
  }
  if (OWN_WATCH.includes(d.type)) {
    const pid = await spawnWatcher(band, JSON.stringify(d), watcherAgent(note));
    if (!pid) return noWatcher(band);
    await patchNote(band, { track: { watcher: pid } });
    return { ok: true };
  }
  const r = await deliver(note, d as Wire<QueueJob>, post);
  if (!r.ok) return r;
  const pid = await spawnWatcher(band);
  await patchNote(band, { track: { watcher: pid } });
  return { ok: true };
}
