// 由 core/src/lib/login.mts 生成，请勿直接修改。
// 接入页只拿登录结论。命令的输出、错误、登录来源和到期时间都不写进缓存或返回给页面。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { viaNode } from './windows.mjs';
const TTL = 8000;
const MAX_BYTES = 64 * 1024;
const UNKNOWN = { state: 'unknown' };
function loginState(code, stdout, stderr) {
    if (![0, 1, 3].includes(code))
        return UNKNOWN;
    // mmx 1.0.31 的 main.ts 先调用 ensureAuth，缺凭据时还没进入 status 命令。
    // 此时 errors/handler.ts 将 CLIError 写入 stderr。不能把所有认证错误都当成未登录。
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const out = decoder.decode(Buffer.concat(stdout)).trim();
    if (!out && code !== 3)
        return UNKNOWN;
    const status = JSON.parse(out || decoder.decode(Buffer.concat(stderr)));
    if (!status || typeof status !== 'object' || Array.isArray(status))
        return UNKNOWN;
    if (status.error) {
        return code === 3 && status.error.code === 3 && status.error.message === 'No credentials found.'
            ? { state: 'loggedOut' } : UNKNOWN;
    }
    const flags = [status.logged_in, status.authenticated];
    if (flags.some(v => v !== undefined && typeof v !== 'boolean'))
        return UNKNOWN;
    if (flags.includes(false) || ['none', null, ''].includes(status.method)) {
        return flags.includes(true) ? UNKNOWN : { state: 'loggedOut' };
    }
    if (code !== 0)
        return UNKNOWN;
    // API key 模式的 status 会查余额或额度。仅有打码后的 key 不足以证明可用。
    if (status.method === 'api-key') {
        const usage = status.usage;
        const valid = usage && !usage.error &&
            (usage.base_resp ? usage.base_resp.status_code === 0 : Array.isArray(usage.model_remains));
        return valid ? { state: 'ok' } : UNKNOWN;
    }
    if (status.method !== 'oauth')
        return UNKNOWN;
    const iso = status.token_expires;
    if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso))
        return UNKNOWN;
    // Date.parse 会把 2 月 30 日自动进位到 3 月。按原时区的日期单独校验。
    const end = Date.parse(iso);
    const date = iso.slice(0, 10);
    if (!Number.isFinite(end) || !new Date(date).toISOString().startsWith(date))
        return UNKNOWN;
    return { state: end <= Date.now() ? 'expired' : 'ok', end };
}
// 包装脚本退出后，后代仍可能持有管道。按整组终止，并让超时返回不依赖 close。
function probe(bin, env) {
    return new Promise(resolve => {
        const child = spawn(...viaNode(bin, ['auth', 'status', '--output', 'json']), {
            env, cwd: process.platform === 'win32' ? os.tmpdir() : '/', windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
        });
        const stdout = [], stderr = [];
        let size = 0, done = false;
        const stop = () => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            if (child.pid > 1) {
                try {
                    process.kill(-child.pid, 'SIGKILL');
                }
                catch {
                    child.kill('SIGKILL');
                }
            }
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            resolve(UNKNOWN);
        };
        const timer = setTimeout(stop, 1600);
        child.once('error', stop);
        for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]]) {
            stream.once('error', stop);
            stream.on('data', chunk => {
                size += chunk.length;
                if (size > MAX_BYTES)
                    stop();
                else if (!done)
                    chunks.push(chunk);
            });
        }
        child.once('close', code => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            try {
                resolve(loginState(code, stdout, stderr));
            }
            catch {
                resolve(UNKNOWN);
            }
        });
    });
}
// 配置只查文件元数据。登录、退出、替换安装包或切换配置目录后，下次 agents list 立即重查。
function stamp(file) {
    const s = fs.statSync(file, { throwIfNoEntry: false });
    return s && [s.dev, s.ino, s.size, s.ctimeMs, s.mtimeMs];
}
function cacheFile(bin, env) {
    const config = path.join(env.MMX_CONFIG_DIR || path.join(env.HOME, '.mmx'), 'config.json');
    const key = createHash('sha256').update(JSON.stringify([env, bin, stamp(bin), stamp(config)])).digest('hex');
    return path.join(env.TMPDIR, 'pigeon-mmx-' + key);
}
function cached(file) {
    try {
        const s = fs.lstatSync(file), age = Date.now() - s.mtimeMs;
        if (s.isFile() && s.uid === process.getuid() && !(s.mode & 0o077) && s.size <= 10 && age >= 0 && age < TTL) {
            const state = fs.readFileSync(file, 'utf8');
            if (['ok', 'expired', 'loggedOut'].includes(state))
                return state;
        }
    }
    catch { }
}
// bin 由 minimax.mjs 的 mmxBin 选定，与接活共用。不能自行回退到项目的 PATH。
export async function mmxLogin(bin, { refresh = false } = {}) {
    if (typeof bin !== 'string' || !path.isAbsolute(bin))
        return 'unknown';
    const env = { HOME: os.homedir(), TMPDIR: os.tmpdir(), PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', MINIMAX_OUTPUT: 'json' };
    if (!path.isAbsolute(env.HOME) || !path.isAbsolute(env.TMPDIR))
        return 'unknown';
    // npm 入口用 /usr/bin/env node，优先复用启动 Pigeon 的 Node，保留路径中的空格。
    const nodeDir = path.dirname(process.execPath);
    if (process.platform === 'win32') {
        env.USERPROFILE = env.HOME;
        env.TEMP = env.TMP = env.TMPDIR;
        for (const key of ['APPDATA', 'LOCALAPPDATA', 'SystemRoot'])
            if (process.env[key])
                env[key] = process.env[key];
        env.PATH = path.join(env.SystemRoot || 'C:\\Windows', 'System32');
    }
    else if (!nodeDir.includes(path.delimiter) && path.basename(process.execPath) === 'node') {
        env.PATH = nodeDir + path.delimiter + env.PATH;
    }
    for (const name of ['XDG_CONFIG_HOME', 'MMX_CONFIG_DIR']) {
        const dir = process.env[name];
        if (dir && path.isAbsolute(dir))
            env[name] = dir;
        else if (dir && name === 'MMX_CONFIG_DIR')
            return 'unknown';
    }
    let file;
    try {
        fs.accessSync(bin, fs.constants.X_OK);
        if (!fs.statSync(bin).isFile())
            return 'unknown';
        file = cacheFile(bin, env);
    }
    catch {
        return 'unknown';
    }
    const state = !refresh && cached(file);
    if (state)
        return state;
    const result = await probe(bin, env).catch(() => UNKNOWN);
    try {
        if (result.state === 'unknown' || (result.state === 'ok' && result.end <= Date.now() + TTL)) {
            if (refresh)
                fs.unlinkSync(file);
        }
        else {
            const tmp = file + '.' + process.pid;
            fs.writeFileSync(tmp, result.state, { flag: 'wx', mode: 0o600 });
            fs.renameSync(tmp, file);
        }
    }
    catch { }
    return result.state;
}
