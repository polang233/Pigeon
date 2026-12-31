// 任务记录（数据目录的 journal.json，默认 ~/.config/pigeon/journal.json）：Pigeon 命令写，Mac 应用读。只存元数据，不存正文。
// 发件的命令、后台看护进程、wait 可能同时写，所以写之前先拿一把目录锁，写临时文件再改名。
import fs from 'node:fs';
import { cleanFailure } from './failure.mjs';
import path from 'node:path';
import {
  homeDir, journalFile, pigeonDir, storageConfig, validateStorageDir,
  readJson, readJsonStrict, backupBad, writeJsonAtomic, withLock,
  hasDataMarker, isLegacyDefaultDataDir, writeDataMarker, checkVolumeMounted,
  waitIfStorageMoving, followMovedDir, readMovedMarker, ensureDataDir,
  readMovingMarker, outputsConfig, OUTPUTS_DEFAULTS,
} from './common.mjs';

import type { Sender } from './common.mjs';
import type { Failure } from './failure.mjs';

export type NoteState = 'asking' | 'queued' | 'flying' | 'delivered' | TerminalState;
export type TerminalState = 'home' | 'refused' | 'lost' | 'stopped' | 'failed';
export type NoteKind = 'new' | 'send';
export type Delivery = 'queue' | 'relay' | 'ssh';
export type Refusal = 'blocked' | 'offline' | 'no_target' | 'timeout' | 'max_hops' | 'snoozed';
export type NoteSender = Sender & {
  loft_name?: string; channel?: string;
  origin?: { agent?: string; loft?: string; session?: string; root?: string; title?: string; project?: string };
};
export type NoteTarget = {
  loft: string; loft_name: string; agent: string; session: string; title: string;
  cwd?: string; acpResume?: boolean; explicit_title?: boolean;
};
export type NoteTrack = {
  machine: string; method?: '' | 'exec' | 'resume' | 'dsh' | 'agy' | 'agycli' | 'mmx' | 'acp' | 'claude-code' | 'remote';
  watcher?: number; asker?: number; pgid?: number; spawnedAt?: number; deadline?: number;
  limit?: number; pause_until?: number; cwd?: string; cwdStamp?: string; sandbox?: string;
  rollout?: string; offset?: number; turn?: string; queue_id?: string; exec_failed?: boolean;
  host?: string; project?: string; relay_thread?: string; relay_rollout?: string;
  relay_offset?: number; relay_turn?: string; fetch_band?: string; handoff?: string;
  inbound?: 'claimed' | 'running' | 'void'; claim?: string; remote_received?: boolean; stop_outcome?: string;
  snoozeApproval?: string; acpScope?: string; acpProvider?: string; acpWriter?: string;
  acpBinding?: { id: string; scope: string }; claudeSession?: string; agyTotalTokens?: number;
  dshModel?: { provider?: string; model: string; effort: string };
  remote_state?: NoteState | 'gone' | '';
};
export type NoteVerification = {
  v: number; lead: string; via: 'cli' | 'mcp'; place: string; client: string; agent: string;
  expected: string; purpose?: 'dispatch'; retrieved?: number; matched?: boolean;
};
export type TaskChanges = {
  state: 'ok' | 'partial' | 'unavailable'; truncated: boolean; concurrent: string[];
  files: { path: string; kind: 'added' | 'modified' | 'deleted'; preexisting: boolean }[];
};
export type NoteContext = { tokens: number; files: string[]; estimated?: boolean };
export type DispatchReason = {
  kind: 'rule' | 'quota' | 'snooze' | 'override' | 'lead'; reason: string; rule?: string;
  ask?: boolean; suggested?: { agent: string; loft: string };
};
type NoteDetails = {
  ended?: number; parent_id?: string; progress?: string; retry_of?: string; reason?: Refusal | '';
  paused?: boolean; access?: 'read' | 'edit'; stop_unconfirmed?: boolean; wait_error?: string; failure?: Failure;
  verification?: NoteVerification; changes?: TaskChanges; why?: DispatchReason; ctx?: NoteContext;
};
export type NewNote = NoteDetails & {
  band: string; chain: string; count: number; kind: NoteKind; reply_to: string; model: string; effort: string;
  from: NoteSender; to: NoteTarget; via: Delivery; state: NoteState; created: number; updated: number;
  fingerprint: string; error: string; track: NoteTrack; replyReady?: boolean;
};
export type DiskNote = Partial<Omit<NewNote, 'from' | 'to' | 'track' | 'verification' | 'failure' | 'why' | 'ctx' | 'changes'>> & {
  from?: Partial<NoteSender>; to?: Partial<NoteTarget>; track?: Partial<NoteTrack>;
  verification?: Partial<NoteVerification>; failure?: Partial<Failure>; why?: Partial<DispatchReason>;
  ctx?: Partial<NoteContext>; changes?: Partial<TaskChanges>; review?: unknown;
};
// waiting：这次的 error 只是在说“还没等到回信”，回信到了要一起清掉
export type NotePatch = Omit<Partial<NewNote>, 'to' | 'track' | 'wait_error'> & { to?: Partial<NoteTarget>; track?: Partial<NoteTrack>; waiting?: boolean };
export type NoteEvent = NoteDetails & {
  band: string; chain: string; count: number; kind: NoteKind; via: Delivery; state: NoteState;
  from: NoteSender; to: NoteTarget; reply_to?: string; created: number; updated: number;
  preview: string; answer_preview: string; error: string; progress: string; reason: Refusal | '';
  retry_of: string; paused: boolean; model: string; effort: string;
};
export type Journal = { version: 1; notes: DiskNote[] };
export type PruneOptions = { force?: boolean; ms?: number; report?: ((msg: string) => void) | null; outputsKeepDays?: number | null };
type TerminalSet = Omit<ReadonlySet<TerminalState>, 'has'> & { has(state: NoteState | undefined): boolean };

// 原来的六个状态不变，前面加一个 asking（等用户确认），后面加一个 stopped（被 pigeon stop 或应用里的“停止”停下）。
// asking 只能走到 queued、flying、refused、stopped；没结束的都能停，停了就不再动。
export const STATES: NoteState[] = ['asking', 'queued', 'flying', 'delivered', 'home', 'refused', 'lost', 'stopped', 'failed'];
export const TERMINAL: TerminalSet = new Set<TerminalState>(['home', 'refused', 'lost', 'stopped', 'failed']);
const RANK: Record<NoteState, number> = { asking: -1, queued: 0, flying: 1, delivered: 2, home: 3, refused: 3, lost: 3, stopped: 3, failed: 3 };
export const KEEP_MS = 7 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
export const keepDays = () => storageConfig().keepDays;
export const keepMs = () => keepDays() * 24 * 3600 * 1000;
// 点过停止、却查不到进程停没停：状态是 lost，另带 stop_unconfirmed。可以再停一次，等到回信也照样改成已回信
export const stateLabel: (note: DiskNote) => string | undefined = note => (note.state === 'lost' && note.stop_unconfirmed ? '无法确认' : STATE_ZH[note.state!] || note.state);
export const STATE_ZH: Record<NoteState, string> = { asking: '等你确认', queued: '排队', flying: '进行中', delivered: '已送达', home: '已回信', refused: '没发出', lost: '没回音', stopped: '已停止', failed: '失败' };

// 状态只能往前走；唯一的例外是“没回音”后来又等到了回信，可以改成“已回信”。
export function canMove(from: NoteState | undefined, to: NoteState, note?: DiskNote) {
  if (!STATES.includes(to)) return false;
  if (from === to) return false;
  if (from === 'lost' && to === 'home') return true;
  if (from === 'lost' && note?.via === 'ssh' && ['refused', 'stopped', 'failed'].includes(to)) return true;
  if (from === 'lost' && note?.stop_unconfirmed && to === 'stopped') return true;
  if (TERMINAL.has(from)) return false;
  if (from === 'asking') return to === 'queued' || to === 'flying' || to === 'refused' || to === 'stopped' || to === 'failed';
  return RANK[to] > RANK[from!];
}

export function readJournal(file = journalFile()): Journal {
  const j = readJson(file, null) as Partial<Journal> | null;
  if (!j || !Array.isArray(j.notes)) return { version: 1, notes: [] };
  return { version: 1, notes: j.notes.map(cleanNote) };
}

function cleanNote(note: DiskNote): DiskNote {
  if (!note || typeof note !== 'object') return note;
  if (note.state === 'failed') note.failure = cleanFailure(note.failure) || { code: 'unknown' };
  else delete note.failure;
  if (note.state !== 'lost') { delete note.stop_unconfirmed; delete note.wait_error; }
  if (!note.from || typeof note.from !== 'object') note.from = {};
  if (!note.to || typeof note.to !== 'object') note.to = {};
  return note;
}

export function prune<T extends Pick<DiskNote, "created" | "updated">>(notes: T[], now = Date.now(), ms = keepMs()): T[] {
  return notes.filter(n => now - (n.updated || n.created || 0) < ms);
}

let lastPruned = 0;
// 清理超过保留天数的临时正文、回信、过程和 run 日志（<dataDir>/{bodies,answers,trails,runs}），以及过期的派活产出（outputs，天数另算）
// 自定义目录下必须带 .pigeon-data 标记文件才动手，没有标记就什么都不删并向标准错误报告；不跟随符号链接。
// outputsKeepDays 不给就读设置里的 outputs.keepDays
export function pruneArtifacts(dir = pigeonDir(), now = Date.now(), { force = false, ms = keepMs(), report = null, outputsKeepDays = null }: PruneOptions = {}) {
  if (!force && now - lastPruned < 10 * 60 * 1000) return 0;
  if (readMovingMarker()) return 0;
  const resolved = path.resolve(dir);
  const defaultDir = path.resolve(path.join(homeDir(), '.pigeon'));
  const isDefault = resolved.toLowerCase() === defaultDir.toLowerCase();
  if (!checkVolumeMounted(resolved).ok) return 0;
  if (!isDefault && !validateStorageDir(resolved).ok) return 0;
  if (!hasDataMarker(resolved)) {
    if (isDefault && isLegacyDefaultDataDir(resolved)) {
      try { writeDataMarker(resolved); } catch {}
    } else if (!isDefault) {
      lastPruned = now;
      const msg = `Pigeon 跳过清理过期文件：自定义数据目录缺少标记文件 .pigeon-data（${resolved}）。`;
      if (typeof report === 'function') report(msg);
      else process.stderr.write(msg + '\n');
      return 0;
    } else {
      lastPruned = now;
      return 0;
    }
  }
  lastPruned = now;
  let removed = 0;
  // bodies/、runs/ 里也有派活原文（<编号>.order.json，pigeon resend 用），跟着一起清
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
  removed += pruneOutputs(resolved, now, outputsKeepDays);
  return removed;
}

// 派活产出的收件箱 outputs/<任务编号>/：按 outputs.keepDays 整个删，-1 不清。
// 0（不留）：已经复制进项目的马上删；没复制成的（那是唯一一份）按默认天数留。看收件箱目录自己的修改时间。
function pruneOutputs(dataDir: string, now: number, keepDays: number | null) {
  const days = keepDays ?? outputsConfig().keepDays;
  if (days < 0) return 0;
  const full = path.join(dataDir, 'outputs');
  let subSt;
  try { subSt = fs.lstatSync(full); } catch { return 0; }
  if (!subSt.isDirectory() || subSt.isSymbolicLink()) return 0;
  let names;
  try { names = fs.readdirSync(full); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!/^pg-[a-z0-9]+$/.test(name)) continue;
    const d = path.join(full, name);
    try {
      const st = fs.lstatSync(d);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      let ms = days * DAY_MS;
      if (days === 0) {
        const meta = readJson(path.join(dataDir, 'runs', `${name}.meta.json`), null) as { copied?: unknown; outputs?: unknown; copy_errors?: unknown } | null;
        const copied = Array.isArray(meta?.copied) ? meta.copied.length : 0;
        const outputs = Array.isArray(meta?.outputs) ? meta.outputs.length : 0;
        const incomplete = Array.isArray(meta?.copy_errors) && meta.copy_errors.length > 0;
        if (incomplete || !copied || copied < outputs) ms = OUTPUTS_DEFAULTS.keepDays * DAY_MS;
      }
      if (now - st.mtimeMs >= ms) { fs.rmSync(d, { recursive: true, force: true }); removed++; }
    } catch {}
  }
  return removed;
}

// mutate(notes) 可以原地改；返回值透传给调用方
// 读改写都在锁里；清理旧文件要扫好几个目录，放到锁外面做，免得把锁占太久。
// 搬家并发保护：
// 1. 写之前先看全局搬家标记（在搬就等，有上限）；
// 2. 拿到锁以后重新确认数据目录是否已变（settings.json 改了或旧目录出现了 .pigeon-moved 跳转标记），
//    变了就放掉旧锁、绝不在旧目录新建 journal.json，切去新目录重来。
// 任务记录坏了（不是 JSON）不能当成空的直接覆盖：先改名留底，再从空记录开始，并在标准错误里说一声。
export async function updateJournal<T>(mutate: (notes: DiskNote[]) => T | PromiseLike<T>, file: string | null = null): Promise<T> {
  const dynamic = !file;
  const resolveTarget = () => {
    if (dynamic) return journalFile();
    const movedDir = followMovedDir(path.dirname(file));
    return path.join(movedDir, path.basename(file));
  };
  let finalTarget = '';
  let out!: T;
  const MAX_REDIRECTS = 5;
  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt++) {
    await waitIfStorageMoving();
    const target = path.resolve(resolveTarget());
    const targetDir = path.dirname(target);
    ensureDataDir(targetDir);
    const step = await withLock(target, async () => {
      // 拿到锁后重新确认：这期间是不是已经搬走了？
      if (dynamic) {
        const latest = path.resolve(journalFile());
        if (latest !== target) return { __retryMoved: true };
      } else {
        const moved = readMovedMarker(targetDir);
        if (moved && path.resolve(moved.to) !== targetDir) {
          return { __retryMoved: true };
        }
      }
      ensureDataDir(targetDir);
      const r = readJsonStrict(target);
      // 这会儿读不了（权限、磁盘、句柄不够）不是文件坏了：不改名、不重置，这次写不进去就报错
      if (r.io) throw new Error('读不了任务记录，这次没有写入：' + r.error);
      let notes = r.ok && r.data && Array.isArray((r.data as Partial<Journal>).notes) ? (r.data as Journal).notes : null;
      if (!notes) {
        if (!r.missing) {
          const kept = backupBad(target);
          if (!kept) throw new Error('任务记录坏了，也没能改名留底，这次没有写入：' + target);
          process.stderr.write(`Pigeon 任务记录读不了，${kept ? `已经改名留底：${kept}，` : ''}从空记录开始。\n`);
        }
        notes = [];
      }
      const j = { version: 1, notes };
      const res = await mutate(j.notes);
      j.notes = prune(j.notes).map(cleanNote);
      writeJsonAtomic(target, j);
      return { __ok: true, value: res };
    });
    if (step && step.__retryMoved) {
      if (attempt === MAX_REDIRECTS) throw new Error('数据目录连续变更，未能写入任务记录。');
      continue;
    }
    finalTarget = target;
    out = step.value!;
    break;
  }
  if (dynamic && finalTarget === path.resolve(journalFile())) pruneArtifacts(path.dirname(finalTarget));
  return out;
}

// 从别的电脑收下的活先占了编号（remote-serve.mjs），真正开始时换成完整的一条。期间已经停下或作废的不再改
const replyReadyState: (state?: NoteState) => boolean = state => state === 'home' || state === 'failed';
export const addNote = (note: NewNote, file?: string) => updateJournal(notes => {
  if (replyReadyState(note.state)) note.replyReady = true;
  const at = note.track?.inbound ? notes.findIndex(n => n.band === note.band) : -1;
  if (at < 0) { notes.push(note); return note; }
  if (TERMINAL.has(notes[at].state)) return structuredClone(notes[at]);
  notes[at] = { ...note, created: notes[at].created };
  return note;
}, file);
export const getNote = (band: string, file?: string) => readJournal(file).notes.find(n => n.band === band) || null;

// 改一条消息。patch 里有 state 时按 canMove 判断；不允许的状态变化整条丢弃，返回 null。
// 返回 { note, moved }：moved 表示状态真的变了（只有变了的那一方发事件，避免重复上报）。
export function patchNote(band: string, patch: NotePatch, file?: string, onlyIf?: (current: DiskNote) => boolean) {
  return updateJournal(notes => {
    const n = notes.find(x => x.band === band);
    if (!n || (onlyIf && !onlyIf(n))) return null;
    let moved = false;
    if (patch.state && patch.state !== n.state) {
      if (!canMove(n.state, patch.state, n)) return null;
      moved = true;
    }
    const { to, track, waiting, ...rest } = patch;
    // 用锁内最新的记录判断。等待说明只占一行，其他警告和这次存盘的错误仍要保留。
    // 说明按界面语言写，所以认 wait_error 里记下的原文。1.2.0 和更早没有这一项，那时只写简体中文。
    if (n.state === 'lost' && patch.state === 'home' && typeof n.error === 'string' && n.error) {
      const [first, ...warnings] = n.error.split('\n');
      if (n.stop_unconfirmed || n.track?.handoff || first === n.wait_error ||
          /^(等了.*还没|后台跟进的进程不在了|消息已经送到，但|补取超时|正在补取回信)/.test(first))
        rest.error = [...warnings, rest.error].filter(Boolean).join('\n');
    }
    Object.assign(n, rest);
    if (waiting && rest.error) n.wait_error = rest.error;
    cleanNote(n);
    if (to) n.to = { ...n.to, ...to };
    if (track) n.track = { ...(n.track || {}), ...track };
    n.updated = Date.now();
    // 取回、验收与异步补充的文件摘要不能延长执行耗时。
    if (moved && TERMINAL.has(n.state)) {
      n.ended = n.updated;
      if (patch.replyReady === false) delete n.replyReady;
      else if (replyReadyState(n.state)) n.replyReady = true;
    }
    return { note: structuredClone(n), moved };
  }, file);
}

export function recent(n = 20, file?: string) {
  return readJournal(file).notes.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, n);
}
