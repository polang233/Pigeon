// 接入检查只看这次选择的两个本机入口，普通任务和历史握手都不能代替这两端的往返验证。
import { leadsOf, canLead, canTake } from './names.js';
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

// 不在界面生成口令。只有指挥从 Pigeon 发起的专用任务才会带 verification。
const localAgent = (st, a) => (st.AGS?.list || []).find(f => f.a === a) || st.AGS?.custom?.find(f => f.a === a);
export function verificationOf(st, lead, receiver, place, via, purpose = 'lead') {
  const since = Math.max(...[lead, receiver].map(id => {
    const added = localAgent(st, id)?.added;
    return Number(added?.changedAt || added?.at) || 0;
  }));
  const same = v => v && (v.purpose || 'lead') === purpose && lead && receiver && v.lead === lead && v.agent === receiver
    && (!place || place === v.place) && v.via === via;
  const saved = st.SETUP.checked?.find(v => same(v) && v.started >= since && v.at >= v.started);
  let task = null;
  for (const item of st.T || []) {
    if (item.verification?.v !== 1 || !same(item.verification) || item.retry_of || item.created < since ||
        (task && item.created <= task.created)) continue;
    task = item;
  }
  if (saved && (!task || saved.started > task.created)) return { state: 'verified', at: saved.at, via: saved.via };
  if (!task) return { state: 'ready' };
  const v = task.verification;
  const state = task.state === 'home' ? !v.retrieved ? 'returned' : v.matched ? 'verified' : 'mismatch'
    : ['refused', 'stopped', 'lost', 'failed'].includes(task.state) ? 'failed' : task.state;
  return { id: task.id, state, via: v.via, at: v.retrieved, error: task.error, paused: !!task.paused };
}

// 接活靠哪个命令、没有时怎么装。添加面板和连接检查共用这一份。
export function cliOf(st, a) {
  const win = st.SETUP?.platform === 'windows';
  return { dsh: { bin: 'dsh', cmd: 'npm install -g @deepseek-ai/dsh@latest' },
    codex: { bin: 'codex', cmd: 'npm install -g @openai/codex' },
    minimax: { bin: 'mmx', cmd: 'npm install -g mmx-cli' },
    antigravity: { bin: 'agy', cmd: win ? 'winget install Google.AntigravityCLI' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash' } }[a] || null;
}
// 没装时给的安装命令：上面几家，加上从 npm 装的 ACP 几家。包名和 plugin/scripts/lib/windows.mjs 里找命令用的一致。
const ACP_NPM = { copilot: '@github/copilot', gemini: '@google/gemini-cli', opencode: 'opencode-ai', cline: 'cline', qwen: '@qwen-code/qwen-code', kilo: '@kilocode/cli',
  kimi: '@moonshot-ai/kimi-code', qoder: '@qoder-ai/qodercli', codebuddy: '@tencent-ai/codebuddy-code' };
const OTHER_CLI = { goose: { bin: 'goose', cmd: 'brew install block-goose-cli' }, vibe: { bin: 'vibe-acp', cmd: 'uv tool install mistral-vibe' } };
const CLAUDE_NPM = { bin: 'claude', cmd: 'npm install -g @anthropic-ai/claude-code' };
export const installOf = (st, a) => cliOf(st, a) || (a === 'claude' ? CLAUDE_NPM : null) || (st.SETUP?.platform === 'windows' && a === 'goose' ? null : OTHER_CLI[a]) || (ACP_NPM[a] ? { bin: a === 'qoder' ? 'qodercli' : a, cmd: 'npm install -g ' + ACP_NPM[a] } : null);
// 加进来了、开着，却还不能当接收方的几家，各说一个原因。ACP 和 Claude Code 另有“启用”按钮，不在这里重复。
export function blockedReceivers(st, lead, receivers) {
  return (st.CONN?.[st.home] || []).flatMap(c => {
    const cli = cliOf(st, c.a), f = localAgent(st, c.a);
    if (!cli || !c.on || c.a === lead || receivers.includes(c.a)) return [];
    if (f?.receiverError) return [{ a: c.a, error: f.receiverError }];
    if (c.a === 'antigravity' && st.AGY_CLI) return [{ a: c.a, app: true }];
    return [{ a: c.a, ...cli }];
  });
}

// 多个指挥时本次选中的入口只影响验证，不改派活规则，也不替用户增删指挥。
export function checkRoute(st) {
  const local = st.CONN?.[st.home] || [], ui = st.ui?.conn || {};
  const candidates = (st.ALL_LEADS || leadsOf(st)).filter(l => l.dev === st.home && canLead(st, l.agent, l.dev));
  const leads = new Map();
  for (const l of candidates) {
    const f = localAgent(st, l.agent), desktop = l.agent === 'claude' && l.place === 'desktop';
    if (l.agent === 'claude' && (l.place === 'cli' || (!desktop && !local.find(c => c.a === 'claude')?.how?.includes('plugin')))) continue;
    if (desktop && !f?.places?.some(p => p.id === 'desktop' && p.st?.configured)) continue;
    const via = l.agent === 'claude' && !desktop ? 'cli' : 'mcp';
    if (l.agent === 'copilot') {
      const places = (f?.places || []).filter(p => ['config','cli-mcp'].includes(p.id) && p.st?.configured && !p.st.disabled &&
        (!l.place || p.id === l.place));
      for (const p of places) {
        const key = p.id === 'cli-mcp' ? 'copilot:cli-mcp' : 'copilot';
        leads.set(key, { key,agent:l.agent,place:p.id,via:'mcp' });
      }
      continue;
    }
    const place = l.place || (via === 'cli' ? 'plugin' : f?.places?.find(p => p.st?.configured)?.id || '');
    const key = desktop ? 'claude:desktop' : l.agent;
    leads.set(key, { key, agent: l.agent, place, via });
  }
  const saved = [...(st.SETUP.checked || [])].sort((a, b) => b.at - a.at);
  const previous = saved.map(v => [...leads.values()].find(l => l.agent === v.lead && v.via === l.via &&
    (!l.place || l.place === v.place))).find(Boolean);
  const { agent: lead = '', key = '', place = '', via = '' } = leads.get(ui.checkLead) || previous || leads.values().next().value || {};
  const receivers = local.filter(c => canTake(c) && c.a !== lead
    && (c.a !== 'antigravity' || st.mode !== 'live' || (st.AGY_CLI && st.SETUP.agyVia !== 'app'))
    && (c.a !== 'dsh' || c.det?.installed !== false)).map(c => c.a);
  const last = saved.find(v => v.lead === lead && via === v.via && (!place || place === v.place) && receivers.includes(v.agent));
  const agent = receivers.includes(ui.checkAgent) ? ui.checkAgent : last?.agent || receivers[0] || '';
  const check = verificationOf(st, lead, agent, place, via);
  const seen = localAgent(st, lead)?.seen;
  const handshake = seen?.from === 'config' && (!place || place === seen.place) && !!seen.at;
  return { leads: [...leads.keys()], key, lead, place, via, receivers, blocked: receivers.length ? [] : blockedReceivers(st, lead, receivers), agent, check, handshake };
}

export function setupStatus(st) {
  const S0 = st?.SETUP;
  if (!S0) return { known: false, steps: [], pending: 0, ok: true, opt: [], sessN: 0, tried: false };
  const route = checkRoute(st);
  const { lead, agent, place, check } = route;
  const steps = [{ id: 'node', state: nodeState(S0) }, { id: 'lead', state: lead ? 'ok' : 'none' }];
  if (lead === 'claude' && place !== 'desktop') steps.push({ id: 'claude', state: claudeState(S0) });
  const login = localAgent(st, agent)?.login;
  const status = !agent ? 'none' : agent === 'minimax' && ['loggedOut', 'expired'].includes(login) ? 'login' : 'ok';
  steps.push({ id: 'receiver', state: status });
  if (agent === 'codex') steps.push({ id: 'codex', state: codexState(S0) });
  const tried = check.state === 'verified';
  steps.push({ id: 'verify', state: tried ? 'ok' : check.state });
  steps.forEach(s => { s.ok = DONE.has(s.state); });
  const pending = steps.filter(s => !s.ok).length, sessN = localSessions(st);
  const opt = [];
  if (st.SETUP?.capabilities?.codexHooks !== false && (st.CONN?.[st.home] || []).some(c => c.a === 'codex')) opt.push({ id: 'hooks', ok: !!st.HOOKS?.installed });
  if (st.AGS) opt.push({ id: 'mcp', ok: (st.AGS.list || []).some(f => f.added && mcpPresent(f)) });
  opt.push({ id: 'sessions', ok: sessN > 0 });
  return { known: true, steps, pending, ok: pending === 0, opt, sessN, tried, route };
}

// 打开时先到哪一页：必须的几步没做完去接入页，否则指挥台
export const landingView = st => (setupStatus(st).pending ? 'conn' : 'stage');

// 升级、安装 node 的那一行命令：按平台和是谁装的给；看不出来时返回空串（页面只给 nodejs.org）
export function nodeCmd(S0) {
  const state = nodeState(S0), m = S0?.node?.manager || '', win = S0?.platform === 'windows';
  if (state === 'missing' || state === 'broken') return win ? 'winget install OpenJS.NodeJS.LTS' : 'brew install node';
  if (state !== 'old') return '';
  if (win) return { winget: 'winget upgrade OpenJS.NodeJS.LTS', nvm: 'nvm install lts', fnm: 'fnm install --lts', volta: 'volta install node@lts' }[m] || 'winget upgrade OpenJS.NodeJS.LTS';
  return { brew: 'brew upgrade node', nvm: 'nvm install --lts', fnm: 'fnm install --lts', volta: 'volta install node@lts' }[m] || '';
}
// 登录 Codex 的那一行命令：codex 在 PATH 里的直接写 codex，ChatGPT 应用里自带的要写全路径
export function codexLoginCmd(S0) {
  const bin = S0?.codex?.bin || '';
  return bin.includes('.app/') ? `"${bin}" login` : 'codex login';
}
