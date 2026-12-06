// Pigeon 的公共小工具：路径、参数解析、和应用通信、读设置、找 codex 命令。
// 所有路径都可以用环境变量改，测试靠这个把读写引到临时目录，不碰真实的 ~/.codex 和 ~/.pigeon。
import { canonId } from './catalog.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { normRelay } from './relays.mjs';

export const HOME = os.homedir();
// 用户主目录下不能直接拿来当数据目录的顶层文件夹本身（不拦它们里面的子目录）
const FORBIDDEN_HOME_DIRS = new Set([
  'desktop', 'documents', 'downloads', 'pictures', 'movies', 'music', 'library', 'applications', 'public', 'sites',
]);
// 不能拿来当数据目录的系统顶层路径本身
const FORBIDDEN_EXACT = new Set([
  '/', '/users', '/applications', '/library', '/system', '/volumes', '/private', '/etc', '/usr', '/bin', '/sbin',
  '/var', '/opt', '/tmp', '/private/tmp', '/private/var', '/private/etc',
]);
// 系统只读/核心目录及其下面一律拒绝
const FORBIDDEN_PREFIXES = ['/system/', '/bin/', '/sbin/', '/usr/'];
// 已有目录里看到这些文件（或目录里全是 Pigeon 的子目录）就认成是 Pigeon 数据目录
export const PIGEON_MARKER_FILES = ['journal.json', 'lofts.json', 'dispatch.json', 'mcp-seen.json', 'reads.jsonl', 'pigeon-mcp', 'codex-hook.sh'];
export const PIGEON_KNOWN_ENTRIES = new Set([
  ...PIGEON_MARKER_FILES,
  'bodies', 'answers', 'trails', 'runs', 'running', 'changes', 'tmp', 'models', 'journal.json.lock',
]);

// 校验数据目录 / 临时目录。Node 与 Swift（mac/Sources/Pigeon/Paths.swift）跑同一份用例 tests/fixtures/storage-path-cases.json。
// kind: 'dataDir' | 'tmpDir'；checkContents 为真时会查磁盘上的已有目录是否为空或已有 Pigeon 文件。
export function validateStorageDir(raw, { home = HOME, checkContents = false, kind = 'dataDir' } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, empty: true, resolved: '' };
  if (/[\0\r\n]/.test(s)) return { ok: false, code: 'invalid', error: '目录路径不能包含控制字符或换行。' };
  if (s === '~') return { ok: false, code: 'forbidden', error: '不能把用户主目录（~）本身当成数据目录。' };
  if (s.startsWith('~') && !s.startsWith('~/')) {
    return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不支持 ~user/ 写法。' };
  }
  if (!s.startsWith('/') && !s.startsWith('~/')) {
    return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不能用相对路径。' };
  }
  const resolvedHome = path.resolve(home);
  const expanded = s.startsWith('~/') ? path.join(resolvedHome, s.slice(2)) : s;
  const resolved = path.resolve(expanded);
  const lower = resolved.toLowerCase();
  const homeLower = resolvedHome.toLowerCase();

  if (FORBIDDEN_EXACT.has(lower) || FORBIDDEN_PREFIXES.some(p => lower.startsWith(p))) {
    return { ok: false, code: 'forbidden', error: `不能把系统目录本身（${resolved}）当成数据目录，请指定专门的子目录。` };
  }
  if (lower === homeLower || homeLower.startsWith(lower + '/')) {
    return { ok: false, code: 'forbidden', error: '不能把用户主目录（HOME）或其上级目录当成数据目录。' };
  }
  if (lower.startsWith(homeLower + '/')) {
    const rel = lower.slice(homeLower.length + 1);
    if (!rel.includes('/') && FORBIDDEN_HOME_DIRS.has(rel)) {
      return { ok: false, code: 'forbidden', error: `不能直接把 ${s} 本身当成数据目录，请在其下建专门的子目录（如 ${s.replace(/\/+$/, '')}/pigeon）。` };
    }
  }

  if (checkContents) {
    let st;
    try { st = fs.statSync(resolved); } catch (e) {
      if (e.code === 'ENOENT') return { ok: true, empty: false, resolved };
      return { ok: false, code: 'io', error: `读不了这个目录：${e.message}` };
    }
    if (!st.isDirectory()) {
      return { ok: false, code: 'not_directory', error: `这个路径已存在且不是文件夹：${resolved}` };
    }
    let names;
    try { names = fs.readdirSync(resolved).filter(n => n !== '.DS_Store'); } catch (e) {
      return { ok: false, code: 'io', error: `读不了目录里的内容：${e.message}` };
    }
    if (names.length > 0) {
      if (kind === 'tmpDir') {
        const okTmp = names.every(n => n === 'agy-resume.command');
        if (!okTmp) {
          return { ok: false, code: 'not_empty', error: `临时目录里已有其他文件（${resolved}），请换一个空目录或新目录。` };
        }
      } else {
        const hasMarker = PIGEON_MARKER_FILES.some(m => names.includes(m));
        const allOurs = names.every(n => PIGEON_KNOWN_ENTRIES.has(n));
        if (!hasMarker && !allOurs) {
          return { ok: false, code: 'not_empty', error: `目标目录不为空且里面没有 Pigeon 的文件（${resolved}），请选一个空目录或新目录。` };
        }
      }
    }
  }
  return { ok: true, empty: false, resolved };
}

export const expandHome = p => {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s === '~') return HOME;
  if (s.startsWith('~/')) return path.join(HOME, s.slice(2));
  return path.resolve(s);
};
export const port = () => Number(process.env.PIGEON_PORT || 47321);
// 入口脚本（pigeon-mcp、codex-hook.sh）固定留在 ~/.pigeon（测试里设了 PIGEON_HOME 时走 PIGEON_HOME），不跟着 storage.dataDir 搬走
export const entryDir = () => (process.env.PIGEON_HOME ? process.env.PIGEON_HOME : path.join(HOME, '.pigeon'));
export const pigeonDir = () => {
  if (process.env.PIGEON_HOME) return process.env.PIGEON_HOME;
  const cfg = storageConfig().dataDir;
  if (cfg) {
    const v = validateStorageDir(cfg);
    if (v.ok && v.resolved) return v.resolved;
  }
  return path.join(HOME, '.pigeon');
};
export const tmpDir = () => {
  const cfg = storageConfig().tmpDir;
  if (cfg) {
    const v = validateStorageDir(cfg, { kind: 'tmpDir' });
    if (v.ok && v.resolved) return v.resolved;
  }
  return path.join(pigeonDir(), 'tmp');
};
export const codexHome = () => process.env.CODEX_HOME || path.join(HOME, '.codex');
export const journalFile = () => path.join(pigeonDir(), 'journal.json');
export const loftsFile = () => path.join(pigeonDir(), 'lofts.json');
export const runsDir = () => path.join(pigeonDir(), 'runs');
export const runningDir = () => path.join(pigeonDir(), 'running');
const APP_SUPPORT = path.join(HOME, 'Library/Application Support');
export const settingsFiles = () => process.env.PIGEON_SETTINGS_FILE
  ? [process.env.PIGEON_SETTINGS_FILE]
  : [path.join(APP_SUPPORT, 'Pigeon/settings.json')];

export const LOCAL = 'local';
export const LOCAL_NAME = '这台 Mac';

/* ---------- 文字 ---------- */
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const oneLine = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
// 预览按字符（不是字节）截断，中文一个字算一个
export const clip = (s, n) => {
  const chars = Array.from(String(s || '').replace(/\s+/g, ' ').trim());
  return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('');
};
export const fmtDur = ms => (ms < 60000 ? `${Math.round(ms / 1000)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`);
export const fingerprint = text => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
export const newBand = () => 'b-' + crypto.randomBytes(5).toString('hex');
export const isBand = s => /^b-[0-9a-f]{10}$/.test(String(s || ''));

/* ---------- 参数 ---------- */
// --k v / --k=v / --flag / -n 20 / -- 后面整体算正文。flags 里列的键永远是开关，不吃后面的参数。
export const BOOL_FLAGS = ['wait', 'refresh', 'temp', 'keep', 'json', 'help', 'h', 'all', 'stdin', 'force', 'probe', 'default'];
export function parseArgs(argv, flags = BOOL_FLAGS) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { const rest = argv.slice(i + 1).join(' '); if (rest) out._.push(rest); break; }
    let k = null;
    if (a.startsWith('--') && a.length > 2) k = a.slice(2);
    else if (/^-[a-zA-Z]$/.test(a)) k = a.slice(1);
    if (k == null) { out._.push(a); continue; }
    const eq = k.indexOf('=');
    if (eq > 0) { out[k.slice(0, eq)] = k.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (flags.includes(k) || next == null || next === '--' || /^--?[a-zA-Z]/.test(next)) out[k] = true;
    else { out[k] = next; i++; }
  }
  return out;
}

/* ---------- 和应用通信 ---------- */
export function request(method, p, body, timeout = 600) {
  return new Promise(resolve => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method, timeout,
      headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, json: JSON.parse(text) }); } catch { resolve({ status: res.statusCode, json: null }); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    if (data) req.write(data);
    req.end();
  });
}
export const emit = (name, ev) => request('POST', '/ev', { hook_event_name: name, ts: Date.now(), ...ev }, 500);

/* ---------- 设置 ---------- */
export const CODEX_DEFAULTS = {
  preferForImages: true,
  imageMode: 'builtin',
  imageModel: 'gpt-image-2',
  imageQuality: 'medium',
  imageAspect: 'square',
  imageTransparent: false,
  imageDir: 'assets/generated',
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
export const timeoutMinFor = (kind, codex = {}) => {
  const n = Number(codex.timeoutMin);
  return n > 0 ? n : (TIMEOUT_BY_KIND[kind] || TIMEOUT_BY_KIND.general);
};
// crossTimeoutSec：跨设备发送等用户确认多少秒；pauseMaxMin：暂停时一条消息最多排多久（插件自己的约定，见 post.mjs）
export const POST_DEFAULTS = { relayThread: '', relayByHost: {}, relayUsed: [], maxHops: 10, waitTimeoutMin: 10, confirmRemote: true, askRelay: true, crossTimeoutSec: 90, pauseMaxMin: 120 };
export const STORAGE_DEFAULTS = { dataDir: '', keepDays: 7, tmpDir: '' };
export const SECRETS_MODES = ['warn', 'mask', 'off'];

export const clampKeepDays = v => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(365, n) : STORAGE_DEFAULTS.keepDays;
};
export function storageConfig(raw = readSettingsFile().raw) {
  const s = raw && typeof raw === 'object' && raw.storage && typeof raw.storage === 'object' ? raw.storage : {};
  return {
    dataDir: typeof s.dataDir === 'string' ? s.dataDir.trim() : '',
    keepDays: clampKeepDays(s.keepDays),
    tmpDir: typeof s.tmpDir === 'string' ? s.tmpDir.trim() : '',
  };
}

export function readSettingsFile() {
  for (const f of settingsFiles()) {
    try { return { raw: JSON.parse(fs.readFileSync(f, 'utf8')), file: f }; } catch {}
  }
  return { raw: null, file: '' };
}

// 暂停：直接读设置文件（应用写的），不经应用。目标设备被暂停，或者全部暂停，就算暂停。
export function isPaused(loft) {
  const p = (readSettingsFile().raw || {}).paused || {};
  return p.all === true || !!(p.lofts && p.lofts[loft] === true);
}

export async function loadSettings() {
  let raw = null, source = '默认值';
  const r = await request('GET', '/api/settings');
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
  const secrets = { mode: SECRETS_MODES.includes(mode) ? mode : 'warn' };
  const storage = storageConfig(raw);
  return { codex: { ...CODEX_DEFAULTS, ...((raw && raw.codex) || {}) }, post, secrets, storage, raw: raw || {}, source, appOnline: !!r };
}

const isPlainObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
export function diffObj(a, b) {
  if (isPlainObj(a) && isPlainObj(b)) {
    const p = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) { p[k] = null; continue; }
      const d = diffObj(a[k], b[k]);
      if (d !== undefined) p[k] = d;
    }
    return Object.keys(p).length ? p : undefined;
  }
  return JSON.stringify(a) === JSON.stringify(b) ? undefined : b;
}

// 改一处设置。应用开着时算差异走 PATCH（应用负责合并、写文件和广播，避免盖掉并发改动）；没开时直接改设置文件。
function checkStoragePatch(cur, next) {
  const cs = (cur && cur.storage) || {}, ns = (next && next.storage) || {};
  if (typeof ns.dataDir === 'string' && ns.dataDir !== cs.dataDir) {
    const v = validateStorageDir(ns.dataDir, { checkContents: true, kind: 'dataDir' });
    if (!v.ok) return v.error;
  }
  if (typeof ns.tmpDir === 'string' && ns.tmpDir !== cs.tmpDir) {
    const v = validateStorageDir(ns.tmpDir, { checkContents: true, kind: 'tmpDir' });
    if (!v.ok) return v.error;
  }
  return '';
}
export async function patchSettings(mutate) {
  const r = await request('GET', '/api/settings');
  if (r && r.status === 200 && r.json && typeof r.json === 'object') {
    const cur = r.json, next = structuredClone(cur);
    mutate(next);
    const err = checkStoragePatch(cur, next);
    if (err) return { ok: false, where: 'Pigeon 应用', error: err };
    const patch = diffObj(cur, next);
    if (!patch) return { ok: true, where: 'Pigeon 应用' };
    const w = await request('PATCH', '/api/settings', patch, 2000);
    if (w && w.status === 200) return { ok: true, where: 'Pigeon 应用' };
    return { ok: false, where: 'Pigeon 应用', error: (w && w.json && w.json.error) || '应用拒绝保存设置' };
  }
  const files = settingsFiles();
  const target = files[0];
  // 设置文件坏了就不写：当成空的写回去会把别的设置全冲掉
  const f = readJsonStrict(target);
  if (f.io) return { ok: false, where: target, error: `设置文件这会儿读不了（${f.error}），没有改动。` };
  if (f.bad) return { ok: false, where: target, error: `设置文件读不了（${f.error}），没有改动。请先修好或删掉：${target}` };
  let raw = f.ok && f.data && typeof f.data === 'object' && !Array.isArray(f.data) ? f.data : null;
  if (!raw && f.ok) return { ok: false, where: target, error: `设置文件的内容不对，没有改动：${target}` };
  raw = raw || {};
  const before = structuredClone(raw);
  if (raw.version == null) raw.version = 1;
  mutate(raw);
  const err = checkStoragePatch(before, raw);
  if (err) return { ok: false, where: target, error: err };
  writeJsonAtomic(target, raw);
  return { ok: true, where: target };
}

export function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, JSON.stringify(obj, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/* ---------- 文件锁 ---------- */
// 目录锁 <file>.lock，里面的 owner 记着谁拿着：{ pid, host, token, at }。
// 拿锁：先在旁边的临时目录里写好 owner，再整个改名成 <file>.lock。改名是原子的，
// 所以锁目录一出现就带着 owner，不会有“建好了还没写 pid”的空窗，也不会两个人都以为拿到了。
// 抢锁：只抢死掉的——同一台机器上 pid 不在了；或者锁放了超过 2 分钟（临界区本来只有几毫秒，
// 这么久多半是 pid 被别的进程复用了，或者是别的机器的锁）；没有 owner 的（旧版本留下的）超过 10 秒。
// 放锁：只删 token 是自己这一次的锁。
const LOCK_STALE_MS = 120000;
const readOwner = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner'), 'utf8')); } catch { return null; } };
function ownerDead(dir, o) {
  let age = 0;
  try { age = Date.now() - fs.statSync(dir).mtimeMs; } catch { return false; }
  if (!o) return age > 10000;
  if (age > LOCK_STALE_MS) return true;
  return o.host === os.hostname() && !pidAlive(o.pid);
}
const tmpName = lock => `${lock}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
function tryLock(lock) {
  if (!fs.existsSync(lock)) {
    const token = crypto.randomBytes(8).toString('hex'), tmp = tmpName(lock);
    fs.mkdirSync(tmp);
    try {
      fs.writeFileSync(path.join(tmp, 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: Date.now() }));
      // 改名到已经存在、里面有东西的目录会失败：说明刚被别人拿走了
      try { fs.renameSync(tmp, lock); return token; } catch (e) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code)) throw e; }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  const o = readOwner(lock);
  if (ownerDead(lock, o)) {
    // 挪走再看：挪走的确实是刚才判死的那把才删；挪错了（这期间别人刚拿到）就放回去
    const gone = tmpName(lock) + '.stale';
    try {
      fs.renameSync(lock, gone);
      const g = readOwner(gone);
      if ((g && o && g.token === o.token) || (!g && !o)) fs.rmSync(gone, { recursive: true, force: true });
      // 挪错了：放回去；放不回去（又有人刚拿到）也不能删——那可能是别人正在用的锁，改名留在一边，不再参与判断
      else { try { fs.renameSync(gone, lock); } catch { try { fs.renameSync(gone, gone + '.orphan'); } catch {} } }
    } catch {}
  }
  return '';
}
function unlock(lock, token) {
  const o = readOwner(lock);
  if (o && o.token === token) fs.rmSync(lock, { recursive: true, force: true });
}
const LOCK_TRIES = 400, LOCK_STEP = 25;
const busyMsg = lock => '文件被别的 Pigeon 进程占用太久，没能写入：' + lock;
// 等锁超时单独认得出来：调用方只把这一种当成“过会儿再试”，磁盘满、没权限这类照样报出来
export class LockBusy extends Error {}

export async function withLock(file, fn) {
  const lock = file + '.lock';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let token = '';
  for (let i = 0; !(token = tryLock(lock)); i++) { if (i > LOCK_TRIES) throw new LockBusy(busyMsg(lock)); await sleep(LOCK_STEP); }
  try { return await fn(); } finally { unlock(lock, token); }
}
// 同步版：等锁时用 Atomics.wait 停住整个事件循环（最多约 10 秒）。只在没有子进程输出要接、没有定时器要跑的地方用
export function withLockSync(file, fn) {
  const lock = file + '.lock';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let token = '';
  for (let i = 0; !(token = tryLock(lock)); i++) { if (i > LOCK_TRIES) throw new LockBusy(busyMsg(lock)); Atomics.wait(nap, 0, 0, LOCK_STEP); }
  try { return fn(); } finally { unlock(lock, token); }
}

// 读 JSON 文件，分清“没有”“坏了”和“这会儿读不了”：{ ok, data, missing, bad, io }
// 只有内容不是 JSON 才算坏（bad）；权限、磁盘这类读错误（io）不能当成坏文件去改名重置
export function readJsonStrict(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? { ok: false, missing: true } : { ok: false, io: true, error: e.message }; }
  try { return { ok: true, data: JSON.parse(text) }; } catch (e) { return { ok: false, bad: true, error: e.message }; }
}
// 坏掉的文件改名留底，返回留底的路径
export function backupBad(file) {
  const to = `${file}.bad-${Date.now()}`;
  try { fs.renameSync(file, to); return to; } catch { return ''; }
}

/* ---------- Codex ---------- */
export function codexBin() {
  const cands = [
    process.env.PIGEON_CODEX_BIN,
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    path.join(HOME, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'),
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    path.join(HOME, 'Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'),
    '/opt/homebrew/bin/codex', '/usr/local/bin/codex', path.join(HOME, '.local/bin/codex'),
  ].filter(Boolean);
  for (const c of cands) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {} }
  for (const dir of (process.env.PATH || '').split(':')) {
    const c = path.join(dir, 'codex');
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
  }
  return null;
}

// Codex 桌面应用开着没有。本机的 Codex 在 ChatGPT.app 里，也可能是单独的 Codex.app。
export function codexAppRunning() {
  if (process.env.PIGEON_APP_RUNNING === '1') return true;
  if (process.env.PIGEON_APP_RUNNING === '0') return false;
  try {
    execFileSync('pgrep', ['-f', '(ChatGPT|Codex)\\.app/Contents/MacOS/(ChatGPT|Codex)$'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const SENDER_AGENTS = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'cursor',
  deepseek: 'deepseek',
  dsh: 'deepseek',
  antigravity: 'antigravity',
  agy: 'antigravity',
  you: 'you',
};
// 认得的还有 catalog.mjs 里描述过的几家（gemini、windsurf……）和自己接的 x-<名字>
export function normalizeAgentName(v) {
  const s = String(v || '').trim().toLowerCase();
  return SENDER_AGENTS[s] || canonId(s) || '';
}

// 指挥列表：优先读 settings.leads（数组）；没有时从旧的 settings.lead 迁移（kind === 'you' 迁成空数组）。
// 设置里既没有 leads 也没有 lead 时返回空数组：默认不凭空多出一个免确认的指挥。
export function leadsFromSettings(raw) {
  if (Array.isArray(raw?.leads)) {
    const seen = new Set(), out = [];
    for (const x of raw.leads) {
      if (!x || typeof x !== 'object') continue;
      const agent = normalizeAgentName(x.agent), loft = String(x.loft || LOCAL);
      const place = typeof x.place === 'string' ? x.place.trim() : '';
      const k = `${agent}@${loft}:${place}`;
      if (!agent || agent === 'you' || seen.has(k)) continue;
      seen.add(k);
      out.push(place ? { agent, loft, place } : { agent, loft });
    }
    return out;
  }
  const lead = raw && raw.lead;
  if (lead && typeof lead === 'object') {
    if (lead.kind === 'you') return [];
    const agent = normalizeAgentName(lead.agent || '');
    if (!agent || agent === 'you') return [];
    const place = typeof lead.place === 'string' ? lead.place.trim() : '';
    return [place ? { agent, loft: String(lead.loft || LOCAL), place } : { agent, loft: String(lead.loft || LOCAL) }];
  }
  return [];
}
// 判某个发件人是不是明确勾选的指挥：
// - 经 MCP 来且身份只来自握手自报（handshake / unknown）一律不算
// - 指挥项带了 place 时必须匹配接入位置；claude 有插件和桌面应用两处，没写 place: 'desktop' 时经 MCP 连的 Claude 桌面应用不算免确认的指挥
export function isLeadAgent(raw, agent, loft = LOCAL, { viaMcp = false, place = '', source = '' } = {}) {
  const a = normalizeAgentName(agent);
  if (!a || a === 'you') return false;
  if (viaMcp && (source === 'handshake' || source === 'unknown')) return false;
  return leadsFromSettings(raw).some(l => {
    if (l.agent !== a || (l.loft && l.loft !== loft)) return false;
    if (l.place) return !!place && l.place === place;
    if (a === 'claude' && viaMcp) return false;
    return true;
  });
}

// 发件人：优先认 PIGEON_FROM_AGENT（统一 MCP 等渠道），其次在 Claude Code 里跑时是 claude，否则当成 Pigeon（用户）。
// cwd 是发件那个对话的项目目录，应用按它把消息归进频道。
// 这条算不算“接活的 agent 往下转派”：发件人是 Claude Code（经插件）、Pigeon 以外的 agent，又不在明确勾选的指挥列表里。
// 经统一 MCP 来的（PIGEON_VIA_MCP）一律不当成 Pigeon 自己：认不出或只靠握手自报的客户端名，都不能免确认。
export function isRelayFrom(from, raw) {
  const a = from && from.agent;
  if (!a) return false;
  const viaMcp = process.env.PIGEON_VIA_MCP === '1';
  const source = process.env.PIGEON_FROM_SOURCE || '';
  const place = process.env.PIGEON_FROM_PLACE || '';
  // Claude Code 经插件发的照旧不问；经 MCP 来的 Claude（桌面应用）必须明确勾了该位置才免确认
  if (a === 'claude' && !viaMcp) return false;
  if (a === 'you') return viaMcp;
  // 只凭 MCP 握手自报客户端名（没有配置里写死的 --client）一律先问，不免确认
  if (viaMcp && (source === 'handshake' || source === 'unknown')) return true;
  // 是明确勾选的指挥（且位置对得上）：直接派，不用先问
  if (isLeadAgent(raw, a, LOCAL, { viaMcp, place, source })) return false;
  // 不是指挥：看它自己在接入页里的设置（默认先问，设成 yes 才直接派）
  if (viaMcp && raw?.agents?.[a]?.mcp?.send === 'yes') return false;
  return true;
}

export function sender() {
  const fromEnv = normalizeAgentName(process.env.PIGEON_FROM_AGENT);
  const cwd = process.env.PIGEON_FROM_CWD || process.cwd();
  if (fromEnv) {
    return {
      loft: LOCAL,
      agent: fromEnv,
      session: process.env.PIGEON_FROM_SESSION || '',
      title: process.env.PIGEON_FROM_TITLE || '',
      cwd,
    };
  }
  const sid = process.env.CLAUDE_CODE_SESSION_ID || '';
  return sid ? { loft: LOCAL, agent: 'claude', session: sid, title: '', cwd } : { loft: LOCAL, agent: 'you', session: '', title: '' };
}
