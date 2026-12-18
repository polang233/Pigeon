// 只运行临时目录里的假 mmx。子进程不继承本机的 PATH、账号环境或设置路径。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/pigeon.mjs', import.meta.url));
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-access-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const env = {
    HOME: root, TMPDIR: root, PIGEON_HOME: file('pigeon'), CODEX_HOME: file('codex'),
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'), PIGEON_PORT: '1',
    PIGEON_SETTINGS_FILE: file('settings.json'), PIGEON_NO_WAKE: '1', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PATH: '.:/usr/bin:/bin',
  };
  fs.mkdirSync(file('bin'));
  fs.writeFileSync(file('mmx'), '#!/bin/sh\ntouch "$HOME/untrusted"\n', { mode: 0o755 });
  function run(...args) {
    const r = spawnSync(process.execPath, [cli, 'agents', ...args, '--json'], { cwd: root, env, encoding: 'utf8', timeout: 5000 });
    assert.ok(!r.error && !r.stderr && !r.stdout.includes('PRIVATE_MARKER'));
    return JSON.parse(r.stdout);
  }
  const item = id => run('list').agents.find(x => x.id === id);
  function fake(script) {
    fs.writeFileSync(file('bin/mmx'), '#!/bin/sh\n[ "$*" = "auth status --output json" ] || exit 2\n[ "$PWD" != "$HOME" ] || exit 3\necho call >> "$HOME/count"\n' + script, { mode: 0o755 });
  }
  return { file, run, item, fake };
}

test('检测 mmx 不搜当前目录，缓存只存结论，添加不改 MCP，也不接受自测和权限设置', t => {
  const { file, run, item, fake } = sandbox(t);
  assert.equal(item('minimax').detected, false);
  assert.ok(!fs.existsSync(file('untrusted')));
  fake(`echo '{"method":"oauth","source":"PRIVATE_MARKER","token_expires":"2099-01-01T00:00:00Z"}'
echo PRIVATE_MARKER >&2`);
  const a = item('minimax');
  assert.equal(a.detected, true);
  assert.equal(a.login, 'ok');
  assert.equal(a.added, null);
  assert.equal(a.receive, 'text');
  assert.deepEqual(a.places, []);
  assert.equal(item('minimax').login, 'ok');
  assert.equal(fs.readFileSync(file('count'), 'utf8'), 'call\n');
  assert.equal(run('add', 'minimax', '--send', 'yes').ok, true);
  assert.deepEqual(item('minimax').added.places, []);
  assert.equal(run('test', 'minimax').ok, false);
  assert.equal(run('set', 'minimax', '--send', 'yes').ok, false);
  assert.equal(JSON.parse(fs.readFileSync(file('settings.json'))).agents.minimax.mcp, undefined);
  assert.equal(fs.existsSync(file('pigeon/pigeon-mcp')), false);
  assert.equal(run('remove', 'minimax').ok, true);
  assert.equal(item('minimax').added, null);
});

for (const [what, script, state] of [
  ['过期', `echo '{"method":"oauth","token_expires":"2001-01-01T00:00:00+08:00"}'`, 'expired'],
  ['未登录', `echo '{"method":"none"}'; exit 1`, 'loggedOut'],
  ['无效日期', `echo '{"method":"oauth","token_expires":"?"}'`, 'unknown'],
  ['命令报错', 'echo PRIVATE_MARKER >&2; exit 1', 'unknown'],
  ['无响应', 'exec sleep 10', 'unknown'],
]) test('mmx 登录状态只返回枚举值 · ' + what, t => {
  const { fake, item } = sandbox(t);
  fake(script);
  assert.equal(item('minimax').login, state);
});

test('同名项、配置校验、真实握手和入口自测互相独立', t => {
  const { file, run, item } = sandbox(t);
  assert.ok(run('add', 'cursor').ok);
  const config = file('.cursor/mcp.json');
  const entry = JSON.parse(fs.readFileSync(config)).mcpServers.pigeon;
  assert.equal(item('cursor').status.config.configured, true);
  assert.equal(run('test', 'cursor').ok, true);
  assert.equal(item('cursor').seen, null);
  fs.writeFileSync(file('pigeon/mcp-seen.json'), JSON.stringify({ cursor: { at: 123, place: 'config' } }));
  for (const diff of [
    { command: file('other-pigeon-mcp') }, { args: ['--client', 'codex', '--place', 'config'] },
    { args: ['--place', 'desktop', '--client', 'cursor'] }, { args: ['--client', 'cursor'] },
    { args: [...entry.args, '--probe'] }, { disabled: true }, { enabled: false },
  ]) {
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { pigeon: { ...entry, ...diff } } }));
    const f = item('cursor');
    assert.ok(f.added && f.status.config.present);
    assert.equal(f.status.config.configured, false);
    assert.equal(f.seen.at, 123);
  }
  assert.ok(run('add', 'codex').ok);
  assert.equal(item('codex').status.config.configured, true);
  fs.appendFileSync(file('codex/config.toml'), 'enabled = false\n');
  const s = item('codex').status.config;
  assert.ok(s.present && s.disabled && !s.configured);
});
