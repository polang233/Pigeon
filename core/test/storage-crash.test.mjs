import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENTRY_SCRIPTS, isIgnorableDataDirEntry } from '../../plugin/scripts/lib/common.mjs';

const worker = fileURLToPath(new URL('./fixtures/storage-crash.mjs', import.meta.url));
const current = fileURLToPath(new URL('../../plugin/scripts/lib/', import.meta.url));
// 默认只测当前版。升级复验时指定只读的旧仓库目录，两个方向都测。
const base = process.env.PIGEON_TEST_STORAGE_BASELINE;
const old = base && path.resolve(base, 'plugin/scripts/lib');
const versions = old ? [[old, old], [current, current], [old, current], [current, old]] : [[current, current]];
const phases = {
  move: ['preparing', 'moving', 'saving_settings', 'committed'],
  'saved-no-ack': ['verifying_settings', 'committed'],
  unsaved: ['verifying_settings', 'rolling_back'],
  rejected: ['rolling_back'],
  'move-error': ['rolling_back'],
  default: ['preparing', 'moving', 'updating_configs', 'writing_stubs', 'committed'],
  'default-entries': ['preparing', 'moving', 'updating_configs', 'writing_stubs', 'committed'],
  'default-entry-error': ['rolling_back'],
  'default-move-error': ['rolling_back'],
};
const files = {
  'journal.json': '{"version":1,"notes":[]}',
  'lofts.json': '{"version":1,"lofts":[]}',
  'answers/b-0123456789.md': '保留这份回信\n',
  'bodies/b-0123456789.md': '正文\n',
  'journal.json.bad-1': '旧文件',
  'runs/result.bin': Buffer.from([0, 255, 3, 128]),
};
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
function put(p, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data, { mode });
}
const sha = data => createHash('sha256').update(data).digest('hex');

// 各轮使用同一个临时路径。只去掉台账编号、进程号、随机令牌和时间，用户文件按原字节比较。
function manifest(home) {
  const rows = [];
  for (const rel of fs.readdirSync(home, { recursive: true })) {
    const file = path.join(home, rel), st = fs.lstatSync(file);
    let name = rel.replace(/\.\d+\.\d+\.tmp$/, '.PID.TIME.tmp');
    let data = st.isDirectory() ? null : fs.readFileSync(file);
    if (/[/\\]changes[/\\]\d{8}-\d{6}-[a-f0-9]{6}\./.test(rel)) {
      name = name.replace(/\d{8}-\d{6}-[a-f0-9]{6}/, 'ID');
      if (name.endsWith('.json')) data = JSON.stringify({ ...json(file), at: 0, id: 'ID' });
    }
    if (name.endsWith('.pigeon-data')) data = JSON.stringify({ ...json(file), created: 0 });
    if (name.endsWith('.pigeon-moved')) data = JSON.stringify({ ...json(file), at: 0 });
    if (name.endsWith('.pigeon-moving.json.PID.TIME.tmp')) {
      const m = json(file);
      assert.equal(m.logFile, '.pigeon-moving-' + m.token + '.log');
      data = JSON.stringify({ ...m, startedAt: 0, updatedAt: 0, pid: 0, pidStartAt: 0, token: '', logFile: '' });
    }
    rows.push([name, st.mode, data === null ? 'dir' : sha(data)]);
  }
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function run(home, scenario, phase, side, [writer, reader]) {
  const legacy = scenario.startsWith('default'), entries = scenario === 'default-entries';
  const def = path.join(home, '.config/pigeon'), custom = path.join(home, 'custom');
  const from = legacy ? path.join(home, '.pigeon') : def;
  const to = legacy ? def : path.join(home, 'target');
  const settings = path.join(home, 'settings.json'), config = path.join(home, '.cursor/mcp.json');
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
    PIGEON_SETTINGS_FILE: settings, PIGEON_PORT: '59321', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PIGEON_BIN_DIRS: home, PIGEON_APPS_DIRS: home, PATH: '/usr/bin:/bin',
  };
  const child = (lib, op) => spawnSync(process.execPath, [worker, lib, op, scenario, phase, side],
    { env, cwd: home, encoding: 'utf8', timeout: 15000 });
  const source = entries ? custom : from;
  for (const [rel, data] of Object.entries(files)) put(path.join(source, rel), data, rel.endsWith('.bin') ? 0o640 : 0o600);
  put(path.join(source, '.pigeon-data'), '{"version":1,"created":1}');
  put(path.join(from, 'keep.txt'), '用户自己的文件');
  put(settings, JSON.stringify({ version: 1, keep: '保留', storage: { dataDir: entries ? custom : '' } }));
  if (legacy) {
    for (const f of ['pigeon-mcp', 'codex-hook.sh']) put(path.join(from, f), '#!/bin/sh\nexit 0\n', 0o755);
    put(config, JSON.stringify({ mcpServers: { pigeon: { command: path.join(from, 'pigeon-mcp'), args: ['--client', 'cursor', '--place', 'config'] } } }));
  }
  const killed = child(writer, 'move');
  assert.ifError(killed.error);
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  const marker = path.join(from, '.pigeon-moving.json');
  const persisted = fs.existsSync(marker) ? json(marker).phase : '';
  if (side === 'after') assert.equal(persisted, phase);
  else assert.notEqual(persisted, phase);
  const forward = legacy ? ['updating_configs', 'writing_stubs', 'committed'].includes(persisted)
    : phase === 'committed' || scenario === 'saved-no-ack';
  const recovered = child(reader, 'recover');
  assert.ifError(recovered.error);
  assert.equal(recovered.status, 0, recovered.stderr);
  const active = entries ? custom : forward ? to : from;
  const expectedSettings = entries ? custom : !legacy && forward ? to : '';
  assert.deepEqual(json(settings), { version: 1, keep: '保留', storage: { dataDir: expectedSettings } });
  assert.equal(fs.readFileSync(path.join(from, 'keep.txt'), 'utf8'), '用户自己的文件');
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(active, rel);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(data));
    assert.equal(fs.statSync(file).mode & 0o777, rel.endsWith('.bin') ? 0o640 : 0o600);
    for (const dir of [from, to]) if (dir !== active) assert.ok(!fs.existsSync(path.join(dir, rel)), rel);
  }
  if (legacy) {
    const command = path.join(forward ? to : from, 'pigeon-mcp');
    assert.equal(json(config).mcpServers.pigeon.command, command);
    assert.ok(fs.statSync(command).mode & 0o100);
    if (forward) assert.ok(fs.readFileSync(path.join(from, 'pigeon-mcp'), 'utf8').includes(command));
  }
  if (forward) assert.equal(json(path.join(from, '.pigeon-moved')).to, active);
  else assert.ok(!fs.existsSync(path.join(from, '.pigeon-moved')));
  const rows = manifest(home);
  if (scenario === 'default-entry-error' && reader === current) {
    const leftover = fs.readdirSync(to).find(n => /^codex-hook\.sh\.\d+\.\d+\.tmp$/.test(n));
    assert.ok(leftover);
    const temp = path.join(to, leftover), before = fs.readFileSync(temp);
    const retry = child(reader, 'retry');
    assert.equal(retry.status, 0, retry.stderr);
    assert.deepEqual(fs.readFileSync(temp), before);
    assert.equal(json(config).mcpServers.pigeon.command, path.join(to, 'pigeon-mcp'));
    for (const [rel, data] of Object.entries(files)) assert.deepEqual(fs.readFileSync(path.join(to, rel)), Buffer.from(data));
  }
  assert.ok(!rows.some(([p]) => /(?:\.pigeon-moving\.json|\.pigeon-moving-.*\.log|\.lock)$/.test(p)), JSON.stringify(rows));
  return { action: recovered.stdout, persisted, rows };
}

test('入口临时文件只在默认目录精确匹配脚本名、进程号和时间', () => {
  for (const script of ENTRY_SCRIPTS) {
    const name = script + '.12.345.tmp';
    assert.equal(isIgnorableDataDirEntry(name, { isDefault: true }), true);
    assert.equal(isIgnorableDataDirEntry(name), false);
    assert.equal(isIgnorableDataDirEntry(name, { isDefault: true, forReset: true }), false);
    for (const other of ['my-' + name, name + '.bak', name + '\n', script + '.tmp', script + '.1.tmp',
      script + '.a.1.tmp', script + '.1.a.tmp', script + '.1.2.3.tmp', script + '.1..tmp', script + 'x.1.2.tmp'])
      assert.equal(isIgnorableDataDirEntry(other, { isDefault: true }), false, other);
  }
  assert.equal(isIgnorableDataDirEntry('codex-hookXsh.1.2.tmp', { isDefault: true }), false);
});

for (const [scenario, steps] of Object.entries(phases)) for (const phase of steps) for (const side of ['before', 'after']) {
  test('搬家中断 ' + scenario + ' ' + phase + ' ' + side, { skip: process.platform === 'win32' }, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-move-crash-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, 'home');
    let expected;
    for (const pair of versions) {
      fs.mkdirSync(home, { mode: 0o700 });
      const actual = run(home, scenario, phase, side, pair);
      if (expected) assert.deepEqual(actual, expected, pair.join(' → '));
      else expected = actual;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}
