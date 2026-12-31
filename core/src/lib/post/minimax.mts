import { getNote } from '../journal.mjs';
import { t as tr } from '../i18n.mjs';
import { mmxBin, textChat } from '../minimax.mjs';
import { move, failExecution, finishReply } from './state.mjs';
import type { DiskNote, NewNote } from '../journal.mjs';
import type { AdoptChild, Packet } from './delivery.mjs';

export async function watchMiniMax(note: DiskNote, d: Packet<'mmx'>, adoptChild: AdoptChild) {
  const { band } = note as Pick<NewNote, 'band'>;
  const bin = mmxBin();
  if (!bin || !d?.message?.trim()) {
    await move(band, { state: 'refused', reason: 'offline', error: tr('cli.post.noMmxInput') });
    return 1;
  }
  const active = await move(band, { state: 'flying' });
  if (active?.state !== 'flying' || getNote(band)?.state !== 'flying') return 0;
  const r = await textChat({ bin, message: d.message!, model: d.model, deadline: note.track!.deadline!,
    onStart: child => adoptChild(band, child) });
  if (getNote(band)?.state === 'stopped') return 0;
  if (r.answer) {
    await finishReply(band, r.answer, { model: r.model || note.model });
  } else {
    const code = ({ max_tokens: 'too_long', too_large: 'too_long', cli_timeout: 'timeout' } as Record<string, string | undefined>)[r.error!];
    await failExecution(note, r.failure || { code: r.error }, { code: r.failure?.code || code, error: tr('cli.minimax.' + r.error) });
  }
  return 0;
}
