// Claude Code 续聊只认本机 Pigeon 自己开、已交回的原始任务编号。会话号由 Pigeon 生成，只存在 track 里，不接收外部给的。
import os from 'node:os';
import { isBand, LOCAL } from './common.mjs';
import { getNote } from './journal.mjs';
import { cwdStamp } from './proc.mjs';
import { sameDir, sameSender } from './acp-resume.mjs';
import { CLAUDE, CLAUDE_METHOD } from './claude.mjs';

import type { Sender } from './common.mjs';

export type ClaudeBinding = { id: string; cwd: string; title: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// 续聊的是哪条对话、在哪个目录。目录换过、被重建或发件人不是原来那条对话，一律不认。
export function claudeBinding(root: string, from?: Partial<Sender> | null): ClaudeBinding | null {
  const first = isBand(root) ? getNote(root) : null, track = first?.track, cwd = first?.to?.cwd;
  if (first?.state !== 'home' || first.kind !== 'new' || first.verification || first.to!.agent !== CLAUDE || first.to!.loft !== LOCAL ||
      first.to!.acpResume !== true || first.to!.session !== root || track?.method !== CLAUDE_METHOD || track.machine !== os.hostname() ||
      !UUID.test(track.claudeSession || '') || !track.cwdStamp || track.cwdStamp !== cwdStamp(cwd!) || !sameDir(track.cwd, cwd) ||
      !sameSender(from, first)) return null;
  return { id: track.claudeSession, cwd, title: first.to!.title || '' } as ClaudeBinding;
}
