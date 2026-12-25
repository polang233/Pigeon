// 接入页用量。只有本机用量摘要能提供 token，任务和订阅各自统计。
import { SOURCE, fmtNum, lang, lazy, t, tk } from '../i18n.js';
import { AG } from './labels.js';
import { taskRows } from './timeline.js';
import { PROV, magpieProvider, quotaPlan, quotaWindow, quotaTime, quotaBalance, quotaPercent, windowName } from './quota.js';

export const UNAME = lazy({
  claude: 'Claude Code', subagent: tk('usage.agent.subagent'), codex: 'Codex', cursor: 'Cursor',
  deepseek: 'DeepSeek Harness', dsh: 'DeepSeek Harness', antigravity: 'Antigravity',
  gemini: 'Gemini CLI', minimax: 'MiniMax', opencode: 'OpenCode', copilot: 'GitHub Copilot',
  windsurf: 'Windsurf', cline: 'Cline',
});
export const UAGENT = { ...Object.fromEntries(Object.keys(UNAME).map(k => [k, k])), subagent: 'claude', deepseek: 'dsh' };
const agentId = k => Object.hasOwn(UAGENT, k) ? UAGENT[k] : k;
const agentLabel = k => Object.hasOwn(UNAME, k) ? UNAME[k] : Object.hasOwn(AG, k) ? AG[k].name : t('usage.family.other');
const list = v => Array.isArray(v) ? v : [];

// 哪家：名字和颜色变量
export const FAM = lazy({
  claude: { name: 'Claude', c: 'var(--claude)' },
  chatgpt: { name: 'ChatGPT', c: 'var(--codex)' },
  gemini: { name: 'Gemini', c: 'var(--antigravity)' },
  deepseek: { name: 'DeepSeek', c: 'var(--dsh)' },
  minimax: { name: 'MiniMax', c: 'var(--mut)' },
  cursor: { name: 'Cursor', c: 'var(--cursor)' },
  other: { name: tk('usage.family.other'), c: 'var(--faint)' },
});
const AGENT_FAM = { claude: 'claude', subagent: 'claude', codex: 'chatgpt', cursor: 'cursor', deepseek: 'deepseek', dsh: 'deepseek', antigravity: 'other', gemini: 'gemini', minimax: 'minimax' };
export function famOf(agent, model = '') {
  const m = String(model || '').toLowerCase().replace(/^[\w-]+\//, '');
  if (/^(claude|opus|sonnet|haiku)/.test(m)) return 'claude';
  if (/^(gpt|o\d|codex|chatgpt)/.test(m)) return 'chatgpt';
  if (/^gemini/.test(m)) return 'gemini';
  if (/^deepseek/.test(m)) return 'deepseek';
  if (/^minimax/.test(m)) return 'minimax';
  return Object.hasOwn(AGENT_FAM, agent) ? AGENT_FAM[agent] : 'other';
}

// 口径：全部优先用原始回执总量，没有总量才加分项。仅输出需要明确的输出记录。
export const METRIC = lazy({ all: tk('usage.metric.all'), output: tk('usage.metric.output') });
export const PERIOD = lazy({ today: tk('common.today'), week: tk('usage.period.week') });

const fields = ['input', 'output', 'cacheRead', 'cacheWrite'];
function measured(tally, metric) {
  if (metric !== 'output' && Number.isSafeInteger(tally?.totalTokens) && tally.totalTokens >= 0) return tally.totalTokens;
  let total = null;
  for (const k of metric === 'output' ? ['output'] : fields) {
    const v = tally?.[k];
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    if (Number.isSafeInteger(n) && n >= 0) total = (total ?? 0) + n;
  }
  return total;
}
export const tokensOf = (tally, metric) => measured(tally, metric) ?? 0;

// 明确记录的零也保留。没有对应周期或口径的数据，不能用任务数或上下文估计值补齐。
function readings(U, period, metric) {
  if (!U?.agents || typeof U.agents !== 'object' || Array.isArray(U.agents)) return null;
  const rows = [];
  for (const [k, v] of Object.entries(U.agents)) {
    const tally = v?.[period], n = measured(tally, metric);
    if (n == null) continue;
    const model = typeof v.model === 'string' ? v.model : '';
    rows.push({ k, name: agentLabel(k), a: agentId(k), model, fam: famOf(k, model), n, t: tally });
  }
  return rows.sort((x, y) => y.n - x.n || x.k.localeCompare(y.k));
}

export function tokenUsage(st, period = 'week', metric = 'all') {
  const rows = readings(st.USAGE, period, metric) || [];
  const known = new Set(rows.filter(r => r.k !== 'subagent').map(r => r.a));
  const local = new Set(list(st.CONN?.[st.home]).map(c => c?.a).filter(Boolean).map(agentId));
  const missing = [...local].filter(a => !known.has(a)).map(agentLabel);
  return { total: rows.length ? rows.reduce((sum, r) => sum + r.n, 0) : null, rows, missing };
}

// 旧占比接口仅列非零项，按最近一个模型推测供应商。
export function usageShare(U, period = 'week', metric = 'all') {
  const data = readings(U, period, metric);
  if (!data) return null;
  const rows = data.filter(r => r.n > 0);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const pct = n => (total ? Math.round((n / total) * 100) : 0);
  rows.forEach(r => { r.pct = pct(r.n); });
  const byFam = new Map();
  for (const r of rows) byFam.set(r.fam, (byFam.get(r.fam) || 0) + r.n);
  const fams = [...byFam].map(([fam, n]) => ({ fam, name: (FAM[fam] || FAM.other).name, n, pct: pct(n) })).sort((x, y) => y.n - x.n);
  return { total, rows, fams };
}

// 1234 → 1234，56789 → 5.7 万，56688000 → 5669 万（上千万不带小数），123456789 → 1.2 亿
export const fmtTokens = n => {
  // 英文按千、百万、十亿数（57K、1.2B），中文按万、亿
  if (lang() === 'en') return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.max(0, Number(n) || 0));
  const v = Math.max(0, Number(n) || 0), u = v >= 1e8 ? 1e8 : v >= 1e4 ? 1e4 : 1;
  const amount = u === 1 ? Math.round(v) : Number((v / u).toFixed(u === 1e4 && v >= 1e7 ? 0 : 1));
  const display = lang() === SOURCE ? String(amount) : fmtNum(amount);
  return u === 1 ? display : t(u === 1e8 ? 'usage.tokens.hundredMillion' : 'usage.tokens.tenThousand', { n: display });
};

// 任务按当前列表计数，跨设备按 agent 合并。本机开关只反映本机配置。
export function taskUsage(st) {
  const byAgent = new Map();
  function row(k) {
    const a = agentId(k);
    if (!byAgent.has(a)) byAgent.set(a, { a, name: agentLabel(a), status: '', sent: 0, received: 0 });
    return byAgent.get(a);
  }
  for (const c of list(st.CONN?.[st.home])) {
    if (!c?.a) continue;
    row(c.a).status = c.na || c.inn === 'nope' && c.out === 'nope' ? 'na' : c.on ? 'on' : 'off';
  }
  const sessions = new Map(list(st.S).filter(s => s?.id).map(s => [s.id, s.agent]));
  const records = list(st.T).filter(Boolean);
  const rowsById = taskRows({ S: list(st.S).filter(Boolean), T: records, home: st.home });
  let total = 0;
  for (const task of records) {
    if (rowsById.get(task.id)?.kind === 'reply') continue;
    total++;
    const from = sessions.get(task.from), to = sessions.get(task.to);
    if (from && from !== 'you') row(from).sent++;
    if (to && to !== 'you') row(to).received++;
  }
  const rows = [...byAgent.values()].sort((a, b) => b.received - a.received || b.sent - a.sent);
  return { total: Array.isArray(st.T) ? total : null, rows };
}

// 额度只输出已知枚举、数值和时间戳。账号按本次卡片顺序编号，忽略卡名和原始错误。
const providers = new Map(Object.values(PROV));
export function magpieCards(mpq) {
  if (!['live', 'demo'].includes(mpq?.state)) return [];
  const groups = new Map();
  for (const c of list(mpq.quotaCards)) {
    if (typeof c?.provider !== 'string') continue;
    const provider = providers.get(magpieProvider(c.provider));
    if (!provider || c.from) continue;
    const plan = quotaPlan(c.plan);
    const bal = c.kind === 'balance' ? quotaBalance(c.balance) : null;
    const wins = list(c.windows).map(quotaWindow).filter(Boolean);
    if (bal == null && !wins.length) continue;
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push({ provider, plan, balance: bal, windows: wins, readAt: quotaTime(c.readAt) ?? quotaTime(c.asOf) });
  }
  return [...groups.values()].flatMap(cards => cards.map((c, i) => ({ ...c, account: cards.length > 1 ? i + 1 : null })));
}

// Magpie 开了反重力那家时，卡里按共用池给窗口（Gemini、Claude & GPT），另有每个模型一行。只取两个池自己的 5 小时和每周。
const poolOf = w => /^gemini$/i.test(w?.pool || '') ? 'gemini' : /^claude\b/i.test(w?.pool || '') ? '3p' : '';
export function magpieAgyGroups(mpq) {
  if (!['live', 'demo'].includes(mpq?.state)) return null;
  // 有几张卡时，用第一张读到了数字的
  for (const card of list(mpq.quotaCards)) {
    if (!card || card.from || magpieProvider(card.provider) !== 'antigravity') continue;
    const groups = ['gemini', '3p'].map(id => ({ id, windows: list(card.windows).filter(w => poolOf(w) === id).map(quotaWindow).filter(Boolean) }))
      .filter(g => g.windows.length);
    if (groups.length) return { readAt: quotaTime(card.readAt) ?? quotaTime(card.asOf), groups };
  }
  return null;
}

export function agyQuota(q) {
  const state = ['idle', 'loading', 'ready', 'error'].includes(q?.state) ? q.state : 'idle';
  const code = state === 'error' && ['missing', 'timeout', 'invalid'].includes(q.code) ? q.code : 'unavailable';
  const groups = [];
  // 重读时先留着上一次的数字，免得闪一下空白
  if (state === 'ready' || state === 'loading') for (const g of list(q.groups)) {
    if (!['gemini', '3p'].includes(g?.id)) continue;
    const wins = list(g.windows).filter(w => ['weekly', '5h'].includes(w?.window) && quotaPercent(w.remaining))
      .map(w => ({ name: windowName(w.window), remaining: w.remaining, resetAt: quotaTime(w.resetsAt) }));
    if (wins.length) groups.push({ id: g.id, windows: wins });
  }
  return { state, code, readAt: state === 'ready' ? quotaTime(q.readAt) : null, groups };
}
