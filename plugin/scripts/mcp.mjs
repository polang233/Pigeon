#!/usr/bin/env node
// 由 core/src/mcp.mts 生成，请勿直接修改。
// Pigeon 统一 MCP 服务（零外部依赖，stdio JSON-RPC 2.0）。
// 让 Codex、Antigravity、Cursor、Gemini CLI、Claude 桌面应用……任何支持 MCP 的 agent 都能：看有哪些 agent 和对话、
// 读分派规则、知道现在谁是指挥和自己是谁、派活（新开对话或给已有对话发消息）、等回信读回信、读别家的对话（要用户允许）。
// 约定：stdout 只能写单行 JSON-RPC 响应和通知，任何日志都写到 stderr，子命令一律捕获 stdout。
//
// 认身份：接入时写进对方配置的 --client <哪一家> --place <哪个位置>，加上握手时的 clientInfo（没写 --client 时按名字认，
// 见 lib/catalog.mjs）。认不出的不当成“你”：它派的活一律先等你放行。每次握手记到数据目录的 mcp-seen.json，接入页的“试一下”看它。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isRunId } from './lib/proc.mjs';
import { readRun } from './lib/run-read.mjs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pigeonDir, codexHome, isBand, parseArgs, loadSettings, readJson, normalizeAgentName, leadsFromSettings, isLeadAgent, dispatchPermission, disabledAgent, ensureDataDir, readMovingMarker, recoverInterruptedMoveSync, isEntryScript, pigeonPathOverrides, isPeer, replaceTextFile, withLockSync, } from './lib/common.mjs';
import { dispatchReceipt, readReceipt } from './lib/receipt.mjs';
import { getNote, recent, STATE_ZH, stateLabel } from './lib/journal.mjs';
import { relayIds } from './lib/relays.mjs';
import { buildLofts } from './lib/lofts.mjs';
import { agyModelsCached } from './lib/agents.mjs';
import { mcpRoster } from './lib/mcp-roster.mjs';
import { ACP_IDS } from './lib/acp-agents.mjs';
import { matchingRules, hitLine } from './lib/hint.mjs';
import { DELIVERABLES } from './lib/handoff.mjs';
import { familyOf, familyFromClientName } from './lib/catalog.mjs';
import { readConversation, logRead } from './lib/convo.mjs';
import { autoMigrateDefaultDir } from './lib/storage.mjs';
import { callerOf, NO_SESSION } from './lib/origin.mjs';
import { smartDispatch } from './lib/smart-dispatch.mjs';
import { CHECK_RECONNECT, dispatchCheckPermission, mcpCheckNeedsReconnect } from './lib/verification.mjs';
import { peerDevices } from './lib/remote.mjs';
import { reviewReason } from './lib/task-review.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PIGEON_SCRIPT = path.join(HERE, 'pigeon.mjs');
const PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const VERSION = (() => { try {
    return JSON.parse(fs.readFileSync(path.join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || '0';
}
catch {
    return '0';
} })();
// 握手的客户端名 → 哪一家（配置里没写 --client 时才用）
export function inferClientFromName(name) {
    return familyFromClientName(name) || '';
}
// 名字：catalog 里的、自己接的（设置里记的名字）
export function agentLabel(id, raw = {}) {
    if (!id)
        return '认不出的客户端';
    if (id === 'you')
        return 'Pigeon';
    return familyOf(id)?.name || raw?.agents?.[id]?.name || id;
}
// 记一笔握手：接入页“试一下”看最近一次是什么时候、哪个客户端
// 搬家或恢复期间不阻塞 MCP 握手，记不上就直接跳过，避免客户端握手超时
export function recordSeen(key, info) {
    try {
        const mv = readMovingMarker();
        if (mv) {
            if (mv.alive)
                return;
            const rec = recoverInterruptedMoveSync({ quiet: true, waitForLock: false });
            if (!rec.recovered)
                return;
        }
        const dir = ensureDataDir(pigeonDir());
        const f = path.join(dir, 'mcp-seen.json');
        // 几家客户端常常同时连上，锁里重读再写，免得互相盖掉。最多等约半秒，不耽误握手
        withLockSync(f, () => {
            const cur = readJson(f, {}) || {};
            cur[key] = { ...(cur[key] || {}), ...info };
            const tmp = `${f}.${process.pid}.tmp`;
            replaceTextFile(f, tmp, JSON.stringify(cur, null, 2));
        }, { tries: 20 });
    }
    catch (e) {
        process.stderr.write(`Pigeon 记录 MCP 握手失败（${key}）：${e?.message || e}\n`);
    }
}
// 这一家能不能派活、能不能读别家的对话（接入页里设的；没设时：派活先问你，读对话不行）
export function prefsOf(raw, id) {
    const m = (id && raw?.agents?.[id]?.mcp) || {};
    return { send: ['ask', 'yes', 'no'].includes(m.send) ? m.send : 'ask', read: m.read === 'masked' ? 'masked' : 'off' };
}
// dispatch.json 是分派提示的缓存。指挥和免确认权限只认当前设置，与执行命令时一致。
const mcpSource = who => ({ viaMcp: true, place: who.place, source: who.from || 'unknown' });
const isLeadOf = (raw, who) => isLeadAgent(raw, who.agent, 'local', mcpSource(who));
const permission = (raw, who) => dispatchPermission(who, raw, mcpSource(who));
const promptTextFor = (dfile, id) => {
    if (id && dfile?.texts && typeof dfile.texts[`${id}@local`] === 'string')
        return dfile.texts[`${id}@local`];
    return typeof dfile?.text === 'string' ? dfile.text : '';
};
function readDispatchFile() {
    const d = readJson(path.join(pigeonDir(), 'dispatch.json'), {});
    return d && typeof d === 'object' ? d : {};
}
function codexModelsCached() {
    const raw = readJson(path.join(codexHome(), 'models_cache.json'), null);
    const list = Array.isArray(raw?.models) ? raw.models : [];
    return list
        .filter(m => m && m.slug)
        .map(m => ({
        slug: String(m.slug),
        name: String(m.display_name || m.slug),
        efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
            .map(x => (typeof x === 'string' ? x : x?.effort))
            .filter(Boolean),
    }));
}
function lastJsonLine(text) {
    const lines = String(text || '').trim().split('\n').map(s => s.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        try {
            return JSON.parse(lines[i]);
        }
        catch { }
    }
    return null;
}
// 命令行的 --json 输出：有的是一行，有的（lofts）是排好版的多行，先整段读，读不了再找最后一行
export function cliJson(text) {
    const t = String(text || '').trim();
    if (t) {
        try {
            const v = JSON.parse(t);
            if (v && typeof v === 'object')
                return v;
        }
        catch { }
    }
    return lastJsonLine(t);
}
function runPigeonCli(args, { stdinText = null, client = '', place = '', source = '', checkClient = '', startedAt, caller = null, cwd = '', timeoutMs = 60000, signal } = {}) {
    return new Promise(resolve => {
        // 经 MCP 来的都标上 PIGEON_VIA_MCP、PIGEON_FROM_SOURCE、PIGEON_FROM_PLACE：
        // 认不出或仅凭握手自报客户端名的不能免确认（见 common.mjs 的 isRelayFrom）
        const env = { ...process.env, ...pigeonPathOverrides(), PIGEON_VIA_MCP: '1', PIGEON_FROM_SOURCE: source || 'unknown' };
        const configured = source === 'config' && !!client;
        const outerAgent = normalizeAgentName(env.PIGEON_FROM_AGENT);
        const worker = normalizeAgentName(env.PIGEON_WORKER_AGENT);
        const sameWorker = configured && worker === client;
        if (checkClient)
            env.PIGEON_CHECK_CLIENT = checkClient;
        else
            delete env.PIGEON_CHECK_CLIENT;
        if (startedAt !== undefined)
            env.PIGEON_FROM_MCP_STARTED_AT = String(startedAt);
        else
            delete env.PIGEON_FROM_MCP_STARTED_AT;
        if (client)
            env.PIGEON_FROM_AGENT = client;
        else
            delete env.PIGEON_FROM_AGENT;
        if (place)
            env.PIGEON_FROM_PLACE = place;
        else
            delete env.PIGEON_FROM_PLACE;
        // 不把启动服务的外层对话误当成本次工具调用的发件会话。
        if (!configured || outerAgent !== client) {
            delete env.PIGEON_FROM_SESSION;
            delete env.PIGEON_FROM_TITLE;
            delete env.PIGEON_FROM_CWD;
        }
        if (!sameWorker) {
            delete env.PIGEON_WORKER_AGENT;
            delete env.PIGEON_BAND;
            delete env.PIGEON_TASK_ID;
        }
        if (!configured || client !== 'codex' || (outerAgent && outerAgent !== client) || (worker && !sameWorker)) {
            delete env.CODEX_THREAD_ID;
            delete env.CODEX_SESSION_ID;
        }
        if (client !== 'claude')
            delete env.CLAUDE_CODE_SESSION_ID;
        // 只供频道归类，不进 PIGEON_FROM_SESSION，见 lib/origin.mjs
        delete env.PIGEON_FROM_ORIGIN_SESSION;
        delete env.PIGEON_FROM_ORIGIN_ROOT;
        if (configured && caller)
            Object.assign(env, { PIGEON_FROM_ORIGIN_SESSION: caller.session, PIGEON_FROM_ORIGIN_ROOT: caller.root });
        if (cwd)
            env.PIGEON_FROM_CWD = cwd;
        const child = execFile(process.execPath, [PIGEON_SCRIPT, ...args], {
            env,
            cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
            timeout: timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
            encoding: 'utf8',
            ...(signal ? { signal } : {}),
        }, (err, stdout, stderr) => {
            resolve({
                code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
                stdout: stdout || '',
                stderr: stderr || '',
                timedOut: !!(err && err.killed && !(signal && signal.aborted)),
                cancelled: !!(signal && signal.aborted),
            });
        });
        if (stdinText != null)
            child.stdin.end(String(stdinText));
        else
            child.stdin.end();
    });
}
export function buildInstructions(who, raw = {}) {
    const leads = leadsFromSettings(raw);
    const names = leads.map(l => agentLabel(l.agent, raw) + (l.loft !== 'local' ? '@' + l.loft : '')).join('、');
    const me = who.agent ? `你是：${agentLabel(who.agent, raw)}${who.place ? `（${who.place}）` : ''}${who.from === 'handshake' ? '（仅握手自报）' : ''}` : '认不出你是哪个 agent';
    const role = isLeadOf(raw, who) ? (leads.length > 1 ? '你是其中一位指挥' : '你就是指挥') : '你不是指挥';
    const send = permission(raw, who);
    const read = who.agent && who.from === 'config' && !disabledAgent(raw, who.agent) && prefsOf(raw, who.agent).read === 'masked';
    return [
        `Pigeon 协作。指挥：${names || '用户'}。${me}，${role}。`,
        (send === 'no' ? '禁止外派。' : send === 'ask' ? '派活须等用户放行。' : '可直接派活，跨设备和规则确认按设置执行。')
            + (read ? '可读脱敏对话。' : '无权读别家对话。'),
        send !== 'no' && '用户指示优先。考虑分工时先用 pigeon_rules(prompt) 查当前任务，按需用 pigeon_agents 查接收方。新开用 pigeon_new，续聊用 pigeon_send。写清目标、范围、验收，理由放 reason。转达原话照录，勿附聊天记录。',
        send !== 'no' && '仅分派子任务时把收到的任务编号（b-… 或 pg-…）填入 parent_id，与 reply_to 互斥。用 pigeon_wait 等 b-…，只采信 outcome=answered 的 answer，勿自行重发。',
        isLeadOf(raw, who) && !NO_SESSION.includes(who.agent) && '自己的任务回信核对完，用 pigeon_check 记一次结论（首单验证除外）。',
        '接活后在原任务本轮最终回复中交回结果，不另发消息。',
    ].filter(Boolean).join('\n');
}
export const TOOLS = [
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
function promptMessages(name, a = {}) {
    const t = s => [{ role: 'user', content: { type: 'text', text: s } }];
    if (name === 'delegate') {
        const who = a.agent ? `交给 ${a.agent}` : '交给合适的 agent（先用 pigeon_rules 匹配任务，按需用 pigeon_agents 查接收方）';
        return t(`用 Pigeon 把下面这件事${who}：\n\n${a.task || ''}\n\n用 pigeon_new 新开对话派出去，只写必要背景、范围、交付语言和验收方式，原文转达时照录。reason 写一句理由。用 pigeon_wait 等回信，核实后告诉我。要是 Pigeon 说要等我放行，就告诉我去 Pigeon 里放行。`);
    }
    if (name === 'status')
        return t('用 pigeon_log 看最近派出去的活，用 pigeon_lofts 看各台设备上的对话。简要告诉我：谁在做什么、做到哪了、哪些已经回信、哪些没回音或在等我放行。');
    if (name === 'rules')
        return t(`用 pigeon_rules 拿这句话对一下分派规则：\n\n${a.text || ''}\n\n告诉我该自己做还是交给谁，为什么。`);
    return null;
}
function toolText(obj, isError = false) {
    return {
        content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }],
        ...(isError ? { isError: true } : {}),
    };
}
function receiptText(receipt) {
    return toolText(JSON.stringify(receipt), !receipt.ok && receipt.outcome !== 'waiting');
}
// client、place：配置里写的 --client、--place；probe：Pigeon 自己“试一下”时，不记握手；notify：往客户端发通知（进度、资源变了）
export function createMcpHandler({ client: configuredClient = '', place = '', probe = false, startedAt = Date.now(), cliRunner = runPigeonCli, notify = () => { }, watchIntervalMs = 2000 } = {}) {
    let connection = '', identified = '';
    let activeClient = normalizeAgentName(configuredClient) || normalizeAgentName(process.env.PIGEON_FROM_AGENT) || '';
    const who = { agent: activeClient, place: String(place || ''), from: activeClient ? 'config' : '', clientName: '', clientVersion: '' };
    const subs = new Set();
    let watchTimer = null;
    let lastDispatchSig = '';
    const dispatchSig = () => {
        const f = path.join(pigeonDir(), 'dispatch.json');
        try {
            const st = fs.statSync(f);
            return `${f}:${st.mtimeMs}:${st.size}`;
        }
        catch {
            return `${f}:missing`;
        }
    };
    const startDispatchWatch = () => {
        if (watchTimer)
            return;
        lastDispatchSig = dispatchSig();
        watchTimer = setInterval(() => {
            if (!subs.has('pigeon://rules'))
                return;
            const sig = dispatchSig();
            if (sig !== lastDispatchSig) {
                lastDispatchSig = sig;
                notify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'pigeon://rules' } });
            }
        }, Math.max(50, Number(watchIntervalMs) || 2000));
        if (typeof watchTimer.unref === 'function')
            watchTimer.unref();
    };
    const stopDispatchWatch = () => {
        if (watchTimer) {
            clearInterval(watchTimer);
            watchTimer = null;
        }
    };
    const settingsRaw = async () => (await loadSettings()).raw || {};
    async function rulesData(prompt = '', full = false) {
        const raw = await settingsRaw();
        const dfile = readDispatchFile();
        const self = isLeadOf(raw, who) ? `${who.agent}@local` : '';
        const blocked = permission(raw, who) === 'no';
        const hits = prompt ? matchingRules(raw, dfile, prompt, self).map(h => ({
            id: h.r.id, when: h.r.when, to: h.none ? '' : h.r.to, ...(h.rest && { snoozed: h.rest.key }), mode: h.r.mode || 'suggest',
            hint: blocked ? '当前接入禁止外派。' : hitLine(h, { raw, text: prompt, mcp: true }),
        })) : [];
        const found = prompt && !blocked && !hits.length ? smartDispatch(raw, dfile, prompt, who.agent ? who.agent + '@local' : '') : null;
        const smart = found && { choices: found.choices.map(({ agent, limited, reason }) => ({ agent, limited, reason })) };
        if (prompt && !full)
            return { hits, ...(smart && { smart }) };
        const leads = leadsFromSettings(raw);
        return {
            leads,
            lead: leads.length ? { kind: 'agent', agent: leads[0].agent, loft: leads[0].loft } : { kind: 'you' },
            alive: Array.isArray(dfile.alive) ? dfile.alive : [],
            promptText: promptTextFor(dfile, who.agent),
            rules: Array.isArray(raw.dispatch?.rules) ? raw.dispatch.rules : [],
            hits,
            ...(smart && { smart }),
        };
    }
    async function loftsData({ refresh = false, limit = 15, signal } = {}) {
        const cap = Math.max(1, Math.min(100, Number(limit) || 15));
        let data = null;
        let error = '';
        if (refresh) {
            const r = await cliRunner(['lofts', '--refresh', '--json', `--n=${cap}`], { client: activeClient, place: who.place, source: who.from || 'unknown', timeoutMs: 320000, signal });
            const parsed = cliJson(r.stdout);
            if (r.code !== 0 || !parsed || !Array.isArray(parsed.lofts)) {
                return { ok: false, error: parsed?.error || r.stdout.trim() || r.stderr.trim() || '刷新远程设备失败' };
            }
            data = parsed;
        }
        else {
            const { post } = await loadSettings();
            const saved = buildLofts({ relays: relayIds(post) });
            data = saved.lofts;
            error = saved.error || '';
        }
        const { raw } = await loadSettings(), peers = peerDevices(raw);
        const cached = new Map((data.lofts || []).filter(l => isPeer(l.id)).map(l => [l.id, l]));
        const lofts = [...(data.lofts || []).filter(l => !isPeer(l.id)), ...peers.map(d => ({
                ...cached.get(d.id), id: d.id, name: d.name, via: 'ssh', online: cached.get(d.id)?.online === true,
            }))];
        return {
            ok: true,
            updated: data.updated || 0,
            remoteUpdated: data.remoteUpdated || 0,
            ...(error ? { error } : {}),
            lofts: lofts.map(l => ({
                id: l.id,
                name: l.name,
                online: l.online !== false,
                ...(l.via === 'ssh' ? { via: l.via, agents: l.agents || [], checked: l.checked || 0 } : {}),
                projects: l.projects || [],
                totalSessions: (l.sessions || []).length,
                sessions: (l.sessions || []).slice(0, cap),
            })),
        };
    }
    async function sendRefused() {
        const raw = await settingsRaw();
        if (permission(raw, who) !== 'no')
            return null;
        return receiptText(dispatchReceipt({ ok: false, reason: 'blocked', error: `用户设置了 ${agentLabel(who.agent, raw)} 不能往外派活。` }));
    }
    // 等回信时报进度：每 10 秒读一次任务记录，告诉客户端现在是排队、在做还是已送达
    function progressWhile(band, token, promise) {
        if (token === undefined || token === null || !band)
            return promise;
        const t0 = Date.now();
        const tick = () => {
            const n = recent(80).find(x => x.band === band);
            const sec = Math.round((Date.now() - t0) / 1000);
            notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: sec, message: `${n ? STATE_ZH[n.state] || n.state : '在等'} · 已等 ${sec < 60 ? sec + ' 秒' : Math.round(sec / 60) + ' 分钟'}` } });
        };
        tick();
        const timer = setInterval(tick, 10000);
        return promise.finally(() => clearInterval(timer));
    }
    // 每次调用自己的 signal：客户端发 notifications/cancelled 时停掉正在跑的子进程，后面的等回信、读回信也不再做
    async function callTool(name, args = {}, signal, meta) {
        const progressToken = meta?.progressToken, caller = who.from === 'config' ? callerOf(who.agent, meta) : null;
        const current = connection, checkedAs = identified;
        const run = async (a, o = {}) => {
            if (signal && signal.aborted)
                throw new Error('已取消');
            // 普通验证只在发起和原连接主动等待时传入连接标记。单独查看、等待后的补读都不补记验证。
            const dispatchCheck = checkedAs === 'dispatch' && (name === 'pigeon_verify' || (name === 'pigeon_wait' && a[0] === 'wait'));
            const checkClient = current === connection && (checkedAs === 'lead' || dispatchCheck) ? current : '';
            return cliRunner(a, { place: who.place, source: who.from || 'unknown', checkClient,
                ...(dispatchCheck && { startedAt }), ...o, signal });
        };
        const minutes = Number(args.timeout_min);
        const timeoutMin = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
        // execFile 的 timeout 必须是整数毫秒，小数分钟相加会产生浮点误差。
        const waitMs = Math.min(2147483647, Math.ceil((timeoutMin || 10) * 60000) + 240000);
        const readResult = async (band, wait = false) => {
            let waited;
            if (wait) {
                const cmd = ['wait', band];
                if (timeoutMin > 0)
                    cmd.push(`--timeout=${timeoutMin}`);
                waited = await progressWhile(band, progressToken, run(cmd, { client: activeClient, timeoutMs: waitMs }));
            }
            // wait 的文本可能包含任意回信，不作 JSON 解析。超时后也查一次，处理刚到的回信。
            const read = await run(['read', band, '--json'], { client: activeClient, timeoutMs: 30000 });
            const data = cliJson(read.stdout);
            // read --json 未包含暂停标记和拒绝原因，只从同一状态的记录补这两项。
            if (data?.band === band && ['queued', 'refused'].includes(data.state)) {
                const note = getNote(band);
                if (note?.state === data.state) {
                    data.paused ??= note.paused;
                    data.reason ??= note.reason;
                }
            }
            const receipt = readReceipt(band, data, { read, waited, full: !wait && args.full === true });
            if (receipt.verification?.purpose === 'dispatch' && receipt.outcome === 'unconfirmed')
                receipt.next = '请在原发件连接用 pigeon_wait 核对，勿重发。';
            return receiptText(receipt);
        };
        const dispatch = async (cliArgs, message) => {
            const wait = args.wait === true;
            const r = await run(cliArgs, { stdinText: message, client: activeClient, caller,
                cwd: typeof args.cwd === 'string' && args.cwd.trim() ? path.resolve(args.cwd.trim()) : '', timeoutMs: wait ? waitMs : 180000 });
            const data = cliJson(r.stdout);
            const receipt = dispatchReceipt(data, { wait, code: r.code, timedOut: r.timedOut });
            if (receipt.outcome === 'waiting' && !receipt.paused)
                return readResult(receipt.band, true);
            return receiptText(receipt);
        };
        switch (name) {
            case 'pigeon_whoami': {
                const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
                const leads = leadsFromSettings(raw);
                const isLead = isLeadOf(raw, who);
                const trusted = who.from === 'config' && !!who.agent;
                if (current === connection) {
                    identified = '';
                    if (connection && trusted && !probe) {
                        if (isLead)
                            identified = 'lead';
                        else if (configuredClient === who.agent && dispatchCheckPermission(raw, who.agent, who.place, startedAt) !== 'no')
                            identified = 'dispatch';
                    }
                }
                const client = who.clientName ? `${who.clientName} ${who.clientVersion}`.trim() : '';
                return toolText({
                    you: who.agent
                        ? { agent: who.agent, name: agentLabel(who.agent, raw), place: who.place, recognizedBy: who.from === 'handshake' ? '握手时报的客户端名' : '接入时写进配置的身份', client }
                        : { agent: '', name: '认不出的客户端', client, note: '用户还没在 Pigeon 里添加你，或者配置里没写 --client' },
                    leads: leads.map(l => ({ agent: l.agent, name: agentLabel(l.agent, raw), loft: l.loft || 'local', ...(l.place ? { place: l.place } : {}) })),
                    lead: leads.length ? { kind: 'agent', agent: leads[0].agent, name: agentLabel(leads[0].agent, raw), loft: leads[0].loft || 'local' } : { kind: 'you', name: 'Pigeon' },
                    youAreLead: isLead,
                    dispatch: permission(raw, who),
                    dispatchMeans: { direct: '可直接派活，跨设备和规则确认按设置执行', ask: '先排在 Pigeon 里，等用户放行', no: '用户不让你往外派活' },
                    readConversations: trusted && !disabledAgent(raw, who.agent) && p.read === 'masked',
                });
            }
            case 'pigeon_verify': {
                const ordinary = args.mode === 'dispatch';
                if (args.mode !== undefined && !ordinary)
                    return toolText({ ok: false, error: '普通发件验证用 mode=dispatch，指挥请省略 mode。' }, true);
                const identify = { ok: false, error: ordinary
                        ? '请从已配置并启用的非指挥 Antigravity 或 Gemini CLI 连接调用 pigeon_whoami 核对身份，再验证发往本机 codex。'
                        : '请从已配置的本机指挥调用 pigeon_whoami 核对身份。入口自测不能派验证任务。' };
                if (!connection || probe || who.from !== 'config')
                    return toolText(identify, true);
                const raw = await settingsRaw();
                if (current !== connection)
                    return toolText(identify, true);
                if (mcpCheckNeedsReconnect(raw, who.agent, who.place, startedAt))
                    return toolText({ ok: false, error: CHECK_RECONNECT }, true);
                if (ordinary) {
                    if (permission(raw, who) === 'no')
                        return receiptText(dispatchReceipt({ reason: 'blocked', error: '接入设置禁止这个发件人派活。' }));
                    if (checkedAs !== 'dispatch' || args.agent !== 'codex' || dispatchCheckPermission(raw, who.agent, who.place, startedAt) === 'no')
                        return toolText(identify, true);
                    if (!raw.agents?.codex?.added || disabledAgent(raw, 'codex'))
                        return receiptText(dispatchReceipt({ reason: 'blocked', error: '请在本机添加并启用 Codex。' }));
                }
                else if (checkedAs !== 'lead' || !isLeadOf(raw, who))
                    return toolText(identify, true);
                if (typeof args.agent !== 'string' || !args.agent)
                    return toolText({ ok: false, error: '请选择接收方。' }, true);
                const cmd = ['verify', '--agent=' + args.agent, '--json'];
                if (ordinary)
                    cmd.push('--mode=dispatch');
                const r = await run(cmd, { client: activeClient, startedAt, timeoutMs: 180000 });
                const result = dispatchReceipt(cliJson(r.stdout), r);
                if (result.ok)
                    result.next = '在此连接用 pigeon_wait 取回回信，确认 verification.matched 为 true。勿重发。';
                return receiptText(result);
            }
            case 'pigeon_agents': {
                if (typeof args.loft === 'string' && args.loft !== 'local') {
                    if (!isPeer(args.loft))
                        return toolText({ ok: false, error: '请选择 pigeon_lofts 中的 SSH 设备编号。' }, true);
                    const r = await run(['device', 'check', args.loft, '--json'], { client: activeClient, timeoutMs: 45000 });
                    const reply = cliJson(r.stdout);
                    const result = reply ? { ok: reply.ok, ...(reply.hello || {}), ...(reply.error ? { error: reply.error } : {}) }
                        : { ok: false, error: '没有取得对方的接活清单。' };
                    return toolText(result, !result.ok);
                }
                const raw = await settingsRaw();
                const roster = await mcpRoster(raw, who.agent, permission(raw, who), args);
                return toolText(JSON.stringify(roster), roster.ok === false);
            }
            case 'pigeon_conversation': {
                const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
                if (!who.agent || who.from !== 'config' || disabledAgent(raw, who.agent) || p.read !== 'masked') {
                    return toolText({ ok: false, error: `用户没允许${who.agent ? ' ' + agentLabel(who.agent, raw) + ' ' : '认不出的客户端'}读别家 agent 的对话。要读的话，请用户在 Pigeon 的“接入”页里打开它的“能读别家的对话”。` }, true);
                }
                let id = String(args.id || '').trim();
                if (!id)
                    return toolText({ ok: false, error: 'id 不能为空' }, true);
                let agent = normalizeAgentName(args.agent || '');
                let title = '';
                try {
                    const { post } = await loadSettings();
                    const local = (buildLofts({ relays: relayIds(post) }).lofts.lofts || []).find(l => l.id === 'local');
                    const ss = local?.sessions || [];
                    const hit = ss.find(x => x.id === id) || ss.find(x => x.title === id);
                    if (hit) {
                        id = hit.id;
                        title = hit.title || '';
                        if (!agent)
                            agent = normalizeAgentName(hit.agent);
                    }
                }
                catch { }
                const r = readConversation({ id, agent, limit: args.limit });
                if (r.ok)
                    logRead({ reader: who.agent, agent: r.agent, id: r.id, title, count: r.messages.length, masked: r.masked });
                return toolText(r, !r.ok);
            }
            case 'pigeon_rules':
                return toolText(JSON.stringify(await rulesData(typeof args.prompt === 'string' ? args.prompt : '', args.full === true)));
            case 'pigeon_lofts': {
                const res = await loftsData({ refresh: !!args.refresh, limit: args.limit, signal });
                return toolText(res, !res.ok);
            }
            case 'pigeon_send': {
                const refused = await sendRefused();
                if (refused)
                    return refused;
                const to = String(args.to || '').trim();
                const message = typeof args.message === 'string' ? args.message : '';
                if (!to || !message.trim())
                    return receiptText(dispatchReceipt({ ok: false, error: 'to 和 message 不能为空' }));
                const cliArgs = ['send', `--to=${to}`, '--stdin', '--json'];
                if (typeof args.sandbox === 'string' && args.sandbox.trim())
                    cliArgs.push(`--sandbox=${args.sandbox.trim()}`);
                if (typeof args.reason === 'string' && args.reason.trim())
                    cliArgs.push(`--reason=${args.reason.trim()}`);
                if (typeof args.reply_to === 'string' && args.reply_to.trim())
                    cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
                if (typeof args.parent_id === 'string' && args.parent_id.trim())
                    cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
                return dispatch(cliArgs, message);
            }
            case 'pigeon_new': {
                const refused = await sendRefused();
                if (refused)
                    return refused;
                const title = String(args.title || '').trim();
                const message = typeof args.message === 'string' ? args.message : '';
                if (!title || !message.trim())
                    return receiptText(dispatchReceipt({ ok: false, error: 'title 和 message 不能为空' }));
                const loft = typeof args.loft === 'string' ? args.loft.trim() : '';
                if (isPeer(loft)) {
                    return dispatch(['_remote-send', '--json'], JSON.stringify({
                        to: { loft, agent: typeof args.agent === 'string' ? args.agent.trim() : 'codex' },
                        text: message, title, project: args.project, model: args.model, effort: args.effort, sandbox: args.sandbox,
                        reason: args.reason, 'reply-to': args.reply_to, 'parent-id': args.parent_id,
                    }));
                }
                const cliArgs = ['new', `--title=${title}`, '--stdin', '--json'];
                if (typeof args.agent === 'string' && args.agent.trim())
                    cliArgs.push(`--agent=${args.agent.trim()}`);
                if (typeof args.loft === 'string' && args.loft.trim())
                    cliArgs.push(`--loft=${args.loft.trim()}`);
                if (typeof args.cwd === 'string' && args.cwd.trim())
                    cliArgs.push(`--cwd=${path.resolve(args.cwd.trim())}`);
                if (typeof args.project === 'string' && args.project.trim())
                    cliArgs.push(`--project=${args.project.trim()}`);
                if (typeof args.model === 'string' && args.model.trim())
                    cliArgs.push(`--model=${args.model.trim()}`);
                if (typeof args.effort === 'string' && args.effort.trim())
                    cliArgs.push(`--effort=${args.effort.trim()}`);
                if (typeof args.sandbox === 'string' && args.sandbox.trim())
                    cliArgs.push(`--sandbox=${args.sandbox.trim()}`);
                if (typeof args.reason === 'string' && args.reason.trim())
                    cliArgs.push(`--reason=${args.reason.trim()}`);
                if (typeof args.reply_to === 'string' && args.reply_to.trim())
                    cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
                if (typeof args.parent_id === 'string' && args.parent_id.trim())
                    cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
                return dispatch(cliArgs, message);
            }
            case 'pigeon_wait': {
                const band = String(args.band || '').trim();
                if (!isBand(band))
                    return toolText({ ok: false, error: 'band 格式不对（形如 b-3f9a02c1d7）' }, true);
                return readResult(band, true);
            }
            case 'pigeon_read': {
                const band = String(args.band || '').trim();
                if (isRunId(band)) {
                    const raw = await settingsRaw();
                    const run = who.from === 'config' && !disabledAgent(raw, who.agent) && !probe && readRun(band);
                    if (!run || !(isLeadOf(raw, who) || run.from?.agent === who.agent))
                        return receiptText(readReceipt(band, { error: '没有这件任务，或当前客户端无权读取。' }));
                    return receiptText(readReceipt(band, run, { full: args.full === true }));
                }
                if (!isBand(band))
                    return toolText({ ok: false, error: '请输入 b-… 或 pg-… 任务编号。' }, true);
                return readResult(band);
            }
            case 'pigeon_check': {
                const band = typeof args.band === 'string' ? args.band.trim() : '';
                const reason = reviewReason(args.reason);
                if ((!isBand(band) && !isRunId(band)) || typeof args.ok !== 'boolean' || (!args.ok && !reason))
                    return toolText({ ok: false, code: 'usage', error: '请填写任务编号和布尔值 ok，退回时附一句原因。' }, true);
                if (probe || who.from !== 'config' || !who.agent)
                    return toolText({ ok: false, code: 'identity', error: '无法确认指挥的发件身份。请用原发件会话和 Pigeon 已配置的接入，或请用户在任务详情验收。' }, true);
                const r = await run(['check', band, args.ok ? '--ok' : `--redo=${reason}`, '--json'], { client: activeClient, caller, timeoutMs: 15000 });
                const result = cliJson(r.stdout) || { ok: false, id: band, error: '未收到验收保存结果，请查看原任务。' };
                return toolText(result, !result.ok);
            }
            case 'pigeon_stop': {
                const band = typeof args.band === 'string' ? args.band.trim() : '';
                const raw = await settingsRaw(), note = (isBand(band) && getNote(band));
                if (probe || who.from !== 'config' || !who.agent || disabledAgent(raw, who.agent) || note?.via !== 'ssh' ||
                    !(isLeadOf(raw, who) || (note.from?.agent === who.agent && caller?.session && note.from?.session === caller.session))) {
                    return toolText({ ok: false, error: '没有这件 SSH 任务，或当前客户端无权停止。' }, true);
                }
                const r = await run(['stop', band, '--json'], { client: activeClient, timeoutMs: 45000 });
                const result = cliJson(r.stdout) || { ok: false, band, error: '没有收到停止结果，请查询原编号。' };
                return toolText(result, !result.ok);
            }
            case 'pigeon_log': {
                const n = Math.max(1, Math.min(100, Number(args.limit) || 20));
                const notes = recent(n).map(x => ({
                    band: x.band,
                    chain: x.chain, parent_id: x.parent_id, reply_to: x.reply_to, retry_of: x.retry_of,
                    state: x.state,
                    stateLabel: stateLabel(x),
                    kind: x.kind,
                    via: x.via,
                    from: { ...x.from, origin: undefined },
                    to: x.to,
                    created: x.created,
                    updated: x.updated,
                    ...(x.error ? { error: x.error } : {}),
                    ...(x.model ? { model: x.model, effort: x.effort || '' } : {}),
                }));
                return toolText({ notes });
            }
            case 'pigeon_models': {
                return toolText({
                    codex: codexModelsCached(),
                    antigravity: agyModelsCached({ refresh: false }),
                });
            }
            default:
                return toolText({ ok: false, error: `未知工具：${name}` }, true);
        }
    }
    const handle = async function handle(req, { signal } = {}) {
        if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
            if (req && req.id !== undefined) {
                return { jsonrpc: '2.0', id: req.id, error: { code: -32600, message: 'Invalid Request' } };
            }
            return null;
        }
        const id = req.id;
        const isNotification = id === undefined || id === null;
        const reply = result => (isNotification ? null : { jsonrpc: '2.0', id, result });
        const fail = (code, message) => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message } });
        switch (req.method) {
            case 'initialize': {
                const params = req.params && typeof req.params === 'object' ? req.params : {};
                connection = probe || isNotification ? '' : randomUUID();
                identified = '';
                who.clientName = String(params.clientInfo?.name || '').slice(0, 80);
                who.clientVersion = String(params.clientInfo?.version || '').slice(0, 40);
                if (!activeClient) {
                    activeClient = inferClientFromName(who.clientName);
                    if (activeClient)
                        Object.assign(who, { agent: activeClient, from: 'handshake' });
                }
                const requested = String(params.protocolVersion || '');
                const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : '2025-03-26';
                if (!probe)
                    recordSeen(who.agent || '_unknown', { at: Date.now(), clientName: who.clientName, clientVersion: who.clientVersion, place: who.place, from: who.from, protocol: protocolVersion });
                return reply({
                    protocolVersion,
                    capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} },
                    serverInfo: { name: 'pigeon', version: VERSION },
                    instructions: buildInstructions(who, await settingsRaw()),
                });
            }
            case 'notifications/initialized':
            case 'notifications/cancelled':
                return null;
            case 'prompts/list':
                return reply({ prompts: PROMPTS });
            case 'prompts/get': {
                const name = String(req.params?.name || '');
                const msgs = promptMessages(name, req.params?.arguments || {});
                if (!msgs)
                    return fail(-32602, `Unknown prompt: ${name}`);
                return reply({ description: PROMPTS.find(x => x.name === name)?.description || '', messages: msgs });
            }
            case 'resources/subscribe':
            case 'resources/unsubscribe': {
                const uri = String(req.params?.uri || '');
                if (req.method === 'resources/subscribe')
                    subs.add(uri);
                else
                    subs.delete(uri);
                // 分派规则变了（网页改规则、指挥换了，或者数据目录搬走了）就告诉客户端重读 pigeon://rules；
                // 每次轮询都重新解析 pigeonDir()（含 .pigeon-moved 跳转），搬完后自动改盯新目录的 dispatch.json
                if (subs.has('pigeon://rules'))
                    startDispatchWatch();
                else
                    stopDispatchWatch();
                return reply({});
            }
            case 'ping':
                return reply({});
            case 'tools/list':
                return reply({ tools: TOOLS });
            case 'tools/call': {
                const params = req.params && typeof req.params === 'object' ? req.params : {};
                if (isNotification && ['pigeon_whoami', 'pigeon_verify', 'pigeon_wait'].includes(params.name))
                    return null;
                if (!params.name)
                    return fail(-32602, 'Missing tool name');
                try {
                    return reply(await callTool(String(params.name), params.arguments || {}, signal, params._meta));
                }
                catch (e) {
                    return reply(toolText({ ok: false, error: e?.message || String(e) }, true));
                }
            }
            case 'resources/list':
                return reply({
                    resources: [
                        { uri: 'pigeon://rules', name: 'Pigeon 协作分派规则', mimeType: 'application/json' },
                        { uri: 'pigeon://lofts', name: 'Pigeon 设备与对话列表', mimeType: 'application/json' },
                    ],
                });
            case 'resources/read': {
                const uri = req.params?.uri;
                if (uri === 'pigeon://rules') {
                    return reply({
                        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await rulesData(''), null, 2) }],
                    });
                }
                if (uri === 'pigeon://lofts') {
                    return reply({
                        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await loftsData({ refresh: false, limit: 20 }), null, 2) }],
                    });
                }
                return fail(-32602, `Unknown resource: ${uri || ''}`);
            }
            default:
                return fail(-32601, `Method not found: ${req.method}`);
        }
    };
    handle.stop = () => { stopDispatchWatch(); };
    handle.who = who;
    return handle;
}
export async function startStdioServer(argv = []) {
    try {
        await autoMigrateDefaultDir();
    }
    catch { }
    const args = parseArgs(argv);
    const client = typeof args.client === 'string' ? args.client : '';
    const place = typeof args.place === 'string' ? args.place : '';
    // eslint-disable-next-line prefer-const
    let handle;
    let buf = '';
    // 请求各跑各的：等回信可能要十几分钟，这期间 ping、tools/list、取消都要能马上回。
    // inflight 记着还在跑的请求，客户端发 notifications/cancelled 就停掉那一个，按协议不再回它
    const inflight = new Map();
    const running = new Set();
    const writeLine = obj => {
        if (!obj)
            return;
        process.stdout.write(JSON.stringify(obj) + '\n');
    };
    handle = createMcpHandler({ client, place, probe: !!args.probe, startedAt: performance.timeOrigin, notify: obj => writeLine(obj) });
    const processLine = line => {
        const trimmed = line.trim();
        if (!trimmed)
            return;
        let req;
        try {
            req = JSON.parse(trimmed);
        }
        catch {
            writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }
        if (req && req.method === 'notifications/cancelled') {
            const ac = inflight.get(req.params?.requestId);
            if (ac)
                ac.abort();
            return;
        }
        const id = req && (typeof req.id === 'string' || typeof req.id === 'number') ? req.id : undefined;
        const ac = new AbortController();
        if (id !== undefined)
            inflight.set(id, ac);
        const job = Promise.resolve()
            .then(() => handle(req, { signal: ac.signal }))
            .then(res => { if (!ac.signal.aborted)
            writeLine(res); })
            .catch(e => { process.stderr.write(`pigeon mcp error: ${e?.stack || e}\n`); })
            .finally(() => { if (id !== undefined && inflight.get(id) === ac)
            inflight.delete(id); running.delete(job); });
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
    await new Promise(resolve => {
        process.stdin.on('end', async () => {
            if (buf.trim())
                processLine(buf);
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
    startStdioServer(process.argv.slice(2)).then(async (code) => { await new Promise(r => process.stdout.write('', r)); process.exit(code); });
}
