import assert from 'node:assert/strict';
import test from './live-case.mjs';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { decideHTML } from '../src/views/parts.js';

const token = 'npm_' + 'x'.repeat(24);
const now = Date.now();
const row = (id, more = {}) => ({
  id, band: 'b-same', kind: 'relay', text: token, created: now, deadline: now + 60000,
  from: { agent: 'you', loft: 'local' }, to: { agent: 'codex', loft: 'local' }, ...more,
});
const settle = () => new Promise(r => setTimeout(r, 65));

async function live(items) {
  const sent = [];
  let es, respond = action => [200, { ok: true, action }];
  const lofts = { lofts: [{ id: 'local', name: '测试', online: true, sessions: [] }] };
  const routes = {
    '/api/lofts': lofts, '/api/detect': { codex: { installed: true } },
    '/api/settings': { dispatch: { seeded: 99 }, secrets: { mode: 'warn' } },
    '/api/notes': { notes: [] }, '/api/queue': { items },
  };
  globalThis.document = { addEventListener() {}, hidden: true };
  globalThis.EventSource = class { constructor() { es = this; } };
  globalThis.fetch = async (path, opts) => {
    let status = 200, data = routes[path] || {};
    if (path.startsWith('/api/queue/')) {
      const body = JSON.parse(opts.body);
      sent.push([path, body]);
      [status, data] = await respond(body.action);
    }
    return { ok: status === 200, status, json: async () => structuredClone(data) };
  };
  const { data, backend } = await connectLive(lofts);
  const s = createStore(data, {}, { backend, clock: () => now });
  return { s, sent, es, routes, reply(fn) { respond = fn; },
    push(items) { es.onmessage({ data: JSON.stringify({ type: 'queue', items }) }); } };
}

test('断线、重连、推送抢先重画时，旧操作不能批准同一任务的新请求', async () => {
  const { s, sent, es, routes, push } = await live([row('old')]);
  assert.equal(s.state.Q[0].id, 'old');
  es.onerror();
  await s.qDo('old', true);
  routes['/api/queue'] = { items: [row('new')] };
  es.onopen();
  await settle();
  assert.equal(s.state.Q[0].id, 'new');
  await s.qDo('old', true);
  await s.qDo(0, true);
  push([row('last')]);
  await s.qDo('new', false);
  assert.deepEqual(sent, []);
  await settle();
  await s.qDo('last', true, { mask: true });
  assert.deepEqual(sent, [['/api/queue/last', { action: 'release_masked' }]]);
});

test('第一次决定未返回时拒绝重复操作，晚到的结果只移除原 ID', async () => {
  const { s, sent, push, reply } = await live([row('a')]);
  const pending = Promise.withResolvers();
  reply(() => pending.promise);
  const first = s.qDo('a', true);
  push([row('a')]);
  await settle();
  await s.qDo('a', false);
  await s.qDo('a', true, { raw: true });
  assert.deepEqual(sent, [['/api/queue/a', { action: 'release_masked' }]]);
  push([row('b', { text: '另一件' })]);
  pending.resolve([200, { ok: true, action: 'release_masked' }]);
  await first;
  assert.deepEqual(s.state.Q.map(q => q.id), ['b']);
});

test('过期和截断挡住放行，失败可重试，404 清走失效原文', async () => {
  const { s, sent, reply } = await live([row('old', { deadline: now }), row('cut', { band: 'b-cut', chars: 100001 }),
    row('raw', { band: 'b-raw', secrets: ['npm token'] })]);
  await s.qDo('old', true);
  await s.qDo('cut', true, { mask: true });
  assert.deepEqual(sent, []);
  await s.qDo('cut', false);
  reply(() => [409, { error: '拒绝' }]);
  await assert.rejects(s.qDo('raw', true, { raw: true }), /拒绝/);
  assert.equal(sent[1][1].action, 'release');
  reply(() => [404, { error: '已处理' }]);
  await assert.rejects(s.qDo('raw', true, { mask: true }), /已处理/);
  assert.equal(sent[2][1].action, 'release_masked');
  assert.deepEqual(s.state.Q.map(q => q.id), ['old']);
  assert.ok(!s.state.T.some(t => t.id === 'b-raw' && t.body));
});

test('演示按 ID 绑定，过期不能自动转派，打码放行使用打码后的正文', () => {
  const s = createStore(createMock(now), {}, { clock: () => now });
  const q = s.state.Q[0], rule = s.state.RULES2.find(x => x.id === 'relay');
  s.state.Q[0] = { ...q, id: 'other', deadline: now, text: token };
  s.qDo(q.id, true, { auto: true });
  s.qDo('other', true, { auto: true });
  assert.equal(rule.on, true);
  s.state.Q[0].deadline += 1;
  s.qDo(0, true);
  assert.equal(s.state.Q[0].id, 'other');
  s.qDo('other', true, { auto: true });
  assert.equal(rule.on, false);
  assert.match(s.state.T[0].body, /已打码/);
  assert.ok(!s.state.T[0].body.includes(token));
});

// 让真实的委托监听和渲染函数跑起来。只模拟它们用到的 DOM，不启动浏览器。
test('任务、频道和刘海的按钮、快捷键以实际展开的那件为准', async t => {
  const media = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => { if (media) globalThis.matchMedia = media; else delete globalThis.matchMedia; });
  const nodes = new Map(), handlers = {};
  function node(name) {
    if (!nodes.has(name)) nodes.set(name, {
      dataset: {}, style: { setProperty() {} }, setAttribute() {}, classList: { toggle() {}, add() {}, remove() {} },
      replaceChildren() {}, contains: () => false, addEventListener(type, fn) { this[type] = fn; },
    });
    return nodes.get(name);
  }
  globalThis.document = { querySelector: node, createElement: () => ({}), hidden: true };
  const { initShared } = await import('../src/views/shared.js');
  const { mountHud } = await import('../src/views/hud.js');
  const { listen } = await import('../src/actions.js');
  const s = createStore(createMock(now), {}, { clock: () => now });
  const calls = [];
  s.qDo = (...args) => { calls.push(args); };
  initShared(s); mountHud(s);
  listen({ addEventListener(type, fn) { handlers[type] = fn; } });
  const click = (dataset, detail = 1) => handlers.click({ target: { closest: () => ({ dataset }) }, detail });
  const key = (key, repeat = false, target = {}) => {
    let prevented = false;
    handlers.keydown({ target, key, repeat, preventDefault() { prevented = true; } });
    return prevented;
  };
  const [a, b, c] = s.state.Q;
  const task = s.state.T.find(x => x.id === c.band);
  const buttons = String(decideHTML(s.state, task, c));
  assert.equal(buttons.match(/data-qid="q1"/g).length, 3);
  assert.match(buttons, /data-raw="1"/);
  const old = { action: 'release', id: task.id, qid: c.id, mask: '1' };
  s.state.Q[2] = { ...c, id: 'replacement' };
  click(old); click({ ...old, action: 'block' }); click({ action: 'release', id: task.id });
  assert.deepEqual(calls, []);
  click({ ...old, qid: 'replacement' });
  assert.deepEqual(calls.pop(), ['replacement', true, { mask: true, raw: false }]);
  s.hud('confirm'); s.flush();
  node('#hud').mouseenter();
  const body = () => node('#hud-body').innerHTML;
  assert.match(body(), /data-action="qauto" data-qid="q2"/);
  s.state.Q = [b, a];
  s.emit('Q'); s.flush();
  assert.match(body(), /data-action="qauto" data-qid="q2"/);
  assert.equal(key('Enter', false, { tagName: 'INPUT' }), false);
  assert.equal(key('Enter', false, { closest: sel => sel.includes('button') ? {} : null }), false);
  assert.equal(key('Enter'), true);
  assert.equal(calls.pop()[0], a.id);
  s.state.Q = [b];
  key('Enter'); key('Delete'); click({ action: 'qauto', qid: a.id });
  s.emit('Q'); s.flush();
  click({ action: 'qyes', qid: a.id }); click({ action: 'qyes', qid: b.id }, 2);
  key('Enter', true); key('Backspace', true);
  assert.deepEqual(calls, []);
  s.state.Q.push(a);
  s.emit('Q'); s.flush();
  key('ArrowDown'); s.flush();
  key('Delete');
  assert.deepEqual(calls.pop().slice(0, 2), [a.id, false]);
  click({ action: 'hud-q', qid: b.id }); s.flush();
  key('Enter');
  assert.deepEqual(calls.pop().slice(0, 2), [b.id, true]);
});

test('真实数据映射后，正文和收件人一致才出现审批按钮，打码选择随按钮保留', async () => {
  const { s, sent } = await live([row('one'), row('two', { band: 'b-two', to: { agent: 'codex', loft: 'local', session: 'other' } })]);
  for (const q of s.state.Q) {
    const task = s.state.T.find(t => t.id === q.band);
    const render = changes => String(decideHTML(s.state, { ...task, ...changes }, q));
    assert.match(render({}), /data-mask="1"/);
    assert.ok(!render({}).includes(token));
    assert.equal(render({ body: '另一件' }), '');
    assert.equal(render({ state: 'home' }), '');
    assert.equal(render({ to: s.state.T.find(t => t.id !== q.band).to }), '');
  }
  s.state.settings.secrets = 'mask';
  await s.qDo('one', true, { raw: true });
  s.state.settings.secrets = 'off';
  await s.qDo('two', true, { mask: true });
  assert.deepEqual(sent.map(([, body]) => body.action), ['release_masked', 'release_masked']);
});
