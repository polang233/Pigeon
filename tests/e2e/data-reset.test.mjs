// 设置 → 数据：在临时 HOME 里先造出数据（起应用、开两个 Codex 开关、跑几次假 Codex），
// 列清单 → 清理 → 应用退出 → 逐项检查文件 → 再启动，和全新用户一样；用户自己的 config.toml、hooks.json 一个字不少。
// 要先构建应用：cd mac && swift build。端口 47460 起，不碰真的应用和用户数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, until, PIGEON } from '../../plugin/tests/helpers.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = process.env.PIGEON_TEST_BIN || path.join(ROOT, 'mac', '.build', 'debug', 'Pigeon');
const skip = fs.existsSync(BIN) ? false : '没有 mac/.build/debug/Pigeon，先 cd mac && swift build';
// 每次起应用前向系统要一个空闲端口（固定的端口号会撞上本机开着的别的服务，比如演示页、假后端）
const freePort = () => new Promise((resolve, reject) => { const srv = net.createServer(); srv.unref(); srv.on('error', reject); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port === 47321 ? freePort() : port)); }); });

const USER_TOML = `# 我自己的 Codex 配置
model = "gpt-6.2-sol"

[mcp_servers.other]
command = "other-mcp"
`;
const USER_HOOKS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/my-stop-hook' }] }] } };

function setup() {
  const e = makeEnv();
  const env = { ...e.env, HOME: e.root, CFFIXED_USER_HOME:e.root, PIGEON_HEADLESS: '1', PIGEON_WEB_ROOT: path.join(ROOT, 'web'), PIGEON_PLUGIN_ROOT: path.join(ROOT, 'plugin') };
  // 和真用户一样：数据在 HOME/.config/pigeon（老用户在 HOME/.pigeon），设置在 HOME/Library/Application Support/Pigeon
  for (const k of ['PIGEON_HOME', 'PIGEON_SETTINGS_FILE', 'PIGEON_APP_RUNNING', 'CLAUDE_CODE_SESSION_ID', 'MAGPIE_PORT', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME']) delete env[k];
  fs.writeFileSync(path.join(e.codexHome, 'config.toml'), USER_TOML);
  fs.writeFileSync(path.join(e.codexHome, 'hooks.json'), JSON.stringify(USER_HOOKS, null, 2));
  return { e, env };
}

async function start(env) {
  const port = await freePort();
  const penv = { ...env, PIGEON_PORT: String(port), MAGPIE_PORT:'1' };
  const child = spawn(BIN, [], { env: penv, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; child.stderr.on('data', d => (err += d));
  const exited = new Promise(r => child.once('exit', code => r(code)));
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  await until(async () => { try { return child.exitCode === null && err.includes(base + '/') && (await fetch(base + '/api/settings')).ok; } catch { return false; } }, 15000, 100)
    .catch(() => { child.kill(); throw new Error('应用没起来：' + err); });
  return { port, penv, call, exited, child, stop: async () => { child.kill(); await exited; } };
}

const has = p => fs.existsSync(p);

test('清理并退出：清单全、清得干净、用户自己的配置一个字不少、再开和新用户一样', { skip, timeout: 90000 }, async () => {
  const { e, env } = setup();
  const H = e.root, codex = e.codexHome;
  // macOS 可能给未打包的 Pigeon 建这个缓存。普通名称的残留仅在明确勾选后删除。
  const untouched = path.join(H, 'Library/Caches/Pigeon/keep-this');
  fs.mkdirSync(path.dirname(untouched),{recursive:true});
  fs.writeFileSync(untouched,'user data');
  let app = await start(env);
  try {
    // 造数据：开两个 Codex 开关、存设置、推派活建议、跑两次假 Codex
    assert.equal((await app.call('POST', '/api/mcp', { client: 'codex', enable: true })).status, 200);
    assert.equal((await app.call('POST', '/api/codex/hooks', { enable: true })).status, 200);
    assert.equal((await app.call('PATCH', '/api/settings', { language: 'zh-Hans', notify: { done: false } })).status, 200);
    assert.equal((await app.call('PUT', '/api/dispatch', { text: '派活建议', quota: {} })).status, 200);
    const brief = path.join(H, 'brief.md'); fs.writeFileSync(brief, '写个函数');
    for (let i = 0; i < 2; i++) {
      const r = spawnSync(process.execPath, [PIGEON, 'run', '--kind', 'code', '--title', `活${i}`, '--cwd', H, '--brief-file', brief], { env: app.penv, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    assert.ok(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8').includes('[mcp_servers.pigeon]'));
    assert.ok(has(path.join(H, '.config', 'pigeon', 'pigeon-mcp')) && has(path.join(H, '.config', 'pigeon', 'codex-hook.sh')));
    assert.equal(has(path.join(H, '.pigeon')), false, '新用户不该再有 ~/.pigeon');
    assert.ok(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8').includes(path.join(H, '.config', 'pigeon', 'pigeon-mcp')));
    assert.ok(has(path.join(H, 'Library/Application Support/Pigeon/settings.json')));

    // 列清单
    const inv = (await app.call('GET', '/api/data')).json;
    assert.equal(inv.testHome, true);
    const by = Object.fromEntries(inv.items.map(i => [i.id, i]));
    for (const id of ['data', 'settings', 'mcp-codex', 'codex-hooks', 'changes']) assert.equal(by[id].exists, true, id);
    assert.equal(by['data-custom'], undefined, '默认目录不因 /private 路径别名重复计入清理项');
    assert.equal(by.changes.count, 2, '开 MCP、开事件回调各记了一笔');
    assert.match(by.data.detail, /派活记录 2 份/);
    assert.equal(by.login.action, 'manual', '测试环境不动登录项');
    assert.equal(by.images.action, 'keep');
    assert.ok(by['claude-plugin'].commands.length === 2);
    // 清单里可能含尚未建立的子目录。核实每个可删除项的父目录确实在同一临时 HOME 内。
    const insideHome = p => {
      if (!path.isAbsolute(p)) return false;
      let parent = path.dirname(p);
      while (!fs.existsSync(parent) && parent !== '/') parent = path.dirname(parent);
      const relative = path.relative(fs.realpathSync(H), fs.realpathSync(parent));
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('../');
    };
    for (const it of inv.items) for (const p of it.paths)
      if (!['manual','keep'].includes(it.action)) assert.ok(insideHome(p), `${it.id} 的路径不在 HOME 里：${p}`);

    // 没带确认的请求不做
    assert.equal((await app.call('POST', '/api/data/reset', {})).status, 400);
    assert.ok(has(path.join(H, '.config', 'pigeon')));

    // 清理并退出
    const r = await app.call('POST', '/api/data/reset', { confirm: 'reset' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.quitting, true);
    assert.ok(r.json.results.every(x => x.ok), JSON.stringify(r.json.results));
    const code = await Promise.race([app.exited, new Promise(res => setTimeout(() => res('timeout'), 10000))]);
    assert.notEqual(code, 'timeout', '应用应该自己退出');
    assert.equal(code, 0, '应该正常退出（崩溃时退出码是 null）');
    // 退出后的小脚本再扫一遍
    await until(() => !has(path.join(H, '.config', 'pigeon')) && !has(path.join(H, 'Library/Application Support/Pigeon')), 8000, 100);
    assert.equal(has(path.join(H, '.pigeon')), false);

    assert.equal(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8'), USER_TOML, 'config.toml 回到用户原来的样子');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(codex, 'hooks.json'), 'utf8')), USER_HOOKS, 'hooks.json 里用户的 hook 原样');
    assert.equal(has(path.join(codex, 'config.toml.pigeon-bak')), false);

    // 再启动：和全新用户一样
    app = await start(env);
    assert.deepEqual((await app.call('GET', '/api/settings')).json, {});
    assert.equal((await app.call('GET', '/api/codex/hooks')).json.installed, false);
    assert.equal((await app.call('GET', '/api/mcp')).json.clients.codex.installed, false);
    const again = (await app.call('GET', '/api/data')).json;
    const optional = again.items.find(it=>it.id==='devleftover');
    assert.equal(optional?.optional,true);
    assert.equal(optional.on,false);
    assert.equal(fs.readFileSync(untouched,'utf8'),'user data');
    for (const it of again.items) if (['delete','strip','unregister'].includes(it.action) &&
      !['data','devleftover'].includes(it.id)) assert.equal(it.exists, false, it.id);
    assert.equal((await app.call('GET', '/api/notes')).json.notes.length, 0);

    // 应用开着时命令行把清理交给应用，应用清完退出
    const cli = spawnSync(process.execPath, [PIGEON, 'data', '--reset', '--yes', '--json'], { env: app.penv, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.equal(JSON.parse(cli.stdout).via, 'app');
    const code2 = await Promise.race([app.exited, new Promise(res => setTimeout(() => res('timeout'), 10000))]);
    assert.notEqual(code2, 'timeout');
    assert.equal(code2, 0);
  } finally {
    try { app.child.kill(); } catch {}
    e.cleanup();
  }
});

test('应用：有一处配置去不掉就整个停下，什么都不删、不退出', { skip, timeout: 60000 }, async () => {
  const { e, env } = setup();
  fs.writeFileSync(path.join(e.codexHome, 'config.toml'), '[mcp_servers]\npigeon = { command = "x" }\n');
  const app = await start(env);
  try {
    assert.equal((await app.call('PATCH', '/api/settings', { notify: { done: false } })).status, 200);
    const r = await app.call('POST', '/api/data/reset', { confirm: 'reset' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.quitting, false);
    assert.ok(r.json.results.some(x => x.id === 'stopped' && !x.ok));
    await new Promise(res => setTimeout(res, 1500));
    assert.equal((await app.call('GET', '/api/settings')).status, 200, '应用应该还开着');
    assert.ok(fs.existsSync(path.join(e.root, 'Library/Application Support/Pigeon/settings.json')), '设置不该被删');
  } finally { await app.stop(); e.cleanup(); }
});

// 老用户：数据和入口脚本都在 ~/.pigeon，Codex 的配置和 hook 都指着那儿。应用一启动就迁到 ~/.config/pigeon，
// 旧位置只留两个转发脚本和跳转标记；清单里两处都列得出来，清理完两处都没了。
test('老用户：应用启动时把 ~/.pigeon 迁到 ~/.config/pigeon，配置跟着改，清理时旧位置留下的也清掉', { skip, timeout: 90000 }, async () => {
  const { e, env } = setup();
  const H = e.root, codex = e.codexHome;
  const L = path.join(H, '.pigeon'), N = path.join(H, '.config', 'pigeon');
  const w = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, mode ? { mode } : undefined); };
  w(path.join(L, '.pigeon-data'), '{"version":1}\n');
  w(path.join(L, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000001', state: 'home', kind: 'new' }] }));
  w(path.join(L, 'runs', 'pg-1.meta.json'), JSON.stringify({ id: 'pg-1', files: [] }));
  w(path.join(L, 'pigeon-mcp'), '#!/bin/sh\necho mcp-ok "$@"\n', 0o755);
  w(path.join(L, 'codex-hook.sh'), '#!/bin/sh\necho hook-ok\n', 0o755);
  const toml = `${USER_TOML}\n[mcp_servers.pigeon]\ncommand = "${path.join(L, 'pigeon-mcp')}"   # Pigeon 的入口\nargs = ["--client", "codex", "--place", "config"]\n`;
  fs.writeFileSync(path.join(codex, 'config.toml'), toml);
  const hooks = { hooks: { Stop: [...USER_HOOKS.hooks.Stop, { hooks: [{ type: 'command', command: `"${path.join(L, 'codex-hook.sh')}"` }] }] } };
  fs.writeFileSync(path.join(codex, 'hooks.json'), JSON.stringify(hooks, null, 2));

  const app = await start(env);
  try {
    // 应用起来的时候已经迁完了：数据在新位置，旧位置只剩转发脚本和跳转标记
    assert.ok(has(path.join(N, 'journal.json')) && has(path.join(N, 'runs', 'pg-1.meta.json')), '数据应该搬到 ~/.config/pigeon');
    assert.deepEqual(fs.readdirSync(L).sort(), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    for (const name of ['pigeon-mcp', 'codex-hook.sh']) {
      assert.match(fs.readFileSync(path.join(L, name), 'utf8'), /pigeon-forward-stub/);
      assert.ok(fs.readFileSync(path.join(L, name), 'utf8').includes(path.join(N, name)));
    }
    const out = spawnSync(path.join(L, 'pigeon-mcp'), ['x'], { encoding: 'utf8' });
    assert.equal(out.stdout.trim(), 'mcp-ok x', '旧位置的入口还能用：转到新位置');
    // 别的应用的配置：只改了 Pigeon 那一项里的路径，注释和别的内容原样
    assert.equal(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8'), toml.replace(path.join(L, 'pigeon-mcp'), path.join(N, 'pigeon-mcp')));
    const after = JSON.parse(fs.readFileSync(path.join(codex, 'hooks.json'), 'utf8'));
    assert.deepEqual(after.hooks.Stop, [...USER_HOOKS.hooks.Stop, { hooks: [{ type: 'command', command: `"${path.join(N, 'codex-hook.sh')}"` }] }]);
    assert.equal((await app.call('GET', '/api/notes')).json.notes.length, 1, '应用读的是新位置的记录');
    assert.equal((await app.call('GET', '/api/codex/hooks')).json.installed, true);

    // 清单：新位置的数据、旧位置留下的转发脚本各一项
    const inv = (await app.call('GET', '/api/data')).json;
    const by = Object.fromEntries(inv.items.map(i => [i.id, i]));
    assert.deepEqual(by.data.paths.map(p => fs.realpathSync(p)), [fs.realpathSync(N)]);
    assert.equal(by['legacy-entry'].exists, true);
    assert.deepEqual(by['legacy-entry'].paths.map(p => path.basename(p)).sort(), ['.pigeon-moved', 'codex-hook.sh', 'pigeon-mcp']);
    assert.equal(by['data-legacy'], undefined);
    assert.ok(by.changes.count >= 2, '改 config.toml、hooks.json 各记了一笔');

    const r = await app.call('POST', '/api/data/reset', { confirm: 'reset' });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.results.every(x => x.ok), JSON.stringify(r.json.results));
    const code = await Promise.race([app.exited, new Promise(res => setTimeout(() => res('timeout'), 10000))]);
    assert.equal(code, 0);
    await until(() => !has(N) && !has(L) && !has(path.join(H, 'Library/Application Support/Pigeon')), 8000, 100);
    assert.equal(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8').trim(), USER_TOML.trim(), 'config.toml 里只剩用户自己的');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(codex, 'hooks.json'), 'utf8')), USER_HOOKS);
  } finally {
    try { app.child.kill(); } catch {}
    e.cleanup();
  }
});
