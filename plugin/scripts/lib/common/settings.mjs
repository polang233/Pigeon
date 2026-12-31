// 由 core/src/lib/common/settings.mts 生成，请勿直接修改。
import { windows, roaming } from '../windows.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { normRelay } from '../relays.mjs';
import { homeDir } from './text.mjs';
import { request } from './hub-client.mjs';
export const settingsFiles = () => process.env.PIGEON_SETTINGS_FILE
    ? [process.env.PIGEON_SETTINGS_FILE]
    : [windows ? path.join(roaming(), 'Pigeon/settings.json') : path.join(homeDir(), 'Library/Application Support/Pigeon/settings.json')];
/* ---------- 设置 ---------- */
export const CODEX_DEFAULTS = {
    preferForImages: true,
    imageMode: 'builtin',
    imageModel: 'gpt-image-2',
    imageQuality: 'medium',
    imageAspect: 'square',
    imageTransparent: false,
    imageDir: '.local/generated', // 相对项目根；复制进项目时放这里
    imageCopy: true, // 跑完把收件箱里的成品复制到项目的 imageDir
    showInCodex: true,
    sessionMode: '', // 'keep' 保留到 Codex 应用 / 'temp' 临时任务；空着时按旧的 showInCodex
    autoOpen: false, // 旧字段：true 等于 openWhen 'end'
    openWhen: '', // 什么时候在 Codex 应用里打开这段对话：'start' 一开始 / 'end' 做完 / 'never' 不打开；空着时按旧的 autoOpen
    routeAll: true, // 直接跑 codex exec 时拦下来，改走包装层（见 route-codex.mjs）
    model: '',
    effort: '',
    sandbox: 'auto',
    timeoutMin: 0, // 0 或没写：按任务类型（见 TIMEOUT_BY_KIND）；写了正数就所有类型都用它
    maxConcurrent: 2,
    summaryChars: 300,
};
// pigeon run 没设超时时按任务类型给的默认分钟数：写代码、审查要读要改的多，常要七八分钟以上；生图和其他是短活
export const TIMEOUT_BY_KIND = { code: 30, review: 30, image: 10, general: 10 };
export const timeoutMinFor = (kind, codex = {}) => {
    const n = Number(codex.timeoutMin);
    return n > 0 ? n : (TIMEOUT_BY_KIND[kind] || TIMEOUT_BY_KIND.general);
};
// crossTimeoutSec：跨设备发送等用户确认多少秒；pauseMaxMin：暂停时一条消息最多排多久（插件自己的约定，见 post.mjs）
export const POST_DEFAULTS = { relayThread: '', relayByHost: {}, relayUsed: [], maxHops: 10, waitTimeoutMin: 10, confirmRemote: true, askRelay: true, crossTimeoutSec: 90, pauseMaxMin: 120 };
export const STORAGE_DEFAULTS = { dataDir: '', keepDays: 7, tmpDir: '' };
// 派活产出（收件箱）：keepDays 留几天，0 不留（复制进项目后就删），-1 永久；keepRaw 连 Codex 缓存里的原图草稿也留一份
export const OUTPUTS_DEFAULTS = { keepDays: 30, keepRaw: false };
export const SECRETS_MODES = ['warn', 'mask', 'off'];
export const clampKeepDays = v => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 ? Math.min(365, n) : STORAGE_DEFAULTS.keepDays;
};
export function storageConfig(raw = readSettingsFile().raw) {
    const s = raw && typeof raw === 'object' && raw.storage && typeof raw.storage === 'object' ? raw.storage : {};
    return {
        dataDir: typeof s.dataDir === 'string' ? s.dataDir.trim() : '',
        keepDays: clampKeepDays(s.keepDays),
        tmpDir: typeof s.tmpDir === 'string' ? s.tmpDir.trim() : '',
    };
}
// imageCopy 关着时 0 视同默认天数：不然图就没了
export function outputsConfig(raw = readSettingsFile().raw) {
    const o = raw && typeof raw === 'object' && raw.outputs && typeof raw.outputs === 'object' ? raw.outputs : {};
    const n = Math.round(Number(o.keepDays));
    let keepDays = o.keepDays == null || o.keepDays === '' || !Number.isFinite(n) ? OUTPUTS_DEFAULTS.keepDays : n < 0 ? -1 : n;
    const imageCopy = !(raw && raw.codex && raw.codex.imageCopy === false);
    if (keepDays === 0 && !imageCopy)
        keepDays = OUTPUTS_DEFAULTS.keepDays;
    return { keepDays, keepRaw: o.keepRaw === true };
}
export function readSettingsFile() {
    for (const f of settingsFiles()) {
        try {
            return { raw: JSON.parse(fs.readFileSync(f, 'utf8')), file: f };
        }
        catch { }
    }
    return { raw: null, file: '' };
}
// 暂停：直接读设置文件（应用写的），不经应用。目标设备被暂停，或者全部暂停，就算暂停。
export function isPaused(loft) {
    const p = (readSettingsFile().raw || {}).paused || {};
    return p.all === true || !!(p.lofts && p.lofts[loft] === true);
}
export async function loadSettings() {
    let raw = null, source = '默认值';
    const r = await request('GET', '/api/settings');
    if (r && r.status === 200 && r.json && typeof r.json === 'object') {
        raw = r.json;
        source = 'Pigeon 应用';
    }
    else {
        const f = readSettingsFile();
        if (f.raw) {
            raw = f.raw;
            source = '设置文件（应用没开）';
        }
    }
    const post = { ...POST_DEFAULTS, ...((raw && raw.post) || {}) };
    post.maxHops = Math.max(1, Number(post.maxHops) || POST_DEFAULTS.maxHops);
    post.waitTimeoutMin = Math.max(0.05, Number(post.waitTimeoutMin) || POST_DEFAULTS.waitTimeoutMin);
    post.confirmRemote = post.confirmRemote !== false; // 只有明确写 false 才关
    post.askRelay = post.askRelay !== false;
    post.crossTimeoutSec = Math.max(1, Number(post.crossTimeoutSec) || POST_DEFAULTS.crossTimeoutSec);
    post.pauseMaxMin = Math.max(0.02, Number(post.pauseMaxMin) || POST_DEFAULTS.pauseMaxMin);
    normRelay(post);
    const mode = raw && raw.secrets && raw.secrets.mode;
    const secrets = { mode: SECRETS_MODES.includes(mode) ? mode : 'warn' };
    const storage = storageConfig(raw);
    const outputs = outputsConfig(raw);
    const codex = { ...CODEX_DEFAULTS, ...((raw && raw.codex) || {}) };
    codex.imageCopy = codex.imageCopy !== false; // 只有明确写 false 才不复制
    return { codex, post, secrets, storage, outputs, raw: raw || {}, source, appOnline: !!r };
}
const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function diffObj(a, b) {
    if (isPlainObj(a) && isPlainObj(b)) {
        const p = {};
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (!(k in b)) {
                p[k] = null;
                continue;
            }
            const d = diffObj(a[k], b[k]);
            if (d !== undefined)
                p[k] = d;
        }
        return Object.keys(p).length ? p : undefined;
    }
    return JSON.stringify(a) === JSON.stringify(b) ? undefined : b;
}
