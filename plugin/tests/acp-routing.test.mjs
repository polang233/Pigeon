// 经真实 CLI 和看护进程走完一轮。所有程序、配置和会话都隔离在临时 HOME。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { deadPort, makeEnv, pigeon, until, FIX } from './helpers.mjs';

function sandbox(t, mode = 'stream') {
  const e = makeEnv();
  t.after(e.cleanup);
  const dir = path.join(e.root, 'bin'), cwd = path.join(e.root, 'demo project');
  fs.mkdirSync(dir);
  fs.mkdirSync(cwd);
  const log = path.join(e.root, 'acp.log');
  const env = { ...e.env, PIGEON_BIN_DIRS: dir, PIGEON_APPS_DIRS: dir };
  const json = async (...args) => {
    const r = await pigeon([args[0], '--json', ...args.slice(1)], env);
    assert.ok(r.stdout, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /fake-secret/);
    return JSON.parse(r.stdout);
  };
  function install(name, before = '', behavior = mode) {
    fs.writeFileSync(path.join(dir, name), '#!/bin/sh\nexport FAKE_ACP_LOG="$HOME/acp.log"\n' + before + '\nexec "' + process.execPath + '" "' +
      path.join(FIX, 'fake-acp.mjs') + '" ' + behavior + ' "$@"\n', { mode: 0o755 });
  }
  return { ...e, env, json, cwd, install, records: () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('只添加 ACP 不创建入口、不改 MCP，四家按固定参数握手，探测与真实派活分开', async t => {
  const e = sandbox(t), { json } = e;
  e.env.PIGEON_PORT = String(await deadPort());
  for (const [id, cmd, ...args] of [['cursor', 'cursor-agent', 'acp'], ['gemini', 'gemini', '--acp'],
    ['copilot', 'copilot', '--acp', '--stdio'], ['opencode', 'opencode', 'acp']]) {
    e.install(cmd);
    assert.equal((await json('agents', 'test', id, '--places', 'acp')).ok, false);
    assert.ok((await json('agents', 'add', id, '--places', 'acp')).ok);
    const f = (await json('agents', 'list')).agents.find(x => x.id === id);
    assert.deepEqual(f.acp, { enabled: true, available: true, command: [cmd, ...args].join(' ') });
    assert.deepEqual(f.added.places, ['acp']);
    const before = fs.readFileSync(e.settingsFile, 'utf8');
    assert.deepEqual(await json('agents', 'test', id, '--places', 'acp'), {
      ok: true, agent: id, protocolVersion: 1, agentCapabilities: { loadSession: true }, singleTurn: true,
    });
    assert.equal(fs.readFileSync(e.settingsFile, 'utf8'), before);
    assert.deepEqual(e.records().filter(x => x.pid).at(-1).args, args);
  }
  assert.equal(e.records().filter(x => x.method === 'initialize').length, 4);
  assert.equal(e.records().filter(x => x.method?.startsWith('session/')).length, 0);
  for (const rel of ['pigeon/pigeon-mcp', '.cursor/mcp.json', '.gemini/settings.json', 'Library/Application Support/Code/User/mcp.json', 'pigeon/mcp-seen.json']) {
    assert.ok(!fs.existsSync(path.join(e.root, rel)), rel);
  }
});

test('OpenCode 默认自测分开说明握手、加载声明和本机单轮限制', async t => {
  for (const mode of ['stream', 'minimal']) {
    const e = sandbox(t, mode);
    e.env.PIGEON_PORT = String(await deadPort());
    e.install('opencode');
    assert.ok((await e.json('agents', 'add', 'opencode')).ok);
    const { code, stdout } = await pigeon(['agents', 'test', 'opencode'], e.env);
    assert.equal(code, 0);
    assert.match(stdout, mode === 'stream' ? /agent 声明支持加载会话/ : /agent 未声明支持加载会话/);
    assert.match(stdout, /未验证本机续聊.*仅支持 ACP 单轮/);
    assert.doesNotMatch(stdout, /fake-secret/);
    assert.deepEqual(e.records().filter(x => x.method).map(x => x.method), ['initialize']);
  }
});

test('已有 MCP 不自动开启接活。ACP 新单、文件变化、全文、重发、移除，不能串到 Codex', async t => {
  const e = sandbox(t), { json, cwd } = e;
  e.install('cursor-agent', 'echo changed >> edited.txt');
  const git = (...args) => execFileSync('git', args, { cwd, env: { HOME: e.root, PATH: process.env.PATH } });
  git('init', '-q');
  fs.writeFileSync(path.join(cwd, 'edited.txt'), 'a');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', '初始');
  fs.writeFileSync(path.join(cwd, 'edited.txt'), 'b');
  const send = (...args) => json('new', '--agent', 'cursor', '--cwd', cwd, ...args, '--', '不用改代码');
  assert.ok((await json('agents', 'add', 'cursor')).ok);
  assert.equal((await send()).reason, 'blocked');
  assert.ok((await json('agents', 'add', 'cursor', '--places', 'acp')).ok);
  assert.equal((await send('--effort', 'high')).ok, false);
  const read = async band => {
    await until(() => e.journal().notes.some(x => x.band === band && x.state === 'home'));
    const n = await json('read', band);
    assert.equal(n.agent, 'cursor');
    assert.equal(n.answer, '你好，世界\n  🕊️');
    assert.equal(n.body, '不用改代码');
    return n;
  };
  const { band } = await send();
  const result = await read(band);
  assert.equal(result.changes.state, 'ok');
  assert.equal(result.changes.files[0].path, 'edited.txt');
  assert.equal(result.changes.files[0].preexisting, true);
  assert.equal(e.records().find(x => x.method === 'session/prompt').params.prompt[0].text, '不用改代码');
  assert.equal((await json('trail', band)).source, 'acp');
  assert.match((await json('send', '--to', band, '继续')).error, /ACP/);
  assert.equal((await read((await json('resend', band)).band)).retry_of, band);
  assert.ok((await json('agents', 'remove', 'cursor', '--places', 'acp')).ok);
  assert.ok(fs.existsSync(path.join(e.root, '.cursor/mcp.json')));
  assert.equal((await send()).reason, 'blocked');
  assert.equal(e.calls().length, 0);
});

test('ACP 鉴权失败留下可读记录，正文、stderr、错误明细不进日志', async t => {
  const e = sandbox(t, 'auth');
  e.install('opencode');
  await e.json('agents', 'add', 'opencode');
  const { band } = await e.json('new', '--agent', 'opencode', '--cwd', e.cwd, '--title', '登录测试', 'only-in-body');
  await until(() => e.journal().notes.find(n => n.band === band)?.state === 'failed');
  assert.match((await e.json('read', band)).error, /登录/);
  assert.doesNotMatch(JSON.stringify(e.journal()), /fake-secret|only-in-body/);
});

test('ACP 跳过需批准的操作且无回信时只记录权限失败', async t => {
  const e = sandbox(t, 'askEmpty');
  e.install('cursor-agent');
  await e.json('agents', 'add', 'cursor', '--places', 'acp');
  const { band } = await e.json('new', '--agent', 'cursor', '--cwd', e.cwd, '测试权限');
  await until(() => e.journal().notes.some(n => n.band === band && ['home', 'failed'].includes(n.state)));
  const result = await e.json('read', band);
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.failure, { code: 'permission' });
  assert.equal(result.answer, '');
});

for (const [id, args, mode, place, rel, container, bin = id] of [
  ['cline', ['--acp'], 'plan', 'cli-config', '.cline/data/settings/cline_mcp_settings.json', 'mcpServers'],
  ['qwen', ['--acp', '--approval-mode', 'plan'], null, 'config', '.qwen/settings.json', 'mcpServers'],
  ['kilo', ['acp'], 'ask', 'config', '.config/kilo/kilo.jsonc', 'mcp'],
  ['kimi', ['acp'], 'plan', 'config', '.kimi-code/mcp.json', 'mcpServers'],
  ['qoder', ['--acp'], 'default', 'config', '.qoder/settings.json', 'mcpServers', 'qodercli'],
  ['codebuddy', ['--acp'], 'plan', 'config', '.codebuddy/.mcp.json', 'mcpServers'],
  ['goose', ['acp'], 'approve'],
  ['vibe', [], 'ask', '', '', '', 'vibe-acp'],
]) {
  test(`${id} 安装探测、ACP 分析会话、拒权、认证失败和停止`, async t => {
    const e = sandbox(t, 'ask'), { json } = e;
    e.env.PIGEON_PORT = String(await deadPort());
    e.env.PIGEON_FROM_AGENT = 'you';
    const list = async () => (await json('agents', 'list')).agents.find(f => f.id === id);
    const send = () => json('new', '--agent', id, '--cwd', e.cwd, '--title', '分析', '请分析');
    assert.equal((await list()).acp.available, false);
    e.install(bin);
    const installed = await list();
    assert.equal(installed.acp.available, true);
    assert.equal(installed.acp.enabled, false);
    assert.equal((await send()).reason, 'blocked');

    let file, updated;
    if (rel) {
      file = path.join(e.root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const before = '{\n  // 我的服务\n  "' + container + '": { "mine": { "token": "fake-secret" } }\n}\n';
      fs.writeFileSync(file, before);
      const draft = await json('agents', 'plan', id, '--places', place);
      assert.ok(draft.preview, JSON.stringify(draft));
      const change = await json('agents', 'add', id, '--places', place, '--preview', draft.preview);
      assert.ok(change.ok, JSON.stringify(change));
      assert.equal((await list()).status[place].configured, true);
      assert.equal((await send()).reason, 'blocked');
      const added = fs.readFileSync(file, 'utf8');
      assert.match(added, /"mine".*fake-secret/);
      assert.match(added, /\/\/ 我的服务/);
      if (id === 'kilo') assert.match(added, /"type"\s*:\s*"local"/);
      const changeId = change.results[0].change;
      assert.ok((await json('changes', 'show', changeId)).ok);
      updated = before.replace('我的服务', '后来加的备注');
      fs.writeFileSync(file, added.replace('我的服务', '后来加的备注'));
      assert.equal((await json('changes', 'restore', changeId)).how, 'surgical');
      assert.equal(fs.readFileSync(file, 'utf8'), updated);
    } else {
      // 只能接活的两家：不当指挥，也不给派活权限
      assert.equal((await json('agents', 'set', id, '--send', 'yes')).ok, false);
    }

    assert.ok((await json('agents', 'add', id, '--places', 'acp')).ok);
    const probe = await json('agents', 'test', id, '--places', 'acp');
    assert.equal(probe.sessionReady, true, JSON.stringify(probe));
    const messages = () => e.records().filter(x => x.method).map(x => x.method);
    assert.deepEqual(messages(), ['initialize', 'session/new', ...(mode ? ['session/set_mode'] : [])]);
    assert.deepEqual(e.records().find(x => x.pid).args, args);
    if (rel) assert.equal(fs.readFileSync(file, 'utf8'), updated);

    const reply = await send();
    assert.ok(reply.ok, JSON.stringify(reply));
    await until(() => ['home', 'lost', 'failed', 'refused'].includes(e.journal().notes.find(n => n.band === reply.band)?.state));
    const received = await json('read', reply.band);
    assert.equal(received.state, 'home');
    assert.match(received.answer, /^未授权\n\n.*跳过/);
    assert.equal(received.failure, undefined);
    assert.ok(e.records().some(x => x.result?.outcome?.optionId === 'no'));
    assert.ok(e.records().some(x => x.result?.outcome?.outcome === 'cancelled'));
    if (mode) assert.deepEqual(e.records().filter(x => x.method === 'session/set_mode').map(x => x.params.modeId), [mode, mode]);

    e.install(bin, '', id === 'kilo' ? 'authPrompt' : 'auth');
    const authProbe = await json('agents', 'test', id, '--places', 'acp');
    if (id === 'kilo') assert.equal(authProbe.sessionReady, true);
    else assert.equal(authProbe.login, 'loggedOut');
    const unauthorized = await send();
    await until(() => e.journal().notes.find(n => n.band === unauthorized.band)?.state === 'failed');
    assert.match((await json('read', unauthorized.band)).error, /登录/);
    assert.ok(!messages().includes('authenticate'));

    if (mode) {
      e.install(bin, '', 'modeUnavailable');
      const count = messages().filter(method => method === 'session/prompt').length;
      const unavailable = await send();
      await until(() => e.journal().notes.find(n => n.band === unavailable.band)?.state === 'failed');
      assert.equal(messages().filter(method => method === 'session/prompt').length, count);
    }

    e.install(bin, '', 'hang');
    const hanging = await send();
    await until(() => e.records().some(x => x.grandchild));
    const records = e.records();
    const pids = records.flatMap(x => [x.pid, x.grandchild].filter(Number.isInteger));
    assert.ok((await json('stop', hanging.band)).ok);
    await until(() => pids.every(pid => {
      try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
    }));
    assert.equal(e.journal().notes.find(n => n.band === hanging.band)?.state, 'stopped');
    assert.doesNotMatch(JSON.stringify(e.journal()), /fake-secret/);
  });
}

for (const language of ['zh-Hans', 'zh-Hant', 'en']) {
  for (const mode of ['failed', 'disconnect']) {
    test('ACP 分类不读提示 ' + language + ' ' + mode, async t => {
      const e = sandbox(t, mode);
      e.install('opencode');
      await e.json('agents', 'add', 'opencode');
      fs.writeFileSync(e.settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(e.settingsFile)), language }));
      const { band } = await e.json('new', '--agent', 'opencode', '--cwd', e.cwd, 'test');
      const n = await until(() => e.journal().notes.find(n => n.band === band && n.state === 'failed'));
      assert.deepEqual(n.failure, { code: 'unknown' }, n.error);
      assert.doesNotMatch(n.error, /quota|额度|額度|network|网络|網路|fake-secret/i);
      if (mode === 'disconnect') assert.match(n.error, /中途退出|中途結束|exited/i);
    });
  }
}

for (const [mode, code] of [['quota', 'quota'], ['quotaText', 'quota'], ['quotaData', 'quota'], ['authPrompt', 'auth']]) {
  test('ACP 分类按对方的错误内容 ' + mode, async t => {
    const e = sandbox(t, mode);
    e.install('opencode');
    await e.json('agents', 'add', 'opencode');
    const { band } = await e.json('new', '--agent', 'opencode', '--cwd', e.cwd, 'test');
    await until(() => e.journal().notes.find(n => n.band === band && n.state === 'failed'));
    assert.equal(e.journal().notes.find(n => n.band === band).failure.code, code);
  });
}
