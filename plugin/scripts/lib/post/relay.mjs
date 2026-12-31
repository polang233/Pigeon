// 由 core/src/lib/post/relay.mts 生成，请勿直接修改。
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { LOCAL, sleep, oneLine, newBand, loadSettings, patchSettings, codexBin, codexAppRunning, POST_DEFAULTS, } from '../common.mjs';
import { readFrom, readTurns, fileSize, findRollout, digest, parseLines } from '../rollout.mjs';
import { loftsInstruction, loftsProgress, remoteLofts } from '../relay.mjs';
import { getThread, latestRelayCandidate } from '../codex-state.mjs';
import { relayIds, isRelay, useRelay, forgetRelay, relayRows, readTail, RELAY_WARN_TOKENS, } from '../relays.mjs';
import { readLofts, saveLofts } from '../lofts.mjs';
import { ago, say, makeOut } from './message.mjs';
import { pollMs } from './state.mjs';
import { HINT_APP, HINT_RELAY_UNSET, HINT_RELAY_NEVER, codexQueue, relayStatus } from './delivery.mjs';
/* ---------- 设备 ---------- */
// 换了中继站顺手更新设备缓存：更新不了只提醒一声，设置已经存好了
function cacheLofts(opts) {
    try {
        const r = saveLofts(opts);
        if (r.error)
            process.stderr.write(r.error + '\n');
    }
    catch (e) {
        process.stderr.write('设备缓存没更新：' + e.message + '\n');
    }
}
export async function loftsCmd(args) {
    const { post } = await loadSettings();
    if (args.refresh) {
        const r = await refreshRemote(post);
        if (!r.ok) {
            say(r.error);
            return r.code || 1;
        }
    }
    const { lofts, error } = saveLofts({ relays: relayIds(post) });
    if (args.json) {
        console.log(JSON.stringify(lofts, null, 2));
        return 0;
    }
    const out = [];
    for (const l of lofts.lofts) {
        out.push(`${l.name}（${l.id}）${l.online ? '' : '　离线'}`);
        for (const s of (l.sessions || []).slice(0, Number(args.n) || 15))
            out.push(`  ${s.id}  ${oneLine(s.title, 40)}${s.relay ? '　［中继站］' : ''}`);
        if ((l.sessions || []).length > (Number(args.n) || 15))
            out.push(`  ……还有 ${l.sessions.length - (Number(args.n) || 15)} 条（-n 看更多）`);
        if (l.id !== LOCAL && (l.projects || []).length)
            out.push(`  项目：${l.projects.map(p => `${p.name}（${p.path}）`).join('、')}`);
    }
    if (error)
        out.push('', '注意：' + error);
    const remoteAge = lofts.remoteUpdated ? `远程设备是 ${ago(Date.now() - lofts.remoteUpdated)}前经中继站读的` : '还没读过远程设备';
    out.push('', `${remoteAge}；要刷新：pigeon lofts --refresh（经中继站，有 token 成本）`);
    say(...out);
    return 0;
}
async function refreshRemote(post) {
    const rs = relayStatus(post);
    if (!rs.ok)
        return { ok: false, error: rs.error, code: 3 };
    if (!codexAppRunning())
        return { ok: false, error: HINT_APP, code: 3 };
    const bin = codexBin();
    if (!bin)
        return { ok: false, error: 'Codex 不可用：没找到 codex 命令。', code: 3 };
    const band = newBand();
    const file = rs.thread.rollout || findRollout(rs.thread.id);
    const offset = fileSize(file);
    const q = codexQueue(bin, rs.thread.id, loftsInstruction({ band }), { band, rollout: file, offset });
    if (!q.ok)
        return { ok: false, error: q.error };
    process.stderr.write('已请中继站读远程设备，等它回来（通常半分钟到两分钟）…\n');
    const deadline = Date.now() + 5 * 60000;
    while (Date.now() < deadline) {
        await sleep(pollMs());
        const r = readTurns(file || findRollout(rs.thread.id), offset);
        if (!r)
            continue;
        const p = loftsProgress(r, band);
        if (p.state === 'lost')
            return { ok: false, error: '刷新失败：' + p.error };
        if (p.state === 'home') {
            const previous = readLofts().lofts.filter(l => l.id !== LOCAL);
            const remote = remoteLofts(p, previous);
            const sv = saveLofts({ relays: relayIds(post), remote });
            if (sv.error)
                process.stderr.write(sv.error + '\n');
            if (p.errors.length)
                process.stderr.write('部分工具调用失败：' + p.errors.join('；') + '\n');
            return { ok: true };
        }
    }
    return { ok: false, error: '刷新超时：中继站 5 分钟内没有回来。缓存没有改。' };
}
/* ---------- relay ---------- */
// 中继站：
//   pigeon relay                      看现在用的
//   pigeon relay use <对话id|latest> [--host <主机>]   换共用的；带 --host 是只给那台远程设备换
//   pigeon relay use default --host <主机>             那台不再单独用，跟着共用的
//   pigeon relay list [--json]         现在在用的和用过的：模型、思考强度、上一轮读了多少上下文
//   pigeon relay archive|unarchive|delete <对话id> [--json]   归档、恢复、删除用过的（在用的不让动）
//   pigeon relay check                 只读检查
export async function relayCmd(args) {
    const sub = args._[0] || '';
    const { post } = await loadSettings();
    const o = makeOut(args);
    const host = typeof args.host === 'string' ? args.host.trim() : '';
    // 不是用法错误的失败原因照旧打在标准输出（--json 时是那一行 JSON）
    const fail = (code, msg) => (o.json ? o.usage(code, msg) : (say(msg), code));
    if (sub === 'use') {
        const id = args._[1] || '';
        if (!id)
            return o.usage(64, '用法：pigeon relay use <对话id|latest> [--host <主机>]');
        if (id === 'default') {
            if (!host)
                return o.usage(64, 'use default 只用于某台远程设备：pigeon relay use default --host <主机>');
            const w = await patchSettings(s => { s.post = useRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, '', host); });
            if (!w.ok)
                return fail(1, '没保存成功：' + w.error);
            cacheLofts({ relays: relayIds(useRelay({ ...post }, '', host)) });
            o.say(`${host} 不再单独用中继站，跟着共用的那条。`);
            return o.done(0, { ok: true });
        }
        const t = id === 'latest' ? latestRelayCandidate() : getThread(id);
        if (!t)
            return fail(1, id === 'latest' ? '没找到合适的对话：' + HINT_RELAY_UNSET : `本机没找到对话 ${id}。`);
        if (t.approval === 'never')
            return fail(1, HINT_RELAY_NEVER);
        if (t.archived)
            return fail(1, `对话「${t.title}」已经归档，先恢复它：pigeon relay unarchive ${t.id}`);
        const w = await patchSettings(s => { s.post = useRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, t.id, host); });
        if (!w.ok)
            return fail(1, '没保存成功：' + w.error);
        cacheLofts({ relays: relayIds(useRelay({ ...post }, t.id, host)) });
        o.say(`${host ? `${host} 单独用的` : ''}中继站设为「${t.title}」（${t.id}），已保存到${w.where}。`, t.source === 'exec' ? '注意：这条对话是 codex exec 建的，拿不到 codex_app 工具，转发会失败。' : '远程发送时 Codex 可能会弹审批，需要你在 Codex 应用里点同意。');
        return o.done(0, { ok: true, id: t.id, title: t.title });
    }
    if (sub === 'list') {
        const rows = relayRows(post, { thread: getThread, findRollout });
        if (o.json) {
            console.log(JSON.stringify({ shared: post.relayThread, byHost: post.relayByHost, warnAt: RELAY_WARN_TOKENS, relays: rows }));
            return 0;
        }
        if (!rows.length) {
            say(HINT_RELAY_UNSET);
            return 0;
        }
        const k = n => n == null ? '读不到' : `${Math.round(n / 1000)}K`;
        say(...rows.map(r => `${r.id}  ${r.missing ? '（本机没找到）' : `「${r.title}」`}${r.shared ? '　［共用］' : ''}${r.hosts.length ? `　［单独给 ${r.hosts.join('、')}］` : ''}${r.archived ? '　已归档' : ''}`
            + `\n    ${r.model || '模型没记下'}${r.effort ? ' · ' + r.effort : ''} · 上一轮读了 ${k(r.context)}${r.window ? ` / 窗口 ${k(r.window)}` : ''}${r.context > RELAY_WARN_TOKENS ? '　太大了，建议换一条' : ''}`));
        return 0;
    }
    if (sub === 'archive' || sub === 'unarchive' || sub === 'delete') {
        const id = args._[1] || '';
        if (!id)
            return o.usage(64, `用法：pigeon relay ${sub} <对话id>`);
        if (sub !== 'unarchive' && isRelay(post, id))
            return fail(1, '这条还在当中继站用，先换一条再' + (sub === 'delete' ? '删除' : '归档') + '。');
        if (!(post.relayUsed || []).includes(id) && !isRelay(post, id))
            return o.usage(64, '只能处理用过的中继站对话（pigeon relay list 里列的）。别的对话请在 Codex 里管。');
        const bin = codexBin();
        if (!bin)
            return fail(3, 'Codex 不可用：没找到 codex 命令。');
        const r = spawnSync(bin, [sub, id], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
        if (r.status !== 0) {
            const why = (r.error && r.error.message) || `${r.stderr || ''}\n${r.stdout || ''}`.split('\n').map(x => x.trim()).filter(x => x && !/unrecognized configuration|rmcp/i.test(x)).slice(-1)[0] || `退出码 ${r.status}`;
            return fail(1, `codex ${sub} 没成功：${oneLine(why, 200)}`);
        }
        if (sub === 'delete') {
            const w = await patchSettings(s => { s.post = forgetRelay({ ...POST_DEFAULTS, ...(s.post || {}) }, id); });
            if (!w.ok)
                o.err('删掉了，但没能从用过的列表里去掉：' + w.error);
        }
        o.say({ archive: '归档了，在 Codex 里能恢复。', unarchive: '恢复了。', delete: '删掉了，找不回来。' }[sub]);
        return o.done(0, { ok: true });
    }
    if (sub === 'check')
        return relayCheck(post);
    const rs = relayStatus(post);
    if (!post.relayThread) {
        say(HINT_RELAY_UNSET);
        return 0;
    }
    say(`中继站：${rs.thread ? `「${rs.thread.title}」` : ''}${post.relayThread}`, rs.ok ? '状态：可用（详细检查：pigeon relay check）' : '问题：' + rs.error, ...Object.entries(post.relayByHost || {}).map(([h, id]) => `${h} 单独用：${(getThread(id) || {}).title || ''} ${id}`));
    return 0;
}
export async function relayCheck(post) {
    const items = [];
    const add = (ok, label, detail = '') => items.push({ ok, label, detail });
    const bin = codexBin();
    add(!!bin, 'codex 命令', bin || '没找到');
    const app = codexAppRunning();
    add(app, 'Codex 桌面应用', app ? '在运行' : HINT_APP);
    add(!!post.relayThread, '中继站已设置', post.relayThread || HINT_RELAY_UNSET);
    let t = null;
    if (post.relayThread) {
        t = getThread(post.relayThread);
        add(!!t, '中继站对话存在', t ? `「${t.title}」` : '本机没找到这条对话');
        if (t) {
            add(!t.archived, '没有归档', t.archived ? '已归档，请换一条' : '');
            add(t.approval !== 'never', '审批策略不是 never', t.approval === 'never' ? HINT_RELAY_NEVER : t.approval);
            add(t.source !== 'exec', '是桌面应用里建的对话', t.source === 'exec' ? 'codex exec 建的对话拿不到 codex_app 工具' : `来源 ${t.source}`);
            const file = t.rollout || findRollout(t.id);
            let r = file ? readFrom(file, 0) : null, packed = false;
            // 闲置久了 Codex 会把记录压成 .jsonl.zst，下次用这条对话时会自己解开：照样算读得到
            if (!r && file && !fs.existsSync(file)) {
                const tail = readTail(file, 4 << 20);
                if (tail) {
                    packed = true;
                    r = { lines: parseLines(tail.slice(tail.indexOf('\n') + 1)) };
                }
            }
            add(!!r, '对话记录可读', packed ? `${file}.zst（闲置久了被 Codex 压缩了，下次用时会自己解开）` : file || '没找到 rollout 文件');
            if (r) {
                const turns = digest(r.lines).turns;
                const lastTurn = turns.at(-1);
                const busy = lastTurn && !lastTurn.done && !lastTurn.aborted;
                add(!busy, '中继站空闲', busy ? '最近一轮还没结束，新的指令会排在后面' : '');
            }
        }
    }
    const lofts = readLofts();
    const remotes = lofts.lofts.filter(l => l.id !== LOCAL);
    items.push({ ok: true, info: true, label: '远程设备缓存', detail: remotes.length ? remotes.map(l => `${l.name}（${(l.sessions || []).length} 条对话）`).join('、') : '还没有，pigeon lofts --refresh 读一次' });
    const lines = items.map(i => `${i.info ? '  ·' : i.ok ? '  通过' : '  不行'}　${i.label}${i.detail ? '：' + i.detail : ''}`);
    const bad = items.filter(i => !i.ok);
    say('中继站检查（只读，不发消息）：', ...lines, bad.length ? `\n有 ${bad.length} 项不行，远程发送暂时用不了。` : '\n可以经中继站往远程发送。');
    return bad.length ? 1 : 0;
}
