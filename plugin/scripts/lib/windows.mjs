// Windows 先找各家的安装目录，再找 PATH 里的绝对目录（nvm、自定义 npm 前缀都靠它）。网络路径、相对目录和当前目录一律跳过。
// npm 的 .cmd/.ps1 是发现线索，执行时直接给 Node 传脚本参数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const windows = process.platform === 'win32';
export const roaming = () => process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
export const mcpArgs = () => windows ? [fileURLToPath(new URL('../mcp.mjs', import.meta.url))] : [];
const runner = fileURLToPath(new URL('../../../Pigeon.Job.exe', import.meta.url));
const packages = new Map([['copilot', '@github/copilot'], ['gemini', '@google/gemini-cli'], ['opencode', 'opencode-ai'],
  ['cline', 'cline'], ['qwen', '@qwen-code/qwen-code'], ['kilo', '@kilocode/cli'], ['dsh', '@deepseek-ai/dsh'], ['mmx', 'mmx-cli']]);
const nodeWrappers = { cline: 'bin/cline', kilo: 'bin/kilo' };
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

function directories(name) {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local');
  return process.env.PIGEON_BIN_DIRS?.split(';') ?? [
    path.join(os.homedir(), '.local/bin'), path.join(roaming(), 'npm'),
    path.join(local, 'Microsoft/WinGet/Links'), path.join(os.homedir(), '.opencode/bin'),
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs'),
    ...(name === 'agy' ? [path.join(local, 'agy/bin')] : []),
    ...(name === 'qwen' ? [qwenInstall(local).bin] : []),
    ...(name === 'kilo' ? [path.join(os.homedir(), '.kilo/bin'), path.join(os.homedir(), 'scoop/shims')] : []),
    ...(process.env.PATH || '').split(';').map(dir => dir.trim().replace(/^"(.*)"$/, '$1')),
  ];
}

function qwenInstall(local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local')) {
  const absolute = (key, fallback) => path.isAbsolute(process.env[key] || '') ? process.env[key] : fallback;
  const root = absolute('QWEN_INSTALL_ROOT', path.join(local, 'qwen-code'));
  return { bin: absolute('QWEN_INSTALL_BIN_DIR', path.join(root, 'bin')), lib: absolute('QWEN_INSTALL_LIB_DIR', path.join(root, 'qwen-code')) };
}

export function findCommand(name, args = [], dirs = directories(name)) {
  if (!/^[a-z][\w-]*$/i.test(name)) return null;
  for (const dir of dirs) {
    if (!path.isAbsolute(dir) || dir.startsWith('\\\\') || path.resolve(dir) === process.cwd()) continue;
    const exe = path.join(dir, name + '.exe');
    if (isFile(exe)) {
      try {
        const target = fs.realpathSync(exe);
        if (path.dirname(target) !== process.cwd() && /\.exe$/i.test(target)) return { command: target, args };
      } catch {}
    }
    // 官方 npm 的 Windows 发行包把原生 Codex 放在平台依赖里。只找本机架构。
    if (name === 'codex' && process.arch === 'x64' && ['.cmd', '.ps1'].some(ext => isFile(path.join(dir, name + ext)))) {
      const modules = path.join(dir, 'node_modules');
      for (const parent of [modules, path.join(modules, '@openai/codex/node_modules')]) {
        const vendor = path.join(parent, '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc');
        for (const folder of ['bin', 'codex']) {
          const candidate = path.join(vendor, folder, 'codex.exe');
          if (isFile(candidate)) return { command: fs.realpathSync(candidate), args };
        }
      }
    }
    // 官方独立版的 .cmd 只用来定位。直接启动同一套随包发布的 Node 和入口脚本。
    if (name === 'qwen' && isFile(path.join(dir, 'qwen.cmd'))) {
      const { bin, lib } = qwenInstall();
      const node = path.join(lib, 'node/node.exe');
      const script = path.join(lib, 'lib/cli-entry.js');
      if (path.resolve(dir) === path.resolve(bin) && isFile(node) && isFile(script)) return { command: node, args: [script, ...args] };
    }
    const pkg = packages.get(name);
    if (!pkg || !['.cmd', '.ps1'].some(ext => isFile(path.join(dir, name + ext)) ||
        (name === 'kilo' && isFile(path.join(dir, 'kilocode' + ext))))) continue;
    try {
      const root = fs.realpathSync(path.join(dir, 'node_modules', pkg));
      const info = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      const script = typeof info.bin === 'string' ? info.bin : info.bin?.[name] || (name === 'kilo' && info.bin?.kilocode);
      if (info.name !== pkg || !script) continue;
      const file = fs.realpathSync(path.resolve(root, script));
      if (!file.startsWith(root + path.sep) || !isFile(file)) continue;
      if (/\.exe$/i.test(file)) return { command: file, args };
      if (/\.[cm]?js$/i.test(file) || (Object.hasOwn(nodeWrappers, name) && file === path.join(root, nodeWrappers[name])))
        return { command: process.execPath, args: [file, ...args] };
    } catch {}
  }
  return null;
}

// 用写好的临时文件换掉正式文件。Windows 上别的进程正开着它时（读记录、杀毒扫描）替换会被拒绝，通常几毫秒就放开，
// 所以等一下再试，最多约 2 秒；一直不行才照原样报错，临时文件留给调用方处理。
const nap = new Int32Array(new SharedArrayBuffer(4));
export function replaceFile(from, to, { rename = fs.renameSync, retry = windows, limit = 2000 } = {}) {
  const start = Date.now();
  while (true) {
    try { return rename(from, to); }
    catch (e) { if (!retry || Date.now() - start >= limit || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; }
    Atomics.wait(nap, 0, 0, 1 + Math.random() * 15); // 间隔短、错开，读得很密时也抢得到
  }
}

// npm 包的入口是脚本，Windows 不能直接启动，交给 Node。
export const viaNode = (bin, args) => windows && /\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];

// 宿主包内按任务启动独立的作业。进程退出时内核关闭最后一个句柄并终止所有后代。
export function spawnJob(command, args, options) {
  if (!windows) return spawn(command, args, options);
  if (!path.isAbsolute(command) || !/\.exe$/i.test(command)) throw new Error('需要 Windows 可执行文件');
  return spawn(runner, [command, ...args], { ...options, detached: false, windowsHide: true, shell: false });
}
export function inspectJob(pid, stop = false) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1 || n === process.pid) return 0;
  const result = spawnSync(runner, [stop ? '--stop' : '--inspect', String(n)], {
    encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? Number(result.stdout) : 0;
}
