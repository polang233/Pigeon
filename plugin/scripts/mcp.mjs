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
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  pigeonDir, codexHome, loftsFile, isBand, parseArgs, loadSettings, readJson, normalizeAgentName,
  leadsFromSettings, isLeadAgent, dispatchPermission, disabledAgent, HOME, ensureDataDir, readMovingMarker, recoverInterruptedMoveSync,
} from './lib/common.mjs';
import { recent, STATE_ZH } from './lib/journal.mjs';
import { relayIds } from './lib/relays.mjs';
import { buildLofts, readLofts } from './lib/lofts.mjs';
import { agyModelsCached, agyCliBin } from './lib/agents.mjs';
import { mmxBin } from './lib/minimax.mjs';
import { ruleHits, hitLine, leadKeyOf } from './lib/hint.mjs';
import { CATALOG, familyOf, canonId, familyFromClientName, isCustomId } from './lib/catalog.mjs';
import { readConversation, logRead } from './lib/convo.mjs';
import { autoMigrateDefaultDir } from './lib/storage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PIGEON_SCRIPT = path.join(HERE, 'pigeon.mjs');
const PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || '0'; } catch { return '0'; } })();

// 握手的客户端名 → 哪一家（配置里没写 --client 时才用）
export function inferClientFromName(name) {
  return familyFromClientName(name) || '';
}
// 名字：catalog 里的、自己接的（设置里记的名字）
export function agentLabel(id, raw = {}) {
  if (!id) return '认不出的客户端';
  if (id === 'you') return 'Pigeon';
  return familyOf(id)?.name || raw?.agents?.[id]?.name || id;
}
const seenFile = () => path.join(pigeonDir(), 'mcp-seen.json');
// 记一笔握手：接入页“试一下”看最近一次是什么时候、哪个客户端
// 搬家或恢复期间不阻塞 MCP 握手，记不上就直接跳过，避免客户端握手超时
export function recordSeen(key, info) {
  try {
    const mv = readMovingMarker();
    if (mv) {
      if (mv.alive) return;
      const rec = recoverInterruptedMoveSync({ quiet: true, waitForLock: false });
      if (!rec.recovered) return;
    }
    const dir = ensureDataDir(pigeonDir());
    const f = path.join(dir, 'mcp-seen.json');
    const cur = readJson(f, {}) || {};
    cur[key] = { ...(cur[key] || {}), ...info };
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (e) {
    process.stderr.write(`Pigeon 记录 MCP 握手失败（${key}）：${e?.message || e}\n`);
  }
}
// 这一家能不能派活、能不能读别家的对话（接入页里设的；没设时：派活先问你，读对话不行）
export function prefsOf(raw, id) {
  const m = (id && raw?.agents?.[id]?.mcp) || {};
  return { send: ['ask', 'yes', 'no'].includes(m.send) ? m.send : 'ask', read: m.read === 'masked' ? 'masked' : 'off' };
}
// dispatch.json 是分派提示的缓存。指挥和免确认权限只认当前设置，与执行命令时一致。
const isLeadOf = (raw, whoOrId) => {
  const isObj = whoOrId && typeof whoOrId === 'object';
  const id = isObj ? whoOrId.agent : whoOrId;
  const place = isObj ? (whoOrId.place || '') : '';
  const source = isObj ? (whoOrId.from || 'unknown') : 'config';
  if (!id) return false;
  return isLeadAgent(raw, id, 'local', { viaMcp: true, place, source });
};
const permission = (raw, who) => dispatchPermission(who, raw, { viaMcp: true, place: who.place, source: who.from || 'unknown' });
const promptTextFor = (dfile, id) => {
  if (id && dfile?.texts && typeof dfile.texts[`${id}@local`] === 'string') return dfile.texts[`${id}@local`];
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
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

// 命令行的 --json 输出：有的是一行，有的（lofts）是排好版的多行，先整段读，读不了再找最后一行
export function cliJson(text) {
  const t = String(text || '').trim();
  if (t) { try { const v = JSON.parse(t); if (v && typeof v === 'object') return v; } catch {} }
  return lastJsonLine(t);
}

function runPigeonCli(args, { stdinText = null, client = '', place = '', source = '', cwd = '', timeoutMs = 60000, signal } = {}) {
  return new Promise(resolve => {
    // 经 MCP 来的都标上 PIGEON_VIA_MCP、PIGEON_FROM_SOURCE、PIGEON_FROM_PLACE：
    // 认不出或仅凭握手自报客户端名的不能免确认（见 common.mjs 的 isRelayFrom）
    const env = { ...process.env, PIGEON_VIA_MCP: '1', PIGEON_FROM_SOURCE: source || 'unknown' };
    if (client) env.PIGEON_FROM_AGENT = client;
    else delete env.PIGEON_FROM_AGENT;
    if (place) env.PIGEON_FROM_PLACE = place;
    else delete env.PIGEON_FROM_PLACE;
    // 不把启动服务的外层对话误当成本次工具调用的发件会话。
    if (env.PIGEON_FROM_AGENT !== process.env.PIGEON_FROM_AGENT) {
      delete env.PIGEON_FROM_SESSION;
      delete env.PIGEON_FROM_TITLE;
      delete env.PIGEON_FROM_CWD;
    }
    if (client !== 'claude') delete env.CLAUDE_CODE_SESSION_ID;
    if (cwd) env.PIGEON_FROM_CWD = cwd;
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
    if (stdinText != null) child.stdin.end(String(stdinText));
    else child.stdin.end();
  });
}

export function buildInstructions(who, raw = {}) {
  const dfile = readDispatchFile();
  const leads = leadsFromSettings(raw);
  const leadName = leads.length ? leads.map(l => agentLabel(l.agent, raw)).join('、') : 'Pigeon（用户直接派活）';
  const me = who.agent ? agentLabel(who.agent, raw) : '';
  const isLead = isLeadOf(raw, who), p = prefsOf(raw, who.agent), dispatch = permission(raw, who);
  const base = [
    `你接入了 Pigeon（信鸽）：用户电脑上的多 agent 协作工具。一个或多个 agent 当“指挥”，把活派给别的 agent（Codex、DeepSeek Harness、Antigravity……），用户在 Pigeon 里看得到派出去的每件活，也拦得住。`,
    me ? `你是：${me}${who.place ? `（${who.place}）` : ''}${who.from === 'handshake' ? '，按握手时报的名字认出来的（未在配置里固定身份，派活需用户放行）' : ''}。现在的指挥：${leadName}。` : `Pigeon 认不出你是哪个 agent，你往外派的活都要先等用户放行。现在的指挥：${leadName}。`,
    isLead ? (leads.length > 1 ? '你是其中一位指挥：按下面的分派规则决定哪些活交出去、交给谁，往外派活不用先问用户（跨电脑除外）。' : '你就是指挥：按下面的分派规则决定哪些活交出去、交给谁，往外派活不用先问用户（跨电脑除外）。')
      : dispatch === 'no' ? '当前接入设置不允许你往外派活。'
      : dispatch === 'direct' ? '你不是指挥，但用户允许你直接往外派活。'
      : '你不是指挥：你往外派的活会先排在 Pigeon 里，等用户放行才发出去。',
    '什么时候派活：分派规则点名交给谁的活照规则派；边界清楚、能独立完成、别人更擅长的活可以派；几句话就能做完的自己做。规则会变：派活前先调用 pigeon_rules（带上用户的原话）看最新的。',
    '怎么派：pigeon_agents 看谁能接活 → pigeon_new 新开对话（或 pigeon_send 给已有对话发消息）→ pigeon_wait 等回信。消息要自成一体：写清背景、要做什么、做完带回什么；reason 写一句为什么交给它。往别的电脑发、或者用户没允许你直接派时，会先等用户在 Pigeon 里放行。',
    '接到任务后再分工，parent_id 填收到的任务编号（b-… 或 pg-…）。对方完成后回给你，你再把结果写在原任务的最终回复里。独立的新任务不填。',
    who.from === 'config' && !disabledAgent(raw, who.agent) && p.read === 'masked' ? '读别家的对话：pigeon_conversation（内容打过码，只给最近几条）。' : '读别家 agent 的对话要用户在 Pigeon 里允许，现在没允许。',
  ];
  const ptext = promptTextFor(dfile, who.agent);
  if (ptext.trim()) base.push('', '现在的分派规则：', ptext.trim());
  if (Array.isArray(dfile.alive) && dfile.alive.length) base.push('', `现在能接活的：${dfile.alive.join(', ')}`);
  return base.join('\n');
}

export const TOOLS = [
  {
    name: 'pigeon_whoami',
    description: '先调这个：Pigeon 把你认成哪个 agent、现在谁是指挥、你能不能往外派活（直接派 / 先等用户放行 / 不行）、能不能读别家 agent 的对话。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pigeon_agents',
    description: '列出用户接进 Pigeon 的 agent：每个叫什么、能不能接活（能的话用 pigeon_new 的哪个 agent 值）、是不是指挥、现在能不能用。派活前用它决定交给谁。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pigeon_rules',
    description: '读用户定的分派规则：哪类活交给哪个 agent。传 prompt（用户的原话）时，返回这句话命中了哪几条、建议交给谁。规则会变，派活前调一次。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '可选：用户这次说的话，用来匹配规则' },
      },
    },
  },
  {
    name: 'pigeon_lofts',
    description: '列出能到达的设备（这台电脑和已连接的别的电脑）、上面的项目目录和最近的对话（id、标题、哪个 agent、在不在干活）。要给已有对话发消息、读别家对话前，先用它找到对话 id。',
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
    description: '给 Codex、DeepSeek Harness（dsh）、Antigravity 新开对话，或通过本机 mmx 把一次文本任务交给 MiniMax（不能读写文件、用工具或续聊）。跨设备只支持 Codex。返回任务编号，用 pigeon_wait 等回信。',
    inputSchema: {
      type: 'object',
      required: ['title', 'message'],
      properties: {
        agent: { type: 'string', enum: ['codex', 'dsh', 'antigravity', 'minimax'], description: '交给谁（默认 codex）' },
        loft: { type: 'string', description: '哪台设备：id 或名字（默认 local，这台电脑）' },
        title: { type: 'string', description: '新对话的标题，十几个字' },
        message: { type: 'string', description: '任务正文，对方看不到你们的对话，要写全' },
        cwd: { type: 'string', description: '本机新开对话的工作目录（通常是当前项目目录）' },
        project: { type: 'string', description: '别的电脑上新开对话的项目：id、名字或路径' },
        model: { type: 'string', description: '可选：模型（pigeon_models 列出能用的）' },
        effort: { type: 'string', description: '可选：思考强度 low / medium / high / xhigh / max / ultra' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write'], description: '只对 dsh：read-only 只读（复审用）' },
        reason: { type: 'string', description: '一句话：为什么交给它（用户在 Pigeon 里看得到）' },
        wait: { type: 'boolean', description: '等到回信再返回（默认 false，之后用 pigeon_wait）' },
        timeout_min: { type: 'number', description: 'wait=true 时最多等几分钟' },
        parent_id: { type: 'string', description: '分派子任务时填写收到的任务编号（b-… 或 pg-…），不用同时写 reply_to' },
        reply_to: { type: 'string', description: '可选：接着哪张纸条（b-…）' },
      },
    },
  },
  {
    name: 'pigeon_send',
    description: '给一个已有的对话发一条消息（本机的 Codex、DeepSeek Harness、Antigravity 对话，或别的电脑上的 Codex 对话，写成 <对话>@<设备>）。对方在忙时等它这一轮做完再送进去。返回纸条编号，用 pigeon_wait 等回信。',
    inputSchema: {
      type: 'object',
      required: ['to', 'message'],
      properties: {
        to: { type: 'string', description: '对话 id 或标题（pigeon_lofts 里找）；别的电脑上的写成 <对话>@<设备名或 id>' },
        message: { type: 'string', description: '完整的消息正文，自成一体' },
        reason: { type: 'string', description: '一句话：为什么交给它' },
        wait: { type: 'boolean', description: '等到回信再返回（默认 false）' },
        timeout_min: { type: 'number', description: 'wait=true 时最多等几分钟' },
        parent_id: { type: 'string', description: '分派子任务时填写收到的任务编号（b-… 或 pg-…），不用同时写 reply_to' },
        reply_to: { type: 'string', description: '可选：接着哪张纸条（b-…）' },
        cwd: { type: 'string', description: '可选：你现在的工作目录（Pigeon 按它把消息归到项目频道）' },
      },
    },
  },
  {
    name: 'pigeon_wait',
    description: '等一张纸条（b-…）收到回信，或者等到超时；返回状态和完整回信。支持进度通知：等的时候会报现在是排队、在做还是已送达。',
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
    description: '不等，直接读一张纸条（b-…）现在的状态、发出去的正文和回信。',
    inputSchema: {
      type: 'object',
      required: ['band'],
      properties: {
        band: { type: 'string', description: '纸条编号，形如 b-3f9a02c1d7' },
      },
    },
  },
  {
    name: 'pigeon_conversation',
    description: '读别家 agent 的一个对话（这台电脑上的 Codex、Claude Code、DeepSeek Harness）：最近几条用户说的话和它的回答，不含工具调用和命令输出，疑似密钥已打码。要用户在 Pigeon 里允许你读；每次读都会记下来给用户看。',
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
    description: '最近的派活记录：谁交给谁、现在什么状态（排队、在做、已回信、没回音、被拦下）。想知道别的 agent 在干什么时看它。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '返回几条（默认 20）' },
      },
    },
  },
  {
    name: 'pigeon_models',
    description: '这台电脑上 Codex 和 Antigravity 能用的模型和思考强度，给 pigeon_new 的 model、effort 用。',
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
      { name: 'agent', description: '交给谁（可选，不写就按规则选）：codex、dsh、antigravity、minimax（仅文本）', required: false },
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
    const who = a.agent ? `交给 ${a.agent}` : '交给合适的 agent（先用 pigeon_rules 带上这件事看分派规则，再用 pigeon_agents 看谁能接活）';
    return t(`用 Pigeon 把下面这件事${who}：\n\n${a.task || ''}\n\n用 pigeon_new 新开对话派出去，消息写全背景和要带回的结果，reason 写一句为什么交给它；然后用 pigeon_wait 等回信，把结果整理好告诉我。要是 Pigeon 说要等我放行，就告诉我去 Pigeon 里放行。`);
  }
  if (name === 'status') return t('用 pigeon_log 看最近派出去的活，用 pigeon_lofts 看各台设备上的对话。简要告诉我：谁在做什么、做到哪了、哪些已经回信、哪些没回音或在等我放行。');
  if (name === 'rules') return t(`用 pigeon_rules 拿这句话对一下分派规则：\n\n${a.text || ''}\n\n告诉我该自己做还是交给谁，为什么。`);
  return null;
}

function toolText(obj, isError = false) {
  return {
    content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

// client、place：配置里写的 --client、--place；probe：Pigeon 自己“试一下”时，不记握手；notify：往客户端发通知（进度、资源变了）
export function createMcpHandler({ client = '', place = '', probe = false, cliRunner = runPigeonCli, notify = () => {}, watchIntervalMs = 2000 } = {}) {
  let activeClient = normalizeAgentName(client) || normalizeAgentName(process.env.PIGEON_FROM_AGENT) || '';
  const who = { agent: activeClient, place: String(place || ''), from: activeClient ? 'config' : '', clientName: '', clientVersion: '' };
  const subs = new Set();
  let watchTimer = null;
  let lastDispatchSig = '';
  const dispatchSig = () => {
    const f = path.join(pigeonDir(), 'dispatch.json');
    try {
      const st = fs.statSync(f);
      return `${f}:${st.mtimeMs}:${st.size}`;
    } catch {
      return `${f}:missing`;
    }
  };
  const startDispatchWatch = () => {
    if (watchTimer) return;
    lastDispatchSig = dispatchSig();
    watchTimer = setInterval(() => {
      if (!subs.has('pigeon://rules')) return;
      const sig = dispatchSig();
      if (sig !== lastDispatchSig) {
        lastDispatchSig = sig;
        notify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'pigeon://rules' } });
      }
    }, Math.max(50, Number(watchIntervalMs) || 2000));
    if (typeof watchTimer.unref === 'function') watchTimer.unref();
  };
  const stopDispatchWatch = () => {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  };
  const settingsRaw = async () => (await loadSettings()).raw || {};

  async function rulesData(prompt = '') {
    const { raw } = await loadSettings();
    const dfile = readDispatchFile();
    const dset = raw.dispatch && typeof raw.dispatch === 'object' ? raw.dispatch : {};
    const alive = Array.isArray(dfile.alive) ? dfile.alive : null;
    const names = (raw.devices && raw.devices.names) || {};
    const agyVia = raw.agents?.antigravity?.via || 'auto';
    const agyCli = agyVia !== 'app' && !!agyCliBin();
    const leads = leadsFromSettings(raw);
    const selfKey = who.agent && isLeadOf(raw, who) ? `${who.agent}@local` : leads.length ? leadKeyOf(leads[0]) : '';
    let hits = [];
    if (prompt && dset.seeded) {
      const seen = new Set();
      // 交给指挥自己的规则是“自己做”，不点名
      hits = ruleHits(dset.rules, prompt, { alive, self: selfKey })
        .filter(h => !seen.has(h.r.to) && seen.add(h.r.to))
        .slice(0, 2)
        .map(h => ({
          id: h.r.id,
          when: h.r.when,
          to: h.r.to,
          mode: h.r.mode || 'suggest',
          hint: hitLine(h, { names, text: prompt, agyCli }),
        }));
    }
    return {
      leads,
      lead: leads.length ? { kind: 'agent', agent: leads[0].agent, loft: leads[0].loft } : { kind: 'you' },
      alive: alive || [],
      promptText: promptTextFor(dfile, who.agent),
      rules: Array.isArray(dset.rules) ? dset.rules : [],
      hits,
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
    } else {
      const { post } = await loadSettings();
      const saved = buildLofts({ relays: relayIds(post) });
      data = saved.lofts;
      error = saved.error || '';
    }
    return {
      ok: true,
      updated: data.updated || 0,
      remoteUpdated: data.remoteUpdated || 0,
      ...(error ? { error } : {}),
      lofts: (data.lofts || []).map(l => ({
        id: l.id,
        name: l.name,
        online: l.online !== false,
        projects: l.projects || [],
        totalSessions: (l.sessions || []).length,
        sessions: (l.sessions || []).slice(0, cap),
      })),
    };
  }

  async function sendRefused() {
    const raw = await settingsRaw();
    if (permission(raw, who) !== 'no') return null;
    return toolText({ ok: false, error: `用户设置了 ${agentLabel(who.agent, raw)} 不能往外派活。要改的话，请用户在 Pigeon 的“接入”页里改它的“能不能派活”。` }, true);
  }

  // 等回信时报进度：每 10 秒读一次任务记录，告诉客户端现在是排队、在做还是已送达
  function progressWhile(band, token, promise) {
    if (token === undefined || token === null || !band) return promise;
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
  async function callTool(name, args = {}, signal, progressToken) {
    const run = async (a, o = {}) => {
      if (signal && signal.aborted) throw new Error('已取消');
      return cliRunner(a, { place: who.place, source: who.from || 'unknown', ...o, signal });
    };
    switch (name) {
      case 'pigeon_whoami': {
        const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
        const leads = leadsFromSettings(raw);
        const isLead = isLeadOf(raw, who);
        const trusted = who.from === 'config' && !!who.agent;
        const client = who.clientName ? `${who.clientName} ${who.clientVersion}`.trim() : '';
        return toolText({
          you: who.agent
            ? { agent: who.agent, name: agentLabel(who.agent, raw), place: who.place, recognizedBy: who.from === 'handshake' ? '握手时报的客户端名' : '接入时写进配置的身份', client }
            : { agent: '', name: '认不出的客户端', client, note: '用户还没在 Pigeon 里添加你，或者配置里没写 --client' },
          leads: leads.map(l => ({ agent: l.agent, name: agentLabel(l.agent, raw), loft: l.loft || 'local', ...(l.place ? { place: l.place } : {}) })),
          lead: leads.length ? { kind: 'agent', agent: leads[0].agent, name: agentLabel(leads[0].agent, raw), loft: leads[0].loft || 'local' } : { kind: 'you', name: 'Pigeon' },
          youAreLead: isLead,
          dispatch: permission(raw, who),
          dispatchMeans: { direct: '直接派出去（往别的电脑发照样先问用户）', ask: '先排在 Pigeon 里，等用户放行', no: '用户不让你往外派活' },
          readConversations: trusted && !disabledAgent(raw, who.agent) && p.read === 'masked',
        });
      }

      case 'pigeon_agents': {
        const raw = await settingsRaw(), dfile = readDispatchFile(), A = raw.agents || {};
        const alive = new Set(Array.isArray(dfile.alive) ? dfile.alive : []);
        const PICK = { codex: 'codex', deepseek: 'dsh', antigravity: 'antigravity' };
        const fams = CATALOG.filter(f => A[f.id]?.added).map(f => ({
          id: f.id, name: f.name,
          canTakeWork: f.receive !== 'none',
          how: f.receive === 'text' ? 'pigeon_new 的 agent=minimax，只发一次文本，不能读写文件、续聊或转派'
            : PICK[f.id] ? `pigeon_new 的 agent=${PICK[f.id]}，或 pigeon_send 给它已有的对话` : '还不能把活送进它，它只能当指挥往外派',
          available: f.receive === 'none' ? null : disabledAgent(raw, f.id) ? false : f.receive === 'text' ? !!mmxBin()
            : Array.isArray(dfile.alive) ? alive.has(`${f.id}@local`) : null,
          isLead: leadsFromSettings(raw).some(l => l.agent === f.id && l.loft === 'local'),
          isYou: f.id === who.agent,
        }));
        const custom = Object.entries(A).filter(([id, v]) => isCustomId(id) && v?.added).map(([id, v]) => ({ id, name: v.name || id, canTakeWork: false, how: '还不能把活送进它', isLead: isLeadOf(raw, id), isYou: id === who.agent }));
        return toolText({ agents: [...fams, ...custom], note: '能接活的用 pigeon_new 派；已有的对话用 pigeon_lofts 找，再用 pigeon_send 发。' });
      }

      case 'pigeon_conversation': {
        const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
        if (!who.agent || who.from !== 'config' || disabledAgent(raw, who.agent) || p.read !== 'masked') {
          return toolText({ ok: false, error: `用户没允许${who.agent ? ' ' + agentLabel(who.agent, raw) + ' ' : '认不出的客户端'}读别家 agent 的对话。要读的话，请用户在 Pigeon 的“接入”页里打开它的“能读别家的对话”。` }, true);
        }
        let id = String(args.id || '').trim();
        if (!id) return toolText({ ok: false, error: 'id 不能为空' }, true);
        let agent = normalizeAgentName(args.agent || '');
        let title = '';
        try {
          const { post } = await loadSettings();
          const local = (buildLofts({ relays: relayIds(post) }).lofts.lofts || []).find(l => l.id === 'local');
          const ss = local?.sessions || [];
          const hit = ss.find(x => x.id === id) || ss.find(x => x.title === id);
          if (hit) { id = hit.id; title = hit.title || ''; if (!agent) agent = normalizeAgentName(hit.agent); }
        } catch {}
        const r = readConversation({ id, agent, limit: args.limit });
        if (r.ok) logRead({ reader: who.agent, agent: r.agent, id: r.id, title, count: r.messages.length, masked: r.masked });
        return toolText(r, !r.ok);
      }

      case 'pigeon_rules':
        return toolText(await rulesData(typeof args.prompt === 'string' ? args.prompt : ''));

      case 'pigeon_lofts': {
        const res = await loftsData({ refresh: !!args.refresh, limit: args.limit, signal });
        return toolText(res, !res.ok);
      }

      case 'pigeon_send': {
        const refused = await sendRefused();
        if (refused) return refused;
        const to = String(args.to || '').trim();
        const message = typeof args.message === 'string' ? args.message : '';
        if (!to || !message.trim()) return toolText({ ok: false, error: 'to 和 message 不能为空' }, true);
        const cliArgs = ['send', `--to=${to}`, '--stdin', '--json'];
        if (typeof args.reason === 'string' && args.reason.trim()) cliArgs.push(`--reason=${args.reason.trim()}`);
        if (typeof args.reply_to === 'string' && args.reply_to.trim()) cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
        if (typeof args.parent_id === 'string' && args.parent_id.trim()) cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
        const timeoutMs = args.wait ? Math.max(60000, ((Number(args.timeout_min) || 10) + 4) * 60000) : 180000;
        const r = await run(cliArgs, { stdinText: message, client: activeClient, cwd: typeof args.cwd === 'string' ? args.cwd : '', timeoutMs });
        const res = cliJson(r.stdout) || { ok: false, error: r.stderr.trim() || r.stdout.trim() || `发送失败（退出码 ${r.code}）` };
        if (res.ok && args.wait && res.band && !res.paused) {
          const wArgs = ['wait', res.band];
          if (Number(args.timeout_min) > 0) wArgs.push(`--timeout=${Number(args.timeout_min)}`);
          await progressWhile(res.band, progressToken, run(wArgs, { client: activeClient, timeoutMs }));
          const rr = await run(['read', res.band, '--json'], { client: activeClient, timeoutMs: 30000 });
          const readRes = cliJson(rr.stdout);
          if (readRes) return toolText({ ...res, ...readRes });
        }
        return toolText(res, !res.ok);
      }

      case 'pigeon_new': {
        const refused = await sendRefused();
        if (refused) return refused;
        const title = String(args.title || '').trim();
        const message = typeof args.message === 'string' ? args.message : '';
        if (!title || !message.trim()) return toolText({ ok: false, error: 'title 和 message 不能为空' }, true);
        const cliArgs = ['new', `--title=${title}`, '--stdin', '--json'];
        if (typeof args.agent === 'string' && args.agent.trim()) cliArgs.push(`--agent=${args.agent.trim()}`);
        if (typeof args.loft === 'string' && args.loft.trim()) cliArgs.push(`--loft=${args.loft.trim()}`);
        if (typeof args.cwd === 'string' && args.cwd.trim()) cliArgs.push(`--cwd=${args.cwd.trim()}`);
        if (typeof args.project === 'string' && args.project.trim()) cliArgs.push(`--project=${args.project.trim()}`);
        if (typeof args.model === 'string' && args.model.trim()) cliArgs.push(`--model=${args.model.trim()}`);
        if (typeof args.effort === 'string' && args.effort.trim()) cliArgs.push(`--effort=${args.effort.trim()}`);
        if (typeof args.sandbox === 'string' && args.sandbox.trim()) cliArgs.push(`--sandbox=${args.sandbox.trim()}`);
        if (typeof args.reason === 'string' && args.reason.trim()) cliArgs.push(`--reason=${args.reason.trim()}`);
        if (typeof args.reply_to === 'string' && args.reply_to.trim()) cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
        if (typeof args.parent_id === 'string' && args.parent_id.trim()) cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
        const timeoutMs = args.wait ? Math.max(60000, ((Number(args.timeout_min) || 10) + 4) * 60000) : 180000;
        const r = await run(cliArgs, { stdinText: message, client: activeClient, cwd: typeof args.cwd === 'string' ? args.cwd : '', timeoutMs });
        const res = cliJson(r.stdout) || { ok: false, error: r.stderr.trim() || r.stdout.trim() || `新开对话失败（退出码 ${r.code}）` };
        if (res.ok && args.wait && res.band && !res.paused) {
          const wArgs = ['wait', res.band];
          if (Number(args.timeout_min) > 0) wArgs.push(`--timeout=${Number(args.timeout_min)}`);
          await progressWhile(res.band, progressToken, run(wArgs, { client: activeClient, timeoutMs }));
          const rr = await run(['read', res.band, '--json'], { client: activeClient, timeoutMs: 30000 });
          const readRes = cliJson(rr.stdout);
          if (readRes) return toolText({ ...res, ...readRes });
        }
        return toolText(res, !res.ok);
      }

      case 'pigeon_wait': {
        const band = String(args.band || '').trim();
        if (!isBand(band)) return toolText({ ok: false, error: 'band 格式不对（形如 b-3f9a02c1d7）' }, true);
        const wArgs = ['wait', band];
        if (Number(args.timeout_min) > 0) wArgs.push(`--timeout=${Number(args.timeout_min)}`);
        const timeoutMs = Math.max(60000, ((Number(args.timeout_min) || 10) + 4) * 60000);
        await progressWhile(band, progressToken, run(wArgs, { client: activeClient, timeoutMs }));
        const rr = await run(['read', band, '--json'], { client: activeClient, timeoutMs: 30000 });
        const res = cliJson(rr.stdout) || { ok: false, band, error: rr.stderr.trim() || rr.stdout.trim() || '读取失败' };
        return toolText(res, !res.ok);
      }

      case 'pigeon_read': {
        const band = String(args.band || '').trim();
        if (!isBand(band)) return toolText({ ok: false, error: 'band 格式不对（形如 b-3f9a02c1d7）' }, true);
        const rr = await run(['read', band, '--json'], { client: activeClient, timeoutMs: 30000 });
        const res = cliJson(rr.stdout) || { ok: false, band, error: rr.stderr.trim() || rr.stdout.trim() || '读取失败' };
        return toolText(res, !res.ok);
      }

      case 'pigeon_log': {
        const n = Math.max(1, Math.min(100, Number(args.limit) || 20));
        const notes = recent(n).map(x => ({
          band: x.band,
          chain: x.chain, parent_id: x.parent_id, reply_to: x.reply_to, retry_of: x.retry_of,
          state: x.state,
          stateLabel: STATE_ZH[x.state] || x.state,
          kind: x.kind,
          via: x.via,
          from: x.from,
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
        who.clientName = String(params.clientInfo?.name || '').slice(0, 80);
        who.clientVersion = String(params.clientInfo?.version || '').slice(0, 40);
        if (!activeClient) {
          activeClient = inferClientFromName(who.clientName);
          if (activeClient) Object.assign(who, { agent: activeClient, from: 'handshake' });
        }
        const requested = String(params.protocolVersion || '');
        const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : '2025-03-26';
        if (!probe) recordSeen(who.agent || '_unknown', { at: Date.now(), clientName: who.clientName, clientVersion: who.clientVersion, place: who.place, from: who.from, protocol: protocolVersion });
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
        if (!msgs) return fail(-32602, `Unknown prompt: ${name}`);
        return reply({ description: PROMPTS.find(x => x.name === name)?.description || '', messages: msgs });
      }
      case 'resources/subscribe':
      case 'resources/unsubscribe': {
        const uri = String(req.params?.uri || '');
        if (req.method === 'resources/subscribe') subs.add(uri); else subs.delete(uri);
        // 分派规则变了（网页改规则、指挥换了，或者数据目录搬走了）就告诉客户端重读 pigeon://rules；
        // 每次轮询都重新解析 pigeonDir()（含 .pigeon-moved 跳转），搬完后自动改盯新目录的 dispatch.json
        if (subs.has('pigeon://rules')) startDispatchWatch();
        else stopDispatchWatch();
        return reply({});
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call': {
        const params = req.params && typeof req.params === 'object' ? req.params : {};
        if (!params.name) return fail(-32602, 'Missing tool name');
        try {
          return reply(await callTool(String(params.name), params.arguments || {}, signal, params._meta?.progressToken));
        } catch (e) {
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
  try { await autoMigrateDefaultDir(); } catch {}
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
    if (!obj) return;
    process.stdout.write(JSON.stringify(obj) + '\n');
  };
  handle = createMcpHandler({ client, place, probe: !!args.probe, notify: obj => writeLine(obj) });

  const processLine = line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (req && req.method === 'notifications/cancelled') {
      const ac = inflight.get(req.params?.requestId);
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

  await new Promise(resolve => {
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

// 直接运行时才起服务（被测试 import 时不起）。路径里有链接（/tmp、链接过去的仓库）时 argv[1] 和 import.meta.url 对不上，按真实路径比
const isMain = () => {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return import.meta.url === pathToFileURL(process.argv[1]).href; }
};
if (isMain()) {
  startStdioServer(process.argv.slice(2)).then(async code => { await new Promise(r => process.stdout.write('', r)); process.exit(code); });
}
