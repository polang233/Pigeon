// MiniMax CLI 是一次性文本接口。只传正文，不把项目文件、工具或会话交给模型。
import fs from 'node:fs';
import { classifyFailure } from './failure.mjs';
import os from 'node:os';
import path from 'node:path';
import { windows, findCommand, spawnJob, viaNode } from './windows.mjs';
import { killGroup } from './proc.mjs';

import type { ChildProcess } from 'node:child_process';
import type { Failure } from './failure.mjs';

export type MmxResponse = {
  type?: unknown; role?: unknown; model?: unknown; error?: { message?: unknown }; is_error?: unknown;
  base_resp?: { status_code?: unknown; status_msg?: unknown };
  stop_reason?: string | null; finish_reason?: unknown; tool_calls?: unknown; function_call?: unknown;
  content?: { type?: unknown; text?: unknown; tool_calls?: unknown; function_call?: unknown }[];
};
type ExitError = 'usage' | 'auth' | 'quota' | 'cli_timeout' | 'network' | 'filtered' | 'cli';
type StopError = 'timeout' | 'cli' | 'too_large';
export type MmxError = ExitError | StopError | 'format' | 'api' | 'max_tokens' | 'tool' | 'stopped' | 'thinking' | 'empty';
export type MmxResult =
  | { answer: string; model: string; error?: never; failure?: never }
  | { error: MmxError; failure?: Failure; answer?: never; model?: never };
export type MmxOptions = {
  bin: string; message: string; model?: string; deadline: number; onStart: (child: ChildProcess) => void;
};

export const MMX = 'minimax';

// 接入页会自动查询登录状态，不能在当前项目里搜索可执行文件。
export function mmxBin() {
  if (windows) {
    const found = findCommand('mmx');
    return found?.args[0] || found?.command || '';
  }
  const dirs = process.env.PIGEON_BIN_DIRS != null ? process.env.PIGEON_BIN_DIRS.split(':')
    : [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const candidates = process.env.PIGEON_MMX_BIN != null ? [process.env.PIGEON_MMX_BIN]
    : dirs.filter(d => path.isAbsolute(d)).map(d => path.join(d, 'mmx'));
  for (const bin of candidates) {
    if (!path.isAbsolute(bin)) continue;
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch {}
  }
  return '';
}

// mmx 1.0.31 的非流式 JSON 直接返回 Messages 响应。--stream 会丢掉停止原因，
// --quiet 只打印裸文本。两者都不能用来确认一次完整交付。
function chatResult(data?: MmxResponse | null): MmxResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'format' };
  if (data.error != null || data.type === 'error' || data.is_error === true ||
      (data.base_resp != null && data.base_resp.status_code !== 0)) {
    const failure = classifyFailure({ ...data, ...data.error,
      message: data.error?.message || data.base_resp?.status_msg || '' });
    return { error: 'api', ...(failure.code !== 'unknown' && { failure }) };
  }

  // 有前言也不能交付工具请求或被截断的答案。不要根据 usage 或思考块猜测截断。
  const { content, stop_reason: stop, finish_reason: finish } = data;
  if (stop === 'max_tokens' || finish === 'length') return { error: 'max_tokens' };
  if (stop === 'tool_use' || finish === 'tool_calls' || finish === 'function_call' ||
      data.tool_calls != null || data.function_call != null) return { error: 'tool' };
  if (stop === 'refusal' || finish === 'content_filter') return { error: 'filtered' };
  if (![undefined, null, 'end_turn', 'stop'].includes(stop) ||
      (finish != null && finish !== 'stop')) return { error: 'stopped' };
  if (!Array.isArray(content) || (data.type !== undefined && data.type !== 'message') ||
      (data.role !== undefined && data.role !== 'assistant')) return { error: 'format' };

  const parts = [];
  let thinking = false;
  for (const block of content) {
    if (block?.type === 'tool_use' || block?.type === 'tool_result' ||
        block?.tool_calls != null || block?.function_call != null) return { error: 'tool' };
    if (block?.type === 'thinking') thinking = true;
    else if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else return { error: 'format' };
  }
  const answer = parts.join('').trim();
  if (!answer) return { error: thinking ? 'thinking' : 'empty' };
  const model = typeof data.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(data.model)
    ? data.model : '';
  return { answer, model };
}

export function mmxAnswer(data?: MmxResponse | null) {
  return chatResult(data).answer || '';
}

// mmx 默认只给 4096 token，思考也算在里面，长一点的任务还没写正文就停了。
const MAX_TOKENS = '65536';
export function mmxTextArgs(model?: string) {
  const args = ['text', 'chat', '--messages-file', '-', '--output', 'json', '--non-interactive', '--max-tokens', MAX_TOKENS];
  if (model) args.push('--model', model);
  return args;
}

// mmx-fetch.mjs 没生效时（比如走代理），满 300 秒还没写完就会断，mmx 报成连不上（6）。
const preload = '--import=' + new URL('./mmx-fetch.mjs', import.meta.url).href;
export function exitError(code: number | null, ms: number): ExitError {
  if (code === 6 && ms >= 295_000 && ms < 310_000) return 'cli_timeout';
  return ({ 2: 'usage', 3: 'auth', 4: 'quota', 5: 'cli_timeout', 6: 'network', 10: 'filtered' } as Partial<Record<number, ExitError>>)[code!] || 'cli';
}

export async function textChat({ bin, message, model, deadline, onStart }: MmxOptions): Promise<MmxResult> {
  if (deadline <= Date.now()) return { error: 'timeout' };
  const started = Date.now();
  const args = [...mmxTextArgs(model), '--timeout', String(Math.ceil((deadline - started) / 1000))];
  const child = spawnJob(...viaNode(bin, args), { cwd: os.homedir(), env: { ...process.env, NODE_OPTIONS: preload }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  const chunks: Buffer[] = [];
  let size = 0, failed: StopError | '' = '';
  const stop: (why: StopError) => void = why => {
    if (failed) return;
    failed = why;
    if (child.pid) killGroup(child.pid).catch(() => {});
  };
  child.stdout!.once('error', () => stop('cli'));
  child.stdout!.on('data', chunk => {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) stop('too_large');
    else if (!failed) chunks.push(chunk);
  });
  child.stdin!.on('error', () => {});
  const timer = setTimeout(() => stop('timeout'), Math.max(1, deadline - Date.now()));
  onStart(child);
  child.stdin!.end(JSON.stringify([{ role: 'user', content: message }]));
  const code = await closed;
  clearTimeout(timer);
  if (failed) return { error: failed };
  // mmx src/errors/codes.ts。认证失败不代表未登录，登录探测另走 auth status。
  // stderr、原始错误和未知停止原因都可能带账号或请求内容，诊断只返回固定枚举。
  if (code !== 0) {
    const error = exitError(code, Date.now() - started);
    let failure;
    if (error === 'quota') {
      try {
        const data = (JSON.parse as (source: string | Buffer) => MmxResponse | null)(Buffer.concat(chunks));
        failure = classifyFailure({ ...data, ...data?.error }, 'quota');
      } catch {}
    }
    return { error, ...(failure?.resetsAt && { failure }) };
  }
  let data: MmxResponse | null;
  try {
    const output = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    data = JSON.parse(output) as MmxResponse | null;
  } catch { return { error: 'format' }; }
  return chatResult(data);
}
