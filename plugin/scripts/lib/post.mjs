// 由 core/src/lib/post.mts 生成，请勿直接修改。
// 送信：send / new / wait / read / log / lofts / relay，以及后台看护进程（_watch）。
import { failureText } from './failure.mjs';
import { windows } from './windows.mjs';
import fs from 'node:fs';
import { dshRuntime } from './dsh-runtime.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LOCAL, LOCAL_NAME, newBand, isBand, loadSettings, codexBin, codexAppRunning, pidAlive, sender, HOME, isPeer, childAgentEnv, dispatchPermission, disabledAgent, } from './common.mjs';
import { addNote, getNote, patchNote, readJournal, TERMINAL } from './journal.mjs';
import { fileSize, findRollout } from './rollout.mjs';
import { sendInstruction, newInstruction } from './relay.mjs';
import { originOf } from './origin.mjs';
import { getThread, listThreads, listProjects } from './codex-state.mjs';
import { isRelay } from './relays.mjs';
import { DSH, AGY, AGENT_NAME, HINT_AGY, agyModelsCached, agySlug, agentOfArg, dshBin, dshSessionInfo, findDshSession, dshModels, pickDshModel, agentapiBin, agyHub, agyCliBin, agyCliSessions, AGY_CLI_MODES, } from './agents.mjs';
import { readLofts, resolveTarget, findLoft, resolveProject, pigeonTitleOf } from './lofts.mjs';
import { maskSecrets } from './secrets.mjs';
import { t as tr } from './i18n.mjs';
import { whyOf, toKeyOf } from './meta.mjs';
import { cwdStamp, runOfThread } from './proc.mjs';
import { CLAUDE, CLAUDE_ACCESS, CLAUDE_METHOD, claudeProject, claudeDispatchStatus, claudeCodeError, } from './claude.mjs';
import { MMX, mmxBin } from './minimax.mjs';
import { acpRoute, acpEnabled, grokAcpError, GROK_ACP_PROVIDER, isAcp } from './acp-agents.mjs';
import { claudeBinding } from './claude-resume.mjs';
import { boundSession, scopeOf } from './acp-resume.mjs';
import { METHOD as REMOTE, VIA as SSH, deviceOf, remoteCfg, safeLabel, MAX_TEXT } from './remote.mjs';
import { challenge, CHECK_LIMIT, canLaunchDispatchCheck } from './verification.mjs';
import { makeOut, footer, messageHead, report, saveBody, overHops, routeOf, makeNote, refuseNew, keepOrder, extrasOf, bodyOf, } from './post/message.mjs';
import { OPEN_MAX_MIN, deadlineOf, move } from './post/state.mjs';
import { EFFORTS, codexSandbox, screenText, askUser, askKindOf, queueDispatch, blockedMessage, disabledMessage, snoozeApproval, snoozeBlock, stoppedDispatch, agentCfg, } from './post/policy.mjs';
import { PIGEON_SCRIPT, HINT_APP, relayStatus, launch } from './post/delivery.mjs';
import { modelLabel, waitCmd } from './post/read.mjs';
export { footer, eventOf, answersDir, saveAnswer, readAnswer, bodiesDir, saveBody, readBody, chainFor, overHops, makeNote, } from './post/message.mjs';
export { OPEN_MAX_MIN, deadlineOf } from './post/state.mjs';
export { EFFORTS, codexSandbox, sandboxFor, launchSandbox, codexOptions, screenText, snoozeApproval, snoozeBlock, authorizeRun, } from './post/policy.mjs';
export { PIGEON_SCRIPT, wakeThread, codexQueue, relayStatus } from './post/delivery.mjs';
export { progressOf, applyProgress, reapOrphan, reapAll, step, reapCmd } from './post/progress.mjs';
export { modelsCmd } from './post/agy.mjs';
export { watch } from './post/watch.mjs';
export { stopNote } from './post/stop.mjs';
export { trailCmd, answerOf, readCmd, waitCmd, fetchCmd, logCmd } from './post/read.mjs';
export { loftsCmd, relayCmd, relayCheck } from './post/relay.mjs';
const pausedText = (band, post) => [`消息已排上，编号 ${band}`,
    `Pigeon 现在是暂停的，这条消息先排着，继续之后会自己送出，不用重发（最多排 ${post.pauseMaxMin} 分钟，超过就不发了）。`,
    `看进展：node "${PIGEON_SCRIPT}" read ${band}`];
/* ---------- send ---------- */
export async function sendCmd(args) {
    const o = makeOut(args);
    const text = await bodyOf(args);
    if (typeof text !== 'string')
        return o.usage(64, text.error);
    if (!text.trim())
        return o.usage(64, '消息是空的：pigeon send --to <对话> "要说的话"（或 --file <文件>、--stdin）');
    if (args.model || args.effort)
        return o.usage(64, '已有对话换不了模型和思考强度。要指定，请用 pigeon new 新开一条对话。');
    const { post, secrets, raw } = await loadSettings();
    const from = await originOf(sender(), { retryOf: args['retry-of'] });
    const { chain, count, warn, parent_id, error } = routeOf(args, from);
    if (error)
        return o.usage(64, error);
    const band = newBand();
    if (warn)
        o.err(warn);
    const target = String(args.to || '').trim();
    const asked = isBand(target) ? getNote(target) : null;
    const claude = agentOfArg(args.agent) === CLAUDE || asked?.to?.agent === CLAUDE;
    // 续聊沿用原任务的目录。可改不沿用上一轮，这一轮没写就是只读
    const root = claude && asked?.to?.agent === CLAUDE ? asked.to.session : '', bound = claude && claudeBinding(root, from);
    if (claude) {
        if (!bound)
            return o.usage(64, tr(asked?.to?.agent === CLAUDE && asked.access ? 'cli.claude.resumeUnavailable' : 'cli.claude.single'));
        if (args.cwd)
            return o.usage(64, tr('cli.claude.resumeDir'));
        if (args.sandbox && !Object.hasOwn(CLAUDE_ACCESS, args.sandbox))
            return o.usage(64, tr('cli.claude.access'));
    }
    const res = claude ? { ok: true, target: { loft: LOCAL, loft_name: LOCAL_NAME, session: root, title: bound.title, cwd: bound.cwd, agent: CLAUDE } } : resolveTarget(args.to);
    if (res.ok && (res.target.agent === 'opencode' || agentOfArg(args.agent) === 'opencode')) {
        if (res.target.agent !== 'opencode' || !isBand(target) || args.sandbox || args.cwd ||
            !boundSession(raw, acpRoute(raw, 'opencode').profile, res.target.session, from, res.target.cwd))
            return o.usage(64, tr('cli.acp.resumeUnavailable'));
    }
    if (!res.ok && !res.notFound) {
        o.usage(64, res.error);
        if (res.candidates)
            o.err(res.candidates.slice(0, 8).map(c => `  ${c.id}  ${c.title || ''}`).join('\n'));
        return 64;
    }
    const to = res.ok ? res.target : { loft: LOCAL, loft_name: LOCAL_NAME, session: '', title: String(args.to || '') };
    // 标题：--title 写了就用；这条对话是 Pigeon 开的就沿用开的时候给的（pigeon new、pigeon run 的 --title；Codex 那边的标题是说明的第一行，几条都一样）
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const via = to.loft === LOCAL ? 'queue' : 'relay';
    // 重发时沿用已经打码的会话名，避免从设备缓存重新读出原名。
    const savedTitle = via === 'relay' && typeof args.sessionTitle === 'string' && args.sessionTitle;
    const heading = title || savedTitle || (res.ok && pigeonTitleOf(to.session)) || to.title;
    const sc = screenText(text, via === 'relay' && secrets.mode, 'send', heading);
    to.title = sc.safe?.title ?? sc.title;
    const extra = extrasOf(args, text);
    if (parent_id)
        extra.parent_id = parent_id;
    const note = makeNote({ band, kind: 'send', replyTo: args['reply-to'], chain, count, from, to, via, text, extra, track: { asker: process.pid } });
    // send 的 to.title 也可能是沿用的会话名。只有本次明确提供的标题可用作任务名。
    if (title)
        note.to.explicit_title = true;
    // 原文先存下：没发出（没人理、连不上）的，用户也能点重发。收件人写成解析好的“对话@设备”
    const retry = { to: to.agent === 'opencode' || to.agent === CLAUDE ? to.session : res.ok && to.session ? `${to.session}@${to.loft}` : String(args.to || '') };
    if (title)
        retry.title = sc.title;
    else if (savedTitle || sc.title !== heading)
        retry.sessionTitle = sc.title;
    keepOrder(band, 'send', sc.text, args, retry);
    if (dispatchPermission(from, raw) === 'no')
        return o.notReady(note, blockedMessage, 1, 'blocked');
    if (!res.ok) {
        await refuseNew(note, res.error, 'no_target', messageHead(text, 80));
        return o.refused(note, res.error, 'no_target');
    }
    if (disabledAgent(raw, note.to.agent, note.to.loft))
        return o.notReady(note, disabledMessage, 1, 'blocked');
    const snoozeOK = await snoozeApproval(raw, note.to.agent, from);
    const resting = snoozeBlock(raw, note.to.agent, snoozeOK);
    if (resting)
        return o.notReady(note, resting, 1, 'snoozed');
    if (overHops(count, post.maxHops)) {
        const err = `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，为防止 agent 互相无限传话，不再发送。`;
        await refuseNew(note, err, 'max_hops', messageHead(sc.safe?.text ?? sc.text, 80));
        return o.refused(note, err, 'max_hops');
    }
    if (to.agent === CLAUDE) {
        note.track.cwdStamp = cwdStamp(to.cwd);
        return launchOther(o, note, { agent: CLAUDE, session: to.session, cwd: to.cwd, access: CLAUDE_ACCESS[args.sandbox || 'read-only'], snoozeApproval: snoozeOK }, post, args, text);
    }
    if (to.agent === DSH || to.agent === AGY || to.agent === 'opencode')
        return launchOther(o, note, { agent: to.agent, session: to.session, cwd: to.cwd || '', via: to.via || '', mode: sandboxArg(args), snoozeApproval: snoozeOK }, post, args, text);
    const bin = codexBin();
    if (!bin)
        return o.notReady(note, 'Codex 不可用：没找到 codex 命令（ChatGPT 应用里自带的也没有）。');
    // codex exec 开的对话（pigeon run、本机 pigeon new 开的）：Codex 桌面应用不替这种对话接排队的消息（实测排进去就一直躺在
    // 队列里，2026-12-16），所以不走 codex queue，由看护进程接着这条对话跑一轮（exec resume），和本机新开对话一样能等到回信、能停
    let resume = null;
    if (args.sandbox !== undefined)
        return o.usage(64, tr('cli.codex.sandboxResume'));
    if (via === 'queue') {
        if (isRelay(post, to.session))
            return o.usage(64, '这条是中继站对话，不能直接给它发消息。');
        if (to.archived) {
            const e = `对话「${to.title}」已归档，对方收不到。`;
            await refuseNew(note, e, 'no_target', messageHead(text, 80));
            return o.refused(note, e, 'no_target');
        }
        if (to.source === 'exec') {
            const r = runOfThread(to.session);
            // 那件 run 还在跑：两边同时往一条对话里写会乱，先等它做完或停掉
            if (r && r.status === 'running' && r.pid && pidAlive(r.pid))
                return o.notReady(note, tr('cli.send.runBusy', { id: r.id }));
            // 只继承原任务明确指定的权限。自动档要等启动前按原任务类型和最新设置计算。
            const first = readJournal().notes.find(n => n.kind === 'new' && n.to?.session === to.session && n.track?.sandbox);
            resume = { cwd: to.cwd || r?.cwd || '', sandbox: first?.track.sandbox || r?.sandbox, kind: r?.kind };
        }
    }
    else {
        const rs = relayStatus(post, to.loft);
        if (!rs.ok)
            return o.notReady(note, rs.error);
        if (!codexAppRunning())
            return o.notReady(note, HINT_APP);
    }
    note.why = await whyOf(args.reason, text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
    if (resume) {
        const rollout = to.rollout || (getThread(to.session) || {}).rollout || findRollout(to.session);
        Object.assign(note.track, { method: 'resume', cwd: resume.cwd, rollout, offset: fileSize(rollout) });
    }
    note.track.deadline = deadlineOf(note, post);
    if (via === 'relay')
        Object.assign(note.track, { host: to.loft });
    const askKind = askKindOf(via, from, raw, post, note.why);
    const approved = await queueDispatch(note, post, sc, askKind, '', o);
    if (!approved.ok)
        return o.refused(note, approved.error, approved.reason);
    const sendText = approved.text;
    const message = sendText.trimEnd() + footer(band, from);
    const d = resume ? { type: 'resume', session: to.session, message, ...resume }
        : via === 'queue'
            ? { type: 'local', session: to.session, message }
            : { type: 'relay', instr: sendInstruction({ band, threadId: to.session, hostId: to.loft, title: note.to.title, loftName: to.loft_name, body: message, waitMin: post.waitTimeoutMin }) };
    const r = await launch(note, { ...d, snoozeApproval: snoozeOK }, post, askKind);
    if (r.uncertain) {
        saveBody(note.band, sendText);
        return o.unconfirmed(note, r.error);
    } // 可能已送达，留着原文供核对和重发
    if (!r.ok)
        return o.refused(note, r.error, r.reason);
    saveBody(note.band, sendText); // 送出去（或排进暂停）以后才存，存的是真正发出去的样子（选了打码就是打码后的）；拦下、没人理、没送出的不留
    if (r.paused) {
        o.say(...pausedText(band, post));
        return o.done(0, { ok: true, band, state: 'queued', paused: true });
    }
    const warnApp = via === 'queue' && !resume && !codexAppRunning() ? '\n提示：Codex 桌面应用没开，消息会一直排着队，打开应用后才会被接手。' : '';
    o.say(`消息已发出，编号 ${band}`, `收件人：${note.to.title || to.session}${to.loft === LOCAL ? '（本机）' : `@${to.loft_name}（经中继站转发，会跑一轮模型，有 token 成本）`}` + warnApp + (resume ? '\n' + tr('cli.send.viaResume') : ''), `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
    if (args.wait && !o.json)
        return waitCmd({ _: [band], timeout: args.timeout });
    return o.done(0, { ok: true, band, state: 'flying' });
}
/* ---------- new ---------- */
export async function verifyCmd(args) {
    const { raw } = await loadSettings();
    const { verification, text, error } = challenge(raw, args.agent, args.mode);
    if (error)
        return makeOut(args).usage(64, error);
    // 正文、标题、目录、权限和超时不接受调用方覆盖。
    const title = verification.purpose === 'dispatch' ? tr('cli.check.dispatchTitle') : tr('cli.check.title');
    return newCmd({ agent: verification.agent, title, _: [text], json: !!args.json,
        wait: !!args.wait, timeout: 4, ...(verification.agent === DSH ? { sandbox: 'read-only' } : {}) }, verification);
}
// inbound：别的电脑经 SSH 派来的，编号、发件人和第几程由它定（remote-serve.mjs 核对过）
export async function newCmd(args, verification = null, inbound = null) {
    const o = makeOut(args);
    const text = await bodyOf(args);
    if (typeof text !== 'string')
        return o.usage(64, text.error);
    if (!text.trim())
        return o.usage(64, '消息是空的：pigeon new --loft <设备> --title "标题" "要说的话"（或 --stdin）');
    const model = typeof args.model === 'string' ? args.model.trim() : '';
    const effort = typeof args.effort === 'string' ? args.effort.trim().toLowerCase() : '';
    if (args.model === true || args.effort === true)
        return o.usage(64, '--model 和 --effort 后面要跟值，比如 --model gpt-6-luna --effort high');
    const agent = agentOfArg(args.agent || 'codex');
    // DSH 有自己的档位（off / low / high / max），派出前按它的配置核对
    if (effort && agent !== DSH && !EFFORTS.includes(effort))
        return o.usage(64, `思考强度只能是 ${EFFORTS.join(' / ')}，收到「${args.effort}」。`);
    if (!agent)
        return o.usage(64, tr('cli.new.unknownAgent', { agent: args.agent }));
    if (agent === CLAUDE && (effort || model || args.session || args['session-id'] || args.resume || args.continue || args.to))
        return o.usage(64, tr('cli.claude.single'));
    if (isAcp(agent) && (effort || model))
        return o.usage(64, tr('cli.acp.model'));
    if (agent === MMX && (effort || (model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(model))))
        return o.usage(64, 'MiniMax 文本任务只支持模型名，不接受 --effort。');
    const { post, secrets, raw } = await loadSettings();
    const from = inbound ? inbound.from : await originOf(sender(), { retryOf: args['retry-of'] });
    const { chain, count, warn, parent_id, error } = inbound ? { chain: '', count: inbound.count } : routeOf(args, from);
    if (error)
        return o.usage(64, error);
    if (warn)
        o.err(warn);
    const band = inbound?.band || newBand();
    // 本机频道只写入发件端点。永远不拼进 Claude 的正文、启动参数或工作目录。
    const channel = args.channel;
    if (agent === CLAUDE && from.agent === 'you' && typeof channel === 'string' && channel &&
        channel.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(channel) && channel !== '.' && channel !== '..')
        from.channel = channel;
    // Claude Code 不读其他客户端的项目或会话。
    // Codex 验证只在看护进程新建的空目录里运行，审批和任务记录也不绑定发件项目。
    const local = !args.loft || args.loft === LOCAL;
    const noProject = local && (agent === CLAUDE || (agent === 'codex' && !!verification));
    const lofts = noProject ? [] : [...readLofts().lofts.filter(l => !isPeer(l.id)), ...remoteCfg(raw).devices];
    let loft = findLoft(lofts, args.loft || LOCAL);
    if (loft?.error)
        return o.usage(64, loft.error);
    if (agent === CLAUDE && loft && loft.id !== LOCAL && !isPeer(loft.id))
        return o.usage(64, tr('cli.claude.single'));
    if (!noProject && loft && loft.id === LOCAL)
        loft = { ...loft, projects: listProjects() };
    if (!loft)
        return o.usage(64, `没找到设备「${args.loft}」。先跑 pigeon lofts；远程设备要先 pigeon lofts --refresh`);
    if (isPeer(loft.id))
        return newRemote(o, args, { band, agent, loft, text, model, effort, from, chain, count, parent_id, post, raw });
    // 本机 Claude Code 只用这次写明的目录，有目录默认只读。SSH 来件只收文字。
    let claude = null;
    if (!inbound && agent === CLAUDE && (args.cwd || args.sandbox)) {
        if (typeof args.cwd !== 'string' || !args.cwd.trim() || (args.sandbox && !Object.hasOwn(CLAUDE_ACCESS, args.sandbox)))
            return o.usage(64, tr('cli.claude.access'));
        const dir = claudeProject(args.cwd.trim());
        if (dir.error)
            return o.usage(64, dir.error);
        claude = { cwd: dir.cwd, access: CLAUDE_ACCESS[args.sandbox || 'read-only'] };
    }
    let sandbox = '';
    if (agent === 'codex' && args.sandbox !== undefined) {
        if (loft.id !== LOCAL)
            return o.usage(64, tr('cli.codex.sandboxRemote'));
        const picked = codexSandbox(args.sandbox, raw.codex || {});
        if (picked.error)
            return o.usage(64, picked.error);
        sandbox = picked.sandbox;
    }
    const exact = loft.id !== LOCAL && (!!process.env.PIGEON_SEND_ID || args.projectPinned === true);
    const pr = resolveProject(loft, noProject ? '' : args.project, { exact });
    if (!pr.ok)
        return o.usage(64, pr.error);
    if (agent !== 'codex' && loft.id !== LOCAL)
        return o.usage(64, `${AGENT_NAME[agent]} 只能在这台 Mac 上新开对话。`);
    const via = loft.id === LOCAL ? 'queue' : 'relay';
    const supplied = typeof args.title === 'string' ? args.title.trim() : '';
    const sc = screenText(text, via === 'relay' && secrets.mode, 'new', supplied);
    const title = sc.safe?.title ?? sc.title;
    const to = { loft: loft.id, loft_name: loft.name, session: '', title, agent };
    const extra = extrasOf(args, text);
    if (parent_id)
        extra.parent_id = parent_id;
    if (!noProject && loft.id === LOCAL) {
        const setDir = agent !== 'codex' && process.env.PIGEON_SEND_ID
            ? String(agentCfg(raw, agent).cwd || '').trim().replace(/^~(?=\/|$)/, HOME) || HOME : '';
        to.cwd = path.resolve(pr.project?.path || args.cwd || setDir || process.cwd());
    }
    if (claude)
        to.cwd = claude.cwd;
    // 模型和思考强度：本机新开对话由 codex exec 的 -m 和 -c 指定；经中继站的写进 create_thread 的 model 和 thinking
    const note = makeNote({ band, kind: 'new', replyTo: args['reply-to'], chain, count, from, to, via, text, model, effort, extra, track: { asker: process.pid, ...(inbound ? { inbound: 'running' } : {}) } });
    if (to.cwd)
        note.track.cwdStamp = cwdStamp(to.cwd);
    if (verification) {
        note.verification = verification;
        delete note.ctx;
    }
    else if (!inbound && agent === CLAUDE) {
        keepOrder(band, 'new', text, args, { agent, loft: LOCAL, title, ...(claude ? { cwd: claude.cwd } : {}), ...(from.channel ? { channel: from.channel } : {}) });
    }
    else if (!inbound) {
        // 重发绑定实际解析出的目录或设备项目 id。设置、项目别名和最近会话之后都可能改变。
        const destination = via === 'relay' ? { project: pr.project.id, projectPinned: true } : { cwd: to.cwd };
        // 原样发送时保留完整显式标题，重发若改选打码，不能只检查截断后的片段。
        const retryTitle = via === 'relay' && secrets.mode !== 'mask' && supplied ? supplied : sc.title;
        keepOrder(band, 'new', sc.text, args, {
            loft: loft.id, title: retryTitle, ...(agent !== 'codex' ? { agent } : {}), ...destination,
            ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        });
    }
    if (dispatchPermission(from, raw) === 'no')
        return o.notReady(note, blockedMessage, 1, 'blocked');
    if (disabledAgent(raw, agent, loft.id))
        return o.notReady(note, disabledMessage, 1, 'blocked');
    const snoozeOK = inbound ? '' : await snoozeApproval(raw, agent, from);
    const resting = snoozeBlock(raw, agent, snoozeOK);
    if (resting)
        return o.notReady(note, resting, 1, 'snoozed');
    if (overHops(count, post.maxHops)) {
        const err = `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，不再发送。`;
        await refuseNew(note, err, 'max_hops', messageHead(sc.safe?.text ?? sc.text, 80));
        return o.refused(note, err, 'max_hops');
    }
    if (agent === CLAUDE)
        return launchOther(o, note, { agent, ...claude, snoozeApproval: snoozeOK }, post, args, text);
    if (agent !== 'codex') {
        // 目录：命令里写的 > 在 Pigeon 应用里派的用设置里的（没设就是主目录）> 当前目录（Claude Code 派的就是它的项目）
        const cwd = to.cwd;
        if (!fs.existsSync(cwd))
            return o.usage(64, `项目目录不存在：${cwd}`);
        note.to.cwd = cwd;
        return launchOther(o, note, { agent, session: '', cwd, model, effort, title, mode: sandboxArg(args), snoozeApproval: snoozeOK }, post, args, text);
    }
    const bin = codexBin();
    if (!bin)
        return o.notReady(note, 'Codex 不可用：没找到 codex 命令（ChatGPT 应用里自带的也没有）。');
    let cwd = '';
    if (via === 'queue') {
        // 本机新开对话：后台看护进程跑 codex exec，对话会留在 Codex 应用里
        cwd = to.cwd || '';
        if (!verification && !fs.existsSync(cwd))
            return o.usage(64, `项目目录不存在：${cwd}`);
    }
    else {
        const rs = relayStatus(post, loft.id);
        if (!rs.ok)
            return o.notReady(note, rs.error);
        if (!codexAppRunning())
            return o.notReady(note, HINT_APP);
    }
    note.why = await whyOf(args.reason, text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
    if (via === 'queue')
        Object.assign(note.track, { method: 'exec', cwd, offset: 0, ...(sandbox ? { sandbox } : {}) });
    else
        Object.assign(note.track, { host: loft.id, project: pr.project.id });
    note.track.deadline = verification ? note.created + CHECK_LIMIT : deadlineOf(note, post);
    const askKind = askKindOf(via, from, raw, post, note.why);
    const approved = await queueDispatch(note, post, sc, askKind, pr.project ? pr.project.name : path.basename(cwd), o);
    if (!approved.ok)
        return o.refused(note, approved.error, approved.reason);
    const sendText = approved.text;
    const message = note.verification ? sendText : sendText.trimEnd() + footer(band, from);
    const d = via === 'queue'
        ? { type: 'exec', message, cwd, model, effort, ...(sandbox ? { sandbox } : {}) }
        : { type: 'relay', instr: newInstruction({ band, projectId: pr.project.id, projectName: pr.project.name, loftName: loft.name, title: note.to.title, body: message, waitMin: post.waitTimeoutMin, model, effort }) };
    if (verification?.purpose === 'dispatch') {
        d.dispatchCheck = { startedAt: Number(process.env.PIGEON_FROM_MCP_STARTED_AT), approved: !!askKind };
        if (!canLaunchDispatchCheck((await loadSettings()).raw, note, d.dispatchCheck)) {
            const error = tr('cli.check.dispatchIdentity');
            await move(band, { state: 'refused', reason: 'blocked', error });
            return o.refused(note, error, 'blocked');
        }
    }
    const r = await launch(note, { ...d, snoozeApproval: snoozeOK }, post, askKind);
    if (r.uncertain) {
        saveBody(note.band, sendText);
        return o.unconfirmed(note, r.error);
    } // 可能已送达，留着原文供核对和重发
    if (!r.ok)
        return o.refused(note, r.error, r.reason);
    saveBody(note.band, sendText); // 送出去（或排进暂停）以后才存，存的是真正发出去的样子（选了打码就是打码后的）；拦下、没人理、没送出的不留
    if (r.paused) {
        o.say(...pausedText(band, post));
        return o.done(0, { ok: true, band, state: 'queued', paused: true });
    }
    o.say(`消息已发出，编号 ${band}（新开对话「${note.to.title}」）`, `设备：${loft.name}${via === 'relay' ? '（经中继站转发，会跑一轮模型，有 token 成本）' : ''}`, `模型：${modelLabel(note) || (via === 'relay' ? '对方设备的默认设置' : '本机 Codex 设置')}`, `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
    if (args.wait && (!o.json || note.verification))
        return waitCmd({ _: [band], timeout: args.timeout, json: o.json });
    return o.done(0, { ok: true, band, state: 'flying' });
}
/* ---------- DSH、Antigravity ---------- */
// 都在本机，不经中继站、不问放行。由看护进程跑：DSH 跑 dsh headless，Antigravity 经 agentapi 发、再读它本机服务等回复
// --sandbox：DSH 的权限档（read-only 只读、workspace-write 能改工作目录），不写看设置，再不写用它自己的默认（能改工作目录）
const DSH_MODES = ['read-only', 'workspace-write'];
const sandboxArg = args => (typeof args.sandbox === 'string' ? args.sandbox.trim() : '');
async function launchOther(o, note, d, post, args, text) {
    const band = note.band, name = AGENT_NAME[d.agent];
    if (d.mode && d.agent !== DSH)
        return o.usage(64, '--sandbox 只对 DeepSeek Harness 有用。');
    if (d.mode && !DSH_MODES.includes(d.mode))
        return o.usage(64, `--sandbox 只能是 ${DSH_MODES.join(' / ')}，收到「${d.mode}」。`);
    if (d.agent === MMX && !mmxBin())
        return o.notReady(note, '没找到 MiniMax CLI。请安装 mmx 并登录。');
    if (d.agent === DSH) {
        const bin = dshBin();
        if (!bin)
            return o.notReady(note, windows ? '没找到 dsh 命令。先在终端运行 npm install -g @deepseek-ai/dsh@latest，再重试。' : '没找到 DeepSeek Harness 的命令行：/Applications/DeepSeek Harness.app 装了吗？');
        const { error } = dshRuntime(bin, childAgentEnv(DSH, band));
        if (error)
            return o.notReady(note, error);
        if (d.model || d.effort) {
            const cfg = dshModels(childAgentEnv(DSH, band));
            if (!cfg)
                return o.notReady(note, '读不到 DeepSeek Harness 的模型配置，没法指定模型和思考强度，没有发送。');
            const pick = pickDshModel(cfg, d);
            if (pick.error)
                return o.usage(64, pick.error);
            d.dshModel = pick;
        }
        else if (d.session) {
            // DSH 接着说时会换回它的默认模型。原来那件指定过的，这一轮照旧
            d.dshModel = readJournal().notes.filter(n => n.to?.agent === DSH && n.to.session === d.session && n.track?.dshModel)
                .sort((a, b) => b.created - a.created)[0]?.track.dshModel;
            // 原来的模型可能已经从 DSH 里删掉。读不到配置时照旧发，由 DSH 自己核对
            const cfg = d.dshModel && dshModels(childAgentEnv(DSH, band)), bad = cfg && pickDshModel(cfg, d.dshModel).error;
            if (bad)
                return o.notReady(note, `这条对话原来用的模型或思考强度现在用不了，没有发送。${bad} 请新开一件。`, 1, 'blocked');
        }
        if (d.dshModel) {
            note.track.dshModel = d.dshModel;
            note.model = d.dshModel.model;
            note.effort = d.dshModel.effort;
        }
    }
    // Antigravity 走哪条路：已有对话跟着它原来在哪（命令行的对话在桌面应用里看不到，反过来也一样）；
    // 新开的看设置 agents.antigravity.via：auto（默认，装了 agy 就用它）、cli、app
    if (d.agent === AGY) {
        const { raw: r0 } = await loadSettings(), want = String(agentCfg(r0, AGY).via || 'auto');
        if (windows)
            d.via = 'cli'; // agentapi 只有 Mac 有
        if (!d.via)
            d.via = d.session ? (agyCliSessions({ limit: 200 }).some(s => s.id === d.session) ? 'cli' : 'app') : want === 'app' ? 'app' : want === 'cli' || agyCliBin() ? 'cli' : 'app';
        if (d.via === 'cli' && !agyCliBin())
            return o.notReady(note, windows ? '没找到 agy 命令。先在终端运行 winget install Google.AntigravityCLI，再重试。' : '没找到 Antigravity 的命令行 agy（~/.local/bin/agy）。装上它，或者在接入页把 Antigravity 改成“经 Antigravity 应用”。');
        if (d.via === 'app' && !agentapiBin())
            return o.notReady(note, '没找到 Antigravity 的 agentapi（~/.gemini/antigravity/bin/agentapi）。Antigravity 装了吗？');
        if (d.via === 'app' && !agyHub())
            return o.notReady(note, HINT_AGY);
        if (d.via === 'cli' && d.session && !d.cwd)
            d.cwd = (agyCliSessions({ limit: 200 }).find(s => s.id === d.session) || {}).cwd || '';
    }
    if (d.agent === DSH && d.session && !d.cwd)
        d.cwd = dshSessionInfo(findDshSession(d.session), 4000).cwd || '';
    // 设置里的默认：DSH 的权限、Antigravity 新开对话用哪一档（接入页“默认模型”）、各自的超时
    const { raw } = await loadSettings(), cfg = agentCfg(raw, d.agent);
    if (d.agent === CLAUDE) {
        const { status, failure } = await claudeDispatchStatus(raw);
        if (note.kind === 'new' && failure) {
            const error = failureText(failure);
            Object.assign(note, { state: 'failed', failure, error, ended: Date.now() });
            const saved = await addNote(note);
            if (saved.state !== 'failed')
                return o.refused(saved, saved.error, saved.reason);
            await report(saved);
            if (!o.json)
                o.say(error, '编号 ' + band);
            return o.done(3, { ok: false, band, state: 'failed', failure, error });
        }
        const error = claudeCodeError(status);
        if (error)
            return o.notReady(note, error, status.enabled ? 3 : 1, status.enabled ? 'offline' : 'blocked');
    }
    if (isAcp(d.agent)) {
        if (!acpEnabled(raw, d.agent))
            return o.notReady(note, tr('cli.acp.disabled'), 1, 'blocked');
        const { profile, error } = acpRoute(raw, d.agent);
        if (!profile)
            return o.notReady(note, error);
        if (d.agent === 'opencode' && !note.verification) {
            const scope = scopeOf(raw, profile, d.cwd);
            if (scope)
                note.track.acpScope = scope;
            if (d.session && !boundSession(raw, profile, d.session, note.from, d.cwd))
                return o.notReady(note, tr('cli.acp.resumeUnavailable'), 1, 'blocked');
        }
        if (profile.grokCachedAuth) {
            if (note.to.loft !== LOCAL)
                return o.notReady(note, grokAcpError('local'), 1, 'blocked');
            note.track.acpProvider = GROK_ACP_PROVIDER;
        }
    }
    if (d.agent === DSH && !d.mode && DSH_MODES.includes(cfg.sandbox))
        d.mode = cfg.sandbox;
    if (d.agent === DSH)
        d.attachMcp = cfg.attachMcp !== false;
    if (d.agent === AGY && !d.session) {
        // 模型：命令里写的 > 接入页选的“默认模型” > Antigravity 自己的默认；系列 + 思考强度拼成它认的 id
        const list = agyModelsCached();
        const saved = ((raw.devices && raw.devices.models) || {})[`${AGY}@${LOCAL}`] || {};
        const base = saved.model ? { model: saved.model, effort: saved.effort || '' } : list.default;
        // 只写了 --effort：沿用默认的模型系列，换成命令里的思考强度（以前这时 --effort 被丢掉）
        const pick = d.model ? { model: d.model, effort: d.effort || '' } : d.effort && base.model ? { model: base.model, effort: d.effort } : base;
        const known = list.models.find(x => x.id === pick.model);
        if (pick.effort && known && known.efforts.length && !known.efforts.includes(pick.effort))
            return o.usage(64, `${known.name} 的思考强度只能是 ${known.efforts.join(' / ')}，收到「${pick.effort}」。`);
        d.model = agySlug(pick.model, pick.effort, list.models);
        if (d.model) {
            note.model = pick.model;
            note.effort = known && known.efforts.length ? d.model.slice(pick.model.length + 1) : '';
        }
    }
    note.why = await whyOf(args.reason, text, toKeyOf(note.to), note.from.agent === 'you' ? 'you' : toKeyOf(note.from));
    // 超时：设置里写了几分钟就到点停下；0（默认）不限，等它做完。DSH、agy 是 Pigeon 自己起的进程，
    // 到点停下就是把它停掉、活也停了，所以默认不限；只留一个 OPEN_MAX_MIN 的上限，免得进程一直挂着
    const tmin = Number(cfg.timeoutMin) > 0 ? Number(cfg.timeoutMin) : 0;
    note.track.deadline = note.created + (note.verification ? CHECK_LIMIT : (tmin || OPEN_MAX_MIN) * 60000);
    note.track.limit = tmin;
    const method = d.agent === CLAUDE ? CLAUDE_METHOD : isAcp(d.agent) ? 'acp' : d.agent === DSH ? 'dsh'
        : d.agent === MMX ? 'mmx' : d.agent === AGY ? (d.via === 'cli' ? 'agycli' : 'agy') : '';
    if (!method)
        return o.notReady(note, disabledMessage, 1, 'blocked');
    Object.assign(note.track, { method, cwd: d.cwd || '' });
    if (d.access) {
        note.access = d.access;
        if (!d.session)
            note.track.claudeSession = randomUUID();
    }
    if (d.agent === AGY && d.via === 'cli') {
        const m = String(cfg.mode || '');
        if (AGY_CLI_MODES.includes(m))
            d.mode = m;
    }
    // DSH、agy 是 Pigeon 自己起的、能改文件的进程：接活的 agent 往下转派时，先问你
    // Claude Code 每次改文件都要用户确认。
    const askKind = d.access === 'edit' ? 'edit' : askKindOf('queue', note.from, raw, post, note.why);
    note.state = askKind ? 'asking' : 'queued';
    if (TERMINAL.has((await addNote(note)).state))
        return o.refused(note, stoppedDispatch.error, stoppedDispatch.reason);
    await report(note, { preview: messageHead(text, 80) });
    if (askKind) {
        const a = await askUser(note, post, { text, kinds: [], masked: [] }, askKind === 'edit' ? d.cwd : d.cwd ? path.basename(d.cwd) : '', o, askKind);
        if (!a.ok) {
            await move(band, { state: 'refused', reason: a.reason, error: a.error });
            return o.refused(note, a.error, a.reason);
        }
        text = a.text;
        await move(band, { state: 'queued' });
    }
    const message = note.verification || d.agent === CLAUDE || d.agent === MMX || isAcp(d.agent) ? text : text.trimEnd() + footer(band, note.from);
    const r = await launch(note, { ...d, type: note.track.method, message }, post, askKind);
    if (!r.ok)
        return o.refused(note, r.error, r.reason);
    saveBody(note.band, text); // 同上：送出去以后才存
    if (r.paused) {
        o.say(...pausedText(band, post));
        return o.done(0, { ok: true, band, state: 'queued', paused: true });
    }
    o.say(...[`消息已发出，编号 ${band}（${d.session ? `给 ${name} 的「${note.to.title || d.session}」` : `新开 ${name} 对话「${note.to.title}」`}）`,
        d.agent === AGY && !d.session && d.via === 'app' ? 'Antigravity 新开的对话不绑项目目录：要它看文件，消息里写清文件的完整路径。' : '',
        d.agent === AGY && d.via === 'cli' && !d.session ? `经 Antigravity 命令行 agy，在 ${d.cwd} 里干活；要人批准的操作它会跳过，不会停下来等。` : '',
        `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`].filter(Boolean));
    if (args.wait && (!o.json || note.verification))
        return waitCmd({ _: [band], timeout: args.timeout, json: o.json });
    return o.done(0, { ok: true, band, state: 'flying' });
}
/* ---------- 经 SSH 派到另一台电脑 ---------- */
// 发件这边只管放行、送过去、按编号跟进。活由那台电脑的 Pigeon 按它自己的设置收下和运行（remote-serve.mjs）
async function newRemote(o, args, { band, agent, loft, text, model, effort, from, chain, count, parent_id, post, raw }) {
    const device = deviceOf(raw, loft.id);
    const project = agent !== CLAUDE && typeof args.project === 'string' ? args.project.trim() : '';
    const supplied = typeof args.title === 'string' ? args.title.trim() : '';
    const sc = screenText(text, 'mask', 'new', supplied);
    const extra = extrasOf({ ...args, reason: safeLabel(args.reason, 200) }, sc.text);
    if (parent_id)
        extra.parent_id = parent_id;
    const to = { loft: loft.id, loft_name: device?.name || loft.name, session: '', title: sc.safe?.title ?? sc.title, agent };
    if (agent !== CLAUDE && args.sandbox)
        return o.usage(64, tr('cli.remote.sandbox'));
    if (Buffer.byteLength(sc.text) > MAX_TEXT)
        return o.usage(64, tr('cli.remote.in.text'));
    if (project.length > 1000 || /[\x00-\x1f]/.test(project) || maskSecrets(project).kinds.length || maskSecrets(model).kinds.length)
        return o.usage(64, tr('cli.remote.in.bad'));
    const note = makeNote({ band, kind: 'new', replyTo: args['reply-to'], chain, count, from, to, via: SSH, text: sc.text, model, effort, extra, track: { asker: process.pid, method: REMOTE } });
    if (dispatchPermission(from, raw) === 'no')
        return o.notReady(note, blockedMessage, 1, 'blocked');
    if (!device || disabledAgent(raw, agent, loft.id))
        return o.notReady(note, disabledMessage, 1, 'blocked');
    const snoozeOK = await snoozeApproval(raw, agent, from);
    const resting = snoozeBlock(raw, agent, snoozeOK);
    if (resting)
        return o.notReady(note, resting, 1, 'snoozed');
    if (overHops(count, post.maxHops))
        return o.notReady(note, `这条链已经传了 ${count - 1} 次，超过往返上限 ${post.maxHops}，不再发送。`, 1, 'max_hops');
    note.why = await whyOf(safeLabel(args.reason, 200), sc.text, toKeyOf(to), from.agent === 'you' ? 'you' : toKeyOf(from));
    const askKind = askKindOf(SSH, from, raw, post, note.why);
    const approved = await queueDispatch(note, post, sc, askKind, project, o);
    if (!approved.ok)
        return o.refused(note, approved.error, approved.reason);
    await patchNote(band, { track: { deadline: deadlineOf(note, post, Date.now()) } });
    const r = await launch(note, { type: REMOTE, message: approved.text, project, snoozeApproval: snoozeOK }, post, askKind);
    if (!r.ok)
        return o.refused(note, r.error, r.reason);
    saveBody(band, approved.text);
    if (r.paused) {
        o.say(...pausedText(band, post));
        return o.done(0, { ok: true, band, state: 'queued', paused: true });
    }
    o.say(tr('cli.remote.sending', { id: band, name: to.loft_name, agent: AGENT_NAME[agent] || agent }), `等回信：node "${PIGEON_SCRIPT}" wait ${band}　读回信：node "${PIGEON_SCRIPT}" read ${band}`);
    if (args.wait && !o.json)
        return waitCmd({ _: [band], timeout: args.timeout });
    // 还没连上对方，所以是 queued，不能说已经送达
    return o.done(0, { ok: true, band, state: 'queued' });
}
export { listThreads };
