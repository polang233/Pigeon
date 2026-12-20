import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('主对话 API 出错时与正常结束一样转给应用，不限制错误类型', () => {
  const { hooks } = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'));
  const commands = hooks.StopFailure.filter(group => !group.matcher).flatMap(group => group.hooks);
  const forward = hooks.Stop.flatMap(group => group.hooks).find(hook => hook.command?.includes('/scripts/forward.sh'));
  assert.ok(forward);
  assert.deepEqual(commands, [forward]);
});
