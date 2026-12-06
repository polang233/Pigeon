// 应用后端（backend/live.js）：请求超时怎么定、读全部和 SSE 抢先后、重发和频道派活照应用回的结果说。
// 没有浏览器：fetch、EventSource、document 换成假的，定时器换成不跑的，接口回什么由每个测试自己定
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connectLive, waitOf } from '../src/backend/live.js';
import { createStore } from '../src/store.js';

const NOW = Date.now();
const ME = { loft: 'local', agent: 'you', session: '' };
const lofts = (sessions = []) => ({ version: 1, updated: NOW, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions }, { id: 'win', name: 'WIN', online: true, sessions: [{ id: 'th-w', agent: 'codex', title: '那边' }] }] });
const BASE = () => ({
  '/api/lofts': lofts([{ id: 'th-1', agent: 'codex', title: '本机', cwd: '/Users/demo/Code/pigeon' }]),
  '/api/detect': { claude: { installed: true }, codex: { installed: true } },
  '/api/settings': { lead: { kind: 'you' }, dispatch: { seeded: 99 }, post: { confirmRemote: true } },
  '/api/notes': { notes: [{ band: 'b-1', kind: 'send', state: 'home', retryable: true, from: ME, to: { loft: 'win', agent: 'codex', session: 'th-w' }, preview: '跑测试', created: NOW - 9000, updated: NOW - 5000 }] },
  '/api/queue': { items: [] },
});

// 假的环境：routes[路径] 是回的 JSON，或者 () => Promise（自己控制什么时候回）。sent 记下发了哪些请求
function fake(routes) {
  const sent = [], es = {};
  globalThis.fetch = async (path, o = {}) => {
    const body = o.body ? JSON.parse(o.body) : undefined;
    sent.push({ path, method: o.method || 'GET', body });
    let v = routes[path];
    if (typeof v === 'function') v = await v(body);
    if (v === undefined) return { ok: false, status: 404, json: async () => ({ error: '没有' }) };
    const [status, j] = Array.isArray(v) ? v : [200, v];
    return { ok: status < 300, status, json: async () => structuredClone(j) };
  };
  globalThis.document = { addEventListener() {}, activeElement: null, hidden: false };
  globalThis.EventSource = class { constructor() { Object.assign(es, { now: this }); this.readyState = 1; } close() {} };
  return { sent, es, push: msg => es.now.onmessage({ data: JSON.stringify(msg) }), reconnect: () => { es.now.onerror(); es.now.onopen(); } };
}
const later = () => { let done; const p = new Promise(r => { done = r; }); return { p, done }; };
const settle = () => new Promise(r => setTimeout(r, 60)); // 等 rebuildSoon（40 毫秒）
const keep = { setInterval: globalThis.setInterval, fetch: globalThis.fetch };
async function boot(routes, opts) {
  const f = fake(routes);
  const { data, backend } = await connectLive(routes['/api/lofts'], opts);
  globalThis.setInterval = () => 0; // 每分钟读一次这类，测试里不跑
  try { var s = createStore(data, {}, { backend }); } finally { globalThis.setInterval = keep.setInterval; }
  return { s, st: s.state, ...f };
}
after(() => { globalThis.fetch = keep.fetch; delete globalThis.document; delete globalThis.EventSource; });

test('请求等多久：派活和经中继站读远程不限，要跑命令的 70 秒，别的 10 秒', () => {
  assert.equal(waitOf('/api/send'), 0);
  assert.equal(waitOf('/api/lofts/refresh'), 0);
  assert.equal(waitOf('/api/notes/b-1'), 70000);
  assert.equal(waitOf('/api/trail/b-1'), 70000);
  assert.equal(waitOf('/api/relay'), 70000);
  assert.equal(waitOf('/api/lofts'), 10000);
  assert.equal(waitOf('/api/notes'), 10000);
});

test('重连时读全部：读的这段时间里 SSE 推来了新的队列，旧快照不把已经放行的那件加回来', async () => {
  const r = BASE(), { st, push, reconnect } = await boot(r);
  const q = later();
  r['/api/queue'] = () => q.p;
  reconnect();
  push({ type: 'queue', items: [] }); // 应用说队列空了（q1 刚放行）
  q.done({ items: [{ id: 'q1', kind: 'cross', band: 'b-9', from: ME, to: { loft: 'win', agent: 'codex', session: '' }, preview: '旧的' }] });
  await settle();
  assert.deepEqual(st.Q, []);
});

test('读全部：后发的先回来时，先发的那次整个不要', async () => {
  const r = BASE(), { st, reconnect } = await boot(r);
  const a = later(), b = later();
  let n = 0;
  r['/api/lofts'] = () => (++n === 1 ? a.p : b.p);
  reconnect(); reconnect();
  b.done(lofts([{ id: 'th-new', agent: 'codex', title: '新的' }]));
  await settle();
  a.done(lofts([{ id: 'th-old', agent: 'codex', title: '旧的' }]));
  await settle();
  assert.ok(st.S.some(x => x.id === 'th-new'));
  assert.ok(!st.S.some(x => x.id === 'th-old'));
});

test('读全部：旧快照里的纸条不把状态往回改', async () => {
  const r = BASE(), { st, push, reconnect } = await boot(r);
  const notes = later();
  r['/api/notes'] = () => notes.p;
  reconnect();
  const to = { loft: 'local', agent: 'codex', session: 'th-1' };
  push({ type: 'hook', ts: NOW, payload: { hook_event_name: 'PigeonNote', band: 'b-2', state: 'delivered', from: ME, to, preview: '画图', ts: NOW } });
  push({ type: 'hook', ts: NOW, payload: { hook_event_name: 'PigeonNote', band: 'b-3', state: 'home', from: ME, to, preview: '改图', ts: NOW } });
  notes.done({ notes: [{ band: 'b-2', kind: 'send', state: 'flying', from: ME, to, created: NOW - 3000, updated: NOW - 2000 }, { band: 'b-3', kind: 'send', state: 'lost', from: ME, to, created: NOW - 3000, updated: NOW - 2000 }] });
  await settle();
  assert.equal(st.T.find(t => t.id === 'b-2').state, 'delivered');
  assert.equal(st.T.find(t => t.id === 'b-3').state, 'home');
});

test('重发：照应用回的结果说（等你确认、暂停中、连不上），别的没发出的把错误交给页面', async () => {
  const r = BASE(), { s } = await boot(r);
  const cases = [[{ ok: true, band: 'b-r1', state: 'asking' }, 'asking'], [{ ok: true, band: 'b-r2', state: 'queued', paused: true }, 'paused'], [{ ok: true, band: 'b-r3', state: 'flying' }, 'flying'],
    [{ ok: false, band: 'b-r4', state: 'refused', reason: 'offline', error: '那台连不上' }, 'offline']];
  for (const [resp, want] of cases) {
    r['/api/send'] = resp;
    assert.equal((await s.retryTask('b-1')).result, want);
  }
  r['/api/send'] = { ok: false, error: '没有这件的原文，不能重发' };
  await assert.rejects(s.retryTask('b-1'), /没有这件的原文/);
});

test('频道一次发给两个：一个没发出不影响另一个，结果一一对应', async () => {
  const r = BASE(), { s, st, sent } = await boot(r);
  r['/api/send'] = body => body.to.loft === 'win' ? [200, { ok: false, state: 'refused', reason: 'offline', error: '那台连不上' }] : { ok: true, band: 'b-s1', state: 'flying' };
  const targets = [{ k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }, { k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }, { k: 'claude@local', agent: 'claude', dev: 'local', session: '' }];
  const { results } = await s.chanSend({ targets, text: '跑一下', chan: { paths: [] } });
  assert.deepEqual(results.map(x => x.result), ['flying', 'offline', 'skip']);
  assert.equal(results[1].error, '那台连不上');
  assert.equal(sent.filter(x => x.path === '/api/send').length, 2, 'Claude Code 接不了活，不发');
  assert.ok(st);
});

test('频道派活：发的时候“交给”那份数组被改了，还是照点发出那一刻的发，结果一一对应', async () => {
  const r = BASE(), { s, sent } = await boot(r);
  const first = later();
  let n = 0;
  r['/api/send'] = () => (++n === 1 ? first.p : { ok: true, band: `b-${n}`, state: 'flying' });
  const A = { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }, B = { k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' };
  const C = { k: 'dsh@local', agent: 'dsh', dev: 'local', session: '', fresh: true }, D = { k: 'antigravity@local', agent: 'antigravity', dev: 'local', session: '', fresh: true };
  const picks = [A, B, C];
  const p = s.chanSend({ targets: picks, text: '跑一下', chan: { paths: [] } });
  picks.splice(0, 1); picks.push(D); // 第一件还在路上：删掉 A、又 @ 了 D
  first.done({ ok: true, band: 'b-1', state: 'flying' });
  const { results } = await p;
  assert.deepEqual(results.map(x => x.band), ['b-1', 'b-2', 'b-3']);
  assert.deepEqual(sent.filter(x => x.path === '/api/send').map(x => `${x.body.to.agent}@${x.body.to.loft}`), ['codex@local', 'codex@win', 'deepseek@local'], 'B 没被跳过，D 不发');
});

test('频道派活：一件一直没回，到点记成“不确定有没有发出去”，不当发出了，后面的照发', async () => {
  const r = BASE(), { s } = await boot(r, { sendWait: 30 });
  r['/api/send'] = body => (body.to.loft === 'win' ? new Promise(() => {}) : { ok: true, band: 'b-ok', state: 'flying' });
  const targets = [{ k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }, { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }];
  const { results } = await s.chanSend({ targets, text: '跑一下', chan: { paths: [] } });
  assert.equal(results[0].result, 'unknown');
  assert.equal(results[0].error, '还没回音，不确定有没有发出去');
  assert.equal(results[1].result, 'flying');
});

test('频道派活：某一件出了错，记成没发出，结果还是一一对应，别的照发', async () => {
  const r = BASE(), { s, sent } = await boot(r);
  r['/api/send'] = { ok: true, band: 'b-ok', state: 'flying' };
  const bad = { k: 'codex@local', agent: 'codex', dev: 'local', get session() { throw new Error('坏了'); } };
  const targets = [bad, { k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }];
  const { results } = await s.chanSend({ targets, text: '跑一下', chan: { paths: [] } });
  assert.deepEqual(results.map(x => x.result), ['failed', 'flying']);
  assert.equal(results[0].error, '坏了');
  assert.equal(sent.filter(x => x.path === '/api/send').length, 1);
});

test('频道派活：应用回了 200 但不是 JSON，不当成交出去了', async () => {
  const r = BASE(), { s } = await boot(r);
  r['/api/send'] = null;
  const { results } = await s.chanSend({ targets: [{ k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }], text: '跑一下', chan: { paths: [] } });
  assert.equal(results[0].result, 'unknown', '不知道发没发出，不叫人重发');
  assert.equal(results[0].error, '还没回音，不确定有没有发出去');
  r['/api/send'] = null;
  assert.equal((await s.retryTask('b-1')).result, 'unknown');
});

test('频道派活：几个一起发，整批一个时限（不是每个各等一遍），结果还是一一对应', async () => {
  const r = BASE(), { s, sent } = await boot(r, { sendWait: 80 });
  r['/api/send'] = body => (body.to.loft === 'win' ? new Promise(() => {}) : { ok: true, band: 'b-ok', state: 'flying' });
  const targets = [{ k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }, { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }, { k: 'codex@win', agent: 'codex', dev: 'win', session: '', fresh: true }];
  const t0 = Date.now();
  const p = s.chanSend({ targets, text: '跑一下', chan: { paths: [] } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(sent.filter(x => x.path === '/api/send').length, 3, '不等前一个回就发下一个');
  const { results } = await p;
  assert.ok(Date.now() - t0 < 150, '两个都没回，也只等一个时限');
  assert.deepEqual(results.map(x => x.result), ['unknown', 'flying', 'unknown']);
});

test('频道派活：点了停止等待，还没回的记成不确定，不当发出了；回了的照记', async () => {
  const r = BASE(), { s } = await boot(r, { sendWait: 60000 });
  r['/api/send'] = body => (body.to.loft === 'win' ? new Promise(() => {}) : { ok: true, band: 'b-ok', state: 'flying' });
  let stopIt; const stop = new Promise(r => { stopIt = r; });
  const targets = [{ k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }, { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }];
  const p = s.chanSend({ targets, text: '跑一下', chan: { paths: [] }, stop });
  await new Promise(r => setTimeout(r, 10));
  stopIt();
  const { results } = await p;
  assert.deepEqual(results.map(x => x.result), ['unknown', 'flying']);
  assert.equal(results[0].error, '还没回音，不确定有没有发出去');
});

test('读全文、过程：读的时候这件已经不在任务列表里了，读完不再把它建回来', async () => {
  const r = BASE(), { s, st } = await boot(r);
  const a = later(), b = later();
  r['/api/notes/b-1'] = () => a.p; r['/api/trail/b-1'] = () => b.p;
  const pf = s.loadFull('b-1'), pt = s.loadTrail('b-1');
  delete st.FULL['b-1']; delete st.TRAIL['b-1']; // 像 prune 那样删掉
  a.done([500, { error: '坏了' }]); b.done({ steps: [], total: 0 });
  await pf; await pt;
  assert.ok(!('b-1' in st.FULL));
  assert.ok(!('b-1' in st.TRAIL));
});

test('读全文、过程：应用回了空的 200，也不会一直“在读”', async () => {
  const r = BASE(), { s, st } = await boot(r);
  r['/api/notes/b-1'] = null; r['/api/trail/b-1'] = null;
  await s.loadFull('b-1'); await s.loadTrail('b-1');
  assert.equal(st.FULL['b-1'].busy, false); assert.match(st.FULL['b-1'].err, /空的/);
  assert.equal(st.TRAIL['b-1'].busy, false); assert.match(st.TRAIL['b-1'].err, /空的/);
  r['/api/notes/b-1'] = { body: '正文', answer: '回信' };
  await s.loadFull('b-1');
  assert.equal(st.FULL['b-1'].answer, '回信');
});

test('改横条：PATCH 里 perch.bars 是完整的一份，DeepSeek 写成 deepseek；恢复默认时删掉这一项', async () => {
  const r = BASE(), saved = { ...r['/api/settings'], perch: { notch: true } };
  r['/api/settings'] = body => { if (body) { for (const [k, v] of Object.entries(body.perch || {})) { if (v === null) delete saved.perch[k]; else saved.perch[k] = v; } } return structuredClone(saved); };
  const { s, sent } = await boot(r);
  await s.setSetting('bars', [{ a: 'codex' }, { a: 'dsh', on: false }, { a: 'claude', c: '#ff7eb6' }]);
  const p1 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p1.perch.bars, [{ a: 'codex', on: true }, { a: 'deepseek', on: false }, { a: 'claude', on: true, c: '#ff7eb6' }, { a: 'cursor', on: true }, { a: 'antigravity', on: true }]);
  assert.equal(saved.perch.notch, true, '别的 perch 设置不动');
  await s.setSetting('bars', []);
  const p2 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p2, { perch: { bars: null } });
  assert.ok(!('bars' in saved.perch));
});

test('界面语言：读设置里的 language；改了 PATCH 只交 language；应用推来别处改的语言，settings.lang 跟着变', async () => {
  const r = BASE(), saved = { ...r['/api/settings'], language: 'zh-Hant' };
  r['/api/settings'] = body => { if (body) Object.assign(saved, body); return structuredClone(saved); };
  const { s, st, sent, push } = await boot(r);
  assert.equal(st.settings.lang, 'zh-Hant');
  await s.setSetting('lang', 'en');
  assert.deepEqual(sent.filter(x => x.method === 'PATCH').at(-1).body, { language: 'en' });
  assert.equal(saved.language, 'en');
  const seen = [];
  s.on(['settings.lang'], () => seen.push(st.settings.lang));
  push({ type: 'settings', settings: { ...saved, language: 'system' } });
  await settle();
  assert.equal(st.settings.lang, 'system');
  assert.deepEqual(seen, ['system']);
  push({ type: 'settings', settings: { ...saved, language: 'klingon' } });
  await settle();
  assert.equal(st.settings.lang, 'system', '不认识的值当跟随系统');
});

test('toggleLead：只增删点的那一个，保留不在线或隐藏设备上的指挥', async () => {
  const r = BASE();
  r['/api/mcp'] = { clients: { codex: { installed: true } } };
  const saved = {
    ...r['/api/settings'],
    leads: [
      { agent: 'claude', loft: 'local' },
      { agent: 'codex', loft: 'hidden-dev' },
    ],
  };
  r['/api/settings'] = body => {
    if (body) Object.assign(saved, body);
    return structuredClone(saved);
  };
  const { s, sent } = await boot(r);
  const res1 = await s.toggleLead('codex', 'local');
  assert.deepEqual(res1, { ok: true, on: true });
  const p1 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p1.leads, [
    { agent: 'claude', loft: 'local' },
    { agent: 'codex', loft: 'hidden-dev' },
    { agent: 'codex', loft: 'local' },
  ]);
  const res2 = await s.toggleLead('claude', 'local');
  assert.deepEqual(res2, { ok: true, on: false });
  const p2 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p2.leads, [
    { agent: 'codex', loft: 'hidden-dev' },
    { agent: 'codex', loft: 'local' },
  ]);
});

test('moveStorage：只传目标目录 to，不传 from，搬完刷新存储快照', async () => {
  const r = BASE();
  r['/api/storage/move'] = body => ({ ok: true, to: body.to, moved: ['journal.json'] });
  r['/api/storage'] = { dataDirDisplay: '~/my-pigeon', items: [] };
  const { s, sent } = await boot(r);
  const res = await s.moveStorage('~/my-pigeon');
  assert.equal(res.ok, true);
  const req = sent.find(x => x.path === '/api/storage/move');
  assert.equal(req.method, 'POST');
  assert.deepEqual(req.body, { to: '~/my-pigeon' });
});
