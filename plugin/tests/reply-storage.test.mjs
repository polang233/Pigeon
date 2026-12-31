// 用临时 CLI 按字节切开中文，末行故意没有换行。存盘故障用同名目录/文件模拟。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fakeApp, makeEnv, pigeon, T, until } from './helpers.mjs';
import { addNote, getNote, patchNote, updateJournal } from '../scripts/lib/journal.mjs';
import { makeNote, step, reapOrphan } from '../scripts/lib/post.mjs';
import { readReceipt } from '../scripts/lib/receipt.mjs';

async function setup(t) {
  const e = makeEnv(), app = await fakeApp();
  e.env.PIGEON_PORT = String(app.port);
  t.after(async () => { await app.close(); e.cleanup(); });
  const cli = async (...args) => {
    const r = await pigeon([...args, '--json'], e.env);
    assert.ok(r.stdout.trim(), r.stderr);
    return JSON.parse(r.stdout);
  };
  return { ...e, app, cli };
}

const answer = '回信🐦';
function fixture(e, dsh, last) {
  const output = dsh ? [{ type: 'final', text: answer }] : [
    { type: 'turn.completed' }, { type: 'item.completed', item: { type: 'agent_message', phase: 'final_answer', text: answer } },
  ];
  const bytes = output.map(x => JSON.stringify(x)).join('\n');
  const bin = path.join(e.root, 'fixture.mjs');
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0); }
if (process.argv.includes('--dump-config')) process.exit(0);
fs.readFileSync(0);
fs.appendFileSync(${JSON.stringify(e.log)}, '{}\\n');
const file = process.argv[process.argv.indexOf('-o') + 1];
if ('${last}' === 'empty') fs.writeFileSync(file, '  ', { mode: 0o644 });
if ('${last}' === 'blocked') fs.mkdirSync(file);
const bytes = Buffer.from(${JSON.stringify(bytes)});
const cut = bytes.indexOf('回') + 1;
process.stdout.write(bytes.subarray(0, cut));
setTimeout(() => process.stdout.end(bytes.subarray(cut)), 80);
`, { mode: 0o700 });
  e.env[dsh ? 'PIGEON_DSH_BIN' : 'PIGEON_CODEX_BIN'] = bin;
  return bytes;
}

for (const blocked of [false, true]) {
  test(blocked ? 'DSH 存盘失败仍已回信，不提醒取回' : 'DSH 跨块中文和无换行末行', async t => {
    const e = await setup(t);
    fixture(e, true);
    if (blocked) {
      fs.mkdirSync(e.pigeonHome, { recursive: true });
      fs.writeFileSync(path.join(e.pigeonHome, 'answers'), '挡住写入');
    }
    const { band } = await e.cli('new', '--agent', 'dsh', '--cwd', e.root, '测试');
    const n = await until(() => e.journal().notes.find(n => n.band === band && ['home', 'failed', 'refused'].includes(n.state)));
    assert.equal(n.state, 'home', n.error);
    const read = await e.cli('read', band);
    if (blocked) {
      assert.notEqual(n.replyReady, true);
      assert.match(read.error, /没.*存/);
      assert.equal(read.answer, '');
      assert.equal(readReceipt(band, read).error, read.error);
    } else assert.equal(read.answer, answer);
    assert.equal(e.calls().length, 1);
  });
}

for (const [label, last] of [['跨块中文与原始日志', 'bytes'], ['补写缺失文件', 'missing'], ['补写空文件', 'empty'], ['保存失败不提醒取回', 'blocked']]) {
  test('run 回信：' + label, async t => {
    const e = await setup(t);
    const bytes = fixture(e, false, last);
    const r = await e.cli('run', '--cwd', e.root, '测试');
    assert.equal(r.status, 'done', r.summary);
    const base = path.join(e.pigeonHome, 'runs', r.id);
    const meta = JSON.parse(fs.readFileSync(base + '.meta.json'));
    const read = await e.cli('read', r.id);
    if (last === 'bytes') {
      assert.equal(r.summary, answer);
      assert.deepEqual(fs.readFileSync(r.log_file), Buffer.from(bytes));
    } else if (last === 'blocked') {
      assert.notEqual(meta.replyReady, true);
      assert.match(read.error, /没.*存/);
      assert.equal(readReceipt(r.id, read).error, read.error);
    } else {
      assert.equal(read.answer, answer);
      assert.equal(fs.statSync(base + '.last.md').mode & 0o777, 0o600);
      assert.equal(meta.replyReady, true);
    }
    assert.equal(e.calls().length, 1);
  });
}

async function delivered(t, error) {
  const e = await setup(t), env = process.env;
  process.env = e.env;
  t.after(() => { process.env = env; });
  const band = 'b-0000000123', rollout = e.rollout(T.local), turn = 't1';
  const note = makeNote({ band, kind: 'send', via: 'queue', text: '测试', from: { agent: 'you' },
    to: { session: T.local, loft: 'local' }, now: Date.now() - 10000, track: { rollout, turn, watcher: 2147483647 } });
  const payloads = [{ type: 'task_started' }, { type: 'user_message', message: band }];
  if (error) payloads.push({ type: 'task_complete', last_agent_message: answer });
  fs.appendFileSync(rollout, payloads.map(p => JSON.stringify({ payload: { ...p, turn_id: turn } }) + '\n').join(''));
  await addNote({ ...note, state: error ? 'lost' : 'delivered', error });
  return { ...e, band, updated: note.updated };
}

test('进度相同不写账本，死亡看护可以按时回收', async t => {
  const { band, updated } = await delivered(t);
  const rename = t.mock.method(fs, 'renameSync');
  const n = await step(band);
  assert.equal(n.updated, updated);
  assert.equal(rename.mock.calls.length, 0);
  assert.equal((await reapOrphan(n, updated + 16000)).state, 'lost');
});

test('没写回复的完成也提醒，不算存盘失败', async t => {
  const { band } = await delivered(t);
  const { applyProgress } = await import('../scripts/lib/post.mjs');
  const n = await applyProgress(getNote(band), { state: 'home', turn: 't1', answer: '' });
  assert.deepEqual([n.state, n.replyReady, n.error || ''], ['home', true, '']);
});

test('迟到回信清掉超时说明，事件和记录保留独立警告', async t => {
  const { band, app, cli } = await delivered(t, '等了10分钟还没有结果');
  const r = await cli('read', band);
  assert.deepEqual([r.state, r.answer, r.error], ['home', answer, '']);
  assert.equal(getNote(band).error, '');
  assert.equal(app.events.find(ev => ev.state === 'home').error, '');
});

test('迟到回信不清除独立警告', async t => {
  const warning = '附件副本未保存';
  const { band, app, cli } = await delivered(t, warning);
  assert.equal((await cli('read', band)).error, warning);
  assert.equal(app.events.find(ev => ev.state === 'home').error, warning);
});

test('迟到回信只移除旧说明，保留同一记录里的另一条警告', async t => {
  const { band, app, cli } = await delivered(t, '等了 10 分 0 秒 还没有结果，没有自动重发。\n附件副本未保存');
  assert.equal((await cli('read', band)).error, '附件副本未保存');
  assert.equal(app.events.find(ev => ev.state === 'home').error, '附件副本未保存');
});

for (const lang of ['zh-Hans', 'zh-Hant', 'en']) test(`迟到回信清掉等待说明：${lang}`, async t => {
  const i18n = await import('../scripts/lib/i18n.mjs'), old = i18n.lang();
  t.after(() => i18n.setLang(old));
  i18n.setLang(lang);
  const { applyProgress } = await import('../scripts/lib/post.mjs');
  const texts = [i18n.t('cli.post.wait', { time: '10', id: 'b-1' }), i18n.t('cli.post.watchGone'), i18n.t('cli.post.relayTimeout')];
  const { band } = await delivered(t);
  const reset = () => updateJournal(notes => { notes.find(n => n.band === band).state = 'delivered'; });
  for (const error of texts) {
    await reset();
    await patchNote(band, { state: 'lost', waiting: true, error });
    assert.equal((await applyProgress(getNote(band), { state: 'home', turn: 't1', answer })).error, '');
    assert.equal(getNote(band).wait_error, undefined);
    // 后来换成别的错误，就不再算等待说明
    await reset();
    await patchNote(band, { state: 'lost', waiting: true, error });
    await patchNote(band, { error: 'other' });
    assert.equal((await applyProgress(getNote(band), { state: 'home', turn: 't1', answer })).error, 'other');
  }
  // 真正走一遍看护退出的路径
  await reset();
  const n = await reapOrphan(getNote(band), Date.now() + 16000);
  assert.deepEqual([n.state, n.error, n.wait_error], ['lost', texts[1], texts[1]]);
  assert.equal((await applyProgress(n, { state: 'home', turn: 't1', answer })).error, '');
});

test('旧记录缺 from 和 to 时，log 和 read 不报错', async t => {
  const { band, env } = await delivered(t);
  await updateJournal(notes => { const n = notes.find(x => x.band === band); delete n.from; delete n.to; n.state = 'lost'; });
  for (const args of [['log'], ['read', band]]) {
    const r = await pigeon(args, env);
    assert.doesNotMatch(r.stderr, /TypeError/);
    assert.match(r.stdout, new RegExp(band));
  }
});

test('进度相同：中继已送达轮询不改时间', async t => {
  const { band, updated } = await delivered(t);
  const { applyProgress } = await import('../scripts/lib/post.mjs');
  const note = getNote(band);
  note.via = 'relay';
  note.track.relay_turn = 'relay';
  const rename = t.mock.method(fs, 'renameSync');
  const n = await applyProgress(note, { state: 'delivered', relayTurn: 'relay', threadId: T.local });
  assert.equal(n.updated, updated);
  assert.equal(rename.mock.calls.length, 0);
});
