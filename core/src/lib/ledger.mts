// 台账：Pigeon 每一次改别的应用的文件，都先存一份原文、再记一笔。
//
// 放在数据目录的 changes/ 里（默认 ~/.config/pigeon/changes/）统一管，不在别人的目录里留东西：
//   <id>.json    这一笔：哪个文件、什么时候、为什么、Pigeon 加了还是去掉了哪一项、改之前和改之后的指纹
//   <id>.before  改之前的原文（文件原来不存在就没有这个）
//   <id>.after   改之后的原文（改完文件没了就没有这个）
// 一笔一个文件：应用（Swift，Codex 事件回调）和命令行同时写也不会互相盖掉。应用那边的写法见 mac/Sources/Pigeon/Ledger.swift。
//
// 还原一笔：
// - 文件从那以后没被动过（和 .after 一样）：整份换回 .before，逐字节一样，原来没有的文件删掉；
// - 动过（你自己后来改了，或者 Pigeon 又改了）：只撤掉 Pigeon 那一项（加的去掉、去掉的加回来），别的照现在的样子留着；
// - 0.5.0 之前留下的 .pigeon-bak（第一次用台账时挪进来）不知道当时改了什么，只能整份换回，要你确认（force）。
// 还原本身也是一次改动，照样记一笔。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pigeonDir, readMovingMarker, waitIfStorageMovingSync, ensureDataDir, getSelfMoveBypass, withLockSync } from './common.mjs';
import { jsonAdd, jsonRemove, jsonFind, jsonSetString, tomlAdd, tomlRemove, tomlFind, tomlSetString, jsonUpdateHookCommands } from './cfgedit.mjs';
import { familyOf, tilde } from './catalog.mjs';
import { replaceFile } from './windows.mjs';
import { t } from './i18n.mjs';

export type ConfigPreview = { text: string | null; revision: string };
export type ChangeValue = { command?: string | string[]; script?: string; args?: string[]; [key: string]: unknown };
export type ChangeMetadata = {
  agent?: string; place?: string; op?: string; effect?: string; kind?: string; why?: string;
  container?: string[]; table?: string[]; name?: string; value?: ChangeValue; prevValue?: ChangeValue;
  restores?: string; created?: { file?: boolean; container?: boolean; levels?: number; noEol?: boolean };
};
export type ChangeSnapshot = { exists: boolean | null; sha: string; size: number; mode?: number | null };
export type ChangeEntry = ChangeMetadata & {
  v: number; id: string; at: number; file: string; real: string; by: string;
  before: ChangeSnapshot; after: ChangeSnapshot; restoredBy?: string; restoredAt?: number;
};
export type DiskChange = Partial<Omit<ChangeEntry, 'before' | 'after'>> & {
  before?: Partial<ChangeSnapshot>; after?: Partial<ChangeSnapshot>;
  now?: 'same' | 'changed' | 'gone' | 'unknown';
};
export type ConfigMutation = (text: string | null, source: { real: string; beforeSha: string }) => string | Buffer | null;
export type WriteResult = { changed: false; entry: null } | { changed: true; entry: ChangeEntry };
export type WriteTracked = (file: string, meta: ChangeMetadata, mutate: ConfigMutation) => WriteResult;
export type ReadPreview = (file: string) => ConfigPreview;
export type PreviewAction<T> = (read: ReadPreview, write: WriteTracked, recheck: (except?: string) => void) => T;
export type RestoreMethod = 'whole' | 'surgical' | 'nothing';
type RestoreFailure = { ok: false; error: string; needForce?: boolean };
export type RestoreResult = RestoreFailure | { ok: true; how: RestoreMethod; note: string; entry: ChangeEntry | null };
export type DiffLine = { t: ' ' | '+' | '-' | '…'; s: string };
type Stat = fs.BigIntStats | null;
type HookGroup = { hooks?: { command?: unknown }[] };
type HookFile = { hooks?: Record<string, (HookGroup | null)[]> };

// 默认目录迁走的那一下（storage.mjs 的 migrateExternalConfigPaths）：全局搬家标记是迁移自己的，不能等它；
// 这时台账直接记到迁完后的数据目录（bypass.dataDir），别的时候都按现在的数据目录来
export const changesDir = () => path.join(getSelfMoveBypass()?.dataDir || pigeonDir(), 'changes');
function ensureChangesDir(checked = false) {
  const bypass = getSelfMoveBypass();
  if (!bypass?.dataDir) {
    // 已确认的添加持有配置锁。搬家可能也要写配置，遇上时直接退出，交给下一次请求。
    if (checked) {
      if (readMovingMarker()) throw new Error('Pigeon 数据目录正在搬家，请稍后重试。');
    } else waitIfStorageMovingSync();
  }
  const root = bypass?.dataDir || ensureDataDir(pigeonDir());
  const dir = path.join(root, 'changes');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
const MAX_ENTRIES = 300;

export const sha: (buf: string | Buffer | null) => string = buf => (buf == null ? '' : crypto.createHash('sha256').update(buf).digest('hex'));
const readBuf: (f: string) => Buffer | null = f => { try { return fs.readFileSync(f); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
// 是链接就跟到它指向的文件：链接本身留着，改的是原文件
export function realOf(file: string) {
  try { return fs.realpathSync(file); } catch {}
  // 文件还不存在：上级目录换成真实路径（/var → /private/var 这种）
  try { return path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); } catch { return file; }
}
const lstat: (f: string) => Stat = f => { try { return fs.lstatSync(f, { bigint: true }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
const sameFile = (a: Stat, b: Stat) => a?.dev === b?.dev && a?.ino === b?.ino;
const sameRevision = (a: Stat, b: Stat) => sameFile(a, b) && a?.mode === b?.mode &&
  a?.size === b?.size && a?.mtimeNs === b?.mtimeNs && a?.ctimeNs === b?.ctimeNs;
const sameBytes = (a: Buffer | null, b: Buffer | null) => a === b || (a != null && b != null && a.equals(b));
const configConflict: (file: string) => Error & { code: string } = file => Object.assign(new Error(`配置文件已被其他操作修改，请重新检查后重试：${tilde(file)}`), { code: 'PIGEON_CONFIG_CHANGED' });

// 写入用严格的解析：不存在的路径也要归到实际目录，悬空链接仍指向原目标。
function configRealPath(file: string, links = 0): string {
  if (links > 40) throw new Error(`配置文件的符号链接层级过多：${tilde(file)}`);
  try { return fs.realpathSync(file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const parent = configRealPath(path.dirname(file), links);
  const target = path.join(parent, path.basename(file));
  if (!lstat(target)?.isSymbolicLink()) return target;
  const link = fs.readlinkSync(target);
  return configRealPath(path.isAbsolute(link) ? link : parent + path.sep + link, links + 1);
}

function configLockPath(real: string) {
  // 锁随本机用户和真实路径固定，数据目录搬家时仍能互斥，也不用在客户端的目录里建锁。
  const cache = process.platform === 'darwin' ? 'Library/Caches' : '.cache';
  return path.join(os.homedir(), cache, 'pigeon', 'config-locks', sha(real));
}

function withConfigLock<T>(file: string, fn: (absolute: string, real: string) => T): T {
  const absolute = path.resolve(file), real = configRealPath(absolute);
  return withLockSync(configLockPath(real), () => {
    if (configRealPath(absolute) !== real) throw configConflict(file);
    return fn(absolute, real);
  });
}

function readConfig(file: string) {
  const st = lstat(file);
  if (!st) return { data: null, st: null };
  if (!st.isFile()) throw new Error(`配置路径不是普通文件：${tilde(file)}`);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!sameRevision(st, fs.fstatSync(fd, { bigint: true }))) throw configConflict(file);
    const data = fs.readFileSync(fd);
    if (!sameRevision(st, lstat(file))) throw configConflict(file);
    return { data, st };
  } finally { fs.closeSync(fd); }
}

function verifyConfigPath(file: string, real: string, dir: Stat) {
  const parent = path.dirname(real);
  if (configRealPath(file) !== real || configRealPath(parent) !== parent || !sameFile(dir, lstat(parent))) {
    throw configConflict(file);
  }
}

function configRevision(file: string, real: string, dir: Stat, st: Stat, beforeSha: string) {
  const identity = st ? [dir?.dev, dir?.ino, st.dev, st.ino, st.mode, st.mtimeNs, st.ctimeNs] : [];
  return sha(JSON.stringify([file, real, beforeSha, ...identity.map(n => n?.toString() ?? null)]));
}

function readConfigPreview(absolute: string, real: string): ConfigPreview {
  const dir = lstat(path.dirname(real));
  const { data, st } = readConfig(real);
  verifyConfigPath(absolute, real, dir);
  if (!sameRevision(st, lstat(real))) throw configConflict(absolute);
  return { text: data?.toString('utf8') ?? null, revision: configRevision(absolute, real, dir, st, sha(data)) };
}

export function configPreview(file: string) {
  const absolute = path.resolve(file);
  return readConfigPreview(absolute, configRealPath(absolute));
}

// 全部路径先上锁，再预览。逐个落盘时仍核对刚在锁内读到的版本。
export function withConfigPreviews<T>(files: string[], fn: PreviewAction<T>): T {
  const targets = new Map(files.map(file => {
    const absolute = path.resolve(file);
    return [absolute, configRealPath(absolute)];
  }));
  const seen = new Set<string>();
  for (const real of targets.values()) {
    if (seen.has(real)) throw configConflict(real);
    seen.add(real);
  }
  const reals = [...seen].sort();
  const revisions = new Map<string, string>(), pending = new Set(targets.keys());
  const read: ReadPreview = file => {
    const absolute = path.resolve(file);
    const snapshot = readConfigPreview(absolute, targets.get(absolute)!);
    revisions.set(absolute, snapshot.revision);
    return snapshot;
  };
  const recheck = (except?: string) => {
    for (const absolute of pending) {
      if (absolute === except) continue;
      try {
        if (readConfigPreview(absolute, targets.get(absolute)!).revision === revisions.get(absolute)) continue;
      } catch {}
      throw configConflict(absolute);
    }
  };
  const write: WriteTracked = (file, meta, mutate) => {
    const absolute = path.resolve(file), expected = revisions.get(absolute);
    if (!expected) throw configConflict(absolute);
    const result = writeTrackedLocked(absolute, targets.get(absolute)!, meta, mutate, expected, () => recheck(absolute));
    pending.delete(absolute);
    return result;
  };
  const lock: (i: number) => T = i => i === reals.length ? fn(read, write, recheck) : withLockSync(configLockPath(reals[i]), () => lock(i + 1));
  return lock(0);
}
const stamp = (t = new Date()) => {
  const p: (n: number) => string = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
};
const newId = () => `${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
const isId: (id: unknown) => boolean = id => /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(String(id || ''));

function discard(file?: string) {
  if (file) { try { fs.unlinkSync(file); } catch {} }
}

function stageFile(target: string, data: string | Buffer, mode: number) {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.pigeon-tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fchmodSync(fd, mode);
  } catch (e) {
    discard(tmp);
    throw e;
  } finally { fs.closeSync(fd); }
  return tmp;
}

function writeAtomic(target: string, data: string | Buffer, mode: number) {
  const tmp = stageFile(target, data, mode);
  try { replaceFile(tmp, target); } finally { discard(tmp); }
}

function saveEntry(e: DiskChange) {
  const dir = ensureChangesDir();
  writeAtomic(path.join(dir, `${e.id}.json`), JSON.stringify(e, null, 2), 0o600);
}
export function loadEntry(id: string): DiskChange | null {
  if (!isId(id)) return null;
  try {
    const e: DiskChange | null = JSON.parse(fs.readFileSync(path.join(changesDir(), `${id}.json`), 'utf8'));
    if (e?.id !== id || typeof e.real !== 'string' || !path.isAbsolute(e.real) || typeof e.before?.exists !== 'boolean') return null;
    if (e.op !== 'legacy' && typeof e.after?.exists !== 'boolean') return null;
    return e;
  } catch { return null; }
}
const blob = (id: string, which: 'before' | 'after') => readBuf(path.join(changesDir(), `${id}.${which}`));

/**
 * 改一个别人的文件并记一笔。mutate(当前原文字符串或 null) 返回新原文（字符串或 Buffer），null 表示删掉文件。
 * meta：{ agent, place, why, op, effect, kind, container, table, name, value, by, restores }
 * 返回 { changed, entry }；内容没变就不写、不记。
 */
export function writeTracked(file: string, meta: ChangeMetadata, mutate: ConfigMutation): WriteResult {
  migrateLegacy();
  return withConfigLock(file, (absolute, real) => writeTrackedLocked(absolute, real, meta, mutate));
}

function writeTrackedLocked(file: string, real: string, meta: ChangeMetadata, mutate: ConfigMutation, expectedRevision?: string, verifyOtherFiles?: () => void): WriteResult {
  const parent = path.dirname(real);
  let dir = lstat(parent);
  const { data: before, st } = readConfig(real);
  const text = before?.toString('utf8') ?? null;
  const beforeSha = sha(before);
  if (expectedRevision) {
    verifyConfigPath(file, real, dir);
    if (configRevision(file, real, dir, st, beforeSha) !== expectedRevision) throw configConflict(file);
  }
  const next0 = mutate(text, { real, beforeSha });
  let next = before;
  if (next0 !== text) next = next0 == null ? null : Buffer.from(Buffer.isBuffer(next0) ? next0 : String(next0));
  const verifyPath = () => verifyConfigPath(file, real, dir);
  const verifyBefore = () => {
    const current = readConfig(real);
    verifyPath();
    if (!sameRevision(st, current.st) || !sameBytes(before, current.data) || !sameRevision(st, lstat(real))) throw configConflict(file);
  };
  if (sameBytes(before, next)) {
    verifyOtherFiles?.();
    verifyBefore();
    return { changed: false, entry: null };
  }

  const id = newId(), mode = st ? Number(st.mode & 0o777n) : null;
  const base = path.join(ensureChangesDir(!!expectedRevision), id);
  const record = base + '.json', beforeFile = base + '.before', afterFile = base + '.after';
  const entry: ChangeEntry = {
    v: 1, id, at: Date.now(), file: tilde(file), real, by: process.env.PIGEON_CHANGE_BY || 'cli',
    agent: meta.agent || '', place: meta.place || '', why: meta.why || '', op: meta.op || 'edit', effect: meta.effect || '',
    kind: meta.kind || '', ...(meta.container ? { container: meta.container } : {}), ...(meta.table ? { table: meta.table } : {}),
    ...(meta.name ? { name: meta.name } : {}), ...(meta.value !== undefined ? { value: meta.value } : {}),
    ...(meta.prevValue !== undefined ? { prevValue: meta.prevValue } : {}),
    ...(meta.restores ? { restores: meta.restores } : {}), ...(meta.created ? { created: meta.created } : {}),
    before: { exists: before != null, sha: beforeSha, size: before ? before.length : 0, mode },
    after: { exists: next != null, sha: sha(next), size: next ? next.length : 0 },
  };
  let tmp, pending, published = false;
  try {
    if (before != null) writeAtomic(beforeFile, before, 0o600);
    if (next != null) writeAtomic(afterFile, next, 0o600);
    pending = stageFile(record, JSON.stringify(entry, null, 2), 0o600);
    verifyBefore();
    if (!dir) {
      fs.mkdirSync(parent, { recursive: true });
      dir = lstat(parent);
      verifyPath();
    }
    if (next != null) tmp = stageFile(real, next, mode ?? 0o600);
    const expected = tmp ? lstat(tmp) : null;
    verifyOtherFiles?.();
    verifyBefore();
    try {
      if (next == null) fs.unlinkSync(real);
      else if (st) replaceFile(tmp!, real);
      else fs.linkSync(tmp!, real); // 新建使用独占落盘，期间出现的配置不会被覆盖。
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST' || (e as NodeJS.ErrnoException).code === 'ENOENT') throw configConflict(file);
      throw e;
    }
    const current = readConfig(real);
    verifyPath();
    if (!sameFile(expected, current.st) || expected?.mode !== current.st?.mode ||
      !sameBytes(next, current.data) || !sameRevision(current.st, lstat(real))) throw configConflict(file);
    replaceFile(pending, record);
    published = true;
  } finally {
    discard(tmp);
    discard(pending);
    if (!published) {
      if (before != null) discard(beforeFile);
      if (next != null) discard(afterFile);
    }
  }
  try { prune(); } catch {} // 台账已提交，清理旧记录失败可以留待下次。
  return { changed: true, entry };
}

/* ---------- 0.5.0 之前的 .pigeon-bak：挪进台账 ---------- */
// 哪些文件旁边可能有旧备份：由调用方（connect.mjs）告诉这里，免得互相引用
let legacyFiles: () => string[] = () => [];
export const setLegacyFiles: (fn: () => string[]) => void = fn => { legacyFiles = fn; };
export function migrateLegacy() {
  let n = 0;
  for (const f of legacyFiles()) {
    const real = realOf(f), bak = real + '.pigeon-bak';
    let buf, st;
    try { buf = fs.readFileSync(bak); st = fs.statSync(bak); } catch { continue; }
    const at = Math.round(st.mtimeMs), d = new Date(at);
    const id = `${stamp(d)}-${crypto.randomBytes(3).toString('hex')}`;
    const cdir = ensureChangesDir();
    writeAtomic(path.join(cdir, `${id}.before`), buf, 0o600);
    saveEntry({ v: 1, id, at, file: tilde(f), real, by: 'legacy', agent: '', place: '', op: 'legacy', effect: '', kind: 'legacy',
      why: t('cli.changes.why.legacy'),
      before: { exists: true, sha: sha(buf), size: buf.length, mode: null }, after: { exists: null, sha: '', size: 0 } });
    try { fs.rmSync(bak); } catch {}
    n++;
  }
  return n;
}

/* ---------- 列出来、看对比 ---------- */
// now：文件现在的样子和这一笔改完时比——same 一样、changed 后来又改过、gone 文件没了、unknown 旧备份不知道改完是什么样
function nowOf(e: DiskChange): NonNullable<DiskChange["now"]> {
  const cur = readBuf(e.real!);
  if (e.op === 'legacy') return cur == null ? 'gone' : 'unknown';
  if (!e.after!.exists) return cur == null ? 'same' : 'changed';
  if (cur == null) return 'gone';
  return sha(cur) === e.after!.sha ? 'same' : 'changed';
}
export function listChanges({ limit = 200, includeNow = true } = {}) {
  migrateLegacy();
  let names: string[] = [];
  try { names = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')); } catch {}
  const all = (names.map(n => loadEntry(n.slice(0, -5))).filter(Boolean) as DiskChange[]).sort((a, b) => b.at! - a.at! || (b.id! > a.id! ? 1 : -1));
  const entries = all.slice(0, limit);
  return includeNow ? entries.map(e => ({ ...e, now: nowOf(e) })) : entries;
}
// 一笔的原文：改之前、改之后、现在
export function showChange(id: string) {
  const e = loadEntry(id);
  if (!e) return null;
  const txt: (b: Buffer | null) => string | null = b => (b == null ? null : b.toString('utf8'));
  const place = familyOf(e.agent)?.places.find(p => p.id === e.place);
  if (place?.privateConfig) {
    const excerpt: (text: string | null) => string | null = text => {
      try {
        const { value } = jsonFind(text, e.container!, e.name!);
        if (e.value?.command && isDeepStrictEqual((value as ChangeValue | null)?.command, e.value.command))
          return jsonAdd(null, e.container!, e.name!, e.value).text;
      } catch {}
      return null;
    };
    return { ...e, now: nowOf(e), beforeText: excerpt(txt(blob(id, 'before'))),
      afterText: excerpt(txt(blob(id, 'after'))), currentText: excerpt(txt(readBuf(e.real!))) };
  }
  return { ...e, now: nowOf(e), beforeText: txt(blob(id, 'before')), afterText: txt(blob(id, 'after')), currentText: txt(readBuf(e.real!)) };
}

/* ---------- 还原 ---------- */
// 只撤 Pigeon 那一项：effect 是 add 就去掉、remove 就加回来；
// edit（默认目录迁走时改的入口路径）只把那个路径换回去，而且得现在还是 Pigeon 改成的那个值，你后来又改过就不动
function surgical(e: DiskChange, text: string) {
  const edit = e.effect === 'edit' && e.value && e.prevValue;
  if (e.kind === 'json') {
    if (e.effect === 'add') {
      const current = jsonFind(text, e.container!, e.name!);
      if (!current.present) return undefined;
      return isDeepStrictEqual((current.value as ChangeValue | null)?.command, e.value?.command) ? jsonRemove(text, e.container!, e.name!).text : null;
    }
    if (e.effect === 'remove') return jsonAdd(text, e.container!, e.name!, e.value).text;
    if (edit) {
      if ((jsonFind(text, e.container!, e.name!).value as ChangeValue | null)?.command !== e.value!.command) return undefined;
      return jsonSetString(text, e.container!, e.name!, 'command', e.prevValue!.command as string).text;
    }
  }
  if (e.kind === 'toml') {
    if (e.effect === 'add') {
      const current = tomlFind(text, e.table!);
      if (!current.present) return undefined;
      return current.values?.command === e.value?.command ? tomlRemove(text, e.table!).text : null;
    }
    if (e.effect === 'remove') return tomlAdd(text, e.table!, e.value!).text;
    if (edit) {
      if (tomlFind(text, e.table!).values?.command !== e.value!.command) return undefined;
      return tomlSetString(text, e.table!, 'command', e.prevValue!.command as string).text;
    }
  }
  if (e.kind === 'hooks') {
    if (e.effect === 'add') return stripHooks(text, e.value?.script || 'codex-hook.sh');
    if (edit && e.value!.script && e.prevValue!.script) {
      const r = jsonUpdateHookCommands(text, e.value!.script!, e.prevValue!.script!);
      return r.changed ? r.text : undefined;
    }
  }
  return null;
}
// Codex 的 hooks.json：去掉命令里带着 Pigeon 转发脚本的那几条，别人的照旧
export function stripHooks(text: string | null, script: string) {
  let root: HookFile | null; try { root = JSON.parse(text || '{}'); } catch { return null; }
  const hooks = root && typeof root.hooks === 'object' ? root.hooks : null;
  if (!hooks) return undefined;
  let hit = false;
  for (const [ev, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.map(g => {
      if (!g || !Array.isArray(g.hooks)) return g;
      const hs = g.hooks.filter(h => !(typeof h?.command === 'string' && h.command.includes(script)));
      if (hs.length !== g.hooks.length) hit = true;
      return hs.length ? { ...g, hooks: hs } : null;
    }).filter(Boolean);
    if (kept.length) hooks[ev] = kept; else delete hooks[ev];
  }
  if (!hit) return undefined;
  return JSON.stringify(root, null, 2) + '\n';
}

const inverse: (eff?: string) => string = eff => (eff === 'add' ? 'remove' : eff === 'remove' ? 'add' : eff === 'edit' ? 'edit' : '');

/**
 * 还原一笔。返回 { ok, how: 'whole'|'surgical'|'nothing', note, entry }，做不了时 { ok:false, error, needForce }
 */
export function restoreChange(id: string, { force = false, onRestored }: { force?: boolean; onRestored?: (entry: DiskChange, how: RestoreMethod) => void } = {}): RestoreResult {
  const original = loadEntry(id);
  if (!original) return { ok: false, error: t('cli.changes.notFound', { id }) };
  let entryToSync!: DiskChange;
  let result;
  try {
    migrateLegacy();
    result = withConfigLock<RestoreResult>(original.real!, (file, real) => {
      if (real !== path.resolve(original.real!)) throw configConflict(file);
      const e = loadEntry(id);
      if (!e) return { ok: false, error: t('cli.changes.notFound', { id }) };
      if (e.restoredBy && !force) return { ok: false, error: t('cli.changes.err.restored', { id: e.restoredBy }) };
      const before = blob(id, 'before');
      const meta: ChangeMetadata = { agent: e.agent, place: e.place, op: 'restore', effect: inverse(e.effect), kind: e.kind, container: e.container,
        table: e.table, name: e.name, value: e.effect === 'edit' && e.prevValue !== undefined ? e.prevValue : e.value,
        ...(e.effect === 'edit' && e.value !== undefined ? { prevValue: e.value } : {}), restores: id };
      let how!: RestoreMethod, note!: string, failure: RestoreFailure | undefined;
      const res = writeTrackedLocked(file, real, meta, (text, { beforeSha }) => {
        const same = e.op !== 'legacy' && (e.after!.exists ? text !== null && beforeSha === e.after!.sha : text === null);
        if (!same) {
          const edited = e.op === 'legacy' || text == null ? null : surgical(e, text);
          if (edited === undefined) {
            how = 'nothing';
            note = t('cli.changes.note.nothing');
            return text;
          }
          if (edited != null) {
            how = 'surgical';
            note = t(e.effect === 'remove' ? 'cli.changes.note.surgicalRemove' : 'cli.changes.note.surgical');
            meta.why = t('cli.changes.why.restoreSurgical', { id: e.id, why: e.why });
            return edited;
          }
          if (!force) {
            const why = e.op === 'legacy' ? 'legacy' : text == null ? 'gone' : 'unknown';
            failure = { ok: false, needForce: true, error: t(`cli.changes.force.${why}`) };
            return text;
          }
          meta.effect = '';
        }
        if (e.before!.exists && before == null) {
          failure = { ok: false, error: t(same ? 'cli.changes.err.noBackupWhole' : 'cli.changes.err.noBackup') };
          return text;
        }
        how = 'whole';
        note = t(same ? (e.before!.exists ? 'cli.changes.note.whole' : 'cli.changes.note.created') : 'cli.changes.note.forced');
        meta.why = t(same ? 'cli.changes.why.restore' : 'cli.changes.why.restoreWhole', { id: e.id, why: e.why });
        return e.before!.exists ? before : null;
      });
      if (failure) return failure;
      if (res.entry) { e.restoredBy = res.entry.id; e.restoredAt = res.entry.at; saveEntry(e); }
      else if (how === 'nothing') { e.restoredBy = 'nothing'; e.restoredAt = Date.now(); saveEntry(e); }
      entryToSync = e;
      return { ok: true, how, note, entry: res.entry };
    });
  } catch (e) {
    return { ok: false, error: (e as Error).message || String(e) };
  }
  if (result.ok && onRestored) onRestored(entryToSync, result.how);
  return result;
}

/* ---------- 留多少 ---------- */
function prune() {
  let names: string[] = [];
  try { names = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')).sort(); } catch { return; }
  for (const n of names.slice(0, Math.max(0, names.length - MAX_ENTRIES))) {
    const id = n.slice(0, -5);
    for (const s of ['.json', '.before', '.after']) fs.rmSync(path.join(changesDir(), id + s), { force: true });
  }
}

/* ---------- 按行比对（命令行打印用；网页自己算） ---------- */
// 返回 [{ t: ' '|'+'|'-', s }]。文件小（配置文件），用最长公共子序列
export function lineDiff(a: unknown, b: unknown): DiffLine[] {
  const A = a == null ? [] : String(a).split('\n'), B = b == null ? [] : String(b).split('\n');
  if (A.length * B.length > 4e6) return [{ t: '-', s: t('cli.changes.diff.lines', { n: A.length }) }, { t: '+', s: t('cli.changes.diff.tooBig', { n: B.length }) }];
  const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: A[i++] });
    else out.push({ t: '+', s: B[j++] });
  }
  while (i < n) out.push({ t: '-', s: A[i++] });
  while (j < m) out.push({ t: '+', s: B[j++] });
  return out;
}
// 只留改动和前后几行
export function hunks(diff: DiffLine[], ctx = 2): DiffLine[] {
  const keep = new Set<number>();
  diff.forEach((d, i) => { if (d.t !== ' ') for (let k = i - ctx; k <= i + ctx; k++) keep.add(k); });
  const out: DiffLine[] = [];
  let last = -2;
  diff.forEach((d, i) => { if (!keep.has(i)) return; if (i !== last + 1 && out.length) out.push({ t: '…', s: '' }); out.push(d); last = i; });
  return out;
}
