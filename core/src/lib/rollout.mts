// 读 Codex 的对话记录（~/.codex/sessions/年/月/日/rollout-*-<threadId>.jsonl），每行一个 JSON。
// 只读。用编号在用户消息里认出“我们那一轮”，再看那一轮有没有结束、最终回复是什么。
import { t as tr } from './i18n.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { codexHome } from './common.mjs';

type TextContent = string | { text?: unknown }[];
type ToolEnvelope = { content?: { text?: string }[]; isError?: boolean; structuredContent?: unknown };
export type RolloutEvent = {
  type?: string;
  payload?: {
    type?: string; turn_id?: string; role?: string; content?: TextContent; message?: unknown; reason?: string;
    internal_chat_message_metadata_passthrough?: { turn_id?: string }; turn_attribution?: { turn_trigger?: string };
    last_agent_message?: string; error?: { message?: string };
    item?: { type?: string; content?: TextContent; server?: string; tool?: string; status?: string;
      arguments?: Record<string, unknown>; result?: ToolEnvelope; error?: { message?: string } };
  };
};
export type ToolResult = { text: string; isError: boolean; json: unknown };
export type ToolCall = {
  server: string; tool: string; arguments: Record<string, unknown>; status: string; result: ToolResult | null; error: string;
};
export type Turn = {
  id: string; trigger: string; users: string[]; done: boolean; aborted: boolean;
  reason: string; answer: string; tools: ToolCall[]; order: number;
};
export type TurnInput = RolloutEvent[] | { turns: Turn[] };
type Failures = Map<string, NonNullable<RolloutEvent['payload']>>;
type RolloutCursor = {
  file: string; offset: number; stat: fs.BigIntStats; head: Buffer; tail: Buffer; partial: Buffer[];
  byId: Map<string, Turn>; current: Turn | null; turns: Turn[]; failures: Failures;
};
export type LocalProgress = { turn: string } & (
  | { state: '' | 'delivered' } | { state: 'home'; answer: string } | { state: 'lost'; error: string; detail?: string }
);

export function parseLines(text: unknown): RolloutEvent[] {
  const out: RolloutEvent[] = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

// 从字节偏移往后读。文件不存在返回 null；最后一行没写完的不算（下次再读）。
export function readFrom(file: string, offset = 0): { lines: RolloutEvent[]; end: number; size: number } | null {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return { lines: [], end: offset, size };
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const lastNl = buf.lastIndexOf(0x0a);
    const usable = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : Buffer.alloc(0);
    return { lines: parseLines(usable.toString('utf8')), end: offset + usable.length, size };
  } finally { fs.closeSync(fd); }
}
export const fileSize: (f: string) => number = f => { try { return fs.statSync(f).size; } catch { return 0; } };

// 按 id 在 sessions 目录里找 rollout 文件（sqlite 里没有记录时的退路）。从新到旧找日期目录。
export function findRollout(threadId: string | undefined, root = path.join(codexHome(), 'sessions')) {
  if (!threadId) return '';
  const want = `-${threadId}.jsonl`;
  const kids: (d: string) => string[] = d => { try { return fs.readdirSync(d).sort().reverse(); } catch { return []; } };
  for (const y of kids(root)) for (const m of kids(path.join(root, y))) for (const d of kids(path.join(root, y, m))) {
    const dir = path.join(root, y, m, d);
    const hit = kids(dir).find(f => f.startsWith('rollout-') && f.endsWith(want));
    if (hit) return path.join(dir, hit);
  }
  return '';
}

const textOf: (content?: TextContent) => string = content => (Array.isArray(content) ? content.map(c => c && (c.text ?? '')).join('') : String(content || ''));

// 把一串记录整理成按轮的结构：
// turns: Map<turnId, { id, trigger, users:[text], done, aborted, answer, tools:[{tool, arguments, status, result, error}] }>
export function digest(events: RolloutEvent[]) {
  const turns = new Map<string, Turn>();
  appendEvents(events, turns, null);
  return { turns: [...turns.values()].sort((a, b) => a.order - b.order) };
}

function appendEvents(events: RolloutEvent[], turns: Map<string, Turn>, current: Turn | null, failures?: Failures) {
  const get: (id?: string) => Turn | null = id => {
    if (!id) return null;
    if (!turns.has(id)) turns.set(id, { id, trigger: '', users: [], done: false, aborted: false, reason: '', answer: '', tools: [], order: turns.size });
    return turns.get(id)!;
  };
  for (const ev of events) {
    const p = ev && ev.payload;
    if (!p || typeof p !== 'object') continue;
    // exec 的第一条终态错误可能早于最后一条 task_complete。
    if (failures && p.turn_id && (p.type === 'turn_aborted' || (p.type === 'task_complete' && p.error)) && !failures.has(p.turn_id))
      failures.set(p.turn_id, p);
    const tid = p.turn_id || p.internal_chat_message_metadata_passthrough?.turn_id || '';
    if (p.type === 'task_started') { current = get(p.turn_id); if (current) current.trigger = p.turn_attribution?.turn_trigger || ''; continue; }
    if (p.type === 'task_complete') { const t = get(p.turn_id) || current; if (t) { t.done = true; t.answer = p.last_agent_message || ''; } continue; }
    if (p.type === 'turn_aborted') { const t = get(p.turn_id) || current; if (t) { t.aborted = true; t.reason = p.reason || ''; } continue; }
    const t = get(tid) || current;
    if (!t) continue;
    if (ev.type === 'response_item' && p.type === 'message' && p.role === 'user') t.users.push(textOf(p.content));
    else if (p.type === 'user_message' && p.message) t.users.push(String(p.message));
    else if (p.type === 'item_completed' && p.item) {
      const it = p.item;
      if (it.type === 'UserMessage') t.users.push(textOf(it.content));
      if (it.type === 'McpToolCall') {
        t.tools.push({ server: it.server || '', tool: it.tool || '', arguments: it.arguments || {}, status: it.status || '',
          result: toolResult(it.result), error: it.error ? (it.error.message || JSON.stringify(it.error)) : '' });
      }
    }
  }
  return current;
}

// 看护进程一次跟一件任务。只留最近一个文件的轮次摘要和未结束的行，不缓存全部原始事件。
let lastRollout: RolloutCursor | undefined;
export function readTurns(file: string, offset = 0) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { lastRollout = undefined; return null; }
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    let c = lastRollout;
    if (c && (c.file !== file || c.offset !== offset || c.stat.dev !== stat.dev || c.stat.ino !== stat.ino ||
        c.stat.birthtimeNs !== stat.birthtimeNs || stat.size < c.stat.size)) c = undefined;
    if (c && stat.size === c.stat.size) {
      if (stat.mtimeNs === c.stat.mtimeNs && stat.ctimeNs === c.stat.ctimeNs) return c;
      c = undefined;
    }
    // 两次轮询之间先截短又写长，单看大小会漏掉。增长时核对起点和旧末尾的少量原字节。
    if (c && c.tail.length) {
      const matches = (saved: Buffer, at: number) => {
        const check = Buffer.allocUnsafe(saved.length);
        return fs.readSync(fd, check, 0, check.length, at) === check.length && check.equals(saved);
      };
      const tailAt = Number(c.stat.size) - c.tail.length;
      if (!matches(c.tail, tailAt) || (tailAt > offset && !matches(c.head, offset))) c = undefined;
    }
    let pos = c ? Math.max(offset, Number(c.stat.size)) : offset;
    c ??= { file, offset, stat, head: Buffer.alloc(0), tail: Buffer.alloc(0), partial: [], byId: new Map(), current: null, turns: [], failures: new Map() };
    const size = Number(stat.size);
    while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(size - pos, 16 << 20));
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) { lastRollout = undefined; return null; }
      pos += n;
      const chunk = buf.subarray(0, n);
      if (c.head.length < 256) c.head = Buffer.concat([c.head, chunk.subarray(0, 256 - c.head.length)]);
      c.tail = Buffer.concat([c.tail, chunk.subarray(-256)]).subarray(-256);
      const end = chunk.lastIndexOf(10) + 1;
      if (end) {
        // 到换行才解码。中文、emoji 和一整行 JSON 都可能跨块。
        const part = chunk.subarray(0, end);
        const complete = c.partial.length ? Buffer.concat([...c.partial, part]) : part;
        c.partial = [];
        c.current = appendEvents(parseLines(complete.toString('utf8')), c.byId, c.current, c.failures);
      }
      if (end < n) c.partial.push(Buffer.from(chunk.subarray(end)));
    }
    if (c.turns.length !== c.byId.size) c.turns = [...c.byId.values()];
    c.stat = stat;
    lastRollout = c;
    return c;
  } catch (e) {
    lastRollout = undefined;
    throw e;
  } finally { fs.closeSync(fd); }
}

// McpToolCall 的 result 是 {content:[{type:'text', text:'<json>'}], isError}；能解析成 JSON 就解析。
// 有的主机会再包一层（实测 2026-11-13，远程 read_thread 返回的 text 本身又是 {content:[…], isError}），拆到里面那层为止。
const textOfContent: (c?: ToolEnvelope['content']) => string = c => (Array.isArray(c) ? c.map(x => (x && x.text) || '').join('') : '');
const isWrapper: (j: unknown) => unknown = j => j && typeof j === 'object' && Array.isArray((j as ToolEnvelope).content) && Object.keys(j).every(k => ['content', 'isError', 'structuredContent', '_meta'].includes(k));
// 有的主机只在正文里给出摘要，实际结果放在同一层的 structuredContent 里。
function resultJson(text: string, result: ToolEnvelope): unknown {
  try { return JSON.parse(text); } catch { return result.structuredContent ?? null; }
}
export function toolResult(r?: ToolEnvelope): ToolResult | null {
  if (!r) return null;
  let text = textOfContent(r.content), isError = !!r.isError, json = resultJson(text, r);
  for (let i = 0; i < 3 && isWrapper(json); i++) {
    isError = isError || !!(json as ToolEnvelope).isError;
    text = textOfContent((json as ToolEnvelope).content);
    json = resultJson(text, json as ToolEnvelope);
  }
  return { isError, text, json };
}

// 找带着编号的那一轮。同一个编号出现多次时取第一次（我们只发一次）。
export function turnForBand(input: TurnInput, band: string) {
  const digested = Array.isArray(input) ? digest(input) : input;
  return digested.turns.find(t => t.users.some(u => u.includes(band))) || null;
}

// 本机对话（直接排队）的进展：没找到这一轮 → 还在排队；找到了 → 已送达；结束 → 回信到了；被打断 → 没回音
export function localProgress(events: TurnInput, band: string): LocalProgress {
  const t = turnForBand(events, band);
  if (!t) return { state: '', turn: '' };
  if (t.done) return { state: 'home', turn: t.id, answer: t.answer };
  if (t.aborted) return { state: 'lost', turn: t.id, detail: t.reason, error: tr('cli.post.aborted', { why: t.reason || tr('cli.post.noReason') }) };
  return { state: 'delivered', turn: t.id };
}
