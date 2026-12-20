import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPermission, leadsFromSettings } from '../scripts/lib/common.mjs';

const scripts = new URL('../scripts/', import.meta.url);
const local = { agent: 'claude', loft: 'local' };
const desktop = { ...local, place: 'desktop' };
const plugin = { by: 'migrated', at: 1, places: ['plugin'] };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-roles-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = name => path.join(home, name);
  const env = {
    HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', PIGEON_PORT: String(randomInt(49152, 65536)),
    PIGEON_SYSTEM_LANGS: 'zh-Hans', PIGEON_SETTINGS_FILE: file('settings.json'), PIGEON_HOME: file('pigeon'),
    PIGEON_APPS_DIRS: file('Applications'), PIGEON_BIN_DIRS: file('bin'), PIGEON_NO_WAKE: '1', PIGEON_CONFIRM_BIN: '/usr/bin/false',
  };
  const write = (name, data, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), typeof data === 'string' ? data : JSON.stringify(data), { mode });
  };
  const save = (added = plugin, extras = {}) => write('settings.json', {
    connect: { v: 1 }, agents: { claude: { added }, codex: { added: { places: [] } } }, leads: [local], ...extras,
  });
  const run = (args, input, extra) => execFileSync(process.execPath, args, {
    env: { ...env, ...extra }, cwd: home, encoding: 'utf8', input, timeout: 15000,
  });
  const cli = fileURLToPath(new URL('pigeon.mjs', scripts));
  const json = (...args) => JSON.parse(run([cli, ...args, '--json'], '', { CLAUDE_CODE_SESSION_ID: 'fixture' }));
  const hint = () => run([fileURLToPath(new URL('prompt-hint.mjs', scripts)), '--rules']).trim();
  // 只走 run 的实际授权函数，不派任务。
  const allowed = () => JSON.parse(run(['--input-type=module', '-e', `
    import { authorizeRun } from '${new URL('lib/post.mjs', scripts)}';
    import { readSettingsFile } from '${new URL('lib/common.mjs', scripts)}';
    const { raw } = readSettingsFile();
    const result = await authorizeRun({ raw, from: { agent: 'claude' }, post: {}, brief: 'fixture', cwd: process.cwd() });
    console.log(result.ok);
  `]));
  const mcp = (args = ['--client', 'claude', '--place', 'desktop']) => {
    const lines = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-ai', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/call', params: { name: 'pigeon_whoami', arguments: {} } },
      { id: 3, method: 'tools/call', params: { name: 'pigeon_agents', arguments: { agent: 'claude' } } },
    ].map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
    const messages = run([cli, 'mcp', ...args], lines).trim().split('\n').map(JSON.parse);
    const body = id => JSON.parse(messages.find(m => m.id === id).result.content[0].text);
    return { me: body(2), agent: body(3).agents[0] };
  };
  return { file, save, write, json, hint, allowed, mcp, run };
}

test('旧迁移的插件指挥随安装证据生效和撤销，残留目录、标题、旧提示和放宽确认都不能授权', t => {
  const e = fixture(t);
  e.save(plugin, { post: { askRelay: false } });
  const before = fs.readFileSync(e.file('settings.json'));
  e.write('.claude/settings.json', { note: '/repo/pigeon/scripts/forward.sh' });
  e.write('.claude/plugins/installed_plugins.json', { plugins: { 'not-pigeon@pigeon': [{ version: '1' }], pigeon: [] } });
  e.write('pigeon/dispatch.json', { leads: [local], text: '旧提示' });
  const check = (ok, added) => {
    const list = e.json('agents', 'list');
    const show = e.json('agents', 'show', 'claude');
    const who = e.json('whoami');
    assert.deepEqual(list.leads, ok ? [local] : []);
    assert.deepEqual(who.leads, list.leads);
    assert.equal(show.added, added);
    assert.equal(show.isLead, ok);
    assert.equal(who.dispatch, ok ? 'direct' : 'no');
    assert.equal(e.allowed(), ok);
    assert.equal(e.hint(), ok ? '旧提示' : '');
    assert.deepEqual(fs.readFileSync(e.file('settings.json')), before);
  };
  check(false, false);
  e.write('.claude/settings.local.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: '"/repo/pigeon/plugin/scripts/forward.sh"' }] }] } });
  check(true, true);
  e.write('.claude/plugins/installed_plugins.json', { plugins: { 'pigeon@pigeon': [{ version: '1' }] } });
  e.write('.claude/settings.local.json', { enabledPlugins: { 'pigeon@pigeon': false } });
  check(false, true);
  e.write('.claude/settings.local.json', {});
  check(true, true);
  e.save(null);
  assert.equal(e.json('whoami').dispatch, 'no');
  e.save(plugin, { leads: [], lead: local });
  assert.equal(e.json('whoami').dispatch, 'ask');
});

test('桌面 MCP 核对当前位置，不把历史握手、握手自报或桌面配置借给迁移插件', t => {
  const e = fixture(t);
  e.save({ ...plugin, places: ['plugin', 'desktop'] }, { leads: [local, desktop] });
  const config = 'Library/Application Support/Claude/claude_desktop_config.json';
  const entry = { command: e.file('pigeon/pigeon-mcp'), args: ['--client', 'claude', '--place', 'desktop'] };
  e.write('pigeon/pigeon-mcp', '#!/bin/sh\nexit 1\n', 0o700);
  e.write(config, { mcpServers: { pigeon: entry } });
  const active = e.mcp();
  assert.equal(active.agent.isLead, true);
  assert.equal(active.me.youAreLead, true);
  assert.equal(active.me.dispatch, 'direct');
  assert.deepEqual(active.me.leads.map(l => l.place), ['desktop']);
  assert.equal(e.json('agents', 'show', 'claude').isLead, true);
  assert.equal(e.json('whoami').dispatch, 'no');
  assert.equal(e.mcp(['--place', 'desktop']).me.youAreLead, false);
  e.write(config, { mcpServers: { pigeon: { ...entry, disabled: true } } });
  const disabled = e.mcp();
  assert.equal(disabled.me.dispatch, 'no');
  assert.equal(disabled.agent.isLead, false);
  assert.equal(disabled.me.youAreLead, false);
  assert.equal(e.json('agents', 'show', 'claude').isLead, false);
});

test('同一个已握手的 MCP 连接下次调用即遵守禁用，无需重启', t => {
  const e = fixture(t);
  e.save({ ...plugin, places: ['desktop'] }, { lead: desktop, leads: [desktop] });
  const file = 'Library/Application Support/Claude/claude_desktop_config.json';
  const entry = { command: e.file('pigeon/pigeon-mcp'), args: ['--client', 'claude', '--place', 'desktop'] };
  e.write('pigeon/pigeon-mcp', '#!/bin/sh\nexit 1\n', 0o700);
  e.write(file, { mcpServers: { pigeon: entry } });
  const result = e.run(['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { createMcpHandler } from '${new URL('mcp.mjs', scripts)}';
    const handle = createMcpHandler({ client: 'claude', place: 'desktop' });
    await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    async function who(id) {
      const { result } = await handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'pigeon_whoami' } });
      const me = JSON.parse(result.content[0].text);
      return [me.youAreLead, me.dispatch];
    }
    const before = await who(2);
    const file = process.argv[1], config = JSON.parse(fs.readFileSync(file, 'utf8'));
    config.mcpServers.pigeon.enabled = false;
    fs.writeFileSync(file, JSON.stringify(config));
    console.log(JSON.stringify([before, await who(3)]));
  `, e.file(file)]);
  assert.deepEqual(JSON.parse(result), [[true, 'direct'], [false, 'no']]);
});

test('保留手工接入和修订后的选择，远端指挥不标在本机，禁用优先', t => {
  const e = fixture(t);
  for (const added of [{ ...plugin, by: 'app' }, { ...plugin, changedAt: 2 }]) {
    e.save(added);
    assert.equal(e.json('whoami').dispatch, 'direct');
  }
  e.save(plugin, { leads: [{ agent: 'claude', loft: 'remote' }] });
  assert.equal(e.json('whoami').leads[0].loft, 'remote');
  assert.equal(e.json('agents', 'show', 'claude').isLead, false);
  e.save({ ...plugin, by: 'cli' });
  e.write('.claude/settings.json', { enabledPlugins: { pigeon: false } });
  assert.equal(e.json('whoami').dispatch, 'no');
  e.save({ by: 'app', places: ['desktop'] }, { leads: [desktop] });
  assert.equal(e.mcp().me.youAreLead, true);
  e.write('.claude/settings.json', {});
  e.write('settings.json', { lead: local });
  assert.equal(e.json('whoami').dispatch, 'direct');
});

test('Copilot 两个 MCP 位置独立，ACP 不派活', () => {
  const agent = 'copilot';
  for (const places of [['config'], ['cli-mcp'], ['acp'], ['config', 'cli-mcp', 'acp']]) {
    const raw = { agents: { copilot: { added: { places } } }, leads: ['config', 'cli-mcp', 'acp'].map(place => ({ agent, place })) };
    assert.deepEqual(leadsFromSettings(raw).map(l => l.place), places.filter(p => p !== 'acp'));
    for (const place of ['config', 'cli-mcp', 'acp']) {
      const result = dispatchPermission({ agent }, raw, { viaMcp: true, source: 'config', place });
      assert.equal(result, place !== 'acp' && places.includes(place) ? 'direct' : 'no');
    }
  }
  assert.deepEqual(leadsFromSettings({ lead: { agent, place: 'acp' } }), []);
});
