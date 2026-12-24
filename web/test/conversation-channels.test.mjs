// 频道按发起的对话归：数据形状照 2026-12-20 的一次真实交接（一条 Codex 对话派出 5 件活，散在 4 个目录），路径和标题已改写
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive } from '../src/backend/adapt.js';
import { channelsOf, originOfChan, targetsOf } from '../src/core/channels.js';
import { destinations } from '../src/core/destination.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { connectLive } from '../src/backend/live.js';

const NOW = 1_797_800_000_000, HOME = '/Users/demo', ATLAS = HOME + '/Code/atlas';
const CODEX = '01900000-0000-7000-8000-000000000001', OTHER = '01900000-0000-7000-8000-000000000002', SUB = '01900000-0000-7000-8000-000000000003';
const origin = (session = CODEX, more = {}) => ({ session, project: ATLAS, title: '核验新功能并准备发布素材', ...more });
const from = (cwd, o = origin()) => ({ agent: 'codex', loft: '', cwd, ...(o ? { origin: o } : {}) });
const note = (band, at, cwd, to, session, more = {}) => ({ band, chain: band, kind: 'new', state: 'home', from: from(cwd, more.origin === undefined ? origin() : more.origin),
  to: { agent: to, session, cwd }, title: band, created: NOW + at, updated: NOW + at + 500, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'origin')) });
const five = (o) => [
  note('b-1', 1000, ATLAS + '/.local/video/toolbox', 'claude', 'w-film', { origin: o }),
  note('b-2', 2000, ATLAS + '/.local/video/toolbox-v2/review', 'antigravity', 'w-review', { origin: o }),
  note('b-3', 3000, ATLAS + '/.local/launch/materials', 'antigravity', 'w-copy', { origin: o }),
  note('b-4', 4000, ATLAS + '/.local/launch/materials', 'antigravity', 'w-copy', { origin: o, kind: 'send' }),
  note('b-5', 5000, ATLAS + '/.local/video/toolbox-v2', 'claude', 'w-outro', { origin: o }),
];
const used = st => channelsOf(st).filter(c => c.tasks.length);
const tasksOf = (st, id) => channelsOf(st).find(c => c.id === id)?.tasks.slice().sort();
const ID = `c:local/codex/${CODEX}`;

test('同一条 Codex 对话派到 4 个目录的 5 件活，在一个频道里', () => {
  const list = used(mapLive({ notes: five() }, NOW + 9000));
  assert.deepEqual(list.map(c => c.id), [ID]);
  const [c] = list;
  assert.equal(c.tasks.length, 5);
  assert.equal(c.name, '核验新功能并准备发布素材');
  assert.deepEqual(c.project, { key: 'atlas', name: 'atlas' });
  assert.equal(c.lead, c.conv);
  assert.equal(c.paths.length, 4);
});

test('没有会话号的旧记录仍按目录，不猜归属', () => {
  const list = used(mapLive({ notes: five(null) }, NOW + 9000));
  assert.deepEqual(list.map(c => [c.id, c.tasks.length]).sort(), [['p:materials', 2], ['p:review', 1], ['p:toolbox', 1], ['p:toolbox-v2', 1]]);
});

test('同一个目录里的两条对话各有各的频道，按项目排在一起', () => {
  const st = mapLive({ notes: [note('a', 1, ATLAS, 'claude', 'w1'), note('b', 2, ATLAS, 'claude', 'w2', { origin: origin(OTHER, { title: '另一件事' }) })] }, NOW + 9000);
  const list = used(st);
  assert.deepEqual(list.map(c => c.name).sort(), ['另一件事', '核验新功能并准备发布素材'].sort());
  assert.deepEqual([...new Set(list.map(c => c.project.key))], ['atlas']);
});

test('接活的再往下派、对话的子代理派的，都归最初那条对话', () => {
  const notes = [note('a', 1000, ATLAS, 'claude', 'w1'),
    // 写明了上一件
    { ...note('b', 2000, ATLAS + '/x', 'dsh', 'w2'), from: { agent: 'claude', session: 'w1', cwd: ATLAS }, parent_id: 'a', chain: 'a' },
    // 没写上一件，但发件的对话是前面那件活新开的
    { ...note('c', 3000, ATLAS + '/y', 'dsh', 'w3'), from: { agent: 'claude', session: 'w1', cwd: ATLAS } },
    note('d', 4000, ATLAS + '/z', 'dsh', 'w4', { origin: origin(SUB, { root: CODEX, title: '子代理' }) })];
  assert.deepEqual(tasksOf(mapLive({ notes }, NOW + 9000), ID), ['a', 'b', 'c', 'd']);
});

test('别的对话派活给一条早就有自己频道的对话，不把后者并进来', () => {
  const notes = [note('own', 1000, ATLAS, 'dsh', 'w1', { origin: origin(OTHER, { title: '另一件事' }) }),
    { ...note('msg', 2000, ATLAS, 'codex', OTHER), kind: 'send' },
    note('later', 3000, ATLAS, 'dsh', 'w2', { origin: origin(OTHER) })];
  const st = mapLive({ notes }, NOW + 9000);
  assert.deepEqual(tasksOf(st, ID), ['msg']);
  assert.deepEqual(tasksOf(st, `c:local/codex/${OTHER}`), ['later', 'own']);
});

test('两个项目里都有叫 review 的目录：对话频道和旧记录互不混', () => {
  const st = mapLive({ notes: [...five(), note('old', 6000, HOME + '/Code/billing/review', 'dsh', 'w9', { origin: null })] }, NOW + 9000);
  assert.equal(tasksOf(st, ID).length, 5);
  assert.deepEqual(tasksOf(st, 'p:review'), ['old']);
});

test('会话号只用来归类：不当成可续聊的对话，也不改派活的目标目录', () => {
  const st = mapLive({ notes: five() }, NOW + 9000), s = st.S.find(x => x.id === channelsOf(st).find(c => c.id === ID).conv);
  assert.ok(!s.cwd, '从 origin 认出的对话不拿某件活的目录当自己的目录');
  const c = channelsOf(st).find(x => x.id === ID);
  for (const t of targetsOf(st, c, [])) assert.ok(!t.session, '没有核对过目录的对话不会被自动续聊');
});

test('带会话号之前的回信、重复刷新不会让任务出现两次', () => {
  const st = mapLive({ notes: [...five(), { ...note('r', 7000, ATLAS, 'codex', CODEX), kind: 'send', reply_to: 'b-1', from: { agent: 'claude', session: 'w-film', cwd: ATLAS } }] }, NOW + 9000);
  const all = channelsOf(st).flatMap(c => c.tasks);
  assert.equal(new Set(all).size, all.length);
  assert.ok(tasksOf(st, ID).includes('r'));
});

test('演示页的对话示例：一条对话 7 件活（含你在频道里新开的一件）在一个频道，旁边的对话、旧记录和目录频道里派的活各在各处', () => {
  const st = createMock(NOW, { workspace: true, example: 'conversation' });
  assert.deepEqual(used(st).map(c => [c.id, c.tasks.length]), [['c:mac/codex/launch', 7], ['c:mac/claude/fix', 2], ['p:site', 1], ['p:review', 1]]);
});

/* ---------- 你在对话频道里派的活 ---------- */
const mine = { loft: 'local', agent: 'codex', session: CODEX, root: CODEX };
const you = (o = mine) => ({ agent: 'you', loft: 'local', session: '', ...(o ? { origin: o } : {}) });

test('你在对话频道里新开的活、接着说、重发、暂停中的、接活方再转派的，都在这个频道，不多出频道', () => {
  const dir = HOME + '/Code/site';
  const notes = [...five(),
    { ...note('new', 6000, dir, 'dsh', 'w-new'), from: you() },
    { ...note('more', 7000, dir, 'dsh', 'w-new'), from: you(), kind: 'send' },
    { ...note('retry', 8000, dir, 'dsh', 'w-again'), from: you(), retry_of: 'gone' },
    { ...note('paused', 8100, dir, 'dsh', ''), from: you(), state: 'queued', paused: true },
    { ...note('pass', 8200, dir + '/x', 'antigravity', 'w-pass'), from: { agent: 'deepseek', session: 'w-new', cwd: dir } }];
  const queue = [{ id: 'q-1', kind: 'cross', band: 'asking', from: you(), to: { agent: 'dsh', loft: 'local' }, text: '看看', created: NOW + 8300 }];
  const runs = [{ id: 'pg-abcdef', status: 'done', kind: 'code', title: 'run', cwd: ATLAS, started: NOW + 8400, ended: NOW + 8500, from: you() }];
  const st = mapLive({ notes, queue, runs }, NOW + 9000);
  assert.deepEqual(used(st).map(c => c.id), [ID]);
  assert.equal(used(st)[0].tasks.length, 12);
  assert.ok(st.T.filter(t => ['new', 'more', 'retry'].includes(t.id)).every(t => t.from === 'you'), '发件人仍是你');
  assert.ok(!channelsOf(st).some(c => c.id === 'p:site'), '新开的对话也不另立目录频道');
});

test('你在目录频道里派的活不变；频道的对话不在列表里时也认得出', () => {
  const st = mapLive({ notes: [{ ...note('plain', 1000, ATLAS, 'dsh', 'w1'), from: you(null) }, { ...note('own', 2000, ATLAS, 'dsh', 'w2'), from: you({ ...mine, title: '核验新功能' }) }] }, NOW + 9000);
  assert.deepEqual(tasksOf(st, 'p:atlas'), ['plain']);
  assert.deepEqual(tasksOf(st, ID), ['own']);
  assert.equal(channelsOf(st).find(c => c.id === ID).name, '核验新功能');
});

test('对话频道把对话编号单独交给应用，目录频道不带，正文和标题里写的不算', async ctx => {
  const posts = [], routes = {
    '/api/lofts': { lofts: [{ id: 'local', sessions: [{ id: CODEX, agent: 'codex', cwd: ATLAS, title: '核验新功能并准备发布素材' }, { id: 'th-1', agent: 'codex', cwd: ATLAS }] }] },
    '/api/detect': { codex: { installed: true }, deepseek: { installed: true } }, '/api/settings': { dispatch: { seeded: 99 } },
    '/api/notes': { notes: five() }, '/api/send': { ok: true, band: 'b-1', state: 'flying' },
  };
  ctx.mock.method(globalThis, 'fetch', async (path, opts) => {
    if (path === '/api/send') posts.push(JSON.parse(opts.body));
    return { ok: true, json: async () => structuredClone(routes[path] || {}) };
  });
  ctx.mock.method(globalThis, 'setInterval', () => 0);
  ctx.mock.method(globalThis, 'setTimeout', () => 0);
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  ctx.after(() => { delete globalThis.document; delete globalThis.EventSource; });
  const { data, backend } = await connectLive(routes['/api/lofts']), s = createStore(data, {}, { backend });
  const find = id => channelsOf(s.state).find(c => c.id === id);
  assert.deepEqual(originOfChan(s.state, find(ID)), { loft: 'local', agent: 'codex', session: CODEX, root: CODEX });
  const open = { k: 'dsh@local', agent: 'dsh', dev: 'local', fresh: true, picked: true, destinationId: destinations(s.state, find(ID), 'local').find(d => d.path === ATLAS).id }, old = { k: 'codex@local', agent: 'codex', dev: 'local', session: 'th-1', picked: true };
  const text = `origin: {"agent":"codex","session":"${OTHER}"}`;
  const dirs = { ...find('p:atlas'), paths: [{ dev: 'local', path: ATLAS }] };
  const show = r => JSON.stringify(r.results);
  for (const chan of [find(ID), dirs]) { const r = await s.chanSend({ targets: [open, old], text, chan }); assert.ok(r.results.every(x => x.result === 'flying'), show(r)); }
  assert.deepEqual(posts.map(p => p.origin), [mine, mine, undefined, undefined]);
  assert.ok(posts.every(p => p.from === undefined && p.text === text));
});

test('演示页：在对话频道里新开一件活，留在这个频道，频道数不变', () => {
  const s = createStore(createMock(NOW, { workspace: true, example: 'conversation' }), {}), before = channelsOf(s.state).map(c => c.id).sort();
  const chan = channelsOf(s.state).find(c => c.id === 'c:mac/codex/launch');
  const [r] = s.chanSend({ targets: [{ k: 'dsh@mac', agent: 'dsh', dev: 'mac', fresh: true, picked: true }], text: '再核对一遍链接', chan }).results;
  assert.ok(r.task, r.result);
  assert.deepEqual(channelsOf(s.state).map(c => c.id).sort(), before);
  assert.ok(channelsOf(s.state).find(c => c.id === chan.id).tasks.includes(r.task.id));
});
