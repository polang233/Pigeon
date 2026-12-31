// 由 core/src/lib/changes.mts 生成，请勿直接修改。
// 只比较任务前后的工作树。Git 提供路径和对象编号，磁盘上只暂存偏离基准的指纹。
// 多个派活进程可以在同一棵树上工作，记录重叠时段，不能据此认定是谁改的。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureDataDir, isSameHost, pidAlive, pigeonDir, readMovingMarker, runsDir, withLockSync, writeJsonAtomic } from './common.mjs';
import { isBandId, isRunId, runMetaFile } from './proc.mjs';
import { TERMINAL } from './journal.mjs';
const exec = promisify(execFile);
const MiB = 1024 * 1024;
const budget = () => ({ end: performance.now() + 2000, bytes: 16 * MiB, partial: false, truncated: false });
const overLimit = e => e instanceof RangeError || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || !!e.killed;
const unavailable = () => ({ state: 'unavailable', files: [], concurrent: [], truncated: false });
const validId = id => typeof id === 'string' && (isRunId(id) || isBandId(id));
const validHead = id => typeof id === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
const digest = value => createHash('sha256').update(value).digest('hex');
const inside = (root, file) => file === root || file.startsWith(root + path.sep);
const safeName = s => typeof s === 'string' && !/[\0\\\uFFFD]|^[a-z]:/i.test(s)
    && s.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
// 不用 status / diff-files，它们刷新索引时可能对工作树内容跑 clean 过滤器。
// 不继承调用方指定的仓库、索引、配置注入或跟踪输出，也禁止按需下载远端对象。
async function git(cwd, args, b) {
    const { HOME, XDG_CONFIG_HOME, GIT_CEILING_DIRECTORIES } = process.env;
    const timeout = Math.ceil(b.end - performance.now());
    if (timeout <= 0)
        throw new RangeError();
    // cwd 是接活的项目，不能用它或调用方的 PATH 查找 Git。系统 Git 不可用就放弃比对。
    const git = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe') : '/usr/bin/git';
    const { stdout } = await exec(git, [
        '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
        '-c', 'core.untrackedCache=false', ...args,
    ], {
        cwd, timeout, windowsHide: true, killSignal: 'SIGKILL', maxBuffer: 8 * MiB,
        env: { PATH: process.platform === 'win32' ? path.dirname(git) : '/usr/bin:/bin', HOME, XDG_CONFIG_HOME, GIT_CEILING_DIRECTORIES, LC_ALL: 'C',
            GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' },
    });
    return stdout;
}
async function repository(cwd, b) {
    if (!cwd || typeof cwd !== 'string')
        throw new Error();
    const real = fs.realpathSync(cwd);
    const top = await git(real, ['rev-parse', '--show-toplevel'], b);
    if (!path.isAbsolute(top))
        throw new Error();
    const root = fs.realpathSync(top.replace(/\n$/, ''));
    if (!inside(root, real))
        throw new Error();
    return { root, key: digest(root) };
}
async function headOf(root, b) {
    try {
        const id = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], b)).trim();
        if (!validHead(id))
            throw new Error();
        return id;
    }
    catch (e) {
        if (e.code === 1)
            return ''; // 刚初始化，还没有第一笔提交
        throw e;
    }
}
// --debug 只用来复用索引里未变的文件指纹，避免读一遍整个项目。格式不认识就停止比对。
// -z 下未跟踪文件只有名字，已跟踪文件在名字的 NUL 后还有五行缓存信息。
function indexOf(text) {
    const index = new Map();
    const record = /(?:\? ([^\0]+)\0|([A-Z]) (\d{6}) ([a-f0-9]+) [0-3]\t([^\0]+)\0  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: .*\n  uid: .*\n  size: (\d+)\tflags: .*\n)/y;
    for (let pos = 0; pos < text.length;) {
        if (index.size >= 50000)
            throw new RangeError();
        const m = record.exec(text);
        if (!m)
            throw new Error();
        pos = record.lastIndex;
        const [, other, tag, mode, oid, name, cs, cn, ms, mn, size] = m;
        if (other)
            index.set(other, { staged: '' });
        else
            index.set(name, { staged: mode + oid, tag, size,
                ctime: BigInt(cs) * 1000000000n + BigInt(cn), mtime: BigInt(ms) * 1000000000n + BigInt(mn) });
    }
    return index;
}
function treeOf(text) {
    const tree = new Map();
    for (const line of text.split('\0')) {
        if (!line)
            continue;
        if (tree.size >= 50000)
            throw new RangeError();
        const m = /^(\d{6}) (?:blob|commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
        if (!m)
            throw new Error();
        tree.set(m[3], m[1] + m[2]);
    }
    return tree;
}
// 父目录若已被替换为符号链接，原来下面的文件算删除，绝不顺着链接读目标目录。
function fingerprint(root, name, entry, algorithm, dirs, b, added) {
    const file = path.join(root, name);
    let dir = root;
    for (const part of name.split('/').slice(0, -1)) {
        dir = path.join(dir, part);
        if (!dirs.has(dir)) {
            if (!fs.lstatSync(dir).isDirectory())
                return '';
            dirs.add(dir);
        }
    }
    const st = fs.lstatSync(file, { bigint: true });
    if (st.isDirectory())
        return '';
    const mode = st.isSymbolicLink() ? '120000' : (st.mode & 64n) ? '100755' : '100644';
    if (!st.isFile() && !st.isSymbolicLink())
        throw new Error();
    if (added)
        return mode; // 开始时没有这个文件，确认存在即可，不读新文件的内容
    if (entry?.ctime === st.ctimeNs && entry.mtime === st.mtimeNs && entry.size === String(st.size)
        && entry.staged.startsWith(mode))
        return entry.staged;
    let data;
    if (st.isSymbolicLink())
        data = fs.readlinkSync(file, { encoding: 'buffer' });
    else {
        if (st.size > 2 * MiB) {
            b.partial = true;
            return mode + ':' + st.size + ':' + st.mtimeNs + ':' + st.ctimeNs;
        }
        const n = Number(st.size);
        if (n > b.bytes) {
            b.truncated = true;
            return null;
        }
        b.bytes -= n;
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const opened = fs.fstatSync(fd, { bigint: true });
            if (!opened.isFile() || opened.ino !== st.ino || opened.dev !== st.dev || opened.size !== st.size)
                throw new Error();
            data = Buffer.allocUnsafe(n);
            if (fs.readSync(fd, data, 0, n, 0) !== n)
                throw new Error();
        }
        finally {
            fs.closeSync(fd);
        }
    }
    return mode + createHash(algorithm).update('blob ' + data.length + '\0').update(data).digest('hex');
}
// 两次都对照开始时的树，任务期间即使暂存、提交或还原，也按磁盘上的净变化算。
// 初次只保存已有改动（含已删除的路径）。收尾还要复查先前未跟踪、现在可能被忽略的文件。
async function scan(root, head, b, before) {
    if (head !== '' && !validHead(head))
        throw new Error();
    const index = indexOf(await git(root, ['ls-files', '-tz', '--stage', '--debug', '--cached', '--others', '--exclude-standard'], b));
    const tree = head ? treeOf(await git(root, ['ls-tree', '-rz', head], b)) : new Map();
    const algorithm = head ? (head.length === 64 ? 'sha256' : 'sha1') : (await git(root, ['rev-parse', '--show-object-format'], b)).trim();
    if (algorithm !== 'sha1' && algorithm !== 'sha256')
        throw new Error();
    const prior = new Map(before?.dirty);
    const names = [...new Set([...index.keys(), ...tree.keys(), ...prior.keys()])].sort();
    const dirty = [], files = [], dirs = new Set();
    let cutoff = null, bytes = 0;
    for (const name of names) {
        // 基准只扫了一部分时，不能把后半段原有的未跟踪文件当成新增。
        if (before?.cutoff && name >= before.cutoff)
            break;
        if (performance.now() >= b.end || dirty.length >= 4096 || bytes >= MiB) {
            cutoff = name;
            b.truncated = true;
            break;
        }
        const entry = index.get(name), original = tree.get(name) || '', staged = entry?.staged || '';
        const preexisting = prior.has(name);
        const old = preexisting ? prior.get(name) : original;
        if (!safeName(name) || original.startsWith('160000') || staged.startsWith('160000') || entry?.tag === 'S') {
            b.partial = true;
            continue;
        }
        let current;
        try {
            current = fingerprint(root, name, entry, algorithm, dirs, b, before && old === '');
        }
        catch (e) {
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR')
                current = '';
            else {
                current = null;
                b.partial = true;
            }
        }
        if (!before) {
            if (current !== original || staged !== original || entry?.tag === 'M') {
                dirty.push([name, current]);
                bytes += Buffer.byteLength(name) + 100;
            }
            continue;
        }
        if (old === null || current === null || current === old)
            continue;
        bytes += Buffer.byteLength(name);
        if (files.length >= 100 || bytes > 16384) {
            b.truncated = true;
            break;
        }
        files.push({ path: name, kind: !old ? 'added' : !current ? 'deleted' : 'modified', preexisting });
    }
    const truncated = b.truncated || !!before?.truncated;
    const partial = truncated || b.partial || !!before?.partial;
    return before ? { state: partial ? 'partial' : 'ok', files, concurrent: [], truncated }
        : { head, dirty, cutoff, partial, truncated };
}
// 快照和短期并发名单都在 runs，名单按工作树分开。锁内只做双向登记和清理，不运行 Git。
const peerLifetime = 24 * 60 * 60 * 1000;
const snapshotFile = (dir, id) => path.join(dir, id + '.changes.json');
function readPrivate(file) {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st)
        return null;
    if (!st.isFile() || st.size > 3 * MiB)
        throw new Error();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}
// 应用也能先于插件回收孤儿 run，只改 meta，留下的快照不能算作仍在运行。
// 记录缺失或读不准时保留并发提示。纸条可能先记 stopped 再由看护进程收尾。
function endedTasks(dir) {
    let notes;
    return id => {
        try {
            if (isRunId(id)) {
                const meta = readPrivate(runMetaFile(id, dir));
                return (meta?.id ?? meta?.task_id) === id && ['done', 'failed', 'stopped'].includes(meta.status);
            }
            if (!notes) {
                notes = new Map();
                const journal = readPrivate(path.join(path.dirname(dir), 'journal.json'));
                for (const note of journal?.notes || [])
                    notes.set(note?.band, note);
            }
            const note = notes.get(id);
            if (!TERMINAL.has(note?.state))
                return false;
            const { watcher, machine } = note.track || {};
            return !watcher || (isSameHost(machine) && !pidAlive(watcher));
        }
        catch {
            return false;
        }
    };
}
function peers(dir, key, id, start) {
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))
        throw new Error();
    const file = path.join(dir, '.active-' + key + '.changes.json');
    return withLockSync(file, () => {
        const list = readPrivate(file) || [];
        const now = Date.now();
        const ended = endedTasks(dir);
        const others = list.filter((x) => {
            if (!validId(x?.id) || x.id === id || !Number.isSafeInteger(x.at) || !Array.isArray(x.peers))
                return false;
            const snapshot = snapshotFile(dir, x.id);
            if (!fs.existsSync(snapshot))
                return false;
            if (now - x.at < peerLifetime && (!start || !ended(x.id)))
                return true;
            // 只清本工作树的私有快照，不改已登记的历史重叠关系。
            try {
                if (readPrivate(snapshot)?.key === key)
                    fs.unlinkSync(snapshot);
            }
            catch { }
            return false;
        });
        if (start) {
            for (const x of others)
                if (!x.peers.includes(id))
                    x.peers.push(id);
            others.push({ id, at: now, peers: others.map(x => x.id) });
        }
        if (others.length)
            writeJsonAtomic(file, others);
        else
            fs.rmSync(file, { force: true });
        const previous = list.find(x => x?.id === id)?.peers;
        return Array.isArray(previous) ? previous.filter(x => validId(x) && x !== id) : [];
    }, { tries: 6 });
}
function storage(root) {
    if (readMovingMarker())
        throw new Error();
    const data = pigeonDir();
    // 自定义的数据目录可能就在工作树里，连中间目录是链接的情形也要避开。
    let ancestor = data;
    while (!fs.existsSync(ancestor))
        ancestor = path.dirname(ancestor);
    if (inside(root, fs.realpathSync(ancestor)))
        throw new Error();
    const dir = path.join(ensureDataDir(data), 'runs');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory() || inside(root, fs.realpathSync(dir)))
        throw new Error();
    return dir;
}
export async function beginChanges({ id, cwd }) {
    if (!validId(id))
        return;
    const b = budget();
    try {
        const { root, key } = await repository(cwd, b);
        const dir = storage(root);
        const file = snapshotFile(dir, id);
        // 先留工作树标识，扫描中途被强杀时，回收进程也能从并发名单撤掉本任务。
        writeJsonAtomic(file, { key });
        try {
            peers(dir, key, id, true);
            let snapshot;
            try {
                snapshot = await scan(root, await headOf(root, b), b);
            }
            catch (e) {
                snapshot = { truncated: overLimit(e) };
            }
            if (!readMovingMarker() && fs.existsSync(file))
                writeJsonAtomic(file, { key, ...snapshot });
        }
        catch {
            discardChanges(id, dir);
        }
    }
    catch { /* 取不到基准不能影响派活 */ }
}
// 被强杀后可能隔很久才回收，不能把这段时间的变化当成任务结果。
export function discardChanges(id, dir, result = unavailable()) {
    if (!validId(id))
        return result;
    try {
        dir ??= runsDir();
        if (readMovingMarker() || !fs.lstatSync(dir).isDirectory())
            return result;
        const file = snapshotFile(dir, id);
        const saved = readPrivate(file);
        if (!saved)
            return result;
        result.concurrent = peers(dir, saved.key, id, false);
        fs.unlinkSync(file);
    }
    catch {
        if (result.state === 'ok')
            result.state = 'partial';
    }
    return result;
}
export async function finishChanges({ id, cwd }) {
    if (!validId(id))
        return unavailable();
    const b = budget();
    let dir, result = unavailable();
    try {
        dir = runsDir();
        if (readMovingMarker() || !fs.lstatSync(dir).isDirectory())
            return result;
        const before = readPrivate(snapshotFile(dir, id));
        if (!before)
            return result;
        if (Array.isArray(before.dirty)) {
            const { root, key } = await repository(cwd, b);
            if (key === before.key)
                result = await scan(root, before.head, b, before);
        }
        else if (before.truncated)
            result = { ...result, state: 'partial', truncated: true };
    }
    catch (e) {
        if (overLimit(e))
            result = { ...result, state: 'partial', truncated: true };
    }
    return dir ? discardChanges(id, dir, result) : result;
}
