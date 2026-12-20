// 真实入口，临时 HOME，不启动 Copilot。夹具来自 Copilot CLI 1.0.129 的 mcp disable / enable。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const off = '{"disabledMcpServers":["pigeon"]}\n';
const read = file => fs.readFileSync(file, 'utf8');
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const snapshot = file => [read(file), fs.statSync(file).mode, fs.statSync(file, { bigint: true }).ctimeNs];

function fixture(t, custom = false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-settings-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = name => path.join(home, name);
  const dir = file(custom ? 'custom cli' : '.copilot');
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: home, PATH: '/usr/bin:/bin', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PIGEON_PORT: String(randomInt(49152, 65536)), PIGEON_NO_WAKE: '1', PIGEON_APP_RUNNING: '1',
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'), PIGEON_HOME: file('pigeon'),
    PIGEON_SETTINGS_FILE: file('pigeon-settings.json'), ...(custom ? { COPILOT_HOME: dir } : {}),
  };
  write(env.PIGEON_SETTINGS_FILE, '{"connect":{"v":1}}');
  function run(script, ...args) {
    const r = spawnSync(process.execPath, [path.join(scripts, script), ...args, '--json'],
      { env, cwd: home, encoding: 'utf8', timeout: 10000 });
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_MARKER/);
    assert.ok(r.stdout && [0, 1].includes(r.status), String(r.error || r.stderr));
    const data = JSON.parse(r.stdout);
    assert.equal(r.status, data.ok === false ? 1 : 0);
    return data;
  }
  const cli = (...args) => run('pigeon.mjs', ...args);
  const call = (verb, places = 'cli-mcp', ...rest) => {
    const args = [verb, 'copilot', '--places', places, ...rest];
    return ['plan', 'add'].includes(verb) ? run('lib/agentscmd.mjs', ...args) : cli('agents', ...args);
  };
  const add = (places = 'cli-mcp') => {
    const plan = call('plan', places);
    assert.ok(plan.preview);
    const added = call('add', places, '--preview=' + plan.preview);
    assert.ok(added.ok);
    return added.results.find(r => r.place === 'cli-mcp');
  };
  const list = () => cli('agents', 'list').agents.find(a => a.id === 'copilot');
  return { file, cli, call, add, list, status: () => list().status['cli-mcp'],
    settings: path.join(dir, 'settings.json'), mcp: path.join(dir, 'mcp-config.json') };
}

test('官方停用只改 settings.json，保留归属、独立位置和可撤销的移除', t => {
  const { settings, mcp, file, cli, call, add, list, status } = fixture(t);
  const original = '{"mcpServers":{"mine":{"command":"/usr/bin/true","args":[],"tools":["*"]}}}\r\n';
  write(mcp, original);
  fs.chmodSync(mcp, 0o640);
  const added = add('config,cli-mcp,acp');
  const installed = read(mcp);
  const editor = file('Library/Application Support/Code/User/mcp.json');
  const before = snapshot(editor);
  const prefs = file('pigeon-settings.json');
  const leads = ['config', 'cli-mcp'].map(place => ({ agent: 'copilot', loft: 'local', place }));
  write(prefs, JSON.stringify({ ...JSON.parse(read(prefs)), leads }));
  assert.equal(status().configured, true);
  assert.deepEqual(cli('agents', 'list').leads, leads);
  write(settings, off);
  const untouched = snapshot(settings);
  const f = list(), st = f.status['cli-mcp'];
  assert.ok(st.present && st.ours && st.disabled && !st.configured && !st.error);
  assert.ok(f.status.config.configured && f.acp.enabled);
  assert.deepEqual(cli('agents', 'list').leads, [leads[0]]);
  assert.deepEqual(JSON.parse(read(prefs)).leads, leads);
  assert.equal(call('test', 'config').ok, true);
  const probe = call('test');
  assert.equal(probe.ok, false);
  assert.equal(probe.disabled, true);
  assert.match(probe.error, /停用/);
  assert.equal(call('plan').preview, undefined);
  assert.equal(call('add').ok, false);
  assert.equal(read(mcp), installed);
  const removed = call('remove');
  assert.equal(read(mcp), original);
  assert.equal(cli('changes', 'restore', removed.results[0].change).ok, true);
  assert.equal(read(mcp), installed);
  assert.ok(list().added.places.includes('cli-mcp'));
  assert.equal(status().disabled, true);
  assert.equal(cli('changes', 'restore', added.change).ok, true);
  assert.equal(read(mcp), original);
  assert.equal(fs.statSync(mcp).mode & 0o777, 0o640);
  assert.deepEqual(snapshot(settings), untouched);
  assert.deepEqual(snapshot(editor), before);
});

test('自定义目录只看顶层精确名称，预览后停用阻止写入，再启用后实时恢复', t => {
  const { settings, mcp, file, call, add, status } = fixture(t, true);
  write(file('.copilot/settings.json'), off);
  write(settings, '\uFEFF{ // PRIVATE_MARKER\n"nested":{"disabledMcpServers":["pigeon"]}, "disabledMcpServers":["pigeon2","Pigeon",],}');
  const plan = call('plan', 'config,cli-mcp');
  assert.ok(plan.preview);
  write(settings, '{/* PRIVATE_MARKER */ "disabledMcpServers":["other","pigeon",],}');
  assert.equal(call('add', 'config,cli-mcp', '--preview=' + plan.preview).code, 'preview_conflict');
  assert.equal(call('add').ok, false);
  for (const f of [mcp, file('Library/Application Support/Code/User/mcp.json'), file('pigeon/pigeon-mcp')])
    assert.equal(fs.existsSync(f), false);
  write(settings, '{}\n');
  add();
  assert.equal(call('test').ok, true);
  write(settings, off);
  assert.equal(status().disabled, true);
  write(settings, '{"disabledMcpServers":[]}');
  assert.equal(status().configured, true);
  assert.equal(call('test').ok, true);
});

test('无关设置变化无需重新预览，设置损坏则旧确认失效并保留原文', t => {
  const { settings, mcp, call } = fixture(t);
  const plan = call('plan');
  write(settings, '{"private":"PRIVATE_MARKER","disabledMcpServers":["other"]}');
  assert.equal(call('plan').preview, plan.preview);
  write(settings, '{"private":"PRIVATE_MARKER"');
  const before = snapshot(settings);
  assert.equal(call('add', 'cli-mcp', '--preview=' + plan.preview).code, 'preview_conflict');
  assert.equal(call('add').ok, false);
  assert.equal(fs.existsSync(mcp), false);
  assert.deepEqual(snapshot(settings), before);
});

test('损坏、不可读和非普通设置文件不泄露内容，不误报启用或停用，不启动入口', t => {
  const { settings, mcp, file, cli, call, add, status } = fixture(t);
  add();
  const wrapper = file('pigeon/pigeon-mcp');
  write(wrapper, '#!/bin/sh\ntouch "$HOME/started"\nexit 1\n');
  const unknown = () => {
    const st = status();
    assert.ok(st.ours && st.present && !st.configured);
    assert.equal(st.disabled, null);
    assert.match(st.error, /settings\.json/);
    const probe = call('test');
    assert.equal(probe.ok, false);
    assert.equal(probe.error, st.error);
    assert.equal(call('plan').preview, undefined);
  };
  for (const text of ['', '{', '[]', '{"PRIVATE_MARKER":1,"PRIVATE_MARKER":2}', '{"disabledMcpServers":null}',
    '{"disabledMcpServers":"pigeon"}', '{"disabledMcpServers":[1]}', Buffer.from([123, 34, 255, 34, 58, 49, 125])]) {
    write(settings, text);
    unknown();
  }
  write(settings, '{}');
  fs.chmodSync(settings, 0);
  if (process.getuid?.() !== 0) unknown();
  fs.unlinkSync(settings);
  write(file('private'), off);
  fs.symlinkSync(file('private'), settings);
  unknown();
  fs.unlinkSync(settings);
  fs.mkdirSync(settings);
  unknown();
  const removed = call('remove');
  assert.equal(fs.existsSync(mcp), false);
  assert.equal(cli('changes', 'restore', removed.results[0].change).ok, true);
  assert.ok(status().ours);
  assert.equal(fs.existsSync(file('started')), false);
});

test('缺失、第三方同名或身份串位时不借用 CLI 身份，也不查询无关的停用状态', t => {
  const { settings, mcp, call, add, status } = fixture(t);
  add();
  const config = JSON.parse(read(mcp)), entry = config.mcpServers.pigeon;
  write(settings, '{');
  for (const pigeon of [undefined, { ...entry, command: '/usr/bin/true' },
    { ...entry, args: ['--client', 'copilot', '--place', 'config'] },
    { ...entry, args: ['--client', 'gemini', '--place', 'cli-mcp'] }]) {
    write(mcp, JSON.stringify({ mcpServers: { pigeon } }));
    const st = status();
    assert.ok(!st.configured && !st.error);
    assert.equal(st.identity, '');
    assert.equal(call('test').ok, false);
  }
  write(mcp, JSON.stringify({ mcpServers: { pigeon: { ...entry, disabled: true } } }));
  assert.equal(status().disabled, true);
  assert.equal(call('plan').preview, undefined);
});

test('MCP 配置链接到用户设置时不预览、不写入、不移除', t => {
  const { settings, mcp, call, add, status } = fixture(t);
  add();
  const original = JSON.parse(read(mcp));
  write(settings, JSON.stringify({ ...original, note: 'PRIVATE_MARKER' }));
  fs.unlinkSync(mcp);
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(settings, mcp);
    const before = snapshot(settings);
    assert.ok(status().error);
    assert.equal(call('plan').preview, undefined);
    assert.equal(call('add').ok, false);
    assert.equal(call('remove').ok, false);
    assert.deepEqual(snapshot(settings), before);
    fs.unlinkSync(mcp);
  }
});
