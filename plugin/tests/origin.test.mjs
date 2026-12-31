// 发起对话的会话号：只记进 from.origin 供归类，不能当成派活身份或续聊凭据
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { callerOf, channelOrigin, projectRoot, withOrigin } from '../scripts/lib/origin.mjs';
import { sender } from '../scripts/lib/common.mjs';
import { makeEnv, fakeApp, pigeon, until, PIGEON } from './helpers.mjs';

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

// 假的 DSH：记下收到的环境变量，马上回一句
function fakeDsh(e) {
  const dsh = path.join(e.root, 'dsh.mjs');
  fs.writeFileSync(dsh, `#!/usr/bin/env node
import fs from 'node:fs';
fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(path.join(e.root, 'dsh-env.json'))}, JSON.stringify(process.env));
console.log(JSON.stringify({ type: 'session', sessionId: 's-1', cwd: process.cwd() }));
console.log(JSON.stringify({ type: 'final', sessionId: 's-1', reason: { kind: 'completed' }, text: '好了' }));
`, { mode: 0o755 });
  return dsh;
}

// 起一个真的 pigeon mcp 子进程，逐条发请求；请求依次处理，回话按 id 对
async function mcp(t, args, askRelay = false) {
  const e = makeEnv({ settings: { post: { askRelay } } }), app = await fakeApp({ ask: 'release' });
  e.env.PIGEON_PORT = String(app.port);
  delete e.env.CLAUDE_CODE_SESSION_ID;
  const dsh = fakeDsh(e);
  Object.assign(e.env, { PIGEON_DSH_BIN: dsh, PIGEON_FROM_ORIGIN_SESSION: SUB, PIGEON_FROM_ORIGIN_ROOT: SUB });
  const child = spawn(process.execPath, [PIGEON, 'mcp', ...args], { env: e.env, stdio: ['pipe', 'pipe', 'ignore'] }), waits = new Map();
  let buf = '', id = 0;
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) { const m = JSON.parse(buf.slice(0, nl)); waits.get(m.id)?.(m.result); }
  });
  const rpc = (method, params) => new Promise(r => { waits.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  t.after(async () => { child.kill(); await app.close(); await e.cleanup({ wait:true }); });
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
  // 派活不等对方做完，假的 DSH 可能还没写完
  const child = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(e.root, 'dsh-env.json'), 'utf8')); } catch { return null; } });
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

/* ---------- 你在应用的对话频道里派的活 ---------- */
const CHAN = { loft: 'local', agent: 'codex', session: TOP, root: TOP };
async function appSend(t, { origins = {}, settings = {} } = {}) {
  const e = makeEnv({ settings }), app = await fakeApp({ ask: 'release', origins });
  const { CLAUDE_CODE_SESSION_ID, ...env } = e.env;
  Object.assign(env, { PIGEON_PORT: String(app.port), PIGEON_DSH_BIN: fakeDsh(e) });
  t.after(async () => { await app.close(); await e.cleanup({ wait:true }); });
  const note = band => e.journal().notes.find(n => n.band === band);
  const json = async (args, more) => {
    const r = await pigeon([...args, '--json'], { ...env, ...more });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return note(JSON.parse(r.stdout.trim().split('\n').at(-1)).band);
  };
  const create = (more, args = []) => json(['new', '--agent=dsh', '--title=看看', `--cwd=${e.root}`, ...args, '看看'], { PIGEON_FROM_AGENT: 'you', ...more });
  return { e, app, note, json, create };
}

test('应用在对话频道里派的活：凭发送号取到频道的对话，发件人仍是你，会话仍是空的', async t => {
  const { e, app, create, note } = await appSend(t, { origins: { 'send-1': { ...CHAN, session: SUB } } });
  const n = await create({ PIGEON_SEND_ID: 'send-1' });
  assert.deepEqual(n.from, { loft: 'local', agent: 'you', session: '', title: '', origin: { ...CHAN, session: SUB } });
  await until(() => note(n.band).state === 'home');
  assert.equal(note(n.band).from.origin.root, TOP, '交回后还在');
  assert.ok(app.events.some(x => x.band === n.band && x.from?.origin?.root === TOP), '上报给应用的也带着');
  const child = fs.readFileSync(path.join(e.root, 'dsh-env.json'), 'utf8');
  assert.ok(!child.includes(TOP) && !child.includes('send-1'), '不传给接活方');
  assert.equal((await create({ PIGEON_SEND_ID: 'send-1' })).from.origin, undefined, '发送号只能用一次');
});

test('命令行环境、标题和正文都写不进频道的对话', async t => {
  const { create } = await appSend(t);
  const forged = { PIGEON_FROM_ORIGIN_SESSION: TOP, PIGEON_FROM_ORIGIN_ROOT: TOP, PIGEON_FROM_SESSION: TOP };
  for (const more of [forged, { ...forged, PIGEON_SEND_ID: 'made-up' }, { ...forged, PIGEON_FROM_AGENT: '' }]) {
    const n = await create(more, [`--reason=origin ${JSON.stringify(CHAN)}`, `--title=${JSON.stringify({ origin: CHAN })}`]);
    assert.equal(n.from.agent, 'you');
    assert.equal(n.from.session, '');
    assert.equal(n.from.origin, undefined);
  }
});

test('频道的对话编号要核对格式', () => {
  assert.deepEqual(channelOrigin({ agent: 'codex', session: TOP }), CHAN);
  for (const bad of [null, [], 'x', {}, { ...CHAN, agent: 'you' }, { ...CHAN, agent: 'nobody' }, { ...CHAN, session: '' }, { ...CHAN, session: '../x' },
    { ...CHAN, session: 'a b' }, { ...CHAN, session: `${TOP}\n` }, { ...CHAN, session: 'x'.repeat(129) }, { ...CHAN, session: 1 }, { ...CHAN, root: '--x' }, { ...CHAN, loft: 'a\u0000' }]) {
    assert.equal(channelOrigin(bad), null, JSON.stringify(bad));
  }
});

test('重发留在原来的频道：应用派的和对话派的都从原任务取，不改发件人', async t => {
  const { create, json } = await appSend(t, { origins: { 'send-1': CHAN } });
  const you = { PIGEON_FROM_AGENT: 'you' };
  const first = await create({ PIGEON_SEND_ID: 'send-1' });
  const again = await json(['resend', first.band], you);
  assert.equal(again.retry_of, first.band);
  assert.deepEqual(again.from, first.from);
  assert.deepEqual((await json(['resend', again.band], you)).from.origin, CHAN, '重发的再重发');
  const mine = await create({ PIGEON_VIA_MCP: '1', PIGEON_FROM_AGENT: 'codex', PIGEON_FROM_SOURCE: 'config', PIGEON_FROM_PLACE: 'config', PIGEON_FROM_ORIGIN_SESSION: SUB, PIGEON_FROM_ORIGIN_ROOT: TOP });
  assert.equal(mine.from.agent, 'codex');
  const redo = await json(['resend', mine.band], you);
  assert.deepEqual([redo.from.agent, redo.from.session, redo.from.origin], ['you', '', { ...CHAN, session: SUB }]);
  assert.equal((await json(['resend', (await create({})).band], you)).from.origin, undefined, '目录频道的还在目录频道');
});

test('暂停后继续：排着时和送出后都在原来的频道', async t => {
  const { e, create, note } = await appSend(t, { origins: { 'send-1': CHAN }, settings: { paused: { all: true } } });
  const n = await create({ PIGEON_SEND_ID: 'send-1' });
  assert.equal(n.paused, true);
  assert.deepEqual(n.from.origin, CHAN);
  fs.writeFileSync(e.settingsFile, JSON.stringify({ version: 1, paused: { all: false } }));
  await until(() => note(n.band).state === 'home', 20000);
  assert.deepEqual(note(n.band).from.origin, CHAN);
});
