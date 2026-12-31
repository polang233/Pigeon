// 由 core/src/lib/mcp/tools.mts 生成，请勿直接修改。
import { isRunId } from '../proc.mjs';
import { readRun } from '../run-read.mjs';
import path from 'node:path';
import { isBand, loadSettings, normalizeAgentName, leadsFromSettings, disabledAgent, isPeer, } from '../common.mjs';
import { dispatchReceipt, readReceipt } from '../receipt.mjs';
import { getNote, recent, STATE_ZH, stateLabel } from '../journal.mjs';
import { relayIds } from '../relays.mjs';
import { buildLofts } from '../lofts.mjs';
import { agyModelsCached } from '../agents.mjs';
import { mcpRoster } from '../mcp-roster.mjs';
import { readConversation, logRead } from '../convo.mjs';
import { callerOf } from '../origin.mjs';
import { CHECK_RECONNECT, dispatchCheckPermission, mcpCheckNeedsReconnect } from '../verification.mjs';
import { reviewReason } from '../task-review.mjs';
import { toolText, receiptText } from './schema.mjs';
import { agentLabel, prefsOf, isLeadOf, permission } from './client.mjs';
import { cliJson } from './cli.mjs';
import { codexModelsCached } from './resources.mjs';
export function createToolCaller(who, session, configuredClient, probe, startedAt, cliRunner, notify, { settingsRaw, rulesData, loftsData }) {
    async function sendRefused() {
        const raw = await settingsRaw();
        if (permission(raw, who) !== 'no')
            return null;
        return receiptText(dispatchReceipt({ ok: false, reason: 'blocked', error: `用户设置了 ${agentLabel(who.agent, raw)} 不能往外派活。` }));
    }
    // 等回信时报进度：每 10 秒读一次任务记录，告诉客户端现在是排队、在做还是已送达
    function progressWhile(band, token, promise) {
        if (token === undefined || token === null || !band)
            return promise;
        const t0 = Date.now();
        const tick = () => {
            const n = recent(80).find(x => x.band === band);
            const sec = Math.round((Date.now() - t0) / 1000);
            notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: sec, message: `${n ? STATE_ZH[n.state] || n.state : '在等'} · 已等 ${sec < 60 ? sec + ' 秒' : Math.round(sec / 60) + ' 分钟'}` } });
        };
        tick();
        const timer = setInterval(tick, 10000);
        return promise.finally(() => clearInterval(timer));
    }
    // 每次调用自己的 signal：客户端发 notifications/cancelled 时停掉正在跑的子进程，后面的等回信、读回信也不再做
    async function callTool(name, args = {}, signal, meta) {
        const progressToken = meta?.progressToken, caller = who.from === 'config' ? callerOf(who.agent, meta) : null;
        const current = session.connection, checkedAs = session.identified;
        const run = async (a, o = {}) => {
            if (signal && signal.aborted)
                throw new Error('已取消');
            // 普通验证只在发起和原连接主动等待时传入连接标记。单独查看、等待后的补读都不补记验证。
            const dispatchCheck = checkedAs === 'dispatch' && (name === 'pigeon_verify' || (name === 'pigeon_wait' && a[0] === 'wait'));
            const checkClient = current === session.connection && (checkedAs === 'lead' || dispatchCheck) ? current : '';
            return cliRunner(a, { place: who.place, source: who.from || 'unknown', checkClient,
                ...(dispatchCheck && { startedAt }), ...o, signal });
        };
        const minutes = Number(args.timeout_min);
        const timeoutMin = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
        // execFile 的 timeout 必须是整数毫秒，小数分钟相加会产生浮点误差。
        const waitMs = Math.min(2147483647, Math.ceil((timeoutMin || 10) * 60000) + 240000);
        const readResult = async (band, wait = false) => {
            let waited;
            if (wait) {
                const cmd = ['wait', band];
                if (timeoutMin > 0)
                    cmd.push(`--timeout=${timeoutMin}`);
                waited = await progressWhile(band, progressToken, run(cmd, { client: session.activeClient, timeoutMs: waitMs }));
            }
            // wait 的文本可能包含任意回信，不作 JSON 解析。超时后也查一次，处理刚到的回信。
            const read = await run(['read', band, '--json'], { client: session.activeClient, timeoutMs: 30000 });
            const data = cliJson(read.stdout);
            // read --json 未包含暂停标记和拒绝原因，只从同一状态的记录补这两项。
            if (data?.band === band && ['queued', 'refused'].includes(data.state)) {
                const note = getNote(band);
                if (note?.state === data.state) {
                    data.paused ??= note.paused;
                    data.reason ??= note.reason;
                }
            }
            const receipt = readReceipt(band, data, { read, waited, full: !wait && args.full === true });
            if (receipt.verification?.purpose === 'dispatch' && receipt.outcome === 'unconfirmed')
                receipt.next = '请在原发件连接用 pigeon_wait 核对，勿重发。';
            return receiptText(receipt);
        };
        const dispatch = async (cliArgs, message) => {
            const wait = args.wait === true;
            const r = await run(cliArgs, { stdinText: message, client: session.activeClient, caller,
                cwd: typeof args.cwd === 'string' && args.cwd.trim() ? path.resolve(args.cwd.trim()) : '', timeoutMs: wait ? waitMs : 180000 });
            const data = cliJson(r.stdout);
            const receipt = dispatchReceipt(data, { wait, code: r.code, timedOut: r.timedOut });
            if (receipt.outcome === 'waiting' && !receipt.paused)
                return readResult(receipt.band, true);
            return receiptText(receipt);
        };
        switch (name) {
            case 'pigeon_whoami': {
                const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
                const leads = leadsFromSettings(raw);
                const isLead = isLeadOf(raw, who);
                const trusted = who.from === 'config' && !!who.agent;
                if (current === session.connection) {
                    session.identified = '';
                    if (session.connection && trusted && !probe) {
                        if (isLead)
                            session.identified = 'lead';
                        else if (configuredClient === who.agent && dispatchCheckPermission(raw, who.agent, who.place, startedAt) !== 'no')
                            session.identified = 'dispatch';
                    }
                }
                const client = who.clientName ? `${who.clientName} ${who.clientVersion}`.trim() : '';
                return toolText({
                    you: who.agent
                        ? { agent: who.agent, name: agentLabel(who.agent, raw), place: who.place, recognizedBy: who.from === 'handshake' ? '握手时报的客户端名' : '接入时写进配置的身份', client }
                        : { agent: '', name: '认不出的客户端', client, note: '用户还没在 Pigeon 里添加你，或者配置里没写 --client' },
                    leads: leads.map(l => ({ agent: l.agent, name: agentLabel(l.agent, raw), loft: l.loft || 'local', ...(l.place ? { place: l.place } : {}) })),
                    lead: leads.length ? { kind: 'agent', agent: leads[0].agent, name: agentLabel(leads[0].agent, raw), loft: leads[0].loft || 'local' } : { kind: 'you', name: 'Pigeon' },
                    youAreLead: isLead,
                    dispatch: permission(raw, who),
                    dispatchMeans: { direct: '可直接派活，跨设备和规则确认按设置执行', ask: '先排在 Pigeon 里，等用户放行', no: '用户不让你往外派活' },
                    readConversations: trusted && !disabledAgent(raw, who.agent) && p.read === 'masked',
                });
            }
            case 'pigeon_verify': {
                const ordinary = args.mode === 'dispatch';
                if (args.mode !== undefined && !ordinary)
                    return toolText({ ok: false, error: '普通发件验证用 mode=dispatch，指挥请省略 mode。' }, true);
                const identify = { ok: false, error: ordinary
                        ? '请从已配置并启用的非指挥 Antigravity 或 Gemini CLI 连接调用 pigeon_whoami 核对身份，再验证发往本机 codex。'
                        : '请从已配置的本机指挥调用 pigeon_whoami 核对身份。入口自测不能派验证任务。' };
                if (!session.connection || probe || who.from !== 'config')
                    return toolText(identify, true);
                const raw = await settingsRaw();
                if (current !== session.connection)
                    return toolText(identify, true);
                if (mcpCheckNeedsReconnect(raw, who.agent, who.place, startedAt))
                    return toolText({ ok: false, error: CHECK_RECONNECT }, true);
                if (ordinary) {
                    if (permission(raw, who) === 'no')
                        return receiptText(dispatchReceipt({ reason: 'blocked', error: '接入设置禁止这个发件人派活。' }));
                    if (checkedAs !== 'dispatch' || args.agent !== 'codex' || dispatchCheckPermission(raw, who.agent, who.place, startedAt) === 'no')
                        return toolText(identify, true);
                    if (!raw.agents?.codex?.added || disabledAgent(raw, 'codex'))
                        return receiptText(dispatchReceipt({ reason: 'blocked', error: '请在本机添加并启用 Codex。' }));
                }
                else if (checkedAs !== 'lead' || !isLeadOf(raw, who))
                    return toolText(identify, true);
                if (typeof args.agent !== 'string' || !args.agent)
                    return toolText({ ok: false, error: '请选择接收方。' }, true);
                const cmd = ['verify', '--agent=' + args.agent, '--json'];
                if (ordinary)
                    cmd.push('--mode=dispatch');
                const r = await run(cmd, { client: session.activeClient, startedAt, timeoutMs: 180000 });
                const result = dispatchReceipt(cliJson(r.stdout), r);
                if (result.ok)
                    result.next = '在此连接用 pigeon_wait 取回回信，确认 verification.matched 为 true。勿重发。';
                return receiptText(result);
            }
            case 'pigeon_agents': {
                if (typeof args.loft === 'string' && args.loft !== 'local') {
                    if (!isPeer(args.loft))
                        return toolText({ ok: false, error: '请选择 pigeon_lofts 中的 SSH 设备编号。' }, true);
                    const r = await run(['device', 'check', args.loft, '--json'], { client: session.activeClient, timeoutMs: 45000 });
                    const reply = cliJson(r.stdout);
                    const result = reply ? { ok: reply.ok, ...(reply.hello || {}), ...(reply.error ? { error: reply.error } : {}) }
                        : { ok: false, error: '没有取得对方的接活清单。' };
                    return toolText(result, !result.ok);
                }
                const raw = await settingsRaw();
                const roster = await mcpRoster(raw, who.agent, permission(raw, who), args);
                return toolText(JSON.stringify(roster), roster.ok === false);
            }
            case 'pigeon_conversation': {
                const raw = await settingsRaw(), p = prefsOf(raw, who.agent);
                if (!who.agent || who.from !== 'config' || disabledAgent(raw, who.agent) || p.read !== 'masked') {
                    return toolText({ ok: false, error: `用户没允许${who.agent ? ' ' + agentLabel(who.agent, raw) + ' ' : '认不出的客户端'}读别家 agent 的对话。要读的话，请用户在 Pigeon 的“接入”页里打开它的“能读别家的对话”。` }, true);
                }
                let id = String(args.id || '').trim();
                if (!id)
                    return toolText({ ok: false, error: 'id 不能为空' }, true);
                let agent = normalizeAgentName(args.agent || '');
                let title = '';
                try {
                    const { post } = await loadSettings();
                    const local = (buildLofts({ relays: relayIds(post) }).lofts.lofts || []).find(l => l.id === 'local');
                    const ss = local?.sessions || [];
                    const hit = ss.find(x => x.id === id) || ss.find(x => x.title === id);
                    if (hit) {
                        id = hit.id;
                        title = hit.title || '';
                        if (!agent)
                            agent = normalizeAgentName(hit.agent);
                    }
                }
                catch { }
                const r = readConversation({ id, agent, limit: args.limit });
                if (r.ok)
                    logRead({ reader: who.agent, agent: r.agent, id: r.id, title, count: r.messages.length, masked: r.masked });
                return toolText(r, !r.ok);
            }
            case 'pigeon_rules':
                return toolText(JSON.stringify(await rulesData(typeof args.prompt === 'string' ? args.prompt : '', args.full === true)));
            case 'pigeon_lofts': {
                const res = await loftsData({ refresh: !!args.refresh, limit: args.limit, signal });
                return toolText(res, !res.ok);
            }
            case 'pigeon_send': {
                const refused = await sendRefused();
                if (refused)
                    return refused;
                const to = String(args.to || '').trim();
                const message = typeof args.message === 'string' ? args.message : '';
                if (!to || !message.trim())
                    return receiptText(dispatchReceipt({ ok: false, error: 'to 和 message 不能为空' }));
                const cliArgs = ['send', `--to=${to}`, '--stdin', '--json'];
                if (typeof args.sandbox === 'string' && args.sandbox.trim())
                    cliArgs.push(`--sandbox=${args.sandbox.trim()}`);
                if (typeof args.reason === 'string' && args.reason.trim())
                    cliArgs.push(`--reason=${args.reason.trim()}`);
                if (typeof args.reply_to === 'string' && args.reply_to.trim())
                    cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
                if (typeof args.parent_id === 'string' && args.parent_id.trim())
                    cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
                return dispatch(cliArgs, message);
            }
            case 'pigeon_new': {
                const refused = await sendRefused();
                if (refused)
                    return refused;
                const title = String(args.title || '').trim();
                const message = typeof args.message === 'string' ? args.message : '';
                if (!title || !message.trim())
                    return receiptText(dispatchReceipt({ ok: false, error: 'title 和 message 不能为空' }));
                const loft = typeof args.loft === 'string' ? args.loft.trim() : '';
                if (isPeer(loft)) {
                    return dispatch(['_remote-send', '--json'], JSON.stringify({
                        to: { loft, agent: typeof args.agent === 'string' ? args.agent.trim() : 'codex' },
                        text: message, title, project: args.project, model: args.model, effort: args.effort, sandbox: args.sandbox,
                        reason: args.reason, 'reply-to': args.reply_to, 'parent-id': args.parent_id,
                    }));
                }
                const cliArgs = ['new', `--title=${title}`, '--stdin', '--json'];
                if (typeof args.agent === 'string' && args.agent.trim())
                    cliArgs.push(`--agent=${args.agent.trim()}`);
                if (typeof args.loft === 'string' && args.loft.trim())
                    cliArgs.push(`--loft=${args.loft.trim()}`);
                if (typeof args.cwd === 'string' && args.cwd.trim())
                    cliArgs.push(`--cwd=${path.resolve(args.cwd.trim())}`);
                if (typeof args.project === 'string' && args.project.trim())
                    cliArgs.push(`--project=${args.project.trim()}`);
                if (typeof args.model === 'string' && args.model.trim())
                    cliArgs.push(`--model=${args.model.trim()}`);
                if (typeof args.effort === 'string' && args.effort.trim())
                    cliArgs.push(`--effort=${args.effort.trim()}`);
                if (typeof args.sandbox === 'string' && args.sandbox.trim())
                    cliArgs.push(`--sandbox=${args.sandbox.trim()}`);
                if (typeof args.reason === 'string' && args.reason.trim())
                    cliArgs.push(`--reason=${args.reason.trim()}`);
                if (typeof args.reply_to === 'string' && args.reply_to.trim())
                    cliArgs.push(`--reply-to=${args.reply_to.trim()}`);
                if (typeof args.parent_id === 'string' && args.parent_id.trim())
                    cliArgs.push(`--parent-id=${args.parent_id.trim()}`);
                return dispatch(cliArgs, message);
            }
            case 'pigeon_wait': {
                const band = String(args.band || '').trim();
                if (!isBand(band))
                    return toolText({ ok: false, error: 'band 格式不对（形如 b-3f9a02c1d7）' }, true);
                return readResult(band, true);
            }
            case 'pigeon_read': {
                const band = String(args.band || '').trim();
                if (isRunId(band)) {
                    const raw = await settingsRaw();
                    const run = who.from === 'config' && !disabledAgent(raw, who.agent) && !probe && readRun(band);
                    if (!run || !(isLeadOf(raw, who) || run.from?.agent === who.agent))
                        return receiptText(readReceipt(band, { error: '没有这件任务，或当前客户端无权读取。' }));
                    return receiptText(readReceipt(band, run, { full: args.full === true }));
                }
                if (!isBand(band))
                    return toolText({ ok: false, error: '请输入 b-… 或 pg-… 任务编号。' }, true);
                return readResult(band);
            }
            case 'pigeon_check': {
                const band = typeof args.band === 'string' ? args.band.trim() : '';
                const reason = reviewReason(args.reason);
                if ((!isBand(band) && !isRunId(band)) || typeof args.ok !== 'boolean' || (!args.ok && !reason))
                    return toolText({ ok: false, code: 'usage', error: '请填写任务编号和布尔值 ok，退回时附一句原因。' }, true);
                if (probe || who.from !== 'config' || !who.agent)
                    return toolText({ ok: false, code: 'identity', error: '无法确认指挥的发件身份。请用原发件会话和 Pigeon 已配置的接入，或请用户在任务详情验收。' }, true);
                const r = await run(['check', band, args.ok ? '--ok' : `--redo=${reason}`, '--json'], { client: session.activeClient, caller, timeoutMs: 15000 });
                const result = cliJson(r.stdout) || { ok: false, id: band, error: '未收到验收保存结果，请查看原任务。' };
                return toolText(result, !result.ok);
            }
            case 'pigeon_stop': {
                const band = typeof args.band === 'string' ? args.band.trim() : '';
                const raw = await settingsRaw(), note = (isBand(band) && getNote(band));
                if (probe || who.from !== 'config' || !who.agent || disabledAgent(raw, who.agent) || note?.via !== 'ssh' ||
                    !(isLeadOf(raw, who) || (note.from?.agent === who.agent && caller?.session && note.from?.session === caller.session))) {
                    return toolText({ ok: false, error: '没有这件 SSH 任务，或当前客户端无权停止。' }, true);
                }
                const r = await run(['stop', band, '--json'], { client: session.activeClient, timeoutMs: 45000 });
                const result = cliJson(r.stdout) || { ok: false, band, error: '没有收到停止结果，请查询原编号。' };
                return toolText(result, !result.ok);
            }
            case 'pigeon_log': {
                const n = Math.max(1, Math.min(100, Number(args.limit) || 20));
                const notes = recent(n).map(x => ({
                    band: x.band,
                    chain: x.chain, parent_id: x.parent_id, reply_to: x.reply_to, retry_of: x.retry_of,
                    state: x.state,
                    stateLabel: stateLabel(x),
                    kind: x.kind,
                    via: x.via,
                    from: { ...x.from, origin: undefined },
                    to: x.to,
                    created: x.created,
                    updated: x.updated,
                    ...(x.error ? { error: x.error } : {}),
                    ...(x.model ? { model: x.model, effort: x.effort || '' } : {}),
                }));
                return toolText({ notes });
            }
            case 'pigeon_models': {
                return toolText({
                    codex: codexModelsCached(),
                    antigravity: agyModelsCached({ refresh: false }),
                });
            }
            default:
                return toolText({ ok: false, error: `未知工具：${name}` }, true);
        }
    }
    return callTool;
}
