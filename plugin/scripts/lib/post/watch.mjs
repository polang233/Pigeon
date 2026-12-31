// 由 core/src/lib/post/watch.mts 生成，请勿直接修改。
import { windows, inspectJob } from '../windows.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCAL, sleep, oneLine, loadSettings, readSettingsFile, isPaused, POST_DEFAULTS, dispatchPermission, disabledAgent, } from '../common.mjs';
import { getNote, patchNote, TERMINAL } from '../journal.mjs';
import { maskSecrets } from '../secrets.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, killGroup, onStopSignals, cwdStamp } from '../proc.mjs';
import { CLAUDE, CLAUDE_METHOD } from '../claude.mjs';
import { beginChanges } from '../changes.mjs';
import { METHOD as REMOTE, VIA as SSH } from '../remote.mjs';
import { CHECK_LIMIT } from '../verification.mjs';
import { readStdin } from './message.mjs';
import { pollMs, OWN_CODEX, OWN_WATCH, deadlineOf, startSampling, discardSampling, flushSampling, move, failExecution, killedText, unsureStop, } from './state.mjs';
import { launchSandbox, crossVia, receiverAllowed, refuseIfSnoozed } from './policy.mjs';
import { deliver } from './delivery.mjs';
import { followQueued } from './progress.mjs';
import { watchExec } from './exec.mjs';
import { watchClaude } from './claude.mjs';
import { watchMiniMax } from './minimax.mjs';
import { watchAcp } from './acp.mjs';
import { watchDsh } from './dsh.mjs';
import { watchAgyCli, watchAgy } from './agy.mjs';
import { watchRemote } from './remote.mjs';
/* ---------- 后台看护 ---------- */
// 暂停中排着的消息：每隔一个轮询间隔（默认 2 秒）读一次设置文件，继续了就送出，超过 pause_until 就不送了。
// 返回 true 表示可以送了；false 表示已经处理完（记成没发出，或者消息被别处改了）。
async function waitResume(band) {
    for (;;) {
        const cur = getNote(band);
        if (!cur || cur.state !== 'queued' || !cur.paused)
            return false;
        if (!isPaused(cur.to.loft))
            return true;
        if (Date.now() > ((cur.track && cur.track.pause_until) || 0)) {
            await move(band, { state: 'refused', reason: 'timeout', paused: false, error: tr('cli.post.pause') });
            return false;
        }
        await sleep(pollMs());
    }
}
// 看护进程起的子进程（codex exec、dsh、agy）：detached 自成一组，被停下时整组停
let watchChild = null;
function adoptChild(band, child) {
    watchChild = child;
    if (!child?.pid)
        return;
    const spawnedAt = windows ? inspectJob(child.pid) : Date.now();
    patchNote(band, { track: { pgid: child.pid, spawnedAt } }).then(r => {
        // 用户可能在作业刚启动、任务记录还没写入 PID 时就点了停止。
        if (windows && r?.note.state === 'stopped' && child.exitCode === null)
            child.kill();
    }).catch(() => { });
}
export async function watch(band) {
    let note = getNote(band);
    if (!note)
        return 1;
    if (TERMINAL.has(note.state))
        return 0;
    // 被停下（pigeon stop、应用里点停止，或者别的原因收到 SIGTERM / SIGINT / SIGHUP）：先停掉自己起的进程组，记成已停止再退出。
    // pigeon stop 会先记好已停止，这里的那一笔就不再动
    let stopping = false, scratch, stoppingWork;
    const inbound = !!note.track?.inbound;
    const cancel = new AbortController();
    const clean = () => { if (scratch) {
        try {
            fs.rmSync(scratch, { recursive: true, force: true });
        }
        catch { }
    } };
    const stop = () => {
        if (stopping)
            return;
        stopping = true;
        stoppingWork = (async () => {
            cancel.abort();
            try {
                if (watchChild?.pid)
                    await killGroup(watchChild.pid, { graceMs: 2000 });
            }
            catch { }
            try {
                const now = getNote(band), gone = !groupAlive(watchChild?.pid);
                if (!TERMINAL.has(now?.state))
                    await move(band, gone ? { state: 'stopped', progress: '', error: tr('cli.stop.watcherSignal') } : unsureStop(now));
                else if (now.stop_unconfirmed && gone)
                    await move(band, { state: 'stopped', error: killedText(now) });
                if (inbound && getNote(band)?.track?.stop_outcome === 'unconfirmed' && !groupAlive(watchChild?.pid))
                    await patchNote(band, { track: { stop_outcome: 'killed' } });
            }
            catch { }
            try {
                await flushSampling(band);
            }
            catch { }
            clean();
            if (!inbound)
                process.exit(0);
        })();
    };
    const unlisten = onStopSignals(stop);
    // 看护进程持有进程组，服务重启、平台无法发信号或无法核对 PID 时也能执行取消。
    const stopPoll = inbound || OWN_WATCH.includes(note.track?.method) ? setInterval(() => {
        const n = getNote(band);
        if (n?.state === 'stopped' || n?.stop_unconfirmed)
            stop();
    }, Math.min(250, pollMs())) : null;
    // 一起来就自己登记：发件的命令在“起了看护进程、还没写下它的 pid”时被停掉，也不会被当成没人管
    try {
        note = (await patchNote(band, { track: { watcher: process.pid } }))?.note || note;
    }
    catch { }
    try {
        const method = (note.track && note.track.method) || '';
        const needBody = note.paused || OWN_WATCH.includes(method);
        let d = null;
        if (needBody) {
            try {
                d = JSON.parse(await readStdin());
            }
            catch { }
        }
        if (note.via !== SSH && (note.to.agent === CLAUDE || method === CLAUDE_METHOD || d?.agent === CLAUDE || d?.type === CLAUDE_METHOD)) {
            const t = note.track, project = !!note.access;
            if (note.to.agent !== CLAUDE || method !== CLAUDE_METHOD || d?.type !== method || d.agent !== CLAUDE ||
                (project ? !['read', 'edit'].includes(note.access) || !t.cwd || t.cwd !== note.to.cwd || !t.cwdStamp : note.kind !== 'new' || t.cwd || note.to.cwd) ||
                (d.access || '') !== (note.access || '') || (d.cwd || '') !== (t.cwd || '') || (d.session || '') !== (note.to.session || '') ||
                (note.kind === 'new' ? !!note.to.session || (project && !t.claudeSession) : !note.to.session) || note.to.loft !== LOCAL || note.via !== 'queue' || note.model || note.effort ||
                note.track.machine !== os.hostname() || !Number.isFinite(note.track.deadline) ||
                typeof d.message !== 'string' || !d.message.trim()) {
                await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.claude.single') });
                return 1;
            }
        }
        if (note.paused) {
            if (!d) {
                await move(band, { state: 'refused', reason: 'offline', paused: false, error: tr('cli.post.missingBody') });
                return 1;
            }
            if (!await waitResume(band))
                return 0;
            const { post, raw, codex } = await loadSettings();
            const origin = d.pausedSender, permission = origin && dispatchPermission(note.from, raw, origin);
            const mustConfirm = crossVia(note.via) && post.confirmRemote && origin?.approval !== 'cross';
            if (!origin || permission === 'no' || (permission !== 'direct' && !origin.approval) || mustConfirm) {
                await move(band, { state: 'refused', reason: 'blocked', paused: false, error: tr('cli.post.permissionChanged') });
                return 1;
            }
            const blocked = OWN_CODEX.includes(method) && launchSandbox(d, codex, method === 'resume').error;
            if (blocked) {
                await move(band, { state: 'refused', reason: 'blocked', paused: false, error: blocked });
                return 1;
            }
            delete d.pausedSender;
            // 继续了：清掉暂停标记，等回信的时限从现在算起
            note = await move(band, { state: 'queued', paused: false, track: { deadline: deadlineOf(note, post, Date.now()) } });
            if (note?.state !== 'queued')
                return 0;
            if (!OWN_WATCH.includes(d.type)) {
                const r = await deliver(note, d, post);
                if (!r.ok)
                    return 0;
            }
        }
        note = getNote(band);
        if (!note || TERMINAL.has(note.state))
            return 0;
        if (method === CLAUDE_METHOD) {
            if (await refuseIfSnoozed(note, readSettingsFile().raw, note.track?.snoozeApproval))
                return 1;
            if (!note.track.cwd)
                return await watchClaude(note, d, cancel.signal, adoptChild);
        }
        if (note.verification) {
            // 不在用户项目里进行首单验证；只清理本进程创建的临时目录，绝不使用记录里的路径做清理。
            const { raw } = await loadSettings();
            if (disabledAgent(raw, note.to.agent) || !raw.agents?.[note.to.agent]?.added || method === 'agy') {
                await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.check.target') });
                return 1;
            }
            scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-check-'));
            note.track = { ...note.track, cwd: scratch, deadline: Date.now() + CHECK_LIMIT };
            d = { ...d, cwd: scratch, sandbox: 'read-only' };
        }
        if (['exec', 'resume', 'dsh', 'agycli', 'acp', CLAUDE_METHOD].includes(method) && note.track.cwd && !note.verification) {
            const cwd = note.track.cwd;
            if (!fs.existsSync(cwd) || (note.track.cwdStamp !== undefined &&
                (!note.track.cwdStamp || note.track.cwdStamp !== cwdStamp(cwd)))) {
                await move(band, { state: 'refused', reason: 'no_target', error: tr('cli.order.projectChanged') });
                return 1;
            }
            await beginChanges({ id: band, cwd });
            startSampling(band, cwd);
            if (stopping || TERMINAL.has(getNote(band)?.state)) {
                discardSampling(band);
                return 0;
            }
        }
        if (method === CLAUDE_METHOD)
            return await watchClaude(note, d, cancel.signal, adoptChild);
        if (OWN_WATCH.includes(method) && method !== 'agy') {
            const settings = await loadSettings();
            if (stopping || TERMINAL.has(getNote(band)?.state) || !await receiverAllowed(note, settings.raw))
                return 0;
            if (await refuseIfSnoozed(note, settings.raw, note.track?.snoozeApproval))
                return 1;
            if (method === REMOTE)
                return await watchRemote(getNote(band) || note, d, settings, cancel.signal);
            if (method === 'mmx')
                return await watchMiniMax(note, d, adoptChild);
            if (OWN_CODEX.includes(method))
                return await watchExec(note, d, settings, adoptChild);
        }
        if (method === 'acp')
            return await watchAcp(note, d, cancel.signal, adoptChild);
        if (method === 'dsh')
            return await watchDsh(note, d, adoptChild);
        if (method === 'agy')
            return await watchAgy(getNote(band) || note, d);
        if (method === 'agycli')
            return await watchAgyCli(note, d, adoptChild);
        return await followQueued(band, (getNote(band).track && getNote(band).track.deadline) || note.created + POST_DEFAULTS.waitTimeoutMin * 60000);
    }
    catch (e) {
        await failExecution(note, undefined, { error: tr('cli.post.watcherFailed', { why: oneLine(maskSecrets(e.message).text, 160) }) });
        return 1;
    }
    finally {
        clearInterval(stopPoll);
        if (stoppingWork)
            await stoppingWork;
        unlisten();
        clean();
        await flushSampling(band);
    }
}
