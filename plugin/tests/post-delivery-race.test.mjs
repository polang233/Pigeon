import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeApp, makeEnv, pigeon, T, until } from './helpers.mjs';
import { localProgress, readFrom } from '../scripts/lib/rollout.mjs';

const paused = { all: true };
const connected = { connect: { v: 1 }, agents: { codex: { added: { places: ['config'], at: 1 } } } };
const endStates = new Set(['home', 'lost', 'refused', 'stopped']);

async function setup(t, settings = {}, liveSettings = false) {
  const e = makeEnv({ settings });
  const app = await fakeApp({ settings: liveSettings ? settings : null });
  t.after(async () => { e.cleanup(); await app.close(); });
  assert.notEqual(app.port, 47321);
  const tmp = path.join(e.root, 'tmp'), bin = path.join(e.root, 'bin');
  fs.mkdirSync(tmp);
  fs.mkdirSync(bin);
  Object.assign(e.env, { PIGEON_PORT: String(app.port), TMPDIR: tmp, PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin,
    GIT_CEILING_DIRECTORIES: e.root, PIGEON_FROM_AGENT: 'you', PIGEON_SEND_ID: 'test-delivery' });
  const cli = async (...args) => {
    const result = await pigeon([args[0], '--json', ...args.slice(1)], e.env);
    assert.ok(result.stdout.trim(), result.stderr);
    return JSON.parse(result.stdout);
  };
  const note = band => fs.existsSync(path.join(e.pigeonHome, 'journal.json')) &&
    e.journal().notes.find(n => !band || n.band === band);
  const saveSettings = next => {
    fs.writeFileSync(e.settingsFile + '.tmp', JSON.stringify(next));
    fs.renameSync(e.settingsFile + '.tmp', e.settingsFile);
  };
  const remote = () => {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify({ version: 1, lofts: [
      { id: T.host, name: '替身设备', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '替身对话' }], projects: [] },
    ] }));
  };
  return { ...e, app, cli, note, saveSettings, remote, bin };
}

test('暂停期间新设收件方停用，继续时拒绝启动；过期后可以重新派', async t => {
  const initial = { ...connected, paused };
  const e = await setup(t, initial);
  const queued = await e.cli('new', '--cwd', e.root, '第一件');
  assert.equal(queued.paused, true);
  e.saveSettings({ ...connected, snooze: { codex: { until: 0, reason: '离开' } } });
  await until(() => e.note(queued.band)?.state === 'refused');
  assert.equal(e.note(queued.band).reason, 'snoozed');
  assert.equal((await e.cli('read', queued.band)).reason, 'snoozed');
  assert.match(e.note(queued.band).error, /离开/);
  assert.equal(e.calls().length, 0);
  const blocked = await e.cli('send', '--to', T.local, '--snooze-ok=true', '第二件');
  assert.equal(blocked.reason, 'snoozed');
  assert.equal(e.calls().length, 0);
  const run = await e.cli('run', '--cwd', e.root, '第三件');
  assert.equal(run.status, 'failed');
  assert.equal(run.reason, 'snoozed');
  assert.match(run.summary, /离开/);
  assert.equal(e.calls().length, 0);
  e.saveSettings({ ...connected, snooze: { codex: { until: Date.now() - 1 } } });
  const retry = await e.cli('resend', queued.band);
  assert.equal(retry.ok, true, retry.error);
  await until(() => e.note(retry.band)?.state === 'home');
});

test('暂停续派：按 Hub 最新接入权限拒绝启动 Codex，仍有权限的任务正常送出', async t => {
  const initial = { ...connected, paused };
  const e = await setup(t, initial, true);
  const send = () => e.cli('new', '--cwd', e.root, '测试');
  const queued = await send();
  assert.equal(queued.paused, true);
  const allowed = e.app.settings();
  const url = `http://127.0.0.1:${e.app.port}/api/settings`;
  const revoked = { ...allowed, devices: { off: { local: ['codex'] } } };
  const saved = await fetch(url, { method: 'PUT', body: JSON.stringify(revoked) });
  assert.equal(saved.ok, true);
  await saved.json();
  // 暂停标志由文件轮询。文件故意保留原接入权限，只有 Hub 里撤掉。
  e.saveSettings({ ...initial, paused: {} });
  await until(() => endStates.has(e.note(queued.band)?.state));
  assert.equal(e.note(queued.band).state, 'refused');
  assert.equal(e.note(queued.band).reason, 'blocked');
  assert.equal(e.note(queued.band).paused, false);
  assert.equal(e.calls().filter(c => c.argv[0] === 'exec').length, 0);

  const restored = await fetch(url, { method: 'PUT', body: JSON.stringify(allowed) });
  assert.equal(restored.ok, true);
  await restored.json();
  e.saveSettings(initial);
  const next = await send();
  assert.equal(next.paused, true);
  e.saveSettings({ ...initial, paused: {} });
  await until(() => endStates.has(e.note(next.band)?.state));
  assert.equal(e.note(next.band).state, 'home');
  assert.equal(e.calls().filter(c => c.argv[0] === 'exec').length, 1);
});

for (const [label, remote, devices] of [
  ['本机队列', false, { off: { local: ['codex'] } }],
  ['远程中继', true, { hidden: [T.host] }],
]) {
  test(`暂停续派：${label}按最新设置文件拒收`, async t => {
    const settings = { ...connected, paused, post: { relayThread: T.relay, confirmRemote: false, waitTimeoutMin: 0.05 } };
    const e = await setup(t, settings);
    if (remote) e.remote();
    const r = await e.cli('send', '--to', remote ? `${T.remote}@${T.host}` : T.local, '测试');
    assert.equal(r.paused, true);
    assert.equal(e.note(r.band).via, remote ? 'relay' : 'queue');
    e.saveSettings({ ...settings, paused: {}, devices });
    await until(() => e.calls().some(c => c.argv[0] === 'queue') || endStates.has(e.note(r.band)?.state));
    assert.equal(e.note(r.band).state, 'refused');
    assert.equal(e.note(r.band).reason, 'blocked');
    assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, 0);
  });
}

test('stop：暂停期间撤下的任务，继续后没有正文送到收件端', async t => {
  const e = await setup(t, { ...connected, paused });
  const r = await e.cli('send', '--to', T.local, '测试');
  assert.equal(r.paused, true);
  const stopped = await e.cli('stop', r.band);
  assert.equal(stopped.outcome, 'withdrawn');
  e.saveSettings(connected);
  assert.equal((await e.cli('stop', r.band)).code, 'ended');
  assert.equal(e.note(r.band).state, 'stopped');
  assert.equal(e.note(r.band).error, stopped.detail);
  assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, 0);
});

function delayedAck(e, thread, accepted) {
  const entered = path.join(e.root, 'queue-entered');
  const release = path.join(e.root, 'release-ack');
  const replied = path.join(e.root, 'ack-replied');
  const fixture = path.join(e.bin, 'codex');
  const files = { entered, release, replied, rollout: e.rollout(thread) };
  fs.writeFileSync(fixture, String.raw`#!${process.execPath}
const fs = require('node:fs');
const files = ${JSON.stringify(files)};
const args = process.argv.slice(2);
if (args[0] !== 'queue' || args[args.indexOf('--thread') + 1] !== ${JSON.stringify(thread)}) process.exit(1);
if (${accepted}) {
  const payloads = [
    { type: 'task_started', turn_id: 'fixture' },
    { type: 'user_message', turn_id: 'fixture', message: args[args.indexOf('--message') + 1] },
  ];
  fs.appendFileSync(files.rollout, payloads.map(payload => JSON.stringify({ type: 'event_msg', payload }) + '\n').join(''));
}
fs.writeFileSync(files.entered, '');
const deadline = Date.now() + 8000;
const timer = setInterval(() => {
  if (!fs.existsSync(files.release) && Date.now() < deadline) return;
  clearInterval(timer);
  fs.writeFileSync(files.replied, '');
  console.log('Queued message fixture for thread ' + ${JSON.stringify(thread)});
}, 20);
`, { mode: 0o700 });
  e.env.PIGEON_CODEX_BIN = fixture;
  return files;
}

for (const [label, accepted, remote, outcome] of [
  ['已接手', true, false, 'queued_codex'],
  ['接手尚无证据', false, false, 'handoff_pending'],
  ['远程中继尚无证据', false, true, 'handoff_pending'],
]) {
  test(`stop：Codex 未回 ACK，${label}`, async t => {
    const settings = { post: { relayThread: T.relay, confirmRemote: false } };
    const e = await setup(t, settings);
    if (remote) e.remote();
    const files = delayedAck(e, remote ? T.relay : T.local, accepted);
    const sender = pigeon(['send', '--to', remote ? `${T.remote}@${T.host}` : T.local, '--json', '测试'], e.env);
    let stopped, band;
    try {
      await until(() => fs.existsSync(files.entered), 5000);
      const n = e.note();
      band = n.band;
      assert.equal(n.state, 'queued');
      assert.equal(n.track.queue_id, undefined);
      assert.equal(localProgress(readFrom(files.rollout).lines, band).state, accepted ? 'delivered' : '');
      assert.equal(fs.existsSync(files.replied), false);
      stopped = await e.cli('stop', band);
      assert.equal(stopped.ok, true);
      assert.equal(stopped.outcome, outcome);
    } finally {
      fs.writeFileSync(files.release, '');
      await sender;
      if (fs.existsSync(files.entered)) await until(() => fs.existsSync(files.replied));
    }
    assert.equal(e.note(band).state, 'stopped');
    assert.equal(e.note(band).error, stopped.detail);
  });
}

for(const send of ['no','ask','yes']) test('暂停续派：原 MCP 发件许可改成 '+send+' 后按最新权限处理', async t => {
  const policy=permission=>({...connected,agents:{...connected.agents,antigravity:{
    added:{places:['config'],at:1},mcp:{send:permission}
  }},leads:[]});
  const e=await setup(t,{...policy('yes'),paused});
  Object.assign(e.env,{PIGEON_FROM_AGENT:'antigravity',PIGEON_VIA_MCP:'1',PIGEON_FROM_SOURCE:'config',PIGEON_FROM_PLACE:'config'});
  const r=await e.cli('new','--cwd',e.root,'暂停期间更改发件许可');
  assert.equal(r.paused,true);
  e.saveSettings({...policy(send),paused:{}});
  await until(()=>endStates.has(e.note(r.band)?.state));
  const note=e.note(r.band);
  assert.equal(note.state,send==='yes'?'home':'refused');
  if (send!=='yes') assert.equal(note.reason,'blocked');
  assert.equal(e.calls().filter(c=>c.argv[0]==='exec').length,send==='yes'?1:0);
});

for (const [label, resume, requested, expected] of [
  ['新任务显式可写', false, 'workspace-write', 'refused'],
  ['续聊原任务显式可写', true, 'workspace-write', 'home'],
  ['续聊未指定权限', true, '', 'home'],
  ['新任务未指定权限', false, '', 'home'],
]) {
  test('暂停后固定只读：' + label, async t => {
    const e = await setup(t, { paused, codex: { sandbox: 'workspace-write' } });
    if (resume) {
      const runs = path.join(e.pigeonHome, 'runs');
      fs.mkdirSync(runs, { recursive: true });
      fs.writeFileSync(path.join(runs, 'pg-original.meta.json'), JSON.stringify({
        thread: T.never, kind: 'code', ...(requested && { sandbox: requested }),
      }));
    }
    const r = resume ? await e.cli('send', '--to', T.never, '继续')
      : await e.cli('new', '--cwd', e.root, ...(requested ? ['--sandbox', requested] : []), '测试');
    assert.equal(r.paused, true);
    e.saveSettings({ codex: { sandbox: 'read-only' } });
    await until(() => endStates.has(e.note(r.band)?.state));
    const n = e.note(r.band);
    assert.equal(n.state, expected);
    if (expected === 'refused') {
      assert.equal(n.reason, 'blocked');
      assert.match(n.error, /设置.*只读/);
      assert.equal(e.calls().length, 0);
    } else {
      const { argv } = e.calls()[0];
      assert.equal(argv.includes('resume'), resume);
      assert.equal(argv[argv.indexOf('-s') + 1], 'read-only');
    }
  });
}

// 假 Codex 照常写 rollout，只替换命令返回给派件方的确认。
for (const [label, relay, accepted, result] of [
  ['本机接手后超时', false, true, { status: null, error: { code: 'ETIMEDOUT' } }],
  ['中继接手后被信号中断', true, true, { status: null, signal: 'SIGTERM' }],
  ['退出 0 无回执', false, false, { status: 0 }],
  ['中继超时无证据', true, false, { status: null, error: { code: 'ETIMEDOUT' } }],
]) {
  test('队列确认丢失：' + label, async t => {
    const e = await setup(t, { post: { relayThread: T.relay, confirmRemote: false } });
    if (relay) e.remote();
    const code = `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const spawn = cp.spawnSync;
      cp.spawnSync = (bin, args, options) => {
        const r = spawn(bin, args, options);
        return args?.[0] === 'queue' && r.status === 0 ? ${JSON.stringify(result)} : r;
      };
      syncBuiltinESMExports();
    `;
    e.env.NODE_OPTIONS = '--import=data:text/javascript;base64,' + Buffer.from(code).toString('base64');
    e.env.FAKE_CODEX_MODE = !accepted ? 'silent' : relay ? 'relay-ok' : 'reply';
    const r = await e.cli('send', '--to', relay ? T.remote + '@' + T.host : T.local, '核对交接');
    assert.equal(r.ok, accepted, r.error);
    if (!accepted) {
      assert.equal(r.state, 'lost');
      assert.equal(fs.readFileSync(path.join(e.pigeonHome, 'bodies', r.band + '.md'), 'utf8').trim(), '核对交接');
      assert.equal(e.note(r.band).state, 'lost');
      assert.match(r.error, /可能已送达.*不要重发/);
      const { dispatchReceipt } = await import('../scripts/lib/receipt.mjs');
      assert.equal(dispatchReceipt(r).outcome, 'unconfirmed');
      assert.equal(dispatchReceipt(r).error, r.error);
      if (!relay) {
        const payloads = [{ type: 'task_started' }, { type: 'user_message', message: r.band },
          { type: 'task_complete', last_agent_message: '迟到的回信' }];
        fs.appendFileSync(e.rollout(T.local), payloads.map(p => JSON.stringify({ payload: { ...p, turn_id: 'late' } }) + '\n').join(''));
        const late = await e.cli('read', r.band);
        assert.deepEqual([late.state, late.answer, late.error], ['home', '迟到的回信', '']);
      }
    } else {
      await until(() => endStates.has(e.note(r.band)?.state));
      const read = await e.cli('read', r.band);
      assert.equal(read.state, 'home');
      assert.match(read.answer, /收到/);
    }
    assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, 1);
  });
}

test('设备歧义：new 和 send 拒绝同名或同后缀，完整 id 优先', async t => {
  const e = await setup(t, { paused, post: { relayThread: T.relay, confirmRemote: false } });
  const ids = [T.host, T.host.replace('test', 'twin')];
  const lofts = ids.map(id => ({ id, name: '工作机', sessions: [{ id: T.remote }], projects: [{ id: 'p', name: '项目' }] }));
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  const cache = path.join(e.pigeonHome, 'lofts.json');
  for (const term of ['工作机', 'aaaa']) {
    fs.writeFileSync(cache, JSON.stringify({ lofts: lofts.reverse() }));
    for (const r of [await e.cli('new', '--loft', term, '--project', 'p', '任务'),
      await e.cli('send', '--to', T.remote + '@' + term, '消息')]) {
      assert.equal(r.ok, false);
      for (const id of ids) assert.ok(r.error.includes(id), r.error);
    }
  }
  assert.equal(e.note(), false);
  lofts[0].name = ids[1];
  fs.writeFileSync(cache, JSON.stringify({ lofts }));
  const sent = await e.cli('send', '--to', T.remote + '@' + ids[1], '消息');
  assert.equal(e.note(sent.band).to.loft, ids[1]);
  await e.cli('stop', sent.band);
});

for (const action of ['remove', 'check']) {
  test('设备歧义：device ' + action + ' 不猜设备', async t => {
    const devices = ['pc-11111111111111aa', 'pc-22222222222222aa'].map(id => ({ id, host: 'fixture', name: '同名' }));
    const e = await setup(t, { remote: { devices } });
    e.env.PIGEON_SSH_BIN = path.join(e.bin, 'missing-ssh');
    for (const term of ['同名', 'aa']) {
      const r = await e.cli('device', action, term);
      assert.equal(r.ok, false);
      for (const d of devices) assert.ok(r.error.includes(d.id), r.error);
      assert.deepEqual(JSON.parse(fs.readFileSync(e.settingsFile)).remote.devices, devices);
    }
    if (action === 'remove') {
      assert.equal((await e.cli('device', action, '22aa')).ok, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(e.settingsFile)).remote.devices.map(d => d.id), [devices[0].id]);
    }
  });
}

test('队列确认丢失：交接前的同编号旧记录不算接收证据', async t => {
  const e = await setup(t);
  const { codexQueue } = await import('../scripts/lib/post.mjs');
  const band = 'b-0000000012', file = e.rollout(T.local);
  const bin = path.join(e.bin, 'no-ack');
  fs.writeFileSync(bin, '#!/bin/sh\necho unknown\n', { mode: 0o700 });
  fs.appendFileSync(file, JSON.stringify({ payload: { type: 'user_message', turn_id: 'old', message: band } }) + '\n');
  const result = codexQueue(bin, T.local, band, { band, rollout: file, offset: fs.statSync(file).size });
  assert.equal(result.uncertain, true);
});
