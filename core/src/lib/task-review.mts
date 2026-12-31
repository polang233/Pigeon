import fs from 'node:fs';
import path from 'node:path';
import { dataDirState, emit, isEntryScript, isLeadAgent, LOCAL, loadSettings, pigeonDir, readMovingMarker, sender, withLock, writeJsonAtomic } from './common.mjs';
import { t } from './i18n.mjs';
import { getNote } from './journal.mjs';
import { isBandId, isRunId, readRunMeta } from './proc.mjs';
import { maskSecrets } from './secrets.mjs';

import type { ParsedArgs, Sender } from './common.mjs';
import type { DiskNote } from './journal.mjs';
import type { RunMeta } from './proc.mjs';

type ReviewDraft = { accepted: boolean; by: 'user' | 'lead'; agent?: string; reason?: string };
export type TaskReview = Omit<ReviewDraft, 'by'> & { by?: ReviewDraft['by']; updated: number };
type ReviewCode = 'usage' | 'moving' | 'save_error' | 'not_found' | 'identity' | 'not_owner' | 'verification' | 'user_review' | 'no_reply';
type ReviewProblem = { status: number; result: { ok: false; code: ReviewCode; error: string } };
export type ReviewResponse = ReviewProblem | { status: 200; result: { ok: true; id: string; review: TaskReview } };
type Reviewer = Sender & { workerTask?: string };
type ReviewRow = Pick<DiskNote, 'from' | 'to' | 'state' | 'verification' | 'review'> &
  Pick<RunMeta, 'id' | 'task_id' | 'thread' | 'status' | 'summary'> & { answer_preview?: string };

const validId: (id: unknown) => boolean = id => typeof id === 'string' && id === id.trim() && (isBandId(id) || isRunId(id));
const agentId: (id: unknown) => boolean = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
const reviewFile = (root: string, id: string) => path.join(root, isRunId(id) ? 'runs' : 'bodies', id + '.review.json');

export function reviewReason(value: unknown) {
  if (typeof value !== 'string') return '';
  const clean = maskSecrets(value).text.replace(/[\p{Cc}\p{Cf}]/gu, c => /\s/u.test(c) ? ' ' : '')
    .replace(/\s+/gu, ' ').trim();
  return Array.from(maskSecrets(clean).text).slice(0, 200).join('').trim();
}

function cleanReview(row?: Partial<TaskReview> | null): TaskReview | undefined {
  if (typeof row?.accepted !== 'boolean' || !Number.isSafeInteger(row.updated) || row.updated! <= 0) return undefined;
  const { accepted, updated } = row as Required<Pick<TaskReview, 'accepted' | 'updated'>>;
  if (row.by !== 'lead') return { accepted, updated, ...(row.by === 'user' && { by: 'user' }) };
  if (!agentId(row.agent)) return undefined;
  const reason = !accepted && reviewReason(row.reason);
  return { accepted, updated, by: 'lead', agent: row.agent, ...(reason && { reason }) };
}

function directory(dir: string) {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

// 有限读取回执或回信开头，不跟随符号链接，不等待管道。
function readRegular(file: string, limit: number, complete = false) {
  let fd;
  try {
    if (!directory(path.dirname(file)) || !fs.lstatSync(file).isFile()) return '';
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (complete && stat.size > limit)) return '';
    const buf = Buffer.alloc(Math.min(stat.size, limit));
    return buf.toString('utf8', 0, fs.readSync(fd, buf));
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function readReceipt(file: string) {
  try { return cleanReview(JSON.parse(readRegular(file, 1024, true))); } catch { return undefined; }
}

function newest(saved: TaskReview | undefined, legacy: unknown) {
  // Windows 旧版把人工结论嵌在 journal。人工撤销也保留优先权。
  const old = cleanReview(legacy as Partial<TaskReview> | null);
  if (!old || old.by === 'lead') return saved;
  if (!saved || saved.by === 'lead' || old.updated > saved.updated) return old;
  return saved;
}

export function readTaskReview(id: string, legacy?: unknown, root = pigeonDir()) {
  return validId(id) ? newest(readReceipt(reviewFile(root, id)), legacy) : undefined;
}

const problem = (status: number, code: ReviewCode): ReviewProblem => ({ status, result: { ok: false, code, error: t('cli.review.' + code) } });

async function saveReview(id: string, review: ReviewDraft, current?: Reviewer): Promise<ReviewResponse> {
  if (!validId(id)) return problem(400, 'usage');
  if (readMovingMarker()) return problem(409, 'moving');
  const { dir: root, unmounted } = dataDirState();
  if (unmounted) return problem(503, 'save_error');
  const file = reviewFile(root, id), dir = path.dirname(file), run = isRunId(id);
  const task: () => ReviewRow | null = () => run ? readRunMeta(id) : getNote(id);
  try {
    // 锁放在数据目录根，验收被拒时不用创建正文目录。拿锁后再读任务和旧结论。
    if (!task()) return problem(404, 'not_found');
    return await withLock(path.join(root, path.basename(file)), () => {
      if (readMovingMarker()) return problem(409, 'moving');
      const folder = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (folder && !folder.isDirectory()) return problem(500, 'save_error');
      const row = task();
      if (!row || (run && (row.id || row.task_id) !== id)) return problem(404, 'not_found');
      if (current) {
        const from = row.from, target = run ? { agent: 'codex', loft: LOCAL, session: row.thread } : row.to;
        const session = from?.origin?.session || from?.session;
        if (!session || !current.session) return problem(403, 'identity');
        if (from.loft !== LOCAL || from.agent !== current.agent || session !== current.session ||
            (target?.loft === LOCAL && target.agent === current.agent && target.session === current.session) ||
            current.workerTask === id) return problem(403, 'not_owner');
        if (row.verification) return problem(409, 'verification');
      }
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) return problem(500, 'save_error');
      const saved = readReceipt(file), old = newest(saved, row.review);
      if (current && old && old.by !== 'lead') return problem(409, 'user_review');
      // 人可以撤销已过期的回信。指挥每次都须能确认任务确实有回信。
      if (current || review.accepted || !old) {
        const done = run ? row.status === 'done' : row.state === 'home';
        const preview = run ? row.summary : row.answer_preview;
        const answer = run ? path.join(dir, id + '.last.md') : path.join(root, 'answers', id + '.md');
        if (!done || (!(typeof preview === 'string' && preview.trim()) && !readRegular(answer, 2048).trim()))
          return problem(409, 'no_reply');
      }
      const success: (review: TaskReview) => ReviewResponse = review => ({ status: 200, result: { ok: true, id, review } });
      if (saved && saved === old && saved.accepted === review.accepted &&
          (saved.by || 'user') === review.by && saved.agent === review.agent && saved.reason === review.reason) return success(saved);
      const last = Math.max(saved?.updated || 0, old?.updated || 0);
      if (last >= Number.MAX_SAFE_INTEGER) return problem(500, 'save_error');
      const receipt = { ...review, updated: Math.max(Date.now(), last + 1) };
      if (!folder) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeJsonAtomic(file, receipt);
      return success(receipt);
    });
  } catch { return problem(500, 'save_error'); }
}

export const saveUserReview = (id: string, accepted: unknown) => typeof accepted === 'boolean'
  ? saveReview(id, { accepted, by: 'user' }) : Promise.resolve(problem(400, 'usage'));

async function checkTask(id: string, accepted: boolean, reason: string) {
  const current: Reviewer = sender();
  const env = process.env, viaMcp = env.PIGEON_VIA_MCP === '1';
  const place = env.PIGEON_FROM_PLACE, source = env.PIGEON_FROM_SOURCE;
  if (viaMcp && source !== 'config' || !agentId(current.agent) || ['you', 'unknown'].includes(current.agent))
    return problem(403, 'identity');
  const { raw } = await loadSettings();
  if (!isLeadAgent(raw, current.agent, LOCAL, { viaMcp, place, source })) return problem(403, 'not_owner');
  if (viaMcp && env.PIGEON_FROM_ORIGIN_SESSION) current.session = env.PIGEON_FROM_ORIGIN_SESSION;
  if (!current.session) return problem(403, 'identity');
  current.workerTask = env.PIGEON_BAND || env.PIGEON_TASK_ID;
  const response = await saveReview(id, { accepted, by: 'lead', agent: current.agent, ...(reason && { reason }) }, current);
  if (response.result.ok) await emit('PigeonReview', { id });
  return response;
}

export async function checkCmd(args: ParsedArgs) {
  const id = args._[0], ok = args.ok === true, reason = reviewReason(args.redo);
  const { status, result } = validId(id) && args._.length === 1 &&
    (ok ? args.redo === undefined : args.ok === undefined && !!reason)
    ? await checkTask(id, ok, reason) : problem(400, 'usage');
  if (args.json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(t(ok ? 'cli.review.accepted' : 'cli.review.returned', { id, reason }));
  else console.error(result.error);
  return result.ok ? 0 : status === 400 ? 64 : 1;
}

// Mac 的同源人工接口和 Windows 服务共用保存逻辑及跨进程文件锁。
if (isEntryScript(import.meta.url)) {
  const [id, value] = process.argv.slice(2);
  const { status, result } = await saveUserReview(id, value === 'true' ? true : value === 'false' ? false : undefined);
  console.log(JSON.stringify({ status, result }));
}
