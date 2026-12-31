import path from 'node:path';
import {
  LOCAL, LOCAL_NAME, clip, isBand, isRelayFrom, isPeer, dispatchPermission, disabledAgent,
} from '../common.mjs';
import { addNote, TERMINAL } from '../journal.mjs';
import { snoozeApproved } from '../origin.mjs';
import { snoozeOf, snoozeMessage } from '../snooze.mjs';
import { confirmRemote, deniedError, timeoutError } from '../confirm.mjs';
import { maskSecrets } from '../secrets.mjs';
import { t as tr } from '../i18n.mjs';
import { askApp, ASK_MAX_CHARS } from '../meta.mjs';
import { saveOrder, readOrder } from '../proc.mjs';
import { VIA as SSH } from '../remote.mjs';
import { makeOut, messageHead, report } from './message.mjs';
import { move } from './state.mjs';
import type { AgentSettings, CodexSettings, PostSettings, RawSettings, SecretMode } from '../common.mjs';
import type {
  Delivery, DiskNote, DispatchReason, NewNote, NoteKind, NoteSender, NoteTarget, Refusal,
} from '../journal.mjs';
import type { AskKind } from '../confirm.mjs';
import type { Snooze } from '../snooze.mjs';
import type { Output } from './message.mjs';

type Settings = RawSettings | null;

export type Approval = AskKind | '';
type ApprovalNote = Pick<NewNote, 'kind' | 'band' | 'from' | 'why' | 'ctx'> & { via?: Delivery; to: Partial<NoteTarget> };
type SafeText = { text: string; title?: string; kinds: string[] };
type Screen = SafeText & { masked?: string[]; safe?: SafeText | null; redact?: () => SafeText };
type Screened = Screen & { title: string; masked: string[] };
type Granted = { ok: true; text: string; title?: string };
export type Refused = { ok: false; error: string; reason: Refusal; uncertain?: never };
type Authorization = Granted | Refused;
export type RunAuthorization = { from: NoteSender; post: PostSettings; raw: RawSettings; why?: DispatchReason } & (
  | { approved?: undefined; taskId: string; brief: string; cwd: string; title: string }
  | { approved: boolean; taskId?: string; brief?: string; cwd?: string; title?: string }
);
type RunDecision = { approved?: boolean } & ({ ok: true; text?: string } | { ok: false; error: string });
export type CodexOptions = { error?: string; sandbox?: string; model?: string; effort?: string };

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
export async function askUser(note: ApprovalNote, post: PostSettings, sc: Screen, project: string | undefined, o: Output, kind: AskKind = 'cross'): Promise<Authorization> {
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
export const crossVia: (via: Delivery | undefined) => boolean = via => via === 'relay' || via === SSH;
export function askKindOf(via: Delivery, from: NoteSender, raw: RawSettings, post: PostSettings, why?: DispatchReason): Approval {
  if (isPeer(from?.loft)) return dispatchPermission(from, raw) === 'ask' ? 'cross' : '';
  if (crossVia(via) && post.confirmRemote) return 'cross';
  return why?.ask || isRelayFrom(from, raw) ? 'relay' : '';
}

// 等确认时只有确认面板能核对原文，事件和任务记录先用打码版。放行后统一使用选定的版本。
export async function queueDispatch(note: NewNote, post: PostSettings, sc: Screened, askKind: Approval, project: string | undefined, o: Output): Promise<Authorization> {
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

export const blockedMessage = '接入设置禁止这个发件人继续派活。';
export const disabledMessage = '收件方未添加或已停用。请在接入页检查该设备和 agent。';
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
export const stoppedDispatch: Refused = { ok: false, reason: 'blocked', error: '这件任务已经停下，没有发送。' };

export async function receiverAllowed(note: DiskNote, raw: Settings) {
  if (!disabledAgent(raw, note.to!.agent!, note.to!.loft) &&
      (!isPeer(note.from!.loft) || dispatchPermission(note.from, raw) !== 'no')) return true;
  await move(note.band!, { state: 'refused', reason: 'blocked', paused: false, error: disabledMessage });
  return false;
}

export async function refuseIfSnoozed(note: DiskNote, raw: Settings, approval?: string): Promise<Refused | null> {
  const error = snoozeBlock(raw, note.to!.agent!, isPeer(note.from!.loft) ? undefined : approval);
  if (!error) return null;
  await move(note.band!, { state: 'refused', reason: 'snoozed', paused: false, error });
  return { ok: false, reason: 'snoozed', error };
}

// 设置里每家的配置：agents.deepseek / agents.antigravity（sandbox、cwd、timeoutMin）
export const agentCfg = (raw: Settings, agent: string): AgentSettings => { const a = raw && raw.agents && raw.agents[agent]; return a && typeof a === 'object' ? a : {}; };
