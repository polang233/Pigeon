// 存储与连接信息：数据目录、各类文件占多大、留多久、换目录并搬家，以及每个 agent 怎么发/收消息。
// 网页的 GET /api/storage、POST /api/storage/move 和命令行的 pigeon data、pigeon agents <id> 都走这里。
// 入口脚本（pigeon-mcp、codex-hook.sh）固定留在 ~/.pigeon/，不在搬家清单里，免得别的应用的配置断掉。
import fs from 'node:fs';
import path from 'node:path';
import {
  HOME, entryDir, pigeonDir, tmpDir, storageConfig, validateStorageDir,
  readSettingsFile, readJson, patchSettings, withLock, pidAlive, CODEX_DEFAULTS,
} from './common.mjs';
import { familyOf, canonId, isCustomId, tilde, expand } from './catalog.mjs';
import { t } from './i18n.mjs';

// 搬家清单：只搬 Pigeon 的数据和台账；入口脚本（pigeon-mcp、codex-hook.sh）固定留在 ~/.pigeon/ 不跟着搬
export const PIGEON_ENTRIES = [
  'journal.json', 'lofts.json', 'dispatch.json', 'mcp-seen.json', 'reads.jsonl',
  'bodies', 'answers', 'trails', 'runs', 'changes', 'tmp', 'models',
];

// 自定义目录下 reset 清理时允许删的条目（含运行中锁和任务记录锁）；永远不整个删掉用户指定的目录
export const PIGEON_CUSTOM_RESET_ENTRIES = [...PIGEON_ENTRIES, 'running', 'journal.json.lock'];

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
  const cfg = storageConfig(raw);
  const dataDir = pigeonDir();
  const defaultDataDir = path.join(HOME, '.pigeon');
  const fixedEntry = entryDir();
  const effectiveTmp = tmpDir();
  const imageDir = (raw?.codex?.imageDir && String(raw.codex.imageDir).trim()) || CODEX_DEFAULTS.imageDir;
  const img = imageStats(dataDir, imageDir);

  const item = (id, p, keep, extra = {}) => {
    const m = measure(p);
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

  return {
    ok: true,
    dataDir,
    dataDirDisplay: tilde(dataDir),
    defaultDataDir,
    defaultDataDirDisplay: tilde(defaultDataDir),
    configuredDataDir: cfg.dataDir,
    envOverride: !!process.env.PIGEON_HOME,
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
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, mode);
      fs.unlinkSync(src);
    }
  }
}

function pruneEmptyDirs(dir) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (!st.isDirectory()) return;
  for (const name of fs.readdirSync(dir)) pruneEmptyDirs(path.join(dir, name));
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {}
}

function rollbackMoved(movedPairs, moveFile) {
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
  return { rolledBack, rollbackErrors };
}

// 一步换目录并搬数据：来源固定是现在的数据目录，去向必须经过校验。
// 先查在路上的活（有就拒绝并列出），拿任务记录锁，搬清单里的文件，全部成功才改设置；中途出错停下、尽量搬回并如实报告。
export async function moveStorageData(toInput, { moveFile = defaultMoveFile, saveSettings = patchSettings } = {}) {
  if (process.env.PIGEON_HOME) {
    return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
  }
  const fromDir = pigeonDir();
  const defaultDir = path.join(HOME, '.pigeon');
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

  const runMove = async () => {
    const busy = findInFlightTasks(rf);
    if (busy.length > 0) {
      const list = busy.map(b => (b.title && b.title !== b.id ? `${b.id}（${b.title}）` : b.id)).join(t('common.listSep'));
      return { ok: false, code: 'busy', busy, error: t('cli.storage.move.busy', { n: busy.length, list }) };
    }

    const pairs = [];
    if (exists(rf)) {
      for (const name of PIGEON_ENTRIES) {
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

    fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
    const moved = [];
    for (const p of pairs) {
      try {
        moveFile(p.src, p.dst, p.mode);
        moved.push(p);
      } catch (e) {
        const rb = rollbackMoved(moved, moveFile);
        const detail = rb.rollbackErrors.length
          ? t('cli.storage.move.partialRollback', { error: `${p.rel}: ${e.message}`, rolledBack: rb.rolledBack, failed: rb.rollbackErrors.join('; ') })
          : t('cli.storage.move.rolledBack', { error: `${p.rel}: ${e.message}`, rolledBack: rb.rolledBack });
        return {
          ok: false,
          code: 'move_failed',
          from: rf,
          to: rt,
          moved: 0,
          rolledBack: rb.rolledBack,
          ...(rb.rollbackErrors.length ? { rollbackErrors: rb.rollbackErrors } : {}),
          error: detail,
        };
      }
    }

    const saved = await saveSettings(s => {
      s.storage = s.storage && typeof s.storage === 'object' ? s.storage : {};
      s.storage.dataDir = settingValue;
    });
    if (!saved || !saved.ok) {
      const rb = rollbackMoved(moved, moveFile);
      const errMsg = saved?.error || '保存设置失败';
      const detail = rb.rollbackErrors.length
        ? t('cli.storage.move.partialRollback', { error: errMsg, rolledBack: rb.rolledBack, failed: rb.rollbackErrors.join('; ') })
        : t('cli.storage.move.rolledBack', { error: errMsg, rolledBack: rb.rolledBack });
      return {
        ok: false,
        code: 'settings_failed',
        from: rf,
        to: rt,
        moved: 0,
        rolledBack: rb.rolledBack,
        ...(rb.rollbackErrors.length ? { rollbackErrors: rb.rollbackErrors } : {}),
        error: detail,
      };
    }

    // 只清源目录里搬空了的 Pigeon 子目录，不删源目录本身
    for (const name of PIGEON_ENTRIES) {
      const sub = path.join(rf, name);
      if (exists(sub)) pruneEmptyDirs(sub);
    }

    return {
      ok: true,
      from: rf,
      to: rt,
      fromDisplay: tilde(rf),
      toDisplay: tilde(rt),
      dataDir: settingValue,
      moved: moved.length,
    };
  };

  if (exists(rf)) {
    return withLock(path.join(rf, 'journal.json'), runMove);
  }
  return runMove();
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
