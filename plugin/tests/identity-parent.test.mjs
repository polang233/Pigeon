import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { childAgentEnv } from '../scripts/lib/common.mjs';
import { fakeApp, makeEnv, pigeon, PIGEON, until } from './helpers.mjs';

async function mcp(t, env, cwd, configured = true) {
  const args = configured ? ['--client=codex', '--place=config'] : [];
  const child = spawn(process.execPath, [PIGEON, 'mcp', ...args], { env, cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'close');
  t.after(async () => { child.kill(); await exited; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value } = await lines.next();
    assert.ok(value, `MCP 没有回复 ${method}`);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    assert.ok(response.result, value);
    return response.result;
  }
  await request('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'codex' } });
  return async (name, args) => JSON.parse((await request('tools/call', { name, arguments: args })).content[0].text);
}

test('OpenCode 续聊只认发件会话，MCP 的父编号只用于连任务链', { timeout: 20000 }, async t => {
  const e = makeEnv({ settings: {
    connect: { v: 1 },
    leads: [{ agent: 'codex', loft: 'local' }],
    agents: { codex: { added: { places: ['config'], at: 1 } }, opencode: { added: { places: ['acp'], at: 1 }, resume: true } },
  } });
  t.after(e.cleanup);
  const app = await fakeApp({ ask: 'release' });
  t.after(app.close);
  const bin = path.join(e.root, 'bin');
  const trace = path.join(e.root, 'acp.jsonl');
  const fixture = new URL('./fixtures/fake-acp-load.mjs', import.meta.url);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'opencode'), `#!/usr/bin/env node
process.env.ACP_TRACE = ${JSON.stringify(trace)};
import(${JSON.stringify(fixture.href)});
`, { mode: 0o700 });
  const env = {
    ...e.env, PIGEON_PORT: String(app.port), PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin,
    PIGEON_DSH_BIN: '', PIGEON_FROM_CWD: e.root,
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  const methods = () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line).method);
  async function done(receipt) {
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    const row = await until(() => e.journal().notes.find(n => n.band === receipt.band && ['home', 'lost', 'refused'].includes(n.state)));
    assert.equal(row.state, 'home', row.error || JSON.stringify(row));
    return row;
  }
  async function cli(args, context = env) {
    const r = await pigeon([...args, '--json'], context);
    assert.ok(r.stdout, r.stderr);
    return JSON.parse(r.stdout);
  }

  const parent = await done(await cli(['new', '--cwd', e.root, '父任务']));
  assert.ok(parent.to.session);
  const worker = childAgentEnv('codex', parent.band, env);
  const workerMcp = await mcp(t, worker, e.root);
  const first = await done(await workerMcp('pigeon_new', {
    agent: 'opencode', title: '首轮', message: '首轮', cwd: e.root,
  }));
  assert.equal(first.to.acpResume, true);
  assert.deepEqual([first.parent_id, first.chain, first.count, first.from.session],
    [parent.band, parent.band, 2, parent.to.session]);

  const send = { to: first.band, message: '后续', parent_id: parent.band };
  const anonymous = await mcp(t, env, e.root);
  const another = await mcp(t, { ...env, CODEX_THREAD_ID: '另一个会话' }, e.root);
  const handshake = await mcp(t, { ...worker, CODEX_THREAD_ID: parent.to.session }, e.root, false);
  const otherWorker = await mcp(t, { ...worker, PIGEON_WORKER_AGENT: 'deepseek', CODEX_THREAD_ID: parent.to.session }, e.root);
  const before = e.journal().notes.map(n => n.band);
  assert.equal((await anonymous('pigeon_send', { to: first.band, message: '后续' })).ok, false);
  for (const caller of [anonymous, another, handshake, otherWorker]) {
    const result = await caller('pigeon_send', send);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.error, /parent-id/);
  }
  assert.deepEqual(e.journal().notes.map(n => n.band), before);
  assert.deepEqual(methods(), ['initialize', 'session/new', 'session/prompt']);

  const owner = await mcp(t, { ...env, CODEX_THREAD_ID: parent.to.session }, e.root);
  const next = await done(await owner('pigeon_send', send));
  assert.deepEqual([next.parent_id, next.from.session, next.to.session], [parent.band, parent.to.session, first.band]);
  const continued = await done(await workerMcp('pigeon_send', { to: next.band, message: '续聊' }));
  assert.deepEqual([continued.parent_id, continued.from.session, continued.to.session], [parent.band, parent.to.session, first.band]);
  assert.deepEqual(methods(), [
    'initialize', 'session/new', 'session/prompt',
    'initialize', 'session/load', 'session/prompt',
    'initialize', 'session/load', 'session/prompt',
  ]);
});

test('项目目录经符号链接时 OpenCode 仍能续聊，真正换了目录仍被拒绝', { timeout: 20000 }, async t => {
  const e = makeEnv({ settings: {
    connect: { v: 1 },
    leads: [{ agent: 'codex', loft: 'local' }],
    agents: { codex: { added: { places: ['config'], at: 1 } }, opencode: { added: { places: ['acp'], at: 1 }, resume: true } },
  } });
  t.after(e.cleanup);
  const app = await fakeApp({ ask: 'release' });
  t.after(app.close);
  const bin = path.join(e.root, 'bin');
  const trace = path.join(e.root, 'acp.jsonl');
  const fixture = new URL('./fixtures/fake-acp-load.mjs', import.meta.url);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'opencode'), `#!/usr/bin/env node
process.env.ACP_TRACE = ${JSON.stringify(trace)};
import(${JSON.stringify(fixture.href)});
`, { mode: 0o700 });
  // 用户经链接打开项目：pigeon_new 带的是链接路径，之后 MCP 进程自己的 cwd 是真实路径。
  const real = path.join(e.root, 'proj'), other = path.join(e.root, 'other'), link = path.join(e.root, 'proj-link');
  fs.mkdirSync(real);
  fs.mkdirSync(other);
  fs.symlinkSync(real, link, 'dir');
  const env = { ...e.env, PIGEON_PORT: String(app.port), PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin,
    PIGEON_DSH_BIN: '', CODEX_THREAD_ID: '发件会话' };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.PIGEON_FROM_CWD;
  const methods = () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line).method);
  async function done(receipt) {
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    const row = await until(() => e.journal().notes.find(n => n.band === receipt.band && ['home', 'lost', 'refused'].includes(n.state)));
    assert.equal(row.state, 'home', row.error || JSON.stringify(row));
    return row;
  }

  const atLink = await mcp(t, env, link);
  const first = await done(await atLink('pigeon_new', { agent: 'opencode', title: '首轮', message: '首轮', cwd: link }));
  assert.equal(first.to.acpResume, true);
  assert.equal(first.from.cwd, link);
  const next = await done(await atLink('pigeon_send', { to: first.band, message: '续聊' }));
  assert.equal(next.from.cwd, fs.realpathSync(link));
  assert.deepEqual(methods(), ['initialize', 'session/new', 'session/prompt', 'initialize', 'session/load', 'session/prompt']);

  // 同一会话换到别的目录发，或链接改指向别的目录，都不能续上原会话。
  const before = e.journal().notes.map(n => n.band);
  const atOther = await mcp(t, env, other);
  const moved = await atOther('pigeon_send', { to: first.band, message: '换目录' });
  assert.equal(moved.ok, false, JSON.stringify(moved));
  assert.match(moved.error, /无法继续/);
  fs.unlinkSync(link);
  fs.symlinkSync(other, link, 'dir');
  const relinked = await atLink('pigeon_send', { to: first.band, message: '链接改了' });
  assert.equal(relinked.ok, false, JSON.stringify(relinked));
  assert.match(relinked.error, /无法继续/);
  assert.deepEqual(e.journal().notes.map(n => n.band), before);
  assert.equal(methods().length, 6);
});
