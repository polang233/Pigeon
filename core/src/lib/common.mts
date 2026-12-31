import { windows, roaming, findCommand, replaceFile } from './windows.mjs';
// Pigeon 的公共小工具：路径、参数解析、和应用通信、读设置、找 codex 命令。
// 所有路径都可以用环境变量改，测试靠这个把读写引到临时目录，不碰真实的 ~/.codex、~/.config/pigeon 和 ~/.pigeon。
import { canonId, familyOf } from './catalog.mjs';
import { createRequire } from 'node:module';
import { isAcp } from './acp-agents.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normRelay } from './relays.mjs';
import { t } from './i18n.mjs';
import type { PlaceStatus, placeStatus } from './connect.mjs';
import type { RelaySettings } from './relays.mjs';

// Foundation 可能把 /private/tmp 简写成 /tmp，Node 则会解析入口路径上的链接。
export function isEntryScript(url: string | URL) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)); }
  catch { return false; }
}

export const HOME = os.homedir();
export const homeDir = () => windows ? HOME : process.env.HOME || HOME;
export const DATA_MARKER_FILE = '.pigeon-data';
export const MOVED_MARKER_FILE = '.pigeon-moved';
export const MOVING_MARKER_FILE = '.pigeon-moving.json';
export const DSH_PATCH_FILE = 'dsh-mcp.patch.yml';
export const FORWARD_STUB_TAG = '# pigeon-forward-stub';

// 自动迁移没迁成时在标准错误里说一句：每个进程只说一次
let migrateWarned = false;
export function warnMigrateOnce(msg: string) {
  if (migrateWarned || !msg) return false;
  migrateWarned = true;
  process.stderr.write(msg.endsWith('\n') ? msg : `${msg}\n`);
  return true;
}
export type SelfMoveBypass = { dataDir: string };

// 迁移自己改别人的配置、记台账时用：这时全局搬家标记是自己的，不能等它；台账直接记到迁完后的数据目录
let selfMoveBypass: SelfMoveBypass | null = null;
export function setSelfMoveBypass(val: SelfMoveBypass | null) { selfMoveBypass = val || null; }
export function getSelfMoveBypass() { return selfMoveBypass; }

// 旧的默认位置（0.5.x 及以前）：~/.pigeon
export function legacyDefaultDir(home = homeDir()) {
  return path.resolve(home, '.pigeon');
}

// 现在的默认位置：~/.config/pigeon；设了 XDG_CONFIG_HOME（绝对路径）就是 $XDG_CONFIG_HOME/pigeon
export function defaultDataDir(home = homeDir()) {
  const curHome = path.resolve(homeDir());
  const targetHome = path.resolve(home);
  if (targetHome === curHome) {
    const xdg = String(process.env.XDG_CONFIG_HOME || '').trim();
    if (xdg && path.isAbsolute(xdg)) return path.resolve(xdg, 'pigeon');
  }
  return path.resolve(targetHome, '.config', 'pigeon');
}

export function displayDefaultDir(home = homeDir()) {
  const dir = defaultDataDir(home);
  const h = path.resolve(home);
  return dir === h ? '~' : dir.startsWith(h + path.sep) ? '~' + dir.slice(h.length) : dir;
}

// 给人看的路径：HOME 换成 ~
const tildePath: (p: string) => string = p => { const h = path.resolve(homeDir()); return p === h ? '~' : String(p).startsWith(h + path.sep) ? '~' + String(p).slice(h.length) : p; };

export function shSingleQuote(s: unknown) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// 入口脚本的名字（旧位置迁走后各留一个同名的转发脚本）
export const ENTRY_SCRIPTS = ['pigeon-mcp', 'codex-hook.sh'];

export function isForwardingStub(file: string) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 1024) return false;
    const text = fs.readFileSync(file, 'utf8');
    return text.includes(FORWARD_STUB_TAG);
  } catch {
    return false;
  }
}

// 转发脚本：只做一件事，exec 新位置的同名脚本
export function writeForwardingStub(legacyFile: string, targetFile: string) {
  const text = `#!/bin/sh\n${FORWARD_STUB_TAG}\nexec ${shSingleQuote(targetFile)} "$@"\n`;
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true, mode: 0o700 });
  const tmp = `${legacyFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, legacyFile);
}

export function localHostname() {
  return String(os.hostname() || '').trim();
}
export function isSameHost(host: unknown) {
  const h = String(host || '').trim().toLowerCase();
  if (!h) return true;
  return h === localHostname().toLowerCase();
}
export function bootTimeMs() {
  // 沙箱里可能读不到开机时间。返回 0，后面就只按进程本身判断
  try { return Date.now() - os.uptime() * 1000; } catch { return 0; }
}
export function procStartTimeMs(pid: unknown) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return 0;
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(n)], {
      encoding: 'utf8',
      timeout: 1500,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return 0;
    const ms = Date.parse(`${out} UTC`);
    return Number.isFinite(ms) ? ms : 0;
  } catch {
    return 0;
  }
}

// 搬家清单：只搬 Pigeon 的数据和台账；入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）固定留在入口目录不跟着数据目录搬
export const PIGEON_ENTRIES = [
  'journal.json', 'lofts.json', 'dispatch.json', 'mcp-seen.json', 'reads.jsonl',
  'bodies', 'answers', 'trails', 'runs', 'changes', 'tmp', 'models', 'outputs',
];

// 随数据一起搬走的坏文件留底（journal.json.bad-*、lofts.json.bad-*）
export const isPigeonBackupFile: (name: unknown) => boolean = name => /^(journal|lofts)\.json\.bad-/.test(String(name || ''));

export const isPigeonLockOrTemp: (name: unknown) => boolean = name => {
  const s = String(name || '');
  if (/^(journal\.json|lofts\.json|mcp-seen\.json|running)\.lock(\.|$)/.test(s)) return true;
  if (/^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$/.test(s)) return true;
  if (/^\.(pigeon-data|pigeon-moved)\.\d+\.\d+\.tmp$/.test(s)) return true;
  return false;
};

export function isIgnorableDataDirEntry(name: unknown, { isDefault = false } = {}) {
  const s = String(name || '');
  if (s === '.DS_Store' || s === MOVED_MARKER_FILE) return true;
  if (isPigeonLockOrTemp(s)) return true;
  if (isDefault) {
    if (ENTRY_SCRIPTS.includes(s) || s === 'pigeon-remote' || s === 'pigeon-remote.cmd' || s === DSH_PATCH_FILE || s === MOVING_MARKER_FILE) return true;
    if (/^\.pigeon-moving\.json\./.test(s)) return true;
    if (/^\.pigeon-moving-[a-z0-9]+\.log$/.test(s)) return true;
  }
  return false;
}

/* ---------- 默认目录用哪个：新的 ~/.config/pigeon，还是没迁走的旧 ~/.pigeon ---------- */
// 不记在进程里，每次看磁盘：这样后台常驻的进程（MCP 服务、应用）在别的进程迁完后自己就跟过去了。

const sameDirPath = (a: string, b: string) => {
  const ra = path.resolve(a), rb = path.resolve(b);
  if (ra.toLowerCase() === rb.toLowerCase()) return true;
  // 一个是指向另一个的链接：也算同一个目录
  try { return fs.realpathSync(ra).toLowerCase() === fs.realpathSync(rb).toLowerCase(); } catch { return false; }
};

export type LegacyDirState = {
  exists: boolean; hasData: boolean; hasRealScripts: boolean; hasStubs: boolean;
  moved: boolean; pending: boolean; dataNames: string[];
};

// 旧默认目录 ~/.pigeon 现在的样子：
//   hasRealScripts 入口脚本还是真的（不是转发脚本）；hasStubs 已经换成转发脚本
//   hasData        还有搬家清单里的数据（dataNames 是哪几样）
//   moved          留过跳转标记（数据已经搬去别处）
//   pending        还有没迁走的东西：入口脚本是真的，或者有数据而且没留过跳转标记
export function legacyDirState(legacy = legacyDefaultDir()) {
  const out: LegacyDirState = { exists: false, hasData: false, hasRealScripts: false, hasStubs: false, moved: false, pending: false, dataNames: [] };
  let names;
  try {
    if (!fs.statSync(legacy).isDirectory()) return out;
    names = fs.readdirSync(legacy);
  } catch { return out; }
  out.exists = true;
  for (const name of names) {
    if (ENTRY_SCRIPTS.includes(name)) {
      if (isForwardingStub(path.join(legacy, name))) out.hasStubs = true; else out.hasRealScripts = true;
    } else if (name === 'running' || PIGEON_ENTRIES.includes(name) || isPigeonBackupFile(name)) {
      out.dataNames.push(name);
    }
  }
  out.hasData = out.dataNames.length > 0;
  out.moved = !!readMovedMarker(legacy);
  out.pending = out.hasRealScripts || (out.hasData && !out.moved);
  return out;
}

// 新默认目录里已经有东西了：数据，或者不是 Pigeon 的文件。只有入口脚本、标记文件、锁这些不算（它们不带用户数据）
export function defaultDirOccupied(dir = defaultDataDir()) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return false; }
  return names.some(n => n !== DATA_MARKER_FILE && !isIgnorableDataDirEntry(n, { isDefault: true }));
}

// 旧目录还有没迁走的东西、新目录又是空的：这会儿照旧用 ~/.pigeon（自动迁移没轮到或者没迁成）。设了 PIGEON_HOME 时不相干
export function usesLegacyDefault() {
  if (process.env.PIGEON_HOME) return false;
  const legacy = legacyDefaultDir(), target = defaultDataDir();
  if (sameDirPath(legacy, target)) return false;
  return legacyDirState(legacy).pending && !defaultDirOccupied(target);
}
export const activeDefaultDir = () => (usesLegacyDefault() ? legacyDefaultDir() : defaultDataDir());
export { sameDirPath };

// 用户主目录下不能直接拿来当数据目录的顶层文件夹本身（不拦它们里面的子目录）
const FORBIDDEN_HOME_DIRS = new Set([
  'desktop', 'documents', 'downloads', 'pictures', 'movies', 'music', 'library', 'applications', 'public', 'sites',
]);
// 用户主目录下整棵子树都禁止拿来当数据目录（别的 agent 的配置目录、Pigeon 自己的设置目录）
const FORBIDDEN_HOME_TREES = [
  '.codex', '.claude', '.cursor', '.gemini', 'library/application support/pigeon',
];
// 不能拿来当数据目录的系统顶层路径本身
const FORBIDDEN_EXACT = new Set([
  '/', '/users', '/applications', '/library', '/system', '/volumes', '/private', '/etc', '/usr', '/bin', '/sbin',
  '/var', '/opt', '/tmp', '/private/tmp', '/private/var', '/private/etc',
]);
// 系统只读/核心目录及其下面一律拒绝
const FORBIDDEN_PREFIXES = ['/system/', '/bin/', '/sbin/', '/usr/'];

export type Volume = { volume: string; mountPath: string };
export type VolumeCheck =
  | { ok: true; volume?: never; mountPath?: never }
  | (Volume & { ok: false; unmounted: true; error?: string });
export type StorageDirOptions = { home?: string; checkContents?: boolean; kind?: 'dataDir' | 'tmpDir' };
export type StorageDirError = { ok: false; error: string; resolved?: never } & (
  | { code: 'invalid' | 'forbidden' | 'not_absolute' | 'not_directory' | 'not_empty' | 'io' }
  | (Volume & { code: 'volume_unmounted' })
);
export type StorageDirResult = { ok: true; empty: boolean; resolved: string } | StorageDirError;
export type DataDirState = Volume & {
  dir: string; configured: string; envOverride: boolean; unmounted: boolean; error: string;
};

export class DataDirUnavailableError extends Error {
  declare code: 'volume_unmounted';
  declare volume: string;
  declare mountPath: string;
  declare dir: string;
  constructor(message: string, { volume = '', mountPath = '', dir = '' }: Partial<Volume> & { dir?: string } = {}) {
    super(message);
    this.name = 'DataDirUnavailableError';
    this.code = 'volume_unmounted';
    this.volume = volume;
    this.mountPath = mountPath;
    this.dir = dir;
  }
}

export class StorageMovingError extends Error {
  declare code: 'storage_moving';
  constructor(message: string) {
    super(message);
    this.name = 'StorageMovingError';
    this.code = 'storage_moving';
  }
}

// 提取 /Volumes/<盘名> 挂载根；不是外接盘路径返回 null
export function volumeOfPath(resolved: string): Volume | null {
  const m = String(resolved || '').match(/^\/volumes\/([^/]+)(?:\/|$)/i);
  if (!m) return null;
  return { volume: m[1], mountPath: `/Volumes/${m[1]}` };
}

// 检查路径所在的外接盘（/Volumes/<盘名>/…）是否已经挂载。
// 防止外接盘未插着时在启动盘的 /Volumes 下建出同名假文件夹。
export function checkVolumeMounted(resolved: string): VolumeCheck {
  const vol = volumeOfPath(resolved);
  if (!vol) return { ok: true };
  let st;
  try {
    st = fs.lstatSync(vol.mountPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
    return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath, error: (e as Error).message };
  }
  if (st.isSymbolicLink()) {
    try {
      fs.statSync(vol.mountPath);
      return { ok: true };
    } catch {
      return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
    }
  }
  try {
    const rootSt = fs.statSync('/Volumes');
    if (st.dev !== rootSt.dev) return { ok: true };
    return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
  } catch {
    return { ok: true };
  }
}

export function volumeUnmountedMessage(volume: string, dir: string) {
  return `数据目录在磁盘「${volume}」上（${dir}），这个盘现在没接着。请接上「${volume}」后再试，或运行 pigeon data use-default 改回默认目录 ${displayDefaultDir()}（只改设置，原来的数据仍留在「${volume}」上）。`;
}

// 把路径里已经存在的前缀解析成真实路径（跟着符号链接走），不存在的后半段原样接回
export function resolveRealPrefix(p: string): { ok: true; path: string } | { ok: false; code: 'invalid'; error: string } {
  let head = path.resolve(p);
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync(head);
      return { ok: true, path: tail.length ? path.join(real, ...tail) : real };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ELOOP') return { ok: false, code: 'invalid', error: `目录路径存在符号链接循环：${p}` };
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as NodeJS.ErrnoException).code !== 'ENOTDIR') {
        return { ok: true, path: tail.length ? path.join(head, ...tail) : head };
      }
      const up = path.dirname(head);
      if (up === head) return { ok: true, path: tail.length ? path.join(head, ...tail) : head };
      tail.unshift(path.basename(head));
      head = up;
    }
  }
}

export function hasDataMarker(dir: string) {
  try {
    return fs.lstatSync(path.join(dir, DATA_MARKER_FILE)).isFile();
  } catch {
    return false;
  }
}

export function writeDataMarker(dir: string) {
  const f = path.join(dir, DATA_MARKER_FILE);
  if (hasDataMarker(dir)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, created: Date.now() }) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function isLegacyDefaultDataDir(resolved: string, home = homeDir()) {
  const lower = path.resolve(resolved).toLowerCase();
  const def = defaultDataDir(home).toLowerCase();
  const leg = legacyDefaultDir(home).toLowerCase();
  if (lower !== def && lower !== leg) return false;
  for (const name of ['journal.json', 'dispatch.json']) {
    try {
      if (fs.lstatSync(path.join(resolved, name)).isFile()) return true;
    } catch {}
  }
  return false;
}

export function readMovedMarker(dir: string): { to: string; at: number } | null {
  try {
    const f = path.join(dir, MOVED_MARKER_FILE);
    if (!fs.lstatSync(f).isFile()) return null;
    const j: { to?: unknown; at?: unknown } | null = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (j && typeof j.to === 'string' && j.to.trim()) return { to: path.resolve(j.to.trim()), at: Number(j.at) || 0 };
  } catch {}
  return null;
}

export function writeMovedMarker(dir: string, toDir: string) {
  const f = path.join(dir, MOVED_MARKER_FILE);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, to: path.resolve(toDir), at: Date.now() }) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function removeMovedMarker(dir: string) {
  try { fs.rmSync(path.join(dir, MOVED_MARKER_FILE), { force: true }); } catch {}
}

export function followMovedDir(dir: string, { home = homeDir(), maxHops = 5 } = {}) {
  let cur = path.resolve(dir);
  const visited = new Set([cur.toLowerCase()]);
  for (let i = 0; i < maxHops; i++) {
    const m = readMovedMarker(cur);
    if (!m) break;
    const next = path.resolve(m.to);
    if (visited.has(next.toLowerCase())) break;
    const v = validateStorageDir(next, { home, checkContents: false });
    if (!v.ok || !v.resolved) break;
    visited.add(next.toLowerCase());
    cur = v.resolved;
  }
  return cur;
}

function checkStoragePathRules(resolved: string, resolvedHome: string, rawInput: string): (StorageDirError & { code: 'forbidden' }) | null {
  const lower = resolved.toLowerCase();
  const homeLower = resolvedHome.toLowerCase();

  if (FORBIDDEN_EXACT.has(lower) || FORBIDDEN_PREFIXES.some(p => lower.startsWith(p))) {
    return { ok: false, code: 'forbidden', error: `不能把系统目录本身（${resolved}）当成数据目录，请指定专门的子目录。` };
  }
  // /Volumes/<盘名> 这一层本身拒绝（其下子目录允许）
  if (lower.startsWith('/volumes/')) {
    const volRest = lower.slice('/volumes/'.length);
    if (volRest && !volRest.includes('/')) {
      return { ok: false, code: 'forbidden', error: `不能直接把磁盘根目录（${resolved}）当成数据目录，请在其下建专门的子目录（如 ${resolved}/pigeon）。` };
    }
  }
  if (lower === homeLower || homeLower.startsWith(lower + '/')) {
    return { ok: false, code: 'forbidden', error: '不能把用户主目录（HOME）或其上级目录当成数据目录。' };
  }
  if (lower.startsWith(homeLower + '/')) {
    const rel = lower.slice(homeLower.length + 1);
    if (!rel.includes('/') && FORBIDDEN_HOME_DIRS.has(rel)) {
      return { ok: false, code: 'forbidden', error: `不能直接把 ${rawInput} 本身当成数据目录，请在其下建专门的子目录（如 ${rawInput.replace(/\/+$/, '')}/pigeon）。` };
    }
    for (const tree of FORBIDDEN_HOME_TREES) {
      if (rel === tree || rel.startsWith(tree + '/')) {
        return { ok: false, code: 'forbidden', error: `不能把 ${resolved} 当成数据目录（位于受保护的应用配置目录内）。` };
      }
    }
  }
  return null;
}

// 校验数据目录 / 临时目录。Node 与 Swift（mac/Sources/Pigeon/Paths.swift）跑同一份用例 tests/fixtures/storage-path-cases.json。
// kind: 'dataDir' | 'tmpDir'；checkContents 为真时会查磁盘上的已有目录是否为空或带 .pigeon-data 标记。
export function validateStorageDir(raw: unknown, { home = homeDir(), checkContents = false, kind = 'dataDir' }: StorageDirOptions = {}): StorageDirResult {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, empty: true, resolved: '' };
  if (/[\0\r\n]/.test(s)) return { ok: false, code: 'invalid', error: '目录路径不能包含控制字符或换行。' };
  if (s === '~') return { ok: false, code: 'forbidden', error: '不能把用户主目录（~）本身当成数据目录。' };
  if (s.startsWith('~') && !s.startsWith('~/')) {
    return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不支持 ~user/ 写法。' };
  }
  if (!s.startsWith('/') && !s.startsWith('~/')) {
    return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不能用相对路径。' };
  }
  const resolvedHome = path.resolve(home);
  const expanded = s.startsWith('~/') ? path.join(resolvedHome, s.slice(2)) : s;
  const collapsed = expanded.replace(/\/{2,}/g, '/');
  const resolved = path.resolve(collapsed);

  const literalErr = checkStoragePathRules(resolved, resolvedHome, s);
  if (literalErr) return literalErr;

  // 解析已存在前缀的真实路径（跟着符号链接走），再用同一套规则判一次
  const realTarget = resolveRealPrefix(resolved);
  if (!realTarget.ok) return realTarget;
  const realHomeRes = resolveRealPrefix(resolvedHome);
  const realHome = realHomeRes.ok ? realHomeRes.path : resolvedHome;
  const realErr = checkStoragePathRules(realTarget.path, realHome, s);
  if (realErr) return realErr;

  if (checkContents) {
    const vol = checkVolumeMounted(resolved);
    if (!vol.ok) {
      return { ok: false, code: 'volume_unmounted', volume: vol.volume, mountPath: vol.mountPath, error: volumeUnmountedMessage(vol.volume, resolved) };
    }
    const realVol = checkVolumeMounted(realTarget.path);
    if (!realVol.ok) {
      return { ok: false, code: 'volume_unmounted', volume: realVol.volume, mountPath: realVol.mountPath, error: volumeUnmountedMessage(realVol.volume, resolved) };
    }
    let st;
    try { st = fs.statSync(resolved); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, empty: false, resolved };
      return { ok: false, code: 'io', error: `读不了这个目录：${(e as Error).message}` };
    }
    if (!st.isDirectory()) {
      return { ok: false, code: 'not_directory', error: `这个路径已存在且不是文件夹：${resolved}` };
    }
    let names;
    try { names = fs.readdirSync(resolved).filter(n => n !== '.DS_Store'); } catch (e) {
      return { ok: false, code: 'io', error: `读不了目录里的内容：${(e as Error).message}` };
    }
    if (names.length > 0) {
      if (kind === 'tmpDir') {
        const okTmp = names.every(n => n === 'agy-resume.command');
        if (!okTmp) {
          return { ok: false, code: 'not_empty', error: `临时目录里已有其他文件（${resolved}），请换一个空目录或新目录。` };
        }
      } else {
        const isDefault = resolved.toLowerCase() === defaultDataDir(resolvedHome).toLowerCase();
        const remaining = names.filter(n => !isIgnorableDataDirEntry(n, { isDefault }));
        if (remaining.length > 0) {
          const marked = hasDataMarker(resolved);
          if (!marked) {
            // 默认目录（新的 ~/.config/pigeon，或者以前的 ~/.pigeon）没有标记时凭 journal.json / dispatch.json 认一次，补上标记
            if (isLegacyDefaultDataDir(resolved, resolvedHome)) {
              try { writeDataMarker(resolved); } catch {}
            } else if (isDefault && readMovedMarker(resolved)) {
              // 默认目录之前搬走留了跳转标记，搬回默认目录时允许
            } else {
              return { ok: false, code: 'not_empty', error: `目标目录不为空且缺少 Pigeon 标记文件（${DATA_MARKER_FILE}）：${resolved}，请选一个空目录或新目录。` };
            }
          }
        }
      }
    }
  }
  return { ok: true, empty: false, resolved };
}

export const expandHome: (p: unknown) => string = p => {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s === '~') return homeDir();
  if (s.startsWith('~/')) return path.join(homeDir(), s.slice(2));
  return path.resolve(s);
};
export const port = () => Number(process.env.PIGEON_PORT || 47321);
// 入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）与全局搬家状态（.pigeon-moving.json）固定留在默认目录（~/.config/pigeon 或 $XDG_CONFIG_HOME/pigeon；
// 旧的 ~/.pigeon 还没迁走时仍是 ~/.pigeon；测试设了 PIGEON_HOME 时走 PIGEON_HOME），不跟着 storage.dataDir 搬走
export const entryDir = () => (process.env.PIGEON_HOME ? path.resolve(expandHome(process.env.PIGEON_HOME)) : activeDefaultDir());
export const movingMarkerFile = () => path.join(entryDir(), MOVING_MARKER_FILE);

export function dataDirState(raw = readSettingsFile().raw): DataDirState {
  if (process.env.PIGEON_HOME) {
    const dir = path.resolve(expandHome(process.env.PIGEON_HOME));
    const vol = checkVolumeMounted(dir);
    return {
      dir,
      configured: '',
      envOverride: true,
      unmounted: !vol.ok,
      volume: vol.volume || '',
      mountPath: vol.mountPath || '',
      error: !vol.ok ? volumeUnmountedMessage(vol.volume, dir) : '',
    };
  }
  const cfg = storageConfig(raw).dataDir;
  let dir = '';
  if (cfg) {
    const v = validateStorageDir(cfg);
    if (v.ok && v.resolved) dir = v.resolved;
  }
  if (!dir) dir = activeDefaultDir();
  const vol = checkVolumeMounted(dir);
  return {
    dir,
    configured: cfg,
    envOverride: false,
    unmounted: !vol.ok,
    volume: vol.volume || '',
    mountPath: vol.mountPath || '',
    error: !vol.ok ? volumeUnmountedMessage(vol.volume, dir) : '',
  };
}

export const pigeonDir = () => dataDirState().dir;

// 写盘前确保数据目录可用（外接盘未挂载直接报错、不建假目录）并写好 .pigeon-data 标记
// 跳转标记只用于“拿着旧路径的进程”，设置明确指向的当前目录不被旧的 .pigeon-moved 带走
export function ensureDataDir(dir = pigeonDir()) {
  const resolved = path.resolve(dir);
  const configured = path.resolve(pigeonDir());
  const target = resolved.toLowerCase() === configured.toLowerCase() ? resolved : followMovedDir(resolved);
  const vol = checkVolumeMounted(target);
  if (!vol.ok) throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, target), { ...vol, dir: target });
  const existed = fs.existsSync(target);
  if (!existed) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    writeDataMarker(target);
    return target;
  }
  if (!hasDataMarker(target)) {
    const tLower = path.resolve(target).toLowerCase();
    const isDefault = tLower === defaultDataDir().toLowerCase() || tLower === activeDefaultDir().toLowerCase();
    let empty = false;
    try { empty = fs.readdirSync(target).filter(n => !isIgnorableDataDirEntry(n, { isDefault })).length === 0; } catch {}
    if (empty || isDefault || isLegacyDefaultDataDir(target)) {
      try { writeDataMarker(target); } catch {}
    }
  }
  return target;
}

export const tmpDir = () => {
  const cfg = storageConfig().tmpDir;
  if (cfg) {
    const v = validateStorageDir(cfg, { kind: 'tmpDir' });
    if (v.ok && v.resolved) return v.resolved;
  }
  return path.join(pigeonDir(), 'tmp');
};
export const codexHome = () => process.env.CODEX_HOME || path.join(homeDir(), '.codex');
export const journalFile = () => path.join(pigeonDir(), 'journal.json');
export const loftsFile = () => path.join(pigeonDir(), 'lofts.json');
export const runsDir = () => path.join(pigeonDir(), 'runs');
// 派活产出的收件箱：<数据目录>/outputs/<任务编号>/
export const outputsDir = () => path.join(pigeonDir(), 'outputs');
export const runningDir = () => path.join(pigeonDir(), 'running');
export const settingsFiles = () => process.env.PIGEON_SETTINGS_FILE
  ? [process.env.PIGEON_SETTINGS_FILE]
  : [windows ? path.join(roaming(), 'Pigeon/settings.json') : path.join(homeDir(), 'Library/Application Support/Pigeon/settings.json')];

export const LOCAL = 'local';
// 经 SSH 直连的设备（remote.mjs）。两台电脑对同一台设备用同一个编号，别的远程设备都是经 Codex 中转的
export const isPeer: (id: unknown) => boolean = id => /^pc-[0-9a-f]{16}$/.test(String(id || ''));
export const LOCAL_NAME = windows ? '这台 Windows 电脑' : '这台 Mac';

/* ---------- 文字 ---------- */
export const sleep: (ms: number) => Promise<void> = ms => new Promise<void>(r => setTimeout(r, ms));
export const oneLine = (s: unknown, n: number) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
// 预览按字符（不是字节）截断，中文一个字算一个
export const clip = (s: unknown, n: number) => {
  const chars = Array.from(String(s || '').replace(/\s+/g, ' ').trim());
  return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('');
};
export const fmtDur: (ms: number) => string = ms => (ms < 60000 ? `${Math.round(ms / 1000)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`);
export const fingerprint: (text: unknown) => string = text => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
export const newBand = () => 'b-' + crypto.randomBytes(5).toString('hex');
export const isBand: (s: unknown) => boolean = s => /^b-[0-9a-f]{10}$/.test(String(s || ''));

export type ParsedArgs = {
  _: string[];
  [key: string]: string | true | string[] | undefined;
};

/* ---------- 参数 ---------- */
// --k v / --k=v / --flag / -n 20 / -- 后面整体算正文。flags 里列的键永远是开关，不吃后面的参数。
export const BOOL_FLAGS = ['wait', 'refresh', 'temp', 'keep', 'json', 'help', 'h', 'all', 'stdin', 'force', 'probe', 'default', 'abandon', 'background', 'passive'];
export function parseArgs(argv: readonly string[], flags: readonly string[] = BOOL_FLAGS): ParsedArgs {
  const out: ParsedArgs = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { const rest = argv.slice(i + 1).join(' '); if (rest) out._.push(rest); break; }
    let k = null;
    if (a.startsWith('--') && a.length > 2) k = a.slice(2);
    else if (/^-[a-zA-Z]$/.test(a)) k = a.slice(1);
    if (k == null) { out._.push(a); continue; }
    const eq = k.indexOf('=');
    if (eq > 0) { out[k.slice(0, eq)] = k.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (flags.includes(k) || next == null || next === '--' || /^--?[a-zA-Z]/.test(next)) out[k] = true;
    else { out[k] = next; i++; }
  }
  return out;
}

export type HubResponse<T = unknown> = { status: number | undefined; json: T | null };

/* ---------- 和应用通信 ---------- */
export function request<T = unknown>(method: string, p: string, body?: unknown, timeout = 600, extraHeaders: http.OutgoingHttpHeaders = {}): Promise<HubResponse<T> | null> {
  return new Promise(resolve => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const headers = { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...extraHeaders };
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method, timeout, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('error', () => resolve(null));
      res.on('aborted', () => resolve(null));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, json: JSON.parse(text) }); } catch { resolve({ status: res.statusCode, json: null }); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    if (data) req.write(data);
    req.end();
  });
}
export const emit = (name: string, ev: object) => request('POST', '/ev', { hook_event_name: name, ts: Date.now(), ...ev }, 500);

export type CodexSettings = {
  preferForImages: boolean; imageMode: 'builtin' | 'api'; imageModel: string;
  imageQuality: 'low' | 'medium' | 'high'; imageAspect: 'square' | 'landscape' | 'portrait';
  imageTransparent: boolean; imageDir: string; imageCopy: boolean;
  showInCodex: boolean; sessionMode: '' | 'keep' | 'temp'; autoOpen: boolean;
  openWhen: '' | 'start' | 'end' | 'never'; routeAll: boolean;
  model: string; effort: string; sandbox: 'auto' | 'read-only' | 'workspace-write';
  timeoutMin: number; maxConcurrent: number; summaryChars: number;
};
export type PostSettings = Required<RelaySettings> & {
  maxHops: number; waitTimeoutMin: number; confirmRemote: boolean; askRelay: boolean;
  crossTimeoutSec: number; pauseMaxMin: number;
};
export type StorageSettings = { dataDir: string; keepDays: number; tmpDir: string };
export type OutputSettings = { keepDays: number; keepRaw: boolean };
export type SecretMode = 'warn' | 'mask' | 'off';
export type AgentAddition = {
  at?: number; by?: string; places?: string[]; changedAt?: number; acpProvider?: string;
};
export type AgentSettings = {
  added?: AgentAddition | null; mcp?: { send?: 'ask' | 'yes' | 'no'; read?: 'off' | 'masked' };
  name?: string; custom?: boolean; cwd?: string; timeoutMin?: number;
  sandbox?: string; mode?: string; attachMcp?: boolean; [key: string]: unknown;
};
export type DeviceSettings = {
  names?: Record<string, string | undefined>; hidden?: string[];
  off?: Record<string, string[] | undefined>;
  models?: Record<string, { model?: string; effort?: string } | undefined>;
  customModels?: Record<string, string[] | undefined>;
};
export type PauseSettings = { all?: boolean; lofts?: Record<string, boolean | undefined> };
export type SnoozeEntry = { at?: number; until?: number; reason?: string };
export type RemoteDevice = { id?: string; host?: string; name?: string; port?: number; os?: 'unix' | 'win' };
export type RemoteSettings = { accept?: 'ask' | 'auto' | 'off'; id?: string; name?: string; devices?: RemoteDevice[] };
export type RawLead = { kind?: string; agent?: string; loft?: string; dev?: string; place?: string };
export type Lead = { agent: string; loft: string; place?: string };
export type DispatchRule = {
  id?: string; when?: string; kw?: string; to?: string; fb?: string;
  ask?: boolean; on?: boolean; mode?: 'suggest' | 'must';
};
export type RawSettings = {
  version?: number; language?: string; codex?: Partial<CodexSettings>; post?: Partial<PostSettings> & { askSplit?: boolean };
  storage?: { dataDir?: unknown; tmpDir?: unknown; keepDays?: unknown };
  outputs?: { keepDays?: unknown; keepRaw?: unknown }; secrets?: { mode?: string };
  dispatch?: { rules?: DispatchRule[]; smart?: boolean; seeded?: number };
  quota?: { show?: 'hover' | 'always'; low?: number };
  devices?: DeviceSettings; paused?: PauseSettings; remote?: RemoteSettings;
  snooze?: Record<string, SnoozeEntry | null | undefined>; connect?: { v?: number };
  agents?: Record<string, AgentSettings | undefined>; lead?: RawLead | null; leads?: (RawLead | null)[];
  [key: string]: unknown;
};
export type SettingsFile = { raw: RawSettings | null; file: string };
export type LoadedSettings = {
  raw: RawSettings; post: PostSettings; codex: CodexSettings; storage: StorageSettings;
  outputs: OutputSettings; secrets: { mode: SecretMode }; source: string; appOnline: boolean;
};
export type SettingsPatchOptions = { moveToken?: string; timeoutMs?: number };
export type SettingsPatchResult = { where: string } & (
  | { ok: true }
  | { ok: false; error: string; uncertain: true; explicitRejection?: never }
  | { ok: false; error: string; explicitRejection: true; uncertain?: never; status?: number }
);

/* ---------- 设置 ---------- */
export const CODEX_DEFAULTS: CodexSettings = {
  preferForImages: true,
  imageMode: 'builtin',
  imageModel: 'gpt-image-2',
  imageQuality: 'medium',
  imageAspect: 'square',
  imageTransparent: false,
  imageDir: '.local/generated', // 相对项目根；复制进项目时放这里
  imageCopy: true, // 跑完把收件箱里的成品复制到项目的 imageDir
  showInCodex: true,
  sessionMode: '', // 'keep' 保留到 Codex 应用 / 'temp' 临时任务；空着时按旧的 showInCodex
  autoOpen: false, // 旧字段：true 等于 openWhen 'end'
  openWhen: '', // 什么时候在 Codex 应用里打开这段对话：'start' 一开始 / 'end' 做完 / 'never' 不打开；空着时按旧的 autoOpen
  routeAll: true, // 直接跑 codex exec 时拦下来，改走包装层（见 route-codex.mjs）
  model: '',
  effort: '',
  sandbox: 'auto',
  timeoutMin: 0, // 0 或没写：按任务类型（见 TIMEOUT_BY_KIND）；写了正数就所有类型都用它
  maxConcurrent: 2,
  summaryChars: 300,
};
// pigeon run 没设超时时按任务类型给的默认分钟数：写代码、审查要读要改的多，常要七八分钟以上；生图和其他是短活
export const TIMEOUT_BY_KIND = { code: 30, review: 30, image: 10, general: 10 };
export type RunKind = keyof typeof TIMEOUT_BY_KIND;
export const timeoutMinFor = (kind: string, codex: { timeoutMin?: unknown } = {}) => {
  const n = Number(codex.timeoutMin);
  return n > 0 ? n : (TIMEOUT_BY_KIND[kind as RunKind] || TIMEOUT_BY_KIND.general);
};
// crossTimeoutSec：跨设备发送等用户确认多少秒；pauseMaxMin：暂停时一条消息最多排多久（插件自己的约定，见 post.mjs）
export const POST_DEFAULTS: PostSettings = { relayThread: '', relayByHost: {}, relayUsed: [], maxHops: 10, waitTimeoutMin: 10, confirmRemote: true, askRelay: true, crossTimeoutSec: 90, pauseMaxMin: 120 };
export const STORAGE_DEFAULTS: StorageSettings = { dataDir: '', keepDays: 7, tmpDir: '' };
// 派活产出（收件箱）：keepDays 留几天，0 不留（复制进项目后就删），-1 永久；keepRaw 连 Codex 缓存里的原图草稿也留一份
export const OUTPUTS_DEFAULTS: OutputSettings = { keepDays: 30, keepRaw: false };
export const SECRETS_MODES: SecretMode[] = ['warn', 'mask', 'off'];

export const clampKeepDays: (v: unknown) => number = v => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(365, n) : STORAGE_DEFAULTS.keepDays;
};
export function storageConfig(raw = readSettingsFile().raw): StorageSettings {
  const s = raw && typeof raw === 'object' && raw.storage && typeof raw.storage === 'object' ? raw.storage : {};
  return {
    dataDir: typeof s.dataDir === 'string' ? s.dataDir.trim() : '',
    keepDays: clampKeepDays(s.keepDays),
    tmpDir: typeof s.tmpDir === 'string' ? s.tmpDir.trim() : '',
  };
}

// imageCopy 关着时 0 视同默认天数：不然图就没了
export function outputsConfig(raw = readSettingsFile().raw): OutputSettings {
  const o = raw && typeof raw === 'object' && raw.outputs && typeof raw.outputs === 'object' ? raw.outputs : {};
  const n = Math.round(Number(o.keepDays));
  let keepDays = o.keepDays == null || o.keepDays === '' || !Number.isFinite(n) ? OUTPUTS_DEFAULTS.keepDays : n < 0 ? -1 : n;
  const imageCopy = !(raw && raw.codex && raw.codex.imageCopy === false);
  if (keepDays === 0 && !imageCopy) keepDays = OUTPUTS_DEFAULTS.keepDays;
  return { keepDays, keepRaw: o.keepRaw === true };
}

export function readSettingsFile(): SettingsFile {
  for (const f of settingsFiles()) {
    try { return { raw: JSON.parse(fs.readFileSync(f, 'utf8')), file: f }; } catch {}
  }
  return { raw: null, file: '' };
}

// 暂停：直接读设置文件（应用写的），不经应用。目标设备被暂停，或者全部暂停，就算暂停。
export function isPaused(loft: string) {
  const p = (readSettingsFile().raw || {}).paused || {};
  return p.all === true || !!(p.lofts && p.lofts[loft] === true);
}

export async function loadSettings(): Promise<LoadedSettings> {
  let raw: RawSettings | null = null, source = '默认值';
  const r = await request<RawSettings>('GET', '/api/settings');
  if (r && r.status === 200 && r.json && typeof r.json === 'object') { raw = r.json; source = 'Pigeon 应用'; }
  else {
    const f = readSettingsFile();
    if (f.raw) { raw = f.raw; source = '设置文件（应用没开）'; }
  }
  const post = { ...POST_DEFAULTS, ...((raw && raw.post) || {}) };
  post.maxHops = Math.max(1, Number(post.maxHops) || POST_DEFAULTS.maxHops);
  post.waitTimeoutMin = Math.max(0.05, Number(post.waitTimeoutMin) || POST_DEFAULTS.waitTimeoutMin);
  post.confirmRemote = post.confirmRemote !== false; // 只有明确写 false 才关
  post.askRelay = post.askRelay !== false;
  post.crossTimeoutSec = Math.max(1, Number(post.crossTimeoutSec) || POST_DEFAULTS.crossTimeoutSec);
  post.pauseMaxMin = Math.max(0.02, Number(post.pauseMaxMin) || POST_DEFAULTS.pauseMaxMin);
  normRelay(post);
  const mode = raw && raw.secrets && raw.secrets.mode;
  const secrets: LoadedSettings['secrets'] = { mode: SECRETS_MODES.includes(mode as SecretMode) ? mode as SecretMode : 'warn' };
  const storage = storageConfig(raw);
  const outputs = outputsConfig(raw);
  const codex = { ...CODEX_DEFAULTS, ...((raw && raw.codex) || {}) };
  codex.imageCopy = codex.imageCopy !== false; // 只有明确写 false 才不复制
  return { codex, post, secrets, storage, outputs, raw: raw || {}, source, appOnline: !!r };
}

const isPlainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function diffObj(a: unknown, b: unknown): unknown {
  if (isPlainObj(a) && isPlainObj(b)) {
    const p: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) { p[k] = null; continue; }
      const d = diffObj(a[k], b[k]);
      if (d !== undefined) p[k] = d;
    }
    return Object.keys(p).length ? p : undefined;
  }
  return JSON.stringify(a) === JSON.stringify(b) ? undefined : b;
}

// 改一处设置。应用开着时算差异走 PATCH（应用负责合并、写文件和广播，避免盖掉并发改动）；没开时直接改设置文件。
function checkStoragePatch(cur: RawSettings, next: RawSettings) {
  const cs = (cur && cur.storage) || {}, ns = (next && next.storage) || {};
  if (typeof ns.dataDir === 'string' && ns.dataDir !== cs.dataDir) {
    const v = validateStorageDir(ns.dataDir, { checkContents: true, kind: 'dataDir' });
    if (!v.ok) return v.error;
  }
  if (typeof ns.tmpDir === 'string' && ns.tmpDir !== cs.tmpDir) {
    const v = validateStorageDir(ns.tmpDir, { checkContents: true, kind: 'tmpDir' });
    if (!v.ok) return v.error;
  }
  return '';
}
function clearMovedMarkerForConfiguredDir(nextDataDir: string) {
  const s = String(nextDataDir || '').trim();
  let target = activeDefaultDir();
  if (s) {
    const v = validateStorageDir(s, { checkContents: false });
    if (v.ok && v.resolved) target = v.resolved;
    else return;
  }
  if (checkVolumeMounted(target).ok) removeMovedMarker(target);
}
export async function patchSettings(mutate: (next: RawSettings) => void, { moveToken = '', timeoutMs }: SettingsPatchOptions = {}): Promise<SettingsPatchResult> {
  const extraHeaders = moveToken ? { 'x-pigeon-move-token': moveToken } : {};
  const r = await request<RawSettings>('GET', '/api/settings');
  if (r && r.status === 200 && r.json && typeof r.json === 'object') {
    const cur = r.json, next = structuredClone(cur);
    mutate(next);
    const err = checkStoragePatch(cur, next);
    if (err) return { ok: false, explicitRejection: true, where: 'Pigeon 应用', error: err };
    const patch = diffObj(cur, next);
    if (!patch) return { ok: true, where: 'Pigeon 应用' };
    const curDataDir = String(cur?.storage?.dataDir || '').trim();
    const nextDataDir = String(next?.storage?.dataDir || '').trim();
    const w = await request<{ error?: string }>('PATCH', '/api/settings', patch, timeoutMs ?? (moveToken ? 5000 : 2000), extraHeaders);
    if (w && w.status === 200) {
      if (curDataDir !== nextDataDir) clearMovedMarkerForConfiguredDir(nextDataDir);
      return { ok: true, where: 'Pigeon 应用' };
    }
    if (!w) {
      return { ok: false, uncertain: true, where: 'Pigeon 应用', error: '保存设置等待应用回复超时' };
    }
    return { ok: false, explicitRejection: true, status: w.status, where: 'Pigeon 应用', error: (w.json && w.json.error) || '应用拒绝保存设置' };
  }
  const files = settingsFiles();
  const target = files[0];
  return withLock(target, async (): Promise<SettingsPatchResult> => {
    // 设置文件坏了就不写：当成空的写回去会把别的设置全冲掉
    const f = readJsonStrict(target);
    if (f.io) return { ok: false, explicitRejection: true, where: target, error: `设置文件这会儿读不了（${f.error}），没有改动。` };
    if (f.bad) return { ok: false, explicitRejection: true, where: target, error: `设置文件读不了（${f.error}），没有改动。请先修好或删掉：${target}` };
    let raw = f.ok && f.data && typeof f.data === 'object' && !Array.isArray(f.data) ? f.data as RawSettings : null;
    if (!raw && f.ok) return { ok: false, explicitRejection: true, where: target, error: `设置文件的内容不对，没有改动：${target}` };
    raw = raw || {};
    const before = structuredClone(raw);
    if (raw.version == null) raw.version = 1;
    mutate(raw);
    const curDataDir = String(before?.storage?.dataDir || '').trim();
    const nextDataDir = String(raw?.storage?.dataDir || '').trim();
    if (moveToken) {
      const m = readMovingMarker();
      const tokenValid = !!(m && m.alive && m.phase === 'saving_settings' && m.token === moveToken);
      if (!tokenValid) {
        return { ok: false, explicitRejection: true, where: target, error: '搬家提交令牌已失效或阶段不匹配，已拒绝修改设置。' };
      }
    } else if (curDataDir !== nextDataDir) {
      const m = readMovingMarker();
      if (m) {
        return {
          ok: false,
          explicitRejection: true,
          where: target,
          error: m.alive
            ? '数据目录正在搬家中，不能同时修改 storage.dataDir。'
            : '上次数据目录搬家未完成且尚未恢复，请先恢复或运行 pigeon data move --abandon 后再修改 storage.dataDir。',
        };
      }
    }
    const err = checkStoragePatch(before, raw);
    if (err) return { ok: false, explicitRejection: true, where: target, error: err };
    writeJsonAtomic(target, raw);
    if (curDataDir !== nextDataDir) clearMovedMarkerForConfiguredDir(nextDataDir);
    return { ok: true, where: target };
  });
}

export function writeJsonAtomic(file: string, obj: unknown) {
  const dir = path.dirname(file);
  const vol = checkVolumeMounted(dir);
  if (!vol.ok) throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  replaceTextFile(file, tmp, JSON.stringify(obj, null, 2), { sync: true });
}

// 只有打开临时文件后才负责清理。写入、同步、关闭或替换失败都保留原错。
export function replaceTextFile(file: string, tmp: string, text: string | Uint8Array, { sync = false } = {}) {
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    try {
      fs.writeFileSync(fd, Buffer.from(text));
      if (sync) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    replaceFile(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}
export function readJson(file: string | URL, fallback?: unknown): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export type MovePhase = 'preparing' | 'moving' | 'rolling_back' | 'saving_settings'
  | 'verifying_settings' | 'updating_configs' | 'writing_stubs' | 'committed';
export type MoveMarker = {
  version: number; pid: number; pidStartAt: number; host: string; token: string; logFile: string;
  startedAt: number; updatedAt: number; from: string; to: string; settingValue: string;
  phase: MovePhase; total: number; done: number; current: string; createdTarget: boolean;
  kind?: 'default_migrate'; entriesOnly?: boolean; movedTarget?: string; writtenEntries?: string[];
  stopped?: boolean; lastError?: string; moved?: string[];
};
export type MovingMarker = Partial<MoveMarker> & {
  alive: boolean; file: string; mtimeMs: number; corrupt?: boolean; ioError?: boolean; error?: string;
};
export type MoveLog = {
  hasPlan: boolean; missing: boolean; noLogFile?: boolean; badLines: number; error?: string;
  planned: string[]; done: string[]; unmatchedBegin: string[];
};
export type MoveLogEntry = { op: 'plan'; files: string[] } | { op: 'begin' | 'done'; rel: string };
export type MoveManifest = { ok: boolean; files: string[]; errors: string[] };
export type MoveConflict = { rel: string; kept: string; backup: string };
export type ConfigMigration = { from: string; to: string; dataDir: string };
type ConfigLocation = { kind: 'mcp' | 'hooks'; agent: string; place: string; file: string };
export type ConfigMigrationResult = {
  updated: (ConfigLocation & { change: string })[];
  errors: (ConfigLocation & { error: string })[];
};
export type DefaultMigrateConfigHook = (paths: ConfigMigration) => ConfigMigrationResult;
export type RecoveryOptions = { quiet?: boolean; waitForLock?: boolean };
export type MoveWaitOptions = { maxWaitMs?: number; stepMs?: number };
export type RecoveryResult = {
  errors: string[]; conflicts: MoveConflict[]; from?: string; to?: string; rolledBack?: number;
  active?: boolean; busy?: boolean; blocked?: boolean; alreadyRecovered?: boolean;
  entriesOnly?: boolean; configsUpdated?: ConfigMigrationResult | null;
} & (
  | { recovered: false; action?: 'blocked_io' | 'blocked_commit' | 'blocked' }
  | { recovered: true; action?: 'cleaned_corrupt' | 'completed_default_migrate' | 'completed_commit' | 'cleaned_missing_target' }
  | { recovered: boolean; action: 'rolled_back_manifest' | 'rolled_back' }
);

/* ---------- 全局搬家标记与崩溃恢复 ---------- */
// 放在 entryDir()/.pigeon-moving.json（固定位置，不跟着数据目录搬走）。
// 记着 { version, pid, host, token, startedAt, updatedAt, from, to, settingValue, phase, total, done, moved, current, createdTarget }。
// 任何写数据目录的命令先看它：进程还活着就等（有上限）或拒绝；进程已经不在了就自动把半路搬的文件搬回旧目录（或补完已提交的收尾），并清掉留下的锁。
function readMovingMarkerAt(f: string): MovingMarker | null {
  let st;
  try { st = fs.lstatSync(f); } catch (e) {
    if (e && ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR')) return null;
    return { corrupt: true, ioError: true, alive: true, file: f, mtimeMs: Date.now(), error: (e as Error)?.message || String(e) };
  }
  if (!st.isFile()) return null;
  let text = '';
  try { text = fs.readFileSync(f, 'utf8'); } catch (e) {
    if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { corrupt: true, ioError: true, alive: true, file: f, mtimeMs: st.mtimeMs, error: (e as Error)?.message || String(e) };
  }
  let data: Partial<MoveMarker> | null = null;
  try { data = JSON.parse(text); } catch {
    return { corrupt: true, alive: (Date.now() - st.mtimeMs) < 5000, file: f, mtimeMs: st.mtimeMs };
  }
  if (!data || typeof data !== 'object') {
    return { corrupt: true, alive: (Date.now() - st.mtimeMs) < 5000, file: f, mtimeMs: st.mtimeMs };
  }
  const sameHost = isSameHost(data.host);
  let alive = false;
  if (data.stopped === true) {
    alive = false;
  } else if (sameHost) {
    const pid = Number(data.pid);
    const startedAt = Number(data.startedAt) || 0;
    const updatedAt = Number(data.updatedAt) || 0;
    const boot = bootTimeMs();
    const beforeBoot = (startedAt > 0 && startedAt < boot - 2000) || (!startedAt && updatedAt > 0 && updatedAt < boot - 2000);
    if (!beforeBoot && pidAlive(pid)) {
      const actualStart = procStartTimeMs(pid);
      if (actualStart > 0) {
        const recordedStart = Number(data.pidStartAt) || 0;
        if (recordedStart > 0 && Math.abs(actualStart - recordedStart) > 5000) {
          alive = false;
        } else if (startedAt > 0 && actualStart > startedAt + 5000) {
          alive = false;
        } else {
          alive = true;
        }
      } else {
        // 拿不准是死是活时按活处理，绝不误触发恢复
        alive = true;
      }
    }
  } else {
    alive = (Date.now() - (Number(data.updatedAt) || st.mtimeMs)) < 300000;
  }
  return { ...data, alive, file: f, mtimeMs: st.mtimeMs };
}

// 标记在入口目录里；默认目录正从 ~/.pigeon 迁到 ~/.config/pigeon 的前后，新旧两个位置都看一眼
export function readMovingMarker(): MovingMarker | null {
  const primary = movingMarkerFile();
  const first = readMovingMarkerAt(primary);
  if (first || process.env.PIGEON_HOME) return first;
  for (const dir of [defaultDataDir(), legacyDefaultDir()]) {
    const alt = path.join(dir, MOVING_MARKER_FILE);
    if (path.resolve(alt).toLowerCase() === path.resolve(primary).toLowerCase()) continue;
    const m = readMovingMarkerAt(alt);
    if (m) return m;
  }
  return null;
}

export function safeMovingLogPath(entryRoot: string, logFile: unknown) {
  const name = String(logFile || '').trim();
  if (!name || path.basename(name) !== name || !/^\.pigeon-moving-[a-z0-9]+\.log$/.test(name)) return '';
  return path.join(entryRoot, name);
}

export function removeMovingMarkerIfToken(file: string, expectedToken: string | undefined, { logFile = '' } = {}) {
  try {
    const cur = readJson(file, null) as { token?: unknown; logFile?: unknown } | null;
    if (!cur || typeof cur !== 'object') return false;
    if (String(cur.token || '') !== String(expectedToken || '')) return false;
    const lf = safeMovingLogPath(path.dirname(file), logFile || cur.logFile);
    fs.rmSync(file, { force: true });
    if (lf) { try { fs.rmSync(lf, { force: true }); } catch {} }
    return true;
  } catch {
    return false;
  }
}

export function readMovingLog(entryRoot: string, logFile?: string): MoveLog {
  if (!logFile) return { hasPlan: false, missing: true, noLogFile: true, badLines: 0, planned: [], done: [], unmatchedBegin: [] };
  const full = safeMovingLogPath(entryRoot, logFile);
  if (!full) return { hasPlan: false, missing: true, badLines: 0, planned: [], done: [], unmatchedBegin: [], error: '搬家日志路径无效' };
  let text = '';
  try { text = fs.readFileSync(full, 'utf8'); } catch (e) {
    return { hasPlan: false, missing: true, badLines: 0, planned: [], done: [], unmatchedBegin: [], error: (e as Error).message };
  }
  let hasPlan = false;
  let badLines = 0;
  const planned: string[] = [];
  const done: string[] = [];
  const doneSet = new Set<string>();
  const begun: string[] = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let obj: { op?: unknown; files?: unknown[]; rel?: unknown } | null;
    try { obj = JSON.parse(s); } catch { badLines++; continue; }
    if (!obj || typeof obj !== 'object') { badLines++; continue; }
    if (obj.op === 'plan' && Array.isArray(obj.files) && obj.files.every(x => typeof x === 'string' && x)) {
      hasPlan = true;
      for (const rel of obj.files as string[]) planned.push(rel);
    } else if (obj.op === 'begin' && typeof obj.rel === 'string' && obj.rel) {
      begun.push(obj.rel);
    } else if (obj.op === 'done' && typeof obj.rel === 'string' && obj.rel) {
      done.push(obj.rel);
      doneSet.add(obj.rel);
    }
  }
  const unmatchedBegin = begun.filter(rel => !doneSet.has(rel));
  return { hasPlan, missing: false, badLines, planned, done, unmatchedBegin };
}

export function collectManifestFiles(rootDir: string): MoveManifest {
  const files: string[] = [];
  const errors: string[] = [];
  let topNames;
  try {
    topNames = fs.readdirSync(rootDir);
  } catch (e) {
    return { ok: false, files: [], errors: [`无法扫描目录（${rootDir}）：${(e as Error).message}`] };
  }
  const entrySet = new Set(PIGEON_ENTRIES);
  const roots = topNames.filter(n => entrySet.has(n) || isPigeonBackupFile(n));
  const walk: (rel: string) => void = rel => {
    const full = path.join(rootDir, rel);
    let st;
    try { st = fs.lstatSync(full); } catch (e) {
      if (e && (e as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`${rel}: ${(e as Error).message}`);
      return;
    }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      let names;
      try { names = fs.readdirSync(full); } catch (e) {
        errors.push(`${rel}: ${(e as Error).message}`);
        return;
      }
      for (const n of names) walk(path.join(rel, n));
      return;
    }
    files.push(rel);
  };
  for (const name of roots) walk(name);
  return { ok: errors.length === 0, files, errors };
}

function pathExistsLstat(p: string) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function checkDirAccessible(dir: string, label: string): { ok: true } | { ok: false; error: string } {
  const vol = checkVolumeMounted(dir);
  if (!vol.ok) return { ok: false, error: volumeUnmountedMessage(vol.volume, dir) };
  let st;
  try { st = fs.statSync(dir); } catch (e) {
    return { ok: false, error: `${label}目录无法访问（${dir}）：${(e as Error).message}` };
  }
  if (!st.isDirectory()) return { ok: false, error: `${label}路径不是文件夹：${dir}` };
  try { fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK); } catch (e) {
    return { ok: false, error: `${label}目录不可读写（${dir}）：${(e as Error).message}` };
  }
  return { ok: true };
}

function uniqueConflictBackupPath(src: string) {
  const stamp = `${Date.now()}-${process.pid}`;
  let cand = `${src}.pigeon-conflict-${stamp}`;
  for (let i = 1; pathExistsLstat(cand); i++) {
    cand = `${src}.pigeon-conflict-${stamp}-${i}`;
  }
  return cand;
}

function moveFileSimpleSync(src: string, dst: string) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  try {
    fs.renameSync(src, dst);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dst);
      fs.unlinkSync(src);
    } else {
      const tmp = `${dst}.${process.pid}.pigeon-move-tmp`;
      fs.copyFileSync(src, tmp);
      try { fs.chmodSync(tmp, st.mode & 0o777); } catch {}
      fs.renameSync(tmp, dst);
      fs.unlinkSync(src);
    }
  }
}

export function pruneEmptyDirs(dir: string) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (!st.isDirectory() || st.isSymbolicLink()) return;
  for (const name of fs.readdirSync(dir)) pruneEmptyDirs(path.join(dir, name));
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {}
}

export function cleanDeadLocksInDir(dir: string, deadPid: number) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const base of ['journal.json.lock', 'lofts.json.lock', 'running.lock']) {
    const lock = path.join(dir, base);
    try {
      const o = readOwner(lock);
      if (!o || (isSameHost(o.host) && (o.pid === deadPid || !pidAlive(o.pid)))) {
        fs.rmSync(lock, { recursive: true, force: true });
      }
    } catch {}
  }
}

function cleanPartialMoveTemps(dstCur: string) {
  try {
    const dir = path.dirname(dstCur);
    if (!fs.existsSync(dir)) return;
    const prefix = path.basename(dstCur) + '.';
    for (const n of fs.readdirSync(dir)) {
      if (n.startsWith(prefix) && n.endsWith('.pigeon-move-tmp')) {
        fs.rmSync(path.join(dir, n), { force: true });
      }
    }
  } catch {}
}

// 迁默认目录时“改别人配置里的路径”那一步在 storage.mjs（要用台账），由它登记到这里，免得互相引用；
// 没登记（只引了 common.mjs 的小脚本）时恢复照样补完别的，旧路径上的转发脚本保证配置不断
let defaultMigrateConfigHook: DefaultMigrateConfigHook | null = null;
export function setDefaultMigrateConfigHook(fn: DefaultMigrateConfigHook | null) { defaultMigrateConfigHook = typeof fn === 'function' ? fn : null; }

// 发现上次搬家进程中途死掉时的自动恢复：
// - 互斥认领：先拿 .pigeon-moving.json.recover.lock，再重读标记确认仍需恢复；删标记前核对 token，绝不误删新搬家标记。
// - 可达性前置检查：需要搬回文件时先确认新旧目录都已挂载且可读写，够不着则保留标记、报清楚错、什么都不动。
// - 完整搬回：已搬清单 + 追加日志 + current（目标在、源不在的半路改名文件）一并搬回；两边都有同名文件时绝不删除，改名留底并报告。
// - 未完全成功时保留标记，由 waitIfStorageMoving 抛 StorageMovingError 阻止写入。
export function recoverInterruptedMoveSync({ quiet = false, waitForLock = true }: RecoveryOptions = {}): RecoveryResult {
  const initial = readMovingMarker();
  if (!initial || initial.alive) return { recovered: false, active: !!initial, errors: [], conflicts: [] };
  const lockBase = initial.file + '.recover';
  try {
    return withLockSync(lockBase, (): RecoveryResult => {
      const m = readMovingMarker();
      if (!m) return { recovered: true, alreadyRecovered: true, rolledBack: 0, errors: [], conflicts: [] };
      if (m.alive) return { recovered: false, active: true, errors: [], conflicts: [] };
      const f = m.file;
      if (m.corrupt) {
        if (m.ioError) {
          return { recovered: false, blocked: true, action: 'blocked_io', rolledBack: 0, errors: [m.error || '无法读取搬家标记'], conflicts: [] };
        }
        try {
          const st = fs.lstatSync(f);
          if (st.mtimeMs === m.mtimeMs) fs.rmSync(f, { force: true });
        } catch {}
        return { recovered: true, action: 'cleaned_corrupt', rolledBack: 0, errors: [], conflicts: [] };
      }
      const from = m.from ? path.resolve(m.from) : '';
      const to = m.to ? path.resolve(m.to) : '';
      const deadPid = Number(m.pid) || 0;
      // 默认目录从 ~/.pigeon 迁到 ~/.config/pigeon 的那一次（kind: 'default_migrate'）：
      // 数据搬完、开始改别人的配置（updating_configs）以后就只往前补完，不再往回搬——新位置的入口脚本已经可能被别的应用的配置指着了
      const isDefaultMigrate = m.kind === 'default_migrate';
      const curConfigured = storageConfig().dataDir;
      const curResolved = curConfigured ? (validateStorageDir(curConfigured).resolved || '') : defaultDataDir();
      const committed = m.phase === 'committed'
        || (isDefaultMigrate && (m.phase === 'updating_configs' || m.phase === 'writing_stubs'))
        || (!isDefaultMigrate && to && curResolved && path.resolve(curResolved) === to && (m.phase === 'saving_settings' || m.phase === 'verifying_settings'));

      if (committed && to) {
        const toCheck = checkDirAccessible(to, '新数据');
        if (!toCheck.ok) {
          if (!quiet) process.stderr.write(`Pigeon 发现上次搬家已写完设置但新目录暂不可访问，保留恢复标记：${toCheck.error}\n`);
          return { recovered: false, blocked: true, action: 'blocked_commit', errors: [toCheck.error], conflicts: [], from, to };
        }
        if (!m.entriesOnly) {
          try { writeDataMarker(to); } catch {}
          try { removeMovedMarker(to); } catch {}
        }
        let configsUpdated = null;
        if (isDefaultMigrate && m.phase === 'updating_configs' && defaultMigrateConfigHook) {
          // 改别人的配置那一步没做完：补做一遍（已经改好的不会再动）
          try { configsUpdated = defaultMigrateConfigHook({ from, to, dataDir: m.movedTarget || to }); } catch {}
        }
        if (from && checkVolumeMounted(from).ok && fs.existsSync(from)) {
          if (isDefaultMigrate) {
            for (const name of ENTRY_SCRIPTS) {
              try { writeForwardingStub(path.join(from, name), path.join(to, name)); } catch {}
            }
            try { fs.rmSync(path.join(from, DSH_PATCH_FILE), { force: true }); } catch {}
          }
          try { writeMovedMarker(from, m.movedTarget || to); } catch {}
          if (isDefaultMigrate && !m.entriesOnly) {
            try { fs.rmSync(path.join(from, DATA_MARKER_FILE), { force: true }); } catch {}
            for (const name of [...PIGEON_ENTRIES, 'running']) {
              const sub = path.join(from, name);
              if (pathExistsLstat(sub)) pruneEmptyDirs(sub);
            }
          }
          cleanDeadLocksInDir(from, deadPid);
        }
        cleanDeadLocksInDir(to, deadPid);
        removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
        if (!quiet) {
          process.stderr.write(isDefaultMigrate
            ? `${t('cli.storage.migrate.recovered', { dir: tildePath(to) })}\n`
            : `Pigeon 发现上次搬家已写完设置但未收尾，已自动补全收尾并清理残留锁。\n`);
        }
        return {
          recovered: true,
          action: isDefaultMigrate ? 'completed_default_migrate' : 'completed_commit',
          ...(isDefaultMigrate ? { entriesOnly: !!m.entriesOnly, configsUpdated } : {}),
          rolledBack: 0, errors: [], conflicts: [], from, to,
        };
      }

      // 汇总需要检查搬回的所有候选相对路径（兼容 inline moved/current + 追加写日志 plan/begin/done）
      const log = readMovingLog(path.dirname(f), m.logFile);
      const candOrdered: string[] = [];
      const candSeen = new Set<string>();
      const addCand: (rel: unknown) => void = rel => {
        const s = String(rel || '').trim();
        if (!s || candSeen.has(s)) return;
        candSeen.add(s);
        candOrdered.push(s);
      };
      if (Array.isArray(m.moved)) for (const rel of m.moved) addCand(rel);
      for (const rel of log.done) addCand(rel);
      for (const rel of log.unmatchedBegin) addCand(rel);
      if (m.current) addCand(m.current);
      for (const rel of log.planned) addCand(rel);

      const activeMovePhase = (['moving', 'saving_settings', 'verifying_settings', 'rolling_back'] as (MovePhase | undefined)[]).includes(m.phase);
      const hasLegacyInline = !m.logFile && ((Array.isArray(m.moved) && (m.moved.length > 0 || (Number(m.total) || 0) === 0)) || !!m.current);
      const planMissing = activeMovePhase && !log.hasPlan && !hasLegacyInline;
      const mayHaveMoved = candOrdered.length > 0 || activeMovePhase;

      // 恢复之前先确认新旧目录都够得着；
      // 新目录不存在而它所在的卷挂着：里面不可能有文件，直接清掉标记照旧目录继续
      if (from && to && mayHaveMoved) {
        const fromCheck = checkDirAccessible(from, '旧数据');
        if (!fromCheck.ok) {
          if (!quiet) process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${fromCheck.error}；已保留恢复标记，未改动任何文件。\n`);
          return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [fromCheck.error], conflicts: [], from, to };
        }
        const toVol = checkVolumeMounted(to);
        if (!toVol.ok) {
          const msg = volumeUnmountedMessage(toVol.volume, to);
          if (!quiet) process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${msg}；已保留恢复标记，未改动任何文件。\n`);
          return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [msg], conflicts: [], from, to };
        }
        let toMissing = false;
        try { fs.lstatSync(to); } catch (e) { if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') toMissing = true; }
        if (toMissing) {
          cleanDeadLocksInDir(from, deadPid);
          removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
          if (!quiet) process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但新目录已不存在（${to}），已清理搬家标记并继续使用旧目录。\n`);
          return { recovered: true, action: 'cleaned_missing_target', rolledBack: 0, errors: [], conflicts: [], from, to };
        }
        const toCheck = checkDirAccessible(to, '新数据');
        if (!toCheck.ok) {
          if (!quiet) process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${toCheck.error}；已保留恢复标记，未改动任何文件。\n`);
          return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [toCheck.error], conflicts: [], from, to };
        }
      }

      let rolledBack = 0;
      const errors: string[] = [];
      const conflicts: MoveConflict[] = [];

      if (from && to) {
        // 先清理跨盘拷贝残余的 .pigeon-move-tmp 临时文件（绝不删真正的文件本身）
        const inFlight = [m.current, ...log.unmatchedBegin].filter(Boolean) as string[];
        for (const rel of inFlight) {
          const srcCur = path.join(from, rel);
          const dstCur = path.join(to, rel);
          if (pathExistsLstat(srcCur)) cleanPartialMoveTemps(dstCur);
        }

        const knownFromRecord = new Set(candOrdered);
        if (planMissing) {
          // 读不到完整计划时不猜：照搬家清单扫描新目录里“目标在、源不在”的项并搬回；做不到就保留标记报错
          const scan = collectManifestFiles(to);
          if (scan.errors.length > 0) {
            errors.push(...scan.errors);
          }
          for (const rel of scan.files) addCand(rel);
        }

        for (let i = candOrdered.length - 1; i >= 0; i--) {
          const rel = candOrdered[i];
          const src = path.join(from, rel);
          const dst = path.join(to, rel);
          if (!pathExistsLstat(dst)) continue;
          if (pathExistsLstat(src)) {
            if (planMissing && !knownFromRecord.has(rel)) {
              errors.push(`${rel}（搬家计划缺失或损坏，且新旧目录均有同名文件，无法自动判断）`);
              continue;
            }
            // 两边都有同名文件：绝不删除任何一份，把目标侧副本改名留底到旧目录旁边并报告
            const backup = uniqueConflictBackupPath(src);
            try {
              moveFileSimpleSync(dst, backup);
              conflicts.push({ rel, kept: src, backup });
            } catch (e) {
              errors.push(`${rel}（留底失败）: ${(e as Error).message}`);
            }
            continue;
          }
          try {
            moveFileSimpleSync(dst, src);
            rolledBack++;
          } catch (e) {
            errors.push(`${rel}: ${(e as Error).message}`);
          }
        }

        if (errors.length === 0) {
          for (const rel of candOrdered) {
            const top = String(rel || '').split(path.sep)[0];
            if (top) pruneEmptyDirs(path.join(to, top));
          }
          // 迁默认目录时先写到新位置的入口脚本：没迁成就拿掉（这时还没有哪份配置指着它们）
          if (isDefaultMigrate && Array.isArray(m.writtenEntries)) {
            for (const name of m.writtenEntries) {
              if (!ENTRY_SCRIPTS.includes(name)) continue;
              try { fs.rmSync(path.join(to, name), { force: true }); } catch {}
            }
          }
          if (m.createdTarget) {
            try {
              const rest = fs.readdirSync(to).filter(n => n !== '.DS_Store' && n !== DATA_MARKER_FILE);
              if (rest.length === 0) {
                fs.rmSync(path.join(to, DATA_MARKER_FILE), { force: true });
                if (fs.readdirSync(to).length === 0) fs.rmdirSync(to);
              }
            } catch {}
          }
          cleanDeadLocksInDir(from, deadPid);
          cleanDeadLocksInDir(to, deadPid);
        }
      }

      if (errors.length === 0) {
        removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
      }
      if (!quiet) {
        if (conflicts.length > 0) {
          for (const c of conflicts) {
            process.stderr.write(`Pigeon 恢复提示：新旧目录都有 ${c.rel}，未删除任何一份，已将新目录副本改名留底至 ${c.backup}\n`);
          }
        }
        if (errors.length === 0) {
          process.stderr.write(`Pigeon 发现上次数据目录搬家未完成（进程已退出），已自动搬回 ${rolledBack} 个文件并清理残留锁。\n`);
        } else {
          process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，自动搬回 ${rolledBack} 个文件，仍有部分未能搬回（标记已保留）：${errors.join('; ')}\n`);
        }
      }
      return { recovered: errors.length === 0, action: planMissing ? 'rolled_back_manifest' : 'rolled_back', rolledBack, errors, conflicts, from, to };
    }, { tries: waitForLock ? LOCK_TRIES : 0 });
  } catch (e) {
    if (e instanceof LockBusy) return { recovered: false, busy: true, active: true, errors: [], conflicts: [] };
    return { recovered: false, errors: [(e as Error).message], conflicts: [] };
  }
}

function defaultMoveWaitMs(override?: number) {
  if (override != null) return override;
  const envVal = Number(process.env.PIGEON_MOVE_WAIT_MS);
  return Number.isFinite(envVal) && envVal > 0 ? envVal : 15000;
}

export async function waitIfStorageMoving({ maxWaitMs, stepMs = 50 }: MoveWaitOptions = {}) {
  const deadline = Date.now() + defaultMoveWaitMs(maxWaitMs);
  for (;;) {
    const m = readMovingMarker();
    if (!m) return;
    if (!m.alive) {
      const rec = recoverInterruptedMoveSync({ waitForLock: false });
      if (rec.recovered) continue;
      if (rec.busy) {
        if (Date.now() >= deadline) {
          throw new StorageMovingError('正在恢复上次中断的数据目录搬家，等待超时，本次写入已取消。');
        }
        await sleep(stepMs);
        continue;
      }
      throw new StorageMovingError(`上次数据目录搬家未完成且无法自动恢复（${(rec.errors || []).join('; ') || '请检查新旧目录'}）。请检查新旧目录后重试，或运行 pigeon data move --abandon 放弃上次搬家（不会删除数据文件）。本次写入已取消。`);
    }
    if (Date.now() >= deadline) {
      throw new StorageMovingError(`数据目录正在搬家（PID ${m.pid}），等待超时，本次写入已取消。`);
    }
    await sleep(stepMs);
  }
}

export function waitIfStorageMovingSync({ maxWaitMs, stepMs = 50 }: MoveWaitOptions = {}) {
  const deadline = Date.now() + defaultMoveWaitMs(maxWaitMs);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const m = readMovingMarker();
    if (!m) return;
    if (!m.alive) {
      const rec = recoverInterruptedMoveSync({ waitForLock: false });
      if (rec.recovered) continue;
      if (rec.busy) {
        if (Date.now() >= deadline) {
          throw new StorageMovingError('正在恢复上次中断的数据目录搬家，等待超时，本次写入已取消。');
        }
        Atomics.wait(nap, 0, 0, stepMs);
        continue;
      }
      throw new StorageMovingError(`上次数据目录搬家未完成且无法自动恢复（${(rec.errors || []).join('; ') || '请检查新旧目录'}）。请检查新旧目录后重试，或运行 pigeon data move --abandon 放弃上次搬家（不会删除数据文件）。本次写入已取消。`);
    }
    if (Date.now() >= deadline) {
      throw new StorageMovingError(`数据目录正在搬家（PID ${m.pid}），等待超时，本次写入已取消。`);
    }
    Atomics.wait(nap, 0, 0, stepMs);
  }
}

export type LockOwner = { pid: number; host: string; token: string; at: number };
export type LockOptions = { tries?: number };

/* ---------- 文件锁 ---------- */
// 目录锁 <file>.lock，里面的 owner 记着谁拿着：{ pid, host, token, at }。
// 拿锁：先在旁边的临时目录里写好 owner，再整个改名成 <file>.lock。改名是原子的，
// 所以锁目录一出现就带着 owner，不会有“建好了还没写 pid”的空窗，也不会两个人都以为拿到了。
// 抢锁：只抢死掉的——同一台机器上 pid 不在了；或者锁放了超过 2 分钟（临界区本来只有几毫秒，
// 这么久多半是 pid 被别的进程复用了，或者是别的机器的锁；正在搬家的活进程持有的锁除外）；没有 owner 的（旧版本留下的）超过 10 秒。
// 放锁：只删 token 是自己这一次的锁。
const LOCK_STALE_MS = 120000;
const readOwner: (dir: string) => Partial<LockOwner> | null = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner'), 'utf8')); } catch { return null; } };
function ownerDead(dir: string, o: Partial<LockOwner> | null) {
  let age = 0;
  try { age = Date.now() - fs.statSync(dir).mtimeMs; } catch { return false; }
  if (!o) return age > 10000;
  if (isSameHost(o.host) && !pidAlive(o.pid)) return true;
  if (age > LOCK_STALE_MS) {
    // 正在跨盘搬大目录时进程还活着且就是当前搬家进程，不能误判超时抢锁
    const m = readMovingMarker();
    if (m && m.alive && Number(m.pid) === Number(o.pid)) return false;
    return true;
  }
  return false;
}
const tmpName: (lock: string) => string = lock => `${lock}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
function tryLock(lock: string) {
  const attemptAcquire = () => {
    const token = crypto.randomBytes(8).toString('hex'), tmp = tmpName(lock);
    fs.mkdirSync(tmp);
    try {
      fs.writeFileSync(path.join(tmp, 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: Date.now() }));
      // 改名到已经存在、里面有东西的目录会失败：说明刚被别人拿走了
      try { fs.renameSync(tmp, lock); return token; } catch (e) { if (!(['EEXIST', 'ENOTEMPTY', 'EPERM'] as (string | undefined)[]).includes((e as NodeJS.ErrnoException).code)) throw e; }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    return '';
  };
  if (!fs.existsSync(lock)) {
    const token = attemptAcquire();
    if (token) return token;
  }
  const o = readOwner(lock);
  if (ownerDead(lock, o)) {
    // 挪走再看：挪走的确实是刚才判死的那把才删；挪错了（这期间别人刚拿到）就放回去
    const gone = tmpName(lock) + '.stale';
    let cleaned = false;
    try {
      fs.renameSync(lock, gone);
      const g = readOwner(gone);
      if ((g && o && g.token === o.token) || (!g && !o)) {
        fs.rmSync(gone, { recursive: true, force: true });
        cleaned = true;
      }
      // 挪错了：放回去；放不回去（又有人刚拿到）也不能删——那可能是别人正在用的锁，改名留在一边，不再参与判断
      else { try { fs.renameSync(gone, lock); } catch { try { fs.renameSync(gone, gone + '.orphan'); } catch {} } }
    } catch {}
    if (cleaned && !fs.existsSync(lock)) {
      const token = attemptAcquire();
      if (token) return token;
    }
  }
  return '';
}
function unlock(lock: string, token: string) {
  const o = readOwner(lock);
  if (!o || o.token !== token) return;
  // 先整个改名挪走再删。原地删是先删里面的文件再删目录，中间别人可能刚好拿到锁，会报错或删掉别人的
  const gone = tmpName(lock);
  try { replaceFile(lock, gone); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') fs.rmSync(lock, { recursive: true, force: true });
    return;
  }
  try { fs.rmSync(gone, { recursive: true, force: true }); } catch {}
}
const LOCK_TRIES = 400, LOCK_STEP = 25;
const busyMsg: (lock: string) => string = lock => '文件被别的 Pigeon 进程占用太久，没能写入：' + lock;
// 等锁超时单独认得出来：调用方只把这一种当成“过会儿再试”，磁盘满、没权限这类照样报出来
export class LockBusy extends Error {}

export async function withLock<T>(file: string, fn: () => T | PromiseLike<T>): Promise<T> {
  const dir = path.dirname(file);
  const vol = checkVolumeMounted(dir);
  if (!vol.ok) throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
  const lock = file + '.lock';
  fs.mkdirSync(dir, { recursive: true });
  let token = '';
  for (let i = 0; !(token = tryLock(lock)); i++) { if (i > LOCK_TRIES) throw new LockBusy(busyMsg(lock)); await sleep(LOCK_STEP); }
  try { return await fn(); } finally { unlock(lock, token); }
}
// 同步版：等锁时用 Atomics.wait 停住整个事件循环（最多约 10 秒）。只在没有子进程输出要接、没有定时器要跑的地方用
export function withLockSync<T>(file: string, fn: () => T, { tries = LOCK_TRIES }: LockOptions = {}): T {
  const dir = path.dirname(file);
  const vol = checkVolumeMounted(dir);
  if (!vol.ok) throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
  const lock = file + '.lock';
  fs.mkdirSync(dir, { recursive: true });
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let token = '';
  for (let i = 0; !(token = tryLock(lock)); i++) { if (i >= tries) throw new LockBusy(busyMsg(lock)); Atomics.wait(nap, 0, 0, LOCK_STEP); }
  try { return fn(); } finally { unlock(lock, token); }
}

export type JsonReadResult =
  | { ok: true; data: unknown; missing?: never; bad?: never; io?: never; error?: never }
  | { ok: false; missing: true; bad?: never; io?: never; error?: never }
  | { ok: false; missing?: never; bad: true; io?: never; error: string }
  | { ok: false; missing?: never; bad?: never; io: true; error: string };

// 读 JSON 文件，分清“没有”“坏了”和“这会儿读不了”：{ ok, data, missing, bad, io }
// 只有内容不是 JSON 才算坏（bad）；权限、磁盘这类读错误（io）不能当成坏文件去改名重置
export function readJsonStrict(file: string): JsonReadResult {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: false, missing: true } : { ok: false, io: true, error: (e as Error).message }; }
  try { return { ok: true, data: JSON.parse(text) }; } catch (e) { return { ok: false, bad: true, error: (e as Error).message }; }
}
// 坏掉的文件改名留底，返回留底的路径
export function backupBad(file: string) {
  const to = `${file}.bad-${Date.now()}`;
  try { fs.renameSync(file, to); return to; } catch { return ''; }
}

/* ---------- Codex ---------- */
export function codexBin(env = process.env): string | null {
  if (windows) return findCommand('codex')?.command || null;
  const dirs: (s?: string) => string[] = s => (s || '').split(path.delimiter).filter(d => path.isAbsolute(d));
  const apps = env.PIGEON_APPS_DIRS == null ? ['/Applications', path.join(HOME,'Applications')] : dirs(env.PIGEON_APPS_DIRS);
  const bins = env.PIGEON_BIN_DIRS == null ?
    ['/opt/homebrew/bin','/usr/local/bin',path.join(HOME,'.local/bin'),...dirs(env.PATH)] : dirs(env.PIGEON_BIN_DIRS);
  const candidates = [env.PIGEON_CODEX_BIN];
  for (const app of ['ChatGPT.app','Codex.app']) for (const dir of apps) {
    const cli = path.join(dir, app, 'Contents/Resources/codex-cli');
    candidates.push(path.join(cli,'bin/codex'), path.join(cli,'CodexCLI.app/Contents/MacOS/codex'));
  }
  candidates.push(...bins.map(dir => path.join(dir,'codex')));
  for (const file of candidates) {
    if (!file || !path.isAbsolute(file)) continue;
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {}
  }
  return null;
}

// Codex 桌面应用开着没有。本机的 Codex 在 ChatGPT.app 里，也可能是单独的 Codex.app。
export function codexAppRunning() {
  if (windows) return false;
  if (process.env.PIGEON_APP_RUNNING === '1') return true;
  if (process.env.PIGEON_APP_RUNNING === '0') return false;
  try {
    execFileSync('pgrep', ['-f', '(ChatGPT|Codex)\\.app/Contents/MacOS/(ChatGPT|Codex)$'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

export function pidAlive(pid: unknown) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    if (e && (e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    // EPERM（如沙箱拒绝发信号）等拿不准是死是活时按进程存在处理，再交由启动时间比对排除复用的 PID
    return true;
  }
}

export type Sender = { agent: string; loft: string; session: string; title: string; cwd?: string };
export type SenderIdentity = Partial<Pick<Sender, 'agent' | 'loft' | 'session'>>;
export type DispatchContext = { viaMcp?: boolean; place?: string; source?: string };
export type DispatchPermission = 'direct' | 'ask' | 'no';
export type ClaudePlaceStatus = Pick<PlaceStatus, 'disabled' | 'installed' | 'configured'>;
export type Delegation = { parent_id: string; chain: string; count: number }
  | { parent_id?: never; chain?: never; count?: never };
type ParentTask = {
  band?: string; id?: string; thread?: string; to?: SenderIdentity; chain?: string; count?: number;
};

const SENDER_AGENTS: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'cursor',
  deepseek: 'deepseek',
  dsh: 'deepseek',
  antigravity: 'antigravity',
  agy: 'antigravity',
  you: 'you',
};
// 认得的还有 catalog.mjs 里描述过的几家（gemini、windsurf……）和自己接的 x-<名字>
export function normalizeAgentName(v: unknown) {
  const s = String(v || '').trim().toLowerCase();
  return Object.hasOwn(SENDER_AGENTS, s) ? SENDER_AGENTS[s] : canonId(s);
}

// 与 Swift 的 Dispatch.Roster 同步。迁移后移除的客户端即使还没退出，也不保留指挥权限。
export function disabledAgent(raw: RawSettings | null | undefined, agent: string, loft = LOCAL) {
  if (raw?.devices?.hidden?.includes?.(loft) || raw?.devices?.off?.[loft]?.includes?.(agent)) return true;
  if (isPeer(loft)) return false; // 能不能接由那台电脑决定，派之前握手时核对
  if (loft !== LOCAL) return agent === 'minimax' || isAcp(agent);
  const entry = raw?.agents?.[agent];
  return (raw?.connect?.v! >= 1 || Object.hasOwn(entry || {}, 'added')) && !entry?.added;
}

// connect 也依赖 common，等同步鉴权时再取它的单位置检查，避免初始化循环和整表登录探测。
const require: (id: './connect.mjs') => { placeStatus: typeof placeStatus } = createRequire(import.meta.url);
export function claudeSenderAvailable(added: AgentAddition | null | undefined, place: string, status?: ClaudePlaceStatus) {
  if (place !== 'plugin' && place !== 'desktop') return false;
  if (!added) return true; // 旧手工入口，移除和未添加由 disabledAgent 判断
  if (Array.isArray(added.places) && !added.places.includes(place)) return false;
  if (!status) {
    const family = familyOf('claude')!;
    status = require('./connect.mjs').placeStatus(family, family.places.find(p => p.id === place)!);
  }
  if (status.disabled) return false;
  // 用户亲自添加或修订过的位置可以手工使用。未修订的迁移项需要本位置的证据。
  if (added.by !== 'migrated' || (Number.isFinite(added.changedAt) && added.changedAt! > 0)) return true;
  return place === 'plugin' ? status.installed === true : status.configured === true;
}

// 仅接收的位置不能沿用指挥或 MCP 的派活权限。Claude 未指定位置的旧指挥指向插件。
function receiveOnly(raw: RawSettings | null | undefined, agent: string, place = '', loft = LOCAL) {
  if (agent === 'minimax' || agent === 'opencode') return true;
  const places = raw?.agents?.[agent]?.added?.places;
  if (agent === 'claude') {
    const sender = place || 'plugin';
    return !claudeSenderAvailable(loft === LOCAL ? raw?.agents?.claude?.added : null, sender);
  }
  if (agent === 'copilot') {
    if (place && place !== 'config' && place !== 'cli-mcp') return true;
    if (!Array.isArray(places)) return false;
    const senders: string[] = places.filter(p => p === 'config' || p === 'cli-mcp');
    return place ? !senders.includes(place) : !senders.length;
  }
  return isAcp(agent) && Array.isArray(places) && !places.includes('config');
}

// 指挥列表：只要设置里存在 leads 这个键就以它为准（格式不对或非数组不再退回旧的 lead，格式不对的项丢掉）；
// 没有 leads 键时才从旧的 settings.lead 迁移（kind === 'you' 迁成空数组）。
// 设置里既没有 leads 也没有 lead 时返回空数组：默认不凭空多出一个免确认的指挥。
export function leadsFromSettings(raw: RawSettings | null | undefined): Lead[] {
  if (raw && typeof raw === 'object' && Object.hasOwn(raw, 'leads')) {
    if (!Array.isArray(raw.leads)) return [];
    const seen = new Set<string>(), out: Lead[] = [];
    for (const x of raw.leads) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
      const agent = normalizeAgentName(x.agent);
      const loftRaw = typeof x.loft === 'string' ? x.loft.trim() : typeof x.dev === 'string' ? x.dev.trim() : '';
      const loft = loftRaw || LOCAL;
      const place = typeof x.place === 'string' ? x.place.trim() : '';
      const k = `${agent}@${loft}:${place}`;
      if (!agent || agent === 'you' || seen.has(k) || disabledAgent(raw, agent, loft) || receiveOnly(raw, agent, place, loft)) continue;
      seen.add(k);
      out.push(place ? { agent, loft, place } : { agent, loft });
    }
    return out;
  }
  const lead = raw && raw.lead;
  if (lead && typeof lead === 'object' && !Array.isArray(lead)) {
    if (lead.kind === 'you') return [];
    const agent = normalizeAgentName(lead.agent || '');
    const place = typeof lead.place === 'string' ? lead.place.trim() : '';
    if (!agent || agent === 'you') return [];
    const loftRaw = typeof lead.loft === 'string' ? lead.loft.trim() : typeof lead.dev === 'string' ? lead.dev.trim() : '';
    const loft = loftRaw || LOCAL;
    if (disabledAgent(raw, agent, loft) || receiveOnly(raw, agent, place, loft)) return [];
    return [place ? { agent, loft, place } : { agent, loft }];
  }
  return [];
}
// 判某个发件人是不是明确勾选的指挥：
// - 经 MCP 来且身份只来自握手自报（handshake / unknown）一律不算
// - 指挥项带了 place 时必须匹配接入位置；claude 有插件和桌面应用两处，没写 place: 'desktop' 时经 MCP 连的 Claude 桌面应用不算免确认的指挥
export function isLeadAgent(raw: RawSettings | null | undefined, agent: string, loft = LOCAL, { viaMcp = false, place = '', source = '' }: DispatchContext = {}) {
  const a = normalizeAgentName(agent);
  if (!a || a === 'you') return false;
  if (a === 'claude' && place && place !== (viaMcp ? 'desktop' : 'plugin')) return false;
  if (a === 'copilot' && receiveOnly(raw, a, place)) return false;
  if (viaMcp && source !== 'config') return false;
  return leadsFromSettings(raw).some(l => {
    if (l.agent !== a || (l.loft && l.loft !== loft)) return false;
    if (a === 'claude') return (l.place || 'plugin') === (place || (!viaMcp ? 'plugin' : ''));
    if (l.place) return !!place && l.place === place;
    return true;
  });
}

// 身份和派活许可分开判断。旧的 Claude 插件没有指挥设置时仍然能用。
export function dispatchPermission(from: SenderIdentity | null | undefined, raw: RawSettings | null | undefined, { viaMcp = process.env.PIGEON_VIA_MCP === '1',
  source = process.env.PIGEON_FROM_SOURCE || '', place = process.env.PIGEON_FROM_PLACE || '' }: DispatchContext = {}): DispatchPermission {
  const a = from?.agent;
  // 别的电脑经 SSH 派来的：只看这台的接收设置，那边报来的身份不能换来免确认
  if (isPeer(from?.loft)) {
    if (raw?.devices?.hidden?.includes?.(from!.loft!)) return 'no';
    const policy = raw?.remote?.accept;
    if (policy === 'ask') return 'ask';
    return policy === 'auto' ? 'direct' : 'no';
  }
  if (!viaMcp && (!a || a === 'you')) return 'direct';
  if (!a || a === 'unknown' || a === 'you') return 'ask';
  if (a === 'claude' && place && place !== (viaMcp ? 'desktop' : 'plugin')) return 'no';
  const senderPlace = a === 'claude' && !place ? (viaMcp ? 'desktop' : 'plugin') : place;
  if (receiveOnly(raw, a, senderPlace) || disabledAgent(raw, a)) return 'no';
  const send = raw?.agents?.[a]?.mcp?.send;
  if (send !== undefined && !['ask', 'yes', 'no'].includes(send)) return 'no';
  if (!viaMcp && a === 'claude' && !raw?.connect?.v && !raw?.lead && !Object.hasOwn(raw || {}, 'leads')) return 'direct';
  if (isLeadAgent(raw, a, LOCAL, { viaMcp, place, source })) return 'direct';
  if (send === 'no') return 'no';
  // 自报名字和环境里的身份都不足以取得 MCP 的免确认权限。
  if (viaMcp && source !== 'config') return 'ask';
  if (raw?.post?.askRelay === false || (viaMcp && send === 'yes')) return 'direct';
  return 'ask';
}

export function isRelayFrom(from: SenderIdentity | null | undefined, raw: RawSettings | null | undefined) {
  return dispatchPermission(from, raw) !== 'direct';
}

// 先认配置里写明的 MCP 客户端，再认实际执行命令的进程。指挥名单不参与署名。
export function sender(env = process.env): Sender {
  const fixed = normalizeAgentName(env.PIGEON_FROM_AGENT);
  const viaMcp = env.PIGEON_VIA_MCP === '1';
  const worker = normalizeAgentName(env.PIGEON_WORKER_AGENT);
  const codex = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  const agent = viaMcp ? (fixed && fixed !== 'you' ? fixed : 'unknown')
    : fixed || worker || (codex ? 'codex' : env.CLAUDE_CODE_SESSION_ID ? 'claude' : 'you');
  if (agent === 'you') return { loft: LOCAL, agent, session: '', title: '' };
  const native = agent === 'codex' ? codex : agent === 'claude' && !viaMcp ? env.CLAUDE_CODE_SESSION_ID : '';
  // 只有 Pigeon 启动的同类工作进程能从自己的上游恢复会话。调用参数不参与署名。
  const upstream = worker === agent && workerTaskId(env);
  const session = (fixed && env.PIGEON_FROM_SESSION) || native ||
    (upstream && delegationParent(upstream, agent, LOCAL)?.target.session) || '';
  return { loft: LOCAL, agent, session, title: env.PIGEON_FROM_TITLE || '', cwd: env.PIGEON_FROM_CWD || process.cwd() };
}

// 看护进程有时直接启动收件工具（如 mmx），不能等到 childAgentEnv 才隔离。
// 按用途列举，避免把新增的会话、凭据、脚本加载选项或 PIGEON_* 权限默认交给下游。
const sharedEnv = [
  'HOME', 'PATH', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'TERM', 'TZ',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'NO_COLOR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'GIT_CEILING_DIRECTORIES', 'GIT_TERMINAL_PROMPT',
  'PIGEON_HOME', 'PIGEON_SETTINGS_FILE', 'PIGEON_PORT', 'PIGEON_SYSTEM_LANGS', 'PIGEON_NO_WAKE',
  'PIGEON_APP_RUNNING', 'PIGEON_POLL_MS', 'PIGEON_BIN_DIRS', 'PIGEON_APPS_DIRS',
  // 接活后仍可经 Pigeon 转派，查找工具时也要遵守原来的路径及显式禁用（空串）。
  'PIGEON_CODEX_BIN', 'PIGEON_DSH_BIN', 'PIGEON_AGY_BIN', 'PIGEON_AGY_AGENTAPI',
  'PIGEON_CLAUDE_BIN', 'PIGEON_MMX_BIN',
];
const receiverConfig: Record<string, string[]> = {
  codex: ['CODEX_HOME'],
  deepseek: ['DSH_HOME'],
  antigravity: ['PIGEON_AGY_HOME', 'PIGEON_AGY_CLI_HOME'],
  cursor: ['CURSOR_CONFIG_DIR'],
  gemini: ['GEMINI_CLI_HOME', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION'],
  copilot: ['COPILOT_HOME', 'GH_CONFIG_DIR'],
  opencode: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR'],
  cline: ['CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH'],
  qwen: ['QWEN_HOME', 'QWEN_INSTALL_ROOT', 'QWEN_INSTALL_BIN_DIR', 'QWEN_INSTALL_LIB_DIR'],
  kilo: ['KILO_CONFIG', 'KILO_CONFIG_DIR'],
};
// 终端可以用本家环境变量登录。MCP 客户端注入的密钥和端点不能覆盖收件方自己的登录。
const terminalLogin: Record<string, string[]> = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'],
  deepseek: ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL'],
  minimax: ['MINIMAX_API_KEY', 'MINIMAX_BASE_URL'],
  cursor: ['CURSOR_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS'],
  copilot: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
  opencode: ['OPENCODE_API_KEY'],
  cline: ['CLINE_API_KEY', 'CLINE_PROVIDER', 'CLINE_MODEL'],
  qwen: ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'DASHSCOPE_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  kilo: ['KILO_API_KEY'],
};

export function receiverEnv(agent: string | undefined, env = process.env, platform = process.platform): NodeJS.ProcessEnv {
  // Windows 键名不分大小写，统一后只给 spawn 一份 Path。Unix 的两种代理拼写可同时存在。
  const source = platform === 'win32'
    ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])) : env;
  const keys = [...sharedEnv];
  if (Object.hasOwn(receiverConfig, agent!)) keys.push(...receiverConfig[agent!]);
  if (source.PIGEON_VIA_MCP !== '1' && Object.hasOwn(terminalLogin, agent!)) keys.push(...terminalLogin[agent!]);
  const next: NodeJS.ProcessEnv = {};
  for (const k of keys) if (Object.hasOwn(source, k) && source[k] !== undefined) next[k] = source[k];
  return Object.assign(next, pigeonPathOverrides(next, platform));
}

// MCP 发件命令和收件工具都可能切换项目目录。相对地址在切换前固定，避免读写另一份设置或任务记录。
export function pigeonPathOverrides(env = process.env, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const next: Partial<Pick<NodeJS.ProcessEnv, 'PIGEON_HOME' | 'PIGEON_SETTINGS_FILE'>> = {};
  const home = env.PIGEON_HOME?.trim();
  if (home && home !== '~' && !home.startsWith('~/') && !paths.isAbsolute(home)) next.PIGEON_HOME = paths.resolve(home);
  if (env.PIGEON_SETTINGS_FILE && !paths.isAbsolute(env.PIGEON_SETTINGS_FILE)) {
    next.PIGEON_SETTINGS_FILE = paths.resolve(env.PIGEON_SETTINGS_FILE);
  }
  return next;
}

export function watcherEnv(agent?: string, env = process.env) {
  // 已投递的队列只跟踪 Codex 的本地记录，不需要登录。Cursor 看护还要复查 Grok 安装。
  const next = receiverEnv(agent, env);
  if (!agent && env.CODEX_HOME !== undefined) next.CODEX_HOME = env.CODEX_HOME;
  if (agent === 'cursor' && env.GROK_HOME !== undefined) next.GROK_HOME = env.GROK_HOME;
  // 经 SSH 派到别的电脑时，看护进程只跑 ssh。代理的套接字地址不是密钥
  if (agent === 'ssh') for (const k of ['SSH_AUTH_SOCK', 'PIGEON_SSH_BIN']) if (env[k] !== undefined) next[k] = env[k];
  if (agent === 'deepseek' && env.PIGEON_MCP_SCRIPT !== undefined) next.PIGEON_MCP_SCRIPT = env.PIGEON_MCP_SCRIPT;
  return next;
}

// 只有能继续转派的收件进程才写入本次身份和唯一上游编号。
export function childAgentEnv(agent: string, id: string, env = process.env) {
  const next = receiverEnv(agent, env);
  next.PIGEON_WORKER_AGENT = agent;
  next[isBand(id) ? 'PIGEON_BAND' : 'PIGEON_TASK_ID'] = id;
  return next;
}

const workerTaskId: (env: NodeJS.ProcessEnv) => string | undefined = env => env.PIGEON_BAND || env.PIGEON_TASK_ID;

function delegationParent(id: string, agent: string, loft?: string) {
  let parent: ParentTask | null | undefined, target: SenderIdentity | undefined;
  if (isBand(id)) {
    parent = (readJson(journalFile(), null) as { notes?: ParentTask[] } | null)?.notes?.find(n => n.band === id);
    target = parent?.to;
  } else if (/^pg-[a-z0-9]{6,24}$/.test(id)) {
    parent = readJson(path.join(runsDir(), id + '.meta.json'), null) as ParentTask | null;
    if (parent?.id === id) target = { agent: 'codex', loft: LOCAL, session: parent.thread };
  }
  if (target && target.agent === agent && target.loft === loft) return { parent, target };
}

// 父编号只用于连任务链。没有两端会话可比对时，只认工作进程自己的上游。
export function delegationContext(from: SenderIdentity | null | undefined, id = workerTaskId(process.env)): Delegation {
  if (!id || !from?.agent || from.agent === 'you' || from.agent === 'unknown') return {};
  const link = delegationParent(id, from.agent, from.loft);
  if (!link) return {};
  const { parent, target } = link;
  if (target.session && from.session && target.session !== from.session) return {};
  if ((!target.session || !from.session) &&
      (id !== workerTaskId(process.env) || normalizeAgentName(process.env.PIGEON_WORKER_AGENT) !== from.agent)) return {};
  return { parent_id: id, chain: parent!.chain || id, count: (Number(parent!.count) || 1) + 1 };
}
