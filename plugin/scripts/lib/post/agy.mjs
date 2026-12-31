// 由 core/src/lib/post/agy.mts 生成，请勿直接修改。
import { t as tr } from '../i18n.mjs';
import { spawnJob } from '../windows.mjs';
import os from 'node:os';
import { LOCAL, sleep, oneLine, HOME, childAgentEnv } from '../common.mjs';
import { getNote, patchNote } from '../journal.mjs';
import { trailTee } from '../trail.mjs';
import { AGY, HINT_AGY, agyModelsCached, agySlug, agentOfArg, agyHub, agyNew, agySend, agyList, agySteps, agyAnswer, agyWaiting, agyCliBin, agyCliArgs, agyCliInput, agyCliEvent, agyDenials, } from '../agents.mjs';
import { maskSecrets } from '../secrets.mjs';
import { groupAlive, killGroup } from '../proc.mjs';
import { say, report } from './message.mjs';
import { pollMs, move, failExecution, finishOther, timedOutMsg, progressReporter } from './state.mjs';
import { beginHandoff } from './delivery.mjs';
// 经 agy 命令行：拿到 result 就算这一轮完了（它有时还会等标准输入，拿到就停掉它）
export async function watchAgyCli(note, d, adoptChild) {
    const band = note.band, t = note.track;
    const message = d && d.message || '';
    if (!message.trim()) {
        await failExecution(note, undefined, { error: tr('cli.post.missingBody') });
        return 1;
    }
    const bin = agyCliBin();
    if (!bin) {
        await move(band, { state: 'refused', reason: 'offline', error: tr('cli.post.noAgy') });
        return 0;
    }
    const cwd = t.cwd || HOME;
    // 设置里写了超时才传给 agy；没写（0）不限，让它做完
    const mins = t.limit ? Math.max(1, Math.ceil((t.deadline - Date.now()) / 60000)) : 0;
    const child = spawnJob(bin, agyCliArgs({ session: d.session || '', model: d.model || '', mode: d.mode || '', timeoutMin: mins }), { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: childAgentEnv(AGY, band) });
    const closed = new Promise(r => { child.on('close', r); child.on('error', () => r(-1)); }); // 先接住退出（同 watchExec）
    adoptChild(band, child);
    child.stdin.on('error', () => { });
    const prog = progressReporter(band);
    const tee = trailTee(band);
    let steps = 0;
    child.stdin.end(agyCliInput(message));
    // 同 watchExec：先接上输出，“进行中”排在最前面
    let buf = '', result = null, err = '', timedOut = false, pending = move(band, { state: 'flying' }).catch(() => { });
    const stop = () => { if (child.pid)
        killGroup(child.pid, { graceMs: 5000 }).catch(() => { }); };
    const killer = setTimeout(() => { timedOut = true; stop(); }, Math.max(1000, t.deadline - Date.now() + 30000));
    const consume = chunk => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const raw = buf.slice(0, nl), e = agyCliEvent(raw);
            buf = buf.slice(nl + 1);
            if (!e)
                continue;
            // 过程只需要 step_update，不把 result 里的用量、账号或诊断写进过程文件。
            if (e.conversation)
                tee.line(raw);
            const id = e.conversation || e.result?.conversation;
            if (id && !note.to.session) {
                note.to.session = id;
                pending = pending.then(() => move(band, { state: 'delivered', to: { session: id } }));
            }
            if (e.step) {
                steps++;
                prog.set(tr('cli.post.agyStep', { what: e.step, step: steps }));
            }
            if (e.result) {
                // 同一进程可能重复输出 result。仍沿用最后一条回信，计数或会话冲突时放弃这一笔。
                if (result && (result.totalTokens !== e.result.totalTokens || result.conversation !== id))
                    e.result.totalTokens = null;
                if (id && id !== note.to.session)
                    e.result.totalTokens = null;
                if (!result)
                    stop();
                result = e.result;
            }
        }
    };
    child.stdout.setEncoding('utf8').on('data', consume);
    child.stdout.on('end', () => { if (buf.trim())
        consume('\n'); });
    child.stderr.on('data', c => { err = (err + c.toString('utf8')).slice(-8000); });
    const code = await closed;
    clearTimeout(killer);
    if (child.pid && groupAlive(child.pid))
        await killGroup(child.pid, { graceMs: 2000 });
    tee.close();
    await prog.done();
    await pending;
    if (getNote(band)?.progress)
        await patchNote(band, { progress: '' });
    const denied = agyDenials(err);
    if (result?.status === 'SUCCESS' && !result.error && result.response.trim()) {
        const note2 = denied.length ? `\n\n（Pigeon：Antigravity 有 ${denied.length} 个操作要人批准，在命令行里被跳过了：${maskSecrets(denied.join('；')).text}）` : '';
        const local = !timedOut && t.machine === os.hostname() && note.via === 'queue'
            && note.from?.loft === LOCAL && note.to.loft === LOCAL && note.to.agent === AGY;
        await finishOther(band, result.response.trimEnd() + note2, local ? result.totalTokens : null);
        return 0;
    }
    const why = result ? (result.error || tr('cli.post.agyStatus', { status: result.status || tr('cli.post.unknown') }) + (denied.length ? tr('cli.post.agyDenied', { ops: denied.join(tr('cli.sep')) }) : '')) : (err.trim().split('\n').at(-1) || tr('cli.post.exitCode', { name: 'agy', code }));
    await failExecution(note, (result?.failure?.code !== 'unknown' ? result?.failure : null) || result?.error || err, {
        code: timedOut ? 'timeout' : (result?.failure?.code !== 'unknown' ? result?.failure?.code : undefined) || (denied.length && !result?.error ? 'permission' : undefined),
        error: timedOut ? timedOutMsg(note) : tr('cli.post.agentFailed', { name: 'Antigravity', why: oneLine(maskSecrets(why).text, 200) })
    });
    return 0;
}
export async function watchAgy(note, d) {
    const band = note.band, t = note.track;
    const message = d && d.message || '';
    if (!message.trim()) {
        await failExecution(note, undefined, { error: tr('cli.post.missingBody') });
        return 1;
    }
    const hub = agyHub();
    if (!hub) {
        await move(band, { state: 'refused', reason: 'offline', error: HINT_AGY });
        return 0;
    }
    const session = d.session || '';
    const base = session ? ((agyList(hub) || []).find(x => x.id === session) || {}).steps || 0 : 0;
    const started = await beginHandoff(note, 'agy_app');
    if (!started.ok)
        return 0;
    const r = session ? agySend(hub, session, message) : agyNew(hub, { prompt: message, model: d.model || '', title: d.title || '' });
    if (!r.ok) {
        if (!session && r.failure)
            await failExecution(note, r.failure, { code: r.failure.code, error: r.error });
        else
            await move(band, { state: 'refused', reason: session ? 'no_target' : 'offline', error: r.error });
        return 0;
    }
    const id = session || r.id;
    const delivered = await move(band, { state: 'delivered', to: { session: id }, track: { handoff: '' } });
    if (delivered?.state !== 'delivered')
        return 0;
    // 等它这一轮停下来：不在跑了，而且 base 之后有了回复
    let quiet = 0, said = '';
    while (Date.now() < t.deadline) {
        await sleep(pollMs());
        const h = agyHub() || hub;
        const s = (agyList(h) || []).find(x => x.id === id);
        if (s && s.running) {
            // 停着等你批准（比如读工作区外的文件）：Pigeon 不替你点，写进任务里，等你在 Antigravity 里处理
            const w = agyWaiting(agySteps(h, id), base), msg = w ? tr('cli.post.agyWaiting', { what: w }) : '';
            if (msg !== said) {
                said = msg;
                await patchNote(band, { error: msg });
                await report(getNote(band));
            }
            quiet = 0;
            continue;
        }
        if (!s) {
            quiet = 0;
            continue;
        }
        if (s.failure) {
            await failExecution(note, s.failure, { code: s.failure.code });
            return 0;
        }
        if (said) {
            said = '';
            await patchNote(band, { error: '' });
        }
        const answer = agyAnswer(agySteps(h, id), base);
        if (answer) {
            await finishOther(band, answer);
            return 0;
        }
        // 停着却没有回复：可能还没开始，多等几次；一直这样就算没回音
        if (++quiet > 30)
            break;
    }
    await move(band, { state: 'lost', error: Date.now() >= t.deadline ? timedOutMsg(note) + tr('cli.post.agyCheck') : tr('cli.post.agyStopped') });
    return 0;
}
/* ---------- 模型列表 ---------- */
// pigeon models [antigravity] [--json]：Antigravity 能用的模型（读它本机服务，没开时用上次存的）
export async function modelsCmd(args) {
    const which = agentOfArg(args._[0] || 'antigravity');
    if (which !== AGY) {
        console.error('现在只列 Antigravity 的模型：pigeon models antigravity。Codex 的模型列表应用自己读。');
        return 64;
    }
    const l = agyModelsCached();
    if (args.json) {
        console.log(JSON.stringify({ antigravity: l }));
        return 0;
    }
    if (!l.models.length) {
        say('还没读到 Antigravity 的模型列表：打开 Antigravity 再试一次。');
        return 1;
    }
    say(`Antigravity 的模型（${l.live ? '刚读的' : '上次读的，Antigravity 现在没开'}；默认 ${agySlug(l.default.model, l.default.effort, l.models)}）：`, ...l.models.map(m => `  ${m.id}　${m.name}${m.efforts.length ? `　思考：${m.efforts.join(' / ')}` : ''}${m.tag ? `　［${m.tag}］` : ''}`), '新开对话：pigeon new --agent antigravity --model <上面的 id> --effort <思考强度>');
    return 0;
}
