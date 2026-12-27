import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scratch = fileURLToPath(new URL('../../.local/0.9.1/postfix/', import.meta.url));
const thread = 'postfix-test-thread';
const watcher = 12345;
const agentMessage = text => ({ type: 'item.completed', item: { type: 'agent_message', text } });
const completed = { type: 'turn.completed' };
const busy = { type: 'error', message: 'thread already has an active writer' };

test('Codex 回信与过期等待', async t => {
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'test-'));
  const home = path.join(root, 'home'), tmpdir = path.join(root, 'tmp');
  fs.mkdirSync(home);
  fs.mkdirSync(tmpdir);
  const outerEnv = process.env;
  process.env = {
    HOME: home, TMPDIR: tmpdir, PIGEON_PORT: '48391', PIGEON_HOME: path.join(root, 'pigeon'),
    PIGEON_CODEX_BIN: process.execPath, PIGEON_NO_WAKE: '1', PIGEON_SYSTEM_LANGS: 'zh-Hans',
  };
  t.after(() => {
    process.env = outerEnv;
    fs.rmSync(root, { recursive: true, force: true });
  });
  t.mock.method(http, 'request', options => {
    assert.equal(options.port, 48391);
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => queueMicrotask(() => req.emit('error'));
    return req;
  });
  t.mock.method(childProcess, 'execFileSync', () => assert.fail('不应调用外部进程'));
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.deepEqual([pid, signal], [watcher, 0]);
    return true;
  });
  let stream, queue;
  t.mock.method(childProcess, 'spawn', (bin, args) => {
    assert.equal(bin, process.execPath);
    assert.equal(args[0], 'exec');
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    setImmediate(() => {
      // 按字节切片，同时覆盖 NDJSON 分块与 UTF-8 跨块。
      const bytes = Buffer.from(stream);
      const split = bytes.indexOf(Buffer.from('回')) + 1;
      child.stdout.write(bytes.subarray(0, split));
      child.stdout.end(bytes.subarray(split));
      child.stderr.end();
      child.emit('close', 0);
    });
    return child;
  });
  t.mock.method(childProcess, 'spawnSync', (...args) => {
    assert.ok(queue, '不应再次派送');
    return queue(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const { watch, waitCmd, readCmd, makeNote, readAnswer, answerOf } = await import('../scripts/lib/post.mjs');
  const { addNote, getNote } = await import('../scripts/lib/journal.mjs');
  const { journalFile } = await import('../scripts/lib/common.mjs');
  let serial = 0;
  function noteFor(method, overrides = {}) {
    const band = 'b-' + (++serial).toString(16).padStart(10, '0');
    return makeNote({
      band, kind: method === 'exec' ? 'new' : 'send', count: 1, text: '测试',
      from: { agent: 'you', loft: 'local' },
      to: { agent: 'codex', loft: 'local', session: method === 'exec' ? '' : thread },
      via: 'queue', track: { method, deadline: Date.now() + 60000, rollout: path.join(tmpdir, band + '.jsonl'), ...overrides },
    });
  }
  function rollout(note, answer, error) {
    const turn_id = 'fake-turn';
    const row = (type, extras = {}) => JSON.stringify({ type: 'event_msg', payload: { type, turn_id, ...extras } });
    const lines = [row('task_started'), row('user_message', { message: note.band })];
    if (answer !== undefined) lines.push(row('task_complete', { last_agent_message: answer, error }));
    fs.writeFileSync(note.track.rollout, lines.join('\n') + '\n');
  }
  async function runWatch(s, note, events, trailingNewline = false) {
    const listeners = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(sig => [sig, new Set(process.listeners(sig))]);
    s.after(() => {
      for (const [sig, before] of listeners) for (const fn of process.listeners(sig)) if (!before.has(fn)) process.off(sig, fn);
    });
    s.mock.getter(process, 'stdin', () => Readable.from([Buffer.from(JSON.stringify({ message: '测试 ' + note.band }))]));
    const opened = events[0] === busy ? [] : [{ type: 'thread.started', thread_id: thread }];
    stream = [...opened, ...events].map(x => JSON.stringify(x)).join('\n') + (trailingNewline ? '\n' : '');
    await addNote(note);
    assert.equal(await watch(note.band), 0);
    return getNote(note.band);
  }

  for (const [label, failure, trailingNewline] of [
    ['有原因', { type: 'turn.failed', error: { message: '模型失败' } }, true],
    ['无原因，末行无换行', { type: 'turn.failed' }, false],
  ]) {
    await t.test('退出 0 仍记录失败：' + label, async s => {
      const note = noteFor('exec');
      if (!trailingNewline) rollout(note, '回头继续');
      const result = await runWatch(s, note, [agentMessage('回头继续'), failure], trailingNewline);
      assert.equal(result.state, 'failed');
      assert.deepEqual(result.failure, { code: 'unknown' });
      assert.equal(readAnswer(note.band), '');
      assert.equal(answerOf(result).answer, '');
      assert.match(result.error, /请查看/);
      if (trailingNewline) assert.match(result.error, /模型失败/);
      if (!trailingNewline) {
        const active = { ...note, state: 'delivered', to: { ...note.to, session: thread }, track: { ...note.track, watcher } };
        assert.equal(answerOf(active).answer, '');
      }
    });
  }

  await t.test('一次性任务保留对方明确报出的额度重置时间', async s => {
    const note = noteFor('exec');
    const resetsAt = '2027-01-01T08:00:00Z';
    const result = await runWatch(s, note, [{ type: 'turn.failed', error: { message: 'Usage limit reached. Resets at ' + resetsAt } }]);
    assert.equal(result.state, 'failed');
    assert.deepEqual(result.failure, { code: 'quota', resetsAt: Date.parse(resetsAt) });
    assert.doesNotMatch(result.error, /2027-01-01T08:00:00/);
    assert.equal(readAnswer(note.band), '');
    const { lang, setLang } = await import('../scripts/lib/i18n.mjs');
    const original = lang();
    setLang('en');
    s.after(() => setLang(original));
    const out = s.mock.method(console, 'log', () => {});
    await readCmd({ _: [note.band], json: true, passive: true });
    const reread = JSON.parse(out.mock.calls[0].arguments[0]);
    const local = new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short' }).format(Date.parse(resetsAt));
    assert.ok(reread.error.includes(local), reread.error);
    assert.match(reread.error, /ran out of quota/);
  });

  await t.test('未知诊断保留原因，先打码再截短', async s => {
    const note = noteFor('exec');
    const secret = 'sk-' + 'x'.repeat(40);
    const detail = '不支持的搜索响应 ' + secret + ' ' + '很长'.repeat(200);
    const result = await runWatch(s, note, [{ type: 'turn.failed', error: { message: detail } }]);
    assert.deepEqual(result.failure, { code: 'unknown' });
    assert.match(result.error, /不支持的搜索响应/);
    assert.match(result.error, /请查看/);
    assert.ok(result.error.length < 320);
    assert.ok(!result.error.includes(secret));
  });

  await t.test('瞬时 error 后正常完成，保存分块的最终回信', async s => {
    const note = noteFor('exec');
    const result = await runWatch(s, note, [
      agentMessage('先检查'), { type: 'error', message: '正在重连' }, agentMessage('回信完成'), completed,
    ]);
    assert.equal(result.state, 'home');
    assert.equal(readAnswer(note.band), '回信完成');
  });

  await t.test('瞬时 error 后缺少 turn.completed，仍可取同一轮的完成记录', async s => {
    const note = noteFor('exec');
    rollout(note, '回信见记录');
    const result = await runWatch(s, note, [agentMessage('回头继续'), { type: 'error', message: '正在重连' }]);
    assert.equal(result.state, 'home');
    assert.equal(readAnswer(note.band), '回信见记录');
  });

  await t.test('流只有中间消息和瞬时 error，不能当成回信', async s => {
    const note = noteFor('exec');
    rollout(note, '');
    const result = await runWatch(s, note, [agentMessage('回头继续'), { type: 'error', message: '连接中断' }]);
    assert.equal(result.state, 'lost');
    assert.equal(readAnswer(note.band), '');
  });

  await t.test('没有 turn.completed 时，带终态错误的对话记录不能当成回信', async s => {
    const note = noteFor('exec');
    rollout(note, '回头继续', { message: '对话记录中的终态失败' });
    const result = await runWatch(s, note, [agentMessage('回头继续'), { type: 'error', message: '正在重连' }]);
    assert.equal(result.state, 'failed');
    assert.deepEqual(result.failure, { code: 'unknown' });
    assert.equal(answerOf(result).answer, '');
    assert.equal(readAnswer(note.band), '');
  });

  await t.test('resume 已开始执行，瞬时 active writer 诊断不会触发重复排队', async s => {
    const note = noteFor('resume');
    const result = await runWatch(s, note, [{ type: 'turn.started' }, agentMessage('回头继续'), busy, { type: 'turn.failed' }]);
    assert.equal(result.state, 'lost');
    assert.equal(readAnswer(note.band), '');
  });

  await t.test('resume 收到明确的 turn.failed，active writer 文案不会触发重复排队', async s => {
    const note = noteFor('resume');
    const result = await runWatch(s, note, [{ type: 'turn.failed', error: { message: busy.message } }]);
    assert.equal(result.state, 'lost');
    assert.match(result.error, /active writer/);
  });

  await t.test('resume 在开工前因 active writer 被拒时改用队列', async s => {
    const note = noteFor('resume');
    let queued = 0;
    queue = (bin, args) => {
      assert.equal(bin, process.execPath);
      assert.deepEqual(args, ['queue', '--thread', thread, '--message', '测试 ' + note.band]);
      queued++;
      rollout(note, '回信走队列');
      return { status: 0, stdout: 'Queued message q-test for thread ' + thread };
    };
    s.after(() => { queue = undefined; });
    const result = await runWatch(s, note, [busy]);
    assert.equal(queued, 1);
    assert.equal(result.track.queue_id, 'q-test');
    assert.equal(result.state, 'home');
    assert.equal(readAnswer(note.band), '回信走队列');
  });

  for (const [title, active, delivered] of [
    ['过期的 lost 记录先 sleep，回信迟到仍可取回', false, false],
    ['已送达的 lost 记录在回信前不重写 journal', false, true],
    ['超期时保留活 watcher 的写入权', true, false],
  ]) {
    await t.test(title, async s => {
      const note = noteFor('', { deadline: Date.now() - 6000, watcher: active ? watcher : 0 });
      note.state = active ? 'delivered' : 'lost';
      note.error = active ? '' : '原始超时说明';
      await addNote(note);
      if (delivered) rollout(note);
      let sleeps = 0;
      const rename = fs.renameSync;
      s.mock.method(fs, 'renameSync', (from, to) => {
        if (to === journalFile()) assert.ok(sleeps, '轮询休眠前不应覆盖 journal');
        return rename(from, to);
      });
      s.mock.method(globalThis, 'setTimeout', (cb, ms) => {
        assert.equal(ms, 2000);
        sleeps++;
        assert.equal(getNote(note.band).error, note.error);
        rollout(note, '迟到的回信');
        queueMicrotask(cb);
      });
      const log = s.mock.method(console, 'log', () => {});
      assert.equal(await waitCmd({ _: [note.band], json: true }), 0);
      assert.equal(sleeps, 1);
      assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).answer, '迟到的回信');
      assert.equal(getNote(note.band).state, 'home');
    });
  }
});
