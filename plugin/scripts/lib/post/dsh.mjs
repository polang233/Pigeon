// 由 core/src/lib/post/dsh.mts 生成，请勿直接修改。
import { spawnJob } from '../windows.mjs';
import fs from 'node:fs';
import { dshRuntime } from '../dsh-runtime.mjs';
import path from 'node:path';
import { oneLine, readSettingsFile, HOME, tmpDir, childAgentEnv } from '../common.mjs';
import { trailTee } from '../trail.mjs';
import { DSH, dshBin, dshCommand, dshArgs, dshEvent, dshHasOwnPigeonMcp, ensureDshPatch, dshModelYaml, } from '../agents.mjs';
import { maskSecrets } from '../secrets.mjs';
import { t as tr } from '../i18n.mjs';
import { groupAlive, killGroup } from '../proc.mjs';
import { move, failExecution, finishOther, timedOutMsg } from './state.mjs';
import { agentCfg } from './policy.mjs';
export async function watchDsh(note, d, adoptChild) {
    const band = note.band, t = note.track;
    const message = d && d.message || '';
    if (!message.trim()) {
        await failExecution(note, undefined, { error: tr('cli.post.missingBody') });
        return 1;
    }
    const bin = dshBin(), dsh = dshCommand();
    if (!bin || !dsh) {
        await move(band, { state: 'refused', reason: 'offline', error: tr('cli.post.noDsh') });
        return 0;
    }
    const cwd = t.cwd || HOME;
    // 暂停或等放行期间，命令、链接和包声明都可能变动。按即将启动的入口和环境复查。
    const env = childAgentEnv(DSH, band);
    const { error } = dshRuntime(bin, env);
    if (error) {
        await move(band, { state: 'refused', reason: 'offline', error });
        return 0;
    }
    const attachMcp = d.attachMcp !== undefined ? d.attachMcp !== false : agentCfg(readSettingsFile().raw, DSH).attachMcp !== false;
    let patch = '';
    if (attachMcp && !dshHasOwnPigeonMcp()) {
        try {
            patch = ensureDshPatch();
        }
        catch (e) {
            process.stderr.write(tr('cli.dsh.patchFailed', { error: e?.message || String(e) }) + '\n');
        }
    }
    // 只管这一次：写一份临时补丁，跑完就删，不动 DSH 自己的配置
    let modelPatch = '';
    if (d.dshModel) {
        try {
            fs.mkdirSync(tmpDir(), { recursive: true, mode: 0o700 });
            // 看护进程被强杀时会留下补丁。临时目录可能是用户自选的，只删自己起的名字、超过一天的
            for (const f of fs.readdirSync(tmpDir())) {
                if (!/^dsh-model-b-[0-9a-f]+\.yml$/.test(f))
                    continue;
                const old = path.join(tmpDir(), f);
                try {
                    if (Date.now() - fs.lstatSync(old).mtimeMs > 86400000)
                        fs.rmSync(old, { force: true });
                }
                catch { }
            }
            modelPatch = path.join(tmpDir(), `dsh-model-${band}.yml`);
            fs.writeFileSync(modelPatch, dshModelYaml(d.dshModel), { mode: 0o600 });
        }
        catch (e) {
            await move(band, { state: 'refused', reason: 'offline', error: tr('cli.post.dshWrite', { why: oneLine(e?.message || e, 120) }) });
            return 0;
        }
    }
    const child = spawnJob(dsh.command, [...dsh.args, ...dshArgs({ session: d.session || '', mode: d.mode || '', patch: [patch, modelPatch] })], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true, env });
    const closed = new Promise(r => { child.on('close', r); child.on('error', () => r(-1)); }); // 先接住退出（同 watchExec）
    adoptChild(band, child);
    child.stdin.on('error', () => { });
    child.stdin.end(message);
    const tee = trailTee(band);
    // 同 watchExec：先接上输出，“进行中”排在最前面
    let buf = '', last = '', final = null, failed = '', failure, timedOut = false, pending = move(band, { state: 'flying' }).catch(() => { });
    const killer = setTimeout(() => { timedOut = true; if (child.pid)
        killGroup(child.pid, { graceMs: 5000 }).catch(() => { }); }, Math.max(1000, t.deadline - Date.now()));
    const consume = chunk => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const raw = buf.slice(0, nl), e = dshEvent(raw);
            buf = buf.slice(nl + 1);
            tee.line(raw);
            if (!e)
                continue;
            if (e.session && !note.to.session) {
                const id = e.session;
                note.to.session = id;
                pending = pending.then(() => move(band, { state: 'delivered', to: { session: id } }));
            }
            if (e.text)
                last = e.text;
            if (e.final != null)
                final = e.final;
            if (e.error) {
                failed = e.error;
                failure = e.failure;
            }
        }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', consume);
    child.stdout.once('end', () => { if (buf.trim())
        consume('\n'); }); // 最后一行可能没有换行，失败原因就在里面
    let err = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', c => { err = (err + c).slice(-2000); });
    const code = await closed;
    clearTimeout(killer);
    if (child.pid && groupAlive(child.pid))
        await killGroup(child.pid, { graceMs: 2000 });
    if (modelPatch)
        fs.rmSync(modelPatch, { force: true });
    tee.close();
    await pending;
    const answer = final != null && final !== '' ? final : last;
    if (code === 0 && !timedOut && !failed && answer) {
        await finishOther(band, answer);
        return 0;
    }
    const why = failed || err.trim().split('\n').at(-1) || tr('cli.post.exitCode', { name: 'dsh', code });
    await failExecution(note, failure || err.trim().split('\n').at(-1), { code: timedOut ? 'timeout' : failure?.code,
        error: timedOut ? timedOutMsg(note) : tr('cli.post.agentFailed', { name: 'DeepSeek Harness', why: oneLine(maskSecrets(why).text, 160) }) });
    return 0;
}
