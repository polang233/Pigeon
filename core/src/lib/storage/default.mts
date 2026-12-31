import fs from 'node:fs';
import path from 'node:path';
import {
  storageConfig, validateStorageDir, defaultDataDir, legacyDefaultDir, legacyDirState, defaultDirOccupied,
  sameDirPath, readSettingsFile, MOVING_MARKER_FILE, DSH_PATCH_FILE, ENTRY_SCRIPTS, readMovingMarker,
  recoverInterruptedMoveSync, checkVolumeMounted, isForwardingStub, writeForwardingStub, warnMigrateOnce,
} from '../common.mjs';
import { tilde } from '../catalog.mjs';
import { t } from '../i18n.mjs';
import { exists } from './scan.mjs';
import { migrateExternalConfigPaths, copyExecutableAtomic } from './configs.mjs';
import { defaultMoveFile, runStorageMove } from './move.mjs';
import type { InFlightTask } from './scan.mjs';
import type { MovePaths, MigrationReport, MoveOptions, MoveProblem } from './move.mjs';

export type DefaultMigrationResult =
  | { status: 'skipped'; reason: 'env_override' | 'same_dir' | 'already_migrated' | 'no_legacy' }
  | (MovePaths & { status: 'both_exist'; message: string })
  | (MovePaths & { status: 'deferred'; reason: MoveProblem['code'] | 'error' | 'in_progress' | 'interrupted_move'; message?: string; busy?: InFlightTask[] })
  | (MovePaths & MigrationReport & { status: 'migrated'; entriesOnly: boolean; moved: number; recovered?: true; message?: string });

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
