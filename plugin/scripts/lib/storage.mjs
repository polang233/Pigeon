// 存储与连接信息：数据目录、各类文件占多大、留多久、换目录并搬家，以及每个 agent 怎么发/收消息。
// 网页的 GET /api/storage、POST /api/storage/move 和命令行的 pigeon data、pigeon agents <id> 都走这里。
// 入口脚本（pigeon-mcp、codex-hook.sh）与全局搬家标记（.pigeon-moving.json）固定留在 ~/.pigeon/，不在搬家清单里，免得别的应用的配置断掉。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  homeDir, entryDir, pigeonDir, tmpDir, storageConfig, validateStorageDir, dataDirState,
  readSettingsFile, readJson, patchSettings, withLock, pidAlive, CODEX_DEFAULTS,
  DATA_MARKER_FILE, MOVED_MARKER_FILE, movingMarkerFile, readMovingMarker,
  recoverInterruptedMoveSync, writeDataMarker, writeMovedMarker, removeMovedMarker,
  hasDataMarker, isLegacyDefaultDataDir, localHostname, procStartTimeMs,
  removeMovingMarkerIfToken, request,
} from './common.mjs';
import { familyOf, canonId, isCustomId, tilde, expand } from './catalog.mjs';
import { t } from './i18n.mjs';

// 搬家清单：只搬 Pigeon 的数据和台账；入口脚本（pigeon-mcp、codex-hook.sh）固定留在 ~/.pigeon/ 不跟着搬
export const PIGEON_ENTRIES = [
  'journal.json', 'lofts.json', 'dispatch.json', 'mcp-seen.json', 'reads.jsonl',
  'bodies', 'answers', 'trails', 'runs', 'changes', 'tmp', 'models',
];

// 随数据一起搬走的坏文件留底（journal.json.bad-*、lofts.json.bad-*）
export const isPigeonBackupFile = name => /^(journal|lofts)\.json\.bad-/.test(String(name || ''));

// Pigeon 留在数据目录里的锁与原子写临时文件（清理时顺带删，搬家收尾时清掉残留）
export const isPigeonLockOrTemp = name => {
  const s = String(name || '');
  if (s === 'journal.json.lock' || s === 'lofts.json.lock' || s === 'running.lock') return true;
  if (/^(journal\.json|lofts\.json|running)\.lock\./.test(s)) return true;
  if (/^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$/.test(s)) return true;
  if (/^\.(pigeon-data|pigeon-moved)\.\d+\.\d+\.tmp$/.test(s)) return true;
  return false;
};

// 自定义目录下 reset 清理时允许删的固定条目（含运行中锁、标记文件、各类锁）；永远不整个删掉用户指定的目录
export const PIGEON_CUSTOM_RESET_ENTRIES = [
  ...PIGEON_ENTRIES, 'running', DATA_MARKER_FILE, MOVED_MARKER_FILE,
  'journal.json.lock', 'lofts.json.lock', 'running.lock',
];

const RESET_SET = new Set(PIGEON_CUSTOM_RESET_ENTRIES);

// 扫描自定义数据目录里所有属于 Pigeon 的文件/子目录（固定清单 + .bad-* + 锁/临时文件）
export function listCustomResetTargets(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(n => RESET_SET.has(n) || isPigeonBackupFile(n) || isPigeonLockOrTemp(n));
}

const IN_FLIGHT_STATES = new Set(['asking', 'queued', 'flying', 'delivered']);
const exists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };

export function measure(p) {
  let size = 0, files = 0;
  const walk = q => {
    let st;
    try { st = fs.lstatSync(q); } catch { return; }
    if (st.isDirectory()) {
      let names = [];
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

export function fmtSize(n) {
  if (!n || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

// 从 runs/*.meta.json 统计生图目录和总大小
function imageStats(dataDir, imageDir) {
  const runs = path.join(dataDir, 'runs');
  const dirs = new Set();
  const seenFiles = new Set();
  let size = 0, files = 0;
  let names = [];
  try { names = fs.readdirSync(runs).filter(n => n.endsWith('.meta.json')); } catch {}
  for (const n of names) {
    const m = readJson(path.join(runs, n), null);
    for (const f of m?.files || []) {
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
  recoverInterruptedMoveSync();
  const cfg = storageConfig(raw);
  const state = dataDirState(raw);
  const dataDir = state.dir;
  const defaultDataDir = path.join(homeDir(), '.pigeon');
  const fixedEntry = entryDir();
  const effectiveTmp = state.unmounted
    ? (cfg.tmpDir ? (validateStorageDir(cfg.tmpDir, { kind: 'tmpDir' }).resolved || path.join(dataDir, 'tmp')) : path.join(dataDir, 'tmp'))
    : tmpDir();
  const imageDir = (raw?.codex?.imageDir && String(raw.codex.imageDir).trim()) || CODEX_DEFAULTS.imageDir;

  // 老的默认 ~/.pigeon 如果还没有标记文件，顺手补上
  if (!state.unmounted && !hasDataMarker(dataDir) && isLegacyDefaultDataDir(dataDir)) {
    try { writeDataMarker(dataDir); } catch {}
  }

  const img = state.unmounted
    ? { dirs: [], size: 0, files: 0, display: imageDir }
    : imageStats(dataDir, imageDir);

  const item = (id, p, keep, extra = {}) => {
    const m = state.unmounted ? { size: 0, files: 0 } : measure(p);
    return { id, path: p, display: tilde(p), size: m.size, files: m.files, keep, ...extra };
  };

  const items = [
    item('journal', path.join(dataDir, 'journal.json'), 'days', { keepDays: cfg.keepDays }),
    item('bodies', path.join(dataDir, 'bodies'), 'days', { keepDays: cfg.keepDays }),
    item('answers', path.join(dataDir, 'answers'), 'days', { keepDays: cfg.keepDays }),
    item('trails', path.join(dataDir, 'trails'), 'days', { keepDays: cfg.keepDays }),
    item('runs', path.join(dataDir, 'runs'), 'days', { keepDays: cfg.keepDays }),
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

  return {
    ok: true,
    dataDir,
    dataDirDisplay: tilde(dataDir),
    defaultDataDir,
    defaultDataDirDisplay: tilde(defaultDataDir),
    configuredDataDir: cfg.dataDir,
    envOverride: state.envOverride,
    volumeUnmounted: state.unmounted,
    ...(state.unmounted ? { volume: state.volume, mountPath: state.mountPath, unavailableError: state.error } : {}),
    ...(moving ? { moving } : {}),
    keepDays: cfg.keepDays,
    tmpDir: effectiveTmp,
    tmpDirDisplay: tilde(effectiveTmp),
    configuredTmpDir: cfg.tmpDir,
    wrapper: tilde(path.join(fixedEntry, 'pigeon-mcp')),
    hookScript: tilde(path.join(fixedEntry, 'codex-hook.sh')),
    imageDir,
    items,
  };
}

// 只把设置里的 storage.dataDir 改回空串（默认 ~/.pigeon），不搬数据。
// 外接盘没接着时让用户切回默认目录，原来的数据仍留在那个盘上。
export async function resetStorageDataDir({ saveSettings = patchSettings } = {}) {
  if (process.env.PIGEON_HOME) {
    return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
  }
  recoverInterruptedMoveSync();
  const mv = readMovingMarker();
  if (mv && mv.alive) {
    return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: mv.pid }) };
  }
  const st = dataDirState();
  const saved = await saveSettings(s => {
    s.storage = s.storage && typeof s.storage === 'object' ? s.storage : {};
    s.storage.dataDir = '';
  });
  if (!saved || !saved.ok) {
    return { ok: false, code: 'settings_failed', error: saved?.error || '保存设置失败' };
  }
  const defaultDir = path.join(homeDir(), '.pigeon');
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

// 查当前数据目录里有没有在路上的活（journal.json 里未终结的纸条 + running/ 里还活着的 pigeon run）
export function findInFlightTasks(dir = pigeonDir()) {
  const busy = [];
  const j = readJson(path.join(dir, 'journal.json'), null);
  for (const n of Array.isArray(j?.notes) ? j.notes : []) {
    if (n && IN_FLIGHT_STATES.has(n.state)) {
      busy.push({ id: String(n.band || ''), kind: 'note', state: n.state, title: String(n.preview || n.to?.title || n.band || '') });
    }
  }
  const runLockDir = path.join(dir, 'running');
  let names = [];
  try { names = fs.readdirSync(runLockDir); } catch {}
  for (const name of names) {
    const dot = name.indexOf('.');
    if (dot <= 0) continue;
    const pid = Number(name.slice(0, dot));
    const taskId = name.slice(dot + 1);
    if (!pid || !taskId || !pidAlive(pid)) continue;
    const meta = readJson(path.join(dir, 'runs', `${taskId}.meta.json`), null);
    busy.push({ id: taskId, kind: 'run', state: 'running', title: String(meta?.title || taskId) });
  }
  return busy;
}

function collectFiles(srcRoot, dstRoot, rel, pairs) {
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

function defaultMoveFile(src, dst, mode) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  try {
    fs.renameSync(src, dst);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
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

function pruneEmptyDirs(dir) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (!st.isDirectory() || st.isSymbolicLink()) return;
  for (const name of fs.readdirSync(dir)) pruneEmptyDirs(path.join(dir, name));
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {}
}

function rollbackMovedDetailed(allPairs, movedPairs, moveFile) {
  let rolledBack = 0;
  const rollbackErrors = [];
  for (let i = movedPairs.length - 1; i >= 0; i--) {
    const p = movedPairs[i];
    try {
      moveFile(p.dst, p.src, p.mode);
      rolledBack++;
    } catch (e) {
      rollbackErrors.push(`${p.rel}: ${e.message}`);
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

function acquireMovingMarker(initial) {
  const file = movingMarkerFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify(initial, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return { ok: true, file };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const cur = readMovingMarker();
      if (cur && cur.alive) {
        return { ok: false, pid: cur.pid };
      }
      recoverInterruptedMoveSync();
      // 如果恢复失败留下文件且不是活进程，避免死循环
      if (attempt === 1) return { ok: false, pid: cur?.pid || 0, stale: true };
    }
  }
  return { ok: false, pid: 0 };
}

function updateMovingMarker(file, state) {
  try {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, JSON.stringify(state, null, 2)); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch {}
}

function releaseMovingMarker(file, token, logFile = '') {
  removeMovingMarkerIfToken(file, token, { logFile });
}

async function currentConfiguredResolvedDir(defaultDir) {
  let raw = null;
  const r = await request('GET', '/api/settings', null, 2000);
  if (r && r.status === 200 && r.json && typeof r.json === 'object') raw = r.json;
  else raw = readSettingsFile().raw;
  const cfg = storageConfig(raw).dataDir;
  if (!cfg) return path.resolve(defaultDir);
  const v = validateStorageDir(cfg, { checkContents: false });
  return v.ok && v.resolved ? path.resolve(v.resolved) : path.resolve(defaultDir);
}

function touchLockDirs(rf) {
  const now = new Date();
  for (const name of ['journal.json.lock', 'lofts.json.lock', 'running.lock']) {
    try { fs.utimesSync(path.join(rf, name), now, now); } catch {}
  }
}

// 一步换目录并搬数据：来源固定是现在的数据目录，去向必须经过校验。
// 流程：先恢复上次中断的搬家 → 写全局搬家标记 .pigeon-moving.json → 锁住源目录的 journal/lofts/running →
// 查在路上的活（有就拒绝）→ 搬清单与 .bad-* 文件（实时更新进度）→ 全部成功才改设置（带 moveToken）→
// 在旧目录留 .pigeon-moved 跳转标记 → 释放锁并删全局搬家标记；中途出错尽量搬回并逐项报告新旧目录里的文件。
export async function moveStorageData(toInput, { moveFile = defaultMoveFile, saveSettings = patchSettings, onProgress } = {}) {
  if (process.env.PIGEON_HOME) {
    return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
  }
  recoverInterruptedMoveSync();

  const srcState = dataDirState();
  if (srcState.unmounted) {
    return { ok: false, code: 'volume_unmounted', volume: srcState.volume, error: srcState.error };
  }
  const fromDir = srcState.dir;
  const defaultDir = path.join(homeDir(), '.pigeon');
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

  const token = crypto.randomBytes(8).toString('hex');
  const logFile = `.pigeon-moving-${token}.log`;
  const nowStart = Date.now();
  const markerState = {
    version: 1,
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
  const acq = acquireMovingMarker(markerState);
  if (!acq.ok) {
    return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: acq.pid || '?' }) };
  }
  const mFile = acq.file;
  const logPath = path.join(path.dirname(mFile), logFile);
  let logFd = null;
  let lastMarkerWrite = 0;

  const appendLog = (entry) => {
    if (logFd == null) return;
    try { fs.writeSync(logFd, JSON.stringify(entry) + '\n'); } catch {}
  };

  const syncProgress = (patch, { force = true } = {}) => {
    const now = Date.now();
    Object.assign(markerState, patch, { updatedAt: now });
    if (force || now - lastMarkerWrite >= 150) {
      updateMovingMarker(mFile, markerState);
      lastMarkerWrite = now;
    }
    if (onProgress) onProgress({ phase: markerState.phase, done: markerState.done, total: markerState.total, current: markerState.current });
  };

  const runMove = async () => {
    const busy = findInFlightTasks(rf);
    if (busy.length > 0) {
      const list = busy.map(b => (b.title && b.title !== b.id ? `${b.id}（${b.title}）` : b.id)).join(t('common.listSep'));
      return { ok: false, code: 'busy', busy, error: t('cli.storage.move.busy', { n: busy.length, list }) };
    }

    const pairs = [];
    if (exists(rf)) {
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
    writeDataMarker(rt);
    // 先把搬家计划一次性落盘并 fsync，之后每搬一个文件只追加一行 begin/done（O(N) 写入，避免平方级重写）
    logFd = fs.openSync(logPath, 'w', 0o600);
    fs.writeSync(logFd, JSON.stringify({ op: 'plan', files: pairs.map(p => p.rel) }) + '\n');
    try { fs.fsyncSync(logFd); } catch {}
    syncProgress({ phase: 'moving', total: pairs.length, done: 0, createdTarget }, { force: true });

    const moved = [];
    let lastTouch = Date.now();
    const failResult = (code, errMsg) => {
      syncProgress({ phase: 'rolling_back', current: '' });
      const rb = rollbackMovedDetailed(pairs, moved, moveFile);
      if (rb.rollbackErrors.length === 0 && createdTarget) {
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
      const detail = rb.rollbackErrors.length
        ? t('cli.storage.move.partialRollbackDetail', {
          error: errMsg,
          rolledBack: rb.rolledBack,
          failed: rb.rollbackErrors.join('; '),
          newDir: tilde(rt),
          inNew: rb.inNewDir.length ? rb.inNewDir.join(sep) : t('conn.storage.empty'),
          oldDir: tilde(rf),
          inOld: rb.inOldDir.length ? rb.inOldDir.join(sep) : t('conn.storage.empty'),
        })
        : t('cli.storage.move.rolledBack', { error: errMsg, rolledBack: rb.rolledBack });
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
        partialRollback: rb.rollbackErrors.length > 0,
        inOldDir: rb.inOldDir,
        inNewDir: rb.inNewDir,
        ...(rb.rollbackErrors.length ? { rollbackErrors: rb.rollbackErrors } : {}),
        error: detail,
      };
    };

    let processed = 0;
    for (const p of pairs) {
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
        if (e && e.code === 'ENOENT' && !exists(p.src) && exists(rf)) {
          processed++;
          appendLog({ op: 'skip', rel: p.rel });
          syncProgress(
            { done: moved.length, current: '' },
            { force: processed % 50 === 0 || processed === pairs.length },
          );
          continue;
        }
        return failResult('move_failed', `${p.rel}: ${e.message}`);
      }
    }

    syncProgress({ phase: 'saving_settings', current: '' }, { force: true });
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

    syncProgress({ phase: 'committed', current: '' }, { force: true });
    removeMovedMarker(rt);
    writeDataMarker(rt);

    // 搬完后在旧目录留一个很小的跳转标记，任何进程准备在旧目录新建文件前看到它就改去新目录
    if (exists(rf)) {
      try { writeMovedMarker(rf, rt); } catch {}
      try { fs.rmSync(path.join(rf, DATA_MARKER_FILE), { force: true }); } catch {}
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

    return {
      ok: true,
      from: rf,
      to: rt,
      fromDisplay: tilde(rf),
      toDisplay: tilde(rt),
      dataDir: settingValue,
      moved: moved.length,
      total: pairs.length,
    };
  };

  try {
    if (exists(rf)) {
      return await withLock(path.join(rf, 'journal.json'), () =>
        withLock(path.join(rf, 'lofts.json'), () =>
          withLock(path.join(rf, 'running'), runMove)));
    }
    return await runMove();
  } finally {
    if (logFd != null) { try { fs.closeSync(logFd); } catch {} logFd = null; }
    releaseMovingMarker(mFile, token, logFile);
  }
}

// 每个 agent 怎么发/收消息（以代码现状为准），供命令行 pigeon agents <id> 和 pigeon data 用
export function transportOf(id, raw = readSettingsFile().raw) {
  const cid = canonId(id) || (isCustomId(id) ? id : '');
  const wrapper = tilde(path.join(entryDir(), 'pigeon-mcp'));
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
      configs: [tilde(expand(f.places[0].file)), tilde(expand('$CODEX_HOME/hooks.json'))],
    };
  }
  if (cid === 'deepseek') {
    const f = familyOf('deepseek');
    const autoPlace = f?.places?.find(p => p.kind !== 'manual');
    return {
      agent: 'deepseek',
      outbound: autoPlace ? t('conn.how.dsh.outAuto', { wrapper, file: tilde(expand(autoPlace.file)) }) : t('conn.how.dsh.out', { wrapper }),
      inbound: t('conn.how.dsh.in'),
      configs: autoPlace ? [tilde(expand(autoPlace.file))] : [],
    };
  }
  if (cid === 'antigravity') {
    const via = raw?.agents?.antigravity?.via || 'auto';
    const f = familyOf('antigravity');
    return {
      agent: 'antigravity',
      outbound: t('conn.how.agy.out', { wrapper }),
      inbound: t('conn.how.agy.in', { via }),
      configs: [tilde(expand(f.places[0].file))],
    };
  }
  const f = familyOf(cid);
  const configs = f ? f.places.filter(p => p.file).map(p => tilde(expand(p.file))) : [];
  return {
    agent: cid || id,
    outbound: t('conn.how.other.out', { wrapper }),
    inbound: t('conn.how.other.in'),
    configs,
  };
}
