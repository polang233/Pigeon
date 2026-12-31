// CLI 的 ok 可能只表示读到了记录。MCP 的 outcome 表示本次调用拿到了什么，
// state / status 保留任务自己的状态。只有 answered 才有可交回的 answer。
import { cleanFailure } from './failure.mjs';
import { isBand } from './common.mjs';

import type { Failure } from './failure.mjs';
import type { DiskNote } from './journal.mjs';
import type { RunRead } from './run-read.mjs';

export type ReceiptInput = {
  ok?: boolean; band?: string; id?: string; state?: string; status?: string; paused?: boolean;
  reason?: string; failure?: unknown; error?: string; uncertain?: boolean; truncated?: boolean;
  from?: DiskNote['from']; to?: DiskNote['to']; verification?: DiskNote['verification']; answer?: string; body?: string;
  [key: string]: unknown;
};
type Fields = Pick<ReceiptInput, 'id' | 'band' | 'state' | 'status' | 'paused' | 'reason' | 'verification' | 'truncated'> & {
  readOk?: boolean; failure?: Failure;
};
type Waiting = Fields & { ok: false; outcome: 'waiting'; next: string };
type Accepted = Fields & { ok: true; outcome: 'accepted'; next: string };
type Issue<K extends string> = Fields & { ok: false; outcome: K; error: string; next: string };
export type Unconfirmed = Issue<'unconfirmed'> | Issue<'timeout'>;
export type FailedReceipt = Issue<'failed'> | Issue<'refused'> | Issue<'read_error'>;
export type Answered = Fields & { ok: true; outcome: 'answered'; answer: string; body?: string; next?: string;
  from?: Omit<NonNullable<DiskNote['from']>, 'origin'> & { origin?: undefined }; to?: DiskNote['to'] };
export type DispatchReceipt = ((Accepted | Waiting) & { band: string }) | Unconfirmed | Exclude<FailedReceipt, Issue<'read_error'>>;
export type ReadReceipt = (Answered | Waiting | Unconfirmed | FailedReceipt) & {
  details?: Omit<ReceiptInput, 'answer'> & { unconfirmedAnswer?: string };
};
type CommandResult = { timedOut?: boolean; code?: number | null; stderr?: string };
export type ReadOptions = { full?: boolean; waited?: CommandResult; read?: CommandResult };

const check = '按原编号用 pigeon_read 核对，勿自动重发。';
const inspect = '请用户核对频道记录，勿自动重发。';

function issue<K extends (FailedReceipt | Unconfirmed)['outcome']>(outcome: K, fields: Fields, error: unknown, next = check): Issue<K> {
  return { ok: false, outcome, ...fields, error: String(error).slice(0, 400), next };
}

function pending(fields: Fields): Waiting;
function pending(fields: Fields, accepted: boolean): Waiting | Accepted;

function pending(fields: Fields, accepted = false): Waiting | Accepted {
  const next = fields.paused ? '已暂停，等用户继续后再查，勿重发。'
    : fields.state === 'asking' ? '等用户在 Pigeon 放行，勿重发。'
    : fields.id ? '稍后用 pigeon_read 查原编号，勿重发。'
    : '用 pigeon_wait 等这个编号，勿重发。';
  return { ok: accepted, outcome: accepted ? 'accepted' : 'waiting', ...fields, next } as Accepted | Waiting;
}

export function dispatchReceipt(data?: ReceiptInput | null, { wait = false, timedOut = false, code = 0 }: CommandResult & { wait?: boolean } = {}): DispatchReceipt {
  const { band, state, paused, reason, error } = data || {};
  const failure = state === 'failed' && cleanFailure(data?.failure);
  const fields = { band: isBand(band) ? band : undefined, state, ...(paused && { paused }), reason, ...(failure && { failure }) };
  if (state === 'refused' || reason === 'blocked')
    return issue('refused', fields, error || '没有发出。', inspect);
  if (timedOut) return issue('timeout', fields, '派单响应超时，是否发出尚未确认。', inspect);
  if (data?.uncertain) return issue('unconfirmed', fields, error || '未确认派单结果。', fields.band ? check : inspect);
  if (data?.ok === false || ['lost', 'stopped', 'failed'].includes(state!))
    return issue('failed', fields, error || '派单失败。', inspect);
  if (data?.ok !== true || !fields.band || code !== 0)
    return issue('unconfirmed', fields, '未确认派单结果。', inspect);
  return pending(fields, !wait) as (Accepted | Waiting) & { band: string };
}

function taskResult(fields: Fields, data: ReceiptInput, { timeout, waitFailed, readFailed }: { timeout: boolean; waitFailed: boolean; readFailed: boolean }): ReadReceipt {
  const { answer, body, verification, error, truncated } = data;
  const state = fields.status || fields.state;
  if (state === 'refused') return issue('refused', fields, error || '没有发出。', inspect);
  if (['lost', 'stopped', 'failed'].includes(state!))
    return issue('failed', fields, error || (state === 'lost' ? '结果未确认，对方可能仍在执行。' : '任务已停止或失败。'));
  if (verification?.matched === false) return issue('failed', fields, error || '验证口令不匹配。', inspect);
  if (['asking', 'queued', 'flying', 'delivered', 'running'].includes(state!)) {
    if (timeout) return issue('timeout', fields, '本次等待超时，任务可能仍在进行。');
    if (!readFailed && !waitFailed) return pending(fields);
    return issue('unconfirmed', fields, error || '等待或读取异常，尚未确认结果。');
  }
  // 等待刚超时也可能已经回信，以同一编号最新的读取结果为准。
  if (state !== (fields.id ? 'done' : 'home') || readFailed)
    return issue('unconfirmed', fields, error || '尚未确认任务结果。');
  if (verification && verification.matched !== true)
    return issue('unconfirmed', fields, '尚未核对验证口令。', '请在原指挥的同一连接用 pigeon_read 核对，勿重发。');
  if (typeof answer !== 'string' || !answer.trim() || truncated)
    return issue('unconfirmed', fields, truncated ? '回信已截断。' : error || '未读到回信内容。', '请人工查看 pigeon_read 的 full=true 详情，勿重发。');

  // 收件方依赖双方端点，首单验证还需比对派出的口令原文。
  // 没记下原发件会话的（Cursor、DSH 当指挥，或用户自己派的），指挥记不了结论，就不提示
  const own = data.from?.agent !== 'you' && (data.from?.origin?.session || data.from?.session);
  return { ok: true, outcome: 'answered', ...fields, from: data.from && { ...data.from, origin: undefined }, to: data.to,
    ...(verification ? { body } : own && { next: '自己的任务核对完，用 pigeon_check 记一次结论。' }), answer };
}

export function readReceipt(band: string, data?: ReceiptInput | RunRead | null, { full = false, waited, read }: ReadOptions = {}): ReadReceipt {
  const timeout = waited?.timedOut || waited?.code === 2;
  const run = band.startsWith('pg-');
  const fields = run ? { id: band } : { band };
  const state = run ? data?.status : data?.state;
  if (!state || (run ? data!.id : data!.band) !== band || read?.timedOut) {
    const error = timeout ? '等待超时，未能读取最新状态。' : read?.timedOut ? '读取超时。'
      : data?.error || read?.stderr?.trim() || '未能读取任务记录。';
    return issue(timeout || read?.timedOut ? 'timeout' : 'read_error', { ...fields, readOk: false }, error);
  }

  const { ok, answer, verification, paused, truncated, reason, failure: rawFailure, ...details } = data as ReceiptInput;
  const failure = state === 'failed' && cleanFailure(rawFailure);
  const receipt = taskResult({
    ...fields, readOk: true, ...(run ? { status: state } : { state }), verification, reason, ...(failure && { failure }),
    ...(paused && { paused }), ...(truncated && { truncated }),
  }, data!, { timeout, waitFailed: !!waited?.code, readFailed: ok !== true || !!read?.code || !!data!.uncertain });
  if (!full) return receipt;
  // 手动详情保留派出原文、过程和变更。中继残留、未完成的输出都不能提升为答案。
  if (!receipt.ok && answer) details.unconfirmedAnswer = answer;
  return { ...receipt, details };
}
