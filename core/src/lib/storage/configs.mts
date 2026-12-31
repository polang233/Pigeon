import fs from 'node:fs';
import path from 'node:path';
import {
  defaultDataDir, legacyDefaultDir, usesLegacyDefault, sameDirPath, codexHome, ENTRY_SCRIPTS,
  readMovingMarker, isForwardingStub, writeForwardingStub, setSelfMoveBypass,
} from '../common.mjs';
import { CATALOG, tilde, expand, serverName } from '../catalog.mjs';
import {
  jsonFind, jsonSetString, tomlFind, tomlSetString, jsonFindHookCommands, jsonUpdateHookCommands,
} from '../cfgedit.mjs';
import { writeTracked, realOf } from '../ledger.mjs';
import { t, catText } from '../i18n.mjs';
import { exists } from './scan.mjs';
import type { ConfigMigrationResult } from '../common.mjs';
import type { Family, Place } from '../catalog.mjs';

export type ConfigError = ConfigMigrationResult['errors'][number];

type ConfigEntry = { file: string; text: string; command: string } & (
  | { kind: 'mcp'; family: Family; p: Place; agent: string; place: string }
  | { kind: 'hooks'; agent: 'codex'; place: 'hooks'; scripts: string[] }
);
export type LegacyPathRef = Pick<ConfigEntry, 'kind' | 'agent' | 'place' | 'file' | 'command'> & { label: string };

export type LegacyFixResult = {
  ok: boolean;
  code?: 'env_override' | 'pending' | 'move_in_progress' | 'move_interrupted';
  error?: string;
  updated: ConfigMigrationResult['updated'];
  errors: (ConfigError | { kind: 'entry'; file: string; error: string })[];
};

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

export function copyExecutableAtomic(src: string, dst: string) {
  const buf = fs.readFileSync(src);
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dst);
}
