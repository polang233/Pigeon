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
