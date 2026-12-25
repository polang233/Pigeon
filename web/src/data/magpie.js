// 三个 Magpie 接口都只读应用转发、打码后的数据。演示只在内存中生成示例。
// 反重力的额度打开接入页时读一次，也能手动刷新，不参与 Magpie 轮询或 SUB 的派活判断。
import { fromCards, magpieEnabled, quotaSig } from '../core/quota.js';
import { hm } from '../core/time.js';
import { typing } from '../dom.js';
import { t } from '../i18n.js';
import { createMock } from './mock.js';

const snapshot = (state, quotaCards = [], ver = '') => {
  const at = quotaCards.reduce((latest, c) => Math.max(latest, Date.parse(c.readAt || c.asOf) || 0), 0);
  return { state, ver, at: at ? hm(at) : '', cards: quotaCards.length, quotaCards };
};

// 与应用的 Magpie.slimCard 对齐，只让本机卡的标量字段进入共享状态。
const cardKeys = ['provider', 'kind', 'plan', 'balance', 'error', 'readAt', 'asOf', 'last', 'lastServedAt', 'from'];
const windowKeys = ['name', 'used', 'remaining', 'resetsAt', 'text', 'lane', 'unlimited', 'pool'];
const pick = (obj, keys) => Object.fromEntries(keys.filter(k => ['string', 'number', 'boolean'].includes(typeof obj[k])).map(k => [k, obj[k]]));
function localCards(cards) {
  return cards.filter(c => typeof c?.provider === 'string' && !c.from).map(c => ({
    ...pick(c, cardKeys),
    windows: Array.isArray(c.windows) ? c.windows.filter(Boolean).map(w => pick(w, windowKeys)) : [],
  }));
}

function demoCards(now) {
  const iso = hours => new Date(now + hours * 3600000).toISOString();
  return [
    ['claude', 'max', 38, 52, 100 / 60], ['codex', 'pro', 66, 29, 185 / 60], ['cursor', 'pro', 19, null, 12 * 24],
    ['minimax', '', 26, 32], ['opencode-go', '', 13, 44], ['gemini', '', 21],
  ].map(([provider, plan, used, week, hours = 3]) => ({
    provider, plan, kind: 'subscription', readAt: iso(0),
    windows: [
      { name: provider === 'cursor' ? 'monthly' : provider === 'gemini' ? 'daily' : '5 hours', used, resetsAt: iso(hours) },
      ...(week == null ? [] : [{ name: 'weekly', used: week, resetsAt: iso(75) }]),
    ],
  }));
}

async function getMagpie(route, signal) {
  try {
    const r = await fetch(`/api/magpie/${route}`, { cache: 'no-store', signal, mode: 'same-origin', redirect: 'error' });
    if (r.ok) return await r.json();
  } catch { /* 离线或已取消 */ }
  return null;
}

export function startMagpie(store) {
  const st = store.state, live = st.mode === 'live', fresh = !!st.DEMO?.fresh;
  st.AGY_QUOTA ??= { state: 'idle', code: '', readAt: '', groups: [] };
  const allowed = () => magpieEnabled(st.SRV) && st.magpieReady !== false;
  let gate, active, pending, demoSub, sig = '';
  let last = snapshot('wait');
  // 顾问之外的只读配置示例复用这次查询。只保存在本机页面内存，断开或关闭时立即失效。
  function modelSource(list, port) {
    const next = Array.isArray(list) && Number.isInteger(port) && port > 0 && port <= 65535
      ? { ids: list.map(m => m.id), port } : null;
    if (JSON.stringify(next) === JSON.stringify(st.MP_GATEWAY)) return;
    st.MP_GATEWAY = next;
    store.emit('MP_GATEWAY');
  }

  function subscriptions() {
    if (last.state === 'disabled') return {};
    if (!live) {
      if (fresh) return {};
      // 演示里既有的本机和远程示例保留原来的文案与派活阈值。
      const sub = { ...demoSub };
      for (const [k, q] of Object.entries(fromCards(last.quotaCards, st.home))) {
        if (!q.none && !sub[k]) { const { src, ...sample } = q; sub[k] = sample; }
      }
      return sub;
    }
    const sub = {};
    for (const d of Object.keys(st.DEV)) for (const c of st.CONN[d] || []) {
      const why = d !== st.home ? 'magpie.remoteQuotaUnread' : c.a === 'antigravity' ? 'integrations.agy.manual'
        : last.state === 'off' ? 'magpie.quotaOffline' : 'magpie.quotaUnread';
      sub[`${c.a}@${d}`] = { none: true, why: t(why) };
    }
    return last.state === 'live' ? { ...sub, ...fromCards(last.quotaCards, st.home) } : sub;
  }

  function show(force = false) {
    const sub = subscriptions();
    const next = quotaSig(last.state, sub) + JSON.stringify([last.ver, last.at, last.quotaCards]);
    if (!force && next !== sig && typing()) { pending = true; return; }
    pending = false;
    store.setQuota(sub, last, !force && next === sig);
    sig = next;
  }

  function demo(enabled) {
    const sample = enabled ? createMock(Date.now(), { fresh }) : null;
    demoSub = sample?.SUB;
    modelSource(sample && !fresh ? [{id:'example/assistant'}, {id:'example/coding'}] : null, 3425);
    const mp = sample?.MAGPIE || { on: false, groups: [] };
    st.MAGPIE = { ...mp, modelCount: mp.on ? 8 : 0 };
    store.emit('DEV');
    last = enabled ? snapshot('demo', fresh ? [] : demoCards(Date.now())) : snapshot('disabled');
    show(true);
  }

  async function read(manual = false) {
    if (!allowed()) return;
    if (!live) { demo(true); return; }
    if (active && !manual) return;
    active?.abort();
    const request = active = new AbortController();
    const deadline = setTimeout(() => request.abort(), 10000);
    if (manual) { st.magpieChecking = true; store.emit('MP_CHECK'); }
    const [quotas, hello, models] = await Promise.all(['quotas', 'hello', 'models'].map(route => getMagpie(route, request.signal)));
    clearTimeout(deadline);
    // 即使 fetch 忽略 abort，关掉再打开也不会接纳上一次的结果。
    if (active !== request || !allowed()) return;
    active = null;
    if (manual) { st.magpieChecking = false; store.emit('MP_CHECK'); }
    const local = Array.isArray(quotas?.data) ? localCards(quotas.data) : null;
    const list = Array.isArray(models?.data) ? models.data.filter(m => typeof m?.id === 'string' && m.id) : null;
    modelSource(list, models?.localPort);
    store.setMagpieModels(list);
    last = snapshot(local ? 'live' : 'off', local || [], typeof hello?.version === 'string' ? hello.version : '');
    show(manual);
  }

  function sync() {
    const next = !magpieEnabled(st.SRV) ? 'disabled' : allowed() ? 'enabled' : 'wait';
    if (gate === next) return;
    gate = next;
    active?.abort(); active = null; st.magpieChecking = false;
    if (!live) { demo(next === 'enabled'); return; }
    modelSource(null);
    last = snapshot(next === 'enabled' ? 'wait' : next);
    show(true);
    if (next === 'enabled') read();
  }

  store.on(['SRV'], sync);
  store.on(['refresh-magpie'], () => {
    if (st.magpieReady === false) store.retryMagpieSettings?.();
    else if (magpieEnabled(st.SRV)) read(true);
  });
  store.on(['lang'], () => {
    if (!live) demo(allowed());
    else { last = snapshot(last.state, last.quotaCards, last.ver); show(true); }
  });
  if (live) {
    store.on(['DEV'], () => { if (allowed()) show(); });
    document.addEventListener('focusout', () => setTimeout(() => { if (pending && !typing() && allowed()) show(); }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) read(); });
    setInterval(() => read(), 60000);
  }
  sync();
}

function demoUsage(now) {
  const iso = hours => new Date(now + hours * 3600000).toISOString();
  return { ok: true, readAt: iso(0), groups: [['gemini', 65, 82], ['3p', 43, 71]].map(([id, weekly, short]) => ({
    id, windows: [{ window: 'weekly', remaining: weekly, resetsAt: iso(86) }, { window: '5h', remaining: short, resetsAt: iso(2) }],
  })) };
}

const isTime = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s));
function usageGroups(data) {
  if (data?.ok !== true || !isTime(data.readAt) || !Array.isArray(data.groups) || !data.groups.length) return null;
  const groups = [];
  for (const g of data.groups) {
    if (!['gemini', '3p'].includes(g?.id) || groups.some(x => x.id === g.id) || !Array.isArray(g.windows) || !g.windows.length) return null;
    const windows = [];
    for (const w of g.windows) {
      if (!['weekly', '5h'].includes(w?.window) || windows.some(x => x.window === w.window) ||
          !Number.isFinite(w.remaining) || w.remaining < 0 || w.remaining > 100 ||
          (w.resetsAt != null && w.resetsAt !== '' && !isTime(w.resetsAt))) return null;
      windows.push({ window: w.window, remaining: w.remaining, resetsAt: w.resetsAt || '' });
    }
    groups.push({ id: g.id, windows });
  }
  return groups;
}

// 打开接入页时自动读一次。要启动命令行，所以十分钟内不重复，本机没有 agy 时也不去试。
const AGY_EVERY = 10 * 60000;
export function autoAgyQuota(store, now = Date.now()) {
  const st = store.state;
  if (st.SETUP?.capabilities?.agyQuota === false || (st.mode === 'live' && !st.AGY_CLI)) return;
  if (st.AGY_QUOTA?.state === 'loading' || now - (st.agyTried ?? -Infinity) < AGY_EVERY) return;
  return refreshAgyQuota(store);
}

// 拒绝透传接口的错误原文、账号等额外字段。
export async function refreshAgyQuota(store) {
  const st = store.state;
  if (st.AGY_QUOTA?.state === 'loading') return;
  function update(state, code = '', readAt = '', groups = []) {
    st.AGY_QUOTA = { state, code, readAt, groups };
    store.emit('AGY_QUOTA');
  }
  st.agyTried = Date.now();
  update('loading', '', st.AGY_QUOTA?.readAt, st.AGY_QUOTA?.groups);
  try {
    let data, ok = true;
    if (st.mode === 'live') {
      const r = await fetch('/api/antigravity/usage', {
        method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000),
      });
      ok = r.ok;
      data = await r.json();
    } else data = demoUsage(Date.now());
    if (data?.ok === false && ['missing', 'unavailable', 'timeout', 'invalid'].includes(data.code)) return update('error', data.code);
    const groups = ok && usageGroups(data);
    if (!groups) return update('error', ok ? 'invalid' : 'unavailable');
    update('ready', '', data.readAt, groups);
  } catch (e) {
    update('error', ['TimeoutError', 'AbortError'].includes(e?.name) ? 'timeout' : e?.name === 'SyntaxError' ? 'invalid' : 'unavailable');
  }
}
