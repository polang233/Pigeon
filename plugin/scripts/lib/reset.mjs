// pigeon data：列出 Pigeon（应用加插件）在这台 Mac 上留下的东西；加 --reset --yes 才真的清理。
// 应用开着时交给应用做（它会顺带取消登录项、清网页数据，然后退出）；应用打不开时命令行自己清能清的那部分。
// 和应用的 mac/Sources/Pigeon/DataReset.swift 是同一张清单，改一边要改另一边。
// 规矩：所有路径从 HOME 推出来，只处理写死的这几样；别人的配置只去掉我们加的那一段。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { request, pigeonDir, codexHome, journalFile, runsDir } from './common.mjs';
import { CATALOG, expand } from './catalog.mjs';
import { placeStatus, remove } from './connect.mjs';
import { changesDir } from './ledger.mjs';

const BUNDLE = 'dev.polang.pigeon';
const home = () => process.env.HOME || os.homedir();
const lib = rel => path.join(home(), 'Library', rel);
const realHome = () => { try { return path.resolve(os.userInfo().homedir) === path.resolve(home()); } catch { return false; } };
const exists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

export const paths = () => {
  const h = home(), codex = codexHome();
  return {
    pigeon: path.join(h, '.pigeon'),
    settings: lib('Application Support/Pigeon'),
    prefs: lib(`Preferences/${BUNDLE}.plist`),
    web: [lib(`WebKit/${BUNDLE}`), lib(`Caches/${BUNDLE}`), lib(`HTTPStorages/${BUNDLE}`), lib(`HTTPStorages/${BUNDLE}.binarycookies`), lib(`Saved Application State/${BUNDLE}.savedState`)],
    dev: [lib('WebKit/Pigeon'), lib('Caches/Pigeon')],
    toml: path.join(codex, 'config.toml'),
    hooks: path.join(codex, 'hooks.json'),
    hookScript: path.join(h, '.pigeon', 'codex-hook.sh'),
    gemini: path.join(h, '.gemini/config/mcp_config.json'),
    cursor: path.join(h, '.cursor/mcp.json'),
    claude: process.env.CLAUDE_CONFIG_DIR || path.join(h, '.claude'),
  };
};

// 只删 HOME 里面的；HOME 自己和外面的一律不删
// 两边都换成真实路径再比（临时目录 /var 其实是 /private/var）；目标自己是链接时只删链接，不跟过去
const realDir = p => {
  let head = path.resolve(p); const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(head), ...tail); } catch {}
    const up = path.dirname(head); if (up === head) return path.resolve(p);
    tail.unshift(path.basename(head)); head = up;
  }
};
export function deletable(p) {
  const h = realDir(home()), r = path.join(realDir(path.dirname(path.resolve(p))), path.basename(p));
  return r !== h && r.startsWith(h + path.sep);
}

// PIGEON_HOME 改到别处时（测试）：名字里带 pigeon、里面真有 Pigeon 的文件、不是 HOME 或它的上级、不是根，才当作我们的
export function customDirOk() {
  const d = path.resolve(pigeonDir()), h = path.resolve(home());
  if (d === path.resolve(paths().pigeon) || d === '/' || d === h || h.startsWith(d + path.sep)) return false;
  return /pigeon/i.test(path.basename(d)) && ['journal.json', 'lofts.json', 'dispatch.json', 'runs'].some(n => exists(path.join(d, n)));
}

function measure(p) {
  let size = 0, files = 0;
  const walk = q => {
    let st; try { st = fs.lstatSync(q); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(q)) walk(path.join(q, n)); }
    else { size += st.size; files++; }
  };
  walk(p);
  return { size, files };
}
const countIn = (dir, suffix = '') => { try { return fs.readdirSync(dir).filter(n => !suffix || n.endsWith(suffix)).length; } catch { return 0; } };
const backupOf = f => { let r = f; try { r = fs.realpathSync(f); } catch {} return r + '.pigeon-bak'; };

const isOurHook = (h, script) => typeof h?.command === 'string' && h.command.includes(script);
function hooksInstalled(P) {
  const root = readJson(P.hooks)?.hooks || {};
  return Object.values(root).some(groups => Array.isArray(groups) && groups.some(g => (g?.hooks || []).some(h => isOurHook(h, P.hookScript))));
}

/* ---------- Claude Code ---------- */
export function claudeCLI() {
  for (const d of (process.env.PATH || '').split(':').filter(Boolean).concat([path.join(home(), '.local/bin'), path.join(home(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'])) {
    const p = path.join(d, 'claude');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  const base = lib('Application Support/Claude/claude-code');
  let vers = []; try { vers = fs.readdirSync(base); } catch {}
  vers.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const v of vers) {
    let subs = []; try { subs = fs.readdirSync(path.join(base, v)); } catch {}
    for (const s of subs) {
      const p = path.join(base, v, s, 'claude.app/Contents/MacOS/claude');
      try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
    }
  }
  return '';
}
const claudeInstalled = P => /"pigeon(@|")/.test((() => { try { return fs.readFileSync(path.join(P.claude, 'plugins/installed_plugins.json'), 'utf8'); } catch { return ''; } })());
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
      if (!st.present && !st.other && !['codex', 'antigravity', 'cursor'].includes(f.id)) continue;
      out.push({ id: files.length === 1 ? `mcp-${f.id}` : `mcp-${f.id}-${p.id}`, group: 'others', title: `${p.label}里的 Pigeon MCP`, paths: [expand(p.file)], action: 'strip',
        exists: !!st.present || !!st.other, detail: st.error || (p.kind === 'toml' ? '只去掉 [mcp_servers.pigeon] 一段' : `只去掉 ${p.container.join('.')}.pigeon 一项`) });
    }
  }
  return out;
}
export const legacyBackups = () => [...CATALOG.flatMap(f => f.places.filter(p => p.file).map(p => expand(p.file))), paths().hooks].map(backupOf);

/* ---------- 清单 ---------- */
export function inventory() {
  const P = paths(), items = [];
  const dirs = [P.pigeon]; if (path.resolve(pigeonDir()) !== path.resolve(P.pigeon)) dirs.push(pigeonDir());
  dirs.forEach((d, i) => {
    const m = measure(d), notes = readJson(path.join(d, 'journal.json'))?.notes?.length || 0;
    const parts = [notes && `消息记录 ${notes} 条`, countIn(path.join(d, 'runs'), '.meta.json') && `派活记录 ${countIn(path.join(d, 'runs'), '.meta.json')} 份`,
      countIn(path.join(d, 'bodies')) && `消息原文 ${countIn(path.join(d, 'bodies'))} 份`, countIn(path.join(d, 'answers')) && `回信 ${countIn(path.join(d, 'answers'))} 份`,
      exists(path.join(d, 'pigeon-mcp')) && 'MCP 入口脚本', exists(path.join(d, 'codex-hook.sh')) && 'Codex 事件转发脚本'].filter(Boolean);
    const safe = i === 0 || customDirOk();
    items.push({ id: i ? 'data-custom' : 'data', group: 'ours', title: i ? 'Pigeon 的数据目录（PIGEON_HOME）' : 'Pigeon 的数据目录', paths: [d],
      action: safe ? 'delete' : 'manual', exists: exists(d), size: m.size, count: m.files, detail: safe ? parts.join('、') : '名字里没有 pigeon，不自动删' });
  });
  const sm = measure(P.settings);
  items.push({ id: 'settings', group: 'ours', title: '应用设置', paths: [P.settings], action: 'delete', exists: exists(P.settings), size: sm.size, count: sm.files });
  const ledger = countIn(changesDir(), '.json');
  items.push({ id: 'changes', group: 'ours', title: 'Pigeon 改过的文件的台账', paths: [changesDir()], action: 'delete', exists: exists(changesDir()), count: ledger,
    detail: ledger ? `${ledger} 笔改动和改之前的原文（在数据目录里，跟着一起删；要先还原哪一笔，先在“接入 → 改过的文件”里还原）` : '' });
  const baks = legacyBackups().filter(exists);
  items.push({ id: 'backups', group: 'ours', title: '配置文件的旧备份（.pigeon-bak）', paths: baks, action: 'delete', exists: baks.length > 0, count: baks.length, detail: baks.length ? '0.5.0 之前留在别人目录里的，下次打开接入页时会挪进台账' : '' });
  for (const it of mcpItems()) items.push(it);
  items.push({ id: 'codex-hooks', group: 'others', title: 'Codex 的事件回调', paths: [P.hooks], action: 'strip', exists: hooksInstalled(P), detail: '只去掉指向 Pigeon 转发脚本的条目' });
  items.push({ id: 'login', group: 'system', title: '登录时自动打开', action: 'manual', exists: true, detail: '命令行取消不了：打开 Pigeon 用“设置 → 数据”清理，或到 系统设置 → 通用 → 登录项 里去掉 Pigeon' });
  items.push({ id: 'prefs', group: 'system', title: '应用偏好', paths: [P.prefs], action: 'delete', exists: exists(P.prefs) });
  const web = P.web.filter(exists);
  items.push({ id: 'webdata', group: 'system', title: '网页数据和缓存', paths: web, action: 'delete', exists: web.length > 0, size: web.reduce((n, p) => n + measure(p).size, 0) });
  const dev = P.dev.filter(exists);
  if (dev.length) items.push({ id: 'devleftover', group: 'system', title: '从源码直接运行留下的网页数据（名字普通，要加 --dev-leftover 才删）', paths: dev, action: 'delete', exists: true, optional: true, on: false });
  // 派活生成的图：不动
  const dirsOfImages = new Map();
  for (const n of (() => { try { return fs.readdirSync(runsDir()); } catch { return []; } })().filter(n => n.endsWith('.meta.json'))) {
    for (const f of readJson(path.join(runsDir(), n))?.files || []) { const d = path.dirname(f); dirsOfImages.set(d, (dirsOfImages.get(d) || 0) + 1); }
  }
  items.push({ id: 'images', group: 'keep', title: '派活生成的图（在各个项目里，默认 assets/generated/），是你的成果，不会删', paths: [...dirsOfImages.keys()].sort(), action: 'keep', exists: true, count: [...dirsOfImages.values()].reduce((a, b) => a + b, 0) });
  const cli = claudeCLI(), inst = claudeInstalled(P);
  items.push({ id: 'claude-plugin', group: 'manual', title: 'Claude Code 里的 Pigeon 插件（你自己装的，应用从没往 ~/.claude 写过东西）', paths: [path.join(P.claude, 'plugins')], action: 'manual', exists: inst,
    optional: inst && !!cli, on: false, commands: CLAUDE_CMDS.map(a => 'claude ' + a.join(' ')), detail: inst && cli ? '加 --claude-plugin 让 Pigeon 用 Claude Code 的官方命令替你卸' : '' });
  items.push({ id: 'notify', group: 'manual', title: '通知授权：系统设置 → 通知 → Pigeon', action: 'manual', exists: true });
  items.push({ id: 'threads', group: 'manual', title: '在 Codex、DeepSeek Harness、Antigravity 里开的对话（含中继站对话）：要在那些应用里归档或删除', action: 'manual', exists: true });
  items.push({ id: 'app', group: 'manual', title: 'Pigeon 应用本身：不用了就把它拖进废纸篓', paths: ['/Applications/Pigeon.app'], action: 'manual', exists: true });
  return { home: home(), testHome: !realHome(), items };
}

/* ---------- 清理（应用没开时） ---------- */
export async function resetLocal({ claudePlugin = false, devLeftover = false } = {}) {
  const P = paths(), out = [];
  const note = (id, ok, detail) => out.push({ id, ok, detail });
  // 别人的配置：只去掉我们那一项（和接入页的“移除”同一套，照样记台账；台账随后跟着数据目录一起删）
  for (const it of mcpItems().filter(x => x.exists)) {
    const [, fam] = it.id.split('-');
    const r = await remove(fam, { keepAdded: true, dropShell: true });
    const bad = (r.results || []).filter(x => !x.ok);
    note(it.id, !bad.length, bad.length ? bad.map(x => x.error).join('；') : `去掉了 ${it.paths[0]} 里的 pigeon`);
  }
  try {
    if (hooksInstalled(P)) {
      const top = readJson(P.hooks); const hooks = top.hooks;
      for (const ev of Object.keys(hooks)) {
        if (!Array.isArray(hooks[ev])) continue;
        const groups = hooks[ev].map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !isOurHook(h, P.hookScript)) })).filter(g => g.hooks.length);
        if (groups.length) hooks[ev] = groups; else delete hooks[ev];
      }
      if (!Object.keys(hooks).length) delete top.hooks;
      if (!Object.keys(top).length && deletable(P.hooks)) fs.rmSync(P.hooks);
      else fs.writeFileSync(P.hooks, JSON.stringify(top, null, 2) + '\n');
      note('codex-hooks', true, `去掉了 ${P.hooks} 里 Pigeon 的条目`);
    }
  } catch (e) { note('codex-hooks', false, String(e.message || e)); }

  // 有一处没去掉就整个停下：什么都不删（删了那份配置会指着不存在的文件，那个应用每次都报错）
  if (out.some(r => !r.ok)) {
    note('stopped', false, '上面这处没能自动去掉，所以这次什么都没删。照提示手动删掉那一段，再跑一次 pigeon data --reset --yes');
    return out;
  }
  // 去掉后只剩空壳的 JSON 配置（多半是 Pigeon 新建的）：删掉，和没装过一样
  for (const f of [P.gemini, P.cursor]) {
    const j = readJson(f);
    if (j && deletable(f) && (Object.keys(j).length === 0 || (Object.keys(j).length === 1 && j.mcpServers && !Object.keys(j.mcpServers).length))) fs.rmSync(f);
  }

  // 停掉还在跑的 pigeon 后台进程（只认命令行里有 pigeon.mjs 的）
  const pids = new Set();
  try { for (const n of fs.readdirSync(path.join(pigeonDir(), 'running'))) { const p = Number(n.split('.')[0]); if (p > 1) pids.add(p); } } catch {}
  for (const n of readJson(journalFile())?.notes || []) {
    if (!['asking', 'queued', 'flying', 'delivered'].includes(n.state)) continue;
    for (const k of ['watcher', 'asker']) if (Number(n.track?.[k]) > 1) pids.add(Number(n.track[k]));
  }
  let stopped = 0;
  for (const p of pids) {
    if (p === process.pid) continue;
    const cmd = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(p)], { encoding: 'utf8' }).stdout || '';
    if (cmd.includes('pigeon.mjs')) { try { process.kill(p, 'SIGTERM'); stopped++; } catch {} }
  }
  if (stopped) note('busy', true, `停掉了 ${stopped} 个还在跑的 Pigeon 后台进程`);

  // Claude Code 插件：勾了才做，用它自己的命令
  if (claudePlugin && claudeInstalled(P)) {
    const cli = claudeCLI();
    if (!cli) note('claude-plugin', false, '没找到 claude 命令行，请在 Claude Code 里用 /plugin 卸掉');
    else {
      const env = { ...process.env, HOME: home() };
      const r = CLAUDE_CMDS.map(a => spawnSync(cli, a, { env, encoding: 'utf8', timeout: 60000 }));
      const ok = r[0].status === 0 && !claudeInstalled(P);
      note('claude-plugin', ok, ok ? '用 Claude Code 的命令卸掉了插件' : `卸插件失败：${(r[0].stderr || r[0].stdout || '').trim().slice(0, 200)}`);
    }
  }

  // 我们自己的文件
  const del = [P.pigeon, P.settings, P.prefs, ...P.web, ...legacyBackups()];
  if (devLeftover) del.push(...P.dev);
  if (customDirOk()) del.push(pigeonDir());
  if (realHome()) spawnSync('/usr/bin/defaults', ['delete', BUNDLE], { stdio: 'ignore' });
  for (const p of del) {
    if (!exists(p)) continue;
    if (!deletable(p) && !(p === pigeonDir() && customDirOk())) { note('delete', false, `${p} 不在 HOME 里，没删`); continue; }
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { note('delete', false, `删 ${p} 失败：${e.message}`); }
  }
  note('files', true, '删掉了 Pigeon 的数据目录、设置、偏好、网页数据和配置备份');
  return out;
}

/* ---------- 命令 ---------- */
const ACTION = { delete: '删掉', strip: '只去掉我们加的那一段', unregister: '取消', keep: '不会动', manual: '要你自己处理', auto: '退出后自动放开' };
const fmtSize = n => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function print(inv) {
  const lines = [`Pigeon 在这台 Mac 上留下的东西（HOME=${inv.home}${inv.testHome ? '，测试环境' : ''}）：`];
  for (const it of inv.items) {
    if (!it.exists && it.action !== 'keep' && it.action !== 'manual') { lines.push(`- [没有] ${it.title}`); continue; }
    const extra = [it.size ? fmtSize(it.size) : '', it.count ? `${it.count} 个` : '', it.detail || ''].filter(Boolean).join('，');
    lines.push(`- [${ACTION[it.action] || it.action}] ${it.title}${extra ? `（${extra}）` : ''}`);
    for (const p of it.paths || []) lines.push(`    ${p}`);
    for (const c of it.commands || []) lines.push(`    $ ${c}`);
  }
  console.log(lines.join('\n'));
}

export async function dataCmd(args) {
  const appUp = !!(await request('GET', '/api/data', null, 3000))?.json?.items;
  // 应用开着但没有这个接口（旧版）：命令行清了，应用退出时又会把设置、窗口位置写回去，登录项也去不掉
  if (!appUp && (await request('GET', '/api/settings', null, 2000))?.status === 200 && args.reset) {
    console.log('Pigeon 应用开着，但这一版的应用不会清理。先退出 Pigeon（菜单栏图标 → 退出），再跑一次 pigeon data --reset --yes。');
    return 2;
  }
  const inv = appUp ? (await request('GET', '/api/data', null, 5000)).json : inventory();
  if (!args.reset) {
    if (args.json) console.log(JSON.stringify({ ...inv, via: appUp ? 'app' : 'cli' }, null, 2));
    else { print(inv); console.log(`\n要清理就加 --reset --yes${appUp ? '（应用开着：交给应用清，清完它会退出）' : '（应用没开：命令行清能清的那部分）'}。`); }
    return 0;
  }
  if (!args.yes) { print(inv); console.log('\n上面标“删掉”“只去掉”的会被处理。确认要清理，再加 --yes。'); return 1; }
  const opts = { claudePlugin: !!args['claude-plugin'], devLeftover: !!args['dev-leftover'] };
  const resp = appUp ? (await request('POST', '/api/data/reset', { confirm: 'reset', ...opts }, 120000))?.json : null;
  const results = appUp ? resp?.results : await resetLocal(opts);
  if (!results) { console.log('应用没回话，清理可能没做完。退出 Pigeon 后再跑一次 pigeon data --reset --yes。'); return 2; }
  if (args.json) console.log(JSON.stringify({ via: appUp ? 'app' : 'cli', results }, null, 2));
  else {
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.detail}`);
    const stopped = results.some(r => r.id === 'stopped');
    if (!stopped) console.log(appUp ? (resp?.quitting === false ? '应用没有退出。' : '应用正在退出，退出后会再扫一遍。') : '清理完了。登录项、通知授权这些命令行动不了的，见上面的清单。');
  }
  return results.every(r => r.ok) ? 0 : 1;
}
