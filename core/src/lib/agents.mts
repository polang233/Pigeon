import { t as tr } from './i18n.mjs';
import { classifyFailure } from './failure.mjs';
import { maskSecrets } from './secrets.mjs';
import { mcpArgs, replaceFile } from './windows.mjs';
// 本机接收方的名称与能力。这里实现能续聊的 DeepSeek Harness（DSH）和 Antigravity，单轮接收由 claude.mjs、minimax.mjs、acp.mjs 处理。
//
// DSH：自带命令行 dsh。headless 档案跑一件事就退出：--json 一行一个事件，--session-id 接着已有对话，正文从标准输入读（`-`）。
//   对话存在 $DSH_HOME/sessions/<目录>/<session-id>/session.v4.jsonl.zstd，是几段 zstd 接在一起的 JSON 行。
// Antigravity：自带 agentapi（new-conversation、send-message），要它本机服务的地址和令牌，放在 ~/.gemini/antigravity/daemon/hub_*.json。
//   状态和回复读它本机服务的接口（GetAllCascadeTrajectories、GetCascadeTrajectorySteps）。这是它自己界面用的内部接口，不是公开的，升级可能会变。
// 线上的名字：DSH 是 deepseek（界面里叫 dsh），Antigravity 是 antigravity。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync, execFileSync, execFile } from 'node:child_process';
import {
  HOME, homeDir, pidAlive, pigeonDir, entryDir, DSH_PATCH_FILE, readJson, writeJsonAtomic,
  waitIfStorageMovingSync, ensureDataDir, receiverEnv,
} from './common.mjs';
import { ensureWrapper, wrapperPath, agyHome, agyCliBin, agentapiBin } from './connect.mjs';
import { dshCommand } from './connect.mjs';
export { dshBin, dshCommand, agyHome, agyCliBin, agentapiBin } from './connect.mjs';
import { ACP_IDS, isAcp } from './acp-agents.mjs';
import { familyOf } from './catalog.mjs';

import type { Failure } from './failure.mjs';
import type { AcpId } from './acp-agents.mjs';

export type ReceiverId = 'claude' | 'codex' | 'deepseek' | 'antigravity' | 'minimax' | AcpId;
export type DshModel = { provider: string; id: string; efforts: string[] };
export type DshSelection = { provider: string; model: string; effort: string };
export type DshConfig = DshSelection & { models: DshModel[]; unread: boolean };
type FieldList = { n: number; v: string };
type DshRecord = { type?: string; id?: string; cwd?: string; createdAt?: unknown;
  data?: { title?: string; message?: { source?: { model?: string } } } };
type AgentError = { code?: unknown; message?: unknown };
type DshPacket = { type?: string; sessionId?: string; text?: unknown; reason?: AgentError & { kind?: string; error?: AgentError };
  message?: unknown; error?: AgentError };
export type DshEvent = { session?: string; text?: string; final?: string; error?: string; failure?: Failure };
export type AgentSession = { id: string; agent: 'deepseek' | 'antigravity'; title: string; cwd: string; updated: number;
  model?: string; via?: 'cli' | 'app'; state?: 'run' | 'wait'; activity?: string; detail?: string };
type AgyUsage = Record<string, number | undefined>;
type AgyPacket = { state?: string; step_type?: string; tool_name?: string; tool_info?: { name?: string; parameters?: Record<string, unknown> };
  conversation_id?: unknown; status?: unknown; response?: unknown; error?: AgentError; usage?: AgyUsage };
export type AgyCliEvent = { conversation: string; step: string; result?: never } |
  { result: { conversation: string; status: string; response: string; error: string; failure?: Failure; totalTokens: number | null };
    conversation?: never; step?: never };
export type AgyHub = { port: number; token: string; pid: number };
export type AgyModel = { id: string; name: string; tag: string; efforts: string[] };
export type AgyModels = { updated: number; default: { model: string; effort: string }; models: AgyModel[] };
type AgySummary = { annotations?: { title?: string }; summary?: string; status?: string; error?: unknown; stepCount?: unknown;
  lastModifiedTime?: string; createdTime?: string };
export type AgyStep = { type?: string; status?: string; plannerResponse?: { modifiedResponse?: string; response?: string };
  requestedInteraction?: { permission?: { actionDescription?: string; resource?: { action?: string; target?: string } } } };
type ModelResponse = {
  models?: Record<string, { tagTitle?: string; displayName?: string }>;
  groupedModels?: Record<string, { supportedThinkingLevels?: { thinkingSuffix?: string }[]; displayName?: string }>;
  agentModelSorts?: { groups?: { modelIds?: string[] }[] }[]; defaultAgentModelId?: string;
};
type AgyApiResponse = { newConversation?: { conversationId?: string } };
type AgyError = { ok: false; error: string; failure?: Failure };
type AgyRow = { id?: string; title?: string; preview?: unknown; status?: string; ws?: string; t?: string };

export const DSH = 'deepseek', AGY = 'antigravity';
// pigeon new --agent 认的写法
const receiverNames: Record<string, ReceiverId> = { claude: 'claude', 'claude-code': 'claude', dsh: DSH, deepseek: DSH, 'deepseek-harness': DSH, antigravity: AGY, agy: AGY, codex: 'codex', minimax: 'minimax', mmx: 'minimax' };
export const agentOfArg: (a: unknown) => ReceiverId | '' = a => {
  const key = String(a || '').toLowerCase();
  return isAcp(key) ? key : Object.hasOwn(receiverNames, key) ? receiverNames[key] : '';
};
export const AGENT_NAME: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', [DSH]: 'DeepSeek Harness', [AGY]: 'Antigravity', minimax: 'MiniMax',
  ...Object.fromEntries(ACP_IDS.map(id => [id, familyOf(id)!.name])) };

/* ---------- DSH ---------- */
export const dshHome = () => process.env.DSH_HOME || path.join(homeDir(), '.dsh');
const yamlSingleQuote: (s: unknown) => string = s => `'${String(s).replace(/'/g, "''")}'`;

// Pigeon 为 DSH headless 生成和维护的 MCP 补丁文件（放在入口目录里，入口位置变化时自动重写）
export const dshPatchFile = () => path.join(entryDir(), DSH_PATCH_FILE);
export function dshPatchYaml(wrapper = wrapperPath()) {
  return `- insert:\n    - id: mcp-pigeon\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: pigeon\n        transport: stdio\n        command: ${yamlSingleQuote(wrapper)}\n        args: [${mcpArgs().map(s => yamlSingleQuote(s) + ', ').join('')}'--client', 'deepseek', '--place', 'mcp']\n`;
}
export function ensureDshPatch({ wrapper }: { wrapper?: string } = {}) {
  const w = wrapper || ensureWrapper();
  const file = dshPatchFile();
  const yaml = dshPatchYaml(w);
  let cur = '';
  try { cur = fs.readFileSync(file, 'utf8'); } catch {}
  if (cur !== yaml) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, yaml, { mode: 0o600 });
    replaceFile(tmp, file);
  }
  return file;
}

// 检查用户自己的 headless 补丁里是否已经有 id: mcp-pigeon（只读不改；已有就不再叠一份，避免同名服务器冲突）
export const dshHeadlessPatchFile = (home = dshHome()) => path.join(home, 'profiles', 'headless', 'cordis.patch.yml');
export function dshHasOwnPigeonMcp(home = dshHome()) {
  let text = '';
  try { text = fs.readFileSync(dshHeadlessPatchFile(home), 'utf8'); } catch { return false; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const code = line.replace(/\s+#.*$/, '').trim();
    if (/^(?:-\s+)?id\s*:\s*(?:'mcp-pigeon'|"mcp-pigeon"|mcp-pigeon)\s*$/.test(code)) return true;
  }
  return false;
}

// DSH 的命令行没有选模型的参数，但启动器能用 --patch 临时覆盖配置。先读它拼好的整份配置（约 0.3 秒，不调用模型）。
// 输出里可能有密钥，只取模型相关的几项，别处不打印也不保存。按相对缩进读，不写死列数。
// 写了模型或档位却没读懂时 unread 为真：宁可说读不到，也不能当成“没有限制”放行。
export function parseDshModels(text: unknown): DshConfig {
  const out: DshConfig = { provider: '', model: '', effort: '', models: [], unread: false };
  const value: (s: unknown) => string = s => { const v = String(s || '').replace(/(^|\s)#.*$/, '').trim(); return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v; };
  const none: (v: string) => boolean = v => ['[]', '{}', 'null', '~'].includes(v);
  const FIELD: Partial<Record<string, keyof DshSelection>> = { provider: 'provider', model: 'model', reasoningEffort: 'effort' };
  const lists: FieldList[] = []; // 出现过的 models、reasoningEfforts：各读到几项
  let stack: { indent: number; key: string }[] = [], item = '', cur: DshModel | null = null, models: FieldList | null = null, efforts: FieldList | null = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const [, pad, dash = '', body] = /^( *)(- +)?(.*)$/.exec(line)!, indent = pad.length;
    // 列表项可以和它的上级键对齐，所以同一列只弹掉前一个列表项
    while (stack.length && (stack.at(-1)!.indent > indent || (stack.at(-1)!.indent === indent && (!dash || stack.at(-1)!.key === '-')))) stack.pop();
    if (dash) stack.push({ indent, key: '-' });
    const m = /^("[^"]*"|'[^']*'|[^\s:#][^:]*?)\s*:(?:\s+(.*))?$/.exec(body), key = m && value(m[1]), v = m ? value(m[2]) : value(body);
    if (dash && stack.length === 1) { item = ''; cur = models = efforts = null; }
    const at = stack.map(x => x.key), inModels = at[0] === '-' && at[1] === 'config' && at[2] === 'providers' && at[4] === 'models';
    if (dash && inModels && at.length === 6) { cur = { provider: at[3], id: '', efforts: [] }; out.models.push(cur); models!.n++; }
    if (inModels && at[6] === 'reasoningEfforts' && (key ? at.length === 7 : at.length === 8 && dash)) { cur!.efforts.push(key || v); efforts!.n++; }
    if (!m) continue;
    stack.push({ indent: indent + dash.length, key } as { indent: number; key: string });
    if (at.length === 1 && key === 'id') item = v;
    else if (item === 'agent-default-model' && at.length === 2 && at[1] === 'config' && FIELD[key!]) out[FIELD[key!]!] = v;
    // providers 或某个供应商整个写在一行里，下面的模型就读不到
    else if (at[1] === 'config' && ((at.length === 2 && key === 'providers') || (at.length === 3 && at[2] === 'providers'))) lists.push({ n: 1, v });
    else if (at.length === 4 && at[1] === 'config' && at[2] === 'providers' && key === 'models') lists.push(models = { n: 0, v });
    else if (inModels && at.length === 6 && key === 'id') cur!.id = v;
    else if (inModels && at.length === 6 && key === 'reasoningEfforts') lists.push(efforts = { n: 0, v });
  }
  out.unread = lists.some(l => (l.v ? !none(l.v) : !l.n)) || out.models.some(m => !m.id);
  return out;
}
export function dshModels(env = process.env) {
  const dsh = dshCommand();
  if (!dsh) return null;
  const r = spawnSync(dsh.command, [...dsh.args, 'headless', '--dump-config'], { env, encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const cfg = r.status === 0 ? parseDshModels(r.stdout) : null;
  return cfg?.provider && cfg.model && !cfg.unread ? cfg : null;
}
// 没写的那项沿用 DSH 的默认。同名模型优先用默认的供应商。DSH 没列出模型的供应商（比如官方账号）查不了，交给它自己核对。
export function pickDshModel(cfg: DshConfig, { model = '', effort = '' } = {}): (DshSelection & { error?: never }) | { error: string } {
  const id = model || cfg.model, same = cfg.models.filter(m => m.id === id);
  const known = same.find(m => m.provider === cfg.provider) || same[0];
  if (model && !known && cfg.models.some(m => m.provider === cfg.provider))
    return { error: tr('cli.post.dshMissingModel', { model, list: cfg.models.map(m => m.id).join(tr('cli.post.listSep')) }) };
  const want = effort === 'none' ? 'off' : effort;
  if (want && known?.efforts.length && !known.efforts.includes(want))
    return { error: tr('cli.post.dshEffort', { id, list: known.efforts.join(' / '), effort }) };
  const kept = known?.efforts.length ? known.efforts.includes(cfg.effort) : id === cfg.model;
  return { provider: known?.provider || cfg.provider, model: id, effort: want || (kept ? cfg.effort : '') };
}
// 补丁会整个换掉这一项的 config，所以供应商和模型都要写全
export const dshModelYaml = ({ provider, model, effort = '' }: Omit<DshSelection, 'effort'> & { effort?: string }) =>
  `- id: agent-default-model\n  config:\n    provider: ${yamlSingleQuote(provider)}\n    model: ${yamlSingleQuote(model)}\n${effort ? `    reasoningEffort: ${yamlSingleQuote(effort)}\n` : ''}`;

// 跑一件事的参数：正文从标准输入给，不出现在进程列表里。
// --patch 是 dsh 启动器自己的参数，必须紧跟在档案名后面、排在所有给应用的参数（--json 等）之前；
// 放到 --json 后面真的 dsh 会报 unknown option '--patch'（0.x 实测）
export function dshArgs({ session = '', mode = '', patch = '' }: { session?: string; mode?: string; patch?: string | string[] } = {}) {
  return [
    'headless',
    ...[patch].flat().filter(Boolean).flatMap(p => ['--patch', p]),
    '--json',
    ...(session ? ['--session-id', session] : []),
    ...(mode ? ['--permission-mode', mode] : []),
    '-',
  ];
}

// 几段 zstd 接在一起：按帧头切开一段段解。maxChars 够了就停（列对话时只要开头的标题）
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
export function readZstdFrames(file: string, maxChars = Infinity) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return ''; }
  if (typeof zlib.zstdDecompressSync !== 'function') return '';
  let out = '', i = buf.indexOf(ZSTD_MAGIC);
  while (i >= 0 && out.length < maxChars) {
    const j = buf.indexOf(ZSTD_MAGIC, i + 4);
    try { out += zlib.zstdDecompressSync(buf.subarray(i, j < 0 ? buf.length : j)).toString('utf8'); } catch {}
    i = j;
  }
  return out;
}
const jsonLines: (t: string) => DshRecord[] = t => t.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });

// 一条 DSH 对话的概况：标题（取最后一次起的）、目录、用的模型、建的时间
export function dshSessionInfo(file: string, maxChars = 200000) {
  const ev = jsonLines(readZstdFrames(file, maxChars));
  const head = ev.find(e => e.type === 'session') || {};
  const title = ev.filter(e => e.type === 'session/title').map(e => e.data?.title).filter(Boolean).at(-1) || '';
  const m = ev.filter(e => e.type === 'assistant/message').map(e => e.data?.message?.source?.model).filter(Boolean).at(-1) || '';
  return { id: head.id || '', cwd: head.cwd || '', title, model: m, created: Number(head.createdAt) || 0 };
}

// 本机最近的 DSH 对话（按最后改动排）
export function dshSessions({ limit = 15, root = path.join(dshHome(), 'sessions') } = {}): AgentSession[] {
  const all = [];
  const kids: (d: string) => string[] = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => path.join(d, x.name)); } catch { return []; } };
  for (const proj of kids(root)) for (const dir of kids(proj)) {
    const id = path.basename(dir);
    if (!id.startsWith('session-')) continue;
    const file = path.join(dir, 'session.v4.jsonl.zstd');
    let st; try { st = fs.statSync(file); } catch { continue; }
    all.push({ id, file, updated: st.mtimeMs });
  }
  all.sort((a, b) => b.updated - a.updated);
  return all.slice(0, limit).map(s => {
    const i = dshSessionInfo(s.file, 400000);
    return { id: s.id, agent: DSH, title: i.title || folderOf(i.cwd) || 'DSH 对话', cwd: i.cwd, updated: Math.round(s.updated), ...(i.model ? { model: i.model } : {}) };
  });
}
export const findDshSession = (id: string, root = path.join(dshHome(), 'sessions')) => {
  const kids: (d: string) => string[] = d => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const proj of kids(root)) if (kids(path.join(root, proj)).includes(id)) return path.join(root, proj, id, 'session.v4.jsonl.zstd');
  return '';
};
const folderOf: (p: unknown) => string = p => String(p || '').split(/[\\/]/).filter(Boolean).at(-1) || '';

// headless --json 的一行事件 → { session, text, final, usage, error }
export function dshEvent(line: string): DshEvent | null {
  let e: DshPacket; try { e = JSON.parse(line); } catch { return null; }
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'session') return { session: e.sessionId || '' };
  if (e.type === 'text') return { text: String(e.text || '') };
  if (e.type === 'final') {
    const ok = !e.reason || e.reason.kind === 'completed';
    // 原因可能在 reason.message，也可能在 reason.error.message（比如没配模型的 key：code 是 MISSING_CREDENTIAL）
    const r = e.reason || {}, msg = r.message || (r.error && r.error.message) || '', code = r.error && r.error.code;
    const error = code === 'MISSING_CREDENTIAL'
      ? tr('cli.post.dshKey')
      : tr('cli.post.dshEnd', { why: [r.kind, msg].filter(Boolean).join(tr('cli.post.colon')) });
    return { final: String(e.text || ''), session: e.sessionId || '', ...(ok ? {} : { error, failure: classifyFailure({ ...r, ...r.error, code: code || r.kind, message: msg }) }) };
  }
  if (e.type === 'error') return { error: String(e.message || e.error?.message || e.error || tr('cli.post.error')),
    failure: classifyFailure({ ...e.error, message: e.message || e.error?.message || e.error }) };
  return null;
}

/* ---------- Antigravity 命令行 agy ---------- */
// 2026-05 出的官方命令行，和桌面应用共用登录，不用开应用。`agy -p= --input-format stream-json --output-format stream-json`：
// 正文从标准输入给一行 {"event":"user","message":{"content":"…"}}，输出一行一个事件，result 里是 conversation_id、status、response、usage。
// 要人批准的操作在这种模式下不会停下来等，而是跳过（soft-deny），说明打在错误输出里；退出码照样是 0，所以要看 status 和错误输出。
// 对话存在 ~/.gemini/antigravity-cli/conversations/，概况在 conversation_summaries.db；默认不显示在桌面应用里。
export const agyCliHome = () => process.env.PIGEON_AGY_CLI_HOME || path.join(HOME, '.gemini', 'antigravity-cli');
// mode：accept-edits 能直接改文件、plan 只出方案、auto；空串用它自己的默认
export const AGY_CLI_MODES = ['accept-edits', 'auto', 'plan'];
// timeoutMin：0 是不限，等它这一轮做完（agy 自己的默认也是不限）
export function agyCliArgs({ session = '', model = '', mode = '', timeoutMin = 0 } = {}) {
  return ['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json',
    ...(model ? ['--model', model] : []), ...(session ? ['--conversation', session] : []), ...(mode ? ['--mode', mode] : []),
    '--print-timeout', Number(timeoutMin) > 0 ? `${Math.max(1, Math.round(timeoutMin))}m` : '0'];
}
// 一步在做什么，写成一句给人看的话（任务上的“正在”）。工具名照 agy 的叫法；不认识的照原样
export const AGY_TOOL: Record<string, string> = { read_file: tr('cli.post.read'), view_file: tr('cli.post.read'), list_dir: tr('cli.post.list'), write_file: tr('cli.post.write'), write_to_file: tr('cli.post.write'), edit_file: tr('cli.post.edit'), replace_file_content: tr('cli.post.edit'), multi_replace_file_content: tr('cli.post.edit'),
  run_command: tr('cli.post.run'), grep_search: tr('cli.post.search'), find_by_name: tr('cli.post.find'), search_web: tr('cli.post.web'), read_url_content: tr('cli.post.url'), generate_image: tr('cli.post.image') };
export function agyStepText(p?: AgyPacket | null) {
  if (!p || p.state !== 'ACTIVE') return '';
  if (p.step_type === 'tool') {
    const t = p.tool_name || (p.tool_info && p.tool_info.name) || '', arg = (p.tool_info && p.tool_info.parameters) || {};
    const target = arg.Path || arg.AbsolutePath || arg.TargetFile || arg.DirectoryPath || arg.CommandLine || arg.Query || arg.Url || '';
    const short = String(target).split('/').filter(Boolean).slice(-2).join('/');
    return `${AGY_TOOL[t] || t}${short ? ' ' + short.slice(0, 80) : ''}`;
  }
  if (p.step_type === 'agent_response' || p.step_type === 'planner_response') return tr('cli.post.think');
  return '';
}
export const agyCliInput: (text: unknown) => string = text => JSON.stringify({ event: 'user', message: { content: String(text) } }) + '\n';
// agy 没有明确说明思考、缓存是否已包含在其他分项里。只认回执的总数，不自行拼总量。
function agyTotal(u?: AgyUsage): number | null {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return null;
  const total = u.total_tokens!;
  if (!Number.isSafeInteger(total) || total <= 0 || total > 0xffffffff) return null;
  const fields = ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens'];
  for (const k of fields) {
    if (Object.hasOwn(u, k) && (!Number.isSafeInteger(u[k]) || u[k]! < 0 || u[k]! > total)) return null;
  }
  // 分项只用来排除矛盾数据。即使完全不重叠，四项之和也不该小于总量。
  const io = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
  if (io > total || (fields.every(k => Object.hasOwn(u, k)) && io + u.thinking_tokens! + u.cache_read_tokens! < total)) return null;
  return total;
}

// 一行输出 → { conversation }、{ result: { status, response, error, totalTokens } }，别的不管
export function agyCliEvent(line: string): AgyCliEvent | null {
  let e: { event?: 'step_update' | 'result'; step_update?: AgyPacket; result?: AgyPacket }; try { e = JSON.parse(line); } catch { return null; }
  if (!e || typeof e !== 'object') return null;
  const p = e[e.event!] && typeof e[e.event!] === 'object' ? e[e.event!]! : {};
  if (e.event === 'step_update' && p.conversation_id) return { conversation: String(p.conversation_id), step: agyStepText(p) };
  if (e.event === 'result') return { result: { conversation: String(p.conversation_id || ''), status: String(p.status || ''), response: String(p.response || ''), error: p.error ? String(p.error.message || p.error) : '',
    ...(p.error || p.status !== 'SUCCESS' ? { failure: classifyFailure({ ...p, ...p.error, code: p.error?.code || p.status,
      message: p.error?.message || p.error || '' }) } : {}),
    totalTokens: p.status === 'SUCCESS'  && !p.error && typeof p.response === 'string' ? agyTotal(p.usage) : null } };
  return null;
}
// 错误输出里“没批准、跳过了”的说明
export const agyDenials: (stderr: unknown) => string[] = stderr => String(stderr || '').split('\n').map(s => s.trim())
  .filter(s => /permission denied|soft[- ]denied|not allowed|requires approval|approval (?:required|denied)|拒绝批准|拒絕核准|没有权限|沒有權限|权限不足|權限不足/i.test(s)).slice(0, 5);
// 命令行里的对话（概况库里读，只读）。workspace_uris 是 file:// 开头的目录
export function agyCliSessions({ limit = 15 } = {}): AgentSession[] {
  const db = path.join(agyCliHome(), 'conversation_summaries.db');
  if (!fs.existsSync(db)) return [];
  let rows: AgyRow[] = [];
  try {
    rows = JSON.parse(execFileSync('sqlite3', ['-readonly', '-json', `file:${encodeURI(db)}?immutable=1`,
      `SELECT conversation_id AS id, title, preview, status, workspace_uris AS ws, last_modified_time AS t FROM conversation_summaries WHERE nesting_depth = 0 ORDER BY last_modified_time DESC LIMIT ${Number(limit) || 15}`],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }) || '[]');
  } catch { return []; }
  return rows.map(r => {
    let ws: string[] = []; try { ws = JSON.parse(r.ws || '[]'); } catch { ws = String(r.ws || '').split(/[\s,]+/); }
    const cwd = (ws.find(u => /^file:\/\//.test(u)) || '').replace(/^file:\/\//, '');
    return { id: r.id!, agent: AGY, title: r.title || String(r.preview || '').split('\n')[0].slice(0, 40) || 'Antigravity 对话', cwd: decodeURIComponent(cwd), updated: Date.parse(r.t!) || 0, via: 'cli', ...(/RUNNING/.test(r.status || '') ? { state: 'run' } : {}) };
  });
}
// `agy models`：一行一个“id<Tab>名字 (档)”，同系列并成一个（和 agyModels 一样的形状）。应用没开时用它
export function agyCliModels(): AgyModels | null {
  const bin = agyCliBin();
  if (!bin) return null;
  let out = '';
  try { out = execFileSync(bin, ['models'], { env: receiverEnv(AGY), encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return null; }
  const fams = new Map<string, AgyModel>();
  for (const line of out.split('\n')) {
    const [id, name] = line.split('\t').map(s => (s || '').trim());
    if (!id || !name) continue;
    const m = /^(.*)-(low|medium|high|xhigh|max)$/.exec(id), lv = /\((Low|Medium|High|XHigh|Max)\)\s*$/i.exec(name);
    if (m && lv) {
      const f: AgyModel = fams.get(m[1]) || { id: m[1], name: name.replace(/\s*\([^)]*\)\s*$/, ''), efforts: [], tag: '' };
      f.efforts.push(m[2]); fams.set(m[1], f);
    } else fams.set(id, { id, name: name.replace(/\s*\((Low|Medium|High|XHigh)\)\s*$/i, ''), efforts: [], tag: '' });
  }
  const order = ['low', 'medium', 'high', 'xhigh', 'max'];
  const models = [...fams.values()].map(f => ({ ...f, efforts: f.efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }));
  if (!models.length) return null;
  const neon = models.find(x => x.id === 'gemini-4-neon');
  return { updated: Date.now(), default: neon ? { model: neon.id, effort: 'high' } : { model: models[0].id, effort: models[0].efforts.includes('high') ? 'high' : models[0].efforts[0] || '' }, models };
}

/* ---------- Antigravity ---------- */
// 它本机服务的地址和令牌：daemon 目录下最新的 hub_*.json，进程还活着才算
export function agyHub(): AgyHub | null {
  const dir = path.join(agyHome(), 'daemon');
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^hub_.*\.json$/.test(f)).map(f => path.join(dir, f)); } catch { return null; }
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8')) as { httpPort?: unknown; csrfToken?: unknown; pid?: number };
      if (!j.httpPort || !j.csrfToken) continue;
      if (j.pid && !pidAlive(j.pid)) continue;
      return { port: Number(j.httpPort), token: String(j.csrfToken), pid: j.pid || 0 };
    } catch {}
  }
  return null;
}
export const HINT_AGY = tr('cli.post.agyOpen');
const agyEnv: (hub: AgyHub) => NodeJS.ProcessEnv = hub => ({ ...receiverEnv(AGY), ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.port}`, ANTIGRAVITY_CSRF_TOKEN: hub.token });

// 调它本机服务的接口。用 curl，令牌经标准输入给（不出现在进程列表里）。读不到回 null
function agyRequest(hub: AgyHub, method: string, body: object) {
  const cfg = `header = "x-codeium-csrf-token: ${hub.token}"\nheader = "content-type: application/json"\n`;
  const args = ['-q', '--noproxy', '*', '-s', '-m', '15', '-X', 'POST', '-K', '-', '--data-binary', JSON.stringify(body),
    `http://127.0.0.1:${hub.port}/exa.language_server_pb.LanguageServerService/${method}`];
  return { cfg, args, options: { env: receiverEnv(AGY), encoding: 'utf8' as const, timeout: 20000 } };
}
export function agyRpc<T = unknown>(hub: AgyHub | null, method: string, body: object = {}): T | null {
  if (!hub) return null;
  const { cfg, args, options } = agyRequest(hub, method, body);
  const r = spawnSync('curl', args, { ...options, input: cfg });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// agentapi 的输出是一段 JSON：{ response: {...} } 或 { error: "…" }
function agentapi(hub: AgyHub, args: string[]): { ok: true; response: AgyApiResponse } | AgyError {
  const bin = agentapiBin();
  if (!bin) return { ok: false, error: tr('cli.post.agyApi') };
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 60000, env: agyEnv(hub), stdio: ['ignore', 'pipe', 'pipe'] });
  let j: { response?: AgyApiResponse; error?: string } | null = null; try { j = JSON.parse(r.stdout); } catch {}
  if (r.status === 0 && j && j.response) return { ok: true, response: j.response };
  const why = (j && j.error) || (r.error && r.error.message) || String(r.stderr || '').trim().split('\n').at(-1) || tr('cli.post.exitCode', { name: 'agentapi', code: r.status });
  return { ok: false, error: tr('cli.post.agyFail', { why: maskSecrets(why).text.slice(0, 200) }),
    ...(j?.error && { failure: classifyFailure(j.error) }) };
}
export function agyNew(hub: AgyHub, { prompt, model = '', title = '' }: { prompt: string; model?: string; title?: string }): { ok: true; id: string } | AgyError {
  const r = agentapi(hub, ['new-conversation', ...(model ? [`--model=${model}`] : []), ...(title ? [`--title=${title}`] : []), prompt]);
  if (!r.ok) return r;
  const id = r.response?.newConversation?.conversationId;
  return id ? { ok: true, id } : { ok: false, error: tr('cli.post.agyNoId') };
}
export function agySend(hub: AgyHub, id: string, content: string): { ok: true } | AgyError {
  const r = agentapi(hub, ['send-message', id, content]);
  return r.ok ? { ok: true } : r;
}

// 全部对话的概况：{ id, title, running, steps, updated }
type AgyList = { trajectorySummaries?: Record<string, AgySummary> };
function agySummaries(j: AgyList | null) {
  if (!j || !j.trajectorySummaries) return null;
  return Object.entries(j.trajectorySummaries).map(([id, s]) => ({
    id, title: s.annotations?.title || s.summary || 'Antigravity 对话', running: /RUNNING/.test(String(s.status || '')),
    ...(/^(?:CASCADE_RUN_STATUS_)?(?:FAILED|ERROR)$/.test(s.status!) &&
      { failure: classifyFailure(s.error || s.status) }),
    steps: Number(s.stepCount) || 0, updated: Date.parse(s.lastModifiedTime || s.createdTime || '') || 0,
  }));
}
export function agyList(hub: AgyHub | null) {
  return agySummaries(agyRpc<AgyList>(hub, 'GetAllCascadeTrajectories'));
}
function agySession(s: NonNullable<ReturnType<typeof agyList>>[number], wait: string): AgentSession {
  return { id: s.id, agent: AGY, title: s.title, cwd: '', updated: s.updated, via: 'app', ...(wait ? { state: 'wait', activity: 'waiting', detail: '等你在 Antigravity 里批准：' + wait } : s.running ? { state: 'run' } : {}) };
}
export function agySessions(hub: AgyHub | null, { limit = 15 } = {}): AgentSession[] {
  const l = agyList(hub);
  if (!l) return [];
  return l.sort((a, b) => b.updated - a.updated).slice(0, limit).map(s => {
    // 在跑的再看一眼是不是停着等你批准
    const wait = s.running ? agyWaiting(agySteps(hub, s.id)) : '';
    return agySession(s, wait);
  });
}

// MCP 同一连接还要处理 ping 和取消。仍按原顺序查最近 15 条，取消时终止正在等的 curl。
export async function agySessionsAsync(signal?: AbortSignal): Promise<AgentSession[]> {
  const hub = agyHub();
  if (!hub) return [];
  const request = <T,>(method: string, body: object = {}) => new Promise<T | null>(resolve => {
    if (signal?.aborted) return resolve(null);
    const { cfg, args, options } = agyRequest(hub, method, body);
    const child = execFile('curl', args, { ...options, signal }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
    child.stdin?.on('error', () => {}).end(cfg);
  });
  const list = agySummaries(await request<AgyList>('GetAllCascadeTrajectories'));
  const out: AgentSession[] = [];
  for (const s of (list || []).sort((a, b) => b.updated - a.updated).slice(0, 15)) {
    if (signal?.aborted) break;
    const steps = s.running ? await request<{ steps?: AgyStep[] }>('GetCascadeTrajectorySteps', { cascadeId: s.id }) : null;
    out.push(agySession(s, agyWaiting(steps?.steps || null)));
  }
  return out;
}
// 它能用的模型：GetAvailableModels。按它自己“推荐”的顺序，同一系列（groupedModels）的几档思考强度并成一个，
// 别的（Orchestrator、GPT-OSS）单列、不分档。default 是它自己的默认（defaultAgentModelId），拆成系列 + 强度
export function agyModels(hub: AgyHub | null): AgyModels | null {
  const j = agyRpc<{ response?: ModelResponse }>(hub, 'GetAvailableModels', {}), r = j && j.response;
  if (!r || !r.models) return null;
  const fams = r.groupedModels && typeof r.groupedModels === 'object' ? r.groupedModels : {};
  const levels: (f: string) => string[] = f => (fams[f].supportedThinkingLevels || []).map(t => t && t.thinkingSuffix).filter(Boolean) as string[];
  const famOf: (id: string) => string = id => Object.keys(fams).find(f => id.startsWith(f + '-') && levels(f).includes(id.slice(f.length + 1))) || '';
  const order = (Array.isArray(r.agentModelSorts) ? r.agentModelSorts : []).flatMap(s => (s.groups || []).flatMap(g => g.modelIds || []));
  const out: AgyModel[] = [], seen = new Set<string>();
  for (const id of order) {
    const f = famOf(id), key = f || id;
    if (seen.has(key)) continue;
    seen.add(key);
    const m = r.models[id] || {};
    if (f) out.push({ id: f, name: fams[f].displayName || f, efforts: levels(f), tag: m.tagTitle || '' });
    else if (r.models[id]) out.push({ id, name: String(m.displayName || id).replace(/\s*\((Low|Medium|High|XHigh)\)$/i, ''), efforts: [], tag: m.tagTitle || '' });
  }
  const def = String(r.defaultAgentModelId || ''), df = famOf(def);
  return { updated: Date.now(), default: df ? { model: df, effort: def.slice(df.length + 1) } : { model: def, effort: '' }, models: out };
}
// 上次读到的模型列表存一份：Antigravity 没开时界面和命令行照样有得选
export const agyModelsFile = () => path.join(pigeonDir(), 'models', 'antigravity.json');
export function agyModelsCached({ refresh = true } = {}): Partial<AgyModels> & { models: AgyModel[]; live: boolean; cli: boolean } {
  const fresh = refresh ? (agyModels(agyHub()) || agyCliModels()) : null;
  if (fresh && fresh.models.length) {
    try {
      waitIfStorageMovingSync();
      const dir = ensureDataDir(pigeonDir());
      const f = path.join(dir, 'models', 'antigravity.json');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      writeJsonAtomic(f, fresh);
    } catch (e) {
      process.stderr.write(`Pigeon 缓存 Antigravity 模型列表失败：${(e as Error)?.message || e}\n`);
    }
    return { ...fresh, live: true, cli: !!agyCliBin() };
  }
  const old = readJson(agyModelsFile(), null) as Partial<AgyModels> | null;
  return old && Array.isArray(old.models) ? { ...old as Partial<AgyModels> & Pick<AgyModels, 'models'>, live: false, cli: !!agyCliBin() } : { updated: 0, default: { model: '', effort: '' }, models: [], live: false, cli: !!agyCliBin() };
}
// 模型系列 + 思考强度 → agentapi 认的 id（gemini-4-neon + high → gemini-4-neon-high）；已经是完整 id 或老档位的原样用
export function agySlug(model: unknown, effort?: unknown, list: AgyModel[] = []) {
  const m = String(model || '').trim(), e = String(effort || '').trim();
  if (!m) return '';
  const fam = list.find(x => x.id === m);
  if (fam && fam.efforts.length) return `${m}-${e && fam.efforts.includes(e) ? e : fam.efforts.includes('high') ? 'high' : fam.efforts.at(-1)}`;
  return e && !fam ? `${m}-${e}` : m;
}

export const agySteps = (hub: AgyHub | null, id: string) => (agyRpc<{ steps?: AgyStep[] }>(hub, 'GetCascadeTrajectorySteps', { cascadeId: id }) || {}).steps || null;
// 停下来等用户批准的那一步（比如读工作区外的文件）：回一句说明，没有就是空串
export function agyWaiting(steps: AgyStep[] | null, from = 0) {
  const s = (steps || []).slice(from).find(x => /WAITING/.test(String(x.status || '')) && x.requestedInteraction);
  if (!s) return '';
  const p = s.requestedInteraction!.permission || {}, r = p.resource || {};
  return [p.actionDescription || r.action || tr('cli.post.action'), r.target].filter(Boolean).join(tr('cli.post.colon'));
}
// 从第 from 步起，模型最后一段非空的回复
export function agyAnswer(steps: AgyStep[] | null, from = 0) {
  return (steps || []).slice(from).filter(s => /PLANNER_RESPONSE/.test(String(s.type || '')))
    .map(s => String(s.plannerResponse?.modifiedResponse || s.plannerResponse?.response || '')).filter(x => x.trim()).at(-1) || '';
}
