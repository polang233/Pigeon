// 存储与连接信息：数据目录、各类文件占多大、留多久、换目录并搬家、旧默认目录自动迁移，以及每个 agent 怎么发/收消息。
// 网页的 GET /api/storage、POST /api/storage/move 和命令行的 pigeon data、pigeon agents <id> 都走这里。
// 入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）与全局搬家标记（.pigeon-moving.json）固定留在默认入口目录（~/.config/pigeon 或 $XDG_CONFIG_HOME/pigeon），不在搬家清单里，免得别的应用的配置断掉。
import path from 'node:path';
import {
  entryDir, pigeonDir, tmpDir, storageConfig, validateStorageDir, dataDirState, defaultDataDir,
  activeDefaultDir, legacyDefaultDir, legacyDirState, usesLegacyDefault, sameDirPath, readSettingsFile,
  CODEX_DEFAULTS, outputsConfig, DSH_PATCH_FILE, ENTRY_SCRIPTS, readMovingMarker, recoverInterruptedMoveSync,
  writeDataMarker, hasDataMarker, isLegacyDefaultDataDir, PIGEON_ENTRIES, isPigeonBackupFile,
  isPigeonLockOrTemp, isForwardingStub, setDefaultMigrateConfigHook,
} from './common.mjs';
import { familyOf, canonId, isCustomId, tilde, expand } from './catalog.mjs';
import { t } from './i18n.mjs';
import { exists, measure, imageStats } from './storage/scan.mjs';
import { findLegacyPathRefs, migrateExternalConfigPaths } from './storage/configs.mjs';
import type { StorageItem } from './storage/scan.mjs';
import type { LegacyPathRef } from './storage/configs.mjs';
import { acpReceiveOnly } from './acp-agents.mjs';

export {
  PIGEON_CUSTOM_RESET_ENTRIES, listCustomResetTargets, measure, fmtSize, projectCopiesOf, findInFlightTasks,
} from './storage/scan.mjs';
export type { StorageItem, InFlightTask } from './storage/scan.mjs';
export { findLegacyPathRefs, migrateExternalConfigPaths, fixLegacyEntryPaths } from './storage/configs.mjs';
export type { LegacyPathRef, LegacyFixResult } from './storage/configs.mjs';
export { moveStorageData } from './storage/move.mjs';
export type { MoveProgress, MoveOptions, StorageMoveResult } from './storage/move.mjs';
export { autoMigrateDefaultDir } from './storage/default.mjs';
export type { DefaultMigrationResult } from './storage/default.mjs';
export { resetStorageDataDir, abandonInterruptedMove } from './storage/repair.mjs';
export type { StorageResetResult, AbandonResult } from './storage/repair.mjs';

export type StorageSnapshot = ReturnType<typeof storageSnapshot>;

export { PIGEON_ENTRIES, isPigeonBackupFile, isPigeonLockOrTemp };

export function storageSnapshot(raw = readSettingsFile().raw) {
  const windows = process.platform === 'win32';
  const rec = windows ? null : recoverInterruptedMoveSync();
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
  if (!windows && !state.unmounted && !hasDataMarker(dataDir) && isLegacyDefaultDataDir(dataDir)) {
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
  const legacyPathRefs = windows ? [] : findLegacyPathRefs();
  const legacyDirRemaining = windows ? null : findLegacyDirRemaining();
  const legacyPending = windows ? null : findLegacyPending();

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
    outbound: t(acpReceiveOnly(cid) ? 'cli.acp.receiveOnly' : 'conn.how.other.out', { wrapper }),
    inbound: t(f?.receive === 'acp' ? 'cli.acp.inbound' : 'conn.how.other.in'),
    configs,
  };
}
