import { windows, findCommand, mcpArgs } from './windows.mjs';
// 添加、移除 agent：按 catalog.mjs 的描述，往它的配置里只加（只删）指向 Pigeon MCP 的那一项，每一次都记进台账。
// 命令行是 pigeon agents …，应用的 /api/agents* 也是调这些命令（见 docs/CONTRACT.md「接入 agent」）。
//
// “已添加”记在应用设置里：agents.<id>.added = { at, places, by }。能不能派活、能不能读别家的对话在 agents.<id>.mcp。
// 旧版首次读取时迁移已有的插件、接收端和 Pigeon 配置。仅安装 Claude CLI 不启用接收或插件。
import fs from 'node:fs';
import { dshRuntime } from './dsh-runtime.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { entryDir, pigeonDir, loadSettings, patchSettings, readJson, leadsFromSettings, claudeSenderAvailable, codexBin, receiverEnv } from './common.mjs';
import { CATALOG, OTHER, familyOf, canonId, isCustomId, customId, claudeDir, expand, tilde, entryValue, serverName, publicFamily, codexHomeDir } from './catalog.mjs';
import { jsonAdd, jsonRemove, jsonFind, tomlAdd, tomlRemove, tomlFind } from './cfgedit.mjs';
import { changesDir, configPreview, sha, withConfigPreviews, writeTracked, setLegacyFiles, listChanges } from './ledger.mjs';
import { t, catText } from './i18n.mjs';
import { mmxBin } from './minimax.mjs';
import { claudeCommand, claudeCodeStatus, claudeCodeError } from './claude.mjs';
import { mmxLogin } from './login.mjs';
import { acpReceiveOnly, acpStatus, acpRoute, acpEnabled, grokCliDiagnostic, grokAcpReadiness, grokAcpError, GROK_ACP_PLACE, GROK_ACP_PROVIDER } from './acp-agents.mjs';

import type { AgentAddition, AgentSettings, RawSettings } from './common.mjs';
import type { Family, Place, ServerEntry } from './catalog.mjs';
import type { JsonAddition } from './cfgedit.mjs';
import type { ChangeMetadata, ReadPreview, WriteTracked } from './ledger.mjs';
import type { ClaudeCommand, ClaudeStatus } from './claude.mjs';
import type { AcpHandshake } from './acp.mjs';
import type { AcpId } from './acp-agents.mjs';
import type { Command } from './windows.mjs';

export type McpPrefs = NonNullable<AgentSettings['mcp']>;
export type SeenClient = {
  at?: number; clientName?: string; clientVersion?: string; place?: string; from?: string; protocol?: string;
};
export type SeenClients = Record<string, SeenClient | undefined>;
type PluginRecord = { version?: unknown; installPath?: unknown };
type PluginHook = { type?: unknown; command?: unknown };
type PluginSettings = {
  enabledPlugins?: Record<string, unknown>;
  hooks?: Record<string, { hooks?: PluginHook[] }[]>;
};
type ConfigEntry = {
  type?: unknown; command?: unknown; args?: unknown[]; enabled?: unknown; disabled?: unknown; url?: unknown; serverUrl?: unknown;
};
export type PlaceStatus = {
  kind: Place['kind'];
  file?: string; fileExists?: boolean; present?: boolean; ours?: boolean; legacy?: boolean; identity?: string;
  disabled?: boolean | null; installed?: boolean; configured?: boolean; old?: boolean; error?: string; other?: boolean;
  detected?: boolean; available?: boolean; leadEnabled?: boolean;
};
export type ConnectionOptions = { places?: string[]; name?: string };
export type AddOptions = ConnectionOptions & { send?: string; read?: string; by?: string; preview?: unknown };
export type RemoveOptions = { places?: string[]; keepAdded?: boolean; by?: string; dropShell?: boolean };
export type ManualPlace = {
  id: string; label: string; how?: string; commands?: string[]; json?: string; toml?: string; command?: string;
};
type Selection = { ok: true; agent: string; name: string; custom?: true; files: Place[]; manual: ManualPlace[] };
type PlanError = { ok: false; error: string };
export type PlannedFile = { place: string; label: string; file: string; kind: Place['kind'] } & (
  | { error: string; before?: never; after?: never; exists?: never; already?: never; same?: never; restart?: never }
  | { error?: never; before: string | null; after: string; exists: boolean; already: boolean; same: boolean; restart: string }
);
type PlannedConnection = Omit<Selection, 'files'> & { files: PlannedFile[]; preview?: string };
export type ConnectionPlan = PlannedConnection | PlanError;
export type PlaceResult = { place: string; file: string } & (
  | { ok: true; changed: boolean; change: string; error?: never }
  | { ok: false; error: string; changed?: never; change?: never }
);
type ConnectionError = PlanError & {
  code?: 'invalid_preview' | 'preview_conflict'; agent?: string; results?: PlaceResult[]; settings?: false;
};
export type AddResult = ConnectionError | { ok: true; agent: string; results: PlaceResult[]; manual: ManualPlace[]; settings: true; error?: string };
export type RemoveResult = ConnectionError | { ok: boolean; agent: string; results: PlaceResult[]; error?: string };
type ConnectionPatch = { connect: { v: 1 }; agents: Record<string, { added: AgentAddition }> };
type ProbeResponse = {
  id?: unknown; result?: { serverInfo?: Record<string, unknown>; tools?: { name?: string }[]; instructions?: unknown };
};
export type ProbeResult = {
  ok: boolean; error?: string; claudeCode?: ClaudeStatus; login?: 'loggedOut'; disabled?: boolean | null;
  server?: Record<string, unknown> | null; tools?: (string | undefined)[]; who?: string; singleTurn?: true;
} & Partial<AcpHandshake>;
export type ConnectionList = Awaited<ReturnType<typeof list>>;
export type ListedAgent = ConnectionList['agents'][number] | ConnectionList['custom'][number];

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const wrapperPath = () => windows ? process.execPath : path.join(entryDir(), 'pigeon-mcp');
export const seenFile = () => path.join(pigeonDir(), 'mcp-seen.json');
const INSTALLED_SCRIPT = '/Applications/Pigeon.app/Contents/Resources/plugin/scripts/mcp.mjs';
export const SEND = ['ask', 'yes', 'no'];
export const READ = ['off', 'masked'];
export const PREFS0: Required<McpPrefs> = { send: 'ask', read: 'off' };

// agent 描述里给人看的话（位置的名字、怎么接、怎么生效、要你自己敲的命令）按界面语言取：词表的 agents.<id>.…，没有就用 catalog 的原文
export const placeLabel = (f: Family, p: Place) => catText(`agents.${f.id}.place.${p.id}`, p.label);
const placeHow = (f: Family, p: Place) => (p.how ? catText(`agents.${f.id}.place.${p.id}.how`, p.how) : '');
const placeRestart = (f: Family, p: Place) => (p.restart ? catText(`agents.${f.id}.place.${p.id}.restart`, p.restart) : '');
// <入口> 换成入口脚本的路径后就没有要翻的字了；还带着中文占位的那几条（cmd<序号>）按语言取
const placeCmd = (f: Family, p: Place, c: string, i: number, wrapper: string) => (c.includes('<入口>') ? c.replace('<入口>', wrapper) : /[\u4e00-\u9fff]/.test(c) ? catText(`agents.${f.id}.place.${p.id}.cmd${i}`, c) : c);
const localFamily: (f: Family) => ReturnType<typeof publicFamily> = f => {
  const pf = publicFamily(f);
  return { ...pf, blurb: catText(`agents.${f.id}.blurb`, f.blurb), places: pf.places.map((x, i) => {
    const p = f.places[i];
    return { ...x, label: placeLabel(f, p), ...(x.how ? { how: placeHow(f, p) } : {}), ...(x.restart ? { restart: placeRestart(f, p) } : {}) };
  }) };
};

// 旧备份可能在哪些历史配置文件旁边，加上 Codex 的 hooks.json。
setLegacyFiles(() => [
  ...CATALOG.flatMap(f => f.places.filter(p => p.file && !p.privateConfig).map(p => expand(p.file!))),
  path.join(codexHomeDir(), 'hooks.json'),
]);

/* ---------- 检测装没装 ---------- */
const exists: (p: string) => boolean = p => { try { fs.accessSync(p); return true; } catch { return false; } };
// PIGEON_BIN_DIRS、PIGEON_APPS_DIRS：测试时把检测引到临时目录
const binDirs = () => (process.env.PIGEON_BIN_DIRS != null ? process.env.PIGEON_BIN_DIRS.split(path.delimiter).filter(Boolean) : [...(process.env.PATH || '').split(path.delimiter).filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), 'bin')]);
const appDirs = () => process.env.PIGEON_APPS_DIRS?.split(path.delimiter).filter(d => path.isAbsolute(d)) ?? ['/Applications', path.join(os.homedir(), 'Applications')];
const firstExecutable: (files: (string | undefined)[]) => string = files => files.find(file => file && path.isAbsolute(file) && executable(file)) || '';
const onPath: (name: string) => string[] = name => (process.env.PIGEON_BIN_DIRS ?? process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, name));
// agents.mjs 的实际收件入口也用这几处查找。目录有 X_OK 只表示能进入，不能作为命令。
const dshCli = 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const dshFile = () => firstExecutable([process.env.PIGEON_DSH_BIN, ...appDirs().map(d => path.join(d, dshCli)), ...onPath('dsh')]);
// npm 版在 Windows 上没有 exe，要用 Node 跑它的脚本，所以启动用 dshCommand，显示和查版本用 dshBin。
export const dshCommand = (): Command | null => {
  if (windows) return findCommand('dsh');
  const command = dshFile();
  return command ? { command, args: [] } : null;
};
export const dshBin = () => {
  const found = dshCommand();
  return found ? found.args[0] || found.command : '';
};
export const agyHome = () => process.env.PIGEON_AGY_HOME || expand('~/.gemini/antigravity');
export const agentapiBin = () => windows ? '' : firstExecutable([process.env.PIGEON_AGY_AGENTAPI || path.join(agyHome(), 'bin', 'agentapi')]);
export const agyCliBin = () => windows ? findCommand('agy')?.command || '' : firstExecutable(process.env.PIGEON_AGY_BIN !== undefined ? [process.env.PIGEON_AGY_BIN]
  : [...(process.env.PIGEON_BIN_DIRS == null ? [expand('~/.local/bin/agy')] : []), ...onPath('agy')]);
function hasBin(name: string) {
  if (name === 'dsh') return !!dshBin();
  if (name === 'agy') return !!agyCliBin();
  if (name === 'codex') return !!codexBin();
  if (windows) return !!findCommand(name);
  return !!firstExecutable(binDirs().map(d => path.join(d, name)));
}
export function receiverStatus(id: string, via?: unknown): { receiverAvailable: boolean; receiverError?: string; receiverCli?: boolean } {
  if (id === 'codex') return { receiverAvailable: !!codexBin() };
  if (id === 'deepseek') {
    const bin = dshBin(), { error } = dshRuntime(bin);
    return { receiverAvailable: !!bin && !error, ...(error ? { receiverError: error } : {}) };
  }
  const cli = !!agyCliBin(), app = !!agentapiBin();
  // receiverCli：首单验证只认命令行，界面不用等 agy models 读完就能判断
  return { receiverAvailable: windows || via === 'cli' ? cli : via === 'app' ? app : cli || app, receiverCli: cli };
}
function nonemptyFile(file: string) {
  try { const stat = fs.statSync(file); return stat.isFile() && stat.size > 0; } catch { return false; }
}
function installedApp(dir: string, app: string) {
  const contents = path.join(dir, app, 'Contents');
  if (app === 'ChatGPT.app' || app === 'Codex.app') {
    if (executable(path.join(contents, 'Resources/codex-cli/bin/codex'))) return true;
    if (app === 'ChatGPT.app') return nonemptyFile(path.join(contents, 'Frameworks/Codex Framework.framework/Codex Framework'));
  }
  if (app === 'DeepSeek Harness.app' && executable(path.join(contents, 'Resources/runtime/cli/bin/dsh'))) return true;
  return nonemptyFile(path.join(contents, 'Info.plist')) || executable(path.join(contents, 'MacOS', app.slice(0, -4)));
}

// 只看安装登记和明确的 hook，不能把 Claude 本身、其他插件或任意字符串当成 Pigeon。
function claudePluginStatus(): PlaceStatus & { installed: boolean; disabled: boolean } {
  const root = claudeDir();
  const read: (file: string) => unknown = file => readJson(path.join(root, file), {}) || {};
  const registry = read('plugins/installed_plugins.json') as { plugins?: Record<string, PluginRecord | PluginRecord[]> };
  const settings = [read('settings.json'), read('settings.local.json')] as PluginSettings[];
  const pigeon: (key: string) => boolean = key => /^pigeon(?:@[^@\s]+)?$/.test(key);
  const nonblank: (value: unknown) => string | false = value => typeof value === 'string' && value.trim();
  const registered = Object.entries(registry.plugins ?? registry as Record<string, PluginRecord | PluginRecord[]>).some(([key, value]) => pigeon(key) &&
    [value].flat().some(item => nonblank(item?.version) || nonblank(item?.installPath)));
  const disabled = settings.some(s => Object.entries(s.enabledPlugins || {}).some(([k, v]) => pigeon(k) && v === false));
  const forward: (h: PluginHook) => boolean = h => h?.type === 'command' && typeof h.command === 'string' &&
    /(?:\/pigeon(?:\.app)?(?:\/[^\n]*)?|\$\{CLAUDE_PLUGIN_ROOT\})\/scripts\/forward\.sh(?:["'\s]|$)/i.test(h.command);
  const hook = settings.some(s => Object.values(s.hooks || {}).some(groups => Array.isArray(groups) &&
    groups.some(g => Array.isArray(g?.hooks) && g.hooks.some(forward))));
  return { kind: 'manual', installed: registered || hook, disabled };
}
const grokDiagnosticText = {
  unified: '发现 Grok Build 2.x 的安装布局。新版本机 ACP 需要单独启用。',
  legacy: '发现旧版 Grok CLI（xai-grok-shell）。Cursor ACP 接活仍需要旧版 cursor-agent。',
  unverified: '发现 Grok 或 Cursor CLI 候选，来源未确认。Cursor ACP 接活需要可识别的旧版 cursor-agent。',
};
const grokDiagnosticLabel: (kind: string) => string = kind => catText(`cli.acp.cursor.${kind}`, grokDiagnosticText[kind as keyof typeof grokDiagnosticText]);

export function detect(f: Family, mmx: string | false = f.id === 'minimax' && mmxBin(), claude: ClaudeCommand | boolean | null = f.id === 'claude' && claudeCommand(),
  plugin: PlaceStatus | false = f.id === 'claude' && claudePluginStatus()) {
  const d = f.detect || {}, why = [];
  const apps = windows ? [] : appDirs();
  for (const a of d.apps || []) {
    if (!apps.some(dir => f.receive === 'acp' || f.receive === 'none' ? exists(path.join(dir, a)) : installedApp(dir, a))) continue;
    why.push(a);
    if (f.id === 'cursor' && (a === 'Cursor.app' || a === 'Cursor Nightly.app') && apps.some(dir =>
      executable(path.join(dir, a, 'Contents/Resources/app/bin/grok-build')))) {
      why.push(`${a} · Grok Build`);
    }
  }
  for (const b of d.bins || []) if (b === 'mmx' ? mmx : b === 'claude' ? claude : hasBin(b)) why.push(t('cli.agents.detect.bin', { bin: b }));
  // 配置目录可由别的工具预建。仅用于推荐的编辑器还可凭具体配置文件发现。
  if ((plugin as PlaceStatus)?.installed) why.push('Claude Code · Pigeon');
  if (f.id === 'antigravity' && agentapiBin()) why.push(t('cli.agents.detect.bin', { bin: 'agentapi' }));
  const files = f.receive === 'none' || f.receive === 'acp' ? f.places.filter(p => p.file).map(p => p.file!) : [];
  for (const p of new Set([...(d.files || []), ...files])) if (nonemptyFile(expand(p))) why.push(tilde(expand(p)));
  return { found: why.length > 0, why };
}

/* ---------- 入口脚本 ---------- */
// 应用会先写好（指向“应用程序”里那份 mcp.mjs）。命令行单独用时没有就自己写一份
export function ensureWrapper() {
  const w = wrapperPath();
  if (exists(w)) return w;
  // 从 Claude Code 的插件缓存里跑时，那份路径插件一更新就变，改用“应用程序”里的；别的情况用自己这份
  const own = path.resolve(HERE, '..', 'mcp.mjs');
  const script = process.env.PIGEON_MCP_SCRIPT || (own.includes('/.claude/plugins/') && exists(INSTALLED_SCRIPT) ? INSTALLED_SCRIPT : own);
  const q: (s: string) => string = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const node = process.execPath;
  const text = `#!/bin/sh
# Pigeon MCP 入口：由 Pigeon 维护，移动应用位置后会自动更新路径。
export PATH=${q(path.dirname(node))}':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin':"\${PATH:-}"
NODE=${q(node)}
[ -x "$NODE" ] || NODE="$(command -v node 2>/dev/null || true)"
SCRIPT=${q(script)}
[ -f "$SCRIPT" ] || SCRIPT=${q(INSTALLED_SCRIPT)}
exec "$NODE" "$SCRIPT" "$@"
`;
  fs.mkdirSync(path.dirname(w), { recursive: true });
  fs.writeFileSync(w, text, { mode: 0o755 });
  return w;
}

/* ---------- 一个位置现在的样子 ---------- */
const readText: (f: string) => string | null = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
function findIn(place: Place, text: string | null): { present: boolean; value?: ConfigEntry | null } {
  if (place.kind === 'json') { const r = jsonFind(text, place.container!, serverName); return { present: r.present, value: r.value as ConfigEntry | null | undefined }; }
  if (place.kind === 'toml') {
    const r = tomlFind(text, place.table!);
    if (r.other) throw Object.assign(new Error(t('cli.agents.err.tomlOther', { table: place.table!.join('.') })), { other: true });
    return { present: r.present, value: r.values };
  }
  return { present: false };
}
// present 仅表示同名项存在。配置检查不启动配置里的命令，也不推断客户端是否真的连过。
function executable(file: string) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}
// Kilo 把 stdio 的程序与参数放在同一个数组里。
function stdioEntry(v: ConfigEntry | null | undefined, place: Place): ConfigEntry | null | undefined {
  if (!place.commandArray || v?.type !== 'local' || !Array.isArray(v.command)) return v;
  const [command, ...args] = v.command;
  return { ...v, type: 'stdio', command, args };
}
// Windows 的 node.exe 可被其他服务共用，删除或更新前也要核对脚本路径。
const ourEntry: (v?: ConfigEntry | null) => boolean = v => v?.command === wrapperPath() && (!windows || (Array.isArray(v.args) && v.args[0] === mcpArgs()[0]));
const entryDisabled: (v?: ConfigEntry | null) => boolean = v => (v?.enabled !== undefined && v.enabled !== true) || (v?.disabled !== undefined && v.disabled !== false);
const copilotDisabled = () => catText('cli.agents.err.copilotMcpDisabled', 'Copilot CLI 已停用 pigeon。请在 Copilot CLI 中检查 MCP 设置。');
const copilotConfigError = () => catText('cli.agents.err.copilotMcpConfig',
  'Copilot CLI 的 pigeon 入口缺失或配置不匹配。请检查 mcp-config.json。');

// 台账会跟随配置文件的链接。两个路径指向同一文件时，不能把用户设置当成 MCP 配置预览或改写。
function checkCopilotFile(file: string) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || (st.isFile() && st.nlink === 1)) return;
  const target = fs.statSync(file, { throwIfNoEntry: false });
  const settings = fs.statSync(expand('$COPILOT_HOME/settings.json'), { throwIfNoEntry: false });
  if (!target?.isFile() || (settings && target.dev === settings.dev && target.ino === settings.ino))
    throw new Error(copilotConfigError());
}

// Copilot CLI 1.0.129 的 mcp disable 只改用户级 settings.json。只取顶层名单，
// 不把其他设置、解析错误（可能包含私有键名）或文件内容放进状态、预览和台账。
function copilotCliBlock(): { disabled: boolean | null; error?: string } | null {
  const file = expand('$COPILOT_HOME/settings.json');
  const unknown = () => ({ disabled: null, error: catText('cli.agents.err.copilotSettings',
    '无法确认 Copilot CLI 是否启用了 pigeon。请检查 settings.json 的内容和读取权限。') });
  let fd;
  try {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st) return null;
    if (!st.isFile() || st.size > 1024 * 1024) return unknown();
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const current = fs.fstatSync(fd);
    if (!current.isFile() || current.dev !== st.dev || current.ino !== st.ino) return unknown();
    const bytes = Buffer.alloc(st.size + 1);
    if (fs.readSync(fd, bytes) !== st.size) return unknown();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, st.size));
    if (!text.trim()) return unknown();
    const { present, value } = jsonFind(text, [], 'disabledMcpServers');
    if (!present) return null;
    if (!Array.isArray(value) || !value.every(name => typeof name === 'string')) return unknown();
    return value.includes(serverName) ? { disabled: true } : null;
  } catch {
    return unknown();
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function placeStatus(f: Family, place: Place): PlaceStatus {
  if (f.id === 'claude' && place.id === 'plugin') return claudePluginStatus();
  if (place.kind === 'manual') return { kind: 'manual' };
  const file = expand(place.file!);
  const cli = f.id === 'copilot' && place.id === 'cli-mcp';
  try {
    if (cli) checkCopilotFile(file);
    const text = readText(file);
    const r = findIn(place, text);
    const v = stdioEntry(r.value, place) || {};
    const args = Array.isArray(v.args) ? v.args.slice(mcpArgs().length) : [];
    const ours = r.present && ourEntry(v);
    const ci = args.indexOf('--client'), pi = args.indexOf('--place');
    const identity = ci >= 0 && args[ci + 1] === f.id ? f.id : '';
    const disabled = entryDisabled(v);
    const matches = ours && !v.url && !v.serverUrl &&
      (v.type === undefined || v.type === 'stdio') && args.length === 4 && !!identity &&
      ((ci === 0 && pi === 2) || (ci === 2 && pi === 0)) && args[pi + 1] === place.id;
    const block = cli && matches && !disabled ? copilotCliBlock() : null;
    const configured = matches && !disabled && !block && executable(v.command as string);
    const legacy = typeof v.command === 'string' && path.isAbsolute(v.command) && path.basename(v.command) === 'pigeon-mcp' &&
      !!identity && args.length === 2 && ci === 0;
    return { kind: place.kind, file: tilde(file), fileExists: text != null, present: r.present, ours, ...(legacy ? { legacy } : {}),
      identity: cli && !matches && !legacy ? '' : identity, disabled, ...block, configured, old: r.present && pi < 0 };
  } catch (e) {
    return { kind: place.kind, file: tilde(file), configured: false, error: t('cli.agents.fileError', { file: tilde(file), error: (e as Error).message || e }), ...((e as { other?: boolean }).other ? { other: true } : {}) };
  }
}

/* ---------- 改之前看一眼：会改哪个文件、加哪几行 ---------- */
function editFor(place: Place, text: string | null, value: ServerEntry): Omit<JsonAddition, 'createdContainer'> & { createdContainer?: boolean } {
  // 计划预览和实际落盘各检查一次。只接管指向当前 Pigeon 入口的配置，不能覆盖同名的自定义服务。
  const current = findIn(place, text);
  if (current.present && !ourEntry(stdioEntry(current.value, place))) throw new Error(t('cli.agents.err.foreign'));
  if (place.commandArray && entryDisabled(current.value)) throw new Error(t('cli.agents.err.foreign'));
  if (place.id === 'cli-mcp') {
    // 不重写用户明确停用的入口。预览后停用也会让确认失效，移除和还原不受此检查限制。
    if (entryDisabled(current.value)) throw new Error(copilotDisabled());
    const block = copilotCliBlock();
    if (block) throw new Error(block.error || copilotDisabled());
  }
  if (place.kind === 'json') {
    return jsonAdd(text, place.container!, serverName, value);
  }
  return tomlAdd(text, place.table!, value);
}
// 同一家的编辑器和命令行独立安装。旧配置可能残留，推荐时只看对应的应用或可执行文件。
const copilotInstalled: (p: Place) => boolean = p => p.detect?.bins?.some(hasBin) ||
  !!p.detect?.apps?.some(app => appDirs().some(dir => installedApp(dir, app)));
const vscodeAlias: (id: unknown) => boolean = id => String(id).trim().toLowerCase() === 'vscode';
const pickPlaces = (f: Family, want?: string[]) => {
  const files = f.places.filter(p => p.kind !== 'manual');
  if (!want || !want.length) return files.filter(p => !p.optional);
  return files.filter(p => want.includes(p.id));
};

// 自己接（别的客户端、DSH）时要加的那几行
export function snippets(id: string, wrapper = wrapperPath(), place = '') {
  const args = [...mcpArgs(), '--client', id, ...(place ? ['--place', place] : [])];
  const v = { command: wrapper, args };
  return {
    json: JSON.stringify({ mcpServers: { [serverName]: v } }, null, 2),
    toml: `[mcp_servers.${serverName}]\ncommand = ${JSON.stringify(wrapper)}\nargs = [${args.map(a => JSON.stringify(a)).join(', ')}]\n`,
    command: windows ? ['&', wrapper, ...args].map((s, i) => i ? "'" + s.replaceAll("'", "''") + "'" : s).join(' ') : `${wrapper} ${args.join(' ')}`,
  };
}

function planSelection(id0: string, { places, name }: ConnectionOptions): Selection | PlanError {
  const wrapper = wrapperPath();
  if (id0 === OTHER.id || isCustomId(id0)) {
    const id = isCustomId(id0) ? id0 : customId(name);
    if (!id) return { ok: false, error: t('cli.agents.err.needName') };
    return { ok: true, agent: id, custom: true, name: String(name || id.slice(2)), files: [], manual: [{ id: 'manual', label: t('cli.agents.manualOther'), ...snippets(id, wrapper) }] };
  }
  const id = canonId(id0), f = familyOf(id);
  if (!f) return { ok: false, error: t('cli.agents.err.unknown', { id: id0 }) };
  if (id === 'cline' && !places?.length && acpStatus(null, id)!.available) places = ['cli-config'];
  if (id === 'copilot' && !places?.length) {
    const preferred = vscodeAlias(id0) ? 'config' : f.places.find(copilotInstalled)?.id;
    if (!preferred) return { ok: false, error: catText('cli.agents.err.copilotPlace',
      '未检测到 VS Code 或 Copilot CLI。请用 --places config 选择 VS Code，或用 --places cli-mcp 选择 Copilot CLI。') };
    places = [preferred];
  }
  if (places?.length && places.some(key => !f.places.some(p => p.id === key)))
    return { ok: false, error: t('cli.agents.err.place') };
  if (id === 'cursor' && places?.includes(GROK_ACP_PLACE) && places.length !== 1)
    return { ok: false, error: grokAcpError('chooseOne') };
  const manual: ManualPlace[] = [];
  for (const p of f.places.filter(p => p.kind === 'manual' &&
    (places?.length ? places.includes(p.id) : !p.optional || p.id === 'mcp'))) {
    manual.push({ id: p.id, label: placeLabel(f, p), how: placeHow(f, p), commands: (p.commands || []).map((c, i) => placeCmd(f, p, c, i, wrapper)) });
  }
  return { ok: true, agent: id, name: f.name, files: pickPlaces(f, places), manual };
}

function renderPlan(selection: Selection, places?: string[], read?: ReadPreview, wrapper?: string): PlannedConnection;
function renderPlan(selection: Selection | PlanError, places?: string[], read?: ReadPreview, wrapper?: string): ConnectionPlan;

function renderPlan(selection: Selection | PlanError, places?: string[], read = configPreview, wrapper = wrapperPath()): ConnectionPlan {
  if (!selection.ok) return selection;
  const f = familyOf(selection.agent), revisions: [string, string, string][] = [];
  const files = selection.files.map<PlannedFile>(p => {
    const file = expand(p.file!);
    try {
      if (p.id === 'cli-mcp') checkCopilotFile(file);
      const { text: before, revision } = read(file);
      const { present } = findIn(p, before);
      const value = entryValue(f!, p, wrapper);
      const r = editFor(p, before, value);
      revisions.push([p.id, revision, sha(r.text)]);
      const visible = p.privateConfig ? { before: null, after: jsonAdd(null, p.container!, serverName, value).text } : { before, after: r.text };
      return { place: p.id, label: placeLabel(f!, p), file: tilde(file), kind: p.kind, ...visible, exists: before != null,
        already: present, same: before === r.text, restart: placeRestart(f!, p) };
    } catch (e) {
      return { place: p.id, label: placeLabel(f!, p), file: tilde(file), kind: p.kind, error: (e as Error).message || String(e) };
    }
  });
  if (files.some(file => file.error)) return { ...selection, files };

  // 只返回一个不透明摘要。选择、实际配置版本和拟写入的内容共同绑定到这份预览。
  const manual = selection.manual.map(({ id, commands, json, toml, command }) => [id, commands, json, toml, command]);
  const preview = sha(JSON.stringify([1, selection.agent, selection.name, [...new Set(places || [])].sort(), revisions, manual]));
  return { ...selection, files, preview };
}

export function plan(id0: string, { places, name }: ConnectionOptions = {}) {
  return renderPlan(planSelection(id0, { places, name }), places);
}

/* ---------- 添加、移除 ---------- */
async function patchAgent(id: string, fn: (agent: AgentSettings, settings: RawSettings) => void) {
  return patchSettings(s => {
    s.agents = s.agents && typeof s.agents === 'object' ? s.agents : {};
    s.agents[id] = s.agents[id] && typeof s.agents[id] === 'object' ? s.agents[id] : {};
    fn(s.agents[id]!, s);
  });
}
export const cleanPrefs: (o?: { send?: string; read?: string } | null) => McpPrefs = o => ({ ...(SEND.includes(o?.send!) ? { send: o!.send as McpPrefs['send'] } : {}), ...(READ.includes(o?.read!) ? { read: o!.read as McpPrefs['read'] } : {}) });
const stalePreview = (): ConnectionError => ({
  ok: false, code: 'preview_conflict',
  error: catText('cli.agents.err.previewChanged', '配置或接入位置已变化。请重新预览并确认。'),
});

export async function add(id0: string, { places, name, send, read, by = 'cli', preview }: AddOptions = {}): Promise<AddResult> {
  const guarded = preview !== undefined;
  if (guarded && (typeof preview !== 'string' || preview.length !== 64 || !/^[0-9a-f]{64}$/.test(preview))) {
    return { ok: false, code: 'invalid_preview', error: catText('cli.agents.err.previewInvalid', '预览标记无效。请重新预览。') };
  }
  const selection = planSelection(id0, { places, name });
  if (!selection.ok) return guarded ? stalePreview() : selection;
  const id = selection.agent, f = familyOf(id), results: PlaceResult[] = [];
  const chooseGrok = selection.manual.some(p => p.id === GROK_ACP_PLACE);
  const chooseCursor = id === 'cursor' && selection.manual.some(p => p.id === 'acp');
  const textOnly = f?.receive === 'text';
  const manualReceiver = !selection.files.length && (chooseGrok || selection.manual.some(p => p.id === 'acp' || p.id === 'cli'));
  let confirmed = false;
  const configure = (read: ReadPreview, write: WriteTracked, recheck?: () => void): ConnectionError | void => {
    const plannedWrapper = wrapperPath();
    const p0 = renderPlan(selection, places, read, plannedWrapper);
    if (guarded && p0.preview !== preview) return stalePreview();
    confirmed = true;
    if (chooseGrok) {
      const { error } = grokAcpReadiness();
      if (error) return { ok: false, agent: id, error };
    }
    if (p0.custom || textOnly || manualReceiver) return;
    const blocked = p0.files.find(fp => fp.place === 'cli-mcp' && fp.error);
    if (blocked) return { ok: false, agent: id, results, error: blocked.error! };
    const wrapper = ensureWrapper();
    if (guarded && wrapper !== plannedWrapper) return stalePreview();
    recheck?.();
    for (const fp of p0.files) {
      if (fp.error) { results.push({ place: fp.place, file: fp.file, ok: false, error: fp.error }); continue; }
      const p = f!.places.find(x => x.id === fp.place)!, value = entryValue(f!, p, wrapper);
      try {
        const meta: ChangeMetadata = {
          agent: id, place: p.id, op: 'add', effect: 'add', kind: p.kind, container: p.container, table: p.table, name: serverName, value,
          why: t('cli.changes.why.add', { name: f!.name, label: placeLabel(f!, p) }),
        };
        const { changed, entry } = write(expand(p.file!), meta, text => {
          const r = editFor(p, text, value);
          // 更新旧入口只补了位置参数。回滚时不能把原有服务连同之后的手工设置整段删掉。
          if (r.replaced) { meta.op = 'edit'; meta.effect = ''; }
          meta.created = { file: !!r.createdFile, container: !!r.createdContainer, levels: r.createdLevels || 0,
            // 原来的 TOML 最后没有换行：加的时候补了一个，去掉时再拿掉
            ...(p.kind === 'toml' && text && !text.endsWith('\n') ? { noEol: true } : {}) };
          return r.text;
        });
        results.push({ place: p.id, file: fp.file, ok: true, changed, change: entry?.id || '' });
      } catch (e) {
        if (guarded && (e as NodeJS.ErrnoException).code === 'PIGEON_CONFIG_CHANGED') return { ...stalePreview(), agent: id, results };
        results.push({ place: p.id, file: fp.file, ok: false, error: (e as Error).message || String(e) });
        if (guarded) return { ok: false, agent: id, results, error: results.at(-1)!.error! };
      }
    }
  };
  let failure: ConnectionError | void;
  if (guarded) {
    try { failure = withConfigPreviews(selection.files.map(p => expand(p.file!)), configure); }
    catch (e) {
      failure = !confirmed || (e as NodeJS.ErrnoException).code === 'PIGEON_CONFIG_CHANGED' ? stalePreview() : { ok: false, agent: id, results, error: (e as Error).message || String(e) };
    }
  } else {
    failure = configure(configPreview, writeTracked);
  }
  if (failure) return failure;
  const okPlaces = [...results.filter(r => r.ok).map(r => r.place), ...selection.manual.map(m => m.id === GROK_ACP_PLACE ? 'acp' : m.id)];
  const failed = results.filter(r => !r.ok);
  if (failed.length && !results.some(r => r.ok) && !selection.manual.length) return { ok: false, agent: id, results, error: failed.map(r => r.error).join(t('cli.agents.errSep')) };
  const saved = await patchAgent(id, a => {
    // 本来就添加了的（再接一个位置、重新加上）：留着原来的时间，位置合起来
    const previous = Array.isArray(a.added?.places) ? a.added.places : [];
    // 旧迁移会凭 ~/.claude 猜出 plugin。只补接 CLI 时不能把这笔猜测变成明确授权。
    const inherited = id === 'claude' && a.added?.by === 'migrated' && !a.added.changedAt && !claudePluginStatus().installed
      ? previous.filter(p => p !== 'plugin') : previous;
    const places = [...new Set([...inherited, ...okPlaces])];
    // 初次添加时间用于还原配置，不能因补接或重试被重置。位置实际变了才让旧验证过期。
    const provider = chooseGrok ? GROK_ACP_PROVIDER : chooseCursor ? undefined : a.added?.acpProvider;
    const changed = places.length !== previous.length || places.some(p => !previous.includes(p)) || results.some(r => r.changed) || provider !== a.added?.acpProvider;
    a.added = a.added ? { ...a.added, places, ...(a.added.by === 'migrated' ? { by } : {}), ...(changed ? { changedAt: Date.now() } : {}) }
      : { at: Date.now(), places, by };
    if (chooseGrok) a.added.acpProvider = provider;
    if (chooseCursor) delete a.added.acpProvider;
    if (selection.custom) { a.custom = true; a.name = selection.name; }
    if (textOnly || manualReceiver) return;
    const prefs = cleanPrefs({ send, read });
    if (Object.keys(prefs).length) a.mcp = { ...(a.mcp || {}), ...prefs };
  });
  if (!saved.ok) return { ok: false, agent: id, results, settings: false, error: saved.error || t('cli.agents.err.save') };
  return { ok: true, agent: id, results, manual: selection.manual, settings: true, ...(failed.length ? { error: failed.map(r => r.error).join(t('cli.agents.errSep')) } : {}) };
}

// 最近一次给这个文件加 pigeon 时，是不是 Pigeon 新建的容器、文件：移除时一并去掉，文件就和加之前一样
// 原来是个空白文件（比如 Antigravity 的 mcp_config.json 是 0 字节）：去掉后照原样写回那几个空白
function createdFlags(real: string, place: string) {
  const hit = listChanges({ limit: 300, includeNow: false }).find(e => e.real === real && e.op === 'add' && e.place === place);
  const c = hit?.created || {};
  let blank = null;
  if (c.file && hit!.before?.exists) { try { blank = fs.readFileSync(path.join(changesDir(), `${hit!.id}.before`), 'utf8'); } catch {} }
  return { dropEmptyContainer: c.levels ?? !!c.container, dropEmptyFile: !!c.file, blank, noEol: !!c.noEol };
}

// dropShell：去掉后只剩空壳（空的 TOML、{} 或只有一个空 mcpServers）就把文件删掉。设置 → 数据清理时用：
// 0.5.0 之前的版本新建的配置没记台账，不知道是不是 Pigeon 建的，只剩空壳就当是
const isShell = (p: Place, t: string | null) => {
  if (t == null) return true;
  if (!t.trim()) return true;
  if (p.kind !== 'json') return false;
  try { const j = JSON.parse(t) as Record<string, unknown>; const k = Object.keys(j); return !k.length || (k.length === 1 && k[0] === p.container![0] && j[k[0]] && typeof j[k[0]] === 'object' && !Object.keys(j[k[0]] as object).length); } catch { return false; }
};
export async function remove(id0: string, { places, keepAdded = false, by = 'cli', dropShell = false }: RemoveOptions = {}): Promise<RemoveResult> {
  const id = canonId(id0) || (isCustomId(id0) ? id0 : '');
  if (!id) return { ok: false, error: t('cli.agents.err.unknown', { id: id0 }) };
  const f = familyOf(id), results: PlaceResult[] = [];
  const requested = places?.length ? new Set(places) : vscodeAlias(id0) ? new Set(['config']) : null;
  if (f) {
    for (const p of f.places.filter(p => p.kind !== 'manual' && (!requested || requested.has(p.id)))) {
      const file = expand(p.file!);
      try {
        if (p.id === 'cli-mcp') checkCopilotFile(file);
        const { changed, entry } = writeTracked(file, {
          agent: id, place: p.id, op: 'remove', effect: 'remove', kind: p.kind, container: p.container, table: p.table, name: serverName,
          value: entryValue(f, p, wrapperPath()), why: t('cli.changes.why.remove', { name: f.name, label: placeLabel(f, p) }),
        }, (text, { real }) => {
          const current = findIn(p, text);
          if (!current.present || !ourEntry(stdioEntry(current.value, p))) return text;
          const cf = createdFlags(real, p.id);
          const flags = p.kind === 'json' ? { dropEmptyContainer: cf.dropEmptyContainer, dropEmptyFile: cf.dropEmptyFile } : { dropEmptyFile: cf.dropEmptyFile };
          const t = (p.kind === 'json' ? jsonRemove(text, p.container!, serverName, flags) : tomlRemove(text, p.table!, flags)).text;
          if (t === null && cf.blank != null) return cf.blank;
          if (dropShell && isShell(p, t)) return null;
          return cf.noEol && t && t.endsWith('\n') && !text!.endsWith('\n\n') ? t.slice(0, -1) : t;
        });
        results.push({ place: p.id, file: tilde(file), ok: true, changed, change: entry?.id || '' });
      } catch (e) { results.push({ place: p.id, file: tilde(file), ok: false, error: (e as Error).message || String(e) }); }
    }
  }
  const failed = results.filter(r => !r.ok);
  if (!keepAdded) {
    const removed = new Set(results.filter(r => r.ok).map(r => r.place));
    const manual = f ? f.places.filter(p => p.kind === 'manual').map(p => p.id) : ['manual'];
    for (const place of manual) if (!requested || requested.has(place)) removed.add(place);
    const saved = await patchAgent(id, a => {
      const previous = Array.isArray(a.added?.places) ? a.added.places : [];
      const dropGrok = id === 'cursor' && a.added?.acpProvider === GROK_ACP_PROVIDER && removed.has(GROK_ACP_PLACE);
      const left = previous.filter(place => !removed.has(place) && !(dropGrok && place === 'acp'));
      if (left.length === previous.length && (previous.length || requested || failed.length)) return;
      a.added = left.length ? { ...a.added, places: left, changedAt: Date.now() } : null;
      if (id === 'cursor' && a.added && !left.includes('acp')) delete a.added.acpProvider;
    });
    if (!saved.ok) return { ok: false, agent: id, results, settings: false, error: saved.error || t('cli.agents.err.save') };
  }
  return { ok: !failed.length, agent: id, results, ...(failed.length ? { error: failed.map(r => r.error).join(t('cli.agents.errSep')) } : {}) };
}

/* ---------- 列出来 ---------- */
export const readSeen = (): SeenClients => { const s = readJson(seenFile(), {}); return s && typeof s === 'object' ? s as SeenClients : {}; };

const autoReceivers = new Set(['codex', 'deepseek', 'antigravity']);
const registeredMcp: (st: PlaceStatus) => boolean | undefined = st => st.ours || st.legacy;
// 旧版用户：第一次读时把已经在用的记成已添加。明确移除过的任何一家都不能补回。
export function migrationPatch(raw?: RawSettings | null): ConnectionPatch | null {
  if (raw?.connect?.v! >= 1) return null;
  const out: ConnectionPatch['agents'] = {};
  for (const f of CATALOG) {
    if (Object.hasOwn(raw?.agents?.[f.id] || {}, 'added')) continue;
    const places = f.places.filter(p => p.kind !== 'manual' && registeredMcp(placeStatus(f, p))).map(p => p.id);
    if (f.id === 'claude') {
      const plugin = claudePluginStatus();
      if (plugin.installed && !plugin.disabled) places.unshift('plugin');
    }
    if (!places.length && !(autoReceivers.has(f.id) && detect(f).found)) continue;
    out[f.id] = { added: { at: Date.now(), places, by: 'migrated' } };
  }
  return { connect: { v: 1 }, agents: out };
}
export async function migrate() {
  const { raw } = await loadSettings();
  if (raw?.connect?.v! >= 1) return { migrated: false };
  let p: ConnectionPatch | null | undefined;
  const saved = await patchSettings(s => {
    p = migrationPatch(s);
    if (!p) return;
    s.connect = { ...(s.connect || {}), v: 1 };
    s.agents = s.agents && typeof s.agents === 'object' ? s.agents : {};
    for (const [id, v] of Object.entries(p.agents)) s.agents[id] = { ...(s.agents[id] || {}), ...v };
  });
  if (!saved.ok) return { ...saved, migrated: false };
  return p ? { migrated: true, added: Object.keys(p.agents) } : { migrated: false };
}

// 仅收起旧迁移凭目录猜出的记录。真实位置、手动修订、握手和用户保存过的偏好仍留给用户管理。
// 不改写设置，证据暂时不可读也不会丢掉原始登记。
export function listedAddition(id: string, added: AgentAddition | null | undefined, status: Record<string, PlaceStatus>, detected: boolean, seen: SeenClient | undefined, explicitPrefs: McpPrefs) {
  if (added?.by !== 'migrated' || added.changedAt || (!autoReceivers.has(id) && id !== 'claude')) return added || null;
  if (Array.isArray(added.places) && added.places.some(p => id !== 'claude' || p !== 'plugin')) return added;
  if ((id === 'claude' ? status.plugin.installed : detected) || Object.values(status).some(registeredMcp) ||
      seen?.at! > 0 || Object.keys(explicitPrefs).length) return added;
  return null;
}

// MCP 仅查询 Claude 登记，复用列表的保留条件，不做登录或其他接收方探测。
export function listedClaudeAddition(entry?: AgentSettings | null) {
  if (entry?.added?.by !== 'migrated' || entry.added.changedAt) return entry?.added;
  const family = familyOf('claude')!;
  const status = Object.fromEntries(family.places.map(p => [p.id, placeStatus(family, p)]));
  return listedAddition('claude', entry.added, status, false, readSeen().claude, cleanPrefs(entry.mcp));
}

export async function list({ doMigrate = true } = {}) {
  if (doMigrate) { try { await migrate(); } catch {} }
  const { raw } = await loadSettings();
  const A = raw.agents && typeof raw.agents === 'object' ? raw.agents : {};
  const seen = readSeen();
  const mmx = mmxBin();
  const [login, claudeCode] = await Promise.all([mmxLogin(mmx), claudeCodeStatus(raw)]);
  const prefsOf: (id: string) => { prefs: Required<McpPrefs>; explicitPrefs: McpPrefs } = id => {
    const explicitPrefs = cleanPrefs(A[id]?.mcp);
    return { prefs: { ...PREFS0, ...explicitPrefs }, explicitPrefs };
  };
  const fams = CATALOG.map(f => {
    const status = Object.fromEntries(f.places.map(p => [p.id, placeStatus(f, p)]));
    if (f.id === 'copilot') {
      for (const p of f.places) if (p.file) status[p.id].detected = copilotInstalled(p);
    }
    const d = detect(f, mmx, claudeCode.available, status.plugin), acp = acpStatus(raw, f.id);
    if (f.id === 'cline') status['cli-config'].detected = acp!.available;
    if (f.id === 'claude' && A.claude?.added) {
      for (const id of ['plugin', 'desktop'])
        status[id].leadEnabled = claudeSenderAvailable(A.claude.added, id, status[id]);
    }
    const prefs = prefsOf(f.id);
    const grok = f.id === 'cursor' ? grokCliDiagnostic() : null;
    if (f.id === 'cursor' && acp!.available && !acp!.provider) d.why.push(t('cli.agents.detect.bin', { bin: 'cursor-agent' }));
    if (grok) d.why.push(grokDiagnosticLabel(grok));
    if (f.id === 'cursor') {
      // 列表只报告安装布局，登录与版本由用户明确选择新版后核对。
      const selected = acp!.provider === GROK_ACP_PROVIDER;
      status[GROK_ACP_PLACE] = { kind:'manual', detected:!!grok,
        available: selected ? acp!.available : grok === 'unified' && !acp!.available,
        ...(selected && acp!.error ? {error:acp!.error} : grok === 'unified' && acp!.available ?
          {error:grokAcpError('conflict')} : grok && grok !== 'unified' ? {error:grokDiagnosticLabel(grok)} : {}) };
    }
    return {
      ...localFamily(f), detected: d.found || !!acp?.available || grok === 'unified', detectedBy: d.why,
      ...(autoReceivers.has(f.id) ? receiverStatus(f.id, A[f.id]?.via) : {}),
      ...(acp ? { acp } : {}),
      ...(f.id === 'claude' ? { claudeCode } : {}),
      added: listedAddition(f.id, A[f.id]?.added, status, d.found, seen[f.id], prefs.explicitPrefs),
      ...(f.receive === 'text' ? { login, seen: null } : { ...prefs, seen: seen[f.id] || null }),
      status,
    };
  });
  const custom = Object.entries(A).filter(([id, v]) => isCustomId(id) && v?.added).map(([id, v]) => ({
    id, name: String(v!.name || id.slice(2)), custom: true as const, color: OTHER.color, letter: String(v!.name || id.slice(2)).slice(0, 2),
    receive: 'none' as const, added: v!.added!, ...prefsOf(id), seen: seen[id] || null, places: [] as [], status: {} as Record<string, PlaceStatus>, snippets: snippets(id),
  }));
  const leads = leadsFromSettings(raw).filter(l => {
    if (l.loft !== 'local') return true;
    const f = fams.find(f => f.id === l.agent) || custom.find(f => f.id === l.agent);
    if (!f?.added) return false;
    if (f.id === 'deepseek' && !(Array.isArray(f.added.places) && f.added.places.includes('mcp') && f.seen?.place === 'mcp')) return false;
    if ((f as { custom?: true }).custom || f.id === 'deepseek') return f.seen?.from === 'config' && f.seen.at! > 0 && (!l.place || l.place === f.seen.place);
    if (f.id === 'claude') return f.status[l.place || 'plugin']?.leadEnabled === true;
    return Object.entries(f.status).some(([id, s]) => s.configured && (!l.place || l.place === id));
  });
  const lead = raw.lead?.kind === 'you' || leads.some(l => l.agent === raw.lead?.agent &&
    l.loft === (raw.lead.loft || raw.lead.dev || 'local') &&
    (l.agent === 'claude' ? (l.place || 'plugin') === (raw.lead.place || 'plugin') : l.place === raw.lead.place)) ? raw.lead : null;
  return { wrapper: wrapperPath(), wrapperOk: executable(wrapperPath()), lead, leads, agents: fams, custom, other: { ...OTHER, name: catText('agents.other.name', OTHER.name), snippets: snippets(t('cli.agents.otherId')) }, unknownSeen: seen._unknown || null };
}

// 只有用户主动点自测才启动命令行。探测时不进当前项目，也不触发模型请求。
async function testAcp(id: string, timeoutMs: number, place: string): Promise<ProbeResult> {
  const { raw } = await loadSettings();
  if (!acpEnabled(raw, id)) return { ok: false, error: t('cli.acp.disabled') };
  if (place === GROK_ACP_PLACE && (id !== 'cursor' || raw.agents?.cursor?.added?.acpProvider !== GROK_ACP_PROVIDER))
    return { ok: false, error: grokAcpError('optIn') };
  const { profile, error } = acpRoute(raw, id as AcpId, { probe: true });
  if (!profile) {
    const grok = id === 'cursor' ? grokCliDiagnostic() : null;
    const selected = id === 'cursor' && raw.agents?.cursor?.added?.acpProvider === GROK_ACP_PROVIDER;
    return { ok: false, error: !selected && grok && grok !== 'unified' ? grokDiagnosticLabel(grok) : error };
  }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-acp-'));
  try {
    const { probeAcp } = await import('./acp.mjs');
    const info = await probeAcp({ ...profile, cwd, timeoutMs, env: receiverEnv(id) });
    return { ok: true, ...info, singleTurn: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message, ...(profile.analysisMode && (e as NodeJS.ErrnoException).code === 'auth' ? { login: 'loggedOut' } : {}) };
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}

/* ---------- 试一下：自己当一回 MCP 客户端，经入口脚本握手 ---------- */
export function probe(id: string, place = '', { timeoutMs = 15000, wrapper = wrapperPath() } = {}): Promise<ProbeResult> {
  if (id === 'claude' && place === 'cli') return loadSettings().then(async ({ raw }) => {
    const claudeCode = await claudeCodeStatus(raw);
    const error = claudeCodeError(claudeCode);
    return { ok: !error, claudeCode, ...(error ? { error } : {}) };
  });
  if (place === 'acp' || place === GROK_ACP_PLACE || acpReceiveOnly(id)) return testAcp(id, timeoutMs, place);
  if (id === 'copilot' && place === 'cli-mcp') {
    // 自测会直接启动本地入口，必须先确认客户端允许使用这个位置。
    const family = familyOf(id)!;
    const status = placeStatus(family, family.places.find(p => p.id === place)!);
    if (!status.configured) return Promise.resolve({ ok: false, disabled: status.disabled ?? null,
      error: status.error || (status.disabled ? copilotDisabled() : copilotConfigError()) });
  }
  if (familyOf(id)?.receive === 'text') return Promise.resolve({ ok: false, error: t('conn.how.minimax.out') });
  return new Promise<ProbeResult>(resolve => {
    if (!exists(wrapper)) return resolve({ ok: false, error: t('cli.agents.err.noWrapper', { file: tilde(wrapper) }) });
    const args = [...mcpArgs(), '--client', id, ...(place ? ['--place', place] : []), '--probe'];
    const child = spawn(wrapper, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '', err = '', done = false;
    const finish: (r: ProbeResult) => void = r => { if (done) return; done = true; clearTimeout(timer); try { child.kill(); } catch {} resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, error: t('cli.agents.err.wrapperTimeout', { n: Math.round(timeoutMs / 1000) }) }), timeoutMs);
    child.stdout.on('data', c => {
      out += c;
      const lines = out.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) as ProbeResponse | null; } catch { return null; } });
      const init = lines.find(x => x?.id === 1), tools = lines.find(x => x?.id === 2);
      if (init && tools) finish({ ok: !!init.result && !!tools.result, server: init.result?.serverInfo || null, tools: (tools.result?.tools || []).map(x => x.name), who: init.result?.instructions ? String(init.result.instructions).split('\n')[0] : '' });
    });
    child.stderr.on('data', c => { err += c; });
    child.on('error', e => finish({ ok: false, error: (e as Error).message }));
    child.on('exit', code => finish({ ok: false, error: err ? t('cli.agents.err.wrapperExitMsg', { code, error: err.trim().split('\n').at(-1) }) : t('cli.agents.err.wrapperExit', { code }) }));
    const send: (o: object) => boolean = o => child.stdin.write(JSON.stringify(o) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pigeon-probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  });
}

// 还原了一笔“添加”或“移除”后，设置里记的已添加跟着变：那个位置的 pigeon 现在还在不在，按文件的实际样子来
export async function syncAfterRestore(id: string) {
  const e = listChanges({ limit: 300 }).find(x => x.id === id);
  const f = e && familyOf(e.agent);
  if (!f || !e.place) return;
  const p = f.places.find(x => x.id === e.place);
  if (!p) return;
  const present = !!placeStatus(f, p).ours;
  await patchAgent(f.id, a => {
    const places = new Set(a.added?.places || []);
    if (present) places.add(p.id); else places.delete(p.id);
    if (a.added) a.added.changedAt = Date.now();
    const fileLeft = [...places].some(x => f.places.find(y => y.id === x)?.kind !== 'manual');
    // 还原的正是“添加”那一下（时间对得上）、又没剩下别的位置：整个算没添加；
    // 早就添加了的（比如迁移来的 Codex）不靠 MCP 也能接活的，还算已添加
    const sameAdd = e.op === 'add' && a.added?.at && Math.abs(a.added.at - e.at!) < 60000;
    a.added = fileLeft || [...places].length || (a.added && f.receive !== 'none' && f.receive !== 'claude-code' && !sameAdd) ? { ...(a.added || { at: Date.now(), by: 'restore' }), places: [...places] } : null;
  });
}
