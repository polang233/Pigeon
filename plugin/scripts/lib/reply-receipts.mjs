// 由 core/src/lib/reply-receipts.mts 生成，请勿直接修改。
// 回信提示和取回凭据只认原发件会话。凭据跟随任务文件的保留期和数据目录迁移。
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL, pigeonDir, readMovingMarker, runsDir, sender } from './common.mjs';
export const validSession = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
export const replyOwner = (from, session) => validSession(session) && from?.loft === LOCAL && from.agent === 'claude' && from.session === session;
function receipt(id, kind) {
    if (/^b-[a-f0-9]{10}$/.test(id))
        return path.join(pigeonDir(), 'bodies', id + '.claude-' + kind);
    if (/^pg-[a-z0-9]{6,24}$/.test(id))
        return path.join(runsDir(), id + '.claude-' + kind);
    return '';
}
function writeReceipt(id, kind) {
    try {
        if (readMovingMarker())
            return false;
        const file = receipt(id, kind);
        if (!file)
            return false;
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
        return true;
    }
    catch {
        return false;
    }
}
export function markRetrieved(id, from) {
    const current = sender();
    if (current.agent === 'claude' && replyOwner(from, current.session))
        writeReceipt(id, 'retrieved');
}
export function claimReply(id) {
    const retrieved = receipt(id, 'retrieved');
    return !!retrieved && !fs.existsSync(retrieved) && writeReceipt(id, 'reminded') && !fs.existsSync(retrieved);
}
