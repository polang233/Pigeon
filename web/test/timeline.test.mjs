import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineOf, timelineGraph } from '../src/core/timeline.js';
import { connectLive } from '../src/backend/live.js';
import { mapLive, mergeNote, mergeRun } from '../src/backend/adapt.js';
import { channelsOf, streamOf } from '../src/core/channels.js';
import { createMock } from '../src/data/mock.js';

const NOW = new Date(2026, 11, 13, 12).getTime();
const S = [
  { id: 'cl', agent: 'claude', dev: 'local' },
  { id: 'cx', agent: 'codex', dev: 'local' },
  { id: 'remote', agent: 'codex', dev: 'win' },
  { id: 'cx2', agent: 'codex', dev: 'local' },
  { id: 'ag', agent: 'antigravity', dev: 'local' },
  { id: 'custom', agent: 'x-example', dev: 'local' },
];
const task = (id, from, to, state, fields) => ({ id, from, to, state, ...fields });
function build(...oldestFirst) {
  const T = [...oldestFirst].reverse();
  return timelineOf({ S, T, home: 'local' }, { tasks: T.map(t => t.id) }, { now: NOW });
}
const routes = tl => tl.edges.filter(e => e.kind !== 'work').map(e => [e.kind, e.from.agent, e.to.agent]);
const phase = (id, rows) => rows.find(r => r.id === id).status;

test('一次往返用两条弯线，回信没有缓存正文也能画出来', () => {
  const graph = build(task('start', 'you', 'cl', 'home'));
  assert.deepEqual(graph.lanes.map(l => l.agent), ['you', 'claude']);
  assert.deepEqual(routes(graph), [['dispatch', 'you', 'claude'], ['reply', 'claude', 'you']]);
  assert.deepEqual(graph.edges.map(e => e.color), ['you', 'claude', 'claude']);
});

test('接力回到链首，两次交接和一条回信，不给前两棒重复画回信', () => {
  const graph = build(task('start', 'cl', 'cx', 'home', { reply: '已交接' }),
    task('handoff', 'cx', 'ag', 'home', { reply_to: 'start', kind: '回信' }),
    task('final', 'ag', 'cl', 'home', { reply_to: 'handoff', kind: '回信' }));
  assert.deepEqual(graph.rows.map(r => [r.id, r.status, r.chain]), [
    ['start', 'relay', 'start'], ['handoff', 'ok', 'start'], ['final', 'ok', 'start'],
  ]);
  assert.deepEqual(routes(graph), [
    ['dispatch', 'claude', 'codex'], ['relay', 'codex', 'antigravity'], ['reply', 'antigravity', 'claude'],
  ]);
  assert.deepEqual(graph.edges.filter(e => ['relay', 'reply'].includes(e.kind)).map(e => e.from.row), ['start', 'handoff']);
});

test('末棒可以指向链首，只有 chain 的实时更新也能按实际端点接上', () => {
  for (const reply_to of [undefined, 'start']) {
    const graph = build(task('start', 'cl', 'cx', 'home', { chain: 'start' }),
      task('handoff', 'cx', 'ag', 'home', { chain: 'start' }),
      task('final', 'ag', 'cl', 'home', { chain: 'start', reply_to }));
    assert.deepEqual(routes(graph), [
      ['dispatch', 'claude', 'codex'], ['relay', 'codex', 'antigravity'], ['reply', 'antigravity', 'claude'],
    ]);
    assert.equal(graph.edges.find(e => e.kind === 'reply').from.row, 'handoff');
  }
});

test('同时执行的任务各自延伸到现在，等确认和暂停的任务没有运行段', () => {
  const graph = build(task('first', 'cl', 'cx', 'flying'), task('second', 'cl', 'ag', 'delivered'),
    task('asking', 'cl', 'remote', 'asking'), task('held', 'cl', 'cx', 'queued', { paused: true }));
  assert.deepEqual(graph.rows.map(r => r.id), ['first', 'second', 'asking', 'held']);
  assert.deepEqual(graph.edges.filter(e => e.kind === 'work').map(e => [e.id, e.to.agent, e.to.port]),
    [['first', 'codex', 'now'], ['second', 'antigravity', 'now']]);
  assert.equal(graph.running, 2);
});

test('同一种 agent 的多台设备与多个对话共用泳道，同泳道并发分子轨', () => {
  const graph = build(task('local', 'cl', 'cx', 'flying'), task('remote', 'cl', 'remote', 'queued'),
    task('another', 'cl', 'cx2', 'delivered'), task('self', 'cx', 'remote', 'home'),
    task('external', 'you', 'custom', 'home'));
  assert.deepEqual(graph.lanes, [
    { agent: 'you', active: 0 }, { agent: 'claude', active: 0 }, { agent: 'codex', active: 3 }, { agent: 'x-example', active: 0 },
  ]);
  assert.deepEqual(graph.rows.slice(0, 3).map(r => [r.to.dev, r.track]), [['local', 0], ['win', 1], ['local', 1]]);
  assert.ok(routes(graph).some(([kind, from, to]) => kind === 'dispatch' && from === 'codex' && to === 'codex'));
});

test('失败、拦下、没回音都没有回信；重发加入原链但仍从实际发件人派出', () => {
  const graph = build(task('failed', 'cl', 'cx', 'failed'), task('refused', 'cl', 'remote', 'refused'),
    task('lost', 'cl', 'ag', 'lost'), task('retry', 'cl', 'cx', 'home', { retry_of: 'failed', chain: 'retry' }));
  assert.deepEqual(graph.rows.map(r => [r.status, r.chain]), [['fail', 'failed'], ['fail', 'refused'], ['lost', 'lost'], ['ok', 'failed']]);
  assert.deepEqual(graph.edges.filter(e => e.kind === 'reply').map(e => e.id), ['retry']);
  assert.equal(graph.edges.find(e => e.id === 'retry' && e.kind === 'dispatch').from.row, 'retry');
});

test('同 agent 的另一台设备和相邻任务不会凭时间凑成接力', () => {
  const graph = build(task('start', 'cl', 'cx', 'home', { chain: 'start' }),
    task('independent', 'cx', 'ag', 'home'),
    task('remote', 'remote', 'ag', 'home', { chain: 'start', reply_to: 'start' }));
  assert.equal(phase('start', graph.rows), 'ok');
  assert.equal(graph.rows.find(r => r.id === 'independent').chain, 'independent');
  assert.equal(graph.edges.filter(e => e.kind === 'relay').length, 0);
});

test('跨天或超过十条的顶部历史折叠，旧的进行中任务保持可见', () => {
  const recent = Array.from({ length: 11 }, (_, i) => task(`done-${i}`, 'cl', 'cx', 'home', { created: NOW - 60000 + i }));
  const older = task('yesterday', 'cl', 'cx', 'home', { created: NOW - 86400e3 });
  assert.deepEqual(build(older, ...recent).history.map(r => r.id), ['yesterday', 'done-0']);
  const live = task('live', 'cl', 'ag', 'flying', { created: NOW - 80000e3 });
  assert.deepEqual(build(older, live, ...recent).history.map(r => r.id), ['yesterday']);
});

test('实时纸条从合并到网页适配保留接力、回信和重发字段', () => {
  const cl = { agent: 'claude', session: 'cl' }, cx = { agent: 'codex', session: 'cx' };
  const make = (band, from, to, age, fields) => mergeNote(null, {
    band, from, to, state: 'home', created: NOW - age, updated: NOW - age + 100, ...fields,
  });
  const data = mapLive({ notes: [
    make('root', cl, cx, 3000),
    make('reply', cx, cl, 2000, { reply_to: 'root', chain: 'root' }),
    make('retry', cx, cl, 1000, { reply_to: 'root', retry_of: 'reply', chain: 'root' }),
  ] }, NOW);
  assert.deepEqual(data.T.map(row => [row.id, row.chain, row.reply_to, row.retry_of]), [
    ['retry', 'root', 'root', 'reply'], ['reply', 'root', 'root', undefined], ['root', 'root', undefined, undefined],
  ]);
  const graph = timelineOf(data, channelsOf(data)[0], { now: NOW });
  assert.deepEqual(graph.rows.map(r => r.chain), ['root', 'root', 'root']);
  assert.ok(!graph.edges.some(e => e.id === 'root' && e.kind === 'reply'));
});

test('pigeon 演示频道包含往返、三方接力、并行、失败和折叠历史', () => {
  const st = createMock(NOW), channel = channelsOf(st).find(ch => ch.id === 'c:mac/claude/s1');
  const graph = timelineOf(st, channel, { now: NOW });
  assert.equal(phase('t-tl-failed', graph.rows), 'fail');
  assert.deepEqual(routes({ edges: graph.edges.filter(e => e.chain === 't-tl-first') }), [
    ['dispatch', 'claude', 'codex'], ['relay', 'codex', 'antigravity'], ['relay', 'codex', 'dsh'],
    ['reply', 'antigravity', 'codex'], ['reply', 'dsh', 'codex'], ['reply', 'codex', 'claude'],
  ]);
  assert.deepEqual(routes({ edges: graph.edges.filter(e => e.chain === 't-tl-roundtrip') }), [
    ['dispatch', 'you', 'claude'], ['reply', 'claude', 'you'],
  ]);
  assert.ok(graph.running >= 2);
  assert.ok(graph.history.length > 0);
});

test('明确子任务逐层交回，父任务的回程接在子任务后面', () => {
  const graph = build(task('root', 'cl', 'cx', 'home'), task('child', 'cx', 'ag', 'home', { parent_id: 'root' }));
  assert.deepEqual(routes(graph), [
    ['dispatch', 'claude', 'codex'], ['relay', 'codex', 'antigravity'],
    ['reply', 'antigravity', 'codex'], ['reply', 'codex', 'claude'],
  ]);
  const replies = graph.edges.filter(e => e.kind === 'reply');
  assert.deepEqual(replies[1].from, replies[0].to);
  assert.equal(graph.rows[0].status, 'ok');
  assert.equal(graph.rows[1].previous, 'root');
  assert.equal(graph.rows[1].chain, 'root');
});

test('并行分支可指向同一会话，明确回信只抵掉对应的一条回程', () => {
  const graph = build(task('a', 'cl', 'cx', 'home'),
    task('b', 'cx', 'ag', 'home', { parent_id: 'a' }),
    task('c', 'cx', 'ag', 'home', { parent_id: 'a' }),
    task('back', 'ag', 'cx', 'home', { reply_to: 'b' }),
    task('last', 'cx', 'cl', 'home', { reply_to: 'a' }));
  assert.deepEqual(graph.rows.map(r => r.previous), [undefined, 'a', 'a', 'b', 'a']);
  const replies = graph.edges.filter(e => e.kind === 'reply');
  assert.deepEqual(replies.map(e => e.id).sort(), ['back', 'c', 'last']);
  assert.equal(replies.find(e => e.id === 'last').from.row, 'back');
});

test('同一会话接多件任务，缺少父编号时不猜，重发保留明确的父任务', () => {
  const graph = build(task('a', 'cl', 'cx', 'delivered', { chain: 'a' }),
    task('b', 'cl', 'cx', 'delivered', { chain: 'a' }),
    task('unknown', 'cx', 'ag', 'home', { chain: 'a' }),
    task('bad', 'cx', 'ag', 'failed', { parent_id: 'a' }),
    task('retry', 'cx', 'ag', 'home', { retry_of: 'bad' }),
    task('missing', 'cx', 'ag', 'home', { chain: 'a', parent_id: 'gone' }));
  assert.deepEqual(graph.rows.map(r => r.previous), [undefined, undefined, undefined, undefined, 'a', undefined]);
  assert.equal(graph.edges.find(e => e.id === 'retry' && e.kind === 'relay').from.row, 'a');
});

test('等确认、暂停、拒绝、失败都不会吞掉上一层的回程，子任务即使反向也不是回信', () => {
  for (const state of ['asking', 'queued', 'refused', 'failed', 'lost', 'stopped']) {
    const graph = build(task('p', 'cl', 'cx', 'home'),
      task('x', 'cx', 'cl', state, { reply_to: 'p', paused: state === 'queued' }),
      task('y', 'cx', 'ag', state, { parent_id: 'p', paused: state === 'queued' }));
    assert.deepEqual(graph.edges.filter(e => e.kind === 'reply').map(e => e.id), ['p']);
    assert.equal(phase('p', graph.rows), 'ok');
    assert.equal(graph.running, 0);
  }
  const graph = build(task('p', 'cl', 'cx', 'home'), task('x', 'cx', 'cl', 'home', { parent_id: 'p' }));
  assert.equal(graph.rows[1].kind, 'dispatch');
  assert.equal(graph.edges.filter(e => e.kind === 'reply').length, 2);
});

test('全是昨天的任务仍看得到最近十件，折叠边界保留跨天的整条回程', () => {
  const old = Array.from({ length: 12 }, (_, i) => task('old' + i, 'cl', 'cx', 'home', { created: NOW - 86400e3 + i }));
  assert.equal(build(...old).history.length, 2);
  const graph = build(...old, task('child', 'cx', 'ag', 'home', { created: NOW, parent_id: 'old10' }));
  assert.equal(graph.history.length, 10);
  assert.deepEqual(graph.edges.filter(e => e.chain === 'old10' && e.kind === 'reply').map(e => e.id), ['child', 'old10']);
});

test('真实纸条和 run 混合，事件与首次刷新画出相同的跨设备往返', async t => {
  const a = { agent: 'claude', session: 'a', cwd: '/p/one' };
  const b = { agent: 'minimax', session: 'b', loft: 'other', title: '拆分', cwd: 'D:\\one' };
  const agents = { agents: [{ id: 'minimax', name: 'MiniMax' }] };
  const note = { band: 'root', chain: 'root', from: a, to: b, created: NOW - 5000, state: 'home', updated: NOW };
  const run = { id: 'run', chain: 'root', parent_id: 'root', retry_of: 'old', from: b, cwd: '/p/one', thread: 'c',
    started: NOW - 4000, updated: NOW - 1000, ended: NOW - 1000, status: 'done', title: '测试' };
  const routes = { '/api/notes': { notes: [note] }, '/api/runs': { runs: [run] }, '/api/agents': agents };
  t.mock.method(globalThis, 'fetch', async path => ({ ok: true, json: async () => routes[path] || {} }));
  const { data } = await connectLive({ lofts: [] });
  let live = mergeRun(null, { phase: 'start', task_id: run.id, title: run.title, ts: run.started, cwd: run.cwd,
    from: b, chain: 'root', parent_id: 'root', retry_of: 'old' }, run.started);
  live = mergeRun(live, { phase: 'thread', thread_id: 'c' }, NOW - 3000);
  live = mergeRun(live, { phase: 'end', status: 'done' }, run.ended);
  const events = mapLive({ agents, notes: [mergeNote(null, note)], runs: [live] }, NOW);
  for (const st of [events, data]) {
    const ch = channelsOf(st).find(c => c.id === 'c:local/claude/a');
    const graph = timelineOf(st, ch, { now: NOW });
    assert.deepEqual(graph.rows.map(r => [r.id, r.from.dev, r.to.dev, r.chain]), [
      ['root', 'local', 'other', 'root'], ['run', 'other', 'local', 'root'],
    ]);
    assert.equal(graph.rows[1].task.retry_of, 'old');
    assert.deepEqual(routesOf(graph), ['claude-minimax', 'minimax-codex', 'codex-minimax', 'minimax-claude']);
  }
  function routesOf(graph) {
    return graph.edges.filter(e => e.kind !== 'work').map(e => e.from.agent + '-' + e.to.agent);
  }
});

test('同编号会话跨设备不误接，旧式接力在列表里仍是任务', () => {
  const a = { agent: 'claude', session: 'a' }, b = { agent: 'codex', session: 'b' }, c = { agent: 'deepseek', session: 'c' };
  const note = (band, from, to, n, more) => ({ band, from, to, created: NOW + n, updated: NOW + n, state: 'home', chain: 'root', ...more });
  const st = mapLive({ notes: [
    note('root', a, b, 0),
    note('other', { ...b, loft: 'win' }, c, 1, { parent_id: 'root' }),
    note('pass', b, c, 2, { reply_to: 'root' }),
    note('back', c, a, 3, { reply_to: 'pass' }),
  ] }, NOW);
  const ch = channelsOf(st)[0], graph = timelineOf(st, ch, { now: NOW });
  assert.deepEqual(graph.rows.map(r => r.previous), [undefined, undefined, 'root', 'pass']);
  assert.equal(graph.rows[1].from.dev, 'win');
  assert.deepEqual(streamOf(st, ch).map(m => [m.id, m.kind]), [
    ['root', 'task'], ['other', 'task'], ['pass', 'task'], ['back', 'reply'],
  ]);
});

test('较旧快照补齐纸条关系和目录，未提供 from 的旧 run 仍走原逻辑', () => {
  const from = { agent: 'antigravity', session: 'a' };
  const n = mergeNote(null, { band: 'child', from, state: 'home', updated: NOW });
  const merged = mergeNote(n, { band: 'child', from: { ...from, cwd: '/demo' }, state: 'flying',
    parent_id: 'p', chain: 'p', updated: NOW - 1000 });
  assert.deepEqual([merged.state, merged.chain, merged.parent_id, merged.from.cwd], ['home', 'p', 'p', '/demo']);
  const st = mapLive({ runs: [{ id: 'old', started: NOW, status: 'running' }] }, NOW);
  assert.equal(st.S.find(s => s.id === st.T[0].from).agent, 'claude');
});

test('等确认的转派先到队列或先到纸条都只算一次，发件人未知也能展示', () => {
  const from = { agent: 'unknown', cwd: '/demo' }, to = { agent: 'codex', cwd: '/demo' };
  const queue = [{ id: 'q', band: 'pending', kind: 'relay', from, to, created: NOW }];
  const note = { band: 'pending', from, to, state: 'asking', created: NOW, updated: NOW };
  for (const notes of [[], [note]]) {
    const st = mapLive({ notes, queue }, NOW);
    const ch = channelsOf(st)[0], graph = timelineOf(st, ch, { now: NOW });
    assert.deepEqual([ch.waiting, graph.running, graph.rows.length], [1, 0, 1]);
    assert.equal(graph.rows[0].from.agent, 'unknown');
    assert.equal(graph.rows[0].status, 'ask');
  }
});

test('同一条对话派到两个目录也在一个频道，显式回信不重复算预览', () => {
  const a = { agent: 'claude', session: 'a', cwd: '/first' };
  const b = { agent: 'codex', session: 'b', cwd: '/first' };
  const notes = [
    { band: 'p', from: a, to: b, answer_preview: '结果' },
    { band: 'r', from: b, to: a, reply_to: 'p' },
    { band: 'another', from: a, to: { ...b, cwd: '/second' } },
  ].map((n, i) => ({ ...n, state: 'home', created: NOW + i, updated: NOW + i }));
  const st = mapLive({ notes }, NOW), ch = channelsOf(st).find(c => c.tasks.length);
  assert.equal(ch.id, 'c:local/claude/a');
  assert.deepEqual(streamOf(st, ch).map(m => m.id), ['p', 'r', 'another']);
});

test('接力在子目录里执行也留在主任务的频道', () => {
  const from = { agent: 'claude', session: 'cl', cwd: '/workspace/book' };
  const to = { agent: 'codex', session: 'cx', cwd: '/workspace/book' };
  const worker = { agent: 'antigravity', session: 'ag', cwd: '/workspace/book/.local/brief' };
  const st = mapLive({ notes: [
    { band: 'start', from, to, state: 'home', created: NOW - 10, updated: NOW },
    { band: 'child', parent_id: 'start', chain: 'start', from: to, to: worker, state: 'home', created: NOW - 5, updated: NOW },
  ] }, NOW);
  const channel = channelsOf(st).find(c => c.tasks.length);
  assert.equal(channel.project.name, 'book');
  assert.deepEqual(channel.tasks, ['child', 'start']);
  assert.equal(st.T[0].toCwd, worker.cwd);
  assert.deepEqual(routes(timelineOf(st, channel)), [
    ['dispatch', 'claude', 'codex'], ['relay', 'codex', 'antigravity'],
    ['reply', 'antigravity', 'codex'], ['reply', 'codex', 'claude'],
  ]);
});

test('图按实际交接时间分叉、汇合，两件并行在父线两边各走一列', () => {
  const at = (start, end, parent_id) => ({ created: NOW + start, ended: NOW + end, parent_id });
  const model = build(task('a', 'cl', 'cx', 'home', at(0, 12)),
    task('b', 'cx', 'ag', 'home', at(2, 9, 'a')),
    task('c', 'cx', 'ag', 'home', at(3, 8, 'a')),
    task('d', 'cx', 'remote', 'home', at(10, 11, 'a')));
  const graph = timelineGraph(model);
  assert.deepEqual(graph.events.map(e => [e.row.id, e.reply, e.seq - NOW, e.from, e.to]), [
    ['a', false, 0, 0, 1], ['b', false, 2, 1, 2], ['c', false, 3, 1, 0],
    ['c', true, 8, 0, 1], ['b', true, 9, 2, 1],
    ['d', false, 10, 1, 2], ['d', true, 11, 2, 1], ['a', true, 12, 1, 0],
  ]);
  assert.equal(graph.width, 2);
  assert.deepEqual(graph.live, []);
});

test('图中跨层回到链首和原路逐层交回有别，显式回信不再生成第二条回程', () => {
  const a = task('a', 'cl', 'cx', 'home'), b = task('b', 'cx', 'ag', 'home', { reply_to: 'a' });
  const c = task('c', 'ag', 'cl', 'home', { reply_to: 'b' });
  const chain = timelineGraph(build(a, b, c));
  assert.deepEqual(chain.events.map(e => [e.row.id, e.reply, e.source, e.target]), [
    ['a', false, undefined, 'a'], ['b', false, 'a', 'b'], ['c', true, 'b', undefined],
  ]);
  assert.equal(chain.events[2].to, chain.events[0].from);
  const nested = timelineGraph(build(a,
    task('sub', 'cx', 'ag', 'home', { parent_id: 'a' }),
    task('leaf', 'ag', 'cx2', 'home', { parent_id: 'sub' }),
    task('back', 'cx2', 'ag', 'home', { reply_to: 'leaf' })));
  assert.deepEqual(nested.events.filter(e => e.reply).map(e => [e.row.id, e.source, e.target]), [
    ['back', 'leaf', 'sub'], ['sub', 'sub', 'a'], ['a', 'a', undefined],
  ]);
});

test('图中延续在途任务，等待和失败只标出尝试的位置，留言不打断在途的线', () => {
  const graph = timelineGraph(build(
    task('a', 'cl', 'cx', 'delivered'),
    task('b', 'cx', 'ag', 'asking', { parent_id: 'a' }),
    task('c', 'cx', 'ag', 'queued', { parent_id: 'a', paused: true }),
    task('d', 'cx', 'ag', 'failed', { parent_id: 'a' }),
    task('retry', 'cx', 'ag', 'flying', { retry_of: 'd' }),
    task('e', 'cl', 'cx', 'stopped'),
  ), { notes: [{ id: 'note', seq: 4.5 }] });
  assert.deepEqual(graph.events.filter(e => e.reply), []);
  assert.deepEqual(graph.events.slice(1, 4).map(e => [e.source, e.after.length]), [['a', 1], ['a', 1], ['a', 1]]);
  assert.equal(graph.events[4].note.id, 'note');
  assert.deepEqual(graph.events[4].before.map(t => t.row.id), ['a']);
  assert.deepEqual(graph.live.map(t => t.row.id), ['a', 'retry']);
  assert.equal(graph.events.at(-1).source, undefined);
});

test('图不按相邻会话猜交接，跨频道仅显示当前记录，独立并发不会叠在同一列', () => {
  const a = task('first', 'cl', 'cx', 'flying'), b = task('next', 'cx', 'ag', 'home');
  const graph = timelineGraph(build(a, b));
  assert.equal(graph.events[1].source, undefined);
  assert.ok(graph.events[1].from > graph.events[0].to);
  assert.deepEqual(graph.events[1].after.map(t => t.column), [1, 2]);
  const separate = timelineOf({ S, T: [{ ...b, parent_id: 'first' }, a], home: 'local' }, { tasks: ['next'] });
  const local = timelineGraph(separate);
  assert.deepEqual(local.events.map(e => [e.from, e.to]), [[0, 1], [1, 0]]);
});

test('长历史只对可见任务铺图，并发超过列宽时保留所有节点和原始交接关系', () => {
  const old = Array.from({ length: 1500 }, (_, i) => task('done-' + i, 'cl', 'cx', 'home'));
  const model = build(...old);
  assert.equal(timelineGraph(model).events.length, 20);
  const full = timelineGraph(model, { expanded: true });
  assert.equal(full.events.length, 3000);
  assert.equal(full.width, 1);
  const many = build(...Array.from({ length: 32 }, (_, i) => task('run-' + i, 'cl', 'cx', 'delivered')));
  const graph = timelineGraph(many);
  assert.equal(graph.events.length, many.running);
  assert.ok(graph.events.some(e => e.detached));
  for (const e of graph.events) {
    const columns = e.before.map(tr => tr.column);
    assert.equal(new Set(columns).size, columns.length);
    assert.ok(e.from >= 0 && e.to <= 6);
    assert.ok(!columns.includes(e.to));
  }
  assert.equal(many.edges.filter(e => e.to.port === 'now').length, 32);
});

test('同毫秒的显式末棒排在子任务回程之后，最后一个汇合点不会继续出线', () => {
  const model = build(
    task('parent', 'cl', 'cx', 'home', { created: NOW }),
    task('child', 'cx', 'ag', 'home', { created: NOW + 1, ended: NOW + 2, parent_id: 'parent' }),
    task('reply', 'cx', 'cl', 'home', { created: NOW + 2, reply_to: 'parent' }));
  assert.deepEqual(timelineGraph(model).events.map(e => [e.row.id, e.after.length]), [
    ['parent', 1], ['child', 2], ['child', 1], ['reply', 0],
  ]);
});

test('已经放行但还暂停着，纸条和队列的暂停标记都不再算等确认', () => {
  const T = [task('a', 'cl', 'cx', 'asking', { paused: true }), task('b', 'cl', 'ag', 'asking')];
  const model = timelineOf({ S, T, home: 'local', Q: [{ band: 'b', paused: true }] }, { tasks: ['a', 'b'] });
  assert.deepEqual(model.rows.map(r => r.status), ['held', 'held']);
  assert.equal(model.running, 0);
  assert.deepEqual(timelineGraph(model).live, []);
});

test('频道还有独立任务时，双指挥示例的两个分支都连上父任务，复审有清楚的回程', () => {
  const st = createMock(NOW, {workspace:true});
  const c = channelsOf(st).find(c => c.tasks.includes('t-brief'));
  assert.ok(c);
  const model = timelineOf(st, c);
  const graph = timelineGraph(model);
  const chain = graph.events.filter(e => e.row?.id?.startsWith('t-brief'));
  assert.equal(chain.length,4);
  const [root, visual, review, reply] = chain;
  assert.ok(chain.every(e => !e.detached));
  assert.equal(root.to,visual.from);
  assert.equal(root.to,review.from);
  assert.notEqual(review.to,visual.to);
  assert.equal(reply.from,review.to);
  assert.equal(reply.to,root.to);
  assert.ok(reply.back);
  assert.equal(graph.live.length,model.running);
});

test('导出频道里两项复查并行交回，后续测试独立进行，其他项目不串入', () => {
  const st = createMock(NOW, { workspace: true, example: 'export' });
  assert.equal(st.settings.palette, 'classic');
  assert.equal(st.Q.length, 0);
  const channels = channelsOf(st).filter(c => c.tasks.length);
  assert.deepEqual(channels.map(c => c.name), ['导出筛选后的账单', 'site', 'pigeon']);
  assert.equal(channels[0].project.name, 'ledger');
  const graph = timelineGraph(timelineOf(st, channels[0]));
  assert.deepEqual(graph.events.map(e => [e.row.id, e.from, e.to]), [
    ['csv', 0, 1], ['csv-review', 1, 2], ['csv-format', 1, 0],
    ['csv-format', 0, 1], ['csv-return', 2, 1], ['csv', 1, 0], ['csv-tests', 0, 1],
  ]);
  assert.equal(graph.live.length, 1);
  assert.ok(graph.events.every(e => !e.detached));
  assert.equal(st.T.find(t => t.id === 'csv').changes.files.length, 2);
  assert.equal(createMock(NOW, { fresh: true, workspace: true, example: 'export' }).T.length, 0);
  assert.equal(createMock(NOW, { example: 'export' }).T.some(t => t.id === 'csv'), false);
});
