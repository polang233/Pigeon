// 连接检查：第一次打开要做完哪几步才能派活（必须），哪几步做不做都行（可选）。纯函数，读状态 st，不碰 DOM。
// 数据来自应用的 GET /api/setup（st.SETUP，演示里是 data/mock.js 的示例）、本机接了哪些 agent（st.CONN）、指挥（leadsOf）、Codex 回调（st.HOOKS）。
// 必须的：Node（版本够新）、Claude Code 插件装好并收到过 hook（本机有 Claude Code 时）、Codex 能用且已登录（Codex 已添加时）、选好指挥。
// 可选的不算进“还差几步”：Codex 事件回调、别的 agent 经 MCP 接进来、本机已有对话。
import { leadsOf, canLead } from './names.js';
import { mcpPresent } from '../backend/adapt.js';

// Node 要多新：读压缩过的对话记录（Codex 闲着的记录、DeepSeek Harness 的对话）要 zstd，v22.15 起才有
export const NODE_MIN = '22.15';

// ok 够新；missing 没装；old 太旧；broken 找到了但跑不起来（版本管理工具还没选版本这类）
export function nodeState(S0) {
  const n = S0?.node;
  if (!n?.ok) return 'missing';
  if (!n.version) return 'broken';
  return n.zstd ? 'ok' : 'old';
}
// ok 收到过 hook；noHook 装了还没收到；install 还没装；transient 应用是从安装包里直接打开的，给不了装插件的路径
export function claudeState(S0) {
  const P = S0?.claudePlugin;
  if (P?.hookReceived) return 'ok';
  if (P?.installed) return 'noHook';
  return S0?.marketplaceTransient ? 'transient' : 'install';
}
// ok 登录了；missing 没找到 codex 命令；login 没登录；unsure 说不准（不拦着，派活时它自己会说）。旧版应用没有这一项时当 ok
export function codexState(S0) {
  const c = S0?.codex;
  if (!c || typeof c !== 'object') return 'ok';
  if (!c.found) return 'missing';
  if (c.loggedIn === false) return 'login';
  return c.loggedIn === true ? 'ok' : 'unsure';
}
const DONE = new Set(['ok', 'unsure']);

// 本机对话数：应用数的和页面上看到的取大的
export const localSessions = st => Math.max(Number(st.SETUP?.localSessions) || 0, (st.S || []).filter(s => s.dev === st.home && !s.relay && !s.stub).length);

// known 读到 SETUP 没有（读不到时不催人、不跳页）；steps 必须的几步 [{ id, state, ok }]；pending 还差几步；
// opt 可选的几项；tried 派过活没有（试一下那一步）
export function setupStatus(st) {
  const S0 = st?.SETUP;
  const here = st?.CONN?.[st.home] || [], has = a => here.some(c => c.a === a);
  if (!S0) return { known: false, steps: [], pending: 0, ok: true, opt: [], sessN: 0, tried: !!st?.T?.length };
  const steps = [{ id: 'node', state: nodeState(S0) }];
  if (has('claude')) steps.push({ id: 'claude', state: claudeState(S0) });
  if (has('codex')) steps.push({ id: 'codex', state: codexState(S0) });
  steps.push({ id: 'lead', state: leadsOf(st).some(l => canLead(st, l.agent, l.dev)) ? 'ok' : 'none' });
  steps.forEach(s => { s.ok = DONE.has(s.state); });
  const pending = steps.filter(s => !s.ok).length, sessN = localSessions(st);
  const opt = [];
  if (has('codex')) opt.push({ id: 'hooks', ok: !!st.HOOKS?.installed });
  if (st.AGS) opt.push({ id: 'mcp', ok: (st.AGS.list || []).some(f => f.added && mcpPresent(f)) });
  opt.push({ id: 'sessions', ok: sessN > 0 });
  return { known: true, steps, pending, ok: pending === 0, opt, sessN, tried: !!st.T?.length };
}

// 打开时先到哪一页：必须的几步没做完去接入页，否则指挥台
export const landingView = st => (setupStatus(st).pending ? 'conn' : 'stage');

// 升级、安装 node 的那一行命令：按它是谁装的给；看不出来时返回空串（页面只给 nodejs.org）
export function nodeCmd(S0) {
  const state = nodeState(S0), m = S0?.node?.manager || '';
  if (state === 'missing' || state === 'broken') return 'brew install node';
  if (state !== 'old') return '';
  return { brew: 'brew upgrade node', nvm: 'nvm install --lts', fnm: 'fnm install --lts', volta: 'volta install node@lts' }[m] || '';
}
// 登录 Codex 的那一行命令：codex 在 PATH 里的直接写 codex，ChatGPT 应用里自带的要写全路径
export function codexLoginCmd(S0) {
  const bin = S0?.codex?.bin || '';
  return bin.includes('.app/') ? `"${bin}" login` : 'codex login';
}
