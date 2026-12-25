// 订阅额度：magpie 的额度卡怎么对上 agent，界面上怎么说。纯函数，不碰 DOM（测试见 test/quota.test.mjs）。
// 一条额度（SUB 里的一项）：left 剩百分之几，win 哪个时间窗，reset 或 resetAt 多久后重置，more 补一句；
// bal 是按量付费的余额，none 是读不到、why 说为什么；src 有值就是读来的。
import { rst } from './time.js';
import { t } from '../i18n.js';

// 颜色：低于 20% 红，低于一半黄，其余绿
export const qc = left => left < 20 ? 'var(--wait)' : left < 50 ? 'var(--run)' : 'var(--ok)';
// 悬停时的一句话
export const qTip = (q, now) => {
  if (q.none) return q.why;
  const detail = q.bal != null ? t('quota.tip.balance', { plan: q.plan, balance: q.bal })
    : t('quota.tip.subscription', { plan: q.plan, window: q.win, percent: q.left, reset: rst(q, now) });
  return q.more ? t('quota.tip.more', { detail, more: q.more }) : detail;
};

// 按 agent 用的那家订阅对上 magpie 的额度卡：[magpie 里的 provider, 显示的名字]
export const PROV = {
  claude: ['claude', 'Claude'], codex: ['codex', 'ChatGPT'], cursor: ['cursor', 'Cursor'], dsh: ['deepseek', 'DeepSeek'],
  minimax: ['minimax', 'MiniMax Code'], opencode: ['opencode', 'OpenCode Go'], gemini: ['gemini', 'Gemini CLI'],
};
const aliases = new Map([['minimaxcode', 'minimax'], ['opencodego', 'opencode'], ['geminicli', 'gemini'], ['agycli', 'antigravity'], ['agy', 'antigravity']]);
export function magpieProvider(id) {
  const key = String(id).toLowerCase().replace(/[-_ ]/g, '');
  return aliases.get(key) || key;
}
export const magpieEnabled = settings => settings?.integrations?.magpie?.enabled !== false;
// 用量页和头像共用白名单，不能把卡名、来源或原始错误当作套餐或余额展示。
const plans = {
  free: 'Free', plus: 'Plus', prolite: 'Pro Lite', 'pro lite': 'Pro Lite', pro: 'Pro', max: 'Max',
  team: 'Team', premium: 'Premium', business: 'Business', enterprise: 'Enterprise', ultra: 'Ultra',
};
const windows = {
  '5 hours': 'fiveHours', '5h': 'fiveHours', '5 小时': 'fiveHours', '5 小時': 'fiveHours',
  '7 days': 'sevenDays', '7d': 'sevenDays', '7 天': 'sevenDays',
  weekly: 'week', week: 'week', day: 'day', daily: 'day', month: 'month', monthly: 'month',
};
function lookup(map, value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.hasOwn(map, key) ? map[key] : '';
}
export function quotaTime(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(v)) return null;
  const ms = Date.parse(v);
  const date = v.slice(0, 10);
  return Number.isFinite(ms) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? ms : null;
}
export const quotaPercent = v => Number.isFinite(v) && v >= 0 && v <= 100;
export function quotaBalance(v) {
  if (Number.isFinite(v)) return String(v);
  if (typeof v !== 'string' || !/^(?:[¥￥$€£]|USD |CNY )?-?\d{1,12}(?:\.\d{1,8})?$/.test(v)) return null;
  return v.replace(/-0\.00$/, '0.00');
}
export function quotaWindow(w) {
  const name = lookup(windows, w?.name);
  if (!name || w.text || w.unlimited || w.lane) return null;
  // 有的版本只提供已用百分比。显式给了非法剩余值时不推算。
  const remaining = w.remaining == null && quotaPercent(w.used) ? Number((100 - w.used).toFixed(6)) : w.remaining;
  return quotaPercent(remaining) ? { name, remaining, resetAt: quotaTime(w.resetsAt) } : null;
}

export const quotaPlan = value => lookup(plans, value);
export const windowName = value => lookup(windows, value);
// magpie 的 /v1/magpie/quotas 给的卡 → 本机（home）几家 agent 的额度，键是“agent@home”。
// 同一家有几个账号时用最近答话的那个（last，没有就看 lastServedAt）；时间窗取用得最多的那个，别的时间窗补在后面。
// 带 from 的卡是别的电脑上的 magpie，这里不管。
export function fromCards(cards, home) {
  // 原有固定客户端即使没有卡也显示原因。可选客户端只在有本机卡时补上。
  const out = { [`antigravity@${home}`]: { none: true, why: t('integrations.agy.manual') } };
  for (const a in PROV) {
    const [pv, label] = PROV[a], k = `${a}@${home}`, cs = cards.filter(c => c && !c.from && magpieProvider(c.provider) === pv);
    if (!cs.length && ['minimax', 'opencode', 'gemini'].includes(a)) continue;
    if (!cs.length) { out[k] = { none: true, why: t('quota.noProvider', { name: label }), src: 'magpie' }; continue; }
    const c = cs.find(x => x.last) || [...cs].sort((x, y) => Date.parse(y.lastServedAt || 0) - Date.parse(x.lastServedAt || 0))[0];
    const many = cs.length > 1 ? t(c.kind === 'balance' ? 'quota.latestKey' : 'quota.latestAccount', { n: cs.length }) : '';
    const plan = [label, quotaPlan(c.plan)].filter(Boolean).join(' ');
    if (c.kind === 'balance') {
      const bal = quotaBalance(c.balance);
      if (bal == null) { out[k] = { none:true, why:t('quota.providerUnread', { name: label }), src:'magpie' }; continue; }
      out[k] = { plan: t('quota.providerKey', { name: label }), bal, warn: !/[1-9]/.test(bal), more: many, src: 'magpie' };
      continue;
    }
    // 缺少重置时间的用量可在详情查看，不据此判断低额度或自动换接收方。
    const ws = (Array.isArray(c.windows) ? c.windows : []).map(quotaWindow).filter(w => w && w.resetAt != null);
    if (!ws.length) { out[k] = { none: true, why: c.error ? t('quota.providerUnread', { name: label }) : t('quota.noWindow', { plan }), src: 'magpie' }; continue; }
    const w = ws.reduce((x, y) => (y.remaining < x.remaining ? y : x)), o = ws.find(x => x !== w);
    out[k] = { plan, left: Math.round(w.remaining), win: t(`quota.window.${w.name}`), resetAt: w.resetAt,
      more: [o && t(`quota.window.${o.name}Remaining`, { percent: Math.round(o.remaining) }), many].filter(Boolean).join(' · '), src: 'magpie' };
  }
  return out;
}

// 额度有没有变：resetAt 每次读都可能差几秒，不算
export const quotaSig = (state, SUB) => state + JSON.stringify(SUB, (key, v) => (key === 'resetAt' ? undefined : v));
