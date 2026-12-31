// 由 core/src/lib/outputs.mts 生成，请勿直接修改。
// 派活产出：每件生图活一个收件箱 <数据目录>/outputs/<任务编号>/。Codex 只把成品放进来，不往项目里写；
// 跑完由 Pigeon 复制进项目（codex.imageDir，默认 .local/generated），按 outputs.keepDays 留一份，keepRaw 开着时连原图草稿也留。
// pigeon run（run.mjs）跑完调 finishOutputs；pigeon outputs copy|list 也在这里。
import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';
import { cwdStamp, runMetaFile, writeRunMeta } from './proc.mjs';
import { imageProduct } from './image-product.mjs';
import { tilde } from './catalog.mjs';
import { measure, fmtSize } from './storage.mjs';
import { emit, loadSettings, outputsConfig, codexHome, outputsDir, readJson, CODEX_DEFAULTS, waitIfStorageMovingSync, ensureDataDir, pigeonDir, } from './common.mjs';
export const TASK_ID = /^pg-[a-z0-9]+$/;
const IMG = /\.(png|jpe?g|webp|gif|avif|heic|bmp|tiff?|svg|ico|icns)$/i;
export const outDirOf = id => path.join(outputsDir(), id);
export const imageDirOf = s => String(s?.imageDir || '').trim() || CODEX_DEFAULTS.imageDir;
// 开收件箱（只有自己能读写）
export function openOutbox(id) {
    waitIfStorageMovingSync();
    ensureDataDir(pigeonDir());
    if (!TASK_ID.test(id))
        throw new Error(t('cli.outputs.badId', { id }));
    const dir = outDirOf(id);
    fs.mkdirSync(outputsDir(), { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(outputsDir()).isDirectory())
        throw new Error(t('cli.outputs.unsafeDir'));
    // 即便外部传入了重复的编号，也不能把上次的产物当成这次的交付。
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
}
function checkOutbox(dir) {
    if (!fs.lstatSync(path.dirname(dir)).isDirectory() || !fs.lstatSync(dir).isDirectory())
        throw new Error(t('cli.outputs.unsafeDir'));
}
// 收件箱里的成品：隐藏文件和 raw/ 草稿不算，子目录里的算
export function listOutputs(dir, onSkip = () => { }) {
    const out = [];
    const walk = (d, top) => {
        let ents;
        try {
            if (!fs.lstatSync(d).isDirectory()) {
                onSkip();
                return;
            }
            ents = fs.readdirSync(d, { withFileTypes: true });
        }
        catch {
            onSkip();
            return;
        }
        for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
            if (e.name.startsWith('.') || (top && e.name.toLowerCase() === 'raw'))
                continue;
            const p = path.join(d, e.name);
            if (e.isDirectory())
                walk(p, false);
            else if (e.isFile())
                out.push(p);
            else
                onSkip();
        }
    };
    walk(dir, true);
    return out;
}
function scanProducts(dir) {
    let rejected = 0;
    const entries = listOutputs(dir, () => { rejected++; });
    const products = entries.filter(imageProduct);
    rejected += entries.length - products.length;
    return { products, errors: rejected ? [t('cli.outputs.rejected', { n: rejected })] : [] };
}
// Codex 内置 image_gen 的原图：~/.codex/generated_images/<会话id>/，按生成先后
export function rawImagesOf(threadId) {
    if (!threadId || !/^[\w-]+$/.test(threadId))
        return [];
    const cache = path.join(codexHome(), 'generated_images');
    const src = path.join(cache, threadId);
    try {
        if (!fs.lstatSync(cache).isDirectory() || !fs.lstatSync(src).isDirectory())
            return [];
        return fs.readdirSync(src).filter(f => IMG.test(f) && !f.startsWith('.'))
            .map(f => ({ f: path.join(src, f), st: fs.lstatSync(path.join(src, f)) }))
            .filter(x => x.st.isFile()).sort((a, b) => a.st.mtimeMs - b.st.mtimeMs).map(x => x.f);
    }
    catch {
        return [];
    }
}
const sameBytes = (a, b) => {
    try {
        return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
    }
    catch {
        return false;
    }
};
// 复制进目录：重名时加 -2、-3；同名而且内容一样的当已经在了，不再多复制一份
function copyInto(src, dir, name = path.basename(src)) {
    const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
    for (let i = 1;; i++) {
        const dst = path.join(dir, i === 1 ? name : `${stem}-${i}${ext}`);
        if (!fs.existsSync(dst)) {
            fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
            return dst;
        }
        const st = fs.lstatSync(dst);
        if (st.isFile() && st.nlink === 1 && sameBytes(src, dst))
            return dst;
    }
}
// 逐层确认复制目录。配置里的 imageDir 只能相对项目，不能沿目录链接把产物写到其它项目。
function projectDirectory(root, rel) {
    const realRoot = fs.realpathSync(root);
    let dir = root;
    const parts = rel.split(path.sep).filter(p => p && p !== '.');
    for (const part of parts) {
        if (part === '..')
            throw new Error(t('cli.outputs.unsafeProject'));
        const next = path.join(dir, part);
        let created = false;
        try {
            fs.mkdirSync(next);
            created = true;
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
        }
        if (!fs.lstatSync(next).isDirectory() || path.relative(realRoot, fs.realpathSync(next)) !== path.relative(root, next))
            throw new Error(t('cli.outputs.unsafeProject'));
        if (created && dir === root && part === '.local')
            fs.writeFileSync(path.join(next, '.gitignore'), '*\n', { flag: 'wx' });
        dir = next;
    }
    return dir;
}
export function copyToProject(files, outDir, cwd, imageDir) {
    const copied = [], errors = [];
    if (!path.isAbsolute(cwd) || !imageDir || path.isAbsolute(imageDir) || path.win32.isAbsolute(imageDir) ||
        /^[A-Za-z]:/.test(imageDir) || imageDir.split(/[\\/]/).includes('..')) {
        return { copied, errors: [t('cli.outputs.unsafeProject')] };
    }
    for (const f of files) {
        try {
            const rel = path.relative(outDir, f);
            if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes('..') ||
                path.relative(fs.realpathSync(outDir), fs.realpathSync(f)) !== rel)
                throw new Error(t('cli.outputs.unsafeDir'));
            const dir = projectDirectory(cwd, path.join(imageDir, path.dirname(rel)));
            copied.push(copyInto(f, dir));
        }
        catch (e) {
            errors.push(`${path.basename(f)}：${e?.message || e}`);
        }
    }
    return { copied, errors };
}
function rawDirectory(outDir) {
    checkOutbox(outDir);
    const dir = path.join(outDir, 'raw');
    try {
        fs.mkdirSync(dir, { mode: 0o700 });
    }
    catch (e) {
        if (e.code !== 'EEXIST')
            throw e;
    }
    if (!fs.lstatSync(dir).isDirectory())
        throw new Error(t('cli.outputs.unsafeRawDir'));
    return dir;
}
// pigeon run 生图跑完收尾：收件箱有图就当成品；没有就从 Codex 缓存拿这次的原图放进收件箱当成品。
// 只有未发生交付错误且成品全部复制进项目时，keepDays: 0 才立即删收件箱。
export function finishOutputs({ outDir, threadId, cwd, codex, outputs: oc }) {
    checkOutbox(outDir);
    const { products, errors } = scanProducts(outDir);
    const res = { files: [], outputs: [], copied: [], raw: [], out_dir: outDir, fromRaw: false, removed: false, errors };
    const raws = rawImagesOf(threadId).filter(imageProduct);
    try {
        if (!products.length && raws.length) {
            for (const f of raws) {
                products.push(copyInto(f, outDir, `codex-${threadId.slice(0, 8)}${path.extname(f).toLowerCase()}`));
                res.fromRaw = true;
            }
        }
        if (oc.keepRaw && raws.length) {
            const rd = rawDirectory(outDir);
            for (const f of raws)
                res.raw.push(copyInto(f, rd));
        }
    }
    catch (e) {
        res.errors.push(`整理收件箱失败：${e?.message || e}`);
    }
    res.outputs = [...new Set(products)];
    if (codex.imageCopy !== false && res.outputs.length) {
        const r = copyToProject(res.outputs, outDir, cwd, imageDirOf(codex));
        res.copied = r.copied;
        res.errors.push(...r.errors.map(x => `复制进项目失败：${x}`));
    }
    if (!res.errors.length && !res.outputs.length) {
        // 什么都没有：空的收件箱不留
        try {
            fs.rmdirSync(outDir);
        }
        catch { }
    }
    else if (!res.errors.length && oc.keepDays === 0 && res.copied.length === res.outputs.length) {
        try {
            fs.rmSync(outDir, { recursive: true, force: true });
            res.outputs = [];
            res.raw = [];
            res.removed = true;
        }
        catch { }
    }
    res.files = res.copied.length ? res.copied : res.outputs;
    return res;
}
/* ---------- pigeon outputs ---------- */
const reply = (args, obj, text) => {
    if (args.json)
        console.log(JSON.stringify(obj));
    else
        console.log(obj.ok === false ? `✗ ${obj.error}` : text());
    return obj.ok === false ? 1 : 0;
};
// pigeon outputs copy <编号>：把收件箱里的成品复制进项目，更新记录，给应用补报一条 files 事件
async function copyCmd(id, args) {
    const fail = error => reply(args, { ok: false, error });
    if (!id || !TASK_ID.test(id))
        return fail(t('cli.outputs.badId', { id: id || '' }));
    waitIfStorageMovingSync();
    const meta = readJson(runMetaFile(id), null);
    if (!meta || typeof meta !== 'object')
        return fail(t('cli.outputs.noTask', { id }));
    if (meta.imageCheck === true)
        return fail(t('cli.outputs.trial'));
    if (meta.status === 'running')
        return fail(t('cli.outputs.running', { id }));
    const { codex } = await loadSettings();
    const outDir = outDirOf(id);
    const empty = () => fail(t('cli.outputs.empty', { dir: tilde(outDir) }));
    try {
        checkOutbox(outDir);
    }
    catch (e) {
        return e.code === 'ENOENT' ? empty() : fail(t('cli.outputs.unsafeDir'));
    }
    const { products, errors } = scanProducts(outDir);
    if (!products.length)
        return errors.length ? fail(errors.join('；')) : empty();
    const cwd = typeof meta.cwd === 'string' ? meta.cwd : '';
    if (!cwd || !fs.existsSync(cwd))
        return fail(t('cli.outputs.noCwd', { dir: cwd || '—' }));
    if (meta.cwdStamp !== undefined && (!meta.cwdStamp || meta.cwdStamp !== cwdStamp(cwd)))
        return fail(t('cli.order.projectChanged'));
    const r = copyToProject(products, outDir, cwd, imageDirOf(codex));
    errors.push(...r.errors);
    if (!r.copied.length)
        return fail(t('cli.outputs.copyFailed', { error: errors.join('；') }));
    const before = (Array.isArray(meta.copied) ? meta.copied : []).filter(f => typeof f === 'string' && fs.existsSync(f));
    const copied = [...new Set([...before, ...r.copied])];
    const raw = listOutputs(path.join(outDir, 'raw')).filter(imageProduct);
    Object.assign(meta, { copied, outputs: products, raw, out_dir: outDir, files: copied, updated: Date.now() });
    if (errors.length || Array.isArray(meta.copy_errors))
        meta.copy_errors = errors;
    try {
        writeRunMeta(id, meta);
    }
    catch (e) {
        return fail(t('cli.outputs.copyFailed', { error: e?.message || String(e) }));
    }
    await emit('PigeonRun', { phase: 'files', task_id: id, files: meta.files, outputs: products, copied, raw,
        ...(Array.isArray(meta.copy_errors) ? { copy_errors: errors } : {}) });
    const out = { ok: true, copied, files: meta.files, ...(errors.length ? { errors } : {}) };
    return reply(args, out, () => [
        t('cli.outputs.copied', { dir: tilde(path.resolve(cwd, imageDirOf(codex))) }),
        ...r.copied.map(f => '  ' + f),
        ...errors.map(e => '! ' + e),
    ].join('\n'));
}
const pad = n => String(n).padStart(2, '0');
const fmtTime = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const keepText = days => (days < 0 ? t('conn.storage.keep.forever') : days === 0 ? t('cli.outputs.keepNone') : t('conn.storage.keep.days', { n: days }));
// pigeon outputs [list]：Pigeon 留着的派活产出，新的在前
function listCmd(args) {
    const dir = outputsDir();
    const { keepDays } = outputsConfig();
    let names = [];
    try {
        names = fs.readdirSync(dir).filter(n => TASK_ID.test(n));
    }
    catch { }
    const items = [];
    for (const id of names) {
        const d = path.join(dir, id);
        let st;
        try {
            st = fs.lstatSync(d);
        }
        catch {
            continue;
        }
        if (!st.isDirectory() || st.isSymbolicLink())
            continue;
        const meta = readJson(runMetaFile(id), null) || {};
        const m = measure(d);
        items.push({
            id, title: String(meta.title || ''), kind: String(meta.kind || ''), cwd: String(meta.cwd || ''),
            time: Number(meta.ended || meta.started) || Math.round(st.mtimeMs),
            count: listOutputs(d).length, raw: listOutputs(path.join(d, 'raw')).length, size: m.size, path: d,
        });
    }
    items.sort((a, b) => b.time - a.time);
    return reply(args, { ok: true, dir, keepDays, items }, () => {
        if (!items.length)
            return t('cli.outputs.none', { dir: tilde(dir) });
        const lines = [t('cli.outputs.header', { dir: tilde(dir), keep: keepText(keepDays) })];
        for (const it of items) {
            const extra = [t('cli.outputs.count', { n: it.count }), it.raw ? t('cli.outputs.raw', { n: it.raw }) : '', fmtSize(it.size)].filter(Boolean).join(t('cli.sep'));
            lines.push(`- ${it.id}  ${it.title || '—'}  ${fmtTime(it.time)}  ${extra}`);
            lines.push(`    ${tilde(it.path)}`);
        }
        return lines.join('\n');
    });
}
export async function outputsCmd(args) {
    const [sub = 'list', id] = args._ || [];
    if (sub === 'copy')
        return copyCmd(id, args);
    if (sub === 'list')
        return listCmd(args);
    console.error(t('cli.outputs.usage'));
    return 64;
}
