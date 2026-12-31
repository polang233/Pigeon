// 在独立目录里实际调用编译器和构建命令，不修改仓库里的源码或产物。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('../', import.meta.url));
const win = process.platform === 'win32';

test('仓库清单中的每个脚本都有 TypeScript 源码，两个命令入口保留执行权限', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(core, 'modules.json'), 'utf8'));
  for (const [name, mode] of Object.entries(manifest)) {
    assert.ok(mode === '644' || mode === '755', name);
    const src = name.replace(/\.mjs$/, '.mts');
    assert.ok(fs.statSync(path.join(core, 'src', src)).isFile(), src);
    const js = fs.readFileSync(path.join(core, '..', 'plugin/scripts', name), 'utf8');
    const lines = js.split('\n', 2);
    assert.equal(lines[js.startsWith('#!') ? 1 : 0], `// 由 core/src/${src} 生成，请勿直接修改。`, name);
  }
  for (const name of ['pigeon.mjs', 'mcp.mjs']) {
    assert.equal(manifest[name], '755');
    const js = fs.readFileSync(path.join(core, '..', 'plugin/scripts', name), 'utf8');
    assert.ok(js.startsWith('#!/usr/bin/env node\n'), name);
  }
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Pigeon 构建 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = rel => path.join(root, rel);
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), text);
  };
  const options = { cwd: root, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: root, TMPDIR: root, TMP: root, TEMP: root, PIGEON_PORT: '59321' } };
  const run = (cmd, failure) => {
    const r = spawnSync(process.execPath, ['core/build.mjs', cmd], options);
    assert.ifError(r.error);
    const log = r.stdout + r.stderr;
    assert.equal(r.status, failure ? 1 : 0, log);
    if (failure) assert.match(log, failure);
  };
  const manifest = { 'lib/smart-rank.mjs': '644', 'hook.mjs': '755', 'manual.mjs': 'handwritten' };
  write('core/modules.json', JSON.stringify(manifest));
  for (const f of ['build.mjs', 'tsconfig.json']) fs.copyFileSync(path.join(core, f), file('core/' + f));
  fs.symlinkSync(path.join(core, 'node_modules'), file('core/node_modules'), win ? 'junction' : 'dir');
  write('core/src/lib/smart-rank.mts', 'export const rank: number = 1;\n');
  write('core/src/hook.mts', '#!/usr/bin/env node\n// 独立入口\nconsole.log(1);\n');
  write('plugin/scripts/manual.mjs', '手写文件\n');
  run('build');
  const hook = file('plugin/scripts/hook.mjs');
  const git = (...args) => execFileSync('git', args, options);
  if (win) {
    git('init', '-q');
    git('add', 'plugin/scripts', 'web');
    git('update-index', '--chmod=+x', 'plugin/scripts/hook.mjs');
  }
  return { file, write, run, hook, manifest, git };
}

test('生成和复验保留 shebang、中文注释、双份排序和手写文件', t => {
  const { file, hook, run } = fixture(t);
  const before = fs.statSync(file('plugin/scripts/manual.mjs'));
  run('check');
  run('build');
  run('check');
  assert.match(fs.readFileSync(hook, 'utf8'), /^#!\/usr\/bin\/env node\n\/\/ .*core\/src\/hook\.mts.*请勿直接修改。\n\/\/ 独立入口\n/);
  assert.deepEqual(fs.readFileSync(file('plugin/scripts/lib/smart-rank.mjs')), fs.readFileSync(file('web/src/core/smart-rank.js')));
  assert.equal(fs.readFileSync(file('plugin/scripts/manual.mjs'), 'utf8'), '手写文件\n');
  assert.equal(fs.statSync(file('plugin/scripts/manual.mjs')).mtimeMs, before.mtimeMs);
});

test('手改插件或网页产物，校验失败且不修复', t => {
  const { file, hook, run } = fixture(t);
  fs.appendFileSync(hook, '// 手改');
  run('check', /内容不符 plugin\/scripts\/hook.mjs/);
  assert.ok(fs.readFileSync(hook, 'utf8').endsWith('// 手改'));
  run('build');
  fs.appendFileSync(file('web/src/core/smart-rank.js'), '// 手改');
  run('check', /内容不符 web\/src\/core\/smart-rank.js/);
});

test('漏交产物校验失败，生成可以补回', t => {
  const { hook, run } = fixture(t);
  fs.unlinkSync(hook);
  run('check', /缺少 hook.mjs/);
  assert.ok(!fs.existsSync(hook));
  run('build');
  run('check');
});

test('删源码残留产物，即使同步删清单也能发现', t => {
  const { file, write, manifest, run } = fixture(t);
  fs.unlinkSync(file('core/src/hook.mts'));
  run('check', /缺少 hook.mts/);
  delete manifest['hook.mjs'];
  write('core/modules.json', JSON.stringify(manifest));
  run('check', /多出 hook.mjs/);
});

test('丢失执行位不能通过校验', t => {
  const { hook, run, git } = fixture(t);
  if (win) git('update-index', '--chmod=-x', 'plugin/scripts/hook.mjs');
  else fs.chmodSync(hook, 0o644);
  run('check', /执行权限不符 plugin\/scripts\/hook.mjs/);
});

test('意外新增同名源码不能覆盖清单中的手写文件', t => {
  const { file, run, write } = fixture(t);
  write('core/src/manual.mts', 'export const value = true;');
  run('build', /多出 manual.mts/);
  assert.equal(fs.readFileSync(file('plugin/scripts/manual.mjs'), 'utf8'), '手写文件\n');
});

test('类型错误使两种命令都失败，不更新任何产物', t => {
  const { hook, run, write } = fixture(t);
  const original = fs.readFileSync(hook);
  write('core/src/hook.mts', 'export const n = 2;');
  write('core/src/lib/smart-rank.mts', 'export function rank(x) { return x; }');
  for (const cmd of ['build', 'check']) run(cmd, /TS7006/);
  assert.deepEqual(fs.readFileSync(hook), original);
});

test('Windows 源码归档没有 Git 仓库仍校验内容，只跳过执行位', t => {
  const { file, hook } = fixture(t);
  const root = path.dirname(file('core'));
  if (win) fs.renameSync(file('.git'), file('private-git'));
  const check = () => spawnSync(process.execPath, ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})', 'core/build.mjs', 'check'],
    { cwd: root, encoding: 'utf8', env: { ...process.env, TMP: root, TEMP: root, GIT_CEILING_DIRECTORIES: path.dirname(root) } });
  const r = check();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /跳过.*执行/);
  assert.doesNotMatch(r.stderr, /fatal:/);
  fs.appendFileSync(hook, '// changed');
  assert.match(check().stderr, /内容不符/);
});
