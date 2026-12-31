// 由 core/src/lib/dsh-runtime.mts 生成，请勿直接修改。
// 只读实际选中的入口。接入页也会调用，不能为了探测版本去运行 dsh 或 PATH 里的 node。
import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';
import { windows } from './windows.mjs';
function triple(text) {
    if (typeof text !== 'string' || !/^\d+\.\d+\.\d+$/.test(text))
        return null;
    const parts = text.split('.').map(Number);
    return parts.every(Number.isSafeInteger) && parts.join('.') === text ? parts : null;
}
// 仅处理正式版三段数字。任一分支不认识就放弃判断，避免把未知范围当成不兼容。
export function dshNodeCompatible(version, range) {
    const v = triple(version);
    if (!v || typeof range !== 'string' || range.length > 256 || /[^0-9. ^~<>=|]/.test(range))
        return null;
    let matches = false;
    for (const branch of range.split('||')) {
        let ok = true;
        for (const term of branch.trim().split(/ +/)) {
            const [, op = '=', text] = /^(>=|<=|>|<|=|\^|~)?([\d.]+)$/.exec(term) || [];
            const base = triple(text);
            if (!base)
                return null;
            const cmp = v[0] - base[0] || v[1] - base[1] || v[2] - base[2];
            if (op === '^') {
                // ^0.y.z 锁到次版本，^0.0.z 只接受原版本。
                ok &&= cmp >= 0 && v[0] === base[0] && (base[0] > 0 ||
                    (v[1] === base[1] && (base[1] > 0 || cmp === 0)));
            }
            else if (op === '~')
                ok &&= cmp >= 0 && v[0] === base[0] && v[1] === base[1];
            else if (op === '>=')
                ok &&= cmp >= 0;
            else if (op === '>')
                ok &&= cmp > 0;
            else if (op === '<=')
                ok &&= cmp <= 0;
            else if (op === '<')
                ok &&= cmp < 0;
            else
                ok &&= cmp === 0;
        }
        matches ||= ok;
    }
    return matches;
}
// npm 全局安装的 dsh 通常是软链接。只认最近的包，且 bin 必须确实指回这个文件。
function dshPackage(file) {
    let dir = path.dirname(file);
    for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
        const manifest = path.join(dir, 'package.json');
        const stat = fs.lstatSync(manifest, { throwIfNoEntry: false });
        if (!stat)
            continue;
        if (!stat.isFile() || stat.size > 256 * 1024)
            return null;
        const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        const bin = typeof pkg?.bin === 'string' ? pkg.bin : pkg?.bin?.dsh;
        if (pkg?.name !== '@deepseek-ai/dsh' || typeof bin !== 'string' || path.isAbsolute(bin) ||
            bin.split('/').includes('..') || fs.realpathSync.native(path.join(dir, bin)) !== file)
            return null;
        return pkg;
    }
    return null;
}
function usesCurrentNode(file, env) {
    if (windows)
        return true; // 没有 shebang，一律由当前的 node.exe 启动
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256);
    let line;
    try {
        const head = buf.toString('utf8', 0, fs.readSync(fd, buf));
        line = /^#![ \t]*([^\n]+)\n/.exec(head)?.[1];
    }
    finally {
        fs.closeSync(fd);
    }
    if (!line)
        return false;
    // 若等候期间原路径被新版 Node 替换，进程里的版本号不能代表下一次启动。
    const current = fs.realpathSync.native(process.execPath);
    if (fs.statSync(current).ctimeMs > Date.now() - process.uptime() * 1000)
        return false;
    if (!/^\/usr\/bin\/env[ \t]+node$/.test(line)) {
        return /^\/[^\s]+\/node$/.test(line) && fs.realpathSync.native(line) === current;
    }
    // env 只看子进程的 PATH。空项和相对目录取决于最终的项目目录，不能跳过或按发件目录猜。
    for (const dir of (env.PATH || '').split(':')) {
        if (!path.isAbsolute(dir))
            return false;
        const candidate = dir + '/node';
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
        }
        catch (e) {
            if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(e.code))
                continue;
            return false;
        }
        return fs.realpathSync.native(candidate) === current;
    }
    return false;
}
const desktop = file => file.includes('/DeepSeek Harness.app/Contents/Resources/runtime/');
export function dshRuntime(bin, env = process.env) {
    const status = { source: 'unknown', compatible: null, error: '' };
    try {
        if (!bin || !path.isAbsolute(bin))
            return status;
        const file = fs.realpathSync.native(bin);
        if (desktop(bin) || desktop(file))
            return { ...status, source: 'desktop' };
        if (!fs.statSync(file).isFile())
            return status;
        fs.accessSync(file, fs.constants.X_OK);
        const pkg = dshPackage(file);
        if (!pkg)
            return status;
        status.source = 'npm';
        if (!usesCurrentNode(file, env))
            return status;
        const node = process.versions.node, range = pkg.engines?.node;
        status.compatible = dshNodeCompatible(node, range);
        if (status.compatible === false) {
            const version = typeof pkg.version === 'string' && pkg.version.length <= 64 &&
                /^\d+\.\d+\.\d+[-+.a-zA-Z0-9]*$/.test(pkg.version) ? '@' + pkg.version : '';
            status.error = t('cli.dsh.nodeMismatch', { version, range, node });
        }
    }
    catch { /* 入口已替换、元数据不可读等都不拦截。 */ }
    return status;
}
