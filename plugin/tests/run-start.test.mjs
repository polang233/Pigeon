// 从命令入口验证启动前后的记录、授权和并发。只用临时目录、假应用和假 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeEnv, fakeApp, pigeon, until } from './helpers.mjs';
import { createReportQueue, liveRuns } from '../scripts/lib/run.mjs';

async function setup(t, { ask = 'release', settings = {} } = {}) {
  const e = makeEnv({ settings });
  t.after(e.cleanup);
  const app = await fakeApp({ ask, suggest: { kind: 'lead' } });
  t.after(app.close);
  const env = { ...e.env, PIGEON_PORT: String(app.port) };
  for (const k of Object.keys(env)) {
    if (/^(PIGEON_(FROM_|VIA_MCP|WORKER_AGENT|TASK_ID|BAND|SEND_ID)|CODEX_(THREAD|SESSION)_ID)/.test(k)) delete env[k];
  }
  const runs = path.join(e.pigeonHome, 'runs');
  const running = path.join(e.pigeonHome, 'running');
  const file = (id, suffix) => path.join(runs, id + '.' + suffix);
  const meta = id => JSON.parse(fs.readFileSync(file(id, 'meta.json'), 'utf8'));
  const events = id => app.events.filter(ev => ev.hook_event_name === 'PigeonRun' && ev.task_id === id);
  const run = (brief, extra = {}, args = []) => pigeon(['run', '--json', '--cwd', e.root, ...args, '--', brief], { ...env, ...extra });
  return { ...e, app, env, runs, running, file, meta, events, run };
}

function checkEarly(e, r, code, reason) {
  assert.equal(r.code, code);
  const { id, status, summary } = JSON.parse(r.stdout);
  assert.match(id, /^pg-/);
  assert.equal(status, code === 5 ? 'stopped' : 'failed');
  assert.match(summary, reason);
  const m = e.meta(id);
  assert.equal(m.status, status);
  assert.equal(m.summary, summary);
  assert.equal(m.pgid, 0);
  assert.ok(m.ended >= m.started);
  for (const suffix of ['meta.json', 'order.json']) assert.equal(fs.statSync(e.file(id, suffix)).mode & 0o777, 0o600);
  const events = e.events(id);
  assert.deepEqual(events.map(ev => ev.phase), ['start', 'end']);
  assert.deepEqual(events[0].from, m.from);
  assert.equal(events[1].status, status);
  assert.equal(events[1].summary, summary);
  assert.ok(!e.calls().some(c => c.argv[0] === 'exec'));
  return id;
}

// 仅在本次 CLI 进程里替换系统探测或时钟，不给实际命令增加跳过检查的开关。
const preload = code => ({ NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(code).toString('base64') });

test('找不到 CLI：不询问、不占位，后台重发指定的编号可查、可再重发', async t => {
  const e = await setup(t);
  const missing = preload(`
    import fs from 'node:fs';
    const access = fs.accessSync;
    fs.accessSync = (file, mode) => {
      if (mode === fs.constants.X_OK) throw new Error('测试环境没有可执行文件');
      return access(file, mode);
    };
  `);
  const r = await e.run('检查入口', { ...missing, PIGEON_FROM_AGENT: 'cursor' }, ['--task-id=pg-retry001', '--retry-of=pg-first001']);
  const id = checkEarly(e, r, 3, /没找到 codex/);
  assert.equal(id, 'pg-retry001');
  assert.equal(e.meta(id).retry_of, 'pg-first001');
  assert.equal(e.events(id)[0].retry_of, 'pg-first001');
  assert.equal(e.app.asks.length, 0);
  assert.ok(!fs.existsSync(e.running));
  const again = await pigeon(['resend', id, '--json'], e.env);
  assert.equal(again.code, 0);
  const next = e.meta(JSON.parse(again.stdout).id);
  assert.equal(next.retry_of, id);
  assert.equal(next.from.agent, 'claude');
  assert.equal(next.prompt, '检查入口');
});

function worker(e, count) {
  const id = 'pg-parent01';
  fs.mkdirSync(e.runs, { recursive: true });
  fs.writeFileSync(e.file(id, 'meta.json'), JSON.stringify({ id, thread: '上游对话', status: 'done', chain: 'pg-chain001', count }));
  return { PIGEON_TASK_ID: id, CODEX_THREAD_ID: '上游对话', PIGEON_FROM_CWD: e.root, PIGEON_FROM_TITLE: '接活方' };
}

test('转派到往返上限仍需放行，保留真实来源、上游链和打码后的正文，子进程只继承本次任务身份', async t => {
  const e = await setup(t, { ask: 'release_masked', settings: { post: { maxHops: 2 } } });
  const bin = path.join(e.root, 'check-codex');
  fs.writeFileSync(bin, `#!/bin/sh
    test "$PIGEON_WORKER_AGENT" = codex && test -n "$PIGEON_TASK_ID" || exit 10
    test -z "$CODEX_THREAD_ID$CLAUDE_CODE_SESSION_ID$PIGEON_FROM_TITLE$PIGEON_FROM_CWD" || exit 11
    exec "$FAKE_EXEC" "$@"
  `, { mode: 0o700 });
  const sample = 'npm_' + 'x'.repeat(24);
  const r = await e.run('检查 ' + sample, { ...worker(e, 1), PIGEON_CODEX_BIN: bin, FAKE_EXEC: e.env.PIGEON_CODEX_BIN }, ['--kind=review']);
  assert.equal(r.code, 0);
  const { id } = JSON.parse(r.stdout);
  const m = e.meta(id), start = e.events(id)[0];
  assert.equal(e.app.asks.length, 1);
  assert.equal(e.app.suggests.at(-1).from, 'codex@local');
  for (const row of [m, start]) {
    const { origin, ...from } = row.from;
    assert.deepEqual(from, { agent: 'codex', loft: 'local', session: '上游对话', cwd: e.root, title: '接活方' });
    assert.ok(!origin?.session);
    assert.equal(row.chain, 'pg-chain001');
    assert.equal(row.parent_id, 'pg-parent01');
    assert.equal(row.count, 2);
    assert.ok(row.title.includes('已打码') && row.prompt.includes('已打码'));
  }
  const call = e.calls().find(c => c.argv[0] === 'exec');
  assert.equal(call.env.PIGEON_TASK_ID, id);
  assert.equal(call.argv[call.argv.indexOf('-s') + 1], 'read-only');
  assert.ok(call.argv.at(-1).includes('已打码'));
  for (const suffix of ['meta.json', 'order.json', 'brief.md']) {
    const text = fs.readFileSync(e.file(id, suffix), 'utf8');
    assert.ok(text.includes('已打码') && !text.includes(sample));
  }
  assert.ok(!JSON.stringify([e.events(id), e.app.suggests, call]).includes(sample));
});

test('超过往返上限不请求放行，拒绝后重发也要重新授权', async t => {
  const e = await setup(t, { ask: 'block', settings: { post: { maxHops: 2 } } });
  const over = await e.run('转派', worker(e, 2));
  const id = checkEarly(e, over, 1, /超过往返上限 2/);
  assert.equal(e.meta(id).count, 3);
  assert.equal(e.events(id)[0].count, 3);
  assert.equal(e.app.asks.length, 0);
  const env = { ...e.env, ...worker(e, 1) };
  const denied = await pigeon(['resend', id, '--json'], env);
  const next = checkEarly(e, denied, 1, /拦下|拒绝|没有同意/);
  assert.equal(e.meta(next).retry_of, id);
  assert.equal(e.app.asks.length, 1);
  assert.ok(!fs.existsSync(e.running));
});

test('启动异常：打不开收件箱时留下失败原因和原文，释放槽位', async t => {
  const e = await setup(t);
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, 'outputs'), '占住收件箱路径');
  const r = await e.run('画一张图', {}, ['--kind=image']);
  const id = checkEarly(e, r, 1, /ENOTDIR|EEXIST/);
  assert.equal(JSON.parse(fs.readFileSync(e.file(id, 'order.json'), 'utf8')).text, '画一张图');
  assert.deepEqual(fs.readdirSync(e.running), []);
});

test('短任务：thread 尚未上报完成，仍能按顺序看到动作和终态', async () => {
  const sent = [];
  const queue = createReportQueue(async ev => { sent.push(ev.phase); });
  await queue.push({ phase: 'start' });
  queue.push({ phase: 'thread' });
  queue.push({ phase: 'activity' });
  await queue.push({ phase: 'end' });
  assert.deepEqual(sent, ['start', 'thread', 'activity', 'end']);
});

test('排队可按编号停止，超时也有记录，两者都不挤掉在跑的任务', async t => {
  const e = await setup(t, { settings: { codex: { maxConcurrent: 1 } } });
  const script = path.join(e.root, 'pigeon.mjs');
  fs.writeFileSync(script, 'setTimeout(() => {}, 30000)');
  const owner = spawn(process.execPath, [script], { env: e.env, stdio: 'ignore' });
  t.after(() => owner.kill());
  fs.mkdirSync(e.running, { recursive: true });
  const busy = owner.pid + '.pg-active01';
  fs.writeFileSync(path.join(e.running, busy), String(Date.now()));
  const waiting = e.run('先等等', {}, ['--task-id=pg-waiting1']);
  await until(() => e.events('pg-waiting1').length);
  assert.equal(e.meta('pg-waiting1').status, 'running');
  const stop = await pigeon(['stop', 'pg-waiting1', '--json'], e.env);
  assert.equal(stop.code, 0);
  checkEarly(e, await waiting, 5, /还在排队就被停下/);
  const timeout = await e.run('等不到空位', preload(`
    const now = Date.now, write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (text, ...args) => {
      if (String(text).includes('排队等待')) Date.now = () => now() + 3600000;
      return write(text, ...args);
    };
  `));
  checkEarly(e, timeout, 2, /排队超时/);
  assert.deepEqual(fs.readdirSync(e.running), [busy]);

  const done = await e.run('等到空位', preload(`
    import fs from 'node:fs';
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (text, ...args) => {
      if (String(text).includes('排队等待')) fs.unlinkSync(${JSON.stringify(path.join(e.running, busy))});
      return write(text, ...args);
    };
  `), ['--task-id=pg-waiting2']);
  assert.equal(done.code, 0);
  assert.match(done.stderr, /排队等待/);
  assert.equal(e.calls().filter(c => c.argv[0] === 'exec').length, 1);
  assert.equal(e.meta('pg-waiting2').status, 'done');
  assert.deepEqual(fs.readdirSync(e.running), []);
});

test('旧槽位的 pid 被复用：回收旧记录，不向仍活着的无关进程发信号', async t => {
  const e = await setup(t);
  const id = 'pg-reused01';
  fs.mkdirSync(e.runs, { recursive: true });
  fs.mkdirSync(e.running, { recursive: true });
  fs.writeFileSync(path.join(e.running, process.pid + '.' + id), '1');
  fs.writeFileSync(e.file(id, 'meta.json'), JSON.stringify({ id, pid: process.pid, pgid: 0, started: 1, status: 'running' }));
  const r = await pigeon(['_reap'], e.env);
  assert.equal(r.code, 0);
  assert.equal(e.meta(id).status, 'stopped');
  assert.deepEqual(fs.readdirSync(e.running), []);
});

test('异机或主机信息无效的记录不占本地并发位，清理和停止都保留原记录', async t => {
  const e = await setup(t);
  fs.mkdirSync(e.runs, { recursive: true });
  fs.mkdirSync(e.running, { recursive: true });
  for (const [index, host] of ['elsewhere.invalid', '', null].entries()) {
    const id = 'pg-foreign' + index;
    const slot = path.join(e.running, '2147483647.' + id);
    const meta = { id, pid: 2147483647, pgid: 0, host, started: 1, status: 'running' };
    fs.writeFileSync(slot, '1');
    fs.writeFileSync(e.file(id, 'meta.json'), JSON.stringify(meta));
    assert.deepEqual(liveRuns(e.running), []);
    assert.equal((await pigeon(['_reap'], e.env)).code, 0);
    const result = await pigeon(['stop', id, '--json'], e.env);
    assert.equal(JSON.parse(result.stdout).code, 'elsewhere');
    assert.deepEqual(e.meta(id), meta);
    assert.ok(fs.existsSync(slot));
  }
});

for (const [label, change, reason] of [
  ['接收方停用', { devices: { off: { local: ['codex'] } } }, /停用/],
  ['撤销发件许可', { agents: { cursor: { mcp: { send: 'no' } } } }, /禁止/],
  ['新要求审批', {}, /确认|审批|放行/],
  ['显式可写被收紧', { codex: { sandbox: 'read-only' }, post: { askRelay: false } }, /设置.*只读/],
  ['未指定权限跟随只读', { codex: { sandbox: 'read-only' }, post: { askRelay: false } }],
  ['已批准不重复审批', {}],
]) {
  test('run 启动复查：' + label, async t => {
    const approved = label === '已批准不重复审批';
    const e = await setup(t, { settings: { post: { askRelay: approved } } });
    e.app.events.push = ev => {
      if (ev.phase === 'start') fs.writeFileSync(e.settingsFile, JSON.stringify(change));
      return Array.prototype.push.call(e.app.events, ev);
    };
    const args = ['--kind=code'];
    if (label === '显式可写被收紧') args.push('--sandbox=workspace-write');
    const r = await e.run('检查', { PIGEON_FROM_AGENT: 'cursor' }, args);
    assert.equal(e.app.asks.length, approved ? 1 : 0);
    if (reason) checkEarly(e, r, 1, reason);
    else {
      assert.equal(r.code, 0, r.stdout);
      const { argv } = e.calls().find(c => c.argv[0] === 'exec');
      assert.equal(argv[argv.indexOf('-s') + 1], approved ? 'workspace-write' : 'read-only');
    }
  });
}
