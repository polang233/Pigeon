// 由 core/src/lib/post/acp.mts 生成，请勿直接修改。
import { LOCAL, loadSettings, childAgentEnv, disabledAgent } from '../common.mjs';
import { getNote } from '../journal.mjs';
import { t as tr } from '../i18n.mjs';
import { acpRoute, acpEnabled, grokAcpError, GROK_ACP_PROVIDER } from '../acp-agents.mjs';
import { acpPrompt } from '../acp.mjs';
import { boundSession, claimResume, recordBinding, scopeOf } from '../acp-resume.mjs';
import { move, failExecution, finishReply, progressReporter } from './state.mjs';
import { receiverAllowed, refuseIfSnoozed } from './policy.mjs';
export async function watchAcp(note, d, signal, adoptChild) {
    const { band, to, track } = note;
    const { raw } = await loadSettings();
    // 暂停期间可能移除了接收方。执行时重新核对，命令与参数只从内置表取。
    const enabled = acpEnabled(raw, to.agent) && !disabledAgent(raw, to.agent);
    const { profile, error: routeError } = enabled ? acpRoute(raw, to.agent) : {};
    const grok = profile?.grokCachedAuth === true;
    const changed = profile && grok !== (track.acpProvider === GROK_ACP_PROVIDER);
    const remote = to.loft !== LOCAL;
    if (!profile || changed || remote || !d?.message?.trim()) {
        const error = !enabled ? tr('cli.acp.disabled') : !profile ? routeError : changed ? grokAcpError('changed')
            : remote ? grokAcpError('local') : '缺少任务正文，没有发送。';
        await move(band, { state: 'refused', reason: enabled ? 'offline' : 'blocked', error });
        return 1;
    }
    const active = await move(band, { state: 'flying' });
    if (active?.state !== 'flying' || getNote(band)?.state !== 'flying')
        return 0;
    const root = to.agent === 'opencode' && note.kind === 'send' ? to.session : '';
    const binding = root && boundSession(raw, profile, root, note.from, track.cwd);
    if (note.kind === 'send' && (!binding || track.acpScope !== binding.scope || !(await claimResume(band, root)))) {
        await move(band, { state: 'lost', error: tr(binding ? 'cli.acp.resumeBusy' : 'cli.acp.resumeUnavailable') });
        return 1;
    }
    const progress = progressReporter(band);
    let result, failure, readyError;
    try {
        result = await acpPrompt({ ...profile, ...(binding ? { resumeId: binding.id } : {}),
            cwd: track.cwd, text: d.message, env: childAgentEnv(to.agent, band),
            timeoutMs: Math.max(1, track.deadline - Date.now()), onSpawn: child => adoptChild(band, child),
            signal, onReady: async () => {
                const { raw: current } = await loadSettings();
                if (signal.aborted || getNote(band)?.state !== 'flying' || await refuseIfSnoozed(note, current, track.snoozeApproval)
                    || !await receiverAllowed(note, current))
                    return false;
                if (!acpEnabled(current, to.agent)) {
                    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.acp.disabled') });
                    return false;
                }
                if (binding) {
                    // 加载期间可能关掉了接活，或目录与程序已被替换。核对后才允许写入新问题。
                    const latest = boundSession(current, acpRoute(current, 'opencode').profile, root, note.from, track.cwd);
                    if (!latest || latest.scope !== binding.scope || latest.id !== binding.id) {
                        readyError = tr('cli.acp.resumeUnavailable');
                        return false;
                    }
                }
                if (grok) {
                    const latest = acpRoute(current, to.agent);
                    if (latest.profile?.grokCachedAuth !== true || latest.profile.command !== profile.command) {
                        readyError = latest.error || grokAcpError('changed');
                        return false;
                    }
                }
                const active = await move(band, { state: 'delivered' });
                return !signal.aborted && active?.state === 'delivered' && getNote(band)?.state === 'delivered';
            },
            onUpdate: progress.set });
    }
    catch (e) {
        failure = e;
    }
    await progress.done();
    if (signal.aborted || getNote(band)?.state === 'stopped')
        return 0;
    if (!result) {
        await failExecution(note, failure?.failure || failure || readyError, {
            code: failure?.failure?.code || (failure?.code === 'too_large' ? 'too_long' : undefined),
            error: readyError || failure?.message || 'ACP 没有返回回答。'
        });
        return 1;
    }
    const answer = result.permissionDenied ? result.answer.trimEnd() + '\n\n' + tr('cli.acp.reply.permission') : result.answer;
    let location = {};
    if (track.acpScope && to.agent === 'opencode' && result.canLoad) {
        const { raw: current } = await loadSettings();
        const scope = scopeOf(current, acpRoute(current, 'opencode').profile, track.cwd);
        if (scope === track.acpScope)
            location = binding
                ? { to: { session: root, acpResume: true } } : recordBinding(note, result, scope);
    }
    await finishReply(band, answer, { progress: '', ...location });
    return 0;
}
