// 只测内存里的快照。无需 DOM、服务、CLI 或账号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyQuota, magpieCards, taskUsage, tokenUsage } from '../src/core/usage.js';
import { usageHTML } from '../src/views/usage.js';
import { LANGS, lang, setLang, t } from '../src/i18n.js';

const iso = '2026-12-17T09:30:00Z';
const st = {
  mode: 'live', home: 'here',
  CONN: { here: [
    { a: 'gemini', on: true }, { a: 'opencode', on: false }, { a: 'minimax', on: true, out: 'nope', inn: 'nope' },
  ], there: [{ a: 'codex', on: true }] },
  USAGE: { agents: {
    gemini: { today: { input: 0 }, week: { input: 12, output: 45, cacheRead: 100, cacheWrite: 3 } },
    antigravity: { week: { output: 25 } }, minimax: { today: { output: 8 } },
    opencode: { today: { messages: 5 }, week: { input: 55 } },
  } },
  S: [{ id: 's1', agent: 'gemini', dev: 'here' }, { id: 's2', agent: 'codex', dev: 'there' }],
  T: [{ id: '1', from: 'you', to: 's1', ctx: { tokens: 777 } }, { id: '2', from: 's1', to: 's2' }],
};
const agy = {
  state: 'ready', readAt: iso, groups: [
    { id: 'gemini', windows: [{ window: 'weekly', remaining: 60, resetsAt: iso }, { window: '5h', remaining: 0 }] },
    { id: '3p', windows: [{ window: '5h', remaining: 100, resetsAt: '' }] },
  ],
};
const cards = [
  { provider: 'codex', plan: 'ProLite', name: 'private', readAt: iso,
    windows: [{ name: '5 hours', used: 22.5, resetsAt: iso }, { name: '7 days', remaining: 0 }, { name: 'daily', used: 0 }] },
  { provider: 'codex', plan: 'plus', windows: [{ name: 'weekly', remaining: 30 }] },
  { provider: 'deepseek', kind: 'balance', balance: '¥12.50' },
  ...['miniMax-code', 'opencode-go', 'Gemini_CLI'].map(provider => ({ provider, windows: [{ name: 'monthly', used: 10 }] })),
];

test('只计算本机摘要中相应周期的字段，区分明确的零、无摘要和缺少输出', () => {
  assert.equal(tokenUsage(st).total, 240);
  assert.deepEqual(tokenUsage(st).missing, ['MiniMax']);
  const today = tokenUsage(st, 'today');
  assert.deepEqual(today.rows.map(r => [r.name, r.n]), [['MiniMax', 8], ['Gemini CLI', 0]]);
  assert.deepEqual(today.missing, ['OpenCode']);
  assert.deepEqual(tokenUsage(st, 'week', 'output').rows.map(r => [r.name, r.n]), [['Gemini CLI', 45], ['Antigravity', 25]]);
  assert.deepEqual(tokenUsage(st, 'today', 'output').missing, ['Gemini CLI', 'OpenCode']);
  for (const USAGE of [null, { agents: {} }, { agents: { gemini: { week: { input: null, output: -2, cacheRead: Infinity } } } }]) {
    assert.equal(tokenUsage({ ...st, USAGE }).total, null);
  }
  assert.equal(tokenUsage({ USAGE: { agents: { subagent: { week: { input: 0 } } } } }).total, 0);
});

test('任务按对话找到收发端，跨设备的只算一条，本机开关独立于历史和 token', () => {
  const r = taskUsage(st);
  assert.equal(r.total, 2);
  assert.deepEqual(r.rows.map(a => [a.name, a.status, a.sent, a.received]), [
    ['Gemini CLI', 'on', 1, 1], ['Codex', '', 0, 1], ['OpenCode', 'off', 0, 0], ['MiniMax', 'na', 0, 0],
  ]);
  assert.equal(taskUsage({}).total, null);
  assert.equal(taskUsage({ T: [] }).total, 0);
});

test('Magpie 按账号保留所有有效窗口、零余量、余额和供应商别名', () => {
  const data = magpieCards({ state: 'live', quotaCards: cards });
  assert.deepEqual(data.map(c => c.provider), ['ChatGPT', 'ChatGPT', 'DeepSeek', 'MiniMax Code', 'OpenCode Go', 'Gemini CLI']);
  assert.deepEqual(data.slice(0, 2).map(c => [c.account, c.plan, c.windows.map(w => w.remaining)]),
    [[1, 'Pro Lite', [77.5, 0, 100]], [2, 'Plus', [30]]]);
  assert.equal(data[0].windows[0].resetAt, Date.parse(iso));
  assert.equal(data[2].balance, '¥12.50');
  for (const state of ['off', 'disabled', 'wait']) assert.deepEqual(magpieCards({ state, quotaCards: cards }), []);
});

test('外机、未知枚举、任意文本、错误、不可用窗口及越界值不进入界面', () => {
  const win = { name: '5h', remaining: 42 };
  const card = { provider: 'claude', plan: 'private', name: 'private', error: 'private', readAt: 'private' };
  const bad = [null, true, false, '', '88', -1, 101, NaN, Infinity];
  const MPQ = { state: 'live', ver: 'private', at: 'private', quotaCards: [
    { ...card, provider: 'private', windows: [win] }, { ...card, from: 'private', windows: [win] },
    { ...card, kind: 'balance', balance: '¥9 private' }, { ...card, provider: '__proto__', windows: [win] },
    { ...card, windows: [null, ...bad.map(remaining => ({ ...win, remaining })), ...bad.map(used => ({ name: '5h', used })),
      { ...win, name: 'private' }, { ...win, text: 'private' }, { ...win, unlimited: true }, { ...win, lane: 'private' },
      { ...win, resetsAt: '2026-02-31T01:00:00Z' }] },
  ] };
  assert.deepEqual(magpieCards(MPQ), [{ provider: 'Claude', plan: '', balance: null, readAt: null,
    windows: [{ name: 'fiveHours', remaining: 42, resetAt: null }], account: null }]);
  const AGY_QUOTA = { ...agy, readAt: 'private', groups: [
    { id: 'private', windows: agy.groups[0].windows }, { id: '3p', windows: bad.map(remaining => ({ window: '5h', remaining })) },
  ] };
  assert.deepEqual(agyQuota(AGY_QUOTA).groups, []);
  assert.doesNotMatch(String(usageHTML({ ...st, MPQ, AGY_QUOTA })), /private|NaN|Invalid Date|Infinity/);
});

test('反重力分组保留各自的窗口，加载中禁用刷新，失败不显示旧读数或原始错误', () => {
  assert.deepEqual(agyQuota(agy).groups.map(g => [g.id, g.windows.map(w => w.remaining)]), [['gemini', [60, 0]], ['3p', [100]]]);
  for (const code of ['missing', 'timeout', 'invalid', 'unavailable', 'private']) {
    const q = { ...agy, state: 'error', code, error: 'private' };
    const out = String(usageHTML({ ...st, AGY_QUOTA: q }));
    assert.ok(out.includes(t(`usage.agy.${code === 'private' ? 'unavailable' : code}`)));
    assert.doesNotMatch(out, /private|usage-meter/);
  }
  const busy = String(usageHTML({ ...st, AGY_QUOTA: { state: 'loading' } }));
  assert.match(busy, /data-action="refresh-agy-quota" disabled/);
});

test('视图保留统计切换和跳转，独立标记演示来源，不输出原始字段', () => {
  const mixed = { ...st, mode: 'demo', AGY_QUOTA: agy, MPQ: { state: 'live', cards: 6, quotaCards: cards } };
  const before = structuredClone(mixed);
  const out = String(usageHTML(mixed, { conn: { up: 'today', um: 'output' } }));
  assert.deepEqual(mixed, before);
  assert.match(out, /^<div data-part="usage"/);
  assert.match(out, /id="sec-use"/);
  assert.match(out, /data-action="use-set" data-k="up" data-v="today" aria-pressed="true"/);
  assert.match(out, /data-action="use-set" data-k="um" data-v="output" aria-pressed="true"/);
  assert.match(out, /data-action="open-integrations"/);
  assert.match(out, /data-action="refresh-agy-quota"/);
  assert.equal(out.match(/class="usage-demo"/g).length, 3);
  assert.equal(out.match(/class="usage-meter"/g).length, 10);
  assert.doesNotMatch(out, /private|777/);
  assert.match(String(usageHTML({ ...st, MPQ: { state: 'demo' } })), /class="usage-demo"/);
});

test('Antigravity 的回执总量不重复累加，不按 Gemini 归类或推算输出', () => {
  const src = { ...st, USAGE: { agents: { antigravity: { week: { totalTokens: 200, input: 70, cacheRead: 90 } } } } };
  assert.equal(tokenUsage(src).total, 200);
  assert.equal(tokenUsage(src).rows[0].fam, 'other');
  assert.equal(tokenUsage(src, 'today').total, null);
  assert.equal(tokenUsage(src, 'week', 'output').total, null);
  assert.ok(String(usageHTML(src)).includes(t('usage.local.antigravity')));
});

test('任务统计不把一封独立回信再算一次派单', () => {
  const reply = { id:'3', from:'s2', to:'s1', kind:'回信', reply_to:'2', state:'home' };
  const result = taskUsage({ ...st, T:[reply, ...st.T] });
  assert.deepEqual(result, taskUsage(st));
});

const taskSection = (src, ui) => String(usageHTML(src, ui)).split('id="usage-tasks"')[1].split('</section>')[0];

test('环图按 agent 分收到和发出两侧，点圆环或切换看另一侧，切换 token 周期和口径不影响任务', () => {
  const src = { ...st, T: [
    { id: '4', from: 's2', to: 's1', state: 'home', reply_to: '2' },
    { id: '3', from: 'you', to: 's1', state: 'queued' },
    { ...st.T[1], state: 'home' }, { ...st.T[0], state: 'home' },
  ] };
  const out = taskSection(src);
  assert.equal(out, taskSection(src, { conn: { up: 'today', um: 'output' } }));
  // 收到：Gemini 2 件、Codex 1 件
  assert.match(out, /data-k="ut" data-v="received" aria-pressed="true"/);
  assert.match(out, /class="usage-ring" data-action="use-set" data-k="ut" data-v="sent"/);
  assert.match(out, /conic-gradient\(.*0% 0\.6%,[^ ]+ 0 66\.6.+%,.*100%\)/);
  assert.match(out, /Gemini CLI<\/span>\s*<b>2<\/b>\s*<small>67%/);
  assert.match(out, /Codex<\/span>\s*<b>1<\/b>\s*<small>33%/);
  assert.doesNotMatch(out, /已回信|进行中/);
  assert.deepEqual([...out.matchAll(/class="usage-share"><i style="width:(\d+)%/g)].map(m => Number(m[1])),
    [50, 100, 0, 50, 0, 0, 0, 0]);
  assert.doesNotMatch(out, /usage-meter|777/);
  // 发出：只有 Gemini 一家，画整环
  const sent = taskSection(src, { conn: { ut: 'sent' } });
  assert.match(sent, /class="usage-ring" data-action="use-set" data-k="ut" data-v="received"/);
  assert.match(sent, /Gemini CLI<\/span>\s*<b>1<\/b>\s*<small>100%/);
  assert.doesNotMatch(sent, /conic-gradient/);
});

test('Magpie 的反重力卡只在本机 agy 读不到时顶上，只取两个共用池，不带出模型名和账号', () => {
  const MPQ = { state: 'live', quotaCards: [{ provider: 'agy-cli', name: 'private', readAt: iso, windows: [
    { name: 'Claude Opus 5.5', used: 40, family: 'Claude', pool: 'Claude & GPT' }, { name: '7 days', used: 30, resetsAt: iso, pool: 'Claude & GPT' },
    { name: '5 hours', used: 20, pool: 'Gemini' }, { name: '7 days', used: 1, pool: 'private' }] }] };
  const missing = String(usageHTML({ ...st, MPQ, AGY_QUOTA: { state: 'error', code: 'missing' } })).split('id="usage-agy"')[1].split('</section>')[0];
  assert.equal(missing.match(/class="usage-meter"/g).length, 2);
  assert.match(missing, /70%/);
  assert.match(missing, /80%/);
  assert.doesNotMatch(missing, /private|Opus/);
  const own = String(usageHTML({ ...st, MPQ, AGY_QUOTA: agy })).split('id="usage-agy"')[1].split('</section>')[0];
  assert.doesNotMatch(own, /70%/);
  assert.match(own, /60%/);
});

test('空列表显示零，未读取显示破折号，均不画虚假的任务比例', () => {
  const empty = taskSection({ ...st, T: [] }), absent = taskSection({ ...st, T: null });
  assert.match(empty, /<strong class="num">0<\/strong>/);
  assert.ok(empty.includes(t('flow.noTasks')));
  assert.match(absent, /<strong class="num">—<\/strong>/);
  assert.doesNotMatch(empty + absent, /usage-ring|usage-share|usage-legend|NaN|Infinity/);
});

test('只有一家时显示整环，三种语言都保留文字图例和收发列标题', () => {
  const prev = lang();
  try {
    for (const l of LANGS) {
      setLang(l);
      const out = taskSection({ ...st, T: [{ ...st.T[0], state: 'home' }] });
      assert.doesNotMatch(out, /conic-gradient/);
      assert.match(out, /<small>100%<\/small>/);
      for (const key of ['usage.tasks.sent', 'usage.tasks.received']) {
        assert.ok(out.includes(`<th scope="col">${t(key)}</th>`));
      }
    }
  } finally { setLang(prev); }
});

test('Magpie 有几张反重力卡时，跳过没读到数字的和别的电脑的', async () => {
  const { magpieAgyGroups } = await import('../src/core/usage.js');
  const win = { name: '5h', pool: 'Gemini', remaining: 40 }, card = o => ({ provider: 'antigravity', windows: [win], ...o });
  const of = quotaCards => magpieAgyGroups({ state: 'live', quotaCards });
  assert.equal(of([card({ windows: [] }), card({ from: 'remote' }), card({})])?.groups[0].windows[0].remaining, 40);
  assert.equal(of([card({ windows: [] }), card({ from: 'remote' })]), null);
});
