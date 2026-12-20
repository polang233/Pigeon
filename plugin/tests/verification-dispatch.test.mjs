import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fakeApp, makeEnv, PIGEON, pigeon, until } from './helpers.mjs';

const order = { agent: 'codex', mode: 'dispatch' };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj));

async function setup(t, agent, { send = 'ask', ask = 'block', mode = 'verify', suggest } = {}) {
  const e = makeEnv({ mode, confirm: 'deny', settings: {
    connect: { v: 1 }, leads: [], agents: {
      [agent]: { added: { at: 1, places: ['config'] }, mcp: { send }, lastVerified: { agent: 'deepseek', started: 2, at: 3 } },
      codex: { added: { at: 1, places: [] } },
    },
  } });
  const app = await fakeApp({ ask, suggest });
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const closed = once(child, 'close');
      child.stdin.end();
      await closed;
    }));
    await app.close();
    e.cleanup();
  });
  const tmp = path.join(e.root, 'tmp'), project = path.join(e.root, 'sender-project');
  for (const dir of [tmp, project, e.pigeonHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(project, 'private.txt'), '仅供发件人使用');
  delete e.env.CLAUDE_CODE_SESSION_ID;
  Object.assign(e.env, { PIGEON_PORT: String(app.port), TMPDIR: tmp });
  // 从接收进程内部核对实际工作目录和环境，不能只看命令行的 -C。
  const witness = path.join(e.root, 'witness.json'), receiver = path.join(e.root, 'receiver.mjs');
  fs.writeFileSync(receiver, `#!/usr/bin/env node
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
fs.writeFileSync(${JSON.stringify(witness)}, JSON.stringify({ cwd: process.cwd(), files: fs.readdirSync('.'),
  check: process.env.PIGEON_CHECK_CLIENT, session: process.env.PIGEON_FROM_SESSION }));
process.exitCode = spawnSync(${JSON.stringify(e.env.PIGEON_CODEX_BIN)}, process.argv.slice(2), { stdio: 'inherit' }).status ?? 1;
`, { mode: 0o700 });
  e.env.PIGEON_CODEX_BIN = receiver;
  const command = path.join(e.pigeonHome, 'pigeon-mcp');
  fs.writeFileSync(command, '#!/bin/sh\nexec "$TEST_NODE" "$TEST_PIGEON" mcp "$@"\n', { mode: 0o700 });
  const args = ['--client', agent, '--place', 'config'];
  const config = path.join(e.root, '.gemini', agent === 'gemini' ? 'settings.json' : 'config/mcp_config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  const configure = patch => write(config, { mcpServers: { pigeon: { command, args, ...patch } } });
  configure();
  const settings = () => read(e.settingsFile);
  const change = patch => { const raw = settings(); patch(raw, raw.agents[agent]); write(e.settingsFile, raw); };
  function connect(argv = args, env = {}) {
    const child = spawn(command, argv, { cwd: project,
      env: { ...e.env, TEST_NODE: process.execPath, TEST_PIGEON: PIGEON, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    clients.push(child);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const reply = JSON.parse((await lines.next()).value);
      assert.equal(reply.id, id);
      assert.ok(reply.result, JSON.stringify(reply.error));
      return reply.result;
    }
    const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    const init = async () => {
      await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: agent, version: 'test' } });
      notify('notifications/initialized');
    };
    const tool = async (name, param = {}) => JSON.parse((await rpc('tools/call', { name, arguments: param })).content[0].text);
    return { init, rpc, notify, tool, who: () => tool('pigeon_whoami'), verify: (arg = order) => tool('pigeon_verify', arg),
      wait: band => tool('pigeon_wait', { band, timeout_min: 0.2 }) };
  }
  const open = async (...options) => {
    const c = connect(...options);
    await c.init();
    await c.who();
    return c;
  };
  return { ...e, app, args, tmp, witness, configure, change, settings, connect, open };
}

test('Antigravity 普通验证逐单审批，拒绝不启动，放行只启动一次，原连接等待才记账', async t => {
  const actions = ['block', 'release', 'block'];
  const e = await setup(t, 'antigravity', { ask: () => actions.shift() });
  const session = { PIGEON_FROM_AGENT: 'antigravity', PIGEON_FROM_SESSION: 'fixture-session' };
  const before = e.settings(), first = await e.open(e.args, session), other = await e.open(e.args, session);
  const me = await first.who();
  assert.equal(me.youAreLead, false);
  assert.equal(me.dispatch, 'ask');
  assert.equal((await first.verify({ agent: 'codex' })).ok, false);
  const blocked = await first.verify();
  assert.equal(blocked.outcome, 'refused');
  assert.equal(blocked.reason, 'blocked');
  assert.equal(e.calls().length, 0);
  assert.ok(!fs.existsSync(e.witness));
  const sent = await first.verify();
  assert.equal(sent.outcome, 'accepted', JSON.stringify(sent));
  const { band } = sent;
  const note = () => e.journal().notes.find(n => n.band === band);
  await until(() => note().state === 'home');
  assert.equal(e.app.asks.length, 2);
  const ask = e.app.asks[1];
  assert.deepEqual(ask.seen, ['asking']);
  assert.equal(ask.kind, 'relay');
  assert.equal(ask.band, band);
  assert.equal(ask.project, '');
  assert.equal(ask.from.agent, 'antigravity');
  assert.equal(ask.from.session, 'fixture-session');
  assert.equal(ask.to.agent, 'codex');
  assert.equal(note().to.cwd, undefined);
  assert.equal(note().ctx, undefined);
  assert.equal(e.calls().length, 1);
  const argv = e.calls()[0].argv, cwd = argv[argv.indexOf('-C') + 1];
  assert.equal(argv[0], 'exec');
  assert.equal(argv[argv.indexOf('-s') + 1], 'read-only');
  assert.equal(path.dirname(cwd), e.tmp);
  assert.match(path.basename(cwd), /^pigeon-check-/);
  assert.deepEqual(read(e.witness), { cwd: path.join(fs.realpathSync(e.tmp), path.basename(cwd)), files: [] });
  await until(() => !fs.existsSync(cwd));
  assert.equal(argv.at(-1), ask.text);
  assert.doesNotMatch(ask.text, /Pigeon 纸条|sender-project/);
  for (const result of [await other.wait(band), await first.tool('pigeon_read', { band })]) {
    assert.equal(result.outcome, 'unconfirmed');
    assert.equal(result.verification.retrieved, undefined);
    assert.match(result.next, /pigeon_wait/);
  }
  assert.equal(note().verification.matched, undefined);
  const got = await first.wait(band);
  assert.equal(got.outcome, 'answered', JSON.stringify(got));
  assert.match(got.answer, /^PIGEON-[0-9A-F]{12}$/);
  assert.ok(ask.text.includes(got.answer));
  const v = got.verification;
  assert.equal(v.purpose, 'dispatch');
  assert.equal(v.lead, 'antigravity');
  assert.equal(v.agent, 'codex');
  assert.equal(v.via, 'mcp');
  assert.equal(v.place, 'config');
  assert.equal(v.matched, true);
  assert.ok(v.retrieved >= note().created);
  assert.deepEqual(note().verification, v);
  assert.deepEqual(e.app.events.filter(x => x.band === band).at(-1).verification, v);
  assert.deepEqual((await first.wait(band)).verification, v);
  assert.equal((await first.verify()).outcome, 'refused');
  assert.equal(e.app.asks.length, 3);
  assert.equal(e.calls().length, 1);
  assert.equal(e.confirms().length, 0);
  assert.deepEqual(e.settings(), before);
});

test('Gemini CLI 直发只认本次 initialize 和 whoami，重握手后不能认领原单，升为指挥也不补记', async t => {
  const e = await setup(t, 'gemini', { send: 'yes' });
  e.change((_, a) => { delete a.lastVerified; });
  const c = e.connect();
  await c.who();
  assert.equal((await c.verify()).ok, false);
  c.notify('initialize', { clientInfo: { name: 'gemini' } });
  await c.who();
  assert.equal((await c.verify()).ok, false);
  await c.init();
  c.notify('tools/call', { name: 'pigeon_whoami' });
  const info = (await c.rpc('tools/list')).tools.find(x => x.name === 'pigeon_verify');
  assert.deepEqual(info.inputSchema.properties.mode.enum, ['dispatch']);
  assert.equal((await c.verify()).ok, false);
  const me = await c.who();
  assert.equal(me.youAreLead, false);
  assert.equal(me.dispatch, 'direct');
  assert.equal((await c.verify({ agent: 'codex', mode: 'other' })).ok, false);
  assert.equal((await c.verify({ ...order, agent: 'gemini' })).ok, false);
  const sent = await c.verify();
  const answer = await c.wait(sent.band);
  assert.equal(answer.outcome, 'answered', JSON.stringify(answer));
  assert.equal(answer.verification.lead, 'gemini');
  assert.equal(answer.verification.matched, true);
  const second = await c.verify();
  await c.init();
  await c.who();
  assert.equal((await c.wait(second.band)).outcome, 'unconfirmed');
  const third = await c.verify();
  await until(() => e.journal().notes.find(n => n.band === third.band)?.state === 'home');
  e.change(raw => { raw.leads = [{ agent: 'gemini', loft: 'local' }]; });
  assert.equal((await c.who()).youAreLead, true);
  assert.equal((await c.verify()).ok, false);
  assert.equal((await c.wait(third.band)).outcome, 'unconfirmed');
  assert.equal(e.settings().agents.gemini.lastVerified, undefined);
  assert.equal(e.calls().length, 3);
  assert.equal(e.app.asks.length, 0);
});

test('普通 CLI、探测、环境身份、握手推断、错位、未登记、配置无效和过期进程均不能验证发件', async t => {
  const e = await setup(t, 'gemini', { send: 'yes' });
  const env = { ...e.env, PIGEON_FROM_AGENT: 'gemini', PIGEON_FROM_PLACE: 'config', PIGEON_FROM_SOURCE: 'config' };
  const cli = await pigeon(['verify', '--mode=dispatch', '--agent=codex', '--json'], env);
  assert.equal(cli.code, 64);
  assert.equal(JSON.parse(cli.stdout).ok, false);
  for (const argv of [[], ['--place', 'config'], ['--client', 'gemini'], ['--client', 'gemini', '--place', 'acp'], [...e.args, '--probe']]) {
    const c = await e.open(argv);
    assert.equal((await c.verify()).ok, false, JSON.stringify(argv));
  }
  const inherited = await e.open(['--place', 'config'], env);
  assert.equal((await inherited.verify()).ok, false);
  const c = await e.open();
  for (const patch of [{ disabled: true }, { enabled: false }, { args: ['--client', 'antigravity', '--place', 'config'] },
    { args: ['--client', 'gemini', '--place', 'acp'] }, { command: '/not/pigeon' }]) {
    e.configure(patch);
    assert.equal((await c.verify()).ok, false);
  }
  e.configure();
  for (const added of [null, { places: [] }, { places: ['acp'] }]) {
    e.change((_, a) => { a.added = added; });
    assert.equal((await c.verify()).ok, false);
  }
  e.change((_, a) => { a.added = { places: ['config'], changedAt: Date.now() }; });
  await c.init();
  await c.who();
  assert.match((await c.verify()).error, /重新连接/);
  assert.equal(e.app.asks.length, 0);
  assert.equal(e.calls().length, 0);
  assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'journal.json')));
});

test('禁用任一方或禁止发件直接拒绝，审批中撤销也不启动，停用后不能取回记账', async t => {
  const e = await setup(t, 'antigravity', { ask: () => {
    e.change((_, a) => { a.mcp.send = 'no'; });
    return 'release';
  } });
  const c = await e.open();
  for (const agent of ['antigravity', 'codex']) {
    e.change(raw => { raw.devices = { off: { local: [agent] } }; });
    assert.equal((await c.verify()).ok, false);
  }
  e.change((raw, a) => { delete raw.devices; a.mcp.send = 'no'; });
  assert.equal((await c.verify()).reason, 'blocked');
  assert.equal(e.app.asks.length, 0);
  e.change((_, a) => { a.mcp.send = 'ask'; });
  assert.equal((await c.verify()).reason, 'blocked');
  assert.equal(e.app.asks.length, 1);
  assert.equal(e.calls().length, 0);
  e.change((_, a) => { a.mcp.send = 'yes'; });
  const { band } = await c.verify();
  await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
  e.configure({ disabled: true });
  assert.equal((await c.wait(band)).verification.retrieved, undefined);
  e.configure();
  e.change((_, a) => { a.mcp.send = 'no'; });
  assert.equal((await c.wait(band)).verification.matched, undefined);
  assert.equal(e.calls().length, 1);
});

test('直发仍遵守规则确认，暂停期间改为先问也不直接启动', async t => {
  const suggest = { kind: 'rule', rule: '验证需确认', suggested: 'codex@local', ask: true };
  const e = await setup(t, 'gemini', { send: 'yes', suggest });
  const c = await e.open();
  assert.equal((await c.verify()).reason, 'blocked');
  assert.equal(e.app.asks[0].rule, suggest.rule);
  suggest.ask = false;
  e.change(raw => { raw.paused = { all: true }; });
  const sent = await c.verify();
  assert.equal(sent.paused, true);
  e.change((raw, a) => { delete raw.paused; a.mcp.send = 'ask'; });
  assert.equal((await c.wait(sent.band)).outcome, 'refused');
  assert.equal(e.calls().length, 0);
});

test('同连接取回错误口令时记录不匹配，不写入指挥验证', async t => {
  const e = await setup(t, 'gemini', { mode: 'reply', send: 'yes' });
  const before = e.settings(), c = await e.open();
  const got = await c.wait((await c.verify()).band);
  assert.equal(got.outcome, 'failed');
  assert.equal(got.verification.matched, false);
  assert.ok(got.verification.retrieved);
  assert.deepEqual(e.settings(), before);
});
