// 由 core/src/lib/common/data-paths.mts 生成，请勿直接修改。
import fs from 'node:fs';
import path from 'node:path';
import { homeDir, shSingleQuote } from './text.mjs';
import { storageConfig, readSettingsFile } from './settings.mjs';
export const DATA_MARKER_FILE = '.pigeon-data';
export const MOVED_MARKER_FILE = '.pigeon-moved';
export const MOVING_MARKER_FILE = '.pigeon-moving.json';
export const DSH_PATCH_FILE = 'dsh-mcp.patch.yml';
export const FORWARD_STUB_TAG = '# pigeon-forward-stub';
// 旧的默认位置（0.5.x 及以前）：~/.pigeon
export function legacyDefaultDir(home = homeDir()) {
    return path.resolve(home, '.pigeon');
}
// 现在的默认位置：~/.config/pigeon；设了 XDG_CONFIG_HOME（绝对路径）就是 $XDG_CONFIG_HOME/pigeon
export function defaultDataDir(home = homeDir()) {
    const curHome = path.resolve(homeDir());
    const targetHome = path.resolve(home);
    if (targetHome === curHome) {
        const xdg = String(process.env.XDG_CONFIG_HOME || '').trim();
        if (xdg && path.isAbsolute(xdg))
            return path.resolve(xdg, 'pigeon');
    }
    return path.resolve(targetHome, '.config', 'pigeon');
}
export function displayDefaultDir(home = homeDir()) {
    const dir = defaultDataDir(home);
    const h = path.resolve(home);
    return dir === h ? '~' : dir.startsWith(h + path.sep) ? '~' + dir.slice(h.length) : dir;
}
// 入口脚本的名字（旧位置迁走后各留一个同名的转发脚本）
export const ENTRY_SCRIPTS = ['pigeon-mcp', 'codex-hook.sh'];
export function isForwardingStub(file) {
    try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > 1024)
            return false;
        const text = fs.readFileSync(file, 'utf8');
        return text.includes(FORWARD_STUB_TAG);
    }
    catch {
        return false;
    }
}
// 转发脚本：只做一件事，exec 新位置的同名脚本
export function writeForwardingStub(legacyFile, targetFile) {
    const text = `#!/bin/sh\n${FORWARD_STUB_TAG}\nexec ${shSingleQuote(targetFile)} "$@"\n`;
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true, mode: 0o700 });
    const tmp = `${legacyFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, legacyFile);
}
// 搬家清单：只搬 Pigeon 的数据和台账；入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）固定留在入口目录不跟着数据目录搬
export const PIGEON_ENTRIES = [
    'journal.json', 'lofts.json', 'dispatch.json', 'mcp-seen.json', 'reads.jsonl',
    'bodies', 'answers', 'trails', 'runs', 'changes', 'tmp', 'models', 'outputs',
];
// 随数据一起搬走的坏文件留底（journal.json.bad-*、lofts.json.bad-*）
export const isPigeonBackupFile = name => /^(journal|lofts)\.json\.bad-/.test(String(name || ''));
export const isPigeonLockOrTemp = name => {
    const s = String(name || '');
    if (/^(journal\.json|lofts\.json|mcp-seen\.json|running)\.lock(\.|$)/.test(s))
        return true;
    if (/^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$/.test(s))
        return true;
    if (/^\.(pigeon-data|pigeon-moved)\.\d+\.\d+\.tmp$/.test(s))
        return true;
    return false;
};
export function isIgnorableDataDirEntry(name, { isDefault = false, forReset = false } = {}) {
    const s = String(name || '');
    if (s === '.DS_Store' || s === MOVED_MARKER_FILE)
        return true;
    if (isPigeonLockOrTemp(s))
        return true;
    if (isDefault) {
        // 复制入口脚本中断时可能留下临时文件。迁移时跳过，不把它加入重置的删除清单。
        if (!forReset && ENTRY_SCRIPTS.some(script => s.startsWith(script + '.') && /^\d+\.\d+\.tmp$/.test(s.slice(script.length + 1))))
            return true;
        if (ENTRY_SCRIPTS.includes(s) || s === 'pigeon-remote' || s === 'pigeon-remote.cmd' || s === DSH_PATCH_FILE || s === MOVING_MARKER_FILE)
            return true;
        if (/^\.pigeon-moving\.json\./.test(s))
            return true;
        if (/^\.pigeon-moving-[a-z0-9]+\.log$/.test(s))
            return true;
    }
    return false;
}
/* ---------- 默认目录用哪个：新的 ~/.config/pigeon，还是没迁走的旧 ~/.pigeon ---------- */
// 不记在进程里，每次看磁盘：这样后台常驻的进程（MCP 服务、应用）在别的进程迁完后自己就跟过去了。
const sameDirPath = (a, b) => {
    const ra = path.resolve(a), rb = path.resolve(b);
    if (ra.toLowerCase() === rb.toLowerCase())
        return true;
    // 一个是指向另一个的链接：也算同一个目录
    try {
        return fs.realpathSync(ra).toLowerCase() === fs.realpathSync(rb).toLowerCase();
    }
    catch {
        return false;
    }
};
// 旧默认目录 ~/.pigeon 现在的样子：
//   hasRealScripts 入口脚本还是真的（不是转发脚本）；hasStubs 已经换成转发脚本
//   hasData        还有搬家清单里的数据（dataNames 是哪几样）
//   moved          留过跳转标记（数据已经搬去别处）
//   pending        还有没迁走的东西：入口脚本是真的，或者有数据而且没留过跳转标记
export function legacyDirState(legacy = legacyDefaultDir()) {
    const out = { exists: false, hasData: false, hasRealScripts: false, hasStubs: false, moved: false, pending: false, dataNames: [] };
    let names;
    try {
        if (!fs.statSync(legacy).isDirectory())
            return out;
        names = fs.readdirSync(legacy);
    }
    catch {
        return out;
    }
    out.exists = true;
    for (const name of names) {
        if (ENTRY_SCRIPTS.includes(name)) {
            if (isForwardingStub(path.join(legacy, name)))
                out.hasStubs = true;
            else
                out.hasRealScripts = true;
        }
        else if (name === 'running' || PIGEON_ENTRIES.includes(name) || isPigeonBackupFile(name)) {
            out.dataNames.push(name);
        }
    }
    out.hasData = out.dataNames.length > 0;
    out.moved = !!readMovedMarker(legacy);
    out.pending = out.hasRealScripts || (out.hasData && !out.moved);
    return out;
}
// 新默认目录里已经有东西了：数据，或者不是 Pigeon 的文件。只有入口脚本、标记文件、锁这些不算（它们不带用户数据）
export function defaultDirOccupied(dir = defaultDataDir()) {
    let names;
    try {
        names = fs.readdirSync(dir);
    }
    catch {
        return false;
    }
    return names.some(n => n !== DATA_MARKER_FILE && !isIgnorableDataDirEntry(n, { isDefault: true }));
}
// 旧目录还有没迁走的东西、新目录又是空的：这会儿照旧用 ~/.pigeon（自动迁移没轮到或者没迁成）。设了 PIGEON_HOME 时不相干
export function usesLegacyDefault() {
    if (process.env.PIGEON_HOME)
        return false;
    const legacy = legacyDefaultDir(), target = defaultDataDir();
    if (sameDirPath(legacy, target))
        return false;
    return legacyDirState(legacy).pending && !defaultDirOccupied(target);
}
export const activeDefaultDir = () => (usesLegacyDefault() ? legacyDefaultDir() : defaultDataDir());
export { sameDirPath };
// 用户主目录下不能直接拿来当数据目录的顶层文件夹本身（不拦它们里面的子目录）
const FORBIDDEN_HOME_DIRS = new Set([
    'desktop', 'documents', 'downloads', 'pictures', 'movies', 'music', 'library', 'applications', 'public', 'sites',
]);
// 用户主目录下整棵子树都禁止拿来当数据目录（别的 agent 的配置目录、Pigeon 自己的设置目录）
const FORBIDDEN_HOME_TREES = [
    '.codex', '.claude', '.cursor', '.gemini', 'library/application support/pigeon',
];
// 不能拿来当数据目录的系统顶层路径本身
const FORBIDDEN_EXACT = new Set([
    '/', '/users', '/applications', '/library', '/system', '/volumes', '/private', '/etc', '/usr', '/bin', '/sbin',
    '/var', '/opt', '/tmp', '/private/tmp', '/private/var', '/private/etc',
]);
// 系统只读/核心目录及其下面一律拒绝
const FORBIDDEN_PREFIXES = ['/system/', '/bin/', '/sbin/', '/usr/'];
export class DataDirUnavailableError extends Error {
    constructor(message, { volume = '', mountPath = '', dir = '' } = {}) {
        super(message);
        this.name = 'DataDirUnavailableError';
        this.code = 'volume_unmounted';
        this.volume = volume;
        this.mountPath = mountPath;
        this.dir = dir;
    }
}
// 提取 /Volumes/<盘名> 挂载根；不是外接盘路径返回 null
export function volumeOfPath(resolved) {
    const m = String(resolved || '').match(/^\/volumes\/([^/]+)(?:\/|$)/i);
    if (!m)
        return null;
    return { volume: m[1], mountPath: `/Volumes/${m[1]}` };
}
// 检查路径所在的外接盘（/Volumes/<盘名>/…）是否已经挂载。
// 防止外接盘未插着时在启动盘的 /Volumes 下建出同名假文件夹。
export function checkVolumeMounted(resolved) {
    const vol = volumeOfPath(resolved);
    if (!vol)
        return { ok: true };
    let st;
    try {
        st = fs.lstatSync(vol.mountPath);
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
        return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath, error: e.message };
    }
    if (st.isSymbolicLink()) {
        try {
            fs.statSync(vol.mountPath);
            return { ok: true };
        }
        catch {
            return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
        }
    }
    try {
        const rootSt = fs.statSync('/Volumes');
        if (st.dev !== rootSt.dev)
            return { ok: true };
        return { ok: false, unmounted: true, volume: vol.volume, mountPath: vol.mountPath };
    }
    catch {
        return { ok: true };
    }
}
export function volumeUnmountedMessage(volume, dir) {
    return `数据目录在磁盘「${volume}」上（${dir}），这个盘现在没接着。请接上「${volume}」后再试，或运行 pigeon data use-default 改回默认目录 ${displayDefaultDir()}（只改设置，原来的数据仍留在「${volume}」上）。`;
}
// 把路径里已经存在的前缀解析成真实路径（跟着符号链接走），不存在的后半段原样接回
export function resolveRealPrefix(p) {
    let head = path.resolve(p);
    const tail = [];
    for (;;) {
        try {
            const real = fs.realpathSync(head);
            return { ok: true, path: tail.length ? path.join(real, ...tail) : real };
        }
        catch (e) {
            if (e.code === 'ELOOP')
                return { ok: false, code: 'invalid', error: `目录路径存在符号链接循环：${p}` };
            if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
                return { ok: true, path: tail.length ? path.join(head, ...tail) : head };
            }
            const up = path.dirname(head);
            if (up === head)
                return { ok: true, path: tail.length ? path.join(head, ...tail) : head };
            tail.unshift(path.basename(head));
            head = up;
        }
    }
}
export function hasDataMarker(dir) {
    try {
        return fs.lstatSync(path.join(dir, DATA_MARKER_FILE)).isFile();
    }
    catch {
        return false;
    }
}
export function writeDataMarker(dir) {
    const f = path.join(dir, DATA_MARKER_FILE);
    if (hasDataMarker(dir))
        return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, created: Date.now() }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
}
export function isLegacyDefaultDataDir(resolved, home = homeDir()) {
    const lower = path.resolve(resolved).toLowerCase();
    const def = defaultDataDir(home).toLowerCase();
    const leg = legacyDefaultDir(home).toLowerCase();
    if (lower !== def && lower !== leg)
        return false;
    for (const name of ['journal.json', 'dispatch.json']) {
        try {
            if (fs.lstatSync(path.join(resolved, name)).isFile())
                return true;
        }
        catch { }
    }
    return false;
}
export function readMovedMarker(dir) {
    try {
        const f = path.join(dir, MOVED_MARKER_FILE);
        if (!fs.lstatSync(f).isFile())
            return null;
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (j && typeof j.to === 'string' && j.to.trim())
            return { to: path.resolve(j.to.trim()), at: Number(j.at) || 0 };
    }
    catch { }
    return null;
}
export function writeMovedMarker(dir, toDir) {
    const f = path.join(dir, MOVED_MARKER_FILE);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, to: path.resolve(toDir), at: Date.now() }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
}
export function removeMovedMarker(dir) {
    try {
        fs.rmSync(path.join(dir, MOVED_MARKER_FILE), { force: true });
    }
    catch { }
}
export function followMovedDir(dir, { home = homeDir(), maxHops = 5 } = {}) {
    let cur = path.resolve(dir);
    const visited = new Set([cur.toLowerCase()]);
    for (let i = 0; i < maxHops; i++) {
        const m = readMovedMarker(cur);
        if (!m)
            break;
        const next = path.resolve(m.to);
        if (visited.has(next.toLowerCase()))
            break;
        const v = validateStorageDir(next, { home, checkContents: false });
        if (!v.ok || !v.resolved)
            break;
        visited.add(next.toLowerCase());
        cur = v.resolved;
    }
    return cur;
}
function checkStoragePathRules(resolved, resolvedHome, rawInput) {
    const lower = resolved.toLowerCase();
    const homeLower = resolvedHome.toLowerCase();
    if (FORBIDDEN_EXACT.has(lower) || FORBIDDEN_PREFIXES.some(p => lower.startsWith(p))) {
        return { ok: false, code: 'forbidden', error: `不能把系统目录本身（${resolved}）当成数据目录，请指定专门的子目录。` };
    }
    // /Volumes/<盘名> 这一层本身拒绝（其下子目录允许）
    if (lower.startsWith('/volumes/')) {
        const volRest = lower.slice('/volumes/'.length);
        if (volRest && !volRest.includes('/')) {
            return { ok: false, code: 'forbidden', error: `不能直接把磁盘根目录（${resolved}）当成数据目录，请在其下建专门的子目录（如 ${resolved}/pigeon）。` };
        }
    }
    if (lower === homeLower || homeLower.startsWith(lower + '/')) {
        return { ok: false, code: 'forbidden', error: '不能把用户主目录（HOME）或其上级目录当成数据目录。' };
    }
    if (lower.startsWith(homeLower + '/')) {
        const rel = lower.slice(homeLower.length + 1);
        if (!rel.includes('/') && FORBIDDEN_HOME_DIRS.has(rel)) {
            return { ok: false, code: 'forbidden', error: `不能直接把 ${rawInput} 本身当成数据目录，请在其下建专门的子目录（如 ${rawInput.replace(/\/+$/, '')}/pigeon）。` };
        }
        for (const tree of FORBIDDEN_HOME_TREES) {
            if (rel === tree || rel.startsWith(tree + '/')) {
                return { ok: false, code: 'forbidden', error: `不能把 ${resolved} 当成数据目录（位于受保护的应用配置目录内）。` };
            }
        }
    }
    return null;
}
// 校验数据目录 / 临时目录。Node 与 Swift（mac/Sources/Pigeon/Paths.swift）跑同一份用例 tests/fixtures/storage-path-cases.json。
// kind: 'dataDir' | 'tmpDir'；checkContents 为真时会查磁盘上的已有目录是否为空或带 .pigeon-data 标记。
export function validateStorageDir(raw, { home = homeDir(), checkContents = false, kind = 'dataDir' } = {}) {
    const s = String(raw ?? '').trim();
    if (!s)
        return { ok: true, empty: true, resolved: '' };
    if (/[\0\r\n]/.test(s))
        return { ok: false, code: 'invalid', error: '目录路径不能包含控制字符或换行。' };
    if (s === '~')
        return { ok: false, code: 'forbidden', error: '不能把用户主目录（~）本身当成数据目录。' };
    if (s.startsWith('~') && !s.startsWith('~/')) {
        return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不支持 ~user/ 写法。' };
    }
    if (!s.startsWith('/') && !s.startsWith('~/')) {
        return { ok: false, code: 'not_absolute', error: '目录必须写绝对路径（以 / 开头）或以 ~/ 开头，不能用相对路径。' };
    }
    const resolvedHome = path.resolve(home);
    const expanded = s.startsWith('~/') ? path.join(resolvedHome, s.slice(2)) : s;
    const collapsed = expanded.replace(/\/{2,}/g, '/');
    const resolved = path.resolve(collapsed);
    const literalErr = checkStoragePathRules(resolved, resolvedHome, s);
    if (literalErr)
        return literalErr;
    // 解析已存在前缀的真实路径（跟着符号链接走），再用同一套规则判一次
    const realTarget = resolveRealPrefix(resolved);
    if (!realTarget.ok)
        return realTarget;
    const realHomeRes = resolveRealPrefix(resolvedHome);
    const realHome = realHomeRes.ok ? realHomeRes.path : resolvedHome;
    const realErr = checkStoragePathRules(realTarget.path, realHome, s);
    if (realErr)
        return realErr;
    if (checkContents) {
        const vol = checkVolumeMounted(resolved);
        if (!vol.ok) {
            return { ok: false, code: 'volume_unmounted', volume: vol.volume, mountPath: vol.mountPath, error: volumeUnmountedMessage(vol.volume, resolved) };
        }
        const realVol = checkVolumeMounted(realTarget.path);
        if (!realVol.ok) {
            return { ok: false, code: 'volume_unmounted', volume: realVol.volume, mountPath: realVol.mountPath, error: volumeUnmountedMessage(realVol.volume, resolved) };
        }
        let st;
        try {
            st = fs.statSync(resolved);
        }
        catch (e) {
            if (e.code === 'ENOENT')
                return { ok: true, empty: false, resolved };
            return { ok: false, code: 'io', error: `读不了这个目录：${e.message}` };
        }
        if (!st.isDirectory()) {
            return { ok: false, code: 'not_directory', error: `这个路径已存在且不是文件夹：${resolved}` };
        }
        let names;
        try {
            names = fs.readdirSync(resolved).filter(n => n !== '.DS_Store');
        }
        catch (e) {
            return { ok: false, code: 'io', error: `读不了目录里的内容：${e.message}` };
        }
        if (names.length > 0) {
            if (kind === 'tmpDir') {
                const okTmp = names.every(n => n === 'agy-resume.command');
                if (!okTmp) {
                    return { ok: false, code: 'not_empty', error: `临时目录里已有其他文件（${resolved}），请换一个空目录或新目录。` };
                }
            }
            else {
                const isDefault = resolved.toLowerCase() === defaultDataDir(resolvedHome).toLowerCase();
                const remaining = names.filter(n => !isIgnorableDataDirEntry(n, { isDefault }));
                if (remaining.length > 0) {
                    const marked = hasDataMarker(resolved);
                    if (!marked) {
                        // 默认目录（新的 ~/.config/pigeon，或者以前的 ~/.pigeon）没有标记时凭 journal.json / dispatch.json 认一次，补上标记
                        if (isLegacyDefaultDataDir(resolved, resolvedHome)) {
                            try {
                                writeDataMarker(resolved);
                            }
                            catch { }
                        }
                        else if (isDefault && readMovedMarker(resolved)) {
                            // 默认目录之前搬走留了跳转标记，搬回默认目录时允许
                        }
                        else {
                            return { ok: false, code: 'not_empty', error: `目标目录不为空且缺少 Pigeon 标记文件（${DATA_MARKER_FILE}）：${resolved}，请选一个空目录或新目录。` };
                        }
                    }
                }
            }
        }
    }
    return { ok: true, empty: false, resolved };
}
export const expandHome = p => {
    const s = String(p || '').trim();
    if (!s)
        return '';
    if (s === '~')
        return homeDir();
    if (s.startsWith('~/'))
        return path.join(homeDir(), s.slice(2));
    return path.resolve(s);
};
// 入口脚本（pigeon-mcp、codex-hook.sh、dsh-mcp.patch.yml）与全局搬家状态（.pigeon-moving.json）固定留在默认目录（~/.config/pigeon 或 $XDG_CONFIG_HOME/pigeon；
// 旧的 ~/.pigeon 还没迁走时仍是 ~/.pigeon；测试设了 PIGEON_HOME 时走 PIGEON_HOME），不跟着 storage.dataDir 搬走
export const entryDir = () => (process.env.PIGEON_HOME ? path.resolve(expandHome(process.env.PIGEON_HOME)) : activeDefaultDir());
export const movingMarkerFile = () => path.join(entryDir(), MOVING_MARKER_FILE);
export function dataDirState(raw = readSettingsFile().raw) {
    if (process.env.PIGEON_HOME) {
        const dir = path.resolve(expandHome(process.env.PIGEON_HOME));
        const vol = checkVolumeMounted(dir);
        return {
            dir,
            configured: '',
            envOverride: true,
            unmounted: !vol.ok,
            volume: vol.volume || '',
            mountPath: vol.mountPath || '',
            error: !vol.ok ? volumeUnmountedMessage(vol.volume, dir) : '',
        };
    }
    const cfg = storageConfig(raw).dataDir;
    let dir = '';
    if (cfg) {
        const v = validateStorageDir(cfg);
        if (v.ok && v.resolved)
            dir = v.resolved;
    }
    if (!dir)
        dir = activeDefaultDir();
    const vol = checkVolumeMounted(dir);
    return {
        dir,
        configured: cfg,
        envOverride: false,
        unmounted: !vol.ok,
        volume: vol.volume || '',
        mountPath: vol.mountPath || '',
        error: !vol.ok ? volumeUnmountedMessage(vol.volume, dir) : '',
    };
}
export const pigeonDir = () => dataDirState().dir;
// 写盘前确保数据目录可用（外接盘未挂载直接报错、不建假目录）并写好 .pigeon-data 标记
// 跳转标记只用于“拿着旧路径的进程”，设置明确指向的当前目录不被旧的 .pigeon-moved 带走
export function ensureDataDir(dir = pigeonDir()) {
    const resolved = path.resolve(dir);
    const configured = path.resolve(pigeonDir());
    const target = resolved.toLowerCase() === configured.toLowerCase() ? resolved : followMovedDir(resolved);
    const vol = checkVolumeMounted(target);
    if (!vol.ok)
        throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, target), { ...vol, dir: target });
    const existed = fs.existsSync(target);
    if (!existed) {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
        writeDataMarker(target);
        return target;
    }
    if (!hasDataMarker(target)) {
        const tLower = path.resolve(target).toLowerCase();
        const isDefault = tLower === defaultDataDir().toLowerCase() || tLower === activeDefaultDir().toLowerCase();
        let empty = false;
        try {
            empty = fs.readdirSync(target).filter(n => !isIgnorableDataDirEntry(n, { isDefault })).length === 0;
        }
        catch { }
        if (empty || isDefault || isLegacyDefaultDataDir(target)) {
            try {
                writeDataMarker(target);
            }
            catch { }
        }
    }
    return target;
}
export const tmpDir = () => {
    const cfg = storageConfig().tmpDir;
    if (cfg) {
        const v = validateStorageDir(cfg, { kind: 'tmpDir' });
        if (v.ok && v.resolved)
            return v.resolved;
    }
    return path.join(pigeonDir(), 'tmp');
};
export const codexHome = () => process.env.CODEX_HOME || path.join(homeDir(), '.codex');
export const journalFile = () => path.join(pigeonDir(), 'journal.json');
export const loftsFile = () => path.join(pigeonDir(), 'lofts.json');
export const runsDir = () => path.join(pigeonDir(), 'runs');
// 派活产出的收件箱：<数据目录>/outputs/<任务编号>/
export const outputsDir = () => path.join(pigeonDir(), 'outputs');
export const runningDir = () => path.join(pigeonDir(), 'running');
