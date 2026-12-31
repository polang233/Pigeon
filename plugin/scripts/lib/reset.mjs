// 由 core/src/lib/reset.mts 生成，请勿直接修改。
// pigeon data：列出 Pigeon（应用加插件）在这台 Mac 上留下的东西；加 --reset --yes 才真的清理。
// 应用开着时交给应用做（它会顺带取消登录项、清网页数据，然后退出）；应用打不开时命令行自己清能清的那部分。
// 和应用的 mac/Sources/Pigeon/DataReset.swift 是同一张清单，改一边要改另一边。
// 规矩：所有路径从 HOME 推出来，只处理写死的这几样；别人的配置只去掉我们加的那一段。
import { t, setLang, SOURCE } from './i18n.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { request, settingsFiles, pigeonDir, entryDir, defaultDataDir, legacyDefaultDir, legacyDirState, usesLegacyDefault, sameDirPath, codexHome, journalFile, runsDir, validateStorageDir, hasDataMarker, readMovingMarker, isIgnorableDataDirEntry, DSH_PATCH_FILE, MOVED_MARKER_FILE, DATA_MARKER_FILE, ENTRY_SCRIPTS, isForwardingStub, } from './common.mjs';
import { CATALOG, expand } from './catalog.mjs';
import { placeStatus, placeLabel, remove } from './connect.mjs';
import { changesDir } from './ledger.mjs';
import { storageSnapshot, moveStorageData, resetStorageDataDir, abandonInterruptedMove, listCustomResetTargets, autoMigrateDefaultDir, fixLegacyEntryPaths, legacyNotices, projectCopiesOf, } from './storage.mjs';
const BUNDLE = 'dev.polang.pigeon';
const home = () => process.env.HOME || os.homedir();
const lib = rel => path.join(home(), 'Library', rel);
const realHome = () => { try {
    return path.resolve(os.userInfo().homedir) === path.resolve(home());
}
catch {
    return false;
} };
const exists = p => { try {
    fs.lstatSync(p);
    return true;
}
catch {
    return false;
} };
const readJson = p => { try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}
catch {
    return null;
} };
// pigeon：默认目录（~/.config/pigeon，或 $XDG_CONFIG_HOME/pigeon）；legacyPigeon：以前的默认目录 ~/.pigeon
export const paths = () => {
    const h = home(), codex = codexHome(), def = defaultDataDir(), leg = legacyDefaultDir();
    return {
        pigeon: def,
        legacyPigeon: leg,
        settings: lib('Application Support/Pigeon'),
        prefs: lib(`Preferences/${BUNDLE}.plist`),
        web: [lib(`WebKit/${BUNDLE}`), lib(`Caches/${BUNDLE}`), lib(`HTTPStorages/${BUNDLE}`), lib(`HTTPStorages/${BUNDLE}.binarycookies`), lib(`Saved Application State/${BUNDLE}.savedState`)],
        dev: [lib('WebKit/Pigeon'), lib('Caches/Pigeon')],
        toml: path.join(codex, 'config.toml'),
        hooks: path.join(codex, 'hooks.json'),
        // hooks.json 里指着这几个位置的转发脚本的都算 Pigeon 的：现在的入口目录、新默认目录、旧默认目录
        hookScripts: [...new Set([entryDir(), def, leg].map(d => path.join(d, 'codex-hook.sh')))],
        gemini: path.join(h, '.gemini/config/mcp_config.json'),
        cursor: path.join(h, '.cursor/mcp.json'),
        claude: process.env.CLAUDE_CONFIG_DIR || path.join(h, '.claude'),
        // 应用写的 Claude 主题，插件盯着它换背景
        theme: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(h, '.claude'), 'pigeon-theme.json'),
    };
};
// 旧默认目录 ~/.pigeon 里还剩什么：
//   whole 为真：还有数据、真的入口脚本或者数据目录标记（没迁走，或者新旧两边都有东西）——整个目录都是 Pigeon 的，和以前一样整个删；
//   否则只剩迁走后留下的转发脚本和跳转标记：列出这几个文件，删完目录空了再删目录。
export function legacyLeft(P = paths()) {
    if (sameDirPath(P.legacyPigeon, P.pigeon) || !exists(P.legacyPigeon))
        return null;
    const st = legacyDirState(P.legacyPigeon);
    if (st.hasData || st.hasRealScripts || hasDataMarker(P.legacyPigeon))
        return { whole: true, paths: [P.legacyPigeon] };
    const files = [...ENTRY_SCRIPTS.filter(n => isForwardingStub(path.join(P.legacyPigeon, n))), MOVED_MARKER_FILE]
        .map(n => path.join(P.legacyPigeon, n)).filter(exists);
    return files.length ? { whole: false, paths: files } : null;
}
// 只删 HOME 里面的；HOME 自己和外面的一律不删
// 两边都换成真实路径再比（临时目录 /var 其实是 /private/var）；目标自己是链接时只删链接，不跟过去
const realDir = p => {
    let head = path.resolve(p);
    const tail = [];
    for (;;) {
        try {
            return path.join(fs.realpathSync(head), ...tail);
        }
        catch { }
        const up = path.dirname(head);
        if (up === head)
            return path.resolve(p);
        tail.unshift(path.basename(head));
        head = up;
    }
};
export function deletable(p) {
    const h = realDir(home()), r = path.join(realDir(path.dirname(path.resolve(p))), path.basename(p));
    return r !== h && r.startsWith(h + path.sep);
}
// 自定义数据目录（storage.dataDir 或 PIGEON_HOME）：路径通过校验且必须带有 .pigeon-data 标记文件；
// 清理时永远不整个删掉用户指定的目录，只删清单里 Pigeon 的文件和子目录（含 .bad-* 与锁文件）
export function customDirOk(d = pigeonDir()) {
    const rd = path.resolve(d);
    if (rd === path.resolve(paths().pigeon))
        return false;
    if (!validateStorageDir(rd, { home: home() }).ok)
        return false;
    return hasDataMarker(rd);
}
function measureCustomEntries(d) {
    let size = 0, files = 0;
    for (const name of listCustomResetTargets(d)) {
        const p = path.join(d, name);
        if (!exists(p))
            continue;
        const m = measure(p);
        size += m.size;
        files += m.files;
    }
    return { size, files };
}
function measure(p) {
    let size = 0, files = 0;
    const walk = q => {
        let st;
        try {
            st = fs.lstatSync(q);
        }
        catch {
            return;
        }
        if (st.isDirectory()) {
            for (const n of fs.readdirSync(q))
                walk(path.join(q, n));
        }
        else {
            size += st.size;
            files++;
        }
    };
    walk(p);
    return { size, files };
}
const countIn = (dir, suffix = '') => { try {
    return fs.readdirSync(dir).filter(n => !suffix || n.endsWith(suffix)).length;
}
catch {
    return 0;
} };
const backupOf = f => { let r = f; try {
    r = fs.realpathSync(f);
}
catch { } return r + '.pigeon-bak'; };
const isOurHook = (h, P) => typeof h?.command === 'string' && P.hookScripts.some(s => h.command.includes(s));
function hooksInstalled(P) {
    const root = readJson(P.hooks)?.hooks || {};
    return Object.values(root).some(groups => Array.isArray(groups) && groups.some(g => (g?.hooks || []).some(h => isOurHook(h, P))));
}
/* ---------- Claude Code ---------- */
export function claudeCLI() {
    for (const d of (process.env.PATH || '').split(':').filter(Boolean).concat([path.join(home(), '.local/bin'), path.join(home(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'])) {
        const p = path.join(d, 'claude');
        try {
            fs.accessSync(p, fs.constants.X_OK);
            return p;
        }
        catch { }
    }
    const base = lib('Application Support/Claude/claude-code');
    let vers = [];
    try {
        vers = fs.readdirSync(base);
    }
    catch { }
    vers.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of vers) {
        let subs = [];
        try {
            subs = fs.readdirSync(path.join(base, v));
        }
        catch { }
        for (const s of subs) {
            const p = path.join(base, v, s, 'claude.app/Contents/MacOS/claude');
            try {
                fs.accessSync(p, fs.constants.X_OK);
                return p;
            }
            catch { }
        }
    }
    return '';
}
const claudeInstalled = P => /"pigeon(@|")/.test((() => { try {
    return fs.readFileSync(path.join(P.claude, 'plugins/installed_plugins.json'), 'utf8');
}
catch {
    return '';
} })());
export const CLAUDE_CMDS = [['plugin', 'uninstall', 'pigeon@pigeon'], ['plugin', 'marketplace', 'remove', 'pigeon']];
/* ---------- 别的应用的配置里 Pigeon 加的那一项：按 catalog.mjs 的描述 ---------- */
// id：只有一个文件位置的一家是 mcp-<id>（mcp-codex、mcp-cursor……），几个位置的是 mcp-<id>-<位置>。
// Codex、Antigravity、Cursor 三家一直列着（以前就有），别的有了才列
export function mcpItems() {
    const out = [];
    for (const f of CATALOG) {
        const files = f.places.filter(p => p.kind !== 'manual');
        for (const p of files) {
            const st = placeStatus(f, p);
            // 同名的自定义服务不归 Pigeon 管，清单也不能把它当作待移除的入口。
            if (!st.ours && !st.other && !['codex', 'antigravity', 'cursor'].includes(f.id))
                continue;
            out.push({ id: files.length === 1 ? `mcp-${f.id}` : `mcp-${f.id}-${p.id}`, group: 'others', title: t('cli.agents.footprint.title', { label: placeLabel(f, p) }), paths: [expand(p.file)], action: 'strip',
                exists: !!st.ours || !!st.other, detail: st.error || (p.kind === 'toml' ? t('cli.agents.footprint.toml', { table: 'mcp_servers.pigeon' }) : t('cli.agents.footprint.json', { key: `${p.container.join('.')}.pigeon` })) });
        }
    }
    return out;
}
export const legacyBackups = () => [...CATALOG.flatMap(f => f.places.filter(p => p.file).map(p => expand(p.file))), paths().hooks].map(backupOf);
/* ---------- 清单 ---------- */
export function inventory() {
    const P = paths(), items = [];
    const leg = legacyLeft(P), custom = path.resolve(pigeonDir());
    const dirs = [{ id: 'data', d: P.pigeon, title: t('data.item.data'), whole: true }];
    if (leg?.whole)
        dirs.push({ id: 'data-legacy', d: P.legacyPigeon, title: t('data.item.dataLegacy'), whole: true });
    if (!sameDirPath(custom, P.pigeon) && !sameDirPath(custom, P.legacyPigeon))
        dirs.push({ id: 'data-custom', d: custom, title: t('data.item.dataCustom'), whole: false });
    for (const { id, d, title, whole } of dirs) {
        const m = whole ? measure(d) : measureCustomEntries(d), notes = readJson(path.join(d, 'journal.json'))?.notes?.length || 0;
        const parts = [notes && t('data.count.journal', { n: notes }), countIn(path.join(d, 'runs'), '.meta.json') && t('data.count.runs', { n: countIn(path.join(d, 'runs'), '.meta.json') }),
            countIn(path.join(d, 'bodies')) && t('data.count.bodies', { n: countIn(path.join(d, 'bodies')) }), countIn(path.join(d, 'answers')) && t('data.count.answers', { n: countIn(path.join(d, 'answers')) }),
            exists(path.join(d, 'pigeon-mcp')) && t('data.count.mcp'), exists(path.join(d, 'codex-hook.sh')) && t('data.count.hook'),
            exists(path.join(d, DSH_PATCH_FILE)) && t('data.count.dshPatch')].filter(Boolean);
        const safe = whole || customDirOk(d);
        items.push({ id, group: 'ours', title, paths: [d],
            action: safe ? 'delete' : 'manual', exists: whole ? exists(d) : m.files > 0, size: m.size, count: m.files, detail: safe ? parts.join(t('common.listSep')) : t('cli.data.unsafe') });
    }
    if (leg && !leg.whole) {
        const sz = leg.paths.reduce((n, f) => n + measure(f).size, 0);
        items.push({ id: 'legacy-entry', group: 'ours', title: t('data.item.legacyEntry'), paths: leg.paths, action: 'delete', exists: true, size: sz, count: leg.paths.length, detail: t('cli.data.legacyEntry') });
    }
    const sm = measure(P.settings);
    items.push({ id: 'settings', group: 'ours', title: t('data.item.settings'), paths: [P.settings, ...(exists(P.theme) ? [P.theme] : [])], action: 'delete', exists: exists(P.settings) || exists(P.theme), size: sm.size, count: sm.files });
    const ledger = countIn(changesDir(), '.json');
    items.push({ id: 'changes', group: 'ours', title: t('data.item.changes'), paths: [changesDir()], action: 'delete', exists: exists(changesDir()), count: ledger,
        detail: ledger ? t('cli.data.changes', { n: ledger }) : '' });
    const baks = legacyBackups().filter(exists);
    items.push({ id: 'backups', group: 'ours', title: t('cli.data.backupsOld'), paths: baks, action: 'delete', exists: baks.length > 0, count: baks.length, detail: baks.length ? t('cli.data.backupsOld.detail') : '' });
    for (const it of mcpItems())
        items.push(it);
    items.push({ id: 'codex-hooks', group: 'others', title: t('data.item.hooks'), paths: [P.hooks], action: 'strip', exists: hooksInstalled(P), detail: t('cli.data.hooks') });
    items.push({ id: 'login', group: 'system', title: t('data.item.login'), action: 'manual', exists: true, detail: t('cli.data.login') });
    items.push({ id: 'prefs', group: 'system', title: t('data.item.prefs'), paths: [P.prefs], action: 'delete', exists: exists(P.prefs) });
    const web = P.web.filter(exists);
    items.push({ id: 'webdata', group: 'system', title: t('data.item.webdata'), paths: web, action: 'delete', exists: web.length > 0, size: web.reduce((n, p) => n + measure(p).size, 0) });
    const dev = P.dev.filter(exists);
    if (dev.length)
        items.push({ id: 'devleftover', group: 'system', title: t('cli.data.devleftover'), paths: dev, action: 'delete', exists: true, optional: true, on: false });
    // 派活生成、复制进项目的图：不动（Pigeon 自己留的那份在数据目录的 outputs 里，随数据目录清）
    const dirsOfImages = new Map();
    for (const n of (() => { try {
        return fs.readdirSync(runsDir());
    }
    catch {
        return [];
    } })().filter(n => n.endsWith('.meta.json'))) {
        for (const f of projectCopiesOf(readJson(path.join(runsDir(), n)))) {
            if (typeof f !== 'string' || !f)
                continue;
            const d = path.dirname(f);
            dirsOfImages.set(d, (dirsOfImages.get(d) || 0) + 1);
        }
    }
    items.push({ id: 'images', group: 'keep', title: t('cli.data.images'), paths: [...dirsOfImages.keys()].sort(), action: 'keep', exists: true, count: [...dirsOfImages.values()].reduce((a, b) => a + b, 0) });
    const cli = claudeCLI(), inst = claudeInstalled(P);
    items.push({ id: 'claude-plugin', group: 'manual', title: t('cli.data.claude'), paths: [path.join(P.claude, 'plugins')], action: 'manual', exists: inst,
        optional: inst && !!cli, on: false, commands: CLAUDE_CMDS.map(a => 'claude ' + a.join(' ')), detail: inst && cli ? t('cli.data.claudeCli') : '' });
    items.push({ id: 'notify', group: 'manual', title: t('cli.data.notify'), action: 'manual', exists: true });
    items.push({ id: 'threads', group: 'manual', title: t('cli.data.threads'), action: 'manual', exists: true });
    items.push({ id: 'app', group: 'manual', title: t('cli.data.app'), paths: ['/Applications/Pigeon.app'], action: 'manual', exists: true });
    return { home: home(), testHome: !realHome(), items };
}
/* ---------- 清理（应用没开时） ---------- */
export async function resetLocal({ claudePlugin = false, devLeftover = false } = {}) {
    const P = paths(), out = [];
    const note = (id, ok, detail) => out.push({ id, ok, detail });
    const mv = readMovingMarker();
    if (mv) {
        note('moving', false, mv.alive ? t('data.done.moving') : t('data.done.moveInterrupted'));
        return out;
    }
    // 别人的配置：只去掉我们那一项（和接入页的“移除”同一套，照样记台账；台账随后跟着数据目录一起删）
    for (const it of mcpItems().filter(x => x.exists)) {
        const [, fam] = it.id.split('-');
        const r = await remove(fam, { keepAdded: true, dropShell: true });
        const bad = (r.results || []).filter(x => !x.ok);
        note(it.id, !bad.length, bad.length ? bad.map(x => x.error).join(t('common.sep')) : t('data.done.mcp', { path: it.paths[0] }));
    }
    try {
        if (hooksInstalled(P)) {
            const top = readJson(P.hooks);
            const hooks = top.hooks;
            for (const ev of Object.keys(hooks)) {
                if (!Array.isArray(hooks[ev]))
                    continue;
                const groups = hooks[ev].map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !isOurHook(h, P)) })).filter(g => g.hooks.length);
                if (groups.length)
                    hooks[ev] = groups;
                else
                    delete hooks[ev];
            }
            if (!Object.keys(hooks).length)
                delete top.hooks;
            if (!Object.keys(top).length && deletable(P.hooks))
                fs.rmSync(P.hooks);
            else
                fs.writeFileSync(P.hooks, JSON.stringify(top, null, 2) + '\n');
            note('codex-hooks', true, t('data.done.hooks', { path: P.hooks }));
        }
    }
    catch (e) {
        note('codex-hooks', false, String(e.message || e));
    }
    // 有一处没去掉就整个停下：什么都不删（删了那份配置会指着不存在的文件，那个应用每次都报错）
    if (out.some(r => !r.ok)) {
        note('stopped', false, t('cli.done.stopped'));
        return out;
    }
    // 去掉后只剩空壳的 JSON 配置（多半是 Pigeon 新建的）：删掉，和没装过一样
    for (const f of [P.gemini, P.cursor]) {
        const j = readJson(f);
        if (j && deletable(f) && (Object.keys(j).length === 0 || (Object.keys(j).length === 1 && j.mcpServers && !Object.keys(j.mcpServers).length)))
            fs.rmSync(f);
    }
    // 停掉还在跑的 pigeon 后台进程（只认命令行里有 pigeon.mjs 的）
    const pids = new Set();
    try {
        for (const n of fs.readdirSync(path.join(pigeonDir(), 'running'))) {
            const p = Number(n.split('.')[0]);
            if (p > 1)
                pids.add(p);
        }
    }
    catch { }
    for (const n of readJson(journalFile())?.notes || []) {
        if (!['asking', 'queued', 'flying', 'delivered'].includes(n.state))
            continue;
        for (const k of ['watcher', 'asker'])
            if (Number(n.track?.[k]) > 1)
                pids.add(Number(n.track[k]));
    }
    let stopped = 0;
    for (const p of pids) {
        if (p === process.pid)
            continue;
        const cmd = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(p)], { encoding: 'utf8' }).stdout || '';
        if (cmd.includes('pigeon.mjs')) {
            try {
                process.kill(p, 'SIGTERM');
                stopped++;
            }
            catch { }
        }
    }
    if (stopped)
        note('busy', true, t('data.done.busy', { n: stopped }));
    // Claude Code 插件：勾了才做，用它自己的命令
    if (claudePlugin && claudeInstalled(P)) {
        const cli = claudeCLI();
        if (!cli)
            note('claude-plugin', false, t('cli.done.noClaude'));
        else {
            const env = { ...process.env, HOME: home() };
            const r = CLAUDE_CMDS.map(a => spawnSync(cli, a, { env, encoding: 'utf8', timeout: 60000 }));
            const ok = r[0].status === 0 && !claudeInstalled(P);
            note('claude-plugin', ok, ok ? t('cli.done.claude') : t('data.done.claudeFailed', { error: (r[0].stderr || r[0].stdout || '').trim().slice(0, 200) }));
        }
    }
    // 先记下自定义数据目录和旧默认目录的样子（删除 P.settings 之后 pigeonDir() 就读不到 settings.json 了）
    const customDir = path.resolve(pigeonDir());
    const isCustom = !sameDirPath(customDir, P.pigeon) && !sameDirPath(customDir, P.legacyPigeon);
    const cleanCustom = isCustom && customDirOk(customDir);
    const leg = legacyLeft(P);
    // 我们自己的文件
    const rm = p => {
        if (!exists(p))
            return;
        if (!deletable(p)) {
            note('delete', false, t('cli.done.notHome', { path: p }));
            return;
        }
        try {
            fs.rmSync(p, { recursive: true, force: true });
        }
        catch (e) {
            note('delete', false, t('data.done.deleteFailed', { path: p, error: e.message }));
        }
    };
    // 只删目录里 Pigeon 自己的那几样（入口脚本、标记、锁、数据清单里的），目录空了再删目录
    const rmOwnEntries = (d, { isDefault = false } = {}) => {
        let names = [];
        try {
            names = fs.readdirSync(d);
        }
        catch {
            return;
        }
        const own = new Set(listCustomResetTargets(d));
        for (const name of names) {
            if (!own.has(name) && !(isDefault && (isIgnorableDataDirEntry(name, { isDefault: true, forReset: true }) || name === DATA_MARKER_FILE)))
                continue;
            try {
                fs.rmSync(path.join(d, name), { recursive: true, force: true });
            }
            catch (e) {
                note('delete', false, t('data.done.deleteFailed', { path: path.join(d, name), error: e.message }));
            }
        }
        if (isDefault) {
            try {
                fs.rmdirSync(d);
            }
            catch { }
        }
    };
    // 默认目录：在 HOME 里面就整个删；XDG_CONFIG_HOME 把它指到 HOME 外面时只删 Pigeon 自己的那几样
    if (exists(P.pigeon)) {
        if (deletable(P.pigeon))
            rm(P.pigeon);
        else
            rmOwnEntries(P.pigeon, { isDefault: true });
    }
    // 旧默认目录 ~/.pigeon：还有数据或真的入口脚本就整个删（和以前一样）；只剩转发脚本和跳转标记就删这几个，目录空了再删目录
    if (leg?.whole)
        rm(P.legacyPigeon);
    else if (leg)
        rmOwnEntries(P.legacyPigeon, { isDefault: true });
    const del = [P.settings, P.prefs, ...P.web, ...legacyBackups()];
    if (devLeftover)
        del.push(...P.dev);
    if (realHome())
        spawnSync('/usr/bin/defaults', ['delete', BUNDLE], { stdio: 'ignore' });
    for (const p of del)
        rm(p);
    // Claude 的设置目录可以指到 HOME 外面。这个文件是 Pigeon 自己写的，只删它一个
    try {
        fs.unlinkSync(P.theme);
    }
    catch (e) {
        if (e.code !== 'ENOENT')
            note('delete', false, t('data.done.deleteFailed', { path: P.theme, error: e.message }));
    }
    // 自定义数据目录：必须带 .pigeon-data 标记才动手；只删清单里 Pigeon 自己的文件和子目录，目录里还有别的东西就留着，永远不整个删掉用户指定的目录
    if (isCustom) {
        if (cleanCustom)
            rmOwnEntries(customDir);
        else if (exists(customDir))
            note('data-custom', false, t('data.done.customNoMarker', { path: customDir }));
    }
    note('files', true, t('data.done.files'));
    return out;
}
/* ---------- 命令 ---------- */
const ACTION = a => (['delete', 'strip', 'unregister', 'keep', 'manual', 'auto'].includes(a) ? t(`cli.action.${a}`) : a);
const fmtSize = n => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function print(inv) {
    const lines = [t(inv.testHome ? 'cli.data.headerTest' : 'cli.data.header', { home: inv.home })];
    for (const it of inv.items) {
        if (!it.exists && it.action !== 'keep' && it.action !== 'manual') {
            lines.push(`- [${t('cli.data.none')}] ${it.title}`);
            continue;
        }
        const extra = [it.size ? fmtSize(it.size) : '', it.count ? t('cli.data.count', { n: it.count }) : '', it.detail || ''].filter(Boolean).join(t('cli.sep'));
        lines.push(`- [${ACTION(it.action)}] ${it.title}${extra ? t('cli.data.extra', { extra }) : ''}`);
        for (const p of it.paths || [])
            lines.push(`    ${p}`);
        for (const c of it.commands || [])
            lines.push(`    $ ${c}`);
    }
    console.log(lines.join('\n'));
}
// 派活产出的天数可以是 -1（永久）或 0（复制进项目后就删）
const keepText = it => (it.keep === 'days' && it.keepDays < 0 ? t('conn.storage.keep.forever')
    : it.keep === 'days' && it.keepDays === 0 ? t('cli.outputs.keepNone')
        : it.keep === 'days' ? t('conn.storage.keep.days', { n: it.keepDays })
            : it.keep === 'entries' ? t('conn.storage.keep.entries', { n: it.maxEntries })
                : it.keep === 'forever' ? t('conn.storage.keep.forever') : t('conn.storage.keep.tmp'));
function printStorage(st) {
    const lines = [
        t('cli.data.storageHeader'),
        t('cli.data.storageMeta', { dataDir: st.dataDirDisplay, keepDays: st.keepDays, tmpDir: st.tmpDirDisplay }) + (st.envOverride ? ' ' + t('cli.data.storageEnv') : ''),
    ];
    if (st.volumeUnmounted && st.unavailableError) {
        lines.push(`! ${st.unavailableError}`);
    }
    if (st.interruptedMove) {
        lines.push(`! ${t('cli.storage.move.interruptedBanner', {
            from: st.interruptedMove.fromDisplay || st.interruptedMove.from || '—',
            to: st.interruptedMove.toDisplay || st.interruptedMove.to || '—',
            reason: st.interruptedMove.reason || '',
        })}`);
    }
    if (process.platform === 'win32')
        lines.push(t('cli.data.winSettings', { file: settingsFiles()[0] }));
    else {
        for (const line of legacyNotices(st))
            lines.push(`! ${line}`);
        lines.push(t('cli.data.entryMeta', { dir: st.entryDirDisplay }));
    }
    for (const it of st.items) {
        const title = t(`conn.storage.item.${it.id}`);
        const what = t(`conn.storage.item.${it.id}.what`);
        const sz = it.files ? fmtSize(it.size) : t('conn.storage.empty');
        lines.push(`- ${title}  ${sz}  ${keepText(it)}  ${it.display}`);
        lines.push(`    ${what}`);
    }
    console.log(lines.join('\n'));
}
export async function dataCmd(args) {
    const [sub] = args._ || [];
    if (process.platform === 'win32') {
        if (args.reset || (sub && sub !== 'storage') || args.to || args.default || args.recover || args.abandon) {
            const error = t(args.reset ? 'cli.data.winReset' : 'cli.data.winMove');
            if (args.json)
                console.log(JSON.stringify({ ok: false, error }));
            else
                console.error(error);
            return 1;
        }
        const st = storageSnapshot();
        if (args.json)
            console.log(JSON.stringify({ ...st, settingsFile: settingsFiles()[0] }));
        else
            printStorage(st);
        return 0;
    }
    // 应用启动时调：把旧默认目录 ~/.pigeon 迁到新默认目录（平时任何 pigeon 命令开头也会自己试一次）。迁不了不算失败。
    // message 是给人看的那句话，应用原样写进它的日志，所以跟着界面语言走（和 pigeon agents … --json 里的说明一样）
    if (sub === 'migrate-default') {
        const r = await autoMigrateDefaultDir({ quiet: true });
        if (args.json)
            console.log(JSON.stringify({ ok: true, ...r, usesLegacy: usesLegacyDefault() }));
        else
            console.log(r.message || t(r.status === 'deferred' ? 'cli.storage.migrate.inProgress' : 'cli.storage.migrate.notNeeded', { dir: r.toDisplay || storageSnapshot().entryDirDisplay }));
        return 0;
    }
    // 给脚本用的 --json 不跟着语言走，清单里的字总是简体
    if (args.json)
        setLang(SOURCE);
    // 别的应用的配置里还指着旧目录入口脚本的，改到新位置（记台账，能还原）
    if (sub === 'fix-paths') {
        const r = fixLegacyEntryPaths();
        if (args.json)
            console.log(JSON.stringify(r));
        else if (!r.ok && !r.errors?.length)
            console.log(`✗ ${r.error}`);
        else {
            const lines = [
                ...r.updated.map(x => `✓ ${x.file}${x.change ? t('cli.agents.logged', { id: x.change }) : ''}`),
                ...r.errors.map(x => `✗ ${t('cli.agents.fileError', { file: x.file, error: x.error })}`),
            ];
            console.log(lines.length ? lines.join('\n') : t('cli.storage.fixPaths.none'));
        }
        return r.ok ? 0 : 1;
    }
    if (sub === 'storage') {
        const st = storageSnapshot();
        if (args.json)
            console.log(JSON.stringify(st));
        else
            printStorage(st);
        return 0;
    }
    if (sub === 'use-default') {
        const r = await resetStorageDataDir();
        if (args.json)
            console.log(JSON.stringify(r));
        else if (r.ok) {
            console.log(r.volume
                ? t('cli.storage.resetDefaultVolume', { volume: r.volume, dir: r.defaultDataDirDisplay })
                : t('cli.storage.resetDefaultDone', { dir: r.defaultDataDirDisplay, prev: r.previousDataDirDisplay }));
        }
        else {
            console.log(`✗ ${r.error}`);
        }
        return r.ok ? 0 : 1;
    }
    if (sub === 'move') {
        if (args.abandon) {
            const r = abandonInterruptedMove();
            if (args.json)
                console.log(JSON.stringify(r));
            else if (r.ok) {
                const sep = t('common.listSep');
                console.log(t('cli.storage.move.abandonedDone'));
                if (r.fromDisplay) {
                    const oldText = r.fromAccessible
                        ? (r.inOldDir.length ? r.inOldDir.join(sep) : t('conn.storage.empty'))
                        : (r.fromError || t('cli.storage.move.inaccessible'));
                    console.log(`- ${t('cli.storage.move.abandonOldDir', { dir: r.fromDisplay, files: oldText })}`);
                }
                if (r.toDisplay) {
                    const newText = r.toAccessible
                        ? (r.inNewDir.length ? r.inNewDir.join(sep) : t('conn.storage.empty'))
                        : (r.toError || t('cli.storage.move.inaccessible'));
                    console.log(`- ${t('cli.storage.move.abandonNewDir', { dir: r.toDisplay, files: newText })}`);
                }
            }
            else {
                console.log(`✗ ${r.error}`);
            }
            return r.ok ? 0 : 1;
        }
        if (args.from) {
            const r = { ok: false, error: t('cli.storage.move.noFrom') };
            if (args.json)
                console.log(JSON.stringify(r));
            else
                console.log(`✗ ${r.error}`);
            return 64;
        }
        const target = args.default ? '' : (args.to !== undefined ? (args.to === true ? '' : args.to) : args._[1]);
        if (target === undefined) {
            const r = { ok: false, error: t('cli.storage.move.missing') };
            if (args.json)
                console.log(JSON.stringify(r));
            else
                console.log(`✗ ${r.error}`);
            return 64;
        }
        const r = await moveStorageData(target);
        if (args.json)
            console.log(JSON.stringify(r));
        else
            console.log(r.ok ? (r.moved ? t('conn.storage.moved', { moved: r.moved, dir: r.toDisplay }) : t('conn.storage.movedNone', { dir: r.toDisplay })) : `✗ ${r.error}`);
        return r.ok ? 0 : 1;
    }
    const appUp = !!(await request('GET', '/api/data', null, 3000))?.json?.items;
    // 应用开着但没有这个接口（旧版）：命令行清了，应用退出时又会把设置、窗口位置写回去，登录项也去不掉
    if (!appUp && (await request('GET', '/api/settings', null, 2000))?.status === 200 && args.reset) {
        console.log(t('cli.data.oldApp'));
        return 2;
    }
    const response = appUp ? await request('GET', '/api/data', null, 5000) : null;
    const inv = appUp ? response?.json : inventory();
    if ((appUp && response?.status !== 200) || !Array.isArray(inv?.items)) {
        console.log(t('cli.data.inventoryFailed'));
        return 2;
    }
    if (!args.reset) {
        const st = storageSnapshot();
        if (args.json)
            console.log(JSON.stringify({ ...inv, storage: st, via: appUp ? 'app' : 'cli' }, null, 2));
        else {
            print(inv);
            console.log('');
            printStorage(st);
            console.log('\n' + t(appUp ? 'cli.data.hintApp' : 'cli.data.hintCli'));
        }
        return 0;
    }
    if (!args.yes) {
        print(inv);
        console.log('\n' + t('cli.data.confirm'));
        return 1;
    }
    const opts = { claudePlugin: !!args['claude-plugin'], devLeftover: !!args['dev-leftover'] };
    const resp = appUp ? (await request('POST', '/api/data/reset', { confirm: 'reset', ...opts }, 120000))?.json : null;
    const results = appUp ? resp?.results : await resetLocal(opts);
    if (!results) {
        console.log(t('cli.data.noReply'));
        return 2;
    }
    if (args.json)
        console.log(JSON.stringify({ via: appUp ? 'app' : 'cli', results }, null, 2));
    else {
        for (const r of results)
            console.log(`${r.ok ? '✓' : '✗'} ${r.detail}`);
        const stopped = results.some(r => r.id === 'stopped');
        if (!stopped)
            console.log(appUp ? (resp?.quitting === false ? t('cli.data.notQuit') : t('cli.data.quitting')) : t('cli.data.done'));
    }
    return results.every(r => r.ok) ? 0 : 1;
}
