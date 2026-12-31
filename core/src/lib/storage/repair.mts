import fs from 'node:fs';
import path from 'node:path';
import {
  dataDirState, activeDefaultDir, patchSettings, withLockSync, LockBusy, readMovingMarker,
  recoverInterruptedMoveSync, removeMovedMarker, removeMovingMarkerIfToken, readMovingLog,
  collectManifestFiles, cleanDeadLocksInDir, checkVolumeMounted, volumeUnmountedMessage,
} from '../common.mjs';
import { tilde } from '../catalog.mjs';
import { t } from '../i18n.mjs';
import { exists } from './scan.mjs';
import type { MovePhase } from '../common.mjs';
import type { MovePaths, MoveOptions } from './move.mjs';

export type StorageResetResult =
  | { ok: true; previousDataDir: string; previousDataDirDisplay: string; volume: string; dataDir: ''; defaultDataDir: string; defaultDataDirDisplay: string }
  | { ok: false; code: 'env_override' | 'move_in_progress' | 'settings_failed'; error: string }
  | (MovePaths & { ok: false; code: 'move_interrupted'; error: string; reason: string });
export type AbandonResult =
  | { ok: false; code: 'no_interrupted_move' | 'move_in_progress' | 'recover_busy' | 'io'; error: string; pid?: number }
  | (MovePaths & { ok: true; abandoned: true; phase: MovePhase | ''; fromAccessible: boolean; toAccessible: boolean;
      fromError?: string; toError?: string; inOldDir: string[]; inNewDir: string[]; plannedFiles?: string[] });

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
