import { windows, findCommand } from './windows.mjs';
// 只允许预先定义的本机命令。接收开启与否独立于 MCP，设置、消息、HTTP 都不能指定可执行文件或参数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { catText, t } from './i18n.mjs';

import type { Command } from './windows.mjs';

export type AcpId = keyof typeof profiles;
export type AcpSettings = { agents?: Record<string, { added?: { acpProvider?: unknown; places?: unknown } | null } | undefined> };
export type AcpPlace = {
  id: string; kind: 'manual'; surface: 'cli'; optional: boolean; label: string; how: string; commands: string[];
};
export type AcpProfile = Command & { argv0?: string; grokCachedAuth?: boolean; analysisMode?: string };
export type AcpRoute = { profile: AcpProfile; error?: never; command?: never }
  | { error: string; profile?: never; command?: never };
type GrokEntry = { command: string; version: string; error?: never; profile?: never }
  | { error: string; command?: never; version?: never; profile?: never };

const profiles = {
  cursor:   ['cursor-agent', 'acp'],
  gemini:   ['gemini', '--acp'],
  copilot:  ['copilot', '--acp', '--stdio'],
  opencode: ['opencode', 'acp'],
  cline:    ['cline', '--acp'],
  qwen:     ['qwen', '--acp', '--approval-mode', 'plan'],
  kilo:     ['kilo', 'acp'],
  kimi:     ['kimi', 'acp'],
  qoder:    ['qodercli', '--acp'],
  codebuddy: ['codebuddy', '--acp'],
  goose:    ['goose', 'acp'],
  vibe:     ['vibe-acp'],
};

export const ACP_IDS = Object.keys(profiles);
// 这几家只开分析会话。自测检查会话准备情况，Kilo 的模型认证仍可能到第一轮才发生。
// Goose 默认的 auto 放行一切，Vibe 默认的 accept-edits 直接改文件，都要切到逐次询问，由 Pigeon 拒绝。
const analysisModes: Record<string, string> = { cline: 'plan', qwen: 'plan', kilo: 'ask',
  kimi: 'plan', qoder: 'default', codebuddy: 'plan', goose: 'approve', vibe: 'ask' };
// 只能接活：Pigeon 不替它们写 MCP 配置，也就不能当指挥。
export const acpReceiveOnly = (id: string) => ['opencode', 'goose', 'vibe'].includes(id);
export const acpAnalysisMode: (id: string) => string = id => Object.hasOwn(analysisModes, id) ? analysisModes[id] : '';
export const GROK_ACP_PLACE = 'grok-acp';
export const GROK_ACP_PROVIDER = 'grok-build';
export const GROK_ACP_MODEL = 'grok-4.7';
const grokArgs = ['--no-auto-update', '--permission-mode', 'default', '--no-subagents',
  'agent', '--no-leader', '--model', GROK_ACP_MODEL, 'stdio'];
const grokCommandLabel = ['grok', ...grokArgs].join(' ');
const grokSelected: (raw: AcpSettings | null | undefined) => boolean = raw => raw?.agents?.cursor?.added?.acpProvider === GROK_ACP_PROVIDER;

export function grokAcpPlace(): AcpPlace {
  return {
    id: GROK_ACP_PLACE, kind: 'manual', surface: 'cli', optional: true,
    label: '启用 Grok Build 2.x 本机接活',
    how: '仅在没有原版 cursor-agent 时启用。使用 Grok Build 已登录的账户和 Grok 4.7。启用前请确认该账户已关闭自动充值和按需用量。',
    commands: ['pigeon agents test cursor --places acp'],
  };
}

const grokErrors = {
  chooseOne: '请选择一个本机 ACP 接活入口。',
  optIn: 'Grok Build 2.x 需要单独启用本机 ACP 接活。',
  conflict: '检测到原版 cursor-agent。请明确启用原版 ACP 接活后再发送。',
  version: '无法确认唯一的 Grok Build 2.x CLI 或验证其关闭自动升级的参数。',
  account: 'Grok Build CLI 未确认缓存登录。请在本机用 grok whoami 检查当前账户。',
  billing: 'Grok Build 的本机配置包含无法确认的计费或权限设置，本次接活已停止。',
  authMethod: 'Grok Build 未提供唯一可用的缓存认证，或仍提供 API 密钥认证。',
  authFailed: 'Grok Build 缓存认证失败。请在本机检查登录与账户用量。',
  model: 'Grok Build 未确认使用 Grok 4.7，本次任务正文未发送。',
  modelChanged: 'Grok Build 报告模型或速度档已变化，本轮已停止。',
  turnFailed: 'Grok Build 未完成本轮。请检查本机登录与账户用量。',
  changed: 'Cursor ACP 接收入口已变化，本次任务正文未发送。',
  local: 'Grok Build ACP 仅接收本机任务。',
};
export const grokAcpError: (kind: keyof typeof grokErrors) => string = kind => catText(`cli.acp.cursor.${kind}`, grokErrors[kind]);

export const isAcp = (id: unknown): id is AcpId => typeof id === 'string' && Object.hasOwn(profiles, id);
export const acpEnabled = (raw: AcpSettings | null | undefined, id: string) => {
  const places = raw?.agents?.[id]?.added?.places;
  return isAcp(id) && Array.isArray(places) && places.includes('acp');
};

export function acpPlace(id: AcpId): AcpPlace {
  return {
    id: 'acp', kind: 'manual', surface: 'cli', optional: !acpReceiveOnly(id),
    label: '通过 ACP 接活',
    how: '仅在本机新开一轮。使用命令行自身的登录和项目权限，Pigeon 不会批准额外的权限请求。',
    commands: [profiles[id].join(' ')],
  };
}

const binDirs = () => process.env.PIGEON_BIN_DIRS?.split(path.delimiter) ??
  [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.opencode/bin')];

function analysisBinDirs(id: string) {
  if (process.env.PIGEON_BIN_DIRS != null || !acpAnalysisMode(id)) return [];
  const home = os.homedir();
  return [
    ...(id === 'kilo' ? [path.join(home, '.kilo/bin')] : []),
    ...(id === 'qwen' && path.isAbsolute(process.env.QWEN_INSTALL_ROOT || '') ? [path.join(process.env.QWEN_INSTALL_ROOT!, 'bin')] : []),
    path.join(home, '.npm-global/bin'), path.join(home, '.volta/bin'), path.join(home, '.bun/bin'), '/usr/bin',
    ...['.nvm/versions/node', '.local/share/fnm/node-versions'].flatMap(dir => {
      const root = path.join(home, dir);
      try {
        return fs.readdirSync(root).filter(name => /^v\d+\.\d+\.\d+$/.test(name))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
          .map(name => path.join(root, name, ...(dir.includes('fnm') ? ['installation'] : []), 'bin'));
      } catch { return []; }
    }),
  ];
}

function* executableFiles(name: string, dirs: string[]) {
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const command = path.join(dir, name);
    try {
      fs.accessSync(command, fs.constants.X_OK);
      const target = fs.realpathSync(command);
      if (fs.statSync(target).isFile()) yield { command, target };
    } catch {}
  }
}

// ACP 只从固定的绝对目录选命令。统一安装器也可能占用 cursor-agent 这个入口名。
function legacyCommand(id: string): Command | null {
  if (!isAcp(id)) return null;
  const [name, ...args] = profiles[id];
  if (windows) return findCommand(name, args);
  for (const { command, target } of executableFiles(name, [...binDirs(), ...analysisBinDirs(id)])) {
    if (id !== 'cursor') return { command, args };
    // Cursor 官方包装的终点仍叫 cursor-agent。用解析后的路径，避免启动前安装器重指入口。
    if (path.basename(target) === name) return { command: target, args };
  }
  return null;
}

const grokHomeDir = () => path.isAbsolute(process.env.GROK_HOME || '') ? process.env.GROK_HOME! : path.join(os.homedir(), '.grok');

function grokInstallation() {
  if (windows) return { diagnostic: '' };
  const grokHome = grokHomeDir();
  const dirs = process.env.PIGEON_BIN_DIRS != null ? binDirs() :
    [...new Set([...binDirs(), path.join(grokHome, 'bin')])];
  const diagDirs = process.env.PIGEON_BIN_DIRS != null ? dirs :
    [...new Set([...dirs, ...(process.env.PATH || '').split(path.delimiter)])];
  let downloads;
  try { downloads = fs.realpathSync(path.join(grokHome, 'downloads')); } catch {}
  let diagnostic = null;
  const candidates = new Map<string, string>();
  for (const name of ['grok', 'cursor-agent', 'xai-grok-shell']) {
    for (const { command, target } of executableFiles(name, name === 'cursor-agent' ? binDirs() : diagDirs)) {
      const file = path.basename(target);
      if (name === 'cursor-agent' && file === name) continue;
      const inDownloads = path.dirname(target) === downloads;
      const version = inDownloads && /^agent-host-(2\.\d+\.\d+)-(?:macos|linux)-(?:aarch64|x86_64)$/.exec(file)?.[1];
      if (version) {
        diagnostic = 'unified';
        if (name === 'grok' && dirs.some(dir => path.isAbsolute(dir) && path.resolve(dir) === path.dirname(command)))
          candidates.set(target, version);
      } else if (/^xai-grok-shell(?:-|$)/.test(file) || (inDownloads && /^grok-(?:macos|linux)-(?:aarch64|x86_64)$/.test(file))) {
        if (diagnostic !== 'unified') diagnostic = 'legacy';
      } else {
        diagnostic ??= 'unverified';
      }
    }
  }
  return { diagnostic, candidates };
}

// 列表扫描只用安装布局。版本查询限于明确选择启用新版之后的官方 grok 入口。
export const grokCliDiagnostic = () => grokInstallation().diagnostic;

export function grokAcpEnv() {
  const keep = ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM'];
  const env = Object.fromEntries(keep.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  return { ...env, GROK_HOME: grokHomeDir(), GROK_DISABLE_API_KEY_AUTH: '1', GROK_DEFAULT_SELECTED_PERMISSION: 'reject',
    GROK_CONFIG: JSON.stringify({ models: { max_retries: 0 } }) };
}

let versionProbe: { stamp: string } | undefined;
function verifiedVersion(command: string, expected: string, env: NodeJS.ProcessEnv) {
  try {
    const stat = fs.statSync(command);
    const stamp = JSON.stringify([command, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
    if (versionProbe?.stamp !== stamp) {
      const result = spawnSync(command, ['--no-auto-update', '--version'], {
        argv0: 'grok', cwd: os.homedir(), env, encoding: 'utf8', timeout: 1500,
        maxBuffer: 8192, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
      });
      const line = result.status === 0 && /^grok (2\.\d+\.\d+)(?: \([0-9a-f]+(?:, public [\w.-]+)?\))?(?: \[unified\])?$/i.exec(result.stdout.trim());
      if (!line || line[1] !== expected) return false;
      versionProbe = { stamp };
    }
    return true;
  } catch { return false; }
}

function readGrokFile(file: string) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    const limit = 256 * 1024;
    if (!stat.isFile() || stat.size > limit) throw new Error('config');
    const bytes = Buffer.alloc(stat.size + 1);
    const size = fs.readSync(fd, bytes);
    if (size !== stat.size) throw new Error('config');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function present(file: string) {
  try { fs.lstatSync(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

function grokConfigError(home: string) {
  try {
    // 这些层能覆盖凭证和端点。保留原配置，遇到自定义计费或受管规则就停止。
    const layers = [path.join(home, 'managed_config.toml'), path.join(home, 'requirements.toml'),
      '/etc/grok/managed_config.toml', '/etc/grok/requirements.toml'];
    if (layers.some(present)) return 'billing';
    const config = readGrokFile(path.join(home, 'config.toml')) || '';
    const customModel = /(?:^|[\s[{,])(?:model|["']model["'])\s*[.=\]]/m;
    const customBilling = /\\[uU]|\b(?:api_key|env_key|auth_provider\w*|\w*base_url|endpoints|grok_com_config|model_providers|extra_headers|env_http_headers|query_params|always[-_]approve|yolo|dont_?ask)\b/i;
    if (customModel.test(config) || customBilling.test(config)) return 'billing';
  } catch { return 'billing'; }
  return null;
}

// 只问官方 CLI 当前选中的登录状态。Pigeon 不打开 auth.json，也不保留、记录或透传账户信息。
function grokSignedIn(command: string, env: NodeJS.ProcessEnv) {
  try {
    const r = spawnSync(command, ['--no-auto-update', 'whoami', '--format', 'json'], {
      argv0: 'grok', cwd: os.homedir(), env, encoding: 'utf8', timeout: 5000,
      maxBuffer: 32768, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (r.status !== 0) return false;
    const state = JSON.parse(r.stdout) as Record<string, unknown> | null;
    return state?.isAuthenticated === true && state.hasAccessToken === true && state.hasRefreshToken === true;
  } catch { return false; }
}

function grokEntry(): GrokEntry {
  if (legacyCommand('cursor')) return { error: grokAcpError('conflict') };
  const { candidates } = grokInstallation();
  if (candidates?.size !== 1) return { error: grokAcpError('version') };
  const [[command, version]] = candidates;
  return { command, version };
}

export function grokAcpReadiness({ probe = false } = {}): AcpRoute {
  const { command, version, error } = grokEntry();
  if (error) return { error };
  const env = grokAcpEnv(), configError = grokConfigError(env.GROK_HOME);
  if (configError) return { error: grokAcpError(configError) };
  if (!verifiedVersion(command!, version!, env)) return { error: grokAcpError('version') };
  if (!probe && !grokSignedIn(command!, env)) return { error: grokAcpError('account') };
  return { profile: { command, argv0: 'grok', args: [...grokArgs], grokCachedAuth: true } as AcpProfile };
}

export function acpRoute(raw: AcpSettings | null | undefined, id: AcpId, { probe = false } = {}): AcpRoute {
  if (id === 'cursor' && acpEnabled(raw, id) && grokSelected(raw)) return grokAcpReadiness({ probe });
  const profile = legacyCommand(id);
  if (profile) return { profile: acpAnalysisMode(id) ? { ...profile, analysisMode: acpAnalysisMode(id) } : profile };
  if (id === 'cursor' && grokCliDiagnostic() === 'unified') return { error: grokAcpError('optIn') };
  return { error: t('cli.acp.missing', { command: profiles[id]?.join(' ') }) };
}

export const acpCommand = (id: unknown, raw?: AcpSettings | null) => isAcp(id) ? acpRoute(raw, id).profile ?? null : null;
export function acpStatus(raw: AcpSettings | null | undefined, id: unknown) {
  if (!isAcp(id)) return null;
  const enabled = acpEnabled(raw, id);
  const grok = id === 'cursor' && enabled && grokSelected(raw);
  // 列表只判断入口。会话及账户状态由自测或实际派活报告。
  const route = grok ? grokEntry() : acpRoute(raw, id);
  return { enabled, available: grok ? !!route.command : !!route.profile, command: grok ? grokCommandLabel : profiles[id].join(' '),
    ...(acpAnalysisMode(id) ? { analysisMode: acpAnalysisMode(id), ...(route.error ? { error: route.error } : {}) } : {}),
    ...(grok ? { provider: GROK_ACP_PROVIDER, ...(route.error ? { error: route.error } : {}) } : {}) };
}
