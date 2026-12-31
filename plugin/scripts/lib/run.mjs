// 由 core/src/lib/run.mts 生成，请勿直接修改。
import { classifyFailure, failureText } from './failure.mjs';
import { maskSecrets } from './secrets.mjs';
// pigeon run：把活交给本机 Codex 时统一走这里。
// 读设置拼 codex exec 参数，处理 Codex 的老毛病（stdin 卡死、超时、噪音输出、图片存哪不可靠），
// 把执行过程实时报给 Pigeon 应用（PigeonRun 事件），最后只把精简结果交还给派活方。
// 生图活给 Codex 开一个收件箱（lib/outputs.mjs），它只往那里放成品，跑完由 Pigeon 复制进项目。
import { t } from './i18n.mjs';
import { windows, inspectJob, spawnJob } from './windows.mjs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { dshRuntime } from './dsh-runtime.mjs';
import path from 'node:path';
import zlib from 'node:zlib';
import { whyOf, toKeyOf } from './meta.mjs';
import { originOf } from './origin.mjs';
import { codexOptions, codexSandbox, sandboxFor, authorizeRun, overHops, snoozeApproval, snoozeBlock } from './post.mjs';
import { claudeCommand } from './claude.mjs';
import { dshBin, agyCliBin, agyHub, agentapiBin } from './agents.mjs';
import { pruneArtifacts } from './journal.mjs';
import { findLegacyPathRefs, findLegacyDirRemaining, findLegacyPending, legacyNotices } from './storage.mjs';
import { claudeDir as claudeHome, tilde } from './catalog.mjs';
import { openOutbox, finishOutputs, imageDirOf } from './outputs.mjs';
import { beginChanges, finishChanges, discardChanges } from './changes.mjs';
import { groupAlive, groupStatus, ownsGroup, killGroup, killGroupSync, onStopSignals, cwdStamp, saveOrder, readOrder, readRunMeta, writeRunMeta, isRunId, isPigeonProc, signalPigeon } from './proc.mjs';
import { HOME, sleep, oneLine, fmtDur, request, emit, loadSettings, codexBin, codexHome, pigeonDir, entryDir, runsDir, runningDir, outputsDir, codexAppRunning, withLockSync, LockBusy, TIMEOUT_BY_KIND, timeoutMinFor, waitIfStorageMovingSync, ensureDataDir, replaceTextFile, readMovingMarker, localHostname, isSameHost, pidAlive, procStartTimeMs, OUTPUTS_DEFAULTS, sender, delegationContext, childAgentEnv, receiverEnv, } from './common.mjs';
const ASPECT = { square: '正方形（1:1）', landscape: '横版（3:2）', portrait: '竖版（2:3）' };
const KINDS = ['image', 'code', 'review', 'general'];
const report = ev => emit('PigeonRun', ev);
// 串行上报队列：应用正常时保序发送；应用卡住积压时只保留最新一条 activity，
// 短任务的第一条动作可能还在等 thread 上报，给它留一次机会。其余积压的动作在 end 前丢掉，退出等待仍然封顶。
export function createReportQueue(sendFn = report, { endTimeoutMs = 2500 } = {}) {
    const pending = [];
    let pumping = false;
    let ended = false;
    let awaitingFirstActivity = false;
    const pump = async () => {
        if (pumping)
            return;
        pumping = true;
        try {
            while (pending.length > 0) {
                const next = pending.shift();
                if (next.ev.phase === 'thread')
                    awaitingFirstActivity = true;
                if (next.ev.phase === 'activity')
                    awaitingFirstActivity = false;
                try {
                    await sendFn(next.ev);
                }
                catch { }
                next.resolve();
            }
        }
        finally {
            pumping = false;
        }
    };
    const enqueue = ev => new Promise(resolve => {
        if (ev.phase === 'activity' && ended)
            return resolve();
        if (ev.phase === 'end')
            ended = true;
        if (ev.phase === 'activity' || (ev.phase === 'end' && !awaitingFirstActivity)) {
            const i = pending.findIndex(item => item.ev.phase === 'activity');
            if (i >= 0)
                pending.splice(i, 1)[0].resolve();
        }
        pending.push({ ev, resolve });
        pump();
    });
    return {
        push: (ev) => {
            const p = enqueue(ev);
            if (ev.phase === 'end' && endTimeoutMs > 0) {
                let timer;
                return Promise.race([
                    p.finally(() => clearTimeout(timer)),
                    new Promise(r => { timer = setTimeout(r, endTimeoutMs); }),
                ]);
            }
            return p;
        },
    };
}
export const keepOf = s => (s.sessionMode ? s.sessionMode !== 'temp' : s.showInCodex !== false);
export const openWhenOf = s => (['start', 'end', 'never'].includes(s.openWhen) ? s.openWhen : s.autoOpen ? 'end' : 'never');
const OPEN_WHEN = { start: '（一开始就在 Codex 里打开，跑完前只能看）', end: '（做完后在 Codex 里打开）', never: '' };
// Codex 默认用哪个模型：读 ~/.codex/config.toml 顶层的 model
function defaultModel() {
    try {
        const text = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8');
        const top = text.split(/^\[/m)[0];
        return (/^model\s*=\s*"([^"]+)"/m.exec(top) || [])[1] || '';
    }
    catch {
        return '';
    }
}
/* ---------- 并发：同时最多几个 Codex 任务 ---------- */
// 进程比记录晚启动，说明 pid 已复用。查不到启动时间时保守地留位，不能误停还在工作的进程组。
function runnerAlive(pid, started) {
    if (!pidAlive(pid))
        return false;
    const self = Number(pid) === process.pid;
    const start = self ? Date.now() - process.uptime() * 1000 : procStartTimeMs(pid);
    if (!start)
        return true;
    if (Number(started) > 0 && start > Number(started) + 5000)
        return false;
    return self || isPigeonProc(pid);
}
// 旧版本没有 host 字段。显式写了却为空或不可辨认时，保留记录，避免把异机进程当作本机。
function localRun(meta) {
    return !Object.hasOwn(meta, 'host') ||
        (typeof meta.host === 'string' && !!meta.host.trim() && isSameHost(meta.host));
}
export function liveRuns(dir = runningDir()) {
    const moving = !!readMovingMarker();
    if (!moving)
        fs.mkdirSync(dir, { recursive: true });
    let names = [];
    try {
        names = fs.readdirSync(dir);
    }
    catch {
        return [];
    }
    return names.filter(f => {
        if (!/^\d+\./.test(f))
            return false;
        const pid = Number(f.split('.')[0]);
        const id = f.slice(f.indexOf('.') + 1), records = path.join(path.dirname(dir), 'runs');
        const meta = readRunMeta(id, records);
        if (meta && !localRun(meta))
            return false;
        // 排队时也留一个同名文件，供应用识别活着的任务、供 _reap 清理；拿到名额才改写成时间戳。
        let slot = '';
        try {
            slot = fs.readFileSync(path.join(dir, f), 'utf8');
        }
        catch { }
        const waiting = slot.startsWith('waiting:');
        if (runnerAlive(pid, waiting ? slot.slice(8) : slot))
            return !waiting;
        if (!moving) {
            // 占位的 pigeon run 已经不在了（被 SIGKILL 之类，来不及收拾）：它起的 Codex 自成一组，可能还在改文件，一起停掉
            try {
                reapOrphanRun(id, records);
            }
            catch { }
            try {
                fs.rmSync(path.join(dir, f), { force: true });
            }
            catch { }
        }
        return false;
    });
}
// 停完以后进程组还在，或者查不到：不能说已停止
const stillThere = meta => ['ours', 'unknown'].includes(groupStatus(groupOf(meta)));
// 上次没能确认的，updated 已经不是登记进程的时间，不能再拿来认进程
const groupOf = meta => (meta.status === 'unconfirmed' && meta.spawnedAt == null ? { pgid: meta.pgid } : meta);
const canStopRun = meta => ['running', 'unconfirmed'].includes(meta.status);
// 一件 run 的命令已经不在了、记录却还是“在跑”：把它起的进程组停掉，记成已停止（不是失败）
export function reapOrphanRun(taskId, dir = runsDir()) {
    if (!isRunId(taskId))
        return false;
    const meta = readRunMeta(taskId, dir);
    if (!meta || !localRun(meta) || meta.status !== 'running')
        return false;
    if (meta.pid && runnerAlive(meta.pid, meta.started))
        return false;
    if (ownsGroup(meta))
        killGroupSync(meta.pgid);
    const unsure = stillThere(meta), status = unsure ? 'unconfirmed' : 'stopped';
    const steps = Array.isArray(meta.last_steps) ? meta.last_steps : [];
    const summary = unsure ? t('cli.stop.outcome.unconfirmed', { name: 'Codex' }) : meta.pgid ? oneLine(t('cli.run.summary.orphan', { last: lastText(steps, '') }), 300) : t('cli.run.stoppedQueued');
    const now = Date.now();
    const changes = discardChanges(taskId, dir);
    writeRunMeta(taskId, { ...meta, status, summary, changes, ended: now, updated: now, stopped_by: 'reap' }, dir);
    // 尽量告诉应用一声；发不出去也不要紧，应用读 runs 目录时照样看到已停止
    report({ phase: 'end', task_id: taskId, status, summary, changes, last_steps: steps, thread_id: meta.thread || null }).catch(() => { });
    return true;
}
async function waitForSlot(max, taskId, deadline, stopped = () => false) {
    let told = false;
    // 数空位和占位要在同一把锁里做，不然两个同时起的任务会一起挤进最后一个空位
    // 锁一时拿不到就当这次没空位，过会儿再试；目录写不了、磁盘满这类照样报出来，别装成“排队超时”
    const take = () => {
        for (let attempt = 0; attempt <= 5; attempt++) {
            try {
                waitIfStorageMovingSync();
                const rdir = path.resolve(runningDir());
                const baseDir = path.dirname(rdir);
                ensureDataDir(baseDir);
                const step = withLockSync(rdir, () => {
                    if (path.resolve(runningDir()) !== rdir)
                        return { __retryMoved: true };
                    ensureDataDir(baseDir);
                    if (liveRuns(rdir).length >= max)
                        return { ok: false };
                    fs.writeFileSync(path.join(rdir, `${process.pid}.${taskId}`), String(Date.now()));
                    return { ok: true };
                });
                if (step && step.__retryMoved)
                    continue;
                return !!step?.ok;
            }
            catch (e) {
                if (e instanceof LockBusy)
                    return false;
                throw e;
            }
        }
        return false;
    };
    while (!stopped()) {
        // stop 无法给派活命令发信号时会直接落盘；即使后来有了空位也不能再启动。
        if (readRunMeta(taskId)?.status === 'stopped')
            return 'stopped';
        if (Date.now() >= deadline)
            return false;
        if (take())
            return true;
        if (!told) {
            process.stderr.write(`已有 ${max} 个 Codex 任务在跑，排队等待…\n`);
            told = true;
        }
        for (let i = 0; i < 20 && !stopped(); i++)
            await sleep(100);
    }
    return 'stopped';
}
export function releaseSlot(taskId, pid = process.pid) {
    try {
        waitIfStorageMovingSync();
        fs.rmSync(path.join(runningDir(), `${pid}.${taskId}`), { force: true });
    }
    catch (e) {
        process.stderr.write(`Pigeon 清理并发槽位失败（${taskId}）：${e?.message || e}\n`);
    }
}
/* ---------- 拼任务说明 ---------- */
// 生图：outDir 是这件活的收件箱，成品只放那里，不往项目里写（复制进项目由 Pigeon 做）
export function buildPrompt(kind, brief, s, outDir) {
    const parts = [brief.trim()];
    if (kind === 'image') {
        const req = [`画面比例：${ASPECT[s.imageAspect] || ASPECT.square}`];
        if (s.imageTransparent)
            req.push('背景要真正透明（保留 alpha 通道）');
        let how = '用内置的图片生成能力（image_gen）生成。';
        if (s.imageMode === 'api') {
            how = process.env.OPENAI_API_KEY
                ? `用 imagegen 技能的 CLI 模式生成（用户已确认走 API），模型 ${s.imageModel}，质量 ${s.imageQuality}。`
                : '用内置的图片生成能力（image_gen）生成。';
        }
        parts.push(`\n生图要求：${how}${req.join('；')}。使用 PNG、JPEG、WebP 或 GIF 格式，每张不超过 32 MiB。最终成品（包括你用脚本处理过的）放到 ${outDir}，不要写进项目目录；处理过的不用再另放一份处理前的原图；文件名用简短的英文小写加连字符。`);
    }
    parts.push('\n完成后用简短中文回复：做了什么；产出了哪些文件（写绝对路径）；还有哪些地方没把握。不要提交 git，不要改任务没提到的文件。');
    return parts.join('\n');
}
export { sandboxFor };
// Codex 每一步的命令 → 画面上的动作
const cleanCommand = (cmd = '') => cmd.replace(/^\/bin\/(z|ba)?sh -lc\s+/, '').replace(/^['"]|['"]$/g, '').replace(/^rtk\s+/, '');
export function activityOfCommand(cmd = '') {
    const c = cleanCommand(cmd);
    if (/\b(rg|grep|find|fd|ag)\b/.test(c))
        return 'search';
    if (/\b(cat|sed|head|tail|less|read|ls|wc)\b/.test(c))
        return 'read';
    if (/\b(test|jest|vitest|pytest|npm|pnpm|yarn|node|swift|make|cargo|go)\b/.test(c))
        return 'run';
    if (/\b(cp|mv|mkdir|tee|apply_patch|patch)\b/.test(c))
        return 'code';
    return 'tool';
}
const NOISE = /ignoring \d+ unrecognized configuration|unrecognized configuration settings|AuthRequired|rmcp::transport/i;
// 最后几步：跑了什么命令、改了哪些文件（meta 的 last_steps，最多 5 条）。超时、停下时拿来说“做到哪了”
export const MAX_STEPS = 5;
export function stepOf(ev, cwd = '') {
    const it = (ev && ev.item) || {};
    if (ev.type === 'item.started' && it.type === 'command_execution')
        return { k: 'cmd', text: oneLine(cleanCommand(it.command), 120) };
    if (ev.type === 'item.completed' && it.type === 'file_change' && Array.isArray(it.changes) && it.changes.length) {
        const rel = p => { const s = String(p || ''); return cwd && s.startsWith(cwd + path.sep) ? s.slice(cwd.length + 1) : s; };
        const names = it.changes.map(c => rel(c && c.path)).filter(Boolean);
        return { k: 'edit', text: oneLine(names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : ''), 120) };
    }
    return null;
}
const stepText = x => t(x.k === 'edit' ? 'cli.run.step.edit' : 'cli.run.step.cmd', { text: x.text });
// “做到哪了”：最后几步（最多 3 条），加上它最后说的话
export function lastText(steps, lastMsg) {
    const parts = [];
    if (steps && steps.length)
        parts.push(t('cli.run.last.steps', { steps: steps.slice(-3).map(stepText).join(' → ') }));
    if (lastMsg)
        parts.push(t('cli.run.last.said', { text: oneLine(lastMsg, 160) }));
    return parts.length ? parts.join(t('cli.run.last.sep')) : t('cli.run.last.none');
}
// 用接活时可见的登录环境。文件和钥匙串都由 Codex 判断，避免读取凭据或把残留文件当成登录。
// 和 Mac 的 CodexLogin.check 保持一致。探测失败返回 null，仍需照常放行，交给 Codex 自己报错。
export function codexLoggedIn(bin) {
    const env = receiverEnv('codex');
    if (env.OPENAI_API_KEY?.trim())
        return true;
    if (!bin)
        return null;
    const r = spawnSync(bin, ['login', 'status'], {
        env, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 65536, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.error || ![0, 1].includes(r.status))
        return null;
    // 输出可能带账号信息，只匹配状态行。诊断里提到未登录、包装脚本空跑成功都不算。
    const lines = [r.stdout, r.stderr].flatMap(s => s.split(/\r?\n/)).map(s => s.trim().toLowerCase());
    if (lines.includes('not logged in'))
        return false;
    const ok = lines.some(s => s === 'logged in' || s.startsWith('logged in using ') || s.startsWith('api key configured - '));
    return r.status === 0 && ok ? true : null;
}
// 预检通过才请求放行，等待确认不占并发位。重发也按这次的发件人和设置重新判断。
async function checkRun(request, count) {
    const approval = await snoozeApproval(request.raw, 'codex', request.from);
    const resting = snoozeBlock(request.raw, 'codex', approval);
    if (resting)
        return { code: 1, reason: 'snoozed', error: resting };
    const bin = codexBin();
    if (!bin)
        return { code: 3, error: 'Codex 不可用：没找到 codex 命令（ChatGPT 应用里自带的也没有）。请改用子代理或自己完成。' };
    if (codexLoggedIn(bin) === false)
        return { code: 3, error: 'Codex 还没登录。先打开 ChatGPT 桌面应用登录一次，或在终端运行 codex login，再派活。这次没有派出去。' };
    const { maxHops } = request.post;
    if (overHops(count, maxHops)) {
        return { code: 1, error: `这条链已经传了 ${count - 1} 次，超过往返上限 ${maxHops}，为防止 agent 互相无限传话，不再发送。` };
    }
    const { from, brief, reason } = request;
    const why = await whyOf(reason, brief, 'codex@local', from.agent === 'you' ? 'you' : toKeyOf(from));
    const auth = await authorizeRun({ ...request, why });
    if (!auth.ok)
        return { code: 1, error: auth.error };
    return { bin, text: auth.text, why, approval, approved: !!auth.approved };
}
const startupError = e => 'codex 没起来：' + oneLine(e.code || e.message, 160);
/* ---------- run ---------- */
export async function run(args, { imageTrial = false } = {}) {
    const kind = KINDS.includes(args.kind) ? args.kind : 'general';
    const cwd = path.resolve(args.cwd || process.cwd());
    let brief = args._.join(' ');
    if (args['brief-file'])
        brief = fs.readFileSync(args['brief-file'], 'utf8');
    // pigeon resend：原文从上一件的派活原文里读（不经命令行，ps 里看不到）
    const old = typeof args['brief-order'] === 'string' ? readOrder(args['brief-order']) : null;
    if (typeof args['brief-order'] === 'string')
        brief = old?.text || '';
    const binding = old?.cwdStamp ?? cwdStamp(cwd);
    const sameFolder = () => !!binding && cwdStamp(cwd) === binding;
    if (!brief.trim()) {
        console.error('缺少任务说明：用 --brief-file <文件> 或在 -- 后面写。');
        return 64;
    }
    const { codex, outputs, appOnline, post, raw } = await loadSettings();
    const picked = imageTrial ? {} : codexOptions(args, codex);
    if (picked.error) {
        console.error(picked.error);
        return 64;
    }
    const s = imageTrial ? { ...codex, imageMode: 'builtin', imageAspect: 'square', imageTransparent: false, imageCopy: false } : { ...codex, ...picked };
    const outputsConf = imageTrial ? { ...outputs, keepRaw: false } : outputs;
    // --task-id 只给 pigeon resend 在后台重发时用（先定好编号好告诉应用），不能和已有的重
    const given = typeof args['task-id'] === 'string' && isRunId(args['task-id']) && !readRunMeta(args['task-id']) ? args['task-id'] : '';
    if (imageTrial && !given) {
        console.error(t('cli.trial.invalid'));
        return 64;
    }
    const taskId = given || 'pg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const titleOf = text => oneLine(args.title || text.split('\n')[0], 28);
    const retryOf = typeof args['retry-of'] === 'string' && isRunId(args['retry-of']) ? args['retry-of'] : '';
    const timeoutMin = timeoutMinFor(kind, s);
    const timeoutMs = timeoutMin * 60000;
    const t0 = Date.now();
    const from = await originOf(sender(), { retryOf });
    const origin = { from, ...delegationContext(from), ...(retryOf ? { retry_of: retryOf } : {}), ...(imageTrial ? { imageCheck: true } : {}) };
    waitIfStorageMovingSync();
    ensureDataDir(pigeonDir());
    fs.mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
    fs.chmodSync(runsDir(), 0o700);
    pruneArtifacts();
    // 被停下（pigeon stop、应用里点停止、Claude 那边停了这条命令、Ctrl-C）：停掉 Codex 的整个进程组，记成已停止，放掉占的位
    let stopSig = '', child = null;
    const offSignals = onStopSignals(sig => {
        if (stopSig)
            return;
        stopSig = sig;
        if (child && child.pid)
            killGroup(child.pid).catch(() => { });
    });
    const preflight = await checkRun({ taskId, from, brief, cwd, title: titleOf(brief), reason: args.reason, post, raw }, origin.count)
        .catch(e => ({ code: 1, error: startupError(e) }));
    // 放行时可能选了打码。标题、预览和重发原文都从最终正文生成，避免重发恢复打码前的内容。
    if (preflight.bin)
        brief = preflight.text;
    const title = titleOf(brief);
    // 派活原文：pigeon resend 和应用里的“重发”从这里读（只有自己能读，跟着 runs 目录清）
    const savedOrder = !imageTrial && saveOrder(taskId, {
        cmd: 'run', text: brief, cwdStamp: binding,
        args: {
            kind, cwd, title: typeof args.title === 'string' ? args.title : '', reason: typeof args.reason === 'string' ? args.reason : '',
            ...(args.temp ? { temp: true } : {}), ...(args.keep ? { keep: true } : {}), ...picked,
        },
    });
    // 这次任务保不保留会话：命令行 --temp / --keep 优先，其次是设置
    const keep = args.temp ? false : args.keep ? true : keepOf(s);
    const openWhen = openWhenOf(s);
    const model = s.model || defaultModel();
    const meta = {
        id: taskId,
        title,
        kind,
        prompt: oneLine(brief, 160),
        cwd, cwdStamp: binding,
        model: model || '',
        ...(picked.sandbox ? { sandbox: picked.sandbox } : {}),
        temp: !keep,
        status: 'running',
        started: t0,
        updated: t0,
        thread: '',
        detail: '',
        summary: '',
        files: [],
        outputs: [],
        copied: [],
        raw: [],
        out_dir: '',
        host: localHostname(),
        pid: process.pid,
        pgid: 0,
        last_steps: [],
        ...origin,
    };
    const saveMeta = (patch = {}) => {
        Object.assign(meta, patch, { updated: Date.now() });
        if ((patch.status === 'done' && !patch.error) || patch.status === 'failed')
            meta.replyReady = true;
        try {
            waitIfStorageMovingSync();
            ensureDataDir(pigeonDir());
            const rdir = runsDir();
            fs.mkdirSync(rdir, { recursive: true, mode: 0o700 });
            writeRunMeta(taskId, meta, rdir);
        }
        catch (e) {
            process.stderr.write(`Pigeon 保存派活状态失败（${taskId}）：${e?.message || e}\n`);
        }
    };
    let threadId = null, lastMsg = '', finalMsg = '', usage = null, timedOut = false, failed = false, turnDone = false, buf = '';
    const errs = [], steps = [];
    let finalError, stderrTail = '';
    const reportQueue = createReportQueue(report);
    const queueReport = ev => reportQueue.push(ev);
    let code, lastFile, logFile, log, outDir = '', registered = false;
    const release = () => {
        if (registered)
            releaseSlot(taskId);
        offSignals();
    };
    const why = preflight.why || { kind: 'lead', reason: typeof args.reason === 'string' ? args.reason.trim() : '' };
    const start = () => queueReport({ phase: 'start', task_id: taskId, title, kind, prompt: meta.prompt, cwd, model, temp: !keep, why, ...origin });
    // 启动前就结束的任务也有编号和原文。先落盘再撤掉标记，避免应用把它误判成孤儿。
    const early = async (exitCode, summary, reason) => {
        const status = exitCode === 5 ? 'stopped' : 'failed';
        // stop 兜底时已经写了终态并发过 end，不重复通知。
        const saved = registered && status === 'stopped' && readRunMeta(taskId);
        const alreadyStopped = saved?.status === 'stopped';
        // stop 可能在取基准之前已经写完终态，仍要清掉随后建立的快照。
        const discarded = discardChanges(taskId);
        const changes = saved?.changes ?? discarded;
        const failure = status === 'failed' && classifyFailure(summary);
        const result = { status, summary, ...(failure && { failure }), ...(reason && { reason }), changes, files: [], outputs: [], copied: [], raw: [], out_dir: meta.out_dir, thread_id: null, usage: null, last_steps: [] };
        if (!alreadyStopped)
            saveMeta({ status, summary, ...(failure && { failure }), ...(reason && { reason }), changes, ended: Date.now() });
        release();
        if (!registered)
            await start();
        if (!alreadyStopped)
            await queueReport({ phase: 'end', task_id: taskId, ...result, model });
        if (args.json)
            console.log(JSON.stringify({ id: taskId, ...result }));
        else
            console.log(savedOrder ? summary + '\n' + t('cli.run.resendHint', { id: taskId }) : summary);
        return exitCode;
    };
    if (stopSig)
        return early(5, t('cli.run.stoppedQueued'));
    if (!preflight.bin)
        return early(preflight.code, preflight.error, preflight.reason);
    const { bin } = preflight;
    try {
        // 应用按文件名认活着的任务。先登记再写 running，排队期间也能按编号停止。
        waitIfStorageMovingSync();
        ensureDataDir(pigeonDir());
        fs.mkdirSync(runningDir(), { recursive: true });
        fs.writeFileSync(path.join(runningDir(), `${process.pid}.${taskId}`), `waiting:${t0}`, { mode: 0o600 });
        registered = true;
        saveMeta();
        await start();
        // 排队最多等多久：和这件活自己的超时分开，按最长的那类算
        const queueMs = Math.max(timeoutMs, ...Object.values(TIMEOUT_BY_KIND).map(m => m * 60000));
        const slot = await waitForSlot(Math.max(1, Number(s.maxConcurrent) || 2), taskId, Date.now() + queueMs, () => !!stopSig);
        if (slot === 'stopped' || stopSig)
            return early(5, t('cli.run.stoppedQueued'));
        if (!slot)
            return early(2, `Codex 排队超时：等了 ${Math.round(queueMs / 60000)} 分钟仍没有空位。`);
        if (!sameFolder())
            return early(1, t('cli.order.projectChanged'));
        // 拿到名额才开收件箱，不给排队中止的生图任务创建目录。
        if (kind === 'image') {
            outDir = openOutbox(taskId);
            saveMeta({ out_dir: outDir });
        }
        const prompt = buildPrompt(kind, brief, s, outDir);
        lastFile = path.join(runsDir(), `${taskId}.last.md`);
        logFile = path.join(runsDir(), `${taskId}.jsonl`);
        // 派活时的完整任务说明（发给 Codex 的原文），和 .last.md 一样只有自己能读、跟着 keepDays 清
        try {
            fs.writeFileSync(path.join(runsDir(), `${taskId}.brief.md`), prompt, { mode: 0o600 });
        }
        catch (e) {
            process.stderr.write(`Pigeon 保存任务说明失败（${taskId}）：${e?.message || e}\n`);
        }
        // 拿到名额、取完基准后再核对权限。等放行和临时停用的单次豁免彼此独立。
        await beginChanges({ id: taskId, cwd });
        const latestWhy = preflight.approved ? why : await whyOf(args.reason, brief, 'codex@local', from.agent === 'you' ? 'you' : toKeyOf(from));
        const latest = await loadSettings();
        const auth = await authorizeRun({ from, raw: latest.raw, post: latest.post, why: latestWhy, approved: preflight.approved });
        if (stopSig || readRunMeta(taskId)?.status === 'stopped')
            return early(5, t('cli.run.stoppedQueued'));
        if (!sameFolder())
            return early(1, t('cli.order.projectChanged'));
        const resting = snoozeBlock(latest.raw, 'codex', preflight.approval);
        if (resting)
            return early(1, resting, 'snoozed');
        if (!auth.ok)
            return early(1, auth.error, 'blocked');
        const checked = codexSandbox(picked.sandbox, latest.codex, true);
        if (checked.error)
            return early(1, checked.error, 'blocked');
        const sandbox = checked.sandbox || sandboxFor(kind, latest.codex);
        const cliArgs = ['exec', '--json', '--skip-git-repo-check', '-C', cwd, '-s', sandbox, '-o', lastFile];
        if (s.model)
            cliArgs.push('-m', s.model);
        if (s.effort)
            cliArgs.push('-c', `model_reasoning_effort="${s.effort}"`);
        if (!keep)
            cliArgs.push('--ephemeral');
        if (outDir)
            cliArgs.push('--add-dir', outDir);
        cliArgs.push(windows ? '-' : prompt);
        if (kind === 'image')
            queueReport({ phase: 'activity', task_id: taskId, activity: 'image' });
        log = fs.createWriteStream(logFile, { mode: 0o600 });
        log.on('error', e => errs.push('写运行记录失败：' + oneLine(e.message, 120)));
        // stdin 必须关掉，否则 codex exec 会一直等“更多输入”
        // PIGEON_TASK_ID 给 Codex 自己的 hook 认任务
        // detached：Codex 自成一个进程组（组号就是它的 pid），停的时候连它起的孙进程（vite 之类）一起停
        child = spawnJob(bin, cliArgs, { cwd, stdio: [windows ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true, env: childAgentEnv('codex', taskId) });
        if (windows) {
            child.stdin.on('error', () => { });
            child.stdin.end(prompt);
        }
        if (child.pid)
            saveMeta({ pgid: child.pid, spawnedAt: windows ? inspectJob(child.pid) : Date.now() });
        if (stopSig && child.pid)
            killGroup(child.pid).catch(() => { });
        const killer = setTimeout(() => { timedOut = true; if (child.pid)
            killGroup(child.pid, { graceMs: 5000 }).catch(() => { }); }, timeoutMs);
        const decoder = new StringDecoder('utf8');
        const consume = text => {
            buf += text;
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl);
                buf = buf.slice(nl + 1);
                let ev;
                try {
                    ev = JSON.parse(line);
                }
                catch {
                    continue;
                }
                if (ev.type === 'thread.started') {
                    threadId = ev.thread_id;
                    saveMeta({ thread: threadId });
                    queueReport({ phase: 'thread', task_id: taskId, thread_id: threadId });
                    // 一开始就打开：Codex 应用的列表不列 Pigeon 派的对话，只能靠链接打开；-g 不抢焦点
                    if (keep && !windows && openWhen === 'start') {
                        try {
                            spawn('open', ['-g', `codex://threads/${threadId}`], { stdio: 'ignore', detached: true }).unref();
                        }
                        catch { }
                    }
                }
                const it = ev.item || {};
                const st = stepOf(ev, cwd);
                if (st) {
                    steps.push(st);
                    if (steps.length > MAX_STEPS)
                        steps.shift();
                    saveMeta({ last_steps: [...steps] });
                }
                if (ev.type === 'item.started' && it.type === 'command_execution') {
                    const detail = oneLine(cleanCommand(it.command), 80);
                    saveMeta({ detail });
                    queueReport({ phase: 'activity', task_id: taskId, activity: activityOfCommand(it.command), detail });
                }
                if (ev.type === 'item.started' && /image/.test(it.type || ''))
                    queueReport({ phase: 'activity', task_id: taskId, activity: 'image' });
                if (ev.type === 'item.completed' && it.type === 'agent_message') {
                    lastMsg = it.text || lastMsg;
                    if ((!it.phase || it.phase === 'final_answer') && it.text?.trim())
                        finalMsg = it.text;
                }
                if (ev.type === 'item.completed' && it.type === 'error' && !NOISE.test(it.message || ''))
                    errs.push(it.message);
                // 中途的 error 事件可能只是重连；最后一轮以 turn.failed 收尾才算失败
                if (ev.type === 'turn.completed') {
                    usage = ev.usage || null;
                    failed = false;
                    finalError = undefined;
                    turnDone = true;
                }
                if (ev.type === 'turn.failed') {
                    turnDone = false;
                    failed = true;
                    finalError = ev.error || ev.message;
                }
                if (ev.type === 'turn.failed' || ev.type === 'error')
                    errs.push(ev.error?.message || ev.message || JSON.stringify(ev));
            }
        };
        child.stdout.on('data', chunk => {
            log.write(chunk);
            consume(decoder.write(chunk));
        });
        child.stdout.once('end', () => consume(decoder.end() + '\n'));
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', text => {
            if (!NOISE.test(text) && !/rmcp/.test(text))
                stderrTail = (stderrTail + text).slice(-4000);
        });
        code = await new Promise(r => {
            child.on('close', r);
            child.on('error', e => { failed = true; errs.push('codex 没起来：' + oneLine(e.message, 160)); r(-1); });
        });
        clearTimeout(killer);
        // codex 自己退出了，它起的孙进程可能还占着端口：整组收干净
        if (child.pid && groupAlive(child.pid))
            await killGroup(child.pid, { graceMs: 2000 });
        // 等日志写完再往下走，不然退出时大的记录会被截掉
        await new Promise(r => log.end(r));
    }
    catch (e) {
        log?.end();
        if (child?.pid)
            await killGroup(child.pid);
        return early(1, startupError(e));
    }
    let savedAnswer = false, canFill = false;
    try {
        const stat = fs.lstatSync(lastFile, { throwIfNoEntry: false });
        if (!stat)
            canFill = true;
        else if (stat.isFile()) {
            fs.chmodSync(lastFile, 0o600);
            const m = fs.readFileSync(lastFile, 'utf8').trim();
            if (m) {
                lastMsg = finalMsg = m;
                savedAnswer = true;
            }
            else
                canFill = true;
        }
    }
    catch { } // 读不了的文件不能当作空文件覆盖。
    // 生图：收件箱 → 成品、原图草稿、项目里的副本（lib/outputs.mjs）
    const none = { files: [], outputs: [], copied: [], raw: [], out_dir: outDir, errors: [] };
    let out = none;
    if (kind === 'image') {
        try {
            const canCopy = sameFolder();
            out = finishOutputs({ outDir, threadId, cwd, codex: canCopy ? s : { ...s, imageCopy: false }, outputs: outputsConf });
            if (!canCopy && s.imageCopy !== false)
                out.errors.push(t('cli.order.projectChanged'));
        }
        catch (e) {
            out = { ...none, errors: [`整理产出失败：${e?.message || e}`] };
        }
    }
    const { files, outputs: products, copied, raw: originals, out_dir } = out;
    const changes = sameFolder() ? await finishChanges({ id: taskId, cwd }) : discardChanges(taskId);
    const result = { files, outputs: products, copied, raw: originals, out_dir, changes,
        ...(out.errors.length ? { copy_errors: out.errors } : {}) };
    // Codex 有时这一轮失败了还是退出码 0：看到 turn.failed / error 就算出错。被停下的不算失败
    const saved = readRunMeta(taskId);
    const alreadyStopped = saved?.status === 'stopped';
    const stopped = alreadyStopped || (!timedOut && (code !== 0 || !turnDone) && (!!stopSig || saved?.stopped_by === 'stop'));
    if (alreadyStopped && saved.changes)
        result.changes = saved.changes;
    const completed = code === 0 && !timedOut && !failed && !stopped;
    const noImages = completed && kind === 'image' && files.length === 0;
    // 退出码 0 但这一轮没正常收尾，又没有回信：不能算完成
    const noAnswer = completed && !noImages && !(finalMsg || (kind === 'image' && turnDone));
    const ok = completed && !noImages && !noAnswer;
    const status = ok ? 'done' : stopped ? 'stopped' : 'failed';
    if (ok && finalMsg && !savedAnswer) {
        if (canFill) {
            try {
                replaceTextFile(lastFile, lastFile + '.' + process.pid + '.tmp', finalMsg);
                savedAnswer = true;
            }
            catch { } // 已有最终回信，存盘失败单独提示。
        }
        if (!savedAnswer)
            result.error = t('cli.post.answerUnsaved');
    }
    if (noImages)
        result.warning = 'no_images';
    if (status === 'failed')
        result.failure = classifyFailure(finalError || [...errs, stderrTail].join(' '), timedOut ? 'timeout' : undefined);
    const imageWarning = ok && out.errors.length ? t('cli.outputs.incomplete') : '';
    // 超时摘要为末段回复留出空间，完整步骤仍随任务记录返回。
    const diagnostic = finalError?.message || errs[0] || (noAnswer && t('cli.run.noAnswer')) || stderrTail.trim().split('\n').at(-1) || `codex 退出码 ${code}`;
    const timeoutProgress = () => maskSecrets(lastText(steps.slice(-3).map(step => ({ ...step, text: oneLine(step.text, 70) })), lastMsg)).text;
    const summary = alreadyStopped ? saved.summary : oneLine(stopped ? t('cli.run.summary.stopped', { dur: fmtDur(Date.now() - t0), last: lastText(steps, lastMsg) })
        : noImages ? t('cli.outputs.noImages') : ok ? [result.error, imageWarning, finalMsg || lastMsg].filter(Boolean).join(' ')
            : timedOut ? t('cli.run.summary.timeout', { min: timeoutMin, last: timeoutProgress() })
                : failureText(result.failure, diagnostic), status === 'failed' ? 480 : Number(s.summaryChars) || 300);
    if (!alreadyStopped)
        saveMeta({ status, summary, ...result, thread: threadId || meta.thread, ended: Date.now(), last_steps: [...steps], ...(usage ? { usage } : {}), ...(model ? { model } : {}) });
    release();
    if (!alreadyStopped)
        await queueReport({ phase: 'end', task_id: taskId, status, summary, ...result, thread_id: threadId, usage, model, last_steps: [...steps] });
    if (ok && threadId && keep && !windows && openWhen === 'end') {
        try {
            execFileSync('open', [`codex://threads/${threadId}`]);
        }
        catch { }
    }
    if (args.json) {
        console.log(JSON.stringify({ id: taskId, status, summary, ...result, thread_id: threadId, usage, log_file: logFile, last_steps: [...steps] }));
    }
    else {
        const outcome = noImages ? 'Codex 结束了，但没有产出图片' : ok ? 'Codex 完成' : timedOut ? 'Codex 超时' : stopped ? t('cli.run.stopped') : 'Codex 出错';
        const lines = [
            `${outcome}（用时 ${fmtDur(Date.now() - t0)}）`,
            `摘要：${summary || '（没有回复）'}`,
        ];
        if (noImages)
            lines.push(`收件箱 ${out_dir} 里没有成品，Codex 的缓存里也没有这次的原图。可以看摘要和完整记录，确认 Codex 有没有调用生图，需要的话换个说法重派。`);
        if (kind === 'image' && (files.length || out.errors.length))
            lines.push(...outputLines(out, s, outputsConf, taskId));
        if (threadId)
            lines.push(keep ? `Codex 会话：codex://threads/${threadId}（保留在 Codex 应用里，可以接着聊）` : 'Codex 会话：临时任务，没有保留');
        if (usage)
            lines.push(`用量：输入 ${usage.input_tokens}（缓存 ${usage.cached_input_tokens || 0}），输出 ${usage.output_tokens}`);
        lines.push(`完整记录：${logFile}`);
        if (!ok && !noImages && savedOrder)
            lines.push(t('cli.run.resendHint', { id: taskId }));
        if (!appOnline)
            lines.push('提示：Pigeon 应用没开，这次没有画面，设置用的是保存的值或默认值。');
        console.log(lines.join('\n'));
    }
    if (noImages)
        return 4;
    return ok ? 0 : stopped ? 5 : timedOut ? 2 : 1;
}
// pigeon stop pg-…：先请那件 pigeon run 自己收拾（停掉 Codex 整组、记成已停止、放掉占的位、告诉应用）；
// 它不在了或者没在时限内收拾完，就按记下的组号自己停、自己记。返回 { ok, id, status, summary, changes } 或 { ok: false, code, error }
export async function stopRun(id, { waitMs = 10000 } = {}) {
    const meta = readRunMeta(id);
    if (!meta)
        return { ok: false, code: 'not_found', error: t('cli.stop.noRun', { id }) };
    if (!localRun(meta))
        return { ok: false, code: 'elsewhere', error: t('cli.stop.elsewhere', { id, host: String(meta.host || '?') }) };
    if (!canStopRun(meta))
        return { ok: false, code: 'ended', status: meta.status, error: t('cli.stop.runEnded', { id, status: meta.status }) };
    if (runnerAlive(meta.pid, meta.started) && signalPigeon(meta.pid, 'SIGTERM')) {
        for (const t0 = Date.now(); Date.now() - t0 < waitMs;) {
            await sleep(150);
            const m = readRunMeta(id);
            if (!m || !canStopRun(m))
                break;
        }
    }
    let m = readRunMeta(id) || meta;
    if (canStopRun(m) && m.pgid) {
        // 无法给派活进程发信号时，先让它知道这次退出是 stop 触发的。
        // 它可能还在收尾，给它一次写回结果的机会，避免两端争用同一份快照、重复上报。
        if (ownsGroup(groupOf(m))) {
            try {
                if (!readMovingMarker())
                    writeRunMeta(id, { ...m, stopped_by: 'stop' });
            }
            catch { /* 写盘失败也要停 */ }
            await killGroup(m.pgid);
        }
        const deadline = Date.now() + 2500;
        do {
            m = readRunMeta(id) || m;
            if (!canStopRun(m) || !pidAlive(m.pid))
                break;
            await sleep(100);
        } while (Date.now() < deadline);
    }
    if (canStopRun(m)) {
        const unsure = stillThere(m), status = unsure ? 'unconfirmed' : 'stopped';
        const steps = Array.isArray(m.last_steps) ? m.last_steps : [];
        const summary = unsure ? t('cli.stop.outcome.unconfirmed', { name: 'Codex' }) : !m.pgid ? t('cli.run.stoppedQueued') : oneLine(t('cli.run.summary.stopped', { dur: fmtDur(Date.now() - (Number(m.started) || Date.now())), last: lastText(steps, '') }), 300);
        const now = Date.now();
        // 可能还在改文件，留着快照等真正停下再核对
        const changes = unsure ? m.changes : m.pgid ? await finishChanges({ id, cwd: m.cwd }) : discardChanges(id);
        m = { ...m, status, summary, changes, ended: now, updated: now, stopped_by: 'stop' };
        waitIfStorageMovingSync();
        writeRunMeta(id, m);
        if (m.pid && !(unsure && pidAlive(m.pid)))
            releaseSlot(id, m.pid);
        await report({ phase: 'end', task_id: id, status, summary, changes, files: m.files || [], last_steps: steps, thread_id: m.thread || null });
    }
    return { ok: true, id, status: m.status, summary: m.summary || '', changes: m.changes };
}
// 生图结果给 Claude 看的几行：项目里的副本、Pigeon 留的那份、原图草稿
const keepDaysText = d => (d < 0 ? '一直留着' : d === 0 ? `先留 ${OUTPUTS_DEFAULTS.keepDays} 天` : `留 ${d} 天`);
function outputLines(out, s, oc, taskId) {
    const list = fs => fs.map(f => '  ' + f).join('\n');
    const lines = [];
    if (out.copied.length)
        lines.push(`产出文件（已复制进项目的 ${imageDirOf(s)}/）：\n${list(out.copied)}`);
    else if (out.outputs.length)
        lines.push(`产出文件（在 Pigeon 的收件箱里，${keepDaysText(oc.keepDays)}；没复制进项目${s.imageCopy === false ? '（设置关了复制）' : ''}，要的话跑 pigeon outputs copy ${taskId}）：\n${list(out.outputs)}`);
    if (out.removed)
        lines.push('Pigeon 没留副本（设置为复制进项目后就删）。');
    else if (out.copied.length)
        lines.push(`Pigeon 留的一份（${keepDaysText(oc.keepDays)}）：${out.out_dir}`);
    if (out.fromRaw)
        lines.push('Codex 没往收件箱放成品，用的是它生成的原图（没经过后期处理）。');
    if (out.raw.length)
        lines.push(`原图草稿 ${out.raw.length} 张：${path.join(out.out_dir, 'raw')}`);
    for (const e of out.errors)
        lines.push(`! ${e}`);
    return lines;
}
/* ---------- settings / doctor ---------- */
export async function settingsCmd() {
    const { codex: s, post, outputs, source, raw } = await loadSettings();
    const d = (raw && raw.dispatch) || {}, rules = Array.isArray(d.rules) ? d.rules : [];
    // 生图交给谁：加过默认规则后看“生图、改图”那条（seed-image），之前看旧的开关
    const img = rules.find(r => r && r.id === 'seed-image');
    const imageLine = d.seeded
        ? `- 生图交给 Codex：${img && img.on !== false ? `是（分派规则“${img.when}”，${img.mode === 'must' ? '照做' : '建议'}）` : '否（分派规则里没开“生图、改图”那条）'}`
        : `- 生图优先交给 Codex：${s.preferForImages ? '是' : '否'}`;
    const lines = [
        `Pigeon 设置（来自${source}）：`,
        'Codex 派活（run）：',
        imageLine,
        `- 生图方式：${s.imageMode === 'api' ? `API（模型 ${s.imageModel}，质量 ${s.imageQuality}${process.env.OPENAI_API_KEY ? '' : '；但没检测到 OPENAI_API_KEY，会退回内置方式'}）` : '内置 image_gen（不需要 key，模型和质量不可选）'}`,
        `- 图片比例：${ASPECT[s.imageAspect] || s.imageAspect}${s.imageTransparent ? '，透明背景' : ''}`,
        `- 生图存放：Codex 把成品放进 Pigeon 的收件箱（${tilde(outputsDir())}/<任务编号>/），${s.imageCopy !== false ? `跑完复制到项目的 ${imageDirOf(s)}/` : '不复制进项目（要时用 pigeon outputs copy <任务编号>）'}`,
        `- Pigeon 留的一份：${outputs.keepDays < 0 ? '一直留着' : outputs.keepDays === 0 ? '不留（复制进项目后就删）' : `留 ${outputs.keepDays} 天`}；原图草稿：${outputs.keepRaw ? '也留一份' : '不留'}`,
        `- 对话记录：${keepOf(s) ? '保留到 Codex 应用' : '临时任务，不保留'}${keepOf(s) ? OPEN_WHEN[openWhenOf(s)] : ''}；单次可用 --temp / --keep 改`,
        `- 统一走包装层：${s.routeAll !== false ? '是（直接跑 codex exec 会被拦下）' : '否'}`,
        `- 模型：${s.model || 'Codex 默认'}；推理档位：${s.effort || 'Codex 默认'}；沙箱：${s.sandbox === 'auto' ? '按任务类型自动' : s.sandbox}`,
        `- 超时：${Number(s.timeoutMin) > 0 ? `${s.timeoutMin} 分钟（自己设的，所有类型都用它）` : `按任务类型，写代码、审查 ${TIMEOUT_BY_KIND.code} 分钟，生图和其他 ${TIMEOUT_BY_KIND.image} 分钟`}；同时最多 ${s.maxConcurrent} 个；摘要最长 ${s.summaryChars} 字`,
        '送信（send / new）：',
        `- 中继站对话：${post.relayThread || '还没设置（远程发送要先 pigeon relay use <对话id|latest>）'}`,
        `- 往返上限：${post.maxHops} 程；等回信：${post.waitTimeoutMin} 分钟（发给已有对话的到点记成没回音；本机新开的 Codex 对话不受它限制，最多 4 小时）`,
        `- 跨电脑发送前让你确认：${post.confirmRemote ? `是（在 Pigeon 面板里点“放行”才发，${post.crossTimeoutSec} 秒没人点就不发；应用没开时弹系统框）` : '否（直接发）'}`,
        `- 暂停：全部暂停或某台暂停时，消息先排着，继续后自己送出（最多排 ${post.pauseMaxMin} 分钟）`,
    ];
    console.log(lines.join('\n'));
    return 0;
}
function claudeSetup() {
    const claudeDir = claudeHome();
    const found = claudeCommand();
    const cmd = found?.source === 'desktop' ? t('cli.doctor.claudeDesktop', { path: found.bin })
        : found?.bin || t(fs.existsSync('/Applications/Claude.app') ? 'cli.doctor.claudeNoPath' : 'cli.doctor.claudeNone');
    const read = f => { try {
        return fs.readFileSync(path.join(claudeDir, f), 'utf8');
    }
    catch {
        return '';
    } };
    const plugin = /"pigeon(@|")/.test(read('plugins/installed_plugins.json')) || /forward\.sh/.test(read('settings.json') + read('settings.local.json'));
    return { cmd, plugin };
}
export async function doctor() {
    const bin = codexBin();
    const app = await request('GET', '/api/detect');
    const { post } = await loadSettings();
    const zstdOk = typeof zlib.zstdDecompressSync === 'function';
    const claude = claudeSetup();
    const dsh = dshBin(), dshError = dshRuntime(dsh).error;
    const agy = agyCliBin();
    const agyApp = agentapiBin();
    const agyLive = agyApp ? agyHub() : null;
    const dataPath = tilde(pigeonDir());
    const entryPath = tilde(entryDir());
    const lines = [
        t('cli.doctor.node', { v: process.version }) + (zstdOk ? '' : t('cli.doctor.nodeOld')),
        t('cli.doctor.dataDir', { dir: dataPath }) + (entryPath !== dataPath ? t('cli.doctor.entryDir', { dir: entryPath }) : ''),
        t('cli.doctor.claude', { cmd: claude.cmd, plugin: claude.plugin ? t('cli.doctor.configured') : t('cli.doctor.pluginMissing') }),
        t('cli.doctor.codexCmd', { v: bin || t('common.notFound') }),
        t('cli.doctor.codexLogin', { v: { true: t('cli.doctor.loggedIn'), false: t('cli.doctor.loggedOut'), null: t('cli.doctor.unknown') }[String(codexLoggedIn(bin))] }),
        t('cli.doctor.codexApp', { v: codexAppRunning() ? t('cli.doctor.running') : t('cli.doctor.codexAppOff') }),
        t('cli.doctor.dsh', { v: dsh || t('cli.doctor.notDetected') }),
        ...(dshError ? ['! ' + dshError] : []),
        t('cli.doctor.agy', { cli: agy || t('cli.doctor.notInstalled'), app: agyApp ? (agyLive ? t('cli.doctor.running') : t('cli.doctor.installedClosed')) : t('cli.doctor.notInstalled') }),
        t('cli.doctor.app', { v: app ? t('cli.doctor.running') : t('cli.doctor.appOff') }),
        t('cli.doctor.relay', { v: post.relayThread || t('cli.doctor.relayNone') }),
    ];
    if (app && app.json && app.json.codex)
        lines.push(t('cli.doctor.codexState', { v: app.json.codex.detail }));
    // 旧默认目录 ~/.pigeon 的事：还没迁成、两边都有东西、还有配置指着旧位置
    for (const line of legacyNotices({ legacyPending: findLegacyPending(), legacyDirRemaining: findLegacyDirRemaining(), legacyPathRefs: findLegacyPathRefs() }))
        lines.push(`! ${line}`);
    console.log(lines.join('\n'));
    return bin ? 0 : 3;
}
export { HOME };
