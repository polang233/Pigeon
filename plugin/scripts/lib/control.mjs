// 由 core/src/lib/control.mts 生成，请勿直接修改。
// pigeon stop / pigeon resend：管住派出去的活。
//   pigeon stop <编号> [--json]      停下还没结束的活：run 的任务号（pg-…）或消息编号（b-…）都认
//   pigeon resend <编号> [--json] [--background]   按存下的派活原文再派一次，新的那件带 retry-of 指回原来的编号
// 停下记成 stopped（已停止），和失败（failed / lost）分开；重发只在用户要求时用，不自动重发。
import { spawn } from 'node:child_process';
import { t } from './i18n.mjs';
import { cwdStamp, isRunId, isBandId, readOrder } from './proc.mjs';
import { stopRun, run } from './run.mjs';
import { stopNote, sendCmd, newCmd, PIGEON_SCRIPT } from './post.mjs';
const out = (json, res, lines) => {
    if (json)
        console.log(JSON.stringify(res));
    else if (res.ok)
        console.log(lines.filter(Boolean).join('\n'));
    else
        console.error(res.error);
};
export async function stopCmd(args) {
    const id = String(args._[0] || '').trim(), json = !!args.json;
    if (!isRunId(id) && !isBandId(id)) {
        const error = t('cli.usage.stop');
        if (json)
            console.log(JSON.stringify({ ok: false, code: 'usage', error }));
        else
            console.error(error);
        return 64;
    }
    const r = isRunId(id) ? await stopRun(id) : await stopNote(id);
    if (r.ok && isRunId(id)) {
        out(json, r, [r.status === 'unconfirmed' ? '' : r.status === 'stopped' ? t('cli.stop.runDone', { id }) : t('cli.stop.runFinished', { id, status: r.status }), r.summary, r.status === 'stopped' ? t('cli.stop.resendHint', { id }) : '']);
    }
    else if (r.ok && (r.outcome === 'unconfirmed' || r.outcome?.startsWith('remote_'))) {
        out(json, r, [r.detail]);
    }
    else {
        out(json, r, [t('cli.stop.noteDone', { id }), r.detail, t('cli.stop.resendHint', { id })]);
    }
    return r.ok ? 0 : 1;
}
// 存下的参数 → 命令行参数的样子（sendCmd / newCmd / run 直接吃这个对象）
const argsOf = (order, id, json) => ({ ...(order.args || {}), 'retry-of': id, ...(json ? { json: true } : {}) });
export async function resendCmd(args) {
    const id = String(args._[0] || '').trim(), json = !!args.json;
    if (!isRunId(id) && !isBandId(id)) {
        const error = t('cli.usage.resend');
        if (json)
            console.log(JSON.stringify({ ok: false, band: '', error }));
        else
            console.error(error);
        return 64;
    }
    const order = readOrder(id);
    if (!order) {
        const error = t('cli.resend.noOrder', { id });
        if (json)
            console.log(JSON.stringify({ ok: false, band: '', code: 'no_order', error }));
        else
            console.error(error);
        return 1;
    }
    if (order.cwdStamp !== undefined && (!order.cwdStamp || cwdStamp(order.args?.cwd) !== order.cwdStamp)) {
        const error = t('cli.order.projectChanged');
        if (json)
            console.log(JSON.stringify({ ok: false, band: '', code: 'project_changed', error }));
        else
            console.error(error);
        return 1;
    }
    if (order.cmd === 'run') {
        const a = { ...argsOf(order, id, json), 'brief-order': id, _: [] };
        // 在后台跑（应用里点重发）：先定好新编号告诉调用方，活照常在后台做，进展照常报给应用
        if (args.background) {
            const newId = 'pg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            const argv = [PIGEON_SCRIPT, 'run', `--task-id=${newId}`, `--retry-of=${id}`, `--brief-order=${id}`];
            for (const k of ['kind', 'cwd', 'title', 'reason', 'model', 'effort', 'sandbox'])
                if (typeof a[k] === 'string' && a[k])
                    argv.push(`--${k}=${a[k]}`);
            if (a.temp)
                argv.push('--temp');
            if (a.keep)
                argv.push('--keep');
            try {
                const child = spawn(process.execPath, argv, { detached: true, stdio: 'ignore', env: process.env });
                child.on('error', () => { });
                child.unref();
            }
            catch (e) {
                const error = t('cli.resend.spawnFailed', { error: e?.message || String(e) });
                if (json)
                    console.log(JSON.stringify({ ok: false, error }));
                else
                    console.error(error);
                return 1;
            }
            const res = { ok: true, id: newId, retry_of: id, state: 'running' };
            if (json)
                console.log(JSON.stringify(res));
            else
                console.log(t('cli.resend.runStarted', { id: newId, old: id }));
            return 0;
        }
        return run(a);
    }
    // 消息：照原来的收件人、正文、参数再发一次。照常走放行、暂停这些规矩
    const a = { ...argsOf(order, id, json), _: [order.text] };
    if (order.cmd === 'new')
        return newCmd(a);
    return sendCmd(a);
}
