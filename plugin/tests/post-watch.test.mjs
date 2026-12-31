import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { PIGEON_SCRIPT } from '../scripts/lib/post.mjs';
import { PIGEON, makeEnv, T, until } from './helpers.mjs';

test('post 启动看护的路径指向插件原有的 pigeon.mjs', () => {
  assert.equal(PIGEON_SCRIPT, PIGEON);
  assert.ok(fs.statSync(PIGEON_SCRIPT).isFile());
});

const band = 'b-0123456789';
const post = new URL('../scripts/lib/post.mjs', import.meta.url).href;
const journal = new URL('../scripts/lib/journal.mjs', import.meta.url).href;
const gone = pid => {
  try { process.kill(pid, 0); return false; }
  catch (err) { if (err.code === 'ESRCH') return true; throw err; }
};

// 从暂停恢复的 queue 由 _watch 投递。直接启动并持有这个子进程，故障注入不靠查找或猜测 PID。
async function handingOff(t) {
  const e = makeEnv();
  const rollout = e.rollout(T.local), release = path.join(e.root, 'release'), bin = path.join(e.root, 'fake-queue');
  const env = { ...e.env, PIGEON_BIN_DIRS: e.root, PIGEON_APPS_DIRS: e.root, PIGEON_CODEX_BIN: bin, PIGEON_POLL_MS: '500' };
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, '.pigeon-data'), '{"version":1}');
  const now = Date.now();
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [{
    band, kind: 'send', state: 'queued', via: 'queue', paused: true, created: now, updated: now,
    from: { agent: 'you', loft: 'local' }, to: { agent: 'codex', loft: 'local', session: T.local },
    track: { rollout, machine: os.hostname(), pause_until: now + 30000 },
  }] }));
  // 先写接收证据，再等测试放行。退出 0 但没有 ACK，不能重投。
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] !== 'queue' || args[args.indexOf('--thread') + 1] !== ${JSON.stringify(T.local)}) process.exit(1);
const message = args[args.indexOf('--message') + 1];
for (const payload of [{type:'task_started'}, {type:'user_message', message}])
  fs.appendFileSync(${JSON.stringify(rollout)}, JSON.stringify({type:'event_msg',payload:{...payload,turn_id:'one'}})+'\\n');
fs.appendFileSync(${JSON.stringify(e.log)}, JSON.stringify({pid:process.pid,message})+'\\n');
const deadline = Date.now() + 8000;
const timer = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(release)}) || Date.now() > deadline) clearInterval(timer);
}, 10);
`, { mode: 0o700 });
  const child = spawn(process.execPath, [PIGEON, '_watch', band], { env, cwd: e.root, stdio: ['pipe', 'ignore', 'inherit'] });
  const closed = once(child, 'close');
  const allowExit = () => fs.writeFileSync(release, '');
  t.after(async () => {
    allowExit();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    e.cleanup();
  });
  child.stdin.end(JSON.stringify({ type: 'local', session: T.local, message: '只送一次 ' + band, pausedSender: { viaMcp: false } }));
  const note = () => e.journal().notes[0];
  await until(() => e.calls().length > 0);
  const queuePid = e.calls()[0].pid;
  assert.equal(note().track.watcher, child.pid);
  assert.equal(note().track.handoff, 'queued_codex');
  assert.equal(note().state, 'queued');
  assert.equal(gone(queuePid), false);
  const completed = JSON.stringify({ type: 'event_msg',
    payload: { type: 'task_complete', turn_id: 'one', last_agent_message: '完成' } }) + '\n';
  const run = code => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { stopNote, applyProgress, progressOf, reapOrphan, step } from ${JSON.stringify(post)};
    import { getNote } from ${JSON.stringify(journal)};
    import fs from 'node:fs';
    const band = ${JSON.stringify(band)}, note = getNote(band);
    const complete = () => fs.appendFileSync(note.track.rollout, ${JSON.stringify(completed)});
    ${code}
  `], { env, cwd: e.root, encoding: 'utf8', timeout: 10000 }));
  const check = async state => {
    await until(() => gone(child.pid) && gone(queuePid), 5000);
    assert.deepEqual(e.calls().map(c => c.message), ['只送一次 ' + band]);
    assert.equal(note().state, state);
  };
  return { child, closed, allowExit, run, note, check };
}

test('队列已接收但确认丢失，停止与回信写入争同一把锁，先到的终态保留', { timeout: 30000 }, async t => {
  for (const stopFirst of [true, false]) {
    const w = await handingOff(t);
    w.allowExit();
    await until(() => w.note().state === 'delivered');
    assert.equal(w.note().track.queue_id, undefined);
    // 同一轮事件循环发起两次写入。两边都读到 delivered，分别验证两种拿锁顺序。
    const result = w.run(`
      complete();
      const p = progressOf(note);
      const stop = () => stopNote(band), finish = () => applyProgress(note, p);
      const [a,b] = await Promise.all(${stopFirst ? '[stop(),finish()]' : '[finish(),stop()]'});
      console.log(JSON.stringify({prior:note.state, progress:p.state, stop:${stopFirst ? 'a' : 'b'}, state:getNote(band).state}));
    `);
    assert.equal(result.prior, 'delivered');
    assert.equal(result.progress, 'home');
    assert.equal(result.stop.ok, stopFirst);
    assert.equal(stopFirst ? result.stop.outcome : result.stop.code, stopFirst ? 'queued_codex' : 'ended');
    const state = stopFirst ? 'stopped' : 'home';
    assert.equal(result.state, state);
    await w.check(state);
    await w.closed;
  }
});

test('交接后确认前杀掉看护，收回孤儿任务不重发，迟到回信仍可取回', { timeout: 15000 }, async t => {
  const w = await handingOff(t);
  assert.ok(w.child.kill('SIGKILL'));
  assert.deepEqual(await w.closed, [null, 'SIGKILL']);
  w.allowExit();
  assert.equal(w.run('console.log(JSON.stringify((await reapOrphan(note, Date.now()+20000)).state));'), 'lost');
  await w.check('lost');
  assert.equal(w.run('complete(); console.log(JSON.stringify((await step(band)).state));'), 'home');
  await w.check('home');
});
