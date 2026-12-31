// 清单中的路径相对 plugin/scripts。手写模块只核对文件名，不读写内容。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(core, '..');
const scripts = path.join(root, 'plugin/scripts');
const manifest = JSON.parse(fs.readFileSync(path.join(core, 'modules.json'), 'utf8'));
const rank = 'lib/smart-rank.mjs';
const web = 'web/src/core/smart-rank.js';
const source = name => name.replace(/\.mjs$/, '.mts');

function files(dir, suffix) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) throw new Error('不能使用软链接 ' + file);
    if (entry.isFile() && entry.name.endsWith(suffix)) result.push(path.relative(dir, file).split(path.sep).join('/'));
  }
  return result.sort();
}

function compare(label, expected, actual) {
  const missing = expected.filter(name => !actual.includes(name));
  const extra = actual.filter(name => !expected.includes(name));
  if (missing.length || extra.length) throw new Error([label,
    missing.length && '缺少 ' + missing.join(', '), extra.length && '多出 ' + extra.join(', '),
  ].filter(Boolean).join(' · '));
}

function output(name, dir) {
  const js = fs.readFileSync(path.join(dir, name), 'utf8');
  const pos = js.startsWith('#!') ? js.indexOf('\n') + 1 : 0;
  const header = '// 由 core/src/' + source(name) + ' 生成，请勿直接修改。\n';
  return Buffer.from(js.slice(0, pos) + header + js.slice(pos));
}

function checkModes() {
  if (process.platform !== 'win32') return true;
  // 源码包没有 Git 索引。工作树里 Git 损坏或不可用时仍要报错。
  if (fs.existsSync(path.join(root, '.git'))) return true;
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8' });
  if (r.stdout?.trim() === 'true') return true;
  console.log('未找到 Git 仓库，跳过执行权限检查，仍核对清单和内容。');
  return false;
}

function verify(file, bytes, mode, modes) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (!fs.readFileSync(file).equals(bytes)) throw new Error('产物内容不符 ' + rel);
  if (!modes) return;
  // Windows 工作树没有 POSIX 执行位，核对 Git 将要交付的模式。
  const actual = process.platform === 'win32'
    ? parseInt(execFileSync('git', ['ls-files', '--stage', '--error-unmatch', '--', rel], { cwd: root, encoding: 'utf8' }), 8)
    : fs.statSync(file).mode;
  if ((actual & 0o111) !== (mode & 0o111)) throw new Error('产物执行权限不符 ' + rel);
}

function build(dir, check) {
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--noEmit', 'false', '--outDir', dir],
    { cwd: core, stdio: 'inherit' });
  const names = Object.keys(manifest);
  const generated = names.filter(name => manifest[name] !== 'handwritten');
  for (const name of generated) {
    if (!['644', '755'].includes(manifest[name])) throw new Error('清单权限无效 ' + name);
  }
  compare('源码清单', generated.map(source), files(path.join(core, 'src'), '.mts').filter(name => !name.endsWith('.d.mts')));
  compare('编译清单', generated, files(dir, ''));
  const existing = files(scripts, '.mjs');
  // 生成可以补回缺失的产物，但不会删除多余文件或补写手写模块。
  compare('脚本清单', names, check ? existing : [...existing, ...generated]);
  const outputs = new Map();
  for (const name of generated) {
    const value = { bytes: output(name, dir), mode: parseInt(manifest[name], 8) };
    outputs.set(path.join(scripts, name), value);
    if (name === rank) outputs.set(path.join(root, web), value);
  }
  if (!generated.includes(rank)) throw new Error('网页排序缺少源码 ' + source(rank));
  for (const file of outputs.keys()) {
    for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
      if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('产物目录不能使用软链接 ' + dir);
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('产物必须是独立的普通文件 ' + file);
  }
  const modes = check && checkModes();
  for (const [file, { bytes, mode }] of outputs) {
    if (check) verify(file, bytes, mode, modes);
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, { mode });
      fs.chmodSync(file, mode);
    }
  }
  console.log(`${check ? '已校验' : '已生成'} ${generated.length} 个模块、${outputs.size} 份产物。`);
}

const command = process.argv[2];
if (!['build', 'check'].includes(command)) throw new Error('请用 node core/build.mjs build 或 check');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-ts-'));
try { build(dir, command === 'check'); }
finally { fs.rmSync(dir, { recursive: true, force: true }); }
