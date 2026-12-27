// 第一次使用的引导（core/guide.js + views/guide.js）：老用户不弹、跳过不再弹、从中断处继续、Windows 命令与完整演示流程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { setupStatus, nodeCmd } from '../src/core/setup.js';
import {
  shouldAutoGuide, isGuideSkipped, guideSteps, guideResumeStep,
  leadCandidates, receiverCandidates, connectPlan, verifyProgress,
} from '../src/core/guide.js';
import { LANGS, setLang } from '../src/i18n.js';
import { listen } from '../src/actions.js';
import { NOW } from './helpers.mjs';

globalThis.matchMedia = () => ({ matches: true });
globalThis.window = { Pigeon: { Brand: { svg: () => '', pigeon: () => ({ url: "url('data:image/svg+xml,')" }) } } };
const { initGuide, guideHTML } = await import('../src/views/guide.js');

test('老用户绝不自动弹出引导：已验证、有历史任务或后来断连都不会弹', () => {
  // 已验证的正常示例用户
  const normal = createStore(createMock(NOW));
  assert.equal(shouldAutoGuide(normal.state), false);
  assert.equal(normal.state.ui.guide.open, false);

  // 老用户曾验证过，即使后来切换指挥导致当前检查未通过，也不弹引导
  const switched = createMock(NOW);
  switched.lead = { kind: 'you' };
  switched.leads = [];
  assert.ok(setupStatus(switched).pending > 0);
  assert.equal(shouldAutoGuide(switched), false);
  assert.equal(createStore(switched).state.ui.guide.open, false);

  // 升级前没有 checked 记录、但已有真实任务记录的老用户，不弹引导
  const legacy = createMock(NOW, { fresh: true });
  legacy.T = [{ id: 't-old', from: 's1', to: 's2', title: '修一个问题', state: 'home' }];
  assert.equal(shouldAutoGuide(legacy), false);
  assert.equal(createStore(legacy).state.ui.guide.open, false);

  // 读不到检查结果时不弹
  const unknown = createMock(NOW, { fresh: true });
  unknown.SETUP = null;
  assert.equal(shouldAutoGuide(unknown), false);

  // 真正的新用户（没验证过、没有任务记录）自动打开引导
  const fresh = createStore(createMock(NOW, { fresh: true }));
  assert.equal(shouldAutoGuide(fresh.state), true);
  assert.equal(fresh.state.ui.guide.open, true);
  assert.equal(fresh.state.ui.guide.step, 'node');
});

test('跳过后不再自动出现，存入设置，且可从接入页重新打开', () => {
  const s = createStore(createMock(NOW, { guide: true }));
  assert.equal(s.state.ui.guide.open, true);
  assert.equal(s.state.ui.guide.step, 'lead');

  s.skipGuide();
  assert.equal(s.state.ui.guide.open, false);
  assert.equal(s.state.ui.guide.skipped, true);
  assert.equal(s.state.SRV?.guide?.skipped, true);
  assert.equal(isGuideSkipped(s.state), true);
  assert.equal(shouldAutoGuide(s.state), false);

  // 下次打开（从本地保存或服务端设置读回）不再自动弹出
  const fromSaved = createStore(createMock(NOW, { guide: true }), { guide: { skipped: true } });
  assert.equal(fromSaved.state.ui.guide.open, false);
  const dataWithSrv = createMock(NOW, { guide: true });
  dataWithSrv.SRV = { guide: { skipped: true } };
  const fromSrv = createStore(dataWithSrv);
  assert.equal(fromSrv.state.ui.guide.open, false);

  // 从接入页手动重新打开后，不会被服务端 skipped 标记关掉
  fromSrv.openGuide();
  assert.equal(fromSrv.state.ui.guide.open, true);
  fromSrv.afterData();
  assert.equal(fromSrv.state.ui.guide.open, true);

  // 侧栏点当前页（接入）可离开引导回到接入页，且不误记跳过
  const s2 = createStore(createMock(NOW, { guide: true }));
  assert.equal(s2.state.ui.view, 'conn');
  assert.equal(s2.state.ui.guide.open, true);
  s2.setView('conn');
  assert.equal(s2.state.ui.guide.open, false);
  assert.equal(s2.state.ui.guide.skipped, false);
});

test('中途关掉后下次从没完成的那步接着来', () => {
  // 1. Node 没装 → 从 node 开始
  const st = createMock(NOW, { fresh: true });
  assert.equal(guideResumeStep(st), 'node');
  assert.deepEqual(guideSteps(st), ['node', 'lead', 'receiver', 'connect', 'verify']);

  // 2. Node 好了，还没选指挥 → 从 lead 开始（且步骤里不再出现 node）
  st.SETUP.node = { ok: true, path: '/usr/local/bin/node', version: 'v24.11.1', zstd: true, manager: 'brew' };
  assert.deepEqual(guideSteps(st), ['lead', 'receiver', 'connect', 'verify']);
  assert.equal(guideResumeStep(st), 'lead');

  // 3. 在第 1 步选了指挥（存入草稿）就关掉，下次接着去选接收方
  const s = createStore(createMock(NOW, { guide: true }), { guide: { lead: 'codex', leadPlace: 'config' } });
  s.reloadAgents();
  assert.equal(guideResumeStep(s.state, s.state.ui.guide), 'receiver');

  // 4. 指挥和就绪的接收方都选好了（存入草稿）就关掉，下次接着去连上它们
  const s2 = createStore(createMock(NOW, { guide: true }), { guide: { lead: 'codex', leadPlace: 'config', receiver: 'dsh' } });
  s2.reloadAgents();
  assert.equal(guideResumeStep(s2.state, s2.state.ui.guide), 'connect');

  // 5. 两端都已连好（还没验证过），即使没有草稿，下次直接停在“派第一单”
  s2.addAgent({ agent: 'codex', places: ['config'] });
  s2.addAgent({ agent: 'deepseek', places: [] });
  s2.toggleLead('codex');
  assert.equal(guideResumeStep(s2.state), 'verify');
  assert.equal(shouldAutoGuide(s2.state), true);

  // 6. 首单验证发出后中途关掉（尚未通过），仍算未完成，下次从 verify 接着来
  s2.state.T.unshift({
    id: 'b-verify1', created: NOW + 10, state: 'flying',
    verification: { v: 1, lead: 'codex', agent: 'dsh', via: 'mcp', place: 'config', retrieved: 0, matched: false },
  });
  assert.equal(shouldAutoGuide(s2.state), true);
  assert.equal(guideResumeStep(s2.state), 'verify');

  // 7. Claude 插件还没收到 hook 时，继续停在 connect 等插件连上
  const sc = createStore(createMock(NOW, { fresh: true }));
  sc.recheckSetup('node');
  sc.recheckSetup('codex');
  sc.toggleLead('claude');
  assert.equal(guideResumeStep(sc.state), 'connect');
});

test('Windows 平台给 winget 命令，不写死 brew 或 Mac 命令', () => {
  assert.equal(nodeCmd({ platform: 'windows', node: { ok: false } }), 'winget install OpenJS.NodeJS.LTS');
  assert.equal(nodeCmd({ platform: 'windows', node: { ok: true, version: 'v20.1.0', zstd: false, manager: '' } }), 'winget upgrade OpenJS.NodeJS.LTS');
  const s = createStore(createMock(NOW, { guide: true }));
  s.reloadAgents();
  s.state.SETUP.platform = 'windows';
  const agy = receiverCandidates(s.state, 'codex').detected.find(x => x.a === 'antigravity');
  assert.equal(agy.ready, false);
  assert.equal(agy.cmd, 'winget install Google.AntigravityCLI');
});

test('候选过滤与演示模式完整走完：选指挥 → 选接收方 → 预览/连接/撤销 → 模拟首单往返 → 完成画面', async () => {
  const s = createStore(createMock(NOW, { guide: true }), {}, { clock: () => NOW });
  initGuide(s);
  s.reloadAgents();
  s.loadChanges();
  const listeners = {};
  listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
  const fire = (action, data = {}) => {
    const target = { dataset: { action, ...data }, closest: () => target };
    listeners.click({ target });
  };
  const tick = () => new Promise(r => setImmediate(r));

  // 第 1 步：只列检测到的，排除 minimax / opencode，默认选好最可能的一个
  const leads = leadCandidates(s.state);
  assert.ok(leads.detected.length >= 3);
  assert.ok(!leads.all.some(x => x.a === 'minimax' || x.a === 'opencode'));
  assert.ok(leads.others.some(x => x.a === 'windsurf'));
  assert.match(String(guideHTML()), /guide-more/);

  // 选 Codex 当指挥
  fire('guide-pick-lead', { a: 'codex', place: 'config' });
  fire('guide-next');
  assert.equal(s.state.ui.guide.step, 'receiver');

  // 第 2 步：不把已选指挥列为接收方；缺 agy 的反重力当场给可复制安装命令
  const recvs = receiverCandidates(s.state, 'codex');
  assert.ok(!recvs.all.some(x => x.a === 'codex'));
  assert.ok(!recvs.all.some(x => x.a === 'windsurf'));
  fire('guide-pick-recv', { a: 'antigravity', place: '' });
  const recvOut = String(guideHTML());
  assert.match(recvOut, /antigravity\.google\/cli\/install\.sh/);
  assert.match(recvOut, /guide-demo-fix/);
  fire('guide-demo-fix', { kind: 'agent', a: 'antigravity' });
  assert.equal(receiverCandidates(s.state, 'codex').detected.find(x => x.a === 'antigravity').ready, true);

  // 选 DeepSeek Harness 当接收方进入第 3 步
  fire('guide-pick-recv', { a: 'dsh', place: '' });
  fire('guide-next');
  assert.equal(s.state.ui.guide.step, 'connect');

  // 第 3 步：计划预览，显示一行配置文件与可展开差异，点一次连上两边并支持撤销
  const cp = connectPlan(s.state, s.state.ui.guide);
  assert.equal(cp.leadNeedsAdd, true);
  assert.equal(cp.recvNeedsAdd, true);
  const leadPlan = s.planAgent({ agent: 'codex', places: ['config'] });
  const recvPlan = s.planAgent({ agent: 'deepseek', places: [] });
  s.setGuide({ plans: { key: 'k', leadPlan, recvPlan } });
  const connectOut = String(guideHTML());
  assert.match(connectOut, /config\.toml/);
  assert.match(connectOut, /<details class="guide-diff"/);
  assert.match(connectOut, /data-action="guide-connect"/);

  fire('guide-connect');
  await tick();
  assert.equal(s.state.ui.guide.step, 'verify');
  assert.ok(s.state.ui.guide.undoIds.length >= 1);
  assert.equal(setupStatus(s.state).route.lead, 'codex');
  assert.equal(setupStatus(s.state).route.agent, 'dsh');

  // 回退一步测试撤销
  fire('guide-back');
  assert.equal(s.state.ui.guide.step, 'connect');
  fire('guide-undo');
  await tick();
  assert.equal(s.state.ui.guide.undoIds.length, 0);

  // 再连一次进入第 4 步
  const leadPlan2 = s.planAgent({ agent: 'codex', places: ['config'] });
  const recvPlan2 = s.planAgent({ agent: 'deepseek', places: [] });
  s.setGuide({ plans: { key: 'k2', leadPlan: leadPlan2, recvPlan: recvPlan2 } });
  fire('guide-connect');
  await tick();
  assert.equal(s.state.ui.guide.step, 'verify');

  // 第 4 步：检查实时进度 4 个阶段，以及模拟往返完成后出现完成画面和 3 条可复制示例
  assert.deepEqual(verifyProgress({ state: 'flying', id: 'b-1' }).map(x => [x.id, x.done]), [
    ['connected', true], ['sent', true], ['reply', false], ['read', false],
  ]);
  const verifyOut = String(guideHTML());
  assert.match(verifyOut, /pigeon_verify/);
  assert.match(verifyOut, /data-action="guide-demo-verify"/);

  s.simulateVerification();
  const doneOut = String(guideHTML());
  assert.match(doneOut, /data-step="done"/);
  assert.match(doneOut, /data-action="guide-finish"/);
  assert.equal((doneOut.match(/class="guide-ex"/g) || []).length, 3);

  // 三种语言渲染无缺词或 undefined
  for (const l of LANGS) {
    setLang(l);
    const rendered = String(guideHTML());
    assert.doesNotMatch(rendered, /undefined|\[object Object\]/, l);
  }
  setLang('zh-Hans');

  // 点“去指挥台”关闭引导并切换到指挥台
  fire('guide-finish');
  assert.equal(s.state.ui.guide.open, false);
  assert.equal(s.state.ui.view, 'stage');
});

test('撤销只撤这次引导接入的，不碰以前接好的 agent', async () => {
  const s = createStore(createMock(NOW, { guide: true }), {}, { clock: () => NOW });
  initGuide(s);
  s.reloadAgents(); // 变更列表还没读过
  s.addAgent({ agent: 'cursor', places: ['config'] });
  const cursor = s.state.AGS.list.find(f => f.id === 'cursor');
  assert.ok(cursor.added);
  const listeners = {};
  listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
  const fire = action => { const target = { dataset: { action }, closest: () => target }; listeners.click({ target }); };
  s.setGuide({ step: 'connect', lead: 'codex', leadPlace: 'config', receiver: 'dsh',
    plans: { key: 'k', leadPlan: s.planAgent({ agent: 'codex', places: ['config'] }), recvPlan: s.planAgent({ agent: 'deepseek', places: [] }) } });
  fire('guide-connect');
  await new Promise(r => setImmediate(r));
  assert.equal(s.state.ui.guide.step, 'verify');
  s.loadChanges();
  const undone = s.state.CHG.list.filter(x => s.state.ui.guide.undoIds.includes(x.id)).map(x => x.agent);
  assert.ok(undone.includes('codex'));
  assert.ok(!undone.includes('cursor'));
});

test('验证已经派出去时不再给新指令，回信到了先给取回的话；重开沿用上次选的接收方', () => {
  const data = createMock(NOW, { guide: true });
  const s = createStore(data, { guide: { lead: 'codex', leadPlace: 'config', receiver: 'claude' } }, { clock: () => NOW });
  assert.equal(s.state.ui.conn.checkAgent, 'claude');
  assert.equal(s.state.ui.conn.checkLead, 'codex');

  const done = createStore(createMock(NOW), {}, { clock: () => NOW });
  initGuide(done);
  const route = setupStatus(done.state).route;
  done.state.SETUP.checked = [];
  const task = { id: 'b-0123456789', from: 'you', to: 's1', title: '验证', state: 'flying', created: NOW, updated: NOW,
    verification: { v: 1, lead: route.lead, agent: route.agent, place: route.place, via: route.via } };
  done.state.T.unshift(task);
  Object.assign(done.state.ui.guide, { open: true, step: 'verify', lead: route.lead, receiver: route.agent });
  assert.equal(setupStatus(done.state).route.check.id, task.id);
  assert.doesNotMatch(String(guideHTML()), /class="guide-prompt"/);
  task.state = 'home';
  const returned = String(guideHTML());
  assert.doesNotMatch(returned, /class="guide-prompt"/);
  assert.ok(returned.indexOf(task.id) < returned.indexOf('check-again'), '取回的话在前，重新验证收在折叠里');
  task.state = 'failed';
  assert.match(String(guideHTML()), /class="guide-prompt"/);
});

test('DeepSeek Harness 当指挥：先手动加 MCP，设为指挥后才进验证', async () => {
  const s = createStore(createMock(NOW, { guide: true }), {}, { clock: () => NOW });
  initGuide(s); s.reloadAgents();
  const listeners = {};
  listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
  const fire = async action => { const target = { dataset: { action }, closest: () => target }; listeners.click({ target }); await new Promise(r => setTimeout(r, 5)); };
  s.setGuide({ step: 'connect', lead: 'dsh', leadPlace: 'mcp', receiver: 'codex',
    plans: { key: 'k', leadPlan: null, recvPlan: s.planAgent({ agent: 'codex', places: ['config'] }) } });
  await fire('guide-connect');
  assert.equal(s.state.ui.guide.step, 'connect');
  assert.match(String(guideHTML()), /--client deepseek --place mcp/);
  await fire('guide-manual-done');
  assert.equal(s.state.ui.guide.planErr, '');
  assert.equal(s.state.ui.guide.step, 'verify');
  assert.equal(setupStatus(s.state).route.lead, 'dsh');
});

test('任务记录没读到时不自动弹出', async () => {
  const { shouldAutoGuide } = await import('../src/core/guide.js');
  const { createMock } = await import('../src/data/mock.js');
  const st = { ...createMock(Date.now(), { fresh: true }), ui: {} };
  assert.equal(shouldAutoGuide(st), true);
  assert.equal(shouldAutoGuide({ ...st, notesKnown: true }), true);
  assert.equal(shouldAutoGuide({ ...st, notesKnown: false }), false);
});

test('中途重开仍提示先重开指挥的对话，默认接收方让给已装好的', () => {
  const s = createStore(createMock(NOW, { guide: true }), { guide: { lead: 'codex', receiver: 'dsh', restartHint: '在 Codex 里新开一个对话' } });
  s.reloadAgents();
  s.addAgent({ agent: 'codex', places: ['config'] });
  s.addAgent({ agent: 'deepseek', places: [] });
  s.toggleLead('codex');
  initGuide(s);
  s.state.ui.guide.step = 'verify';
  assert.match(String(guideHTML()), /先在 Codex 里新开一个对话/);

  const ready = receiverCandidates(s.state, 'codex').all.find(x => x.ready);
  const missing = receiverCandidates(s.state, 'codex').all.find(x => !x.ready);
  assert.ok(ready && missing);
  Object.assign(s.state.ui.guide, { step: 'receiver', receiver: missing.a, receiverPlace: '', receiverPicked: false });
  guideHTML();
  assert.equal(receiverCandidates(s.state, 'codex').all.find(x => x.a === s.state.ui.guide.receiver).ready, true);
  Object.assign(s.state.ui.guide, { receiver: missing.a, receiverPlace: '', receiverPicked: true });
  guideHTML();
  assert.equal(s.state.ui.guide.receiver, missing.a);
});

test('没装好的指挥：给出安装命令，重开仍停在第一步；接收方确认不了时说明原因', () => {
  const s = createStore(createMock(NOW, { guide: true }), { guide: { lead: 'claude' } });
  s.reloadAgents();
  initGuide(s);
  const claude = s.state.AGS.list.find(x => x.id === 'claude');
  Object.assign(claude, { detected: false, added: null });
  s.state.CONN[s.state.home] = (s.state.CONN[s.state.home] || []).filter(c => c.a !== 'claude');
  assert.equal(guideResumeStep(s.state, { lead: 'claude' }), 'lead');
  s.state.ui.guide.step = 'lead';
  const lead = String(guideHTML());
  assert.match(lead, /npm install -g @anthropic-ai\/claude-code/);
  assert.ok(lead.indexOf('guide-fix') < lead.lastIndexOf('data-action="guide-pick-lead"'), '说明应紧跟选中的那一项');

  Object.assign(s.state.ui.guide, { step: 'verify', lead: 'codex', receiver: 'antigravity' });
  const verify = String(guideHTML());
  assert.doesNotMatch(verify, /复制下面这句话/);
  assert.match(verify, /guide-box|guide-fix/);
});
