// 由 core/src/lib/post/read.mts 生成，请勿直接修改。
import { markRetrieved } from '../reply-receipts.mjs';
import { failureText } from '../failure.mjs';
import { LOCAL, sleep, oneLine, fmtDur, newBand, isBand, loadSettings, codexBin, codexAppRunning, pidAlive, } from '../common.mjs';
import { getNote, patchNote, recent, keepDays, TERMINAL, STATE_ZH, stateLabel } from '../journal.mjs';
import { readFrom, fileSize, findRollout, digest, turnForBand } from '../rollout.mjs';
import { trailOf, runTrailOf } from '../trail.mjs';
import { fetchInstruction, relayResult } from '../relay.mjs';
import { AGENT_NAME } from '../agents.mjs';
import { t as tr } from '../i18n.mjs';
import { isRunId } from '../proc.mjs';
import { readRunCmd } from '../run-read.mjs';
import { Link, VIA as SSH, deviceOf } from '../remote.mjs';
import { verifiedReceipt, rememberCheck } from '../verification.mjs';
import { ago, say, readAnswer, readBody } from './message.mjs';
import { pollMs, OTHER_WATCH, OWN_CODEX, OPEN_MAX_MIN, move } from './state.mjs';
import { HINT_APP, codexQueue, relayStatus } from './delivery.mjs';
import { progressOf, applyProgress, reapOrphan, reapAll, step } from './progress.mjs';
import { askRemote } from './remote.mjs';
/* ---------- 过程 ---------- */
// pigeon trail <编号|run 的 id> [--json]：接活的 agent 一步步做了什么（应用的频道里用）
export async function trailCmd(args) {
    const id = String(args._[0] || '');
    if (!id) {
        console.error('用法：pigeon trail <编号> [--json]');
        return 64;
    }
    let out;
    if (/^pg-/.test(id))
        out = runTrailOf(id);
    else {
        const note = getNote(id);
        if (!note) {
            if (args.json)
                console.log(JSON.stringify({ ok: false, error: `任务记录里没有 ${id}` }));
            else
                console.error(`任务记录里没有 ${id}`);
            return 1;
        }
        out = { ...trailOf(note), state: note.state };
    }
    // 过程可能有几百 KB：等写完再返回，不然 process.exit 会把管道里没写完的截掉（应用读到的就是半行）
    if (args.json) {
        await new Promise(r => process.stdout.write(JSON.stringify({ ok: true, id, ...out }) + '\n', r));
        return 0;
    }
    if (out.note)
        say(out.note);
    const mark = { run: '…', ok: '·', err: '✗' };
    for (const s of out.steps)
        say(`${mark[s.s] || '·'} ${s.k === 'tool' ? s.text : (s.k === 'think' ? '（想）' : '') + s.text.replace(/\s+/g, ' ').slice(0, 200)}${s.out ? `　${s.out}` : ''}`);
    return 0;
}
/* ---------- 回信 ---------- */
export function answerOf(note) {
    if (['stopped', 'failed'].includes(note.state))
        return { answer: '', progress: { state: note.state } };
    // 验证不在正文追加编号，Codex 侧无法按落款回查。优先读已保存的最终回复，原对话归档后也能取回。
    if (note.state === 'home') {
        const copy = readAnswer(note.band);
        if (copy)
            return { answer: copy, progress: { state: note.state } };
    }
    if (note.via === SSH)
        return { answer: '', progress: { state: note.state } };
    const m = (note.track || {}).method;
    if (OTHER_WATCH.includes(m))
        return { answer: readAnswer(note.band), progress: { state: note.state } };
    if (OWN_CODEX.includes(m) && !TERMINAL.has(note.state) && pidAlive(note.track.watcher)) {
        return { answer: '', progress: { state: note.state } };
    }
    const p = progressOf(note);
    if (p.state === 'home')
        return { answer: p.answer, progress: p };
    // 没回音了但中继站有 JSON 里的回信，也拿出来给人看
    if (note.via === 'relay') {
        const t = note.track || {};
        const file = t.relay_rollout || findRollout(t.relay_thread);
        const r = file ? readFrom(file, t.relay_offset || 0) : null;
        const turn = r ? turnForBand(digest(r.lines), t.fetch_band || note.band) : null;
        if (turn && turn.done) {
            const { answer: a } = relayResult(turn, t.fetch_band || note.band, note.to.session);
            if (a)
                return { answer: a, progress: p };
        }
    }
    return { answer: '', progress: p };
}
const WHO_NAME = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', deepseek: 'DeepSeek Harness', antigravity: 'Antigravity', you: '你' };
const who = p => WHO_NAME[p.agent] || p.agent || '?';
const where = to => `${to.title || to.session || '（新对话）'}${to.agent && to.agent !== 'codex' ? `（${AGENT_NAME[to.agent] || to.agent}）` : ''}${!to.loft || to.loft === LOCAL ? '' : '@' + (to.loft_name || to.loft)}`;
const elapsed = n => ago((TERMINAL.has(n.state) ? n.ended || n.updated : Date.now()) - n.created);
// 只写了思考强度时不能叫“模型 low”：模型用对方的默认，单说思考强度
export const modelLabel = n => n.model ? [n.model, n.effort].filter(Boolean).join(' · ') : n.effort ? `默认模型 · 思考 ${n.effort}` : '';
const codexLink = n => (n.to.session && n.to.loft === LOCAL && (n.to.agent || 'codex') === 'codex' ? `codex://threads/${n.to.session}` : '');
export async function readCmd(args) {
    const band = args._[0];
    if (isRunId(band))
        return readRunCmd(args);
    if (!isBand(band)) {
        console.error('用法：pigeon read <编号>（形如 b-3f9a02c1d7）');
        return 64;
    }
    let note = getNote(band);
    if (!note) {
        console.error(`任务记录里没有 ${band}（只保留最近 ${keepDays()} 天）。`);
        return 1;
    }
    note = await reapOrphan(note) || note;
    // 经 SSH 的没回音可能只是连接断了，活在那边照做：读的时候按编号去问一次。应用列任务时的读取不联网
    if (note.via === SSH && note.state === 'lost' && !args.passive)
        note = await askRemote(note);
    const { answer, progress } = answerOf(note);
    note = (await applyProgress(note, progress)) || note;
    if (note.verification && !note.verification.retrieved && answer && !args.passive) {
        const v = verifiedReceipt(note, answer, (await loadSettings()).raw);
        if (v) {
            note = (await move(band, { verification: v }, undefined, true));
            await rememberCheck(v, note.created).catch(() => { });
        }
    }
    if (!args.passive && (note.state === 'failed' || (note.state === 'home' && answer)))
        markRetrieved(band, note.from);
    const error = note.failure?.code === 'quota' && note.failure.resetsAt
        ? failureText(note.failure) : note.error;
    // --json：应用的任务详情、频道要看全文（发出去的正文和完整回信），都是原样的 Markdown
    if (args.json) {
        const checkFailed = !args.passive && note.verification && (note.verification.matched === false ||
            (TERMINAL.has(note.state) && note.state !== 'home'));
        console.log(JSON.stringify({ ok: !checkFailed, band, state: note.state, from: note.from, to: note.to, chain: note.chain, count: note.count,
            parent_id: note.parent_id, reply_to: note.reply_to, retry_of: note.retry_of, changes: note.changes,
            ...(note.access ? { access: note.access } : {}),
            ...(note.failure && { failure: note.failure }),
            ...(note.verification ? { verification: note.verification } : {}),
            body: readBody(band), answer: answer || '', reason: note.reason, error: error || (checkFailed ? tr('cli.check.mismatch') : ''), progress: note.progress || '',
            session: note.to.session || '', agent: note.to.agent || 'codex', title: note.to.title || '', loft: note.to.loft || LOCAL }));
        return checkFailed ? 1 : 0;
    }
    const lines = [`${band}　${stateLabel(note)}${note.paused ? '（暂停中，继续后自动送出）' : ''}　${who(note.from)} → ${where(note.to)}　用时 ${elapsed(note)}${modelLabel(note) ? `　${note.model ? '模型 ' : ''}${modelLabel(note)}` : ''}`];
    if (note.reason)
        lines.push(`原因：${note.reason}`);
    if (error)
        lines.push(`说明：${error}`);
    if (codexLink(note))
        lines.push(`对话：${codexLink(note)}`);
    else if (note.to.session)
        lines.push(`对话 id：${note.to.session}${note.to.loft && note.to.loft !== LOCAL ? '@' + (note.to.loft_name || note.to.loft) : ''}`);
    if (note.to.session)
        lines.push(`接着说：pigeon send --to ${band} "<话>"`);
    if (note.verification?.retrieved) {
        const pass = note.verification.purpose === 'dispatch' ? 'cli.check.dispatchPass' : 'cli.check.pass';
        lines.push(tr(note.verification.matched ? pass : 'cli.check.mismatch'));
    }
    if (answer)
        lines.push('回信：', answer);
    else if (!TERMINAL.has(note.state))
        lines.push('还没有回信。等它：pigeon wait ' + band);
    else if (note.state === 'lost' && note.via === 'relay' && note.to.session)
        lines.push(`没有回信。对方可能还在忙，等它做完可以补取：pigeon fetch ${band}`);
    else if (note.state === 'lost' && note.via === SSH)
        lines.push(tr('cli.remote.fetchHint', { id: band }));
    else if (note.state === 'lost')
        lines.push(tr('task.lost.next'));
    else if (note.state !== 'failed')
        lines.push('没有回信。');
    say(...lines);
    return answer ? (note.verification?.matched === false ? 1 : 0) : TERMINAL.has(note.state) ? 1 : 2;
}
export async function waitCmd(args) {
    const band = args._[0];
    if (!isBand(band)) {
        console.error('用法：pigeon wait <编号> [--timeout 分钟]');
        return 64;
    }
    const { post } = await loadSettings();
    // --timeout 分钟：这次最多等多久，不写用设置里的“等回信多久”；0 表示等到有结果为止（最多 OPEN_MAX_MIN 分钟）
    const tm = args.timeout === undefined || args.timeout === true ? post.waitTimeoutMin : Number(args.timeout);
    const limit = (tm === 0 ? OPEN_MAX_MIN : Math.max(0.05, tm || post.waitTimeoutMin)) * 60000;
    const t0 = Date.now();
    let told = false;
    for (;;) {
        let note = getNote(band);
        if (!note) {
            console.error(`任务记录里没有 ${band}。`);
            return 1;
        }
        note = await reapOrphan(note) || note;
        const own = !!(note.track && OWN_CODEX.includes(note.track.method));
        if (!own)
            note = (await step(band)) || note;
        // 发给本机已有 Codex 对话的“没回音”只是到点记了一笔，对方可能还在做，回信到了会改成“已回信”：限时内接着等
        const late = note.state === 'lost' && note.via === 'queue' && note.to.session && (note.to.agent || 'codex') === 'codex' && !own;
        if (TERMINAL.has(note.state) && !(late && Date.now() - t0 <= limit))
            return readCmd({ _: [band], json: !!args.json });
        const dl = (note.track && note.track.deadline) || 0;
        if (!TERMINAL.has(note.state) && dl && Date.now() > dl + 5000 && !pidAlive(note.track.watcher)) {
            await move(band, { state: 'lost', waiting: true, error: `等了 ${fmtDur(Date.now() - note.created)} 还没有结果，没有自动重发。` });
            continue;
        }
        if (Date.now() - t0 > limit) {
            if (args.json) {
                console.log(JSON.stringify({ ok: false, band, state: note.state, code: 'waiting' }));
                return 2;
            }
            say(`还在路上：${band}　${STATE_ZH[note.state]}　已用 ${elapsed(note)}。后台还在跟，稍后再 pigeon wait ${band} 或 pigeon read ${band}。`);
            return 2;
        }
        if (!told && !args.json) {
            process.stderr.write(`等 ${band}（${STATE_ZH[note.state]}）…\n`);
            told = true;
        }
        await sleep(pollMs());
    }
}
/* ---------- 补取回信 ---------- */
// 经中继站送到了、但当时没等到回信（没回音）的消息：请中继站再等一次、再读一次。只读，不给对方发消息，所以不弹放行确认。
export async function fetchCmd(args) {
    const band = args._[0];
    if (!isBand(band)) {
        console.error('用法：pigeon fetch <编号> [--wait-min 分钟]');
        return 64;
    }
    let note = getNote(band);
    if (!note) {
        console.error(`任务记录里没有 ${band}（只保留最近 ${keepDays()} 天）。`);
        return 1;
    }
    if (note.via === SSH)
        return fetchRemote(note, args);
    if (note.state === 'home')
        return readCmd({ _: [band] });
    if (note.via !== 'relay') {
        console.error('补取只用于经中继站发到远程的消息。本机的消息直接 pigeon wait / pigeon read。');
        return 64;
    }
    if (note.state !== 'lost') {
        console.error(`这条消息现在是「${STATE_ZH[note.state] || note.state}」，不用补取：${note.state === 'refused' ? '它没发出去。' : `等它：pigeon wait ${band}`}`);
        return 64;
    }
    if (!note.to.session) {
        console.error('任务记录里没有对方的对话 id（可能根本没送到），没法补取。去 Codex 里看看，或者重新发。');
        return 1;
    }
    const { post } = await loadSettings();
    const waitMin = Number(args['wait-min']) > 0 ? Number(args['wait-min']) : post.waitTimeoutMin;
    const host = note.track?.host || note.to.loft;
    const rs = relayStatus(post, host);
    if (!rs.ok) {
        say(rs.error);
        return 3;
    }
    if (!codexAppRunning()) {
        say(HINT_APP);
        return 3;
    }
    const bin = codexBin();
    if (!bin) {
        say('Codex 不可用：没找到 codex 命令。');
        return 3;
    }
    const fetchBand = newBand();
    const file = rs.thread.rollout || findRollout(rs.thread.id);
    const offset = fileSize(file);
    const instr = fetchInstruction({ band: fetchBand, origBand: band, threadId: note.to.session, hostId: host, title: note.to.title, loftName: note.to.loft_name, waitMin });
    const q = codexQueue(bin, rs.thread.id, instr, { band: fetchBand, rollout: file, offset });
    if (!q.ok && !q.uncertain) {
        say(q.error);
        return 1;
    }
    await patchNote(band, { state: 'lost', waiting: !q.error, error: q.error || `正在补取回信（${fetchBand}）…`,
        track: { fetch_band: fetchBand, relay_thread: rs.thread.id, relay_rollout: file, relay_offset: offset, ...(q.uncertain && { handoff: 'relay' }) } });
    if (q.uncertain) {
        say(q.error);
        return 1;
    }
    process.stderr.write(`已请中继站补取 ${band} 的回信（最多等 ${waitMin} 分钟，经中继站，有 token 成本）…\n`);
    const deadline = Date.now() + (waitMin + 3) * 60000;
    while (Date.now() < deadline) {
        await sleep(pollMs());
        note = getNote(band);
        const p = progressOf(note);
        if (!p.state || p.state === 'delivered' || p.state === 'flying')
            continue;
        if (p.state === 'home') {
            await applyProgress(note, p);
            return readCmd({ _: [band] });
        }
        // 中继站这一轮结束了但没拿到回信：还是没回音，换上这次的说明
        await patchNote(band, { waiting: p.state === 'lost' && 'waiting' in p && !!p.waiting, error: p.error || '补取也没拿到回信' });
        return readCmd({ _: [band] });
    }
    await patchNote(band, { waiting: true, error: `补取超时：中继站 ${waitMin + 3} 分钟内没回来。稍后可以再 pigeon fetch ${band}。` });
    return readCmd({ _: [band] });
}
export async function logCmd(args) {
    const n = Math.max(1, Number(args.n || args.limit) || 20);
    try {
        await reapAll();
    }
    catch { }
    const notes = recent(n);
    if (args.json) {
        for (const note of notes)
            if (note.track) {
                delete note.track.acpBinding;
                delete note.track.claudeSession;
            }
        console.log(JSON.stringify({ notes }, null, 2));
        return 0;
    }
    if (!notes.length) {
        say('还没有任务记录。发一条：pigeon send --to <对话> "要说的话"');
        return 0;
    }
    const d = ts => { const x = new Date(ts); return `${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
    const rows = notes.map(x => `${x.band}  ${d(x.created)}  ${stateLabel(x).padEnd(3, '　')}  ${who(x.from)} → ${where(x.to)}${x.via === 'relay' ? '（经中继）' : x.via === SSH ? '（经 SSH）' : ''}  ${elapsed(x)}${x.count > 1 ? `  第 ${x.count} 程` : ''}${modelLabel(x) ? `  ${modelLabel(x)}` : ''}${x.error ? '\n    ' + oneLine(x.error, 120) : ''}`);
    say(`最近 ${notes.length} 条消息（新的在上）：`, ...rows);
    return 0;
}
// pigeon fetch：按编号接回。只查询，不重发正文
async function fetchRemote(note, args) {
    note = await reapOrphan(note) || note;
    if (note.state !== 'lost')
        return readCmd({ _: [note.band], json: !!args.json });
    const { raw } = await loadSettings(), device = deviceOf(raw, note.to.loft);
    if (!device)
        return readCmd({ _: [note.band], json: !!args.json, passive: true });
    const until = Date.now() + (Number(args['wait-min']) > 0 ? Number(args['wait-min']) : 0) * 60000;
    const link = new Link(device);
    try {
        for (;;) {
            note = await askRemote(note, link);
            const s = note.track?.remote_state;
            if (note.state !== 'lost' || !s || s === 'gone' || TERMINAL.has(s) || Date.now() >= until)
                break;
            await sleep(pollMs());
        }
    }
    finally {
        link.close();
    }
    return readCmd({ _: [note.band], json: !!args.json, passive: true });
}
