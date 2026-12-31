import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = new URL('../scripts/lib/advisor.mjs', import.meta.url);
const model = 'local/org/Model-3.1:q4+v2';
const input = { agent: 'magpie', model, message: '如何连接？', lang: 'zh-Hans', facts: ['node-ready'] };
const enabled = { advisor: { enabled: true, magpie: true }, connect: { v: 1 } };
const catalog = { object: 'list', data: [{ id: 'auto/test' }, { id: model, owned_by: 'local' }] };
const answer = { text: '可以先打开接入设置。', intent: 'connect' };
const message = { role: 'assistant', content: JSON.stringify(answer) };
const choice = { index: 0, finish_reason: 'stop', message };
const completion = { object: 'chat.completion', model, choices: [choice] };
const failed = { ok: false, code: 'failed' };
const unavailable = { ok: false, code: 'unavailable' };
const invalid = { ok: false, code: 'invalid' };
const disabled = { ok: false, code: 'disabled' };

async function listen(t, handler) {
  const server = http.createServer(handler);
  for (;;) {
    try {
      server.listen(randomInt(49152, 65536), '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (err) { if (err.code !== 'EADDRINUSE') throw err; }
  }
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server.address().port;
}

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-magpie-advisor-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp');
  fs.mkdirSync(home);
  fs.mkdirSync(tmp);
  const file = path.join(home, 'settings.json');
  const settings = change => fs.writeFileSync(file, JSON.stringify({ ...enabled, ...change }));
  settings();
  const calls = [];
  const handlers = {
    GET: res => res.end(JSON.stringify(catalog)),
    POST: res => res.end(JSON.stringify(completion)),
  };
  const port = await listen(t, async (req, res) => {
    // 云机的开发环境会用 HEAD / 探测新端口，不算 Pigeon 发的请求。
    if (req.method === 'HEAD' && req.url === '/') return res.end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    handlers[req.method](res);
  });
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, PATH: tmp, PIGEON_BIN_DIRS: tmp,
    PIGEON_SETTINGS_FILE: file, PIGEON_SYSTEM_LANGS: 'zh-Hans', PIGEON_PORT: String(randomInt(49152, 65536)),
    PIGEON_ADVISOR_MAGPIE_PORT: String(port), MAGPIE_PORT: String(port),
    MAGPIE_API_KEY: 'TEST_SENTINEL', OPENAI_API_KEY: 'TEST_SENTINEL',
  };
  // 正常请求走 Hub 使用的定长帧，只有短截止时间测试直接传入 deadline。
  function open(change = {}, timeout) {
    const body = Buffer.from(typeof change === 'string' ? change : JSON.stringify({ ...input, gatewayPort: port, ...change }));
    const args = timeout ? ['--input-type=module', '-e',
      'import fs from "node:fs"; import { advise } from ' + JSON.stringify(script.href) + ';' +
      'console.log(JSON.stringify(await advise(fs.readFileSync(0), {deadline: Date.now() + ' + timeout + '})));']
      : [fileURLToPath(script), '--pigeon-mac-advice'];
    const child = spawn(process.execPath, args, { env, cwd: tmp, stdio: 'pipe' });
    child.stdin.on('error', () => {});
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
    const result = once(child, 'close').then(([code]) => {
      assert.equal(code, 0, err);
      assert.equal(err, '');
      return JSON.parse(out);
    });
    if (timeout) child.stdin.end(body);
    else {
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(body.length);
      child.stdin.write(Buffer.concat([frame, body]));
    }
    return { result, cancel: () => child.stdin.end() };
  }
  return { port, settings, calls, handlers, env, open, call: (...args) => open(...args).result };
}

test('只直连预览确认的本机端口，查具体模型后单发无工具、无凭据的文字请求', async t => {
  const e = await setup(t);
  let proxied = 0;
  const proxy = await listen(t, (_, res) => { proxied++; res.writeHead(403).end(); });
  e.env.NODE_USE_ENV_PROXY = '1';
  e.env.HTTP_PROXY = e.env.http_proxy = 'http://127.0.0.1:' + proxy;
  e.env.MAGPIE_PORT = String(proxy);
  assert.deepEqual(await e.call(), { ok: true, agent: 'magpie', ...answer });
  assert.equal(proxied, 0);
  assert.deepEqual(e.calls.map(r => [r.method, r.url]), [['GET', '/v1/models'], ['POST', '/v1/chat/completions']]);
  for (const { headers } of e.calls) {
    assert.equal(headers.host, '127.0.0.1:' + e.port);
    assert.ok(Object.keys(headers).every(k => ['host', 'connection', 'accept', 'content-length', 'content-type', 'user-agent'].includes(k)));
  }
  assert.equal(e.calls[0].body, '');
  const body = JSON.parse(e.calls[1].body);
  const prompt = body.messages[0].content;
  assert.deepEqual(body, { model, stream: false, messages: [{ role: 'user', content: prompt }] });
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), { message: input.message, facts: input.facts });
  assert.doesNotMatch(JSON.stringify(e.calls), /TEST_SENTINEL/);
  e.handlers.GET = res => res.end('{"data":[]}');
  assert.deepEqual(await e.call(), unavailable);
  assert.deepEqual(e.calls.map(r => r.method), ['GET', 'POST', 'GET']);
});

test('支持具体模型的最小目录项和去掉提供方前缀的回复，只返回顾问字段', async t => {
  const e = await setup(t);
  const id = 'codex/gpt-5.5';
  e.settings({ integrations: { magpie: { enabled: true } } });
  e.handlers.GET = res => res.end(JSON.stringify({ data: [{ id }] }));
  e.handlers.POST = res => res.end(JSON.stringify({
    model: 'gpt-5.5', choices: [{ ...choice, message: { ...message, refusal: null, reasoning_content: 'PRIVATE_MARKER' } }],
  }));
  assert.deepEqual(await e.call({ model: id, facts: [], lang: 'zh-Hant' }), { ok: true, agent: 'magpie', ...answer });
  const body = JSON.parse(e.calls[1].body);
  assert.equal(body.model, id);
  assert.match(body.messages[0].content, /Traditional Chinese/);
});

test('默认只读，显式双开关、集成和暂停任一不符都不查目录', async t => {
  const e = await setup(t);
  for (const change of [
    { advisor: undefined }, { advisor: { enabled: true } }, { advisor: { magpie: true } },
    { advisor: { enabled: true, magpie: 'true' } }, { advisor: { enabled: 1, magpie: true } },
    { integrations: { magpie: { enabled: false } } }, { paused: { all: true } },
    { paused: { lofts: { local: true } } }, { paused: { all: 'false' } }, { paused: null },
    { devices: { hidden: ['local'] } }, { devices: { off: { local: ['magpie'] } } },
  ]) {
    e.settings(change);
    assert.deepEqual(await e.call(), disabled);
  }
  assert.deepEqual(e.calls, []);
});

test('预览端口必填且只能用于 Magpie，不接受用户覆盖或其他来源的网关地址', async t => {
  const e = await setup(t);
  for (const gatewayPort of [undefined, null, String(e.port), 0, 65536, e.port + 0.1, true]) {
    assert.deepEqual(await e.call({ gatewayPort }), invalid);
  }
  for (const agent of ['claude', 'minimax', 'codex']) {
    assert.deepEqual(await e.call({ agent, model: undefined }), invalid);
  }
  const payload = JSON.stringify({ ...input, gatewayPort: e.port });
  assert.deepEqual(await e.call('{"gatewayPo\\u0072t":1,' + payload.slice(1)), invalid);
  const other = await listen(t, (_, res) => { e.calls.push('wrong port'); res.end(); });
  assert.deepEqual(await e.call({ gatewayPort: other }), unavailable);
  for (const raw of [undefined, '', '0', '65536', '0' + e.port, e.port + '.0', ' ' + e.port, e.port + '\n', '127.0.0.1:' + e.port]) {
    e.env.PIGEON_ADVISOR_MAGPIE_PORT = raw;
    assert.deepEqual(await e.call(), unavailable);
  }
  assert.deepEqual(e.calls, []);
});

test('拒绝裸名、分组、自动路由、越权字段和敏感输入，不发起任何请求', async t => {
  const e = await setup(t);
  for (const id of [undefined, null, 1, '', 'default', 'default/x', 'group/x', 'GROUP/x', 'auto/x', 'Auto/x', 'p/auto',
    'p/group/x', 'p/../m', 'p//m', 'p/x/', 'p/-m', 'p/m\n', 'p/m?x', 'p/m#x', 'p/m"x', 'http://host',
    'a@b/m', 'p/' + 'x'.repeat(159)]) assert.deepEqual(await e.call({ model: id }), invalid);
  for (const change of [{ port: e.port }, { gatewayURL: 'http://127.0.0.1:' + e.port }, { headers: {} },
    { tools: [] }, { facts: undefined }, { facts: ['unverified'] }, { lang: 'toString' }, { message: '中'.repeat(534) }]) {
    assert.deepEqual(await e.call(change), invalid);
  }
  for (const change of [{ model: 'p/eyJabc.def.ghi' }, { model: 'p/sk-' + 'x'.repeat(24) },
    { message: 'Bearer sample' }, { message: 'Cookie: example' }, { message: 'user@example.invalid' },
    { message: '/Users/test/private' }, { message: '密码：示例' }]) {
    assert.deepEqual(await e.call(change), { ok: false, code: 'secret' });
  }
  assert.deepEqual(e.calls, []);
});

test('目录必须唯一精确命中，不能从名字、错误响应或非聊天模型放行', async t => {
  const e = await setup(t);
  for (const data of [[], [{ id: model.toLowerCase() }], [{ display_name: model }], [{ id: model }, { id: model }],
    [{ id: model, owned_by: 'group' }], [{ id: model, kind: 'image' }], [{ id: model, error: 'denied' }]]) {
    e.handlers.GET = res => res.end(JSON.stringify({ data }));
    assert.deepEqual(await e.call(), unavailable);
  }
  e.handlers.GET = res => res.end(JSON.stringify({ ...catalog, error: 'denied' }));
  assert.deepEqual(await e.call(), unavailable);
  e.handlers.GET = res => res.end('{"data":[],"data":' + JSON.stringify(catalog.data) + '}');
  assert.deepEqual(await e.call(), failed);
  assert.ok(e.calls.every(r => r.method === 'GET'));
});

test('目录返回前暂停不发正文，等待正文时撤销授权不显示结果', async t => {
  for (const stage of ['GET', 'POST']) {
    const e = await setup(t);
    const send = e.handlers[stage];
    e.handlers[stage] = res => {
      e.settings(stage === 'GET' ? { paused: { all: true } } : { advisor: { enabled: true, magpie: false } });
      send(res);
    };
    assert.deepEqual(await e.call(), disabled);
    assert.deepEqual(e.calls.map(r => r.method), stage === 'GET' ? ['GET'] : ['GET', 'POST']);
  }
});

test('两步均拒绝认证、重定向、非 JSON、无效编码、超限和断流，不重试', { timeout: 15000 }, async t => {
  for (const stage of ['GET', 'POST']) {
    const e = await setup(t);
    const good = JSON.stringify(stage === 'GET' ? catalog : completion);
    const limit = stage === 'GET' ? 1024 * 1024 : 64 * 1024;
    const redirect = 'http://127.0.0.1:' + e.port + '/redirect';
    for (const [handler, expected = failed] of [
      [res => res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end(good), unavailable],
      [res => res.writeHead(403).end(good), unavailable],
      [res => res.writeHead(307, { Location: redirect }).end(good)],
      [res => res.writeHead(500).end(good)],
      [res => res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(good)],
      [res => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(good)],
      [res => res.end(Buffer.concat([Buffer.from('{"extra":"'), Buffer.from([0xff]), Buffer.from('",' + good.slice(1))]))],
      [res => res.writeHead(200, { 'Content-Length': limit + 1 }).flushHeaders()],
      [res => { res.write(good); res.end(' '.repeat(limit)); }],
      [res => res.destroy()],
      [res => res.writeHead(200, { 'Content-Length': Buffer.byteLength(good) + 1 }).end(good)],
    ]) {
      e.calls.length = 0;
      e.handlers[stage] = handler;
      assert.deepEqual(await e.call(), expected);
      assert.deepEqual(e.calls.map(r => r.method), stage === 'GET' ? ['GET'] : ['GET', 'POST']);
    }
  }
});

test('只接受一条正常结束的纯文字建议，错误、工具、截断和私密内容一律丢弃', async t => {
  const e = await setup(t);
  const withChoice = changes => ({ ...completion, choices: [{ ...choice, ...changes }] });
  const withMessage = changes => withChoice({ message: { ...message, ...changes } });
  const withAnswer = changes => withMessage({ content: JSON.stringify({ ...answer, ...changes }) });
  for (const bad of [
    { ...completion, choices: [choice, choice] }, { ...completion, error: { message: 'PRIVATE_MARKER' } },
    { ...completion, model: 'other/model' }, { ...completion, object: 'chat.completion.chunk' },
    { ...completion, tool_calls: [{}] }, { ...completion, truncated: true }, { ...completion, status: 'failed' },
    ...[undefined, null, 'length', 'content_filter', 'tool_calls', 'function_call'].map(finish_reason => withChoice({ finish_reason })),
    withChoice({ error: 'PRIVATE_MARKER' }), withChoice({ function_call: {} }), withChoice({ delta: {} }),
    withMessage({ role: 'tool' }), withMessage({ tool_calls: [{}] }), withMessage({ function_call: {} }),
    withMessage({ tool_use: {} }), withMessage({ stop_reason: 'max_tokens' }),
    withMessage({ error: 'PRIVATE_MARKER' }), withMessage({ refusal: 'denied' }), withMessage({ content: [message] }),
    withMessage({ content: 'PRIVATE_MARKER' }), withMessage({ content: '{"text":"a","text":"b","intent":"help"}' }),
    withAnswer({ tool_calls: [] }), withAnswer({ intent: 'dispatch' }), withAnswer({ error: 'PRIVATE_MARKER' }),
    ...['I have checked the setup.', 'user@example.invalid', '授权 Cookie: sample', 'Bearer sample',
      'API_KEY=example', '/Users/test/private', '<tool_call>test</tool_call>', 'x'.repeat(1601)].map(text => withAnswer({ text })),
  ]) {
    e.handlers.POST = res => res.end(JSON.stringify(bad));
    assert.deepEqual(await e.call(), failed);
  }
});

test('父管道 EOF 和绝对截止时间在查目录、等正文时均关闭连接，持续来数据也不续期', { timeout: 10000 }, async t => {
  for (const stage of ['GET', 'POST']) {
    for (const cancel of [true, false]) {
      const e = await setup(t);
      const received = Promise.withResolvers();
      e.handlers[stage] = res => {
        received.resolve({ closed: once(res, 'close') });
        if (!cancel) {
          const timer = setInterval(() => res.write(' '), 15);
          res.once('close', () => clearInterval(timer));
        }
      };
      const pending = e.open({}, cancel ? undefined : 400);
      const { closed } = await received.promise;
      if (cancel) pending.cancel();
      assert.deepEqual(await pending.result, cancel ? failed : { ok: false, code: 'timeout' });
      await closed;
      assert.deepEqual(e.calls.map(r => r.method), stage === 'GET' ? ['GET'] : ['GET', 'POST']);
    }
  }
});
