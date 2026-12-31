// 应用后端（backend/live.js）：请求超时怎么定、读全部和 SSE 抢先后、重发和频道派活照应用回的结果说。
// 没有浏览器：fetch、EventSource、document 换成假的，定时器换成不跑的，接口回什么由每个测试自己定
import test from './live-case.mjs';
import assert from 'node:assert/strict';
import { connectLive, waitOf } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { setupStatus } from '../src/core/setup.js';

const NOW = Date.now();
const ME = { loft: 'local', agent: 'you', session: '' };
const lofts = (sessions = []) => ({ version: 1, updated: NOW, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions }, { id: 'win', name: 'WIN', online: true, sessions: [{ id: 'th-w', agent: 'codex', title: '那边' }] }] });
const BASE = () => ({
  '/api/lofts': lofts([{ id: 'th-1', agent: 'codex', title: '本机', cwd: '/Users/demo/Code/pigeon' }]),
  '/api/detect': { claude: { installed: true }, codex: { installed: true }, deepseek: { installed: true } },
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
async function boot(routes, opts) {
  const f = fake(routes);
  const { data, backend } = await connectLive(routes['/api/lofts'], opts);
  const s = createStore(data, {}, { backend });
  return { s, st: s.state, ...f };
}

test('请求等多久：派活和经中继站读远程不限，要跑命令的 70 秒，别的 10 秒', () => {
  assert.equal(waitOf('/api/send'), 0);
  assert.equal(waitOf('/api/lofts/refresh'), 0);
  assert.equal(waitOf('/api/notes/b-1'), 70000);
  assert.equal(waitOf('/api/trail/b-1'), 70000);
  assert.equal(waitOf('/api/relay'), 70000);
  assert.equal(waitOf('/api/runs/pg-1/copy'), 70000);
  assert.equal(waitOf('/api/runs'), 10000);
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

test('频道按接入能力派活，MiniMax 只新开单次文本，保留项目目录且不带旧会话', async () => {
  const r = BASE();
  r['/api/agents'] = { agents: [{ id: 'minimax', name: 'MiniMax', receive: 'text', added: {}, detected: true, login: 'ok' }] };
  r['/api/send'] = { ok: true, band: 'b-mmx', state: 'flying' };
  const { s, sent } = await boot(r);
  const targets = ['local', 'win'].map(dev => ({ agent: 'minimax', dev, session: 'stub' }));
  const { results } = await s.chanSend({ targets, text: '润色', chan: { paths: [{ dev: 'local', path: '/tmp/example' }] } });
  assert.deepEqual(results.map(r => r.result), ['flying', 'skip']);
  const post = sent.find(x => x.path === '/api/send').body;
  assert.equal(post.cwd, '/tmp/example');
  assert.deepEqual(post.to, { agent: 'minimax', loft: 'local', session: '' });
  assert.equal(post.effort, undefined);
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
  assert.equal(results[0].error, '还没回音，不确定是否发出');
  assert.equal(results[1].result, 'flying');
});

test('频道派活：某一件出了错，记成没发出，结果还是一一对应，别的照发', async () => {
  const r = BASE(), { s, sent } = await boot(r);
  r['/api/send'] = { ok: true, band: 'b-ok', state: 'flying' };
  // 各目标通过整批地址检查后，仍可能在组装某一单的模型参数时出错。
  const bad = { k: 'codex@local', agent: 'codex', dev: 'local', fresh:true, get order() { throw new Error('坏了'); } };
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
  assert.equal(results[0].error, '还没回音，不确定是否发出');
  r['/api/send'] = null;
  assert.equal((await s.retryTask('b-1')).result, 'unknown');
});

test('频道派活：几个一起发，整批一个时限（不是每个各等一遍），结果还是一一对应', async () => {
  const r = BASE();
  r['/api/lofts'].lofts[1].projects = [{ id:'remote-project', path:'F:\\Code\\pigeon' }];
  const { s, sent } = await boot(r, { sendWait: 80 });
  r['/api/send'] = body => (body.to.loft === 'win' ? new Promise(() => {}) : { ok: true, band: 'b-ok', state: 'flying' });
  const targets = [{ k: 'codex@win', agent: 'codex', dev: 'win', session: 'th-w' }, { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1' }, { k: 'codex@win', agent: 'codex', dev: 'win', session: '', fresh: true }];
  const t0 = Date.now();
  const p = s.chanSend({ targets, text: '跑一下', chan: { paths: [{dev:'win',path:'F:\\Code\\pigeon'}] } });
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
  assert.equal(results[0].error, '还没回音，不确定是否发出');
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

test('pigeon run 的全文走 /api/runs/<编号>/full；复制到项目照回的改上产出；缩略图地址带编号和路径', async () => {
  const r = BASE(), box = '/d/outputs/pg-mx1', proj = '/Users/demo/Code/pigeon/.local/generated';
  r['/api/runs'] = { runs: [{ id: 'pg-mx1', title: '画图标', kind: 'image', status: 'done', cwd: '/Users/demo/Code/pigeon', started: NOW - 9000, ended: NOW - 5000, updated: NOW - 5000, summary: '好了',
    files: [`${box}/a b.png`], outputs: [`${box}/a b.png`], copied: [], raw: [], out_dir: box }] };
  r['/api/runs/pg-mx1/full'] = { ok: true, id: 'pg-mx1', brief: '# 完整的任务说明', answer: 'Codex 的完整回复', summary: '好了' };
  r['/api/runs/pg-mx1/copy'] = { ok: true, copied: [`${proj}/a b.png`], files: [`${proj}/a b.png`] };
  const { s, st, sent } = await boot(r);
  const task = () => st.T.find(x => x.id === 'pg-mx1');
  assert.deepEqual(task().out.outputs, [`${box}/a b.png`]);
  await s.loadFull('pg-mx1');
  assert.deepEqual([st.FULL['pg-mx1'].body, st.FULL['pg-mx1'].answer], ['# 完整的任务说明', 'Codex 的完整回复']);
  assert.ok(!sent.some(x => x.path.startsWith('/api/notes/')), '不再误走 /api/notes/<编号>');
  assert.equal(s.outputUrl('pg-mx1', `${box}/a b.png`), `/api/runs/pg-mx1/file?p=${encodeURIComponent(`${box}/a b.png`)}`);
  const res = await s.copyOutputs('pg-mx1');
  assert.deepEqual(res.copied, [`${proj}/a b.png`]);
  assert.deepEqual([task().out.copied, task().out.files, task().out.outputs], [[`${proj}/a b.png`], [`${proj}/a b.png`], [`${box}/a b.png`]]);
  r['/api/runs/pg-mx1/reveal'] = body => (body.path === `${proj}/a b.png` ? { ok: true } : [404, { ok: false, error: '没有这个文件' }]);
  assert.equal(await s.revealOutput('pg-mx1', `${proj}/a b.png`), null);
  await assert.rejects(s.revealOutput('pg-mx1', '/etc/passwd'), /没有这个文件/);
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

test('toggleLead 与 setLeads：可取消带 place、用 dev 字段及不在线的指挥，且不误删别的指挥', async () => {
  const r = BASE();
  r['/api/mcp'] = { clients: { codex: { installed: true } } };
  const saved = {
    ...r['/api/settings'],
    leads: [
      { agent: 'claude', loft: 'local' },
      { agent: 'claude', loft: 'local', place: 'desktop' },
      { agent: 'codex', dev: 'hidden-dev' },
    ],
  };
  r['/api/settings'] = body => {
    if (body) Object.assign(saved, body);
    return structuredClone(saved);
  };
  const { s, st, sent } = await boot(r);
  // ALL_LEADS 包含全部已配置的指挥（含带 place 与不在线/隐藏设备）
  assert.equal(st.ALL_LEADS.length, 3);
  const hiddenLead = st.ALL_LEADS.find(l => l.dev === 'hidden-dev');
  assert.ok(hiddenLead && hiddenLead.online === false, '隐藏/不在线设备上的指挥应在 ALL_LEADS 中标明不在线');

  // 1. 添加本机 codex：不丢掉其他三项
  const res1 = await s.toggleLead('codex', 'local');
  assert.deepEqual(res1, { ok: true, on: true });
  const p1 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.equal(p1.leads.length, 4);

  // 2. 取消带 place 的 claude (desktop)：只删这一项，普通 claude@local 原样保留
  const res2 = await s.toggleLead('claude', 'local', 'desktop');
  assert.deepEqual(res2, { ok: true, on: false });
  const p2 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p2.leads, [
    { agent: 'claude', loft: 'local' },
    { agent: 'codex', dev: 'hidden-dev' },
    { agent: 'codex', loft: 'local' },
  ]);

  // 3. 取消不在线/用 dev 字段写的 codex@hidden-dev：只删这一项
  const res3 = await s.toggleLead('codex', 'hidden-dev');
  assert.deepEqual(res3, { ok: true, on: false });
  const p3 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.deepEqual(p3.leads, [
    { agent: 'claude', loft: 'local' },
    { agent: 'codex', loft: 'local' },
  ]);

  // 4. setLeads 重设可见指挥时，保留不可见的（不在线/带 place）指挥，不被过滤后的列表冲掉
  saved.leads.push({ agent: 'claude', loft: 'local', place: 'desktop' });
  saved.leads.push({ agent: 'codex', loft: 'remote-offline' });
  await s.setLeads([{ agent: 'codex', dev: 'local' }]);
  const p4 = sent.filter(x => x.method === 'PATCH').at(-1).body;
  assert.ok(p4.leads.some(x => x.agent === 'claude' && x.place === 'desktop'), 'setLeads 不应丢掉带 place 的指挥');
  assert.ok(p4.leads.some(x => x.agent === 'codex' && x.loft === 'remote-offline'), 'setLeads 不应丢掉不在线设备的指挥');
  assert.ok(p4.leads.some(x => x.agent === 'codex' && x.loft === 'local'), 'setLeads 应保留新选中的可见指挥');
  assert.ok(!p4.leads.some(x => x.agent === 'claude' && !x.place), 'setLeads 应去掉未选中的可见指挥');
});

test('moveStorage：后台异步搬家轮询进度不受 70 秒时限约束，支持 resetStorageDir', async () => {
  assert.equal(waitOf('/api/storage/move'), 0, '/api/storage/move 不能受 70 秒超时限制');
  const r = BASE();
  let polls = 0;
  r['/api/storage/move'] = body => {
    if (body) return { ok: true, running: true, jobId: 'job1' };
    polls++;
    if (polls === 1) return { ok: true, running: true, jobId: 'job1', phase: 'moving', done: 2, total: 5 };
    return { ok: true, running: false, jobId: 'job1', status: 200, result: { ok: true, to: '~/my-pigeon', toDisplay: '~/my-pigeon', moved: 5, total: 5 } };
  };
  r['/api/storage'] = { dataDirDisplay: '~/my-pigeon', items: [] };
  r['/api/storage/reset-dir'] = () => ({ ok: true, dataDir: '', defaultDataDirDisplay: '~/.config/pigeon', volume: 'MyDisk' });
  const { s, sent } = await boot(r);
  const progress = [];
  const res = await s.moveStorage('~/my-pigeon', { onProgress: p => progress.push(p), pollMs: 10 });
  assert.equal(res.ok, true);
  assert.equal(res.moved, 5);
  assert.ok(progress.some(p => p.done === 2 && p.total === 5), '轮询应上报实时搬家进度');
  const postReq = sent.find(x => x.path === '/api/storage/move' && x.method === 'POST');
  assert.deepEqual(postReq.body, { to: '~/my-pigeon' });

  const resetRes = await s.resetStorageDir();
  assert.equal(resetRes.ok, true);
  assert.equal(resetRes.volume, 'MyDisk');
  assert.ok(sent.some(x => x.path === '/api/storage/reset-dir' && x.method === 'POST'));
});

test('moveStorage：应用搬家中途重启导致轮询拿不到 result，重读存储状态判断实际已切换成功', async () => {
  const r = BASE();
  let polls = 0;
  let switched = false;
  r['/api/storage/move'] = body => {
    if (body) return { ok: true, running: true, jobId: 'job-restart' };
    polls++;
    if (polls === 1) return { ok: true, running: true, phase: 'moving', done: 3, total: 5 };
    // 模拟应用重启：内存里的 result 丢了，但实际已经搬完切过去了
    switched = true;
    return { ok: true, running: false };
  };
  r['/api/storage'] = () => switched
    ? { dataDir: '/Users/demo/my-pigeon', dataDirDisplay: '~/my-pigeon', defaultDataDir: '/Users/demo/.config/pigeon', defaultDataDirDisplay: '~/.config/pigeon', configuredDataDir: '~/my-pigeon', items: [] }
    : { dataDir: '/Users/demo/.config/pigeon', dataDirDisplay: '~/.config/pigeon', defaultDataDir: '/Users/demo/.config/pigeon', defaultDataDirDisplay: '~/.config/pigeon', configuredDataDir: '', items: [] };
  const { s } = await boot(r);
  const res = await s.moveStorage('~/my-pigeon', { pollMs: 10 });
  assert.equal(res.ok, true, '重启丢了轮询结果但存储已切换时应判定成功: ' + JSON.stringify(res));
  assert.equal(res.toDisplay, '~/my-pigeon');
});

test('别处换了数据目录：设置推送来时重读存储信息，搬家途中先读到旧状态也会等到搬完', async t => {
  const r = BASE();
  let reads = 0;
  const at = (dir, moving) => ({ dataDirDisplay: dir, items: [], ...(moving && { moving: { done: 1, total: 2 } }) });
  r['/api/storage'] = () => at('~/.config/pigeon');
  const { st, push } = await boot(r);
  const base = r['/api/settings'];
  r['/api/storage'] = () => ++reads === 1 ? at('~/.config/pigeon', true) : at('~/数据 目录');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  push({ type: 'settings', settings: { ...base, storage: { ...base.storage, dataDir: '~/数据 目录' } } });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  t.mock.timers.tick(1000);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  t.mock.timers.reset();
  assert.equal(reads, 2);
  assert.equal(st.STORAGE.dataDirDisplay, '~/数据 目录');
  push({ type: 'settings', settings: { ...base, storage: { ...base.storage, dataDir: '~/数据 目录' }, language: 'en' } });
  await settle();
  assert.equal(reads, 2, '目录没变就不重读');
});

test('R5-必须修 #3：recoverStorageMove 与 abandonStorageMove 分别调 POST /api/storage/recover 与 /api/storage/abandon 并刷新存储状态', async () => {
  const r = BASE();
  let interrupted = {
    from: '/Users/demo/.config/pigeon',
    to: '/Volumes/MissingDisk/pigeon',
    fromDisplay: '~/.config/pigeon',
    toDisplay: '/Volumes/MissingDisk/pigeon',
    reason: '磁盘未挂载',
  };
  r['/api/storage'] = () => ({
    dataDir: '/Users/demo/.config/pigeon',
    dataDirDisplay: '~/.config/pigeon',
    defaultDataDir: '/Users/demo/.config/pigeon',
    defaultDataDirDisplay: '~/.config/pigeon',
    configuredDataDir: '',
    ...(interrupted ? { interruptedMove: interrupted } : {}),
    items: [],
  });
  r['/api/storage/recover'] = () => ({
    ok: true,
    recovered: false,
    error: '磁盘未挂载',
    storage: r['/api/storage'](),
  });
  r['/api/storage/abandon'] = () => {
    interrupted = null;
    return {
      ok: true,
      abandoned: true,
      fromDisplay: '~/.config/pigeon',
      toDisplay: '/Volumes/MissingDisk/pigeon',
      inOldDir: ['journal.json'],
      inNewDir: [],
      toAccessible: false,
    };
  };
  const { s, sent } = await boot(r);
  assert.ok(s.state.STORAGE?.interruptedMove, '初始应读到 interruptedMove');

  const recRes = await s.recoverStorageMove();
  assert.equal(recRes.recovered, false);
  assert.ok(sent.some(x => x.path === '/api/storage/recover' && x.method === 'POST'));

  const abRes = await s.abandonStorageMove();
  assert.equal(abRes.ok, true);
  assert.equal(abRes.abandoned, true);
  assert.deepEqual(abRes.inOldDir, ['journal.json']);
  assert.ok(sent.some(x => x.path === '/api/storage/abandon' && x.method === 'POST'));
  assert.equal(s.state.STORAGE?.interruptedMove, undefined, '放弃后刷新 STORAGE 应清除 interruptedMove');
});

// 连接检查：GET /api/setup 的 codex（登录）、node.manager；还差几步时打开先到接入页；重新检查重读一遍；第一次收到 Claude Code 的 hook 自己重读
const SETUP0 = () => ({
  node: { ok: false, path: '', version: '', zstd: false, manager: '', hint: '' },
  claudePlugin: { installed: true, hookReceived: false },
  codex: { found: true, bin: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', loggedIn: false, via: 'cli' },
  codexHooks: { installed: false, working: false, detail: '' }, marketplacePath: '/Applications/Pigeon.app/Contents/Resources', marketplaceTransient: false, localSessions: 0,
});
const setupIds = st => setupStatus(st).steps.filter(x => !x.ok).map(x => x.id);
test('连接检查：还差几步时先到接入页；重新检查读新的；第一次收到 Claude Code 的 hook 自己重读', async () => {
  const r = { ...BASE(), '/api/settings': { leads: [{ agent: 'claude' }], dispatch: { seeded: 99 } }, '/api/setup': SETUP0() };
  const { s, st, push, sent } = await boot(r);
  assert.equal(st.ui.view, 'conn');
  assert.deepEqual(setupIds(st), ['node', 'claude', 'codex', 'verify']);
  r['/api/setup'] = { ...SETUP0(), node: { ok: true, path: '/opt/homebrew/bin/node', version: 'v24.1.0', zstd: true, manager: 'brew', hint: '' } };
  const res = await s.recheckSetup('node');
  assert.equal(res.pending, 3);
  assert.ok(sent.some(x => x.path === '/api/detect'), '重新检查顺带重读本机装了哪些 agent');
  r['/api/setup'] = { ...r['/api/setup'], claudePlugin: { installed: true, hookReceived: true } };
  push({ type: 'hook', ts: Date.now(), payload: { hook_event_name: 'UserPromptSubmit', session_id: 'cl-1' } });
  await new Promise(ok => setTimeout(ok, 900));
  assert.deepEqual(setupIds(st), ['codex', 'verify']);
});

test('回执中断或服务端未确认，保留目标并阻止自动重投，明确拒绝仍可改正后发送', async () => {
  const r = BASE(), { s } = await boot(r);
  const target = { k:'codex@local', agent:'codex', dev:'local', fresh:true };
  for (const response of [() => { throw Error('断网'); }, [503, {error:'服务中断'}], [200, {}],
    [200, { ok: false, uncertain: true, error: '回执超时' }], [200, { ok:true }]]) {
    r['/api/send'] = response;
    const {results} = await s.chanSend({targets:[target], text:'验收', chan:{paths:[]}});
    assert.equal(results[0].result, 'unknown');
  }
  r['/api/send'] = [409, {ok:false, state:'refused', reason:'blocked'}];
  assert.equal((await s.chanSend({targets:[target], text:'验收', chan:{paths:[]}})).results[0].result,'failed');
});

for (const [id, path, ok] of [['b-1', '/api/send', { ok: true, band: 'b-next', state: 'flying' }],
                              ['pg-run001', '/api/runs/pg-run001/resend', { ok: true, id: 'pg-another' }]]) {
  test(`任务卡 ${id}：双击、断网或返回不完整时不重复派单，需主动核对后重试`, async () => {
    const routes = BASE();
    routes['/api/notes'].notes[0].state = 'failed';
    routes['/api/runs'] = { runs: [{ id: 'pg-run001', title: '检查', kind: 'code', status: 'failed', started: NOW - 5000, updated: NOW, retryable: true }] };
    const req = later();
    routes[path] = () => req.p;
    const { s, st, sent } = await boot(routes);
    const n = () => sent.filter(x => x.path === path).length;
    const first = s.retryTask(id);
    const double = s.retryTask(id);
    req.done([503, { error: '连接中断' }]);
    assert.equal((await first).result, 'unknown');
    assert.equal(await double, null);
    assert.equal(n(), 1);
    assert.equal(st.ui.tasks.retries.get(id), 'unknown');
    s.confirmRetry('b-other');
    assert.equal((await s.retryTask(id)).result, 'unknown');
    assert.equal(n(), 1);
    for (const resp of [null, {}, [408, { error: '超时' }], () => { throw new Error('断线'); }]) {
      s.confirmRetry(id);
      routes[path] = resp;
      assert.equal((await s.retryTask(id)).result, 'unknown');
      assert.equal(st.ui.tasks.retries.get(id), 'unknown');
    }
    s.confirmRetry(id);
    routes[path] = [400, { ok: false, error: '缺原文' }];
    await assert.rejects(s.retryTask(id), /缺原文/);
    assert.equal(st.ui.tasks.retries.has(id), false);
    routes[path] = ok;
    assert.equal((await s.retryTask(id)).result, 'flying');
    assert.equal(n(), 7);
  });
}

test('头一次读模型太慢、期间又读过一遍：晚到的旧结果不盖掉新的', async () => {
  const r = BASE(), slow = later(), cli = v => ({ antigravity: { cli: v } });
  let n = 0;
  r['/api/agents/models'] = () => (++n === 1 ? slow.p : cli(true));
  const { st, reconnect } = await boot(r);
  assert.equal(!!st.AGY_CLI, false);
  reconnect();
  await settle(); await settle();
  assert.equal(st.AGY_CLI, true);
  slow.done(cli(false));
  await settle(); await settle();
  assert.equal(st.AGY_CLI, true);
});
