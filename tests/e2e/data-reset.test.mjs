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
const BIN = path.join(ROOT, 'mac', '.build', 'debug', 'Pigeon');
const skip = fs.existsSync(BIN) ? false : '没有 mac/.build/debug/Pigeon，先 cd mac && swift build';
// 每次起应用前向系统要一个空闲端口（固定的端口号会撞上本机开着的别的服务，比如演示页、假后端）
const freePort = () => new Promise((resolve, reject) => { const srv = net.createServer(); srv.unref(); srv.on('error', reject); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

const USER_TOML = `# 我自己的 Codex 配置
model = "gpt-6.2-sol"

[mcp_servers.other]
command = "other-mcp"
`;
const USER_HOOKS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/my-stop-hook' }] }] } };

function setup() {
  const e = makeEnv();
  const env = { ...e.env, HOME: e.root, PIGEON_HEADLESS: '1', PIGEON_WEB_ROOT: path.join(ROOT, 'web'), PIGEON_PLUGIN_ROOT: path.join(ROOT, 'plugin') };
  // 和真用户一样：数据在 HOME/.pigeon，设置在 HOME/Library/Application Support/Pigeon
  for (const k of ['PIGEON_HOME', 'PIGEON_SETTINGS_FILE', 'PIGEON_APP_RUNNING', 'CLAUDE_CODE_SESSION_ID', 'MAGPIE_PORT', 'CLAUDE_CONFIG_DIR']) delete env[k];
  fs.writeFileSync(path.join(e.codexHome, 'config.toml'), USER_TOML);
  fs.writeFileSync(path.join(e.codexHome, 'hooks.json'), JSON.stringify(USER_HOOKS, null, 2));
  return { e, env };
}

async function start(env) {
  const port = await freePort();
  const penv = { ...env, PIGEON_PORT: String(port) };
  const child = spawn(BIN, [], { env: penv, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; child.stderr.on('data', d => (err += d));
  const exited = new Promise(r => child.once('exit', code => r(code)));
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  await until(async () => { try { return (await fetch(base + '/api/settings')).ok; } catch { return false; } }, 15000, 100)
    .catch(() => { child.kill(); throw new Error('应用没起来：' + err); });
  return { port, penv, call, exited, child, stop: async () => { child.kill(); await exited; } };
}

const has = p => fs.existsSync(p);

test('清理并退出：清单全、清得干净、用户自己的配置一个字不少、再开和新用户一样', { skip, timeout: 90000 }, async () => {
  const { e, env } = setup();
  const H = e.root, codex = e.codexHome;
  let app = await start(env);
  try {
    // 造数据：开两个 Codex 开关、存设置、推派活建议、跑两次假 Codex
    assert.equal((await app.call('POST', '/api/mcp', { client: 'codex', enable: true })).status, 200);
    assert.equal((await app.call('POST', '/api/codex/hooks', { enable: true })).status, 200);
    assert.equal((await app.call('PATCH', '/api/settings', { notify: { done: false } })).status, 200);
    assert.equal((await app.call('PUT', '/api/dispatch', { text: '派活建议', quota: {} })).status, 200);
    const brief = path.join(H, 'brief.md'); fs.writeFileSync(brief, '写个函数');
    for (let i = 0; i < 2; i++) {
      const r = spawnSync(process.execPath, [PIGEON, 'run', '--kind', 'code', '--title', `活${i}`, '--cwd', H, '--brief-file', brief], { env: app.penv, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    assert.ok(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8').includes('[mcp_servers.pigeon]'));
    assert.ok(has(path.join(H, '.pigeon', 'pigeon-mcp')) && has(path.join(H, '.pigeon', 'codex-hook.sh')));
    assert.ok(has(path.join(H, 'Library/Application Support/Pigeon/settings.json')));

    // 列清单
    const inv = (await app.call('GET', '/api/data')).json;
    assert.equal(inv.testHome, true);
    const by = Object.fromEntries(inv.items.map(i => [i.id, i]));
    for (const id of ['data', 'settings', 'mcp-codex', 'codex-hooks', 'changes']) assert.equal(by[id].exists, true, id);
    assert.equal(by.changes.count, 2, '开 MCP、开事件回调各记了一笔');
    assert.match(by.data.detail, /派活记录 2 份/);
    assert.equal(by.login.action, 'manual', '测试环境不动登录项');
    assert.equal(by.images.action, 'keep');
    assert.ok(by['claude-plugin'].commands.length === 2);
    for (const it of inv.items) for (const p of it.paths) if (it.action !== 'manual' && it.action !== 'keep') assert.ok(p.startsWith(H) || p.startsWith('/private' + H), `${it.id} 的路径不在 HOME 里：${p}`);

    // 没带确认的请求不做
    assert.equal((await app.call('POST', '/api/data/reset', {})).status, 400);
    assert.ok(has(path.join(H, '.pigeon')));

    // 清理并退出
    const r = await app.call('POST', '/api/data/reset', { confirm: 'reset' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.quitting, true);
    assert.ok(r.json.results.every(x => x.ok), JSON.stringify(r.json.results));
    const code = await Promise.race([app.exited, new Promise(res => setTimeout(() => res('timeout'), 10000))]);
    assert.notEqual(code, 'timeout', '应用应该自己退出');
    assert.equal(code, 0, '应该正常退出（崩溃时退出码是 null）');
    // 退出后的小脚本再扫一遍
    await until(() => !has(path.join(H, '.pigeon')) && !has(path.join(H, 'Library/Application Support/Pigeon')), 8000, 100);

    assert.equal(fs.readFileSync(path.join(codex, 'config.toml'), 'utf8'), USER_TOML, 'config.toml 回到用户原来的样子');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(codex, 'hooks.json'), 'utf8')), USER_HOOKS, 'hooks.json 里用户的 hook 原样');
    assert.equal(has(path.join(codex, 'config.toml.pigeon-bak')), false);

    // 再启动：和全新用户一样
    app = await start(env);
    assert.deepEqual((await app.call('GET', '/api/settings')).json, {});
    assert.equal((await app.call('GET', '/api/codex/hooks')).json.installed, false);
    assert.equal((await app.call('GET', '/api/mcp')).json.clients.codex.installed, false);
    const again = (await app.call('GET', '/api/data')).json;
    for (const it of again.items) if (['delete', 'strip', 'unregister'].includes(it.action) && it.id !== 'data') assert.equal(it.exists, false, it.id);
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
