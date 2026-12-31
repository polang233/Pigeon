// 由 core/src/lib/common/text.mts 生成，请勿直接修改。
import { windows, findCommand } from '../windows.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// Foundation 可能把 /private/tmp 简写成 /tmp，Node 则会解析入口路径上的链接。
export function isEntryScript(url) {
    if (!process.argv[1])
        return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url));
    }
    catch {
        return false;
    }
}
export const HOME = os.homedir();
export const homeDir = () => windows ? HOME : process.env.HOME || HOME;
export function shSingleQuote(s) {
    return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
export function localHostname() {
    return String(os.hostname() || '').trim();
}
export function isSameHost(host) {
    const h = String(host || '').trim().toLowerCase();
    if (!h)
        return true;
    return h === localHostname().toLowerCase();
}
export function bootTimeMs() {
    // 沙箱里可能读不到开机时间。返回 0，后面就只按进程本身判断
    try {
        return Date.now() - os.uptime() * 1000;
    }
    catch {
        return 0;
    }
}
export function procStartTimeMs(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 1)
        return 0;
    try {
        const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(n)], {
            encoding: 'utf8',
            timeout: 1500,
            env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (!out)
            return 0;
        const ms = Date.parse(`${out} UTC`);
        return Number.isFinite(ms) ? ms : 0;
    }
    catch {
        return 0;
    }
}
export const LOCAL = 'local';
// 经 SSH 直连的设备（remote.mjs）。两台电脑对同一台设备用同一个编号，别的远程设备都是经 Codex 中转的
export const isPeer = id => /^pc-[0-9a-f]{16}$/.test(String(id || ''));
export const LOCAL_NAME = windows ? '这台 Windows 电脑' : '这台 Mac';
/* ---------- 文字 ---------- */
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const oneLine = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
// 预览按字符（不是字节）截断，中文一个字算一个
export const clip = (s, n) => {
    const chars = Array.from(String(s || '').replace(/\s+/g, ' ').trim());
    return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('');
};
export const fmtDur = ms => (ms < 60000 ? `${Math.round(ms / 1000)} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`);
export const fingerprint = text => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
export const newBand = () => 'b-' + crypto.randomBytes(5).toString('hex');
export const isBand = s => /^b-[0-9a-f]{10}$/.test(String(s || ''));
/* ---------- 参数 ---------- */
// --k v / --k=v / --flag / -n 20 / -- 后面整体算正文。flags 里列的键永远是开关，不吃后面的参数。
export const BOOL_FLAGS = ['wait', 'refresh', 'temp', 'keep', 'json', 'help', 'h', 'all', 'stdin', 'force', 'probe', 'default', 'abandon', 'background', 'passive'];
export function parseArgs(argv, flags = BOOL_FLAGS) {
    const out = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--') {
            const rest = argv.slice(i + 1).join(' ');
            if (rest)
                out._.push(rest);
            break;
        }
        let k = null;
        if (a.startsWith('--') && a.length > 2)
            k = a.slice(2);
        else if (/^-[a-zA-Z]$/.test(a))
            k = a.slice(1);
        if (k == null) {
            out._.push(a);
            continue;
        }
        const eq = k.indexOf('=');
        if (eq > 0) {
            out[k.slice(0, eq)] = k.slice(eq + 1);
            continue;
        }
        const next = argv[i + 1];
        if (flags.includes(k) || next == null || next === '--' || /^--?[a-zA-Z]/.test(next))
            out[k] = true;
        else {
            out[k] = next;
            i++;
        }
    }
    return out;
}
/* ---------- Codex ---------- */
export function codexBin(env = process.env) {
    if (windows)
        return findCommand('codex')?.command || null;
    const dirs = s => (s || '').split(path.delimiter).filter(d => path.isAbsolute(d));
    const apps = env.PIGEON_APPS_DIRS == null ? ['/Applications', path.join(HOME, 'Applications')] : dirs(env.PIGEON_APPS_DIRS);
    const bins = env.PIGEON_BIN_DIRS == null ?
        ['/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local/bin'), ...dirs(env.PATH)] : dirs(env.PIGEON_BIN_DIRS);
    const candidates = [env.PIGEON_CODEX_BIN];
    for (const app of ['ChatGPT.app', 'Codex.app'])
        for (const dir of apps) {
            const cli = path.join(dir, app, 'Contents/Resources/codex-cli');
            candidates.push(path.join(cli, 'bin/codex'), path.join(cli, 'CodexCLI.app/Contents/MacOS/codex'));
        }
    candidates.push(...bins.map(dir => path.join(dir, 'codex')));
    for (const file of candidates) {
        if (!file || !path.isAbsolute(file))
            continue;
        try {
            if (!fs.statSync(file).isFile())
                continue;
            fs.accessSync(file, fs.constants.X_OK);
            return file;
        }
        catch { }
    }
    return null;
}
// Codex 桌面应用开着没有。本机的 Codex 在 ChatGPT.app 里，也可能是单独的 Codex.app。
export function codexAppRunning() {
    if (windows)
        return false;
    if (process.env.PIGEON_APP_RUNNING === '1')
        return true;
    if (process.env.PIGEON_APP_RUNNING === '0')
        return false;
    try {
        execFileSync('pgrep', ['-f', '(ChatGPT|Codex)\\.app/Contents/MacOS/(ChatGPT|Codex)$'], { stdio: 'ignore' });
        return true;
    }
    catch {
        return false;
    }
}
export function pidAlive(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 1)
        return false;
    try {
        process.kill(n, 0);
        return true;
    }
    catch (e) {
        if (e && e.code === 'ESRCH')
            return false;
        // EPERM（如沙箱拒绝发信号）等拿不准是死是活时按进程存在处理，再交由启动时间比对排除复用的 PID
        return true;
    }
}
