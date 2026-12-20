import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchReceipt, readReceipt } from '../scripts/lib/receipt.mjs';

const band = 'b-1234567890';
const record = { ok: true, band, state: 'home', body: '原文', answer: '回信', progress: '过程', changes: { files: ['a'] } };

test('回执：异步受理与结果分开，缺失编号或不确定的派单不能算成功', () => {
  const sent = { ok: true, band, state: 'flying' };
  const accepted = dispatchReceipt(sent);
  assert.deepEqual([accepted.ok, accepted.outcome, accepted.band], [true, 'accepted', band]);
  assert.match(accepted.next, /pigeon_wait/);
  for (const data of [null, { ok: true }, { ...sent, band: 'invalid' }, { ...sent, uncertain: true }]) {
    const r = dispatchReceipt(data);
    assert.equal(r.outcome, 'unconfirmed');
    assert.equal(r.ok, false);
    assert.match(r.next, /勿自动重发/);
  }
});

test('回执：只认对应编号的终态，异常时只有手动详情能看到原文与未确认输出', () => {
  for (const [patch, outcome] of [
    [{ state: 'asking' }, 'waiting'], [{ state: 'queued', paused: true }, 'waiting'],
    [{ state: 'lost' }, 'failed'], [{ state: 'stopped' }, 'failed'],
    [{ state: 'refused', reason: 'blocked' }, 'refused'], [{ state: 'unknown' }, 'unconfirmed'],
    [{ verification: { matched: false }, ok: false }, 'failed'], [{ verification: {} }, 'unconfirmed'],
    [{ ok: false }, 'unconfirmed'], [{ truncated: true }, 'unconfirmed'],
  ]) {
    const data = { ...record, ...patch };
    const r = readReceipt(band, data);
    assert.deepEqual([r.outcome, r.readOk, r.ok], [outcome, true, false]);
    assert.doesNotMatch(JSON.stringify(r), /原文|过程|"answer"|"changes"/);
    const full = readReceipt(band, data, { full: true });
    assert.equal(full.details.body, record.body);
    assert.equal(full.details.unconfirmedAnswer, record.answer);
    assert.equal(full.answer, undefined);
    assert.equal(full.ok, false);
  }
  const other = readReceipt('b-0000000000', record, { full: true });
  assert.equal(other.readOk, false);
  assert.ok(!other.details && !other.answer);
});

test('回执：长回信原样交回，普通任务不重复携带原文、进度和变更', () => {
  const data = { ...record, answer: '  # 标题\n' + '正文'.repeat(4000) + '\n', body: '原文'.repeat(4000) };
  const r = readReceipt(band, data);
  assert.equal(r.answer, data.answer);
  assert.ok(JSON.stringify(r).length < data.answer.length + 200);
  assert.deepEqual(readReceipt(band, data, { full: true }).details.changes, record.changes);
});
