// 由 core/src/lib/storage/scan.mts 生成，请勿直接修改。
import fs from 'node:fs';
import path from 'node:path';
import { pigeonDir, readJson, pidAlive, CODEX_DEFAULTS, DATA_MARKER_FILE, MOVED_MARKER_FILE, DSH_PATCH_FILE, PIGEON_ENTRIES, isPigeonBackupFile, isPigeonLockOrTemp, } from '../common.mjs';
import { tilde } from '../catalog.mjs';
// 自定义目录下 reset 清理时允许删的固定条目（含运行中锁、标记文件、各类锁、DSH 补丁）；永远不整个删掉用户指定的目录
export const PIGEON_CUSTOM_RESET_ENTRIES = [
    ...PIGEON_ENTRIES, 'running', DATA_MARKER_FILE, MOVED_MARKER_FILE, DSH_PATCH_FILE,
    'journal.json.lock', 'lofts.json.lock', 'running.lock',
];
const RESET_SET = new Set(PIGEON_CUSTOM_RESET_ENTRIES);
// 扫描自定义数据目录里所有属于 Pigeon 的文件/子目录（固定清单 + .bad-* + 锁/临时文件）
export function listCustomResetTargets(dir) {
    let names = [];
    try {
        names = fs.readdirSync(dir);
    }
    catch {
        return [];
    }
    return names.filter(n => RESET_SET.has(n) || isPigeonBackupFile(n) || isPigeonLockOrTemp(n));
}
const IN_FLIGHT_STATES = new Set(['asking', 'queued', 'flying', 'delivered']);
export const exists = p => { try {
    fs.lstatSync(p);
    return true;
}
catch {
    return false;
} };
export function measure(p) {
    let size = 0, files = 0;
    const walk = q => {
        let st;
        try {
            st = fs.lstatSync(q);
        }
        catch {
            return;
        }
        if (st.isDirectory()) {
            let names = [];
            try {
                names = fs.readdirSync(q);
            }
            catch {
                return;
            }
            for (const n of names)
                walk(path.join(q, n));
        }
        else {
            size += st.size;
            files++;
        }
    };
    walk(p);
    return { size, files };
}
export function fmtSize(n) {
    if (!n || n <= 0)
        return '0 B';
    if (n < 1024)
        return `${n} B`;
    if (n < 1048576)
        return `${Math.round(n / 1024)} KB`;
    return `${(n / 1048576).toFixed(1)} MB`;
}
// 一件活复制进项目的图：meta 里的 copied；旧记录没有 copied 字段，按 files 算
export const projectCopiesOf = m => (Array.isArray(m?.copied) ? m.copied : Array.isArray(m?.files) ? m.files : []);
// 从 runs/*.meta.json 统计复制进项目的图在哪些目录、总大小
export function imageStats(dataDir, imageDir) {
    const runs = path.join(dataDir, 'runs');
    const dirs = new Set();
    const seenFiles = new Set();
    let size = 0, files = 0;
    let names = [];
    try {
        names = fs.readdirSync(runs).filter(n => n.endsWith('.meta.json'));
    }
    catch { }
    for (const n of names) {
        const m = readJson(path.join(runs, n), null);
        for (const f of projectCopiesOf(m)) {
            if (typeof f !== 'string' || !f || seenFiles.has(f))
                continue;
            seenFiles.add(f);
            dirs.add(path.dirname(f));
            try {
                const st = fs.statSync(f);
                if (st.isFile()) {
                    size += st.size;
                    files++;
                }
            }
            catch { }
        }
    }
    return {
        dirs: [...dirs].sort().map(tilde),
        size,
        files,
        display: imageDir || CODEX_DEFAULTS.imageDir,
    };
}
// 查当前数据目录里有没有在路上的活（journal.json 里未终结的纸条 + running/ 里还活着的 pigeon run）
export function findInFlightTasks(dir = pigeonDir()) {
    const busy = [];
    const j = readJson(path.join(dir, 'journal.json'), null);
    for (const n of Array.isArray(j?.notes) ? j.notes : []) {
        if (n && IN_FLIGHT_STATES.has(n.state)) {
            busy.push({ id: String(n.band || ''), kind: 'note', state: n.state, title: String(n.preview || n.to?.title || n.band || '') });
        }
    }
    const runLockDir = path.join(dir, 'running');
    let names = [];
    try {
        names = fs.readdirSync(runLockDir);
    }
    catch { }
    for (const name of names) {
        const dot = name.indexOf('.');
        if (dot <= 0)
            continue;
        const pid = Number(name.slice(0, dot));
        const taskId = name.slice(dot + 1);
        if (!pid || !taskId || !pidAlive(pid))
            continue;
        const meta = readJson(path.join(dir, 'runs', `${taskId}.meta.json`), null);
        busy.push({ id: taskId, kind: 'run', state: 'running', title: String(meta?.title || taskId) });
    }
    return busy;
}
