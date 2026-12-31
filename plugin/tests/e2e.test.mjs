// 端到端：真的跑 pigeon.mjs（以及后台看护进程），但 codex 是假的（fixtures/fake-codex.mjs），
// Codex 的数据目录、Pigeon 的状态目录、设置文件都在临时目录里，事件发到测试自己开的 HTTP 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, fakeApp, pigeon, until, T } from './helpers.mjs';

async function setup(opts = {}) {
  const e = makeEnv(opts);
  const app = await fakeApp({ settings: opts.appSettings || null });
  e.env.PIGEON_PORT = String(app.port);
  return { e, app, done: async () => { await app.close(); await e.cleanup({ wait:true }); } };
}
const notes = (app, band) => app.events.filter(x => x.hook_event_name === 'PigeonNote' && x.band === band);
const bandOf = s => (/b-[0-9a-f]{10}/.exec(s) || [])[0];

test('本机发送：排队、看护进程跟到回信到了、回信能读，日志里没有正文', async () => {
  const { e, app, done } = await setup({ mode: 'reply', settings: { post: { waitTimeoutMin: 1 } } });
  try {
    const r = await pigeon(['send', '--to', '跑测试', '请跑一下 npm test，告诉我结果'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    assert.ok(band, r.stdout);
    // 假 codex 收到的 queue 参数
    const q = e.calls().find(c => c.argv[0] === 'queue');
    assert.deepEqual(q.argv.slice(0, 3), ['queue', '--thread', T.local]);
    assert.match(q.argv[4], new RegExp(`请跑一下 npm test[\\s\\S]*${band}`));
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.kind, 'send');
    assert.equal(n.via, 'queue');
    assert.equal(n.chain, band);
    assert.equal(n.count, 1);
    // 发件人带上它所在的目录（应用按它把消息归进频道）
    const { cwd: fromCwd, origin, ...fromRest } = n.from;
    assert.ok(fromCwd, '发件人带了目录');
    assert.deepEqual(Object.keys(origin || {}).filter(k => k !== 'project'), [], '会话号已在 session 里，origin 不重复记');
    assert.deepEqual(fromRest, { loft: 'local', agent: 'claude', session: 'claude-session-test', title: '' });
    assert.equal(n.to.session, T.local);
    assert.equal(n.to.title, '跑测试');
    assert.ok(!fs.readFileSync(path.join(e.pigeonHome, 'journal.json'), 'utf8').includes('npm test'), '日志里不能有正文');
    await until(() => notes(app, band).some(x => x.state === 'home'));
    const states = notes(app, band).map(x => x.state);
    assert.deepEqual(states, ['queued', 'flying', 'delivered', 'home'].filter(s => states.includes(s)));
    assert.equal(states[0], 'queued');
    assert.equal(states.at(-1), 'home');
    assert.equal(notes(app, band)[0].preview, '请跑一下 npm test，告诉我结果');
    assert.match(notes(app, band).at(-1).answer_preview, /^收到：请跑一下 npm test/);
    assert.ok(notes(app, band).slice(1).every(x => x.preview === ''));
    const rd = await pigeon(['read', band], e.env);
    assert.equal(rd.code, 0);
    assert.match(rd.stdout, /已回信/);
    assert.match(rd.stdout, /收到：请跑一下 npm test/);
    const lg = await pigeon(['log', '-n', '5'], e.env);
    assert.match(lg.stdout, new RegExp(band));
  } finally { await done(); }
});

test('send --wait：同步等到回信并打印', async () => {
  const { e, done } = await setup({ mode: 'reply' });
  try {
    e.env.FAKE_CODEX_DELAY_MS = '300';
    const r = await pigeon(['send', '--to', T.local, '--wait', '在吗'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /已回信/);
    assert.match(r.stdout, /收到：在吗/);
  } finally { await done(); }
});

test('对方一直不接手：超时标没回音，不重发', async () => {
  const { e, app, done } = await setup({ mode: 'silent', settings: { post: { waitTimeoutMin: 0.05 } } });
  try {
    const r = await pigeon(['send', '--to', '跑测试', '你好'], e.env);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'lost', 15000);
    assert.match(e.journal().notes[0].error, /没有自动重发/);
    assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, 1, '只排了一次');
    await until(() => notes(app, band).some(x => x.state === 'lost'));
    const w = await pigeon(['wait', band, '--timeout', '0.05'], e.env);
    assert.equal(w.code, 1);
    assert.match(w.stdout, /没回音/);
  } finally { await done(); }
});

test('--to 写任务编号：接着那件活所在的对话说；read --json 带上对话 id', async () => {
  const { e, done } = await setup({ mode: 'reply' });
  try {
    const a = bandOf((await pigeon(['send', '--to', '跑测试', '--wait', '第一句'], e.env)).stdout);
    const rj = JSON.parse((await pigeon(['read', a, '--json'], e.env)).stdout);
    assert.equal(rj.session, T.local);
    assert.equal(rj.agent, 'codex');
    const rd = await pigeon(['read', a], e.env);
    assert.match(rd.stdout, new RegExp(`接着说：pigeon send --to ${a}`));
    const r = await pigeon(['send', '--to', a, '第二句'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const qs = e.calls().filter(c => c.argv[0] === 'queue');
    assert.equal(qs.length, 2);
    assert.equal(qs[1].argv[2], T.local);
    // 没拿到对话 id 的那条（收件人不存在、没发出）：报错，不发
    const bad = bandOf((await pigeon(['send', '--to', '不存在的对话', '你好'], e.env)).stdout);
    const r2 = await pigeon(['send', '--to', bad, '你好'], e.env);
    assert.equal(r2.code, 64);
    assert.match(r2.stderr, /还没拿到对话 id/);
    const r3 = await pigeon(['send', '--to', 'b-0000000000', '你好'], e.env);
    assert.equal(r3.code, 1);
    assert.match(r3.stdout, /任务记录里没有 b-0000000000/);
  } finally { await done(); }
});

test('--to 写 Pigeon 新开对话时给的标题也能找到；之后 send 沿用这个标题', async () => {
  const { e, done } = await setup({ mode: 'reply' });
  try {
    const now = Date.now();
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [{
      band: 'b-00000000aa', kind: 'new', state: 'home', created: now, updated: now, chain: 'b-00000000aa', count: 1,
      from: { loft: 'local', agent: 'claude', session: 's', title: '' },
      to: { loft: 'local', loft_name: '这台 Mac', agent: 'codex', session: T.local, title: '地图方案' }, via: 'queue', track: { method: 'exec' },
    }] }));
    const r = await pigeon(['send', '--to', '地图方案', '接着改'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.calls().find(c => c.argv[0] === 'queue').argv[2], T.local);
    const n = e.journal().notes.find(x => x.band === bandOf(r.stdout));
    assert.equal(n.to.title, '地图方案', '标题用 Pigeon 开的时候给的，不用 Codex 那边的');
    const r2 = await pigeon(['send', '--to', T.local, '--title', '地图方案·第二轮', '再改'], e.env);
    assert.equal(e.journal().notes.find(x => x.band === bandOf(r2.stdout)).to.title, '地图方案·第二轮');
  } finally { await done(); }
});

test('codex queue 失败：没发出，看护进程不启动', async () => {
  const { e, done } = await setup({ mode: 'fail' });
  try {
    const r = await pigeon(['send', '--to', '跑测试', '你好'], e.env);
    assert.equal(r.code, 1);
    const n = e.journal().notes[0];
    assert.equal(n.state, 'refused');
    assert.match(n.error, /codex queue 没排上/);
    assert.ok(!n.track.watcher);
  } finally { await done(); }
});

test('收件人不存在 → 没发出并记日志；有歧义 → 报错不记', async () => {
  const { e, done } = await setup();
  try {
    const r = await pigeon(['send', '--to', '不存在的对话', '你好'], e.env);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /没发出/);
    assert.equal(e.journal().notes[0].state, 'refused');
    assert.equal(e.calls().length, 0, '没有调用 codex');
    const amb = await pigeon(['send', '--to', '0199cccc', '你好'], e.env);
    assert.equal(amb.code, 64);
    assert.match(amb.stderr, /对上了 \d+ 条本机对话/);
    const arch = await pigeon(['send', '--to', '旧对话', '你好'], e.env);
    assert.equal(arch.code, 1, '归档的对话不参与按标题搜索');
    const archId = await pigeon(['send', '--to', T.archived, '你好'], e.env);
    assert.equal(archId.code, 1);
    assert.match(archId.stdout, /已归档/);
    assert.equal(e.calls().length, 0, '都没有调用 codex');
  } finally { await done(); }
});

test('防循环：沿着 --reply-to 传到上限就拒发', async () => {
  const { e, done } = await setup({ settings: { post: { maxHops: 2 } } });
  try {
    const a = bandOf((await pigeon(['send', '--to', '跑测试', '第一程'], e.env)).stdout);
    const b = bandOf((await pigeon(['send', '--to', '跑测试', '--reply-to', a, '第二程'], e.env)).stdout);
    const nb = e.journal().notes.find(n => n.band === b);
    assert.equal(nb.chain, a);
    assert.equal(nb.count, 2);
    assert.equal(nb.reply_to, a);
    const c = await pigeon(['send', '--to', '跑测试', '--reply-to', b, '第三程'], e.env);
    assert.equal(c.code, 1);
    const nc = e.journal().notes.find(n => n.band === bandOf(c.stdout));
    assert.equal(nc.state, 'refused');
    assert.equal(nc.count, 3);
    assert.match(nc.error, /往返上限 2/);
    assert.equal(e.calls().filter(x => x.argv[0] === 'queue').length, 2);
  } finally { await done(); }
});

test('远程发送：经中继站转发，解析出回信', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [], projects: [] },
    { id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '构建', cwd: 'D:\\Work', updated: 1 }], projects: [] }] };
  const { e, app, done } = await setup({ mode: 'relay-ok', settings: { post: { relayThread: T.relay } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    const r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '帮我看看构建'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /经中继站/);
    const band = bandOf(r.stdout);
    const q = e.calls().find(c => c.argv[0] === 'queue');
    assert.equal(q.argv[2], T.relay, '排到中继站对话');
    assert.match(q.argv[4], /我授权本次发送/);
    assert.match(q.argv[4], new RegExp(T.remote));
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.via, 'relay');
    assert.equal(n.to.loft, T.host);
    assert.equal(n.to.loft_name, 'DESKTOP-TEST01');
    await until(() => notes(app, band).some(x => x.state === 'home'));
    assert.equal(notes(app, band).at(-1).answer_preview, '远程收到了');
    const rd = await pigeon(['read', band], e.env);
    assert.match(rd.stdout, /远程收到了/);
  } finally { await done(); }
});

test('远程发送：中继站审批策略 never → 没发出', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, title: '构建' }], projects: [] }] };
  const { e, done } = await setup({ mode: 'relay-never', settings: { post: { relayThread: T.relay } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    const band = bandOf((await pigeon(['send', '--to', `${T.remote}@${T.host}`, 'hi'], e.env)).stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'refused');
    assert.match(e.journal().notes[0].error, /never/);
  } finally { await done(); }
});

test('远程发送的前置检查：没设中继站、中继站是 never、Codex 应用没开，都给提示且不发', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, title: '构建' }], projects: [] }] };
  const { e, done } = await setup();
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    let r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', 'hi'], e.env);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /pigeon relay use latest/);
    fs.writeFileSync(e.settingsFile, JSON.stringify({ post: { relayThread: T.never } }));
    r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', 'hi'], e.env);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /never/);
    fs.writeFileSync(e.settingsFile, JSON.stringify({ post: { relayThread: T.relay } }));
    r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', 'hi'], { ...e.env, PIGEON_APP_RUNNING: '0' });
    assert.equal(r.code, 3);
    assert.match(r.stdout, /Codex 桌面应用没开/);
    assert.equal(e.calls().length, 0);
  } finally { await done(); }
});

test('本机新开对话：看护进程跑 codex exec，补上对话 id', async () => {
  const { e, app, done } = await setup({ mode: 'reply' });
  try {
    const r = await pigeon(['new', '--loft', 'local', '--project', '测试项目', '--title', '写个测试', '给 add 写单元测试'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.kind, 'new');
    assert.equal(n.to.title, '写个测试');
    assert.match(n.to.session, /^0199ffff-/);
    const ex = e.calls().find(c => c.argv[0] === 'exec');
    assert.ok(ex.argv.includes('-C'));
    assert.equal(ex.argv[ex.argv.indexOf('-C') + 1], e.root);
    assert.ok(!ex.argv.includes('--ephemeral'), '对话要留在 Codex 应用里');
    assert.match(ex.argv.at(-1), new RegExp(band));
    await until(() => notes(app, band).some(x => x.state === 'home'));
    const evs = notes(app, band);
    assert.equal(evs[0].to.session, '', '对话建好之前 session 是空串');
    assert.ok(evs.some(x => x.to.session === n.to.session), '建好后的事件补上 session');
    const rd = await pigeon(['read', band], e.env);
    assert.match(rd.stdout, /完成：给 add 写单元测试/);
  } finally { await done(); }
});

test('远程新开对话：需要项目，经中继站 create_thread', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [], projects: [{ id: 'p-1', name: 'Projects', path: 'D:/Work' }, { id: 'p-2', name: 'Other', path: 'D:/Other' }] }] };
  const { e, done } = await setup({ mode: 'silent', settings: { post: { relayThread: T.relay } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    let r = await pigeon(['new', '--loft', 'DESKTOP-TEST01', '--title', 't', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /--project/);
    r = await pigeon(['new', '--loft', 'DESKTOP-TEST01', '--project', 'Projects', '--title', '新任务', '开始吧'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const q = e.calls().find(c => c.argv[0] === 'queue');
    assert.match(q.argv[4], /create_thread/);
    assert.match(q.argv[4], /"projectId":"p-1"/);
    assert.match(q.argv[4], /"title":"新任务"/);
    const band = bandOf(r.stdout);
    const order = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'bodies', band + '.order.json')));
    assert.equal(order.args.project, 'p-1');
    // 旧项目消失，只剩一个名字恰好等于旧编号的新项目。无明确目标与重发都不能转到它。
    lofts.lofts[0].projects = [{id:'other',name:'p-1',path:'D:/Other'}];
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    const before = e.calls().filter(c => c.argv[0] === 'queue').length;
    for (const cmd of [['new', '--loft', 'DESKTOP-TEST01', 'hi'], ['resend', band]]) {
      const blocked = await pigeon(cmd, e.env);
      assert.equal(blocked.code, 64, blocked.stdout + blocked.stderr);
    }
    assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, before);
  } finally { await done(); }
});

test('远程新开对话：--model / --effort 写进 create_thread 指令和任务记录；参数不对就不发', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '构建', cwd: 'D:\\Work', updated: 1 }], projects: [{ id: 'p-1', name: 'Projects', path: 'D:/Work' }] }] };
  const { e, done } = await setup({ mode: 'silent', settings: { post: { relayThread: T.relay } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    let r = await pigeon(['new', '--loft', 'DESKTOP-TEST01', '--project', 'Projects', '--title', 't', '--effort', 'turbo', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /思考强度只能是/);
    r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '--model', 'gpt-6-luna', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /pigeon new/);
    // 应用传的是 --名字=值，--json 时只有一行 JSON
    r = await pigeon(['send', '--to=构建@DESKTOP-TEST01', '--model=gpt-6-luna', '--json', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.equal(r.stderr, '');
    assert.deepEqual(Object.keys(JSON.parse(r.stdout.trim())).sort(), ['band', 'error', 'ok']);
    r = await pigeon(['new', '--loft=DESKTOP-TEST01', '--project=Projects', '--title=t', '--effort=turbo', '--json', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.equal(r.stderr, '');
    assert.match(JSON.parse(r.stdout.trim()).error, /思考强度只能是/);
    assert.equal(e.calls().filter(c => c.argv[0] === 'queue').length, 0, '参数不对时一条都不发');
    r = await pigeon(['new', '--loft', 'DESKTOP-TEST01', '--project', 'Projects', '--title', '翻译', '--model', 'gpt-6-luna', '--effort', 'High', '开始'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /模型：gpt-6-luna · high/);
    const q = e.calls().find(c => c.argv[0] === 'queue');
    assert.match(q.argv[4], /"model":"gpt-6-luna"/);
    assert.match(q.argv[4], /"thinking":"high"/);
    const n = e.journal().notes.find(x => x.band === bandOf(r.stdout));
    assert.equal(n.model, 'gpt-6-luna');
    assert.equal(n.effort, 'high');
    const lg = await pigeon(['log'], e.env);
    assert.match(lg.stdout, /gpt-6-luna · high/);
  } finally { await done(); }
});

test('本机新开对话：--model / --effort 覆盖设置里的模型', async () => {
  const { e, done } = await setup({ mode: 'reply' });
  try {
    const r = await pigeon(['new', '--loft', 'local', '--project', '测试项目', '--title', 't', '--model', 'gpt-6-luna', '--effort', 'medium', '做点事'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const ex = e.calls().find(c => c.argv[0] === 'exec');
    assert.equal(ex.argv[ex.argv.indexOf('-m') + 1], 'gpt-6-luna');
    assert.ok(ex.argv.includes('model_reasoning_effort="medium"'));
  } finally { await done(); }
});

test('Codex 退出码 0 但没交回信不算完成，停止后正常退出也记成已停止', async () => {
  for (const mode of ['commentary', 'erroronly']) {
    const { e, done } = await setup({ mode });
    try {
      const r = await pigeon(['run', '--cwd', e.root, '--json', '--', '查一下'], e.env);
      assert.equal(r.code, 1, mode + r.stdout);
      assert.equal(JSON.parse(r.stdout).status, 'failed');
    } finally { await done(); }
  }
  const { e, done } = await setup({ mode: 'softstop' });
  try {
    const running = pigeon(['run', '--cwd', e.root, '--json', '--', '慢慢查'], e.env);
    const runs = path.join(e.pigeonHome, 'runs');
    const meta = await until(() => { try { const f = fs.readdirSync(runs).find(x => x.endsWith('.meta.json')); const m = f && JSON.parse(fs.readFileSync(path.join(runs, f))); return m?.thread && m; } catch { return null; } });
    const stopped = await pigeon(['stop', meta.id, '--json'], e.env);
    assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
    assert.equal(JSON.parse((await running).stdout).status, 'stopped');
  } finally { await done(); }
});

test('派给 Codex 时指定的模型、思考强度和权限都生效，重发和接着说沿用，写错就不派', async () => {
  const { e, done } = await setup({ mode: 'reply', settings: { codex: { model: 'settings-model', effort: 'xhigh' } } });
  const arg = (c, k) => c.argv[c.argv.indexOf(k) + 1];
  const execs = () => e.calls().filter(c => c.argv[0] === 'exec');
  try {
    let r = await pigeon(['run', '--kind', 'code', '--cwd', e.root, '--model', 'gpt-x', '--effort', 'Medium', '--sandbox', 'read-only', '--json', '--', '查一遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const check = c => {
      assert.equal(arg(c, '-m'), 'gpt-x');
      assert.ok(c.argv.includes('model_reasoning_effort="medium"'));
      assert.equal(arg(c, '-s'), 'read-only');
    };
    check(execs()[0]);
    const id = fs.readdirSync(path.join(e.pigeonHome, 'runs')).find(f => f.endsWith('.order.json')).replace('.order.json', '');
    for (const extra of [[], ['--background']]) {
      const n = execs().length;
      r = await pigeon(['resend', id, '--json', ...extra], e.env);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      await until(() => execs().length > n);
      check(execs().at(-1));
    }
    r = await pigeon(['new', '--cwd', e.root, '--title', '复审', '--sandbox', 'read-only', '只看不改'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.equal(arg(execs().at(-1), '-s'), 'read-only');
    // 假 Codex 不写对话库，换成库里现成的那条 exec 对话再接着说
    const j = e.journal();
    j.notes.find(n => n.band === band).to.session = T.never;
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify(j));
    r = await pigeon(['send', '--to', T.never, '再看一遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    await until(() => execs().at(-1).argv.includes('resume'));
    assert.equal(arg(execs().at(-1), '-s'), 'read-only');
    // 设置后来改成能写，只读的复审接着说仍然只读
    await until(() => e.journal().notes.at(-1).state === 'home');
    fs.writeFileSync(e.settingsFile, JSON.stringify({ codex: { sandbox: 'workspace-write' } }));
    const before = execs().length;
    r = await pigeon(['send', '--to', T.never, '第三遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    await until(() => execs().length > before);
    assert.equal(arg(execs().at(-1), '-s'), 'read-only');

    const n = execs().length;
    for (const bad of [['run', '--effort', 'huge'], ['run', '--model'], ['run', '--sandbox', 'danger-full-access'], ['new', '--sandbox', 'danger-full-access'], ['send', '--to', band, '--sandbox', 'workspace-write']]) {
      r = await pigeon([...bad, '--json', '--', '不该派出去'], e.env);
      assert.equal(r.code, 64, bad.join(' ') + r.stdout + r.stderr);
    }
    fs.writeFileSync(e.settingsFile, JSON.stringify({ codex: { sandbox: 'read-only' } }));
    for (const cmd of ['run', 'new']) {
      r = await pigeon([cmd, '--cwd', e.root, '--sandbox', 'workspace-write', '--', '不该放宽'], e.env);
      assert.equal(r.code, 64, r.stdout + r.stderr);
    }
    assert.equal(execs().length, n);
    // 原来可写的对话，设置固定只读后仍能接着说，按只读跑
    const w = e.journal();
    for (const x of w.notes) if (x.track?.sandbox) x.track.sandbox = 'workspace-write';
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify(w));
    r = await pigeon(['send', '--to', T.never, '第四遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    await until(() => execs().length > n);
    assert.equal(arg(execs().at(-1), '-s'), 'read-only');
  } finally { await done(); }
});

test('补取回信：没回音的远程消息经中继站再等一次、读一次，取到就是回信到了，不弹放行确认', async () => {
  const lofts = { version: 1, updated: 1, lofts: [{ id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '构建', cwd: 'D:\\Work', updated: 1 }], projects: [] }] };
  const { e, app, done } = await setup({ mode: 'relay-lost', settings: { post: { relayThread: T.relay } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    const r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '跑第二阶段'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'lost');
    let rd = await pigeon(['read', band], e.env);
    assert.match(rd.stdout, /pigeon fetch/);
    const confirmsBefore = e.confirms().length, asksBefore = app.asks.length;
    let f = await pigeon(['fetch', 'b-ffffffffff'], e.env);
    assert.equal(f.code, 1, '没有的编号');
    f = await pigeon(['fetch', band], { ...e.env, FAKE_CODEX_MODE: 'relay-fetch' });
    assert.equal(f.code, 0, f.stdout + f.stderr);
    assert.match(f.stdout, /已回信/);
    assert.match(f.stdout, /第二阶段做完了/);
    const q = e.calls().filter(c => c.argv[0] === 'queue').at(-1);
    assert.match(q.argv[4], /补取纸条/);
    assert.doesNotMatch(q.argv[4], /send_message_to_thread/);
    assert.equal(e.confirms().length, confirmsBefore, '只读，不弹确认');
    assert.equal(app.asks.length, asksBefore, '只读，也不问应用');
    assert.equal(e.journal().notes.find(n => n.band === band).state, 'home');
    assert.equal(e.journal().notes.find(n => n.band === band).error, '', '取到后清掉"正在补取"的说明');
    rd = await pigeon(['read', band], e.env);
    assert.match(rd.stdout, /第二阶段做完了/);
    f = await pigeon(['fetch', band], e.env);
    assert.equal(f.code, 0, '已经回信的直接读');
  } finally { await done(); }
});

const REMOTE_LOFTS = { version: 1, updated: 1, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [], projects: [] },
  { id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '构建', cwd: 'D:\\Work', updated: 1 }], projects: [{ id: 'p-1', name: 'Projects', path: 'D:/Work' }] }] };
async function remoteSetup(opts) {
  const s = await setup({ mode: 'relay-ok', ...opts, settings: { post: { relayThread: T.relay, ...(opts.post || {}) } } });
  fs.mkdirSync(s.e.pigeonHome, { recursive: true });
  fs.writeFileSync(path.join(s.e.pigeonHome, 'lofts.json'), JSON.stringify(REMOTE_LOFTS));
  return s;
}

test('跨电脑确认：发出才发，确认框里写清收件人和内容', async () => {
  const { e, done } = await remoteSetup({ confirm: 'ok' });
  try {
    const r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '帮我看看构建'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const c = e.confirms();
    assert.equal(c.length, 1, '只问一次');
    assert.match(c[0].text, /Claude Code/);
    assert.match(c[0].text, /DESKTOP-TEST01 上的对话「构建」/);
    assert.match(c[0].text, /帮我看看构建/);
    assert.match(c[0].text, new RegExp(bandOf(r.stdout)));
    assert.equal(e.calls().filter(x => x.argv[0] === 'queue').length, 1);
  } finally { await done(); }
});

test('跨电脑确认：拦下、没人点、弹不出来，都不发，记成没发出', async () => {
  for (const [confirm, why] of [['deny', /拦下了这条消息/], ['timeout', /没人点/], ['broken', /没能弹出来/]]) {
    const { e, app, done } = await remoteSetup({ confirm });
    try {
      const r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '帮我看看构建'], e.env);
      assert.equal(r.code, 1, confirm);
      assert.match(r.stdout, /没发出/);
      assert.match(r.stdout, why);
      const band = bandOf(r.stdout);
      const n = e.journal().notes.find(x => x.band === band);
      assert.equal(n.state, 'refused');
      assert.match(n.error, why);
      assert.equal(e.calls().filter(x => x.argv[0] === 'queue').length, 0, '没有排到中继站');
      await until(() => notes(app, band).some(x => x.state === 'refused'));
      assert.ok(!JSON.stringify(e.journal()).includes('帮我看看构建'), '日志里没有正文');
    } finally { await done(); }
  }
});

test('跨电脑确认：远程新开对话也要问；本机发送不问；设置里关掉就不问', async () => {
  let s = await remoteSetup({ confirm: 'deny' });
  try {
    const r = await pigeon(['new', '--loft', 'DESKTOP-TEST01', '--project', 'Projects', '--title', '新任务', '开始吧'], s.e.env);
    assert.equal(r.code, 1);
    assert.match(s.e.confirms()[0].text, /在 DESKTOP-TEST01 的项目「Projects」里新开对话「新任务」/);
    assert.equal(s.e.calls().filter(x => x.argv[0] === 'queue').length, 0);
  } finally { await s.done(); }

  s = await remoteSetup({ confirm: 'deny', mode: 'reply' });
  try {
    const r = await pigeon(['send', '--to', T.local, '本机的话'], s.e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(s.e.confirms().length, 0, '本机发送不弹框');
  } finally { await s.done(); }

  s = await remoteSetup({ confirm: 'deny', post: { confirmRemote: false } });
  try {
    const r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', '帮我看看构建'], s.e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(s.e.confirms().length, 0, '关掉后不弹框');
    assert.equal(s.e.calls().filter(x => x.argv[0] === 'queue').length, 1);
  } finally { await s.done(); }
});

test('lofts：本机来自 sqlite，--refresh 经中继站读远程并写缓存', async () => {
  const { e, done } = await setup({ mode: 'relay-lofts', settings: { post: { relayThread: T.relay } } });
  try {
    let r = await pigeon(['lofts'], e.env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /这台 Mac/);
    assert.match(r.stdout, /中转用　［中继站］/);
    assert.ok(!r.stdout.includes('旧对话'), '归档的不列');
    const cache = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'lofts.json'), 'utf8'));
    assert.equal(cache.version, 1);
    assert.equal(cache.lofts[0].id, 'local');
    assert.equal(cache.lofts[0].sessions.find(s => s.id === T.relay).relay, true);
    assert.deepEqual(Object.keys(cache.lofts[0].sessions[0]).sort(), ['agent', 'cwd', 'id', 'relay', 'title', 'updated']);
    r = await pigeon(['lofts', '--refresh'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /DESKTOP-TEST01/);
    const c2 = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'lofts.json'), 'utf8'));
    const remote = c2.lofts.find(l => l.id === T.host);
    assert.equal(remote.sessions[0].title, '构建');
    assert.equal(remote.projects[0].id, 'p-remote-1');
    // 不带 --refresh 时保留远程缓存
    await pigeon(['lofts'], e.env);
    assert.ok(JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'lofts.json'), 'utf8')).lofts.some(l => l.id === T.host));
  } finally { await done(); }
});

test('relay：use latest 写设置文件且保留其他字段；use 拒绝 never；check 只读', async () => {
  const { e, done } = await setup();
  try {
    let r = await pigeon(['relay'], e.env);
    assert.match(r.stdout, /还没有设置中继站/);
    r = await pigeon(['relay', 'use', T.never], e.env);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /never/);
    r = await pigeon(['relay', 'use', 'latest'], e.env);
    assert.equal(r.code, 0, r.stdout);
    const s = JSON.parse(fs.readFileSync(e.settingsFile, 'utf8'));
    assert.equal(s.post.relayThread, T.relay);
    assert.equal(s.post.maxHops, 10);
    assert.deepEqual(s.keepMe, { x: 1 });
    r = await pigeon(['relay', 'check'], e.env);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /可以经中继站往远程发送/);
    assert.equal(e.calls().length, 0, 'check 不调用 codex');
  } finally { await done(); }
});

test('某台远程设备单独用一条中继站：发往那台排进它那条，别的照样用共用的', async () => {
  const other = 'remote-control:env_e_0000test0000bbbb';
  const lofts = { version: 1, updated: 1, lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [], projects: [] },
    { id: T.host, name: 'DESKTOP-TEST01', online: true, sessions: [{ id: T.remote, agent: 'codex', title: '构建', updated: 1 }], projects: [] },
    { id: other, name: 'LAPTOP-2', online: true, sessions: [{ id: '0199dddd-4444-7000-8000-000000000004', agent: 'codex', title: '文档', updated: 1 }], projects: [] }] };
  const { e, done } = await setup({ mode: 'silent', settings: { post: { relayThread: T.relay, relayByHost: { [T.host]: T.local }, confirmRemote: false } } });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'lofts.json'), JSON.stringify(lofts));
    let r = await pigeon(['send', '--to', '构建@DESKTOP-TEST01', 'hi'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    r = await pigeon(['send', '--to', '文档@LAPTOP-2', 'hi'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const qs = e.calls().filter(c => c.argv[0] === 'queue').map(c => c.argv[2]);
    assert.deepEqual(qs, [T.local, T.relay]);
    // 单独用的那条也是中继站，不能直接给它发
    r = await pigeon(['send', '--to', T.local, 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /中继站对话/);
  } finally { await done(); }
});

test('relay use --host / list / archive / delete：换下来的记进用过的；在用的不让动；删了从列表去掉', async () => {
  const { e, done } = await setup({ settings: { post: { relayThread: T.relay } } });
  try {
    let r = await pigeon(['relay', 'use', T.local, '--host', T.host], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    let s = JSON.parse(fs.readFileSync(e.settingsFile, 'utf8'));
    assert.deepEqual(s.post.relayByHost, { [T.host]: T.local });
    assert.equal(s.post.relayThread, T.relay, '共用的没动');
    r = await pigeon(['relay', 'list', '--json'], e.env);
    const j = JSON.parse(r.stdout);
    assert.deepEqual(j.relays.map(x => [x.id, x.shared, x.hosts]), [[T.relay, true, []], [T.local, false, [T.host]]]);
    assert.equal(j.relays[0].title, '中转用');
    r = await pigeon(['relay', 'archive', T.local, '--json'], e.env);
    assert.equal(r.code, 1);
    assert.match(JSON.parse(r.stdout).error, /还在当中继站用/);
    r = await pigeon(['relay', 'use', 'default', '--host', T.host], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    s = JSON.parse(fs.readFileSync(e.settingsFile, 'utf8'));
    assert.deepEqual(s.post.relayByHost, {});
    assert.ok(s.post.relayUsed.includes(T.local));
    r = await pigeon(['relay', 'archive', T.local, '--json'], e.env);
    assert.equal(r.code, 0, r.stdout);
    r = await pigeon(['relay', 'delete', T.never, '--json'], e.env);
    assert.equal(r.code, 64, '没当过中继站的对话不归这里管');
    r = await pigeon(['relay', 'delete', T.local, '--json'], e.env);
    assert.equal(r.code, 0, r.stdout);
    assert.deepEqual(e.calls().map(c => c.argv.slice(0, 2)), [['archive', T.local], ['delete', T.local]]);
    s = JSON.parse(fs.readFileSync(e.settingsFile, 'utf8'));
    assert.ok(!s.post.relayUsed.includes(T.local));
  } finally { await done(); }
});

test('relay use：应用开着时走 PATCH /api/settings，不覆盖其他字段', async () => {
  const { e, app, done } = await setup({ appSettings: { version: 1, codex: { model: 'm' }, paused: { all: true }, unknown: 1 } });
  try {
    const r = await pigeon(['relay', 'use', T.relay], e.env);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /Pigeon 应用/);
    assert.equal(app.settings().post.relayThread, T.relay);
    assert.equal(app.settings().unknown, 1);
    assert.equal(app.settings().codex.model, 'm');
    assert.equal(app.settings().paused.all, true);
  } finally { await done(); }
});

test('run：行为不变，事件改名 PigeonRun、任务 id 前缀 pg-、两个任务环境变量都带', async () => {
  const { e, app, done } = await setup();
  try {
    const r = await pigeon(['run', '--kind', 'review', '--title', '审查', '--cwd', e.root, '--', '看看这段代码'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Codex 完成/);
    assert.match(r.stdout, /摘要：完成：看看这段代码/);
    assert.match(r.stdout, /完整记录：.*\/runs\/pg-/);
    const ex = e.calls().find(c => c.argv[0] === 'exec');
    assert.match(ex.env.PIGEON_TASK_ID, /^pg-/);
    assert.equal(ex.argv[ex.argv.indexOf('-s') + 1], 'read-only');
    const runs = app.events.filter(x => x.hook_event_name === 'PigeonRun');
    assert.deepEqual(runs.map(x => x.phase).filter((p, i, a) => a.indexOf(p) === i), ['start', 'thread', 'activity', 'end']);
    assert.ok(runs.every(x => /^pg-/.test(x.task_id)));
    assert.equal(runs.at(-1).status, 'done');
    const runsPath = path.join(e.pigeonHome, 'runs');
    assert.ok(fs.existsSync(runsPath));
    const metaFile = fs.readdirSync(runsPath).find(f => f.endsWith('.meta.json'));
    assert.ok(metaFile, '应写入 <taskId>.meta.json');
    const meta = JSON.parse(fs.readFileSync(path.join(runsPath, metaFile), 'utf8'));
    assert.equal(meta.status, 'done');
    assert.equal(meta.title, '审查');
    assert.equal(meta.kind, 'review');
    assert.ok(meta.thread);
  } finally { await done(); }
});

test('run：失败时退出码 1，摘要给原因和下一步', async () => {
  const { e, done } = await setup({ mode: 'fail' });
  try {
    const r = await pigeon(['run', '--kind', 'code', '--cwd', e.root, '--', '写代码'], e.env);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /Codex 出错/);
    assert.match(r.stdout, /model exploded.*请查看任务过程/);
    const { failure } = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'runs', fs.readdirSync(path.join(e.pigeonHome, 'runs')).find(n => n.endsWith('.meta.json')))));
    assert.deepEqual(failure, { code: 'unknown' });
  } finally { await done(); }
});

test('run：最后一条失败事件即使没有换行、退出码为 0，也保留额度原因', async () => {
  const { e, done } = await setup();
  try {
    const bin = path.join(e.root, 'codex-quota');
    fs.writeFileSync(bin, '#!' + process.execPath + '\n' +
      "if (process.argv[2] === 'login') console.log('Logged in'); else process.stdout.write(JSON.stringify({type:'turn.failed',error:{code:'usage_limit_reached'}}));",
      { mode: 0o700 });
    const r = await pigeon(['run', '--json', '--cwd', e.root, '--', '写摘要'], { ...e.env, PIGEON_CODEX_BIN: bin });
    assert.equal(r.code, 1, r.stdout);
    assert.deepEqual(JSON.parse(r.stdout).failure, { code: 'quota' });
  } finally { await done(); }
});

test('帮助和未知命令', async () => {
  const { e, done } = await setup();
  try {
    const h = await pigeon([], e.env);
    assert.equal(h.code, 0);
    assert.match(h.stdout, /pigeon send --to/);
    assert.equal((await pigeon(['bogus'], e.env)).code, 64);
    assert.equal((await pigeon(['read', 'nope'], e.env)).code, 64);
    assert.equal((await pigeon(['send', '--to', 'x'], e.env)).code, 64);
  } finally { await done(); }
});
