// 频道按发起的对话归：数据形状照 2026-12-20 的一次真实交接（一条 Codex 对话派出 5 件活，散在 4 个目录），路径和标题已改写
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive } from '../src/backend/adapt.js';
import { channelsOf, targetsOf } from '../src/core/channels.js';
import { createMock } from '../src/data/mock.js';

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

test('演示页的对话示例：一条对话 6 件活在一个频道，旁边的对话、旧记录和直接派的活各在各处', () => {
  const st = createMock(NOW, { workspace: true, example: 'conversation' });
  assert.deepEqual(used(st).map(c => [c.id, c.tasks.length]), [['c:mac/codex/launch', 6], ['c:mac/claude/fix', 2], ['p:site', 1], ['p:review', 1]]);
});
