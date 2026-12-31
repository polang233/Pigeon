// ACP v1 stdio：每次起一个进程，新建或加载指定对话，最多发一轮纯文本。
// https://agentclientprotocol.com/protocol/v1/initialization
import { classifyFailure } from './failure.mjs';
import { spawnJob } from './windows.mjs';
import { isAbsolute, resolve } from 'node:path';
import { t } from './i18n.mjs';
import { sameDir } from './acp-resume.mjs';
import { killGroup } from './proc.mjs';
import { detectSecrets, maskSecrets } from './secrets.mjs';
import { GROK_ACP_MODEL, grokAcpEnv, grokAcpError } from './acp-agents.mjs';

import type { ChildProcess } from 'node:child_process';
import type { AcpProfile } from './acp-agents.mjs';
import type { Failure } from './failure.mjs';

export type AcpProbeOptions = Omit<AcpProfile, 'args'> & {
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
};
export type AcpPromptOptions = AcpProbeOptions & {
  text: string;
  resumeId?: string;
  onSpawn?: (child: ChildProcess) => void;
  onReady?: () => boolean | void | Promise<boolean | void>;
  onUpdate?: (value: string) => void;
};
export type AcpHandshake = { protocolVersion: 1; agentCapabilities: { loadSession: boolean }; sessionReady?: true };
export type AcpResult = { answer: string; sessionId: string; readonly canLoad: boolean; readonly permissionDenied: boolean };
export type AcpErrorCode = 'auth' | 'protocol' | 'capabilities' | 'cancelled' | 'failed' | 'start' | 'text' | 'timeout'
  | 'too_large' | 'empty' | 'closed' | 'max_tokens' | 'max_turn_requests' | 'refusal';
type ConfigOption = { id?: string; category?: unknown; currentValue?: string | boolean };
type RpcResult = {
  [key: string]: unknown;
  protocolVersion?: unknown;
  agentCapabilities?: { loadSession?: unknown; promptCapabilities?: Record<string, unknown>; mcpCapabilities?: Record<string, unknown>; [key: string]: unknown };
  authMethods?: { id?: unknown; type?: unknown }[];
  configOptions?: ConfigOption[];
  models?: { currentModelId?: unknown };
  modes?: { currentModeId?: unknown };
  sessionId?: string;
  stopReason?: string;
};
type RpcParams = {
  sessionId?: unknown;
  options?: { kind?: unknown; optionId?: unknown }[];
  update?: RpcResult & { sessionUpdate?: unknown; content?: { type?: unknown; text?: unknown; annotations?: { audience?: unknown } } };
};
type RpcError = { code?: unknown; message?: unknown; data?: Record<string, unknown> };
type Incoming = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: RpcParams; result?: RpcResult; error?: RpcError };
type Outgoing = { method: string; params: object; id?: number } | { id: unknown; result: object } | { id: unknown; error: RpcError };
type Pending = { id: number; method: string; resolve: (value: RpcResult) => void; reject: (error: AcpError) => void };
type AcpChild = ChildProcess & { stdin: NonNullable<ChildProcess['stdin']>; stdout: NonNullable<ChildProcess['stdout']> };

const MAX_LINE = 4 * 1024 * 1024, MAX_OUTPUT = 16 * 1024 * 1024;
const object: (v: unknown) => boolean = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const validId: (id: unknown) => boolean = id => id === null || typeof id === 'string' || Number.isSafeInteger(id);
const packet: (message: Outgoing) => string = message => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';

// 只给看护进程固定提示。对端的报错、诊断流、工具参数和思考内容都可能带密钥。
class AcpError extends Error {
  declare code: AcpErrorCode;
  declare failure: Failure;
  constructor(code: AcpErrorCode, message = t('cli.acp.transport.' + code)) {
    super(message);
    this.code = code;
    // 本地提示只给用户看，不能靠它猜故障类别。
    this.failure = { code: code === 'timeout' || code === 'auth' ? code
      : ['too_large', 'max_tokens', 'max_turn_requests'].includes(code) ? 'too_long' : 'unknown' };
  }
}

function grokError(kind: Parameters<typeof grokAcpError>[0]) {
  const code = kind.startsWith('model') ? 'capabilities' : kind === 'turnFailed' ? 'failed' : 'auth';
  return new AcpError(code, grokAcpError(kind));
}

function checkGrokModel(session: RpcResult) {
  const options = session.configOptions ?? [];
  if (!Array.isArray(options)) throw grokError('model');
  const models = options.filter(item => item?.category === 'model' || item?.id === 'model');
  const speeds = options.filter(item => item?.category === 'speed' || ['fast', 'speed', 'fast_mode'].includes(item?.id!));
  const current = session.models?.currentModelId;
  if (models.length > 1 || (models.length === 1 && models[0].currentValue !== GROK_ACP_MODEL)
      || (current !== undefined && current !== GROK_ACP_MODEL) || (!models.length && current === undefined)
      || speeds.some(item => ![false, 'false', 'standard', 'normal', 'off'].includes(item.currentValue!))) throw grokError('model');
}

function checkInitialize({ protocolVersion, agentCapabilities: caps = {}, authMethods = [] }: RpcResult) {
  // v1 默认支持纯文本；扩展字段可以不认识，不能把错误类型当成协商成功。
  if (protocolVersion !== 1 || !object(caps) || !Array.isArray(authMethods)
      || (caps.loadSession !== undefined && typeof caps.loadSession !== 'boolean')
      || ['promptCapabilities', 'mcpCapabilities', 'sessionCapabilities', 'auth']
        .some(key => key in caps && !object(caps[key]))) throw new AcpError('capabilities');
  const { promptCapabilities: prompt = {}, mcpCapabilities: mcp = {} } = caps;
  for (const flag of [prompt.image, prompt.audio, prompt.embeddedContext, mcp.http, mcp.sse]) {
    if (flag !== undefined && typeof flag !== 'boolean') throw new AcpError('capabilities');
  }
}

function checkSessionId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !id.trim() || id.length > 1024
      || /[\x00-\x1f\x7f]/.test(id) || detectSecrets(id).length) throw new AcpError('protocol');
}

// https://agentclientprotocol.com/protocol/v1/session-setup
// 标准加载响应可以是 {}。对端若回传身份或目录，必须和请求一致。
function checkLoaded(session: RpcResult, sessionId: string, cwd: string) {
  if ('sessionId' in session && session.sessionId !== sessionId) throw new AcpError('protocol');
  for (const field of ['cwd', 'directory']) {
    if (!(field in session)) continue;
    const dir = session[field];
    // 对端可能回传真实路径或链接路径，按真实路径比较；仍要求是绝对路径
    if (typeof dir !== 'string' || !isAbsolute(dir) || !sameDir(resolve(dir), cwd)) throw new AcpError('protocol');
  }
  if (('success' in session && session.success !== true) || ('loaded' in session && session.loaded !== true)
      || 'error' in session) throw new AcpError('failed');
}

function denyPermission(params?: RpcParams, sessionId?: string) {
  // 只选明确且唯一对应“拒绝这一次”的编号，不替用户记住任何决定。
  const options = params?.options;
  if (sessionId && params?.sessionId === sessionId && Array.isArray(options)) {
    const id = options.find(o => o?.kind === 'reject_once')?.optionId;
    if (typeof id === 'string' && id && options.filter(o => o?.optionId === id).length === 1) {
      return { outcome: 'selected', optionId: id };
    }
  }
  return { outcome: 'cancelled' };
}

// 按字节限长再解码。即使换行一直没来，或中文的几个字节分两次到达，也不会无限缓存或乱码。
function readLines(receive: (msg: Incoming) => void): (chunk: Buffer) => void {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0, size = 0, parts: Buffer[] = [];
  return chunk => {
    total += chunk.length;
    if (total > MAX_OUTPUT) throw new AcpError('too_large');
    for (let start = 0; start < chunk.length;) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      size += part.length;
      if (size > MAX_LINE) throw new AcpError('too_large');
      if (end < 0) { parts.push(part); return; }
      const line = parts.length ? Buffer.concat([...parts, part], size) : part;
      parts = [];
      size = 0;
      receive(JSON.parse(decoder.decode(line)) as Incoming);
      start = end + 1;
    }
  };
}

function rpcDetail(error?: RpcError): Failure {
  const detail = classifyFailure({ ...error?.data, ...error });
  const data = error?.data ? classifyFailure(error.data) : detail;
  return detail.code === 'unknown' || data.code === 'quota' ? data : detail;
}

function rpcFailure(error?: RpcError) {
  if (!Number.isInteger(error?.code) || typeof error!.message !== 'string') return 'protocol';
  // -32000 也是 JSON-RPC 通用的服务端错误，对方写明额度不足时不能说成没登录。
  if (error!.code === -32000) return rpcDetail(error).code === 'quota' ? 'failed' : 'auth';
  if (error!.code === -32800) return 'cancelled';
  if (error!.code === -32601 || error!.code === -32602) return 'capabilities';
  return 'failed';
}

// 先送取消和 EOF，给服务一点时间收尾。组长退出后，仍可能有同组孙进程。
async function stop(child: AcpChild, exited: Promise<void>, cancelSession?: string) {
  const waitForExit = async () => {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([exited, new Promise(done => { timer = setTimeout(done, 100); })]);
    clearTimeout(timer);
  };
  const cancel = cancelSession && packet({ method: 'session/cancel', params: { sessionId: cancelSession } });
  try { child.stdin.end(cancel); } catch {}
  await waitForExit();
  child.stdin.destroy();
  child.stdout.destroy();
  const { forced } = await killGroup(child.pid, { graceMs: 250, stepMs: 25 });
  if (forced) await waitForExit();
}

function run(options: AcpProbeOptions, probe: true): Promise<AcpHandshake>;
function run(options: AcpPromptOptions, probe: false): Promise<AcpResult>;

async function run(options: AcpProbeOptions & Partial<AcpPromptOptions>, probe: boolean): Promise<AcpHandshake | AcpResult> {
  const { command, args = [], argv0, grokCachedAuth, analysisMode, env, signal, text, resumeId, onSpawn, onReady, onUpdate } = options;
  let { cwd, timeoutMs } = options;
  if (!probe && (typeof text !== 'string' || !text.trim())) throw new AcpError('text');
  if (signal != null && !(signal instanceof AbortSignal)) throw new AcpError('start');
  if (signal?.aborted) throw new AcpError('cancelled');
  // 显式传入缺失的绑定值也必须失败；只有省略 resumeId 才新建。
  const loading = !probe && Object.hasOwn(options, 'resumeId');
  if (loading) {
    checkSessionId(resumeId);
    if (resumeId.trim() !== resumeId) throw new AcpError('protocol');
    if (grokCachedAuth || analysisMode) throw new AcpError('capabilities');
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new AcpError('start');
  }
  timeoutMs ??= probe ? 5000 : 600000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new AcpError('timeout');
  const limit = Math.min(timeoutMs, probe ? 10000 : 2147483647);
  let child: AcpChild;
  try {
    cwd = resolve(cwd ?? process.cwd());
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new AcpError('start');
    child = spawnJob(command, args, { cwd, argv0, env: grokCachedAuth ? grokAcpEnv() : env,
      detached: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] }) as AcpChild;
  } catch { throw new AcpError('start'); }

  let seq = 0, pending: Pending | null | undefined, rejectReady: Pending['reject'] | undefined, failure: AcpError | undefined,
    sessionId: string | undefined, lastProgress: string | undefined, exitTimer: NodeJS.Timeout | undefined, closing = false;
  const chunks: string[] = [];
  function fail(code: AcpErrorCode, error = new AcpError(code)) {
    failure ??= error;
    pending?.reject(failure);
    rejectReady?.(failure);
  }
  function progress(value: string) {
    if (failure || value === lastProgress) return;
    lastProgress = value;
    try { onUpdate?.(value); } catch { fail('failed'); }
  }
  function send(message: Outgoing) {
    if (failure) throw failure;
    if (child.stdin.writableLength > MAX_LINE) throw new AcpError('too_large');
    child.stdin.write(packet(message));
  }
  // 请求串行，只有当前请求的同类型、同值 id 能完成它。对端反向请求另行答复。
  async function request(method: string, params: object) {
    if (failure) throw failure;
    const result = await new Promise<RpcResult>((resolve, reject) => {
      pending = { id: ++seq, method, resolve, reject };
      send({ id: seq, method, params });
    });
    // 同一批输出中，合法响应后面还可能紧跟一行无效消息。
    if (failure) throw failure;
    return result;
  }
  let permissionDenied = false;
  function update(params?: RpcParams) {
    const u = params?.update;
    if (typeof params?.sessionId !== 'string' || typeof u?.sessionUpdate !== 'string') throw new AcpError('protocol');
    // 回放发生在 load 响应之前。整段只核对会话，不累计文本或转发工具进度。
    if (pending?.method === 'session/load') {
      if (params.sessionId !== sessionId) throw new AcpError('protocol');
      return;
    }
    if (grokCachedAuth && params.sessionId === sessionId && u.sessionUpdate === 'config_option_update') {
      try { checkGrokModel(u); } catch { throw grokError(pending?.method === 'session/prompt' ? 'modelChanged' : 'model'); }
    }
    if (pending?.method !== 'session/prompt' || params.sessionId !== sessionId) return;
    switch (u.sessionUpdate) {
      case 'agent_thought_chunk': return progress(t('cli.acp.transport.thinking'));
      case 'tool_call':
      case 'tool_call_update': return progress(t('cli.acp.transport.usingTool'));
      case 'agent_message_chunk': {
        const c = u.content;
        if (typeof c?.type !== 'string') throw new AcpError('protocol');
        if (c.type !== 'text') return;
        if (typeof c.text !== 'string') throw new AcpError('protocol');
        const audience = c.annotations?.audience;
        if (audience != null && !(Array.isArray(audience) && audience.includes('user'))) return;
        chunks.push(c.text);
        progress(t('cli.acp.transport.receiving'));
      }
    }
  }
  const read = readLines(msg => {
    if (failure) return;
    if (!object(msg) || msg.jsonrpc !== '2.0') throw new AcpError('protocol');
    const { id, method, params } = msg;
    if ('id' in msg && !validId(id)) throw new AcpError('protocol');
    if ('method' in msg) {
      if (typeof method !== 'string' || !method || 'result' in msg || 'error' in msg) throw new AcpError('protocol');
      if (!('id' in msg)) {
        if (method === 'session/update') update(params);
      } else if (method === 'session/request_permission') {
        send({ id, result: { outcome: denyPermission(params, sessionId) } });
        if (pending?.method === 'session/prompt' && params?.sessionId === sessionId) permissionDenied = true;
        if (!loading || pending?.method === 'session/prompt') progress(t('cli.acp.transport.denied'));
      } else {
        send({ id, error: { code: -32601, message: 'Method not found' } });
      }
      return;
    }
    if (!('id' in msg) || ('result' in msg) === ('error' in msg)) throw new AcpError('protocol');
    if (pending?.id !== id) return;
    if ('error' in msg) {
      const code = rpcFailure(msg.error);
      const grokAuthFailed = grokCachedAuth && code !== 'protocol' && (pending!.method === 'authenticate' || code === 'auth');
      const grokTurnFailed = grokCachedAuth && code === 'failed' && pending!.method === 'session/prompt';
      const error = grokAuthFailed ? grokError('authFailed') : grokTurnFailed ? grokError('turnFailed') : new AcpError(code);
      const detail = code === 'auth' ? { code } as Failure : rpcDetail(msg.error);
      if (detail.code !== 'unknown' || msg.error?.data) error.failure = detail;
      fail(code, error);
      pending = null;
      return;
    }
    if (!object(msg.result)) throw new AcpError('protocol');
    if (grokCachedAuth && pending!.method === 'session/new') sessionId = msg.result!.sessionId;
    pending!.resolve(msg.result!);
    pending = null;
  });

  const abort = () => fail('cancelled');
  const timer = setTimeout(() => fail('timeout'), limit);
  const exited = new Promise<void>(done => {
    child.once('error', () => { fail('start'); done(); });
    child.once('exit', () => {
      // 组长退出后，管道里可能还有最后一帧，也可能有孙进程一直占着管道。
      if (!closing && (pending || rejectReady) && !failure) exitTimer = setTimeout(() => fail('closed'), 100);
      done();
    });
  });
  child.stdin?.on('error', () => fail('closed'));
  child.stdout?.on('error', () => fail('closed'));
  child.stdout?.on('end', () => { if (pending || rejectReady) fail('closed'); });
  child.stdout?.on('data', chunk => {
    if (failure || closing) return;
    try { read(chunk); } catch (e) { if (e instanceof AcpError) fail(e.code, e); else fail('protocol'); }
  });

  try {
    signal?.addEventListener('abort', abort, { once: true });
    if (!child.pid) throw new AcpError('start');
    onSpawn?.(child);
    progress(t('cli.acp.transport.connecting'));
    const init = await request('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'pigeon-acp', version: '1' },
    });
    checkInitialize(init);
    if (grokCachedAuth) {
      const methods = init.authMethods ?? [];
      const ids = methods.map(method => method?.id);
      const cached = methods.find(method => method?.id === 'cached_token');
      if (!cached || (cached.type !== undefined && cached.type !== 'agent')
          || new Set(ids).size !== ids.length || ids.some(id => id !== 'cached_token' && id !== 'grok.com'))
        throw grokError('authMethod');
    }
    // v1 只有顶层 loadSession 明确为 true 才声明了 session/load。
    // 不透传对端元数据，也不把 sessionCapabilities.resume 当作加载历史。
    const declared = init.agentCapabilities?.loadSession === true;
    const handshake: AcpHandshake = {
      protocolVersion: init.protocolVersion as 1,
      agentCapabilities: { loadSession: declared },
    };
    if (probe && !analysisMode) return handshake;
    const canLoad = declared && !grokCachedAuth && !analysisMode;
    if (loading && !canLoad) throw new AcpError('capabilities');
    if (grokCachedAuth) {
      const auth = await request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
      if (auth.success === false || auth.authenticated === false) throw grokError('authFailed');
    }

    if (loading) {
      sessionId = resumeId!;
      const loaded = await request('session/load', { sessionId, cwd, mcpServers: [] });
      checkLoaded(loaded, sessionId, cwd);
    } else {
      progress(t('cli.acp.transport.opening'));
      const session = await request('session/new', { cwd, mcpServers: [] });
      ({ sessionId } = session);
      checkSessionId(sessionId);
      if (grokCachedAuth) checkGrokModel(session);
      if (analysisMode) {
        // Cline 的 --plan 不进入 ACP 设置。Kilo 也要在 ACP 会话内切换。
        // Qwen 从 argv 接收 plan；若会话回报其他档，先切到 plan 并等对端确认。
        const mode = Array.isArray(session.configOptions) ? session.configOptions.find(opt => opt?.category === 'mode') : null;
        if ((mode?.currentValue ?? session.modes?.currentModeId) !== analysisMode) {
          await request('session/set_mode', { sessionId, modeId: analysisMode });
        }
      }
    }
    if (probe) return { ...handshake, sessionReady: true };
    progress(t('cli.acp.transport.waiting'));
    if (failure) throw failure;
    // 完成握手之后再由看护进程核对派活状态。停止时不把正文写进管道。
    if (onReady) {
      // 异步核对也受同一个超时和中止信号约束，迟到的确认不能再发正文。
      try {
        const ready = await new Promise((resolve, reject) => {
          rejectReady = reject;
          Promise.resolve(onReady()).then(resolve, reject);
        });
        if (ready === false) throw new AcpError('cancelled');
      } finally { rejectReady = undefined; }
    }
    if (failure) throw failure;
    const { stopReason } = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    const answer = chunks.join(''), hasAnswer = !!answer.trim();
    if (stopReason !== 'end_turn' || !hasAnswer) {
      const known = ['max_tokens', 'max_turn_requests', 'refusal', 'cancelled'];
      const code = stopReason === 'end_turn' ? 'empty' : known.includes(stopReason!) ? stopReason as AcpErrorCode : 'protocol';
      const error = new AcpError(code);
      if (permissionDenied && !hasAnswer && ['empty', 'refusal', 'cancelled'].includes(code))
        error.failure = { code: 'permission' };
      throw error;
    }
    // 密钥也可能拆在两个文本块里，合并后再打码。
    // 可显式读取 canLoad，原调用方序列化结果时仍仅包含回复和会话编号。
    return Object.defineProperties({ answer: maskSecrets(answer).text, sessionId }, {
      canLoad: { value: canLoad }, permissionDenied: { value: permissionDenied },
    }) as AcpResult;
  } catch (e) {
    throw e instanceof AcpError ? e : new AcpError('failed');
  } finally {
    closing = true;
    clearTimeout(timer);
    clearTimeout(exitTimer);
    signal?.removeEventListener('abort', abort);
    if (child.pid) await stop(child, exited, pending?.method === 'session/prompt' ? sessionId : undefined);
  }
}

// 探测不登录、不发任务。分析模式的接收方还会在临时目录试建会话。
export async function probeAcp({ command, args, argv0, grokCachedAuth, analysisMode, cwd, env, timeoutMs, signal }: AcpProbeOptions) {
  return run({ command, args, argv0, grokCachedAuth, analysisMode, cwd, env, timeoutMs, signal }, true);
}

export async function acpPrompt(options: AcpPromptOptions) {
  return run(options, false);
}
