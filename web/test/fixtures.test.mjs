// 和应用、插件共用的两份用例：分派规则怎么判（tests/fixtures/dispatch-cases.json）、跨设备发送前查密钥（secrets-cases.json）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { suggest } from '../src/core/route.js';
import { kindsIn, maskSecrets } from '../src/core/secrets.js';
import { rulesFromWire, keyFromWire, keyToWire, mapLive, toWire } from '../src/backend/adapt.js';

const load = f => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${f}`, import.meta.url), 'utf8'));
const D = load('dispatch-cases.json'), SEC = load('secrets-cases.json'), LEADS = load('leads-cases.json');

// 用例里的 alive、quota、confirmRemote、lead/leads → 界面的状态：alive 里的每一家都开着、能接收；没写 lead/leads 就是用户自己当指挥
function stateOf(c) {
  const alive = c.alive.map(keyFromWire), DEV = { local: {} }, CONN = {};
  const leadsList = Array.isArray(c.leads)
    ? c.leads.map(keyFromWire).map(k => ({ agent: k.split('@')[0], dev: k.split('@')[1] }))
    : c.lead ? [(() => { const k = keyFromWire(c.lead); return { agent: k.split('@')[0], dev: k.split('@')[1] }; })()] : [];
  for (const k of alive) { const d = k.slice(k.indexOf('@') + 1); DEV[d] = {}; (CONN[d] ??= []).push({ a: k.split('@')[0], on: true, inn: 'yes' }); }
  return {
    home: 'local', DEV, CONN, LOW: D.low, RULES: rulesFromWire(D.rules),
    SUB: Object.fromEntries(Object.entries(c.quota).map(([k, v]) => [keyFromWire(k), { left: v }])),
    RULES2: [{ id: 'cross', on: c.confirmRemote }],
    leads: leadsList,
    lead: leadsList.length ? { kind: 'agent', ...leadsList[0] } : { kind: 'you' },
    settings: {},
  };
}

for (const c of D.cases) {
  test(`分派用例：${c.name}`, () => {
    const from = c.from ? (c.from === 'you' ? 'you' : keyFromWire(c.from)) : '';
    const got = suggest(stateOf(c), c.text, c.to ? keyFromWire(c.to) : undefined, from);
    const want = { ...c.expect };
    if (!c.to) delete want.kind;
    assert.deepEqual({ ...got, suggested: keyToWire(got.suggested) }, want);
  });
}

test('查密钥的共用用例：类别按出现先后去重，打码后的文字', () => {
  for (const c of SEC.cases) {
    assert.deepEqual(kindsIn(c.text), c.kinds, c.text);
    assert.equal(maskSecrets(c.text), c.masked, c.text);
  }
});

test('指挥解析共用用例（网页）：与 Node/Swift 对齐别名、未知 agent 丢弃、旧 lead.agent=you', () => {
  const baseRaw = {
    lofts: { version: 1, updated: 1, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [] }] },
    detect: { claude: { installed: true }, codex: { installed: true }, deepseek: { installed: true }, antigravity: { installed: true } },
    notes: [], runs: [], queue: [], codexModels: [], mpModels: [],
  };
  for (const c of LEADS.cases) {
    const st = mapLive({ ...baseRaw, settings: c.settings }, 1000);
    const got = st.ALL_LEADS.map(l => ({
      agent: toWire(l.agent),
      loft: l.dev,
      ...(l.place ? { place: l.place } : {}),
    }));
    // 空设置（既无 leads 也无 lead）时，网页默认 ALL_LEADS 为 claude@local（对应 expectLeadKeys）
    const hasLeads = Object.hasOwn(c.settings, 'leads');
    const hasLead = Object.hasOwn(c.settings, 'lead');
    if (!hasLeads && !hasLead) {
      assert.deepEqual(got, [{ agent: 'claude', loft: 'local' }], c.name);
    } else {
      assert.deepEqual(got, c.expectLeads, c.name);
    }
  }
});
