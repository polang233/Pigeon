import { loadSettings, disabledAgent } from '../common.mjs';
import { getNote } from '../journal.mjs';
import { t as tr } from '../i18n.mjs';
import { CLAUDE, claudeCodeEnabled, claudeText } from '../claude.mjs';
import { claudeBinding } from '../claude-resume.mjs';
import { claimResume } from '../acp-resume.mjs';
import { move, failExecution, finishReply } from './state.mjs';
import { receiverAllowed, refuseIfSnoozed } from './policy.mjs';
import type { DiskNote } from '../journal.mjs';
import type { AdoptChild, Packet } from './delivery.mjs';

export async function watchClaude(note: DiskNote, d: Packet<'claude-code'>, signal: AbortSignal, adoptChild: AdoptChild) {
  const { band, track } = note as Required<Pick<DiskNote, 'band' | 'track'>>;
  const { raw } = await loadSettings();
  if (disabledAgent(raw, CLAUDE) || !claudeCodeEnabled(raw)) {
    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.claude.disabled') });
    return 1;
  }
  const root = note.to!.session, bound = root && claudeBinding(root, note.from);
  if (root && (!bound || bound.cwd !== track.cwd)) {
    await move(band, { state: 'refused', reason: 'no_target', error: tr('cli.claude.resumeUnavailable') });
    return 1;
  }
  const active = await move(band, { state: 'flying' });
  if (active?.state !== 'flying' || signal.aborted) return 0;
  if (root && !(await claimResume(band, root))) {
    await move(band, { state: 'refused', reason: 'blocked', error: tr('cli.acp.resumeBusy') });
    return 1;
  }
  const project = note.access && { cwd: track.cwd!, access: note.access, session: bound ? bound.id : track.claudeSession!, resume: !!bound };
  const result = await claudeText(raw, {
    ...(project ? { project } : {}), message: d.message!, deadline: track.deadline!, signal, onStart: child => adoptChild(band, child),
    ready: async () => {
      const { raw } = await loadSettings();
      return !signal.aborted && getNote(band)?.state === 'flying'
        && !await refuseIfSnoozed(note, raw, track.snoozeApproval)
        && await receiverAllowed(note, raw) && claudeCodeEnabled(raw);
    },
  });
  if (signal.aborted || getNote(band)?.state === 'stopped') return 0;
  if (result.error) {
    if (result.refused) await move(band, { state: 'refused', reason: 'offline', error: result.error });
    else await failExecution(note, result.failure || (result as { error: string }).error, { code: result.failure?.code, error: result.error });
    return 1;
  }
  // 带目录的可以用这张任务编号接着聊。会话留在用户自己的 Claude Code 里，编号只记在 track
  await finishReply(band, result.answer!, project ? { to: { session: root || band, acpResume: true } } : {});
  return 0;
}
