import { windows, roaming } from '../windows.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { normRelay } from '../relays.mjs';
import type { RelaySettings } from '../relays.mjs';
import { homeDir } from './text.mjs';
import { request } from './hub-client.mjs';

export const settingsFiles = () => process.env.PIGEON_SETTINGS_FILE
  ? [process.env.PIGEON_SETTINGS_FILE]
  : [windows ? path.join(roaming(), 'Pigeon/settings.json') : path.join(homeDir(), 'Library/Application Support/Pigeon/settings.json')];

export type CodexSettings = {
  preferForImages: boolean; imageMode: 'builtin' | 'api'; imageModel: string;
  imageQuality: 'low' | 'medium' | 'high'; imageAspect: 'square' | 'landscape' | 'portrait';
  imageTransparent: boolean; imageDir: string; imageCopy: boolean;
  showInCodex: boolean; sessionMode: '' | 'keep' | 'temp'; autoOpen: boolean;
  openWhen: '' | 'start' | 'end' | 'never'; routeAll: boolean;
  model: string; effort: string; sandbox: 'auto' | 'read-only' | 'workspace-write';
  timeoutMin: number; maxConcurrent: number; summaryChars: number;
};
export type PostSettings = Required<RelaySettings> & {
  maxHops: number; waitTimeoutMin: number; confirmRemote: boolean; askRelay: boolean;
  crossTimeoutSec: number; pauseMaxMin: number;
};
export type StorageSettings = { dataDir: string; keepDays: number; tmpDir: string };
export type OutputSettings = { keepDays: number; keepRaw: boolean };
export type SecretMode = 'warn' | 'mask' | 'off';
export type AgentAddition = {
  at?: number; by?: string; places?: string[]; changedAt?: number; acpProvider?: string;
};
export type AgentSettings = {
  added?: AgentAddition | null; mcp?: { send?: 'ask' | 'yes' | 'no'; read?: 'off' | 'masked' };
  name?: string; custom?: boolean; cwd?: string; timeoutMin?: number;
  sandbox?: string; mode?: string; attachMcp?: boolean; [key: string]: unknown;
};
export type DeviceSettings = {
  names?: Record<string, string | undefined>; hidden?: string[];
  off?: Record<string, string[] | undefined>;
  models?: Record<string, { model?: string; effort?: string } | undefined>;
  customModels?: Record<string, string[] | undefined>;
};
export type PauseSettings = { all?: boolean; lofts?: Record<string, boolean | undefined> };
export type SnoozeEntry = { at?: number; until?: number; reason?: string };
export type RemoteDevice = { id?: string; host?: string; name?: string; port?: number; os?: 'unix' | 'win' };
export type RemoteSettings = { accept?: 'ask' | 'auto' | 'off'; id?: string; name?: string; devices?: RemoteDevice[] };
export type RawLead = { kind?: string; agent?: string; loft?: string; dev?: string; place?: string };
export type Lead = { agent: string; loft: string; place?: string };
export type DispatchRule = {
  id?: string; when?: string; kw?: string; to?: string; fb?: string;
  ask?: boolean; on?: boolean; mode?: 'suggest' | 'must';
};
export type RawSettings = {
  version?: number; language?: string; codex?: Partial<CodexSettings>; post?: Partial<PostSettings> & { askSplit?: boolean };
  storage?: { dataDir?: unknown; tmpDir?: unknown; keepDays?: unknown };
  outputs?: { keepDays?: unknown; keepRaw?: unknown }; secrets?: { mode?: string };
  dispatch?: { rules?: DispatchRule[]; smart?: boolean; seeded?: number };
  quota?: { show?: 'hover' | 'always'; low?: number };
  devices?: DeviceSettings; paused?: PauseSettings; remote?: RemoteSettings;
  snooze?: Record<string, SnoozeEntry | null | undefined>; connect?: { v?: number };
  agents?: Record<string, AgentSettings | undefined>; lead?: RawLead | null; leads?: (RawLead | null)[];
  [key: string]: unknown;
};
export type SettingsFile = { raw: RawSettings | null; file: string };
export type LoadedSettings = {
  raw: RawSettings; post: PostSettings; codex: CodexSettings; storage: StorageSettings;
  outputs: OutputSettings; secrets: { mode: SecretMode }; source: string; appOnline: boolean;
};
export type SettingsPatchOptions = { moveToken?: string; timeoutMs?: number };
export type SettingsPatchResult = { where: string } & (
  | { ok: true }
  | { ok: false; error: string; uncertain: true; explicitRejection?: never }
  | { ok: false; error: string; explicitRejection: true; uncertain?: never; status?: number }
);

/* ---------- 设置 ---------- */
export const CODEX_DEFAULTS: CodexSettings = {
  preferForImages: true,
  imageMode: 'builtin',
  imageModel: 'gpt-image-2',
  imageQuality: 'medium',
  imageAspect: 'square',
  imageTransparent: false,
  imageDir: '.local/generated', // 相对项目根；复制进项目时放这里
  imageCopy: true, // 跑完把收件箱里的成品复制到项目的 imageDir
  showInCodex: true,
  sessionMode: '', // 'keep' 保留到 Codex 应用 / 'temp' 临时任务；空着时按旧的 showInCodex
  autoOpen: false, // 旧字段：true 等于 openWhen 'end'
  openWhen: '', // 什么时候在 Codex 应用里打开这段对话：'start' 一开始 / 'end' 做完 / 'never' 不打开；空着时按旧的 autoOpen
  routeAll: true, // 直接跑 codex exec 时拦下来，改走包装层（见 route-codex.mjs）
  model: '',
  effort: '',
  sandbox: 'auto',
  timeoutMin: 0, // 0 或没写：按任务类型（见 TIMEOUT_BY_KIND）；写了正数就所有类型都用它
  maxConcurrent: 2,
  summaryChars: 300,
};
// pigeon run 没设超时时按任务类型给的默认分钟数：写代码、审查要读要改的多，常要七八分钟以上；生图和其他是短活
export const TIMEOUT_BY_KIND = { code: 30, review: 30, image: 10, general: 10 };
export type RunKind = keyof typeof TIMEOUT_BY_KIND;
export const timeoutMinFor = (kind: string, codex: { timeoutMin?: unknown } = {}) => {
  const n = Number(codex.timeoutMin);
  return n > 0 ? n : (TIMEOUT_BY_KIND[kind as RunKind] || TIMEOUT_BY_KIND.general);
};
// crossTimeoutSec：跨设备发送等用户确认多少秒；pauseMaxMin：暂停时一条消息最多排多久（插件自己的约定，见 post.mjs）
export const POST_DEFAULTS: PostSettings = { relayThread: '', relayByHost: {}, relayUsed: [], maxHops: 10, waitTimeoutMin: 10, confirmRemote: true, askRelay: true, crossTimeoutSec: 90, pauseMaxMin: 120 };
export const STORAGE_DEFAULTS: StorageSettings = { dataDir: '', keepDays: 7, tmpDir: '' };
// 派活产出（收件箱）：keepDays 留几天，0 不留（复制进项目后就删），-1 永久；keepRaw 连 Codex 缓存里的原图草稿也留一份
export const OUTPUTS_DEFAULTS: OutputSettings = { keepDays: 30, keepRaw: false };
export const SECRETS_MODES: SecretMode[] = ['warn', 'mask', 'off'];

export const clampKeepDays: (v: unknown) => number = v => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(365, n) : STORAGE_DEFAULTS.keepDays;
};
export function storageConfig(raw = readSettingsFile().raw): StorageSettings {
  const s = raw && typeof raw === 'object' && raw.storage && typeof raw.storage === 'object' ? raw.storage : {};
  return {
    dataDir: typeof s.dataDir === 'string' ? s.dataDir.trim() : '',
    keepDays: clampKeepDays(s.keepDays),
    tmpDir: typeof s.tmpDir === 'string' ? s.tmpDir.trim() : '',
  };
}

// imageCopy 关着时 0 视同默认天数：不然图就没了
export function outputsConfig(raw = readSettingsFile().raw): OutputSettings {
  const o = raw && typeof raw === 'object' && raw.outputs && typeof raw.outputs === 'object' ? raw.outputs : {};
  const n = Math.round(Number(o.keepDays));
  let keepDays = o.keepDays == null || o.keepDays === '' || !Number.isFinite(n) ? OUTPUTS_DEFAULTS.keepDays : n < 0 ? -1 : n;
  const imageCopy = !(raw && raw.codex && raw.codex.imageCopy === false);
  if (keepDays === 0 && !imageCopy) keepDays = OUTPUTS_DEFAULTS.keepDays;
  return { keepDays, keepRaw: o.keepRaw === true };
}

export function readSettingsFile(): SettingsFile {
  for (const f of settingsFiles()) {
    try { return { raw: JSON.parse(fs.readFileSync(f, 'utf8')), file: f }; } catch {}
  }
  return { raw: null, file: '' };
}

// 暂停：直接读设置文件（应用写的），不经应用。目标设备被暂停，或者全部暂停，就算暂停。
export function isPaused(loft: string) {
  const p = (readSettingsFile().raw || {}).paused || {};
  return p.all === true || !!(p.lofts && p.lofts[loft] === true);
}

export async function loadSettings(): Promise<LoadedSettings> {
  let raw: RawSettings | null = null, source = '默认值';
  const r = await request<RawSettings>('GET', '/api/settings');
  if (r && r.status === 200 && r.json && typeof r.json === 'object') { raw = r.json; source = 'Pigeon 应用'; }
  else {
    const f = readSettingsFile();
    if (f.raw) { raw = f.raw; source = '设置文件（应用没开）'; }
  }
  const post = { ...POST_DEFAULTS, ...((raw && raw.post) || {}) };
  post.maxHops = Math.max(1, Number(post.maxHops) || POST_DEFAULTS.maxHops);
  post.waitTimeoutMin = Math.max(0.05, Number(post.waitTimeoutMin) || POST_DEFAULTS.waitTimeoutMin);
  post.confirmRemote = post.confirmRemote !== false; // 只有明确写 false 才关
  post.askRelay = post.askRelay !== false;
  post.crossTimeoutSec = Math.max(1, Number(post.crossTimeoutSec) || POST_DEFAULTS.crossTimeoutSec);
  post.pauseMaxMin = Math.max(0.02, Number(post.pauseMaxMin) || POST_DEFAULTS.pauseMaxMin);
  normRelay(post);
  const mode = raw && raw.secrets && raw.secrets.mode;
  const secrets: LoadedSettings['secrets'] = { mode: SECRETS_MODES.includes(mode as SecretMode) ? mode as SecretMode : 'warn' };
  const storage = storageConfig(raw);
  const outputs = outputsConfig(raw);
  const codex = { ...CODEX_DEFAULTS, ...((raw && raw.codex) || {}) };
  codex.imageCopy = codex.imageCopy !== false; // 只有明确写 false 才不复制
  return { codex, post, secrets, storage, outputs, raw: raw || {}, source, appOnline: !!r };
}

const isPlainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function diffObj(a: unknown, b: unknown): unknown {
  if (isPlainObj(a) && isPlainObj(b)) {
    const p: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) { p[k] = null; continue; }
      const d = diffObj(a[k], b[k]);
      if (d !== undefined) p[k] = d;
    }
    return Object.keys(p).length ? p : undefined;
  }
  return JSON.stringify(a) === JSON.stringify(b) ? undefined : b;
}
