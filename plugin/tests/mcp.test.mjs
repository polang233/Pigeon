// 统一 MCP 服务测试：JSON-RPC 2.0 握手、tools/list、resources/read、分派规则、跨工具发件人身份、子进程端到端派活与读回信。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { makeEnv, fakeApp, deadPort, until, PIGEON, T } from './helpers.mjs';

function fakeDshWithStdin(dir, stdinLog) {
  const f = path.join(dir, 'fake-dsh-mcp.mjs');
  fs.writeFileSync(f, `#!/usr/bin/env node
import fs from 'node:fs';
const argv = process.argv.slice(2);
const i = argv.indexOf('--session-id');
const sid = i >= 0 ? argv[i + 1] : 'session-mcp-0001';
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(stdinLog)}, JSON.stringify({ argv, cwd: process.cwd(), input }) + '\\n');
const reply = 'DSH 收到：' + input.split('\\n')[0];
for (const o of [
  { type: 'session', sessionId: sid, cwd: process.cwd() },
  { type: 'text', text: reply },
  { type: 'final', sessionId: sid, reason: { kind: 'completed' }, text: reply },
]) console.log(JSON.stringify(o));
`, { mode: 0o755 });
  return f;
}

function startMcpProc(args, env) {
  const child = spawn(process.execPath, [PIGEON, 'mcp', ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = [];
  const seen = [];
  const stderr = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => stderr.push(d));
  child.stdout.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      seen.push(msg);
      // 请求是并发处理的，回话可能不按顺序：按 id 对上；没有 id（解析错误）的给最早那个没 id 的等待者
      const i = pending.findIndex(w => w.id === (msg.id ?? null));
      const waiter = i >= 0 ? pending.splice(i, 1)[0] : null;
      if (waiter) waiter.resolve(msg);
    }
  });
  const call = (req) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP timeout for ${req.method}; stderr=${stderr.join('')}`)), 15000);
    pending.push({
      id: req.id ?? null,
      resolve: msg => { clearTimeout(timer); resolve(msg); },
    });
    child.stdin.write(JSON.stringify(req) + '\n');
  });
  const notify = (req) => child.stdin.write(JSON.stringify(req) + '\n');
  const close = () => new Promise(resolve => {
    if (child.exitCode !== null || child.killed) return resolve({ code: child.exitCode ?? 0, stderr: stderr.join('') });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 2000);
    child.once('close', code => { clearTimeout(timer); resolve({ code, stderr: stderr.join('') }); });
    child.stdin.end();
  });
  return { call, notify, sendRaw: s => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP raw timeout')), 5000);
    pending.push({ id: null, resolve: msg => { clearTimeout(timer); resolve(msg); } });
    child.stdin.write(s + '\n');
  }), close, seen, kill: () => { try { child.kill('SIGKILL'); } catch {} } };
}

test('pigeon mcp：握手、分派规则、设备列表、以 codex 身份新开 DSH 并读回信、错误码', async () => {
  const e = makeEnv({
    settings: {
      lead: { kind: 'agent', agent: 'codex', loft: 'local' },
      dispatch: {
        seeded: 1,
        rules: [
          { id: 'r-review', when: '复审改动', kw: '复审 review', to: 'deepseek@local', fb: '', ask: false, on: true, mode: 'suggest' },
        ],
      },
    },
  });
  const app = await fakeApp();
  e.env.PIGEON_PORT = String(app.port);
  delete e.env.CLAUDE_CODE_SESSION_ID;
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, 'dispatch.json'), JSON.stringify({
    text: '派活建议：复审改动交给本机 DeepSeek Harness',
    alive: ['codex@local', 'deepseek@local'],
    lead: { kind: 'agent', agent: 'codex', loft: 'local' },
  }));
  fs.writeFileSync(path.join(e.codexHome, 'models_cache.json'), JSON.stringify({
    models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] }],
  }));
  const dshLog = path.join(e.root, 'dsh-stdin.jsonl');
  e.env.PIGEON_DSH_BIN = fakeDshWithStdin(e.root, dshLog);

  const client = startMcpProc(['--client', 'codex'], e.env);
  try {
    // 1. initialize
    const init = await client.call({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'codex', version: '1.0' } },
    });
    assert.equal(init.result.serverInfo.name, 'pigeon');
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.match(init.result.instructions, /你是：Codex/);
    assert.match(init.result.instructions, /你就是指挥/);
    assert.doesNotMatch(init.result.instructions, /派活建议|deepseek@local/);
    assert.match(init.result.instructions, /pigeon_rules/);
    assert.match(init.result.instructions, /pigeon_check/);

    // 2. notification (no response emitted) + ping + tools/list
    client.notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const ping = await client.call({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(ping.result, {});

    const list = await client.call({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const names = list.result.tools.map(t => t.name);
    assert.deepEqual(names, ['pigeon_whoami', 'pigeon_verify', 'pigeon_agents', 'pigeon_rules', 'pigeon_lofts', 'pigeon_new', 'pigeon_send', 'pigeon_wait', 'pigeon_read', 'pigeon_check', 'pigeon_stop', 'pigeon_conversation', 'pigeon_log', 'pigeon_models']);
    assert.ok(Array.from(list.result.tools.find(t => t.name === 'pigeon_new').description).length <= 100);

    // 3. resources/list & resources/read
    const resList = await client.call({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
    assert.deepEqual(resList.result.resources.map(r => r.uri), ['pigeon://rules', 'pigeon://lofts']);
    const resRules = await client.call({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'pigeon://rules' } });
    const rulesObj = JSON.parse(resRules.result.contents[0].text);
    assert.equal(rulesObj.rules[0].id, 'r-review');
    assert.match(rulesObj.promptText, /派活建议：复审改动交给本机 DeepSeek Harness/);

    // 4. pigeon_rules with prompt hit
    const hitRes = await client.call({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'pigeon_rules', arguments: { prompt: '帮我复审这次改动' } },
    });
    const hitData = JSON.parse(hitRes.result.content[0].text);
    assert.equal(hitData.hits.length, 1);
    assert.equal(hitData.hits[0].to, 'deepseek@local');
    assert.match(hitData.hits[0].hint, /DeepSeek Harness/);

    // 5. pigeon_lofts & pigeon_models
    const loftsRes = await client.call({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'pigeon_lofts', arguments: {} } });
    const loftsData = JSON.parse(loftsRes.result.content[0].text);
    assert.equal(loftsData.ok, true);
    assert.equal(loftsData.lofts[0].id, 'local');

    const modelsRes = await client.call({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'pigeon_models', arguments: {} } });
    const modelsData = JSON.parse(modelsRes.result.content[0].text);
    assert.equal(modelsData.codex[0].slug, 'gpt-6-luna');

    // 6. pigeon_new (wait: true) as codex -> DSH
    const newRes = await client.call({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: {
        name: 'pigeon_new',
        arguments: {
          agent: 'dsh',
          title: 'MCP 复审',
          cwd: e.root,
          sandbox: 'read-only',
          reason: '让 DSH 复审',
          message: '请只读复审本次修改。',
          wait: true,
        },
      },
    });
    assert.ok(!newRes.result.isError, newRes.result.content[0].text);
    const created = JSON.parse(newRes.result.content[0].text);
    assert.equal(created.state, 'home');
    assert.equal(created.outcome, 'answered');
    assert.equal(created.from.agent, 'codex');
    assert.equal(created.to.title, 'MCP 复审');
    assert.ok(!('body' in created || 'changes' in created || 'progress' in created));
    assert.match(created.answer, /DSH 收到：请只读复审本次修改/);

    await until(() => e.journal().notes.find(n => n.band === created.band)?.state === 'home');
    const note = e.journal().notes.find(n => n.band === created.band);
    assert.equal(note.from.agent, 'codex', '发件人记为 codex 而非 you');
    assert.equal(app.asks.length, 0, 'codex 是指挥，派活不用问');
    assert.equal(note.to.agent, 'deepseek');

    const dshCall = JSON.parse(fs.readFileSync(dshLog, 'utf8').trim().split('\n')[0]);
    assert.match(dshCall.input, /来自这台 Mac上的 Codex/);

    // 7. pigeon_read & pigeon_log
    const readRes = await client.call({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'pigeon_read', arguments: { band: created.band } },
    });
    const readData = JSON.parse(readRes.result.content[0].text);
    assert.equal(readData.ok, true);
    assert.match(readData.answer, /DSH 收到/);

    const logRes = await client.call({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'pigeon_log', arguments: { limit: 5 } },
    });
    const logData = JSON.parse(logRes.result.content[0].text);
    assert.equal(logData.notes[0].band, created.band);

    // 8. JSON-RPC errors (-32700 parse error, -32601 unknown method)
    const parseErr = await client.sendRaw('{not-json');
    assert.equal(parseErr.error.code, -32700);
    const methErr = await client.call({ jsonrpc: '2.0', id: 12, method: 'unknown/method' });
    assert.equal(methErr.error.code, -32601);

    const exited = await client.close();
    assert.equal(exited.code, 0);
  } finally {
    client.kill();
    await app.close();
    e.cleanup();
  }
});


// 起一个接了假 DSH 的环境；指挥是 Claude Code（默认），所以别的 agent 经 MCP 派活算“往下转派”
async function relayEnv({ ask, askDelayMs = 0, settings = {} }) {
  const e = makeEnv({ settings });
  const app = await fakeApp({ ask, askDelayMs });
  e.env.PIGEON_PORT = String(app.port);
  delete e.env.CLAUDE_CODE_SESSION_ID;
  e.env.PIGEON_DSH_BIN = fakeDshWithStdin(e.root, path.join(e.root, 'dsh-stdin.jsonl'));
  return { e, app };
}
const init = (client, name = 'antigravity') => client.call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name } } });
const newDsh = (id, extra = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'pigeon_new', arguments: { agent: 'dsh', title: '转派', cwd: process.cwd(), message: '帮我看看', ...extra } } });

test('MCP 智能建议从本地能力筛选，默认只建议', async () => {
  const { e, app } = await relayEnv({ settings: {
    agents: { codex: { added: { places: ['config'], at: 1 } } },
  } });
  const client = startMcpProc(['--client', 'antigravity'], e.env);
  try {
    await init(client);
    const r = await client.call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
      name: 'pigeon_rules', arguments: { prompt: '修改 src/main.ts' },
    } });
    const out = JSON.parse(r.result.content[0].text);
    assert.deepEqual(out.hits, []);
    assert.equal(out.smart.choices[0].agent, 'codex');
    assert.equal(out.smart.choices[0].limited, true);
    assert.equal(app.asks.length, 0);
    assert.equal(e.calls().length, 0);
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('MCP 收件方停用时拒绝派活，停用的发件方仍可向其他 agent 派活', async () => {
  const snooze = { codex: { until: 0, reason: '暂离' }, antigravity: { until: 0 } };
  const dispatch = { rules: [{ id: 'r', kw: '复查', when: '复查', to: 'codex@local', fb: 'deepseek@local' }] };
  const { e, app } = await relayEnv({ ask: 'release', settings: { snooze, dispatch } });
  const client = startMcpProc(['--client', 'antigravity'], e.env);
  const tool = async (id, name, args) => {
    const r = await client.call({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(r.result.content[0].text);
  };
  try {
    await init(client);
    const rules = await tool(2, 'pigeon_rules', { prompt: '复查' });
    assert.equal(rules.hits[0].to, 'deepseek@local');
    assert.match(rules.hits[0].hint, /暂离/);
    const refused = await tool(3, 'pigeon_new', { agent: 'codex', title: '复查', message: '请复查', cwd: e.root, snoozeOk: true });
    assert.equal(refused.reason, 'snoozed');
    assert.equal(refused.outcome, 'refused');
    assert.equal(app.asks.length, 0);
    assert.equal(e.calls().length, 0);
    const sent = await tool(4, 'pigeon_new', { agent: 'dsh', title: '复查', message: '请复查', cwd: e.root });
    assert.equal(sent.ok, true, sent.error);
    assert.equal(app.asks[0].from.agent, 'antigravity');
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('pigeon mcp：不是指挥的 agent 新开 DSH 先问你，等的时候 ping 照样马上回', async () => {
  const { e, app } = await relayEnv({ ask: 'release', askDelayMs: 1500 });
  const client = startMcpProc(['--client', 'antigravity'], e.env);
  try {
    await init(client);
    const pending = client.call(newDsh(5));
    await until(() => app.asks.length === 1);
    const t0 = Date.now();
    const ping = await client.call({ jsonrpc: '2.0', id: 6, method: 'ping' });
    assert.deepEqual(ping.result, {});
    assert.ok(Date.now() - t0 < 1000, '等确认时 ping 不排在后面');
    const res = await pending;
    assert.ok(!res.result.isError, res.result.content[0].text);
    assert.equal(app.asks[0].kind, 'relay');
    assert.equal(app.asks[0].from.agent, 'antigravity');
    assert.equal(app.asks[0].to.agent, 'deepseek');
    assert.ok(app.asks[0].seen.includes('asking'), '先报“等你确认”再问');
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('pigeon mcp：不是指挥的 agent 派给本机 Codex，只给目录没给项目也照样先问，不报错', async () => {
  const { e, app } = await relayEnv({ ask: 'release' });
  const client = startMcpProc(['--client', 'cursor'], e.env);
  try {
    await init(client, 'cursor');
    const res = await client.call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pigeon_new', arguments: { agent: 'codex', title: '转派', cwd: e.root, message: '帮我看看' } } });
    assert.ok(!res.result.isError, res.result.content[0].text);
    assert.equal(app.asks.length, 1);
    assert.equal(app.asks[0].project, path.basename(e.root));
    assert.notEqual(e.journal().notes[0].state, 'refused');
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('pigeon mcp：转派被拦下就不起 DSH；关掉“转派前问我”就直接发', async () => {
  const { e, app } = await relayEnv({ ask: 'block' });
  const client = startMcpProc(['--client', 'cursor'], e.env);
  try {
    await init(client, 'cursor');
    const res = await client.call(newDsh(5));
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /拦下/);
    assert.ok(!fs.existsSync(path.join(e.root, 'dsh-stdin.jsonl')), 'DSH 没被起');
    const note = e.journal().notes[0];
    assert.equal(note.state, 'refused');
    assert.equal(note.reason, 'blocked');
    const blocked = JSON.parse(res.result.content[0].text);
    assert.equal(blocked.outcome, 'refused');
    assert.match(blocked.next, /勿自动重发/);
  } finally { client.kill(); await app.close(); e.cleanup(); }

  const r2 = await relayEnv({ ask: 'block', settings: { post: { askRelay: false } } });
  const c2 = startMcpProc(['--client', 'cursor'], r2.e.env);
  try {
    await init(c2, 'cursor');
    const res = await c2.call(newDsh(5));
    assert.ok(!res.result.isError, res.result.content[0].text);
    assert.equal(r2.app.asks.length, 0);
  } finally { c2.kill(); await r2.app.close(); r2.e.cleanup(); }
});

test('pigeon mcp：认不出的客户端不当成你自己，也要先问', async () => {
  const { e, app } = await relayEnv({ ask: 'release' });
  const client = startMcpProc([], e.env);
  try {
    await init(client, 'some-editor');
    const res = await client.call(newDsh(5));
    assert.ok(!res.result.isError, res.result.content[0].text);
    assert.equal(app.asks.length, 1);
    assert.equal(app.asks[0].kind, 'relay');
    assert.equal(app.asks[0].from.agent, 'unknown');
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('MCP 不用旧提示缓存认指挥，子任务按显式父编号交回，MiniMax 只列单次文本', async () => {
  const { e, app } = await relayEnv({ ask: 'release', settings: { agents: { minimax: { added: { places: [] } } } } });
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  const band = 'b-0123456789';
  fs.writeFileSync(path.join(e.pigeonHome, 'dispatch.json'), JSON.stringify({ leads: [{ agent: 'codex', loft: 'local' }] }));
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [
    { band, chain: band, state: 'home', created: Date.now(), count: 1, to: { agent: 'codex', loft: 'local', session: 'cx' } },
  ] }));
  const client = startMcpProc(['--client', 'codex', '--place', 'config'], { ...e.env, CODEX_THREAD_ID: 'cx' });
  try {
    await init(client, 'codex');
    const tool = async (name, id) => JSON.parse((await client.call({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })).result.content[0].text);
    const me = await tool('pigeon_whoami', 2);
    assert.equal(me.youAreLead, false);
    assert.equal(me.dispatch, 'ask');
    const mm = (await tool('pigeon_agents', 3)).agents.find(x => x.id === 'minimax');
    assert.ok(mm.canTakeWork && !mm.isLead);
    assert.match(mm.how, /minimax.*文本/);
    const sent = await client.call(newDsh(4, { parent_id: band }));
    const id = JSON.parse(sent.result.content[0].text).band;
    const n = await until(() => e.journal().notes.find(x => x.band === id && x.state === 'home'));
    assert.deepEqual([n.parent_id, n.chain, n.count, n.from.session], [band, band, 2, 'cx']);
    assert.equal(app.asks.length, 1);
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('pigeon mcp：客户端取消后停掉那一件，不再回它', async () => {
  const { e, app } = await relayEnv({ ask: 'release', askDelayMs: 4000 });
  const client = startMcpProc(['--client', 'antigravity'], e.env);
  try {
    await init(client);
    client.notify(newDsh(7));
    await until(() => app.asks.length === 1);
    client.notify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7, reason: 'test' } });
    const ping = await client.call({ jsonrpc: '2.0', id: 8, method: 'ping' });
    assert.deepEqual(ping.result, {});
    await new Promise(r => setTimeout(r, 4500));
    assert.ok(!client.seen.some(m => m.id === 7), '取消了的请求不再回');
    assert.ok(!fs.existsSync(path.join(e.root, 'dsh-stdin.jsonl')), '取消后 DSH 没被起');
  } finally { client.kill(); await app.close(); e.cleanup(); }
});

test('pigeon mcp：lofts refresh 读得懂命令行排好版的多行 JSON', async () => {
  const { createMcpHandler } = await import('../scripts/mcp.mjs');
  const pretty = JSON.stringify({ updated: 1, lofts: [{ id: 'local', name: '这台 Mac', sessions: [{ id: 's1' }] }, { id: 'remote-control:env_x', name: 'WIN', sessions: [] }] }, null, 2);
  const calls = [];
  const handle = createMcpHandler({ client: 'codex', cliRunner: async (args) => { calls.push(args); return { code: 0, stdout: pretty + '\n', stderr: '' }; } });
  const res = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pigeon_lofts', arguments: { refresh: true } } });
  assert.ok(!res.result.isError, res.result.content[0].text);
  const data = JSON.parse(res.result.content[0].text);
  assert.equal(data.ok, true);
  assert.deepEqual(data.lofts.map(l => l.id), ['local', 'remote-control:env_x']);
  assert.deepEqual(calls[0].slice(0, 3), ['lofts', '--refresh', '--json']);
});

test('首单由原 MCP 指挥核对身份、发随机口令并取回。探测、冒名、另一个连接和应用读全文不算', async t => {
  const e = makeEnv({ settings: { connect: { v: 1 }, leads: [{ agent: 'codex', loft: 'local' }],
    agents: { codex: { added: { places: ['config'] } }, deepseek: { added: { places: [] }, attachMcp: false } } } });
  const dsh = path.join(e.root, 'dsh-verify.mjs');
  fs.writeFileSync(dsh, `#!/usr/bin/env node
import fs from 'node:fs';
const message = fs.readFileSync(0, 'utf8');
if (process.env.PIGEON_CHECK_CLIENT || !process.cwd().includes('pigeon-check-')) process.exit(1);
const code = message.match(/PIGEON-[A-F0-9]{12}/)[0];
fs.writeFileSync(process.env.HOME + '/witness', JSON.stringify({ code, cwd: process.cwd() }));
console.log(JSON.stringify({ type:'session', sessionId:'check-dsh' }));
console.log(JSON.stringify({ type:'final', sessionId:'check-dsh', reason:{ kind:'completed' }, text: code }));
`, { mode: 0o755 });
  Object.assign(e.env, { PIGEON_DSH_BIN: dsh, TMPDIR: e.root, PIGEON_PORT: String(await deadPort()) });
  const clients = [];
  t.after(async () => { await Promise.all(clients.map(c => c.close())); e.cleanup(); });
  let id = 0;
  async function open(args = ['--client', 'codex', '--place', 'config']) {
    const c = startMcpProc(args, e.env);
    clients.push(c);
    await c.call({ jsonrpc: '2.0', method: 'initialize', id: ++id,
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'codex', version: 'test' } } });
    return async (name, param = {}) => {
      const x = await c.call({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: param } });
      return JSON.parse(x.result.content[0].text);
    };
  }
  const first = await open(), other = await open();
  const order = { agent: 'dsh' };
  for (const refused of [await open([]), await open(['--client', 'codex', '--probe'])]) {
    await refused('pigeon_whoami');
    assert.equal((await refused('pigeon_verify', order)).ok, false);
  }
  assert.equal((await first('pigeon_verify', order)).ok, false);
  assert.ok((await first('pigeon_whoami')).youAreLead);
  assert.equal((await first('pigeon_verify', { agent: 'codex' })).ok, false);
  const sent = await first('pigeon_verify', order);
  assert.ok(sent.ok, JSON.stringify(sent));
  const { band } = sent;
  await until(() => e.journal().notes.some(n => n.band === band && n.state === 'home'));
  const { code, cwd } = JSON.parse(fs.readFileSync(path.join(e.root, 'witness')));
  await until(() => !fs.existsSync(cwd));
  await other('pigeon_whoami');
  const unchecked = await other('pigeon_read', { band });
  assert.equal(unchecked.verification.retrieved, undefined);
  assert.equal(unchecked.outcome, 'unconfirmed');
  assert.equal(unchecked.ok, false);
  assert.ok(!('answer' in unchecked || 'body' in unchecked));
  assert.equal(e.journal().notes.length, 1);
  const got = await first('pigeon_wait', { band, timeout_min: 0.2 });
  assert.equal(got.outcome, 'answered');
  assert.equal(got.answer, code);
  assert.equal(got.next, undefined);
  assert.ok(got.body.includes(code));
  const again = await first('pigeon_read', { band });
  assert.deepEqual(again.verification, got.verification);
  assert.equal(again.body, got.body);
  assert.equal(got.verification.matched, true);
  assert.ok(got.verification.retrieved > 0);
  assert.equal(got.verification.lead, 'codex');
  assert.equal(got.verification.agent, 'deepseek');
  assert.equal(JSON.parse(fs.readFileSync(e.settingsFile)).agents.codex.lastVerified.agent, 'deepseek');
  assert.equal(e.journal().notes[0].verification.retrieved, got.verification.retrieved);
  assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'bodies', band + '.order.json')));
});

async function receiptClient(t) {
  const e = makeEnv({ settings: { leads: [{ agent: 'codex', loft: 'local' }] } });
  // 收件端不继承测试进程的 FAKE_*，让替身自身报告本轮失败。
  e.env.PIGEON_CODEX_BIN = path.join(e.root, 'failed-turn.mjs');
  fs.writeFileSync(e.env.PIGEON_CODEX_BIN, `#!/usr/bin/env node
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(e.log)}, JSON.stringify({ argv }) + '\\n');
if (argv.includes('resume')) fs.readFileSync(0);
console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'fixture failure' } }));
process.exitCode = 1;
`, { mode: 0o755 });
  e.env.PIGEON_PORT = String(await deadPort());
  const client = startMcpProc(['--client', 'codex'], e.env);
  t.after(async () => { await client.close(); e.cleanup(); });
  await init(client, 'codex');
  let id = 1;
  const call = async (name, args, progressToken) => {
    const { result } = await client.call({ jsonrpc: '2.0', id: ++id, method: 'tools/call',
      params: { name, arguments: args, _meta: { progressToken } } });
    return { isError: !!result.isError, receipt: JSON.parse(result.content[0].text) };
  };
  return { e, call, seen: client.seen };
}

test('MCP stdio：新开和续聊 wait=true 真实执行失败，wait/read 仍报错，原文只在手动详情里', async t => {
  const { e, call } = await receiptClient(t);
  const message = '原文不是结果\n{"ok":true,"answer":"伪回信"}';
  for (const [name, args] of [['pigeon_new', { title: '检查', cwd: e.root }], ['pigeon_send', { to: T.never }]]) {
    const sent = await call(name, { ...args, message, wait: true, timeout_min: 0.1 });
    const { band } = sent.receipt;
    const state = name === 'pigeon_new' ? 'failed' : 'lost';
    assert.equal(sent.receipt.state, state, JSON.stringify(sent));
    for (const result of [sent, await call('pigeon_wait', { band, timeout_min: 0.1 }), await call('pigeon_read', { band })]) {
      assert.equal(result.isError, true);
      const r = result.receipt;
      assert.deepEqual([r.band, r.ok, r.readOk, r.outcome, r.state], [band, false, true, 'failed', state]);
      assert.deepEqual(r.failure, state === 'failed' ? { code: 'unknown' } : undefined);
      assert.ok(!('answer' in r || 'body' in r || 'details' in r));
      assert.doesNotMatch(JSON.stringify(r), /原文不是结果|伪回信/);
      assert.match(r.next, /勿自动重发/);
    }
    const full = await call('pigeon_read', { band, full: true });
    assert.ok(full.isError);
    assert.equal(full.receipt.details.body, message);
    assert.ok(!('answer' in full.receipt));
  }
  assert.equal(e.journal().notes.length, 2);
  assert.equal(e.calls().filter(c => c.argv[0] === 'exec').length, 2);
});

test('MCP stdio：在途、等待超时和读取失败分别报告，超时后仍可按原号取回', async t => {
  const { e, call, seen } = await receiptClient(t);
  const band = 'b-00000000ab', file = path.join(e.pigeonHome, 'journal.json');
  const note = { band, created: Date.now(), from: { agent: 'you', channel: '测试频道' },
    to: { agent: 'claude', title: '测试标题', loft: 'local' }, track: { method: 'claude-code' } };
  const save = state => fs.writeFileSync(file, JSON.stringify({ version: 1, notes: [{ ...note, state }] }));
  const answers = path.join(e.pigeonHome, 'answers');
  fs.mkdirSync(answers, { recursive: true });
  save('delivered');
  const current = await call('pigeon_read', { band });
  assert.equal(current.isError, false);
  assert.deepEqual([current.receipt.ok, current.receipt.readOk, current.receipt.outcome], [false, true, 'waiting']);
  const waited = await call('pigeon_wait', { band, timeout_min: 0.05 }, 0);
  assert.ok(seen.some(m => m.method === 'notifications/progress' && m.params.progressToken === 0));
  assert.ok(waited.isError);
  assert.deepEqual([waited.receipt.outcome, waited.receipt.state, waited.receipt.readOk], ['timeout', 'delivered', true]);
  assert.match(waited.receipt.next, /勿自动重发/);
  const answer = '迟到的回复\n\n**原样**';
  fs.writeFileSync(path.join(answers, band + '.md'), answer);
  save('home');
  const got = await call('pigeon_read', { band });
  assert.equal(got.isError, false);
  assert.equal(got.receipt.answer, answer);
  assert.equal(got.receipt.next, undefined); // 用户自己派的，指挥不能替用户记结论
  const session = '01900000-0000-7000-8000-00000000abcd';
  for (const [from, hint] of [[{ agent: 'codex', loft: 'local', session: '', origin: { session } }, true], [{ agent: 'cursor', loft: 'local', session: '' }, false]]) {
    fs.writeFileSync(file, JSON.stringify({ version: 1, notes: [{ ...note, from, state: 'home' }] }));
    assert.equal(/pigeon_check/.test((await call('pigeon_read', { band })).receipt.next || ''), hint, from.agent);
  }
  save('home');
  assert.deepEqual(got.receipt.from, note.from);
  assert.deepEqual(got.receipt.to, note.to);
  const missing = await call('pigeon_read', { band: 'b-00000000ff' });
  assert.ok(missing.isError);
  assert.deepEqual([missing.receipt.outcome, missing.receipt.readOk], ['read_error', false]);
  assert.equal(e.calls().length, 0);
});

test('MCP stdio：pg- 按状态返回，完整详情仍受发件身份限制', async t => {
  const { e, call } = await receiptClient(t);
  const id = 'pg-abcdef12', dir = path.join(e.pigeonHome, 'runs'), base = path.join(dir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(base + '.last.md', '残留文字');
  fs.writeFileSync(base + '.brief.md', '派单原文');
  const save = status => fs.writeFileSync(base + '.meta.json', JSON.stringify({ id, status, from: { agent: 'codex' } }));
  save('failed');
  const failed = await call('pigeon_read', { band: id });
  assert.ok(failed.isError);
  assert.equal(failed.receipt.outcome, 'failed');
  assert.doesNotMatch(JSON.stringify(failed), /派单原文|残留文字/);
  save('done');
  const got = await call('pigeon_read', { band: id, full: true });
  assert.deepEqual([got.receipt.id, got.receipt.status, got.receipt.answer, got.receipt.details.body],
    [id, 'done', '残留文字', '派单原文']);
  const other = startMcpProc(['--client', 'cursor'], e.env);
  try {
    await init(other, 'cursor');
    const { result } = await other.call({ jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'pigeon_read', arguments: { band: id, full: true } } });
    assert.ok(result.isError);
    assert.doesNotMatch(result.content[0].text, /派单原文|残留文字/);
  } finally { await other.close(); }
});

test('指挥验收：核对原会话，限制原因，受用户结论保护', async t => {
  const e = makeEnv({ settings: { leads: [{ agent: 'codex', loft: 'local' }, { agent: 'claude', loft: 'local' }] } });
  const app = await fakeApp();
  e.env.PIGEON_PORT = String(app.port);
  delete e.env.CLAUDE_CODE_SESSION_ID;
  const client = startMcpProc(['--client', 'codex'], e.env);
  const inferred = startMcpProc([], e.env);
  t.after(async () => { await Promise.all([client.close(), inferred.close()]); await app.close(); e.cleanup(); });
  await init(client, 'codex');
  await init(inferred, 'codex');
  const band = 'b-1234567890', run = 'pg-check001', verified = 'b-1234567891', waiting = 'b-1234567892', self = 'b-1234567893';
  const sender = { agent: 'codex', loft: 'local', origin: { session: T.local, root: T.relay } };
  const from = { agent: 'codex', loft: 'local', session: T.local };
  const to = { agent: 'claude', loft: 'local', session: 'receiver' };
  const note = { band, state: 'home', from: sender, to, answer_preview: '已交回', updated: Date.now() };
  const notes = [note, { ...note, band: verified, verification: { matched: true } },
    { ...note, band: waiting, state: 'delivered' },
    { ...note, band: self, to: { loft: 'local', agent: 'codex', session: T.local } }];
  const bodies = path.join(e.pigeonHome, 'bodies'), runs = path.join(e.pigeonHome, 'runs');
  for (const dir of [bodies, runs]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ notes }));
  fs.writeFileSync(path.join(runs, run + '.meta.json'), JSON.stringify({ id: run, status: 'done', from, summary: '已交回' }));

  let sequence = 1;
  const check = async (args, threadId = T.local, proc = client) => {
    const { result } = await proc.call({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call',
      params: { name: 'pigeon_check', arguments: { band, ok: true, ...args }, _meta: { threadId, sessionId: T.relay } } });
    const receipt = JSON.parse(result.content[0].text);
    assert.equal(!!result.isError, !receipt.ok);
    return receipt;
  };
  assert.equal((await check({}, T.local, inferred)).code, 'identity');
  assert.equal((await check({}, '')).code, 'identity');
  assert.equal((await check({}, T.relay)).code, 'not_owner');
  assert.equal((await check({ ok: false })).code, 'usage');
  assert.equal((await check({ band: verified })).code, 'verification');
  assert.equal((await check({ band: waiting })).code, 'no_reply');
  assert.equal((await check({ band: self })).code, 'not_owner');
  const reason = '缺少\n回归\u0000测试 sk-' + 'A'.repeat(28) + ' ' + '鸽'.repeat(250);
  const redo = await check({ ok: false, reason });
  assert.deepEqual([redo.review.by, redo.review.agent, redo.review.accepted], ['lead', 'codex', false]);
  assert.match(redo.review.reason, /^缺少 回归测试 ‹API key 已打码›/);
  assert.equal(Array.from(redo.review.reason).length, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(bodies, band + '.review.json'))), redo.review);
  const pass = await check({});
  assert.equal(pass.review.accepted, true);
  assert.ok(pass.review.updated > redo.review.updated);
  assert.equal(pass.review.reason, undefined);
  assert.ok(app.events.some(e => e.hook_event_name === 'PigeonReview' && e.id === band && e.review === undefined));

  const cli = (env, ...args) => {
    try { return JSON.parse(execFileSync(process.execPath, [PIGEON, 'check', ...args, '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] })); }
    catch (error) { return JSON.parse(error.stdout); }
  };
  const receiver = { ...e.env, CLAUDE_CODE_SESSION_ID: 'receiver' };
  assert.equal(cli(receiver, band, '--ok').code, 'not_owner');
  const lead = { ...e.env, CODEX_THREAD_ID: T.local };
  assert.equal(cli(lead, run, '--ok').review.accepted, true);
  assert.equal(cli(lead, run, '--ok', '--redo', '原因').code, 'usage');
  assert.equal(cli(lead, run, '--redo', '补测试').review.reason, '补测试');

  fs.writeFileSync(path.join(bodies, band + '.review.json'), JSON.stringify({ accepted: false, updated: pass.review.updated + 1 }));
  assert.equal((await check({})).code, 'user_review');
  fs.writeFileSync(path.join(runs, run + '.review.json'), JSON.stringify({ by: 'user', accepted: true, updated: Date.now() }));
  assert.equal(cli(lead, run, '--redo', '补测试').code, 'user_review');
  assert.equal(e.calls().length, 0);
});
