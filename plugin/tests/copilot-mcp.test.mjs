// 用应用实际调用的预览、写入脚本和 CLI，MCP 只握手、核对身份。环境不继承机器上的配置和凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const editor = 'Library/Application Support/Code/User/mcp.json';
const cli = '.copilot/mcp-config.json';
const read = file => fs.readFileSync(file, 'utf8');
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};

function isolated(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-mcp-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = name => path.join(home, name);
  const env = {
    HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('Applications'), PIGEON_SETTINGS_FILE: file('settings.json'),
    PIGEON_HOME: file('pigeon'), PIGEON_NO_WAKE: '1', PIGEON_APP_RUNNING: '1', PIGEON_PORT: String(randomInt(49152, 65536)),
  };
  write(env.PIGEON_SETTINGS_FILE, '{"connect":{"v":1}}');
  function run(cmd, args, input) {
    const r = spawnSync(cmd, args, { cwd: home, env, input, encoding: 'utf8', timeout: 15000 });
    assert.ok(r.stdout && [0, 1].includes(r.status), String(r.error || r.stderr));
    return r.stdout;
  }
  const json = (...args) => JSON.parse(run(process.execPath, [...args, '--json']));
  const pigeon = (...args) => json(path.join(scripts, 'pigeon.mjs'), ...args);
  const call = (verb, places, ...rest) => {
    const args = [verb, 'copilot', ...(places ? ['--places', places] : []), ...rest];
    return ['plan', 'add'].includes(verb) ? json(path.join(scripts, 'lib/agentscmd.mjs'), ...args) : pigeon('agents', ...args);
  };
  const list = () => pigeon('agents', 'list').agents.find(f => f.id === 'copilot');
  function add(places) {
    const plan = call('plan', places);
    assert.ok(plan.preview, JSON.stringify(plan));
    const result = call('add', places, '--preview=' + plan.preview);
    assert.ok(result.ok, JSON.stringify(result));
    return result;
  }
  function who(entry) {
    assert.equal(entry.command, file('pigeon/pigeon-mcp'));
    const input = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'synthetic', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/call', params: { name: 'pigeon_whoami', arguments: {} } },
    ].map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
    const messages = run(entry.command, entry.args, input).trim().split('\n').map(JSON.parse);
    return JSON.parse(messages.find(m => m.id === 2).result.content[0].text);
  }
  return { env, file, call, add, list, who, pigeon };
}

test('Copilot CLI 和 VS Code 分别预览、握手、移除与还原，ACP 仅显式开关', t => {
  const { env, file, call, add, list, who, pigeon } = isolated(t);
  const original = '{"mcpServers":{"mine":{"command":"other","args":[]}},"keep":true}\n';
  const vscode = '{\r\n\t// user\r\n\t"servers": {},\r\n\t"inputs": [],\r\n}\r\n';
  write(file(cli), original);
  write(file(editor), vscode);
  const plan = call('plan', 'cli-mcp');
  assert.deepEqual(plan.files.map(f => f.file), ['~/' + cli]);
  assert.deepEqual(plan.manual, []);
  assert.equal(read(file(cli)), original);
  assert.equal(read(file(editor)), vscode);
  assert.equal(call('add', 'config', '--preview=' + plan.preview).code, 'preview_conflict');
  add('cli-mcp');
  assert.equal(read(file(cli)), plan.files[0].after);
  assert.equal(read(file(editor)), vscode);
  const config = JSON.parse(read(file(cli)));
  assert.equal(config.servers, undefined);
  assert.equal(config.mcpServers.mine.command, 'other');
  const entry = config.mcpServers.pigeon;
  assert.deepEqual(entry.args, ['--client', 'copilot', '--place', 'cli-mcp']);
  assert.deepEqual(entry.tools, ['*']);
  assert.equal(call('plan', 'cli-mcp').files[0].same, true);
  let f = list();
  assert.equal(f.status['cli-mcp'].configured, true);
  assert.equal(f.status.config.configured, false);
  assert.equal(f.acp.enabled, false);
  assert.deepEqual(f.added.places, ['cli-mcp']);
  const me = who(entry);
  assert.equal(me.you.agent, 'copilot');
  assert.equal(me.you.place, 'cli-mcp');
  assert.equal(me.dispatch, 'ask');
  const settings = JSON.parse(read(env.PIGEON_SETTINGS_FILE));
  settings.leads = [{ agent: 'copilot', loft: 'local', place: 'cli-mcp' }];
  write(env.PIGEON_SETTINGS_FILE, JSON.stringify(settings));
  assert.equal(who(entry).youAreLead, true);
  assert.match(call('test', 'cli-mcp').who, /cli-mcp/);
  assert.equal(call('test', 'config').seen, null);
  add('config');
  const vs = JSON.parse(read(file(editor)).replace('// user', '').replace('[],', '[]'));
  assert.equal(vs.mcpServers, undefined);
  assert.equal(vs.servers.pigeon.type, 'stdio');
  assert.deepEqual(vs.servers.pigeon.args, ['--client', 'copilot', '--place', 'config']);
  const editorMe = who(vs.servers.pigeon);
  assert.equal(editorMe.you.place, 'config');
  assert.equal(editorMe.youAreLead, false);
  assert.equal(list().seen.place, 'config');
  assert.equal(read(file(cli)), plan.files[0].after);
  assert.equal(list().acp.enabled, false);
  add('acp');
  const removed = call('remove', 'cli-mcp');
  assert.equal(read(file(cli)), original);
  assert.equal(who(entry).dispatch, 'no');
  f = list();
  assert.equal(f.acp.enabled, true);
  assert.equal(f.status.config.configured, true);
  assert.deepEqual(f.added.places, ['config', 'acp']);
  assert.equal(pigeon('changes', 'restore', removed.results[0].change).ok, true);
  assert.equal(read(file(cli)), plan.files[0].after);
  assert.equal(pigeon('agents', 'remove', 'vscode').ok, true);
  assert.equal(read(file(editor)), vscode);
  assert.equal(list().status['cli-mcp'].configured, true);
  assert.equal(call('remove', 'cli-mcp').ok, true);
  assert.equal(read(file(cli)), original);
  assert.deepEqual(list().added.places, ['acp']);
  assert.equal(who(entry).dispatch, 'no');
});

test('只装一种客户端时只推荐它，COPILOT_HOME 切换使预览失效，文件互不串写', t => {
  const { env, file, call, add, list } = isolated(t);
  assert.equal(call('plan').ok, false);
  write(file('bin/copilot'), '#!/bin/sh\nexit 1\n');
  fs.chmodSync(file('bin/copilot'), 0o755);
  env.COPILOT_HOME = file('custom home');
  const custom = path.join(env.COPILOT_HOME, 'mcp-config.json');
  const plan = call('plan');
  assert.deepEqual(plan.files.map(x => x.file), ['~/custom home/mcp-config.json']);
  let f = list();
  assert.equal(f.status['cli-mcp'].detected, true);
  assert.equal(f.status.config.detected, false);
  assert.equal(f.acp.available, true);
  assert.equal(f.acp.enabled, false);
  const saved = env.COPILOT_HOME;
  delete env.COPILOT_HOME;
  assert.equal(call('add', '', '--preview=' + plan.preview).code, 'preview_conflict');
  env.COPILOT_HOME = saved;
  add();
  assert.equal(read(custom), plan.files[0].after);
  assert.equal(fs.existsSync(file(editor)), false);
  assert.equal(fs.existsSync(file(cli)), false);
  assert.equal(call('remove', 'cli-mcp').ok, true);
  assert.equal(fs.existsSync(custom), false);
  fs.chmodSync(file('bin/copilot'), 0o644);
  write(file('Applications/Visual Studio Code.app/Contents/Info.plist'), 'fixture');
  f = list();
  assert.equal(f.status.config.detected, true);
  assert.equal(f.status['cli-mcp'].detected, false);
  assert.deepEqual(call('plan').files.map(x => x.place), ['config']);
  add();
  assert.ok(fs.existsSync(file(editor)));
  assert.equal(fs.existsSync(custom), false);
  assert.equal(call('remove', 'config').ok, true);
  assert.equal(fs.existsSync(file(editor)), false);
});

test('同名第三方服务阻止双选写入，仍可单独配置另一端', t => {
  const { file, call, add } = isolated(t);
  const foreign = '{"mcpServers":{"pigeon":{"command":"mine"}}}';
  write(file(cli), foreign);
  const plan = call('plan', 'config,cli-mcp');
  assert.ok(plan.files.find(p => p.place === 'cli-mcp').error);
  assert.equal(plan.preview, undefined);
  assert.equal(fs.existsSync(file(editor)), false);
  add('config');
  assert.equal(call('remove', 'config,cli-mcp').ok, true);
  assert.equal(read(file(cli)), foreign);
  assert.equal(fs.existsSync(file(editor)), false);
});

test('双选一次确认，后续手改和 ACP 状态均可独立保留', t => {
  const { file, call, add, list } = isolated(t);
  const result = add('cli-mcp,config');
  assert.deepEqual(result.results.map(r => r.place), ['config', 'cli-mcp']);
  assert.equal(list().acp.enabled, false);
  const added = read(file(cli));
  const changed = JSON.parse(added);
  changed.mcpServers.custom = { command: 'keep' };
  write(file(cli), JSON.stringify(changed));
  assert.equal(call('test', 'cli-mcp,acp').ok, false);
  assert.ok(call('remove', 'cli-mcp').ok);
  assert.deepEqual(JSON.parse(read(file(cli))), { mcpServers: { custom: { command: 'keep' } } });
  assert.equal(list().status.config.configured, true);
  assert.ok(call('remove', 'config').ok);
  assert.equal(fs.existsSync(file(editor)), false);
  assert.equal(list().added, null);
});
