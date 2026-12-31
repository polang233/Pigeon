import { windows, inspectJob, jobStartedAt } from './windows.mjs';
// 管住派出去的活：Pigeon 自己起的进程（run 的 codex、看护进程起的 codex exec / dsh / agy）各自成一个进程组，
// 停的时候整组一起停，连它们起的孙进程（vite 这类占端口的）也不留。还有派活原文（pigeon resend 用）的存取。
// 这里只放不依赖 post.mjs / run.mjs 的小工具，免得互相引用。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fingerprint, pigeonDir, runsDir, ensureDataDir, waitIfStorageMovingSync, pidAlive, procStartTimeMs, readJson, replaceTextFile, isBand } from './common.mjs';

import type { NoteSender, TaskChanges } from './journal.mjs';
import type { RunKind } from './common.mjs';
import type { Failure } from './failure.mjs';

export type ProcessGroup = { pgid?: number; spawnedAt?: number; updated?: number };
export type GroupStatus = 'none' | 'gone' | 'ours' | 'unknown';
export type KillOptions = { graceMs?: number; stepMs?: number };
export type Order = { cmd: 'new' | 'send' | 'run'; text: string; args?: { cwd?: string; [key: string]: unknown }; cwdStamp?: string };
export type SavedOrder = Order & { v?: number; id?: string; at?: number };
export type RunStatus = 'running' | 'done' | 'failed' | 'stopped' | 'unconfirmed';
export type RunMeta = ProcessGroup & {
  id?: string; task_id?: string; title?: string; kind?: RunKind; prompt?: string; cwd?: string;
  cwdStamp?: string; model?: string; sandbox?: string; temp?: boolean; status?: RunStatus;
  started?: number; ended?: number; thread?: string; detail?: string; summary?: string; host?: string;
  pid?: number; last_steps?: { k: 'cmd' | 'edit'; text: string }[]; stopped_by?: string;
  files?: string[]; copied?: string[]; outputs?: string[]; raw?: string[]; out_dir?: string;
  copy_errors?: string[]; changes?: TaskChanges; failure?: Failure; error?: string;
  from?: Partial<NoteSender>; chain?: string; count?: number; parent_id?: string; reply_to?: string;
  retry_of?: string; replyReady?: boolean; warning?: string; imageCheck?: boolean; review?: unknown;
  usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
};

const sleep: (ms: number) => Promise<void> = ms => new Promise<void>(r => setTimeout(r, ms));
const nap = new Int32Array(new SharedArrayBuffer(4));
const sleepSync: (ms: number) => void = ms => Atomics.wait(nap, 0, 0, ms);

/* ---------- 进程组 ---------- */
// 组里还有没有进程。pgid 就是起它时 detached 的那个子进程的 pid
export function groupAlive(pgid: unknown) {
  const n = Number(pgid);
  if (!Number.isInteger(n) || n <= 1) return false;
  if (windows) return inspectJob(n) > 0;
  try { process.kill(-n, 0); return true; } catch (e) { return !!(e && (e as NodeJS.ErrnoException).code === 'EPERM'); }
}
// 只对照本任务登记时的进程组。编号被其他进程复用时不发送停止信号。
export function ownsGroup({ pgid, spawnedAt, updated }: ProcessGroup) {
  const registered = Number(spawnedAt ?? updated);
  if (!Number.isFinite(registered) || registered <= 0 || !groupAlive(pgid)) return false;
  if (windows) return inspectJob(pgid) === registered;
  const start = procStartTimeMs(pgid);
  return start > 0 && start <= registered + 5000 && (spawnedAt == null || start >= registered - 5000);
}
// 停完以后核对：gone 没了（编号已被别的进程复用也算），ours 还在，unknown 查不到是死是活，none 没登记过进程组
export function groupStatus({ pgid, spawnedAt, updated }: ProcessGroup): GroupStatus {
  const n = Number(pgid);
  if (!Number.isInteger(n) || n <= 1) return 'none';
  const registered = Number(spawnedAt ?? updated), known = Number.isFinite(registered) && registered > 0;
  if (windows) {
    const at = jobStartedAt(n);
    if (at === 0) return 'gone';
    return at === null || !known ? 'unknown' : at === registered ? 'ours' : 'gone';
  }
  if (!groupAlive(n)) return 'gone';
  const start = procStartTimeMs(n);
  if (!start || !known) return 'unknown';
  return start > registered + 5000 || (spawnedAt != null && start < registered - 5000) ? 'gone' : 'ours';
}
function signalGroup(pgid: unknown, sig: NodeJS.Signals) {
  const n = Number(pgid);
  // 不能是自己所在的组：只认 detached 起出来的子进程组，pid 就是组号，和自己不同
  if (!Number.isInteger(n) || n <= 1 || n === process.pid) return false;
  if (windows) return inspectJob(n, true) > 0;
  try { process.kill(-n, sig); return true; } catch { return false; }
}
// 先 SIGTERM，graceMs 内没退干净再 SIGKILL。返回 { was, forced }：was 动手前组里有没有进程，forced 有没有用到 SIGKILL
export async function killGroup(pgid: unknown, { graceMs = 3000, stepMs = 100 }: KillOptions = {}) {
  if (!groupAlive(pgid)) return { was: false, forced: false };
  signalGroup(pgid, 'SIGTERM');
  for (let waited = 0; waited < graceMs; waited += stepMs) {
    await sleep(stepMs);
    if (!groupAlive(pgid)) return { was: true, forced: false };
  }
  signalGroup(pgid, 'SIGKILL');
  // 机器忙时系统收走进程要一会儿，确认没了再说停好了
  for (let i = 0; i < 40 && groupAlive(pgid); i++) await sleep(25);
  return { was: true, forced: true };
}
// 同步版：只在没有别的事要做的地方用（收尸、liveRuns），最多停住 graceMs
export function killGroupSync(pgid: unknown, { graceMs = 1500, stepMs = 100 }: KillOptions = {}) {
  if (!groupAlive(pgid)) return { was: false, forced: false };
  signalGroup(pgid, 'SIGTERM');
  for (let waited = 0; waited < graceMs; waited += stepMs) {
    sleepSync(stepMs);
    if (!groupAlive(pgid)) return { was: true, forced: false };
  }
  signalGroup(pgid, 'SIGKILL');
  for (let i = 0; i < 40 && groupAlive(pgid); i++) sleepSync(25);
  return { was: true, forced: true };
}

// 这个 pid 真是 Pigeon 自己的命令（pigeon.mjs）吗：pid 可能早被别的进程复用了，发信号前先看一眼命令行
export function isPigeonProc(pid: unknown) {
  if (windows) return false;
  if (!pidAlive(pid) || Number(pid) === process.pid) return false;
  try {
    const cmd = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(Number(pid))], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    return /pigeon\.mjs/.test(cmd);
  } catch { return false; }
}
// 给 Pigeon 自己的进程发信号（发件的命令、看护进程、run）。不是 Pigeon 的不碰
export function signalPigeon(pid: unknown, sig: NodeJS.Signals = 'SIGTERM') {
  if (!isPigeonProc(pid)) return false;
  try { process.kill(Number(pid), sig); return true; } catch { return false; }
}

// run、看护进程收到 SIGTERM / SIGINT / SIGHUP 时调 fn(信号名)。返回撤掉这些处理的函数
export function onStopSignals(fn: (sig: NodeJS.Signals) => void) {
  const sigs: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  const h: (sig: NodeJS.Signals) => void = sig => fn(sig);
  for (const s of sigs) process.on(s, h);
  return () => { for (const s of sigs) process.off(s, h); };
}

/* ---------- 派活原文 ---------- */
// pigeon resend 要用的原文和参数：run 的放 runs/<编号>.order.json，send / new 的放 bodies/<编号>.order.json。
// 只有自己能读（0600），跟着各自目录按 storage.keepDays 清（journal.mjs 的 pruneArtifacts）
export const isRunId: (id: unknown) => boolean = id => /^pg-[a-z0-9]{6,24}$/.test(String(id || ''));
export const isBandId = isBand;
const orderDir: (id: string) => string = id => (isRunId(id) ? runsDir() : path.join(pigeonDir(), 'bodies'));
export const orderFile: (id: string) => string = id => path.join(orderDir(id), `${id}.order.json`);
// 目录名字可能由软链接提供，排队或重发时同一个名字也可能已经指向另一份工程。
export function cwdStamp(cwd: string) {
  try {
    const real = fs.realpathSync(cwd), info = fs.statSync(real, { bigint:true });
    return info.isDirectory() ? fingerprint(JSON.stringify([real, String(info.dev), String(info.ino), String(info.birthtimeNs)])) : '';
  } catch { return ''; }
}

export function saveOrder(id: string, order: Order) {
  if (!isRunId(id) && !isBandId(id)) return false;
  try {
    waitIfStorageMovingSync();
    ensureDataDir(pigeonDir());
    const dir = orderDir(id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${id}.order.json`), tmp = `${file}.${process.pid}.tmp`;
    const binding = order.args?.cwd ? { cwdStamp:cwdStamp(order.args.cwd) } : {};
    replaceTextFile(file, tmp, JSON.stringify({ v: 1, id, at: Date.now(), ...binding, ...order }));
    return true;
  } catch (e) {
    process.stderr.write(`Pigeon 保存派活原文失败（${id}）：${(e as Error)?.message || e}\n`);
    return false;
  }
}
export function readOrder(id: string): SavedOrder | null {
  if (!isRunId(id) && !isBandId(id)) return null;
  const o = readJson(orderFile(id), null) as Partial<SavedOrder> | null;
  return o && typeof o === 'object' && typeof o.text === 'string' && o.cmd ? o as SavedOrder : null;
}
export const hasOrder: (id: string) => boolean = id => !!readOrder(id);

/* ---------- run 的记录 ---------- */
export const runMetaFile = (id: string, dir = runsDir()) => path.join(dir, `${id}.meta.json`);
export const readRunMeta = (id: string, dir = runsDir()): RunMeta | null => (isRunId(id) ? readJson(runMetaFile(id, dir), null) as RunMeta | null : null);
export function writeRunMeta(id: string, meta: RunMeta, dir = runsDir()) {
  const file = runMetaFile(id, dir), tmp = `${file}.${process.pid}.tmp`;
  replaceTextFile(file, tmp, JSON.stringify(meta));
}
// 某条 Codex 对话是哪件 run 开的（标题、在不在跑）：按 meta 的 thread 找，最新的在前
export function runOfThread(thread: string, dir = runsDir()) {
  if (!thread) return null;
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.meta.json')); } catch { return null; }
  let best = null;
  for (const f of names) {
    const m = readJson(path.join(dir, f), null) as RunMeta | null;
    if (m && m.thread === thread && (!best || (m.started || 0) > (best.started || 0))) best = m;
  }
  return best;
}
