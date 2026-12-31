import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { acpCommand, acpRoute, grokCliDiagnostic } from '../scripts/lib/acp-agents.mjs';
import { acpPrompt } from '../scripts/lib/acp.mjs';
import { canonId, familyOf } from '../scripts/lib/catalog.mjs';
import { add, detect, list, plan, probe, remove } from '../scripts/lib/connect.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url));
const fakeGrok = fileURLToPath(new URL('./fixtures/fake-grok-build.mjs', import.meta.url));
const pigeon = fileURLToPath(new URL('../scripts/pigeon.mjs', import.meta.url));
const exec = promisify(execFile);

// 从 Codex、Claude 的对话里跑测试时，它们的会话号会让子进程被当成那家在操作
const ownEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CODEX_|CLAUDE|PIGEON_BAND)/.test(k)));
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-test-'));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp');
  const bins = path.join(root, 'bin'), apps = path.join(root, 'Applications');
  const trace = path.join(root, 'launch.log');
  const env = {
    HOME: home, TMPDIR: tmp, PIGEON_HOME: path.join(home, 'pigeon'),
    PIGEON_PORT: process.env.PIGEON_PORT && process.env.PIGEON_PORT !== '47321' ? process.env.PIGEON_PORT : '1',
    PIGEON_SETTINGS_FILE: path.join(home, 'settings.json'),
    PIGEON_BIN_DIRS: bins, PIGEON_APPS_DIRS: apps, FAKE_ACP_LOG: trace, GROK_HOME: path.join(home, '.grok'), PIGEON_NO_WAKE: '1',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  for (const dir of [home, tmp, bins, apps]) fs.mkdirSync(dir);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  function mock(file, script = `echo invoked > "$FAKE_ACP_LOG"; exit 1`) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return file;
  }
  function installGrok(mode = 'ok') {
    const grok = path.join(bins, 'grok');
    const target = mock(path.join(env.GROK_HOME, 'downloads/agent-host-2.0.18-macos-aarch64'),
      `exec "${process.execPath}" "${fakeGrok}" ${mode} "$@"`);
    if (!fs.existsSync(grok)) fs.symlinkSync(target, grok);
    return { target, grok };
  }
  function grokCalls() {
    const file = path.join(home, 'grok-mock.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : [];
  }
  return { home, tmp, bins, apps, trace, mock, installGrok, grokCalls };
}

test('明确启用新版后，CLI 经本机看护进程缓存认证、拒绝权限并只发一次正文', async t => {
  const e = sandbox(t);
  e.installGrok();
  const before = await list({ doMigrate: false });
  assert.equal(before.agents.find(a => a.id === 'cursor').acp.available, false);
  const place = before.agents.find(a=>a.id==='cursor').status['grok-acp'];
  assert.equal(place.available, true);
  assert.equal(place.detected, true);
  assert.equal(plan('cursor', {places:['grok-acp','config']}).ok, false);
  assert.deepEqual(e.grokCalls(), []);
  const cli = async (...args) => {
    const { stdout } = await exec(process.execPath, [pigeon, args[0], '--json', ...args.slice(1)], {
      cwd: e.tmp, env: { ...ownEnv(), XAI_API_KEY: 'mock-ambient', GROK_API_KEY: 'mock-ambient',
        GROK_CODE_XAI_API_KEY: 'mock-ambient', GROK_CONFIG: '{"mock":"override"}' }, timeout: 12000,
    });
    return JSON.parse(stdout);
  };
  assert.ok((await cli('agents', 'add', 'cursor', '--places', 'grok-acp')).ok);
  const callsBeforeList = e.grokCalls().length;
  const selected = (await list({ doMigrate: false })).agents.find(a => a.id === 'cursor');
  assert.equal(e.grokCalls().length, callsBeforeList, '接入页刷新不启动 CLI');
  assert.equal(selected.acp.provider, 'grok-build');
  assert.deepEqual(selected.added.places, ['acp']);
  assert.deepEqual(await cli('agents', 'test', 'cursor', '--places', 'grok-acp'), {
    ok: true, agent: 'cursor', protocolVersion: 1, agentCapabilities: { loadSession: false }, singleTurn: true,
  });
  const checks = e.grokCalls().slice(callsBeforeList);
  assert.ok(!checks.some(c => c.args?.includes('whoami')));
  assert.deepEqual(checks.filter(c => c.method).map(c => c.method), ['initialize']);
  const sent = await cli('new', '--agent', 'cursor', '--cwd', e.tmp, '--', '本机 mock 正文');
  assert.equal(sent.ok, true);
  await cli('wait', sent.band, '--timeout', '8');
  const reply = await cli('read', sent.band);
  assert.equal(reply.state, 'home');
  assert.equal(reply.failure, undefined);
  assert.match(reply.answer, /^Grok 本机模拟回复\n\n.*跳过/);
  const calls = e.grokCalls();
  assert.ok(calls.filter(c => c.args).every(c => !c.keyInherited && c.keyAuthDisabled && c.retryLimit === 0));
  assert.deepEqual(calls.filter(c => c.method).map(c => c.method),
    ['initialize', 'initialize', 'authenticate', 'session/new', 'session/prompt']);
  assert.ok(calls.filter(c => c.method === 'authenticate').every(c => c.params.methodId === 'cached_token' && c.params._meta.headless));
  assert.equal(calls.find(c => c.method === 'session/prompt').params.prompt[0].text, '本机 mock 正文');
  assert.deepEqual(calls.find(c => c.id === 99).result.outcome, { outcome: 'selected', optionId: 'reject' });
  assert.equal(fs.existsSync(path.join(e.home, '.cursor/mcp.json')), false);
  assert.ok((await remove('cursor', { places: ['grok-acp'] })).ok);
  assert.equal((await probe('cursor', 'grok-acp')).ok, false);
});

test('拒绝来源二义、版本不符、更新开关不支持、未确认的登录和自定义计费', async t => {
  const e = sandbox(t);
  for (const mode of ['wrong-version', 'no-update-flag']) {
    e.installGrok(mode);
    assert.match((await add('cursor', { places: ['grok-acp'] })).error, /2\.x CLI/);
  }
  const { target } = e.installGrok();
  const other = path.join(e.tmp, 'bin');
  fs.mkdirSync(other);
  const alternative = e.mock(target.replace('2.0.18', '2.0.19'));
  fs.symlinkSync(alternative, path.join(other, 'grok'));
  process.env.PIGEON_BIN_DIRS = `${e.bins}:${other}`;
  assert.match((await add('cursor', { places: ['grok-acp'] })).error, /唯一/);
  process.env.PIGEON_BIN_DIRS = e.bins;
  for (const mode of ['not-signed-in','api-token','bad-status']) {
    e.installGrok(mode);
    const r = await add('cursor', { places: ['grok-acp'] });
    assert.match(r.error, /缓存登录/);
    assert.doesNotMatch(r.error, /fake-auth-secret/);
  }
  e.installGrok();
  // 凭据文件不属于 Pigeon，即使它不可读也只问 CLI。
  fs.mkdirSync(path.join(e.home, '.grok/auth.json'));
  const file = path.join(e.home, '.grok/config.toml');
  fs.writeFileSync(file, '[model."grok-4.7"]\n"a\\u0070i_key" = "fake"\n');
  assert.match((await add('cursor', { places: ['grok-acp'] })).error, /计费/);
  assert.equal(e.grokCalls().filter(c => c.method).length, 0);
  fs.writeFileSync(file, '[cli.channels.unified]\nbinary = "agent-host"\nsources = [{url="https://x.ai/cli/unified",auth="anonymous"}]\n');
  assert.ok((await add('cursor', { places: ['grok-acp'] })).ok);
});

test('认证及模型失败不发正文，额度错误只发一轮并保留原版显式选择', async t => {
  const e = sandbox(t);
  const raw = { agents: { cursor: { added: { places: ['acp'], acpProvider: 'grok-build' } } } };
  for (const [mode, expected, methods] of [
    ['signed-out', /缓存认证/, ['initialize']], ['api-offered', /API 密钥认证/, ['initialize']],
    ['terminal-cache', /缓存认证/, ['initialize']],
    ['double-cache', /缓存认证/, ['initialize']], ['auth-rejected', /缓存认证失败/, ['initialize', 'authenticate']],
    ['wrong-model', /未确认使用 Grok 4\.7/, ['initialize', 'authenticate', 'session/new']],
    ['unknown-model', /未确认使用 Grok 4\.7/, ['initialize', 'authenticate', 'session/new']],
    ['fast', /未确认使用 Grok 4\.7/, ['initialize', 'authenticate', 'session/new']],
    ['model-switched', /未确认使用 Grok 4\.7/, ['initialize', 'authenticate', 'session/new']],
    ['quota', /账户用量/, ['initialize', 'authenticate', 'session/new', 'session/prompt']],
  ]) {
    e.installGrok(mode);
    const from = e.grokCalls().length;
    const { profile, error } = acpRoute(raw, 'cursor');
    assert.ok(profile, error);
    const onReady = mode === 'model-switched' ? () => new Promise(resolve => setTimeout(resolve, 50, true)) : undefined;
    await assert.rejects(acpPrompt({ ...profile, cwd: e.tmp, text: 'mock', timeoutMs: 5000, onReady }), value => {
      assert.match(value.message, expected);
      assert.doesNotMatch(value.message, /fake-auth-secret/);
      return true;
    });
    assert.deepEqual(e.grokCalls().slice(from).filter(c => c.method).map(c => c.method), methods);
  }
  e.installGrok('legacy-model-field');
  assert.equal((await acpPrompt({ ...acpCommand('cursor', raw), cwd: e.tmp, text: 'mock', timeoutMs: 5000 })).answer, 'Grok 本机模拟回复');
  assert.ok((await add('cursor', { places: ['grok-acp'] })).ok);
  const original = e.mock(path.join(e.bins, 'cursor-agent'));
  assert.match((await probe('cursor', 'acp')).error, /原版 cursor-agent/);
  assert.ok((await add('cursor', { places: ['acp'] })).ok);
  const family = (await list({ doMigrate: false })).agents.find(a => a.id === 'cursor');
  assert.equal(family.added.acpProvider, undefined);
  assert.deepEqual(acpCommand('cursor'), { command: fs.realpathSync(original), args: ['acp'] });
});

test('旧包内的 Grok Build 启动器与新版正式版、Nightly 桌面安装', t => {
  const { apps, trace, mock } = sandbox(t);
  const cursor = familyOf('cursor');
  fs.mkdirSync(path.join(apps, 'Grok Bot.app'));
  assert.deepEqual(detect(cursor), { found: false, why: [] });
  mock(path.join(apps, 'Cursor.app/Contents/Resources/app/bin/grok-build'));
  for (const name of ['Grok Build.app', 'Grok Build Nightly.app', 'Cursor Nightly.app']) fs.mkdirSync(path.join(apps, name));
  assert.deepEqual(detect(cursor).why, ['Grok Build.app', 'Cursor.app', 'Cursor.app · Grok Build', 'Grok Build Nightly.app', 'Cursor Nightly.app']);
  assert.equal(canonId('grok'), '');
  assert.equal(acpCommand('cursor'), null);
  assert.equal(fs.existsSync(trace), false);
});

test('新版别名与旧版 Cursor 并存时只运行 cursor-agent acp', async t => {
  const { home, tmp, bins, trace, mock } = sandbox(t);
  const upgraded = mock(path.join(home, '.grok/downloads/agent-host-2.0.18-macos-aarch64'));
  fs.symlinkSync(upgraded, path.join(bins, 'agent-host'));
  fs.symlinkSync('agent-host', path.join(bins, 'grok'));
  fs.symlinkSync('agent-host', path.join(bins, 'cursor-agent'));
  const original = mock(path.join(home, '.local/share/cursor-agent/versions/2026.12.15-99da7c2/cursor-agent'),
    `export FAKE_ACP_LOG="$HOME/../launch.log"\nexec "${process.execPath}" "${fixture}" ask "$@"`);
  const other = path.join(bins, 'other');
  fs.mkdirSync(other);
  fs.symlinkSync(original, path.join(other, 'cursor-agent'));
  process.env.PIGEON_BIN_DIRS = `${bins}:${other}`;
  const before = (await list({ doMigrate: false })).agents.find(a => a.id === 'cursor');
  assert.deepEqual(before.acp, { enabled: false, available: true, command: 'cursor-agent acp' });
  assert.equal((await probe('cursor', 'acp')).ok, false);
  assert.equal(fs.existsSync(trace), false);
  assert.equal((await add('cursor', { places: ['acp'] })).ok, true);
  assert.deepEqual(acpCommand('cursor'), { command: fs.realpathSync(original), args: ['acp'] });
  assert.equal((await probe('cursor', 'acp')).protocolVersion, 1);
  assert.equal((await acpPrompt({ ...acpCommand('cursor'), cwd: tmp, text: '本机 mock 回合', timeoutMs: 5000 })).answer, '未授权');
  const calls = fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.filter(c => c.pid).map(c => c.args), [['acp'], ['acp']]);
  assert.equal(calls.filter(c => c.method === 'session/prompt').length, 1);
  assert.deepEqual(calls.find(c => c.id === 3 && c.result?.outcome)?.result.outcome,
    { outcome: 'selected', optionId: 'no' });
  assert.equal(fs.existsSync(path.join(home, '.cursor/mcp.json')), false);
});

test('只有统一 CLI、旧 Grok 或不明同名程序时，保留 opt-in 并给出只读诊断', async t => {
  const { home, bins, trace, mock } = sandbox(t);
  assert.equal((await add('cursor', { places: ['acp'] })).ok, true);
  const alias = path.join(bins, 'cursor-agent');
  const grok = path.join(bins, 'grok');
  const unified = mock(path.join(home, '.grok/downloads/agent-host-2.0.18-macos-aarch64'));
  const legacy = mock(path.join(home, '.grok/downloads/grok-macos-aarch64'));
  const oldShell = mock(path.join(home, 'xai-grok-shell'));
  const unrelated = mock(path.join(home, 'other/downloads/agent-host-2.0.18-macos-aarch64'));
  for (const [target, kind, pattern] of [
    [unified, 'unified', /Grok Build 2\.x/], [legacy, 'legacy', /xai-grok-shell/],
    [oldShell, 'legacy', /xai-grok-shell/], [unrelated, 'unverified', /来源未确认/],
  ]) {
    fs.symlinkSync(target, grok);
    fs.symlinkSync('grok', alias);
    assert.equal(grokCliDiagnostic(), kind);
    assert.equal(acpCommand('cursor'), null);
    const family = (await list({ doMigrate: false })).agents.find(a => a.id === 'cursor');
    assert.equal(family.detected, kind === 'unified');
    assert.deepEqual(family.acp, { enabled: true, available: false, command: 'cursor-agent acp' });
    assert.match(family.detectedBy.join(' '), pattern);
    const result = await probe('cursor', 'acp');
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
    fs.unlinkSync(alias);
    fs.unlinkSync(grok);
  }
  mock(grok);
  mock(path.join(bins, 'agent'));
  mock(path.join(bins, 'grok-build'));
  assert.equal(grokCliDiagnostic(), 'unverified');
  assert.equal(acpCommand('cursor'), null);
  assert.equal(fs.existsSync(trace), false);
});

test('手动 MCP 计划沿用 cursor 身份和配置，只增添 Pigeon 项', async t => {
  const { home } = sandbox(t);
  const file = path.join(home, '.cursor/mcp.json');
  fs.mkdirSync(path.dirname(file));
  const original = '{\n  "mcpServers": { "keep": { "command": "example" } },\n  "keep": true\n}\n';
  fs.writeFileSync(file, original);
  const planned = plan('cursor');
  assert.equal(planned.files[0].before, original);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(planned.manual, []);
  assert.equal((await add('cursor', { places: ['config'] })).ok, true);
  const updated = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(updated.mcpServers.pigeon.args, ['--client', 'cursor', '--place', 'config']);
  delete updated.mcpServers.pigeon;
  assert.deepEqual(updated, JSON.parse(original));
  const family = (await list({ doMigrate: false })).agents.find(a => a.id === 'cursor');
  assert.equal(family.acp.enabled, false);
  assert.equal(fs.existsSync(path.join(home, '.grok')), false);
});

test('Windows 没有原版 cursor-agent 时 Grok 接入检查返回版本错误', async t => {
  const e = sandbox(t);
  const module = new URL('../scripts/lib/acp-agents.mjs', import.meta.url).href;
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', `
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const { grokAcpReadiness, grokAcpError } = await import(${JSON.stringify(module)});
    console.log(JSON.stringify([grokAcpReadiness(), grokAcpError('version')]));
  `], { cwd: e.tmp, env: { ...ownEnv(), PIGEON_SYSTEM_LANGS: 'zh-Hans' }, timeout: 5000 });
  const [result, version] = JSON.parse(stdout);
  assert.deepEqual(result, { error: version });
  assert.equal(fs.existsSync(e.trace), false);
});
