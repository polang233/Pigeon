// 读别家 agent 的一段对话，给经 MCP 接进来的 agent 看（pigeon_conversation 工具）。
//
// 这是把一个对话的内容给另一个 agent 看，所以很保守：
// - 每一家默认不能读，要你在接入页它的设置里打开（agents.<id>.mcp.read = masked）；
// - 只给最近几条你说的话和它的回答，不给工具调用、命令输出、文件内容；
// - 疑似密钥一律打码（比发消息时查得更宽：还认 key=… token: … 这种写法），打开了也去不掉；
// - 只读这台 Mac 上的对话；每读一次记一笔到数据目录的 reads.jsonl，接入页能看到谁读过谁。
// 现在读得到：Codex、Claude Code、DeepSeek Harness（尽力而为）。Antigravity 的对话格式不公开，读不到。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pigeonDir, oneLine, waitIfStorageMovingSync, ensureDataDir } from './common.mjs';
import { findRollout, parseLines } from './rollout.mjs';
import { findDshSession, readZstdFrames } from './agents.mjs';
import { maskSecrets, placeholder } from './secrets.mjs';

export type ConversationMessage = { role: 'user' | 'agent'; text: string };
export type Conversation = { agent: string; id: string } & (
  | { ok: true; total: number; messages: ConversationMessage[]; masked: string[]; note: string }
  | { ok: false; error: string }
);
type Message = { role?: string; content?: unknown; text?: unknown };
type ConversationLog = { reader: string; agent: string; id: string; title?: string; count: number; masked: string[] };

const MAX_MSG = 2000;

// 比发消息时更宽的打码：先按固定格式的密钥打，再把“名字像密钥 = 一长串”的值打掉
const LOOSE = /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|private[_-]?key|access[_-]?key|auth)[A-Za-z0-9_.-]*)(\s*[:=]\s*["']?)([^\s"'`,;]{8,})/gi;
export function maskLoose(text: string) {
  const m = maskSecrets(text);
  let n = 0;
  const t = m.text.replace(LOOSE, (all, k, sep, v) => (/‹.+已打码›/.test(v) ? all : (n++, `${k}${sep}‹疑似密钥 已打码›`)));
  return { text: t, kinds: n ? [...m.kinds, '疑似密钥'] : m.kinds };
}

const textOf: (c: unknown) => string = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && (x.type === 'text' || x.type === 'input_text' || x.type === 'output_text') ? x.text || '' : '')).join('') : '');
// 系统塞进去的提示、hook 的输出、任务通知不当成对话
const noise: (t: string) => boolean = t => !t.trim() || /^<(?:system-reminder|task-notification|command-|local-command|environment_context|user_instructions|permissions)/.test(t.trim());

export function codexMessages(id: string) {
  const file = findRollout(id);
  if (!file) return null;
  const out: ConversationMessage[] = [];
  for (const ev of parseLines(fs.readFileSync(file, 'utf8'))) {
    const p = ev?.payload;
    if (ev?.type === 'response_item' && p?.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const t = textOf(p.content);
      if (!noise(t)) out.push({ role: p.role === 'user' ? 'user' : 'agent', text: t });
    }
  }
  return out;
}

const claudeProjects = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
export function claudeMessages(id: string) {
  if (!/^[0-9a-f-]{8,}$/i.test(id)) return null;
  let file = '';
  try { for (const d of fs.readdirSync(claudeProjects())) { const f = path.join(claudeProjects(), d, `${id}.jsonl`); if (fs.existsSync(f)) { file = f; break; } } } catch {}
  if (!file) return null;
  const out: ConversationMessage[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let j: { type?: string; isSidechain?: boolean; message?: Message }; try { j = JSON.parse(line); } catch { continue; }
    if ((j.type !== 'user' && j.type !== 'assistant') || j.isSidechain || !j.message) continue;
    const t = textOf(j.message.content);
    if (!noise(t)) out.push({ role: j.type === 'user' ? 'user' : 'agent', text: t });
  }
  return out;
}

export function dshMessages(id: string) {
  const file = findDshSession(id);
  if (!file) return null;
  const out: ConversationMessage[] = [];
  for (const line of readZstdFrames(file, 4e6).split('\n')) {
    let e: { type?: string; data?: { message?: Message } }; try { e = JSON.parse(line); } catch { continue; }
    const m = e?.data?.message;
    if (!m || !/message$/.test(String(e.type || ''))) continue;
    const role = /^user/.test(e.type!) || m.role === 'user' ? 'user' : /^assistant/.test(e.type!) || m.role === 'assistant' ? 'agent' : '';
    const t = textOf(m.content) || (typeof m.text === 'string' ? m.text : '');
    if (role && !noise(t)) out.push({ role, text: t });
  }
  return out;
}

/**
 * 读一段对话。agent：codex | claude | deepseek | antigravity；不知道时按 id 挨个试。
 * 返回 { ok, agent, id, messages: [{role, text}], total, masked: [类别], note }
 */
export function readConversation({ id, agent = '', limit = 20 }: { id: string; agent?: string; limit?: number }): Conversation {
  const n = Math.max(1, Math.min(50, Number(limit) || 20));
  const tries = agent ? [agent] : ['codex', 'claude', 'deepseek'];
  for (const a of tries) {
    let msgs = null;
    try {
      if (a === 'codex') msgs = codexMessages(id);
      else if (a === 'claude') msgs = claudeMessages(id);
      else if (a === 'deepseek') msgs = dshMessages(id);
      else if (a === 'antigravity') return { ok: false, agent: a, id, error: 'Antigravity 的对话格式不公开，Pigeon 读不到它的内容' };
    } catch (e) { return { ok: false, agent: a, id, error: `读不了：${(e as Error).message || e}` }; }
    if (!msgs) continue;
    const kinds = new Set<string>();
    const picked = msgs.slice(-n).map(m => {
      const r = maskLoose(m.text);
      r.kinds.forEach(k => kinds.add(k));
      let text = r.text;
      if (text.length > MAX_MSG) {
        let end = MAX_MSG;
        const start = text.lastIndexOf('‹', end - 1);
        if (start >= 0 && r.kinds.some(k => start + placeholder(k).length > end && text.startsWith(placeholder(k), start))) end = start;
        text = text.slice(0, end) + '…（后面省略）';
      }
      return { role: m.role, text };
    });
    return { ok: true, agent: a, id, total: msgs.length, messages: picked, masked: [...kinds],
      note: `只给最近 ${picked.length} 条你说的话和它的回答，不含工具调用和命令输出；疑似密钥已打码。` };
  }
  return { ok: false, agent, id, error: '在这台 Mac 上没找到这个对话（只能读本机的 Codex、Claude Code、DeepSeek Harness 对话）' };
}

export function logRead(entry: ConversationLog) {
  try {
    waitIfStorageMovingSync();
    const dir = ensureDataDir(pigeonDir());
    fs.appendFileSync(path.join(dir, 'reads.jsonl'), JSON.stringify({ at: Date.now(), ...entry, title: oneLine(entry.title || '', 60) }) + '\n', { mode: 0o600 });
  } catch (e) {
    process.stderr.write(`Pigeon 记录对话读取日志失败：${(e as Error)?.message || e}\n`);
  }
}
