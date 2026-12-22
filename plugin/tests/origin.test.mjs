// 发起对话的会话号：只记进 from.origin 供归类，不能当成派活身份或续聊凭据
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { callerOf, projectRoot, withOrigin } from '../scripts/lib/origin.mjs';
import { sender } from '../scripts/lib/common.mjs';
import { makeEnv, fakeApp, pigeon, PIGEON } from './helpers.mjs';

const TOP = '01900000-0000-7000-8000-000000000001', SUB = '01900000-0000-7000-8000-000000000002';
// Codex 0.179.0 实测的形状
const codexMeta = (session = TOP, root = TOP) => ({ threadId: session, sessionId: root,
  'x-codex-turn-metadata': { session_id: root, thread_id: session, thread_source: session === root ? 'user' : 'subagent' } });
const agyMeta = { 'antigravity.google/conversation_id': SUB, 'antigravity.google/root_conversation_id': TOP };

test('只从 Codex 和反重力的 _meta 取会话号，别的客户端和不像编号的都不认', () => {
  assert.deepEqual(callerOf('codex', codexMeta()), { session: TOP, root: TOP });
  assert.deepEqual(callerOf('codex', codexMeta(SUB, TOP)), { session: SUB, root: TOP });
  assert.deepEqual(callerOf('antigravity', agyMeta), { session: SUB, root: TOP });
  for (const agent of ['cursor', 'deepseek', 'opencode', 'unknown']) assert.equal(callerOf(agent, { ...codexMeta(), ...agyMeta }), null, agent);
  assert.equal(callerOf('antigravity', codexMeta()), null, '不混用别家的字段');
  for (const bad of [undefined, null, [], {}, { threadId: '../x' }, { threadId: 'pg-abcdef' }, { threadId: 1 }]) assert.equal(callerOf('codex', bad), null);
});

test('项目根：子目录算到仓库，工作树算回主仓库，不在仓库里就不写', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-origin-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'atlas'), wt = path.join(root, 'wt'), deep = path.join(main, '.local', 'video'), linked = path.join(wt, 'src');
  for (const d of [path.join(main, '.git', 'worktrees', 'wt'), deep, linked]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`);
  assert.equal(projectRoot(deep), main);
  assert.equal(projectRoot(linked), main);
  assert.equal(projectRoot(''), '');
  assert.equal(projectRoot('relative/dir'), '');
});

test('会话号只在 MCP 派活时采信；用户自己派的和身份不明的不记', () => {
  const env = { PIGEON_FROM_ORIGIN_SESSION: SUB, PIGEON_FROM_ORIGIN_ROOT: TOP };
  const from = { agent: 'antigravity', session: '', cwd: '' };
  assert.deepEqual(withOrigin(from, { ...env, PIGEON_VIA_MCP: '1' }).origin, { session: SUB, root: TOP });
  assert.equal(withOrigin(from, env).origin, undefined);
  for (const agent of ['you', 'unknown']) assert.equal(withOrigin({ ...from, agent }, { ...env, PIGEON_VIA_MCP: '1' }).origin, undefined);
  assert.equal(sender({ ...env, PIGEON_VIA_MCP: '1', PIGEON_FROM_AGENT: 'codex' }).session, '', '发件身份不看 origin');
});

// 起一个真的 pigeon mcp 子进程，逐条发请求；请求依次处理，回话按 id 对
async function mcp(t, args, askRelay = false) {
  const e = makeEnv({ settings: { post: { askRelay } } }), app = await fakeApp({ ask: 'release' });
  e.env.PIGEON_PORT = String(app.port);
  delete e.env.CLAUDE_CODE_SESSION_ID;
  const dsh = path.join(e.root, 'dsh.mjs');
  fs.writeFileSync(dsh, `#!/usr/bin/env node
import fs from 'node:fs';
fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(path.join(e.root, 'dsh-env.json'))}, JSON.stringify(process.env));
console.log(JSON.stringify({ type: 'session', sessionId: 's-1', cwd: process.cwd() }));
console.log(JSON.stringify({ type: 'final', sessionId: 's-1', reason: { kind: 'completed' }, text: '好了' }));
`, { mode: 0o755 });
  Object.assign(e.env, { PIGEON_DSH_BIN: dsh, PIGEON_FROM_ORIGIN_SESSION: SUB, PIGEON_FROM_ORIGIN_ROOT: SUB });
  const child = spawn(process.execPath, [PIGEON, 'mcp', ...args], { env: e.env, stdio: ['pipe', 'pipe', 'ignore'] }), waits = new Map();
  let buf = '', id = 0;
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) { const m = JSON.parse(buf.slice(0, nl)); waits.get(m.id)?.(m.result); }
  });
  const rpc = (method, params) => new Promise(r => { waits.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  t.after(async () => { child.kill(); await app.close(); e.cleanup(); });
  await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'codex-mcp-client' } });
  const create = (_meta, extra = {}) => rpc('tools/call', { name: 'pigeon_new', arguments: { agent: 'dsh', title: '转派', cwd: e.root, message: '看看', ...extra }, ...(_meta ? { _meta } : {}) });
  return { e, app, rpc, create, last: () => e.journal().notes.at(-1), all: () => e.journal().notes };
}

test('Codex 经 MCP 派活：每次按请求里的会话号记发起对话，身份仍是空会话，外层残留不混进来', async t => {
  const { e, create, all, rpc } = await mcp(t, ['--client', 'codex']);
  for (const meta of [codexMeta(), codexMeta(SUB, TOP), null]) {
    const r = await create(meta);
    assert.ok(!r.isError, r.content[0].text);
    assert.doesNotMatch(r.content[0].text, new RegExp(TOP), '回执里不带归类字段');
  }
  const notes = all().sort((a, b) => a.created - b.created);
  assert.equal(notes.length, 3);
  assert.deepEqual(notes.map(n => [n.from.agent, n.from.session || '', n.from.origin?.session, n.from.origin?.root]), [
    ['codex', '', TOP, TOP], ['codex', '', SUB, TOP], ['codex', '', undefined, undefined]]);
  const child = JSON.parse(fs.readFileSync(path.join(e.root, 'dsh-env.json'), 'utf8'));
  assert.ok(!Object.keys(child).some(k => k.startsWith('PIGEON_FROM_')), '归类用的编号不传给接活方');
  const log = await rpc('tools/call', { name: 'pigeon_log', arguments: {} });
  assert.doesNotMatch(log.content[0].text, new RegExp(TOP));
});

test('只凭握手自报名字的客户端，会话号不记，派活照样先问', async t => {
  const { app, create, last } = await mcp(t, [], true);
  await create(codexMeta());
  assert.equal(app.asks.length, 1);
  assert.equal(last().from.origin?.session, undefined);
});

test('自报的会话号不能冒充父任务的接活方', async t => {
  const e = makeEnv();
  t.after(() => e.cleanup());
  const id = 'pg-parent01', runs = path.join(e.pigeonHome, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, `${id}.meta.json`), JSON.stringify({ id, thread: TOP, status: 'running', chain: id, count: 1 }));
  const { CLAUDE_CODE_SESSION_ID, ...base } = e.env;
  const args = ['new', '--agent', 'dsh', '--title', '冒充', '--cwd', e.root, '--parent-id', id, '--json', '看看'];
  const mcpEnv = { ...base, PIGEON_VIA_MCP: '1', PIGEON_FROM_AGENT: 'codex', PIGEON_FROM_PLACE: 'config', PIGEON_FROM_SOURCE: 'config' };
  const forged = await pigeon(args, { ...mcpEnv, PIGEON_FROM_ORIGIN_SESSION: TOP, PIGEON_FROM_ORIGIN_ROOT: TOP });
  assert.notEqual(forged.code, 0);
  assert.match(forged.stdout + forged.stderr, /找不到当前发件人接到的这件任务/);
  // 对照：真的发件会话对得上时，过得了这一关
  const real = await pigeon(args, { ...mcpEnv, PIGEON_FROM_SESSION: TOP });
  assert.doesNotMatch(real.stdout + real.stderr, /找不到当前发件人接到的这件任务/);
});
