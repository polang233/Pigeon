// 存储与连接信息：数据目录、各类文件占多大、留多久、换目录并搬家、旧默认目录自动迁移，以及每个 agent 怎么发/收消息。
// 网页的 GET /api/storage、POST /api/storage/move 和命令行的 pigeon data、pigeon agents <id> 都走这里。
// 入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）与全局搬家标记（.pigeon-moving.json）固定留在默认入口目录（~/.config/pigeon 或 $XDG_CONFIG_HOME/pigeon），不在搬家清单里，免得别的应用的配置断掉。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  entryDir, pigeonDir, tmpDir, storageConfig, validateStorageDir, dataDirState,
  defaultDataDir, activeDefaultDir, legacyDefaultDir, legacyDirState, defaultDirOccupied, usesLegacyDefault, sameDirPath, codexHome,
  readSettingsFile, readJson, patchSettings, withLock, withLockSync, LockBusy, pidAlive, CODEX_DEFAULTS, outputsConfig,
  DATA_MARKER_FILE, MOVED_MARKER_FILE, MOVING_MARKER_FILE, DSH_PATCH_FILE, ENTRY_SCRIPTS,
  movingMarkerFile, readMovingMarker,
  recoverInterruptedMoveSync, writeDataMarker, writeMovedMarker, removeMovedMarker,
  hasDataMarker, isLegacyDefaultDataDir, localHostname, procStartTimeMs,
  removeMovingMarkerIfToken, request, PIGEON_ENTRIES, isPigeonBackupFile, isPigeonLockOrTemp, pruneEmptyDirs,
  readMovingLog, collectManifestFiles, cleanDeadLocksInDir,
  checkVolumeMounted, volumeUnmountedMessage,
  isForwardingStub, writeForwardingStub, warnMigrateOnce, setSelfMoveBypass, setDefaultMigrateConfigHook,
} from './common.mjs';
import { CATALOG, familyOf, canonId, isCustomId, tilde, expand, serverName } from './catalog.mjs';
import { jsonFind, jsonSetString, tomlFind, tomlSetString, jsonFindHookCommands, jsonUpdateHookCommands } from './cfgedit.mjs';
import { writeTracked, realOf } from './ledger.mjs';
import { replaceFile } from './windows.mjs';
import { t, catText } from './i18n.mjs';

import type { ConfigMigrationResult, MoveMarker, MoveLogEntry, MovePhase, RawSettings, StorageDirError } from './common.mjs';
import type { Family, Place } from './catalog.mjs';
import type { DiskNote, NoteState, TerminalState } from './journal.mjs';
import type { RunMeta } from './proc.mjs';

type Measurement = { size: number; files: number };
type ImageMeta = Pick<RunMeta, 'copied' | 'files'>;
export type StorageItem = Measurement & {
  id: 'journal' | 'bodies' | 'answers' | 'trails' | 'runs' | 'outputs' | 'tmp' | 'changes' | 'images';
  path: string;
  display: string;
  keep: 'days' | 'tmp' | 'entries' | 'forever';
  keepDays?: number;
  maxEntries?: number;
  dirs?: string[];
};
export type StorageSnapshot = ReturnType<typeof storageSnapshot>;
export type InFlightTask = { id: string; title: string } & (
  | { kind: 'note'; state: Exclude<NoteState, TerminalState> }
  | { kind: 'run'; state: 'running' }
);
type FilePair = { rel: string; src: string; dst: string; mode: number };
type MarkerResult = { ok: true; file: string }
  | { ok: false; pid?: number; stale?: false }
  | { ok: false; pid: number; stale: true; from: string; to: string; reason: string };
type MovePaths = { from: string; to: string; fromDisplay: string; toDisplay: string };
type ConfigError = ConfigMigrationResult['errors'][number];
type MigrationReport = {
  updatedConfigs: ConfigMigrationResult['updated'];
  configErrors: (ConfigError | { file: ''; error: string })[];
  stubErrors?: string[];
};
type Recheck = 'not_needed' | 'both_exist';
type MovePlan = {
  from: string;
  to: string;
  settingValue?: string;
  defaultDir?: string;
  migrate?: {
    entriesOnly: boolean;
    movedTarget: string;
    markerFile: string;
    busyDirs: string[];
    recheck: () => Recheck | '';
    entryNames: () => string[];
    writeEntries: (list: string[]) => void;
    updateConfigs: () => ConfigMigrationResult;
    writeStubs: () => string[];
  };
};
export type MoveProgress = Pick<MoveMarker, 'phase' | 'done' | 'total' | 'current'>;
export type MoveOptions = {
  moveFile?: typeof defaultMoveFile;
  saveSettings?: typeof patchSettings;
  onProgress?: (progress: MoveProgress) => void;
};
type MoveProblem = { ok: false; error: string } & (
  | { code: 'env_override' | 'move_in_progress' | 'nested' | 'same' | StorageDirError['code']; volume?: string }
  | { code: 'move_interrupted'; from: string; to: string; fromDisplay?: string; toDisplay?: string; reason: string }
  | { code: 'busy'; busy: InFlightTask[] }
  | { code: 'conflict'; conflicts: string[] }
  | (MovePaths & { moved: number; total: number; inOldDir: string[]; inNewDir: string[] } & (
      | { code: 'marker_lost'; stage: MovePhase; settingsMayBeUpdated?: true }
      | { code: 'move_failed' | 'entry_failed' | 'settings_failed'; rolledBack: number; partialRollback: boolean; rollbackErrors?: string[] }
    ))
);
export type StorageMoveResult = MoveProblem
  | (MovePaths & { ok: true; moved: number; total: number; dataDir: string } & Partial<MigrationReport>);
type MoveAttempt = StorageMoveResult | { ok: false; code: Recheck; error?: never };
export type DefaultMigrationResult =
  | { status: 'skipped'; reason: 'env_override' | 'same_dir' | 'already_migrated' | 'no_legacy' }
  | (MovePaths & { status: 'both_exist'; message: string })
  | (MovePaths & { status: 'deferred'; reason: MoveProblem['code'] | 'error' | 'in_progress' | 'interrupted_move'; message?: string; busy?: InFlightTask[] })
  | (MovePaths & MigrationReport & { status: 'migrated'; entriesOnly: boolean; moved: number; recovered?: true; message?: string });
type ConfigEntry = { file: string; text: string; command: string } & (
  | { kind: 'mcp'; family: Family; p: Place; agent: string; place: string }
  | { kind: 'hooks'; agent: 'codex'; place: 'hooks'; scripts: string[] }
);
export type LegacyPathRef = Pick<ConfigEntry, 'kind' | 'agent' | 'place' | 'file' | 'command'> & { label: string };
export type StorageResetResult =
  | { ok: true; previousDataDir: string; previousDataDirDisplay: string; volume: string; dataDir: ''; defaultDataDir: string; defaultDataDirDisplay: string }
  | { ok: false; code: 'env_override' | 'move_in_progress' | 'settings_failed'; error: string }
  | (MovePaths & { ok: false; code: 'move_interrupted'; error: string; reason: string });
export type AbandonResult =
  | { ok: false; code: 'no_interrupted_move' | 'move_in_progress' | 'recover_busy' | 'io'; error: string; pid?: number }
  | (MovePaths & { ok: true; abandoned: true; phase: MovePhase | ''; fromAccessible: boolean; toAccessible: boolean;
      fromError?: string; toError?: string; inOldDir: string[]; inNewDir: string[]; plannedFiles?: string[] });

export type LegacyFixResult = {
  ok: boolean;
  code?: 'env_override' | 'pending' | 'move_in_progress' | 'move_interrupted';
  error?: string;
  updated: ConfigMigrationResult['updated'];
  errors: (ConfigError | { kind: 'entry'; file: string; error: string })[];
};

export { PIGEON_ENTRIES, isPigeonBackupFile, isPigeonLockOrTemp };

// 自定义目录下 reset 清理时允许删的固定条目（含运行中锁、标记文件、各类锁、DSH 补丁）；永远不整个删掉用户指定的目录
export const PIGEON_CUSTOM_RESET_ENTRIES = [
  ...PIGEON_ENTRIES, 'running', DATA_MARKER_FILE, MOVED_MARKER_FILE, DSH_PATCH_FILE,
  'journal.json.lock', 'lofts.json.lock', 'running.lock',
];

const RESET_SET = new Set(PIGEON_CUSTOM_RESET_ENTRIES);

// 扫描自定义数据目录里所有属于 Pigeon 的文件/子目录（固定清单 + .bad-* + 锁/临时文件）
export function listCustomResetTargets(dir: string) {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(n => RESET_SET.has(n) || isPigeonBackupFile(n) || isPigeonLockOrTemp(n));
}

const IN_FLIGHT_STATES = new Set<NoteState | undefined>(['asking', 'queued', 'flying', 'delivered']);
const exists: (p: string) => boolean = p => { try { fs.lstatSync(p); return true; } catch { return false; } };

export function measure(p: string): Measurement {
  let size = 0, files = 0;
  const walk: (q: string) => void = q => {
    let st;
    try { st = fs.lstatSync(q); } catch { return; }
    if (st.isDirectory()) {
      let names: string[] = [];
      try { names = fs.readdirSync(q); } catch { return; }
      for (const n of names) walk(path.join(q, n));
    } else {
      size += st.size;
      files++;
    }
  };
  walk(p);
  return { size, files };
}

export function fmtSize(n: number) {
  if (!n || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

// 一件活复制进项目的图：meta 里的 copied；旧记录没有 copied 字段，按 files 算
export const projectCopiesOf: (m?: ImageMeta | null) => string[] = m => (Array.isArray(m?.copied) ? m.copied : Array.isArray(m?.files) ? m.files : []);

// 从 runs/*.meta.json 统计复制进项目的图在哪些目录、总大小
function imageStats(dataDir: string, imageDir: string) {
  const runs = path.join(dataDir, 'runs');
  const dirs = new Set<string>();
  const seenFiles = new Set<string>();
  let size = 0, files = 0;
  let names: string[] = [];
  try { names = fs.readdirSync(runs).filter(n => n.endsWith('.meta.json')); } catch {}
  for (const n of names) {
    const m = readJson(path.join(runs, n), null) as ImageMeta | null;
    for (const f of projectCopiesOf(m)) {
      if (typeof f !== 'string' || !f || seenFiles.has(f)) continue;
      seenFiles.add(f);
      dirs.add(path.dirname(f));
      try {
        const st = fs.statSync(f);
        if (st.isFile()) { size += st.size; files++; }
      } catch {}
    }
  }
  return {
    dirs: [...dirs].sort().map(tilde),
    size,
    files,
    display: imageDir || CODEX_DEFAULTS.imageDir,
  };
}

export function storageSnapshot(raw = readSettingsFile().raw) {
  const rec = recoverInterruptedMoveSync();
  const cfg = storageConfig(raw);
  const state = dataDirState(raw);
  const dataDir = state.dir;
  // 默认目录：现在用着的那个（旧的 ~/.pigeon 还没迁走时是它）
  const defDir = activeDefaultDir();
  const fixedEntry = entryDir();
  const effectiveTmp = state.unmounted
    ? (cfg.tmpDir ? (validateStorageDir(cfg.tmpDir, { kind: 'tmpDir' }).resolved || path.join(dataDir, 'tmp')) : path.join(dataDir, 'tmp'))
    : tmpDir();
  const imageDir = (raw?.codex?.imageDir && String(raw.codex.imageDir).trim()) || CODEX_DEFAULTS.imageDir;

  // 老的默认目录如果还没有标记文件，顺手补上
  if (!state.unmounted && !hasDataMarker(dataDir) && isLegacyDefaultDataDir(dataDir)) {
    try { writeDataMarker(dataDir); } catch {}
  }

  const img = state.unmounted
    ? { dirs: [], size: 0, files: 0, display: imageDir }
    : imageStats(dataDir, imageDir);

  const item = (id: StorageItem['id'], p: string, keep: StorageItem['keep'], extra: Pick<StorageItem, 'keepDays' | 'maxEntries'> = {}): StorageItem => {
    const m = state.unmounted ? { size: 0, files: 0 } : measure(p);
    return { id, path: p, display: tilde(p), size: m.size, files: m.files, keep, ...extra };
  };

  const items: StorageItem[] = [
    item('journal', path.join(dataDir, 'journal.json'), 'days', { keepDays: cfg.keepDays }),
    item('bodies', path.join(dataDir, 'bodies'), 'days', { keepDays: cfg.keepDays }),
    item('answers', path.join(dataDir, 'answers'), 'days', { keepDays: cfg.keepDays }),
    item('trails', path.join(dataDir, 'trails'), 'days', { keepDays: cfg.keepDays }),
    item('runs', path.join(dataDir, 'runs'), 'days', { keepDays: cfg.keepDays }),
    item('outputs', path.join(dataDir, 'outputs'), 'days', { keepDays: outputsConfig(raw).keepDays }),
    item('tmp', effectiveTmp, 'tmp'),
    item('changes', path.join(dataDir, 'changes'), 'entries', { maxEntries: 300 }),
    { id: 'images', path: img.dirs[0] || img.display, display: img.display, dirs: img.dirs, size: img.size, files: img.files, keep: 'forever' },
  ];

  const mv = readMovingMarker();
  const moving = mv && mv.alive ? {
    pid: mv.pid,
    startedAt: mv.startedAt,
    phase: mv.phase || 'moving',
    done: Number(mv.done) || 0,
    total: Number(mv.total) || 0,
    from: mv.from || '',
    to: mv.to || '',
    fromDisplay: mv.from ? tilde(mv.from) : '',
    toDisplay: mv.to ? tilde(mv.to) : '',
  } : null;

  const interruptedMove = mv && !mv.alive ? {
    pid: Number(mv.pid) || 0,
    startedAt: Number(mv.startedAt) || 0,
    updatedAt: Number(mv.updatedAt) || 0,
    phase: mv.phase || 'moving',
    from: mv.from ? path.resolve(mv.from) : '',
    to: mv.to ? path.resolve(mv.to) : '',
    fromDisplay: mv.from ? tilde(path.resolve(mv.from)) : '',
    toDisplay: mv.to ? tilde(path.resolve(mv.to)) : '',
    reason: (rec?.errors && rec.errors.length ? rec.errors.join('; ') : '') || mv.lastError || t('cli.storage.move.recoverUnknown'),
    corrupt: !!mv.corrupt,
  } : null;

  // 默认目录迁到 ~/.config/pigeon 以后：还有没有配置指着旧位置、旧位置里还剩没剩东西、是不是还没迁成
  const legacyPathRefs = findLegacyPathRefs();
  const legacyDirRemaining = findLegacyDirRemaining();
  const legacyPending = findLegacyPending();

  return {
    ok: true as const,
    dataDir,
    dataDirDisplay: tilde(dataDir),
    defaultDataDir: defDir,
    defaultDataDirDisplay: tilde(defDir),
    configuredDataDir: cfg.dataDir,
    envOverride: state.envOverride,
    volumeUnmounted: state.unmounted,
    ...(state.unmounted ? { volume: state.volume, mountPath: state.mountPath, unavailableError: state.error } : {}),
    ...(moving ? { moving } : {}),
    ...(interruptedMove ? { interruptedMove } : {}),
    ...(legacyPathRefs.length ? { legacyPathRefs } : {}),
    ...(legacyDirRemaining ? { legacyDirRemaining } : {}),
    ...(legacyPending ? { legacyPending } : {}),
    keepDays: cfg.keepDays,
    tmpDir: effectiveTmp,
    tmpDirDisplay: tilde(effectiveTmp),
    configuredTmpDir: cfg.tmpDir,
    entryDir: fixedEntry,
    entryDirDisplay: tilde(fixedEntry),
    wrapper: tilde(path.join(fixedEntry, 'pigeon-mcp')),
    hookScript: tilde(path.join(fixedEntry, 'codex-hook.sh')),
    dshPatch: tilde(path.join(fixedEntry, DSH_PATCH_FILE)),
    imageDir,
    items,
  };
}

// 只把设置里的 storage.dataDir 改回空串（默认目录），不搬数据。
// 外接盘没接着时让用户切回默认目录，原来的数据仍留在那个盘上。
export async function resetStorageDataDir({ saveSettings = patchSettings }: Pick<MoveOptions, 'saveSettings'> = {}): Promise<StorageResetResult> {
  if (process.env.PIGEON_HOME) {
    return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
  }
  const rec = recoverInterruptedMoveSync();
  const mv = readMovingMarker();
  if (mv) {
    if (mv.alive) {
      return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: mv.pid }) };
    }
    const reason = (rec?.errors && rec.errors.length ? rec.errors.join('; ') : '') || mv.lastError || t('cli.storage.move.recoverUnknown');
    return {
      ok: false,
      code: 'move_interrupted',
      from: mv.from ? path.resolve(mv.from) : '',
      to: mv.to ? path.resolve(mv.to) : '',
      fromDisplay: mv.from ? tilde(path.resolve(mv.from)) : '',
      toDisplay: mv.to ? tilde(path.resolve(mv.to)) : '',
      reason,
      error: t('cli.storage.move.interruptedHint', { reason }),
    };
  }
  const st = dataDirState();
  const saved = await saveSettings(s => {
    s.storage = s.storage && typeof s.storage === 'object' ? s.storage : {};
    s.storage.dataDir = '';
  });
  if (!saved || !saved.ok) {
    return { ok: false, code: 'settings_failed', error: saved?.error || '保存设置失败' };
  }
  const defaultDir = activeDefaultDir();
  removeMovedMarker(defaultDir);
  return {
    ok: true,
    previousDataDir: st.dir,
    previousDataDirDisplay: tilde(st.dir),
    volume: st.volume || '',
    dataDir: '',
    defaultDataDir: defaultDir,
    defaultDataDirDisplay: tilde(defaultDir),
  };
}

function inspectMoveSide(dir: string, extraRels: string[] = []): { accessible: boolean; exists: boolean; files: string[]; error: string } {
  if (!dir) return { accessible: false, exists: false, files: [], error: '' };
  const resolved = path.resolve(dir);
  const vol = checkVolumeMounted(resolved);
  if (!vol.ok) {
    return { accessible: false, exists: false, files: [], error: volumeUnmountedMessage(vol.volume, resolved) };
  }
  let st;
  try {
    st = fs.statSync(resolved);
  } catch (e) {
    if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') return { accessible: true, exists: false, files: [], error: '' };
    return { accessible: false, exists: false, files: [], error: (e as Error).message };
  }
  if (!st.isDirectory()) {
    return { accessible: false, exists: true, files: [], error: `路径不是文件夹：${resolved}` };
  }
  const found = new Set<string>();
  const scan = collectManifestFiles(resolved);
  for (const rel of scan.files) found.add(rel);
  for (const rel of extraRels) {
    if (rel && exists(path.join(resolved, rel))) found.add(rel);
  }
  return {
    accessible: scan.ok,
    exists: true,
    files: [...found].sort(),
    error: scan.errors.length ? scan.errors.join('; ') : '',
  };
}

// 明确放弃上次已中断且未恢复的搬家：只在搬家进程确实已死时可用。
// 只清标记和日志、清理死锁，绝不删除任何数据文件，并列出新旧目录目前各自有哪些文件。
export function abandonInterruptedMove(): AbandonResult {
  const initial = readMovingMarker();
  if (!initial) {
    return { ok: false, code: 'no_interrupted_move', error: t('cli.storage.move.noInterrupted') };
  }
  if (initial.alive) {
    return { ok: false, code: 'move_in_progress', pid: initial.pid, error: t('cli.storage.move.abandonAlive', { pid: initial.pid }) };
  }
  const lockBase = initial.file + '.recover';
  try {
    return withLockSync<AbandonResult>(lockBase, () => {
      const m = readMovingMarker();
      if (!m) {
        return { ok: false, code: 'no_interrupted_move', error: t('cli.storage.move.noInterrupted') };
      }
      if (m.alive) {
        return { ok: false, code: 'move_in_progress', pid: m.pid, error: t('cli.storage.move.abandonAlive', { pid: m.pid }) };
      }
      const from = m.from ? path.resolve(m.from) : '';
      const to = m.to ? path.resolve(m.to) : '';
      const deadPid = Number(m.pid) || 0;
      const log = readMovingLog(path.dirname(m.file), m.logFile);
      const tracked = new Set<string>();
      if (Array.isArray(m.moved)) for (const r of m.moved) if (r) tracked.add(r);
      for (const r of log.done) tracked.add(r);
      for (const r of log.unmatchedBegin) tracked.add(r);
      for (const r of log.planned) tracked.add(r);
      if (m.current) tracked.add(m.current);
      const trackedList = [...tracked].sort();

      const oldSide = inspectMoveSide(from, trackedList);
      const newSide = inspectMoveSide(to, trackedList);

      if (oldSide.accessible && oldSide.exists) cleanDeadLocksInDir(from, deadPid);
      if (newSide.accessible && newSide.exists) cleanDeadLocksInDir(to, deadPid);

      if (m.corrupt) {
        try {
          const st = fs.lstatSync(m.file);
          if (st.mtimeMs === m.mtimeMs) fs.rmSync(m.file, { force: true });
        } catch {}
      } else {
        removeMovingMarkerIfToken(m.file, m.token, { logFile: m.logFile });
      }

      return {
        ok: true,
        abandoned: true,
        from,
        to,
        fromDisplay: from ? tilde(from) : '',
        toDisplay: to ? tilde(to) : '',
        phase: m.phase || '',
        fromAccessible: oldSide.accessible,
        toAccessible: newSide.accessible,
        ...(oldSide.error ? { fromError: oldSide.error } : {}),
        ...(newSide.error ? { toError: newSide.error } : {}),
        inOldDir: oldSide.files,
        inNewDir: newSide.files,
        ...(trackedList.length ? { plannedFiles: trackedList } : {}),
      };
    });
  } catch (e) {
    if (e instanceof LockBusy) {
      return { ok: false, code: 'recover_busy', error: t('cli.storage.move.recoverBusy') };
    }
    return { ok: false, code: 'io', error: (e as Error).message };
  }
}

// 查当前数据目录里有没有在路上的活（journal.json 里未终结的纸条 + running/ 里还活着的 pigeon run）
export function findInFlightTasks(dir = pigeonDir()) {
  const busy: InFlightTask[] = [];
  const j = readJson(path.join(dir, 'journal.json'), null) as { notes?: (DiskNote & { preview?: string })[] } | null;
  for (const n of Array.isArray(j?.notes) ? j.notes : []) {
    if (n && IN_FLIGHT_STATES.has(n.state)) {
      busy.push({ id: String(n.band || ''), kind: 'note', state: n.state as Exclude<NoteState, TerminalState>, title: String(n.preview || n.to?.title || n.band || '') });
    }
  }
  const runLockDir = path.join(dir, 'running');
  let names: string[] = [];
  try { names = fs.readdirSync(runLockDir); } catch {}
  for (const name of names) {
    const dot = name.indexOf('.');
    if (dot <= 0) continue;
    const pid = Number(name.slice(0, dot));
    const taskId = name.slice(dot + 1);
    if (!pid || !taskId || !pidAlive(pid)) continue;
    const meta = readJson(path.join(dir, 'runs', `${taskId}.meta.json`), null) as RunMeta | null;
    busy.push({ id: taskId, kind: 'run', state: 'running', title: String(meta?.title || taskId) });
  }
  return busy;
}

function collectFiles(srcRoot: string, dstRoot: string, rel: string, pairs: FilePair[]) {
  const src = path.join(srcRoot, rel);
  const dst = path.join(dstRoot, rel);
  let st;
  try { st = fs.lstatSync(src); } catch { return; }
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(src)) collectFiles(srcRoot, dstRoot, path.join(rel, name), pairs);
    return;
  }
  pairs.push({ rel, src, dst, mode: st.mode & 0o777 });
}

function defaultMoveFile(src: string, dst: string, mode: number) {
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
      fs.chmodSync(tmp, mode);
      fs.renameSync(tmp, dst);
      fs.unlinkSync(src);
    }
  }
}

function rollbackMovedDetailed(allPairs: FilePair[], movedPairs: FilePair[], moveFile: typeof defaultMoveFile) {
  let rolledBack = 0;
  const rollbackErrors = [];
  for (let i = movedPairs.length - 1; i >= 0; i--) {
    const p = movedPairs[i];
    try {
      moveFile(p.dst, p.src, p.mode);
      rolledBack++;
    } catch (e) {
      rollbackErrors.push(`${p.rel}: ${(e as Error).message}`);
    }
  }
  const inOldDir = [];
  const inNewDir = [];
  for (const p of allPairs) {
    if (exists(p.src)) inOldDir.push(p.rel);
    if (exists(p.dst)) inNewDir.push(p.rel);
  }
  return { rolledBack, rollbackErrors, inOldDir, inNewDir };
}

function verifyOwnMovingMarker(file: string, expectedToken: string) {
  const cur = readJson(file, null) as { token?: unknown } | null;
  return !!(cur && typeof cur === 'object' && String(cur.token || '') === String(expectedToken || ''));
}

function acquireMovingMarker(initial: MoveMarker, fileOverride = ''): MarkerResult {
  const file = fileOverride || movingMarkerFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify(initial, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return { ok: true, file };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readMovingMarker();
      if (cur && cur.alive) {
        return { ok: false, pid: cur.pid };
      }
      const rec = recoverInterruptedMoveSync();
      // 如果恢复失败留下文件且不是活进程，避免死循环
      if (attempt === 1) {
        const reason = (rec?.errors && rec.errors.length ? rec.errors.join('; ') : '') || cur?.lastError || '';
        return { ok: false, pid: cur?.pid || 0, stale: true, from: cur?.from || '', to: cur?.to || '', reason };
      }
    }
  }
  return { ok: false, pid: 0 };
}

function updateMovingMarker(file: string, state: MoveMarker) {
  if (!verifyOwnMovingMarker(file, state.token)) return false;
  try {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, JSON.stringify(state, null, 2)); } finally { fs.closeSync(fd); }
    if (!verifyOwnMovingMarker(file, state.token)) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      return false;
    }
    replaceFile(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function releaseMovingMarker(file: string, token: string, logFile = '') {
  removeMovingMarkerIfToken(file, token, { logFile });
}

function cleanDeadRunningSlots(dir: string) {
  const runDir = path.join(dir, 'running');
  let names: string[] = [];
  try { names = fs.readdirSync(runDir); } catch { return; }
  for (const name of names) {
    const dot = name.indexOf('.');
    if (dot <= 0) continue;
    const pid = Number(name.slice(0, dot));
    if (!Number.isInteger(pid) || pid <= 1 || !pidAlive(pid)) {
      try { fs.rmSync(path.join(runDir, name), { force: true }); } catch {}
    }
  }
}

async function currentConfiguredResolvedDir(defaultDir: string) {
  let raw = null;
  const r = await request<RawSettings>('GET', '/api/settings', null, 2000);
  if (r && r.status === 200 && r.json && typeof r.json === 'object') raw = r.json;
  else raw = readSettingsFile().raw;
  const cfg = storageConfig(raw).dataDir;
  if (!cfg) return path.resolve(defaultDir);
  const v = validateStorageDir(cfg, { checkContents: false });
  return v.ok && v.resolved ? path.resolve(v.resolved) : path.resolve(defaultDir);
}

function touchLockDirs(rf: string) {
  const now = new Date();
  for (const name of ['journal.json.lock', 'lofts.json.lock', 'running.lock']) {
    try { fs.utimesSync(path.join(rf, name), now, now); } catch {}
  }
}

// 一步换目录并搬数据：来源固定是现在的数据目录，去向必须经过校验。
// 流程：先恢复上次中断的搬家 → 写全局搬家标记 .pigeon-moving.json → 锁住源目录的 journal/lofts/running →
// 查在路上的活（有就拒绝）→ 搬清单与 .bad-* 文件（实时更新进度）→ 全部成功才改设置（带 moveToken）→
// 在旧目录留 .pigeon-moved 跳转标记 → 释放锁并删全局搬家标记；中途出错尽量搬回并逐项报告新旧目录里的文件。
export async function moveStorageData(toInput: unknown, opts: MoveOptions = {}): Promise<StorageMoveResult> {
  if (process.env.PIGEON_HOME) {
    return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
  }
  const initRec = recoverInterruptedMoveSync();
  const existingMv = readMovingMarker();
  if (existingMv) {
    if (existingMv.alive) {
      return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: existingMv.pid || '?' }) };
    }
    const reason = (initRec?.errors && initRec.errors.length ? initRec.errors.join('; ') : '') || existingMv.lastError || t('cli.storage.move.recoverUnknown');
    return {
      ok: false,
      code: 'move_interrupted',
      from: existingMv.from ? path.resolve(existingMv.from) : '',
      to: existingMv.to ? path.resolve(existingMv.to) : '',
      fromDisplay: existingMv.from ? tilde(path.resolve(existingMv.from)) : '',
      toDisplay: existingMv.to ? tilde(path.resolve(existingMv.to)) : '',
      reason,
      error: t('cli.storage.move.interruptedHint', { reason }),
    };
  }

  const srcState = dataDirState();
  if (srcState.unmounted) {
    return { ok: false, code: 'volume_unmounted', volume: srcState.volume, error: srcState.error };
  }
  const fromDir = srcState.dir;
  // “默认目录”指现在用着的那个：旧的 ~/.pigeon 还没迁走时搬回默认就是搬回它，迁移留给下一次自动迁
  const defaultDir = activeDefaultDir();
  const toRaw = String(toInput ?? '').trim();

  let rt, settingValue;
  if (!toRaw) {
    rt = path.resolve(defaultDir);
    settingValue = '';
  } else {
    const v = validateStorageDir(toRaw, { checkContents: true, kind: 'dataDir' });
    if (!v.ok) return { ok: false, code: v.code, error: v.error };
    rt = path.resolve(v.resolved);
    settingValue = rt === path.resolve(defaultDir) ? '' : toRaw;
  }

  const rf = path.resolve(fromDir);
  if (rf === rt) return { ok: false, code: 'same', error: t('cli.storage.move.same') };
  if (rt.startsWith(rf + path.sep) || rf.startsWith(rt + path.sep)) {
    return { ok: false, code: 'nested', error: t('cli.storage.move.nested') };
  }
  return runStorageMove({ from: rf, to: rt, settingValue, defaultDir }, opts);
}

function runStorageMove(plan: MovePlan & { migrate?: never }, opts?: MoveOptions): Promise<StorageMoveResult>;
function runStorageMove(plan: MovePlan, opts?: MoveOptions): Promise<MoveAttempt>;

// 搬家本身：moveStorageData（你自己换目录）和 autoMigrateDefaultDir（默认目录从 ~/.pigeon 迁到 ~/.config/pigeon）共用这一套
// 标记、日志、锁、回滚。plan.migrate 有值时是后者，和普通搬家只差三处：
//   搬之前先在新位置写好入口脚本（migrate.writeEntries）；
//   搬完不改设置（默认目录前后都是空串），改成“改别人配置里的路径”（updating_configs）再“旧位置换成转发脚本”（writing_stubs）；
//   migrate.entriesOnly（设置里的数据目录指着别处）时一个数据文件都不搬，也不锁数据目录。
async function runStorageMove(plan: MovePlan, { moveFile = defaultMoveFile, saveSettings = patchSettings, onProgress }: MoveOptions = {}): Promise<MoveAttempt> {
  const { from: rf, to: rt, settingValue = '', defaultDir = activeDefaultDir(), migrate = null } = plan;
  const moveData = !migrate?.entriesOnly;
  const token = crypto.randomBytes(8).toString('hex');
  const logFile = `.pigeon-moving-${token}.log`;
  const nowStart = Date.now();
  const markerState: MoveMarker = {
    version: 1,
    ...(migrate ? { kind: 'default_migrate', entriesOnly: !moveData, movedTarget: migrate.movedTarget || rt, writtenEntries: [] } : {}),
    pid: process.pid,
    pidStartAt: procStartTimeMs(process.pid),
    host: localHostname(),
    token,
    logFile,
    startedAt: nowStart,
    updatedAt: nowStart,
    from: rf,
    to: rt,
    settingValue,
    phase: 'preparing',
    total: 0,
    done: 0,
    current: '',
    createdTarget: false,
  };
  const acq = acquireMovingMarker(markerState, migrate?.markerFile);
  if (!acq.ok) {
    if (acq.stale) {
      const reason = acq.reason || t('cli.storage.move.recoverUnknown');
      return {
        ok: false,
        code: 'move_interrupted',
        from: acq.from ? path.resolve(acq.from) : '',
        to: acq.to ? path.resolve(acq.to) : '',
        reason,
        error: t('cli.storage.move.interruptedHint', { reason }),
      };
    }
    return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: acq.pid || '?' }) };
  }
  const mFile = acq.file;
  const logPath = path.join(path.dirname(mFile), logFile);
  let logFd: number | null = null;
  let lastMarkerWrite = 0;
  let markerLost = false;
  let keepMarker = false;

  const appendLog = (entry: MoveLogEntry | { op: 'skip'; rel: string }) => {
    if (logFd == null) return;
    try { fs.writeSync(logFd, JSON.stringify(entry) + '\n'); } catch {}
  };

  const syncProgress = (patch: Partial<MoveMarker>, { force = true } = {}) => {
    const now = Date.now();
    Object.assign(markerState, patch, { updatedAt: now });
    if (force || now - lastMarkerWrite >= 150) {
      if (!updateMovingMarker(mFile, markerState)) {
        markerLost = true;
      }
      lastMarkerWrite = now;
    }
    if (onProgress) onProgress({ phase: markerState.phase, done: markerState.done, total: markerState.total, current: markerState.current });
  };

  const runMove = async (): Promise<MoveAttempt> => {
    // 拿到标记以后再看一眼：别的进程可能刚迁完
    const skip = migrate?.recheck ? migrate.recheck() : '';
    if (skip) return { ok: false, code: skip };

    const busy = (migrate?.busyDirs || [rf]).flatMap(d => findInFlightTasks(d));
    if (busy.length > 0) {
      const list = busy.map(b => (b.title && b.title !== b.id ? `${b.id}（${b.title}）` : b.id)).join(t('common.listSep'));
      return { ok: false, code: 'busy', busy, error: t('cli.storage.move.busy', { n: busy.length, list }) };
    }

    const pairs: FilePair[] = [];
    if (moveData && exists(rf)) {
      const moveRoots = [...PIGEON_ENTRIES];
      try {
        for (const name of fs.readdirSync(rf)) {
          if (isPigeonBackupFile(name) && !moveRoots.includes(name)) moveRoots.push(name);
        }
      } catch {}
      for (const name of moveRoots) {
        if (exists(path.join(rf, name))) collectFiles(rf, rt, name, pairs);
      }
    }

    // 目标目录里如果已经有同名文件，搬之前就拒绝，避免覆盖或留下一半旧数据
    const conflicts = pairs.filter(p => exists(p.dst)).map(p => p.rel);
    if (conflicts.length > 0) {
      return {
        ok: false,
        code: 'conflict',
        conflicts,
        error: t('cli.storage.move.conflict', { list: conflicts.slice(0, 5).join(t('common.listSep')) }),
      };
    }

    const createdTarget = !exists(rt);
    fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
    if (moveData) writeDataMarker(rt);

    const moved: FilePair[] = [];
    let lastTouch = Date.now();

    const markerLostResult = (stage: MovePhase, { settingsMayBeUpdated = false } = {}): MoveProblem => {
      const inOldDir = [];
      const inNewDir = [];
      for (const p of pairs) {
        if (exists(p.src)) inOldDir.push(p.rel);
        if (exists(p.dst)) inNewDir.push(p.rel);
      }
      const sep = t('common.listSep');
      return {
        ok: false,
        code: 'marker_lost',
        stage,
        ...(settingsMayBeUpdated ? { settingsMayBeUpdated: true } : {}),
        from: rf,
        to: rt,
        fromDisplay: tilde(rf),
        toDisplay: tilde(rt),
        moved: 0,
        total: pairs.length,
        inOldDir,
        inNewDir,
        error: t('cli.storage.move.markerLost', {
          newDir: tilde(rt),
          inNew: inNewDir.length ? inNewDir.join(sep) : t('conn.storage.empty'),
          oldDir: tilde(rf),
          inOld: inOldDir.length ? inOldDir.join(sep) : t('conn.storage.empty'),
        }),
      };
    };

    const failResult = (code: 'move_failed' | 'entry_failed' | 'settings_failed', errMsg: string): MoveProblem => {
      syncProgress({ phase: 'rolling_back', current: '' });
      const rb = rollbackMovedDetailed(pairs, moved, moveFile);
      const incompleteRollback = rb.rollbackErrors.length > 0 || rb.inNewDir.length > 0;
      if (!incompleteRollback && migrate) {
        // 先写到新位置的入口脚本：没迁成就拿掉（这时还没有哪份配置指着它们）
        for (const name of markerState.writtenEntries!) {
          try { fs.rmSync(path.join(rt, name), { force: true }); } catch {}
        }
      }
      if (!incompleteRollback && createdTarget) {
        try {
          for (const p of moved) {
            const top = p.rel.split(path.sep)[0];
            if (top) pruneEmptyDirs(path.join(rt, top));
          }
          const rest = fs.readdirSync(rt).filter(n => n !== '.DS_Store' && n !== DATA_MARKER_FILE);
          if (rest.length === 0) {
            fs.rmSync(path.join(rt, DATA_MARKER_FILE), { force: true });
            if (fs.readdirSync(rt).length === 0) fs.rmdirSync(rt);
          }
        } catch {}
      }
      const sep = t('common.listSep');
      const detail = incompleteRollback
        ? t('cli.storage.move.partialRollbackDetail', {
          error: errMsg,
          rolledBack: rb.rolledBack,
          failed: rb.rollbackErrors.join('; ') || t('cli.storage.move.recoverUnknown'),
          newDir: tilde(rt),
          inNew: rb.inNewDir.length ? rb.inNewDir.join(sep) : t('conn.storage.empty'),
          oldDir: tilde(rf),
          inOld: rb.inOldDir.length ? rb.inOldDir.join(sep) : t('conn.storage.empty'),
        })
        : t('cli.storage.move.rolledBack', { error: errMsg, rolledBack: rb.rolledBack });
      if (incompleteRollback) {
        // 回滚有任何一项没成功时，标记和日志都留着，交给恢复逻辑以后收并拦住后续写入
        keepMarker = true;
        markerState.lastError = detail;
      }
      return {
        ok: false,
        code,
        from: rf,
        to: rt,
        fromDisplay: tilde(rf),
        toDisplay: tilde(rt),
        moved: 0,
        total: pairs.length,
        rolledBack: rb.rolledBack,
        partialRollback: incompleteRollback,
        inOldDir: rb.inOldDir,
        inNewDir: rb.inNewDir,
        ...(rb.rollbackErrors.length ? { rollbackErrors: rb.rollbackErrors } : {}),
        error: detail,
      };
    };

    if (migrate) {
      // 迁默认目录的第 1 步：先在新位置写好入口脚本。旧位置的照原样留着，这一步断了什么都不会坏。
      // 要写哪几个先记进标记，中途被打断时恢复逻辑照着拿掉
      const names = migrate.entryNames();
      syncProgress({ createdTarget, writtenEntries: names.filter(n => !exists(path.join(rt, n))) }, { force: true });
      if (markerLost) return markerLostResult('preparing');
      try { migrate.writeEntries(names); } catch (e) { return failResult('entry_failed', (e as Error)?.message || String(e)); }
    }

    // 先把搬家计划一次性落盘并 fsync，之后每搬一个文件只追加一行 begin/done（O(N) 写入，避免平方级重写）
    logFd = fs.openSync(logPath, 'w', 0o600);
    fs.writeSync(logFd, JSON.stringify({ op: 'plan', files: pairs.map(p => p.rel) }) + '\n');
    try { fs.fsyncSync(logFd); } catch {}
    syncProgress({ phase: 'moving', total: pairs.length, done: 0, createdTarget }, { force: true });

    let processed = 0;
    for (const p of pairs) {
      if (markerLost) return markerLostResult('moving');
      if (Date.now() - lastTouch > 15000) { touchLockDirs(rf); lastTouch = Date.now(); }
      appendLog({ op: 'begin', rel: p.rel });
      try {
        moveFile(p.src, p.dst, p.mode);
        moved.push(p);
        processed++;
        appendLog({ op: 'done', rel: p.rel });
        syncProgress(
          { done: moved.length, current: '' },
          { force: processed % 50 === 0 || processed === pairs.length },
        );
      } catch (e) {
        if (e && (e as NodeJS.ErrnoException).code === 'ENOENT' && !exists(p.src) && exists(rf)) {
          processed++;
          appendLog({ op: 'skip', rel: p.rel });
          syncProgress(
            { done: moved.length, current: '' },
            { force: processed % 50 === 0 || processed === pairs.length },
          );
          continue;
        }
        return failResult('move_failed', `${p.rel}: ${(e as Error).message}`);
      }
    }

    let migrated = null;
    if (migrate) {
      // 迁默认目录的第 3、4 步。进了 updating_configs 就只往前走：新位置的入口脚本可能已经被别的应用的配置指着了，
      // 这以后被打断，恢复逻辑会把剩下的补完，不会往回搬
      if (markerLost || !verifyOwnMovingMarker(mFile, token)) return markerLostResult('updating_configs');
      syncProgress({ phase: 'updating_configs', current: '' }, { force: true });
      if (markerLost) return markerLostResult('updating_configs');
      // 第 3 步：改别的应用配置里的路径。哪一份改不了只记下来不回头，反正第 4 步会在旧路径上留转发脚本
      let cfg: { updated: ConfigMigrationResult['updated']; errors: MigrationReport['configErrors'] } = { updated: [], errors: [] };
      try { cfg = migrate.updateConfigs(); } catch (e) { cfg.errors.push({ file: '', error: (e as Error)?.message || String(e) }); }
      // 第 4 步：旧位置的入口换成转发脚本
      syncProgress({ phase: 'writing_stubs', current: '' }, { force: true });
      let stubErrors: string[] = [];
      try { stubErrors = migrate.writeStubs() || []; } catch (e) { stubErrors = [(e as Error)?.message || String(e)]; }
      migrated = { updatedConfigs: cfg.updated, configErrors: cfg.errors, stubErrors };
    } else {
      // 进 saving_settings 之前核对标记还在且令牌仍是自己的；不是就停下按失败处理，绝不写设置或报成功
      if (markerLost || !verifyOwnMovingMarker(mFile, token)) {
        return markerLostResult('saving_settings');
      }

      syncProgress({ phase: 'saving_settings', current: '' }, { force: true });
      if (markerLost) {
        return markerLostResult('saving_settings');
      }
      const saved = await saveSettings(s => {
        s.storage = s.storage && typeof s.storage === 'object' ? s.storage : {};
        s.storage.dataDir = settingValue;
      }, { moveToken: token });
      if (!saved || !saved.ok) {
        let alreadyCommitted = false;
        if (!saved?.explicitRejection) {
          // 先切离 saving_settings，使任何迟到的 PATCH 都被应用拒绝，再重读一次设置确认到底写没写进去
          syncProgress({ phase: 'verifying_settings', current: '' }, { force: true });
          try {
            const actual = await currentConfiguredResolvedDir(defaultDir);
            if (actual === rt) alreadyCommitted = true;
          } catch {}
        }
        if (!alreadyCommitted) {
          return failResult('settings_failed', saved?.error || '保存设置失败');
        }
      }

      // 提交（committed）之前再次核对标记还在且令牌仍是自己的；不是就停下按失败处理并如实报告
      if (markerLost || !verifyOwnMovingMarker(mFile, token)) {
        return markerLostResult('committed', { settingsMayBeUpdated: true });
      }
    }

    syncProgress({ phase: 'committed', current: '' }, { force: true });
    if (markerLost && !migrate) {
      return markerLostResult('committed', { settingsMayBeUpdated: true });
    }
    if (moveData) {
      removeMovedMarker(rt);
      writeDataMarker(rt);
    }

    // 搬完后在旧目录留一个很小的跳转标记，任何进程准备在旧目录新建文件前看到它就改去新目录
    if (exists(rf)) {
      try { writeMovedMarker(rf, migrate?.movedTarget || rt); } catch {}
      if (moveData) {
        try { fs.rmSync(path.join(rf, DATA_MARKER_FILE), { force: true }); } catch {}
        // 提交收尾时顺手删掉旧目录 running/ 里进程已死的残留槽位，避免以后搬回旧目录时被拦
        cleanDeadRunningSlots(rf);
        // 只清源目录里搬空了的 Pigeon 子目录和残留临时文件，不删源目录本身
        for (const name of [...PIGEON_ENTRIES, 'running']) {
          const sub = path.join(rf, name);
          if (exists(sub)) pruneEmptyDirs(sub);
        }
        try {
          for (const name of fs.readdirSync(rf)) {
            if (/^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$/.test(name)) {
              fs.rmSync(path.join(rf, name), { force: true });
            }
          }
        } catch {}
      }
    }

    return {
      ok: true,
      from: rf,
      to: rt,
      fromDisplay: tilde(rf),
      toDisplay: tilde(rt),
      dataDir: settingValue,
      moved: moved.length,
      total: pairs.length,
      ...(migrated || {}),
    };
  };

  try {
    if (moveData && exists(rf)) {
      return await withLock(path.join(rf, 'journal.json'), () =>
        withLock(path.join(rf, 'lofts.json'), () =>
          withLock(path.join(rf, 'running'), runMove)));
    }
    return await runMove();
  } catch (e) {
    if (['moving', 'saving_settings', 'verifying_settings', 'rolling_back', 'updating_configs', 'writing_stubs'].includes(markerState.phase) && !markerLost) {
      keepMarker = true;
      markerState.lastError = (e as Error)?.message || String(e);
    }
    throw e;
  } finally {
    if (logFd != null) { try { fs.closeSync(logFd); } catch {} logFd = null; }
    if (keepMarker) {
      // 锁已释放、日志已关闭：标记为 stopped 交给恢复逻辑接管（即使本进程尚未退出也不会误判为仍在搬家）
      updateMovingMarker(mFile, { ...markerState, stopped: true, updatedAt: Date.now() });
    } else {
      releaseMovingMarker(mFile, token, logFile);
    }
  }
}

/* ---------- 默认目录从 ~/.pigeon 迁到 ~/.config/pigeon（或 $XDG_CONFIG_HOME/pigeon） ---------- */

// 这条命令是不是指着旧目录里的入口脚本（写成 ~/…、绝对路径，或者经链接指过去的都算）
function isLegacyEntryCommand(cmd: unknown, legacyDir: string, scriptName: string) {
  const s = String(cmd || '').trim();
  if (!s) return false;
  const expected = path.resolve(legacyDir, scriptName);
  const expanded = path.resolve(expand(s));
  if (expanded.toLowerCase() === expected.toLowerCase()) return true;
  try {
    if (realOf(expanded).toLowerCase() === realOf(expected).toLowerCase()) return true;
  } catch {}
  return false;
}

// hooks.json 里写的是脚本的绝对路径：HOME 本身经过链接时（/var → /private/var）两种写法都认
function legacyHookScriptVariants(legacyDir: string) {
  const raw = path.resolve(legacyDir, 'codex-hook.sh');
  const out = new Set([raw]);
  try { out.add(realOf(raw)); } catch {}
  return [...out];
}

// Pigeon 自己加进别的应用配置里的那几项：各家 MCP 配置里的 pigeon（catalog.mjs 里能自动添加的位置）和 Codex hooks.json 里的转发 hook。
// 对每一项调 visit({ kind, agent, place, file, text, command | scripts })，读不了的文件调 onError
function eachOwnConfigEntry(legacy: string, visit: (entry: ConfigEntry) => void, onError: (error: ConfigError) => void = () => {}) {
  for (const f of CATALOG) {
    for (const p of f.places.filter(x => x.kind !== 'manual')) {
      const file = expand(p.file!);
      try {
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
        let present = false, value: { command?: unknown } | null | undefined = null;
        if (p.kind === 'json') ({ present, value } = jsonFind(text, p.container!, serverName) as { present: boolean; value?: { command?: unknown } | null });
        else if (p.kind === 'toml') {
          const r = tomlFind(text, p.table!);
          // 用别的写法写的 pigeon（不是 [mcp_servers.pigeon] 这张表）不是 Pigeon 加的，不动
          if (r.other) continue;
          present = r.present; value = r.values;
        }
        if (!present || typeof value?.command !== 'string' || !isLegacyEntryCommand(value.command, legacy, 'pigeon-mcp')) continue;
        visit({ kind: 'mcp', family: f, p, agent: f.id, place: p.id, file, text, command: value.command });
      } catch (e) {
        onError({ kind: 'mcp', agent: f.id, place: p.id, file: tilde(file), error: (e as Error)?.message || String(e) });
      }
    }
  }
  const hooksFile = path.join(codexHome(), 'hooks.json');
  try {
    let text = null;
    try { text = fs.readFileSync(hooksFile, 'utf8'); } catch (e) { if (!e || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (text != null) {
      const scripts = legacyHookScriptVariants(legacy).filter(v => jsonFindHookCommands(text, v).length > 0);
      if (scripts.length) visit({ kind: 'hooks', agent: 'codex', place: 'hooks', file: hooksFile, text, scripts, command: jsonFindHookCommands(text, scripts[0])[0] });
    }
  } catch (e) {
    onError({ kind: 'hooks', agent: 'codex', place: 'hooks', file: tilde(hooksFile), error: (e as Error)?.message || String(e) });
  }
}

// 还有哪些配置指着旧目录里的入口脚本（pigeon doctor、pigeon data、接入页拿来提示）。
// 只看得到 Pigeon 自己加的那几项；你手动粘进别处的（DSH 的设置、别的 MCP 客户端）看不到，靠旧路径上的转发脚本照样能用
export function findLegacyPathRefs({ legacy = legacyDefaultDir(), target = defaultDataDir() } = {}) {
  // 还在用旧目录（没迁成）时配置指着旧位置是对的，不算
  if (process.env.PIGEON_HOME || sameDirPath(legacy, target) || usesLegacyDefault()) return [];
  const refs: LegacyPathRef[] = [];
  eachOwnConfigEntry(legacy, e => refs.push({
    kind: e.kind, agent: e.agent, place: e.place,
    label: e.kind === 'hooks' ? 'Codex hooks' : catText(`agents.${e.agent}.place.${e.place}`, e.p.label),
    file: tilde(e.file), command: String(e.command || ''),
  }));
  return refs;
}

// 新目录已经在用了，旧目录 ~/.pigeon 里却还有东西（没迁走的数据，或者还是真的入口脚本）：不合并也不删，只报告
export function findLegacyDirRemaining() {
  if (process.env.PIGEON_HOME) return null;
  const legacy = legacyDefaultDir(), target = defaultDataDir();
  if (sameDirPath(legacy, target) || usesLegacyDefault()) return null;
  const st = legacyDirState(legacy);
  // 设置里的数据目录就是 ~/.pigeon 本身（你自己指定的）：数据在那儿是对的
  const dataHere = st.hasData && !sameDirPath(pigeonDir(), legacy);
  if (!dataHere && !st.hasRealScripts) return null;
  return {
    dir: legacy, display: tilde(legacy), targetDir: target, targetDisplay: tilde(target),
    items: [...(dataHere ? st.dataNames : []), ...ENTRY_SCRIPTS.filter(n => exists(path.join(legacy, n)) && !isForwardingStub(path.join(legacy, n)))],
  };
}

// 默认目录还在旧位置（没轮到迁或者这次没迁成）：给 pigeon data、接入页说一声
export function findLegacyPending() {
  if (!usesLegacyDefault()) return null;
  const legacy = legacyDefaultDir(), target = defaultDataDir();
  return { dir: legacy, display: tilde(legacy), targetDir: target, targetDisplay: tilde(target) };
}

// 把别的应用配置里指着旧目录入口脚本的路径改成新位置的。走现有的“改别人配置”那一套：
// 先留底、记台账（op 是 migrate，能在“Pigeon 改过的文件”里看对比、还原），只换那一个路径字符串，注释、格式和别的项都不动。
// dataDir：台账记到哪个数据目录（迁移途中由迁移自己指定；平时不给，按现在的数据目录）
export function migrateExternalConfigPaths({ legacy = legacyDefaultDir(), target = defaultDataDir(), dataDir = '' } = {}) {
  const updated: ConfigMigrationResult['updated'] = [], errors: ConfigError[] = [];
  const newWrapper = path.join(target, 'pigeon-mcp'), newHook = path.join(target, 'codex-hook.sh');
  const why = t('cli.changes.why.migrate', { from: tilde(legacy), to: tilde(target) });
  if (dataDir) setSelfMoveBypass({ dataDir });
  try {
    eachOwnConfigEntry(legacy, e => {
      try {
        // 新位置得真有这个脚本才改，不然就是把配置指向不存在的文件
        const script = e.kind === 'hooks' ? newHook : newWrapper;
        if (!exists(script)) throw new Error(t('cli.storage.migrate.noScript', { file: tilde(script) }));
        const meta = e.kind === 'hooks'
          ? { agent: 'codex', place: 'hooks', op: 'migrate', effect: 'edit', kind: 'hooks', value: { script: newHook }, prevValue: { script: e.scripts[0] }, why }
          : { agent: e.agent, place: e.place, op: 'migrate', effect: 'edit', kind: e.p.kind, container: e.p.container, table: e.p.table, name: serverName,
            value: { command: newWrapper }, prevValue: { command: e.command }, why };
        const { changed, entry } = writeTracked(e.file, meta, cur => {
          if (cur == null) return cur;
          if (e.kind === 'hooks') return e.scripts.reduce<string | null>((txt, v) => jsonUpdateHookCommands(txt, v, newHook).text, cur);
          return e.p.kind === 'json'
            ? jsonSetString(cur, e.p.container!, serverName, 'command', newWrapper).text
            : tomlSetString(cur, e.p.table!, 'command', newWrapper).text;
        });
        if (changed) updated.push({ kind: e.kind, agent: e.agent, place: e.place, file: tilde(e.file), change: entry?.id || '' });
      } catch (err) {
        errors.push({ kind: e.kind, agent: e.agent, place: e.place, file: tilde(e.file), error: (err as Error)?.message || String(err) });
      }
    }, err => errors.push(err));
  } finally {
    if (dataDir) setSelfMoveBypass(null);
  }
  return { updated, errors };
}
// 迁到一半被打断、恢复时补做“改别人配置”这一步（见 common.mjs 的 recoverInterruptedMoveSync）
setDefaultMigrateConfigHook(({ from, to, dataDir }) => migrateExternalConfigPaths({ legacy: from, target: to, dataDir }));

// pigeon doctor、pigeon data 里关于旧目录的几句提示：还没迁成、两边都有东西、还有配置指着旧位置（附修法）
export function legacyNotices(st: {
  legacyPending?: ReturnType<typeof findLegacyPending>;
  legacyDirRemaining?: ReturnType<typeof findLegacyDirRemaining>;
  legacyPathRefs?: LegacyPathRef[]; defaultDataDirDisplay?: string;
} = {}) {
  const out = [];
  if (st.legacyPending) out.push(t('cli.storage.migrate.pending', { oldDir: st.legacyPending.display, newDir: st.legacyPending.targetDisplay }));
  if (st.legacyDirRemaining) out.push(t('cli.storage.migrate.bothExist', { oldDir: st.legacyDirRemaining.display, newDir: st.legacyDirRemaining.targetDisplay }));
  if (Array.isArray(st.legacyPathRefs) && st.legacyPathRefs.length && !st.legacyPending) {
    out.push(t('cli.storage.migrate.legacyRefs', { files: [...new Set(st.legacyPathRefs.map(r => r.file))].join(t('common.listSep')), dir: st.defaultDataDirDisplay || tilde(defaultDataDir()) }));
  }
  return out;
}

// pigeon data fix-paths：新目录已经在用，别的应用的配置却还指着旧目录的入口脚本（当时没改成、你还原过那一笔，或者新旧两边都有东西所以没自动迁）。
// 新位置缺的入口脚本从旧位置拷一份 → 改配置里的路径（记台账）→ 都改成了再把旧位置的真脚本换成转发脚本。数据一个都不碰
export function fixLegacyEntryPaths(): LegacyFixResult {
  if (process.env.PIGEON_HOME) return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride'), updated: [], errors: [] };
  const legacy = legacyDefaultDir(), target = defaultDataDir();
  if (sameDirPath(legacy, target)) return { ok: true, updated: [], errors: [] };
  // 还在用旧目录（没迁成）：配置指着旧位置是对的，等自动迁移
  if (usesLegacyDefault()) return { ok: false, code: 'pending', error: t('cli.storage.migrate.pending', { oldDir: tilde(legacy), newDir: tilde(target) }), updated: [], errors: [] };
  const mv = readMovingMarker();
  if (mv) return { ok: false, code: mv.alive ? 'move_in_progress' : 'move_interrupted', error: mv.alive ? t('cli.storage.move.inProgress', { pid: mv.pid || '?' }) : t('cli.storage.migrate.why.interrupted'), updated: [], errors: [] };
  const errors: LegacyFixResult['errors'] = [];
  const real: (n: string) => boolean = n => exists(path.join(legacy, n)) && !isForwardingStub(path.join(legacy, n));
  for (const n of ENTRY_SCRIPTS) {
    if (!real(n) || exists(path.join(target, n))) continue;
    try { copyExecutableAtomic(path.join(legacy, n), path.join(target, n)); } catch (e) { errors.push({ kind: 'entry', file: tilde(path.join(target, n)), error: (e as Error)?.message || String(e) }); }
  }
  const r = migrateExternalConfigPaths({ legacy, target });
  errors.push(...r.errors);
  if (!errors.length) {
    for (const n of ENTRY_SCRIPTS) {
      if (!real(n) || !exists(path.join(target, n))) continue;
      try { writeForwardingStub(path.join(legacy, n), path.join(target, n)); } catch (e) { errors.push({ kind: 'entry', file: tilde(path.join(legacy, n)), error: (e as Error)?.message || String(e) }); }
    }
  }
  return { ok: errors.length === 0, updated: r.updated, errors };
}

function copyExecutableAtomic(src: string, dst: string) {
  const buf = fs.readFileSync(src);
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dst);
}

// 第一次运行（任何 pigeon 命令、MCP 服务启动、应用启动时调的 pigeon data migrate-default）把旧默认目录 ~/.pigeon 迁到新默认目录。
// 搬文件用的就是换数据目录那一套（runStorageMove：全局标记、日志、锁、回滚、被打断后的恢复），顺序是：
//   1 在新位置写好入口脚本 → 2 搬数据 → 3 改别的应用配置里的路径（记台账）→ 4 旧位置的入口换成转发脚本、留跳转标记。
// 哪一步断了，别的应用的配置都不会指向不存在的文件。
// 不迁的情况：设了 PIGEON_HOME；旧目录里没有要迁的；新目录里已经有东西（两边都有：不合并不删，用新的，报告旧的还在）；
// 有在路上的活、上次搬家没恢复、数据盘没接着（这几种下次再试）。迁不了绝不让命令失败：照旧用 ~/.pigeon，在标准错误里说一句。
// 设置里 storage.dataDir 指着别处时数据不动，只迁入口脚本。
export async function autoMigrateDefaultDir({ moveFile = defaultMoveFile, quiet = false, onProgress }: Omit<MoveOptions, 'saveSettings'> & { quiet?: boolean } = {}): Promise<DefaultMigrationResult> {
  if (process.env.PIGEON_HOME) return { status: 'skipped', reason: 'env_override' };
  const legacy = legacyDefaultDir(), target = defaultDataDir();
  if (sameDirPath(legacy, target)) return { status: 'skipped', reason: 'same_dir' };
  const names = { oldDir: tilde(legacy), newDir: tilde(target) };
  const base = { from: legacy, to: target, fromDisplay: names.oldDir, toDisplay: names.newDir };
  const say: (msg: string) => void = msg => { if (!quiet) warnMigrateOnce(msg); };
  const defer = (reason: Extract<DefaultMigrationResult, { status: 'deferred' }>['reason'], detail: string, extra: { busy?: InFlightTask[] } = {}): DefaultMigrationResult => {
    const message = t('cli.storage.migrate.deferred', { ...names, reason: detail });
    say(message);
    return { status: 'deferred', reason, message, ...base, ...extra };
  };
  const bothExist = (): DefaultMigrationResult => {
    const message = t('cli.storage.migrate.bothExist', names);
    say(message);
    return { status: 'both_exist', message, ...base };
  };

  // 上次搬到一半的先收拾：别的进程正在搬就不掺和；死掉的那次由恢复逻辑搬回去或者补完
  const mv = readMovingMarker();
  if (mv) {
    if (mv.alive) return { status: 'deferred', reason: 'in_progress', ...base };
    const rec = recoverInterruptedMoveSync({ waitForLock: false, quiet });
    if (rec.recovered && rec.action === 'completed_default_migrate') {
      return { status: 'migrated', recovered: true, entriesOnly: !!rec.entriesOnly, ...base, moved: 0,
        updatedConfigs: rec.configsUpdated?.updated || [], configErrors: rec.configsUpdated?.errors || [] };
    }
    if (!rec.recovered) {
      if (rec.busy || rec.active) return { status: 'deferred', reason: 'in_progress', ...base };
      return defer('interrupted_move', t('cli.storage.migrate.why.interrupted'));
    }
  }

  const st = legacyDirState(legacy);
  if (!st.pending) return { status: 'skipped', reason: st.exists ? 'already_migrated' : 'no_legacy' };
  if (defaultDirOccupied(target)) return bothExist();

  // 设置里的数据目录指着别处：数据不动，只迁入口脚本和全局标记；台账记在那个数据目录里
  let custom = '';
  const cfgDataDir = storageConfig(readSettingsFile().raw).dataDir;
  if (cfgDataDir) {
    const v = validateStorageDir(cfgDataDir, { checkContents: false });
    if (v.ok && v.resolved) custom = path.resolve(v.resolved);
  }
  const entriesOnly = !!custom;
  const dataDir = entriesOnly ? custom : target;
  if (entriesOnly && !checkVolumeMounted(custom).ok) return defer('volume_unmounted', t('cli.storage.migrate.why.unmounted'));

  const src: (name: string) => string = name => path.join(legacy, name);
  let r;
  try {
    r = await runStorageMove({
      from: legacy, to: target, settingValue: '',
      migrate: {
        entriesOnly,
        movedTarget: dataDir,
        markerFile: path.join(legacy, MOVING_MARKER_FILE),
        busyDirs: [entriesOnly ? custom : legacy],
        recheck: () => (!legacyDirState(legacy).pending ? 'not_needed' : defaultDirOccupied(target) ? 'both_exist' : ''),
        entryNames: () => ENTRY_SCRIPTS.filter(n => exists(src(n)) && !isForwardingStub(src(n))),
        writeEntries: list => { for (const n of list) copyExecutableAtomic(src(n), path.join(target, n)); },
        updateConfigs: () => migrateExternalConfigPaths({ legacy, target, dataDir }),
        writeStubs: () => {
          const errors = [];
          for (const n of ENTRY_SCRIPTS) {
            try { writeForwardingStub(src(n), path.join(target, n)); } catch (e) { errors.push(`${n}: ${(e as Error)?.message || e}`); }
          }
          // DSH 的补丁里写着入口脚本的路径，下次起 DSH 时会在新位置重写一份
          try { fs.rmSync(src(DSH_PATCH_FILE), { force: true }); } catch {}
          return errors;
        },
      },
    }, { moveFile, onProgress });
  } catch (e) {
    return defer('error', (e as Error)?.message || String(e));
  }

  if (r.ok) {
    const lines = [t(entriesOnly ? 'cli.storage.migrate.doneEntries' : 'cli.storage.migrate.done', { ...names, n: r.moved })];
    if (r.updatedConfigs?.length) lines.push(t('cli.storage.migrate.configs', { list: r.updatedConfigs.map(x => x.file).join(t('common.listSep')) }));
    const bad = [...(r.configErrors || []).map(x => x.file).filter(Boolean)];
    if (bad.length) lines.push(t('cli.storage.migrate.configWarn', { list: bad.join(t('common.listSep')) }));
    if (r.stubErrors?.length) lines.push(t('cli.storage.migrate.stubWarn', { oldDir: names.oldDir, error: r.stubErrors.join('; ') }));
    const message = lines.join('\n');
    say(message);
    return { status: 'migrated', entriesOnly, message, ...base, moved: r.moved, updatedConfigs: r.updatedConfigs || [], configErrors: r.configErrors || [],
      ...(r.stubErrors?.length ? { stubErrors: r.stubErrors } : {}) };
  }
  if (r.code === 'not_needed') return { status: 'skipped', reason: 'already_migrated' };
  if (r.code === 'both_exist') return bothExist();
  if (r.code === 'move_in_progress') return { status: 'deferred', reason: 'in_progress', ...base };
  if (r.code === 'busy') return defer('busy', t('cli.storage.migrate.why.busy', { n: r.busy.length }), { busy: r.busy });
  return defer(r.code || 'error', r.error || r.code || '');
}

// 每个 agent 怎么发/收消息（以代码现状为准），供命令行 pigeon agents <id> 和 pigeon data 用
export function transportOf(id: string, raw = readSettingsFile().raw): { agent: string; outbound: string; inbound: string; configs: string[] } {
  const cid = canonId(id) || (isCustomId(id) ? id : '');
  const wrapper = tilde(path.join(entryDir(), 'pigeon-mcp'));
  if (cid === 'minimax') {
    return { agent: cid, outbound: t('conn.how.minimax.out'), inbound: t('conn.how.minimax.in'), configs: [] };
  }
  if (cid === 'claude') {
    return {
      agent: 'claude',
      outbound: t('conn.how.claude.out'),
      inbound: t('conn.how.claude.in'),
      configs: ['~/.claude/plugins', '~/Library/Application Support/Claude/claude_desktop_config.json'],
    };
  }
  if (cid === 'codex') {
    const f = familyOf('codex');
    return {
      agent: 'codex',
      outbound: t('conn.how.codex.out', { wrapper }),
      inbound: t('conn.how.codex.in'),
      configs: [tilde(expand(f!.places[0].file!)), tilde(expand('$CODEX_HOME/hooks.json'))],
    };
  }
  if (cid === 'deepseek') {
    const attachMcp = raw?.agents?.deepseek?.attachMcp !== false;
    const patch = tilde(path.join(entryDir(), DSH_PATCH_FILE));
    return {
      agent: 'deepseek',
      outbound: t(attachMcp ? 'conn.how.dsh.out' : 'conn.how.dsh.outOff', { wrapper, patch }),
      inbound: t('conn.how.dsh.in'),
      configs: [patch],
    };
  }
  if (cid === 'antigravity') {
    const via = raw?.agents?.antigravity?.via || 'auto';
    const f = familyOf('antigravity');
    return {
      agent: 'antigravity',
      outbound: t('conn.how.agy.out', { wrapper }),
      inbound: t('conn.how.agy.in', { via }),
      configs: [tilde(expand(f!.places[0].file!))],
    };
  }
  const f = familyOf(cid);
  const configs = f ? f.places.filter(p => p.file).map(p => tilde(expand(p.file!))) : [];
  return {
    agent: cid || id,
    outbound: t(cid === 'opencode' ? 'cli.acp.receiveOnly' : 'conn.how.other.out', { wrapper }),
    inbound: t(f?.receive === 'acp' ? 'cli.acp.inbound' : 'conn.how.other.in'),
    configs,
  };
}
