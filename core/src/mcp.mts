#!/usr/bin/env node
// Pigeon 统一 MCP 服务（零外部依赖，stdio JSON-RPC 2.0）。
// 让 Codex、Antigravity、Cursor、Gemini CLI、Claude 桌面应用……任何支持 MCP 的 agent 都能：看有哪些 agent 和对话、
// 读分派规则、知道现在谁是指挥和自己是谁、派活（新开对话或给已有对话发消息）、等回信读回信、读别家的对话（要用户允许）。
// 约定：stdout 只能写单行 JSON-RPC 响应和通知，任何日志都写到 stderr，子命令一律捕获 stdout。
//
// 认身份：接入时写进对方配置的 --client <哪一家> --place <哪个位置>，加上握手时的 clientInfo（没写 --client 时按名字认，
// 见 lib/catalog.mjs）。认不出的不当成“你”：它派的活一律先等你放行。每次握手记到数据目录的 mcp-seen.json，接入页的“试一下”看它。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, isEntryScript } from './lib/common.mjs';
import { autoMigrateDefaultDir } from './lib/storage.mjs';
import { bindCli } from './lib/mcp/cli.mjs';
import { bindHandler } from './lib/mcp/handler.mjs';
import type { RequestId, McpRequest, McpResponse, McpNotification } from './lib/mcp/schema.mjs';
import type { McpHandler } from './lib/mcp/handler.mjs';

export { TOOLS, PROMPTS } from './lib/mcp/schema.mjs';
export type { McpRequest, McpResponse, McpNotification, HandlerOptions } from './lib/mcp/schema.mjs';
export {
  inferClientFromName, agentLabel, recordSeen, prefsOf, buildInstructions,
} from './lib/mcp/client.mjs';
export type { ClientIdentity, McpConnection } from './lib/mcp/client.mjs';
export { cliJson } from './lib/mcp/cli.mjs';
export type { CliOptions, CliResult } from './lib/mcp/cli.mjs';
export type { McpHandler } from './lib/mcp/handler.mjs';

export type StdioState = { inflight: Map<RequestId, AbortController>; running: Set<Promise<void>> };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PIGEON_SCRIPT = path.join(HERE, 'pigeon.mjs');

const VERSION: string = (() => { try { return (JSON.parse(fs.readFileSync(path.join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: string }).version || '0'; } catch { return '0'; } })();
export const createMcpHandler = bindHandler(VERSION, bindCli(PIGEON_SCRIPT));

export async function startStdioServer(argv: string[] = []) {
  try { await autoMigrateDefaultDir(); } catch {}
  const args = parseArgs(argv);
  const client = typeof args.client === 'string' ? args.client : '';
  const place = typeof args.place === 'string' ? args.place : '';
  // eslint-disable-next-line prefer-const
  let handle: McpHandler;
  let buf = '';
  // 请求各跑各的：等回信可能要十几分钟，这期间 ping、tools/list、取消都要能马上回。
  // inflight 记着还在跑的请求，客户端发 notifications/cancelled 就停掉那一个，按协议不再回它
  const inflight: StdioState['inflight'] = new Map();
  const running: StdioState['running'] = new Set();

  const writeLine: (obj: McpNotification | McpResponse | null) => void = obj => {
    if (!obj) return;
    process.stdout.write(JSON.stringify(obj) + '\n');
  };
  handle = createMcpHandler({ client, place, probe: !!args.probe, startedAt: performance.timeOrigin, notify: obj => writeLine(obj) });

  const processLine: (line: string) => void = line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: McpRequest | null;
    try {
      req = JSON.parse(trimmed);
    } catch {
      writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (req && req.method === 'notifications/cancelled') {
      const ac = inflight.get(req.params?.requestId!);
      if (ac) ac.abort();
      return;
    }
    const id = req && (typeof req.id === 'string' || typeof req.id === 'number') ? req.id : undefined;
    const ac = new AbortController();
    if (id !== undefined) inflight.set(id, ac);
    const job = Promise.resolve()
      .then(() => handle(req, { signal: ac.signal }))
      .then(res => { if (!ac.signal.aborted) writeLine(res); })
      .catch(e => { process.stderr.write(`pigeon mcp error: ${e?.stack || e}\n`); })
      .finally(() => { if (id !== undefined && inflight.get(id) === ac) inflight.delete(id); running.delete(job); });
    running.add(job);
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      processLine(line);
    }
  });

  await new Promise<void>(resolve => {
    process.stdin.on('end', async () => {
      if (buf.trim()) processLine(buf);
      await Promise.allSettled([...running]);
      handle.stop();
      resolve();
    });
    process.stdin.resume();
  });
  return 0;
}

// 被其他模块导入时不启动服务。
if (isEntryScript(import.meta.url)) {
  startStdioServer(process.argv.slice(2)).then(async code => { await new Promise(r => process.stdout.write('', r)); process.exit(code); });
}
