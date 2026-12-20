import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fakeApp, pigeon } from './helpers.mjs';

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-login-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = await fakeApp({ ask: 'block', suggest: { rule: 'confirm', suggested: 'codex@local', kind: 'rule', ask: true } });
  t.after(app.close);
  const home = path.join(root, 'custom codex');
  fs.mkdirSync(home);
  const bin = path.join(root, 'codex');
  const env = {
    HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', CODEX_HOME: home, PIGEON_CODEX_BIN: bin,
    PIGEON_BIN_DIRS: root, PIGEON_APPS_DIRS: root, PIGEON_CLAUDE_BIN: bin, PIGEON_APP_RUNNING: '0',
    PIGEON_PORT: String(app.port), PIGEON_NO_WAKE: '1', PIGEON_HOME: path.join(root, 'pigeon'),
    PIGEON_SYSTEM_LANGS: 'zh-Hans', PIGEON_SETTINGS_FILE: path.join(root, 'settings.json'),
    PIGEON_CONFIRM_BIN: '/usr/bin/false', CLAUDE_CODE_SESSION_ID: 'test-sender',
  };
  fs.writeFileSync(env.PIGEON_SETTINGS_FILE, JSON.stringify({ version: 1, leads: [{ agent: 'claude', loft: 'local' }] }));
  const auth = contents => fs.writeFileSync(path.join(home, 'auth.json'), contents);
  const cli = body => fs.writeFileSync(bin, `#!/bin/sh
    [ "$CODEX_HOME" = "$HOME/custom codex" ] || exit 65
    echo "$1 $2" >> "$HOME/calls"
    [ "$#" = 2 ] && [ "$1 $2" = 'login status' ] || exit 64
    ${body}
  `, { mode: 0o700 });
  const probe = (extra = {}) => {
    const script = `import { codexLoggedIn } from ${JSON.stringify(new URL('../scripts/lib/run.mjs', import.meta.url).href)};
      console.log(JSON.stringify(codexLoggedIn(process.env.PIGEON_CODEX_BIN)))`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.ok(!r.stderr && !r.stdout.includes('private-marker'));
    return JSON.parse(r.stdout);
  };
  return { root, app, env, auth, cli, probe };
}

test('Codex 登录只认当前凭据证据，空文件、损坏文件和旧痕迹不挡住钥匙串探测', async t => {
  const { auth, cli, probe } = await fixture(t);
  cli("echo 'Not logged in' >&2; exit 1");
  for (const contents of ['', '{}', '{', '{"fake":true}', '{"tokens":{},"auth_mode":"chatgpt"}']) {
    auth(contents);
    assert.equal(probe(), false);
    assert.equal(probe({ PIGEON_CODEX_BIN: '' }), null);
  }
  assert.equal(probe({ OPENAI_API_KEY: '   ' }), false);
  assert.equal(probe({ OPENAI_API_KEY: 'private-marker' }), true);
  assert.equal(probe({ OPENAI_API_KEY: 'private-marker', PIGEON_VIA_MCP: '1' }), false);
  cli("echo 'Logged in using ChatGPT' >&2");
  assert.equal(probe(), true);
  cli("echo 'API key configured - private-marker'");
  assert.equal(probe(), true);
});

test('Codex 登录探测出错或输出无关时保持未知，不泄漏诊断', async t => {
  const { auth, cli, probe } = await fixture(t);
  auth('{}');
  assert.equal(probe(), null);
  for (const body of ['exit 0', "echo 'usage: login status'", "echo 'Logged in using ChatGPT'; exit 2",
    "echo 'Error checking login status: not logged in private-marker' >&2; exit 1", "echo 'Not logged in'; kill -KILL $$"]) {
    cli(body);
    assert.equal(probe(), null);
  }
});

test('doctor 仅报告三态，保留钥匙串登录，隐藏账号和诊断', async t => {
  const { env, auth, cli } = await fixture(t);
  auth('{}');
  for (const [body, label] of [
    ["echo 'Not logged in' >&2; exit 1", '没登录'],
    ["echo 'Error checking login status: private-marker' >&2; exit 1", '判断不了'],
    ["echo 'Logged in using workload identity' >&2; echo 'Account: private-marker' >&2", '已登录'],
  ]) {
    cli(body);
    const r = await pigeon(['doctor'], env);
    assert.equal(r.code, 0);
    assert.ok(r.stdout.includes('Codex 登录：' + label));
    assert.ok(!(r.stdout + r.stderr).includes('private-marker'));
  }
});

test('run 明确未登录才提前失败，未知或已登录仍须确认，拒绝后没有 exec', async t => {
  const { root, app, env, auth, cli } = await fixture(t);
  auth('{}');
  const run = () => pigeon(['run', '--json', '--cwd', root, '--', '检查登录'], env);
  cli("echo 'Not logged in'; exit 1");
  assert.equal((await run()).code, 3);
  assert.equal(app.asks.length, 0);
  for (const body of ["echo 'private-marker' >&2; exit 1", "echo 'Logged in using ChatGPT'"]) {
    cli(body);
    const r = await run();
    assert.equal(r.code, 1);
    assert.ok(!JSON.stringify([r, app.asks, app.events]).includes('private-marker'));
  }
  assert.deepEqual(app.asks.map(a => a.rule), ['confirm', 'confirm']);
  assert.deepEqual(fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n'), Array(3).fill('login status'));
  assert.ok(!fs.existsSync(path.join(env.PIGEON_HOME, 'running')));
});
