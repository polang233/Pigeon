// 由 core/src/lib/image-trial.mts 生成，请勿直接修改。
// 试画由配置助手发出一次性编号，用户在自己的 Claude Code 对话里发起。
// 固定题目、临时目录和内置工具。拒绝其他模型、目标、目录和额外参数，沿用 run 放行流程。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runsDir, loadSettings, sender, waitIfStorageMovingSync } from './common.mjs';
import { challenge } from './verification.mjs';
import { t } from './i18n.mjs';
import { run } from './run.mjs';
const pattern = /^pg-pic[0-9a-f]{16}$/;
export function consumeTrial(id, dir, now = Date.now()) {
    if (typeof id !== 'string' || !pattern.test(id))
        return false;
    const ticket = path.join(dir, '.image-check-' + id);
    let fd;
    try {
        if (!fs.lstatSync(dir).isDirectory())
            return false;
        fd = fs.openSync(ticket, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || st.size !== id.length || st.mtimeMs > now + 1000 ||
            now - st.mtimeMs > 600000 || fs.existsSync(path.join(dir, id + '.meta.json')))
            return false;
        const data = Buffer.alloc(id.length);
        if (fs.readSync(fd, data, 0, data.length, 0) !== data.length || data.toString() !== id)
            return false;
        // 两个进程同时拿到文件描述符时，也只有一个能成功移除票据。
        fs.unlinkSync(ticket);
        return true;
    }
    catch {
        return false;
    }
    finally {
        if (fd !== undefined)
            fs.closeSync(fd);
    }
}
export async function imageTrial(args) {
    const reject = key => {
        const error = t(key);
        if (args.json)
            console.log(JSON.stringify({ ok: false, error }));
        else
            console.error(error);
        return 64;
    };
    if (args._?.length !== 1 || Object.keys(args).some(k => !['_', 'json'].includes(k)))
        return reject('cli.trial.invalid');
    const [id] = args._;
    const { raw } = await loadSettings();
    const origin = sender();
    if (process.env.PIGEON_VIA_MCP === '1' || origin.agent !== 'claude' || !origin.session ||
        origin.session !== process.env.CLAUDE_CODE_SESSION_ID || challenge(raw, 'codex').error)
        return reject('cli.trial.claude');
    waitIfStorageMovingSync();
    if (!consumeTrial(id, runsDir()))
        return reject('cli.trial.invalid');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-check-'));
    try {
        return await run({ _: [t('cli.trial.brief')], kind: 'image', cwd, title: t('cli.trial.title'), temp: true,
            json: !!args.json, 'task-id': id }, { imageTrial: true });
    }
    finally {
        try {
            fs.rmSync(cwd, { recursive: true, force: true });
        }
        catch { }
    }
}
