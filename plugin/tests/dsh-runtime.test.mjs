import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { dshNodeCompatible, dshRuntime } from '../scripts/lib/dsh-runtime.mjs';

const range = '^24.22.3 || >=26.13.1';
test('DSH 0.3.0-rc.4 的两个 Node 范围分别判断，上下界和中间空档不混淆', () => {
  for (const v of ['22.15.0', '24.14.1', '24.22.2', '25.0.0', '26.13.0']) assert.equal(dshNodeCompatible(v, range), false, v);
  for (const v of ['24.22.3', '24.23.0', '26.13.1', '27.0.0']) assert.equal(dshNodeCompatible(v, range), true, v);
});

test('按包声明比较正式版本，支持交集、等号、^ 和 ~', () => {
  for (const [v, spec, ok] of [
    ['24.14.1', '>=22.15.0 <25.0.0', true], ['25.0.0', '>=22.15.0 <25.0.0', false],
    ['24.14.1', '>24.14.1', false], ['24.14.1', '<=24.14.1', true],
    ['24.14.1', '24.14.1', true], ['24.14.1', '=24.14.2', false],
    ['0.1.2', '^0.1.1', true], ['0.2.0', '^0.1.1', false], ['0.0.2', '^0.0.1', false],
    ['24.14.1', '~24.14.0', true], ['24.15.0', '~24.14.0', false],
  ]) assert.equal(dshNodeCompatible(v, spec), ok, spec);
});

test('不支持的范围、部分可解析的范围和预发布 Node 都保留未知', () => {
  for (const spec of [null, {}, [], '', '*', '>=25', '^24.0.0 || 26.x', '>=30.0.0 || garbage',
    '>=25.0.0 <26', '24.0.0 - 25.0.0', '>=24.0.0-rc.1', '24.02.1', '>=30.0.0 ||',
    '>=9007199254740992.0.0', '>30.0.0\n', ' '.repeat(256) + range]) {
    assert.equal(dshNodeCompatible('24.14.1', spec), null, JSON.stringify(spec));
  }
  assert.equal(dshNodeCompatible('24.22.3-rc.1', range), null);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-dsh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'bin');
  const pkg = path.join(root, 'lib/node_modules/@deepseek-ai/dsh');
  const file = path.join(pkg, 'lib/bin.js'), bin = path.join(dir, 'dsh');
  const manifest = path.join(pkg, 'package.json');
  const marker = path.join(root, 'ran');
  const entry = (line = '/usr/bin/env node') => fs.writeFileSync(file,
    `#!${line}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')\n`, { mode: 0o755 });
  const declare = fields => fs.writeFileSync(manifest, JSON.stringify({
    name: '@deepseek-ai/dsh', version: '0.3.0-rc.4', bin: { dsh: 'lib/bin.js' }, engines: { node: '>=999.0.0' }, ...fields,
  }));
  fs.mkdirSync(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  entry();
  declare();
  fs.symlinkSync('../lib/node_modules/@deepseek-ai/dsh/lib/bin.js', bin);
  fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  return { root, dir, bin, file, entry, manifest, declare, marker, env: { PATH: dir } };
}

test('只读 npm 链接指向的包，每次按实际声明判断，不启动 dsh', t => {
  const { bin, env, declare, marker } = fixture(t);
  const status = dshRuntime(bin, env);
  assert.equal(status.source, 'npm');
  assert.equal(status.compatible, false);
  assert.ok(status.error);
  declare({ version: '0.1.0', engines: { node: process.versions.node }, bin: './lib/bin.js' });
  assert.deepEqual(dshRuntime(bin, env), { source: 'npm', compatible: true, error: '' });
  for (const engines of [undefined, { node: '>=30' }, { node: ['>=999.0.0'] }]) {
    declare({ engines });
    assert.deepEqual(dshRuntime(bin, env), { source: 'npm', compatible: null, error: '' });
  }
  assert.equal(fs.existsSync(marker), false);
});

test('桌面版及其链接优先按内置入口识别，即使目标也有 npm 元数据', t => {
  const { root, env, bin, file } = fixture(t);
  const runtime = path.join(root, 'DeepSeek Harness.app/Contents/Resources/runtime');
  const bundled = path.join(runtime, 'cli/bin/dsh');
  fs.mkdirSync(path.dirname(bundled), { recursive: true });
  fs.symlinkSync(bin, bundled);
  const expected = { source: 'desktop', compatible: null, error: '' };
  assert.deepEqual(dshRuntime(bundled, env), expected);
  fs.renameSync(path.dirname(path.dirname(file)), path.join(runtime, 'package'));
  const link = path.join(root, 'dsh');
  fs.symlinkSync(path.join(runtime, 'package/lib/bin.js'), link);
  assert.deepEqual(dshRuntime(link, env), expected);
});

test('只信任子进程 PATH 中第一个可执行的 node，未知或相对路径不越过，不执行探针', t => {
  const { root, dir, bin, marker } = fixture(t);
  const fake = path.join(root, 'node');
  fs.writeFileSync(fake, `#!/bin/sh\n: > "${marker}"\n`, { mode: 0o755 });
  for (const PATH of [undefined, '', ':' + dir, '.:' + dir, root + ':' + dir, root + '/missing']) {
    assert.deepEqual(dshRuntime(bin, { PATH, PIGEON_BIN_DIRS: dir }), { source: 'npm', compatible: null, error: '' });
  }
  assert.equal(dshRuntime(bin, { PATH: dir + ':' + root }).compatible, false);
  fs.chmodSync(fake, 0o644);
  assert.equal(dshRuntime(bin, { PATH: root + ':' + dir }).compatible, false);
  assert.equal(fs.existsSync(marker), false);
});

test('明确的绝对 Node 入口不看 PATH，包装器和带参数的解释器保留未知', t => {
  const { bin, dir, entry, env } = fixture(t);
  entry(path.join(dir, 'node'));
  assert.equal(dshRuntime(bin, {}).compatible, false);
  for (const line of ['/bin/sh', '/usr/bin/env -S node --no-warnings', '/usr/bin/env bun', '/usr/bin/env nodejs']) {
    entry(line);
    assert.deepEqual(dshRuntime(bin, env), { source: 'npm', compatible: null, error: '' });
  }
});

test('无入口、包名不符、bin 不符、损坏或过大的清单都不误拦', t => {
  const { bin, env, manifest, declare, dir } = fixture(t);
  const unknown = { source: 'unknown', compatible: null, error: '' };
  for (const file of ['', 'dsh', dir, path.join(dir, 'missing')]) assert.deepEqual(dshRuntime(file, env), unknown);
  for (const fields of [{ name: 'dsh' }, { bin: {} }, { bin: { dsh: 'different' } }, { bin: undefined }]) {
    declare(fields);
    assert.deepEqual(dshRuntime(bin, env), unknown);
  }
  for (const text of ['{', ' '.repeat(300000)]) {
    fs.writeFileSync(manifest, text);
    assert.deepEqual(dshRuntime(bin, env), unknown);
  }
});

test('派发入口按显式路径、桌面版、命令行的顺序选取，诊断跟随实际选择', t => {
  const { root, dir, bin, marker } = fixture(t);
  const app = path.join(root, 'Applications');
  const desktop = path.join(app, 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh');
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.symlinkSync(bin, desktop);
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { dshBin, DSH } from './agents.mjs';
    import { childAgentEnv } from './common.mjs';
    import { dshRuntime } from './dsh-runtime.mjs';
    const read = () => dshRuntime(dshBin(), childAgentEnv(DSH, 'b-1234567890'));
    const explicit = read();
    delete process.env.PIGEON_DSH_BIN;
    const desktop = read();
    process.env.PIGEON_APPS_DIRS = '';
    console.log(JSON.stringify([explicit, desktop, read()]));
  `], {
    cwd: path.join(import.meta.dirname, '../scripts/lib'), encoding: 'utf8',
    env: { HOME: root, TMPDIR: root, PATH: dir, PIGEON_SYSTEM_LANGS: 'zh-Hans',
      PIGEON_BIN_DIRS: dir, PIGEON_APPS_DIRS: app, PIGEON_DSH_BIN: bin },
  });
  const [explicit, bundled, fallback] = JSON.parse(out);
  assert.equal(explicit.compatible, false);
  assert.deepEqual(bundled, { source: 'desktop', compatible: null, error: '' });
  assert.deepEqual(fallback, explicit);
  assert.equal(fs.existsSync(marker), false);
});
