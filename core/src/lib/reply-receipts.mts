// 回信提示和取回凭据只认原发件会话。凭据跟随任务文件的保留期和数据目录迁移。
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL, pigeonDir, readMovingMarker, runsDir, sender } from './common.mjs';

import type { SenderIdentity } from './common.mjs';
type ReceiptKind = 'retrieved' | 'reminded';

export const validSession: (id: unknown) => boolean = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
export const replyOwner = (from: SenderIdentity | null | undefined, session: unknown) =>
  validSession(session) && from?.loft === LOCAL && from.agent === 'claude' && from.session === session;

function receipt(id: string, kind: ReceiptKind) {
  if (/^b-[a-f0-9]{10}$/.test(id)) return path.join(pigeonDir(), 'bodies', id + '.claude-' + kind);
  if (/^pg-[a-z0-9]{6,24}$/.test(id)) return path.join(runsDir(), id + '.claude-' + kind);
  return '';
}

function writeReceipt(id: string, kind: ReceiptKind) {
  try {
    if (readMovingMarker()) return false;
    const file = receipt(id, kind);
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    return true;
  } catch { return false; }
}

export function markRetrieved(id: string, from?: SenderIdentity) {
  const current = sender();
  if (current.agent === 'claude' && replyOwner(from, current.session)) writeReceipt(id, 'retrieved');
}

export function claimReply(id: string) {
  const retrieved = receipt(id, 'retrieved');
  return !!retrieved && !fs.existsSync(retrieved) && writeReceipt(id, 'reminded') && !fs.existsSync(retrieved);
}
