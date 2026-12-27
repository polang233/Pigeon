import test from 'node:test';
import assert from 'node:assert/strict';
import { connectLive } from '../src/backend/live.js';
import { mapLive, mergeNote, mergeRun } from '../src/backend/adapt.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { listen } from '../src/actions.js';
import { setLang } from '../src/i18n.js';
import { NOW } from './helpers.mjs';

globalThis.matchMedia = () => ({ matches: false });
const { initTasks, readCommand, taskResultHTML } = await import('../src/views/tasks.js');
const { cardHTML } = await import('../src/views/timeline.js');
const band = 'b-0123456789', run = 'pg-abc123', from = { agent: 'you' }, to = { agent: 'codex', session: 'closed' };
const changes = { state: 'ok', files: [{ path: 'src/a<b>.js', kind: 'modified', preexisting: true }], concurrent: [run], truncated: false };
const note = { band, state: 'home', from, to, answer_preview: '简短回信', updated: NOW, created: NOW - 100, changes };
const meta = { id: run, status: 'done', summary: '结果', started: NOW - 500, updated: NOW, changes: { ...changes, concurrent: [] } };
const result = (id, accepted, updated) => ({ id, ok: true, review: { accepted, updated } });

test('任务的回信、变更、验收独立合并，旧进度可以补充变更但不能覆盖新验收', () => {
  const undone = result(band, false, NOW + 25).review;
  const a = mergeNote(null, { ...note, changes: undefined, review: undone }, NOW);
  const b = mergeNote(a, { ...note, updated: NOW - 5, review: result(band, true, NOW).review }, NOW);
  assert.deepEqual(b.changes, changes);
  assert.deepEqual(b.review, undone);
  const r = mergeRun({ ...meta, review: undone }, { phase: 'files', files: ['/fake/a'] }, NOW);
  const { T } = mapLive({ notes: [b], runs: [r] }, NOW);
  assert.equal(T.length, 2);
  for (const task of T) {
    assert.deepEqual(task.review, undone);
    assert.equal(task.state, 'home');
    assert.deepEqual(task.changes.files, changes.files);
  }
});

test('接回指令只接受任务编号，安全引用绝对路径，路径不可用时退回 pigeon read', () => {
  assert.equal(readCommand(band), `pigeon read ${band}`);
  assert.equal(readCommand(run, "relative/pigeon.mjs"), `pigeon read ${run}`);
  assert.equal(readCommand(run, '/bad\npath'), `pigeon read ${run}`);
  assert.equal(readCommand(run, "/It's $HOME (demo)/pigeon.mjs"), "node '/It'\\''s $HOME (demo)/pigeon.mjs' read pg-abc123");
  for (const id of ['pg-123456;echo', 'b-123', 'pg-abc123\n', 't-demo']) assert.equal(readCommand(id), '');
});

test('演示只验收有回信的任务，不改任务状态', () => {
  const store = createStore(createMock(NOW), {}, { clock: () => NOW });
  assert.equal(store.state.T.find(x => x.id === 't-7e3a').changes.files.length, 2);
  assert.deepEqual(store.state.T.find(x => x.id === 't-5c11').changes.files, []);
  const task = store.state.T.find(x => x.state === 'home' && x.reply);
  assert.equal(store.reviewTask(task.id, true).review.accepted, true);
  assert.equal(store.reviewTask(task.id, false).review.accepted, false);
  assert.equal(task.state, 'home');
  assert.equal(store.reviewTask(store.state.T.find(x => !x.reply).id, true), null);
});

test('两处详情共用变更归属提示和人工验收，已关闭的对话也能复制指令与回信', async ctx => {
  const state = mapLive({ notes: [note], runs: [meta], setup: { pigeonScript: '/Pigeon App/pigeon.mjs' } }, NOW);
  const task = state.T.find(x => x.id === band);
  state.FULL = { [band]: { answer: '完整回信\n第二行' } };
  const render = overrides => String(taskResultHTML({ ...task, ...overrides }));
  const clicks = {}, copied = [], reviews = [];
  initTasks({ state, reviewTask: (...args) => reviews.push(args) });
  listen({ addEventListener(name, fn) { clicks[name] = fn; } });
  const click = (action, accept) => clicks.click({ target: { closest: () => ({ dataset: { action, id: band, accept } }) } });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  ctx.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator;
    delete globalThis.document;
    setLang('zh-Hans');
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { async writeText(v) { copied.push(v); } } } });
  globalThis.document = { createElement: () => ({}), querySelector: () => ({ replaceChildren() {}, classList: { toggle() {}, add() {}, remove() {} } }) };
  ctx.mock.method(globalThis, 'setTimeout', () => 0);
  const html = render();
  for (const text of ['标为已验收', '复制接回指令', '复制回信', 'src/a&lt;b&gt;.js', '开始前已有改动', run, '归属不确定']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /src\/a<b>/);
  assert.match(render({ review: { accepted: true } }), /已验收.*撤销验收/s);
  const lead = { by: 'lead', agent: 'codex', accepted: true };
  const returned = { ...lead, accepted: false, reason: '补 <回归> 测试' };
  const timeline = review => String(cardHTML(state, { reply: true, back: true, before: [], after: [], from: 1, to: 0,
    row: { task: { ...task, review }, status: 'ok', id: band, chain: band,
      from: state.S.find(s => s.id === task.from) || { id: 'you', agent: 'you', dev: state.home },
      to: state.S.find(s => s.id === task.to) } }, {}));
  assert.match(render({ review: lead }), /Codex 已验收/);
  assert.match(timeline(lead), /Codex 已验收/);
  assert.match(render({ review: returned }), /已退回.*补 &lt;回归&gt; 测试.*标为已验收/s);
  assert.match(timeline(returned), /补 &lt;回归&gt; 测试.*已退回/s);
  assert.match(render({ changes: undefined }), /没有可用的变更记录/);
  assert.match(render({ changes: { ...changes, state: 'unavailable', files: [] } }), /没有可用的变更记录/);
  assert.match(render({ changes: { ...changes, files: [] } }), /未检测到文件变更/);
  const partial = render({ changes: { ...changes, state: 'partial', files: [] } });
  assert.match(partial, /只检查了部分文件/);
  assert.doesNotMatch(partial, /未检测到/);
  assert.match(render({ changes: { ...changes, truncated: true } }), /前面一部分/);
  assert.doesNotMatch(render({ state: 'failed' }), /review-task/);
  assert.doesNotMatch(render({ id: 'b-1111111111', reply: '' }), /review-task/);
  click('review-task', 'yes'); click('review-task', 'no');
  assert.deepEqual(reviews, [[band, true], [band, false]]);
  click('copy-read'); click('copy-reply');
  await Promise.resolve();
  assert.deepEqual(copied, [`node '/Pigeon App/pigeon.mjs' read ${band}`, `${band}\n完整回信\n第二行`]);
  delete state.FULL[band];
  assert.match(render(), /复制回信摘要/);
  setLang('zh-Hant'); assert.match(render(), /標為已驗收/);
  setLang('en'); assert.match(render(), /1 file changed during this task/);
});

test('应用只通过验收接口写入，插件事件和旧快照不能伪造或回滚验收，保存失败保留原状', async ctx => {
  let events, reject = false, stamp = NOW;
  const sent = [], pending = [];
  const routes = {
    '/api/lofts': { lofts: [] }, '/api/settings': { dispatch: { seeded: 99 } }, '/api/detect': {},
    '/api/notes': { notes: [note] }, '/api/runs': { runs: [meta] }, '/api/queue': { items: [] },
  };
  globalThis.document = { addEventListener() {}, activeElement: null };
  globalThis.EventSource = class { constructor() { events = this; } };
  ctx.after(() => { delete globalThis.EventSource; delete globalThis.document; });
  ctx.mock.method(globalThis, 'setInterval', () => 0);
  ctx.mock.method(globalThis, 'setTimeout', (fn, ms) => { if (ms <= 200) pending.push(fn); return 1; });
  ctx.mock.method(globalThis, 'fetch', async (path, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      sent.push([path, body]);
      if (reject) return { ok: false, status: 409, json: async () => ({ ok: false, error: '保存失败' }) };
      return { ok: true, json: async () => result(path.split('/')[3], body.accepted, ++stamp) };
    }
    return { ok: true, json: async () => structuredClone(routes[path] || {}) };
  });
  const { data, backend } = await connectLive(routes['/api/lofts']);
  const store = createStore(data, {}, { backend });
  const task = id => store.state.T.find(x => x.id === id);
  const push = message => events.onmessage({ data: JSON.stringify(message) });
  const flush = async () => {
    while (pending.length) pending.shift()();
    await new Promise(resolve => setImmediate(resolve));
    while (pending.length) pending.shift()();
  };
  const lead = { ...result(band, false, NOW).review, by: 'lead', agent: 'codex', reason: '补测试' };
  push({ type: 'taskReview', result: { id: band, ok: true, review: lead } });
  await flush();
  assert.deepEqual(task(band).review, lead);
  for (const id of [band, run]) {
    await store.reviewTask(id, true);
    assert.deepEqual(sent.at(-1), [`/api/tasks/${id}/review`, { accepted: true }]);
    assert.equal(task(id).review.accepted, true);
    assert.equal(task(id).state, 'home');
    await store.reviewTask(id, false);
    assert.equal(task(id).review.accepted, false);
  }
  const fake = result(band, true, NOW + 500).review;
  push({ type: 'taskReview', result: { id: band, ok: true, review: { ...fake, by: 'lead', agent: 'codex' } } });
  push({ type: 'hook', payload: { hook_event_name: 'PigeonNote', band, state: 'home', review: fake, changes } });
  push({ type: 'hook', payload: { hook_event_name: 'PigeonRun', task_id: run, phase: 'end', status: 'done', review: fake } });
  routes['/api/runs'].runs[0] = { ...meta, review: result(run, true, NOW).review, changes: { ...changes, truncated: true } };
  await flush();
  assert.equal(task(band).review.accepted, false);
  assert.equal(task(run).review.accepted, false);
  assert.equal(task(run).changes.truncated, true);
  push({ type: 'taskReview', result: result(run, true, NOW + 10) });
  await flush();
  assert.equal(task(run).review.accepted, true);
  reject = true;
  await assert.rejects(store.reviewTask(run, false), /保存失败/);
  assert.equal(task(run).review.accepted, true);
});
