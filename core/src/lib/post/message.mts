import { cleanFailure } from '../failure.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  LOCAL, LOCAL_NAME, fmtDur, fingerprint, emit, pigeonDir, waitIfStorageMovingSync, ensureDataDir,
  replaceTextFile, isPeer, delegationContext,
} from '../common.mjs';
import { addNote, getNote } from '../journal.mjs';
import { ctxOf } from '../meta.mjs';
import { saveOrder } from '../proc.mjs';
import type {
  DiskNote, DispatchReason, NewNote, NoteEvent, NoteSender, NoteTarget, NoteTrack, Refusal,
} from '../journal.mjs';

type CliResult = { ok: boolean; error?: string; [key: string]: unknown };
export type PostArgs = {
  _: string[]; json?: unknown; onResult?: (result: CliResult) => void; 'reply-to'?: string;
  'parent-id'?: string; 'retry-of'?: string; cwd?: string; sandbox?: string;
  'ctx-files'?: unknown; 'ctx-tokens'?: unknown; [key: string]: unknown;
};
export type Output = ReturnType<typeof makeOut>;
type Extra = { ctx: NewNote['ctx']; why: DispatchReason; parent_id?: string; retry_of?: string };
type NoteInput = Pick<NewNote, 'band' | 'kind' | 'count' | 'from' | 'via'> & {
  chain?: string; replyTo?: string; to: Partial<NoteTarget>; text: string; now?: number;
  track?: Partial<NoteTrack>; model?: string; effort?: string; extra?: Partial<Extra>;
};
type Route = { chain?: string; count: number; parent_id?: string; warn?: string; error?: never };
export type RouteResult = ReturnType<typeof routeOf> & Partial<Pick<Route, 'chain' | 'count' | 'warn' | 'parent_id'>>;
export type EventText = Pick<Partial<NoteEvent>, 'preview' | 'answer_preview'>;
export type DiskEvent = Omit<Partial<NoteEvent>, 'from' | 'to' | 'verification' | 'failure' | 'why' | 'ctx' | 'changes'> &
  Pick<DiskNote, 'from' | 'to' | 'verification' | 'failure' | 'why' | 'ctx' | 'changes'>;

export const ago: (ms: number) => string = ms => fmtDur(Math.max(0, ms));
export const say = (...l: string[]) => console.log(l.join('\n'));

/* ---------- 输出 ---------- */
// --json 时标准输出只有最后那一行 JSON，别的文字（包括标准错误）一概不写；退出码照旧。
// 没编号（消息还没建就失败了）时 band 是空串。
export function makeOut(args: Pick<PostArgs, 'json' | 'onResult'>) {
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
export function messageHead(text: unknown, limit: number) {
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
export const report = (note: DiskNote, extra?: EventText) => emit('PigeonNote', eventOf(note, extra));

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

// 链：--reply-to 沿用同一条链，count + 1
export function chainFor(replyTo?: string, lookup = getNote) {
  if (!replyTo) return { chain: '', count: 1, parent: null, warn: '' };
  const parent = lookup(replyTo);
  if (parent) return { chain: parent.chain || parent.band, count: (Number(parent.count) || 1) + 1, parent, warn: '' };
  return { chain: replyTo, count: 2, parent: null, warn: `任务记录里没有 ${replyTo}（可能是别的电脑发的），按第 2 程计。` };
}
export const overHops = (count: number, maxHops: number) => count > maxHops;

// reply-to 是回信或交棒。parent-id 是接活期间另派的子任务，结果交还当前这一棒。
export function routeOf(args: PostArgs, from: NoteSender) {
  if (args['reply-to'] && args['parent-id']) return { error: '--reply-to 与 --parent-id 不能同时指定。' } as const;
  if (args['reply-to']) return chainFor(args['reply-to']) as Route;
  const link = delegationContext(from, args['parent-id']);
  if (args['parent-id'] && !link.parent_id) return { error: '找不到当前发件人接到的这件任务，请核对 --parent-id。' } as const;
  return { chain: '', count: 1, ...link } as Route;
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

export async function refuseNew(note: NewNote, error: string, reason: Refusal, preview: string) {
  note.state = 'refused'; note.error = error; note.reason = reason;
  await addNote(note);
  await report(note, { preview });
  return note;
}

// 派活原文（pigeon resend、应用里的“重发”用）：正文和重发时要带上的参数。发到别的电脑、设置为自动打码时存打码后的
const ORDER_KEYS = ['reason', 'reply-to', 'ctx-files', 'ctx-tokens', 'sandbox'];
export function keepOrder(band: string, cmd: 'new' | 'send', text: string, args: PostArgs, extra: Record<string, unknown> = {}) {
  const a: Record<string, string> = {};
  for (const k of ORDER_KEYS) if (typeof args[k] === 'string' && args[k]) a[k] = args[k];
  saveOrder(band, { cmd, text, args: { ...a, ...extra } });
}

// 这几类附加信息从命令行来：--retry-of、--ctx-*、--reason（why 在问过应用之后才补全）
export function extrasOf(args: PostArgs, text: string): Extra {
  const extra: Extra = { ctx: ctxOf(args, text), why: { kind: 'lead', reason: typeof args.reason === 'string' ? args.reason.trim() : '' } };
  if (typeof args['retry-of'] === 'string' && args['retry-of']) extra.retry_of = args['retry-of'];
  return extra;
}

export async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

// 正文：--stdin 从标准输入读（不出现在命令行里），--file 读文件，否则是命令行上的文字
export async function bodyOf(args: PostArgs) {
  if (args.stdin) { try { return await readStdin(); } catch (e) { return { error: '读不了标准输入：' + (e as Error).message }; } }
  if (args.file) { try { return fs.readFileSync(String(args.file), 'utf8'); } catch (e) { return { error: '读不到消息文件：' + (e as Error).message }; } }
  return args._.join(' ');
}
