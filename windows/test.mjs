// Windows 传入安装目录后，直接运行包内服务。所有模拟用户数据均在临时目录中。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { stress } from './stress.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.PIGEON_TEST_APP || repo;
const win = process.platform === 'win32';
const local = path.join(repo, '.local');
fs.mkdirSync(local, { recursive: true });
const tmp = fs.mkdtempSync(path.join(local, 'Win 甲-'));
const bin = path.join(tmp, 'cli');
const appdata = path.join(tmp, 'Roaming');
const codex = path.join(tmp, '.codex');
for (const d of [bin, appdata, codex]) fs.mkdirSync(d);
for (const k of Object.keys(process.env)) if (/^(PIGEON_|CODEX_|OPENAI_|ANTHROPIC_|GROK_|MAGPIE_)/i.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp, TEMP: tmp, TMP: tmp, APPDATA: appdata,
  LOCALAPPDATA: path.join(tmp, 'Local'), CODEX_HOME: codex, XDG_CONFIG_HOME: path.join(tmp, '.config'),
  PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin, PIGEON_NO_WAKE: '1', PIGEON_PORT: '1', PIGEON_APP_RUNNING: '0' });
assert.equal(os.homedir(), tmp);
const mod = file => import(pathToFileURL(path.join(base, file)));
const { start } = await mod('windows/server.mjs');
const { findCommand, viaNode, replaceFile } = await mod('plugin/scripts/lib/windows.mjs');
const { acpPrompt } = await mod('plugin/scripts/lib/acp.mjs');
const { settingsFiles } = await mod('plugin/scripts/lib/common.mjs');
const host = await start(0);
const addr = 'http://127.0.0.1:' + host.server.address().port;
assert.notEqual(host.server.address().port, 47321);
const request = (u, data, method = data ? 'POST' : 'GET', extra = {}) => fetch(addr + u, {
  method, headers: { 'content-type': 'application/json', ...extra }, body: data ? JSON.stringify(data) : undefined,
});
const api = async (...a) => {
  const r = await request(...a);
  const data = await r.json();
  assert.equal(r.status, 200, a[0] + ' ' + data.error);
  return data;
};
const eventually = async fn => {
  for (let n = 0; n < 100; n++) {
    const v = await fn();
    if (v) return v;
    await wait(100);
  }
  assert.fail('未在时限内观察到预期状态');
};
test.after(() => { host.close(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 }); });

test('回环服务、静态资源、拒绝异源和 SSE 重连', async () => {
  assert.equal((await request('/')).status, 200);
  assert.equal((await request('/art/local/codex-pet.webp')).status, 404);
  assert.equal((await request('/api/settings', {}, 'PATCH', { origin: 'https://example.invalid' })).status, 403);
  const status = await new Promise(resolve => http.get(addr + '/', { headers: { host: 'localhost' } }, r => {
    r.resume(); resolve(r.statusCode);
  }));
  assert.equal(status, 403);
  assert.equal((await api('/api/lofts')).lofts[0].os, 'win');
  for (let n = 0; n < 2; n++) {
    const reader = (await fetch(addr + '/events', { signal: AbortSignal.timeout(4000) })).body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"detect"/);
    await api('/api/settings', { test: { n } }, 'PATCH');
    assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"settings"/);
    await reader.cancel();
  }
  if (win) assert.equal(settingsFiles()[0], path.join(appdata, 'Pigeon/settings.json'));
  assert.equal((await api('/api/settings')).test.n, 1);
  assert.ok((await api('/api/dispatch', { text: '', alive: ['codex@local'], quota: {} }, 'PUT')).ok);
  const rules = [{ id: 'w1', kw: '测试规则', to: 'codex@local', ask: true, on: true }];
  await api('/api/settings', { dispatch: { rules } }, 'PATCH');
  const suggestion = await api('/api/dispatch/suggest', { text: '测试规则', to: 'codex@local' });
  assert.equal(suggestion.rule, 'w1');
  assert.equal(suggestion.ask, true);
  await api('/api/settings', { dispatch: { rules: [] } }, 'PATCH');
  assert.equal((await request('/api/settings', { storage: { dataDir: tmp } }, 'PATCH')).status, 409);
});

test('分派接口与其他端使用相同的默认图片规则用例', async () => {
  const d = JSON.parse(fs.readFileSync(path.join(repo, 'tests/fixtures/dispatch-cases.json')));
  await api('/api/dispatch', { text: '', alive: ['codex@local', 'antigravity@local'], quota: {} }, 'PUT');
  try {
    for (const rule of d.imageRules) {
      await api('/api/settings', { dispatch: { rules: [rule] } }, 'PATCH');
      for (const c of [...d.imageCases, ...d.imageReviewCases, ...d.imageHoldoutCases].filter(c => !c.edit)) {
        const got = await api('/api/dispatch/suggest', { text: c.text });
        assert.equal(got.rule, c.hit ? rule.id : '', c.name);
      }
    }
    await api('/api/settings', { dispatch: { rules: [{ ...d.imageRules[0], kw: '@image 贴纸' }] } }, 'PATCH');
    for (const c of d.imageCases.filter(c => c.edit?.kw === '@image 贴纸')) {
      const got = await api('/api/dispatch/suggest', { text: c.text });
      assert.equal(got.rule, c.hit ? 'seed-image' : '', c.name);
    }
  } finally { await api('/api/settings', { dispatch: { rules: [] } }, 'PATCH'); }
});

test('记录正被别的进程读着时，保存会等一下再试，不丢任务', async () => {
  const denied = code => Object.assign(new Error(code), { code });
  let n = 0;
  replaceFile('a', 'b', { retry: true, rename: () => { if (++n < 4) throw denied('EPERM'); } });
  assert.equal(n, 4);
  for (const [code, retry, limit] of [['ENOENT', true, 2000], ['EPERM', false, 2000], ['EPERM', true, 0]]) {
    n = 0;
    assert.throws(() => replaceFile('a', 'b', { retry, limit, rename: () => { n++; throw denied(code); } }), { code });
    assert.equal(n, 1);
  }
  // 一直抢不到就换工具来做；工具也不行，到时限照原样报错
  let forced = 0;
  const busy = () => { throw denied('EPERM'); };
  replaceFile('a', 'b', { retry: true, rename: busy, forceAfter: 20, force: () => ++forced === 2 });
  assert.equal(forced, 2);
  assert.throws(() => replaceFile('a', 'b', { retry: true, rename: busy, limit: 60, forceAfter: 20, force: () => false }), { code: 'EPERM' });
  const result = await stress(4000, tmp, base);
  assert.deepEqual(result.errors, {});
  assert.ok(result.writes > 5 && result.reads > 20);
  assert.equal(result.saved, result.writes);
});

test('确认队列按码点判断截断、超时、拦下和放行，拒绝旧动作', async () => {
  for (const [chars, action] of [[2, 'block'], [1, 'release'], [1, 'timeout']]) {
    const pending = api('/api/ask', { kind: 'relay', text: '🐦', secrets: ['npm token'], chars, timeoutSec: 1 });
    const item = await eventually(async () => (await api('/api/queue')).items[0]);
    for (const old of ['mask', 'release_masked']) assert.equal((await request('/api/queue/' + item.id, { action: old })).status, 400);
    if (chars > 1) assert.equal((await request('/api/queue/' + item.id, { action: 'release' })).status, 409);
    if (action !== 'timeout') await api('/api/queue/' + item.id, { action });
    assert.deepEqual(await pending, { action });
  }
});

test('模拟 Magpie 自定义端口、字段白名单、关闭和恢复', async () => {
  const gateway = http.createServer((req, res) => {
    assert.equal(req.url, '/v1/magpie/quotas?kept=1');
    assert.equal(req.headers.authorization, undefined);
    res.end(JSON.stringify({ data: [{ name: 'dummy' + '@' + 'example.invalid', extra: 3, balance: { raw: true },
      windows: [{ display: 'token=sample', used: 3 }] }] }));
  });
  await new Promise(done => gateway.listen(0, '127.0.0.1', done));
  process.env.MAGPIE_PORT = String(gateway.address().port);
  try {
    for (const enabled of [true, false, true]) {
      await api('/api/settings', { integrations: { magpie: { enabled } } }, 'PATCH');
      const r = await request('/api/magpie/quotas');
      assert.equal(r.status, enabled ? 200 : 403);
      if (enabled) assert.deepEqual((await r.json()).data, [{ name: '‹账号›', windows: [{ display: '‹账号›', used: 3 }] }]);
    }
  } finally { gateway.close(); }
  assert.equal((await request('/api/magpie/quotas')).status, 502);
});

test('Codex 配置预览、接入、重复接入、MCP stdio 自测与撤销', async () => {
  const action = (name, more) => api('/api/agents/' + name, { agent: 'codex', places: ['config'], ...more });
  const file = path.join(codex, 'config.toml');
  const previous = '# keep\n';
  fs.writeFileSync(file, previous);
  for (let i = 0; i < 2; i++) {
    const p = await action('plan');
    assert.ok(p.preview, p.files?.[0]?.error);
    if (win) assert.match(p.files[0].after, /mcp\.mjs/);
    const result = await action('add', { preview: p.preview });
    assert.equal(result.ok, true, result.error || result.results?.[0]?.error);
  }
  assert.ok((await api('/api/agents')).agents.find(f => f.id === 'codex').status.config.configured);
  const probe = await action('test');
  assert.ok(probe.ok, probe.error);
  assert.ok((await action('remove')).ok);
  assert.equal(fs.readFileSync(file, 'utf8'), previous);
  if (win) {
    const foreign = previous + '[mcp_servers.pigeon]\ncommand = ' + JSON.stringify(process.execPath) + '\nargs = ["other.mjs"]\n';
    fs.writeFileSync(file, foreign);
    assert.equal((await action('plan')).preview, undefined);
    await action('remove');
    assert.equal(fs.readFileSync(file, 'utf8'), foreign);
    fs.writeFileSync(file, previous);
  }
});

test('Copilot CLI 停用只影响自己的 MCP 自测，保留 VS Code 和第三方配置', async t => {
  const dir = path.join(tmp, 'Copilot 甲');
  process.env.COPILOT_HOME = dir;
  t.after(() => { delete process.env.COPILOT_HOME; });
  const file = path.join(dir, 'mcp-config.json'), setting = path.join(dir, 'settings.json');
  const original = '{"mcpServers":{"other":{"command":"unrelated"}}}\n';
  fs.mkdirSync(dir);
  fs.writeFileSync(file, original);
  const action = (verb, place, more) => api('/api/agents/' + verb, { agent:'copilot', places:[place], ...more });
  for (const place of ['config', 'cli-mcp']) {
    const { preview } = await action('plan', place);
    assert.ok(preview);
    assert.ok((await action('add', place, { preview })).ok);
    assert.ok((await action('test', place)).ok);
  }
  fs.writeFileSync(setting, JSON.stringify({ disabledMcpServers:['pigeon'] }));
  const check = places => request('/api/agents/test', { agent:'copilot', places });
  assert.equal((await check(['config', 'cli-mcp'])).status, 400);
  assert.equal((await check(['invalid'])).status, 400);
  const denied = await check(['cli-mcp']);
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).disabled, true);
  assert.ok((await action('test', 'config')).ok);
  for (const place of ['cli-mcp','config']) assert.ok((await action('remove', place)).ok);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(setting)), { disabledMcpServers:['pigeon'] });
});

const fixture = path.join(repo, 'plugin/tests/fixtures/fake-acp.mjs');
test('新 ACP 家族的 npm 入口与 Windows 服务路由', async () => {
  for (const [agent, pkg, entry, args, name = agent] of [
    ['cline', 'cline', './bin/cline', ['--acp']],
    ['qwen', '@qwen-code/qwen-code', 'dist/index.js', ['--acp', '--approval-mode', 'plan']],
    ['kilo', '@kilocode/cli', './bin/kilo', ['acp']],
    ['kimi', '@moonshot-ai/kimi-code', 'dist/main.mjs', ['acp']],
    ['qoder', '@qoder-ai/qodercli', 'bundle/qodercli.js', ['--acp'], 'qodercli'],
    ['codebuddy', '@tencent-ai/codebuddy-code', './bin/codebuddy', ['--acp']],
  ]) {
    const root = path.join(bin, 'node_modules', pkg), script = path.join(root, entry);
    const shim = path.join(bin, name + '.cmd'), log = path.join(tmp, agent + '.log');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: pkg, bin: { [name]: entry } }));
    fs.writeFileSync(script, 'process.env.FAKE_ACP_LOG = ' + JSON.stringify(log) +
      ';process.argv.splice(2, 0, "ask");import(' + JSON.stringify(pathToFileURL(fixture).href) + ');');
    fs.writeFileSync(shim, '@exit /b 77');
    const found = findCommand(name, args, [bin]);
    assert.deepEqual(found, { command: process.execPath, args: [fs.realpathSync(script), ...args] });
    if (!win) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n', { mode: 0o755 });

    const action = verb => api('/api/agents/' + verb, { agent, places: ['acp'] });
    assert.ok((await action('add')).ok);
    try {
      const probe = await action('test');
      assert.equal(probe.sessionReady, true, probe.error);
      const reply = await api('/api/send', { text: 'Windows 服务分析', cwd: tmp, to: { loft: 'local', agent } });
      assert.ok(reply.ok, reply.error);
      const note = await eventually(async () => (await api('/api/notes')).notes.find(n => n.band === reply.band &&
        ['home', 'lost', 'failed', 'refused'].includes(n.state)));
      assert.equal(note.state, 'home', note.error);
      const full = await api('/api/notes/' + note.band);
      assert.match(full.answer, /^未授权\n\n/);
      assert.equal(full.failure, undefined);
    } finally {
      await action('remove');
    }
  }
});

test('经 npm 安装的 mmx 能找到，入口脚本交给 Node', () => {
  const root = path.join(tmp, 'mmx 前缀'), pkg = path.join(root, 'node_modules/mmx-cli'), script = path.join(pkg, 'dist/mmx.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'mmx-cli', bin: { mmx: 'dist/mmx.mjs' } }));
  fs.writeFileSync(script, '');
  fs.writeFileSync(path.join(root, 'mmx.cmd'), '@exit /b 77');
  const found = findCommand('mmx', [], [root]);
  assert.deepEqual(found, { command: process.execPath, args: [fs.realpathSync(script)] });
  assert.deepEqual(viaNode(found.args[0], ['auth']), win ? [process.execPath, [found.args[0], 'auth']] : [found.args[0], ['auth']]);
});

test('经官方 npm 命令装的 Claude Code 能找到，用包里的 claude.exe', () => {
  const root = path.join(tmp, 'claude 前缀'), pkg = path.join(root, 'node_modules/@anthropic-ai/claude-code'), exe = path.join(pkg, 'bin/claude.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'bin/claude.exe' } }));
  fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(root, 'claude.cmd'), '@exit /b 77');
  assert.deepEqual(findCommand('claude', [], [root]), { command: fs.realpathSync(exe), args: [] });
});

test('DSH 的 npm 入口交给 Node 启动，agy 认官方目录和 PATH，网络与相对目录跳过', t => {
  const root = path.join(tmp, 'npm 前缀'), pkg = path.join(root, 'node_modules/@deepseek-ai/dsh'), script = path.join(pkg, 'lib/bin.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }));
  fs.writeFileSync(script, '');
  fs.writeFileSync(path.join(root, 'dsh.cmd'), '@exit /b 77');
  const { PIGEON_BIN_DIRS, PATH } = process.env;
  t.after(() => Object.assign(process.env, { PIGEON_BIN_DIRS, PATH }));
  assert.equal(findCommand('dsh'), null, '设了 PIGEON_BIN_DIRS 就只看它');
  delete process.env.PIGEON_BIN_DIRS;
  process.env.PATH = ['relative', '\\\\server\\share', `"${root}"`].join(';');
  assert.deepEqual(findCommand('dsh', ['x']), { command: process.execPath, args: [fs.realpathSync(script), 'x'] });
  process.env.PATH = 'relative;\\\\server\\share';
  const agy = path.join(process.env.LOCALAPPDATA, 'agy/bin/agy.exe');
  assert.equal(findCommand('agy'), null);
  fs.mkdirSync(path.dirname(agy), { recursive: true });
  fs.writeFileSync(agy, '');
  assert.equal(findCommand('agy').command, fs.realpathSync(agy));
  fs.rmSync(agy);
});

test('反重力额度：只认已知的桶，不带出账号和报错，未安装、超时和坏数据分开报', async () => {
  const { agyUsage, quotaOf } = await mod('windows/agy.mjs');
  const bucket = (id, window, remaining_fraction, more) => ({ id, window, remaining_fraction, reset_time: '2026-12-22T05:57:08.000Z', ...more });
  const report = { status: 'SUCCESS', account: 'private', command: { name: 'usage', data: { groups: [
    { display_name: 'private', buckets: [bucket('gemini-weekly', 'weekly', .8123), bucket('gemini-5h', '5h', 1.02), bucket('other-5h', '5h', .5)] },
    { buckets: [bucket('3p-weekly', 'weekly', 0, { reset_time: 'private' }), bucket('3p-5h', 'weekly', .5)] }] } } };
  const file = path.join(tmp, 'fake-agy.mjs');
  const use = code => fs.writeFileSync(file, code);
  use('if (process.argv.slice(2).join() !== "usage,--json" || process.env.PIGEON_FROM_AGENT) process.exit(3); console.log(' + JSON.stringify(JSON.stringify(report)) + ')');
  const [one, two] = await Promise.all([agyUsage(process.execPath, [file]), agyUsage(process.execPath, [file])]);
  assert.equal(one, two, '同时来的请求只跑一次');
  assert.deepEqual(one.groups, [
    { id: 'gemini', windows: [{ window: 'weekly', remaining: 81.23, resetsAt: '2026-12-22T05:57:08.000Z' }, { window: '5h', remaining: 100, resetsAt: '2026-12-22T05:57:08.000Z' }] },
    { id: '3p', windows: [{ window: 'weekly', remaining: 0, resetsAt: '' }] }]);
  assert.doesNotMatch(JSON.stringify(one), /private/);
  use('process.exit(1)');
  assert.deepEqual(await agyUsage(process.execPath, [file]), { ok: false, code: 'unavailable' });
  use('setInterval(() => {}, 1000)');
  assert.deepEqual(await agyUsage(process.execPath, [file], 600), { ok: false, code: 'timeout' });
  for (const [text, code] of [['{', 'invalid'], ['{}', 'invalid'], ['{"status":{"toString":1,"valueOf":1}}', 'invalid'], ['{"status":"error","message":"private"}', 'unavailable']]) assert.deepEqual(quotaOf(text), { ok: false, code });

  assert.equal((await request('/api/antigravity/usage', {})).status, 403, '只接受本机页面');
  assert.equal((await request('/api/antigravity/usage', { a: 1 }, 'POST', { origin: addr })).status, 400);
  assert.deepEqual(await api('/api/antigravity/usage', {}, 'POST', { origin: addr }), { ok: false, code: 'missing' });
  assert.equal((await api('/api/agents/models')).antigravity.cli, false);
  const setup = await api('/api/setup');
  assert.equal(setup.node.path, process.execPath);
  assert.ok(setup.capabilities.agyQuota && setup.capabilities.agentModels);
});

test('识别 npm 启动器，实际派发给模拟 Copilot，收件、全文与权限拒绝', async t => {
  const action = name => api('/api/agents/' + name, { agent: 'copilot', places: ['acp'] });
  assert.equal((await action('test')).ok, false);
  const dir = path.join(bin, 'node_modules/@github/copilot');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: 'cli.mjs' } }));
  fs.writeFileSync(path.join(dir, 'cli.mjs'), "if (process.env.FAKE_ACP_LOG) throw Error('unexpected sender environment');process.env.FAKE_ACP_LOG=" + JSON.stringify(path.join(tmp, 'acp.log')) + ";process.argv.splice(2,0,'ask');await import(" + JSON.stringify(pathToFileURL(fixture).href) + ");");
  fs.writeFileSync(path.join(bin, 'copilot.cmd'), '@exit /b 77');
  assert.deepEqual(findCommand('copilot', [], [bin]).args, [fs.realpathSync(path.join(dir, 'cli.mjs'))]);
  if (!win) fs.writeFileSync(path.join(bin, 'copilot'), '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(dir, 'cli.mjs') + '" "$@"\n', { mode: 0o755 });
  assert.equal((await action('add')).ok, true);
  process.env.FAKE_ACP_LOG = path.join(tmp, 'must-not-be-used.log');
  t.after(() => { delete process.env.FAKE_ACP_LOG; });
  const test = await action('test');
  assert.ok(test.ok, test.error);
  const text = '中文 & | %PATH% "原文"';
  const result = await api('/api/send', { text, cwd: tmp, to: { loft: 'local', agent: 'copilot' } });
  assert.ok(result.ok, result.error);
  const row = await eventually(async () => (await api('/api/notes')).notes.find(n => n.band === result.band && ['home', 'failed'].includes(n.state)));
  assert.equal(row.state, 'home');
  const detail = await api('/api/notes/' + row.band);
  assert.equal(detail.body, text);
  assert.match(detail.answer, /^未授权\n\n/);
  assert.equal(detail.failure, undefined);
  // 对话频道里新开的活和它的重发，都带着频道的对话
  const chan = { loft: 'local', agent: 'codex', session: '01900000-0000-7000-8000-00000000abcd', root: '01900000-0000-7000-8000-00000000dcba' };
  const done = band => eventually(async () => (await api('/api/notes')).notes.find(n => n.band === band && ['home', 'lost', 'failed', 'refused'].includes(n.state)));
  const fresh = await api('/api/send', { text: '新开', cwd: tmp, to: { loft: 'local', agent: 'copilot' }, origin: chan });
  assert.ok(fresh.ok, fresh.error);
  const again = await api('/api/send', { retry_of: (await done(fresh.band)).band });
  assert.ok(again.ok, again.error);
  for (const band of [fresh.band, again.band]) {
    const { from } = await done(band);
    assert.deepEqual(from, { loft: 'local', agent: 'you', session: '', title: '', origin: chan });
  }
  const page = { origin: addr, 'x-pigeon-snooze': host.snoozeUIToken };
  const pause = { snooze: { copilot: { until: 0, reason: '暂离' } } };
  assert.equal((await request('/api/settings', pause, 'PATCH', { origin: addr })).status, 403);
  await api('/api/settings', pause, 'PATCH', page);
  await api('/api/settings', { dispatch: { rules: [{ id: 'pause-rule', kw: '停用测试', to: 'copilot@local', ask: true }] } }, 'PATCH');
  await api('/api/dispatch', { text: '', alive: ['copilot@local'] }, 'PUT');
  assert.deepEqual(await api('/api/dispatch/suggest', { text: '停用测试', from: 'copilot@local' }), {
    rule: 'pause-rule', suggested: '', fb: false, ask: false, snoozed: 'copilot@local',
  });
  const body = { text: '停用测试', cwd: tmp, to: { loft: 'local', agent: 'copilot' } };
  const refused = await api('/api/send', body);
  assert.equal(refused.reason, 'snoozed');
  assert.match(refused.error, /暂离/);
  assert.equal((await request('/api/send', { ...body, snoozeOk: true }, 'POST', { origin: addr })).status, 403);
  assert.equal((await request('/api/runs/pg-snooze01/resend', { snoozeOk: true }, 'POST')).status, 403);
  const approved = await api('/api/send', { retry_of: refused.band, snoozeOk: true }, 'POST', page);
  assert.equal((await done(approved.band)).state, 'home');
  assert.equal((await api('/api/send', body)).reason, 'snoozed');
  await api('/api/settings', { snooze: { copilot: null } }, 'PATCH', page);
  assert.equal((await api('/api/dispatch/suggest', { text: '停用测试' })).suggested, 'copilot@local');
  await api('/api/settings', { dispatch: { rules: [] } }, 'PATCH');
  const writing = { text: '润色一封欢迎邮件', from: 'you' };
  const smart = (await api('/api/dispatch/suggest', writing)).smart;
  assert.equal(smart.choices[0].agent, 'copilot');
  assert.equal(smart.choices[0].limited, true);
  assert.deepEqual((await api('/api/dispatch/suggest', { text: '修改 src/main.ts' })).smart.choices, []);
  await api('/api/settings', pause, 'PATCH', page);
  assert.deepEqual((await api('/api/dispatch/suggest', writing)).smart.choices, []);
  await api('/api/settings', { snooze: { copilot: null } }, 'PATCH', page);
  await api('/api/settings', { dispatch: { smart: false } }, 'PATCH');
  assert.equal((await api('/api/dispatch/suggest', writing)).smart, undefined);
  await api('/api/settings', { dispatch: { smart: null } }, 'PATCH');
  assert.ok((await action('remove')).ok);
});

test('两棵进程树单独取消，孙进程一并退出', async () => {
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const tasks = [1, 2].map(i => {
    const log = path.join(tmp, 'hang' + i);
    const controller = new AbortController();
    const done = acpPrompt({ command: process.execPath, args: [fixture, 'hang'], cwd: tmp, text: '等待',
      env: { ...process.env, FAKE_ACP_LOG: log }, timeoutMs: 12000, signal: controller.signal }).catch(e => e.code);
    return { controller, done, log };
  });
  try {
    for (const t of tasks) t.pid = await eventually(() => fs.existsSync(t.log) && fs.readFileSync(t.log, 'utf8').match(/"grandchild":(\d+)/)?.[1]);
    for (const t of tasks) {
      assert.ok(alive(+t.pid));
      t.controller.abort();
      assert.equal(await t.done, 'cancelled');
      await eventually(() => !alive(+t.pid));
    }
  } finally { for (const t of tasks) t.controller.abort(); }
});

test('模拟 Codex 经 MCP 派单给模拟 Copilot ACP，必须同一连接取回口令', { timeout: 30000 }, async t => {
  const file = path.join(bin, 'node_modules/@github/copilot/cli.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(file), 'package.json'), JSON.stringify({ name: '@github/copilot', bin: 'cli.mjs' }));
  fs.writeFileSync(path.join(bin, 'copilot.cmd'), '@exit /b 77');
  fs.writeFileSync(file, `
import { createInterface } from 'node:readline';
const send = obj => console.log(JSON.stringify({ jsonrpc: '2.0', ...obj }));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
  if (method === 'session/new') send({ id, result: { sessionId: 'win-test' } });
  if (method === 'session/prompt') {
    if (process.env.PIGEON_CHECK_CLIENT || !process.cwd().includes('pigeon-check-')) process.exit(2);
    const text = params.prompt[0].text.match(/PIGEON-[A-F0-9]{12}/)[0];
    send({ method: 'session/update', params: { sessionId: 'win-test',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}`);
  if (!win) fs.writeFileSync(path.join(bin, 'copilot'), '#!/bin/sh\nexec "' + process.execPath + '" "' + file + '" "$@"\n', { mode: 0o755 });
  const action = (name, agent) => api('/api/agents/' + name, { agent, places: [agent === 'codex' ? 'config' : 'acp'] });
  for (const agent of ['codex', 'copilot']) assert.ok((await action('add', agent)).ok);
  await api('/api/settings', { leads: [{ agent: 'codex', loft: 'local', place: 'config' }] }, 'PATCH');
  const { tomlFind } = await mod('plugin/scripts/lib/cfgedit.mjs');
  const { values: value } = tomlFind(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8'), ['mcp_servers', 'pigeon']);
  async function connect() {
    const child = spawn(value.command, value.args, { cwd: tmp, windowsHide: true, stdio: ['pipe','pipe','ignore'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const exit = new Promise(resolve => child.on('close', resolve));
    t.after(async () => { child.stdin.end(); await exit; });
    let id = 0;
    async function rpc(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      for (;;) {
        const data = await lines.next();
        assert.ok(!data.done);
        const msg = JSON.parse(data.value);
        if (msg.id === id) return msg.result;
      }
    }
    await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'codex', version: 'fixture' } });
    const call = async (name, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text);
    assert.ok((await call('pigeon_whoami')).youAreLead);
    return call;
  }
  const lead = await connect(), other = await connect();
  const sent = await lead('pigeon_verify', { agent: 'copilot' });
  assert.ok(sent.ok, sent.error);
  const band = sent.band;
  await eventually(async () => (await api('/api/notes')).notes.some(n => n.band === band && n.state === 'home'));
  assert.equal((await other('pigeon_read', { band })).verification.retrieved, undefined);
  const reply = await lead('pigeon_wait', { band, timeout_min: 0.2 });
  assert.equal(reply.verification.matched, true);
  assert.equal((await api('/api/setup')).checked.find(v => v.lead === 'codex').agent, 'copilot');
  for (const agent of ['codex', 'copilot']) assert.ok((await action('remove', agent)).ok);
});

test('Windows 能力、目录校验和检查更新均不依赖启动外网请求', async () => {
  const setup = await api('/api/setup');
  assert.equal(setup.platform, 'windows');
  assert.equal(setup.capabilities.notch, false);
  assert.ok(['zh-Hans','zh-Hant','en'].includes((await api('/api/lang')).system));
  assert.match(setup.version.app, /^\d+\.\d+\.\d+/);
  assert.ok(setup.capabilities.projectChannels);
  assert.equal((await api('/api/version')).app, setup.version.app);
  assert.equal((await request('/api/version/check', {})).status, 403);
  assert.equal((await request('/api/version/check', { url: 'invalid' }, 'POST', { origin: addr })).status, 400);
  const dir = path.join(tmp, '项目 A');
  fs.mkdirSync(dir);
  assert.equal((await api('/api/projects/validate', { path: dir })).path, fs.realpathSync(dir));
  for (const p of ['relative', '//server/share', path.parse(tmp).root, dir + '/../', dir + '/absent', settingsFiles()[0]]) {
    assert.equal((await request('/api/projects/validate', { path: p })).status, 400);
  }
  fs.rmdirSync(dir);
  assert.equal((await request('/api/send', { to: { loft:'local', agent:'copilot' }, text:'测试', cwd:dir })).status, 400);
  const { checker, releaseInfo } = await mod('windows/release.mjs');
  let calls = 0, now = 0;
  const item = { draft:false, prerelease:false, tag_name:'v1.10.0', html_url:'https://github.com/polang233/Pigeon/releases/tag/v1.10.0' };
  const prefix = '文'.repeat(5461);
  for (const body of [undefined, null, 3, [], {}]) assert.ok(!('notes' in releaseInfo({ ...item, body }, '1.0.0')));
  for (const [body, expected] of [['- 说明\n', '- 说明\n'], [prefix + '🕊️', prefix], [prefix + 'e\u0301', prefix], [prefix + '!?', prefix + '!']]) {
    assert.equal(releaseInfo({ ...item, body }, '1.0.0').notes, expected);
  }
  const check = checker(async () => { calls++; return releaseInfo(item, '1.9.9'); }, () => now);
  assert.equal(calls, 0);
  const pending = check();
  assert.equal((await check()).code, 'busy');
  assert.equal((await pending).status, 'available');
  assert.equal((await check()).code, 'rate_limited');
  assert.equal(calls, 1);
  now = 61000;
  assert.equal((await check()).latestVersion, '1.10.0');
  assert.equal(releaseInfo({ ...item, html_url:item.html_url + '?x' }, '').code, 'invalid');
  assert.equal(releaseInfo({ ...item, prerelease:true }, '').ok, false);
  assert.equal(releaseInfo(item, '1.0.0-dev.1').status, 'unknown');
});

test('Magpie 顾问默认只读，预览端口必须与本机一致，后台不继承发件凭据', async () => {
  const calls = [], model = 'sample/chat';
  let unblock;
  const hold = new Promise(done => { unblock = done; });
  const gateway = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    calls.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data:[{ id:model }] }));
    assert.equal(req.url, '/v1/chat/completions');
    let input = '';
    for await (const chunk of req) input += chunk;
    const data = JSON.parse(input);
    assert.equal(data.model, model);
    assert.equal(data.stream, false);
    assert.equal(data.tools, undefined);
    assert.equal(input.includes('PIGEON_LOCAL_SENTINEL'), false);
    await hold;
    res.end(JSON.stringify({ model, choices:[{ finish_reason:'stop', message:{ role:'assistant',
      content:JSON.stringify({ text:'请检查本机接入。', intent:'diagnose' }) } }] }));
  });
  await new Promise(done => gateway.listen(0, '127.0.0.1', done));
  const localPort = gateway.address().port;
  process.env.MAGPIE_PORT = String(localPort);
  process.env.PIGEON_ADVISOR_MAGPIE_PORT = '1';
  process.env.OPENAI_API_KEY = 'PIGEON_LOCAL_SENTINEL';
  const query = { agent:'magpie', lang:'zh-Hans', model, message:'接收端怎么选', facts:[], gatewayPort:localPort };
  const endpoint = '/api/assistant/advice';
  const ask = async (changes, status = 200) => {
    const response = await request(endpoint, { ...query, ...changes }, 'POST', { origin:addr });
    assert.equal(response.status, status);
    return response.json();
  };
  try {
    assert.equal((await api('/api/magpie/models')).localPort, localPort);
    assert.equal((await ask({}, 403)).code, 'disabled');
    await api('/api/settings', { advisor:{ enabled:true } }, 'PATCH');
    assert.equal((await ask({}, 403)).code, 'disabled');
    await api('/api/settings', { advisor:{ magpie:true } }, 'PATCH');
    assert.equal((await request(endpoint, query)).status, 403);
    assert.equal((await request(endpoint, query, 'POST', { origin:'https://example.invalid' })).status, 403);
    assert.equal((await request(endpoint, null, 'GET', { origin:addr })).status, 405);
    assert.equal((await request(endpoint + '?q=1', query, 'POST', { origin:addr })).status, 400);
    for (const headers of [{ 'content-encoding':'identity' }, { 'content-type':'application/json;charset=utf-16' }]) {
      assert.equal((await request(endpoint, query, 'POST', { origin:addr, ...headers })).status, 400);
    }
    assert.equal((await ask({ gatewayPort:1 }, 503)).code, 'unavailable');
    assert.equal((await ask({ gatewayPort:String(localPort) }, 503)).code, 'unavailable');
    assert.equal((await ask({ extra:true }, 400)).code, 'invalid');
    const invalid = await fetch(addr + endpoint, { method:'POST', headers:{'content-type':'application/json',origin:addr},
      body:JSON.stringify(query).replace('{','{"agent":"magpie",') });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, 'invalid');
    assert.deepEqual(calls, ['GET /v1/models']);
    const pending = ask();
    try {
      await eventually(() => calls.includes('POST /v1/chat/completions'));
      assert.equal((await ask({}, 409)).code, 'busy');
    } finally { unblock(); }
    assert.deepEqual(await pending, { ok:true, text:'请检查本机接入。', intent:'diagnose', agent:'magpie' });
    assert.deepEqual(calls, ['GET /v1/models','GET /v1/models','POST /v1/chat/completions']);
    await api('/api/settings', { integrations:{ magpie:{ enabled:false } } }, 'PATCH');
    assert.equal((await ask({}, 403)).code, 'disabled');
    assert.equal(calls.length, 3);
    assert.equal(process.env.PIGEON_ADVISOR_MAGPIE_PORT, '1');
  } finally {
    gateway.close();
    delete process.env.OPENAI_API_KEY;
    unblock();
    delete process.env.PIGEON_ADVISOR_MAGPIE_PORT;
  }
});

test('OpenCode 仅允许同一发起人明确续聊本机根任务，加载失败不另开任务', async () => {
  const trace = path.join(tmp, 'trace.log'), mode = path.join(tmp, 'mode');
  const dir = path.join(bin, 'node_modules/opencode-ai');
  fs.mkdirSync(dir, { recursive:true });
  const file = path.join(dir, 'serve.mjs');
  const fixture = pathToFileURL(path.join(repo, 'plugin/tests/fixtures/fake-acp-load.mjs')).href;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name:'opencode-ai', bin:{ opencode:'serve.mjs' } }));
  fs.writeFileSync(mode, 'explicit');
  fs.writeFileSync(file, "import fs from 'node:fs';process.env.ACP_TRACE=" + JSON.stringify(trace)
    + ";process.argv.splice(2,0,fs.readFileSync(" + JSON.stringify(mode) + ",'utf8'));await import(" + JSON.stringify(fixture) + ");");
  if (win) fs.writeFileSync(path.join(bin, 'opencode.cmd'), '@exit /b 77');
  else fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\nexec "' + process.execPath + '" "' + file + '" "$@"\n', { mode:0o755 });
  const agent = 'opencode';
  const to = { agent, loft:'local', session:'' };
  const add = await api('/api/agents/add', { agent, places:['acp'] });
  assert.ok(add.ok, add.error);
  await api('/api/settings', { agents:{ opencode:{ resume:true, resumeSince:Date.now() } } }, 'PATCH');
  const first = await api('/api/send', { to, text:'第一轮', cwd:tmp });
  assert.ok(first.ok, first.error);
  const read = band => eventually(async () => (await api('/api/notes')).notes
    .find(n => n.band === band && ['home','refused','lost','failed'].includes(n.state)));
  const root = await read(first.band);
  assert.equal(root.state, 'home', root.error);
  assert.equal(root.to.acpResume, true);
  assert.equal(root.answer_preview, '新回复');
  assert.equal(root.track, undefined);
  assert.equal(root.to.session, first.band);
  assert.ok(!JSON.stringify(root).includes('ses_原始编号'));
  const follow = { to:{ ...to, session:first.band, acpResume:true }, text:'继续' };
  // 对话频道里派的活：新开和接着说都记在频道的对话下，发件人仍是用户，不影响续聊核对
  const chan = { loft:'local', agent:'codex', session:'01900000-0000-7000-8000-00000000abcd', root:'01900000-0000-7000-8000-00000000abcd' };
  assert.equal(root.from.origin, undefined, '目录频道的不带');
  for (const origin of ['x', [chan.session], {}, { ...chan, agent:'you' }, { ...chan, session:'../x' }, { ...chan, session:chan.session + '\n' },
    { ...chan, root:'--x' }, { ...chan, loft:'a\u0000' }, { ...chan, title:'冒充' }]) {
    assert.equal((await request('/api/send', { to, text:'格式不对', cwd:tmp, origin })).status, 400, JSON.stringify(origin));
  }
  assert.equal((await request('/api/send', { to, text:'冒充', cwd:tmp, from:{ origin:chan } })).status, 400);
  assert.equal((await request('/api/send/origin', { send_id:'made-up' })).status, 404);
  for (const recipient of [{ session:'ses_原始编号' }, {session:first.band+'@local'}, {session:''},
    { acpResume:false }, { agent:'gemini' }, { loft:'other' }]) {
    assert.ok((await request('/api/send', { ...follow, to:{...follow.to,...recipient} })).status >= 400);
  }
  const { patchNote } = await mod('plugin/scripts/lib/journal.mjs');
  await patchNote(first.band, { from:{agent:'codex',loft:'local'} });
  assert.equal((await read(first.band)).to.acpResume, false);
  assert.equal((await request('/api/send', follow)).status, 409);
  await patchNote(first.band, { from:{agent:'you',loft:'local'} });
  const next = await api('/api/send', { ...follow, origin:chan });
  assert.ok(next.ok, next.error);
  const result = await read(next.band);
  assert.equal(result.state, 'home', result.error);
  assert.equal(result.to.session, first.band);
  assert.deepEqual(result.from, { loft:'local', agent:'you', session:'', title:'', origin:chan });
  assert.equal((await request('/api/send', { ...follow, to:{...follow.to,session:next.band} })).status, 409);
  fs.writeFileSync(mode, 'missing');
  const failed = await api('/api/send', follow);
  assert.ok(failed.ok, failed.error);
  assert.notEqual((await read(failed.band)).state, 'home');
  await api('/api/settings', { agents:{ opencode:{ resume:false } } }, 'PATCH');
  assert.equal((await request('/api/send', follow)).status, 409);
  const methods = fs.readFileSync(trace,'utf8').trim().split('\n').map(s => JSON.parse(s).method);
  assert.equal(methods.filter(m => m === 'session/new').length, 1);
  assert.equal(methods.filter(m => m === 'session/load').length, 2);
  assert.equal(methods.filter(m => m === 'session/prompt').length, 2);
});

test('Claude Code 接项目目录：默认只读、可改留变更、可续聊、可停止、edit 确认入队', async () => {
  const fixture = path.join(repo, 'plugin/tests/fixtures/fake-claude.mjs');
  const proj = path.join(tmp, 'proj-claude');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'a.txt'), '旧');
  // 安装包验收时 PATH 里没有 git，和 changes.mjs 一样按固定位置找
  execFileSync(win ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe') : '/usr/bin/git', ['init', '-q', proj]);
  fs.writeFileSync(path.join(tmp, 'scenario'), 'ok');
  // Windows 上只认 claude.exe，.cmd 不算。用系统自带的编译器做一个替身，把参数和标准输入输出原样交给模拟程序
  if (win) {
    const source = path.join(tmp, 'claude.cs');
    fs.writeFileSync(source, `using System.Diagnostics; using System.Linq;
class Claude { static int Main(string[] args) {
  var info = new ProcessStartInfo(@"${process.execPath}", string.Join(" ", new[] { @"${fixture}" }.Concat(args).Select(a => "\\"" + a + "\\""))) { UseShellExecute = false };
  using (var p = Process.Start(info)) { p.WaitForExit(); return p.ExitCode; }
} }`);
    execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/nologo', '/codepage:65001', '/r:System.Core.dll', '/out:' + path.join(bin, 'claude.exe'), source]);
  }
  else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
  const add = await api('/api/agents/add', { agent: 'claude', places: ['cli'] });
  assert.ok(add.ok, add.error);
  const to = { agent: 'claude', loft: 'local', session: '' };
  const readNote = band => eventually(async () => (await api('/api/notes')).notes
    .find(n => n.band === band && ['home', 'refused', 'lost', 'stopped'].includes(n.state)));
  const releaseEdit = async band => {
    const q = await eventually(async () => (await api('/api/queue')).items.find(x => x.band === band));
    assert.equal(q.kind, 'edit');
    assert.equal(q.project, fs.realpathSync(proj));
    assert.equal((await api('/api/queue/' + q.id, { action: 'release' })).action, 'release');
  };
  // 不带目录保持纯文字
  const plain = await api('/api/send', { to, text: '纯文字' });
  const plainNote = await readNote(plain.band);
  assert.deepEqual([plainNote.state, plainNote.access, plainNote.to.acpResume], ['home', undefined, undefined]);
  assert.equal((await request('/api/send', { to, text: '越权', sandbox: 'workspace-write' })).status, 400);
  assert.equal((await request('/api/send', { to, text: '越权', cwd: proj, sandbox: 'danger-full-access' })).status, 400);
  // 带目录默认只读
  const ro = await api('/api/send', { to, text: '只看项目', cwd: proj });
  const roNote = await readNote(ro.band);
  assert.deepEqual([roNote.state, roNote.access, roNote.to.acpResume, roNote.track], ['home', 'read', true, undefined]);
  assert.deepEqual(roNote.changes?.files, []);
  // 带目录可改，保留文件变更，并可按编号续聊（默认回到只读）
  const rw = await api('/api/send', { to, text: '改文件', cwd: proj, sandbox: 'workspace-write' });
  assert.equal(rw.state, 'asking');
  assert.ok(!fs.existsSync(path.join(proj, 'made.txt')));
  await releaseEdit(rw.band);
  const rwNote = await readNote(rw.band);
  assert.deepEqual([rwNote.state, rwNote.access], ['home', 'edit']);
  assert.deepEqual(rwNote.changes?.files.map(f => f.path), ['made.txt']);
  const full = await api('/api/notes/' + rw.band);
  assert.equal(full.access, 'edit');
  assert.equal(full.answer, '收到 🕊️');
  const follow = await api('/api/send', { to: { ...to, session: ro.band, acpResume: true }, text: '接着看' });
  const followNote = await readNote(follow.band);
  assert.deepEqual([followNote.state, followNote.access, followNote.to.session], ['home', 'read', ro.band]);
  assert.equal((await request('/api/send', { to: { ...to, session: plain.band, acpResume: true }, text: '不能续' })).status, 409);
  // 手动停止保留已有改动
  fs.rmSync(path.join(proj, 'made.txt'), { force: true });
  fs.writeFileSync(path.join(tmp, 'scenario'), 'hang');
  const hanging = await api('/api/send', { to, text: '改到一半', cwd: proj, sandbox: 'workspace-write' });
  assert.equal(hanging.state, 'asking');
  await releaseEdit(hanging.band);
  await eventually(async () => fs.existsSync(path.join(proj, 'made.txt')));
  const stopped = await api('/api/notes/' + hanging.band + '/stop', {});
  assert.equal(stopped.ok, true);
  const stopNote = await readNote(hanging.band);
  assert.equal(stopNote.state, 'stopped');
  const withChanges = await eventually(async () => (await api('/api/notes')).notes.find(n => n.band === hanging.band)?.changes);
  assert.deepEqual(withChanges.files.map(f => f.path), ['made.txt']);
  // edit 确认入队带目录并可放行
  const asking = request('/api/ask', { kind: 'edit', band: 'b-eeeeeeeeee', from: { agent: 'codex', loft: 'local' },
    to: { agent: 'claude', loft: 'local', session: '' }, preview: '改文件', text: '改文件', chars: 3, project: proj });
  const q = await eventually(async () => (await api('/api/queue')).items.find(x => x.kind === 'edit'));
  assert.equal(q.project, proj);
  assert.equal((await api('/api/queue/' + q.id, { action: 'release' })).action, 'release');
  assert.equal((await (await asking).json()).action, 'release');
});

test('验收：CLI 到 SSE 和快照，用户结论优先于并发的指挥写入', async () => {
  const { pigeonDir, runsDir } = await mod('plugin/scripts/lib/common.mjs');
  const { addNote } = await mod('plugin/scripts/lib/journal.mjs');
  const band = 'b-00000ae501', runId = 'pg-review01';
  const session = '0199cccc-3333-7000-8000-000000000003';
  const from = { loft: 'local', agent: 'codex', session };
  const to = { loft: 'local', agent: 'claude', session: 'receiver' };
  const now = Date.now();
  await api('/api/settings', { leads: [{ loft: 'local', agent: 'codex' }] }, 'PATCH');
  await addNote({ band, from, to, state: 'home', updated: now, answer_preview: '已交回' });
  fs.mkdirSync(runsDir(), { recursive: true });
  fs.writeFileSync(path.join(runsDir(), runId + '.meta.json'),
    JSON.stringify({ id: runId, from, status: 'done', updated: now, summary: '已交回' }));
  const origin = { origin: addr };
  const route = id => '/api/tasks/' + id + '/review';
  const cli = (id, ...args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(base, 'plugin/scripts/pigeon.mjs'), 'check', id, ...args, '--json'],
      { env: { ...process.env, CODEX_THREAD_ID: session }, windowsHide: true, timeout: 8000 }, (err, out) => {
        try { resolve(JSON.parse(out)); } catch { reject(err || Error(out)); }
      });
  });
  const stream = (await fetch(addr + '/events', { signal: AbortSignal.timeout(8000) })).body.getReader();
  const decoder = new TextDecoder();
  const event = async id => {
    let buf = '';
    for (;;) {
      const { done, value } = await stream.read();
      assert.ok(!done, 'SSE closed before review update');
      buf += decoder.decode(value, { stream: true });
      let end;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (!line.startsWith('data: ')) continue;
        const msg = JSON.parse(line.slice(6));
        if (msg.type === 'taskReview' && msg.result?.id === id) return msg.result.review;
      }
    }
  };
  try {
    const sent = await cli(band, '--redo', '补测试');
    assert.equal(sent.review.reason, '补测试');
    assert.deepEqual(await event(band), sent.review);
    const note = async () => (await api('/api/notes')).notes.find(n => n.band === band);
    assert.deepEqual((await note()).review, sent.review);
    assert.equal((await request(route(band), { accepted: false })).status, 403);
    const [manual] = await Promise.all([
      api(route(band), { accepted: false }, 'POST', origin),
      cli(band, '--ok'),
    ]);
    assert.deepEqual([manual.review.by, manual.review.accepted, manual.review.reason], ['user', false, undefined]);
    assert.deepEqual((await note()).review, manual.review);
    assert.equal((await cli(band, '--ok')).code, 'user_review');
    assert.equal(JSON.parse(fs.readFileSync(path.join(pigeonDir(), 'bodies', band + '.review.json'))).by, 'user');

    const accepted = await cli(runId, '--ok');
    assert.deepEqual(await event(runId), accepted.review);
    assert.deepEqual((await api('/api/runs')).runs.find(r => r.id === runId).review, accepted.review);
    const undo = await api(route(runId), { accepted: false }, 'POST', origin);
    assert.equal(undo.review.by, 'user');
    assert.equal(undo.review.accepted, false);
  } finally { await stream.cancel(); }
});

test('Claude Code 当指挥：给出两条命令要用的目录，收到 hook 才算连上，选为指挥后不再要求重连', async t => {
  const before = await api('/api/setup');
  assert.deepEqual(before.claudePlugin, { installed: false, hookReceived: false });
  assert.ok(before.marketplacePath && before.pigeonScript.endsWith('pigeon.mjs'));
  const market = JSON.parse(fs.readFileSync(path.join(base, '.claude-plugin/marketplace.json')));
  const plugin = path.join(base, market.plugins[0].source);
  for (const f of ['.claude-plugin/plugin.json', 'skills/pigeon-post/SKILL.md', 'skills/codex-delegation/SKILL.md', 'hooks/hooks.json'])
    assert.ok(fs.existsSync(path.join(plugin, f)), f);
  // 源码目录里检查 Windows 专用的一份，安装包里它就是正式的 hooks.json
  const { hooks } = JSON.parse(fs.readFileSync(process.env.PIGEON_TEST_APP ? path.join(plugin, 'hooks/hooks.json') : path.join(repo, 'windows/hooks.json')));
  const run = (event, name, input, env = {}) => new Promise((resolve, reject) => {
    const command = hooks[event].flatMap(h => h.hooks).find(h => h.command.includes('/' + name + '.mjs')).command;
    const [, script] = command.match(/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/(scripts\/[\w-]+\.mjs)"$/);
    const child = execFile(process.execPath, [path.join(plugin, script)], { env: { ...process.env, ...env } },
      (e, out) => e ? reject(e) : resolve(out));
    child.stdin.end(JSON.stringify(input));
  });
  assert.match(await run('PreToolUse', 'route-codex', { tool_name: 'PowerShell', tool_input: { command: 'codex.exe exec hi' } }), /"deny"/);
  assert.equal(await run('Stop', 'reply-hint', { hook_event_name: 'Stop', session_id: 'x' }), '');

  await run('UserPromptSubmit', 'forward', { hook_event_name: 'UserPromptSubmit', prompt: '不外传' }, { PIGEON_PORT: String(host.server.address().port) });
  assert.equal((await api('/api/setup')).claudePlugin.hookReceived, true);

  const registry = path.join(tmp, '.claude/plugins/installed_plugins.json');
  fs.mkdirSync(path.dirname(registry), { recursive: true });
  fs.writeFileSync(registry, JSON.stringify({ plugins: { 'pigeon@pigeon': [{ version: '1' }] } }));
  t.after(() => fs.rmSync(path.join(tmp, '.claude'), { recursive: true, force: true }));
  assert.equal((await api('/api/setup')).claudePlugin.installed, true);
  assert.ok((await api('/api/agents/add', { agent: 'claude', places: ['plugin'] })).ok);
  await api('/api/settings', { leads: [{ agent: 'claude', loft: 'local' }] }, 'PATCH');
  assert.ok((await api('/api/agents')).leads.some(l => l.agent === 'claude'));
});

test('用户名带空格时插件目录写成 ~/ 开头；插件单独存放时用安装目录里的作业程序', async () => {
  const { marketplacePath } = await mod('windows/server.mjs');
  const { jobRunner } = await mod('plugin/scripts/lib/windows.mjs');
  const home = path.join(tmp, 'John Smith'), dir = path.join(home, 'Programs/Pigeon');
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  assert.equal(marketplacePath(dir, home), '');
  fs.writeFileSync(path.join(dir, '.claude-plugin/marketplace.json'), '{}');
  assert.equal(marketplacePath(dir, home), '~/Programs/Pigeon');
  const beside = path.join(tmp, 'cache/Pigeon.Job.exe'), installed = path.join(process.env.LOCALAPPDATA, 'Programs/Pigeon/Pigeon.Job.exe');
  assert.equal(jobRunner(beside), beside);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.writeFileSync(installed, '');
  assert.equal(jobRunner(beside), installed);
  fs.rmSync(path.join(process.env.LOCALAPPDATA, 'Programs'), { recursive: true });
});
