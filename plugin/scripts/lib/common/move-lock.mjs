// 由 core/src/lib/common/move-lock.mts 生成，请勿直接修改。
import { replaceFile } from '../windows.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { t } from '../i18n.mjs';
import { homeDir, isSameHost, bootTimeMs, procStartTimeMs, sleep, pidAlive } from './text.mjs';
import { request } from './hub-client.mjs';
import { settingsFiles, storageConfig, diffObj } from './settings.mjs';
import { DATA_MARKER_FILE, MOVING_MARKER_FILE, DSH_PATCH_FILE, legacyDefaultDir, defaultDataDir, ENTRY_SCRIPTS, writeForwardingStub, PIGEON_ENTRIES, isPigeonBackupFile, activeDefaultDir, DataDirUnavailableError, checkVolumeMounted, volumeUnmountedMessage, writeDataMarker, writeMovedMarker, removeMovedMarker, validateStorageDir, movingMarkerFile, } from './data-paths.mjs';
import { writeJsonAtomic, readJson, readJsonStrict } from './json-files.mjs';
// 自动迁移没迁成时在标准错误里说一句：每个进程只说一次
let migrateWarned = false;
export function warnMigrateOnce(msg) {
    if (migrateWarned || !msg)
        return false;
    migrateWarned = true;
    process.stderr.write(msg.endsWith('\n') ? msg : `${msg}\n`);
    return true;
}
// 迁移自己改别人的配置、记台账时用：这时全局搬家标记是自己的，不能等它；台账直接记到迁完后的数据目录
let selfMoveBypass = null;
export function setSelfMoveBypass(val) { selfMoveBypass = val || null; }
export function getSelfMoveBypass() { return selfMoveBypass; }
// 给人看的路径：HOME 换成 ~
const tildePath = p => { const h = path.resolve(homeDir()); return p === h ? '~' : String(p).startsWith(h + path.sep) ? '~' + String(p).slice(h.length) : p; };
export class StorageMovingError extends Error {
    constructor(message) {
        super(message);
        this.name = 'StorageMovingError';
        this.code = 'storage_moving';
    }
}
/* ---------- 全局搬家标记与崩溃恢复 ---------- */
// 放在 entryDir()/.pigeon-moving.json（固定位置，不跟着数据目录搬走）。
// 记着 { version, pid, host, token, startedAt, updatedAt, from, to, settingValue, phase, total, done, moved, current, createdTarget }。
// 任何写数据目录的命令先看它：进程还活着就等（有上限）或拒绝；进程已经不在了就自动把半路搬的文件搬回旧目录（或补完已提交的收尾），并清掉留下的锁。
function readMovingMarkerAt(f) {
    let st;
    try {
        st = fs.lstatSync(f);
    }
    catch (e) {
        if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'))
            return null;
        return { corrupt: true, ioError: true, alive: true, file: f, mtimeMs: Date.now(), error: e?.message || String(e) };
    }
    if (!st.isFile())
        return null;
    let text = '';
    try {
        text = fs.readFileSync(f, 'utf8');
    }
    catch (e) {
        if (e && e.code === 'ENOENT')
            return null;
        return { corrupt: true, ioError: true, alive: true, file: f, mtimeMs: st.mtimeMs, error: e?.message || String(e) };
    }
    let data = null;
    try {
        data = JSON.parse(text);
    }
    catch {
        return { corrupt: true, alive: (Date.now() - st.mtimeMs) < 5000, file: f, mtimeMs: st.mtimeMs };
    }
    if (!data || typeof data !== 'object') {
        return { corrupt: true, alive: (Date.now() - st.mtimeMs) < 5000, file: f, mtimeMs: st.mtimeMs };
    }
    const sameHost = isSameHost(data.host);
    let alive = false;
    if (data.stopped === true) {
        alive = false;
    }
    else if (sameHost) {
        const pid = Number(data.pid);
        const startedAt = Number(data.startedAt) || 0;
        const updatedAt = Number(data.updatedAt) || 0;
        const boot = bootTimeMs();
        const beforeBoot = (startedAt > 0 && startedAt < boot - 2000) || (!startedAt && updatedAt > 0 && updatedAt < boot - 2000);
        if (!beforeBoot && pidAlive(pid)) {
            const actualStart = procStartTimeMs(pid);
            if (actualStart > 0) {
                const recordedStart = Number(data.pidStartAt) || 0;
                if (recordedStart > 0 && Math.abs(actualStart - recordedStart) > 5000) {
                    alive = false;
                }
                else if (startedAt > 0 && actualStart > startedAt + 5000) {
                    alive = false;
                }
                else {
                    alive = true;
                }
            }
            else {
                // 拿不准是死是活时按活处理，绝不误触发恢复
                alive = true;
            }
        }
    }
    else {
        alive = (Date.now() - (Number(data.updatedAt) || st.mtimeMs)) < 300000;
    }
    return { ...data, alive, file: f, mtimeMs: st.mtimeMs };
}
// 标记在入口目录里；默认目录正从 ~/.pigeon 迁到 ~/.config/pigeon 的前后，新旧两个位置都看一眼
export function readMovingMarker() {
    const primary = movingMarkerFile();
    const first = readMovingMarkerAt(primary);
    if (first || process.env.PIGEON_HOME)
        return first;
    for (const dir of [defaultDataDir(), legacyDefaultDir()]) {
        const alt = path.join(dir, MOVING_MARKER_FILE);
        if (path.resolve(alt).toLowerCase() === path.resolve(primary).toLowerCase())
            continue;
        const m = readMovingMarkerAt(alt);
        if (m)
            return m;
    }
    return null;
}
export function safeMovingLogPath(entryRoot, logFile) {
    const name = String(logFile || '').trim();
    if (!name || path.basename(name) !== name || !/^\.pigeon-moving-[a-z0-9]+\.log$/.test(name))
        return '';
    return path.join(entryRoot, name);
}
export function removeMovingMarkerIfToken(file, expectedToken, { logFile = '' } = {}) {
    try {
        const cur = readJson(file, null);
        if (!cur || typeof cur !== 'object')
            return false;
        if (String(cur.token || '') !== String(expectedToken || ''))
            return false;
        const lf = safeMovingLogPath(path.dirname(file), logFile || cur.logFile);
        fs.rmSync(file, { force: true });
        if (lf) {
            try {
                fs.rmSync(lf, { force: true });
            }
            catch { }
        }
        return true;
    }
    catch {
        return false;
    }
}
export function readMovingLog(entryRoot, logFile) {
    if (!logFile)
        return { hasPlan: false, missing: true, noLogFile: true, badLines: 0, planned: [], done: [], unmatchedBegin: [] };
    const full = safeMovingLogPath(entryRoot, logFile);
    if (!full)
        return { hasPlan: false, missing: true, badLines: 0, planned: [], done: [], unmatchedBegin: [], error: '搬家日志路径无效' };
    let text = '';
    try {
        text = fs.readFileSync(full, 'utf8');
    }
    catch (e) {
        return { hasPlan: false, missing: true, badLines: 0, planned: [], done: [], unmatchedBegin: [], error: e.message };
    }
    let hasPlan = false;
    let badLines = 0;
    const planned = [];
    const done = [];
    const doneSet = new Set();
    const begun = [];
    for (const line of text.split('\n')) {
        const s = line.trim();
        if (!s)
            continue;
        let obj;
        try {
            obj = JSON.parse(s);
        }
        catch {
            badLines++;
            continue;
        }
        if (!obj || typeof obj !== 'object') {
            badLines++;
            continue;
        }
        if (obj.op === 'plan' && Array.isArray(obj.files) && obj.files.every(x => typeof x === 'string' && x)) {
            hasPlan = true;
            for (const rel of obj.files)
                planned.push(rel);
        }
        else if (obj.op === 'begin' && typeof obj.rel === 'string' && obj.rel) {
            begun.push(obj.rel);
        }
        else if (obj.op === 'done' && typeof obj.rel === 'string' && obj.rel) {
            done.push(obj.rel);
            doneSet.add(obj.rel);
        }
    }
    const unmatchedBegin = begun.filter(rel => !doneSet.has(rel));
    return { hasPlan, missing: false, badLines, planned, done, unmatchedBegin };
}
export function collectManifestFiles(rootDir) {
    const files = [];
    const errors = [];
    let topNames;
    try {
        topNames = fs.readdirSync(rootDir);
    }
    catch (e) {
        return { ok: false, files: [], errors: [`无法扫描目录（${rootDir}）：${e.message}`] };
    }
    const entrySet = new Set(PIGEON_ENTRIES);
    const roots = topNames.filter(n => entrySet.has(n) || isPigeonBackupFile(n));
    const walk = rel => {
        const full = path.join(rootDir, rel);
        let st;
        try {
            st = fs.lstatSync(full);
        }
        catch (e) {
            if (e && e.code !== 'ENOENT')
                errors.push(`${rel}: ${e.message}`);
            return;
        }
        if (st.isDirectory() && !st.isSymbolicLink()) {
            let names;
            try {
                names = fs.readdirSync(full);
            }
            catch (e) {
                errors.push(`${rel}: ${e.message}`);
                return;
            }
            for (const n of names)
                walk(path.join(rel, n));
            return;
        }
        files.push(rel);
    };
    for (const name of roots)
        walk(name);
    return { ok: errors.length === 0, files, errors };
}
function pathExistsLstat(p) {
    try {
        fs.lstatSync(p);
        return true;
    }
    catch {
        return false;
    }
}
function checkDirAccessible(dir, label) {
    const vol = checkVolumeMounted(dir);
    if (!vol.ok)
        return { ok: false, error: volumeUnmountedMessage(vol.volume, dir) };
    let st;
    try {
        st = fs.statSync(dir);
    }
    catch (e) {
        return { ok: false, error: `${label}目录无法访问（${dir}）：${e.message}` };
    }
    if (!st.isDirectory())
        return { ok: false, error: `${label}路径不是文件夹：${dir}` };
    try {
        fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    }
    catch (e) {
        return { ok: false, error: `${label}目录不可读写（${dir}）：${e.message}` };
    }
    return { ok: true };
}
function uniqueConflictBackupPath(src) {
    const stamp = `${Date.now()}-${process.pid}`;
    let cand = `${src}.pigeon-conflict-${stamp}`;
    for (let i = 1; pathExistsLstat(cand); i++) {
        cand = `${src}.pigeon-conflict-${stamp}-${i}`;
    }
    return cand;
}
function moveFileSimpleSync(src, dst) {
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    try {
        fs.renameSync(src, dst);
    }
    catch (e) {
        if (e.code !== 'EXDEV')
            throw e;
        const st = fs.lstatSync(src);
        if (st.isSymbolicLink()) {
            fs.symlinkSync(fs.readlinkSync(src), dst);
            fs.unlinkSync(src);
        }
        else {
            const tmp = `${dst}.${process.pid}.pigeon-move-tmp`;
            fs.copyFileSync(src, tmp);
            try {
                fs.chmodSync(tmp, st.mode & 0o777);
            }
            catch { }
            fs.renameSync(tmp, dst);
            fs.unlinkSync(src);
        }
    }
}
export function pruneEmptyDirs(dir) {
    let st;
    try {
        st = fs.lstatSync(dir);
    }
    catch {
        return;
    }
    if (!st.isDirectory() || st.isSymbolicLink())
        return;
    for (const name of fs.readdirSync(dir))
        pruneEmptyDirs(path.join(dir, name));
    try {
        if (fs.readdirSync(dir).length === 0)
            fs.rmdirSync(dir);
    }
    catch { }
}
export function cleanDeadLocksInDir(dir, deadPid) {
    if (!dir || !fs.existsSync(dir))
        return;
    for (const base of ['journal.json.lock', 'lofts.json.lock', 'running.lock']) {
        const lock = path.join(dir, base);
        try {
            const o = readOwner(lock);
            if (!o || (isSameHost(o.host) && (o.pid === deadPid || !pidAlive(o.pid)))) {
                fs.rmSync(lock, { recursive: true, force: true });
            }
        }
        catch { }
    }
}
function cleanPartialMoveTemps(dstCur) {
    try {
        const dir = path.dirname(dstCur);
        if (!fs.existsSync(dir))
            return;
        const prefix = path.basename(dstCur) + '.';
        for (const n of fs.readdirSync(dir)) {
            if (n.startsWith(prefix) && n.endsWith('.pigeon-move-tmp')) {
                fs.rmSync(path.join(dir, n), { force: true });
            }
        }
    }
    catch { }
}
// 迁默认目录时“改别人配置里的路径”那一步在 storage.mjs（要用台账），由它登记到这里，免得互相引用；
// 没登记（只引了 common.mjs 的小脚本）时恢复照样补完别的，旧路径上的转发脚本保证配置不断
let defaultMigrateConfigHook = null;
export function setDefaultMigrateConfigHook(fn) { defaultMigrateConfigHook = typeof fn === 'function' ? fn : null; }
// 发现上次搬家进程中途死掉时的自动恢复：
// - 互斥认领：先拿 .pigeon-moving.json.recover.lock，再重读标记确认仍需恢复；删标记前核对 token，绝不误删新搬家标记。
// - 可达性前置检查：需要搬回文件时先确认新旧目录都已挂载且可读写，够不着则保留标记、报清楚错、什么都不动。
// - 完整搬回：已搬清单 + 追加日志 + current（目标在、源不在的半路改名文件）一并搬回；两边都有同名文件时绝不删除，改名留底并报告。
// - 未完全成功时保留标记，由 waitIfStorageMoving 抛 StorageMovingError 阻止写入。
export function recoverInterruptedMoveSync({ quiet = false, waitForLock = true } = {}) {
    const initial = readMovingMarker();
    if (!initial || initial.alive)
        return { recovered: false, active: !!initial, errors: [], conflicts: [] };
    const lockBase = initial.file + '.recover';
    try {
        return withLockSync(lockBase, () => {
            const m = readMovingMarker();
            if (!m)
                return { recovered: true, alreadyRecovered: true, rolledBack: 0, errors: [], conflicts: [] };
            if (m.alive)
                return { recovered: false, active: true, errors: [], conflicts: [] };
            const f = m.file;
            if (m.corrupt) {
                if (m.ioError) {
                    return { recovered: false, blocked: true, action: 'blocked_io', rolledBack: 0, errors: [m.error || '无法读取搬家标记'], conflicts: [] };
                }
                try {
                    const st = fs.lstatSync(f);
                    if (st.mtimeMs === m.mtimeMs)
                        fs.rmSync(f, { force: true });
                }
                catch { }
                return { recovered: true, action: 'cleaned_corrupt', rolledBack: 0, errors: [], conflicts: [] };
            }
            const from = m.from ? path.resolve(m.from) : '';
            const to = m.to ? path.resolve(m.to) : '';
            const deadPid = Number(m.pid) || 0;
            // 默认目录从 ~/.pigeon 迁到 ~/.config/pigeon 的那一次（kind: 'default_migrate'）：
            // 数据搬完、开始改别人的配置（updating_configs）以后就只往前补完，不再往回搬——新位置的入口脚本已经可能被别的应用的配置指着了
            const isDefaultMigrate = m.kind === 'default_migrate';
            const curConfigured = storageConfig().dataDir;
            const curResolved = curConfigured ? (validateStorageDir(curConfigured).resolved || '') : defaultDataDir();
            const committed = m.phase === 'committed'
                || (isDefaultMigrate && (m.phase === 'updating_configs' || m.phase === 'writing_stubs'))
                || (!isDefaultMigrate && to && curResolved && path.resolve(curResolved) === to && (m.phase === 'saving_settings' || m.phase === 'verifying_settings'));
            if (committed && to) {
                const toCheck = checkDirAccessible(to, '新数据');
                if (!toCheck.ok) {
                    if (!quiet)
                        process.stderr.write(`Pigeon 发现上次搬家已写完设置但新目录暂不可访问，保留恢复标记：${toCheck.error}\n`);
                    return { recovered: false, blocked: true, action: 'blocked_commit', errors: [toCheck.error], conflicts: [], from, to };
                }
                if (!m.entriesOnly) {
                    try {
                        writeDataMarker(to);
                    }
                    catch { }
                    try {
                        removeMovedMarker(to);
                    }
                    catch { }
                }
                let configsUpdated = null;
                if (isDefaultMigrate && m.phase === 'updating_configs' && defaultMigrateConfigHook) {
                    // 改别人的配置那一步没做完：补做一遍（已经改好的不会再动）
                    try {
                        configsUpdated = defaultMigrateConfigHook({ from, to, dataDir: m.movedTarget || to });
                    }
                    catch { }
                }
                if (from && checkVolumeMounted(from).ok && fs.existsSync(from)) {
                    if (isDefaultMigrate) {
                        for (const name of ENTRY_SCRIPTS) {
                            try {
                                writeForwardingStub(path.join(from, name), path.join(to, name));
                            }
                            catch { }
                        }
                        try {
                            fs.rmSync(path.join(from, DSH_PATCH_FILE), { force: true });
                        }
                        catch { }
                    }
                    try {
                        writeMovedMarker(from, m.movedTarget || to);
                    }
                    catch { }
                    if (isDefaultMigrate && !m.entriesOnly) {
                        try {
                            fs.rmSync(path.join(from, DATA_MARKER_FILE), { force: true });
                        }
                        catch { }
                        for (const name of [...PIGEON_ENTRIES, 'running']) {
                            const sub = path.join(from, name);
                            if (pathExistsLstat(sub))
                                pruneEmptyDirs(sub);
                        }
                    }
                    cleanDeadLocksInDir(from, deadPid);
                }
                cleanDeadLocksInDir(to, deadPid);
                removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
                if (!quiet) {
                    process.stderr.write(isDefaultMigrate
                        ? `${t('cli.storage.migrate.recovered', { dir: tildePath(to) })}\n`
                        : `Pigeon 发现上次搬家已写完设置但未收尾，已自动补全收尾并清理残留锁。\n`);
                }
                return {
                    recovered: true,
                    action: isDefaultMigrate ? 'completed_default_migrate' : 'completed_commit',
                    ...(isDefaultMigrate ? { entriesOnly: !!m.entriesOnly, configsUpdated } : {}),
                    rolledBack: 0, errors: [], conflicts: [], from, to,
                };
            }
            // 汇总需要检查搬回的所有候选相对路径（兼容 inline moved/current + 追加写日志 plan/begin/done）
            const log = readMovingLog(path.dirname(f), m.logFile);
            const candOrdered = [];
            const candSeen = new Set();
            const addCand = rel => {
                const s = String(rel || '').trim();
                if (!s || candSeen.has(s))
                    return;
                candSeen.add(s);
                candOrdered.push(s);
            };
            if (Array.isArray(m.moved))
                for (const rel of m.moved)
                    addCand(rel);
            for (const rel of log.done)
                addCand(rel);
            for (const rel of log.unmatchedBegin)
                addCand(rel);
            if (m.current)
                addCand(m.current);
            for (const rel of log.planned)
                addCand(rel);
            const activeMovePhase = ['moving', 'saving_settings', 'verifying_settings', 'rolling_back'].includes(m.phase);
            const hasLegacyInline = !m.logFile && ((Array.isArray(m.moved) && (m.moved.length > 0 || (Number(m.total) || 0) === 0)) || !!m.current);
            const planMissing = activeMovePhase && !log.hasPlan && !hasLegacyInline;
            const mayHaveMoved = candOrdered.length > 0 || activeMovePhase;
            // 恢复之前先确认新旧目录都够得着；
            // 新目录不存在而它所在的卷挂着：里面不可能有文件，直接清掉标记照旧目录继续
            if (from && to && mayHaveMoved) {
                const fromCheck = checkDirAccessible(from, '旧数据');
                if (!fromCheck.ok) {
                    if (!quiet)
                        process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${fromCheck.error}；已保留恢复标记，未改动任何文件。\n`);
                    return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [fromCheck.error], conflicts: [], from, to };
                }
                const toVol = checkVolumeMounted(to);
                if (!toVol.ok) {
                    const msg = volumeUnmountedMessage(toVol.volume, to);
                    if (!quiet)
                        process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${msg}；已保留恢复标记，未改动任何文件。\n`);
                    return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [msg], conflicts: [], from, to };
                }
                let toMissing = false;
                try {
                    fs.lstatSync(to);
                }
                catch (e) {
                    if (e && e.code === 'ENOENT')
                        toMissing = true;
                }
                if (toMissing) {
                    cleanDeadLocksInDir(from, deadPid);
                    removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
                    if (!quiet)
                        process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但新目录已不存在（${to}），已清理搬家标记并继续使用旧目录。\n`);
                    return { recovered: true, action: 'cleaned_missing_target', rolledBack: 0, errors: [], conflicts: [], from, to };
                }
                const toCheck = checkDirAccessible(to, '新数据');
                if (!toCheck.ok) {
                    if (!quiet)
                        process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，但${toCheck.error}；已保留恢复标记，未改动任何文件。\n`);
                    return { recovered: false, blocked: true, action: 'blocked', rolledBack: 0, errors: [toCheck.error], conflicts: [], from, to };
                }
            }
            let rolledBack = 0;
            const errors = [];
            const conflicts = [];
            if (from && to) {
                // 先清理跨盘拷贝残余的 .pigeon-move-tmp 临时文件（绝不删真正的文件本身）
                const inFlight = [m.current, ...log.unmatchedBegin].filter(Boolean);
                for (const rel of inFlight) {
                    const srcCur = path.join(from, rel);
                    const dstCur = path.join(to, rel);
                    if (pathExistsLstat(srcCur))
                        cleanPartialMoveTemps(dstCur);
                }
                const knownFromRecord = new Set(candOrdered);
                if (planMissing) {
                    // 读不到完整计划时不猜：照搬家清单扫描新目录里“目标在、源不在”的项并搬回；做不到就保留标记报错
                    const scan = collectManifestFiles(to);
                    if (scan.errors.length > 0) {
                        errors.push(...scan.errors);
                    }
                    for (const rel of scan.files)
                        addCand(rel);
                }
                for (let i = candOrdered.length - 1; i >= 0; i--) {
                    const rel = candOrdered[i];
                    const src = path.join(from, rel);
                    const dst = path.join(to, rel);
                    if (!pathExistsLstat(dst))
                        continue;
                    if (pathExistsLstat(src)) {
                        if (planMissing && !knownFromRecord.has(rel)) {
                            errors.push(`${rel}（搬家计划缺失或损坏，且新旧目录均有同名文件，无法自动判断）`);
                            continue;
                        }
                        // 两边都有同名文件：绝不删除任何一份，把目标侧副本改名留底到旧目录旁边并报告
                        const backup = uniqueConflictBackupPath(src);
                        try {
                            moveFileSimpleSync(dst, backup);
                            conflicts.push({ rel, kept: src, backup });
                        }
                        catch (e) {
                            errors.push(`${rel}（留底失败）: ${e.message}`);
                        }
                        continue;
                    }
                    try {
                        moveFileSimpleSync(dst, src);
                        rolledBack++;
                    }
                    catch (e) {
                        errors.push(`${rel}: ${e.message}`);
                    }
                }
                if (errors.length === 0) {
                    for (const rel of candOrdered) {
                        const top = String(rel || '').split(path.sep)[0];
                        if (top)
                            pruneEmptyDirs(path.join(to, top));
                    }
                    // 迁默认目录时先写到新位置的入口脚本：没迁成就拿掉（这时还没有哪份配置指着它们）
                    if (isDefaultMigrate && Array.isArray(m.writtenEntries)) {
                        for (const name of m.writtenEntries) {
                            if (!ENTRY_SCRIPTS.includes(name))
                                continue;
                            try {
                                fs.rmSync(path.join(to, name), { force: true });
                            }
                            catch { }
                        }
                    }
                    if (m.createdTarget) {
                        try {
                            const rest = fs.readdirSync(to).filter(n => n !== '.DS_Store' && n !== DATA_MARKER_FILE);
                            if (rest.length === 0) {
                                fs.rmSync(path.join(to, DATA_MARKER_FILE), { force: true });
                                if (fs.readdirSync(to).length === 0)
                                    fs.rmdirSync(to);
                            }
                        }
                        catch { }
                    }
                    cleanDeadLocksInDir(from, deadPid);
                    cleanDeadLocksInDir(to, deadPid);
                }
            }
            if (errors.length === 0) {
                removeMovingMarkerIfToken(f, m.token, { logFile: m.logFile });
            }
            if (!quiet) {
                if (conflicts.length > 0) {
                    for (const c of conflicts) {
                        process.stderr.write(`Pigeon 恢复提示：新旧目录都有 ${c.rel}，未删除任何一份，已将新目录副本改名留底至 ${c.backup}\n`);
                    }
                }
                if (errors.length === 0) {
                    process.stderr.write(`Pigeon 发现上次数据目录搬家未完成（进程已退出），已自动搬回 ${rolledBack} 个文件并清理残留锁。\n`);
                }
                else {
                    process.stderr.write(`Pigeon 发现上次数据目录搬家未完成，自动搬回 ${rolledBack} 个文件，仍有部分未能搬回（标记已保留）：${errors.join('; ')}\n`);
                }
            }
            return { recovered: errors.length === 0, action: planMissing ? 'rolled_back_manifest' : 'rolled_back', rolledBack, errors, conflicts, from, to };
        }, { tries: waitForLock ? LOCK_TRIES : 0 });
    }
    catch (e) {
        if (e instanceof LockBusy)
            return { recovered: false, busy: true, active: true, errors: [], conflicts: [] };
        return { recovered: false, errors: [e.message], conflicts: [] };
    }
}
function defaultMoveWaitMs(override) {
    if (override != null)
        return override;
    const envVal = Number(process.env.PIGEON_MOVE_WAIT_MS);
    return Number.isFinite(envVal) && envVal > 0 ? envVal : 15000;
}
export async function waitIfStorageMoving({ maxWaitMs, stepMs = 50 } = {}) {
    const deadline = Date.now() + defaultMoveWaitMs(maxWaitMs);
    for (;;) {
        const m = readMovingMarker();
        if (!m)
            return;
        if (!m.alive) {
            const rec = recoverInterruptedMoveSync({ waitForLock: false });
            if (rec.recovered)
                continue;
            if (rec.busy) {
                if (Date.now() >= deadline) {
                    throw new StorageMovingError('正在恢复上次中断的数据目录搬家，等待超时，本次写入已取消。');
                }
                await sleep(stepMs);
                continue;
            }
            throw new StorageMovingError(`上次数据目录搬家未完成且无法自动恢复（${(rec.errors || []).join('; ') || '请检查新旧目录'}）。请检查新旧目录后重试，或运行 pigeon data move --abandon 放弃上次搬家（不会删除数据文件）。本次写入已取消。`);
        }
        if (Date.now() >= deadline) {
            throw new StorageMovingError(`数据目录正在搬家（PID ${m.pid}），等待超时，本次写入已取消。`);
        }
        await sleep(stepMs);
    }
}
export function waitIfStorageMovingSync({ maxWaitMs, stepMs = 50 } = {}) {
    const deadline = Date.now() + defaultMoveWaitMs(maxWaitMs);
    const nap = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
        const m = readMovingMarker();
        if (!m)
            return;
        if (!m.alive) {
            const rec = recoverInterruptedMoveSync({ waitForLock: false });
            if (rec.recovered)
                continue;
            if (rec.busy) {
                if (Date.now() >= deadline) {
                    throw new StorageMovingError('正在恢复上次中断的数据目录搬家，等待超时，本次写入已取消。');
                }
                Atomics.wait(nap, 0, 0, stepMs);
                continue;
            }
            throw new StorageMovingError(`上次数据目录搬家未完成且无法自动恢复（${(rec.errors || []).join('; ') || '请检查新旧目录'}）。请检查新旧目录后重试，或运行 pigeon data move --abandon 放弃上次搬家（不会删除数据文件）。本次写入已取消。`);
        }
        if (Date.now() >= deadline) {
            throw new StorageMovingError(`数据目录正在搬家（PID ${m.pid}），等待超时，本次写入已取消。`);
        }
        Atomics.wait(nap, 0, 0, stepMs);
    }
}
/* ---------- 文件锁 ---------- */
// 目录锁 <file>.lock，里面的 owner 记着谁拿着：{ pid, host, token, at }。
// 拿锁：先在旁边的临时目录里写好 owner，再整个改名成 <file>.lock。改名是原子的，
// 所以锁目录一出现就带着 owner，不会有“建好了还没写 pid”的空窗，也不会两个人都以为拿到了。
// 抢锁：只抢死掉的——同一台机器上 pid 不在了；或者锁放了超过 2 分钟（临界区本来只有几毫秒，
// 这么久多半是 pid 被别的进程复用了，或者是别的机器的锁；正在搬家的活进程持有的锁除外）；没有 owner 的（旧版本留下的）超过 10 秒。
// 放锁：只删 token 是自己这一次的锁。
const LOCK_STALE_MS = 120000;
const readOwner = dir => { try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'owner'), 'utf8'));
}
catch {
    return null;
} };
function ownerDead(dir, o) {
    let age = 0;
    try {
        age = Date.now() - fs.statSync(dir).mtimeMs;
    }
    catch {
        return false;
    }
    if (!o)
        return age > 10000;
    if (isSameHost(o.host) && !pidAlive(o.pid))
        return true;
    if (age > LOCK_STALE_MS) {
        // 正在跨盘搬大目录时进程还活着且就是当前搬家进程，不能误判超时抢锁
        const m = readMovingMarker();
        if (m && m.alive && Number(m.pid) === Number(o.pid))
            return false;
        return true;
    }
    return false;
}
const tmpName = lock => `${lock}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
function tryLock(lock) {
    const attemptAcquire = () => {
        const token = crypto.randomBytes(8).toString('hex'), tmp = tmpName(lock);
        fs.mkdirSync(tmp);
        try {
            fs.writeFileSync(path.join(tmp, 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: Date.now() }));
            // 改名到已经存在、里面有东西的目录会失败：说明刚被别人拿走了
            try {
                fs.renameSync(tmp, lock);
                return token;
            }
            catch (e) {
                if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code))
                    throw e;
            }
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
        return '';
    };
    if (!fs.existsSync(lock)) {
        const token = attemptAcquire();
        if (token)
            return token;
    }
    const o = readOwner(lock);
    if (ownerDead(lock, o)) {
        // 挪走再看：挪走的确实是刚才判死的那把才删；挪错了（这期间别人刚拿到）就放回去
        const gone = tmpName(lock) + '.stale';
        let cleaned = false;
        try {
            fs.renameSync(lock, gone);
            const g = readOwner(gone);
            if ((g && o && g.token === o.token) || (!g && !o)) {
                fs.rmSync(gone, { recursive: true, force: true });
                cleaned = true;
            }
            // 挪错了：放回去；放不回去（又有人刚拿到）也不能删——那可能是别人正在用的锁，改名留在一边，不再参与判断
            else {
                try {
                    fs.renameSync(gone, lock);
                }
                catch {
                    try {
                        fs.renameSync(gone, gone + '.orphan');
                    }
                    catch { }
                }
            }
        }
        catch { }
        if (cleaned && !fs.existsSync(lock)) {
            const token = attemptAcquire();
            if (token)
                return token;
        }
    }
    return '';
}
function unlock(lock, token) {
    const o = readOwner(lock);
    if (!o || o.token !== token)
        return;
    // 先整个改名挪走再删。原地删是先删里面的文件再删目录，中间别人可能刚好拿到锁，会报错或删掉别人的
    const gone = tmpName(lock);
    try {
        replaceFile(lock, gone);
    }
    catch (e) {
        if (e.code !== 'ENOENT')
            fs.rmSync(lock, { recursive: true, force: true });
        return;
    }
    try {
        fs.rmSync(gone, { recursive: true, force: true });
    }
    catch { }
}
const LOCK_TRIES = 400, LOCK_STEP = 25;
const busyMsg = lock => '文件被别的 Pigeon 进程占用太久，没能写入：' + lock;
// 等锁超时单独认得出来：调用方只把这一种当成“过会儿再试”，磁盘满、没权限这类照样报出来
export class LockBusy extends Error {
}
export async function withLock(file, fn) {
    const dir = path.dirname(file);
    const vol = checkVolumeMounted(dir);
    if (!vol.ok)
        throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
    const lock = file + '.lock';
    fs.mkdirSync(dir, { recursive: true });
    let token = '';
    for (let i = 0; !(token = tryLock(lock)); i++) {
        if (i > LOCK_TRIES)
            throw new LockBusy(busyMsg(lock));
        await sleep(LOCK_STEP);
    }
    try {
        return await fn();
    }
    finally {
        unlock(lock, token);
    }
}
// 同步版：等锁时用 Atomics.wait 停住整个事件循环（最多约 10 秒）。只在没有子进程输出要接、没有定时器要跑的地方用
export function withLockSync(file, fn, { tries = LOCK_TRIES } = {}) {
    const dir = path.dirname(file);
    const vol = checkVolumeMounted(dir);
    if (!vol.ok)
        throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
    const lock = file + '.lock';
    fs.mkdirSync(dir, { recursive: true });
    const nap = new Int32Array(new SharedArrayBuffer(4));
    let token = '';
    for (let i = 0; !(token = tryLock(lock)); i++) {
        if (i >= tries)
            throw new LockBusy(busyMsg(lock));
        Atomics.wait(nap, 0, 0, LOCK_STEP);
    }
    try {
        return fn();
    }
    finally {
        unlock(lock, token);
    }
}
// 改一处设置。应用开着时算差异走 PATCH（应用负责合并、写文件和广播，避免盖掉并发改动）；没开时直接改设置文件。
function checkStoragePatch(cur, next) {
    const cs = (cur && cur.storage) || {}, ns = (next && next.storage) || {};
    if (typeof ns.dataDir === 'string' && ns.dataDir !== cs.dataDir) {
        const v = validateStorageDir(ns.dataDir, { checkContents: true, kind: 'dataDir' });
        if (!v.ok)
            return v.error;
    }
    if (typeof ns.tmpDir === 'string' && ns.tmpDir !== cs.tmpDir) {
        const v = validateStorageDir(ns.tmpDir, { checkContents: true, kind: 'tmpDir' });
        if (!v.ok)
            return v.error;
    }
    return '';
}
function clearMovedMarkerForConfiguredDir(nextDataDir) {
    const s = String(nextDataDir || '').trim();
    let target = activeDefaultDir();
    if (s) {
        const v = validateStorageDir(s, { checkContents: false });
        if (v.ok && v.resolved)
            target = v.resolved;
        else
            return;
    }
    if (checkVolumeMounted(target).ok)
        removeMovedMarker(target);
}
export async function patchSettings(mutate, { moveToken = '', timeoutMs } = {}) {
    const extraHeaders = moveToken ? { 'x-pigeon-move-token': moveToken } : {};
    const r = await request('GET', '/api/settings');
    if (r && r.status === 200 && r.json && typeof r.json === 'object') {
        const cur = r.json, next = structuredClone(cur);
        mutate(next);
        const err = checkStoragePatch(cur, next);
        if (err)
            return { ok: false, explicitRejection: true, where: 'Pigeon 应用', error: err };
        const patch = diffObj(cur, next);
        if (!patch)
            return { ok: true, where: 'Pigeon 应用' };
        const curDataDir = String(cur?.storage?.dataDir || '').trim();
        const nextDataDir = String(next?.storage?.dataDir || '').trim();
        const w = await request('PATCH', '/api/settings', patch, timeoutMs ?? (moveToken ? 5000 : 2000), extraHeaders);
        if (w && w.status === 200) {
            if (curDataDir !== nextDataDir)
                clearMovedMarkerForConfiguredDir(nextDataDir);
            return { ok: true, where: 'Pigeon 应用' };
        }
        if (!w) {
            return { ok: false, uncertain: true, where: 'Pigeon 应用', error: '保存设置等待应用回复超时' };
        }
        return { ok: false, explicitRejection: true, status: w.status, where: 'Pigeon 应用', error: (w.json && w.json.error) || '应用拒绝保存设置' };
    }
    const files = settingsFiles();
    const target = files[0];
    return withLock(target, async () => {
        // 设置文件坏了就不写：当成空的写回去会把别的设置全冲掉
        const f = readJsonStrict(target);
        if (f.io)
            return { ok: false, explicitRejection: true, where: target, error: `设置文件这会儿读不了（${f.error}），没有改动。` };
        if (f.bad)
            return { ok: false, explicitRejection: true, where: target, error: `设置文件读不了（${f.error}），没有改动。请先修好或删掉：${target}` };
        let raw = f.ok && f.data && typeof f.data === 'object' && !Array.isArray(f.data) ? f.data : null;
        if (!raw && f.ok)
            return { ok: false, explicitRejection: true, where: target, error: `设置文件的内容不对，没有改动：${target}` };
        raw = raw || {};
        const before = structuredClone(raw);
        if (raw.version == null)
            raw.version = 1;
        mutate(raw);
        const curDataDir = String(before?.storage?.dataDir || '').trim();
        const nextDataDir = String(raw?.storage?.dataDir || '').trim();
        if (moveToken) {
            const m = readMovingMarker();
            const tokenValid = !!(m && m.alive && m.phase === 'saving_settings' && m.token === moveToken);
            if (!tokenValid) {
                return { ok: false, explicitRejection: true, where: target, error: '搬家提交令牌已失效或阶段不匹配，已拒绝修改设置。' };
            }
        }
        else if (curDataDir !== nextDataDir) {
            const m = readMovingMarker();
            if (m) {
                return {
                    ok: false,
                    explicitRejection: true,
                    where: target,
                    error: m.alive
                        ? '数据目录正在搬家中，不能同时修改 storage.dataDir。'
                        : '上次数据目录搬家未完成且尚未恢复，请先恢复或运行 pigeon data move --abandon 后再修改 storage.dataDir。',
                };
            }
        }
        const err = checkStoragePatch(before, raw);
        if (err)
            return { ok: false, explicitRejection: true, where: target, error: err };
        writeJsonAtomic(target, raw);
        if (curDataDir !== nextDataDir)
            clearMovedMarkerForConfiguredDir(nextDataDir);
        return { ok: true, where: target };
    });
}
