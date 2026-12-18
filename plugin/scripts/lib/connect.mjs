// 添加、移除 agent：按 catalog.mjs 的描述，往它的配置里只加（只删）指向 Pigeon MCP 的那一项，每一次都记进台账。
// 命令行是 pigeon agents …，应用的 /api/agents* 也是调这些命令（见 docs/CONTRACT.md「接入 agent」）。
//
// “已添加”记在应用设置里：agents.<id>.added = { at, places, by }。能不能派活、能不能读别家的对话在 agents.<id>.mcp。
// 0.5.0 及以前没有“添加”这回事：第一次读的时候把已经在用的（检测到的 Claude Code、Codex、DSH、Antigravity，
// 配置里已经有 pigeon 的）自动记成已添加，设置原样不动（connect.v 记着迁移过了）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { entryDir, pigeonDir, loadSettings, patchSettings, readJson, leadsFromSettings } from './common.mjs';
import { CATALOG, OTHER, familyOf, canonId, isCustomId, customId, expand, tilde, entryValue, serverName, publicFamily, codexHomeDir } from './catalog.mjs';
import { jsonAdd, jsonRemove, jsonFind, tomlAdd, tomlRemove, tomlFind } from './cfgedit.mjs';
import { writeTracked, setLegacyFiles, listChanges } from './ledger.mjs';
import { t, catText } from './i18n.mjs';
import { mmxBin } from './minimax.mjs';
import { claudeCommand, claudeCodeStatus, claudeCodeError } from './claude.mjs';
import { mmxLogin } from './login.mjs';
import { acpStatus, acpCommand, acpEnabled } from './acp-agents.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const wrapperPath = () => path.join(entryDir(), 'pigeon-mcp');
export const seenFile = () => path.join(pigeonDir(), 'mcp-seen.json');
const INSTALLED_SCRIPT = '/Applications/Pigeon.app/Contents/Resources/plugin/scripts/mcp.mjs';
export const SEND = ['ask', 'yes', 'no'];
export const READ = ['off', 'masked'];
export const PREFS0 = { send: 'ask', read: 'off' };

// agent 描述里给人看的话（位置的名字、怎么接、怎么生效、要你自己敲的命令）按界面语言取：词表的 agents.<id>.…，没有就用 catalog 的原文
export const placeLabel = (f, p) => catText(`agents.${f.id}.place.${p.id}`, p.label);
const placeHow = (f, p) => (p.how ? catText(`agents.${f.id}.place.${p.id}.how`, p.how) : '');
const placeRestart = (f, p) => (p.restart ? catText(`agents.${f.id}.place.${p.id}.restart`, p.restart) : '');
// <入口> 换成入口脚本的路径后就没有要翻的字了；还带着中文占位的那几条（cmd<序号>）按语言取
const placeCmd = (f, p, c, i, wrapper) => (c.includes('<入口>') ? c.replace('<入口>', wrapper) : /[\u4e00-\u9fff]/.test(c) ? catText(`agents.${f.id}.place.${p.id}.cmd${i}`, c) : c);
const localFamily = f => {
  const pf = publicFamily(f);
  return { ...pf, blurb: catText(`agents.${f.id}.blurb`, f.blurb), places: pf.places.map((x, i) => {
    const p = f.places[i];
    return { ...x, label: placeLabel(f, p), ...(x.how ? { how: placeHow(f, p) } : {}), ...(x.restart ? { restart: placeRestart(f, p) } : {}) };
  }) };
};

// 旧备份可能在哪些文件旁边：所有写文件的位置，加上 Codex 的 hooks.json
setLegacyFiles(() => [
  ...CATALOG.flatMap(f => f.places.filter(p => p.file).map(p => expand(p.file))),
  path.join(codexHomeDir(), 'hooks.json'),
]);

/* ---------- 检测装没装 ---------- */
const exists = p => { try { fs.accessSync(p); return true; } catch { return false; } };
// PIGEON_BIN_DIRS、PIGEON_APPS_DIRS：测试时把检测引到临时目录
const binDirs = () => (process.env.PIGEON_BIN_DIRS != null ? process.env.PIGEON_BIN_DIRS.split(':').filter(Boolean) : [...(process.env.PATH || '').split(':').filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), 'bin')]);
function hasBin(name) {
  for (const d of binDirs()) { try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return true; } catch {} }
  return false;
}
const appDirs = () => (process.env.PIGEON_APPS_DIRS ? process.env.PIGEON_APPS_DIRS.split(':') : ['/Applications', path.join(os.homedir(), 'Applications')]);
export function detect(f, mmx = f.id === 'minimax' && mmxBin(), claude = f.id === 'claude' && claudeCommand()) {
  const d = f.detect || {}, why = [];
  for (const a of d.apps || []) if (appDirs().some(dir => exists(path.join(dir, a)))) why.push(a);
  for (const b of d.bins || []) if (b === 'mmx' ? mmx : b === 'claude' ? claude : hasBin(b)) why.push(t('cli.agents.detect.bin', { bin: b }));
  for (const p of [...(d.dirs || []), ...(d.files || [])]) if (exists(expand(p))) why.push(tilde(expand(p)));
  return { found: why.length > 0, why };
}

/* ---------- 入口脚本 ---------- */
// 应用会先写好（指向“应用程序”里那份 mcp.mjs）。命令行单独用时没有就自己写一份
export function ensureWrapper() {
  const w = wrapperPath();
  if (exists(w)) return w;
  // 从 Claude Code 的插件缓存里跑时，那份路径插件一更新就变，改用“应用程序”里的；别的情况用自己这份
  const own = path.resolve(HERE, '..', 'mcp.mjs');
  const script = process.env.PIGEON_MCP_SCRIPT || (own.includes('/.claude/plugins/') && exists(INSTALLED_SCRIPT) ? INSTALLED_SCRIPT : own);
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const node = process.execPath;
  const text = `#!/bin/sh
# Pigeon MCP 入口：由 Pigeon 维护，移动应用位置后会自动更新路径。
export PATH=${q(path.dirname(node))}':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin':"\${PATH:-}"
NODE=${q(node)}
[ -x "$NODE" ] || NODE="$(command -v node 2>/dev/null || true)"
SCRIPT=${q(script)}
[ -f "$SCRIPT" ] || SCRIPT=${q(INSTALLED_SCRIPT)}
exec "$NODE" "$SCRIPT" "$@"
`;
  fs.mkdirSync(path.dirname(w), { recursive: true });
  fs.writeFileSync(w, text, { mode: 0o755 });
  return w;
}

/* ---------- 一个位置现在的样子 ---------- */
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
function findIn(place, text) {
  if (place.kind === 'json') { const r = jsonFind(text, place.container, serverName); return { present: r.present, value: r.value }; }
  if (place.kind === 'toml') {
    const r = tomlFind(text, place.table);
    if (r.other) throw Object.assign(new Error(t('cli.agents.err.tomlOther', { table: place.table.join('.') })), { other: true });
    return { present: r.present, value: r.values };
  }
  return { present: false };
}
// present 仅表示同名项存在。配置检查不启动配置里的命令，也不推断客户端是否真的连过。
function executable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}
export function placeStatus(f, place) {
  if (place.kind === 'manual') return { kind: 'manual' };
  const file = expand(place.file);
  try {
    const text = readText(file);
    const r = findIn(place, text);
    const v = r.value || {}, args = Array.isArray(v.args) ? v.args : [];
    const ours = r.present && v.command === wrapperPath();
    const ci = args.indexOf('--client'), pi = args.indexOf('--place');
    const identity = ci >= 0 && args[ci + 1] === f.id ? f.id : '';
    const disabled = (v.enabled !== undefined && v.enabled !== true) || (v.disabled !== undefined && v.disabled !== false);
    const configured = ours && executable(v.command) && !disabled && !v.url && !v.serverUrl &&
      (v.type === undefined || v.type === 'stdio') && args.length === 4 && !!identity &&
      ((ci === 0 && pi === 2) || (ci === 2 && pi === 0)) && args[pi + 1] === place.id;
    return { kind: place.kind, file: tilde(file), fileExists: text != null, present: r.present, ours,
      identity, disabled, configured, old: r.present && pi < 0 };
  } catch (e) {
    return { kind: place.kind, file: tilde(file), configured: false, error: t('cli.agents.fileError', { file: tilde(file), error: e.message || e }), ...(e.other ? { other: true } : {}) };
  }
}

/* ---------- 改之前看一眼：会改哪个文件、加哪几行 ---------- */
function editFor(place, text, value) {
  // 计划预览和实际落盘各检查一次。只接管指向当前 Pigeon 入口的配置，不能覆盖同名的自定义服务。
  const current = findIn(place, text);
  if (current.present && current.value?.command !== value.command) throw new Error(t('cli.agents.err.foreign'));
  if (place.kind === 'json') {
    return jsonAdd(text, place.container, serverName, value);
  }
  return tomlAdd(text, place.table, value);
}
const pickPlaces = (f, want) => {
  const files = f.places.filter(p => p.kind !== 'manual');
  if (!want || !want.length) return files.filter(p => !p.optional);
  return files.filter(p => want.includes(p.id));
};

// 自己接（别的客户端、DSH）时要加的那几行
export function snippets(id, wrapper = wrapperPath(), place = '') {
  const args = ['--client', id, ...(place ? ['--place', place] : [])];
  const v = { command: wrapper, args };
  return {
    json: JSON.stringify({ mcpServers: { [serverName]: v } }, null, 2),
    toml: `[mcp_servers.${serverName}]\ncommand = ${JSON.stringify(wrapper)}\nargs = [${args.map(a => JSON.stringify(a)).join(', ')}]\n`,
    command: `${wrapper} ${args.join(' ')}`,
  };
}

export function plan(id0, { places, name } = {}) {
  const wrapper = wrapperPath();
  if (id0 === OTHER.id || isCustomId(id0)) {
    const id = isCustomId(id0) ? id0 : customId(name);
    if (!id) return { ok: false, error: t('cli.agents.err.needName') };
    return { ok: true, agent: id, custom: true, name: String(name || id.slice(2)), files: [], manual: [{ id: 'manual', label: t('cli.agents.manualOther'), ...snippets(id, wrapper) }] };
  }
  const id = canonId(id0), f = familyOf(id);
  if (!f) return { ok: false, error: t('cli.agents.err.unknown', { id: id0 }) };
  if (places?.length && places.some(key => !f.places.some(p => p.id === key)))
    return { ok: false, error: t('cli.agents.err.place') };
  const files = [], manual = [];
  for (const p of pickPlaces(f, places)) {
    const file = expand(p.file);
    try {
      const before = readText(file);
      const st = placeStatus(f, p);
      const r = editFor(p, before, entryValue(f, p, wrapper));
      files.push({ place: p.id, label: placeLabel(f, p), file: tilde(file), kind: p.kind, before, after: r.text, exists: before != null,
        already: !!st.present, same: before === r.text, restart: placeRestart(f, p) });
    } catch (e) {
      files.push({ place: p.id, label: placeLabel(f, p), file: tilde(file), kind: p.kind, error: e.message || String(e) });
    }
  }
  for (const p of f.places.filter(p => p.kind === 'manual' &&
    (places?.length ? places.includes(p.id) : !p.optional || p.id === 'mcp'))) {
    manual.push({ id: p.id, label: placeLabel(f, p), how: placeHow(f, p), commands: (p.commands || []).map((c, i) => placeCmd(f, p, c, i, wrapper)) });
  }
  return { ok: true, agent: id, name: f.name, files, manual };
}

/* ---------- 添加、移除 ---------- */
async function patchAgent(id, fn) {
  return patchSettings(s => {
    s.agents = s.agents && typeof s.agents === 'object' ? s.agents : {};
    s.agents[id] = s.agents[id] && typeof s.agents[id] === 'object' ? s.agents[id] : {};
    fn(s.agents[id], s);
  });
}
const cleanPrefs = (o = {}) => ({ ...(SEND.includes(o.send) ? { send: o.send } : {}), ...(READ.includes(o.read) ? { read: o.read } : {}) });

export async function add(id0, { places, name, send, read, by = 'cli' } = {}) {
  const p0 = plan(id0, { places, name });
  if (!p0.ok) return p0;
  const id = p0.agent, results = [];
  const textOnly = familyOf(id)?.receive === 'text';
  const manualReceiver = !p0.files.length && p0.manual.some(p => p.id === 'acp' || p.id === 'cli');
  if (!p0.custom && !textOnly && !manualReceiver) {
    const f = familyOf(id), wrapper = ensureWrapper();
    for (const fp of p0.files) {
      if (fp.error) { results.push({ place: fp.place, file: fp.file, ok: false, error: fp.error }); continue; }
      const p = f.places.find(x => x.id === fp.place), value = entryValue(f, p, wrapper);
      try {
        const meta = {
          agent: id, place: p.id, op: 'add', effect: 'add', kind: p.kind, container: p.container, table: p.table, name: serverName, value,
          why: t('cli.changes.why.add', { name: f.name, label: placeLabel(f, p) }),
        };
        const { changed, entry } = writeTracked(expand(p.file), meta, text => {
          const r = editFor(p, text, value);
          // 更新旧入口只补了位置参数。回滚时不能把原有服务连同之后的手工设置整段删掉。
          if (r.replaced) { meta.op = 'edit'; meta.effect = ''; }
          meta.created = { file: !!r.createdFile, container: !!r.createdContainer, levels: r.createdLevels || 0,
            // 原来的 TOML 最后没有换行：加的时候补了一个，去掉时再拿掉
            ...(p.kind === 'toml' && text && !text.endsWith('\n') ? { noEol: true } : {}) };
          return r.text;
        });
        results.push({ place: p.id, file: fp.file, ok: true, changed, change: entry?.id || '' });
      } catch (e) { results.push({ place: p.id, file: fp.file, ok: false, error: e.message || String(e) }); }
    }
  }
  const okPlaces = [...results.filter(r => r.ok).map(r => r.place), ...p0.manual.map(m => m.id)];
  const failed = results.filter(r => !r.ok);
  if (failed.length && !results.some(r => r.ok) && !p0.manual.length) return { ok: false, agent: id, results, error: failed.map(r => r.error).join(t('cli.agents.errSep')) };
  const saved = await patchAgent(id, a => {
    // 本来就添加了的（再接一个位置、重新加上）：留着原来的时间，位置合起来
    const previous = Array.isArray(a.added?.places) ? a.added.places : [];
    const places = [...new Set([...previous, ...okPlaces])];
    // 初次添加时间用于还原配置，不能因补接或重试被重置。位置实际变了才让旧验证过期。
    const changed = places.length !== previous.length || results.some(r => r.changed);
    a.added = a.added ? { ...a.added, places, ...(changed ? { changedAt: Date.now() } : {}) }
      : { at: Date.now(), places, by };
    if (p0.custom) { a.custom = true; a.name = p0.name; }
    if (textOnly || manualReceiver) return;
    const prefs = cleanPrefs({ send, read });
    if (Object.keys(prefs).length) a.mcp = { ...(a.mcp || {}), ...prefs };
  });
  if (!saved.ok) return { ok: false, agent: id, results, settings: false, error: saved.error || t('cli.agents.err.save') };
  return { ok: true, agent: id, results, manual: p0.manual, settings: true, ...(failed.length ? { error: failed.map(r => r.error).join(t('cli.agents.errSep')) } : {}) };
}

// 最近一次给这个文件加 pigeon 时，是不是 Pigeon 新建的容器、文件：移除时一并去掉，文件就和加之前一样
// 原来是个空白文件（比如 Antigravity 的 mcp_config.json 是 0 字节）：去掉后照原样写回那几个空白
function createdFlags(real, place) {
  const hit = listChanges({ limit: 300 }).find(e => e.real === real && e.op === 'add' && e.place === place);
  const c = hit?.created || {};
  let blank = null;
  if (c.file && hit.before?.exists) { try { blank = fs.readFileSync(path.join(pigeonDir(), 'changes', `${hit.id}.before`), 'utf8'); } catch {} }
  return { dropEmptyContainer: c.levels ?? !!c.container, dropEmptyFile: !!c.file, blank, noEol: !!c.noEol };
}

// dropShell：去掉后只剩空壳（空的 TOML、{} 或只有一个空 mcpServers）就把文件删掉。设置 → 数据清理时用：
// 0.5.0 之前的版本新建的配置没记台账，不知道是不是 Pigeon 建的，只剩空壳就当是
const isShell = (p, t) => {
  if (t == null) return true;
  if (!t.trim()) return true;
  if (p.kind !== 'json') return false;
  try { const j = JSON.parse(t); const k = Object.keys(j); return !k.length || (k.length === 1 && k[0] === p.container[0] && j[k[0]] && typeof j[k[0]] === 'object' && !Object.keys(j[k[0]]).length); } catch { return false; }
};
export async function remove(id0, { places, keepAdded = false, by = 'cli', dropShell = false } = {}) {
  const id = canonId(id0) || (isCustomId(id0) ? id0 : '');
  if (!id) return { ok: false, error: t('cli.agents.err.unknown', { id: id0 }) };
  const f = familyOf(id), results = [];
  if (f) {
    for (const p of f.places.filter(p => p.kind !== 'manual' && (!places || !places.length || places.includes(p.id)))) {
      const file = expand(p.file);
      try {
        const st = placeStatus(f, p);
        if (st.error) throw new Error(st.error);
        if (!st.present || !st.ours) { results.push({ place: p.id, file: tilde(file), ok: true, changed: false }); continue; }
        const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
        const cf = createdFlags(real, p.id);
        const flags = p.kind === 'json' ? { dropEmptyContainer: cf.dropEmptyContainer, dropEmptyFile: cf.dropEmptyFile } : { dropEmptyFile: cf.dropEmptyFile };
        const { changed, entry } = writeTracked(file, {
          agent: id, place: p.id, op: 'remove', effect: 'remove', kind: p.kind, container: p.container, table: p.table, name: serverName,
          value: entryValue(f, p, wrapperPath()), why: t('cli.changes.why.remove', { name: f.name, label: placeLabel(f, p) }),
        }, text => {
          const current = findIn(p, text);
          if (!current.present || current.value?.command !== wrapperPath()) return text;
          const t = (p.kind === 'json' ? jsonRemove(text, p.container, serverName, flags) : tomlRemove(text, p.table, flags)).text;
          if (t === null && cf.blank != null) return cf.blank;
          if (dropShell && isShell(p, t)) return null;
          return cf.noEol && t && t.endsWith('\n') && !text.endsWith('\n\n') ? t.slice(0, -1) : t;
        });
        results.push({ place: p.id, file: tilde(file), ok: true, changed, change: entry?.id || '' });
      } catch (e) { results.push({ place: p.id, file: tilde(file), ok: false, error: e.message || String(e) }); }
    }
  }
  const failed = results.filter(r => !r.ok);
  if (!keepAdded) {
    const saved = await patchAgent(id, a => {
      if (id === 'claude' && places?.length && !places.some(key => a.added?.places?.includes?.(key))) return;
      const left = (a.added?.places || []).filter(x => places && places.length && !places.includes(x));
      if (left.length && f) a.added = { ...a.added, places: left,
        ...(left.length !== a.added.places.length ? { changedAt: Date.now() } : {}) };
      else a.added = null;
    });
    if (!saved.ok) return { ok: false, agent: id, results, settings: false, error: saved.error || t('cli.agents.err.save') };
  }
  return { ok: !failed.length, agent: id, results, ...(failed.length ? { error: failed.map(r => r.error).join(t('cli.agents.errSep')) } : {}) };
}

/* ---------- 列出来 ---------- */
export const readSeen = () => { const s = readJson(seenFile(), {}); return s && typeof s === 'object' ? s : {}; };

// 旧版用户：第一次读时把已经在用的记成已添加
export function migrationPatch(raw) {
  if (raw?.connect?.v >= 1) return null;
  const out = {};
  for (const f of CATALOG) {
    const places = f.places.filter(p => p.kind !== 'manual' && placeStatus(f, p).present).map(p => p.id);
    const builtIn = ['claude', 'codex', 'deepseek', 'antigravity'].includes(f.id) && detect(f).found;
    if (!places.length && !builtIn) continue;
    if (raw?.agents?.[f.id]?.added || (f.id === 'claude' && raw?.agents?.claude?.added === null)) continue;
    if (f.id === 'claude') places.unshift('plugin');
    out[f.id] = { added: { at: Date.now(), places, by: 'migrated' } };
  }
  return { connect: { v: 1 }, agents: out };
}
export async function migrate() {
  const { raw } = await loadSettings();
  const p = migrationPatch(raw);
  if (!p) return { migrated: false };
  await patchSettings(s => {
    s.connect = { ...(s.connect || {}), v: 1 };
    s.agents = s.agents && typeof s.agents === 'object' ? s.agents : {};
    for (const [id, v] of Object.entries(p.agents)) s.agents[id] = { ...(s.agents[id] || {}), ...v };
  });
  return { migrated: true, added: Object.keys(p.agents) };
}

export async function list({ doMigrate = true } = {}) {
  if (doMigrate) { try { await migrate(); } catch {} }
  const { raw } = await loadSettings();
  const A = raw.agents && typeof raw.agents === 'object' ? raw.agents : {};
  const seen = readSeen(), leads = leadsFromSettings(raw);
  const lead = raw.lead?.kind === 'you' || leads.some(l => l.agent === raw.lead?.agent &&
    (l.agent !== 'claude' || (l.place || 'plugin') === (raw.lead.place || 'plugin'))) ? raw.lead : null;
  const mmx = mmxBin();
  const [login, claudeCode] = await Promise.all([mmxLogin(mmx), claudeCodeStatus(raw)]);
  const prefsOf = id => ({ ...PREFS0, ...cleanPrefs(A[id]?.mcp) });
  const fams = CATALOG.map(f => {
    const d = detect(f, mmx, claudeCode.available), acp = acpStatus(raw, f.id);
    return {
      ...localFamily(f), detected: d.found || !!acp?.available, detectedBy: d.why,
      ...(acp ? { acp } : {}),
      ...(f.id === 'claude' ? { claudeCode } : {}),
      added: A[f.id]?.added || null,
      ...(f.receive === 'text' ? { login, seen: null } : { prefs: prefsOf(f.id), seen: seen[f.id] || null }),
      status: Object.fromEntries(f.places.map(p => [p.id, placeStatus(f, p)])),
    };
  });
  const custom = Object.entries(A).filter(([id, v]) => isCustomId(id) && v?.added).map(([id, v]) => ({
    id, name: String(v.name || id.slice(2)), custom: true, color: OTHER.color, letter: String(v.name || id.slice(2)).slice(0, 2),
    receive: 'none', added: v.added, prefs: prefsOf(id), seen: seen[id] || null, places: [], status: {}, snippets: snippets(id),
  }));
  return { wrapper: wrapperPath(), wrapperOk: executable(wrapperPath()), lead, leads, agents: fams, custom, other: { ...OTHER, name: catText('agents.other.name', OTHER.name), snippets: snippets(t('cli.agents.otherId')) }, unknownSeen: seen._unknown || null };
}

// 只有用户主动点自测才启动命令行。探测时不进当前项目、不创建会话，也不触发模型请求。
async function testAcp(id, timeoutMs) {
  const { raw } = await loadSettings();
  if (!acpEnabled(raw, id)) return { ok: false, error: t('cli.acp.disabled') };
  const profile = acpCommand(id);
  if (!profile) return { ok: false, error: t('cli.acp.missing', { command: acpStatus(raw, id).command }) };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-acp-'));
  try {
    const { probeAcp } = await import('./acp.mjs');
    await probeAcp({ ...profile, cwd, timeoutMs });
    return { ok: true, protocolVersion: 1 };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}

/* ---------- 试一下：自己当一回 MCP 客户端，经入口脚本握手 ---------- */
export function probe(id, place = '', { timeoutMs = 15000, wrapper = wrapperPath() } = {}) {
  if (id === 'claude' && place === 'cli') return loadSettings().then(async ({ raw }) => {
    const claudeCode = await claudeCodeStatus(raw);
    const error = claudeCodeError(claudeCode);
    return { ok: !error, claudeCode, ...(error ? { error } : {}) };
  });
  if (place === 'acp' || id === 'opencode') return testAcp(id, timeoutMs);
  if (familyOf(id)?.receive === 'text') return Promise.resolve({ ok: false, error: t('conn.how.minimax.out') });
  return new Promise(resolve => {
    if (!exists(wrapper)) return resolve({ ok: false, error: t('cli.agents.err.noWrapper', { file: tilde(wrapper) }) });
    const args = ['--client', id, ...(place ? ['--place', place] : []), '--probe'];
    const child = spawn(wrapper, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '', err = '', done = false;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { child.kill(); } catch {} resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, error: t('cli.agents.err.wrapperTimeout', { n: Math.round(timeoutMs / 1000) }) }), timeoutMs);
    child.stdout.on('data', c => {
      out += c;
      const lines = out.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });
      const init = lines.find(x => x?.id === 1), tools = lines.find(x => x?.id === 2);
      if (init && tools) finish({ ok: !!init.result && !!tools.result, server: init.result?.serverInfo || null, tools: (tools.result?.tools || []).map(x => x.name), who: init.result?.instructions ? String(init.result.instructions).split('\n')[0] : '' });
    });
    child.stderr.on('data', c => { err += c; });
    child.on('error', e => finish({ ok: false, error: e.message }));
    child.on('exit', code => finish({ ok: false, error: err ? t('cli.agents.err.wrapperExitMsg', { code, error: err.trim().split('\n').at(-1) }) : t('cli.agents.err.wrapperExit', { code }) }));
    const send = o => child.stdin.write(JSON.stringify(o) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pigeon-probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  });
}

// 还原了一笔“添加”或“移除”后，设置里记的已添加跟着变：那个位置的 pigeon 现在还在不在，按文件的实际样子来
export async function syncAfterRestore(id) {
  const e = listChanges({ limit: 300 }).find(x => x.id === id);
  const f = e && familyOf(e.agent);
  if (!f || !e.place) return;
  const p = f.places.find(x => x.id === e.place);
  if (!p) return;
  const present = !!placeStatus(f, p).ours;
  await patchAgent(f.id, a => {
    const places = new Set(a.added?.places || []);
    if (present) places.add(p.id); else places.delete(p.id);
    if (a.added) a.added.changedAt = Date.now();
    const fileLeft = [...places].some(x => f.places.find(y => y.id === x)?.kind !== 'manual');
    // 还原的正是“添加”那一下（时间对得上）、又没剩下别的位置：整个算没添加；
    // 早就添加了的（比如迁移来的 Codex）不靠 MCP 也能接活的，还算已添加
    const sameAdd = e.op === 'add' && a.added?.at && Math.abs(a.added.at - e.at) < 60000;
    a.added = fileLeft || [...places].length || (a.added && f.receive !== 'none' && f.receive !== 'claude-code' && !sameAdd) ? { ...(a.added || { at: Date.now(), by: 'restore' }), places: [...places] } : null;
  });
}
