// 管住派出去的活：已停止（stopped）这个状态在页面各处认得、和失败分开；停下、重发（读盘上的原文）在演示和应用模式下都能点；
// 超时、停下时 pigeon run 记下的最后几步带到任务上。
import test from './live-case.mjs';
import assert from 'node:assert/strict';
import { mapLive, mergeNote, mergeRun, canMove } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { timelineOf } from '../src/core/timeline.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { TS, tsOf } from '../src/core/labels.js';
import { canStop } from '../src/views/tasks.js';
import { NOW } from './helpers.mjs';

const ME = { loft: 'local', agent: 'claude', session: 'cl-1' };
const TO = { loft: 'local', agent: 'codex', session: 'th-1' };

test('纸条：stopped 是收尾的状态，不再往回走，也不会被补成已回信', () => {
  assert.equal(canMove('flying', 'stopped'), true);
  assert.equal(canMove('stopped', 'home'), false);
  assert.equal(canMove('stopped', 'flying'), false);
  const a = mergeNote(null, { band: 'b-1', state: 'flying', from: ME, to: TO, ts: NOW }, NOW);
  const b = mergeNote(a, { band: 'b-1', state: 'stopped', error: '已经停下 Codex 的进程', ts: NOW + 1 }, NOW + 1);
  assert.equal(b.state, 'stopped');
  assert.equal(mergeNote(b, { band: 'b-1', state: 'home', ts: NOW + 2 }, NOW + 2).state, 'stopped');
  assert.notEqual(TS.stopped[1], TS.failed[1], '已停止和失败颜色不同');
});

test('派活记录：停下的记成 stopped，不算 failed；最后几步、重发关系带到任务上', () => {
  const r0 = mergeRun(null, { phase: 'start', task_id: 'pg-a1b2c3', title: '挂着', kind: 'code', retry_of: 'pg-old001', ts: NOW }, NOW);
  const r1 = mergeRun(r0, { phase: 'end', task_id: 'pg-a1b2c3', status: 'stopped', summary: '已停止（做了 2 分钟）：最后在做 跑 npm run dev', last_steps: [{ k: 'cmd', text: 'npm run dev' }, { k: 'edit', text: 'src/app.js' }] }, NOW + 1000);
  assert.equal(r1.status, 'stopped');
  assert.deepEqual(r1.steps, [{ k: 'cmd', text: 'npm run dev' }, { k: 'edit', text: 'src/app.js' }]);
  assert.equal(mergeRun(r0, { phase: 'end', task_id: 'pg-a1b2c3', status: 'weird' }, NOW).status, 'failed');
  const st = mapLive({ lofts: { lofts: [] }, settings: {}, notes: [], runs: [{ ...r1, retryable: true }] }, NOW + 2000);
  const t = st.T.find(x => x.id === 'pg-a1b2c3');
  assert.equal(t.state, 'stopped');
  assert.equal(t.retry_of, 'pg-old001');
  assert.equal(t.retryable, true);
  assert.equal(t.steps.length, 2);
  assert.match(t.reply, /最后在做/);
  // 纸条也一样认得
  const n = mapLive({ lofts: { lofts: [] }, settings: {}, notes: [{ band: 'b-9', kind: 'send', state: 'stopped', from: ME, to: TO, created: NOW - 5000, updated: NOW - 1000, retryable: true }] }, NOW);
  assert.equal(n.T.find(x => x.id === 'b-9').state, 'stopped');
});

test('停了却查不到进程：叫无法确认，能再停、不能重发，确认后改成已停止', () => {
  const note = (state, extra, at) => ({ band: 'b-1', kind: 'new', state, from: ME, to: TO, created: NOW, updated: at, ...extra });
  const a = mergeNote(null, note('flying', {}, NOW), NOW);
  const seen = mergeNote(a, note('stopped', {}, NOW + 1), NOW + 1);
  const b = mergeNote(seen, note('lost', { stop_unconfirmed: true, error: '无法确认' }, NOW + 2), NOW + 2);
  assert.equal(b.state, 'lost');
  const show = (notes, runs = []) => mapLive({ lofts: { lofts: [] }, settings: {}, notes, runs }, NOW + 10).T[0];
  const task = show([{ ...b, retryable: true }]);
  assert.equal(tsOf(task)[0], '无法确认');
  assert.equal(task.error, '无法确认');
  assert.equal(task.retryable, undefined);
  assert.equal(canStop(task), true);
  const c = mergeNote(b, note('stopped', { error: '已经停下' }, NOW + 3), NOW + 3);
  assert.equal(c.state, 'stopped');
  assert.equal(c.stop_unconfirmed, undefined);
  assert.equal(mergeNote(c, note('lost', { stop_unconfirmed: true }, NOW + 2), NOW + 4).state, 'stopped', '迟到的旧消息不改回去');
  const plain = mergeNote(a, note('lost', {}, NOW + 1), NOW + 1);
  assert.equal(mergeNote(plain, note('stopped', {}, NOW + 2), NOW + 2).state, 'lost', '普通的没回音不变');
  const run = mergeRun({ id: 'pg-a1b2c3', status: 'running', started: NOW, updated: NOW }, { phase: 'end', task_id: 'pg-a1b2c3', status: 'unconfirmed', summary: '查不到' }, NOW + 1);
  const rt = show([], [{ ...run, retryable: true }]);
  assert.equal(tsOf(rt)[0], '无法确认');
  assert.equal(rt.error, '查不到');
  assert.equal(rt.retryable, undefined);
  assert.equal(canStop(rt), true);
});

test('时间线：停下的单独一种（stop），有执行段，和失败、没回音分开', () => {
  const S = [{ id: 'cl', agent: 'claude', dev: 'local' }, { id: 'cx', agent: 'codex', dev: 'local' }];
  const T = [{ id: 'b', from: 'cl', to: 'cx', state: 'stopped' }, { id: 'a', from: 'cl', to: 'cx', state: 'failed' }];
  const tl = timelineOf({ S, T, home: 'local' }, { tasks: T.map(t => t.id) }, { now: NOW });
  const st = Object.fromEntries(tl.rows.map(r => [r.id, r.status]));
  assert.equal(st.b, 'stop');
  assert.equal(st.a, 'fail');
  assert.ok(tl.edges.some(e => e.id === 'b' && e.kind === 'work' && e.status === 'stop'));
  assert.equal(tl.running, 0);
});

test('演示：进行中的能停下，停了记成已停止，能重发', () => {
  const s = createStore(createMock(NOW), {}, { clock: () => NOW }), st = s.state;
  const going = st.T.find(t => ['flying', 'delivered'].includes(t.state));
  assert.ok(going, '示例数据里有在做的活');
  const r = s.stopTask(going.id);
  assert.equal(r.ok, true);
  assert.equal(going.state, 'stopped');
  assert.match(going.error, /停下/);
  assert.equal(s.stopTask(going.id), null, '已经停了的不再停');
  const again = s.retryTask(going.id);
  assert.equal(again.task.retry_of, going.id);
});

/* ---------- 应用模式：没有浏览器，fetch、EventSource、document 换成假的 ---------- */
async function boot(routes) {
  const sent = [];
  globalThis.fetch = async (path, o = {}) => {
    const body = o.body ? JSON.parse(o.body) : undefined;
    sent.push({ path, method: o.method || 'GET', body });
    let v = routes[path];
    if (typeof v === 'function') v = await v(body);
    if (v === undefined) return { ok: false, status: 404, json: async () => ({ error: '没有' }) };
    return { ok: true, status: 200, json: async () => structuredClone(v) };
  };
  globalThis.document = { addEventListener() {}, activeElement: null, hidden: false };
  globalThis.EventSource = class { constructor() { this.readyState = 1; } close() {} };
  const { data, backend } = await connectLive(routes['/api/lofts']);
  const s = createStore(data, {}, { backend });
  return { s, st: s.state, sent };
}

test('应用模式：停下走 /api/notes|runs/<编号>/stop，先照回的改上；run 的重发走 /api/runs/<编号>/resend', async () => {
  const now = Date.now();
  const routes = {
    '/api/lofts': { version: 1, updated: now, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [{ id: 'th-1', agent: 'codex', title: '本机' }] }] },
    '/api/settings': { lead: { kind: 'you' }, dispatch: { seeded: 99 } },
    '/api/notes': { notes: [{ band: 'b-1', kind: 'send', state: 'flying', from: { loft: 'local', agent: 'you', session: '' }, to: TO, preview: '跑测试', created: now - 9000, updated: now - 1000 }] },
    '/api/runs': { runs: [{ id: 'pg-run001', title: '改颜色', kind: 'code', status: 'running', started: now - 9000, updated: now - 1000, retryable: true }] },
    '/api/queue': { items: [] },
    '/api/notes/b-1/stop': { ok: true, id: 'b-1', state: 'stopped', outcome: 'queued_codex', detail: '消息已经排进 Codex 的队列，Pigeon 撤不回' },
    '/api/runs/pg-run001/stop': { ok: true, id: 'pg-run001', status: 'stopped', summary: '已停止（做了 9 秒）：最后在做 跑 npm test' },
    '/api/runs/pg-run001/resend': { ok: true, id: 'pg-run002', retry_of: 'pg-run001', state: 'running' },
  };
  const { s, st, sent } = await boot(routes);
  const r1 = await s.stopTask('b-1');
  assert.match(r1.detail, /撤不回/);
  assert.equal(st.T.find(t => t.id === 'b-1').state, 'stopped');
  const r2 = await s.stopTask('pg-run001');
  assert.equal(r2.ok, true);
  const run = st.T.find(t => t.id === 'pg-run001');
  assert.equal(run.state, 'stopped');
  assert.ok(sent.some(x => x.path === '/api/runs/pg-run001/stop' && x.method === 'POST'));
  const re = await s.retryTask('pg-run001');
  assert.equal(re.task.id, 'pg-run002');
  assert.ok(sent.some(x => x.path === '/api/runs/pg-run001/resend' && x.method === 'POST'));
  assert.equal(st.ui.tasks.open, 'pg-run002');
});
