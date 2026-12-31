import { markRetrieved } from './reply-receipts.mjs';
import { classifyFailure, cleanFailure, failureText } from './failure.mjs';
import { windows, inspectJob, spawnJob } from './windows.mjs';
// 送信：send / new / wait / read / log / lofts / relay，以及后台看护进程（_watch）。
import fs from 'node:fs';
import { dshRuntime } from './dsh-runtime.mjs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  LOCAL, LOCAL_NAME, sleep, clip, oneLine, fmtDur, fingerprint, newBand, isBand, emit, loadSettings, patchSettings,
  readSettingsFile, codexBin, codexAppRunning, pidAlive, sender, isRelayFrom, isPaused, POST_DEFAULTS, pigeonDir, HOME,
  waitIfStorageMovingSync, ensureDataDir, replaceTextFile, tmpDir, isPeer, watcherEnv, receiverEnv, childAgentEnv, delegationContext, dispatchPermission, disabledAgent,
} from './common.mjs';
import { addNote, getNote, patchNote, recent, readJournal, updateJournal, canMove, keepDays, TERMINAL, STATE_ZH, stateLabel } from './journal.mjs';
import { readFrom, fileSize, findRollout, localProgress, digest, turnForBand, parseLines } from './rollout.mjs';
import { trailTee, trailOf, runTrailOf } from './trail.mjs';
import { sendInstruction, newInstruction, fetchInstruction, loftsInstruction, relayProgress, loftsProgress, remoteLofts, relayResult } from './relay.mjs';
import { originOf, snoozeApproved } from './origin.mjs';
import { snoozeOf, snoozeMessage } from './snooze.mjs';
import { getThread, latestRelayCandidate, listThreads, listProjects } from './codex-state.mjs';
import { relayFor, relayIds, isRelay, useRelay, forgetRelay, relayRows, readTail, RELAY_WARN_TOKENS } from './relays.mjs';
import { DSH, AGY, AGENT_NAME, HINT_AGY, agyModelsCached, agySlug, agentOfArg, dshBin, dshCommand, dshArgs, dshEvent, dshSessionInfo, findDshSession, dshHasOwnPigeonMcp, ensureDshPatch, dshModels, pickDshModel, dshModelYaml, agentapiBin, agyHub, agyNew, agySend, agyList, agySteps, agyAnswer, agyWaiting, agyCliBin, agyCliArgs, agyCliInput, agyCliEvent, agyDenials, agyCliSessions, AGY_CLI_MODES } from './agents.mjs';
import { readLofts, saveLofts, resolveTarget, findLoft, resolveProject, pigeonTitleOf } from './lofts.mjs';
import { confirmRemote, deniedError, timeoutError } from './confirm.mjs';
import { maskSecrets } from './secrets.mjs';
import { t as tr } from './i18n.mjs';
import { askApp, whyOf, ctxOf, toKeyOf, ASK_MAX_CHARS } from './meta.mjs';
import { groupAlive, groupStatus, ownsGroup, killGroup, killGroupSync, onStopSignals, signalPigeon, cwdStamp, saveOrder, readOrder, runOfThread, isRunId } from './proc.mjs';
import { readRunCmd } from './run-read.mjs';
import { CLAUDE, CLAUDE_ACCESS, CLAUDE_METHOD, claudeProject, claudeCodeEnabled, claudeDispatchStatus, claudeCodeError, claudeText } from './claude.mjs';
import { MMX, mmxBin, textChat } from './minimax.mjs';
import { acpRoute, acpEnabled, grokAcpError, GROK_ACP_PROVIDER, isAcp } from './acp-agents.mjs';
import { acpPrompt } from './acp.mjs';
import { claudeBinding } from './claude-resume.mjs';
import { boundSession, claimResume, recordBinding, scopeOf } from './acp-resume.mjs';
import { beginChanges, finishChanges, discardChanges } from './changes.mjs';
import { Link, METHOD as REMOTE, VIA as SSH, RemoteError, handshake, cleanStatus, deviceOf, remoteCfg, localDevice, safeLabel, MAX_TEXT } from './remote.mjs';
import { challenge, CHECK_LIMIT, canLaunchDispatchCheck, verifiedReceipt, rememberCheck } from './verification.mjs';

import type { ChildProcess } from 'node:child_process';
import type { AgentSettings, CodexSettings, DispatchContext, LoadedSettings, ParsedArgs, PostSettings, RawSettings, SecretMode } from './common.mjs';
import type { Delivery, DiskNote, DispatchReason, NewNote, NoteEvent, NoteKind, NotePatch, NoteSender, NoteState, NoteTarget, NoteTrack, NoteVerification, Refusal, TaskChanges } from './journal.mjs';
import type { Failure } from './failure.mjs';
import type { AskKind } from './confirm.mjs';
import type { Thread } from './codex-state.mjs';
import type { Loft, Target, TargetResult } from './lofts.mjs';
import type { DshSelection, ReceiverId, AgyCliEvent } from './agents.mjs';
import type { AcpId } from './acp-agents.mjs';
import type { AcpErrorCode } from './acp.mjs';
import type { RemoteStatus } from './remote.mjs';
import type { Snooze } from './snooze.mjs';
import type { DispatchCheck } from './verification.mjs';
import type { ClaudeAccess } from './claude.mjs';

type Settings = RawSettings | null;
type CliResult = { ok: boolean; error?: string; [key: string]: unknown };
export type PostArgs = {
  _: string[]; json?: unknown; onResult?: (result: CliResult) => void; 'reply-to'?: string;
  'parent-id'?: string; 'retry-of'?: string; cwd?: string; sandbox?: string;
  'ctx-files'?: unknown; 'ctx-tokens'?: unknown; [key: string]: unknown;
};
type Output = ReturnType<typeof makeOut>;
type Extra = { ctx: NewNote['ctx']; why: DispatchReason; parent_id?: string; retry_of?: string };
type NoteInput = Pick<NewNote, 'band' | 'kind' | 'count' | 'from' | 'via'> & {
  chain?: string; replyTo?: string; to: Partial<NoteTarget>; text: string; now?: number;
  track?: Partial<NoteTrack>; model?: string; effort?: string; extra?: Partial<Extra>;
};
type Route = { chain?: string; count: number; parent_id?: string; warn?: string; error?: never };
type RouteResult = ReturnType<typeof routeOf> & Partial<Pick<Route, 'chain' | 'count' | 'warn' | 'parent_id'>>;
type ProgressFallback = NonNullable<Awaited<ReturnType<typeof patchNote>>> & Partial<Record<keyof DiskNote, never>>;
type EventText = Pick<Partial<NoteEvent>, 'preview' | 'answer_preview'>;
export type DiskEvent = Omit<Partial<NoteEvent>, 'from' | 'to' | 'verification' | 'failure' | 'why' | 'ctx' | 'changes'> &
  Pick<DiskNote, 'from' | 'to' | 'verification' | 'failure' | 'why' | 'ctx' | 'changes'>;
type Sampling = { id: string; cwd: string; result?: Promise<TaskChanges>; flushing?: Promise<void> };
type Approval = AskKind | '';
type ApprovalNote = Pick<NewNote, 'kind' | 'band' | 'from' | 'why' | 'ctx'> & { via?: Delivery; to: Partial<NoteTarget> };
type SafeText = { text: string; title?: string; kinds: string[] };
type Screen = SafeText & { masked?: string[]; safe?: SafeText | null; redact?: () => SafeText };
type Screened = Screen & { title: string; masked: string[] };
type Granted = { ok: true; text: string; title?: string };
type Refused = { ok: false; error: string; reason: Refusal; uncertain?: never };
type Authorization = Granted | Refused;
export type RunAuthorization = { from: NoteSender; post: PostSettings; raw: RawSettings; why?: DispatchReason } & (
  | { approved?: undefined; taskId: string; brief: string; cwd: string; title: string }
  | { approved: boolean; taskId?: string; brief?: string; cwd?: string; title?: string }
);
type RunDecision = { approved?: boolean } & ({ ok: true; text?: string } | { ok: false; error: string });
export type CodexOptions = { error?: string; sandbox?: string; model?: string; effort?: string };
export type QueueAccepted = { ok: true; queueId?: string; uncertain?: never; error?: never };
export type QueueUncertain = { ok: false; uncertain: true; error: string };
export type QueueRejected = { ok: false; uncertain?: never; error: string };
export type QueueResult = QueueAccepted | QueueUncertain | QueueRejected;
type Started = { ok: true; paused?: true; uncertain?: never };
type LaunchResult = Started | QueueUncertain | Refused;
type Handoff = 'queued_codex' | 'relay' | 'agy_app' | 'remote';
type PausedSender = DispatchContext & { approval?: Approval };
type Job = { snoozeApproval?: string; pausedSender?: PausedSender; dispatchCheck?: DispatchCheck };
type CodexJob = Job & { message: string; cwd: string; sandbox?: string; kind?: string; model?: string; effort?: string } &
  ({ type: 'exec' } | { type: 'resume'; session: string });
type QueueJob = Job & { track?: Partial<NoteTrack> } & (
  | { type: 'local'; session: string; message: string; instr?: never }
  | { type: 'relay'; instr: string; session?: never }
);
type OtherDraft = {
  agent: Exclude<ReceiverId, 'codex'>; session?: string; cwd?: string; via?: 'app' | 'cli' | '';
  access?: ClaudeAccess; mode?: string; title?: string; model?: string; effort?: string;
  attachMcp?: boolean; dshModel?: DshSelection; snoozeApproval?: string;
};
type OtherJob = Job & { message: string; cwd?: string; session?: string } & (
  | { type: 'claude-code'; agent: 'claude'; access?: ClaudeAccess }
  | { type: 'acp'; agent: AcpId }
  | { type: 'mmx'; agent: 'minimax'; model?: string }
  | { type: 'dsh'; agent: 'deepseek'; mode?: string; dshModel?: DshSelection; attachMcp?: boolean }
  | { type: 'agy'; agent: 'antigravity'; via: 'app'; model?: string; title?: string }
  | { type: 'agycli'; agent: 'antigravity'; via: 'cli'; model?: string; mode?: string }
);
type RemoteJob = Job & { type: 'remote'; message: string; project?: string };
type OwnedJob = CodexJob | OtherJob | RemoteJob;
export type WatchInput = QueueJob | OwnedJob;
// 账本中的 method 决定分派。旧进程的输入可能缺字段，仍由原来的各分支检查。
type Wire<T> = T extends WatchInput ? Partial<T> & { agent?: ReceiverId; cwd?: string; sandbox?: string } : never;
export type WatchPacket = Wire<WatchInput>;
type Packet<K extends WatchInput['type']> = Wire<Extract<WatchInput, { type: K }>>;
export type Inbound = { from: NoteSender; band: string; count: number };
type RemoteInput = Inbound & { agent: ReceiverId; loft: Loft; text: string; model: string; effort: string;
  chain?: string; parent_id?: string; post: PostSettings; raw: RawSettings };
export type Progress = {
  turn?: string; relayTurn?: string; threadId?: string; hostId?: string; rollout?: string; error?: string; detail?: unknown;
} & ({ state: '' | 'delivered' | 'flying' } | { state: 'home'; answer: string } |
  { state: 'refused'; reason?: Refusal } | { state: 'lost'; error: string });
type ReadProgress = Progress | { state?: NoteState; answer?: never; error?: never; detail?: never; turn?: never;
  relayTurn?: never; threadId?: never; rollout?: never; reason?: never };
export type StopOutcome = Handoff | 'killed' | 'withdrawn' | 'unconfirmed' | 'handoff_pending' |
  'remote_pending' | 'remote_stopped' | 'remote_left' | 'remote_unknown' | 'remote_ended';
type StopProblem = { ok: false; code: 'not_found' | 'ended' | 'elsewhere'; error: string; state?: NoteState };
type StopInfo = { outcome: StopOutcome; detail: string };
export type StopResult = StopProblem | (StopInfo & { ok: true; id: string; state: NoteState; killed: boolean });
type StopClaim = StopProblem | (StopInfo & { ok: true; note: DiskNote; priorState?: NoteState; priorUpdated?: number });
type ExecEvent = { type?: string; thread_id?: string; item?: { type?: string; text?: string; phase?: string };
  error?: { message?: string }; message?: string };
type RelayStatus = { ok: true; thread: Thread } | { ok: false; thread?: Thread; error: string };

export const PIGEON_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'pigeon.mjs');
const pollMs = () => Number(process.env.PIGEON_POLL_MS) || 2000;
const ago: (ms: number) => string = ms => fmtDur(Math.max(0, ms));
const say = (...l: string[]) => console.log(l.join('\n'));
const HINT_APP = 'Codex 桌面应用没开：请先打开 ChatGPT 应用（里面的 Codex），再重新发送。';
const HINT_RELAY_UNSET = '还没有设置中继站：请在 Codex 应用里手动新建一条对话（随便发一句“中转用”），然后运行 pigeon relay use latest。';
// create_thread 的 thinking 字段能取的值；具体模型支持哪几档，由对方主机在建对话时校验。
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
// 命令行给的 --model、--effort、--sandbox：写错就不派，不能悄悄按设置跑。返回 { error } 或要盖掉设置的几项
const SANDBOXES = ['read-only', 'workspace-write'];
export function codexSandbox(value: unknown, s: Partial<CodexSettings>, launching = false): CodexOptions {
  if (value === undefined) return {};
  if (!SANDBOXES.includes(value as string)) return { error: tr('cli.codex.sandbox') };
  // 用户在设置里定死只读时，命令行不能放宽
  if (value === 'workspace-write' && s.sandbox === 'read-only')
    return { error: tr(launching ? 'cli.codex.sandboxChanged' : 'cli.codex.sandboxLocked') };
  return { sandbox: value as string };
}
export function sandboxFor(kind: string | undefined, s: Partial<CodexSettings>) {
  if (s.sandbox && s.sandbox !== 'auto') return s.sandbox;
  return kind === 'review' || kind === 'general' ? 'read-only' : 'workspace-write';
}
// 启动前按最新设置定权限。续聊换不了 --sandbox，设置固定只读时就按只读接着说；新任务明确要可写的不能悄悄降级。
export function launchSandbox(d: { sandbox?: string; kind?: string }, s: Partial<CodexSettings>, resume = false): CodexOptions {
  if (resume && s.sandbox === 'read-only') return { sandbox: 'read-only' };
  const picked = codexSandbox(d.sandbox, s, true);
  return picked.error ? picked : { sandbox: picked.sandbox || sandboxFor(d.kind, s) };
}
export function codexOptions(args: Record<string, unknown>, s: Partial<CodexSettings>): CodexOptions {
  const out = codexSandbox(args.sandbox, s);
  if (out.error) return out;
  for (const k of ['model', 'effort'] as const) {
    if (args[k] === undefined) continue;
    const v = typeof args[k] === 'string' ? args[k].trim() : '';
    if (!v) return { error: tr('cli.codex.optionValue') };
    out[k] = k === 'effort' ? v.toLowerCase() : v;
  }
  if (out.effort && !EFFORTS.includes(out.effort)) return { error: tr('cli.codex.effort', { list: EFFORTS.join(' / '), value: out.effort }) };
  return out;
}
const HINT_RELAY_NEVER = '中继站对话的审批策略是 never（多半是 codex exec 建的），不能替你发到远程。请在 Codex 应用里手动新建一条对话，再运行 pigeon relay use <对话id>。';

/* ---------- 输出 ---------- */
// --json 时标准输出只有最后那一行 JSON，别的文字（包括标准错误）一概不写；退出码照旧。
// 没编号（消息还没建就失败了）时 band 是空串。
function makeOut(args: Pick<PostArgs, 'json' | 'onResult'>) {
  const json = !!args.json;
  // onResult：在同一个进程里收结果，不往标准输出写（remote-serve.mjs）
  const print: (res: CliResult) => void = args.onResult || (res => console.log(JSON.stringify(res)));
  return {
    json,
    say: (...l: string[]) => { if (!json) say(...l); },
    err: (...l: string[]) => { if (!json) console.error(l.join('\n')); },
    done(code: number, res: CliResult) { if (json) print(res); return code; },
    // 用法错误、前置条件不满足（还没建消息）
    usage(code: number, msg: string) { if (json) print({ ok: false, band: '', error: msg }); else console.error(msg); return code; },
    // 收件人已确定，前置检查没过也写一条，频道能看到失败原因并重发。
    async notReady(note: NewNote, msg: string, code = 3, reason: Refusal = 'offline') {
      await refuseNew(note, msg, reason, '');
      if (json) print({ ok: false, band: note.band, state: 'refused', reason, error: msg }); else say(msg, '编号 ' + note.band);
      return code;
    },
    refused(note: DiskNote, error?: string, reason?: Refusal | '') {
      if (!json) say(`没发出：${error}`, `编号 ${note.band}`);
      return this.done(1, { ok: false, band: note.band, state: 'refused', reason, error });
    },
    unconfirmed(note: DiskNote, error: string) {
      if (!json) say(error, `编号 ${note.band}`);
      return this.done(1, { ok: false, band: note.band, state: 'lost', uncertain: true, error });
    },
  };
}

/* ---------- 消息和事件 ---------- */
const FOOTER_FROM: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', deepseek: 'DeepSeek Harness', antigravity: 'Antigravity' };
export function footer(band: string, from: NoteSender) {
  const who = FOOTER_FROM[from.agent] || '用户';
  return `\n\n（Pigeon 纸条 ${band}，来自${isPeer(from.loft) ? `「${from.loft_name}」那台电脑` : LOCAL_NAME}上的 ${who}。回信直接写在这一轮的最终回复里就行。）`;
}

// 保留行界以识别 Markdown 列表和代码块。事件仍只带开头，全文另存。
function messageHead(text: unknown, limit: number) {
  const chars = Array.from(String(text || '').trim().replace(/\r\n?/g, '\n'));
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
}

export function eventOf(note: NewNote, extra?: EventText): NoteEvent;
export function eventOf(note: DiskNote, extra?: EventText): DiskEvent;
// 事件：老字段不变，新字段（reason、retry_of、paused、why、ctx）只是加上去
export function eventOf(note: DiskNote, extra: EventText = {}): DiskEvent {
  return {
    band: note.band, chain: note.chain, count: note.count, kind: note.kind, via: note.via, state: note.state,
    from: note.from, to: { ...note.to },
    ...(note.reply_to ? { reply_to: note.reply_to } : {}), ...(note.parent_id ? { parent_id: note.parent_id } : {}),
    created: note.created, updated: note.updated, ...(note.ended ? { ended: note.ended } : {}),
    preview: '', answer_preview: '', error: note.error || '', progress: note.progress || '',
    ...(note.state === 'failed' && { failure: cleanFailure(note.failure) || { code: 'unknown' } }),
    ...(note.stop_unconfirmed ? { stop_unconfirmed: true } : {}),
    reason: note.reason || '', retry_of: note.retry_of || '', paused: !!note.paused,
    model: note.model || '', effort: note.effort || '', ...(note.access ? { access: note.access } : {}),
    ...(note.changes ? { changes: note.changes } : {}),
    ...(note.verification ? { verification: note.verification } : {}),
    ...(note.why ? { why: note.why } : {}), ...(note.ctx ? { ctx: note.ctx } : {}),
    ...extra,
  };
}
const report = (note: DiskNote | ProgressFallback, extra?: EventText) => emit('PigeonNote', eventOf(note, extra));

// DSH、Antigravity 的回信：它们的对话记录不像 Codex 那样好按编号找，看护进程拿到回复时存一份，只在本机、只有自己能读
export const answersDir = () => path.join(pigeonDir(), 'answers');
export function saveAnswer(band: string, text: string) {
  try {
    waitIfStorageMovingSync();
    const dir = path.join(ensureDataDir(pigeonDir()), 'answers');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, band + '.md');
    replaceTextFile(file, file + '.' + randomUUID() + '.tmp', String(text));
    return true;
  } catch (e) {
    process.stderr.write(`Pigeon 保存回信副本失败（${band}）：${(e as Error)?.message || e}\n`);
    return false;
  }
}
// 回信已经收到。副本落盘失败不重跑，也不通知指挥去取一份不存在的副本。
function finishReply(band: string, answer: string, patch: NotePatch = {}) {
  // 对方做完了但没写回复，没有东西要存，照样提醒
  if (answer && !saveAnswer(band, answer)) {
    patch.replyReady = false;
    patch.error = [patch.error, tr('cli.post.answerUnsaved')].filter(Boolean).join('\n');
  }
  return move(band, { ...patch, state: 'home' }, { answer_preview: messageHead(answer, 160) });
}
export const readAnswer: (band: string) => string = band => { try { return fs.readFileSync(path.join(answersDir(), band + '.md'), 'utf8'); } catch { return ''; } };
// 发出去的正文也存一份（打码以后的样子，送出去以后才存），应用里的任务详情、频道能看全文。只在本机、只有自己能读，和回信放在一起
export const bodiesDir = () => path.join(pigeonDir(), 'bodies');
export function saveBody(band: string, text: string) {
  try {
    waitIfStorageMovingSync();
    const dir = path.join(ensureDataDir(pigeonDir()), 'bodies');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, band + '.md'), String(text), { mode: 0o600 });
  } catch (e) {
    process.stderr.write(`Pigeon 保存正文副本失败（${band}）：${(e as Error)?.message || e}\n`);
  }
}
export const readBody: (band: string) => string = band => { try { return fs.readFileSync(path.join(bodiesDir(), band + '.md'), 'utf8'); } catch { return ''; } };
// 看护进程自己跑的几种：本机新开的 Codex 对话、接着 run / 新开的对话说（resume）、DSH、Antigravity
const OTHER_WATCH = ['dsh', 'agy', 'agycli', 'mmx', 'acp', CLAUDE_METHOD, REMOTE];
// 看护进程自己起的 Codex 进程：到点停下就是活也停了，所以不按“等回信多久”算
const OWN_CODEX = ['exec', 'resume'];
const OWN_WATCH = [...OWN_CODEX, ...OTHER_WATCH];

// 链：--reply-to 沿用同一条链，count + 1
export function chainFor(replyTo?: string, lookup = getNote) {
  if (!replyTo) return { chain: '', count: 1, parent: null, warn: '' };
  const parent = lookup(replyTo);
  if (parent) return { chain: parent.chain || parent.band, count: (Number(parent.count) || 1) + 1, parent, warn: '' };
  return { chain: replyTo, count: 2, parent: null, warn: `任务记录里没有 ${replyTo}（可能是别的电脑发的），按第 2 程计。` };
}
export const overHops = (count: number, maxHops: number) => count > maxHops;

// reply-to 是回信或交棒。parent-id 是接活期间另派的子任务，结果交还当前这一棒。
function routeOf(args: PostArgs, from: NoteSender) {
  if (args['reply-to'] && args['parent-id']) return { error: '--reply-to 与 --parent-id 不能同时指定。' } as const;
  if (args['reply-to']) return chainFor(args['reply-to']) as Route;
  const link = delegationContext(from, args['parent-id']);
  if (args['parent-id'] && !link.parent_id) return { error: '找不到当前发件人接到的这件任务，请核对 --parent-id。' } as const;
  return { chain: '', count: 1, ...link } as Route;
}
// 排进 Codex 队列的消息：照着对话记录跟到有回信，或者到点记成没回音
async function followQueued(band: string, deadline: number) {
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

// 看护进程最多跟多久。
// - 本机新开的 Codex 对话（codex exec，Pigeon 自己起的进程）：到点就是把它停掉、活也停了，所以和 DSH、agy 一样不按“等回信”算，只留 OPEN_MAX_MIN 的上限；
// - 发给已有对话的：到点只是记成“没回音”，对方照样在做，回信后来到了还会改成“已回信”；
// - 经中继站的要多留几分钟：中继站自己也要等 waitTimeoutMin，再加上它排队和跑模型的时间。
export const OPEN_MAX_MIN = 240;
export function deadlineOf(note: DiskNote, post: PostSettings, from = note.created!) {
  if (note.verification) return from + CHECK_LIMIT;
  if (note.via === SSH) return from + post.waitTimeoutMin * 60000;
  if (OWN_WATCH.includes(note.track?.method!)) return from + (Number(note.track!.limit) > 0 ? Number(note.track!.limit) : OPEN_MAX_MIN) * 60000;
  return from + (post.waitTimeoutMin + (note.via === 'relay' ? 3 : 0)) * 60000;
}

// model、effort：pigeon new 指定的模型和思考强度，没指定是空串；extra：retry_of、why、ctx 这些新增的字段
export function makeNote({ band, kind, replyTo, chain, count, from, to, via, text, now = Date.now(), track = {}, model = '', effort = '', extra = {} }: NoteInput): NewNote {
  return {
    band, chain: chain || band, count, kind, reply_to: replyTo || '', model, effort,
    from, to: { loft: to.loft!, loft_name: to.loft_name || (to.loft === LOCAL ? LOCAL_NAME : ''), agent: to.agent || 'codex', session: to.session || '', title: to.title || '', ...(to.cwd ? { cwd: to.cwd } : {}) },
    // track.machine：发件和看护的进程在哪台机器上，别的机器（共用数据目录时）不能拿 pid 判它死活。
    // （track.host 是中继要发到的那台设备，别混用）
    via, state: 'queued', created: now, updated: now, fingerprint: fingerprint(text), error: '', ...extra, track: { machine: os.hostname(), ...track },
  };
}

// 一个看护进程只跟一件活。先取文件变化再发布终态，避免页面读到已回信却缺变更的瞬间。
let sampling: Sampling | null = null;
async function endSampling(band: string) {
  const s = sampling;
  if (s?.id !== band) return;
  s.result ??= finishChanges(s);
  const changes = await s.result;
  if (sampling === s && !s.flushing) sampling = null;
  return changes;
}
async function flushSampling(band: string) {
  const s = sampling;
  if (s?.id !== band) return;
  s.flushing ??= (async () => {
    try {
      const changes = await endSampling(band);
      if (changes) await move(band, { changes }, undefined, true);
    } finally {
      if (sampling === s) sampling = null;
    }
  })();
  await s.flushing;
}

// 状态变了才发事件；force 时即使状态没变（比如只是标上暂停）也发一条
async function move(band: string, patch: NotePatch, extra?: EventText, force = false): Promise<DiskNote | null> {
  if (sampling?.id === band && TERMINAL.has(patch.state)) {
    const changes = await endSampling(band);
    if (changes) patch = { ...patch, changes };
  }
  const r = await patchNote(band, patch);
  // 扫描期间可能已经被外部 stop 抢先标成终态。只补变化，不让迟到的回信改写停止状态。
  if (!r && patch.changes && patch.state) return move(band, { changes: patch.changes }, undefined, true);
  if (r && (r.moved || force)) await report(r.note, extra);
  return r ? r.note : getNote(band);
}

// 只有 Pigeon 新起的单次执行有这条终态。续聊的等待仍可能从对方取到回信。
async function failExecution(note: DiskNote, detail: unknown, { code, error, track }: { code?: string; error?: string; track?: Partial<NoteTrack> } = {}) {
  const failure = classifyFailure(detail, code);
  const owned = note.kind === 'new' && note.via === 'queue' && OWN_WATCH.includes(note.track?.method!);
  return move(note.band!, { ...(owned ? { state: 'failed', failure } : { state: 'lost' }),
    progress: '', error: owned ? failureText(failure, error) : error || failureText(failure), ...(track && { track }) });
}

async function refuseNew(note: NewNote, error: string, reason: Refusal, preview: string) {
  note.state = 'refused'; note.error = error; note.reason = reason;
  await addNote(note);
  await report(note, { preview });
  return note;
}

// 派活原文（pigeon resend、应用里的“重发”用）：正文和重发时要带上的参数。发到别的电脑、设置为自动打码时存打码后的
const ORDER_KEYS = ['reason', 'reply-to', 'ctx-files', 'ctx-tokens', 'sandbox'];
function keepOrder(band: string, cmd: 'new' | 'send', text: string, args: PostArgs, extra: Record<string, unknown> = {}) {
  const a: Record<string, string> = {};
  for (const k of ORDER_KEYS) if (typeof args[k] === 'string' && args[k]) a[k] = args[k];
  saveOrder(band, { cmd, text, args: { ...a, ...extra } });
}

// 这几类附加信息从命令行来：--retry-of、--ctx-*、--reason（why 在问过应用之后才补全）
function extrasOf(args: PostArgs, text: string): Extra {
  const extra: Extra = { ctx: ctxOf(args, text), why: { kind: 'lead', reason: typeof args.reason === 'string' ? args.reason.trim() : '' } };
  if (typeof args['retry-of'] === 'string' && args['retry-of']) extra.retry_of = args['retry-of'];
  return extra;
}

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

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

// 正文：--stdin 从标准输入读（不出现在命令行里），--file 读文件，否则是命令行上的文字
async function bodyOf(args: PostArgs) {
  if (args.stdin) { try { return await readStdin(); } catch (e) { return { error: '读不了标准输入：' + (e as Error).message }; } }
  if (args.file) { try { return fs.readFileSync(String(args.file), 'utf8'); } catch (e) { return { error: '读不到消息文件：' + (e as Error).message }; } }
  return args._.join(' ');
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

/* ---------- 跨电脑发送前：查密钥、问用户 ---------- */
// 先检查完整正文和显式标题，再取首句、截到 40 字，避免截断的密钥逃过匹配。
const newTitle = (text: string, title?: string) => clip(title || text.trim().split(/[\r\n。！？]|[.!?]\s/, 1)[0], 40);

export function screenText(text: string, mode: SecretMode | false, kind: NoteKind, title?: string): Screened;
export function screenText(text: string, mode: SecretMode | false): Screen;
// warn 的确认面板需要原文，等待期间的事件用同一次检查得到的打码版。
export function screenText(text: string, mode: SecretMode | false, kind?: NoteKind, title = ''): Screen {
  const fresh = kind === 'new';
  const redact = () => {
    const body = maskSecrets(text), heading = maskSecrets(title);
    // 旧重发副本可能把从正文截出来的首句存成了显式标题。
    const derived = fresh && title && body.kinds.length && title === newTitle(text);
    return {
      text: body.text,
      title: fresh ? newTitle(body.text, derived ? '' : heading.text) : heading.text,
      kinds: [...new Set([...body.kinds, ...heading.kinds])],
    };
  };
  const safe = mode === 'mask' || mode === 'warn' ? redact() : null;
  const selected = mode === 'mask' ? safe! : { text, title: fresh ? newTitle(text, title) : title };
  const kinds = mode === 'warn' ? safe!.kinds : [];
  const masked = mode === 'mask' ? safe!.kinds : [];
  if (!kind) return { text: selected.text, kinds, masked };
  return { ...selected, kinds, masked, safe, redact: mode === 'off' ? redact : undefined };
}

// 问用户。先问 Pigeon 应用（它的面板里排队等用户决定），问不通才退回系统对话框。
// 返回 { ok: true, text } 可以发（text 是最终要发的正文）；或 { ok: false, reason, error }。
// 说明：弹不出系统框（不是 macOS、osascript 出错）时没人能确认，按"没人理"算，reason 记 timeout。
// kind：cross 跨设备发送；relay 接活的 agent 往下转派（本机的也问），两种共用同一个等待时间
async function askUser(note: ApprovalNote, post: PostSettings, sc: Screen, project: string | undefined, o: Output, kind: AskKind = 'cross'): Promise<Authorization> {
  const preview = clip(sc.safe?.text ?? sc.text, 80);
  const to = { ...note.to, title: sc.title ?? note.to.title };
  o.err(`等用户在 Pigeon 里确认（最多 ${post.crossTimeoutSec} 秒）……`);
  const act = await askApp({
    kind, band: note.band, from: note.from, to, preview, text: sc.text, files: (note.ctx && note.ctx.files) || [],
    project, rule: (note.why && note.why.rule) || '', secrets: sc.kinds, timeoutSec: post.crossTimeoutSec,
  });
  // 正文超过交给应用的上限：面板里只看得到前面一截。新版应用这时只给拦下；旧版应用可能照样回放行，这里也不认
  if ((act === 'release' || act === 'release_masked') && Array.from(sc.text).length > ASK_MAX_CHARS) {
    return { ok: false, reason: 'blocked', error: `正文有 ${Array.from(sc.text).length} 字，超过确认面板能显示的 ${ASK_MAX_CHARS} 字，看不全不能放行，没有发送。拆短一些再发。` };
  }
  if (act === 'release') return { ok: true, text: sc.text };
  if (act === 'release_masked') {
    const safe: { text: string; title?: string } = sc.safe || sc.redact?.() || { text: maskSecrets(sc.text).text };
    const masked = safe.text;
    // 重发也只能使用这次放行的版本。run 在放行后才保存，普通消息已预存一份。
    if (isBand(note.band)) {
      const order = readOrder(note.band);
      if (order) {
        const args = { ...order.args };
        if (args.title) args.title = safe.title ?? maskSecrets(args.title).text;
        else if (order.cmd === 'send' && safe.title && safe.title !== sc.title) args.sessionTitle = safe.title;
        if (args.reason) args.reason = maskSecrets(args.reason).text;
        if (!saveOrder(note.band, { cmd: order.cmd, text: masked, args })) {
          return { ok: false, reason: 'blocked', error: '无法更新打码后的重发副本，已取消发送。' };
        }
      }
    }
    return { ok: true, text: masked, title: safe.title };
  }
  if (act === 'block') return { ok: false, reason: 'blocked', error: deniedError() };
  if (act === 'timeout' || isPeer(note.from.loft) || note.via === SSH) return { ok: false, reason: 'timeout', error: timeoutError(post.crossTimeoutSec, 'Pigeon 里') };
  // 应用没开、请求失败或连接断了：退回系统对话框
  const c = confirmRemote({ band: note.band, from: note.from, kind: note.kind, ask: kind, to, project, text: sc.text, secrets: sc.kinds }, post.crossTimeoutSec);
  if (c.ok) return { ok: true, text: sc.text };
  return { ok: false, reason: c.reason === 'denied' ? 'blocked' : 'timeout', error: c.error };
}

// 发之前要不要问你、问哪一种：跨设备（cross）按“跨电脑发送前问我”；本机的按“接活的 agent 往下转派前问我”
const crossVia: (via: Delivery | undefined) => boolean = via => via === 'relay' || via === SSH;
function askKindOf(via: Delivery, from: NoteSender, raw: RawSettings, post: PostSettings, why?: DispatchReason): Approval {
  if (isPeer(from?.loft)) return dispatchPermission(from, raw) === 'ask' ? 'cross' : '';
  if (crossVia(via) && post.confirmRemote) return 'cross';
  return why?.ask || isRelayFrom(from, raw) ? 'relay' : '';
}

// 等确认时只有确认面板能核对原文，事件和任务记录先用打码版。放行后统一使用选定的版本。
async function queueDispatch(note: NewNote, post: PostSettings, sc: Screened, askKind: Approval, project: string | undefined, o: Output): Promise<Authorization> {
  note.state = askKind ? 'asking' : 'queued';
  const visible = askKind && sc.safe ? sc.safe : sc;
  note.to.title = visible.title!;
  if (TERMINAL.has((await addNote(note)).state)) return stoppedDispatch;
  await report(note, { preview: messageHead(visible.text, 80) });
  if (sc.masked.length) o.err(`已按设置自动打码：${sc.masked.join('、')}。`);
  if (!askKind) return { ok: true, text: sc.text };

  const a = await askUser(note, post, sc, project, o, askKind);
  if (!a.ok) {
    await move(note.band, { state: 'refused', reason: a.reason, error: a.error });
    return a;
  }
  if (crossVia(note.via)) {
    note.to.title = a.title ?? sc.title;
    await move(note.band, { state: 'queued', to: { title: note.to.title } }, { preview: messageHead(a.text, 80) });
  } else await move(note.band, { state: 'queued' });
  return a;
}

const blockedMessage = '接入设置禁止这个发件人继续派活。';
const disabledMessage = '收件方未添加或已停用。请在接入页检查该设备和 agent。';
// 暂时停用中的收件方不接新活，返回给派活方看的原因；用户在应用里点了“这次照派”就放行。
// 只在派活的入口判断：已经在跑、在等回信的不受影响
function snoozeKey(raw: Settings, agent: string, s: Snooze) {
  return JSON.stringify([agent, raw!.snooze![agent]!.at ?? null, s.until, s.reason]);
}

export async function snoozeApproval(raw: Settings, agent: string, from: NoteSender) {
  const s = snoozeOf(raw, agent);
  return s && from.agent === 'you' && await snoozeApproved(agent) ? snoozeKey(raw, agent, s) : '';
}

export function snoozeBlock(raw: Settings, agent: string, approval?: string) {
  const s = snoozeOf(raw, agent);
  return s && snoozeKey(raw, agent, s) !== approval ? snoozeMessage(agent, s) : '';
}
export async function authorizeRun({ taskId, from, brief, cwd, title, post, raw, why, approved }: RunAuthorization): Promise<RunDecision> {
  if (dispatchPermission(from, raw) === 'no') return { ok: false, error: blockedMessage };
  if (disabledAgent(raw, 'codex')) return { ok: false, error: disabledMessage };
  if (approved || !askKindOf('queue', from, raw, post, why)) return { ok: true, text: brief };
  // 复查只认本次任务已经取得的放行，不能占着并发位再弹确认。
  if (approved === false) return { ok: false, error: tr('cli.run.approvalChanged') };
  const note: ApprovalNote = { band: taskId!, kind: 'new', from, why, to: { loft: LOCAL, loft_name: LOCAL_NAME, agent: 'codex', title, cwd } };
  const result = await askUser(note, post, { text: brief!, kinds: [] }, path.basename(cwd!), makeOut({ json: true }), 'relay');
  return { ...result, approved: result.ok };
}

/* ---------- 真正送出 ---------- */
const stoppedDispatch: Refused = { ok: false, reason: 'blocked', error: '这件任务已经停下，没有发送。' };

async function receiverAllowed(note: DiskNote, raw: Settings) {
  if (!disabledAgent(raw, note.to!.agent!, note.to!.loft) &&
      (!isPeer(note.from!.loft) || dispatchPermission(note.from, raw) !== 'no')) return true;
  await move(note.band!, { state: 'refused', reason: 'blocked', paused: false, error: disabledMessage });
  return false;
}

async function refuseIfSnoozed(note: DiskNote, raw: Settings, approval?: string): Promise<Refused | null> {
  const error = snoozeBlock(raw, note.to!.agent!, isPeer(note.from!.loft) ? undefined : approval);
  if (!error) return null;
  await move(note.band!, { state: 'refused', reason: 'snoozed', paused: false, error });
  return { ok: false, reason: 'snoozed', error };
}

// 外部应用可能在命令回 ACK 之前就接手。先在 stop 使用的同一把日志锁下登记交接，再调用外部命令。
async function beginHandoff(note: DiskNote, handoff: Handoff, track: Partial<NoteTrack> = {}): Promise<Started | Refused> {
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
async function deliver(note: DiskNote, d: Wire<QueueJob>, post: PostSettings): Promise<LaunchResult> {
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
function launch(note: NewNote, d: OwnedJob, post: PostSettings, approval: Approval): Promise<Started | Refused>;
function launch(note: NewNote, d: WatchInput, post: PostSettings, approval: Approval): Promise<LaunchResult>;

async function launch(note: NewNote, d: WatchInput, post: PostSettings, approval: Approval): Promise<LaunchResult> {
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

const pausedText = (band: string, post: PostSettings) => [`消息已排上，编号 ${band}`,
  `Pigeon 现在是暂停的，这条消息先排着，继续之后会自己送出，不用重发（最多排 ${post.pauseMaxMin} 分钟，超过就不发了）。`,
  `看进展：node "${PIGEON_SCRIPT}" read ${band}`];

/* ---------- send ---------- */
export async function sendCmd(args: PostArgs) {
  const o = makeOut(args);
  const text = await bodyOf(args);
  if (typeof text !== 'string') return o.usage(64, text.error);
  if (!text.trim()) return o.usage(64, '消息是空的：pigeon send --to <对话> "要说的话"（或 --file <文件>、--stdin）');
  if (args.model || args.effort) return o.usage(64, '已有对话换不了模型和思考强度。要指定，请用 pigeon new 新开一条对话。');
  const { post, secrets, raw } = await loadSettings();
  const from = await originOf(sender(), { retryOf: args['retry-of'] });
  const { chain, count, warn, parent_id, error }: RouteResult = routeOf(args, from);
  if (error) return o.usage(64, error);
  const band = newBand();
  if (warn) o.err(warn);

  const target = String(args.to || '').trim();
  const asked = isBand(target) ? getNote(target) : null;
  const claude = agentOfArg(args.agent) === CLAUDE || asked?.to?.agent === CLAUDE;
  // 续聊沿用原任务的目录。可改不沿用上一轮，这一轮没写就是只读
  const root = claude && asked?.to?.agent === CLAUDE ? asked.to.session! : '', bound = claude && claudeBinding(root, from);
  if (claude) {
    if (!bound) return o.usage(64, tr(asked?.to?.agent === CLAUDE && asked.access ? 'cli.claude.resumeUnavailable' : 'cli.claude.single'));
    if (args.cwd) return o.usage(64, tr('cli.claude.resumeDir'));
    if (args.sandbox && !Object.hasOwn(CLAUDE_ACCESS, args.sandbox)) return o.usage(64, tr('cli.claude.access'));
  }
  const res: TargetResult = claude ? { ok: true, target: { loft: LOCAL, loft_name: LOCAL_NAME, session: root, title: (bound as NonNullable<ReturnType<typeof claudeBinding>>).title, cwd: (bound as NonNullable<ReturnType<typeof claudeBinding>>).cwd, agent: CLAUDE } } : resolveTarget(args.to);
  if (res.ok && (res.target.agent === 'opencode' || agentOfArg(args.agent) === 'opencode')) {
    if (res.target.agent !== 'opencode' || !isBand(target) || args.sandbox || args.cwd ||
        !boundSession(raw,acpRoute(raw,'opencode').profile,res.target.session!,from,res.target.cwd))
      return o.usage(64,tr('cli.acp.resumeUnavailable'));
  }
  if (!res.ok && !res.notFound) {
    o.usage(64, res.error);
    if (res.candidates) o.err(res.candidates.slice(0, 8).map(c => `  ${c.id}  ${c.title || ''}`).join('\n'));
    return 64;
  }
  const to: Partial<Target> & Pick<Target, 'title'> = res.ok ? res.target : { loft: LOCAL, loft_name: LOCAL_NAME, session: '', title: String(args.to || '') };
  // 标题：--title 写了就用；这条对话是 Pigeon 开的就沿用开的时候给的（pigeon new、pigeon run 的 --title；Codex 那边的标题是说明的第一行，几条都一样）
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const via = to.loft === LOCAL ? 'queue' : 'relay';
  // 重发时沿用已经打码的会话名，避免从设备缓存重新读出原名。
  const savedTitle = via === 'relay' && typeof args.sessionTitle === 'string' && args.sessionTitle;
  const heading = title || savedTitle || (res.ok && pigeonTitleOf(to.session)) || to.title;
  const sc = screenText(text, via === 'relay' && secrets.mode, 'send', heading);
  to.title = sc.safe?.title ?? sc.title;
  const extra = extrasOf(args, text);
  if (parent_id) extra.parent_id = parent_id;
  const note = makeNote({ band, kind: 'send', replyTo: args['reply-to'], chain, count, from, to, via, text, extra, track: { asker: process.pid } });
  // send 的 to.title 也可能是沿用的会话名。只有本次明确提供的标题可用作任务名。
  if (title) note.to.explicit_title = true;
  // 原文先存下：没发出（没人理、连不上）的，用户也能点重发。收件人写成解析好的“对话@设备”
  const retry: { to?: string; title?: string; sessionTitle?: string } = { to: to.agent === 'opencode' || to.agent === CLAUDE ? to.session : res.ok && to.session ? `${to.session}@${to.loft}` : String(args.to || '') };
  if (title) retry.title = sc.title;
  else if (savedTitle || sc.title !== heading) retry.sessionTitle = sc.title;
  keepOrder(band, 'send', sc.text, args, retry);
  if (dispatchPermission(from, raw) === 'no') return o.notReady(note, blockedMessage, 1, 'blocked');
  if (!res.ok) { await refuseNew(note, res.error, 'no_target', messageHead(text, 80)); return o.refused(note, res.error, 'no_target'); }
  if (disabledAgent(raw, note.to.agent, note.to.loft)) return o.notReady(note, disabledMessage, 1, 'blocked');
  const snoozeOK = await snoozeApproval(raw, note.to.agent, from);
  const resting = snoozeBlock(raw, note.to.agent, snoozeOK);
  if (resting) return o.notReady(note, resting, 1, 'snoozed');
  if (overHops(count, post.maxHops)) {
    const err = `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，为防止 agent 互相无限传话，不再发送。`;
    await refuseNew(note, err, 'max_hops', messageHead(sc.safe?.text ?? sc.text, 80)); return o.refused(note, err, 'max_hops');
  }
  if (to.agent === CLAUDE) {
    note.track!.cwdStamp = cwdStamp(to.cwd!);
    return launchOther(o, note, { agent: CLAUDE, session: to.session, cwd: to.cwd, access: CLAUDE_ACCESS[args.sandbox as keyof typeof CLAUDE_ACCESS || 'read-only'], snoozeApproval: snoozeOK }, post, args, text);
  }
  if (to.agent === DSH || to.agent === AGY || to.agent === 'opencode') return launchOther(o, note, { agent: to.agent, session: to.session, cwd: to.cwd || '', via: to.via || '', mode: sandboxArg(args), snoozeApproval: snoozeOK }, post, args, text);
  const bin = codexBin();
  if (!bin) return o.notReady(note, 'Codex 不可用：没找到 codex 命令（ChatGPT 应用里自带的也没有）。');

  // codex exec 开的对话（pigeon run、本机 pigeon new 开的）：Codex 桌面应用不替这种对话接排队的消息（实测排进去就一直躺在
  // 队列里，2026-12-16），所以不走 codex queue，由看护进程接着这条对话跑一轮（exec resume），和本机新开对话一样能等到回信、能停
  let resume = null;
  if (args.sandbox !== undefined) return o.usage(64, tr('cli.codex.sandboxResume'));
  if (via === 'queue') {
    if (isRelay(post, to.session!)) return o.usage(64, '这条是中继站对话，不能直接给它发消息。');
    if (to.archived) { const e = `对话「${to.title}」已归档，对方收不到。`; await refuseNew(note, e, 'no_target', messageHead(text, 80)); return o.refused(note, e, 'no_target'); }
    if (to.source === 'exec') {
      const r = runOfThread(to.session!);
      // 那件 run 还在跑：两边同时往一条对话里写会乱，先等它做完或停掉
      if (r && r.status === 'running' && r.pid && pidAlive(r.pid)) return o.notReady(note, tr('cli.send.runBusy', { id: r.id }));
      // 只继承原任务明确指定的权限。自动档要等启动前按原任务类型和最新设置计算。
      const first = readJournal().notes.find(n => n.kind === 'new' && n.to?.session === to.session && n.track?.sandbox);
      resume = { cwd: to.cwd || r?.cwd || '', sandbox: first?.track!.sandbox || r?.sandbox, kind: r?.kind };
    }
  } else {
    const rs = relayStatus(post, to.loft);
    if (!rs.ok) return o.notReady(note, rs.error);
    if (!codexAppRunning()) return o.notReady(note, HINT_APP);
  }

  note.why = await whyOf(args.reason, text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
  if (resume) {
    const rollout = to.rollout || (getThread(to.session!) || {}).rollout || findRollout(to.session);
    Object.assign(note.track, { method: 'resume', cwd: resume.cwd, rollout, offset: fileSize(rollout) });
  }
  note.track.deadline = deadlineOf(note, post);
  if (via === 'relay') Object.assign(note.track, { host: to.loft });
  const askKind = askKindOf(via, from, raw, post, note.why);
  const approved = await queueDispatch(note, post, sc, askKind, '', o);
  if (!approved.ok) return o.refused(note, approved.error, approved.reason);
  const sendText = approved.text;
  const message = sendText.trimEnd() + footer(band, from);
  const d: CodexJob | QueueJob = resume ? { type: 'resume', session: to.session!, message, ...resume }
    : via === 'queue'
    ? { type: 'local', session: to.session!, message }
    : { type: 'relay', instr: sendInstruction({ band, threadId: to.session!, hostId: to.loft!, title: note.to.title, loftName: to.loft_name, body: message, waitMin: post.waitTimeoutMin }) };

  const r = await launch(note, { ...d, snoozeApproval: snoozeOK }, post, askKind);
  if (r.uncertain) { saveBody(note.band, sendText); return o.unconfirmed(note, r.error); } // 可能已送达，留着原文供核对和重发
  if (!r.ok) return o.refused(note, r.error, r.reason);
  saveBody(note.band, sendText); // 送出去（或排进暂停）以后才存，存的是真正发出去的样子（选了打码就是打码后的）；拦下、没人理、没送出的不留
  if (r.paused) { o.say(...pausedText(band, post)); return o.done(0, { ok: true, band, state: 'queued', paused: true }); }
  const warnApp = via === 'queue' && !resume && !codexAppRunning() ? '\n提示：Codex 桌面应用没开，消息会一直排着队，打开应用后才会被接手。' : '';
  o.say(`消息已发出，编号 ${band}`,
    `收件人：${note.to.title || to.session}${to.loft === LOCAL ? '（本机）' : `@${to.loft_name}（经中继站转发，会跑一轮模型，有 token 成本）`}` + warnApp + (resume ? '\n' + tr('cli.send.viaResume') : ''),
    `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
  if (args.wait && !o.json) return waitCmd({ _: [band], timeout: args.timeout });
  return o.done(0, { ok: true, band, state: 'flying' });
}

/* ---------- new ---------- */
export async function verifyCmd(args: PostArgs) {
  const { raw } = await loadSettings();
  const { verification, text, error } = challenge(raw, args.agent, args.mode);
  if (error) return makeOut(args).usage(64, error);
  // 正文、标题、目录、权限和超时不接受调用方覆盖。
  const title = verification!.purpose === 'dispatch' ? tr('cli.check.dispatchTitle') : tr('cli.check.title');
  return newCmd({ agent: verification!.agent, title, _: [text!], json: !!args.json,
    wait: !!args.wait, timeout: 4, ...(verification!.agent === DSH ? { sandbox: 'read-only' } : {}) }, verification);
}

// inbound：别的电脑经 SSH 派来的，编号、发件人和第几程由它定（remote-serve.mjs 核对过）
export async function newCmd(args: PostArgs, verification: NoteVerification | null = null, inbound: Inbound | null = null) {
  const o = makeOut(args);
  const text = await bodyOf(args);
  if (typeof text !== 'string') return o.usage(64, text.error);
  if (!text.trim()) return o.usage(64, '消息是空的：pigeon new --loft <设备> --title "标题" "要说的话"（或 --stdin）');
  const model = typeof args.model === 'string' ? args.model.trim() : '';
  const effort = typeof args.effort === 'string' ? args.effort.trim().toLowerCase() : '';
  if (args.model === true || args.effort === true) return o.usage(64, '--model 和 --effort 后面要跟值，比如 --model gpt-6-luna --effort high');
  const agent = agentOfArg(args.agent || 'codex');
  // DSH 有自己的档位（off / low / high / max），派出前按它的配置核对
  if (effort && agent !== DSH && !EFFORTS.includes(effort)) return o.usage(64, `思考强度只能是 ${EFFORTS.join(' / ')}，收到「${args.effort}」。`);
  if (!agent) return o.usage(64, tr('cli.new.unknownAgent', { agent: args.agent }));
  if (agent === CLAUDE && (effort || model || args.session || args['session-id'] || args.resume || args.continue || args.to))
    return o.usage(64, tr('cli.claude.single'));
  if (isAcp(agent) && (effort || model)) return o.usage(64, tr('cli.acp.model'));
  if (agent === MMX && (effort || (model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(model)))) return o.usage(64, 'MiniMax 文本任务只支持模型名，不接受 --effort。');
  const { post, secrets, raw } = await loadSettings();
  const from = inbound ? inbound.from : await originOf(sender(), { retryOf: args['retry-of'] });
  const { chain, count, warn, parent_id, error }: RouteResult = inbound ? { chain: '', count: inbound.count } : routeOf(args, from);
  if (error) return o.usage(64, error);
  if (warn) o.err(warn);
  const band = inbound?.band || newBand();
  // 本机频道只写入发件端点。永远不拼进 Claude 的正文、启动参数或工作目录。
  const channel = args.channel;
  if (agent === CLAUDE && from.agent === 'you' && typeof channel === 'string' && channel &&
      channel.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(channel) && channel !== '.' && channel !== '..') from.channel = channel;
  // Claude Code 不读其他客户端的项目或会话。
  // Codex 验证只在看护进程新建的空目录里运行，审批和任务记录也不绑定发件项目。
  const local = !args.loft || args.loft === LOCAL;
  const noProject = local && (agent === CLAUDE || (agent === 'codex' && !!verification));
  const lofts = noProject ? [] : [...readLofts().lofts.filter(l => !isPeer(l.id)), ...remoteCfg(raw).devices];
  let loft = findLoft(lofts, args.loft || LOCAL);
  if (loft?.error) return o.usage(64, loft.error);
  if (agent === CLAUDE && loft && loft.id !== LOCAL && !isPeer(loft.id)) return o.usage(64, tr('cli.claude.single'));
  if (!noProject && loft && loft.id === LOCAL) loft = { ...loft, projects: listProjects() };
  if (!loft) return o.usage(64, `没找到设备「${args.loft}」。先跑 pigeon lofts；远程设备要先 pigeon lofts --refresh`);
  if (isPeer(loft.id)) return newRemote(o, args, { band, agent, loft, text, model, effort, from, chain, count, parent_id, post, raw });
  // 本机 Claude Code 只用这次写明的目录，有目录默认只读。SSH 来件只收文字。
  let claude = null;
  if (!inbound && agent === CLAUDE && (args.cwd || args.sandbox)) {
    if (typeof args.cwd !== 'string' || !args.cwd.trim() || (args.sandbox && !Object.hasOwn(CLAUDE_ACCESS, args.sandbox))) return o.usage(64, tr('cli.claude.access'));
    const dir = claudeProject(args.cwd.trim());
    if (dir.error) return o.usage(64, dir.error);
    claude = { cwd: dir.cwd, access: CLAUDE_ACCESS[args.sandbox as keyof typeof CLAUDE_ACCESS || 'read-only'] };
  }
  let sandbox = '';
  if (agent === 'codex' && args.sandbox !== undefined) {
    if (loft.id !== LOCAL) return o.usage(64, tr('cli.codex.sandboxRemote'));
    const picked = codexSandbox(args.sandbox, raw.codex || {});
    if (picked.error) return o.usage(64, picked.error);
    sandbox = picked.sandbox!;
  }
  const exact = loft.id !== LOCAL && (!!process.env.PIGEON_SEND_ID || args.projectPinned === true);
  const pr = resolveProject(loft, noProject ? '' : args.project, { exact });
  if (!pr.ok) return o.usage(64, pr.error);
  if (agent !== 'codex' && loft.id !== LOCAL) return o.usage(64, `${AGENT_NAME[agent]} 只能在这台 Mac 上新开对话。`);
  const via = loft.id === LOCAL ? 'queue' : 'relay';
  const supplied = typeof args.title === 'string' ? args.title.trim() : '';
  const sc = screenText(text, via === 'relay' && secrets.mode, 'new', supplied);
  const title = sc.safe?.title ?? sc.title;
  const to: Partial<NoteTarget> = { loft: loft.id, loft_name: loft.name, session: '', title, agent };
  const extra = extrasOf(args, text);
  if (parent_id) extra.parent_id = parent_id;
  if (!noProject && loft.id === LOCAL) {
    const setDir = agent !== 'codex' && process.env.PIGEON_SEND_ID
      ? String(agentCfg(raw, agent).cwd || '').trim().replace(/^~(?=\/|$)/, HOME) || HOME : '';
    to.cwd = path.resolve(pr.project?.path || args.cwd || setDir || process.cwd());
  }
  if (claude) to.cwd = claude.cwd;
  // 模型和思考强度：本机新开对话由 codex exec 的 -m 和 -c 指定；经中继站的写进 create_thread 的 model 和 thinking
  const note = makeNote({ band, kind: 'new', replyTo: args['reply-to'], chain, count, from, to, via, text, model, effort, extra, track: { asker: process.pid, ...(inbound ? { inbound: 'running' } : {}) } });
  if (to.cwd) note.track.cwdStamp = cwdStamp(to.cwd!);
  if (verification) {
    note.verification = verification;
    delete note.ctx;
  } else if (!inbound && agent === CLAUDE) {
    keepOrder(band, 'new', text, args, { agent, loft: LOCAL, title, ...(claude ? { cwd: claude.cwd } : {}), ...(from.channel ? { channel: from.channel } : {}) });
  } else if (!inbound) {
    // 重发绑定实际解析出的目录或设备项目 id。设置、项目别名和最近会话之后都可能改变。
    const destination = via === 'relay' ? { project:pr.project!.id!, projectPinned:true } : { cwd:to.cwd };
    // 原样发送时保留完整显式标题，重发若改选打码，不能只检查截断后的片段。
    const retryTitle = via === 'relay' && secrets.mode !== 'mask' && supplied ? supplied : sc.title;
    keepOrder(band, 'new', sc.text, args, {
      loft: loft.id, title: retryTitle, ...(agent !== 'codex' ? { agent } : {}), ...destination,
      ...(model ? { model } : {}), ...(effort ? { effort } : {}),
    });
  }
  if (dispatchPermission(from, raw) === 'no') return o.notReady(note, blockedMessage, 1, 'blocked');
  if (disabledAgent(raw, agent, loft.id)) return o.notReady(note, disabledMessage, 1, 'blocked');
  const snoozeOK = inbound ? '' : await snoozeApproval(raw, agent, from);
  const resting = snoozeBlock(raw, agent, snoozeOK);
  if (resting) return o.notReady(note, resting, 1, 'snoozed');
  if (overHops(count, post.maxHops)) {
    const err = `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，不再发送。`;
    await refuseNew(note, err, 'max_hops', messageHead(sc.safe?.text ?? sc.text, 80)); return o.refused(note, err, 'max_hops');
  }
  if (agent === CLAUDE) return launchOther(o, note, { agent, ...claude, snoozeApproval: snoozeOK }, post, args, text);
  if (agent !== 'codex') {
    // 目录：命令里写的 > 在 Pigeon 应用里派的用设置里的（没设就是主目录）> 当前目录（Claude Code 派的就是它的项目）
    const cwd = to.cwd!;
    if (!fs.existsSync(cwd!)) return o.usage(64, `项目目录不存在：${cwd}`);
    note.to.cwd = cwd;
    return launchOther(o, note, { agent, session: '', cwd, model, effort, title, mode: sandboxArg(args), snoozeApproval: snoozeOK }, post, args, text);
  }
  const bin = codexBin();
  if (!bin) return o.notReady(note, 'Codex 不可用：没找到 codex 命令（ChatGPT 应用里自带的也没有）。');

  let cwd = '';
  if (via === 'queue') {
    // 本机新开对话：后台看护进程跑 codex exec，对话会留在 Codex 应用里
    cwd = to.cwd || '';
    if (!verification && !fs.existsSync(cwd)) return o.usage(64, `项目目录不存在：${cwd}`);
  } else {
    const rs = relayStatus(post, loft.id);
    if (!rs.ok) return o.notReady(note, rs.error);
    if (!codexAppRunning()) return o.notReady(note, HINT_APP);
  }

  note.why = await whyOf(args.reason, text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
  if (via === 'queue') Object.assign(note.track, { method: 'exec', cwd, offset: 0, ...(sandbox ? { sandbox } : {}) });
  else Object.assign(note.track, { host: loft.id, project: pr.project!.id! });
  note.track.deadline = verification ? note.created + CHECK_LIMIT : deadlineOf(note, post);
  const askKind = askKindOf(via, from, raw, post, note.why);
  const approved = await queueDispatch(note, post, sc, askKind, pr.project ? pr.project!.name : path.basename(cwd), o);
  if (!approved.ok) return o.refused(note, approved.error, approved.reason);
  const sendText = approved.text;
  const message = note.verification ? sendText : sendText.trimEnd() + footer(band, from);
  const d: CodexJob | QueueJob = via === 'queue'
    ? { type: 'exec', message, cwd, model, effort, ...(sandbox ? { sandbox } : {}) }
    : { type: 'relay', instr: newInstruction({ band, projectId: pr.project!.id!, projectName: pr.project!.name, loftName: loft.name, title: note.to.title, body: message, waitMin: post.waitTimeoutMin, model, effort }) };

  if (verification?.purpose === 'dispatch') {
    d.dispatchCheck = { startedAt: Number(process.env.PIGEON_FROM_MCP_STARTED_AT), approved: !!askKind };
    if (!canLaunchDispatchCheck((await loadSettings()).raw, note, d.dispatchCheck)) {
      const error = tr('cli.check.dispatchIdentity');
      await move(band, { state: 'refused', reason: 'blocked', error });
      return o.refused(note, error, 'blocked');
    }
  }
  const r = await launch(note, { ...d, snoozeApproval: snoozeOK }, post, askKind);
  if (r.uncertain) { saveBody(note.band, sendText); return o.unconfirmed(note, r.error); } // 可能已送达，留着原文供核对和重发
  if (!r.ok) return o.refused(note, r.error, r.reason);
  saveBody(note.band, sendText); // 送出去（或排进暂停）以后才存，存的是真正发出去的样子（选了打码就是打码后的）；拦下、没人理、没送出的不留
  if (r.paused) { o.say(...pausedText(band, post)); return o.done(0, { ok: true, band, state: 'queued', paused: true }); }
  o.say(`消息已发出，编号 ${band}（新开对话「${note.to.title}」）`,
    `设备：${loft.name}${via === 'relay' ? '（经中继站转发，会跑一轮模型，有 token 成本）' : ''}`,
    `模型：${modelLabel(note) || (via === 'relay' ? '对方设备的默认设置' : '本机 Codex 设置')}`,
    `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
  if (args.wait && (!o.json || note.verification)) return waitCmd({ _: [band], timeout: args.timeout, json: o.json });
  return o.done(0, { ok: true, band, state: 'flying' });
}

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

/* ---------- 后台看护 ---------- */
// 暂停中排着的消息：每隔一个轮询间隔（默认 2 秒）读一次设置文件，继续了就送出，超过 pause_until 就不送了。
// 返回 true 表示可以送了；false 表示已经处理完（记成没发出，或者消息被别处改了）。
async function waitResume(band: string) {
  for (;;) {
    const cur = getNote(band);
    if (!cur || cur.state !== 'queued' || !cur.paused) return false;
    if (!isPaused(cur.to!.loft!)) return true;
    if (Date.now() > ((cur.track && cur.track.pause_until) || 0)) {
      await move(band, { state: 'refused', reason: 'timeout', paused: false, error: '暂停了太久一直没继续，这条消息没有发送。不要自动重发，需要的话请用户决定。' });
      return false;
    }
    await sleep(pollMs());
  }
}

// 看护进程起的子进程（codex exec、dsh、agy）：detached 自成一组，被停下时整组停
let watchChild: ChildProcess | null = null;
function adoptChild(band: string, child: ChildProcess) {
  watchChild = child;
  if (!child?.pid) return;
  const spawnedAt = windows ? inspectJob(child.pid) : Date.now();
  patchNote(band, { track: { pgid: child.pid, spawnedAt } }).then(r => {
    // 用户可能在作业刚启动、任务记录还没写入 PID 时就点了停止。
    if (windows && r?.note.state === 'stopped' && child.exitCode === null) child.kill();
  }).catch(() => {});
}

export async function watch(band: string) {
  let note = getNote(band);
  if (!note) return 1;
  if (TERMINAL.has(note.state)) return 0;
  // 被停下（pigeon stop、应用里点停止，或者别的原因收到 SIGTERM / SIGINT / SIGHUP）：先停掉自己起的进程组，记成已停止再退出。
  // pigeon stop 会先记好已停止，这里的那一笔就不再动
  let stopping = false, scratch: string | undefined, stoppingWork: Promise<void> | undefined;
  const inbound = !!note.track?.inbound;
  const cancel = new AbortController();
  const clean = () => { if (scratch) { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch {} } };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    stoppingWork = (async () => {
      cancel.abort();
      try { if (watchChild?.pid) await killGroup(watchChild.pid, { graceMs: 2000 }); } catch {}
      try {
        const now = getNote(band), gone = !groupAlive(watchChild?.pid);
        if (!TERMINAL.has(now?.state)) await move(band, gone ? { state: 'stopped', progress: '', error: tr('cli.stop.watcherSignal') } : unsureStop(now!));
        else if (now!.stop_unconfirmed && gone) await move(band, { state: 'stopped', error: killedText(now!) });
        if (inbound && getNote(band)?.track?.stop_outcome === 'unconfirmed' && !groupAlive(watchChild?.pid))
          await patchNote(band, { track: { stop_outcome: 'killed' } });
      } catch {}
      try { await flushSampling(band); } catch {}
      clean();
      if (!inbound) process.exit(0);
    })();
  };
  const unlisten = onStopSignals(stop);
  // 看护进程持有进程组，服务重启、平台无法发信号或无法核对 PID 时也能执行取消。
  const stopPoll = inbound || OWN_WATCH.includes(note.track?.method!) ? setInterval(() => {
    const n = getNote(band);
    if (n?.state === 'stopped' || n?.stop_unconfirmed) stop();
  }, Math.min(250, pollMs())) : null;
  // 一起来就自己登记：发件的命令在“起了看护进程、还没写下它的 pid”时被停掉，也不会被当成没人管
  try { note = (await patchNote(band, { track: { watcher: process.pid } }))?.note || note; } catch {}
  try {
    const method = (note.track && note.track.method) || '';
    const needBody = note.paused || OWN_WATCH.includes(method);
    let d: WatchPacket | null = null;
    if (needBody) { try { d = JSON.parse(await readStdin()); } catch {} }
    if (note.via !== SSH && (note.to!.agent === CLAUDE || method === CLAUDE_METHOD || d?.agent === CLAUDE || d?.type === CLAUDE_METHOD)) {
      const t = note.track!, project = !!note.access;
      if (note.to!.agent !== CLAUDE || method !== CLAUDE_METHOD || d?.type !== method || d.agent !== CLAUDE ||
          (project ? !['read', 'edit'].includes(note.access!) || !t.cwd || t.cwd !== note.to!.cwd || !t.cwdStamp : note.kind !== 'new' || t.cwd || note.to!.cwd) ||
          (d.access || '') !== (note.access || '') || (d.cwd || '') !== (t.cwd || '') || (d.session || '') !== (note.to!.session || '') ||
          (note.kind === 'new' ? !!note.to!.session || (project && !t.claudeSession) : !note.to!.session) || note.to!.loft !== LOCAL || note.via !== 'queue' || note.model || note.effort ||
          note.track!.machine !== os.hostname() || !Number.isFinite(note.track!.deadline) ||
          typeof d.message !== 'string' || !d.message.trim()) {
        await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.claude.single') });
        return 1;
      }
    }
    if (note.paused) {
      if (!d) { await move(band, { state: 'refused', reason: 'offline', paused: false, error: '看护进程没收到消息内容，没有发送。' }); return 1; }
      if (!await waitResume(band)) return 0;
      const { post, raw, codex } = await loadSettings();
      const origin = d.pausedSender, permission = origin && dispatchPermission(note.from,raw,origin);
      const mustConfirm = crossVia(note.via) && post.confirmRemote && origin?.approval !== 'cross';
      if (!origin || permission === 'no' || (permission !== 'direct' && !origin.approval) || mustConfirm) {
        await move(band, { state:'refused', reason:'blocked', paused:false, error:tr('cli.post.permissionChanged') });
        return 1;
      }
      const blocked = OWN_CODEX.includes(method) && launchSandbox(d, codex, method === 'resume').error;
      if (blocked) {
        await move(band, { state: 'refused', reason: 'blocked', paused: false, error: blocked });
        return 1;
      }
      delete d.pausedSender;
      // 继续了：清掉暂停标记，等回信的时限从现在算起
      note = await move(band, { state: 'queued', paused: false, track: { deadline: deadlineOf(note, post, Date.now()) } });
      if (note?.state !== 'queued') return 0;
      if (!OWN_WATCH.includes(d.type!)) {
        const r = await deliver(note, d as Wire<QueueJob>, post);
        if (!r.ok) return 0;
      }
    }
    note = getNote(band);
    if (!note || TERMINAL.has(note.state)) return 0;
    if (method === CLAUDE_METHOD) {
      if (await refuseIfSnoozed(note, readSettingsFile().raw, note.track?.snoozeApproval)) return 1;
      if (!note.track!.cwd) return await watchClaude(note, d as Packet<'claude-code'>, cancel.signal);
    }
    if (note.verification) {
      // 不在用户项目里进行首单验证；只清理本进程创建的临时目录，绝不使用记录里的路径做清理。
      const { raw } = await loadSettings();
      if (disabledAgent(raw, note.to!.agent!) || !raw.agents?.[note.to!.agent!]?.added || method === 'agy') {
        await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.check.target') });
        return 1;
      }
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-check-'));
      note.track = { ...note.track, cwd: scratch, deadline: Date.now() + CHECK_LIMIT };
      d = { ...d, cwd: scratch, sandbox: 'read-only' };
    }
    if (['exec', 'resume', 'dsh', 'agycli', 'acp', CLAUDE_METHOD].includes(method) && note.track!.cwd && !note.verification) {
      const cwd = note.track!.cwd;
      if (!fs.existsSync(cwd) || (note.track!.cwdStamp !== undefined &&
          (!note.track!.cwdStamp || note.track!.cwdStamp !== cwdStamp(cwd)))) {
        await move(band, { state: 'refused', reason: 'no_target', error: tr('cli.order.projectChanged') });
        return 1;
      }
      await beginChanges({ id: band, cwd });
      sampling = { id: band, cwd };
      if (stopping || TERMINAL.has(getNote(band)?.state)) { discardChanges(band); sampling = null; return 0; }
    }
    if (method === CLAUDE_METHOD) return await watchClaude(note, d as Packet<'claude-code'>, cancel.signal);
    if (OWN_WATCH.includes(method) && method !== 'agy') {
      const settings = await loadSettings();
      if (stopping || TERMINAL.has(getNote(band)?.state) || !await receiverAllowed(note, settings.raw)) return 0;
      if (await refuseIfSnoozed(note, settings.raw, note.track?.snoozeApproval)) return 1;
      if (method === REMOTE) return await watchRemote(getNote(band) || note, d as Wire<RemoteJob>, settings, cancel.signal);
      if (method === 'mmx') return await watchMiniMax(note, d as Packet<'mmx'>);
      if (OWN_CODEX.includes(method)) return await watchExec(note, d as Wire<CodexJob>, settings);
    }
    if (method === 'acp') return await watchAcp(note, d as Packet<'acp'>, cancel.signal);
    if (method === 'dsh') return await watchDsh(note, d as Packet<'dsh'>);
    if (method === 'agy') return await watchAgy(getNote(band) || note, d as Packet<'agy'>);
    if (method === 'agycli') return await watchAgyCli(note, d as Packet<'agycli'>);
    return await followQueued(band, (getNote(band)!.track && getNote(band)!.track!.deadline) || note.created! + POST_DEFAULTS.waitTimeoutMin * 60000);
  } catch (e) {
    await failExecution(note!, e, { error: '看护进程出错：' + oneLine(maskSecrets((e as Error).message).text, 160) });
    return 1;
  } finally {
    clearInterval(stopPoll!);
    if (stoppingWork) await stoppingWork;
    unlisten();
    clean();
    await flushSampling(band);
  }
}

async function watchExec(note: DiskNote, d: Wire<CodexJob>, { codex: s, raw }: LoadedSettings) {
  const band = note.band!;
  const message = d && d.message || '';
  if (!message.trim()) { await failExecution(note, '缺少任务正文', { error: '看护进程没收到消息内容，没有发送。' }); return 1; }
  const bin = codexBin();
  if (note.verification?.purpose === 'dispatch' && !canLaunchDispatchCheck(raw, note, d.dispatchCheck)) {
    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.check.dispatchIdentity') });
    return 1;
  }
  const t = note.track!;
  // resume：接着已有的、codex exec 开的对话（pigeon run、本机 pigeon new 开的）跑一轮。用那条对话自己的模型；正文从标准输入给
  const resume = t.method === 'resume';
  // 验证目录即使在启动前消失也不能回退到用户主目录。
  const cwd = note.verification ? t.cwd! : t.cwd || HOME;
  const model = d.model || s.model, effort = d.effort || s.effort; // 命令行指定的优先，其次是设置
  const picked = launchSandbox(d, s, resume);
  if (picked.error) {
    await move(band, { state: 'refused', reason: 'blocked', paused: false, error: picked.error });
    return 1;
  }
  const sandbox = picked.sandbox!;
  const cliArgs = ['exec', '--json', '--skip-git-repo-check', '-C', cwd, '-s', sandbox];
  if (resume) cliArgs.push('resume', note.to!.session!, '-');
  else {
    if (model) cliArgs.push('-m', model);
    if (effort) cliArgs.push('-c', `model_reasoning_effort="${effort}"`);
    cliArgs.push(windows ? '-' : message);
  }
  // detached：自成一个进程组，停的时候连它起的孙进程一起停
  const child = spawnJob(bin!, cliArgs, { cwd, stdio: [resume || windows ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true, env: childAgentEnv('codex', band) });
  // 退出的事件马上接住：下面要先写一笔状态（要拿锁，可能等一会儿），子进程跑得快的话那时已经退出了，再接就漏了
  const closed = new Promise<number | null>(r => { child.on('close', r); child.on('error', () => r(-1)); });
  adoptChild(band, child);
  if (resume || windows) { child.stdin!.on('error', () => {}); child.stdin!.end(message); }
  // 输出的处理要在任何 await 之前接上：子进程退出时没人接的输出会被 Node 直接丢掉。“进行中”这一笔排在最前面，后面的状态跟着它写
  let buf = '', last = '', turnError = '', streamError = '', turnDetail;
  let started = false, completed = false, failed = false, timedOut = false;
  let pending = move(band, { state: 'flying' }).catch(() => {});
  const killer = setTimeout(() => { timedOut = true; if (child.pid) killGroup(child.pid, { graceMs: 5000 }).catch(() => {}); }, Math.max(1000, t.deadline! - Date.now()));
  const parseEvent: (line: string) => void = line => {
    let ev: ExecEvent; try { ev = JSON.parse(line); } catch { return; }
    if (!ev?.type) return;
    if (ev.type === 'thread.started' && ev.thread_id) {
      pending = pending.then(() => move(band, { state: 'delivered', to: { session: ev.thread_id } }));
    }
    if (ev.type === 'turn.started') started = true;
    if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
      started = true;
      const { phase, text } = ev.item;
      if ((!phase || phase === 'final_answer') && typeof text === 'string' && text.trim()) last = text;
    }
    // error 可能只是重连，turn.failed 即使没带说明也表示这一轮失败。
    if (ev.type === 'turn.completed') completed = true;
    if (ev.type === 'turn.failed') {
      failed = true;
      turnDetail = ev.error;
      turnError = ev.error?.message || ev.message || '';
    }
    if (ev.type === 'error') streamError = ev.error?.message || ev.message || streamError;
  };
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      parseEvent(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  let errTail = '';
  child.stderr!.on('data', c => { errTail = (errTail + c.toString('utf8')).slice(-2000); });
  const code = await closed;
  clearTimeout(killer);
  if (buf) parseEvent(buf);
  if (child.pid && groupAlive(child.pid)) await killGroup(child.pid, { graceMs: 2000 });
  await pending;
  const fresh = getNote(band);
  if (!fresh || (TERMINAL.has(fresh.state) && fresh.state !== 'lost')) return 0;
  const p = progressOf(fresh);
  const failedTurn = failed || p.state === 'lost';
  if (!timedOut && !failedTurn && p.state === 'home') { await applyProgress(fresh, p); return 0; }
  if (!failedTurn && code === 0 && !timedOut && completed && last) {
    await applyProgress(fresh, { state: 'home', answer: last });
    return 0;
  }
  const why = turnError || p.error || streamError || errTail.split('\n').map(x => x.trim()).filter(x => x && !/unrecognized configuration|rmcp/i.test(x)).at(-1)
    || (failedTurn ? 'Codex 报告本轮失败' : code === 0 ? '没读到最终回信' : code === null ? 'Codex 中途被结束' : `codex 退出码 ${code}`);
  // 这条对话正被 Codex 桌面应用占着（比如 run 做完后在应用里打开了它）：接着跑不了，但这时应用会接排队的消息，改走队列送进去，照常等回信
  if (resume && !timedOut && !started && !completed && !failedTurn && !p.turn && !TERMINAL.has(fresh.state) && /active writer/i.test(why)) {
    const { post } = await loadSettings();
    const deadline = Date.now() + post.waitTimeoutMin * 60000;
    const q = await deliver(fresh, { type: 'local', session: note.to!.session!, message, track: { method: '', pgid: 0, deadline } }, post);
    return q.ok ? await followQueued(band, deadline) : 0;
  }
  const err = timedOut ? `等了 ${fmtDur(Date.now() - note.created!)} 还没完成，已经停下，没有自动重发。`
    : resume ? tr('cli.send.resumeFailed', { why: oneLine(maskSecrets(why).text, 160) }) : `新对话没有正常结束：${oneLine(maskSecrets(why).text, 160)}`;
  // 记住明确的失败，随后 read / step 也不能凭对话记录把这一轮翻成已回信。
  const track = failedTurn ? { exec_failed: true } : undefined;
  if (timedOut || failedTurn || code !== 0 || completed)
    await failExecution(fresh, turnDetail || p.detail || why, { code: timedOut ? 'timeout' : undefined, error: err, track });
  else await move(band, { state: 'lost', error: err });
  return 0;
}

/* ---------- DSH、Antigravity ---------- */
// 都在本机，不经中继站、不问放行。由看护进程跑：DSH 跑 dsh headless，Antigravity 经 agentapi 发、再读它本机服务等回复
// --sandbox：DSH 的权限档（read-only 只读、workspace-write 能改工作目录），不写看设置，再不写用它自己的默认（能改工作目录）
const DSH_MODES = ['read-only', 'workspace-write'];
// 设置里每家的配置：agents.deepseek / agents.antigravity（sandbox、cwd、timeoutMin）
const agentCfg = (raw: Settings, agent: string): AgentSettings => { const a = raw && raw.agents && raw.agents[agent]; return a && typeof a === 'object' ? a : {}; };
const sandboxArg: (args: PostArgs) => string = args => (typeof args.sandbox === 'string' ? args.sandbox.trim() : '');
async function launchOther(o: Output, note: NewNote, d: OtherDraft, post: PostSettings, args: PostArgs, text: string) {
  const band = note.band, name = AGENT_NAME[d.agent];
  if (d.mode && d.agent !== DSH) return o.usage(64, '--sandbox 只对 DeepSeek Harness 有用。');
  if (d.mode && !DSH_MODES.includes(d.mode)) return o.usage(64, `--sandbox 只能是 ${DSH_MODES.join(' / ')}，收到「${d.mode}」。`);
  if (d.agent === MMX && !mmxBin()) return o.notReady(note, '没找到 MiniMax CLI。请安装 mmx 并登录。');
  if (d.agent === DSH) {
    const bin = dshBin();
    if (!bin) return o.notReady(note, windows ? '没找到 dsh 命令。先在终端运行 npm install -g @deepseek-ai/dsh@latest，再重试。' : '没找到 DeepSeek Harness 的命令行：/Applications/DeepSeek Harness.app 装了吗？');
    const { error } = dshRuntime(bin, childAgentEnv(DSH, band));
    if (error) return o.notReady(note, error);
    if (d.model || d.effort) {
      const cfg = dshModels(childAgentEnv(DSH, band));
      if (!cfg) return o.notReady(note, '读不到 DeepSeek Harness 的模型配置，没法指定模型和思考强度，没有发送。');
      const pick = pickDshModel(cfg, d);
      if (pick.error) return o.usage(64, pick.error);
      d.dshModel = pick as DshSelection;
    } else if (d.session) {
      // DSH 接着说时会换回它的默认模型。原来那件指定过的，这一轮照旧
      d.dshModel = readJournal().notes.filter(n => n.to?.agent === DSH && n.to.session === d.session && n.track?.dshModel)
        .sort((a, b) => b.created! - a.created!)[0]?.track!.dshModel as DshSelection | undefined;
      // 原来的模型可能已经从 DSH 里删掉。读不到配置时照旧发，由 DSH 自己核对
      const cfg = d.dshModel && dshModels(childAgentEnv(DSH, band)), bad = cfg && pickDshModel(cfg, d.dshModel).error;
      if (bad) return o.notReady(note, `这条对话原来用的模型或思考强度现在用不了，没有发送。${bad} 请新开一件。`, 1, 'blocked');
    }
    if (d.dshModel) { note.track.dshModel = d.dshModel; note.model = d.dshModel.model; note.effort = d.dshModel.effort; }
  }
  // Antigravity 走哪条路：已有对话跟着它原来在哪（命令行的对话在桌面应用里看不到，反过来也一样）；
  // 新开的看设置 agents.antigravity.via：auto（默认，装了 agy 就用它）、cli、app
  if (d.agent === AGY) {
    const { raw: r0 } = await loadSettings(), want = String(agentCfg(r0, AGY).via || 'auto');
    if (windows) d.via = 'cli'; // agentapi 只有 Mac 有
    if (!d.via) d.via = d.session ? (agyCliSessions({ limit: 200 }).some(s => s.id === d.session) ? 'cli' : 'app') : want === 'app' ? 'app' : want === 'cli' || agyCliBin() ? 'cli' : 'app';
    if (d.via === 'cli' && !agyCliBin()) return o.notReady(note, windows ? '没找到 agy 命令。先在终端运行 winget install Google.AntigravityCLI，再重试。' : '没找到 Antigravity 的命令行 agy（~/.local/bin/agy）。装上它，或者在接入页把 Antigravity 改成“经 Antigravity 应用”。');
    if (d.via === 'app' && !agentapiBin()) return o.notReady(note, '没找到 Antigravity 的 agentapi（~/.gemini/antigravity/bin/agentapi）。Antigravity 装了吗？');
    if (d.via === 'app' && !agyHub()) return o.notReady(note, HINT_AGY);
    if (d.via === 'cli' && d.session && !d.cwd) d.cwd = (agyCliSessions({ limit: 200 }).find(s => s.id === d.session) || {}).cwd || '';
  }
  if (d.agent === DSH && d.session && !d.cwd) d.cwd = dshSessionInfo(findDshSession(d.session), 4000).cwd || '';
  // 设置里的默认：DSH 的权限、Antigravity 新开对话用哪一档（接入页“默认模型”）、各自的超时
  const { raw } = await loadSettings(), cfg = agentCfg(raw, d.agent);
  if (d.agent === CLAUDE) {
    const { status, failure } = await claudeDispatchStatus(raw);
    if (note.kind === 'new' && failure) {
      const error = failureText(failure);
      Object.assign(note, { state: 'failed', failure, error, ended: Date.now() });
      const saved = await addNote(note);
      if (saved.state !== 'failed') return o.refused(saved, saved.error, saved.reason);
      await report(saved);
      if (!o.json) o.say(error, '编号 ' + band);
      return o.done(3, { ok: false, band, state: 'failed', failure, error });
    }
    const error = claudeCodeError(status);
    if (error) return o.notReady(note, error, status.enabled ? 3 : 1, status.enabled ? 'offline' : 'blocked');
  }
  if (isAcp(d.agent)) {
    if (!acpEnabled(raw, d.agent)) return o.notReady(note, tr('cli.acp.disabled'), 1, 'blocked');
    const { profile, error } = acpRoute(raw, d.agent);
    if (!profile) return o.notReady(note, error);
    if (d.agent === 'opencode' && !note.verification) {
      const scope = scopeOf(raw,profile,d.cwd);
      if (scope) note.track.acpScope = scope;
      if (d.session && !boundSession(raw,profile,d.session,note.from,d.cwd))
        return o.notReady(note,tr('cli.acp.resumeUnavailable'),1,'blocked');
    }
    if (profile.grokCachedAuth) {
      if (note.to.loft !== LOCAL) return o.notReady(note, grokAcpError('local'), 1, 'blocked');
      note.track.acpProvider = GROK_ACP_PROVIDER;
    }
  }
  if (d.agent === DSH && !d.mode && DSH_MODES.includes(cfg.sandbox!)) d.mode = cfg.sandbox;
  if (d.agent === DSH) d.attachMcp = cfg.attachMcp !== false;
  if (d.agent === AGY && !d.session) {
    // 模型：命令里写的 > 接入页选的“默认模型” > Antigravity 自己的默认；系列 + 思考强度拼成它认的 id
    const list = agyModelsCached();
    const saved = ((raw.devices && raw.devices.models) || {})[`${AGY}@${LOCAL}`] || {};
    const base = saved.model ? { model: saved.model, effort: saved.effort || '' } : list.default!;
    // 只写了 --effort：沿用默认的模型系列，换成命令里的思考强度（以前这时 --effort 被丢掉）
    const pick = d.model ? { model: d.model, effort: d.effort || '' } : d.effort && base.model ? { model: base.model, effort: d.effort } : base;
    const known = list.models.find(x => x.id === pick.model);
    if (pick.effort && known && known.efforts.length && !known.efforts.includes(pick.effort)) return o.usage(64, `${known.name} 的思考强度只能是 ${known.efforts.join(' / ')}，收到「${pick.effort}」。`);
    d.model = agySlug(pick.model, pick.effort, list.models);
    if (d.model) { note.model = pick.model; note.effort = known && known.efforts.length ? d.model.slice(pick.model.length + 1) : ''; }
  }
  note.why = await whyOf(args.reason, text, toKeyOf(note.to), note.from.agent === 'you' ? 'you' : toKeyOf(note.from));
  // 超时：设置里写了几分钟就到点停下；0（默认）不限，等它做完。DSH、agy 是 Pigeon 自己起的进程，
  // 到点停下就是把它停掉、活也停了，所以默认不限；只留一个 OPEN_MAX_MIN 的上限，免得进程一直挂着
  const tmin = Number(cfg.timeoutMin) > 0 ? Number(cfg.timeoutMin) : 0;
  note.track.deadline = note.created + (note.verification ? CHECK_LIMIT : (tmin || OPEN_MAX_MIN) * 60000);
  note.track.limit = tmin;
  const method = d.agent === CLAUDE ? CLAUDE_METHOD : isAcp(d.agent) ? 'acp' : d.agent === DSH ? 'dsh'
    : d.agent === MMX ? 'mmx' : d.agent === AGY ? (d.via === 'cli' ? 'agycli' : 'agy') : '';
  if (!method) return o.notReady(note, disabledMessage, 1, 'blocked');
  Object.assign(note.track, { method, cwd: d.cwd || '' });
  if (d.access) {
    note.access = d.access;
    if (!d.session) note.track.claudeSession = randomUUID();
  }
  if (d.agent === AGY && d.via === 'cli') { const m = String(cfg.mode || ''); if (AGY_CLI_MODES.includes(m)) d.mode = m; }
  // DSH、agy 是 Pigeon 自己起的、能改文件的进程：接活的 agent 往下转派时，先问你
  // Claude Code 每次改文件都要用户确认。
  const askKind = d.access === 'edit' ? 'edit' : askKindOf('queue', note.from, raw, post, note.why);
  note.state = askKind ? 'asking' : 'queued';
  if (TERMINAL.has((await addNote(note)).state)) return o.refused(note, stoppedDispatch.error, stoppedDispatch.reason);
  await report(note, { preview: messageHead(text, 80) });
  if (askKind) {
    const a = await askUser(note, post, { text, kinds: [], masked: [] }, askKind === 'edit' ? d.cwd : d.cwd ? path.basename(d.cwd) : '', o, askKind);
    if (!a.ok) { await move(band, { state: 'refused', reason: a.reason, error: a.error }); return o.refused(note, a.error, a.reason); }
    text = a.text;
    await move(band, { state: 'queued' });
  }
  const message = note.verification || d.agent === CLAUDE || d.agent === MMX || isAcp(d.agent) ? text : text.trimEnd() + footer(band, note.from);
  const r = await launch(note, { ...d, type: note.track.method, message } as OtherJob, post, askKind);
  if (!r.ok) return o.refused(note, r.error, r.reason);
  saveBody(note.band, text); // 同上：送出去以后才存
  if (r.paused) { o.say(...pausedText(band, post)); return o.done(0, { ok: true, band, state: 'queued', paused: true }); }
  o.say(...[`消息已发出，编号 ${band}（${d.session ? `给 ${name} 的「${note.to.title || d.session}」` : `新开 ${name} 对话「${note.to.title}」`}）`,
    d.agent === AGY && !d.session && d.via === 'app' ? 'Antigravity 新开的对话不绑项目目录：要它看文件，消息里写清文件的完整路径。' : '',
    d.agent === AGY && d.via === 'cli' && !d.session ? `经 Antigravity 命令行 agy，在 ${d.cwd} 里干活；要人批准的操作它会跳过，不会停下来等。` : '',
    `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`].filter(Boolean));
  if (args.wait && (!o.json || note.verification)) return waitCmd({ _: [band], timeout: args.timeout, json: o.json });
  return o.done(0, { ok: true, band, state: 'flying' });
}

// 拿到回信：存一份，记成已回信，顺手刷新本机对话列表（新开的对话要出现在指挥台上）
async function finishOther(band: string, answer: string, agyTotalTokens: number | null = null) {
  // 和终态一起落盘，Hub 离线也能补读。track 不进 PigeonNote。
  const receipt = agyTotalTokens == null ? {} : { track: { agyTotalTokens } };
  await finishReply(band, answer, receipt);
  try { const { post } = await loadSettings(); saveLofts({ relays: relayIds(post) }); } catch {}
}
const timedOutMsg: (note: DiskNote) => string = note => note.track && note.track.limit
  ? `到了设置里的 ${note.track.limit} 分钟还没完成，已经停下，没有自动重发。要它做更久，在接入页把这一家的超时调大或改成 0（不限）。`
  : `等了 ${fmtDur(Date.now() - note.created!)} 还没完成，已经停下，没有自动重发。`;
// 在做什么：写进任务，指挥台和任务页上看得到。几秒最多报一次
function progressReporter(band: string) {
  let last = '', at = 0, timer: NodeJS.Timeout | null = null, pending = Promise.resolve();
  const flush = () => { timer = null; at = Date.now(); const v = last; pending = pending.then(async () => { const n = await patchNote(band, { progress: v }); if (n) await report(getNote(band) || n); }).catch(() => {}); };
  return {
    set(text: string) { if (!text || text === last) return; last = text; if (timer) return; const wait = Math.max(0, 3000 - (Date.now() - at)); timer = setTimeout(flush, wait); },
    async done() { if (timer) { clearTimeout(timer); timer = null; } await pending; },
  };
}

async function watchClaude(note: DiskNote, d: Packet<'claude-code'>, signal: AbortSignal) {
  const { band, track } = note as Required<Pick<DiskNote, 'band' | 'track'>>;
  const { raw } = await loadSettings();
  if (disabledAgent(raw, CLAUDE) || !claudeCodeEnabled(raw)) {
    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.claude.disabled') });
    return 1;
  }
  const root = note.to!.session, bound = root && claudeBinding(root, note.from);
  if (root && (!bound || bound.cwd !== track.cwd)) {
    await move(band, { state: 'refused', reason: 'no_target', error: tr('cli.claude.resumeUnavailable') });
    return 1;
  }
  const active = await move(band, { state: 'flying' });
  if (active?.state !== 'flying' || signal.aborted) return 0;
  if (root && !(await claimResume(band, root))) {
    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.acp.resumeBusy') });
    return 1;
  }
  const project = note.access && { cwd: track.cwd!, access: note.access, session: bound ? bound.id : track.claudeSession!, resume: !!bound };
  const result = await claudeText(raw, {
    ...(project ? { project } : {}), message: d.message!, deadline: track.deadline!, signal, onStart: child => adoptChild(band, child),
    ready: async () => {
      const { raw } = await loadSettings();
      return !signal.aborted && getNote(band)?.state === 'flying'
        && !await refuseIfSnoozed(note, raw, track.snoozeApproval)
        && await receiverAllowed(note, raw) && claudeCodeEnabled(raw);
    },
  });
  if (signal.aborted || getNote(band)?.state === 'stopped') return 0;
  if (result.error) {
    if (result.refused) await move(band, { state: 'refused', reason: 'offline', error: result.error });
    else await failExecution(note, result.failure || (result as { error: string }).error, { code: result.failure?.code, error: result.error });
    return 1;
  }
  // 带目录的可以用这张任务编号接着聊。会话留在用户自己的 Claude Code 里，编号只记在 track
  await finishReply(band, result.answer!, project ? { to: { session: root || band, acpResume: true } } : {});
  return 0;
}

async function watchAcp(note: DiskNote, d: Packet<'acp'>, signal: AbortSignal) {
  const { band, to, track } = note as Pick<NewNote, 'band' | 'to'> & Required<Pick<DiskNote, 'track'>>;
  const { raw } = await loadSettings();
  // 暂停期间可能移除了接收方。执行时重新核对，命令与参数只从内置表取。
  const enabled = acpEnabled(raw, to.agent) && !disabledAgent(raw, to.agent);
  const { profile, error: routeError } = enabled ? acpRoute(raw, to.agent as AcpId) : {};
  const grok = profile?.grokCachedAuth === true;
  const changed = profile && grok !== (track.acpProvider === GROK_ACP_PROVIDER);
  const remote = to.loft !== LOCAL;
  if (!profile || changed || remote || !d?.message?.trim()) {
    const error = !enabled ? tr('cli.acp.disabled') : !profile ? routeError : changed ? grokAcpError('changed')
      : remote ? grokAcpError('local') : '缺少任务正文，没有发送。';
    await move(band, { state: 'refused', reason: enabled ? 'offline' : 'blocked', error });
    return 1;
  }
  const active = await move(band, { state: 'flying' });
  if (active?.state !== 'flying' || getNote(band)?.state !== 'flying') return 0;
  const root = to.agent === 'opencode' && note.kind === 'send' ? to.session : '';
  const binding = root && boundSession(raw,profile,root,note.from,track.cwd);
  if (note.kind === 'send' && (!binding || track.acpScope !== binding.scope || !(await claimResume(band,root)))) {
    await move(band,{state:'lost',error:tr(binding ? 'cli.acp.resumeBusy' : 'cli.acp.resumeUnavailable')});
    return 1;
  }
  const progress = progressReporter(band);
  let result, failure: { failure?: Failure; code?: AcpErrorCode; message?: string } | undefined, readyError: string | undefined;
  try {
    result = await acpPrompt({ ...profile, ...(binding ? {resumeId:binding.id} : {}),
      cwd: track.cwd, text: d.message, env: childAgentEnv(to.agent, band),
      timeoutMs: Math.max(1, track.deadline! - Date.now()), onSpawn: child => adoptChild(band, child),
      signal, onReady: async () => {
        const { raw: current } = await loadSettings();
        if (signal.aborted || getNote(band)?.state !== 'flying' || await refuseIfSnoozed(note, current, track.snoozeApproval)
            || !await receiverAllowed(note, current)) return false;
        if (!acpEnabled(current, to.agent)) {
          await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.acp.disabled') });
          return false;
        }
        if (binding) {
          // 加载期间可能关掉了接活，或目录与程序已被替换。核对后才允许写入新问题。
          const latest=boundSession(current,acpRoute(current,'opencode').profile,root,note.from,track.cwd);
          if (!latest || latest.scope!==binding.scope || latest.id!==binding.id) {
            readyError=tr('cli.acp.resumeUnavailable');
            return false;
          }
        }
        if (grok) {
          const latest = acpRoute(current, to.agent as AcpId);
          if (latest.profile?.grokCachedAuth !== true || latest.profile.command !== profile.command) {
            readyError = latest.error || grokAcpError('changed');
            return false;
          }
        }
        const active = await move(band, { state: 'delivered' });
        return !signal.aborted && active?.state === 'delivered' && getNote(band)?.state === 'delivered';
      },
      onUpdate: progress.set });
  } catch (e) { failure = e as typeof failure; }
  await progress.done();
  if (signal.aborted || getNote(band)?.state === 'stopped') return 0;
  if (!result) {
    await failExecution(note, failure?.failure || failure || readyError, {
      code: failure?.failure?.code || (failure?.code === 'too_large' ? 'too_long' : undefined),
      error: readyError || failure?.message || 'ACP 没有返回回答。' });
    return 1;
  }
  const answer = result.permissionDenied ? result.answer.trimEnd() + '\n\n' + tr('cli.acp.reply.permission') : result.answer;
  let location = {};
  if (track.acpScope && to.agent === 'opencode' && result.canLoad) {
    const {raw:current}=await loadSettings();
    const scope = scopeOf(current,acpRoute(current,'opencode').profile,track.cwd);
    if (scope === track.acpScope) location = binding
      ? { to:{ session:root, acpResume:true } } : recordBinding(note,result,scope);
  }
  await finishReply(band, answer, { progress: '', ...location });
  return 0;
}

async function watchMiniMax(note: DiskNote, d: Packet<'mmx'>) {
  const { band } = note as Pick<NewNote, 'band'>;
  const bin = mmxBin();
  if (!bin || !d?.message?.trim()) {
    await move(band, { state: 'refused', reason: 'offline', error: '缺少 mmx 命令或任务正文，没有发送。' });
    return 1;
  }
  const active = await move(band, { state: 'flying' });
  if (active?.state !== 'flying' || getNote(band)?.state !== 'flying') return 0;
  const r = await textChat({ bin, message: d.message!, model: d.model, deadline: note.track!.deadline!,
    onStart: child => adoptChild(band, child) });
  if (getNote(band)?.state === 'stopped') return 0;
  if (r.answer) {
    await finishReply(band, r.answer, { model: r.model || note.model });
  } else {
    const code = ({ max_tokens: 'too_long', too_large: 'too_long', cli_timeout: 'timeout' } as Record<string, string | undefined>)[r.error!];
    await failExecution(note, r.failure || r.error, { code: r.failure?.code || code, error: tr('cli.minimax.' + r.error) });
  }
  return 0;
}

async function watchDsh(note: DiskNote, d: Packet<'dsh'>) {
  const band = note.band!, t = note.track!;
  const message = d && d.message || '';
  if (!message.trim()) { await failExecution(note, '缺少任务正文', { error: '看护进程没收到消息内容，没有发送。' }); return 1; }
  const bin = dshBin(), dsh = dshCommand();
  if (!bin || !dsh) { await move(band, { state: 'refused', reason: 'offline', error: '没找到 DeepSeek Harness 的命令行。' }); return 0; }
  const cwd = t.cwd || HOME;
  // 暂停或等放行期间，命令、链接和包声明都可能变动。按即将启动的入口和环境复查。
  const env = childAgentEnv(DSH, band);
  const { error } = dshRuntime(bin, env);
  if (error) { await move(band, { state: 'refused', reason: 'offline', error }); return 0; }
  const attachMcp = d.attachMcp !== undefined ? d.attachMcp !== false : agentCfg(readSettingsFile().raw, DSH).attachMcp !== false;
  let patch = '';
  if (attachMcp && !dshHasOwnPigeonMcp()) {
    try { patch = ensureDshPatch(); } catch (e) {
      process.stderr.write(tr('cli.dsh.patchFailed', { error: (e as Error)?.message || String(e) }) + '\n');
    }
  }
  // 只管这一次：写一份临时补丁，跑完就删，不动 DSH 自己的配置
  let modelPatch = '';
  if (d.dshModel) {
    try {
      fs.mkdirSync(tmpDir(), { recursive: true, mode: 0o700 });
      // 看护进程被强杀时会留下补丁。临时目录可能是用户自选的，只删自己起的名字、超过一天的
      for (const f of fs.readdirSync(tmpDir())) {
        if (!/^dsh-model-b-[0-9a-f]+\.yml$/.test(f)) continue;
        const old = path.join(tmpDir(), f);
        try { if (Date.now() - fs.lstatSync(old).mtimeMs > 86400000) fs.rmSync(old, { force: true }); } catch {}
      }
      modelPatch = path.join(tmpDir(), `dsh-model-${band}.yml`);
      fs.writeFileSync(modelPatch, dshModelYaml(d.dshModel), { mode: 0o600 });
    } catch (e) { await move(band, { state: 'refused', reason: 'offline', error: `没能写入模型设置，没有发送：${oneLine((e as Error)?.message || e, 120)}` }); return 0; }
  }
  const child = spawnJob(dsh.command, [...dsh.args, ...dshArgs({ session: d.session || '', mode: d.mode || '', patch: [patch, modelPatch] })], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true, env });
  const closed = new Promise<number | null>(r => { child.on('close', r); child.on('error', () => r(-1)); }); // 先接住退出（同 watchExec）
  adoptChild(band, child);
  child.stdin!.on('error', () => {});
  child.stdin!.end(message);
  const tee = trailTee(band);
  // 同 watchExec：先接上输出，“进行中”排在最前面
  let buf = '', last = '', final = null, failed = '', failure: Failure | undefined, timedOut = false, pending = move(band, { state: 'flying' }).catch(() => {});
  const killer = setTimeout(() => { timedOut = true; if (child.pid) killGroup(child.pid, { graceMs: 5000 }).catch(() => {}); }, Math.max(1000, t.deadline! - Date.now()));
  const consume: (chunk: string) => void = chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, nl), e = dshEvent(raw); buf = buf.slice(nl + 1);
      tee.line(raw);
      if (!e) continue;
      if (e.session && !note.to!.session) { const id = e.session; note.to!.session = id; pending = pending.then(() => move(band, { state: 'delivered', to: { session: id } })); }
      if (e.text) last = e.text;
      if (e.final != null) final = e.final;
      if (e.error) { failed = e.error; failure = e.failure; }
    }
  };
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', consume);
  child.stdout!.once('end', () => { if (buf.trim()) consume('\n'); }); // 最后一行可能没有换行，失败原因就在里面
  let err = '';
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', c => { err = (err + c).slice(-2000); });
  const code = await closed;
  clearTimeout(killer);
  if (child.pid && groupAlive(child.pid)) await killGroup(child.pid, { graceMs: 2000 });
  if (modelPatch) fs.rmSync(modelPatch, { force: true });
  tee.close();
  await pending;
  const answer = final != null && final !== '' ? final : last;
  if (code === 0 && !timedOut && !failed && answer) { await finishOther(band, answer); return 0; }
  const why = failed || err.trim().split('\n').at(-1) || `dsh 退出码 ${code}`;
  await failExecution(note, failure || why, { code: timedOut ? 'timeout' : failure?.code,
    error: timedOut ? timedOutMsg(note) : `DeepSeek Harness 没有正常结束：${oneLine(maskSecrets(why).text, 160)}` });
  return 0;
}

// 经 agy 命令行：拿到 result 就算这一轮完了（它有时还会等标准输入，拿到就停掉它）
async function watchAgyCli(note: DiskNote, d: Packet<'agycli'>) {
  const band = note.band!, t = note.track!;
  const message = d && d.message || '';
  if (!message.trim()) { await failExecution(note, '缺少任务正文', { error: '看护进程没收到消息内容，没有发送。' }); return 1; }
  const bin = agyCliBin();
  if (!bin) { await move(band, { state: 'refused', reason: 'offline', error: '没找到 Antigravity 的命令行 agy。' }); return 0; }
  const cwd = t.cwd || HOME;
  // 设置里写了超时才传给 agy；没写（0）不限，让它做完
  const mins = t.limit ? Math.max(1, Math.ceil((t.deadline! - Date.now()) / 60000)) : 0;
  const child = spawnJob(bin, agyCliArgs({ session: d.session || '', model: d.model || '', mode: d.mode || '', timeoutMin: mins }), { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: childAgentEnv(AGY, band) });
  const closed = new Promise<number | null>(r => { child.on('close', r); child.on('error', () => r(-1)); }); // 先接住退出（同 watchExec）
  adoptChild(band, child);
  child.stdin!.on('error', () => {});
  const prog = progressReporter(band);
  const tee = trailTee(band);
  let steps = 0;
  child.stdin!.end(agyCliInput(message));
  // 同 watchExec：先接上输出，“进行中”排在最前面
  let buf = '', result = null as NonNullable<AgyCliEvent['result']> | null, err = '', timedOut = false, pending = move(band, { state: 'flying' }).catch(() => {});
  const stop = () => { if (child.pid) killGroup(child.pid, { graceMs: 5000 }).catch(() => {}); };
  const killer = setTimeout(() => { timedOut = true; stop(); }, Math.max(1000, t.deadline! - Date.now() + 30000));
  const consume: (chunk: string) => void = chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, nl), e = agyCliEvent(raw); buf = buf.slice(nl + 1);
      if (!e) continue;
      // 过程只需要 step_update，不把 result 里的用量、账号或诊断写进过程文件。
      if (e.conversation) tee.line(raw);
      const id = e.conversation || e.result?.conversation;
      if (id && !note.to!.session) { note.to!.session = id; pending = pending.then(() => move(band, { state: 'delivered', to: { session: id } })); }
      if (e.step) { steps++; prog.set(`${e.step}（第 ${steps} 步）`); }
      if (e.result) {
        // 同一进程可能重复输出 result。仍沿用最后一条回信，计数或会话冲突时放弃这一笔。
        if (result && (result.totalTokens !== e.result.totalTokens || result.conversation !== id)) e.result.totalTokens = null;
        if (id && id !== note.to!.session) e.result.totalTokens = null;
        if (!result) stop();
        result = e.result;
      }
    }
  };
  child.stdout!.setEncoding('utf8').on('data', consume);
  child.stdout!.on('end', () => { if (buf.trim()) consume('\n'); });
  child.stderr!.on('data', c => { err = (err + c.toString('utf8')).slice(-8000); });
  const code = await closed;
  clearTimeout(killer);
  if (child.pid && groupAlive(child.pid)) await killGroup(child.pid, { graceMs: 2000 });
  tee.close();
  await prog.done();
  await pending;
  if (getNote(band)?.progress) await patchNote(band, { progress: '' });
  const denied = agyDenials(err);
  if (result?.status === 'SUCCESS' && !result.error && result.response.trim()) {
    const note2 = denied.length ? `\n\n（Pigeon：Antigravity 有 ${denied.length} 个操作要人批准，在命令行里被跳过了：${maskSecrets(denied.join('；')).text}）` : '';
    const local = !timedOut && t.machine === os.hostname() && note.via === 'queue'
      && note.from?.loft === LOCAL && note.to!.loft === LOCAL && note.to!.agent === AGY;
    await finishOther(band, result.response.trimEnd() + note2, local ? result.totalTokens : null);
    return 0;
  }
  const why = result ? (result.error || `状态 ${result.status || '不明'}${denied.length ? `；被跳过的操作：${denied.join('；')}` : ''}`) : (err.trim().split('\n').at(-1) || `agy 退出码 ${code}`);
  await failExecution(note, (result?.failure?.code !== 'unknown' ? result?.failure : null) || result?.error || err || why, {
    code: timedOut ? 'timeout' : (result?.failure?.code !== 'unknown' ? result?.failure?.code : undefined) || (denied.length && !result?.error ? 'permission' : undefined),
    error: timedOut ? timedOutMsg(note) : `Antigravity 没有正常结束：${oneLine(maskSecrets(why).text, 200)}` });
  return 0;
}

async function watchAgy(note: DiskNote, d: Packet<'agy'>) {
  const band = note.band!, t = note.track!;
  const message = d && d.message || '';
  if (!message.trim()) { await failExecution(note, '缺少任务正文', { error: '看护进程没收到消息内容，没有发送。' }); return 1; }
  const hub = agyHub();
  if (!hub) { await move(band, { state: 'refused', reason: 'offline', error: HINT_AGY }); return 0; }
  const session = d.session || '';
  const base = session ? ((agyList(hub) || []).find(x => x.id === session) || {}).steps || 0 : 0;
  const started = await beginHandoff(note, 'agy_app');
  if (!started.ok) return 0;
  const r = session ? agySend(hub, session, message) : agyNew(hub, { prompt: message, model: d.model || '', title: d.title || '' });
  if (!r.ok) {
    if (!session && r.failure) await failExecution(note, r.failure, { code: r.failure.code, error: r.error });
    else await move(band, { state: 'refused', reason: session ? 'no_target' : 'offline', error: r.error });
    return 0;
  }
  const id = session || (r as { ok: true; id: string }).id;
  const delivered = await move(band, { state: 'delivered', to: { session: id }, track: { handoff: '' } });
  if (delivered?.state !== 'delivered') return 0;
  // 等它这一轮停下来：不在跑了，而且 base 之后有了回复
  let quiet = 0, said = '';
  while (Date.now() < t.deadline!) {
    await sleep(pollMs());
    const h = agyHub() || hub;
    const s = (agyList(h) || []).find(x => x.id === id);
    if (s && s.running) {
      // 停着等你批准（比如读工作区外的文件）：Pigeon 不替你点，写进任务里，等你在 Antigravity 里处理
      const w = agyWaiting(agySteps(h, id), base), msg = w ? `Antigravity 在等你批准：${w}。去 Antigravity 里点同意或拒绝。` : '';
      if (msg !== said) { said = msg; await patchNote(band, { error: msg }); await report(getNote(band)!); }
      quiet = 0; continue;
    }
    if (!s) { quiet = 0; continue; }
    if (s.failure) {
      await failExecution(note, s.failure, { code: s.failure.code });
      return 0;
    }
    if (said) { said = ''; await patchNote(band, { error: '' }); }
    const answer = agyAnswer(agySteps(h, id), base);
    if (answer) { await finishOther(band, answer); return 0; }
    // 停着却没有回复：可能还没开始，多等几次；一直这样就算没回音
    if (++quiet > 30) break;
  }
  await move(band, { state: 'lost', error: Date.now() >= t.deadline! ? timedOutMsg(note) + '可以去 Antigravity 里看看。' : 'Antigravity 停下了，但没读到回复。去 Antigravity 里看看。' });
  return 0;
}

/* ---------- 经 SSH 派到另一台电脑 ---------- */
// 发件这边只管放行、送过去、按编号跟进。活由那台电脑的 Pigeon 按它自己的设置收下和运行（remote-serve.mjs）
async function newRemote(o: Output, args: PostArgs, { band, agent, loft, text, model, effort, from, chain, count, parent_id, post, raw }: RemoteInput) {
  const device = deviceOf(raw, loft.id!);
  const project = agent !== CLAUDE && typeof args.project === 'string' ? args.project.trim() : '';
  const supplied = typeof args.title === 'string' ? args.title.trim() : '';
  const sc = screenText(text, 'mask', 'new', supplied);
  const extra = extrasOf({ ...args, reason: safeLabel(args.reason, 200) }, sc.text);
  if (parent_id) extra.parent_id = parent_id;
  const to = { loft: loft.id, loft_name: device?.name || loft.name, session: '', title: sc.safe?.title ?? sc.title, agent };
  if (agent !== CLAUDE && args.sandbox) return o.usage(64, tr('cli.remote.sandbox'));
  if (Buffer.byteLength(sc.text) > MAX_TEXT) return o.usage(64, tr('cli.remote.in.text'));
  if (project.length > 1000 || /[\x00-\x1f]/.test(project) || maskSecrets(project).kinds.length || maskSecrets(model).kinds.length)
    return o.usage(64, tr('cli.remote.in.bad'));
  const note = makeNote({ band, kind: 'new', replyTo: args['reply-to'], chain, count, from, to, via: SSH, text: sc.text, model, effort, extra, track: { asker: process.pid, method: REMOTE } });
  if (dispatchPermission(from, raw) === 'no') return o.notReady(note, blockedMessage, 1, 'blocked');
  if (!device || disabledAgent(raw, agent, loft.id)) return o.notReady(note, disabledMessage, 1, 'blocked');
  const snoozeOK = await snoozeApproval(raw, agent, from);
  const resting = snoozeBlock(raw, agent, snoozeOK);
  if (resting) return o.notReady(note, resting, 1, 'snoozed');
  if (overHops(count, post.maxHops)) return o.notReady(note, `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，不再发送。`, 1, 'max_hops');
  note.why = await whyOf(safeLabel(args.reason, 200), sc.text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
  const askKind = askKindOf(SSH, from, raw, post, note.why);
  const approved = await queueDispatch(note, post, sc, askKind, project, o);
  if (!approved.ok) return o.refused(note, approved.error, approved.reason);
  await patchNote(band, { track: { deadline: deadlineOf(note, post, Date.now()) } });
  const r = await launch(note, { type: REMOTE, message: approved.text, project, snoozeApproval: snoozeOK }, post, askKind);
  if (!r.ok) return o.refused(note, r.error, r.reason);
  saveBody(band, approved.text);
  if (r.paused) { o.say(...pausedText(band, post)); return o.done(0, { ok: true, band, state: 'queued', paused: true }); }
  o.say(tr('cli.remote.sending', { id: band, name: to.loft_name, agent: AGENT_NAME[agent] || agent }),
    `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
  if (args.wait && !o.json) return waitCmd({ _: [band], timeout: args.timeout });
  // 还没连上对方，所以是 queued，不能说已经送达
  return o.done(0, { ok: true, band, state: 'queued' });
}

async function askStatus(link: Link, raw: RawSettings, note: DiskNote, op = 'status', data: object = {}, ms = 30000) {
  const r = await link.call(op, { sender: localDevice(raw), band: note.band!, agent: note.to!.agent, ...data }, ms);
  if (r.ok !== true || (r.found === true && !cleanStatus(r).state)) throw new RemoteError('protocol', link.device.name);
  return cleanStatus(r);
}
// 把那边的状态写到这边。返回 true 表示已经有结果
async function takeRemote(band: string, r: RemoteStatus, name: string) {
  const from = tr('cli.remote.from', { name });
  if (r.state === 'home') {
    if (!r.answer) { await move(band, { state: 'lost', progress: '', error: from + tr('cli.remote.noAnswer') }); return true; }
    await finishReply(band, r.answer, { progress: '', error: '', track: { handoff: '' }, ...(r.model ? { model: r.model } : {}) });
    return true;
  }
  if (r.state === 'refused') { await move(band, { state: 'refused', reason: r.reason, progress: '', error: from + (r.error || tr('cli.remote.refused')) }); return true; }
  if (r.state === 'stopped' && r.outcome === 'unconfirmed') {
    await move(band, { state: 'lost', progress: '', error: tr('cli.stop.outcome.remote_unknown', { host: name, id: band }) }, undefined, true);
    return true;
  }
  if (r.state === 'failed') {
    await move(band, { state: 'failed', failure: r.failure, progress: '', error: r.failure?.code === 'unknown' && r.error ? r.error : failureText(r.failure) });
    return true;
  }
  if (r.state === 'lost' || r.state === 'stopped') { await move(band, { state: r.state, progress: '', error: from + (r.error || STATE_ZH[r.state as NoteState]) }); return true; }
  return false;
}

async function watchRemote(note: DiskNote, d: Wire<RemoteJob>, { raw, post }: LoadedSettings, signal: AbortSignal) {
  const band = note.band!, name = note.to!.loft_name!;
  const refuse = async (error: string, reason: Refusal = 'offline') => { await move(band, { state: 'refused', reason, progress: '', error }); return 1; };
  const device = deviceOf(raw, note.to!.loft!);
  if (!device || !d?.message?.trim()) return refuse(disabledMessage, 'blocked');
  const link = new Link(device);
  signal.addEventListener('abort', () => link.close(), { once: true });
  const progress = progressReporter(band);
  try {
    // 版本、设备、收不收、那家能不能接，有一样不对就停在这里，正文还没发
    let shake;
    try { shake = await handshake(link, localDevice(raw), { agent: note.to!.agent, expect: device.id }); }
    catch (e) { return refuse(e instanceof RemoteError ? (e as Error).message : tr('cli.remote.err.protocol', { name })); }
    if (shake.error) return refuse(shake.error, shake.reason || (shake.hello?.accept === 'off' ? 'blocked' : 'offline'));
    if (!(await beginHandoff(note, REMOTE)).ok) return 0;

    // settled：确定对方收下了。没确定时断线，先问有没有收到，不重发正文
    let settled = false, fails = 0;
    const doubtUntil = Date.now() + post.waitTimeoutMin * 60000;
    const accepted = () => { settled = true; return move(band, { state: 'flying', track: { handoff: '', remote_received: true } }); };
    try {
      const r = await link.call('start', { sender: localDevice(raw), band, agent: note.to!.agent, from: note.from!.agent, count: note.count, title: note.to!.title,
        project: d.project || '', model: note.model, effort: note.effort, reason: safeLabel(note.why?.reason, 200), text: d.message });
      if (r.ok !== true) return refuse(tr('cli.remote.from', { name }) + (cleanStatus(r).error || tr('cli.remote.refused')), cleanStatus(r).reason);
      const receipt = cleanStatus(r);
      if (receipt.found && receipt.state) {
        await accepted();
        if (await takeRemote(band, receipt, name)) return 0;
      }
    } catch (e) { if (!(e instanceof RemoteError)) throw e; }

    for (;;) {
      if (signal.aborted || TERMINAL.has(getNote(band)?.state)) return 0;
      if (Date.now() > (settled ? note.track!.deadline! : doubtUntil)) {
        await move(band, { state: 'lost', progress: '', error: tr(settled ? 'cli.remote.late' : 'cli.remote.unsure', { name, id: band }) });
        return 1;
      }
      try {
        const r = await askStatus(link, raw, note, 'status', { settle: !settled });
        fails = 0;
        if (!r.found) {
          if (settled) { await move(band, { state: 'lost', progress: '', error: tr('cli.remote.gone', { name }) }); return 1; }
          if (r.void) return refuse(tr('cli.remote.notReceived', { name }));
        } else {
          if (!settled) await accepted();
          if (await takeRemote(band, r, name)) return 0;
          if (r.state === 'delivered') await move(band, { state: 'delivered' });
          progress.set(r.state === 'asking' ? tr('cli.remote.asking', { name }) : r.progress || tr(r.state === 'queued' ? 'cli.remote.queued' : 'cli.remote.working', { name }));
        }
      } catch (e) {
        if (!(e instanceof RemoteError)) throw e;
        if (signal.aborted) return 0;
        fails++;
        progress.set(tr(settled ? 'cli.remote.reconnect' : 'cli.remote.confirming', { name }));
      }
      // 连不上时越等越久，最多一分钟试一次
      await sleep(Math.min(60000, pollMs() * 2 ** Math.min(fails, 5)));
    }
  } finally {
    link.close();
    await progress.done();
    if (getNote(band)?.progress && TERMINAL.has(getNote(band)?.state)) await patchNote(band, { progress: '' });
  }
}

// 问一次那台电脑，问到结果就补上；连不上或还没做完，照原样留着
async function askRemote(note: DiskNote, link: Link | null = null) {
  const { raw } = await loadSettings(), device = deviceOf(raw, note.to!.loft!);
  if (!device) return note;
  const own = link || new Link(device);
  try {
    const r = await askStatus(own, raw, note, 'status', { settle: !!note.track?.handoff }, 20000);
    if (r.found && TERMINAL.has(r.state as NoteState)) await takeRemote(note.band!, r, device.name);
    else if (r.void) await move(note.band!, { state: 'refused', reason: 'offline', error: tr('cli.remote.notReceived', { name: device.name }), track: { handoff: '' } });
    else await patchNote(note.band!, { error: !r.found ? tr('cli.remote.gone', { name: device.name })
      : tr('cli.remote.still', { name: device.name, id: note.band }), progress: r.progress, track: { remote_state: r.found ? r.state : 'gone' } });
  } catch (e) {
    if (!(e instanceof RemoteError)) throw e;
    await patchNote(note.band!, { error: (e as Error).message, track: { remote_state: '' } });
  } finally { if (!link) own.close(); }
  return getNote(note.band!) || note;
}
// pigeon fetch：按编号接回。只查询，不重发正文
async function fetchRemote(note: DiskNote, args: ParsedArgs) {
  note = await reapOrphan(note) || note;
  if (note.state !== 'lost') return readCmd({ _: [note.band!], json: !!args.json });
  const { raw } = await loadSettings(), device = deviceOf(raw, note.to!.loft!);
  if (!device) return readCmd({ _: [note.band!], json: !!args.json, passive: true });
  const until = Date.now() + (Number(args['wait-min']) > 0 ? Number(args['wait-min']) : 0) * 60000;
  const link = new Link(device);
  try {
    for (;;) {
      note = await askRemote(note, link);
      const s = note.track?.remote_state;
      if (note.state !== 'lost' || !s || s === 'gone' || TERMINAL.has(s) || Date.now() >= until) break;
      await sleep(pollMs());
    }
  } finally { link.close(); }
  return readCmd({ _: [note.band!], json: !!args.json, passive: true });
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

/* ---------- 停下 ---------- */
const stopName: (note: DiskNote) => { name: string } = note => ({ name: AGENT_NAME[note.to!.agent!] || 'Codex' });
const killedText: (note: DiskNote) => string = note => tr('cli.stop.outcome.killed', stopName(note));
// 停了却查不到进程停没停：不写已停止
const unsureStop: (note: DiskNote) => { state: 'lost'; stop_unconfirmed: true; progress: string; error: string } = note => ({ state: 'lost', stop_unconfirmed: true, progress: '', error: tr('cli.stop.outcome.unconfirmed', stopName(note)) });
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
  return { ok: true, id: band, state: getNote(band)?.state || 'stopped', outcome, detail, killed };
}

/* ---------- 过程 ---------- */
// pigeon trail <编号|run 的 id> [--json]：接活的 agent 一步步做了什么（应用的频道里用）
export async function trailCmd(args: ParsedArgs) {
  const id = String(args._[0] || '');
  if (!id) { console.error('用法：pigeon trail <编号> [--json]'); return 64; }
  let out;
  if (/^pg-/.test(id)) out = runTrailOf(id);
  else {
    const note = getNote(id);
    if (!note) { if (args.json) console.log(JSON.stringify({ ok: false, error: `任务记录里没有 ${id}` })); else console.error(`任务记录里没有 ${id}`); return 1; }
    out = { ...trailOf(note), state: note.state };
  }
  // 过程可能有几百 KB：等写完再返回，不然 process.exit 会把管道里没写完的截掉（应用读到的就是半行）
  if (args.json) { await new Promise(r => process.stdout.write(JSON.stringify({ ok: true, id, ...out }) + '\n', r)); return 0; }
  if (out.note) say(out.note);
  const mark = { run: '…', ok: '·', err: '✗' };
  for (const s of out.steps) say(`${mark[s.s] || '·'} ${s.k === 'tool' ? s.text : (s.k === 'think' ? '（想）' : '') + s.text.replace(/\s+/g, ' ').slice(0, 200)}${s.out ? `　${s.out}` : ''}`);
  return 0;
}

/* ---------- 模型列表 ---------- */
// pigeon models [antigravity] [--json]：Antigravity 能用的模型（读它本机服务，没开时用上次存的）
export async function modelsCmd(args: ParsedArgs) {
  const which = agentOfArg(args._[0] || 'antigravity');
  if (which !== AGY) { console.error('现在只列 Antigravity 的模型：pigeon models antigravity。Codex 的模型列表应用自己读。'); return 64; }
  const l = agyModelsCached();
  if (args.json) { console.log(JSON.stringify({ antigravity: l })); return 0; }
  if (!l.models.length) { say('还没读到 Antigravity 的模型列表：打开 Antigravity 再试一次。'); return 1; }
  say(`Antigravity 的模型（${l.live ? '刚读的' : '上次读的，Antigravity 现在没开'}；默认 ${agySlug(l.default!.model, l.default!.effort, l.models)}）：`,
    ...l.models.map(m => `  ${m.id}　${m.name}${m.efforts.length ? `　思考：${m.efforts.join(' / ')}` : ''}${m.tag ? `　［${m.tag}］` : ''}`),
    '新开对话：pigeon new --agent antigravity --model <上面的 id> --effort <思考强度>');
  return 0;
}

/* ---------- 回信 ---------- */
export function answerOf(note: DiskNote): { answer: string; progress: ReadProgress } {
  if (['stopped', 'failed'].includes(note.state!)) return { answer: '', progress: { state: note.state } };
  // 验证不在正文追加编号，Codex 侧无法按落款回查。优先读已保存的最终回复，原对话归档后也能取回。
  if (note.state === 'home') {
    const copy = readAnswer(note.band!);
    if (copy) return { answer: copy, progress: { state: note.state } };
  }
  if (note.via === SSH) return { answer: '', progress: { state: note.state } };
  const m = (note.track || {}).method;
  if (OTHER_WATCH.includes(m!)) return { answer: readAnswer(note.band!), progress: { state: note.state } };
  if (OWN_CODEX.includes(m!) && !TERMINAL.has(note.state) && pidAlive(note.track!.watcher)) {
    return { answer: '', progress: { state: note.state } };
  }
  const p = progressOf(note!);
  if (p.state === 'home') return { answer: p.answer, progress: p };
  // 没回音了但中继站有 JSON 里的回信，也拿出来给人看
  if (note.via === 'relay') {
    const t = note.track || {};
    const file = t.relay_rollout || findRollout(t.relay_thread);
    const r = file ? readFrom(file, t.relay_offset || 0) : null;
    const turn = r ? turnForBand(digest(r.lines), t.fetch_band || note.band!) : null;
    if (turn && turn.done) {
      const { answer: a } = relayResult(turn, t.fetch_band || note.band!, note.to!.session);
      if (a) return { answer: a, progress: p };
    }
  }
  return { answer: '', progress: p };
}

const WHO_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', deepseek: 'DeepSeek Harness', antigravity: 'Antigravity', you: '你' };
const who: (p: Partial<NoteSender>) => string = p => WHO_NAME[p.agent!] || p.agent || '?';
const where: (to: Partial<NoteTarget>) => string = to => `${to.title || to.session || '（新对话）'}${to.agent && to.agent !== 'codex' ? `（${AGENT_NAME[to.agent] || to.agent}）` : ''}${to.loft === LOCAL ? '' : '@' + (to.loft_name || to.loft)}`;
const elapsed: (n: DiskNote) => string = n => ago((TERMINAL.has(n.state) ? n.ended || n.updated! : Date.now()) - n.created!);
// 只写了思考强度时不能叫“模型 low”：模型用对方的默认，单说思考强度
const modelLabel: (n: DiskNote) => string = n => n.model ? [n.model, n.effort].filter(Boolean).join(' · ') : n.effort ? `默认模型 · 思考 ${n.effort}` : '';
const codexLink: (n: DiskNote) => string = n => (n.to!.session && n.to!.loft === LOCAL && (n.to!.agent || 'codex') === 'codex' ? `codex://threads/${n.to!.session}` : '');

export async function readCmd(args: { _: string[]; passive?: boolean; json?: unknown }) {
  const band = args._[0];
  if (isRunId(band)) return readRunCmd(args as ParsedArgs);
  if (!isBand(band)) { console.error('用法：pigeon read <编号>（形如 b-3f9a02c1d7）'); return 64; }
  let note = getNote(band);
  if (!note) { console.error(`任务记录里没有 ${band}（只保留最近 ${keepDays()} 天）。`); return 1; }
  note = await reapOrphan(note) || note;
  // 经 SSH 的没回音可能只是连接断了，活在那边照做：读的时候按编号去问一次。应用列任务时的读取不联网
  if (note.via === SSH && note.state === 'lost' && !args.passive) note = await askRemote(note);
  const { answer, progress } = answerOf(note);
  note = (await applyProgress(note, progress)) || note;
  if (note.verification && !note.verification.retrieved && answer && !args.passive) {
    const v = verifiedReceipt(note, answer, (await loadSettings()).raw);
    if (v) {
      note = (await move(band, { verification: v as NoteVerification }, undefined, true))!;
      await rememberCheck(v, note.created!).catch(() => {});
    }
  }
  if (!args.passive && (note.state === 'failed' || (note.state === 'home' && answer))) markRetrieved(band, note.from);
  const error = note.failure?.code === 'quota' && note.failure.resetsAt
    ? failureText(note.failure as Failure) : note.error;
  // --json：应用的任务详情、频道要看全文（发出去的正文和完整回信），都是原样的 Markdown
  if (args.json) {
    const checkFailed = !args.passive && note.verification && (note.verification.matched === false ||
      (TERMINAL.has(note.state) && note.state !== 'home'));
    console.log(JSON.stringify({ ok: !checkFailed, band, state: note.state, from: note.from, to: note.to, chain: note.chain, count: note.count,
      parent_id: note.parent_id, reply_to: note.reply_to, retry_of: note.retry_of, changes: note.changes,
      ...(note.access ? { access: note.access } : {}),
      ...(note.failure && { failure: note.failure }),
      ...(note.verification ? { verification: note.verification } : {}),
      body: readBody(band), answer: answer || '', reason: note.reason, error: error || (checkFailed ? tr('cli.check.mismatch') : ''), progress: note.progress || '',
      session: note.to!.session || '', agent: note.to!.agent || 'codex', title: note.to!.title || '', loft: note.to!.loft || LOCAL }));
    return checkFailed ? 1 : 0;
  }
  const lines = [`${band}　${stateLabel(note)}${note.paused ? '（暂停中，继续后自动送出）' : ''}　${who(note.from!)} → ${where(note.to!)}　用时 ${elapsed(note)}${modelLabel(note) ? `　${note.model ? '模型 ' : ''}${modelLabel(note)}` : ''}`];
  if (note.reason) lines.push(`原因：${note.reason}`);
  if (error) lines.push(`说明：${error}`);
  if (codexLink(note)) lines.push(`对话：${codexLink(note)}`);
  else if (note.to!.session) lines.push(`对话 id：${note.to!.session}${note.to!.loft && note.to!.loft !== LOCAL ? '@' + (note.to!.loft_name || note.to!.loft) : ''}`);
  if (note.to!.session) lines.push(`接着说：pigeon send --to ${band} "<话>"`);
  if (note.verification?.retrieved) {
    const pass = note.verification.purpose === 'dispatch' ? 'cli.check.dispatchPass' : 'cli.check.pass';
    lines.push(tr(note.verification.matched ? pass : 'cli.check.mismatch'));
  }
  if (answer) lines.push('回信：', answer);
  else if (!TERMINAL.has(note.state)) lines.push('还没有回信。等它：pigeon wait ' + band);
  else if (note.state === 'lost' && note.via === 'relay' && note.to!.session) lines.push(`没有回信。对方可能还在忙，等它做完可以补取：pigeon fetch ${band}`);
  else if (note.state === 'lost' && note.via === SSH) lines.push(tr('cli.remote.fetchHint', { id: band }));
  else if (note.state === 'lost') lines.push(tr('task.lost.next'));
  else if (note.state !== 'failed') lines.push('没有回信。');
  say(...lines);
  return answer ? (note.verification?.matched === false ? 1 : 0) : TERMINAL.has(note.state) ? 1 : 2;
}

export async function waitCmd(args: { _: string[]; timeout?: unknown; json?: unknown }) {
  const band = args._[0];
  if (!isBand(band)) { console.error('用法：pigeon wait <编号> [--timeout 分钟]'); return 64; }
  const { post } = await loadSettings();
  // --timeout 分钟：这次最多等多久，不写用设置里的“等回信多久”；0 表示等到有结果为止（最多 OPEN_MAX_MIN 分钟）
  const tm = args.timeout === undefined || args.timeout === true ? post.waitTimeoutMin : Number(args.timeout);
  const limit = (tm === 0 ? OPEN_MAX_MIN : Math.max(0.05, tm || post.waitTimeoutMin)) * 60000;
  const t0 = Date.now();
  let told = false;
  for (;;) {
    let note = getNote(band);
    if (!note) { console.error(`任务记录里没有 ${band}。`); return 1; }
    note = await reapOrphan(note) || note;
    const own = !!(note.track && OWN_CODEX.includes(note.track!.method!));
    if (!own) note = (await step(band)) || note;
    // 发给本机已有 Codex 对话的“没回音”只是到点记了一笔，对方可能还在做，回信到了会改成“已回信”：限时内接着等
    const late = note.state === 'lost' && note.via === 'queue' && note.to!.session && (note.to!.agent || 'codex') === 'codex' && !own;
    if (TERMINAL.has(note.state) && !(late && Date.now() - t0 <= limit)) return readCmd({ _: [band], json: !!args.json });
    const dl = (note.track && note.track.deadline) || 0;
    if (!TERMINAL.has(note.state) && dl && Date.now() > dl + 5000 && !pidAlive(note.track!.watcher)) {
      await move(band, { state: 'lost', error: `等了 ${fmtDur(Date.now() - note.created!)} 还没有结果，没有自动重发。` });
      continue;
    }
    if (Date.now() - t0 > limit) {
      if (args.json) { console.log(JSON.stringify({ ok: false, band, state: note.state, code: 'waiting' })); return 2; }
      say(`还在路上：${band}　${STATE_ZH[note.state!]}　已用 ${elapsed(note)}。后台还在跟，稍后再 pigeon wait ${band} 或 pigeon read ${band}。`);
      return 2;
    }
    if (!told && !args.json) { process.stderr.write(`等 ${band}（${STATE_ZH[note.state!]}）…\n`); told = true; }
    await sleep(pollMs());
  }
}

/* ---------- 补取回信 ---------- */
// 经中继站送到了、但当时没等到回信（没回音）的消息：请中继站再等一次、再读一次。只读，不给对方发消息，所以不弹放行确认。
export async function fetchCmd(args: ParsedArgs) {
  const band = args._[0];
  if (!isBand(band)) { console.error('用法：pigeon fetch <编号> [--wait-min 分钟]'); return 64; }
  let note = getNote(band);
  if (!note) { console.error(`任务记录里没有 ${band}（只保留最近 ${keepDays()} 天）。`); return 1; }
  if (note.via === SSH) return fetchRemote(note, args);
  if (note.state === 'home') return readCmd({ _: [band] });
  if (note.via !== 'relay') { console.error('补取只用于经中继站发到远程的消息。本机的消息直接 pigeon wait / pigeon read。'); return 64; }
  if (note.state !== 'lost') { console.error(`这条消息现在是「${STATE_ZH[note.state!] || note.state}」，不用补取：${note.state === 'refused' ? '它没发出去。' : `等它：pigeon wait ${band}`}`); return 64; }
  if (!note.to!.session) { console.error('任务记录里没有对方的对话 id（可能根本没送到），没法补取。去 Codex 里看看，或者重新发。'); return 1; }
  const { post } = await loadSettings();
  const waitMin = Number(args['wait-min']) > 0 ? Number(args['wait-min']) : post.waitTimeoutMin;
  const host = note.track?.host || note.to!.loft;
  const rs = relayStatus(post, host);
  if (!rs.ok) { say(rs.error); return 3; }
  if (!codexAppRunning()) { say(HINT_APP); return 3; }
  const bin = codexBin();
  if (!bin) { say('Codex 不可用：没找到 codex 命令。'); return 3; }
  const fetchBand = newBand();
  const file = rs.thread.rollout || findRollout(rs.thread.id);
  const offset = fileSize(file);
  const instr = fetchInstruction({ band: fetchBand, origBand: band, threadId: note.to!.session, hostId: host!, title: note.to!.title, loftName: note.to!.loft_name, waitMin });
  const q = codexQueue(bin, rs.thread.id!, instr, { band: fetchBand, rollout: file, offset });
  if (!q.ok && !q.uncertain) { say((q satisfies QueueRejected).error); return 1; }
  await patchNote(band, { state: 'lost', error: q.error || `正在补取回信（${fetchBand}）…`,
    track: { fetch_band: fetchBand, relay_thread: rs.thread.id, relay_rollout: file, relay_offset: offset, ...(q.uncertain && { handoff: 'relay' }) } });
  if (q.uncertain) { say(q.error); return 1; }
  process.stderr.write(`已请中继站补取 ${band} 的回信（最多等 ${waitMin} 分钟，经中继站，有 token 成本）…\n`);
  const deadline = Date.now() + (waitMin + 3) * 60000;
  while (Date.now() < deadline) {
    await sleep(pollMs());
    note = getNote(band);
    const p = progressOf(note!);
    if (!p.state || p.state === 'delivered' || p.state === 'flying') continue;
    if (p.state === 'home') { await applyProgress(note!, p); return readCmd({ _: [band] }); }
    // 中继站这一轮结束了但没拿到回信：还是没回音，换上这次的说明
    await patchNote(band, { error: p.error || '补取也没拿到回信' });
    return readCmd({ _: [band] });
  }
  await patchNote(band, { error: `补取超时：中继站 ${waitMin + 3} 分钟内没回来。稍后可以再 pigeon fetch ${band}。` });
  return readCmd({ _: [band] });
}

export async function logCmd(args: ParsedArgs) {
  const n = Math.max(1, Number(args.n || args.limit) || 20);
  try { await reapAll(); } catch {}
  const notes = recent(n);
  if (args.json) {
    for (const note of notes) if (note.track) { delete note.track.acpBinding; delete note.track.claudeSession; }
    console.log(JSON.stringify({ notes }, null, 2)); return 0;
  }
  if (!notes.length) { say('还没有任务记录。发一条：pigeon send --to <对话> "要说的话"'); return 0; }
  const d: (ts?: number) => string = ts => { const x = new Date(ts!); return `${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
  const rows = notes.map(x => `${x.band}  ${d(x.created)}  ${stateLabel(x)!.padEnd(3, '　')}  ${who(x.from!)} → ${where(x.to!)}${x.via === 'relay' ? '（经中继）' : x.via === SSH ? '（经 SSH）' : ''}  ${elapsed(x)}${x.count! > 1 ? `  第 ${x.count} 程` : ''}${modelLabel(x) ? `  ${modelLabel(x)}` : ''}${x.error ? '\n    ' + oneLine(x.error, 120) : ''}`);
  say(`最近 ${notes.length} 条消息（新的在上）：`, ...rows);
  return 0;
}

/* ---------- 设备 ---------- */
// 换了中继站顺手更新设备缓存：更新不了只提醒一声，设置已经存好了
function cacheLofts(opts: Parameters<typeof saveLofts>[0]) {
  try { const r = saveLofts(opts); if (r.error) process.stderr.write(r.error + '\n'); } catch (e) { process.stderr.write('设备缓存没更新：' + (e as Error).message + '\n'); }
}
export async function loftsCmd(args: ParsedArgs) {
  const { post } = await loadSettings();
  if (args.refresh) {
    const r = await refreshRemote(post);
    if (!r.ok) { say(r.error); return r.code || 1; }
  }
  const { lofts, error } = saveLofts({ relays: relayIds(post) });
  if (args.json) { console.log(JSON.stringify(lofts, null, 2)); return 0; }
  const out = [];
  for (const l of lofts.lofts) {
    out.push(`${l.name}（${l.id}）${l.online ? '' : '　离线'}`);
    for (const s of (l.sessions || []).slice(0, Number(args.n) || 15)) out.push(`  ${s.id}  ${oneLine(s.title, 40)}${s.relay ? '　［中继站］' : ''}`);
    if ((l.sessions || []).length > (Number(args.n) || 15)) out.push(`  ……还有 ${l.sessions!.length - (Number(args.n) || 15)} 条（-n 看更多）`);
    if (l.id !== LOCAL && (l.projects || []).length) out.push(`  项目：${l.projects!.map(p => `${p.name}（${p.path}）`).join('、')}`);
  }
  if (error) out.push('', '注意：' + error);
  const remoteAge = lofts.remoteUpdated ? `远程设备是 ${ago(Date.now() - lofts.remoteUpdated)}前经中继站读的` : '还没读过远程设备';
  out.push('', `${remoteAge}；要刷新：pigeon lofts --refresh（经中继站，有 token 成本）`);
  say(...out);
  return 0;
}

async function refreshRemote(post: PostSettings): Promise<{ ok: true } | { ok: false; error: string; code?: number }> {
  const rs = relayStatus(post);
  if (!rs.ok) return { ok: false, error: rs.error, code: 3 };
  if (!codexAppRunning()) return { ok: false, error: HINT_APP, code: 3 };
  const bin = codexBin();
  if (!bin) return { ok: false, error: 'Codex 不可用：没找到 codex 命令。', code: 3 };
  const band = newBand();
  const file = rs.thread.rollout || findRollout(rs.thread.id);
  const offset = fileSize(file);
  const q = codexQueue(bin, rs.thread.id!, loftsInstruction({ band }), { band, rollout: file, offset });
  if (!q.ok) return { ok: false, error: q.error };
  process.stderr.write('已请中继站读远程设备，等它回来（通常半分钟到两分钟）…\n');
  const deadline = Date.now() + 5 * 60000;
  while (Date.now() < deadline) {
    await sleep(pollMs());
    const r = readFrom(file || findRollout(rs.thread.id), offset);
    if (!r) continue;
    const p = loftsProgress(r.lines, band);
    if (p.state === 'lost') return { ok: false, error: '刷新失败：' + p.error };
    if (p.state === 'home') {
      const previous = readLofts().lofts.filter(l => l.id !== LOCAL);
      const remote = remoteLofts(p, previous);
      const sv = saveLofts({ relays: relayIds(post), remote });
      if (sv.error) process.stderr.write(sv.error + '\n');
      if (p.errors.length) process.stderr.write('部分工具调用失败：' + p.errors.join('；') + '\n');
      return { ok: true };
    }
  }
  return { ok: false, error: '刷新超时：中继站 5 分钟内没有回来。缓存没有改。' };
}

/* ---------- relay ---------- */
// 中继站：
//   pigeon relay                      看现在用的
//   pigeon relay use <对话id|latest> [--host <主机>]   换共用的；带 --host 是只给那台远程设备换
//   pigeon relay use default --host <主机>             那台不再单独用，跟着共用的
//   pigeon relay list [--json]         现在在用的和用过的：模型、思考强度、上一轮读了多少上下文
//   pigeon relay archive|unarchive|delete <对话id> [--json]   归档、恢复、删除用过的（在用的不让动）
//   pigeon relay check                 只读检查
export async function relayCmd(args: ParsedArgs) {
  const sub = args._[0] || '';
  const { post } = await loadSettings();
  const o = makeOut(args as PostArgs);
  const host = typeof args.host === 'string' ? args.host.trim() : '';
  // 不是用法错误的失败原因照旧打在标准输出（--json 时是那一行 JSON）
  const fail = (code: number, msg: string) => (o.json ? o.usage(code, msg) : (say(msg), code));
  if (sub === 'use') {
    const id = args._[1] || '';
    if (!id) return o.usage(64, '用法：pigeon relay use <对话id|latest> [--host <主机>]');
    if (id === 'default') {
      if (!host) return o.usage(64, 'use default 只用于某台远程设备：pigeon relay use default --host <主机>');
      const w = await patchSettings(s => { s.post = useRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, '', host); });
      if (!w.ok) return fail(1, '没保存成功：' + w.error);
      cacheLofts({ relays: relayIds(useRelay({ ...post }, '', host)) });
      o.say(`${host} 不再单独用中继站，跟着共用的那条。`);
      return o.done(0, { ok: true });
    }
    const t = id === 'latest' ? latestRelayCandidate() : getThread(id);
    if (!t) return fail(1, id === 'latest' ? '没找到合适的对话：' + HINT_RELAY_UNSET : `本机没找到对话 ${id}。`);
    if (t.approval === 'never') return fail(1, HINT_RELAY_NEVER);
    if (t.archived) return fail(1, `对话「${t.title}」已经归档，先恢复它：pigeon relay unarchive ${t.id}`);
    const w = await patchSettings(s => { s.post = useRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, t.id!, host); });
    if (!w.ok) return fail(1, '没保存成功：' + w.error);
    cacheLofts({ relays: relayIds(useRelay({ ...post }, t.id!, host)) });
    o.say(`${host ? `${host} 单独用的` : ''}中继站设为「${t.title}」（${t.id}），已保存到${w.where}。`,
      t.source === 'exec' ? '注意：这条对话是 codex exec 建的，拿不到 codex_app 工具，转发会失败。' : '远程发送时 Codex 可能会弹审批，需要你在 Codex 应用里点同意。');
    return o.done(0, { ok: true, id: t.id, title: t.title });
  }
  if (sub === 'list') {
    const rows = relayRows(post, { thread: getThread, findRollout });
    if (o.json) { console.log(JSON.stringify({ shared: post.relayThread, byHost: post.relayByHost, warnAt: RELAY_WARN_TOKENS, relays: rows })); return 0; }
    if (!rows.length) { say(HINT_RELAY_UNSET); return 0; }
    const k: (n?: number | null) => string = n => n == null ? '读不到' : `${Math.round(n / 1000)}K`;
    say(...rows.map(r => `${r.id}  ${r.missing ? '（本机没找到）' : `「${r.title}」`}${r.shared ? '　［共用］' : ''}${r.hosts.length ? `　［单独给 ${r.hosts.join('、')}］` : ''}${r.archived ? '　已归档' : ''}`
      + `\n    ${r.model || '模型没记下'}${r.effort ? ' · ' + r.effort : ''} · 上一轮读了 ${k(r.context)}${r.window ? ` / 窗口 ${k(r.window)}` : ''}${r.context! > RELAY_WARN_TOKENS ? '　太大了，建议换一条' : ''}`));
    return 0;
  }
  if (sub === 'archive' || sub === 'unarchive' || sub === 'delete') {
    const id = args._[1] || '';
    if (!id) return o.usage(64, `用法：pigeon relay ${sub} <对话id>`);
    if (sub !== 'unarchive' && isRelay(post, id)) return fail(1, '这条还在当中继站用，先换一条再' + (sub === 'delete' ? '删除' : '归档') + '。');
    if (!(post.relayUsed || []).includes(id) && !isRelay(post, id)) return o.usage(64, '只能处理用过的中继站对话（pigeon relay list 里列的）。别的对话请在 Codex 里管。');
    const bin = codexBin();
    if (!bin) return fail(3, 'Codex 不可用：没找到 codex 命令。');
    const r = spawnSync(bin, [sub, id], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) {
      const why = (r.error && r.error.message) || `${r.stderr || ''}\n${r.stdout || ''}`.split('\n').map(x => x.trim()).filter(x => x && !/unrecognized configuration|rmcp/i.test(x)).slice(-1)[0] || `退出码 ${r.status}`;
      return fail(1, `codex ${sub} 没成功：${oneLine(why, 200)}`);
    }
    if (sub === 'delete') { const w = await patchSettings(s => { s.post = forgetRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, id); }); if (!w.ok) o.err('删掉了，但没能从用过的列表里去掉：' + w.error); }
    o.say({ archive: '归档了，在 Codex 里能恢复。', unarchive: '恢复了。', delete: '删掉了，找不回来。' }[sub]);
    return o.done(0, { ok: true });
  }
  if (sub === 'check') return relayCheck(post);
  const rs = relayStatus(post);
  if (!post.relayThread) { say(HINT_RELAY_UNSET); return 0; }
  say(`中继站：${rs.thread ? `「${rs.thread.title}」` : ''}${post.relayThread}`, rs.ok ? '状态：可用（详细检查：pigeon relay check）' : '问题：' + rs.error,
    ...Object.entries(post.relayByHost || {}).map(([h, id]) => `${h} 单独用：${(getThread(id) || {}).title || ''} ${id}`));
  return 0;
}

export async function relayCheck(post: PostSettings) {
  const items: { ok: boolean; label: string; detail: string; info?: boolean }[] = [];
  const add = (ok: boolean, label: string, detail = '') => items.push({ ok, label, detail });
  const bin = codexBin();
  add(!!bin, 'codex 命令', bin || '没找到');
  const app = codexAppRunning();
  add(app, 'Codex 桌面应用', app ? '在运行' : HINT_APP);
  add(!!post.relayThread, '中继站已设置', post.relayThread || HINT_RELAY_UNSET);
  let t = null;
  if (post.relayThread) {
    t = getThread(post.relayThread);
    add(!!t, '中继站对话存在', t ? `「${t.title}」` : '本机没找到这条对话');
    if (t) {
      add(!t.archived, '没有归档', t.archived ? '已归档，请换一条' : '');
      add(t.approval !== 'never', '审批策略不是 never', t.approval === 'never' ? HINT_RELAY_NEVER : t.approval);
      add(t.source !== 'exec', '是桌面应用里建的对话', t.source === 'exec' ? 'codex exec 建的对话拿不到 codex_app 工具' : `来源 ${t.source}`);
      const file = t.rollout || findRollout(t.id);
      let r: { lines: ReturnType<typeof parseLines> } | null = file ? readFrom(file, 0) : null, packed = false;
      // 闲置久了 Codex 会把记录压成 .jsonl.zst，下次用这条对话时会自己解开：照样算读得到
      if (!r && file && !fs.existsSync(file)) {
        const tail = readTail(file, 4 << 20);
        if (tail) { packed = true; r = { lines: parseLines(tail.slice(tail.indexOf('\n') + 1)) }; }
      }
      add(!!r, '对话记录可读', packed ? `${file}.zst（闲置久了被 Codex 压缩了，下次用时会自己解开）` : file || '没找到 rollout 文件');
      if (r) {
        const turns = digest(r.lines).turns;
        const lastTurn = turns.at(-1);
        const busy = lastTurn && !lastTurn.done && !lastTurn.aborted;
        add(!busy, '中继站空闲', busy ? '最近一轮还没结束，新的指令会排在后面' : '');
      }
    }
  }
  const lofts = readLofts();
  const remotes = lofts.lofts.filter(l => l.id !== LOCAL);
  items.push({ ok: true, info: true, label: '远程设备缓存', detail: remotes.length ? remotes.map(l => `${l.name}（${(l.sessions || []).length} 条对话）`).join('、') : '还没有，pigeon lofts --refresh 读一次' });
  const lines = items.map(i => `${i.info ? '  ·' : i.ok ? '  通过' : '  不行'}　${i.label}${i.detail ? '：' + i.detail : ''}`);
  const bad = items.filter(i => !i.ok);
  say('中继站检查（只读，不发消息）：', ...lines, bad.length ? `\n有 ${bad.length} 项不行，远程发送暂时用不了。` : '\n可以经中继站往远程发送。');
  return bad.length ? 1 : 0;
}

export { listThreads };

// 应用定时调用：把没人管了的消息收掉。只输出一行 JSON
export async function reapCmd() {
  let n = 0;
  try { n = await reapAll(); } catch (e) { console.log(JSON.stringify({ ok: false, error: oneLine((e as Error).message, 200) })); return 1; }
  console.log(JSON.stringify({ ok: true, reaped: n }));
  return 0;
}
