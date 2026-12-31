// 由 core/src/lib/post/remote.mts 生成，请勿直接修改。
import { failureText } from '../failure.mjs';
import { sleep, loadSettings } from '../common.mjs';
import { getNote, patchNote, TERMINAL, STATE_ZH } from '../journal.mjs';
import { t as tr } from '../i18n.mjs';
import { Link, METHOD as REMOTE, RemoteError, handshake, cleanStatus, deviceOf, localDevice, safeLabel, } from '../remote.mjs';
import { pollMs, move, finishReply, progressReporter } from './state.mjs';
import { disabledMessage } from './policy.mjs';
import { beginHandoff } from './delivery.mjs';
export async function askStatus(link, raw, note, op = 'status', data = {}, ms = 30000) {
    const r = await link.call(op, { sender: localDevice(raw), band: note.band, agent: note.to.agent, ...data }, ms);
    if (r.ok !== true || (r.found === true && !cleanStatus(r).state))
        throw new RemoteError('protocol', link.device.name);
    return cleanStatus(r);
}
// 把那边的状态写到这边。返回 true 表示已经有结果
export async function takeRemote(band, r, name) {
    const from = tr('cli.remote.from', { name });
    if (r.state === 'home') {
        if (!r.answer) {
            await move(band, { state: 'lost', progress: '', error: from + tr('cli.remote.noAnswer') });
            return true;
        }
        await finishReply(band, r.answer, { progress: '', error: '', track: { handoff: '' }, ...(r.model ? { model: r.model } : {}) });
        return true;
    }
    if (r.state === 'refused') {
        await move(band, { state: 'refused', reason: r.reason, progress: '', error: from + (r.error || tr('cli.remote.refused')) });
        return true;
    }
    if (r.state === 'stopped' && r.outcome === 'unconfirmed') {
        await move(band, { state: 'lost', progress: '', error: tr('cli.stop.outcome.remote_unknown', { host: name, id: band }) }, undefined, true);
        return true;
    }
    if (r.state === 'failed') {
        await move(band, { state: 'failed', failure: r.failure, progress: '', error: r.failure?.code === 'unknown' && r.error ? r.error : failureText(r.failure) });
        return true;
    }
    if (r.state === 'lost' || r.state === 'stopped') {
        await move(band, { state: r.state, progress: '', error: from + (r.error || STATE_ZH[r.state]) });
        return true;
    }
    return false;
}
export async function watchRemote(note, d, { raw, post }, signal) {
    const band = note.band, name = note.to.loft_name;
    const refuse = async (error, reason = 'offline') => { await move(band, { state: 'refused', reason, progress: '', error }); return 1; };
    const device = deviceOf(raw, note.to.loft);
    if (!device || !d?.message?.trim())
        return refuse(disabledMessage, 'blocked');
    const link = new Link(device);
    signal.addEventListener('abort', () => link.close(), { once: true });
    const progress = progressReporter(band);
    try {
        // 版本、设备、收不收、那家能不能接，有一样不对就停在这里，正文还没发
        let shake;
        try {
            shake = await handshake(link, localDevice(raw), { agent: note.to.agent, expect: device.id });
        }
        catch (e) {
            return refuse(e instanceof RemoteError ? e.message : tr('cli.remote.err.protocol', { name }));
        }
        if (shake.error)
            return refuse(shake.error, shake.reason || (shake.hello?.accept === 'off' ? 'blocked' : 'offline'));
        if (!(await beginHandoff(note, REMOTE)).ok)
            return 0;
        // settled：确定对方收下了。没确定时断线，先问有没有收到，不重发正文
        let settled = false, fails = 0;
        const doubtUntil = Date.now() + post.waitTimeoutMin * 60000;
        const accepted = () => { settled = true; return move(band, { state: 'flying', track: { handoff: '', remote_received: true } }); };
        try {
            const r = await link.call('start', { sender: localDevice(raw), band, agent: note.to.agent, from: note.from.agent, count: note.count, title: note.to.title,
                project: d.project || '', model: note.model, effort: note.effort, reason: safeLabel(note.why?.reason, 200), text: d.message });
            if (r.ok !== true)
                return refuse(tr('cli.remote.from', { name }) + (cleanStatus(r).error || tr('cli.remote.refused')), cleanStatus(r).reason);
            const receipt = cleanStatus(r);
            if (receipt.found && receipt.state) {
                await accepted();
                if (await takeRemote(band, receipt, name))
                    return 0;
            }
        }
        catch (e) {
            if (!(e instanceof RemoteError))
                throw e;
        }
        for (;;) {
            if (signal.aborted || TERMINAL.has(getNote(band)?.state))
                return 0;
            if (Date.now() > (settled ? note.track.deadline : doubtUntil)) {
                await move(band, { state: 'lost', progress: '', error: tr(settled ? 'cli.remote.late' : 'cli.remote.unsure', { name, id: band }) });
                return 1;
            }
            try {
                const r = await askStatus(link, raw, note, 'status', { settle: !settled });
                fails = 0;
                if (!r.found) {
                    if (settled) {
                        await move(band, { state: 'lost', progress: '', error: tr('cli.remote.gone', { name }) });
                        return 1;
                    }
                    if (r.void)
                        return refuse(tr('cli.remote.notReceived', { name }));
                }
                else {
                    if (!settled)
                        await accepted();
                    if (await takeRemote(band, r, name))
                        return 0;
                    if (r.state === 'delivered')
                        await move(band, { state: 'delivered' });
                    progress.set(r.state === 'asking' ? tr('cli.remote.asking', { name }) : r.progress || tr(r.state === 'queued' ? 'cli.remote.queued' : 'cli.remote.working', { name }));
                }
            }
            catch (e) {
                if (!(e instanceof RemoteError))
                    throw e;
                if (signal.aborted)
                    return 0;
                fails++;
                progress.set(tr(settled ? 'cli.remote.reconnect' : 'cli.remote.confirming', { name }));
            }
            // 连不上时越等越久，最多一分钟试一次
            await sleep(Math.min(60000, pollMs() * 2 ** Math.min(fails, 5)));
        }
    }
    finally {
        link.close();
        await progress.done();
        if (getNote(band)?.progress && TERMINAL.has(getNote(band)?.state))
            await patchNote(band, { progress: '' });
    }
}
// 问一次那台电脑，问到结果就补上；连不上或还没做完，照原样留着
export async function askRemote(note, link = null) {
    const { raw } = await loadSettings(), device = deviceOf(raw, note.to.loft);
    if (!device)
        return note;
    const own = link || new Link(device);
    try {
        const r = await askStatus(own, raw, note, 'status', { settle: !!note.track?.handoff }, 20000);
        if (r.found && TERMINAL.has(r.state))
            await takeRemote(note.band, r, device.name);
        else if (r.void)
            await move(note.band, { state: 'refused', reason: 'offline', error: tr('cli.remote.notReceived', { name: device.name }), track: { handoff: '' } });
        else
            await patchNote(note.band, { error: !r.found ? tr('cli.remote.gone', { name: device.name })
                    : tr('cli.remote.still', { name: device.name, id: note.band }), progress: r.progress, track: { remote_state: r.found ? r.state : 'gone' } });
    }
    catch (e) {
        if (!(e instanceof RemoteError))
            throw e;
        await patchNote(note.band, { error: e.message, track: { remote_state: '' } });
    }
    finally {
        if (!link)
            own.close();
    }
    return getNote(note.band) || note;
}
