import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive, mergeNote, mergeRun } from '../src/backend/adapt.js';
import { changeOverlap } from '../src/views/channel-details.js';
import { t } from '../src/i18n.js';
import { NOW } from './helpers.mjs';

const band = 'b-1234567890', run = 'pg-test001', other = 'pg-test002';
const file = { path: 'src/a<b>', kind: 'modified', preexisting: true };
const changes = (concurrent, files = [file]) => ({ state: 'ok', files, concurrent, truncated: false });
const note = { band, from: { agent: 'you' }, to: { agent: 'codex' }, state: 'delivered', created: NOW - 200 };
const meta = { task_id: run, phase: 'start', cwd: '/project/sub' };

for (const first of [band, run]) test(`先收到 ${first} 的回执，另一侧补齐后才标出同路径，重新读入顺序无关`, () => {
  let n = mergeNote(null, note, NOW - 100);
  let r = mergeRun(null, meta, NOW - 100);
  const finish = id => {
    if (id === run) r = mergeRun(r, { phase: 'end', status: 'failed', changes: changes([band]) }, NOW);
    else n = mergeNote(n, { band, state: 'home', changes: changes([run]) }, NOW);
  };
  const tasks = () => mapLive({ notes: [n], runs: [r] }, NOW).T;
  finish(first);
  const partial = tasks();
  assert.equal(partial.length, 2);
  for (const task of partial) {
    const result = changeOverlap(task, partial);
    assert.equal(result.ids.size, 1);
    assert.equal(result.overlaps.size, 0);
    assert.equal(result.notice, t('tasks.changes.concurrent', { ids: task.id === band ? run : band }));
  }
  finish(first === run ? band : run);
  const roundTrip = JSON.parse(JSON.stringify({ notes: [n], runs: [r] }));
  for (const rows of [tasks(), mapLive(roundTrip, NOW).T.reverse()]) {
    for (const task of rows) {
      const peer = task.id === run ? band : run;
      const result = changeOverlap(task, rows);
      assert.deepEqual([...result.overlaps], [[file.path, [peer]]]);
      assert.match(result.notice, /修改归属不确定/);
      assert.ok(result.notice.includes(peer));
    }
  }
});

test('只认直接并发和完整相对路径，去重并保留部分采样的正面证据', () => {
  const a = { id: band, changes: changes([]), toCwd: '/project', created: NOW };
  const b = { id: run, changes: { ...changes([band, other], [
    { ...file, kind: 'deleted' }, file, { ...file, path: 'another/a<b>' },
  ]), state: 'partial', truncated: true } };
  const unrelated = { ...a, id: other };
  const rows = [a, b, unrelated];
  assert.deepEqual([...changeOverlap(a, rows).overlaps], [[file.path, [run]]]);
  assert.deepEqual([...changeOverlap(b, rows).overlaps], [[file.path, [band, other]]]);
  assert.equal(changeOverlap(a, [a, unrelated]).notice, '');
  for (const c of [
    { ...b.changes, state: 'unavailable' },
    changes([band], [null, {}, { ...file, kind: 'invalid' }, { ...file, path: 'another/a<b>' }]),
    changes([band], [{ ...file, path: 'src/A<b>' }]),
  ]) assert.equal(changeOverlap(a, [a, { ...b, changes: c }]).overlaps.size, 0);
  assert.equal(changeOverlap(a, [a, { ...b, verification: {} }]).notice, '');
});

test('回读保留已移出列表的并发任务交集，过滤非并发编号、自身和无效记录', () => {
  const c = changes([run, run, band, null, '<bad>'], [{ ...file, overlap: [run, run, band, other, '<bad>'] }]);
  const rows = mapLive({ notes: [{ ...note, state: 'home', changes: c }], runs: [] }, NOW).T;
  const result = changeOverlap(rows[0], rows);
  assert.deepEqual([...result.ids], [run]);
  assert.deepEqual([...result.overlaps], [[file.path, [run]]]);
  assert.equal(changeOverlap({ id: band, changes: { ...c, state: 'unavailable' } }, []).overlaps.size, 0);
  assert.equal(changeOverlap({ id: band, changes: { ...c, concurrent: [] } }, []).notice, '');
});
