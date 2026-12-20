import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/lib/advisor.mjs', import.meta.url));
const fixture = new URL('./fixtures/fake-advisor.mjs', import.meta.url).href;
const base = { agent: 'claude', message: '如何连接？', lang: 'zh-Hans', facts: ['node-ready'] };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-advisor-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), bin = path.join(root, 'bin');
  for (const dir of [home, tmp, bin]) fs.mkdirSync(dir);
  const env = { HOME: home, TMPDIR: tmp, PIGEON_PORT: String(randomInt(49152, 65536)), PIGEON_BIN_DIRS: bin, PATH: '/usr/bin:/bin',
    PIGEON_CODEX_BIN: path.join(bin, 'codex'), CODEX_HOME: path.join(home, '.codex'),
    ANTHROPIC_API_KEY: 'TEST_SENTINEL', MINIMAX_API_KEY: 'TEST_SENTINEL', CODEX_THREAD_ID: 'TEST_SENTINEL',
    OPENAI_API_KEY: 'TEST_SENTINEL', PIGEON_FROM_AGENT: 'TEST_SENTINEL', PIGEON_TASK_ID: 'TEST_SENTINEL' };
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho invoked >> "$HOME/codex-called"\n', { mode: 0o700 });
  for (const agent of ['claude', 'minimax']) {
    fs.writeFileSync(path.join(bin, agent === 'claude' ? 'claude' : 'mmx'),
      '#!' + process.execPath + '\nimport(' + JSON.stringify(fixture) + ');\n', { mode: 0o700 });
  }
  const mode = value => fs.writeFileSync(path.join(home, 'scenario'), value);
  const calls = () => fs.existsSync(path.join(home, 'calls'))
    ? fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line).event) : [];
  const settingsFile = path.join(home, 'Library/Application Support/Pigeon/settings.json');
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const settings = (change = {}) => fs.writeFileSync(settingsFile, JSON.stringify({
    advisor: { enabled: true }, agents: { claude: { added: { places: ['cli'] } }, minimax: { added: { places: [] } },
      codex: { added: { places: ['config'] } } },
    ...change,
  }));
  mode('ok');
  settings();
  const open = (payload = base, timeout, entry = script) => {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
    const unit = [
      'import fs from "node:fs";',
      'import { advise } from ' + JSON.stringify(new URL('../scripts/lib/advisor.mjs', import.meta.url).href) + ';',
      'const result = await advise(fs.readFileSync(0), { deadline: Date.now() + ' + timeout + ' });',
      'console.log(JSON.stringify(result));',
    ];
    const args = timeout ? ['--input-type=module', '-e', unit.join('\n')] : [entry, '--pigeon-mac-advice'];
    const child = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const result = new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', data => { out += data; });
      child.once('error', reject);
      child.once('close', code => {
        try { assert.equal(code, 0); resolve(JSON.parse(out)); } catch (error) { reject(error); }
      });
    });
    if (timeout) child.stdin.end(body);
    else {
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      child.stdin.write(Buffer.concat([header, body]));
    }
    return { result, close: () => child.stdin.end() };
  };
  const checkTmp = () => {
    // 直接跑 Node 时由夹具承担 Hub 的临时目录生命周期。只允许登录枚举缓存。
    for (const name of fs.readdirSync(tmp)) {
      assert.match(name, /^pigeon-mmx-[a-f0-9]{64}$/);
      assert.equal(fs.readFileSync(path.join(tmp, name), 'utf8'), 'ok');
    }
  };
  return { home, tmp, bin, mode, settings, calls, open, checkTmp, call: (...args) => open(...args).result };
}

async function waitFor(check) {
  for (let i = 0; i < 200; ++i) {
    if (check()) return;
    await sleep(15);
  }
  assert.fail('假 CLI 未进入预期状态');
}

test('顾问只发送一轮隔离文本，Claude 用客户端默认，MiniMax 可带模型', { timeout: 10_000 }, async t => {
  const e = setup(t);
  const success = { ok: true, agent: 'claude', text: '可以先打开接入设置。', intent: 'connect' };
  assert.deepEqual(await e.call({ ...base, facts: ['node-ready', 'node-ready'] }), success);
  assert.deepEqual(await e.call({ ...base, agent: 'minimax' }), { ...success, agent: 'minimax' });
  e.mode('with-model');
  assert.deepEqual(await e.call({ ...base, agent: 'minimax', model: 'MiniMax-M4' }), { ...success, agent: 'minimax' });
  e.mode('unknown');
  assert.deepEqual(await e.call(), { ...success, intent: 'help' });
  assert.deepEqual(e.calls(), Array.from({ length: 4 }, () => ['auth', 'chat']).flat());
  e.checkTmp();
});

test('Codex 未能保证工具和项目隔离时不启动、不改投，仍执行输入与授权校验', async t => {
  const e = setup(t);
  const input = { ...base, agent: 'codex', model: 'gpt-6.2-sol' };
  for (const change of [{ advisor: {} }, { agents: {} }, { paused: { lofts: { local: true } } },
    { devices: { off: { local: ['codex'] } } }, { devices: { hidden: ['local'] } }]) {
    e.settings(change);
    assert.deepEqual(await e.call(input), { ok: false, code: 'disabled' });
  }
  e.settings();
  for (const change of [{ model: '--help' }, { model: 'gpt/x' }, { model: 'a'.repeat(102) },
    { history: [] }, { from: 'claude' }, { loggedIn: true }, { facts: ['tools-disabled'] }]) {
    assert.deepEqual(await e.call({ ...input, ...change }), { ok: false, code: 'invalid' });
  }
  assert.deepEqual(await e.call({ ...input, model: 'sk-' + 'x'.repeat(25) }), { ok: false, code: 'secret' });
  for (const model of [undefined, input.model]) {
    assert.deepEqual(await e.call({ ...input, model }), { ok: false, code: 'unavailable' });
  }
  assert.equal(fs.existsSync(path.join(e.home, 'codex-called')), false);
  assert.deepEqual(e.calls(), []);
  assert.deepEqual(fs.readdirSync(e.tmp), []);
});

test('MiniMax 每次按接入页证据复查，额度或余额可用，拒绝残留凭据和矛盾证据', async t => {
  const e = setup(t);
  const input = { ...base, agent: 'minimax' };
  for (const mode of ['quota', 'balance']) {
    e.mode(mode);
    assert.deepEqual(await e.call(input), { ok: true, agent: 'minimax', text: '可以先打开接入设置。', intent: 'connect' });
  }
  e.checkTmp();
  for (const mode of ['masked', 'denied', 'conflict', 'overflow']) {
    e.mode(mode);
    assert.deepEqual(await e.call(input), { ok: false, code: 'unavailable' });
  }
  assert.deepEqual(e.calls(), ['auth', 'chat', 'auth', 'chat', 'auth', 'auth', 'auth', 'auth']);
  e.mode('calls');
  assert.deepEqual(await e.call(input), { ok: false, code: 'failed' });
});

test('请求限制和明显密钥在启动 CLI 前拦截', { timeout: 10_000 }, async t => {
  const e = setup(t);
  for (const input of [
    { ...base, extra: true }, { ...base, agent: 'codex@remote' }, { ...base, lang: 'zh' },
    { ...base, model: 'default' }, { ...base, agent: 'minimax', model: '--help' },
    { ...base, agent: 'minimax', model: 'MiniMax-M4\n' }, { ...base, facts: null },
    { ...base, facts: Array(8).fill('verified') }, { ...base, facts: ['Node-Ready'] },
    { ...base, message: '中'.repeat(550) }, { ...base, message: '   ' }, { ...base, message: 'x\u0000' },
    Buffer.from('{"agent":"minimax","agent":"claude","message":"x","lang":"en"}'),
    Buffer.from([0xff]),
  ]) assert.deepEqual(await e.call(input), { ok: false, code: 'invalid' });
  assert.deepEqual(await e.call(Buffer.alloc(4097, 0x20)), { ok: false, code: 'invalid' });
  for (const message of ['密码：example-test-placeholder', '金鑰=example-test-placeholder', 'sk-1234567890123456789012345678', 'MINIMAX_API_KEY="sample-value-123456"']) {
    assert.deepEqual(await e.call({ ...base, message }), { ok: false, code: 'secret' });
  }
  assert.deepEqual(e.calls(), []);
});

test('MiniMax 探测期间停用、取消或更换程序都不发正文', async t => {
  for (const action of ['disable', 'cancel', 'replace']) {
    const e = setup(t);
    e.mode('auth-wait');
    const pending = e.open({ ...base, agent: 'minimax' });
    await waitFor(() => e.calls().length === 1);
    if (action === 'disable') e.settings({ advisor: { enabled: false } });
    if (action === 'cancel') pending.close();
    if (action === 'replace') {
      const file = path.join(e.bin, 'mmx');
      fs.copyFileSync(file, file + '.new');
      fs.renameSync(file + '.new', file);
    }
    if (action !== 'cancel') fs.writeFileSync(path.join(e.home, 'release'), '');
    const code = { disable: 'disabled', cancel: 'failed', replace: 'unavailable' }[action];
    assert.deepEqual(await pending.result, { ok: false, code });
    assert.deepEqual(e.calls(), ['auth']);
  }
});

test('明确启用并登录才可用，探测期间暂停也会阻止发送', { timeout: 10_000 }, async t => {
  const e = setup(t);
  for (const change of [
    { advisor: {} }, { advisor: { enabled: 'true' } }, { agents: {} },
    { agents: { claude: { added: { places: ['plugin'] } } } },
    { paused: { all: true } }, { paused: { lofts: { local: true } } }, { paused: { all: 'false' } },
    { devices: { hidden: ['local'] } }, { devices: { off: { local: ['claude'] } } },
  ]) {
    e.settings(change);
    assert.deepEqual(await e.call(), { ok: false, code: 'disabled' });
  }
  assert.deepEqual(e.calls(), []);
  e.settings();
  e.mode('logged-out');
  assert.deepEqual(await e.call(), { ok: false, code: 'unavailable' });
  e.mode('expired');
  assert.deepEqual(await e.call({ ...base, agent: 'minimax' }), { ok: false, code: 'unavailable' });
  e.mode('auth-wait');
  const pending = e.call();
  await waitFor(() => e.calls().length === 3);
  e.settings({ paused: { all: true } });
  fs.writeFileSync(path.join(e.home, 'release'), '');
  assert.deepEqual(await pending, { ok: false, code: 'disabled' });
  assert.deepEqual(e.calls(), ['auth', 'auth', 'auth']);
});

test('不给出工具回复、执行宣称、路径、密钥和原始报错', { timeout: 10_000 }, async t => {
  const e = setup(t);
  for (const mode of ['tool', 'claim', 'path', 'secret', 'raw-error', 'large']) {
    e.mode(mode);
    for (const agent of ['claude', 'minimax']) {
      assert.deepEqual(await e.call({ ...base, agent }), { ok: false, code: 'failed' });
    }
  }
});

test('超时和父管道 EOF 清理 CLI 与子进程，结束后无临时目录', { timeout: 10_000 }, async t => {
  const e = setup(t);
  e.mode('hang');
  assert.deepEqual(await e.call({ ...base, agent: 'minimax' }, 700), { ok: false, code: 'timeout' });
  const childFile = path.join(e.home, 'child');
  const assertGone = async () => {
    const pid = Number(fs.readFileSync(childFile, 'utf8'));
    await waitFor(() => {
      try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
    });
    fs.unlinkSync(childFile);
  };
  await assertGone();
  const pending = e.open();
  await waitFor(() => fs.existsSync(childFile));
  pending.close();
  assert.deepEqual(await pending.result, { ok: false, code: 'failed' });
  await assertGone();
  e.mode('orphan');
  assert.equal((await e.call()).ok, true);
  await assertGone();
  assert.deepEqual(e.calls(), ['auth', 'chat', 'auth', 'chat', 'auth', 'chat']);
  e.checkTmp();
});

test('顾问入口经目录链接启动仍处理协议帧', async t => {
  const e = setup(t);
  const alias = path.join(e.home, 'linked lib');
  fs.symlinkSync(path.dirname(script), alias, 'dir');
  assert.equal((await e.call(base, undefined, path.join(alias, 'advisor.mjs'))).ok, true);
});
