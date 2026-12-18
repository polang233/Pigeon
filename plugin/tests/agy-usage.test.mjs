import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agyCliEvent } from '../scripts/lib/agents.mjs';
import { makeEnv, fakeApp, pigeon, until } from './helpers.mjs';

const result = (usage, extra) => JSON.stringify({
  event: 'result', result: { conversation_id: 'test', status: 'SUCCESS', response: 'ok', usage, ...extra },
});
const usage = { input_tokens: 80, output_tokens: 20, thinking_tokens: 10, cache_read_tokens: 50, total_tokens: 100,
  account: 'PRIVATE_ACCOUNT', diagnostic: 'PRIVATE_DETAIL' };

test('agy 只取显式总量，思考、缓存不叠加，拒绝异常分项和不完整的回执', () => {
  const total = (u, extra) => agyCliEvent(result(u, extra)).result.totalTokens;
  assert.equal(total(usage), 100);
  assert.equal(total({ ...usage, total_tokens: 110 }), 110);
  assert.equal(total({ total_tokens: 42 }), 42);
  assert.equal(total({ input_tokens: 10, output_tokens: 3 }), null);
  assert.equal(total(usage, { status: 'ERROR' }), null);
  assert.equal(total(usage, { error: 'bad' }), null);
  assert.equal(total(usage, { response: true }), null);
  for (const total_tokens of [undefined, null, false, true, '12', 0, -2, 1.5, 2 ** 32, 99, 161])
    assert.equal(total({ ...usage, total_tokens }), null);
  for (const k of ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens'])
    for (const v of [-1, true, null, '2', 2.5, 101]) assert.equal(total({ ...usage, [k]: v }), null);
  assert.doesNotMatch(JSON.stringify(agyCliEvent(result(usage))), /PRIVATE|usage|input_tokens/);
});

test('假 agy 的 Claude 回执只记一次，冲突不记，原始 usage 不进入任务、过程或 hook', async () => {
  const e = makeEnv(), app = await fakeApp();
  try {
    const bin = path.join(e.root, 'fake-agy.mjs');
    fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
fs.readFileSync(0, 'utf8');
fs.writeSync(1, process.env.FAKE_EVENTS);
`, { mode: 0o755 });
    const step = JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'test' } });
    for (const conflict of [false, true]) {
      const lines = [step, result(usage), result({ ...usage, total_tokens: conflict ? 110 : 100 })];
      const r = await pigeon(['new', '--agent', 'antigravity', '--model', 'claude-sonnet', '--cwd', e.root, 'check'],
        { ...e.env, PIGEON_PORT: String(app.port), PIGEON_AGY_BIN: bin, FAKE_EVENTS: lines.join('\n') });
      assert.equal(r.code, 0, r.stderr);
      const band = r.stdout.match(/b-[0-9a-f]{10}/)[0];
      await until(() => app.events.some(n => n.band === band && n.state === 'home'));
      const note = e.journal().notes.find(n => n.band === band);
      assert.equal(note.to.agent, 'antigravity');
      assert.equal(note.track.method, 'agycli');
      assert.equal(note.track.agyTotalTokens, conflict ? undefined : 100);
      assert.doesNotMatch(JSON.stringify(app.events), /agyTotalTokens|PRIVATE|input_tokens/);
      assert.doesNotMatch(JSON.stringify(note), /PRIVATE|input_tokens/);
      assert.equal(fs.readFileSync(path.join(e.pigeonHome, 'trails', band + '.jsonl'), 'utf8').trim(), step);
    }
  } finally { await app.close(); e.cleanup(); }
});
