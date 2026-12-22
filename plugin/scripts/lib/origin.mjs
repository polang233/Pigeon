// 一件活由哪条对话发起。只用于频道归类和显示，单独记在 from.origin，不写进 from.session：
// from.session 参与 --parent-id 核对和 OpenCode 续聊授权，客户端在 MCP 请求里自报的编号不能进去。
import fs from 'node:fs';
import path from 'node:path';
import { AGY, agyCliSessions } from './agents.mjs';
import { getThread, rootThread } from './codex-state.mjs';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const id = v => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : '');
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// tools/call 的 _meta。Codex 0.179.0 和 Antigravity（agy）实测会逐次带上会话号，子代理另带顶层会话号。
// Cursor、DeepSeek Harness 的请求里没有，返回 null，不按时间或目录去猜。
export function callerOf(agent, meta) {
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
export function projectRoot(cwd) {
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
function titleOf(agent, session) {
  try {
    if (agent === 'codex') return getThread(session)?.title || '';
    if (agent === AGY) return agyCliSessions({ limit: 40 }).find(s => s.id === session)?.title || '';
  } catch {}
  return '';
}

export function withOrigin(from, env = process.env) {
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
