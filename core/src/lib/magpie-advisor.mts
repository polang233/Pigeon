import http from 'node:http';

export type AdviceRequest = {
  message: string; model: string; gatewayPort: number; deadline: number; signal?: AbortSignal; ready: () => boolean;
};
type GatewayError = { code: 'timeout' | 'unavailable' | 'failed' };
type Exchange = GatewayError | { code?: never; data: unknown };
export type Advice = GatewayError | { code: 'invalid' | 'disabled' } | { answer: string };
type Part = Record<string, unknown>;
type Catalog = Part & { data?: unknown };
type Completion = Part & { choices?: unknown };
type Choice = Part & { message?: Part };

const MAX_REQUEST = 8192;
const MAX_CATALOG = 1024 * 1024;
const MAX_COMPLETION = 64 * 1024;

// grokModels 的子集。只认 provider/model，模型本身可以带命名空间和版本标签。
export function magpieModel(id: unknown): id is string {
  if (typeof id !== 'string' || id.length > 160 || id.includes('..') ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]*)+$/.test(id)) return false;
  return !id.split('/').some(part => /^(?:group|auto|default)(?:$|:)/i.test(part));
}

export function privateGatewayText(text: string) {
  return /[\w.+-]+@[\w.-]+|\bBearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bsk-[\w-]+|(?:authorization|cookie|api[_ -]?key|access[_ -]?token|client[_ -]?secret|password|token|secret)["']?\s*[:=：]\s*\S/i.test(text);
}

// 先让 JSON.parse 验证语法，再比较原文和解析后的对象键数，拒绝重复键覆盖错误或工具请求。
export function gatewayJSON(source: string): unknown {
  let count = -1; // reviver 也会收到根对象。
  const data = JSON.parse(source, function (key, value) {
    if (!Array.isArray(this)) count++;
    return value;
  });
  for (const match of source.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*(:)?/g)) {
    if (match[1]) count--;
  }
  if (count !== 0) throw new Error('duplicate key');
  return data;
}

// 独立连接，不经全局代理、不跟随重定向、不重试。计时覆盖连接、响应头和整个正文。
function exchange(port: number, body: Buffer | undefined, deadline: number, signal?: AbortSignal): Exchange | Promise<Exchange> {
  const post = body !== undefined;
  const limit = post ? MAX_COMPLETION : MAX_CATALOG;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { code: 'timeout' };
  if (signal?.aborted) return { code: 'failed' };
  return new Promise<Exchange>(resolve => {
    const req = http.request({
      hostname: '127.0.0.1', port, agent: false, signal, maxHeaderSize: 16 * 1024,
      method: post ? 'POST' : 'GET', path: post ? '/v1/chat/completions' : '/v1/models',
      headers: {
        Accept: 'application/json', 'User-Agent': 'Pigeon',
        ...(post && { 'Content-Type': 'application/json', 'Content-Length': body.length }),
      },
    });
    const timer = setTimeout(() => finish({ code: 'timeout' }), remaining);
    let done = false;
    function finish(result: Exchange) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(Date.now() >= deadline ? { code: 'timeout' } : result);
      req.destroy();
    }
    const failed = () => finish({ code: 'failed' });
    req.on('error', failed);
    req.on('response', res => {
      res.on('error', failed);
      res.on('aborted', failed);
      const type = res.headers['content-type'];
      if (([401, 403] as (number | undefined)[]).includes(res.statusCode)) return finish({ code: 'unavailable' });
      if (res.statusCode !== 200 || res.headersDistinct['content-type']?.length !== 1 ||
          !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type!) || res.headers['content-encoding'] ||
          Number(res.headers['content-length']) > limit) return failed();
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > limit) return failed();
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (done || !res.complete || size > limit) return failed();
        try {
          const source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
          finish({ data: gatewayJSON(source) });
        } catch { failed(); }
      });
    });
    req.end(body);
  });
}

function rejected(part: Part) {
  return part.error != null || part.ok === false || part.truncated || part.incomplete_details != null ||
    (part.status != null && part.status !== 'completed') ||
    (part.finish_reason != null && part.finish_reason !== 'stop') ||
    (part.stop_reason != null && !(['stop', 'end_turn'] as unknown[]).includes(part.stop_reason));
}

function listed(data: Catalog | null, model: string) {
  if (!Array.isArray(data?.data) || rejected(data)) return false;
  const matches = (data.data as unknown[]).filter(row => (row as Part | null)?.id === model);
  if (matches.length !== 1) return false;
  const row = matches[0] as Part;
  return (row.owned_by === undefined || row.owned_by === model.split('/')[0]) &&
    (row.kind === undefined || row.kind === 'chat') && !rejected(row);
}

function completion(data: Completion | null, model: string) {
  if (!Array.isArray(data?.choices) || data.choices.length !== 1 ||
      (data.object !== undefined && data.object !== 'chat.completion') ||
      (data.model !== undefined && data.model !== model && data.model !== model.slice(model.indexOf('/') + 1))) return null;
  const [choice]: Choice[] = data.choices;
  const msg = choice?.message;
  if (choice?.finish_reason !== 'stop' || msg?.role !== 'assistant' || typeof msg.content !== 'string') return null;
  for (const part of [data, choice, msg]) {
    if (rejected(part) || part.tool_calls != null || part.tool_call != null || part.tool_use != null ||
        part.function_call != null || part.tools != null || part.refusal != null || part.delta != null) return null;
  }
  return msg.content;
}

export async function magpieAdvice({ message, model, gatewayPort, deadline, signal, ready }: AdviceRequest): Promise<Advice> {
  // 预览只用于比对。缺少原生端确认的端口时绝不猜测、读 Magpie 配置或找钥匙。
  const raw = process.env.PIGEON_ADVISOR_MAGPIE_PORT;
  const port = Number(raw);
  if (!/^[1-9]\d{0,4}$/.test(raw ?? '') || port > 65535 || port !== gatewayPort) return { code: 'unavailable' };
  const body = Buffer.from(JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: message }] }));
  if (body.length > MAX_REQUEST) return { code: 'invalid' };
  const catalog = await exchange(port, undefined, Math.min(deadline, Date.now() + 5000), signal);
  if (catalog.code) return catalog;
  if (!listed(catalog.data as Catalog | null, model)) return { code: 'unavailable' };
  if (!ready()) return { code: 'disabled' };
  const response = await exchange(port, body, deadline, signal);
  if (response.code) return response;
  const answer = completion(response.data as Completion | null, model);
  return answer ? { answer } : { code: 'failed' };
}
