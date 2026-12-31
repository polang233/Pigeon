// 一件活由哪条对话发起。只用于频道归类和显示，单独记在 from.origin，不写进 from.session：
// from.session 参与 --parent-id 核对和 OpenCode 续聊授权，客户端在 MCP 请求里自报的编号不能进去。
import fs from 'node:fs';
import path from 'node:path';
import { AGY, agyCliSessions } from './agents.mjs';
import { LOCAL, normalizeAgentName, request } from './common.mjs';
import { readJournal } from './journal.mjs';
import { isBandId, isRunId, readRunMeta } from './proc.mjs';
import { getThread, rootThread } from './codex-state.mjs';

import type { NoteSender } from './journal.mjs';

export type ChannelOrigin = { loft: string; agent: string; session: string; root: string };
type OriginGrant = { origin?: unknown; snooze_agent?: unknown };

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const id: (v: unknown) => string = v => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : '');
const obj: (v: unknown) => Record<string, unknown> = v => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

// tools/call 的 _meta。Codex 0.179.0 和 Antigravity（agy）实测会逐次带上会话号，子代理另带顶层会话号。
// Cursor、DeepSeek Harness 的请求里没有，返回 null，不按时间或目录去猜。
export const NO_SESSION = ['cursor', 'deepseek'];
export function callerOf(agent: string, meta: unknown) {
  const m = obj(meta);
  let session = '', root = '';
  if (agent === 'codex') {
    const turn = obj(m['x-codex-turn-metadata']);
    session = id(m.threadId) || id(turn.thread_id);
    root = id(m.sessionId) || id(turn.session_id);
  } else if (agent === AGY) {
    session = id(m['antigravity.google/conversation_id']);
    root = id(m['antigravity.google/root_conversation_id']);
  }
  return session ? { session, root: root || session } : null;
}

// 所在的 git 项目。工作树算回主仓库，子目录算到仓库根。只看文件，不运行 git。
export function projectRoot(cwd: unknown) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return '';
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dot = path.join(dir, '.git');
    try {
      const st = fs.statSync(dot);
      if (st.isDirectory()) return dir;
      const to = st.isFile() && /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dot, 'utf8').slice(0, 4096))?.[1];
      const main = to && /^(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(dir, to))?.[1];
      if (st.isFile()) return main || dir;
    } catch {}
    if (path.dirname(dir) === dir) return '';
  }
}

// 列表只列最近的对话，发起的对话可能不在里面，派活时顺手记下它的标题
function titleOf(agent: string, session: string) {
  try {
    if (agent === 'codex') return getThread(session)?.title || '';
    if (agent === AGY) return agyCliSessions({ limit: 40 }).find(s => s.id === session)?.title || '';
  } catch {}
  return '';
}

// 你在应用的对话频道里派的活：记下是哪条对话的频道。各家的会话号格式不同，只限字符和长度，内容由应用从频道取。
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export function channelOrigin(v: unknown): ChannelOrigin | null {
  const o = obj(v), agent = normalizeAgentName(o.agent), loft = o.loft || LOCAL, root = o.root || o.session;
  if (!agent || agent === 'you' || agent === 'unknown' || typeof loft !== 'string' || loft.length > 200 || /[\x00-\x1f\x7f]/.test(loft) ||
      typeof o.session !== 'string' || !SESSION.test(o.session) || typeof root !== 'string' || !SESSION.test(root)) return null;
  return { loft, agent, session: o.session, root };
}
// 编号不从环境变量或参数读。应用只给发送命令一个一次性的发送号，插件凭它向应用取，别的命令行拿不到。
// 应用没回时照常派活，只是归到目录频道。
// 这个号只能换一次，换到的来源频道和“这次照派”一起记在本进程里。
let grant: { id: string; value: Promise<OriginGrant> } | null = null;
function appGrant(env: NodeJS.ProcessEnv): Promise<OriginGrant> {
  if (!env.PIGEON_SEND_ID || env.PIGEON_VIA_MCP === '1') return Promise.resolve({});
  if (grant?.id !== env.PIGEON_SEND_ID) grant = { id: env.PIGEON_SEND_ID,
    value: request('POST', '/api/send/origin', { send_id: env.PIGEON_SEND_ID }, 3000).then(r => (r?.status === 200 ? obj(r.json) : {}), () => ({})) };
  return grant.value;
}
const fromApp: (env: NodeJS.ProcessEnv) => Promise<ChannelOrigin | null> = async env => channelOrigin((await appGrant(env)).origin);
// 收件方暂时停用中，但用户在 Pigeon 里点了“这次照派”。只认应用按一次性发送号给的答复，
// 命令行参数、环境变量和 MCP 都没有对应的写法，agent 不能替用户决定。
export const snoozeApproved = async (agent: string, env = process.env) => (await appGrant(env)).snooze_agent === agent;
// 重发留在原来的频道：从原任务的记录取，原任务以后被清掉也不受影响
function fromRetry(id: string) {
  const old = isRunId(id) ? readRunMeta(id) : isBandId(id) ? readJournal().notes.find(n => n.band === id) : null;
  const f = obj(old?.from), o = obj(f.origin);
  return channelOrigin(f.agent === 'you' ? o : { loft: f.loft, agent: f.agent, session: o.session || f.session || o.root, root: o.root });
}
// 发件人仍是“你”，会话仍是空的。这里只加 from.origin，不影响派活权限和续聊授权
export async function originOf(from: NoteSender, { retryOf = '', env = process.env } = {}): Promise<NoteSender> {
  if (from?.agent !== 'you') return withOrigin(from, env);
  const o = (retryOf && fromRetry(retryOf)) || await fromApp(env);
  if (!o) return from;
  const title = o.loft === LOCAL && titleOf(o.agent, o.root);
  return { ...from, origin: { ...o, ...(title ? { title: Array.from(title).slice(0, 80).join('') } : {}) } };
}

export function withOrigin(from: NoteSender, env = process.env): NoteSender {
  if (!from?.agent || from.agent === 'you' || from.agent === 'unknown') return from;
  const viaMcp = env.PIGEON_VIA_MCP === '1';
  const session = (viaMcp && id(env.PIGEON_FROM_ORIGIN_SESSION)) || from.session || '';
  let root = (viaMcp && id(env.PIGEON_FROM_ORIGIN_ROOT)) || session;
  // 终端里的 Codex 子代理只有自己的编号，从 Codex 的对话库找回顶层对话
  if (session && root === session && from.agent === 'codex') root = rootThread(session) || session;
  const project = projectRoot(from.cwd), title = root && titleOf(from.agent, root);
  const origin = { ...(session !== (from.session || '') ? { session } : {}), ...(root !== (from.session || '') ? { root } : {}), ...(title ? { title: Array.from(title).slice(0, 80).join('') } : {}), ...(project ? { project } : {}) };
  return Object.keys(origin).length ? { ...from, origin } : from;
}
