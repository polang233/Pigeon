// Claude Code 只在本机接活：不带目录时只收文字，带目录时分只读和可改。可执行文件、参数和子进程环境均不取自任务。
import { classifyFailure } from './failure.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnJob, viaNode, windows, findCommand } from './windows.mjs';
import { disabledAgent, readSettingsFile, isEntryScript, pigeonDir } from './common.mjs';
import { killGroup, onStopSignals } from './proc.mjs';
import { t } from './i18n.mjs';

import type { ChildProcess } from 'node:child_process';
import type { RawSettings } from './common.mjs';
import type { Failure, FailureCode } from './failure.mjs';

export type ClaudeAccess = keyof typeof ACCESS_ARGS;
export type ClaudeProject = { cwd: string; access: ClaudeAccess; session: string; resume?: boolean };
export type ClaudeCommand = { bin: string; source: 'cli' | 'desktop' };
export type ClaudeStatus = { enabled: boolean; available: boolean; login: 'unknown' | 'loggedOut' | 'ok'; source: ClaudeCommand['source'] | '' };
type InvokeOptions = {
  message?: string;
  deadline: number;
  signal?: AbortSignal;
  onStart?: (child: ChildProcess) => void;
  cleanupGroup?: boolean;
  maxBytes?: number;
  project?: string;
};
export type ClaudeTextOptions = Pick<InvokeOptions, 'deadline' | 'signal' | 'onStart'> & {
  message: string; ready: () => boolean | Promise<boolean>; project?: ClaudeProject;
};
export type ClaudeTextResult =
  | { answer: string; error?: never; refused?: never; failure?: never }
  | { answer?: never; error: string; refused: true; failure?: never }
  | { answer?: never; error: string; refused?: never; failure: Failure };
export type ClaudeAdviceResult = { answer: string; code?: never } | { code: 'unavailable' | 'timeout' | 'disabled' | 'failed'; answer?: never };
type CliError = 'failed' | 'tooLarge' | 'timeout';
type CliData = {
  [key: string]: unknown;
  type?: unknown; subtype?: unknown; loggedIn?: unknown; is_error?: unknown;
  error?: { message?: unknown }; errors?: unknown[]; stop_reason?: string | null;
  permission_denials?: unknown[]; result?: unknown; num_turns?: unknown;
};
export type CliResult = {
  code?: number | null; error?: CliError; killed?: boolean; hint?: FailureCode; data?: CliData | null;
};

export const CLAUDE = 'claude';
export const CLAUDE_METHOD = 'claude-code';
const SYSTEM_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const STATUS = ['auth', 'status', '--json'];
const LOGIN = ['auth', 'login', '--claudeai'];
const PRINT = ['-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk',
  '--permission-prompts', 'none', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands',
  '--no-session-persistence'];

// 带目录的两档。能做什么由命令行自己限制，不写进提示词：
// --tools 只放出列出的工具，没有 Bash 和联网。--restricted 把文件工具关在工作目录里（符号链接按真实位置算），
// 也不读用户和项目的设置，项目里的 allow 规则放不开权限。要人批准的（.git、.claude 这些）没人可问，直接拒绝。
// 旧版不认 --restricted 会直接失败，绝不去掉参数重试。
export const CLAUDE_ACCESS = { 'read-only': 'read', 'workspace-write': 'edit' } as const;
const PROJECT = ['-p', '--output-format', 'json', '--restricted', '--safe-mode', '--strict-mcp-config',
  '--disable-slash-commands', '--no-chrome', '--permission-prompts', 'none'];
const ACCESS_ARGS = {
  read: ['--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk'],
  edit: ['--tools', 'Read,Glob,Grep,Edit,Write', '--permission-mode', 'acceptEdits'],
};
export function projectArgs({ access, session, resume }: Omit<ClaudeProject, 'cwd'>) {
  if (!Object.hasOwn(ACCESS_ARGS, access) || !session) throw new Error('claude access');
  return [...PROJECT, ...ACCESS_ARGS[access], resume ? '--resume' : '--session-id', session];
}

// 根目录、主目录和它的上级会把密钥和别的项目一起放进来，Pigeon 自己的数据目录也不给。
export function claudeProject(value: string) {
  try {
    const cwd = fs.realpathSync.native(path.resolve(value));
    if (!fs.statSync(cwd).isDirectory()) return { error: t('cli.claude.noDir', { dir: value }) };
    const real: (p: string) => string = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
    const holds = (dir: string, inner: string) => { const rel = path.relative(dir, inner); return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
    if (path.parse(cwd).root === cwd || holds(cwd, real(os.homedir())) || holds(real(pigeonDir()), cwd) || holds(cwd, real(pigeonDir())))
      return { error: t('cli.claude.wideDir', { dir: value }) };
    return { cwd };
  } catch { return { error: t('cli.claude.noDir', { dir: value }) }; }
}

export function claudeCodeEnabled(raw?: RawSettings | null) {
  const places = raw?.agents?.claude?.added?.places;
  return Array.isArray(places) && places.includes('cli');
}

function executable(file: string) {
  if (!path.isAbsolute(file)) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() && path.dirname(fs.realpathSync(file)) !== process.cwd();
  } catch { return false; }
}

export function claudeCommand(): ClaudeCommand | null {
  const home = os.homedir();
  // 测试显式指定时不回退到系统安装。正常 PATH 只决定可信安装目录的优先顺序。
  const override = process.env.PIGEON_CLAUDE_BIN;
  if (override !== undefined) return executable(override) ? { bin: override, source: 'cli' } : null;
  if (windows) {
    // 旧版 npm 包的入口是脚本，启动时交给 Node
    const found = findCommand('claude'), file = found?.args[0] || found?.command;
    return file && executable(file) ? { bin: file, source: 'cli' } : null;
  }
  const trusted = ['.local/bin', '.claude/local', 'bin'].map(d => path.join(home, d)).concat(SYSTEM_PATH.split(':'));
  const onPath = (process.env.PATH || '').split(':').filter(d => trusted.includes(d) ||
    (path.isAbsolute(d) && /^\.nvm\/versions\/node\/v\d+\.\d+\.\d+\/bin$/.test(path.relative(home, d))));
  const dirs = process.env.PIGEON_BIN_DIRS?.split(':') ?? [...onPath, ...trusted];
  for (const dir of new Set(dirs)) {
    if (!path.isAbsolute(dir)) continue;
    const bin = path.join(dir, 'claude');
    if (executable(bin)) return { bin, source: 'cli' };
  }
  const root = path.join(home, 'Library/Application Support/Claude');
  const app = 'claude.app/Contents/MacOS/claude';
  const fixed = path.join(root, 'claude-code-fixed/a', app);
  if (executable(fixed)) return { bin: fixed, source: 'desktop' };
  const versions = path.join(root, 'claude-code');
  const entries: (dir: string) => string[] = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
  for (const v of entries(versions).filter(s => /^\d+\.\d+\.\d+$/.test(s)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
    for (const hash of entries(path.join(versions, v))) {
      const bin = path.join(versions, v, hash, app);
      if (executable(bin)) return { bin, source: 'desktop' };
    }
  }
  return null;
}

// 登录检查和接活都只让 CLI 自己取登录状态。白名单隔离发件身份、密钥、模型覆盖和脚本加载选项。
// stderr 只在失败时留末尾一段，用来判断是额度、登录还是网络，原文不外传。stdout 仅在内存中解析一次，不把账号、会话号或错误明细写进记录。
async function invoke(bin: string, args: string[], { message, deadline, signal, onStart, cleanupGroup, maxBytes, project }: InvokeOptions): Promise<CliResult> {
  // scratch 是自己建的空目录，结束就删。project 是用户的目录，绝不清理
  let scratch;
  try {
    if (signal?.aborted || !Number.isFinite(deadline) || deadline <= Date.now()) return { error: 'timeout' };
    const tmp = os.tmpdir();
    if (!path.isAbsolute(tmp)) return { error: 'failed' };
    const cwd = project || (scratch = fs.mkdtempSync(path.join(tmp, 'pigeon-claude-')));
    // 登录可能输出带授权参数的链接。三个描述符直接接空设备，连内存也不收集。
    const login = args === LOGIN;
    const child = spawnJob(...viaNode(bin, args), {
      cwd, detached: true, stdio: login ? 'ignore' : ['pipe', 'pipe', 'pipe'],
      env: windows ? { USERPROFILE: os.homedir(), HOME: os.homedir(), TEMP: tmp, TMP: tmp,
        SystemRoot: process.env.SystemRoot, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
        PATH: path.join(process.env.SystemRoot!, 'System32') } : { HOME: os.homedir(), PATH: SYSTEM_PATH, TMPDIR: tmp },
    });
    let killed = false;
    const closed = new Promise<number | null>(resolve => {
      child.once('error', () => resolve(-1));
      child.once('close', (code, sig) => { killed = !!sig; resolve(code); });
    });
    const limit = maxBytes ?? (message === undefined ? 32 * 1024 : 4 * 1024 * 1024);
    let size = 0, error: CliError | '' = '', stopping: ReturnType<typeof killGroup> | undefined, errTail = '';
    child.stderr?.on('data', c => { errTail = (errTail + c.toString('utf8')).slice(-4000); });
    child.stderr?.on('error', () => {});
    const chunks: Buffer[] = [];
    const stop: (why: CliError) => void = why => {
      if (error) return;
      error = why;
      if (child.pid) stopping ??= killGroup(child.pid, { graceMs: 500 });
    };
    const abort = () => stop('failed');
    const timer = setTimeout(() => stop('timeout'), Math.max(1, deadline - Date.now()));
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout?.on('data', chunk => {
      size += chunk.length;
      if (size > limit) stop('tooLarge');
      else if (!error) chunks.push(chunk);
    });
    child.stdout?.on('error', abort);
    child.stdin?.on('error', abort);
    if (cleanupGroup) child.once('exit', () => {
      if (!stopping && child.pid) stopping = killGroup(child.pid, { graceMs: 500 });
    });
    onStart?.(child);
    child.stdin?.end(message);
    const code = await closed;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (stopping) await stopping;
    if (error) return { error };
    if (login) return { code };
    if (killed) return { error: 'failed', killed };
    const hint = code === 0 ? undefined : classifyFailure(errTail).code;
    try { return { code, hint, data: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as CliData | null }; }
    catch { return { error: 'failed', hint }; }
  } catch { return { error: 'failed' }; }
  finally {
    if (scratch) { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch {} }
  }
}

// 顾问的登录探测和文本请求统一用白名单环境、空目录和独立进程组。
export function advisorCLI(bin: string, args: string[], options: InvokeOptions) {
  return invoke(bin, args, { ...options, cleanupGroup: true, maxBytes: 64 * 1024 });
}

function authStatus(bin: string, options: Partial<InvokeOptions>) {
  return invoke(bin, STATUS, { ...options, deadline: Math.min(options.deadline ?? Infinity, Date.now() + 3000) });
}

const loggedIn = ({ code, data }: CliResult) => code === 0 && data?.loggedIn === true && !data.error;

async function inspect(raw: RawSettings | null | undefined, options: Partial<InvokeOptions> = {}): Promise<{ cmd: ClaudeCommand | null; probeError?: CliError; status: ClaudeStatus }> {
  const enabled = claudeCodeEnabled(raw), cmd = claudeCommand();
  let login: ClaudeStatus['login'] = 'unknown', probeError;
  if (enabled && cmd) {
    const result = await authStatus(cmd.bin, options);
    probeError = result.error;
    if (result.data?.loggedIn === false) login = 'loggedOut';
    else if (loggedIn(result)) login = 'ok';
  }
  return { cmd, probeError, status: { enabled, available: !!cmd, login, source: cmd?.source || '' } };
}

export async function claudeCodeStatus(raw?: RawSettings | null) {
  return (await inspect(raw)).status;
}

export async function claudeDispatchStatus(raw?: RawSettings | null): Promise<{ status: ClaudeStatus; failure?: Failure }> {
  const { status, probeError } = await inspect(raw);
  return { status, failure: status.enabled && status.available && status.login !== 'ok'
    ? { code: probeError === 'timeout' ? 'timeout' : 'auth' } : undefined };
}

export function claudeCodeError(status?: Partial<ClaudeStatus> | null) {
  if (status?.enabled !== true) return t('cli.claude.disabled');
  if (status.available !== true) return t('cli.claude.missing');
  if (status.login !== 'ok') return t(status.login === 'loggedOut' ? 'cli.claude.loggedOut' : 'cli.claude.unknown');
  return '';
}

// 对刚检查过的同一程序发一轮。旧版不认安全参数就失败，绝不减掉参数重试。
// project 有值时在那个目录里跑：{ cwd, access: 'read' | 'edit', session, resume }。
export async function claudeText(raw: RawSettings | null | undefined, { message, deadline, signal, onStart, ready, project }: ClaudeTextOptions): Promise<ClaudeTextResult> {
  const { cmd, status, probeError } = await inspect(raw, { deadline, signal, onStart });
  if (Date.now() >= deadline) return { error: t('cli.claude.timeout'), failure: { code: 'timeout' } };
  const error = claudeCodeError(status);
  if (error) return status.enabled && status.available
    ? { error, failure: { code: probeError === 'timeout' ? 'timeout' : 'auth' } }
    : { refused: true, error };
  if (!(await ready())) return { refused: true, error: t('cli.claude.disabled') };
  const r = await invoke(cmd!.bin, project ? projectArgs(project) : PRINT,
    { message, deadline, signal, onStart, ...(project ? { project: project.cwd, cleanupGroup: true } : {}) });
  const d = r.data;
  const denied = Array.isArray(d?.permission_denials) && d.permission_denials.length;
  const answer = r.error ? '' : claudeAnswer(r, !!project, true);
  if (answer) {
    return { answer: denied ? answer.trimEnd() + '\n\n' + t('cli.claude.denied', { n: denied }) : answer };
  }
  const detail = [d?.subtype, d?.stop_reason, d?.error?.message, d?.result, ...(Array.isArray(d?.errors) ? d.errors : [])]
    .filter(value => typeof value === 'string').join(' ');
  const code = r.error === 'timeout' ? 'timeout' : r.error === 'tooLarge' ? 'too_long' : denied ? 'permission' : undefined;
  let failure = classifyFailure({ ...d, ...d?.error, message: detail }, code);
  if (failure.code === 'unknown' && r.hint) failure = { code: r.hint };
  const errorKey = r.killed ? 'cli.claude.killed' : r.error && !(project && r.error === 'failed') ? 'cli.claude.' + r.error
    : project?.resume ? 'cli.claude.resumeFailed' : project ? 'cli.claude.projectFailed' : 'cli.claude.failed';
  return { error: t(errorKey), failure };
}

// 带项目时会用工具，允许多轮和被拒绝的操作，其余核对一样。
function claudeAnswer({ code, data: d }: CliResult, project = false, allowDenials = project) {
  if (code !== 0 || d?.type !== 'result' || d.subtype !== 'success' || d.is_error !== false ||
      d.error || (d.errors != null && (!Array.isArray(d.errors) || d.errors.length)) ||
      (d.stop_reason != null && d.stop_reason !== 'end_turn') || (!project && d.num_turns != null && d.num_turns !== 1) ||
      (d.permission_denials != null && (!Array.isArray(d.permission_denials) || (!allowDenials && d.permission_denials.length))) ||
      typeof d.result !== 'string' || !d.result.trim()) return '';
  return d.result;
}

export async function claudeAdvice({ message, deadline, signal, ready }: Pick<ClaudeTextOptions, 'message' | 'deadline' | 'signal'> & { ready: () => boolean }): Promise<ClaudeAdviceResult> {
  const cmd = claudeCommand();
  const stamp = cmd && cliInstallation(cmd.bin);
  if (!stamp) return { code: 'unavailable' };
  const status = await authStatus(cmd.bin, { deadline, signal, cleanupGroup: true });
  if (Date.now() >= deadline) return { code: 'timeout' };
  if (!loggedIn(status) || cliInstallation(cmd.bin) !== stamp) return { code: 'unavailable' };
  if (!ready()) return { code: 'disabled' };
  const args = [...PRINT, '--mcp-config', '{"mcpServers":{}}', '--settings', '{"disableAllHooks":true}', '--max-turns', '1'];
  const r = await advisorCLI(cmd.bin, args, { message, deadline, signal });
  const answer = claudeAnswer(r);
  return answer ? { answer } : { code: r.error === 'timeout' ? 'timeout' : 'failed' };
}

// Mac 主窗口确认后专用。只用退出码通信，0 也不算成功（旧脚本没有这个入口）。
// 不挂到 pigeon 命令、MCP 或 HTTP。开关从本机设置重读，绝不接受网页指定的程序、参数或路径。
const EXIT = { ok: 20, disabled: 21, unavailable: 22, timeout: 23, failed: 24 } as const;
function canLogin() {
  const { raw } = readSettingsFile();
  return claudeCodeEnabled(raw) && !disabledAgent(raw, CLAUDE);
}

// 自动更新可能改掉 CLI 链接或替换文件。登录和复查都只用刚才确认过的那一份。
export function cliInstallation(bin: string) {
  try {
    const { dev, ino, ctimeNs } = fs.statSync(bin, { bigint: true });
    return [dev, ino, ctimeNs].join(':');
  } catch { return null; }
}

export async function loginFromHost(signal: AbortSignal) {
  // 只接受父进程持有的管道，拒绝终端、文件和空设备。
  const parent = fs.fstatSync(0);
  if (!windows && !parent.isFIFO() && !parent.isSocket()) return EXIT.unavailable;
  if (['PIGEON_CLAUDE_BIN', 'PIGEON_BIN_DIRS', 'PIGEON_SETTINGS_FILE'].some(k => k in process.env)) return EXIT.unavailable;
  if (!canLogin()) return EXIT.disabled;
  const cmd = claudeCommand();
  const version = cmd && cliInstallation(cmd.bin);
  if (!version) return EXIT.unavailable;
  const options = { signal, deadline: Date.now() + 180_000, cleanupGroup: true };
  const before = await authStatus(cmd.bin, options);
  if (before.error === 'timeout') return EXIT.timeout;
  if (signal.aborted) return EXIT.failed;
  if (!canLogin()) return EXIT.disabled;
  if (cliInstallation(cmd.bin) !== version) return EXIT.unavailable;
  if (loggedIn(before)) return EXIT.ok;
  // 官方 CLI 未登录时可退出 1。解析失败、异常退出或不明确的状态都不触发登录。
  if (![0, 1].includes(before.code!) || before.data?.loggedIn !== false || before.data.error) return EXIT.unavailable;
  const login = await invoke(cmd.bin, LOGIN, options);
  if (login.error === 'timeout') return EXIT.timeout;
  if (signal.aborted || login.code !== 0) return EXIT.failed;
  if (cliInstallation(cmd.bin) !== version) return EXIT.unavailable;
  const after = await authStatus(cmd.bin, options);
  if (after.error === 'timeout') return EXIT.timeout;
  if (!canLogin()) return EXIT.disabled;
  return loggedIn(after) ? EXIT.ok : EXIT.failed;
}

if (!windows && process.argv.length === 3 && process.argv[2] === '--pigeon-mac-login' &&
    isEntryScript(import.meta.url)) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const off = onStopSignals(abort);
  // 这根管道不传内容。应用退出（包括崩溃）写端就会关闭，跟着停掉 CLI 进程组。
  process.stdin.once('end', abort).once('error', abort).resume();
  loginFromHost(controller.signal).then(code => { process.exitCode = code; }, () => { process.exitCode = EXIT.failed; })
    .finally(() => { off(); process.stdin.destroy(); });
}
