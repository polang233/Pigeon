// 换主题的插件要用 Claude Code 自己的测试器跑（theme.test.tsx），这里代为调用。
// 命令行不在 PATH 里时，用 PIGEON_TEST_CLAUDE 指给它；都没有就跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const claude = process.env.PIGEON_TEST_CLAUDE
  || (process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'claude')).find(f => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });

test('Claude 主题插件', { skip: claude ? false : '没找到 Claude Code 命令行' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-theme-'));
  try {
    const r = spawnSync(claude, ['plugin', 'test', path.resolve(import.meta.dirname, '..')],
      { encoding: 'utf8', timeout: 60000, env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /[1-9]\d* pass/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
