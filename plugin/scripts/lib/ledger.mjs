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
import path from 'node:path';
import crypto from 'node:crypto';
import { pigeonDir, waitIfStorageMovingSync, ensureDataDir, getSelfMoveBypass } from './common.mjs';
import { jsonAdd, jsonRemove, jsonFind, jsonSetString, tomlAdd, tomlRemove, tomlFind, tomlSetString, jsonUpdateHookCommands } from './cfgedit.mjs';
import { tilde } from './catalog.mjs';
import { t } from './i18n.mjs';

// 默认目录迁走的那一下（storage.mjs 的 migrateExternalConfigPaths）：全局搬家标记是迁移自己的，不能等它；
// 这时台账直接记到迁完后的数据目录（bypass.dataDir），别的时候都按现在的数据目录来
export const changesDir = () => path.join(getSelfMoveBypass()?.dataDir || pigeonDir(), 'changes');
function ensureChangesDir() {
  const bypass = getSelfMoveBypass();
  if (!bypass?.dataDir) waitIfStorageMovingSync();
  const root = bypass?.dataDir || ensureDataDir(pigeonDir());
  const dir = path.join(root, 'changes');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
const MAX_ENTRIES = 300;

export const sha = buf => (buf == null ? '' : crypto.createHash('sha256').update(buf).digest('hex'));
const readBuf = f => { try { return fs.readFileSync(f); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
// 是链接就跟到它指向的文件：链接本身留着，改的是原文件
export function realOf(file) {
  try { return fs.realpathSync(file); } catch {}
  // 文件还不存在：上级目录换成真实路径（/var → /private/var 这种）
  try { return path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); } catch { return file; }
}
const modeOf = f => { try { return fs.statSync(f).mode & 0o777; } catch { return null; } };
const stamp = (t = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
};
const newId = () => `${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
const isId = id => /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(String(id || ''));

function writeAtomic(target, data, mode) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.pigeon-tmp`;
  fs.writeFileSync(tmp, data, { mode: mode ?? 0o600 });
  if (mode != null) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

function saveEntry(e) {
  const dir = ensureChangesDir();
  writeAtomic(path.join(dir, `${e.id}.json`), JSON.stringify(e, null, 2), 0o600);
}
export function loadEntry(id) {
  if (!isId(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(changesDir(), `${id}.json`), 'utf8')); } catch { return null; }
}
const blob = (id, which) => readBuf(path.join(changesDir(), `${id}.${which}`));

/**
 * 改一个别人的文件并记一笔。mutate(当前原文字符串或 null) 返回新原文（字符串或 Buffer），null 表示删掉文件。
 * meta：{ agent, place, why, op, effect, kind, container, table, name, value, by, restores }
 * 返回 { changed, entry }；内容没变就不写、不记。
 */
export function writeTracked(file, meta, mutate) {
  migrateLegacy();
  const real = realOf(file);
  const before = readBuf(real);
  const next0 = mutate(before == null ? null : before.toString('utf8'));
  const next = next0 == null ? null : Buffer.isBuffer(next0) ? next0 : Buffer.from(String(next0), 'utf8');
  if ((before == null && next == null) || (before && next && before.equals(next))) return { changed: false, entry: null };
  const id = newId(), mode = modeOf(real);
  const cdir = ensureChangesDir();
  if (before != null) writeAtomic(path.join(cdir, `${id}.before`), before, 0o600);
  if (next == null) fs.rmSync(real, { force: true });
  else writeAtomic(real, next, mode ?? 0o600);
  if (next != null) writeAtomic(path.join(cdir, `${id}.after`), next, 0o600);
  const entry = {
    v: 1, id, at: Date.now(), file: tilde(file), real, by: process.env.PIGEON_CHANGE_BY || 'cli',
    agent: meta.agent || '', place: meta.place || '', why: meta.why || '', op: meta.op || 'edit', effect: meta.effect || '',
    kind: meta.kind || '', ...(meta.container ? { container: meta.container } : {}), ...(meta.table ? { table: meta.table } : {}),
    ...(meta.name ? { name: meta.name } : {}), ...(meta.value !== undefined ? { value: meta.value } : {}),
    ...(meta.prevValue !== undefined ? { prevValue: meta.prevValue } : {}),
    ...(meta.restores ? { restores: meta.restores } : {}), ...(meta.created ? { created: meta.created } : {}),
    before: { exists: before != null, sha: sha(before), size: before ? before.length : 0, mode },
    after: { exists: next != null, sha: sha(next), size: next ? next.length : 0 },
  };
  saveEntry(entry);
  prune();
  return { changed: true, entry };
}

/* ---------- 0.5.0 之前的 .pigeon-bak：挪进台账 ---------- */
// 哪些文件旁边可能有旧备份：由调用方（connect.mjs）告诉这里，免得互相引用
let legacyFiles = () => [];
export const setLegacyFiles = fn => { legacyFiles = fn; };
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
function nowOf(e) {
  const cur = readBuf(e.real);
  if (e.op === 'legacy') return cur == null ? 'gone' : 'unknown';
  if (!e.after.exists) return cur == null ? 'same' : 'changed';
  if (cur == null) return 'gone';
  return sha(cur) === e.after.sha ? 'same' : 'changed';
}
export function listChanges({ limit = 200 } = {}) {
  migrateLegacy();
  let names = [];
  try { names = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')); } catch {}
  const all = names.map(n => loadEntry(n.slice(0, -5))).filter(Boolean).sort((a, b) => b.at - a.at || (b.id > a.id ? 1 : -1));
  return all.slice(0, limit).map(e => ({ ...e, now: nowOf(e) }));
}
// 一笔的原文：改之前、改之后、现在
export function showChange(id) {
  const e = loadEntry(id);
  if (!e) return null;
  const txt = b => (b == null ? null : b.toString('utf8'));
  return { ...e, now: nowOf(e), beforeText: txt(blob(id, 'before')), afterText: txt(blob(id, 'after')), currentText: txt(readBuf(e.real)) };
}

/* ---------- 还原 ---------- */
// 只撤 Pigeon 那一项：effect 是 add 就去掉、remove 就加回来；
// edit（默认目录迁走时改的入口路径）只把那个路径换回去，而且得现在还是 Pigeon 改成的那个值，你后来又改过就不动
function surgical(e, text) {
  const edit = e.effect === 'edit' && e.value && e.prevValue;
  if (e.kind === 'json') {
    if (e.effect === 'add') {
      const current = jsonFind(text, e.container, e.name);
      if (!current.present) return undefined;
      return current.value?.command === e.value?.command ? jsonRemove(text, e.container, e.name).text : null;
    }
    if (e.effect === 'remove') return jsonAdd(text, e.container, e.name, e.value).text;
    if (edit) {
      if (jsonFind(text, e.container, e.name).value?.command !== e.value.command) return undefined;
      return jsonSetString(text, e.container, e.name, 'command', e.prevValue.command).text;
    }
  }
  if (e.kind === 'toml') {
    if (e.effect === 'add') {
      const current = tomlFind(text, e.table);
      if (!current.present) return undefined;
      return current.values?.command === e.value?.command ? tomlRemove(text, e.table).text : null;
    }
    if (e.effect === 'remove') return tomlAdd(text, e.table, e.value).text;
    if (edit) {
      if (tomlFind(text, e.table).values?.command !== e.value.command) return undefined;
      return tomlSetString(text, e.table, 'command', e.prevValue.command).text;
    }
  }
  if (e.kind === 'hooks') {
    if (e.effect === 'add') return stripHooks(text, e.value?.script || 'codex-hook.sh');
    if (edit && e.value.script && e.prevValue.script) {
      const r = jsonUpdateHookCommands(text, e.value.script, e.prevValue.script);
      return r.changed ? r.text : undefined;
    }
  }
  return null;
}
// Codex 的 hooks.json：去掉命令里带着 Pigeon 转发脚本的那几条，别人的照旧
export function stripHooks(text, script) {
  let root; try { root = JSON.parse(text || '{}'); } catch { return null; }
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

const inverse = eff => (eff === 'add' ? 'remove' : eff === 'remove' ? 'add' : eff === 'edit' ? 'edit' : '');

/**
 * 还原一笔。返回 { ok, how: 'whole'|'surgical'|'nothing', note, entry }，做不了时 { ok:false, error, needForce }
 */
export function restoreChange(id, { force = false, onRestored } = {}) {
  const e = loadEntry(id);
  if (!e) return { ok: false, error: t('cli.changes.notFound', { id }) };
  if (e.restoredBy && !force) return { ok: false, error: t('cli.changes.err.restored', { id: e.restoredBy }) };
  const now = nowOf(e);
  const before = blob(id, 'before');
  const meta = { agent: e.agent, place: e.place, op: 'restore', effect: inverse(e.effect), kind: e.kind, container: e.container,
    table: e.table, name: e.name, value: e.effect === 'edit' && e.prevValue !== undefined ? e.prevValue : e.value,
    ...(e.effect === 'edit' && e.value !== undefined ? { prevValue: e.value } : {}), restores: id };
  let res, how, note;
  if (now === 'same') {
    if (e.before.exists && before == null) return { ok: false, error: t('cli.changes.err.noBackupWhole') };
    how = 'whole';
    note = e.before.exists ? t('cli.changes.note.whole') : t('cli.changes.note.created');
    res = writeTracked(e.real, { ...meta, why: t('cli.changes.why.restore', { id: e.id, why: e.why }) }, () => before);
  } else {
    const cur = readBuf(e.real);
    const s = e.op === 'legacy' || cur == null ? null : surgical(e, cur.toString('utf8'));
    if (s === undefined) {
      how = 'nothing';
      note = t('cli.changes.note.nothing');
      res = { changed: false, entry: null };
    } else if (s != null) {
      how = 'surgical';
      note = t('cli.changes.note.surgical');
      if (e.effect === 'remove') note = t('cli.changes.note.surgicalRemove');
      res = writeTracked(e.real, { ...meta, why: t('cli.changes.why.restoreSurgical', { id: e.id, why: e.why }) }, () => s);
    } else {
      if (!force) {
        const why = e.op === 'legacy' ? 'legacy' : cur == null ? 'gone' : 'unknown';
        return { ok: false, needForce: true, error: t(`cli.changes.force.${why}`) };
      }
      if (before == null && e.before.exists) return { ok: false, error: t('cli.changes.err.noBackup') };
      how = 'whole';
      note = t('cli.changes.note.forced');
      res = writeTracked(e.real, { ...meta, effect: '', why: t('cli.changes.why.restoreWhole', { id: e.id, why: e.why }) }, () => (e.before.exists ? before : null));
    }
  }
  if (res.entry) { e.restoredBy = res.entry.id; e.restoredAt = res.entry.at; saveEntry(e); }
  else if (how === 'nothing') { e.restoredBy = 'nothing'; e.restoredAt = Date.now(); saveEntry(e); }
  if (onRestored) onRestored(e, how);
  return { ok: true, how, note, entry: res.entry };
}

/* ---------- 留多少 ---------- */
function prune() {
  let names = [];
  try { names = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')).sort(); } catch { return; }
  for (const n of names.slice(0, Math.max(0, names.length - MAX_ENTRIES))) {
    const id = n.slice(0, -5);
    for (const s of ['.json', '.before', '.after']) fs.rmSync(path.join(changesDir(), id + s), { force: true });
  }
}

/* ---------- 按行比对（命令行打印用；网页自己算） ---------- */
// 返回 [{ t: ' '|'+'|'-', s }]。文件小（配置文件），用最长公共子序列
export function lineDiff(a, b) {
  const A = a == null ? [] : String(a).split('\n'), B = b == null ? [] : String(b).split('\n');
  if (A.length * B.length > 4e6) return [{ t: '-', s: t('cli.changes.diff.lines', { n: A.length }) }, { t: '+', s: t('cli.changes.diff.tooBig', { n: B.length }) }];
  const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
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
export function hunks(diff, ctx = 2) {
  const keep = new Set();
  diff.forEach((d, i) => { if (d.t !== ' ') for (let k = i - ctx; k <= i + ctx; k++) keep.add(k); });
  const out = [];
  let last = -2;
  diff.forEach((d, i) => { if (!keep.has(i)) return; if (i !== last + 1 && out.length) out.push({ t: '…', s: '' }); out.push(d); last = i; });
  return out;
}
