// 只运行临时目录里的假 mmx。子进程不继承本机的 PATH、账号环境或设置路径。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/pigeon.mjs', import.meta.url));
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon access-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const env = {
    HOME: root, TMPDIR: root, PIGEON_HOME: file('pigeon'), CODEX_HOME: file('codex'),
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'), PIGEON_PORT: String(randomInt(49152, 65536)),
    PIGEON_SETTINGS_FILE: file('settings.json'), PIGEON_NO_WAKE: '1', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PATH: '.:/usr/bin:/bin',
  };
  fs.mkdirSync(file('bin'));
  // loadSettings 会先尝试 Hub。直接模拟连接失败，连随机端口也不访问。
  fs.writeFileSync(file('offline.mjs'), `
    import http from 'node:http';
    import { EventEmitter } from 'node:events';
    http.request = () => {
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => queueMicrotask(() => req.emit('error', Error('offline')));
      return req;
    };
  `);
  fs.writeFileSync(file('mmx'), '#!/bin/sh\ntouch "$HOME/untrusted"\n', { mode: 0o755 });
  function run(...args) {
    const r = spawnSync(process.execPath, ['--import', file('offline.mjs'), cli, 'agents', ...args, '--json'], { cwd: root, env, encoding: 'utf8', timeout: 5000 });
    assert.ok(!r.error && !r.stderr && !r.stdout.includes('PRIVATE_MARKER'));
    return JSON.parse(r.stdout);
  }
  const item = id => run('list').agents.find(x => x.id === id);
  function fake(script) {
    fs.writeFileSync(file('bin/mmx'), '#!/bin/sh\n[ "$*" = "auth status --output json" ] || exit 2\n[ "$PWD" != "$HOME" ] || exit 3\necho call >> "$HOME/count"\n' + script, { mode: 0o755 });
  }
  return { file, run, item, fake, env };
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
  ['旧版标记', `echo '{"logged_in":false}'`, 'loggedOut'],
  ['命令内未登录', `echo '{"authenticated":false,"message":"Not authenticated."}'`, 'loggedOut'],
  ['1.0.31 入口缺凭据', `echo '{
    "error":{"code":3,"message":"No credentials found.","hint":"PRIVATE_MARKER"}
  }' >&2; exit 3`, 'loggedOut'],
  ['缺凭据写到标准输出', `echo '{"error":{"code":3,"message":"No credentials found."}}'; exit 3`, 'loggedOut'],
  ['只有诊断流', `echo '{"authenticated":false}' >&2`, 'unknown'],
  ['凭据错误码不符', `echo '{"error":{"code":6,"message":"No credentials found."}}' >&2; exit 3`, 'unknown'],
  ['凭据退出码不符', `echo '{"error":{"code":3,"message":"No credentials found."}}' >&2; exit 6`, 'unknown'],
  ['认证错误不能只看退出码', `echo '{"error":{"code":3,"message":"PRIVATE_MARKER"}}' >&2; exit 3`, 'unknown'],
  ['网络错误的提示不算未登录', `echo '{"error":{"code":6,"hint":"No credentials found."}}' >&2; exit 6`, 'unknown'],
  ['错误和成功字段并存', `echo '{"method":"oauth","token_expires":"2099-01-01T00:00:00Z","error":{}}'`, 'unknown'],
  ['日期溢出', `echo '{"method":"oauth","token_expires":"2099-02-30T00:00:00Z"}'`, 'unknown'],
  ['非零退出不算登录', `echo '{"method":"oauth","token_expires":"2099-01-01T00:00:00Z"}'; exit 3`, 'unknown'],
  ['API key 额度', `echo '{"method":"api-key","key":"PRIVATE_MARKER","usage":{"model_remains":[]}}'`, 'ok'],
  ['API key 余额', `echo '{"method":"api-key","usage":{"base_resp":{"status_code":0}}}'`, 'ok'],
  ['仅有 key', `echo '{"method":"api-key","key":"PRIVATE_MARKER"}'`, 'unknown'],
  ['额度请求失败', `echo '{"method":"api-key","usage":{"base_resp":{"status_code":1},"model_remains":[]}}'`, 'unknown'],
  ['超出上限', `echo '{"authenticated":false}'; head -c 70000 /dev/zero >&2`, 'unknown'],
  ['无效日期', `echo '{"method":"oauth","token_expires":"?"}'`, 'unknown'],
  ['命令报错', 'echo PRIVATE_MARKER >&2; exit 1', 'unknown'],
  ['无响应', 'exec sleep 10', 'unknown'],
]) test('mmx 登录状态只返回枚举值 · ' + what, t => {
  const { fake, item } = sandbox(t);
  fake(script);
  assert.equal(item('minimax').login, state);
});

test('mmx 显式路径优先，空格、单引号、软链接和 env node 可用，忽略项目 PATH 和身份', t => {
  const { env, fake, file, item } = sandbox(t);
  fake('touch "$HOME/untrusted"');
  const target = file("MiniMax CLI's entry.mjs");
  fs.writeFileSync(target, `#!/usr/bin/env node
    import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2), ['auth', 'status', '--output', 'json']);
    assert.equal(process.cwd(), '/');
    assert.equal(process.env.TMPDIR, process.env.HOME);
    assert.equal(process.env.MMX_CONFIG_DIR, process.env.HOME + '/config dir');
    assert.equal(process.env.MINIMAX_OUTPUT, 'json');
    for (const key of ['NODE_OPTIONS', 'MINIMAX_API_KEY', 'CODEX_THREAD_ID']) assert.equal(process.env[key], undefined);
    console.error('PRIVATE_MARKER');
    console.log(JSON.stringify({ method:'oauth', token_expires:'2099-01-01T00:00:00.123+08:00', account:'PRIVATE_MARKER' }));
  `, { mode: 0o700 });
  fs.symlinkSync(target, file('custom mmx'));
  fs.writeFileSync(file('node'), '#!/bin/sh\ntouch "$HOME/untrusted"\n', { mode: 0o700 });
  Object.assign(env, { PIGEON_MMX_BIN: file('custom mmx'), MMX_CONFIG_DIR: file('config dir'),
    MINIMAX_API_KEY: 'PRIVATE_MARKER', CODEX_THREAD_ID: 'PRIVATE_MARKER', NODE_OPTIONS: '--no-warnings',
    PATH: env.HOME + ':' + env.PATH });
  assert.equal(item('minimax').login, 'ok');
  env.MMX_CONFIG_DIR = 'relative';
  assert.equal(item('minimax').login, 'unknown');
  for (const bin of ['custom mmx', file('missing'), file('bin')]) {
    env.PIGEON_MMX_BIN = bin;
    assert.equal(item('minimax').detected, false);
  }
  assert.ok(!fs.existsSync(file('untrusted')));
});

test('mmx 配置和安装变化立即生效，缓存只存枚举值，强制刷新和超期重查', t => {
  const { env, fake, file, item } = sandbox(t);
  const login = () => item('minimax').login;
  const cache = () => fs.readdirSync(env.TMPDIR).filter(name => name.startsWith('pigeon-mmx-')).map(file);
  const count = () => fs.readFileSync(file('count'), 'utf8').trim().split('\n').length;
  fake(`if [ ! -f "$HOME/.mmx/config.json" ]; then
    echo '{"error":{"code":3,"message":"No credentials found.","hint":"PRIVATE_MARKER"}}' >&2; exit 3
  fi
  echo '{"method":"oauth","account":"PRIVATE_MARKER","token_expires":"2099-01-01T00:00:00Z"}'`);
  assert.equal(login(), 'loggedOut');
  assert.equal(login(), 'loggedOut');
  assert.equal(count(), 1);
  fs.mkdirSync(file('.mmx'));
  fs.writeFileSync(file('.mmx/config.json'), 'fixture');
  assert.equal(login(), 'ok');
  assert.equal(count(), 2);
  const entry = new URL('../scripts/lib/login.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { mmxLogin } from ${JSON.stringify(entry)};
    console.log(await mmxLogin(process.env.PIGEON_BIN_DIRS + '/mmx', { refresh:true }));`],
    { env, cwd: env.HOME, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.stdout, 'ok\n');
  assert.equal(r.stderr, '');
  assert.equal(count(), 3);
  for (const f of cache()) {
    assert.ok(['ok', 'loggedOut'].includes(fs.readFileSync(f, 'utf8')));
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    fs.utimesSync(f, 1, 1);
  }
  assert.equal(login(), 'ok');
  assert.equal(count(), 4);
  env.MMX_CONFIG_DIR = file('other');
  assert.equal(login(), 'ok');
  assert.equal(count(), 5);
  fake(`echo '{"method":"none"}'`);
  assert.equal(login(), 'loggedOut');
  assert.equal(count(), 6);
});

test('mmx 暂时失败后立即重试，临期结果不跨过期时间复用', t => {
  const { file, fake, item } = sandbox(t);
  fake(`if [ ! -f "$HOME/retry" ]; then touch "$HOME/retry"; exit 6; fi
  echo '{"method":"oauth","token_expires":"${new Date(Date.now() + 5000).toISOString()}"}'`);
  assert.equal(item('minimax').login, 'unknown');
  assert.equal(item('minimax').login, 'ok');
  assert.equal(item('minimax').login, 'ok');
  assert.equal(fs.readFileSync(file('count'), 'utf8'), 'call\ncall\ncall\n');
});

test('mmx 包装脚本的后代占住管道，超时不采信已输出的状态并回收整组', t => {
  const { file, fake, item } = sandbox(t);
  fake(`sleep 10 &
  echo $! > "$HOME/child"
  echo '{"authenticated":false}'
  exit 0`);
  assert.equal(item('minimax').login, 'unknown');
  const pid = Number(fs.readFileSync(file('child'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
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
