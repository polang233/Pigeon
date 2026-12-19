import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const appBundle = process.env.PIGEON_TEST_APP;
const bin = appBundle ? path.join(appBundle,'Contents/MacOS/Pigeon') :
  process.env.PIGEON_TEST_BIN || path.join(repo,'mac/.build/debug/Pigeon');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server,'listening');
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return port === 47321 ? freePort() : port;
}
const fixture = new URL('../../plugin/tests/fixtures/fake-advisor.mjs', import.meta.url).href;
const payload = { agent: 'claude', lang: 'zh-Hans', message: '如何连接？', facts: ['node-ready'] };

async function until(check) {
  for (let i = 0; i < 200; ++i) {
    if (await check()) return;
    await sleep(20);
  }
  assert.fail('隔离测试服务未进入预期状态');
}

test('本机顾问路由校验同源、单飞和设置，恢复后仍可用', {
  skip: !fs.existsSync(bin) && '先运行 swift build 或指定 PIGEON_TEST_BIN',
  timeout: 15_000,
}, async t => {
  const port = await freePort();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-advisor-'));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), fakeBin = path.join(root, 'bin');
  for (const dir of [home, tmp, fakeBin]) fs.mkdirSync(dir);
  const nodeDir = path.join(home, 'bin');
  fs.mkdirSync(nodeDir); fs.symlinkSync(process.execPath, path.join(nodeDir,'node'));
  for (const name of ['claude', 'mmx']) {
    fs.writeFileSync(path.join(fakeBin, name),
      '#!' + process.execPath + '\nimport(' + JSON.stringify(fixture) + ');\n', { mode: 0o700 });
  }
  const settings = path.join(home, 'Library/Application Support/Pigeon/settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const marker = randomUUID();
  const configure = patch => {
    const next = settings + '.next';
    fs.writeFileSync(next, JSON.stringify({ advisorTestMarker: marker, advisor: { enabled: true },
      agents: { claude: { added: { places: ['cli'] } }, minimax: { added: { places: [] } } }, ...patch }));
    fs.renameSync(next, settings);
  };
  configure({});
  const scenario = path.join(home, 'scenario'), calls = path.join(home, 'calls');
  fs.writeFileSync(scenario, 'wait');
  const env = { HOME: home, CFFIXED_USER_HOME:home, TMPDIR: tmp, PATH: nodeDir + ':/usr/bin:/bin',
    PIGEON_NO_WAKE:'1', MAGPIE_PORT:'1', PIGEON_APPS_DIRS:fakeBin, PIGEON_APPLICATIONS_DIR:fakeBin,
    PIGEON_PORT: String(port), PIGEON_HEADLESS: '1', PIGEON_BIN_DIRS: fakeBin,
    ...(appBundle ? {} : { PIGEON_WEB_ROOT: root, PIGEON_PLUGIN_ROOT: path.join(repo, 'plugin') }) };
  const app = spawn(bin, [], { env, stdio: 'ignore' });
  const finished = new Promise(resolve => app.once('close', resolve));
  app.on('error', () => {});
  t.after(async () => {
    const timer = setTimeout(() => app.kill('SIGKILL'), 1000);
    app.kill();
    await finished;
    clearTimeout(timer);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const origin = 'http://127.0.0.1:' + port;
  await until(async () => {
    assert.equal(app.exitCode, null, '隔离测试服务提前退出');
    try {
      const response = await fetch(origin + '/api/settings', { redirect: 'error', signal: AbortSignal.timeout(300) });
      return response.ok && (await response.json()).advisorTestMarker === marker;
    } catch { return false; }
  });
  const call = async ({ method = 'POST', source = origin, input = payload } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (source) headers.origin = source;
    const res = await fetch(origin + '/api/assistant/advice', {
      method, headers, body: method === 'POST' ? JSON.stringify(input) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return [res.status, await res.json()];
  };
  for (const [options, expected, code] of [
    [{ source: '' }, 403, 'invalid'],
    [{ source: 'http://localhost:' + port }, 403, 'invalid'],
    [{ method: 'GET' }, 405, 'invalid'],
    [{ input: { ...payload, facts: ['other'] } }, 400, 'invalid'],
    [{ input: { ...payload, message: '中'.repeat(1400) } }, 413, 'invalid'],
    [{ input: { ...payload, message: 'sk-1234567890123456789012345678' } }, 400, 'secret'],
  ]) {
    const [status, body] = await call(options);
    assert.equal(status, expected);
    assert.equal(body.ok, false);
    assert.equal(body.code, code);
  }
  assert.equal(fs.existsSync(calls), false);

  const running = call();
  running.catch(() => {});
  await until(() => fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').includes('"event":"chat"'));
  const [busy, busyBody] = await call({ input: { ...payload, agent: 'minimax' } });
  assert.equal(busy, 409);
  assert.equal(busyBody.code, 'busy');
  fs.writeFileSync(path.join(home, 'release'), '');
  assert.deepEqual(await running, [200, { ok: true, agent: 'claude', text: '可以先打开接入设置。', intent: 'connect' }]);

  configure({ paused: { all: true } });
  const [paused, pausedBody] = await call();
  assert.equal(paused, 403);
  assert.equal(pausedBody.code, 'disabled');
  configure({});
  fs.writeFileSync(scenario, 'with-model');
  assert.deepEqual(await call({ input: { ...payload, agent: 'minimax', model: 'MiniMax-M4' } }),
    [200, { ok: true, agent: 'minimax', text: '可以先打开接入设置。', intent: 'connect' }]);
  const [status, data] = await call({ input: { ...payload, message: ' ' } });
  assert.equal(status, 400);
  assert.deepEqual(Object.keys(data).sort(), ['code', 'error', 'ok']);
  assert.deepEqual(fs.readdirSync(tmp), []);
});
