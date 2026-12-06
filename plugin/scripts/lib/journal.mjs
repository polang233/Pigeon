// 任务记录 ~/.pigeon/journal.json：Pigeon 命令写，Mac 应用读。只存元数据，不存正文。
// 发件的命令、后台看护进程、wait 可能同时写，所以写之前先拿一把目录锁，写临时文件再改名。
import fs from 'node:fs';
import path from 'node:path';
import { HOME, journalFile, pigeonDir, storageConfig, validateStorageDir, readJson, readJsonStrict, backupBad, writeJsonAtomic, withLock } from './common.mjs';

// 原来的六个状态不变，前面加一个 asking（等用户确认）。asking 只能走到 queued、flying、refused。
export const STATES = ['asking', 'queued', 'flying', 'delivered', 'home', 'refused', 'lost'];
// 没发出的原因
export const REASONS = ['blocked', 'timeout', 'no_target', 'max_hops', 'offline'];
export const TERMINAL = new Set(['home', 'refused', 'lost']);
const RANK = { asking: -1, queued: 0, flying: 1, delivered: 2, home: 3, refused: 3, lost: 3 };
export const KEEP_MS = 7 * 24 * 3600 * 1000;
export const keepDays = () => storageConfig().keepDays;
export const keepMs = () => keepDays() * 24 * 3600 * 1000;
export const STATE_ZH = { asking: '等你确认', queued: '排队', flying: '进行中', delivered: '已送达', home: '已回信', refused: '没发出', lost: '没回音' };

// 状态只能往前走；唯一的例外是“没回音”后来又等到了回信，可以改成“已回信”。
export function canMove(from, to) {
  if (!STATES.includes(to)) return false;
  if (from === to) return false;
  if (from === 'lost' && to === 'home') return true;
  if (TERMINAL.has(from)) return false;
  if (from === 'asking') return to === 'queued' || to === 'flying' || to === 'refused';
  return RANK[to] > RANK[from];
}

export function readJournal(file = journalFile()) {
  const j = readJson(file, null);
  if (!j || !Array.isArray(j.notes)) return { version: 1, notes: [] };
  return { version: 1, notes: j.notes };
}

export function prune(notes, now = Date.now(), ms = keepMs()) {
  return notes.filter(n => now - (n.updated || n.created || 0) < ms);
}

let lastPruned = 0;
// 清理超过保留天数的临时正文、回信、过程和 run 日志（<dataDir>/{bodies,answers,trails,runs}）
// 自定义目录下只允许动经过路径校验的目录里的这 4 个 Pigeon 固定子目录，且不跟随符号链接
export function pruneArtifacts(dir = pigeonDir(), now = Date.now(), { force = false, ms = keepMs() } = {}) {
  if (!force && now - lastPruned < 10 * 60 * 1000) return 0;
  const resolved = path.resolve(dir);
  const defaultDir = path.resolve(path.join(HOME, '.pigeon'));
  const envDir = process.env.PIGEON_HOME ? path.resolve(process.env.PIGEON_HOME) : '';
  if (resolved !== defaultDir && resolved !== envDir && !validateStorageDir(resolved).ok) return 0;
  lastPruned = now;
  let removed = 0;
  for (const sub of ['bodies', 'answers', 'trails', 'runs']) {
    const full = path.join(resolved, sub);
    let subSt;
    try { subSt = fs.lstatSync(full); } catch { continue; }
    if (!subSt.isDirectory() || subSt.isSymbolicLink()) continue;
    let names;
    try { names = fs.readdirSync(full); } catch { continue; }
    for (const name of names) {
      const f = path.join(full, name);
      try {
        const st = fs.lstatSync(f);
        if (st.isFile() && !st.isSymbolicLink() && now - st.mtimeMs >= ms) { fs.rmSync(f, { force: true }); removed++; }
      } catch {}
    }
  }
  return removed;
}

// mutate(notes) 可以原地改；返回值透传给调用方
// 读改写都在锁里；清理旧文件要扫好几个目录，放到锁外面做，免得把锁占太久。
// 任务记录坏了（不是 JSON）不能当成空的直接覆盖：先改名留底，再从空记录开始，并在标准错误里说一声。
export async function updateJournal(mutate, file = journalFile()) {
  const out = await withLock(file, async () => {
    const r = readJsonStrict(file);
    // 这会儿读不了（权限、磁盘、句柄不够）不是文件坏了：不改名、不重置，这次写不进去就报错
    if (r.io) throw new Error('读不了任务记录，这次没有写入：' + r.error);
    let notes = r.ok && r.data && Array.isArray(r.data.notes) ? r.data.notes : null;
    if (!notes) {
      if (!r.missing) {
        const kept = backupBad(file);
        if (!kept) throw new Error('任务记录坏了，也没能改名留底，这次没有写入：' + file);
        process.stderr.write(`Pigeon 任务记录读不了，${kept ? `已经改名留底：${kept}，` : ''}从空记录开始。\n`);
      }
      notes = [];
    }
    const j = { version: 1, notes };
    const res = await mutate(j.notes);
    j.notes = prune(j.notes);
    writeJsonAtomic(file, j);
    return res;
  });
  if (file === journalFile()) pruneArtifacts(path.dirname(file));
  return out;
}

export const addNote = (note, file) => updateJournal(notes => { notes.push(note); return note; }, file);
export const getNote = (band, file) => readJournal(file).notes.find(n => n.band === band) || null;

// 改一条消息。patch 里有 state 时按 canMove 判断；不允许的状态变化整条丢弃，返回 null。
// 返回 { note, moved }：moved 表示状态真的变了（只有变了的那一方发事件，避免重复上报）。
export function patchNote(band, patch, file) {
  return updateJournal(notes => {
    const n = notes.find(x => x.band === band);
    if (!n) return null;
    let moved = false;
    if (patch.state && patch.state !== n.state) {
      if (!canMove(n.state, patch.state)) return null;
      moved = true;
    }
    const { to, track, ...rest } = patch;
    Object.assign(n, rest);
    if (to) n.to = { ...n.to, ...to };
    if (track) n.track = { ...(n.track || {}), ...track };
    n.updated = Date.now();
    return { note: structuredClone(n), moved };
  }, file);
}

export function recent(n = 20, file) {
  return readJournal(file).notes.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, n);
}
