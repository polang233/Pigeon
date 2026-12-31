import { ACP_IDS } from '../acp-agents.mjs';
import { DELIVERABLES } from '../handoff.mjs';
import type { DispatchReceipt, ReadReceipt } from '../receipt.mjs';
import type { CliOptions, CliResult } from './cli.mjs';

export type RequestId = string | number;

export type Metadata = { progressToken?: unknown; [key: string]: unknown };
export type Arguments = { agent?: unknown; limit?: number; deliverable?: string; [key: string]: unknown };
export type McpRequest = {
  jsonrpc?: unknown; id?: RequestId | null; method?: string;
  params?: { requestId?: RequestId; name?: string; uri?: unknown; arguments?: Arguments; _meta?: Metadata;
    clientInfo?: { name?: unknown; version?: unknown }; protocolVersion?: unknown };
};
type RpcBase = { jsonrpc: '2.0'; id: RequestId | null };
export type McpResponse = RpcBase & ({ result: unknown } | { error: { code: number; message: string } });
export type McpNotification = { jsonrpc: '2.0' } & (
  | { method: 'notifications/resources/updated'; params: { uri: string } }
  | { method: 'notifications/progress'; params: { progressToken: unknown; progress: number; message: string } }
);

type ToolSchema = {
  name: string; description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: string; description?: string; enum?: string[] }>;
    required?: string[]; additionalProperties?: boolean };
};
export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export const TOOLS: ToolSchema[] = [
  {
    name: 'pigeon_whoami',
    description: '核对发件身份、指挥、派活和读对话权限。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pigeon_verify',
    description: '仅应用户明确要求验证接入。先用 pigeon_whoami 核对身份，默认由指挥向另一家本机 agent 发随机口令（消耗额度）。普通发件人用 mode=dispatch，按原权限审批。同连接 pigeon_wait 查 verification.matched，勿自动重试。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['agent'], properties: {
      agent: { type: 'string', enum: ['codex', 'claude', 'dsh', 'antigravity', 'minimax', ...ACP_IDS] },
      mode: { type: 'string', enum: ['dispatch'], description: '仅限已配置的非指挥 Antigravity 或 Gemini CLI 验证发往本机 codex。指挥省略此项。' },
    } },
  },
  {
    name: 'pigeon_agents',
    description: '列本机接入。传 agent 查本机入口和限制。传 loft 检查已配置的 SSH 设备并列出它能接活的 agent。',
    inputSchema: { type: 'object', properties: {
      agent: { type: 'string', description: '本机 id，dsh 也可写 deepseek' },
      loft: { type: 'string', description: 'SSH 设备编号 pc-…，用 pigeon_lofts 查' },
      deliverable: { type: 'string', enum: DELIVERABLES },
    } },
  },
  {
    name: 'pigeon_rules',
    description: '派活前传 prompt 在本机匹配用户规则，按顺序看 hits。没有匹配时 smart 给首选、备选和理由，仅供建议。不传或 full=true 查完整规则。',
    inputSchema: { type: 'object', properties: {
      prompt: { type: 'string', description: '本次任务原话，不含聊天历史' },
      full: { type: 'boolean' },
    } },
  },
  {
    name: 'pigeon_lofts',
    description: '列设备、项目和近期对话，供续聊、读对话和跨设备派活定位。',
    inputSchema: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: '经中继站重读别的电脑（要花 token，默认不读，用缓存）' },
        limit: { type: 'integer', description: '每台设备最多列多少个对话（默认 15）' },
      },
    },
  },
  {
    name: 'pigeon_new',
    description: '新任务返回 band。SSH 查 pigeon_agents(loft)，Claude 只收文字。本机 Claude 可带 cwd，改文件须确认。Codex 中继需 project。断线按编号查。',
    inputSchema: {
      type: 'object',
      required: ['title', 'message'],
      properties: {
        agent: { type: 'string', enum: ['codex', 'claude', 'dsh', 'antigravity', 'minimax', ...ACP_IDS], description: '交给谁（默认 codex）' },
        loft: { type: 'string', description: '哪台设备：id 或名字（默认 local，这台电脑）' },
        title: { type: 'string', description: '新对话的标题，十几个字' },
        message: { type: 'string', description: '写全任务、交付语言和结果要求' },
        cwd: { type: 'string', description: '本机新开对话的工作目录（通常是当前项目目录）。claude 不给就只收文字' },
        project: { type: 'string', description: '别的电脑上新开对话的项目：id、名字或路径' },
        model: { type: 'string', description: '模型，Claude Code 和 ACP 不支持' },
        effort: { type: 'string', description: '思考强度，仅 Codex、DSH、Antigravity' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write'], description: '本机 codex、dsh、claude：read-only 只读（复审用，claude 默认）。claude 改文件用 workspace-write，用户每次确认' },
        reason: { type: 'string', description: '给用户看的一句理由' },
        wait: { type: 'boolean', description: '等到回信再返回（默认 false，之后用 pigeon_wait）' },
        timeout_min: { type: 'number', description: 'wait=true 时最多等几分钟' },
        parent_id: { type: 'string', description: '子任务填本会话收到的上游 b-… 或 pg-…，需要会话匹配或工作进程上下文，与 reply_to 互斥' },
        reply_to: { type: 'string', description: '回信链上一张 b-…' },
      },
    },
  },
  {
    name: 'pigeon_send',
    description: '续聊支持本机 Codex、DSH、Antigravity、已开启续聊的 OpenCode、带过目录的 Claude Code（用原任务编号），以及远程 Codex。忙时排队，返回 band。',
    inputSchema: {
      type: 'object',
      required: ['to', 'message'],
      properties: {
        to: { type: 'string', description: '对话 id、标题或任务编号，远程用 <对话>@<设备>' },
        message: { type: 'string', description: '完整的消息正文，自成一体' },
        reason: { type: 'string', description: '一句话：为什么交给它' },
        wait: { type: 'boolean', description: '等到回信再返回（默认 false）' },
        timeout_min: { type: 'number', description: 'wait=true 时最多等几分钟' },
        parent_id: { type: 'string', description: '子任务填本会话收到的上游 b-… 或 pg-…，需要会话匹配或工作进程上下文，与 reply_to 互斥' },
        reply_to: { type: 'string', description: '回信链上一张 b-…' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write'], description: '只对 claude 续聊，默认只读，改文件用户每次确认' },
        cwd: { type: 'string', description: '可选：你现在的工作目录（Pigeon 按它把消息归到项目频道）' },
      },
    },
  },
  {
    name: 'pigeon_wait',
    description: '等 b-…，支持进度通知。仅 outcome=answered 有回信 answer。超时或失败查原编号，勿重发。',
    inputSchema: {
      type: 'object',
      required: ['band'],
      properties: {
        band: { type: 'string', description: '纸条编号，形如 b-3f9a02c1d7' },
        timeout_min: { type: 'number', description: '最多等几分钟（默认 10）' },
      },
    },
  },
  {
    name: 'pigeon_read',
    description: '按 b-… 或 pg-… 查结果。readOk 只表示读到记录，仅 outcome=answered 有回信。勿重发。',
    inputSchema: {
      type: 'object',
      required: ['band'],
      properties: {
        band: { type: 'string', description: '任务编号，形如 b-3f9a02c1d7 或 pg-…' },
        full: { type: 'boolean', description: '手动查看原文、过程等 details，不能当作回信' },
      },
    },
  },
  {
    name: 'pigeon_check',
    description: '指挥核对自己派出任务的回信后记一次结论。ok=false 时附一句退回原因。首单验证除外。',
    inputSchema: {
      type: 'object', required: ['band', 'ok'],
      properties: { band: { type: 'string' }, ok: { type: 'boolean' }, reason: { type: 'string' } },
    },
  },
  {
    name: 'pigeon_stop',
    description: '按编号停止自己派出的 SSH 任务。只有用户要求停止时使用；结果不确定时查原编号。',
    inputSchema: { type: 'object', required: ['band'], properties: { band: { type: 'string' } } },
  },
  {
    name: 'pigeon_conversation',
    description: '需授权，读取会留记录。仅本机 Codex、Claude Code、DSH 的近期问答，疑似密钥打码，不含工具输出。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '对话 id 或标题（pigeon_lofts 里找）' },
        agent: { type: 'string', enum: ['codex', 'claude', 'dsh'], description: '可选：是哪家的对话（不写就按 id 找）' },
        limit: { type: 'integer', description: '最多几条（默认 20，最多 50）' },
      },
    },
  },
  {
    name: 'pigeon_log',
    description: '查近期派活记录、双方和状态。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '返回几条（默认 20）' },
      },
    },
  },
  {
    name: 'pigeon_models',
    description: '本机 Codex 和 Antigravity 的模型与思考强度。',
    inputSchema: { type: 'object', properties: {} },
  },
];

export const PROMPTS = [
  {
    name: 'delegate',
    title: '把这件事交给别的 agent',
    description: '按分派规则选一个 agent，用 Pigeon 把活派出去、等回信、把结果告诉你',
    arguments: [
      { name: 'task', description: '要交出去的活', required: true },
      { name: 'agent', description: `交给谁（可选，不写就按规则选）：codex、dsh、antigravity、minimax（仅文本）或本机 ACP（${ACP_IDS.join('、')}）`, required: false },
    ],
  },
  {
    name: 'status',
    title: '看看别的 agent 在干什么',
    description: '看最近派出去的活和各台设备上的对话，简要说说谁在做什么、哪些在等你',
    arguments: [],
  },
  {
    name: 'rules',
    title: '这件事该交给谁',
    description: '拿一句话去对分派规则，看该自己做还是交给谁',
    arguments: [{ name: 'text', description: '要判断的那句话', required: true }],
  },
];
export function promptMessages(name: string, a: Arguments = {}) {
  const t: (s: string) => { role: 'user'; content: { type: 'text'; text: string } }[] = s => [{ role: 'user', content: { type: 'text', text: s } }];
  if (name === 'delegate') {
    const who = a.agent ? `交给 ${a.agent}` : '交给合适的 agent（先用 pigeon_rules 匹配任务，按需用 pigeon_agents 查接收方）';
    return t(`用 Pigeon 把下面这件事${who}：\n\n${a.task || ''}\n\n用 pigeon_new 新开对话派出去，只写必要背景、范围、交付语言和验收方式，原文转达时照录。reason 写一句理由。用 pigeon_wait 等回信，核实后告诉我。要是 Pigeon 说要等我放行，就告诉我去 Pigeon 里放行。`);
  }
  if (name === 'status') return t('用 pigeon_log 看最近派出去的活，用 pigeon_lofts 看各台设备上的对话。简要告诉我：谁在做什么、做到哪了、哪些已经回信、哪些没回音或在等我放行。');
  if (name === 'rules') return t(`用 pigeon_rules 拿这句话对一下分派规则：\n\n${a.text || ''}\n\n告诉我该自己做还是交给谁，为什么。`);
  return null;
}

export function toolText(obj: unknown, isError = false): ToolResult {
  return {
    content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function receiptText(receipt: DispatchReceipt | ReadReceipt) {
  return toolText(JSON.stringify(receipt), !receipt.ok && receipt.outcome !== 'waiting');
}

export type HandlerOptions = {
  client?: string; place?: string; probe?: boolean; startedAt?: number; watchIntervalMs?: number;
  cliRunner?: (args: string[], options: CliOptions) => Promise<CliResult>; notify?: (event: McpNotification) => void;
};
