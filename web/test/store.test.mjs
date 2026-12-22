// store：话题攒到一起通知、前缀订阅；等你的一队（倒计时、拦下、暂停中放行、规矩关了直接做）、重发、派活、换指挥、移除设备、连不上
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { CATALOG as DEMO_CATALOG } from '../src/data/agents-demo.js';
import { removalImpact, canLead, canReceiveAgent } from '../src/core/names.js';
import { NOW } from './helpers.mjs';

// 时钟能拨：tick(秒) 往前走
function fresh(saved) {
  let now = NOW;
  const s = createStore(createMock(NOW), saved, { clock: () => now });
  s.tick = sec => { now += sec * 1000; return now; };
  return s;
}
const qi = (s, kind) => s.state.Q.findIndex(q => q.kind === kind);
const task = (s, id) => s.state.T.find(t => t.id === id);

test('同一轮里的几次改动只通知一次；订阅前缀能收到子话题', async () => {
  const s = fresh(), got = [];
  s.on(['settings'], ch => got.push([...ch].sort().join(',')));
  s.setSetting('theme', 'dark'); s.setSetting('lines', 'direct');
  await Promise.resolve();
  assert.deepEqual(got, ['settings.lines,settings.theme']);
  s.setRule('r1', 'when', '生图');
  await Promise.resolve();
  assert.equal(got.length, 1, 'ruleText 不该通知 settings 的订阅');
});

test('取消订阅后不再通知；flush() 马上通知', () => {
  const s = fresh(); let n = 0;
  const off = s.on(['RULES'], () => n++);
  s.toggleRule('r1'); s.flush();
  assert.equal(n, 1);
  off(); s.toggleRule('r1'); s.flush();
  assert.equal(n, 1);
});

test('一个订阅者出错不拦着后面的：后面的照样收到这一轮的话题，错误记到控制台', () => {
  const s = fresh(), got = [], errs = [], err0 = console.error;
  console.error = (...a) => errs.push(a);
  try {
    s.on(['RULES'], () => { throw new Error('画坏了'); });
    s.on(['RULES', 'T'], ch => got.push([...ch].sort().join(',')));
    s.toggleRule('r1'); s.emit('T'); s.flush();
    s.toggleRule('r1'); s.flush();
  } finally { console.error = err0; }
  assert.deepEqual(got, ['RULES,T', 'RULES']);
  assert.equal(errs.length, 2);
});

test('频道输入框里的字按频道各记一份，换频道不带过去', () => {
  const s = fresh();
  s.setChan('a'); s.chanDraft('给 A 的半句');
  s.setChan('b');
  assert.equal(s.draftOf(), '');
  s.chanDraft('给 B 的');
  s.setChan('a');
  assert.equal(s.draftOf(), '给 A 的半句');
  assert.equal(s.draftOf('b'), '给 B 的');
  s.chanDraft('', 'b');
  assert.equal(s.draftOf('b'), '');
  assert.deepEqual(Object.keys(s.state.ui.chan.drafts), ['a']);
});

test('发完清草稿：发 ui.chan.draft，输入框跟着清；打字记草稿不发话题', async () => {
  const s = fresh(), got = [];
  s.on(['ui.chan.draft'], ch => got.push([...ch]));
  s.chanDraft('打字', 'a');
  await Promise.resolve();
  assert.equal(got.length, 0);
  s.clearDraft('a');
  await Promise.resolve();
  assert.equal(s.draftOf('a'), '');
  assert.deepEqual(got, [['ui.chan.draft']]);
});

test('频道里 @ 了谁也按频道各记一份：换频道不丢，也不带过去', () => {
  const s = fresh(), A = { k: 'codex@mac', session: '' }, B = { k: 'dsh@mac', session: '' };
  s.setChan('a'); s.chanPick(A); s.chanPick(B); s.chanPick(A);
  assert.deepEqual(s.picksOf(), [A, B]);
  s.setChan('b');
  assert.deepEqual(s.picksOf(), []);
  s.chanPick(B);
  s.setChan('a');
  assert.deepEqual(s.picksOf(), [A, B]);
  s.chanUnpick(0);
  assert.deepEqual(s.picksOf(), [B]);
  assert.deepEqual(s.picksOf('b'), [B]);
  s.setPicks([], 'b');
  assert.deepEqual(Object.keys(s.state.ui.chan.picks), ['a']);
});

test('读进来的设置、设备名、指挥；默认场景样式是简洁；不能发出的 agent 不认', () => {
  const s = fresh({ settings: { theme: 'light', face: 'old' }, names: { win: '书房' }, lead: { kind: 'you' } });
  assert.equal(s.state.settings.theme, 'light');
  assert.equal(s.state.settings.skin, 'plain');
  assert.ok(!('face' in s.state.settings));
  assert.equal(s.state.DEV.win.name, '书房');
  assert.deepEqual(s.state.lead, { kind: 'you' });
  assert.deepEqual(s.state.ui.stage.sel, { t: 'overview' });
  const bad = fresh({ lead: { kind: 'agent', agent: 'codex', dev: 'win' } });
  assert.deepEqual(bad.state.lead, { kind: 'agent', agent: 'claude', dev: 'mac' });
});

test('跨设备那件 90 秒没人点：没发出，reason=timeout，和拦下分开', () => {
  const s = fresh(), q = s.state.Q[qi(s, 'cross')];
  assert.equal(q.deadline - NOW, 65000);
  assert.deepEqual(s.expire(s.tick(60)), []);
  const gone = s.expire(s.tick(6));
  assert.equal(gone.length, 1);
  assert.equal(task(s, 't-3a07').state, 'refused');
  assert.equal(task(s, 't-3a07').reason, 'timeout');
  assert.equal(s.state.S.find(x => x.id === 's8').state, 'idle');
  assert.equal(qi(s, 'cross'), -1);
});

// 用可接收的远程 Codex 测放行，原样例的远程 Claude 只保留历史。
function withRemoteCodex() {
  const s = fresh();
  s.state.Q[qi(s, 'cross')].to = { dev: 'win', agent: 'codex', session: 's7' };
  task(s, 't-3a07').to = 's7';
  return s;
}

test('拦下：reason=blocked；放行：进行中、对方开始干活、刘海飞一只', () => {
  const s = fresh();
  s.qDo(qi(s, 'cross'), false);
  assert.equal(task(s, 't-3a07').reason, 'blocked');
  const s2 = withRemoteCodex(), r = s2.qDo(qi(s2, 'cross'), true);
  assert.match(r.msg, /^已放行，正在送往 CHEN-Y9000P2023/);
  assert.deepEqual(r.fly, ['claude', 'codex']);
  assert.equal(task(s2, 't-3a07').state, 'flying');
  assert.equal(s2.state.S.find(x => x.id === 's7').state, 'run');
});

test('暂停中点放行：留在队里标 paused，不超时；继续后送出', () => {
  const s = withRemoteCodex(); s.togglePause();
  const i = qi(s, 'cross'), r = s.qDo(i, true);
  assert.match(r.msg, /暂停中/);
  assert.equal(s.state.Q[i].paused, true);
  assert.equal(task(s, 't-3a07').state, 'queued');
  assert.equal(task(s, 't-3a07').paused, true);
  assert.deepEqual(s.expire(s.tick(200)), []);
  const back = s.togglePause();
  assert.equal(back.sent, 1);
  assert.equal(task(s, 't-3a07').state, 'flying');
  assert.ok(!task(s, 't-3a07').paused);
  assert.equal(qi(s, 'cross'), -1);
});

test('只暂停那一台也一样：放行往那台的先排着', () => {
  const s = withRemoteCodex(); s.togglePauseDev('win');
  s.qDo(qi(s, 'cross'), true);
  assert.equal(task(s, 't-3a07').state, 'queued');
  assert.equal(s.togglePauseDev('win').sent, 1);
  assert.equal(task(s, 't-3a07').state, 'flying');
});

test('转派放行后多一件任务；“以后直接转”关掉协作规矩里那条', () => {
  const s = fresh(), st = s.state, n = st.T.length;
  s.qAuto(qi(s, 'relay'));
  assert.equal(st.T.length, n + 1);
  assert.equal(st.T[0].to, 's5');
  assert.equal(st.T[0].state, 'flying');
  assert.equal(st.RULES2.find(r => r.id === 'relay').on, false);
});

test('规矩开着：来一件转派、拆活就进队；关了直接做', () => {
  const s = fresh(), st = s.state, n = st.Q.length;
  assert.equal(s.incoming('relay').asked, true);
  assert.equal(st.Q.length, n + 1);
  assert.equal(st.ui.hud.state, 'confirm');
  s.toggleRule2('relay'); s.toggleRule2('split');
  const t0 = st.T.length;
  assert.equal(s.incoming('relay').asked, false);
  assert.equal(s.incoming('split').asked, false);
  assert.equal(st.T.length, t0 + 4);
  assert.equal(st.Q.length, n + 1);
});

test('快速派活：发件人是你；跨设备且要问就进队（asking），不问就直接送出', () => {
  const s = fresh(), st = s.state;
  assert.equal(s.target(), 'codex@win');
  s.setDraft('  跑一遍  ');
  const r = s.send();
  assert.equal(r.result, 'asking');
  assert.equal(r.task.from, 'you');
  assert.equal(r.task.state, 'asking');
  assert.equal(st.Q.at(-1).band, r.task.id);
  assert.equal(st.Q.at(-1).deadline - NOW, 90000);
  assert.equal(st.ui.hud.state, 'confirm');
  s.toggleRule2('cross');
  s.setTarget('codex@win'); s.setDraft('再跑一遍');
  assert.equal(s.send().result, 'flying');
  s.setTarget(`dsh@${st.home}`); s.setDraft('改文案');
  const r3 = s.send();
  assert.equal(r3.result, 'flying');
  assert.equal(st.S.find(x => x.id === r3.task.to).agent, 'dsh');
  assert.equal(s.send().empty, true);
});

test('演示停用只拦尚未启动的新活，可照派一次、到期或手动恢复', () => {
  const s = fresh();
  const send = (snoozeOk = false) => {
    s.setTarget('codex@win');
    s.setDraft('测试派活');
    return s.send({ snoozeOk });
  };
  s.toggleRule2('cross');
  const running = send().task;
  assert.equal(running.state, 'flying');
  s.togglePause();
  const queued = send().task;
  s.snooze('codex', 'hour', '临时原因');
  s.togglePause();
  assert.equal(queued.reason, 'snoozed');
  assert.equal(running.state, 'flying');
  assert.equal(send().result, 'snoozed');
  assert.equal(send(true).result, 'flying');
  assert.equal(send().result, 'snoozed');
  s.tick(3600);
  assert.equal(send().result, 'flying');
  s.snooze('codex', 'manual');
  assert.equal(send().result, 'snoozed');
  s.snooze('codex', '');
  assert.equal(send().result, 'flying');
});

test('派活时按规则建议对象；手动选过就不自动换；对照建议打标签', () => {
  const s = fresh(), st = s.state;
  s.compose();
  s.setDraft('画个 logo');
  assert.equal(st.ui.hud.target, 'codex@mac');
  assert.equal(s.send().task.why.kind, 'rule');
  s.compose(); s.setTarget('cursor@mac'); s.setDraft('画个 logo');
  assert.equal(st.ui.hud.target, 'cursor@mac');
  const why = s.send().task.why;
  assert.equal(why.kind, 'override');
  assert.deepEqual(why.suggested, { agent: 'codex', dev: 'mac' });
});

test('“给它发消息”发到那个对话里，不新开', () => {
  const s = fresh(), st = s.state, n = st.S.length;
  s.compose({ target: 'codex@mac', mode: 'msg', session: 's3' });
  s.setDraft('再看一眼第二处');
  const r = s.send();
  assert.equal(r.task.to, 's3');
  assert.equal(st.S.length, n);
});

test('那台连不上：往那台派活没发出，reason=offline；重试连上后能重发', () => {
  const s = fresh(), st = s.state;
  s.setOnline('win', false); s.toggleRule2('cross');
  s.setTarget('codex@win'); s.setDraft('跑一下');
  const r = s.send();
  assert.equal(r.result, 'offline');
  assert.equal(r.task.reason, 'offline');
  assert.equal(s.retryTask(r.task.id).result, 'offline');
  s.setOnline('win', true);
  const again = s.retryTask(r.task.id);
  assert.equal(again.result, 'flying');
  assert.equal(again.task.retry_of, r.task.id);
});

test('没回音的重发：新任务带 retry_of，跨设备的照样先问', () => {
  const s = fresh(), st = s.state;
  const r = s.retryTask('t-9d31');
  assert.equal(r.task.retry_of, 't-9d31');
  assert.equal(r.result, 'asking');
  assert.equal(st.Q.at(-1).band, r.task.id);
  assert.equal(st.S.find(x => x.id === 's9').state, 'wait');
});

test('出错的对话重试：连得上就接着干活，连不上还是出错', () => {
  const s = fresh(), st = s.state;
  s.setOnline('win', false);
  assert.equal(s.retrySession('s9'), false);
  assert.equal(st.S.find(x => x.id === 's9').state, 'error');
  s.setOnline('win', true);
  assert.equal(s.retrySession('s9'), true);
  assert.equal(st.S.find(x => x.id === 's9').state, 'run');
});

test('换指挥：只有能发出的 agent 或你自己；切换后回到总览', () => {
  const s = fresh(), st = s.state;
  assert.equal(s.setLead({ kind: 'agent', agent: 'codex', dev: 'win' }), false);
  assert.equal(s.setLead({ kind: 'agent', agent: 'codex', dev: 'mac' }), true);
  assert.deepEqual(st.ui.stage.sel, { t: 'overview' });
  assert.equal(s.setLead({ kind: 'you' }), true);
  assert.deepEqual(st.ui.stage.sel, { t: 'overview' });
});

test('移除设备：先算清会去掉多少；指挥在那台上不让删', () => {
  const s = fresh(), st = s.state;
  const imp = removalImpact(st, 'win');
  assert.deepEqual(imp, { sessions: 6, tasks: 4, queue: 1, isLead: false });
  s.select({ t: 'session', id: 's8' });
  assert.equal(s.removeDevice('win'), 'CHEN-Y9000P2023');
  assert.ok(!st.S.some(x => x.dev === 'win'));
  assert.ok(!st.Q.some(q => q.band === 't-3a07'));
  assert.deepEqual(st.ui.stage.sel, { t: 'overview' });
  assert.equal(st.FOUND.find(f => f.name === 'CHEN-Y9000P2023').added, false);
  const s2 = fresh();
  s2.state.CONN.win[0].out = 'yes';
  s2.setLead({ kind: 'agent', agent: 'codex', dev: 'win' });
  assert.equal(removalImpact(s2.state, 'win').isLead, true);
  assert.equal(s2.removeDevice('win'), null);
  assert.ok(s2.state.DEV.win);
});

test('一键接入能撤回', () => {
  const s = fresh(), st = s.state;
  st.CONN.mac[2].on = false;
  const before = s.applyPlan();
  assert.ok(st.CONN.mac.every(c => c.on));
  s.undoPlan(before);
  assert.equal(st.CONN.mac[2].on, false);
});

test('换模型时原来那档思考强度没有，落到中间那档', () => {
  const s = fresh(), st = s.state;
  s.setTarget('codex@win');
  assert.deepEqual(s.pickOf('codex@win'), { m: 'GPT-6.2-Sol', t: 'high' });
  s.pickModel('GPT-6.2-Astra');
  assert.deepEqual(s.pickOf('codex@win'), { m: 'GPT-6.2-Astra', t: 'high' });
  s.setTarget('dsh@mac'); s.pickModel('DeepSeek V4.1 Flash');
  assert.equal(st.ui.hud.pick['dsh@mac'].t, 'high');
  const c = s.setConnModel('mac', 'cursor', 'Sonnet 5.5'); // Composer 2 不分档，换成分三档的
  assert.equal(c.think, 'medium');
});

test('添加经 Codex 的设备：Codex 是入口，别的由它带起', () => {
  const s = fresh(), st = s.state;
  s.openSheet(); s.sheetSet({ step: 2, name: 'LIN-MBP16', alias: '<书房>' });
  const name = s.addDevice(), id = st.ui.conn.fresh;
  assert.equal(name, '书房');
  assert.equal(st.DEV[id].online, true);
  assert.deepEqual(st.CONN[id].map(c => [c.a, c.role]), [['codex', 'gate'], ['cursor', 'via']]);
  assert.equal(st.CONN[id][1].model, 'Composer 2');
  assert.equal(st.FOUND.find(f => f.name === 'LIN-MBP16').added, true);
});

test('演示里接入页的 agent 设置：改的是页面上的设置，统一 MCP、Codex 回调能开关', () => {
  const s = fresh(), st = s.state;
  s.setServer(['agents', 'deepseek', 'timeoutMin'], 15);
  s.setServer(['codex', 'sandbox'], 'read-only');
  assert.deepEqual(st.SRV, { agents: { deepseek: { timeoutMin: 15 } }, codex: { sandbox: 'read-only' } });
  assert.equal(st.MCP.clients.antigravity.installed, true);
  assert.equal(canLead(st, 'antigravity', 'mac'), true, '演示里 Antigravity 已接 MCP，能设为指挥');
  assert.match(s.setMcp('antigravity', false), /Antigravity/);
  assert.equal(st.MCP.clients.antigravity.installed, false);
  assert.match(s.setMcp('antigravity', true), /Antigravity/);
  assert.equal(st.MCP.clients.antigravity.installed, true);
  assert.equal(st.MCP.clients.codex.installed, true, '别家的不动');
  assert.equal(s.setCodexHooks(false).installed, false);
  assert.equal(st.HOOKS.installed, false);
  assert.equal(st.ui.conn.up, 'week');
  assert.equal(st.ui.conn.um, 'all');
});

test('接入页与指挥台：折叠状态默认收起，展开状态可恢复且刷新数据不丢失', () => {
  const s0 = fresh();
  assert.deepEqual(s0.state.ui.conn.open, { ag: {}, dev: {}, setup: false, storage: false, chg: false });
  assert.equal(s0.state.ui.stage.insp, true);
  const got = [];
  s0.on(['ui.conn.open'], () => got.push(structuredClone(s0.state.ui.conn.open)));
  s0.toggleConnAg('codex');
  s0.toggleConnDev('mac');
  s0.toggleConnSetup();
  s0.toggleConnStorage();
  s0.toggleConnChg();
  s0.toggleStageInsp();
  s0.flush();
  assert.deepEqual(s0.state.ui.conn.open, { ag: { codex: true }, dev: { mac: true }, setup: true, storage: true, chg: true });
  assert.equal(s0.state.ui.stage.insp, false);
  assert.equal(got.length, 1);
  // 数据刷新（afterData）不把展开的卡片收回去
  s0.afterData();
  assert.deepEqual(s0.state.ui.conn.open, { ag: { codex: true }, dev: { mac: true }, setup: true, storage: true, chg: true });
  // 用存下来的状态重建 store，保持展开
  const s1 = fresh({ connOpen: s0.state.ui.conn.open, stageInsp: s0.state.ui.stage.insp });
  assert.deepEqual(s1.state.ui.conn.open, { ag: { codex: true }, dev: { mac: true }, setup: true, storage: true, chg: true });
  assert.equal(s1.state.ui.stage.insp, false);
  s1.toggleConnAg('codex');
  s1.toggleConnSetup(false);
  s1.toggleConnStorage(false);
  s1.toggleConnChg(false);
  s1.toggleStageInsp(true);
  assert.deepEqual(s1.state.ui.conn.open, { ag: {}, dev: { mac: true }, setup: false, storage: false, chg: false });
  assert.equal(s1.state.ui.stage.insp, true);
});

test('多个指挥：toggleLead 可同时勾选多个指挥，迁移旧的单个 lead 设置', () => {
  const s = fresh({ lead: { kind: 'agent', agent: 'claude', dev: 'mac' } });
  assert.deepEqual(s.state.leads, [{ agent: 'claude', dev: 'mac' }]);
  const r1 = s.toggleLead('codex', 'mac');
  assert.deepEqual(r1, { ok: true, on: true });
  assert.deepEqual(s.state.leads, [{ agent: 'claude', dev: 'mac' }, { agent: 'codex', dev: 'mac' }]);
  // 移除第一个指挥，第二个留在列表里
  const r2 = s.toggleLead('claude', 'mac');
  assert.deepEqual(r2, { ok: true, on: false });
  assert.deepEqual(s.state.leads, [{ agent: 'codex', dev: 'mac' }]);
  // 全部取消：退回无 agent 指挥（Pigeon 随时可派活）
  s.toggleLead('codex', 'mac');
  assert.deepEqual(s.state.leads, []);
  assert.deepEqual(s.state.lead, { kind: 'you' });
  // 从 leads 数组恢复
  const s2 = fresh({ leads: [{ agent: 'claude', dev: 'mac' }, { agent: 'codex', dev: 'mac' }] });
  assert.deepEqual(s2.state.leads, [{ agent: 'claude', dev: 'mac' }, { agent: 'codex', dev: 'mac' }]);
});

test('存储设置（演示）：默认目录是 ~/.config/pigeon，一步换目录搬数据、入口脚本留在默认目录、非法路径拒绝', async () => {
  const s = fresh(), st = s.state;
  assert.equal(st.STORAGE.keepDays, 7);
  assert.equal(st.STORAGE.dataDirDisplay, '~/.config/pigeon');
  assert.equal(st.STORAGE.wrapper, '~/.config/pigeon/pigeon-mcp');
  assert.equal(st.STORAGE.hookScript, '~/.config/pigeon/codex-hook.sh');
  s.setServer(['storage', 'keepDays'], 14);
  assert.equal(st.STORAGE.keepDays, 14);
  assert.equal(st.STORAGE.items.find(x => x.id === 'bodies').keepDays, 14);
  await assert.rejects(() => s.setServer(['storage', 'tmpDir'], 'relative/tmp'));
  await assert.rejects(() => s.setServer(['storage', 'tmpDir'], '~/Desktop'));
  s.setServer(['storage', 'tmpDir'], '~/my-tmp');
  assert.equal(st.STORAGE.tmpDirDisplay, '~/my-tmp');
  assert.equal(s.moveStorage('relative/dir').ok, false);
  assert.equal(s.moveStorage('~/Desktop').ok, false);
  assert.equal(st.STORAGE.dataDirDisplay, '~/.config/pigeon', '非法路径不改设置');
  const mv = s.moveStorage('~/my-pigeon');
  assert.equal(mv.ok, true);
  assert.equal(st.STORAGE.dataDirDisplay, '~/my-pigeon');
  assert.equal(st.STORAGE.wrapper, '~/.config/pigeon/pigeon-mcp', '入口脚本不跟着搬');
  assert.equal(st.STORAGE.hookScript, '~/.config/pigeon/codex-hook.sh', 'Codex 回调脚本不跟着搬');
  assert.equal(st.STORAGE.dshPatch, '~/.config/pigeon/dsh-mcp.patch.yml', 'DSH 的 MCP 补丁也不跟着搬');
  const back = s.moveStorage('');
  assert.equal(back.ok, true);
  assert.equal(st.STORAGE.dataDirDisplay, '~/.config/pigeon');
});

test('接入页卡片接活能力：按 catalog.mjs 的 receive 字段决定', () => {
  const fam = id => DEMO_CATALOG.find(f => f.id === id);
  assert.equal(canReceiveAgent('claude', [], fam('claude')), false);
  assert.equal(canReceiveAgent('cursor', [], fam('cursor')), false);
  assert.equal(canReceiveAgent('codex', [], fam('codex')), true);
  assert.equal(canReceiveAgent('dsh', [], fam('deepseek')), true);
  assert.equal(canReceiveAgent('antigravity', [], fam('antigravity')), true);
});

test('从指挥台定位回信可离开全部任务，切换频道后不沿用旧的回程选择', () => {
  const s = fresh(), st = s.state, { chan } = st.ui;
  const t = st.T.find(t => t.state === 'home');
  s.setChan('all');
  s.chanFocus(t.id);
  assert.equal(chan.id,'all');
  s.chanFocus(t.id,'back');
  assert.notEqual(chan.id,'all');
  assert.deepEqual([chan.focus,chan.focusKind],[t.id,'back']);
  s.setChan('all');
  assert.deepEqual([chan.focus,chan.focusKind],['','']);
});

test('双指挥示例每个分支有自己的对话与进度，文字复核不展示无关操作', () => {
  const s = createStore(createMock(NOW, {workspace:true}), {}, {clock:()=>NOW}), st = s.state;
  const parent = st.T.find(t => t.id === 't-brief');
  const children = st.T.filter(t => t.parent_id === parent.id);
  assert.equal(children.length,2);
  for (const t of [parent,...children]) {
    if (t !== parent) assert.equal(t.from,parent.to);
    assert.equal(st.S.find(x=>x.id === t.to).title,t.title);
    s.loadTrail(t.id);
    const timeline = st.TRAIL[t.id];
    assert.equal(timeline.steps.length,2);
    assert.equal(timeline.steps.at(-1).text,t.reply || t.doing);
    assert.equal(timeline.steps.some(n=>n.k === 'tool'),false);
  }
});

test('删除最后一个收件人不会把未确认的草稿投给默认指挥，换频道、重新选择也需先核对', async () => {
  const {targetsOf} = await import('../src/core/channels.js');
  const s = fresh(), st = s.state;
  const ch = { id:'p:review', lead:'s2', members:['s2'] };
  const [dest] = targetsOf(st, ch, []);
  assert.ok(dest);
  s.setChan(ch.id); s.chanDraft('只发一遍');
  s.setPicks([{...dest, uncertain:true}]);
  s.chanUnpick(0);
  assert.deepEqual(targetsOf(st,ch,s.picksOf()),[]);
  s.setChan('p:else');
  assert.equal(targetsOf(st,{...ch,id:'p:else'},[]).length,1);
  s.setChan(ch.id);
  s.chanPick(dest);
  assert.equal(s.picksOf()[0].uncertain,true);
  s.confirmRecipient(0);
  assert.equal(s.picksOf()[0].uncertain,false);
  s.chanUnpick(0);
  assert.deepEqual(targetsOf(st,ch,s.picksOf()),[]);
  s.clearDraft();
  assert.equal(targetsOf(st,ch,s.picksOf()).length,1);
});

test('重复点击当前导航页不会重复发出 ui.view', async () => {
  const s = fresh(), got = [];
  s.on(['ui.view'], () => got.push(s.state.ui.view));
  assert.equal(s.setView('stage'), false);
  s.flush();
  assert.deepEqual(got, []);
  assert.equal(s.setView('tasks'), true);
  s.flush();
  assert.equal(s.setView('tasks'), false);
  s.flush();
  assert.deepEqual(got, ['tasks']);
});
