// 带界面启动：窗口、菜单栏、刘海都建起来，每页存一张图后自己退出。别的端到端测试只起本机服务，测不到这一段。
// 要先构建应用：cd mac && swift build。会短暂弹出窗口，数据都在临时 HOME 里。没有图形会话的机器上设 PIGEON_SKIP_GUI=1 跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv } from '../../plugin/tests/helpers.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = process.env.PIGEON_TEST_BIN || path.join(ROOT, 'mac', '.build', 'debug', 'Pigeon');
const skip = process.env.PIGEON_SKIP_GUI === '1' ? '设了 PIGEON_SKIP_GUI'
  : fs.existsSync(BIN) ? false : '没有 mac/.build/debug/Pigeon，先 cd mac && swift build';
const freePort = () => new Promise((resolve, reject) => { const srv = net.createServer(); srv.unref(); srv.on('error', reject); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port === 47321 ? freePort() : port)); }); });

test('正常打开应用不会崩，窗口各页和刘海都能画出来', { skip, timeout: 60000 }, async () => {
  const e = makeEnv(), shots = path.join(e.root, 'shots');
  const env = { ...e.env, HOME: e.root, CFFIXED_USER_HOME: e.root, MAGPIE_PORT: '1', PIGEON_PORT: String(await freePort()),
    PIGEON_WEB_ROOT: path.join(ROOT, 'web'), PIGEON_PLUGIN_ROOT: path.join(ROOT, 'plugin'), PIGEON_SNAPSHOT_DIR: shots, PIGEON_SNAPSHOT_DELAY: '2' };
  for (const k of ['PIGEON_HEADLESS', 'PIGEON_HOME', 'PIGEON_SETTINGS_FILE', 'PIGEON_APP_RUNNING', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME']) delete env[k];
  const child = spawn(BIN, [], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; child.stderr.on('data', d => (err += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
  const [code, signal] = await new Promise(r => child.once('exit', (c, s) => r([c, s])));
  clearTimeout(timer);
  assert.deepEqual([code, signal], [0, null], '应用没有正常退出：' + err.slice(-2000));
  const names = [...['stage', 'tasks', 'rules', 'devices', 'settings'].map(p => 'window-' + p),
    ...['idle', 'overview', 'queue', 'reply', 'compose'].map(s => 'notch-' + s)];
  for (const n of names) {
    const file = path.join(shots, n + '.png');
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 1000, `没画出 ${n}：` + err.slice(-1000));
  }
});
