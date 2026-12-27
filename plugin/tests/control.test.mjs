// 管住派出去的活：pigeon stop（整组停、记成已停止、放掉并发位）、run 被停下、超时说清做到哪了、
// pigeon resend 从盘上读原文、给 run 开的对话发消息（Codex 桌面应用不接这种对话的排队消息，改成接着它跑一轮）。
// 全用假 codex（fixtures/fake-codex.mjs），不碰真的 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeEnv, fixtureEnv, pigeon, until, PIGEON, T } from './helpers.mjs';
import { canMove, TERMINAL } from '../scripts/lib/journal.mjs';
import { groupStatus } from '../scripts/lib/proc.mjs';
import { stepOf, lastText } from '../scripts/lib/run.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const lastJSON = s => JSON.parse(String(s).trim().split('\n').pop());
const runsOf = e => path.join(e.pigeonHome, 'runs');
const metaOf = (e, id) => JSON.parse(fs.readFileSync(path.join(runsOf(e), `${id}.meta.json`), 'utf8'));
const firstMeta = e => {
  try { const f = fs.readdirSync(runsOf(e)).find(x => x.endsWith('.meta.json')); return f ? JSON.parse(fs.readFileSync(path.join(runsOf(e), f), 'utf8')) : null; } catch { return null; }
};
const slots = e => { try { return fs.readdirSync(path.join(e.pigeonHome, 'running')); } catch { return []; } };

// 起一件一直不结束的 run（假 codex 的 hang：起一个孙进程挂着，报两步动作和一句话）
function hangingRun(e, extra = []) {
  const gcFile = path.join(e.root, `gc-${Date.now()}.pid`);
  const env = { ...e.env, FAKE_CODEX_MODE: 'hang', FAKE_CODEX_GRANDCHILD: gcFile };
  const child = spawn(process.execPath, [PIGEON, 'run', '--kind', 'code', '--title', '挂着的活', '--cwd', e.root, ...extra, '--', '一直跑'], { env: fixtureEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', c => { out += c; });
  child.stderr.on('data', c => { out += c; });
  const closed = new Promise(r => child.on('close', code => r({ code, out })));
  const ready = until(() => fs.existsSync(gcFile) && firstMeta(e)?.pgid && (firstMeta(e)?.last_steps || []).length >= 2, 15000)
    .then(() => ({ meta: firstMeta(e), gc: Number(fs.readFileSync(gcFile, 'utf8')) }));
  return { child, env, closed, ready };
}

test('状态：没结束的都能停，停了就不再动', () => {
  assert.ok(TERMINAL.has('stopped'));
  for (const s of ['asking', 'queued', 'flying', 'delivered']) assert.equal(canMove(s, 'stopped'), true, s);
  for (const s of ['home', 'refused', 'lost']) assert.equal(canMove(s, 'stopped'), false, s);
  assert.equal(canMove('stopped', 'home'), false);
  assert.equal(canMove('lost', 'stopped', { stop_unconfirmed: true }), true, '无法确认的可以再停一次');
});

// 查不到进程的启动时间（沙箱里跑不了 ps）
const NO_PS = '--import=data:text/javascript,' + encodeURIComponent(`import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';
const real = cp.execFileSync; cp.execFileSync = (file, ...rest) => { if (String(file).endsWith('/ps')) throw new Error('no ps'); return real(file, ...rest); }; syncBuiltinESMExports();`);

test('停完以后核对进程组：没了、还在、编号被复用、查不到分得清', () => {
  const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  try {
    const now = Date.now();
    assert.equal(groupStatus({ pgid: child.pid, spawnedAt: now }), 'ours');
    assert.equal(groupStatus({ pgid: child.pid, spawnedAt: now - 3600e3 }), 'gone', '启动时间对不上，是别人的进程');
    assert.equal(groupStatus({ pgid: child.pid }), 'unknown');
    assert.equal(groupStatus({ pgid: 2 ** 30, spawnedAt: now }), 'gone');
    assert.equal(groupStatus({}), 'none');
  } finally { process.kill(-child.pid, 'SIGKILL'); }
});

test('pigeon stop b-…：查不到进程时说无法确认，能再停一次', async () => {
  const e = makeEnv();
  let gc = 0;
  try {
    const gcFile = path.join(e.root, 'gc-unsure.pid');
    const env = { ...e.env, FAKE_CODEX_MODE: 'hang', FAKE_CODEX_GRANDCHILD: gcFile };
    const r = await pigeon(['new', '--loft', 'local', '--cwd', e.root, '--title', '挂着', '--json', '一直跑'], env);
    const band = lastJSON(r.stdout).band, find = () => e.journal().notes.find(n => n.band === band);
    await until(() => fs.existsSync(gcFile) && find()?.track?.pgid, 15000);
    gc = Number(fs.readFileSync(gcFile, 'utf8'));
    process.kill(find().track.watcher, 'SIGKILL');
    await until(() => !alive(find().track.watcher), 5000);
    const s = await pigeon(['stop', band, '--json'], { ...env, NODE_OPTIONS: NO_PS });
    assert.equal(s.code, 0, s.stderr);
    const j = lastJSON(s.stdout);
    assert.equal(j.outcome, 'unconfirmed');
    assert.equal(j.state, 'lost');
    assert.match(j.detail, /无法确认 Codex 的进程是否已停下/);
    assert.ok(alive(gc), '进程确实还在');
    assert.equal(find().stop_unconfirmed, true);
    assert.match((await pigeon(['log'], env)).stdout, /无法确认/);
    const plain = await pigeon(['stop', band], { ...env, NODE_OPTIONS: NO_PS });
    assert.doesNotMatch(plain.stdout, /已停下 b-/);
    // 查得到以后再停一次，才写已停止
    const again = await pigeon(['stop', band, '--json'], env);
    assert.equal(lastJSON(again.stdout).outcome, 'killed', again.stdout + again.stderr);
    await until(() => !alive(gc), 5000);
    assert.equal(find().state, 'stopped');
    assert.equal(find().stop_unconfirmed, undefined);
  } finally { if (gc && alive(gc)) process.kill(gc, 'SIGKILL'); e.cleanup(); }
});

test('pigeon stop pg-…：查不到进程时说无法确认，能再停一次', async () => {
  const e = makeEnv();
  let gc = 0;
  try {
    const h = hangingRun(e);
    const { meta, gc: g } = await h.ready; gc = g;
    h.child.kill('SIGKILL');
    await h.closed;
    const s = await pigeon(['stop', meta.id, '--json'], { ...h.env, NODE_OPTIONS: NO_PS });
    const j = lastJSON(s.stdout);
    assert.equal(j.status, 'unconfirmed', s.stdout + s.stderr);
    assert.match(j.summary, /无法确认 Codex 的进程是否已停下/);
    assert.ok(alive(gc), '进程确实还在');
    const plain = await pigeon(['stop', meta.id], { ...h.env, NODE_OPTIONS: NO_PS });
    assert.doesNotMatch(plain.stdout, /都停了/);
    const again = await pigeon(['stop', meta.id, '--json'], h.env);
    assert.equal(lastJSON(again.stdout).status, 'stopped', again.stdout + again.stderr);
    await until(() => !alive(gc), 5000);
    assert.equal(metaOf(e, meta.id).status, 'stopped');
  } finally { if (gc && alive(gc)) process.kill(gc, 'SIGKILL'); e.cleanup(); }
});

test('最后几步：命令、改了哪些文件；说做到哪了', () => {
  assert.deepEqual(stepOf({ type: 'item.started', item: { type: 'command_execution', command: '/bin/zsh -lc "npm test"' } }), { k: 'cmd', text: 'npm test' });
  assert.deepEqual(stepOf({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/p/a.js' }, { path: '/p/b/c.js' }] } }, '/p'), { k: 'edit', text: 'a.js, b/c.js' });
  assert.equal(stepOf({ type: 'item.completed', item: { type: 'agent_message', text: 'x' } }), null);
  assert.match(lastText([{ k: 'cmd', text: 'npm test' }, { k: 'edit', text: 'a.js' }], '快好了'), /最后在做 跑 npm test → 改了 a\.js；它最后说：快好了/);
  assert.equal(lastText([], ''), '还没看到它做了什么');
});

test('pigeon stop pg-…：整个进程组停掉（孙进程也没了），记成已停止，放掉并发位', async () => {
  const e = makeEnv();
  try {
    const h = hangingRun(e);
    const { meta, gc } = await h.ready;
    assert.equal(meta.status, 'running');
    assert.ok(alive(gc), '孙进程先在跑');
    assert.equal(slots(e).length, 1);
    const r = await pigeon(['stop', meta.id, '--json'], h.env);
    assert.equal(r.code, 0, r.stderr);
    const j = lastJSON(r.stdout);
    assert.equal(j.ok, true);
    assert.equal(j.status, 'stopped');
    const { code, out } = await h.closed;
    assert.equal(code, 5, out);
    assert.match(out, /Codex 已停止/);
    await until(() => !alive(gc), 5000);
    const m = metaOf(e, meta.id);
    assert.equal(m.status, 'stopped');
    assert.match(m.summary, /^已停止（做了 .+）：最后在做 跑 npm run dev → 改了 src\/app\.js, README\.md；它最后说：改好了入口/);
    assert.deepEqual(m.last_steps.map(s => s.k), ['cmd', 'edit']);
    assert.deepEqual(slots(e), []);
    // 已经停了的再停：说已经结束了
    const again = await pigeon(['stop', meta.id, '--json'], h.env);
    assert.equal(again.code, 1);
    assert.equal(lastJSON(again.stdout).code, 'ended');
  } finally { e.cleanup(); }
});

test('run 自己收到 SIGTERM（Claude 那边停了命令）：停掉 Codex 整组，记成已停止，放掉并发位', async () => {
  const e = makeEnv();
  try {
    const h = hangingRun(e);
    const { meta, gc } = await h.ready;
    h.child.kill('SIGTERM');
    const { code } = await h.closed;
    assert.equal(code, 5);
    await until(() => !alive(gc), 5000);
    await until(() => !alive(meta.pgid), 5000);
    const m = metaOf(e, meta.id);
    assert.equal(m.status, 'stopped');
    assert.deepEqual(slots(e), []);
  } finally { e.cleanup(); }
});

test('超时：摘要给原因和下一步，meta 留最后几步，孙进程也停掉', async () => {
  const e = makeEnv({ settings: { codex: { timeoutMin: 0.03 } } });
  try {
    const h = hangingRun(e);
    const { meta, gc } = await h.ready;
    const { code, out } = await h.closed;
    assert.equal(code, 2, out);
    await until(() => !alive(gc), 8000);
    const m = metaOf(e, meta.id);
    assert.equal(m.status, 'failed');
    assert.deepEqual(m.failure, { code: 'timeout' });
    assert.match(m.summary, /^超时[\s\S]*npm run dev[\s\S]*改好了入口/);
    assert.equal(m.last_steps.length, 2);
    assert.match(out, /pigeon resend /);
  } finally { e.cleanup(); }
});

test('run 的命令被 SIGKILL（来不及收拾）：收尸时停掉它留下的 Codex 进程组，记成已停止', async () => {
  const e = makeEnv();
  try {
    const h = hangingRun(e);
    const { meta, gc } = await h.ready;
    h.child.kill('SIGKILL');
    await h.closed;
    assert.ok(alive(gc), 'run 没了，孙进程还在（这正是要收的）');
    const r = await pigeon(['_reap'], h.env);
    assert.equal(r.code, 0, r.stderr);
    await until(() => !alive(gc), 5000);
    const m = metaOf(e, meta.id);
    assert.equal(m.status, 'stopped');
    assert.match(m.summary, /派活的命令中途被停掉了/);
    assert.deepEqual(slots(e), []);
  } finally { e.cleanup(); }
});

test('pigeon resend pg-…：从盘上读原文照原样再派，新的一件带 retry_of；没有原文的说清楚', async () => {
  const e = makeEnv();
  try {
    const r1 = await pigeon(['run', '--kind', 'review', '--title', '审一下', '--cwd', e.root, '--json', '--', '帮我看看 a.js 的边界情况'], e.env);
    assert.equal(r1.code, 0, r1.stderr);
    const first = lastJSON(r1.stdout).id;
    const order = path.join(runsOf(e), `${first}.order.json`);
    assert.equal(fs.statSync(order).mode & 0o777, 0o600);
    const r2 = await pigeon(['resend', first, '--json'], e.env);
    assert.equal(r2.code, 0, r2.stderr);
    const second = lastJSON(r2.stdout).id;
    assert.notEqual(second, first);
    const m = metaOf(e, second);
    assert.equal(m.retry_of, first);
    assert.equal(m.title, '审一下');
    assert.equal(m.kind, 'review');
    const execs = e.calls().filter(c => c.argv[0] === 'exec');
    assert.equal(execs.length, 2);
    assert.ok(execs[1].argv.at(-1).startsWith('帮我看看 a.js 的边界情况'), '原文从盘上读回来');
    assert.ok(execs[1].argv.includes('read-only'));
    const none = await pigeon(['resend', 'pg-nosuchtask1', '--json'], e.env);
    assert.equal(none.code, 1);
    assert.equal(lastJSON(none.stdout).code, 'no_order');
  } finally { e.cleanup(); }
});

test('pigeon resend b-…：命令行发的消息也能重发（原文在盘上），新的一件带 retry_of', async () => {
  const e = makeEnv({ mode: 'silent' });
  try {
    const r1 = await pigeon(['send', '--to', T.local, '--reason', '它熟', '--json', '跑一下测试\n第二行'], e.env);
    assert.equal(r1.code, 0, r1.stderr);
    const band = lastJSON(r1.stdout).band;
    assert.equal(fs.statSync(path.join(e.pigeonHome, 'bodies', `${band}.order.json`)).mode & 0o777, 0o600);
    const r2 = await pigeon(['resend', band, '--json'], e.env);
    assert.equal(r2.code, 0, r2.stderr);
    const nb = lastJSON(r2.stdout).band;
    const n = e.journal().notes.find(x => x.band === nb);
    assert.equal(n.retry_of, band);
    assert.equal(n.to.session, T.local);
    assert.equal(n.why.reason, '它熟');
    const qs = e.calls().filter(c => c.argv[0] === 'queue');
    assert.equal(qs.length, 2);
    assert.ok(qs[1].argv.join(' ').includes('跑一下测试\n第二行'));
  } finally { e.cleanup(); }
});

test('给 run 开的对话发消息：不走排队（桌面应用不接），接着这条对话跑一轮；标题用 run 的 --title', async () => {
  const e = makeEnv();
  try {
    fs.mkdirSync(runsOf(e), { recursive: true });
    const meta = { id: 'pg-tl0001abc', title: '时间线视图', kind: 'code', cwd: e.root, status: 'done', thread: T.never, started: Date.now() - 5000 };
    fs.writeFileSync(path.join(runsOf(e), `${meta.id}.meta.json`), JSON.stringify(meta));
    // 写任务号、写对话 id 都行
    for (const to of [meta.id, T.never]) {
      const r = await pigeon(['send', '--to', to, '--json', '再改一下颜色'], e.env);
      assert.equal(r.code, 0, r.stderr);
      const band = lastJSON(r.stdout).band;
      const w = await pigeon(['wait', band, '--timeout', '0.5'], e.env);
      assert.match(w.stdout, /已回信/);
      assert.match(w.stdout, /接着做：再改一下颜色/);
      const n = e.journal().notes.find(x => x.band === band);
      assert.equal(n.track.method, 'resume');
      assert.equal(n.to.title, '时间线视图', '标题是 run 的 --title，不是说明的第一行');
    }
    const calls = e.calls();
    assert.equal(calls.filter(c => c.argv[0] === 'queue').length, 0, '没有排进 Codex 的队列');
    const resumes = calls.filter(c => c.argv.includes('resume'));
    assert.equal(resumes.length, 2);
    assert.deepEqual(resumes[0].argv.slice(-3), ['resume', T.never, '-']);
    // 那件 run 还在跑：马上说清楚，不假装发出去
    fs.writeFileSync(path.join(runsOf(e), `${meta.id}.meta.json`), JSON.stringify({ ...meta, status: 'running', pid: process.pid }));
    const busy = await pigeon(['send', '--to', meta.id, '--json', '再来'], e.env);
    assert.equal(busy.code, 3);
    assert.match(lastJSON(busy.stdout).error, /还在跑.*pigeon stop pg-tl0001abc/);
    // 临时任务没留对话
    fs.writeFileSync(path.join(runsOf(e), 'pg-temp0001x.meta.json'), JSON.stringify({ id: 'pg-temp0001x', title: 't', status: 'done', temp: true, thread: '' }));
    const temp = await pigeon(['send', '--to', 'pg-temp0001x', '--json', '再来'], e.env);
    assert.equal(temp.code, 64);
    assert.match(lastJSON(temp.stdout).error, /临时任务/);
  } finally { e.cleanup(); }
});

test('给 run 开的对话发消息：桌面应用占着那条对话（接着跑被拒）时改走排队，照常等到回信', async () => {
  const e = makeEnv();
  try {
    fs.mkdirSync(runsOf(e), { recursive: true });
    const meta = { id: 'pg-tl0002abc', title: '补发测试', kind: 'general', cwd: e.root, status: 'done', thread: T.never, started: Date.now() - 5000 };
    fs.writeFileSync(path.join(runsOf(e), `${meta.id}.meta.json`), JSON.stringify(meta));
    const env = { ...e.env, FAKE_CODEX_RESUME_BUSY: '1' };
    const r = await pigeon(['send', '--to', meta.id, '--json', '再改一下颜色'], env);
    assert.equal(r.code, 0, r.stderr);
    const band = lastJSON(r.stdout).band;
    const w = await pigeon(['wait', band, '--timeout', '0.5'], env);
    assert.match(w.stdout, /已回信/);
    assert.match(w.stdout, /收到：再改一下颜色/);
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.track.method, '', '改走排队后按排队的消息跟');
    assert.ok(n.track.queue_id);
    const calls = e.calls();
    assert.equal(calls.filter(c => c.argv.includes('resume')).length, 1);
    assert.equal(calls.filter(c => c.argv[0] === 'queue').length, 1);
  } finally { e.cleanup(); }
});

test('pigeon stop b-…：看护进程起的 Codex 整组停掉，消息记成已停止', async () => {
  const e = makeEnv();
  try {
    const gcFile = path.join(e.root, 'gc-note.pid');
    const env = { ...e.env, FAKE_CODEX_MODE: 'hang', FAKE_CODEX_GRANDCHILD: gcFile };
    const r = await pigeon(['new', '--loft', 'local', '--cwd', e.root, '--title', '挂着', '--json', '一直跑'], env);
    assert.equal(r.code, 0, r.stderr);
    const band = lastJSON(r.stdout).band;
    await until(() => fs.existsSync(gcFile) && e.journal().notes.find(n => n.band === band)?.track?.pgid, 15000);
    const gc = Number(fs.readFileSync(gcFile, 'utf8'));
    const s = await pigeon(['stop', band, '--json'], env);
    assert.equal(s.code, 0, s.stderr);
    const j = lastJSON(s.stdout);
    assert.equal(j.outcome, 'killed');
    await until(() => !alive(gc), 5000);
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.state, 'stopped');
    assert.match(n.error, /已经停下 Codex 的进程/);
    await until(() => !alive(n.track.watcher), 5000);
  } finally { e.cleanup(); }
});

test('pigeon stop b-…：已经排进 Codex 队列的撤不回，照实说；用法不对回 64', async () => {
  const e = makeEnv({ mode: 'silent' });
  try {
    const r = await pigeon(['send', '--to', T.local, '--json', '你好'], e.env);
    const band = lastJSON(r.stdout).band;
    const s = await pigeon(['stop', band, '--json'], e.env);
    assert.equal(s.code, 0, s.stderr);
    const j = lastJSON(s.stdout);
    assert.equal(j.outcome, 'queued_codex');
    assert.match(j.detail, /撤不回/);
    assert.equal(e.journal().notes.find(x => x.band === band).state, 'stopped');
    assert.equal((await pigeon(['stop', 'nope', '--json'], e.env)).code, 64);
  } finally { e.cleanup(); }
});

for (const cmd of ['run','new']) test(cmd + ' 重发前若项目软链接已经改指另一目录，保留旧任务并拒绝启动', async () => {
  const e=makeEnv();
  try {
    const cwd=path.join(e.root,'current');
    for (const d of ['A','B']) fs.mkdirSync(path.join(e.root,d));
    fs.symlinkSync('A',cwd,'dir');
    const r=await pigeon([cmd,'--cwd',cwd,'--json','--','检查目录'],e.env);
    assert.equal(r.code,0,r.stderr);
    const {id,band}=lastJSON(r.stdout);
    if (band) await pigeon(['wait',band,'--timeout','8','--json'],e.env);
    const count=e.calls().filter(c=>c.argv[0]==='exec').length;
    assert.equal(count,1);
    fs.unlinkSync(cwd); fs.symlinkSync('B',cwd,'dir');
    const retry=await pigeon(['resend',id||band,'--json'],e.env);
    assert.equal(retry.code,1);
    assert.equal(lastJSON(retry.stdout).code,'project_changed');
    assert.equal(e.calls().filter(c=>c.argv[0]==='exec').length,count);
  } finally { e.cleanup(); }
});
