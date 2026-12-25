// 状态健壮性：长输出不截断、锁只抢死掉的、坏文件不被覆盖、没人管的消息会被收掉、中继说对方不在了
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withLock, withLockSync, patchSettings } from '../scripts/lib/common.mjs';
import { updateJournal, addNote, readJournal } from '../scripts/lib/journal.mjs';
import { relayProgress, refusedCode } from '../scripts/lib/relay.mjs';
import { makeEnv, pigeon, deadPort } from './helpers.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-robust-'));
// 一个已经退出的进程号
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

test('长输出：--json 超过 64 KB 也完整输出', async () => {
  const e = makeEnv();
  e.env.PIGEON_PORT = String(await deadPort());
  const now = Date.now();
  const notes = Array.from({ length: 60 }, (_, i) => ({
    band: 'b-' + String(i).padStart(10, '0'), kind: 'send', state: 'home', created: now, updated: now - i,
    from: { agent: 'claude' }, to: { loft: 'local', session: 'x' }, preview: 'p'.repeat(2000),
  }));
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes }));
  const r = await pigeon(['log', '--json', '-n', '60'], e.env);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.length > 100000, `只拿到 ${r.stdout.length} 字节`);
  assert.equal(JSON.parse(r.stdout).notes.length, 60);
});

test('锁：持有者已经退出的锁会被抢过来，活着的不抢', async () => {
  const dir = tmp(), file = path.join(dir, 'x.json');
  fs.mkdirSync(file + '.lock');
  fs.writeFileSync(path.join(file + '.lock', 'owner'), JSON.stringify({ pid: deadPid(), host: os.hostname(), token: 'x' }));
  assert.equal(await withLock(file, () => 'got'), 'got');
  assert.ok(!fs.existsSync(file + '.lock'), '用完要放掉');
  // 刚建好、还没写 pid 的锁：不到 10 秒不抢
  fs.mkdirSync(file + '.lock');
  let hit = false;
  const p = withLock(file, () => { hit = true; });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(hit, false);
  fs.rmSync(file + '.lock', { recursive: true });
  await p;
  assert.equal(hit, true);
  // 同步版：持有者已经退出的也抢得过来
  fs.mkdirSync(file + '.lock');
  fs.writeFileSync(path.join(file + '.lock', 'owner'), JSON.stringify({ pid: deadPid(), host: os.hostname(), token: 'y' }));
  assert.equal(withLockSync(file, () => 'sync'), 'sync');
  // 别的机器的锁：pid 判不了，刚拿的不抢
  fs.mkdirSync(file + '.lock');
  fs.writeFileSync(path.join(file + '.lock', 'owner'), JSON.stringify({ pid: deadPid(), host: 'another-mac', token: 'z' }));
  assert.throws(() => withLockSync(file, () => 'no'), /占用太久/);
  fs.rmSync(file + '.lock', { recursive: true });
});

test('锁：不删别人的锁（同一个进程后来又拿到的也不删）', async () => {
  const dir = tmp(), file = path.join(dir, 'x.json');
  await withLock(file, () => {
    // 期间锁被当成没人管抢走，换成了别人的
    fs.rmSync(file + '.lock', { recursive: true });
    fs.mkdirSync(file + '.lock');
    fs.writeFileSync(path.join(file + '.lock', 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'someone-else' }));
  });
  assert.ok(fs.existsSync(file + '.lock'), '别人的锁要留着');
});

test('锁：释放时先整个挪走再删，别人这时拿到的锁不受影响', t => {
  const file = path.join(tmp(), 'x.json'), lock = file + '.lock', rm = fs.rmSync;
  let taken = false, held = false;
  t.mock.method(fs, 'rmSync', (target, options) => {
    // 模拟释放到一半时，另一个进程刚好拿到锁
    if (held && !taken) { taken = true; fs.mkdirSync(lock); fs.writeFileSync(path.join(lock, 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'next' })); }
    return rm(target, options);
  });
  assert.equal(withLockSync(file, () => { held = true; return 'ok'; }), 'ok');
  assert.ok(taken);
  assert.equal(JSON.parse(fs.readFileSync(path.join(lock, 'owner'), 'utf8')).token, 'next');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['x.json.lock'], '挪走的那份要删干净');
});

test('任务记录坏了：改名留底，从空记录开始，不直接覆盖', async () => {
  const dir = tmp(), file = path.join(dir, 'journal.json');
  fs.writeFileSync(file, '{"notes": [ {"band": "b-半截');
  const orig = process.stderr.write;
  let said = '';
  process.stderr.write = s => { said += s; return true; };
  try { await addNote({ band: 'b-0000000001', state: 'home', created: Date.now() }, file); } finally { process.stderr.write = orig; }
  const bak = fs.readdirSync(dir).filter(f => f.startsWith('journal.json.bad-'));
  assert.equal(bak.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), '{"notes": [ {"band": "b-半截');
  assert.deepEqual(readJournal(file).notes.map(n => n.band), ['b-0000000001']);
  assert.match(said, /留底/);
  // 文件不存在不算坏
  const f2 = path.join(dir, 'none.json');
  await updateJournal(n => n.push({ band: 'b-0000000002', state: 'home', created: Date.now() }), f2);
  assert.equal(fs.readdirSync(dir).filter(f => f.startsWith('none.json.bad-')).length, 0);
});

test('任务记录这会儿读不了（不是坏了）：不改名、不重置，报错', async () => {
  const dir = tmp(), file = path.join(dir, 'journal.json');
  fs.mkdirSync(file); // 读目录会得到 EISDIR
  await assert.rejects(addNote({ band: 'b-0000000003', state: 'home', created: Date.now() }, file), /读不了任务记录/);
  assert.ok(fs.statSync(file).isDirectory());
  assert.equal(fs.readdirSync(dir).filter(f => f.includes('.bad-')).length, 0);
});

test('设置文件坏了：应用没开时不写，原样保留', async () => {
  const dir = tmp(), file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{"post": {"relayThread": "abc"');
  const old = { f: process.env.PIGEON_SETTINGS_FILE, p: process.env.PIGEON_PORT };
  process.env.PIGEON_SETTINGS_FILE = file;
  process.env.PIGEON_PORT = String(await deadPort());
  try {
    const r = await patchSettings(s => { s.post = { relayThread: 'new' }; });
    assert.equal(r.ok, false);
    assert.match(r.error, /读不了/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"post": {"relayThread": "abc"');
  } finally {
    for (const [k, v] of [['PIGEON_SETTINGS_FILE', old.f], ['PIGEON_PORT', old.p]]) { if (v == null) delete process.env[k]; else process.env[k] = v; }
  }
});

test('收尸：发送命令没了的“等你确认”、看护进程没了的“进行中”，pigeon log 时都收掉', async () => {
  const e = makeEnv();
  e.env.PIGEON_PORT = String(await deadPort());
  const dead = deadPid(), old = Date.now() - 60000;
  const base = { kind: 'send', from: { agent: 'claude' }, to: { loft: 'local', agent: 'dsh' }, created: old, updated: old };
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [
    { ...base, band: 'b-00000000a1', state: 'asking', track: { asker: dead } },
    { ...base, band: 'b-00000000a2', state: 'flying', track: { asker: dead, watcher: dead, method: 'dsh' } },
    // 发件后、还没起看护进程就没了：只有 asker，过了 2 分钟才收
    { ...base, band: 'b-00000000a3', state: 'flying', created: Date.now() - 300000, updated: Date.now() - 300000, track: { asker: dead } },
    { ...base, band: 'b-00000000a6', state: 'flying', track: { asker: dead } },
    // 还在排队就没了：没发出，不是没回音
    { ...base, band: 'b-00000000a7', state: 'queued', track: { watcher: dead, method: 'dsh' } },
    // 别的机器上的（共用目录）不动
    { ...base, band: 'b-00000000a8', state: 'flying', track: { machine: 'another-mac', watcher: dead, method: 'dsh' } },
    // 经中继发往别的电脑：track.host 是那台设备的 id，照样要收
    { ...base, band: 'b-00000000a9', state: 'asking', track: { machine: os.hostname(), host: 'win', asker: dead } },
    // 记下暂停后、起看护进程前发件命令被杀：没有 watcher，过了 2 分钟按 asker 收
    { ...base, band: 'b-00000000aa', state: 'queued', paused: true, created: Date.now() - 300000, updated: Date.now() - 300000, track: { asker: dead } },
    // 刚更新过的先不动
    { ...base, band: 'b-00000000a4', state: 'flying', updated: Date.now(), track: { watcher: dead, method: 'dsh' } },
    // 看护进程还活着的不动
    { ...base, band: 'b-00000000a5', state: 'flying', track: { watcher: process.pid, method: 'dsh' } },
  ] }));
  const r = await pigeon(['log'], e.env);
  assert.equal(r.code, 0);
  const by = Object.fromEntries(e.journal().notes.map(n => [n.band, n]));
  assert.equal(by['b-00000000a1'].state, 'refused');
  assert.equal(by['b-00000000a1'].reason, 'timeout');
  assert.equal(by['b-00000000a2'].state, 'lost');
  assert.match(by['b-00000000a2'].error, /进程不在了/);
  assert.equal(by['b-00000000a3'].state, 'lost');
  assert.equal(by['b-00000000a6'].state, 'flying');
  assert.equal(by['b-00000000a7'].state, 'refused');
  assert.equal(by['b-00000000a8'].state, 'flying');
  assert.equal(by['b-00000000a9'].state, 'refused');
  assert.equal(by['b-00000000aa'].state, 'refused');
  assert.equal(by['b-00000000aa'].paused, false);
  assert.equal(by['b-00000000a4'].state, 'flying');
  assert.equal(by['b-00000000a5'].state, 'flying');
  // 应用用的 _reap：只输出一行 JSON
  const r2 = await pigeon(['_reap'], e.env);
  assert.deepEqual(JSON.parse(r2.stdout), { ok: true, reaped: 0 });
});

test('中继：对方对话归档了、不存在了，原因记成对方不在了', () => {
  assert.equal(refusedCode('session 01a1 is archived. Run `codex unarchive 01a1` to unarchive it first.'), 'no_target');
  assert.equal(refusedCode('thread not found'), 'no_target');
  assert.equal(refusedCode('host offline'), 'offline');
  const band = 'b-00000000b1';
  const answer = '```json\n' + JSON.stringify({ pigeon: band, sent: false, error: '远程对话已归档，发送工具拒绝发送。' }) + '\n```';
  const ev = [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `纸条 ${band}` }], internal_chat_message_metadata_passthrough: { turn_id: 't1' } } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: answer } },
  ];
  const p = relayProgress(ev, band);
  assert.equal(p.state, 'refused');
  assert.equal(p.reason, 'no_target');
  assert.match(p.error, /归档/);
});
