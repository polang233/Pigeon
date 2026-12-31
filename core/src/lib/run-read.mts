import { cleanFailure, failureText } from './failure.mjs';
import { markRetrieved } from './reply-receipts.mjs';
// 已关闭的对话仍可按任务号找回结果。仅取本地留存的正文和回信，不重启已有对话。
import fs from 'node:fs';
import path from 'node:path';
import { runsDir } from './common.mjs';
import { isRunId } from './proc.mjs';
import { t } from './i18n.mjs';

import type { ParsedArgs } from './common.mjs';
import type { Failure } from './failure.mjs';
import type { RunMeta, RunStatus } from './proc.mjs';

type RunFields = Pick<RunMeta, 'title' | 'from' | 'summary' | 'changes' | 'chain' | 'parent_id' | 'reply_to' | 'retry_of'> & {
  ok: true; id: string; agent: 'codex'; session: string; body: string; answer: string;
  truncated: boolean; bodyTruncated: boolean; state?: never; band?: never; uncertain?: never;
};
export type RunRead = RunFields & (
  | { status: 'done'; error?: string; failure?: never }
  | { status: 'running'; error?: never; failure?: never }
  | { status: 'unconfirmed'; error?: never; failure?: never }
  | { status: 'failed'; error?: string; failure?: Failure }
  | { status: 'stopped'; error?: never; failure?: never }
  | { status?: undefined; error?: never; failure?: never }
);
export type RunReadError = { ok: false; id: string; error: string };
export type RunReceipt = RunRead | RunReadError;

function regular(file: string, limit = 2 * 1024 * 1024): { text?: string; truncated?: boolean } {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return {};
    const buf = Buffer.alloc(Math.min(st.size, limit));
    return { text: buf.toString('utf8', 0, fs.readSync(fd, buf)), truncated: st.size > limit };
  } catch { return {}; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function readRun(id: string): RunRead | null {
  if (!isRunId(id)) return null;
  const base = path.join(runsDir(), id);
  let meta: RunMeta;
  try { meta = JSON.parse(regular(base + '.meta.json').text!); } catch { return null; }
  if ((meta?.id || meta?.task_id) !== id) return null;
  const answer = regular(base + '.last.md'), brief = regular(base + '.brief.md');
  const { status, title, from, thread, summary, changes, chain, parent_id, reply_to, retry_of } = meta;
  const failure = status === 'failed' && cleanFailure(meta.failure);
  const useSummary = meta.warning === 'no_images' || ['unknown', 'timeout'].includes((failure as Failure | undefined)?.code!);
  return { ok: true, id, status, title, from, agent: 'codex', session: thread || '', summary, changes,
    ...(status === 'done' && meta.error && { error: meta.error }),
    ...(failure && { failure, error: useSummary && summary ? summary : failureText(failure) }),
    chain, parent_id, reply_to, retry_of, body: brief.text || '', answer: answer.text || '',
    truncated: !!answer.truncated, bodyTruncated: !!brief.truncated } satisfies RunFields & { status?: RunStatus; error?: string; failure?: Failure } as RunRead;
}

export function readRunCmd(args: ParsedArgs) {
  const id = args._[0], r = readRun(id);
  if (!r) {
    const error = t('cli.read.missing', { id });
    if (args.json) console.log(JSON.stringify({ ok: false, id, error } satisfies RunReadError));
    else console.error(error);
    return 1;
  }
  if (!args.passive && (r.status === 'failed' || (r.status === 'done' && r.answer))) markRetrieved(id, r.from);
  if (args.json) console.log(JSON.stringify(r));
  else {
    console.log([id, r.title, r.status].filter(Boolean).join('  '));
    console.log(r.error || r.answer || r.summary || '');
    if (r.truncated) console.log(t('cli.read.truncated'));
  }
  return args.json || r.status === 'done' && r.answer ? 0 : r.status === 'running' ? 2 : 1;
}
