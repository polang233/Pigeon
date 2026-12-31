// 由 core/src/lib/post/exec.mts 生成，请勿直接修改。
import { windows, spawnJob } from '../windows.mjs';
import { oneLine, loadSettings, codexBin, HOME, childAgentEnv } from '../common.mjs';
import { getNote, TERMINAL } from '../journal.mjs';
import { maskSecrets } from '../secrets.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, killGroup } from '../proc.mjs';
import { canLaunchDispatchCheck } from '../verification.mjs';
import { move, failExecution, elapsed } from './state.mjs';
import { launchSandbox } from './policy.mjs';
import { deliver } from './delivery.mjs';
import { progressOf, applyProgress, followQueued } from './progress.mjs';
export async function watchExec(note, d, { codex: s, raw }, adoptChild) {
    const band = note.band;
    const message = d && d.message || '';
    if (!message.trim()) {
        await failExecution(note, undefined, { error: tr('cli.post.missingBody') });
        return 1;
    }
    const bin = codexBin();
    if (note.verification?.purpose === 'dispatch' && !canLaunchDispatchCheck(raw, note, d.dispatchCheck)) {
        await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.check.dispatchIdentity') });
        return 1;
    }
    const t = note.track;
    // resume：接着已有的、codex exec 开的对话（pigeon run、本机 pigeon new 开的）跑一轮。用那条对话自己的模型；正文从标准输入给
    const resume = t.method === 'resume';
    // 验证目录即使在启动前消失也不能回退到用户主目录。
    const cwd = note.verification ? t.cwd : t.cwd || HOME;
    const model = d.model || s.model, effort = d.effort || s.effort; // 命令行指定的优先，其次是设置
    const picked = launchSandbox(d, s, resume);
    if (picked.error) {
        await move(band, { state: 'refused', reason: 'blocked', paused: false, error: picked.error });
        return 1;
    }
    const sandbox = picked.sandbox;
    const cliArgs = ['exec', '--json', '--skip-git-repo-check', '-C', cwd, '-s', sandbox];
    if (resume)
        cliArgs.push('resume', note.to.session, '-');
    else {
        if (model)
            cliArgs.push('-m', model);
        if (effort)
            cliArgs.push('-c', `model_reasoning_effort="${effort}"`);
        cliArgs.push(windows ? '-' : message);
    }
    // detached：自成一个进程组，停的时候连它起的孙进程一起停
    const child = spawnJob(bin, cliArgs, { cwd, stdio: [resume || windows ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true, env: childAgentEnv('codex', band) });
    // 退出的事件马上接住：下面要先写一笔状态（要拿锁，可能等一会儿），子进程跑得快的话那时已经退出了，再接就漏了
    const closed = new Promise(r => { child.on('close', r); child.on('error', () => r(-1)); });
    adoptChild(band, child);
    if (resume || windows) {
        child.stdin.on('error', () => { });
        child.stdin.end(message);
    }
    // 输出的处理要在任何 await 之前接上：子进程退出时没人接的输出会被 Node 直接丢掉。“进行中”这一笔排在最前面，后面的状态跟着它写
    let buf = '', last = '', turnError = '', streamError = '', turnDetail;
    let started = false, completed = false, failed = false, timedOut = false;
    let pending = move(band, { state: 'flying' }).catch(() => { });
    const killer = setTimeout(() => { timedOut = true; if (child.pid)
        killGroup(child.pid, { graceMs: 5000 }).catch(() => { }); }, Math.max(1000, t.deadline - Date.now()));
    const parseEvent = line => {
        let ev;
        try {
            ev = JSON.parse(line);
        }
        catch {
            return;
        }
        if (!ev?.type)
            return;
        if (ev.type === 'thread.started' && ev.thread_id) {
            pending = pending.then(() => move(band, { state: 'delivered', to: { session: ev.thread_id } }));
        }
        if (ev.type === 'turn.started')
            started = true;
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
            started = true;
            const { phase, text } = ev.item;
            if ((!phase || phase === 'final_answer') && typeof text === 'string' && text.trim())
                last = text;
        }
        // error 可能只是重连，turn.failed 即使没带说明也表示这一轮失败。
        if (ev.type === 'turn.completed')
            completed = true;
        if (ev.type === 'turn.failed') {
            failed = true;
            turnDetail = ev.error;
            turnError = ev.error?.message || ev.message || '';
        }
        if (ev.type === 'error')
            streamError = ev.error?.message || ev.message || streamError;
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
            parseEvent(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
        }
    });
    let errTail = '';
    child.stderr.on('data', c => { errTail = (errTail + c.toString('utf8')).slice(-2000); });
    const code = await closed;
    clearTimeout(killer);
    if (buf)
        parseEvent(buf);
    if (child.pid && groupAlive(child.pid))
        await killGroup(child.pid, { graceMs: 2000 });
    await pending;
    const fresh = getNote(band);
    if (!fresh || (TERMINAL.has(fresh.state) && fresh.state !== 'lost'))
        return 0;
    const p = progressOf(fresh);
    const failedTurn = failed || p.state === 'lost';
    if (!timedOut && !failedTurn && p.state === 'home') {
        await applyProgress(fresh, p);
        return 0;
    }
    if (!failedTurn && code === 0 && !timedOut && completed && last) {
        await applyProgress(fresh, { state: 'home', answer: last });
        return 0;
    }
    const stderr = errTail.split('\n').map(x => x.trim()).filter(x => x && !/unrecognized configuration|rmcp/i.test(x)).at(-1);
    const why = turnError || p.error || streamError || stderr
        || (failedTurn ? tr('cli.post.turnFailed') : code === 0 ? tr('cli.post.noReply') : code === null ? tr('cli.post.exited') : tr('cli.post.exitCode', { name: 'codex', code }));
    // 这条对话正被 Codex 桌面应用占着（比如 run 做完后在应用里打开了它）：接着跑不了，但这时应用会接排队的消息，改走队列送进去，照常等回信
    if (resume && !timedOut && !started && !completed && !failedTurn && !p.turn && !TERMINAL.has(fresh.state) && /active writer/i.test(why)) {
        const { post } = await loadSettings();
        const deadline = Date.now() + post.waitTimeoutMin * 60000;
        const q = await deliver(fresh, { type: 'local', session: note.to.session, message, track: { method: '', pgid: 0, deadline } }, post);
        return q.ok ? await followQueued(band, deadline) : 0;
    }
    const err = timedOut ? tr('cli.post.timeout', { time: elapsed(note) })
        : resume ? tr('cli.send.resumeFailed', { why: oneLine(maskSecrets(why).text, 160) }) : tr('cli.post.execFailed', { why: oneLine(maskSecrets(why).text, 160) });
    // 记住明确的失败，随后 read / step 也不能凭对话记录把这一轮翻成已回信。
    const track = failedTurn ? { exec_failed: true } : undefined;
    if (timedOut || failedTurn || code !== 0 || completed)
        await failExecution(fresh, turnDetail || p.detail || turnError || streamError || stderr, { code: timedOut ? 'timeout' : undefined, error: err, track });
    else
        await move(band, { state: 'lost', error: err });
    return 0;
}
