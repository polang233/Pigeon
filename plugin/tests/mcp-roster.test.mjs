// 通过命令行实际的 stdio 入口查清单。隔离配置、程序、身份和端口，不派活。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { estimateTokens } from '../scripts/lib/meta.mjs';

const cli = fileURLToPath(new URL('../scripts/pigeon.mjs', import.meta.url));
const added = (...places) => ({ added: { by: 'app', places } });

function fixture(t, agents) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-roster-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const env = {
    HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', PIGEON_HOME: file('pigeon'), PIGEON_NO_WAKE: '1',
    PIGEON_SETTINGS_FILE: file('settings.json'), PIGEON_PORT: String(randomInt(49152, 65536)),
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'), PIGEON_SYSTEM_LANGS: 'zh-Hans',
  };
  const write = (name, data, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), typeof data === 'string' ? data : JSON.stringify(data), { mode });
  };
  const settings = { connect: { v: 1 }, agents };
  const bin = (name, body = 'exit 1') => write('bin/' + name,
    '#!/bin/sh\necho "' + name + ' $*" >> "$HOME/calls"\n' + body + '\n', 0o700);
  const calls = () => fs.existsSync(file('calls')) ? fs.readFileSync(file('calls'), 'utf8') : '';
  // 明确模拟 Hub 离线，连随机端口也不访问。
  write('offline.mjs', `
    import http from 'node:http';
    import { EventEmitter } from 'node:events';
    http.request = () => Object.assign(new EventEmitter(), { end() { this.emit('error', Error('offline')); } });
  `);
  function run(args, input = '') {
    write('settings.json', settings);
    const out = execFileSync(process.execPath, ['--import', file('offline.mjs'), cli, ...args],
      { cwd: root, env, input, encoding: 'utf8', timeout: 10000 });
    assert.doesNotMatch(out, /PRIVATE_MARKER/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file('settings.json'))), settings);
    return out;
  }
  function query(args = {}, client = ['--client', 'codex', '--place', 'config']) {
    const input = [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'codex' } } },
      { id: 2, method: 'tools/call', params: { name: 'pigeon_agents', arguments: args } },
    ].map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
    const out = run(['mcp', '--probe', ...client], input).trim().split('\n').map(JSON.parse);
    const result = out.find(r => r.id === 2).result;
    const text = result.content[0].text;
    assert.ok(!text.includes(root));
    const data = JSON.parse(text);
    assert.equal(!!result.isError, data.ok === false);
    return data;
  }
  const one = agent => {
    const { agents } = query({ agent });
    assert.equal(agents.length, 1);
    return agents[0];
  };
  return { write, file, settings, query, one, bin, calls, list: () => JSON.parse(run(['agents', 'list', '--json'])) };
}

test('Cline、Qwen 和 Kilo 只在启用后列为可接活，说明分析权限并且不启动 CLI', t => {
  const { one, bin, calls, settings } = fixture(t, { cline: added('cli-config'), qwen: added('config'), kilo: added('config') });
  for (const [agent, mode] of [['cline', 'plan'], ['qwen', 'plan'], ['kilo', 'ask']]) {
    bin(agent);
    assert.equal(one(agent).canTakeWork, false);
    settings.agents[agent].added.places.push('acp');
    const enabled = one(agent);
    assert.equal(enabled.canTakeWork, true);
    assert.equal(enabled.login, 'unknown');
    assert.deepEqual(enabled.supports, { local: ['new'], remote: [] });
    assert.match(enabled.localNewPermissions, new RegExp(mode));
    assert.match(enabled.handoff, /代码审查/);
  }
  assert.equal(calls(), '');
});

test('清单不执行命令，点名仅取这家的登录枚举，禁用、未知和已移除不探测', t => {
  const { query, one, bin, calls, settings } = fixture(t, {
    claude: added('cli'), minimax: added(), codex: added('config'), antigravity: added(),
    deepseek: added(), cursor: added('acp'), cline: added('config'), gemini: { added: null },
  });
  bin('claude', 'echo \'{"loggedIn":true,"extra":"PRIVATE_MARKER"}\'');
  bin('mmx', 'echo \'{"method":"oauth","token_expires":"2000-01-01T00:00:00Z","extra":"PRIVATE_MARKER"}\'');
  for (const name of ['codex', 'cursor-agent', 'agy', 'dsh']) bin(name);
  const summary = query();
  assert.equal(summary.agents.length, 7);
  assert.ok(estimateTokens(JSON.stringify(summary)) < 350);
  assert.doesNotMatch(JSON.stringify(summary), /handoff|claudeCode|supports|command|login/);
  for (const id of ['claude', 'minimax']) assert.equal(summary.agents.find(a => a.id === id).available, null);
  for (const agent of ['gemini', 'unknown', '', null, ['claude']]) assert.equal(query({ agent }).ok, false);
  assert.equal(one('codex').login, 'unknown');
  assert.equal(one('cursor').login, 'unknown');
  assert.equal(calls(), '');
  const mm = one('minimax');
  assert.deepEqual([mm.detected, mm.login, mm.canTakeWork, mm.available], [true, 'expired', false, false]);
  assert.deepEqual(mm.supports, { local: ['new'], remote: [] });
  assert.equal(calls(), 'mmx auth status --output json\n');
  const c = one('claude');
  assert.deepEqual([c.claudeCode.login, c.canTakeWork, c.available], ['ok', true, true]);
  assert.deepEqual(c.supports, { local: ['new', 'send'], remote: [] });
  assert.match(c.resume, /acpResume=true.*默认只读/);
  assert.match(c.localNewPermissions, /read-only.*workspace-write/);
  assert.match(c.handoff, /不给 cwd 时只收文字.*用户确认.*不能运行命令/);
  settings.devices = { off: { local: ['minimax', 'claude'] } };
  for (const id of ['minimax', 'claude']) {
    const a = one(id);
    assert.ok(!a.canTakeWork && !a.available && !a.handoff);
  }
  assert.equal(calls(), 'mmx auth status --output json\nclaude auth status --json\n');
});

test('登录无结论不推断成功，Claude 接活必须有明确登录，MiniMax 缺命令、未登录和未知可区分', t => {
  const { one, bin, calls } = fixture(t, { claude: added('cli'), minimax: added() });
  assert.equal(one('minimax').receiverAvailable, false);
  bin('mmx', 'echo PRIVATE_MARKER');
  bin('claude', 'echo PRIVATE_MARKER');
  const mm = one('minimax'), c = one('claude');
  assert.deepEqual([mm.receiverAvailable, mm.login, mm.available], [true, 'unknown', null]);
  assert.deepEqual([c.receiverAvailable, c.login, c.canTakeWork], [true, 'unknown', false]);
  bin('mmx', 'echo \'{"method":"none"}\'; exit 1');
  bin('claude', 'echo \'{"loggedIn":false}\'');
  for (const id of ['minimax', 'claude']) {
    const a = one(id);
    assert.deepEqual([a.login, a.available, a.canTakeWork], ['loggedOut', false, false]);
  }
  assert.doesNotMatch(calls(), /chat| -p/);
});

test('实际入口胜过安装记录和旧 alive，DSH 依赖错误与接入页一致，AGY 按所选入口判定', t => {
  const { settings, write, bin, calls, list, one, query } = fixture(t, {
    codex: added(), deepseek: added(), antigravity: { ...added(), via: 'app' },
  });
  write('pigeon/dispatch.json', { alive: ['codex@local', 'antigravity@local'] });
  write('apps/Codex.app/Contents/Info.plist', 'installed');
  bin('agy');
  write('bin/dsh', '#!' + process.execPath + '\nthrow Error("PRIVATE_MARKER")\n', 0o700);
  write('bin/package.json', { name: '@deepseek-ai/dsh', bin: { dsh: 'dsh' }, engines: { node: '>=999.0.0' } });
  const connected = list().agents;
  for (const id of ['codex', 'deepseek', 'antigravity']) {
    const a = one(id), f = connected.find(f => f.id === id);
    assert.deepEqual([a.detected, a.receiverAvailable, a.receiverError], [f.detected, f.receiverAvailable, f.receiverError]);
    assert.deepEqual([a.detected, a.available, a.canTakeWork], [true, false, false]);
    assert.deepEqual(a.supports.local, ['new', 'send']);
  }
  assert.match(one('dsh').receiverError, /999\.0\.0/);
  assert.equal(one('codex').remote.available, false);
  assert.equal(one('agy').via, 'app');
  assert.ok(query().agents.every(a => !a.canTakeWork && !a.available));
  settings.agents.antigravity.via = 'cli';
  settings.agents.antigravity.mode = 'plan';
  settings.agents.deepseek.sandbox = 'read-only';
  settings.codex = { sandbox: 'auto' };
  bin('codex');
  write('bin/package.json', { name: '@deepseek-ai/dsh', bin: 'dsh', engines: { node: process.versions.node } });
  write('pigeon/dispatch.json', { alive: [] });
  assert.ok(query().agents.every(a => a.canTakeWork && a.available));
  const agy = one('agy'), dsh = one('dsh');
  assert.deepEqual([agy.via, agy.localNewPermissions], ['cli', 'plan']);
  assert.equal(dsh.localNewPermissions, 'read-only');
  assert.deepEqual(dsh.supports.remote, []);
  const cx = one('codex');
  assert.equal(cx.localNewPermissions, 'workspace-write');
  assert.deepEqual(cx.supports.remote, ['new', 'send']);
  assert.equal(cx.remote.confirmRemote, true);
  assert.equal(cx.remote.available, null);
  assert.match(cx.remote.how, /project.*对话@设备/);
  assert.equal(calls(), '');
});

test('接入指挥按位置和手工握手核对，ACP 接收、当前连接派活和跨设备确认独立', t => {
  const { settings, query, write, one, bin, file, list, calls } = fixture(t, {
    copilot: added('config', 'cli-mcp', 'acp'), deepseek: added('mcp'), 'x-demo': added('manual'),
    codex: { ...added(), mcp: { send: 'no' } }, cursor: added('config'),
  });
  settings.leads = [
    { agent: 'copilot', place: 'cli-mcp' }, { agent: 'deepseek' }, { agent: 'x-demo' },
    { agent: 'codex', loft: 'remote' }, { agent: 'cursor', place: 'config' },
  ];
  settings.post = { confirmRemote: false };
  settings.paused = { lofts: { local: true } };
  write('pigeon/pigeon-mcp', '#!/bin/sh\nexit 1\n', 0o700);
  const mcp = place => ({ command: file('pigeon/pigeon-mcp'), args: ['--client', 'copilot', '--place', place] });
  write('Library/Application Support/Code/User/mcp.json', { servers: { pigeon: mcp('config') } });
  const seen = { at: 1, from: 'config', place: 'mcp' };
  write('pigeon/mcp-seen.json', { deepseek: { ...seen, place: 'auto' }, 'x-demo': { ...seen, from: 'handshake' }, cursor: seen });
  bin('cursor-agent');
  const before = query();
  assert.equal(before.dispatch, 'no');
  assert.equal(before.localPaused, true);
  assert.ok(before.agents.every(a => !a.isLead && !a.canTakeWork));
  assert.equal(one('cursor').acp.available, true);
  assert.equal(one('codex').remote.confirmRemote, false);
  bin('copilot');
  write('.copilot/mcp-config.json', { mcpServers: { pigeon: mcp('cli-mcp') } });
  write('pigeon/mcp-seen.json', { deepseek: seen, 'x-demo': seen });
  const after = query({}, ['--client', 'copilot', '--place', 'cli-mcp']);
  assert.equal(after.dispatch, 'direct');
  const ids = after.agents.filter(a => a.isLead).map(a => a.id);
  assert.deepEqual(ids, ['copilot', 'deepseek', 'x-demo']);
  assert.deepEqual(ids, list().leads.filter(l => l.loft === 'local').map(l => l.agent));
  const a = one('vscode');
  assert.ok(a.available && a.canTakeWork && a.acp.enabled);
  assert.deepEqual(a.supports, { local: ['new'], remote: [] });
  assert.match(a.handoff, /不批准额外权限/);
  write('.copilot/mcp-config.json', { mcpServers: { pigeon: { ...mcp('cli-mcp'), disabled: true } } });
  assert.equal(one('copilot').isLead, false);
  settings.devices = { off: { local: ['copilot'] } };
  assert.equal(one('copilot').canTakeWork, false);
  assert.equal(calls(), '');
});

test('Claude 插件不能代替 CLI 接收。Grok ACP 只核对所选入口，不查账号、不启动认证', t => {
  const { settings, write, file, bin, calls, one, query } = fixture(t, {
    claude: added('plugin'), cursor: added('acp'), codex: added('config'),
  });
  settings.leads = [{ agent: 'codex', place: 'config' }];
  settings.agents.cursor.added.acpProvider = 'grok-build';
  const grok = '.grok/downloads/agent-host-2.1.0-macos-aarch64';
  write(grok, '#!/bin/sh\necho invoked >> "$HOME/calls"\n', 0o700);
  bin('claude');
  fs.symlinkSync(file(grok), file('bin/grok'));
  const cl = one('claude');
  assert.ok(cl.detected && !cl.claudeCode.enabled && !cl.canTakeWork && !cl.available);
  const cursor = one('cursor');
  assert.equal(cursor.acp.provider, 'grok-build');
  assert.equal(cursor.login, 'unknown');
  bin('cursor-agent');
  const conflict = one('cursor');
  assert.ok(conflict.acp.error && !conflict.canTakeWork && !conflict.available);
  assert.equal(query({}, []).dispatch, 'ask');
  assert.equal(calls(), '');
});

test('旧迁移只保留有证据的登记，MCP 查询与接入页均不改设置', t => {
  const old = { added: { by: 'migrated', at: 1, places: [] } };
  const { query, list, write } = fixture(t, {
    codex: old, antigravity: old, deepseek: { ...old, mcp: { send: 'ask' } }, claude: old,
  });
  write('pigeon/mcp-seen.json', { antigravity: { at: 1 } });
  const ids = query().agents.map(a => a.id).sort();
  assert.deepEqual(ids, ['antigravity', 'deepseek']);
  assert.deepEqual(ids, list().agents.filter(a => a.added).map(a => a.id).sort());
  assert.equal(query({ agent: 'codex' }).ok, false);
});
