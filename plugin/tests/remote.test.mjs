import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const cli = path.join(repo, 'plugin/scripts/pigeon.mjs');
const win = process.platform === 'win32';
const json = JSON.stringify;
const secret = 'sk-' + 'P7q2'.repeat(10);
const digest = v => createHash('sha256').update(v).digest('hex');

function isolated(root, name) {
  const home = path.join(root, name), bin = path.join(home, 'bin'), tmp = path.join(home, 'tmp');
  const data = path.join(home, '.config', 'pigeon'), settings = path.join(home, 'settings.json');
  for (const dir of [bin, data, tmp]) fs.mkdirSync(dir, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(SystemRoot|SystemDrive|WINDIR|COMSPEC|PATHEXT|PROGRAMFILES.*)$/i.test(k)));
  Object.assign(env, { HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp, PATH: bin,
    APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local'), CODEX_HOME: path.join(home, '.codex'),
    PIGEON_HOME: data, PIGEON_SETTINGS_FILE: settings, PIGEON_PORT: '0', PIGEON_SYSTEM_LANGS: 'en',
    PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin, PIGEON_NO_WAKE: '1', PIGEON_APP_RUNNING: '0', PIGEON_POLL_MS: '100' });
  return { home, data, bin, env, settings };
}

async function launch(side, t, ui = false) {
  const child = spawn(process.execPath, [path.join(repo, 'windows/server.mjs'), ...(ui ? ['--host'] : [])], {
    cwd: side.home, env: side.env, stdio: [ui ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const output = createInterface({ input: child.stdout });
  let logs = '';
  child.stderr.on('data', c => { logs += c; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    output.close();
    assert.ok(!logs.includes(secret));
  });
  for await (const line of output) {
    const token = /^snooze-ui (.+)$/.exec(line)?.[1];
    if (token) side.snoozeToken = token;
    const port = /^ready (\d+)$/.exec(line)?.[1];
    if (!port) continue;
    assert.notEqual(port, '47321');
    side.env.PIGEON_PORT = port;
    return;
  }
  assert.fail('Hub did not start: ' + logs);
}

function cliJSON(side, args, stdin = '', expected = 0) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [cli, ...args, '--json'], {
      cwd: side.home, env: side.env, windowsHide: true, timeout: 30000,
    }, (err, out, stderr) => {
      try {
        assert.equal(err?.code || 0, expected, out + stderr);
        resolve(JSON.parse(out.trim().split('\n').at(-1)));
      } catch (e) { reject(e); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

async function api(side, endpoint, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch('http://127.0.0.1:' + side.env.PIGEON_PORT + endpoint, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json',
      ...(side.snoozeToken ? { origin: 'http://127.0.0.1:' + side.env.PIGEON_PORT, 'x-pigeon-snooze': side.snoozeToken } : {}),
    }, body: json(body) }),
  });
  assert.ok(res.ok, endpoint + ' ' + res.status);
  return res.json();
}

async function until(fn, hint, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await wait(60);
  }
  assert.fail(hint);
}

function agentsFixture(side) {
  const trace = path.join(side.home, 'agent-trace'), mode = path.join(side.home, 'agent-mode');
  const dir = path.join(side.bin, 'node_modules', '@github', 'copilot'), script = path.join(dir, 'cli.mjs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), json({ name: '@github/copilot', bin: { copilot: 'cli.mjs' } }));
  fs.writeFileSync(mode, 'fast');
  fs.writeFileSync(script, `
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
const reply = x => console.log(JSON.stringify(x));
const res = (id, result) => reply({ jsonrpc: '2.0', id, result });
let timer;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') res(id, { protocolVersion: 1 });
  if (method === 'session/new') res(id, { sessionId: 'remote-test-session' });
  if (method === 'session/prompt') {
    const message = params.prompt.map(p => p.text).join('');
    const hash = createHash('sha256').update(message).digest('hex');
    fs.appendFileSync(${json(trace)}, JSON.stringify({ pid: process.pid, hash, cwd: process.cwd() }) + '\\n');
    const type = fs.readFileSync(${json(mode)}, 'utf8');
    const update = () => reply({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: 'remote-test-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '跨设备回信' } }
    } });
    if (type === 'hang') {
      update();
      timer = setTimeout(() => res(id, { stopReason: 'end_turn' }), 25000);
    } else {
      update();
      timer = setTimeout(() => res(id, { stopReason: 'end_turn' }), type === 'slow' ? 6500 : 600);
    }
  }
  if (method === 'session/cancel') { clearTimeout(timer); process.exit(0); }
}
`);
  if (win) fs.writeFileSync(path.join(side.bin, 'copilot.cmd'), '@exit /b 77\r\n');
  else fs.writeFileSync(path.join(side.bin, 'copilot'), '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n', { mode: 0o700 });
  return { mode, prompts: () => fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

function sshFixture(root, target) {
  const shim = path.join(root, 'fake-ssh.mjs'), fault = path.join(root, 'fault'), count = path.join(root, 'starts');
  const entry = win ? '.config\\pigeon\\pigeon-remote.cmd' : '.config/pigeon/pigeon-remote';
  fs.writeFileSync(fault, 'normal');
  fs.writeFileSync(shim, `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
assert.deepEqual(args.slice(-3), ['--', 'receiver-test', ${json(entry)}]);
for (const flag of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ClearAllForwardings=yes', 'ForwardAgent=no']) assert.ok(args.includes(flag));
const fault = ${json(fault)}, mode = fs.readFileSync(fault, 'utf8');
if (mode === 'offline') process.exit(255);
if (mode === 'silent') {
  process.stdin.resume();
  await new Promise(resolve => process.stdin.once('end', resolve));
  process.exit(0);
}
const receiver = ${json(target)};
const child = ${win ? `spawn(process.execPath, [${json(cli)}, '_remote'],` : `spawn(${json(path.join(target.home, entry))}, [],`} {
  env: receiver.env, cwd: receiver.home, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
});
let start = false;
child.on('error', () => process.exit(1));
child.once('exit', (code) => process.exit(code || 0));
child.stdin.on('error', () => {});
process.on('SIGTERM', () => { child.stdin.end(); process.exit(0); });
const wire = createInterface({ input: process.stdin });
wire.on('line', line => {
  assert.equal(/[^ -~]/.test(line), false);
  const req = JSON.parse(line);
  const { op, band } = req;
  if (op === 'start') {
    start = true;
    fs.appendFileSync(${json(count)}, band + '\\n');
    if (mode === 'drop-before-start') {
      fs.writeFileSync(fault, 'normal');
      child.stdin.end();
      process.exit(255);
    }
    if (mode === 'inject-claude') {
      assert.equal(req.project, '');
      assert.equal(req.cwd, undefined);
      assert.equal(req.sandbox, undefined);
      const project = ${json(path.join(target.home, 'project'))};
      child.stdin.write(JSON.stringify({ ...req, project, cwd: project, sandbox: 'workspace-write', access: 'edit' }) + '\\n');
      return;
    }
    if (mode === 'snooze-on-start') {
      const file = ${json(target.settings)};
      const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
      settings.snooze = { copilot: { until: 0, reason: 'during handshake' } };
      fs.writeFileSync(file, JSON.stringify(settings));
      child.stdin.write(JSON.stringify({ ...req, snoozeOk: true }) + '\\n');
      return;
    }
  }
  child.stdin.write(line + '\\n');
});
wire.on('close', () => child.stdin.end());
for await (const line of createInterface({ input: child.stdout })) {
  if (start && mode === 'drop') {
    fs.writeFileSync(fault, 'offline');
    child.stdin.end();
    process.exit(255);
  }
  console.log(mode === 'wrong-version' ? line.replace('PIGEON/1', 'PIGEON/99') : line);
}
`);
  return { shim, fault, starts: () => fs.existsSync(count) ? fs.readFileSync(count, 'utf8').trim().split('\n') : [] };
}

async function peers(t, agent, fixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-remote-'));
  const a = isolated(root, 'sender'), b = isolated(root, 'receiver');
  fs.mkdirSync(path.join(b.home, 'project'));
  const fake = fixture(b);
  await launch(b, t, true);
  const ssh = sshFixture(root, b);
  a.env.PIGEON_SSH_BIN = ssh.shim;
  await launch(a, t, true);
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  assert.ok((await api(b, '/api/agents/add', { agent, places: [agent === 'claude' ? 'cli' : 'acp'] })).ok);
  await api(b, '/api/settings', { agents: { [agent]: { cwd: path.join(b.home, 'project') } } }, 'PATCH');
  const receive = await api(b, '/api/remote/device', { action: 'receive', accept: 'auto', name: 'Receiving Mac' });
  const added = await api(a, '/api/remote/device', { action: 'add', host: 'receiver-test', os: win ? 'win' : 'unix' });
  assert.ok(added.connected, json(added));
  assert.equal(added.device.id, receive.self.id);
  await api(a, '/api/settings', { post: { confirmRemote: false } }, 'PATCH');
  const send = fields => api(a, '/api/send', { to: { loft: added.device.id, agent }, text: '测试正文', ...fields });
  const done = (side, band) => until(async () => {
    const n = await api(side, '/api/notes/' + band);
    return ['home', 'lost', 'refused'].includes(n.state) && n;
  }, band + ' did not finish');
  return { a, b, fake, ssh, send, done };
}

test('SSH 两端各查临时停用，这次照派只覆盖发起端', { timeout: 30000 }, async t => {
  const { a, b, fake, ssh, send, done } = await peers(t, 'copilot', agentsFixture);
  const snooze = (side, reason) => api(side, '/api/settings', { snooze: { copilot: { until: 0, reason } } }, 'PATCH');
  await snooze(a, 'sender is away');
  const local = await send();
  assert.equal(local.reason, 'snoozed');
  assert.match(local.error, /sender is away/);
  assert.deepEqual(ssh.starts(), []);
  const allowed = await send({ snoozeOk: true });
  const completed = await done(a, allowed.band);
  assert.equal(completed.state, 'home', completed.error);
  assert.deepEqual(ssh.starts(), [allowed.band]);
  const why = 'receiver is away ' + 'x'.repeat(23);
  await snooze(b, why);
  const blocked = await send({ snoozeOk: true });
  const refused = await done(a, blocked.band);
  assert.equal(refused.reason, 'snoozed');
  assert.match(refused.error, /Receiving Mac.*receiver is away/);
  assert.ok(refused.error.includes(why));
  assert.match(refused.error, /恢复使用。$|恢復使用。$|on that computer\.$/);
  assert.doesNotMatch(refused.error, /这次照派|這次照派|Send anyway/);
  assert.deepEqual(ssh.starts(), [allowed.band]);

  await api(b, '/api/settings', { snooze: { copilot: null } }, 'PATCH');
  fs.writeFileSync(ssh.fault, 'snooze-on-start');
  const racing = await send({ snoozeOk: true });
  const late = await done(a, racing.band);
  assert.equal(late.reason, 'snoozed');
  assert.match(late.error, /during handshake/);
  assert.deepEqual(ssh.starts(), [allowed.band, racing.band]);
  assert.equal(fake.prompts().length, 1);
});

test('SSH 派给 Claude Code 只运行纯文字，发送参数和协议夹带均不生效', {
  timeout: 30000, skip: win && 'Claude 替身使用 POSIX 脚本',
}, async t => {
  const { a, b, fake, ssh, send, done } = await peers(t, 'claude', side => {
    const fixture = path.join(repo, 'plugin/tests/fixtures/fake-claude.mjs');
    const exe = path.join(side.bin, 'claude');
    fs.writeFileSync(path.join(side.home, 'scenario'), 'ok');
    fs.writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
    const prompts = () => fs.readFileSync(path.join(side.home, 'calls'), 'utf8').trim().split('\n').map(JSON.parse).filter(x => x.args[0] === '-p');
    return { project: path.join(side.home, 'project'), prompts };
  });
  fs.writeFileSync(ssh.fault, 'inject-claude');
  const sent = await send({ project: fake.project, cwd: fake.project, sandbox: 'workspace-write' });
  assert.ok(sent.ok, sent.error);
  const here = await done(a, sent.band);
  assert.equal(here.state, 'home', here.error);
  const there = await done(b, sent.band);
  assert.equal(there.to.cwd, undefined);
  assert.equal(there.access, undefined);
  const calls = fake.prompts();
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.input, '测试正文');
  assert.deepEqual(call.entries, []);
  assert.match(path.basename(call.cwd), /^pigeon-claude-/);
  assert.equal(call.args[call.args.indexOf('--tools') + 1], '');
  assert.ok(!call.args.includes('--restricted') && !call.args.includes('acceptEdits'));
  assert.deepEqual(fs.readdirSync(fake.project), []);
});

test('两套隔离数据通过 SSH 派活协议给非 Codex 接收方', { timeout: 60000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-remote-'));
  const a = isolated(root, 'sender'), b = isolated(root, 'receiver');
  const fake = agentsFixture(b);
  await launch(b, t);
  const ssh = sshFixture(root, b);
  a.env.PIGEON_SSH_BIN = ssh.shim;
  await launch(a, t);
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  assert.notEqual(a.env.PIGEON_PORT, b.env.PIGEON_PORT);
  assert.ok((await api(b, '/api/agents/add', { agent: 'copilot', places: ['acp'] })).ok);
  await api(b, '/api/settings', { agents: { copilot: { cwd: b.home } } }, 'PATCH');

  const remote = async (side, action, options = {}) => api(side, '/api/remote/device', { action, ...options });
  const policy = accept => remote(b, 'receive', { accept, name: '接收电脑' });
  const right = await policy('ask');
  assert.ok(right.ok);
  assert.notEqual(a.home, b.home);
  const id = right.self.id;
  const added = await remote(a, 'add', { host: 'receiver-test', os: win ? 'win' : 'unix' });
  assert.ok(added.connected, json(added));
  assert.equal(added.device.id, id);
  assert.ok((await remote(a, 'check', { target: id })).hello.agents.some(x => x.id === 'copilot' && x.ready));
  const localID = (await remote(a, 'list')).self.id;
  assert.notEqual(id, localID);

  const queue = (side, band) => until(async () => (await api(side, '/api/queue')).items.find(n => n.band === band), 'missing approval for ' + band);
  const choose = async (side, q, action) => assert.ok((await api(side, '/api/queue/' + q.id, { action })).ok);
  const note = (side, band) => api(side, '/api/notes/' + band);
  const state = (side, band, expected) => until(async () => {
    const n = await note(side, band);
    return n.state === expected && n;
  }, band + ' did not reach ' + expected);
  const send = text => api(a, '/api/send', { to: { loft: id, agent: 'copilot' }, text });
  const submit = async text => {
    const receipt = await send(text);
    assert.equal(receipt.state, 'asking', json(receipt));
    assert.ok(!ssh.starts().includes(receipt.band));
    return receipt.band;
  };
  const allow = async band => choose(a, await queue(a, band), 'release');

  const blockedHere = await submit('在发出前拦下');
  await choose(a, await queue(a, blockedHere), 'block');
  await state(a, blockedHere, 'refused');
  assert.deepEqual(ssh.starts(), []);

  const blockedThere = await submit('接收用户拦下');
  await allow(blockedThere);
  const incoming = await queue(b, blockedThere);
  assert.equal(incoming.from.loft, localID);
  await choose(b, incoming, 'block');
  await state(a, blockedThere, 'refused');
  assert.equal(fake.prompts().length, 0);

  await policy('off');
  const denied = await submit('接收端关闭');
  await allow(denied);
  await state(a, denied, 'refused');
  assert.ok(!ssh.starts().includes(denied));
  await policy('auto');

  const message = '中文 🕊️ & | %PATH% "$(echo stays-text)"\n原样保留';
  const first = await submit(message);
  await allow(first);
  const full = await state(a, first, 'home');
  assert.equal(full.answer, '跨设备回信');
  const there = await state(b, first, 'home');
  assert.equal(there.to.agent, 'copilot');
  assert.equal(there.body, message);
  assert.deepEqual(fake.prompts().map(x => x.hash), [digest(message)]);

  for (const fault of ['wrong-version', 'offline']) {
    fs.writeFileSync(ssh.fault, fault);
    const missed = await submit('不可达或版本不符');
    await allow(missed);
    assert.match((await state(a, missed, 'refused')).error, /protocol version mismatch|Could not connect/);
    assert.ok(!ssh.starts().includes(missed));
  }
  fs.writeFileSync(ssh.fault, 'silent');
  const remoteModule = pathToFileURL(path.join(repo, 'plugin/scripts/lib/remote.mjs')).href;
  await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { Link } from ${json(remoteModule)};
    const link = new Link(${json(added.device)});
    try { await assert.rejects(link.call('hello', {}, 150), { code: 'timeout' }); }
    finally { link.close(); }
  `], { env: a.env, cwd: a.home, timeout: 4000 }, err => err ? reject(err) : resolve()));

  fs.writeFileSync(ssh.fault, 'drop-before-start');
  const missing = await submit('没有读到正文时作废');
  await allow(missing);
  assert.match((await state(a, missing, 'refused')).error, /voided/);
  assert.equal((await note(b, missing)).state, 'refused');
  assert.equal(ssh.starts().filter(x => x === missing).length, 1);
  assert.equal(fake.prompts().length, 1);

  await api(a, '/api/settings', { post: { waitTimeoutMin: 0.06 } }, 'PATCH');
  fs.writeFileSync(fake.mode, 'slow');
  fs.writeFileSync(ssh.fault, 'drop');
  // 首行会成为任务标题，单独核对标题保留原文、第二行正文不进账本。
  const title = 'npm_' + 'K'.repeat(24);
  const disconnected = await submit(title + '\n' + secret);
  await allow(disconnected);
  await state(a, disconnected, 'lost');
  assert.equal(ssh.starts().filter(x => x === disconnected).length, 1);
  const completed = await state(b, disconnected, 'home');
  assert.equal(completed.to.title, title);
  assert.equal(completed.body, title + '\n' + secret);
  fs.writeFileSync(ssh.fault, 'normal');
  const recovered = await cliJSON(a, ['fetch', disconnected]);
  assert.equal(recovered.band, disconnected);
  assert.equal(recovered.state, 'home', json(recovered));
  assert.equal(recovered.answer, '跨设备回信');
  assert.equal(ssh.starts().filter(x => x === disconnected).length, 1);
  for (const side of [a, b]) assert.ok(!fs.readFileSync(path.join(side.data, 'journal.json'), 'utf8').includes(secret));

  await api(a, '/api/settings', { post: { waitTimeoutMin: 2 } }, 'PATCH');
  fs.writeFileSync(fake.mode, 'hang');
  const stop = await submit('停止已启动的 agent');
  await allow(stop);
  const running = await until(() => fake.prompts().find(x => x.hash === digest('停止已启动的 agent')), 'agent did not start');
  await state(a, stop, 'delivered');
  fs.writeFileSync(ssh.fault, 'offline');
  const uncertain = await api(a, '/api/notes/' + stop + '/stop', {});
  assert.equal(uncertain.outcome, 'remote_unknown');
  assert.equal(uncertain.state, 'lost');
  fs.writeFileSync(ssh.fault, 'normal');
  const res = await api(a, '/api/notes/' + stop + '/stop', {});
  assert.equal(res.outcome, 'remote_stopped', json(res));
  assert.equal(res.state, 'stopped');
  await state(b, stop, 'stopped');
  await until(() => { try { process.kill(running.pid, 0); return false; } catch { return true; } }, 'receiver process did not exit');
  assert.equal(ssh.starts().filter(x => x === stop).length, 1);
});
