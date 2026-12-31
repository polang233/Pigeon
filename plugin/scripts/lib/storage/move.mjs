// 由 core/src/lib/storage/move.mts 生成，请勿直接修改。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { storageConfig, validateStorageDir, dataDirState, activeDefaultDir, readSettingsFile, readJson, patchSettings, withLock, pidAlive, DATA_MARKER_FILE, movingMarkerFile, readMovingMarker, recoverInterruptedMoveSync, writeDataMarker, writeMovedMarker, removeMovedMarker, localHostname, procStartTimeMs, removeMovingMarkerIfToken, request, PIGEON_ENTRIES, isPigeonBackupFile, pruneEmptyDirs, } from '../common.mjs';
import { tilde } from '../catalog.mjs';
import { replaceFile } from '../windows.mjs';
import { t } from '../i18n.mjs';
import { exists, findInFlightTasks } from './scan.mjs';
function collectFiles(srcRoot, dstRoot, rel, pairs) {
    const src = path.join(srcRoot, rel);
    const dst = path.join(dstRoot, rel);
    let st;
    try {
        st = fs.lstatSync(src);
    }
    catch {
        return;
    }
    if (st.isDirectory()) {
        for (const name of fs.readdirSync(src))
            collectFiles(srcRoot, dstRoot, path.join(rel, name), pairs);
        return;
    }
    pairs.push({ rel, src, dst, mode: st.mode & 0o777 });
}
export function defaultMoveFile(src, dst, mode) {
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
            fs.chmodSync(tmp, mode);
            fs.renameSync(tmp, dst);
            fs.unlinkSync(src);
        }
    }
}
function rollbackMovedDetailed(allPairs, movedPairs, moveFile) {
    let rolledBack = 0;
    const rollbackErrors = [];
    for (let i = movedPairs.length - 1; i >= 0; i--) {
        const p = movedPairs[i];
        try {
            moveFile(p.dst, p.src, p.mode);
            rolledBack++;
        }
        catch (e) {
            rollbackErrors.push(`${p.rel}: ${e.message}`);
        }
    }
    const inOldDir = [];
    const inNewDir = [];
    for (const p of allPairs) {
        if (exists(p.src))
            inOldDir.push(p.rel);
        if (exists(p.dst))
            inNewDir.push(p.rel);
    }
    return { rolledBack, rollbackErrors, inOldDir, inNewDir };
}
function verifyOwnMovingMarker(file, expectedToken) {
    const cur = readJson(file, null);
    return !!(cur && typeof cur === 'object' && String(cur.token || '') === String(expectedToken || ''));
}
function acquireMovingMarker(initial, fileOverride = '') {
    const file = fileOverride || movingMarkerFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = fs.openSync(file, 'wx', 0o600);
            try {
                fs.writeSync(fd, JSON.stringify(initial, null, 2));
                fs.fsyncSync(fd);
            }
            finally {
                fs.closeSync(fd);
            }
            return { ok: true, file };
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
            const cur = readMovingMarker();
            if (cur && cur.alive) {
                return { ok: false, pid: cur.pid };
            }
            const rec = recoverInterruptedMoveSync();
            // 如果恢复失败留下文件且不是活进程，避免死循环
            if (attempt === 1) {
                const reason = (rec?.errors && rec.errors.length ? rec.errors.join('; ') : '') || cur?.lastError || '';
                return { ok: false, pid: cur?.pid || 0, stale: true, from: cur?.from || '', to: cur?.to || '', reason };
            }
        }
    }
    return { ok: false, pid: 0 };
}
function updateMovingMarker(file, state) {
    if (!verifyOwnMovingMarker(file, state.token))
        return false;
    try {
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        const fd = fs.openSync(tmp, 'w', 0o600);
        try {
            fs.writeSync(fd, JSON.stringify(state, null, 2));
        }
        finally {
            fs.closeSync(fd);
        }
        if (!verifyOwnMovingMarker(file, state.token)) {
            try {
                fs.rmSync(tmp, { force: true });
            }
            catch { }
            return false;
        }
        replaceFile(tmp, file);
        return true;
    }
    catch {
        return false;
    }
}
function releaseMovingMarker(file, token, logFile = '') {
    removeMovingMarkerIfToken(file, token, { logFile });
}
function cleanDeadRunningSlots(dir) {
    const runDir = path.join(dir, 'running');
    let names = [];
    try {
        names = fs.readdirSync(runDir);
    }
    catch {
        return;
    }
    for (const name of names) {
        const dot = name.indexOf('.');
        if (dot <= 0)
            continue;
        const pid = Number(name.slice(0, dot));
        if (!Number.isInteger(pid) || pid <= 1 || !pidAlive(pid)) {
            try {
                fs.rmSync(path.join(runDir, name), { force: true });
            }
            catch { }
        }
    }
}
async function currentConfiguredResolvedDir(defaultDir) {
    let raw = null;
    const r = await request('GET', '/api/settings', null, 2000);
    if (r && r.status === 200 && r.json && typeof r.json === 'object')
        raw = r.json;
    else
        raw = readSettingsFile().raw;
    const cfg = storageConfig(raw).dataDir;
    if (!cfg)
        return path.resolve(defaultDir);
    const v = validateStorageDir(cfg, { checkContents: false });
    return v.ok && v.resolved ? path.resolve(v.resolved) : path.resolve(defaultDir);
}
function touchLockDirs(rf) {
    const now = new Date();
    for (const name of ['journal.json.lock', 'lofts.json.lock', 'running.lock']) {
        try {
            fs.utimesSync(path.join(rf, name), now, now);
        }
        catch { }
    }
}
// 一步换目录并搬数据：来源固定是现在的数据目录，去向必须经过校验。
// 流程：先恢复上次中断的搬家 → 写全局搬家标记 .pigeon-moving.json → 锁住源目录的 journal/lofts/running →
// 查在路上的活（有就拒绝）→ 搬清单与 .bad-* 文件（实时更新进度）→ 全部成功才改设置（带 moveToken）→
// 在旧目录留 .pigeon-moved 跳转标记 → 释放锁并删全局搬家标记；中途出错尽量搬回并逐项报告新旧目录里的文件。
export async function moveStorageData(toInput, opts = {}) {
    if (process.env.PIGEON_HOME) {
        return { ok: false, code: 'env_override', error: t('cli.storage.move.envOverride') };
    }
    const initRec = recoverInterruptedMoveSync();
    const existingMv = readMovingMarker();
    if (existingMv) {
        if (existingMv.alive) {
            return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: existingMv.pid || '?' }) };
        }
        const reason = (initRec?.errors && initRec.errors.length ? initRec.errors.join('; ') : '') || existingMv.lastError || t('cli.storage.move.recoverUnknown');
        return {
            ok: false,
            code: 'move_interrupted',
            from: existingMv.from ? path.resolve(existingMv.from) : '',
            to: existingMv.to ? path.resolve(existingMv.to) : '',
            fromDisplay: existingMv.from ? tilde(path.resolve(existingMv.from)) : '',
            toDisplay: existingMv.to ? tilde(path.resolve(existingMv.to)) : '',
            reason,
            error: t('cli.storage.move.interruptedHint', { reason }),
        };
    }
    const srcState = dataDirState();
    if (srcState.unmounted) {
        return { ok: false, code: 'volume_unmounted', volume: srcState.volume, error: srcState.error };
    }
    const fromDir = srcState.dir;
    // “默认目录”指现在用着的那个：旧的 ~/.pigeon 还没迁走时搬回默认就是搬回它，迁移留给下一次自动迁
    const defaultDir = activeDefaultDir();
    const toRaw = String(toInput ?? '').trim();
    let rt, settingValue;
    if (!toRaw) {
        rt = path.resolve(defaultDir);
        settingValue = '';
    }
    else {
        const v = validateStorageDir(toRaw, { checkContents: true, kind: 'dataDir' });
        if (!v.ok)
            return { ok: false, code: v.code, error: v.error };
        rt = path.resolve(v.resolved);
        settingValue = rt === path.resolve(defaultDir) ? '' : toRaw;
    }
    const rf = path.resolve(fromDir);
    if (rf === rt)
        return { ok: false, code: 'same', error: t('cli.storage.move.same') };
    if (rt.startsWith(rf + path.sep) || rf.startsWith(rt + path.sep)) {
        return { ok: false, code: 'nested', error: t('cli.storage.move.nested') };
    }
    return runStorageMove({ from: rf, to: rt, settingValue, defaultDir }, opts);
}
// 搬家本身：moveStorageData（你自己换目录）和 autoMigrateDefaultDir（默认目录从 ~/.pigeon 迁到 ~/.config/pigeon）共用这一套
// 标记、日志、锁、回滚。plan.migrate 有值时是后者，和普通搬家只差三处：
//   搬之前先在新位置写好入口脚本（migrate.writeEntries）；
//   搬完不改设置（默认目录前后都是空串），改成“改别人配置里的路径”（updating_configs）再“旧位置换成转发脚本”（writing_stubs）；
//   migrate.entriesOnly（设置里的数据目录指着别处）时一个数据文件都不搬，也不锁数据目录。
export async function runStorageMove(plan, { moveFile = defaultMoveFile, saveSettings = patchSettings, onProgress } = {}) {
    const { from: rf, to: rt, settingValue = '', defaultDir = activeDefaultDir(), migrate = null } = plan;
    const moveData = !migrate?.entriesOnly;
    const token = crypto.randomBytes(8).toString('hex');
    const logFile = `.pigeon-moving-${token}.log`;
    const nowStart = Date.now();
    const markerState = {
        version: 1,
        ...(migrate ? { kind: 'default_migrate', entriesOnly: !moveData, movedTarget: migrate.movedTarget || rt, writtenEntries: [] } : {}),
        pid: process.pid,
        pidStartAt: procStartTimeMs(process.pid),
        host: localHostname(),
        token,
        logFile,
        startedAt: nowStart,
        updatedAt: nowStart,
        from: rf,
        to: rt,
        settingValue,
        phase: 'preparing',
        total: 0,
        done: 0,
        current: '',
        createdTarget: false,
    };
    const acq = acquireMovingMarker(markerState, migrate?.markerFile);
    if (!acq.ok) {
        if (acq.stale) {
            const reason = acq.reason || t('cli.storage.move.recoverUnknown');
            return {
                ok: false,
                code: 'move_interrupted',
                from: acq.from ? path.resolve(acq.from) : '',
                to: acq.to ? path.resolve(acq.to) : '',
                reason,
                error: t('cli.storage.move.interruptedHint', { reason }),
            };
        }
        return { ok: false, code: 'move_in_progress', error: t('cli.storage.move.inProgress', { pid: acq.pid || '?' }) };
    }
    const mFile = acq.file;
    const logPath = path.join(path.dirname(mFile), logFile);
    let logFd = null;
    let lastMarkerWrite = 0;
    let markerLost = false;
    let keepMarker = false;
    const appendLog = (entry) => {
        if (logFd == null)
            return;
        try {
            fs.writeSync(logFd, JSON.stringify(entry) + '\n');
        }
        catch { }
    };
    const syncProgress = (patch, { force = true } = {}) => {
        const now = Date.now();
        Object.assign(markerState, patch, { updatedAt: now });
        if (force || now - lastMarkerWrite >= 150) {
            if (!updateMovingMarker(mFile, markerState)) {
                markerLost = true;
            }
            lastMarkerWrite = now;
        }
        if (onProgress)
            onProgress({ phase: markerState.phase, done: markerState.done, total: markerState.total, current: markerState.current });
    };
    const runMove = async () => {
        // 拿到标记以后再看一眼：别的进程可能刚迁完
        const skip = migrate?.recheck ? migrate.recheck() : '';
        if (skip)
            return { ok: false, code: skip };
        const busy = (migrate?.busyDirs || [rf]).flatMap(d => findInFlightTasks(d));
        if (busy.length > 0) {
            const list = busy.map(b => (b.title && b.title !== b.id ? `${b.id}（${b.title}）` : b.id)).join(t('common.listSep'));
            return { ok: false, code: 'busy', busy, error: t('cli.storage.move.busy', { n: busy.length, list }) };
        }
        const pairs = [];
        if (moveData && exists(rf)) {
            const moveRoots = [...PIGEON_ENTRIES];
            try {
                for (const name of fs.readdirSync(rf)) {
                    if (isPigeonBackupFile(name) && !moveRoots.includes(name))
                        moveRoots.push(name);
                }
            }
            catch { }
            for (const name of moveRoots) {
                if (exists(path.join(rf, name)))
                    collectFiles(rf, rt, name, pairs);
            }
        }
        // 目标目录里如果已经有同名文件，搬之前就拒绝，避免覆盖或留下一半旧数据
        const conflicts = pairs.filter(p => exists(p.dst)).map(p => p.rel);
        if (conflicts.length > 0) {
            return {
                ok: false,
                code: 'conflict',
                conflicts,
                error: t('cli.storage.move.conflict', { list: conflicts.slice(0, 5).join(t('common.listSep')) }),
            };
        }
        const createdTarget = !exists(rt);
        fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
        if (moveData)
            writeDataMarker(rt);
        const moved = [];
        let lastTouch = Date.now();
        const markerLostResult = (stage, { settingsMayBeUpdated = false } = {}) => {
            const inOldDir = [];
            const inNewDir = [];
            for (const p of pairs) {
                if (exists(p.src))
                    inOldDir.push(p.rel);
                if (exists(p.dst))
                    inNewDir.push(p.rel);
            }
            const sep = t('common.listSep');
            return {
                ok: false,
                code: 'marker_lost',
                stage,
                ...(settingsMayBeUpdated ? { settingsMayBeUpdated: true } : {}),
                from: rf,
                to: rt,
                fromDisplay: tilde(rf),
                toDisplay: tilde(rt),
                moved: 0,
                total: pairs.length,
                inOldDir,
                inNewDir,
                error: t('cli.storage.move.markerLost', {
                    newDir: tilde(rt),
                    inNew: inNewDir.length ? inNewDir.join(sep) : t('conn.storage.empty'),
                    oldDir: tilde(rf),
                    inOld: inOldDir.length ? inOldDir.join(sep) : t('conn.storage.empty'),
                }),
            };
        };
        const failResult = (code, errMsg) => {
            syncProgress({ phase: 'rolling_back', current: '' });
            const rb = rollbackMovedDetailed(pairs, moved, moveFile);
            const incompleteRollback = rb.rollbackErrors.length > 0 || rb.inNewDir.length > 0;
            if (!incompleteRollback && migrate) {
                // 先写到新位置的入口脚本：没迁成就拿掉（这时还没有哪份配置指着它们）
                for (const name of markerState.writtenEntries) {
                    try {
                        fs.rmSync(path.join(rt, name), { force: true });
                    }
                    catch { }
                }
            }
            if (!incompleteRollback && createdTarget) {
                try {
                    for (const p of moved) {
                        const top = p.rel.split(path.sep)[0];
                        if (top)
                            pruneEmptyDirs(path.join(rt, top));
                    }
                    const rest = fs.readdirSync(rt).filter(n => n !== '.DS_Store' && n !== DATA_MARKER_FILE);
                    if (rest.length === 0) {
                        fs.rmSync(path.join(rt, DATA_MARKER_FILE), { force: true });
                        if (fs.readdirSync(rt).length === 0)
                            fs.rmdirSync(rt);
                    }
                }
                catch { }
            }
            const sep = t('common.listSep');
            const detail = incompleteRollback
                ? t('cli.storage.move.partialRollbackDetail', {
                    error: errMsg,
                    rolledBack: rb.rolledBack,
                    failed: rb.rollbackErrors.join('; ') || t('cli.storage.move.recoverUnknown'),
                    newDir: tilde(rt),
                    inNew: rb.inNewDir.length ? rb.inNewDir.join(sep) : t('conn.storage.empty'),
                    oldDir: tilde(rf),
                    inOld: rb.inOldDir.length ? rb.inOldDir.join(sep) : t('conn.storage.empty'),
                })
                : t('cli.storage.move.rolledBack', { error: errMsg, rolledBack: rb.rolledBack });
            if (incompleteRollback) {
                // 回滚有任何一项没成功时，标记和日志都留着，交给恢复逻辑以后收并拦住后续写入
                keepMarker = true;
                markerState.lastError = detail;
            }
            return {
                ok: false,
                code,
                from: rf,
                to: rt,
                fromDisplay: tilde(rf),
                toDisplay: tilde(rt),
                moved: 0,
                total: pairs.length,
                rolledBack: rb.rolledBack,
                partialRollback: incompleteRollback,
                inOldDir: rb.inOldDir,
                inNewDir: rb.inNewDir,
                ...(rb.rollbackErrors.length ? { rollbackErrors: rb.rollbackErrors } : {}),
                error: detail,
            };
        };
        if (migrate) {
            // 迁默认目录的第 1 步：先在新位置写好入口脚本。旧位置的照原样留着，这一步断了什么都不会坏。
            // 要写哪几个先记进标记，中途被打断时恢复逻辑照着拿掉
            const names = migrate.entryNames();
            syncProgress({ createdTarget, writtenEntries: names.filter(n => !exists(path.join(rt, n))) }, { force: true });
            if (markerLost)
                return markerLostResult('preparing');
            try {
                migrate.writeEntries(names);
            }
            catch (e) {
                return failResult('entry_failed', e?.message || String(e));
            }
        }
        // 先把搬家计划一次性落盘并 fsync，之后每搬一个文件只追加一行 begin/done（O(N) 写入，避免平方级重写）
        logFd = fs.openSync(logPath, 'w', 0o600);
        fs.writeSync(logFd, JSON.stringify({ op: 'plan', files: pairs.map(p => p.rel) }) + '\n');
        try {
            fs.fsyncSync(logFd);
        }
        catch { }
        syncProgress({ phase: 'moving', total: pairs.length, done: 0, createdTarget }, { force: true });
        let processed = 0;
        for (const p of pairs) {
            if (markerLost)
                return markerLostResult('moving');
            if (Date.now() - lastTouch > 15000) {
                touchLockDirs(rf);
                lastTouch = Date.now();
            }
            appendLog({ op: 'begin', rel: p.rel });
            try {
                moveFile(p.src, p.dst, p.mode);
                moved.push(p);
                processed++;
                appendLog({ op: 'done', rel: p.rel });
                syncProgress({ done: moved.length, current: '' }, { force: processed % 50 === 0 || processed === pairs.length });
            }
            catch (e) {
                if (e && e.code === 'ENOENT' && !exists(p.src) && exists(rf)) {
                    processed++;
                    appendLog({ op: 'skip', rel: p.rel });
                    syncProgress({ done: moved.length, current: '' }, { force: processed % 50 === 0 || processed === pairs.length });
                    continue;
                }
                return failResult('move_failed', `${p.rel}: ${e.message}`);
            }
        }
        let migrated = null;
        if (migrate) {
            // 迁默认目录的第 3、4 步。进了 updating_configs 就只往前走：新位置的入口脚本可能已经被别的应用的配置指着了，
            // 这以后被打断，恢复逻辑会把剩下的补完，不会往回搬
            if (markerLost || !verifyOwnMovingMarker(mFile, token))
                return markerLostResult('updating_configs');
            syncProgress({ phase: 'updating_configs', current: '' }, { force: true });
            if (markerLost)
                return markerLostResult('updating_configs');
            // 第 3 步：改别的应用配置里的路径。哪一份改不了只记下来不回头，反正第 4 步会在旧路径上留转发脚本
            let cfg = { updated: [], errors: [] };
            try {
                cfg = migrate.updateConfigs();
            }
            catch (e) {
                cfg.errors.push({ file: '', error: e?.message || String(e) });
            }
            // 第 4 步：旧位置的入口换成转发脚本
            syncProgress({ phase: 'writing_stubs', current: '' }, { force: true });
            let stubErrors = [];
            try {
                stubErrors = migrate.writeStubs() || [];
            }
            catch (e) {
                stubErrors = [e?.message || String(e)];
            }
            migrated = { updatedConfigs: cfg.updated, configErrors: cfg.errors, stubErrors };
        }
        else {
            // 进 saving_settings 之前核对标记还在且令牌仍是自己的；不是就停下按失败处理，绝不写设置或报成功
            if (markerLost || !verifyOwnMovingMarker(mFile, token)) {
                return markerLostResult('saving_settings');
            }
            syncProgress({ phase: 'saving_settings', current: '' }, { force: true });
            if (markerLost) {
                return markerLostResult('saving_settings');
            }
            const saved = await saveSettings(s => {
                s.storage = s.storage && typeof s.storage === 'object' ? s.storage : {};
                s.storage.dataDir = settingValue;
            }, { moveToken: token });
            if (!saved || !saved.ok) {
                let alreadyCommitted = false;
                if (!saved?.explicitRejection) {
                    // 先切离 saving_settings，使任何迟到的 PATCH 都被应用拒绝，再重读一次设置确认到底写没写进去
                    syncProgress({ phase: 'verifying_settings', current: '' }, { force: true });
                    try {
                        const actual = await currentConfiguredResolvedDir(defaultDir);
                        if (actual === rt)
                            alreadyCommitted = true;
                    }
                    catch { }
                }
                if (!alreadyCommitted) {
                    return failResult('settings_failed', saved?.error || '保存设置失败');
                }
            }
            // 提交（committed）之前再次核对标记还在且令牌仍是自己的；不是就停下按失败处理并如实报告
            if (markerLost || !verifyOwnMovingMarker(mFile, token)) {
                return markerLostResult('committed', { settingsMayBeUpdated: true });
            }
        }
        syncProgress({ phase: 'committed', current: '' }, { force: true });
        if (markerLost && !migrate) {
            return markerLostResult('committed', { settingsMayBeUpdated: true });
        }
        if (moveData) {
            removeMovedMarker(rt);
            writeDataMarker(rt);
        }
        // 搬完后在旧目录留一个很小的跳转标记，任何进程准备在旧目录新建文件前看到它就改去新目录
        if (exists(rf)) {
            try {
                writeMovedMarker(rf, migrate?.movedTarget || rt);
            }
            catch { }
            if (moveData) {
                try {
                    fs.rmSync(path.join(rf, DATA_MARKER_FILE), { force: true });
                }
                catch { }
                // 提交收尾时顺手删掉旧目录 running/ 里进程已死的残留槽位，避免以后搬回旧目录时被拦
                cleanDeadRunningSlots(rf);
                // 只清源目录里搬空了的 Pigeon 子目录和残留临时文件，不删源目录本身
                for (const name of [...PIGEON_ENTRIES, 'running']) {
                    const sub = path.join(rf, name);
                    if (exists(sub))
                        pruneEmptyDirs(sub);
                }
                try {
                    for (const name of fs.readdirSync(rf)) {
                        if (/^(journal\.json|lofts\.json|mcp-seen\.json)\.\d+(\.\d+)?\.tmp$/.test(name)) {
                            fs.rmSync(path.join(rf, name), { force: true });
                        }
                    }
                }
                catch { }
            }
        }
        return {
            ok: true,
            from: rf,
            to: rt,
            fromDisplay: tilde(rf),
            toDisplay: tilde(rt),
            dataDir: settingValue,
            moved: moved.length,
            total: pairs.length,
            ...(migrated || {}),
        };
    };
    try {
        if (moveData && exists(rf)) {
            return await withLock(path.join(rf, 'journal.json'), () => withLock(path.join(rf, 'lofts.json'), () => withLock(path.join(rf, 'running'), runMove)));
        }
        return await runMove();
    }
    catch (e) {
        if (['moving', 'saving_settings', 'verifying_settings', 'rolling_back', 'updating_configs', 'writing_stubs'].includes(markerState.phase) && !markerLost) {
            keepMarker = true;
            markerState.lastError = e?.message || String(e);
        }
        throw e;
    }
    finally {
        if (logFd != null) {
            try {
                fs.closeSync(logFd);
            }
            catch { }
            logFd = null;
        }
        if (keepMarker) {
            // 锁已释放、日志已关闭：标记为 stopped 交给恢复逻辑接管（即使本进程尚未退出也不会误判为仍在搬家）
            updateMovingMarker(mFile, { ...markerState, stopped: true, updatedAt: Date.now() });
        }
        else {
            releaseMovingMarker(mFile, token, logFile);
        }
    }
}
