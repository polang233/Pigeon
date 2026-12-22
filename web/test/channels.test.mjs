// 项目频道：按目录名把对话和任务归成频道、消息流的先后、@ 的候选、没 @ 时交给谁
import test from 'node:test';
import assert from 'node:assert/strict';
import { baseName, projectKey, channelsOf, streamOf, mentionsOf, mentionAt, targetsOf, taskChan, LOOSE, afterSend, draftSync, clearsSent, activeRelaysOf } from '../src/core/channels.js';
import { mapLive } from '../src/backend/adapt.js';
import { freshState, rehome } from './helpers.mjs';
import { by } from '../src/core/names.js';

test('目录名：Mac 和 Windows 路径都取最后一段，大小写不分', () => {
  assert.equal(baseName('/Users/demo/Code/pigeon/'), 'pigeon');
  assert.equal(baseName('F:\\Code\\Pigeon'), 'Pigeon');
  assert.equal(projectKey('F:\\Code\\Pigeon'), projectKey('/Users/demo/Code/pigeon'));
  assert.equal(baseName(''), '');
});

test('同名目录的对话归进一个频道，跨电脑也算；指挥不算成员', () => {
  const st = freshState(), chs = channelsOf(st), p = chs.find(c => c.key === 'pigeon');
  assert.ok(p, '有 pigeon 频道');
  assert.equal(p.lead, 's1');
  assert.ok(!p.members.includes('s1'), '指挥单独放');
  for (const id of ['s2', 's3', 's4', 's6', 's7', 's8']) assert.ok(p.members.includes(id), `${id} 在 pigeon 里`);
  assert.deepEqual(p.paths.map(x => x.dev).sort(), ['mac', 'win']);
  assert.ok(chs.some(c => c.key === 'site' && c.members.includes('s5')));
  assert.ok(chs.some(c => c.key === 'pigeon-installer' && c.members.includes('s9')));
  // 子对话不单独当成员
  assert.ok(!chs.some(c => c.members.includes('s1a') || c.members.includes('s6a')));
});

const LEAD = 'c:mac/claude/s1';
const ofLead = st => channelsOf(st).find(c => c.id === LEAD);

test('任务归进派活那条对话的频道，派到哪个项目、哪台电脑都一样；回信跟着回', () => {
  const st = freshState(), T = id => st.T.find(t => t.id === id);
  assert.equal(taskChan(st, T('t-29e4')), LEAD);                // 指挥派给 site 里的 DeepSeek
  assert.equal(taskChan(st, T('t-4b90')), LEAD);                // Codex 回信给指挥
  assert.equal(taskChan(st, T('t-9d31')), LEAD);                // 派到 Windows 的另一个项目
  assert.equal(taskChan(st, T('t-c0d5')), 'c:mac/codex/s2');    // Codex 自己发起的，另算
  const chs = channelsOf(st), all = chs.flatMap(c => c.tasks);
  assert.equal(all.length, st.T.length, '每件任务恰好在一个频道里');
  assert.equal(new Set(all).size, all.length);
  assert.equal(ofLead(st).waiting >= 1, true, '等你确认的那件算在发起对话');
  assert.equal(ofLead(st).name, by(st, 's1').title);
  assert.equal(ofLead(st).project.name, 'pigeon');
});

test('没有目录的任务放进“没有项目目录”；没任务时这个频道不出现', () => {
  const st = freshState();
  assert.ok(!channelsOf(st).some(c => c.id === LOOSE));
  st.S.push({ id: 'sx', agent: 'codex', dev: 'mac', title: '临时', state: 'idle' });
  st.T.unshift({ id: 't-x', from: 'you', to: 'sx', title: '随手一件', state: 'home' }); // 两头都没有目录
  const c = channelsOf(st).find(c => c.id === LOOSE);
  assert.ok(c && c.tasks.includes('t-x') && c.members.includes('sx'));
  const list = channelsOf(st), at = list.findIndex(x => x.id === LOOSE);
  assert.ok(list.slice(0, at).every(x => x.live > 0), '有活在路上的频道排在前面');
  assert.ok(list.slice(at + 1).every(x => !x.live), '没活在路上的里面，最新的一件在这里，排最前');
  st.T[0].state = 'flying';
  assert.equal(channelsOf(st)[0].id, LOOSE, '在路上又是最新的，排最前');
});

test('消息流从旧到新，回信紧跟在它的派活后面，留言按 seq 插进去', () => {
  const st = freshState(), p = ofLead(st);
  const msgs = streamOf(st, p, st.NOTES[LEAD]);
  for (let i = 1; i < msgs.length; i++) assert.ok(msgs[i - 1].seq <= msgs[i].seq);
  const i = msgs.findIndex(m => m.id === 't-5c11');
  assert.equal(msgs[i + 1].kind, 'reply'); assert.equal(msgs[i + 1].thread, 't-5c11'); assert.equal(msgs[i + 1].from, 's3');
  const own = msgs.find(m => m.id === 't-4b90');
  assert.equal(own.kind, 'reply'); assert.ok(own.own);
  const n = msgs.findIndex(m => m.kind === 'note');
  assert.ok(n > 0 && n < msgs.length - 1, '留言夹在中间');
  assert.equal(msgs.at(-1).id, 't-8f2c', '最新的一件在最后');
});

test('@ 的候选：频道里的对话在前，后面是能新开对话的 agent；能按名字筛', () => {
  const st = freshState(), p = channelsOf(st).find(c => c.key === 'pigeon');
  const all = mentionsOf(st, p);
  const firstFresh = all.findIndex(m => m.fresh);
  assert.ok(firstFresh > 0 && all.slice(0, firstFresh).every(m => m.session));
  assert.ok(!all.some(m => m.agent === 'claude'), '未启用命令行的指挥不能接活');
  // Windows 上的 Codex 是入口，能收；不能收的（out/inn 都 nope 的）不出现
  assert.ok(all.some(m => m.fresh && m.k === 'codex@win'));
  const cx = mentionsOf(st, p, 'codex');
  assert.ok(cx.length && cx.every(m => m.agent === 'codex'));
  assert.ok(mentionsOf(st, p, 'CHEN').every(m => m.dev === 'win'), '按设备名也能筛');
});

test('输入框里正在打的 @', () => {
  assert.deepEqual(mentionAt('看一下 @cod', 9), { at: 4, q: 'cod' });
  assert.deepEqual(mentionAt('@', 1), { at: 0, q: '' });
  assert.equal(mentionAt('mail a@b.com', 12), null, '邮箱不算');
  assert.equal(mentionAt('@codex 做完了', 10), null, '@ 后面已经有空格，打完了');
  assert.equal(mentionAt('没有', 2), null);
});

test('没 @ 时只交给可接活的指挥；你当指挥时要 @ 一个', () => {
  const st = freshState(), p = channelsOf(st).find(c => c.key === 'pigeon');
  assert.deepEqual(targetsOf(st, p, []), []);
  st.lead = { kind: 'agent', agent: 'codex', dev: st.home };
  const codex = channelsOf(st).find(c => c.key === 'pigeon');
  const t = targetsOf(st, codex, []);
  assert.equal(t.length, 1); assert.ok(t[0].session && t[0].lead);
  assert.equal(mentionsOf(st, codex)[0].lead, true);
  const pick = [{ k: 'codex@mac', session: 's2' }];
  assert.equal(targetsOf(st, p, pick), pick);
  st.lead = { kind: 'you' };
  const p2 = channelsOf(st).find(c => c.key === 'pigeon');
  assert.equal(p2.lead, 'you');
  assert.deepEqual(targetsOf(st, p2, []), []);
});

test('多个指挥时，频道里不 @ 交给本频道最近派过活的指挥，没有就交给第一个', () => {
  const st = freshState();
  st.leads = [{ agent: 'claude', dev: 'mac' }, { agent: 'codex', dev: 'mac' }];
  st.lead = { kind: 'agent', agent: 'claude', dev: 'mac' };
  // 目录频道里只剩没有会话号的旧记录：codex 的 t-c0d5 比 claude 的 t-29e4 更新 -> 选 codex
  const old = (agent, id) => { const x = { id: `${agent}@mac#${id}:from`, agent, dev: 'mac', title: '', cwd: '/Users/demo/Code/site', state: 'idle', stub: true, noResume: true }; st.S.push(x); return x.id; };
  const cx = old('codex', 'a'), cl = old('claude', 'b');
  st.T.find(t => t.id === 't-c0d5').from = cx;
  st.T.find(t => t.id === 't-29e4').from = cl;
  const site1 = channelsOf(st).find(c => c.key === 'site');
  assert.deepEqual(site1.tasks, ['t-c0d5', 't-29e4']);
  assert.equal(site1.recentLead, cx);
  assert.equal(targetsOf(st, site1, [])[0].agent, 'codex');
  // 第一个指挥又派了一次更新的 -> 切回 claude
  st.T.unshift({ id: 't-cl-new', from: cl, to: 's5', title: '改标题', state: 'flying', created: Date.now() + 10000 });
  const site2 = channelsOf(st).find(c => c.key === 'site');
  assert.equal(site2.recentLead, cl);
  assert.deepEqual(targetsOf(st, site2, []), [], '不把只外派的 Claude 当成收件人，也不转给别的指挥');
  st.CONN.mac.find(c => c.a === 'claude').inn = 'yes';
  assert.equal(targetsOf(st, site2, [])[0].session, '');
  // 新频道里谁都没派过活 -> 交给第一个指挥 s1
  st.S.push({ id: 's-empty', agent: 'dsh', dev: 'mac', title: '新活', cwd: '/Users/demo/Code/freshproj', state: 'idle' });
  const fp = channelsOf(st).find(c => c.key === 'freshproj');
  assert.equal(fp.recentLead, '');
  assert.equal(targetsOf(st, fp, [])[0].k, 'claude@mac');
  assert.equal(targetsOf(st, fp, [])[0].fresh, true);
});

test('本机设备 id 不写死', () => {
  const st = rehome(freshState(), 'local'), p = channelsOf(st).find(c => c.key === 'pigeon');
  assert.ok(p.paths.some(x => x.dev === 'local'));
  assert.ok(mentionsOf(st, p).some(m => m.k === 'codex@local'));
});

test('认不出发起对话、接活那一方又没有目录时，按派活那一方的目录归', () => {
  const st = freshState(), old = 'claude@mac#t-run:from';
  st.S.push({ id: old, agent: 'claude', dev: 'mac', title: '', cwd: '/Users/demo/Code/pigeon', state: 'idle', stub: true, noResume: true });
  st.S.push({ id: 'stub1', agent: 'codex', dev: 'mac', title: '经 pigeon run 新开的', state: 'run', stub: true });
  st.T.unshift({ id: 't-run', from: old, to: 'stub1', title: '生图', state: 'flying' });
  assert.equal(taskChan(st, st.T[0]), 'p:pigeon');
  assert.ok(channelsOf(st).find(c => c.key === 'pigeon').members.includes('stub1'));
});

import { boardOf, bossLine } from '../src/core/channels.js';
test('频道顶上的“现在”：按发起人分组，在路上的、刚交回的都在；发起人那行写它在做什么', () => {
  const st = freshState(), p = ofLead(st);
  const gs = boardOf(st, p);
  assert.ok(gs.length, '示例里有活在路上');
  const g = gs[0];
  assert.ok(g.boss && g.going > 0);
  assert.ok(g.rows.every(r => r.t && ['ask', 'queue', 'run', 'back', 'fail'].includes(r.phase)));
  // 在做的那件：有过程就拿最后一步当“在做什么”
  const r = g.rows.find(x => x.phase === 'run');
  const withTrail = boardOf(st, p, { trail: { [r.t.id]: { steps: [{ k: 'tool', text: '跑命令 npm test', s: 'run' }] } } });
  assert.equal(withTrail[0].rows.find(x => x.t.id === r.t.id).doing, '跑命令 npm test');
  // 发起人在干活又刚收到结果：写“收到谁的结果，在接着做”
  g.boss.state = 'run';
  assert.match(bossLine(st, { ...g, lastBack: { w: { agent: 'codex' } } }), /^收到 Codex 的结果，在接着做/);
  g.boss.state = 'idle';
  assert.match(bossLine(st, { ...g, lastBack: null }), /^在等 \d+ 件交回$/);
  // 应用模式里，都交回超过一阵、发起人也停了的组不再放
  const live = { ...st, mode: 'live', T: st.T.filter(t => p.tasks.includes(t.id)).map(t => ({ ...t, state: 'home', ended: Date.now() - 3600e3 })) };
  live.S.forEach(s => { if (s.state === 'run') s.state = 'idle'; });
  assert.deepEqual(boardOf(live, p), []);
});

test('复审补的：在路上的活不会因为交回的太多被挤掉；接活的再往下派，挂在那一行下面', () => {
  const st = freshState(), p = channelsOf(st).find(c => c.key === 'pigeon');
  const boss = by(st, 's1'), w = st.S.find(s => s.id !== 's1' && !s.parent && s.agent === 'codex');
  const now = Date.now(), T0 = [];
  for (let i = 0; i < 9; i++) T0.push({ id: `h${i}`, from: 's1', to: w.id, title: `交回 ${i}`, state: 'home', created: now - 1000 * (9 - i), ended: now - 500 });
  T0.push({ id: 'old', from: 's1', to: w.id, title: '跑了很久', state: 'delivered', created: now - 3600e3 });
  const dsh = st.S.find(s => s.agent === 'dsh' && !s.parent);
  T0.push({ id: 'sub', from: w.id, to: dsh.id, title: '再往下派', state: 'flying', created: now - 100 });
  const lv = { ...st, mode: 'live', T: T0 };
  const ch = { ...p, tasks: T0.map(t => t.id) };
  const gs = boardOf(lv, ch, { now });
  assert.equal(gs.length, 1, '下一层挂进去了，不单独成组');
  const g = gs[0];
  assert.equal(g.boss, boss);
  assert.ok(g.rows.some(r => r.t.id === 'old'), '跑了很久的那件还在');
  assert.equal(g.going, 1);
  assert.ok(g.rows.length <= 8);
  assert.ok(g.rows.some(r => r.sub && r.sub.rows.some(x => x.t.id === 'sub')));
  lv.T.find(t => t.id === 'old').state = 'lost';
  const after = boardOf(lv, ch, { now });
  assert.equal(after.length, 2, '没有在途父任务时，不猜是哪件已交回的活派出了下一棒');
  const f = after.find(g => g.boss === boss).rows.find(r => r.t.id === 'h8');
  assert.equal(f.phase, 'back');
});

test('频道的指挥是最近一次派活的那个；回信不算派活', () => {
  const st = freshState(), chs = channelsOf(st);
  for (const c of chs) {
    const sent = st.T.map((t, i) => ({ t, i })).filter(({ t }) => c.tasks.includes(t.id) && !(t.kind === '回信' && !t.why));
    if (!sent.length) { assert.equal(c.boss, c.lead, `${c.name} 没派过活，指挥就是 lead`); continue; }
    assert.ok(c.boss, `${c.name} 有指挥`);
    assert.ok(c.boss === 'you' || by(st, c.boss), `${c.name} 的指挥是个对话或你`);
  }
});

test('一次发给几个：发出了的从“交给”里去掉，没发出的留着；都发出了才清输入框', () => {
  const a = { k: 'codex@mac' }, b = { k: 'codex@win' }, c = { k: 'claude@mac' }, later = { k: 'dsh@mac' };
  let r = afterSend([a, b, c, later], [a, b, c], [{ result: 'sent' }, { result: 'offline' }, { result: 'skip' }]);
  assert.deepEqual(r.bad, [b]);
  assert.deepEqual(r.picks, [b, later], '发的时候又 @ 的那个也留着');
  assert.equal(r.clear, false);
  r = afterSend([a, b], [a, b], [{ result: 'asking' }, { result: 'failed', error: '应用回了 500' }]);
  assert.deepEqual(r.picks, [b]);
  r = afterSend([a, b], [a, b], [{ result: 'sent' }, { result: 'paused' }]);
  assert.deepEqual(r, { bad: [], unsure: [], picks: [], clear: true });
  // 没 @ 谁、交给指挥：picks 是空的，没发出时下次照样交给指挥
  const lead = { k: 'claude@mac', lead: true };
  assert.deepEqual(afterSend([], [lead], [{ result: 'no_target' }]), { bad: [lead], unsure: [], picks: [], clear: false });
  assert.equal(afterSend([a], [a], []).clear, false, '没有结果的当没发出');
});

test('太久没回的：不算发出了，也不算没发出；留在“交给”里，字不清', () => {
  const a = { k: 'codex@mac' }, b = { k: 'codex@win' };
  const r = afterSend([a, b], [a, b], [{ result: 'flying' }, { result: 'unknown', error: '还没回音，不确定有没有发出去' }]);
  assert.deepEqual(r.bad, []);
  assert.deepEqual(r.unsure, [b]);
  assert.deepEqual(r.picks, [{...b,uncertain:true}]);
  assert.equal(afterSend([], [b], [{result:'unknown'}]).picks[0].uncertain,true);
  assert.equal(r.clear, false);
});

test('输入框和草稿：只在新挂上、草稿被清掉时换；输入法组合中不动；平时重画不去盖', () => {
  assert.equal(draftSync({ value: '旧的', draft: '草稿', fresh: true }), '草稿');
  assert.equal(draftSync({ value: '发出去的', draft: '', cleared: true }), '');
  assert.equal(draftSync({ value: 'ni', draft: '', cleared: true, composing: true }), null, '组合中不清');
  assert.equal(draftSync({ value: '你h', draft: '你' }), null, '平时重画不比');
  assert.equal(draftSync({ value: '一样', draft: '一样', fresh: true }), null);
});

test('发完清输入框：框里还是发出去的那段字才清，又改过的留着', () => {
  assert.ok(clearsSent('  跑一下\n', '跑一下'));
  assert.ok(!clearsSent('跑一下，再看看', '跑一下'));
  assert.ok(!clearsSent('', ''));
});

test('实时交接状态条（activeRelaysOf）：列出正在做的任务、优先取过程最新步骤、带回信去向和刚完成窗口', () => {
  const st = freshState();
  const chs = channelsOf(st);
  const p = chs.find(c => c.key === 'pigeon');
  const now = 1_700_000_000_000;
  const boss = by(st, 's1');
  const dsh = st.S.find(s => s.agent === 'dsh' && !s.parent);
  const codex = st.S.find(s => s.agent === 'codex' && !s.parent);
  const s = {
    ...st,
    S: st.S.map(x => (x.id === dsh.id ? { ...x, state: 'run', note: 'Bash' } : x)),
    T: [
      { id: 't-run', from: boss.id, to: dsh.id, title: '跑测试', state: 'delivered', created: now - 5000 },
      { id: 't-ask', from: 'you', to: codex.id, title: '跨设备确认', state: 'asking', created: now - 2000 },
      { id: 't-recent', from: boss.id, to: codex.id, title: '刚完成', state: 'home', created: now - 12000, ended: now - 2000 },
      { id: 't-old', from: boss.id, to: codex.id, title: '很久前完成', state: 'home', created: now - 30000, ended: now - 20000 },
      { id: 't-reply', kind: '回信', from: dsh.id, to: boss.id, title: '纯回信', state: 'home', created: now - 1000, ended: now - 500 },
    ],
  };
  const ch = { ...p, tasks: ['t-run', 't-recent', 't-old', 't-reply'] };
  const all = activeRelaysOf(s, { trail: { 't-run': { steps: [{ text: '正在执行 npm test' }] } }, now, recentMs: 8000 });
  assert.deepEqual(all.map(r => r.t.id), ['t-ask', 't-run', 't-recent'], '正在做的按最新优先，刚完成的在后，过期和纯回信不列入');
  assert.equal(all.find(r => r.t.id === 't-run').doing, '正在执行 npm test');
  assert.equal(all.find(r => r.t.id === 't-run').boss, boss);
  assert.equal(all.find(r => r.t.id === 't-ask').boss, null, '你发起的任务 boss 为 null');
  // 没过程时回退到 worker 当前工具动作（doingOf）
  const fallback = activeRelaysOf(s, { ch, now, recentMs: 8000 });
  assert.deepEqual(fallback.map(r => r.t.id), ['t-run', 't-recent'], '传 ch 时只保留该频道任务');
  assert.equal(fallback[0].doing, '在跑命令', '没有 trail 时回退到 worker 的工具状态');
});

test('“现在”按任务编号区分同一对话的多件活，保留各自的并行分支', () => {
  const st = freshState();
  const task = (id, from, to, parent_id, state = 'delivered') => ({ id, from, to, parent_id, state });
  st.T = [task('x', 's2', 's3', 'a'), task('y', 's2', 's4', 'b'), task('z', 's2', 's3', 'a', 'asking'),
    task('b', 's1', 's2'), task('a', 's1', 's2')];
  const groups = boardOf(st, { tasks: st.T.map(t => t.id) });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].rows.map(r => [r.t.id, r.sub.rows.map(x => x.t.id)]), [['a', ['z', 'x']], ['b', ['y']]]);
});

test('单轮连接只能新开，@、自动收件人和旧草稿都不会续聊', () => {
  const st = mapLive({
    agents: { agents: [{ id: 'minimax', name: 'MiniMax', added: {}, detected: true, receive: 'text' }] },
    notes: [{ band: 'one', from: { agent: 'you' }, to: { agent: 'minimax', session: 'mm', cwd: '/demo' }, state: 'home' }],
  });
  const s = by(st, 'mm'), ch = { ...channelsOf(st)[0], lead: s.id };
  assert.ok(s.stub);
  const same = mentionsOf(st, ch).filter(m => m.agent === s.agent && m.dev === s.dev);
  assert.deepEqual(same.map(m => [m.fresh, m.session]), [[true, '']]);
  for (const picks of [[], [{ ...same[0], session: s.id, fresh: false }]]) {
    const [m] = targetsOf(st, ch, picks);
    assert.equal(m.fresh, true);
    assert.equal(m.session, '');
    assert.notEqual(m.sub, s.title);
  }
});
