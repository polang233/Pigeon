// 默认目录从 ~/.pigeon 迁到 ~/.config/pigeon（或 $XDG_CONFIG_HOME/pigeon）：用哪个目录、第一次运行自动迁、哪些情况不迁、
// 别的应用配置里的路径怎么改、旧位置留下什么、被打断后怎么收拾。全部在临时 HOME 里跑，不碰真实目录和端口 47321。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { makeEnv, PIGEON } from './helpers.mjs';

const storageUrl = new URL('../scripts/lib/storage.mjs', import.meta.url).href;
const commonUrl = new URL('../scripts/lib/common.mjs', import.meta.url).href;

const STUB = target => `#!/bin/sh\n# pigeon-forward-stub\nexec '${target}' "$@"\n`;
const w = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, mode ? { mode } : undefined); return f; };
const ls = d => { try { return fs.readdirSync(d).sort(); } catch { return null; } };
const read = f => fs.readFileSync(f, 'utf8');

// 临时 HOME：不设 PIGEON_HOME（和真用户一样靠 HOME 推目录），设置文件、CODEX_HOME、假的 codex 都在临时目录里
function makeHome({ settings } = {}) {
  const e = makeEnv({ settings });
  const home = e.root;
  const env = { ...e.env, PIGEON_HOME: '' };
  const legacy = path.join(home, '.pigeon'), target = path.join(home, '.config', 'pigeon');
  const files = {
    toml: path.join(e.codexHome, 'config.toml'),
    hooks: path.join(e.codexHome, 'hooks.json'),
    cursor: path.join(home, '.cursor', 'mcp.json'),
    gemini: path.join(home, '.gemini', 'config', 'mcp_config.json'),
  };
  const run = (args, extraEnv = {}) => {
    const r = spawnSync(process.execPath, [PIGEON, ...args], { encoding: 'utf8', env: { ...env, ...extraEnv } });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const inline = (code, extraEnv = {}) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('error', reject);
    p.on('close', c => resolve({ code: c, stdout, stderr }));
  });
  return { e, home, env, legacy, target, files, run, inline, cleanup: e.cleanup };
}

// 老用户的样子：数据和入口脚本都在 ~/.pigeon，Codex、Cursor、Antigravity 的配置和 Codex 的 hooks 都指着那儿
function seedLegacy(h, { note = { band: 'b-0000000001', state: 'home', kind: 'new' } } = {}) {
  const L = h.legacy;
  w(path.join(L, '.pigeon-data'), '{"version":1}\n');
  w(path.join(L, 'journal.json'), JSON.stringify({ version: 1, notes: [note] }));
  w(path.join(L, 'bodies', 'b-0000000001.md'), '正文');
  w(path.join(L, 'runs', 'pg-1.meta.json'), JSON.stringify({ id: 'pg-1', files: [] }));
  w(path.join(L, 'pigeon-mcp'), '#!/bin/sh\necho mcp-ok "$@"\n', 0o755);
  w(path.join(L, 'codex-hook.sh'), '#!/bin/sh\necho hook-ok\n', 0o755);
  w(path.join(L, 'dsh-mcp.patch.yml'), `- insert:\n    - id: mcp-pigeon\n      config:\n        command: '${path.join(L, 'pigeon-mcp')}'\n`);
  const mcp = path.join(L, 'pigeon-mcp'), hook = path.join(L, 'codex-hook.sh');
  const toml = `# 我的 Codex 配置\nmodel = "gpt-6.2-sol"   # 别动\n\n[mcp_servers.pigeon]\ncommand = "${mcp}"   # Pigeon 的入口\nargs = ["--client", "codex", "--place", "config"]\nstartup_timeout_sec = 20\n\n[mcp_servers.pigeon.env]\nFOO = "bar"\n\n[mcp_servers.other]\ncommand = "${mcp}"\n`;
  const cursor = `{\n  // 我自己的注释\n  "theme": "dark",\n  "mcpServers": {\n    "mine": { "command": "${mcp}" },\n    "pigeon": { "command": "${mcp}", "args": ["--client", "cursor", "--place", "config"], "env": { "A": "1" } }\n  }\n}\n`;
  const gemini = JSON.stringify({ mcpServers: { pigeon: { command: '~/.pigeon/pigeon-mcp', args: ['--client', 'antigravity', '--place', 'config'] } } }, null, 2) + '\n';
  const hooks = JSON.stringify({ note: '我自己的', hooks: {
    Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/my-stop-hook' }] }, { hooks: [{ type: 'command', command: `"${hook}"` }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: `"${hook}"` }] }],
  } }, null, 2) + '\n';
  w(h.files.toml, toml); w(h.files.cursor, cursor); w(h.files.gemini, gemini); w(h.files.hooks, hooks);
  return { mcp, hook, toml, cursor, gemini, hooks };
}

const snapshot = h => { const r = h.run(['data', 'storage', '--json']); return { ...r, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() }; };

test('默认目录用哪个：PIGEON_HOME > 设置里的 storage.dataDir > 默认（$XDG_CONFIG_HOME/pigeon，没设是 ~/.config/pigeon）', () => {
  const h = makeHome();
  try {
    let s = snapshot(h).json;
    assert.equal(s.dataDir, h.target);
    assert.equal(s.dataDirDisplay, '~/.config/pigeon');
    assert.equal(s.entryDirDisplay, '~/.config/pigeon');
    assert.equal(s.wrapper, '~/.config/pigeon/pigeon-mcp');
    assert.equal(s.hookScript, '~/.config/pigeon/codex-hook.sh');
    assert.equal(s.dshPatch, '~/.config/pigeon/dsh-mcp.patch.yml');
    assert.equal(fs.existsSync(h.legacy), false, '新用户不该再出现 ~/.pigeon');

    // XDG_CONFIG_HOME 设了（绝对路径）就用它；相对路径不认
    const xdg = path.join(h.home, 'xdg');
    s = JSON.parse(h.run(['data', 'storage', '--json'], { XDG_CONFIG_HOME: xdg }).stdout);
    assert.equal(s.dataDir, path.join(xdg, 'pigeon'));
    assert.equal(s.wrapper, '~/xdg/pigeon/pigeon-mcp');
    s = JSON.parse(h.run(['data', 'storage', '--json'], { XDG_CONFIG_HOME: 'relative/dir' }).stdout);
    assert.equal(s.dataDir, h.target);

    // 设置里指了数据目录：数据去那儿，入口脚本还在默认目录
    const custom = path.join(h.home, 'my-data');
    fs.writeFileSync(h.e.settingsFile, JSON.stringify({ storage: { dataDir: custom } }));
    s = snapshot(h).json;
    assert.equal(s.dataDir, custom);
    assert.equal(s.wrapper, '~/.config/pigeon/pigeon-mcp');
    s = JSON.parse(h.run(['data', 'storage', '--json'], { XDG_CONFIG_HOME: xdg }).stdout);
    assert.equal(s.dataDir, custom);
    assert.equal(s.wrapper, '~/xdg/pigeon/pigeon-mcp');

    // PIGEON_HOME 压过一切：数据和入口都在它那儿
    const envDir = path.join(h.home, 'env-home');
    s = JSON.parse(h.run(['data', 'storage', '--json'], { PIGEON_HOME: envDir, XDG_CONFIG_HOME: xdg }).stdout);
    assert.equal(s.dataDir, envDir);
    assert.equal(s.envOverride, true);
    assert.equal(s.wrapper, '~/env-home/pigeon-mcp');
  } finally { h.cleanup(); }
});

test('老用户第一次跑任何 pigeon 命令：数据和入口迁到 ~/.config/pigeon，别的应用的配置只换那一个路径，旧位置只留两个转发脚本和跳转标记', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    const newMcp = path.join(h.target, 'pigeon-mcp'), newHook = path.join(h.target, 'codex-hook.sh');
    const first = snapshot(h);
    assert.equal(first.code, 0, first.stderr);
    // --json 的标准输出不能被那句话弄脏：整段就是一个 JSON
    assert.ok(first.json, first.stdout);
    assert.equal(first.json.dataDir, h.target);
    assert.equal(first.json.wrapper, '~/.config/pigeon/pigeon-mcp');
    assert.equal(first.json.legacyPathRefs, undefined);
    assert.equal(first.json.legacyDirRemaining, undefined);
    assert.equal(first.json.legacyPending, undefined);
    // 标准错误里说一次：迁了、改了哪些配置
    assert.equal(first.stderr.match(/默认目录从 ~\/\.pigeon 迁到了 ~\/\.config\/pigeon（搬了 3 个文件）/g)?.length, 1, first.stderr);
    assert.match(first.stderr, /这些配置里的入口路径已经改到新位置/);

    // 数据都过去了
    assert.deepEqual(JSON.parse(read(path.join(h.target, 'journal.json'))).notes.map(n => n.band), ['b-0000000001']);
    assert.equal(read(path.join(h.target, 'bodies', 'b-0000000001.md')), '正文');
    assert.ok(fs.existsSync(path.join(h.target, 'runs', 'pg-1.meta.json')));
    assert.ok(fs.existsSync(path.join(h.target, '.pigeon-data')));
    // 入口脚本原样到了新位置，能执行
    assert.equal(read(newMcp), '#!/bin/sh\necho mcp-ok "$@"\n');
    assert.equal(fs.statSync(newMcp).mode & 0o777, 0o755);
    assert.equal(read(newHook), '#!/bin/sh\necho hook-ok\n');

    // 旧位置：只有两个转发脚本和跳转标记，别的一样不留（DSH 的补丁也不留，下次起 DSH 在新位置重写）
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.equal(read(o.mcp), STUB(newMcp));
    assert.equal(read(o.hook), STUB(newHook));
    assert.equal(fs.statSync(o.mcp).mode & 0o777, 0o755);
    assert.equal(JSON.parse(read(path.join(h.legacy, '.pigeon-moved'))).to, h.target);
    // 转发脚本只做一件事：exec 新位置的同名脚本，参数原样带过去
    const viaStub = spawnSync(o.mcp, ['--client', 'x y', "it's"], { encoding: 'utf8' });
    assert.equal(viaStub.stdout, "mcp-ok --client x y it's\n");
    assert.equal(spawnSync(o.hook, [], { encoding: 'utf8' }).stdout, 'hook-ok\n');

    // 别的应用的配置：只换 Pigeon 自己那一项里的路径，注释、格式、别的项（哪怕写着同一个旧路径）一个字不动
    assert.equal(read(h.files.toml), o.toml.replace(`[mcp_servers.pigeon]\ncommand = "${o.mcp}"`, `[mcp_servers.pigeon]\ncommand = "${newMcp}"`));
    assert.match(read(h.files.toml), new RegExp(`\\[mcp_servers\\.other\\]\\ncommand = "${o.mcp.replace(/[.]/g, '\\.')}"`), '别人的那一项不动');
    assert.equal(read(h.files.cursor), o.cursor.replace(`"pigeon": { "command": "${o.mcp}"`, `"pigeon": { "command": "${newMcp}"`));
    assert.equal(JSON.parse(read(h.files.gemini)).mcpServers.pigeon.command, newMcp, '写成 ~/.pigeon/… 的也认');
    assert.equal(read(h.files.hooks), o.hooks.replaceAll(o.hook, newHook));
    assert.ok(read(h.files.hooks).includes('/usr/local/bin/my-stop-hook'));

    // 每一处改动都记了台账（在新的数据目录里），能看对比
    const changes = JSON.parse(h.run(['changes', 'list', '--json']).stdout).changes;
    const mig = changes.filter(c => c.op === 'migrate');
    assert.deepEqual(mig.map(c => c.file).sort(), [h.files.cursor, h.files.gemini, h.files.hooks, h.files.toml].map(f => f.replace(h.home, '~')).sort());
    assert.ok(mig.every(c => /默认目录从 ~\/\.pigeon 迁到 ~\/\.config\/pigeon/.test(c.why)));
    assert.equal(ls(path.join(h.target, 'changes')).filter(n => n.endsWith('.json')).length, 4);

    // 第二次：什么都不做，也不再说
    const second = snapshot(h);
    assert.equal(second.stderr, '');
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.equal(JSON.parse(h.run(['changes', 'list', '--json']).stdout).changes.length, changes.length);
    assert.match(h.run(['data', 'migrate-default']).stdout, /没有要迁的，默认目录是 ~\/\.config\/pigeon/);

    // pigeon data 的清单里列着旧位置留下的那三样，清理时一起删
    const inv = JSON.parse(h.run(['data', '--json']).stdout);
    const by = Object.fromEntries(inv.items.map(i => [i.id, i]));
    assert.deepEqual(by.data.paths, [h.target]);
    assert.deepEqual(by['legacy-entry'].paths, [o.mcp, o.hook, path.join(h.legacy, '.pigeon-moved')]);
    assert.equal(by['legacy-entry'].action, 'delete');
    assert.equal(by['data-legacy'], undefined);
  } finally { h.cleanup(); }
});

test('还原台账里迁移那一笔：只把那一个路径换回去；之后 pigeon data、pigeon doctor 提示还有配置指着旧位置，pigeon data fix-paths 改回新位置', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    const newMcp = path.join(h.target, 'pigeon-mcp');
    assert.equal(snapshot(h).code, 0);
    const idOf = file => JSON.parse(h.run(['changes', 'list', '--json']).stdout).changes.find(c => c.op === 'migrate' && c.file === file.replace(h.home, '~')).id;

    // 文件后来没动过：整份换回改之前的样子，一个字节不差
    let r = h.run(['changes', 'restore', idOf(h.files.toml), '--json']);
    assert.equal(JSON.parse(r.stdout).ok, true, r.stdout + r.stderr);
    assert.equal(read(h.files.toml), o.toml);

    // 文件后来你自己又改过：只把 Pigeon 那一项的路径换回去，你加的留着
    const cursorId = idOf(h.files.cursor);
    fs.writeFileSync(h.files.cursor, read(h.files.cursor).replace('"theme": "dark"', '"theme": "light"'));
    r = h.run(['changes', 'restore', cursorId, '--json']);
    assert.equal(JSON.parse(r.stdout).how, 'surgical', r.stdout);
    assert.equal(read(h.files.cursor), o.cursor.replace('"theme": "dark"', '"theme": "light"'));

    // 你把那一项改成别的了：不动
    const geminiId = idOf(h.files.gemini);
    const mine = read(h.files.gemini).replace(newMcp, '/opt/mine/pigeon-mcp');
    fs.writeFileSync(h.files.gemini, mine);
    r = h.run(['changes', 'restore', geminiId, '--json']);
    assert.equal(JSON.parse(r.stdout).how, 'nothing', r.stdout);
    assert.equal(read(h.files.gemini), mine);

    // 还原后这两份配置又指着旧位置：靠转发脚本照样能用，各处给出提示和修法
    assert.equal(spawnSync(o.mcp, ['x'], { encoding: 'utf8' }).stdout, 'mcp-ok x\n');
    const s = snapshot(h).json;
    assert.deepEqual(s.legacyPathRefs.map(x => x.file).sort(), ['~/.cursor/mcp.json', h.files.toml.replace(h.home, '~')].sort());
    const hint = /还指着旧位置的入口脚本：.*跑 pigeon data fix-paths 把它们改到 ~\/\.config\/pigeon/;
    assert.match(h.run(['data', 'storage']).stdout, hint);
    assert.match(h.run(['data']).stdout, hint);
    const doc = h.run(['doctor']);
    assert.match(doc.stdout, /^数据目录：~\/\.config\/pigeon$/m);
    assert.match(doc.stdout, hint);

    r = h.run(['data', 'fix-paths', '--json']);
    const fixed = JSON.parse(r.stdout);
    assert.equal(fixed.ok, true, r.stdout);
    assert.deepEqual(fixed.updated.map(x => x.file).sort(), ['~/.cursor/mcp.json', h.files.toml.replace(h.home, '~')].sort());
    assert.equal(read(h.files.toml), o.toml.replace(`[mcp_servers.pigeon]\ncommand = "${o.mcp}"`, `[mcp_servers.pigeon]\ncommand = "${newMcp}"`));
    assert.equal(snapshot(h).json.legacyPathRefs, undefined);
    assert.match(h.run(['data', 'fix-paths']).stdout, /没有配置指着旧位置/);
    assert.doesNotMatch(h.run(['doctor']).stdout, /旧位置/);
  } finally { h.cleanup(); }
});

test('顺序：先在新位置写好入口脚本 → 搬数据 → 改别人的配置 → 旧入口换成转发脚本；任何一步都没有配置指着不存在的文件', async () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    const code = `
      import fs from 'node:fs'; import path from 'node:path';
      const { autoMigrateDefaultDir } = await import(${JSON.stringify(storageUrl)});
      const legacy = ${JSON.stringify(h.legacy)}, target = ${JSON.stringify(h.target)}, toml = ${JSON.stringify(h.files.toml)};
      const look = at => {
        const cmd = /\\[mcp_servers\\.pigeon\\]\\ncommand = "([^"]+)"/.exec(fs.readFileSync(toml, 'utf8'))[1];
        const stub = f => { try { return fs.readFileSync(f, 'utf8').includes('pigeon-forward-stub'); } catch { return null; } };
        return { at, cmdExists: fs.existsSync(cmd), cmdNew: cmd.startsWith(target), newEntries: fs.existsSync(path.join(target, 'pigeon-mcp')) && fs.existsSync(path.join(target, 'codex-hook.sh')),
          legacyStub: stub(path.join(legacy, 'pigeon-mcp')), dataMoved: fs.existsSync(path.join(target, 'journal.json')) };
      };
      const seen = []; let last = '';
      const r = await autoMigrateDefaultDir({ quiet: true,
        moveFile: (src, dst) => { seen.push(look('file')); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.renameSync(src, dst); },
        onProgress: p => { if (p.phase !== last) { last = p.phase; seen.push(look(p.phase)); } } });
      console.log(JSON.stringify({ r, seen }));`;
    const out = await h.inline(code);
    assert.equal(out.code, 0, out.stderr);
    const { r, seen } = JSON.parse(out.stdout);
    assert.equal(r.status, 'migrated');
    assert.equal(r.moved, 3);
    assert.deepEqual([...new Set(seen.map(x => x.at))], ['preparing', 'moving', 'file', 'updating_configs', 'writing_stubs', 'committed']);
    assert.ok(seen.every(x => x.cmdExists), '配置里写的入口脚本从头到尾都存在');
    // 搬第一个数据文件之前，新位置的入口脚本已经写好
    assert.ok(seen.filter(x => x.at === 'file' || x.at === 'moving').every(x => x.newEntries && !x.cmdNew && x.legacyStub === false));
    // 改配置那一步开始时：数据搬完了，配置还指着旧位置，旧入口还是真的
    assert.deepEqual(seen.find(x => x.at === 'updating_configs'), { at: 'updating_configs', cmdExists: true, cmdNew: false, newEntries: true, legacyStub: false, dataMoved: true });
    // 换转发脚本那一步开始时：配置已经指着新位置，旧入口这时才换
    assert.deepEqual(seen.find(x => x.at === 'writing_stubs'), { at: 'writing_stubs', cmdExists: true, cmdNew: true, newEntries: true, legacyStub: false, dataMoved: true });
    assert.equal(seen.at(-1).legacyStub, true);
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
  } finally { h.cleanup(); }
});

test('搬到一半出错：整个退回去（数据搬回、新位置写的入口脚本和新建的目录都删掉、配置没动），命令不失败，下次再迁', async () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    const before = { legacy: ls(h.legacy), toml: read(h.files.toml), hooks: read(h.files.hooks) };
    const code = `
      import fs from 'node:fs'; import path from 'node:path';
      const { autoMigrateDefaultDir } = await import(${JSON.stringify(storageUrl)});
      let n = 0;
      const r = await autoMigrateDefaultDir({ moveFile: (src, dst) => { if (++n === 2) throw new Error('磁盘满了'); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.renameSync(src, dst); } });
      console.log(JSON.stringify(r));`;
    const out = await h.inline(code);
    assert.equal(out.code, 0, out.stderr);
    const r = JSON.parse(out.stdout);
    assert.equal(r.status, 'deferred');
    assert.match(out.stderr, /没能把默认目录从 ~\/\.pigeon 迁到 ~\/\.config\/pigeon（.*磁盘满了.*），先照旧用 ~\/\.pigeon，下次再试/);
    assert.deepEqual(ls(h.legacy), before.legacy, '旧目录和迁之前一样');
    assert.equal(read(o.mcp), '#!/bin/sh\necho mcp-ok "$@"\n');
    assert.equal(fs.existsSync(h.target), false, '新目录是这次新建的，退回时删掉');
    assert.equal(read(h.files.toml), before.toml);
    assert.equal(read(h.files.hooks), before.hooks);
    // 照旧用 ~/.pigeon；别的命令照常能跑，并且这一次就迁成了
    const next = snapshot(h);
    assert.equal(next.code, 0);
    assert.equal(next.json.dataDir, h.target);
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
  } finally { h.cleanup(); }
});

test('有活在路上：这次不迁，命令照常成功、照旧用 ~/.pigeon，标准错误里只说一次，--json 的标准输出不受影响；活结束后下次自动迁', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h, { note: { band: 'b-00000000aa', state: 'flying', kind: 'new', preview: '还在跑' } });
    const before = { legacy: ls(h.legacy), toml: read(h.files.toml) };
    const r = snapshot(h);
    assert.equal(r.code, 0);
    assert.ok(r.json, '标准输出还是干净的 JSON：' + r.stdout);
    assert.equal(r.json.dataDir, h.legacy);
    assert.equal(r.json.dataDirDisplay, '~/.pigeon');
    assert.equal(r.json.wrapper, '~/.pigeon/pigeon-mcp');
    assert.deepEqual(r.json.legacyPending, { dir: h.legacy, display: '~/.pigeon', targetDir: h.target, targetDisplay: '~/.config/pigeon' });
    assert.equal(r.stderr.match(/没能把默认目录从 ~\/\.pigeon 迁到 ~\/\.config\/pigeon（还有 1 件活在路上），先照旧用 ~\/\.pigeon，下次再试。/g)?.length, 1, r.stderr);
    assert.equal(r.stderr.trim().split('\n').length, 1, '只说这一句');
    assert.deepEqual(ls(h.legacy), before.legacy);
    assert.equal(fs.existsSync(h.target), false);
    assert.equal(read(h.files.toml), before.toml);
    // 给人看的地方也说一声
    assert.match(h.run(['data', 'storage']).stdout, /默认目录还在旧位置 ~\/\.pigeon，还没迁到 ~\/\.config\/pigeon/);
    // 别的命令照旧读写 ~/.pigeon
    const log = h.run(['log', '--json']);
    assert.equal(log.code, 0, log.stderr);
    assert.ok(log.stdout.includes('b-00000000aa'));

    // 活结束了：下一条命令自动迁
    fs.writeFileSync(path.join(h.legacy, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-00000000aa', state: 'home', kind: 'new' }] }));
    const after = snapshot(h);
    assert.equal(after.json.dataDir, h.target);
    assert.match(after.stderr, /迁到了 ~\/\.config\/pigeon/);
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
  } finally { h.cleanup(); }
});

test('设了 PIGEON_HOME：什么都不迁', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    const before = { legacy: ls(h.legacy), toml: read(h.files.toml), mcp: read(o.mcp) };
    const envDir = path.join(h.home, 'env-home');
    const r = h.run(['data', 'storage', '--json'], { PIGEON_HOME: envDir });
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    assert.equal(JSON.parse(r.stdout).dataDir, envDir);
    assert.equal(JSON.parse(h.run(['data', 'migrate-default', '--json'], { PIGEON_HOME: envDir }).stdout).reason, 'env_override');
    assert.deepEqual(ls(h.legacy), before.legacy);
    assert.equal(read(o.mcp), before.mcp);
    assert.equal(read(h.files.toml), before.toml);
    assert.equal(fs.existsSync(h.target), false);
  } finally { h.cleanup(); }
});

test('设置里的数据目录指着别处：数据一个不动，只迁入口脚本，台账记在那个数据目录里', () => {
  const h = makeHome();
  try {
    const custom = path.join(h.home, 'my-data');
    w(path.join(custom, '.pigeon-data'), '{"version":1}\n');
    w(path.join(custom, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-00000000cc', state: 'home' }] }));
    fs.writeFileSync(h.e.settingsFile, JSON.stringify({ storage: { dataDir: custom } }));
    // 旧位置：只有入口脚本和当初把数据搬去 custom 时留的跳转标记
    w(path.join(h.legacy, 'pigeon-mcp'), '#!/bin/sh\necho mcp-ok "$@"\n', 0o755);
    w(path.join(h.legacy, 'codex-hook.sh'), '#!/bin/sh\necho hook-ok\n', 0o755);
    w(path.join(h.legacy, '.pigeon-moved'), JSON.stringify({ version: 1, to: custom, at: 1 }));
    const mcp = path.join(h.legacy, 'pigeon-mcp');
    w(h.files.toml, `[mcp_servers.pigeon]\ncommand = "${mcp}"\nargs = ["--client", "codex", "--place", "config"]\n`);
    const journal = read(path.join(custom, 'journal.json'));

    const r = snapshot(h);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /Pigeon 的入口脚本从 ~\/\.pigeon 迁到了 ~\/\.config\/pigeon；数据还在你指定的数据目录里，没动/);
    assert.equal(r.json.dataDir, custom);
    assert.equal(r.json.wrapper, '~/.config/pigeon/pigeon-mcp');
    assert.equal(read(path.join(custom, 'journal.json')), journal);
    assert.deepEqual(ls(custom), ['.pigeon-data', 'changes', 'journal.json'], '数据目录里只多了台账');
    assert.deepEqual(ls(h.target), ['codex-hook.sh', 'pigeon-mcp'], '新默认目录里只有入口脚本，没有数据');
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.equal(read(mcp), STUB(path.join(h.target, 'pigeon-mcp')));
    assert.equal(JSON.parse(read(path.join(h.legacy, '.pigeon-moved'))).to, custom, '拿着旧路径找数据的进程还是被带到你指定的目录');
    assert.ok(read(h.files.toml).includes(`command = "${path.join(h.target, 'pigeon-mcp')}"`));
    assert.equal(JSON.parse(h.run(['changes', 'list', '--json']).stdout).changes.filter(c => c.op === 'migrate').length, 1);
    assert.equal(snapshot(h).stderr, '');
  } finally { h.cleanup(); }
});

test('新旧两个目录里都有东西：不合并、不删，用新的，并说明旧的还在；清单里两个都列', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    w(path.join(h.target, '.pigeon-data'), '{"version":1}\n');
    w(path.join(h.target, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-00000000dd', state: 'home' }] }));
    const before = { legacy: ls(h.legacy), journal: read(path.join(h.legacy, 'journal.json')), toml: read(h.files.toml) };
    const r = snapshot(h);
    assert.equal(r.code, 0);
    assert.equal(r.json.dataDir, h.target);
    assert.equal(r.stderr.match(/~\/\.pigeon 和 ~\/\.config\/pigeon 里都有 Pigeon 的东西。Pigeon 现在用 ~\/\.config\/pigeon，没有合并，也没有删 ~\/\.pigeon/g)?.length, 1, r.stderr);
    assert.equal(r.json.legacyDirRemaining.display, '~/.pigeon');
    assert.ok(r.json.legacyDirRemaining.items.includes('journal.json') && r.json.legacyDirRemaining.items.includes('pigeon-mcp'));
    assert.deepEqual(ls(h.legacy), before.legacy);
    assert.equal(read(path.join(h.legacy, 'journal.json')), before.journal);
    assert.equal(read(o.mcp), '#!/bin/sh\necho mcp-ok "$@"\n', '旧入口还是真的，没换成转发脚本');
    assert.equal(read(h.files.toml), before.toml, '配置没自动改');
    assert.deepEqual(JSON.parse(read(path.join(h.target, 'journal.json'))).notes.map(n => n.band), ['b-00000000dd']);
    assert.match(h.run(['data', 'storage']).stdout, /里都有 Pigeon 的东西/);
    assert.match(h.run(['doctor']).stdout, /里都有 Pigeon 的东西/);
    // 配置还指着旧位置（那儿的脚本是真的，能用）：提示里给出修法；fix-paths 只动入口，不碰数据
    assert.ok(r.json.legacyPathRefs.length >= 1);
    const fix = JSON.parse(h.run(['data', 'fix-paths', '--json']).stdout);
    assert.equal(fix.ok, true, JSON.stringify(fix));
    assert.ok(read(h.files.toml).includes(`[mcp_servers.pigeon]\ncommand = "${path.join(h.target, 'pigeon-mcp')}"`));
    assert.equal(read(path.join(h.target, 'pigeon-mcp')), '#!/bin/sh\necho mcp-ok "$@"\n');
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
    assert.equal(read(path.join(h.legacy, 'journal.json')), before.journal, '旧数据还在原地');
    // 清单：新旧两个目录都列出来
    const by = Object.fromEntries(JSON.parse(h.run(['data', '--json']).stdout).items.map(i => [i.id, i]));
    assert.deepEqual(by.data.paths, [h.target]);
    assert.deepEqual(by['data-legacy'].paths, [h.legacy]);
    assert.equal(by['data-legacy'].action, 'delete');
    assert.match(by['data-legacy'].detail, /消息记录 1 条/);
  } finally { h.cleanup(); }
});

test('迁到一半进程死了：搬数据时死的整个退回去再重迁；改配置时死的接着做完（配置、转发脚本、跳转标记都补上）', async () => {
  // 1. 搬数据途中死
  let h = makeHome();
  try {
    const o = seedLegacy(h);
    const crash = `
      import fs from 'node:fs'; import path from 'node:path';
      const { autoMigrateDefaultDir } = await import(${JSON.stringify(storageUrl)});
      let n = 0;
      await autoMigrateDefaultDir({ quiet: true, moveFile: (src, dst) => { if (++n === 2) process.exit(9); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.renameSync(src, dst); } });`;
    const out = await h.inline(crash);
    assert.equal(out.code, 9);
    assert.ok(fs.existsSync(path.join(h.legacy, '.pigeon-moving.json')), '搬家标记留在旧目录里（旧版本的进程也看得到）');
    assert.equal(JSON.parse(read(path.join(h.legacy, '.pigeon-moving.json'))).kind, 'default_migrate');
    assert.ok(fs.existsSync(path.join(h.target, 'pigeon-mcp')), '死的时候新位置已经有入口脚本');
    // 下一条命令：先把上次的收拾干净（退回去），再重新迁完
    const r = snapshot(h);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.json, r.stdout);
    assert.equal(r.json.dataDir, h.target);
    assert.equal(r.json.interruptedMove, undefined);
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.deepEqual(JSON.parse(read(path.join(h.target, 'journal.json'))).notes.map(n => n.band), ['b-0000000001']);
    assert.equal(read(path.join(h.target, 'bodies', 'b-0000000001.md')), '正文');
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
    assert.ok(read(h.files.toml).includes(`[mcp_servers.pigeon]\ncommand = "${path.join(h.target, 'pigeon-mcp')}"`));
  } finally { h.cleanup(); }

  // 2. 数据搬完、正要改配置时死
  h = makeHome();
  try {
    const o = seedLegacy(h);
    const crash = `
      const { autoMigrateDefaultDir } = await import(${JSON.stringify(storageUrl)});
      await autoMigrateDefaultDir({ quiet: true, onProgress: p => { if (p.phase === 'updating_configs') process.exit(9); } });`;
    const out = await h.inline(crash);
    assert.equal(out.code, 9);
    // 这时：数据在新目录，旧入口还是真的，配置还指着旧位置——哪份配置都没指着不存在的文件
    assert.ok(fs.existsSync(path.join(h.target, 'journal.json')));
    assert.equal(read(o.mcp), '#!/bin/sh\necho mcp-ok "$@"\n');
    assert.ok(read(h.files.toml).includes(`[mcp_servers.pigeon]\ncommand = "${o.mcp}"`));
    // 死掉的那次还没收拾之前，别的进程已经认新目录（数据在那儿），不会在旧目录里另起一份
    const dirNow = await h.inline(`const c = await import(${JSON.stringify(commonUrl)}); console.log(c.dataDirState().dir);`);
    assert.equal(dirNow.stdout.trim(), h.target);

    const r = snapshot(h);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.json, r.stdout);
    assert.match(r.stderr, /上次迁默认目录做到一半，这次接着做完了；现在用 ~\/\.config\/pigeon/);
    assert.equal(r.json.dataDir, h.target);
    assert.equal(r.json.interruptedMove, undefined);
    assert.equal(r.json.legacyPathRefs, undefined);
    assert.deepEqual(ls(h.legacy), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
    assert.equal(read(o.hook), STUB(path.join(h.target, 'codex-hook.sh')));
    assert.ok(read(h.files.toml).includes(`[mcp_servers.pigeon]\ncommand = "${path.join(h.target, 'pigeon-mcp')}"`));
    assert.equal(read(h.files.hooks), o.hooks.replaceAll(o.hook, path.join(h.target, 'codex-hook.sh')));
    assert.equal(JSON.parse(h.run(['changes', 'list', '--json']).stdout).changes.filter(c => c.op === 'migrate').length, 4, '补做的改动也记了台账');
    assert.equal(snapshot(h).stderr, '');
  } finally { h.cleanup(); }
});

test('有一份配置这次改不了：别的照常迁完，那份靠转发脚本照样能用，并提示之后怎么改', () => {
  const h = makeHome();
  try {
    const o = seedLegacy(h);
    fs.chmodSync(h.files.cursor, 0o000);
    let r;
    try { r = snapshot(h); } finally { fs.chmodSync(h.files.cursor, 0o644); }
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.dataDir, h.target);
    assert.match(r.stderr, /这些配置没改成，还指着旧位置（靠转发脚本照样能用；之后可以跑 pigeon data fix-paths 再改）：~\/\.cursor\/mcp\.json/);
    assert.equal(read(h.files.cursor), o.cursor, '没改成的那份原样');
    assert.equal(read(o.mcp), STUB(path.join(h.target, 'pigeon-mcp')));
    assert.equal(spawnSync(o.mcp, ['ok'], { encoding: 'utf8' }).stdout, 'mcp-ok ok\n');
    assert.deepEqual(snapshot(h).json.legacyPathRefs.map(x => x.file), ['~/.cursor/mcp.json']);
    assert.equal(JSON.parse(h.run(['data', 'fix-paths', '--json']).stdout).ok, true);
    assert.equal(read(h.files.cursor), o.cursor.replace(`"pigeon": { "command": "${o.mcp}"`, `"pigeon": { "command": "${path.join(h.target, 'pigeon-mcp')}"`));
  } finally { h.cleanup(); }
});

test('清理（pigeon data --reset --yes）：迁过的把旧位置留下的也删干净；没迁的旧目录整个删，配置里指着旧路径的那几项照样去掉', () => {
  // 迁过的
  let h = makeHome();
  try {
    seedLegacy(h);
    assert.equal(snapshot(h).code, 0);
    const r = h.run(['data', '--reset', '--yes']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(fs.existsSync(h.legacy), false, '~/.pigeon 里只剩转发脚本和跳转标记，删完连目录一起没了');
    assert.equal(fs.existsSync(h.target), false);
    assert.ok(fs.existsSync(path.join(h.home, '.config')), '~/.config 本身不是 Pigeon 的，不删');
    assert.ok(!read(h.files.toml).includes('[mcp_servers.pigeon]'));
    assert.ok(!read(h.files.hooks).includes('codex-hook.sh'));
    assert.ok(read(h.files.hooks).includes('/usr/local/bin/my-stop-hook'));
  } finally { h.cleanup(); }

  // 没迁的（清理不先迁移：马上都要删了，不先去动别人的配置）
  h = makeHome();
  try {
    seedLegacy(h);
    const r = h.run(['data', '--reset', '--yes']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(fs.existsSync(h.legacy), false);
    assert.equal(fs.existsSync(h.target), false, '没迁过，也没因为清理多出一个新目录');
    assert.ok(!read(h.files.toml).includes('[mcp_servers.pigeon]'));
    assert.ok(read(h.files.toml).includes('[mcp_servers.other]'));
    assert.ok(!read(h.files.hooks).includes('codex-hook.sh'));
  } finally { h.cleanup(); }

  // 旧目录里只有不认识的东西（不是 Pigeon 的数据、入口脚本或标记）：不当成 Pigeon 的，不删
  h = makeHome();
  try {
    w(path.join(h.legacy, 'notes.txt'), '我自己的');
    w(path.join(h.target, 'journal.json'), '{"version":1,"notes":[]}');
    assert.equal(h.run(['data', '--reset', '--yes']).code, 0);
    assert.equal(read(path.join(h.legacy, 'notes.txt')), '我自己的');
    assert.equal(fs.existsSync(h.target), false);
  } finally { h.cleanup(); }
});
