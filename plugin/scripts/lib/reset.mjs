// pigeon data：列出 Pigeon（应用加插件）在这台 Mac 上留下的东西；加 --reset --yes 才真的清理。
// 应用开着时交给应用做（它会顺带取消登录项、清网页数据，然后退出）；应用打不开时命令行自己清能清的那部分。
// 和应用的 mac/Sources/Pigeon/DataReset.swift 是同一张清单，改一边要改另一边。
// 规矩：所有路径从 HOME 推出来，只处理写死的这几样；别人的配置只去掉我们加的那一段。
import { t, setLang, SOURCE } from './i18n.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { request, pigeonDir, codexHome, journalFile, runsDir } from './common.mjs';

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

/* ---------- Codex 的 config.toml：只认表头，和 MCPInstall.swift 同一套规则 ---------- */
function readDotted(s) {
  let i = 0; const keys = [];
  const ws = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
  for (;;) {
    ws();
    const c = s[i];
    if (c == null) return null;
    if (c === '"' || c === "'") {
      i++; let k = '', closed = false;
      while (i < s.length) {
        const ch = s[i++];
        if (ch === c) { closed = true; break; }
        if (c === '"' && ch === '\\') { if (i >= s.length) return null; k += s[i++]; continue; }
        k += ch;
      }
      if (!closed) return null;
      keys.push(k);
    } else {
      let k = '';
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) k += s[i++];
      if (!k) return null;
      keys.push(k);
    }
    ws();
    if (s[i] !== '.') return { keys, rest: s.slice(i) };
    i++;
  }
}
export function tomlHeader(line) {
  let s = line.trim();
  if (!s.startsWith('[')) return null;
  const dbl = s.startsWith('[[');
  const r = readDotted(s.slice(dbl ? 2 : 1));
  if (!r || r.rest[0] !== ']') return null;
  let rest = r.rest.slice(1);
  if (dbl) { if (rest[0] !== ']') return null; rest = rest.slice(1); }
  rest = rest.trim();
  return rest === '' || rest.startsWith('#') ? r.keys : null;
}
const assignKeys = line => { const r = readDotted(line.trim()); return r && r.rest[0] === '=' ? r.keys : null; };
function tomlLines(text) {
  const out = []; let table = [], inB = false, inL = false;
  for (const raw of text.split('\n')) {
    const was = inB || inL;
    if (!inL && (raw.split('"""').length - 1) % 2 === 1) inB = !inB;
    if (!inB && (raw.split("'''").length - 1) % 2 === 1) inL = !inL;
    const header = was ? null : tomlHeader(raw);
    if (header) table = header;
    out.push({ text: raw, header, table });
  }
  return out;
}
const isPigeonTable = k => k.length >= 2 && k[0] === 'mcp_servers' && k[1] === 'pigeon';
export function scanCodex(text) {
  let tables = 0, other = false;
  for (const l of tomlLines(text)) {
    if (l.header) { if (l.header.length === 2 && isPigeonTable(l.header)) tables++; continue; }
    if (isPigeonTable(l.table)) continue;
    const k = assignKeys(l.text);
    if (k && isPigeonTable([...l.table, ...k])) other = true;
  }
  return { tables, other };
}
export function stripCodex(text) {
  const out = []; let skip = false;
  for (const l of tomlLines(text)) {
    if (l.header) { skip = isPigeonTable(l.header); if (skip) continue; }
    if (!skip) out.push(l.text);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.length ? out.join('\n') + '\n' : '';
}

/* ---------- 写别人的文件：跟着链接写到原文件，权限照旧，写前存一份备份（和应用一样） ---------- */
function safeWrite(file, text) {
  let target = file; try { target = fs.realpathSync(file); } catch {}
  let mode = null; try { mode = fs.statSync(target).mode & 0o777; } catch {}
  try { fs.copyFileSync(target, target + '.pigeon-bak'); } catch {}
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  if (mode != null) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

const tomlInstalled = p => { try { const s = scanCodex(fs.readFileSync(p, 'utf8')); return s.tables > 0 || s.other; } catch { return false; } };
const jsonInstalled = p => !!readJson(p)?.mcpServers?.pigeon;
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

/* ---------- 清单 ---------- */
export function inventory() {
  const P = paths(), items = [];
  const dirs = [P.pigeon]; if (path.resolve(pigeonDir()) !== path.resolve(P.pigeon)) dirs.push(pigeonDir());
  dirs.forEach((d, i) => {
    const m = measure(d), notes = readJson(path.join(d, 'journal.json'))?.notes?.length || 0;
    const parts = [notes && t('data.count.journal', { n: notes }), countIn(path.join(d, 'runs'), '.meta.json') && t('data.count.runs', { n: countIn(path.join(d, 'runs'), '.meta.json') }),
      countIn(path.join(d, 'bodies')) && t('data.count.bodies', { n: countIn(path.join(d, 'bodies')) }), countIn(path.join(d, 'answers')) && t('data.count.answers', { n: countIn(path.join(d, 'answers')) }),
      exists(path.join(d, 'pigeon-mcp')) && t('data.count.mcp'), exists(path.join(d, 'codex-hook.sh')) && t('data.count.hook')].filter(Boolean);
    const safe = i === 0 || customDirOk();
    items.push({ id: i ? 'data-custom' : 'data', group: 'ours', title: i ? t('data.item.dataCustom') : t('data.item.data'), paths: [d],
      action: safe ? 'delete' : 'manual', exists: exists(d), size: m.size, count: m.files, detail: safe ? parts.join(t('common.listSep')) : t('cli.data.unsafe') });
  });
  const sm = measure(P.settings);
  items.push({ id: 'settings', group: 'ours', title: t('data.item.settings'), paths: [P.settings], action: 'delete', exists: exists(P.settings), size: sm.size, count: sm.files });
  const baks = [P.toml, P.gemini, P.cursor].map(backupOf).filter(exists);
  items.push({ id: 'backups', group: 'ours', title: t('cli.data.backups'), paths: baks, action: 'delete', exists: baks.length > 0, count: baks.length });
  items.push({ id: 'mcp-codex', group: 'others', title: t('data.item.mcp', { name: 'Codex' }), paths: [P.toml], action: 'strip', exists: tomlInstalled(P.toml), detail: t('cli.data.mcpCodex') });
  items.push({ id: 'mcp-antigravity', group: 'others', title: t('data.item.mcp', { name: 'Antigravity' }), paths: [P.gemini], action: 'strip', exists: jsonInstalled(P.gemini), detail: t('cli.data.mcpJson') });
  items.push({ id: 'mcp-cursor', group: 'others', title: t('data.item.mcp', { name: 'Cursor' }), paths: [P.cursor], action: 'strip', exists: jsonInstalled(P.cursor), detail: t('cli.data.mcpJson') });
  items.push({ id: 'codex-hooks', group: 'others', title: t('data.item.hooks'), paths: [P.hooks], action: 'strip', exists: hooksInstalled(P), detail: t('cli.data.hooks') });
  items.push({ id: 'login', group: 'system', title: t('data.item.login'), action: 'manual', exists: true, detail: t('cli.data.login') });
  items.push({ id: 'prefs', group: 'system', title: t('data.item.prefs'), paths: [P.prefs], action: 'delete', exists: exists(P.prefs) });
  const web = P.web.filter(exists);
  items.push({ id: 'webdata', group: 'system', title: t('data.item.webdata'), paths: web, action: 'delete', exists: web.length > 0, size: web.reduce((n, p) => n + measure(p).size, 0) });
  const dev = P.dev.filter(exists);
  if (dev.length) items.push({ id: 'devleftover', group: 'system', title: t('cli.data.devleftover'), paths: dev, action: 'delete', exists: true, optional: true, on: false });
  // 派活生成的图：不动
  const dirsOfImages = new Map();
  for (const n of (() => { try { return fs.readdirSync(runsDir()); } catch { return []; } })().filter(n => n.endsWith('.meta.json'))) {
    for (const f of readJson(path.join(runsDir(), n))?.files || []) { const d = path.dirname(f); dirsOfImages.set(d, (dirsOfImages.get(d) || 0) + 1); }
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
export function resetLocal({ claudePlugin = false, devLeftover = false } = {}) {
  const P = paths(), out = [];
  const note = (id, ok, detail) => out.push({ id, ok, detail });
  // 别人的配置：只去掉我们那一段
  try {
    if (tomlInstalled(P.toml)) {
      const text = fs.readFileSync(P.toml, 'utf8');
      if (scanCodex(text).other) note('mcp-codex', false, t('cli.done.tomlOther', { path: P.toml }));
      else { const next = stripCodex(text); if (next.trim()) safeWrite(P.toml, next); else if (deletable(P.toml)) fs.rmSync(P.toml); note('mcp-codex', true, t('cli.done.toml', { path: P.toml })); }
    }
  } catch (e) { note('mcp-codex', false, String(e.message || e)); }
  for (const [id, f] of [['mcp-antigravity', P.gemini], ['mcp-cursor', P.cursor]]) {
    try {
      if (!jsonInstalled(f)) continue;
      const root = readJson(f); delete root.mcpServers.pigeon;
      safeWrite(f, JSON.stringify(root, null, 2) + '\n');
      note(id, true, t('data.done.mcp', { path: f }));
    } catch (e) { note(id, false, String(e.message || e)); }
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
      note('codex-hooks', true, t('data.done.hooks', { path: P.hooks }));
    }
  } catch (e) { note('codex-hooks', false, String(e.message || e)); }

  // 有一处没去掉就整个停下：什么都不删（删了那份配置会指着不存在的文件，那个应用每次都报错）
  if (out.some(r => !r.ok)) {
    note('stopped', false, t('cli.done.stopped'));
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
  if (stopped) note('busy', true, t('data.done.busy', { n: stopped }));

  // Claude Code 插件：勾了才做，用它自己的命令
  if (claudePlugin && claudeInstalled(P)) {
    const cli = claudeCLI();
    if (!cli) note('claude-plugin', false, t('cli.done.noClaude'));
    else {
      const env = { ...process.env, HOME: home() };
      const r = CLAUDE_CMDS.map(a => spawnSync(cli, a, { env, encoding: 'utf8', timeout: 60000 }));
      const ok = r[0].status === 0 && !claudeInstalled(P);
      note('claude-plugin', ok, ok ? t('cli.done.claude') : t('data.done.claudeFailed', { error: (r[0].stderr || r[0].stdout || '').trim().slice(0, 200) }));
    }
  }

  // 我们自己的文件
  const del = [P.pigeon, P.settings, P.prefs, ...P.web, ...[P.toml, P.gemini, P.cursor].map(backupOf)];
  if (devLeftover) del.push(...P.dev);
  if (customDirOk()) del.push(pigeonDir());
  if (realHome()) spawnSync('/usr/bin/defaults', ['delete', BUNDLE], { stdio: 'ignore' });
  for (const p of del) {
    if (!exists(p)) continue;
    if (!deletable(p) && !(p === pigeonDir() && customDirOk())) { note('delete', false, t('cli.done.notHome', { path: p })); continue; }
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { note('delete', false, t('data.done.deleteFailed', { path: p, error: e.message })); }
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
    if (!it.exists && it.action !== 'keep' && it.action !== 'manual') { lines.push(`- [${t('cli.data.none')}] ${it.title}`); continue; }
    const extra = [it.size ? fmtSize(it.size) : '', it.count ? t('cli.data.count', { n: it.count }) : '', it.detail || ''].filter(Boolean).join(t('cli.sep'));
    lines.push(`- [${ACTION(it.action)}] ${it.title}${extra ? t('cli.data.extra', { extra }) : ''}`);
    for (const p of it.paths || []) lines.push(`    ${p}`);
    for (const c of it.commands || []) lines.push(`    $ ${c}`);
  }
  console.log(lines.join('\n'));
}

export async function dataCmd(args) {
  // 给脚本用的 --json 不跟着语言走，清单里的字总是简体
  if (args.json) setLang(SOURCE);
  const appUp = !!(await request('GET', '/api/data', null, 3000))?.json?.items;
  // 应用开着但没有这个接口（旧版）：命令行清了，应用退出时又会把设置、窗口位置写回去，登录项也去不掉
  if (!appUp && (await request('GET', '/api/settings', null, 2000))?.status === 200 && args.reset) {
    console.log(t('cli.data.oldApp'));
    return 2;
  }
  const inv = appUp ? (await request('GET', '/api/data', null, 5000)).json : inventory();
  if (!args.reset) {
    if (args.json) console.log(JSON.stringify({ ...inv, via: appUp ? 'app' : 'cli' }, null, 2));
    else { print(inv); console.log('\n' + t(appUp ? 'cli.data.hintApp' : 'cli.data.hintCli')); }
    return 0;
  }
  if (!args.yes) { print(inv); console.log('\n' + t('cli.data.confirm')); return 1; }
  const opts = { claudePlugin: !!args['claude-plugin'], devLeftover: !!args['dev-leftover'] };
  const resp = appUp ? (await request('POST', '/api/data/reset', { confirm: 'reset', ...opts }, 120000))?.json : null;
  const results = appUp ? resp?.results : resetLocal(opts);
  if (!results) { console.log(t('cli.data.noReply')); return 2; }
  if (args.json) console.log(JSON.stringify({ via: appUp ? 'app' : 'cli', results }, null, 2));
  else {
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.detail}`);
    const stopped = results.some(r => r.id === 'stopped');
    if (!stopped) console.log(appUp ? (resp?.quitting === false ? t('cli.data.notQuit') : t('cli.data.quitting')) : t('cli.data.done'));
  }
  return results.every(r => r.ok) ? 0 : 1;
}
