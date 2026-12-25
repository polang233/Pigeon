// 直接走页面动作注册表，接入、握手、验证全用内存后端。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { LANGS, setLang, t as tr } from '../src/i18n.js';
import { listen } from '../src/actions.js';
import { setupStatus } from '../src/core/setup.js';
import { canLead, leadsOf } from '../src/core/names.js';
import { verifyRow } from '../src/views/first-order.js';

globalThis.matchMedia = () => ({ matches: false });
globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
const { initConn } = await import('../src/views/conn.js');
const { addSheetHTML, defaultPlaces, matchesAgent, prefsHTML } = await import('../src/views/agents.js');
const demo = () => createStore(createMock(5000000), {}, { clock: () => 5000010 });
const family = (s, id) => s.state.AGS.list.find(f => f.id === id);

test('默认只建议一个可用入口，支持名称、别名和接入方式搜索', () => {
  const s = demo();
  s.reloadAgents();
  const gemini = family(s, 'gemini'), copilot = family(s, 'copilot');
  assert.deepEqual(defaultPlaces(gemini), ['acp']);
  assert.deepEqual(defaultPlaces(gemini, 'lead'), ['config']);
  assert.deepEqual(defaultPlaces(copilot), ['config']);
  assert.deepEqual(defaultPlaces(family(s, 'opencode')), ['acp']);
  assert.deepEqual(defaultPlaces(family(s, 'deepseek')), []);
  assert.deepEqual(defaultPlaces(family(s, 'minimax')), []);
  const claude = family(s, 'claude');
  assert.deepEqual(defaultPlaces(claude), ['plugin']);
  claude.detectedBy = ['Claude.app'];
  assert.deepEqual(defaultPlaces(claude), ['desktop']);
  const config = copilot.places.find(p => p.id === 'config');
  config.st = { present: true, ours: false };
  assert.deepEqual(defaultPlaces(copilot), []);
  assert.ok(matchesAgent(copilot, 'VSCode'));
  assert.ok(matchesAgent(gemini, 'aCp'));
  assert.ok(matchesAgent(family(s, 'deepseek'), 'dsh'));
  assert.ok(!matchesAgent(family(s, 'minimax'), 'mcp'));
});

test('本机没有它时只说缺什么、怎么装，不能添加，也不显示权限和改动', () => {
  const s = demo();
  initConn(s);
  s.reloadAgents();
  const f = family(s, 'deepseek');
  Object.assign(f, { detected: false, added: null });
  for (const [platform, id, cmd] of [['windows', 'deepseek', 'npm install -g @deepseek-ai/dsh@latest'], ['windows', 'antigravity', 'winget install Google.AntigravityCLI'], ['mac', 'antigravity', 'antigravity.google/cli/install.sh']]) {
    s.state.SETUP.platform = platform;
    Object.assign(family(s, id), { detected: false, added: null });
    s.state.ui.conn.add = { step: 'confirm', agent: id, places: [], plan: { ok: true, files: [] }, send: 'ask', read: 'off' };
    const out = String(addSheetHTML());
    assert.ok(out.includes(cmd), out);
    assert.match(out, /data-action="ag-refresh"/);
    assert.doesNotMatch(out, /ag-go|ag-place|ag-send|ag-read|access-diff/);
  }
  f.detected = true;
  s.state.ui.conn.add.agent = 'deepseek';
  assert.match(String(addSheetHTML()), /data-action="ag-go"/);
  s.state.ui.conn.add = null;
});

test('演示从推荐、改选、预览、确认到验证和撤回，旧请求不能越过确认', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('演示不能发请求'));
  globalThis.document = { getElementById: () => null };
  t.after(() => { delete globalThis.document; });
  const s = demo(), st = s.state, conn = st.ui.conn;
  initConn(s);
  s.reloadAgents();
  s.loadChanges();
  const listeners = {};
  listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
  const fire = (action, data = {}, type = 'click', props = {}) => {
    const target = { dataset: { action, ...data }, closest: () => target, ...props };
    listeners[type]({ target });
  };
  const pick = id => fire('ag-pick', { id });
  const check = (id, checked) => fire('ag-place', { id }, 'change', { checked });
  const sheet = () => String(addSheetHTML());
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const before = st.CHG.list.length, leads = structuredClone(leadsOf(st));
  fire('ag-open');
  fire('ag-search', {}, 'input', { value: 'Gemini' });
  assert.match(sheet(), /id="pick-gemini"/);
  assert.doesNotMatch(sheet(), /id="pick-copilot"/);
  pick('gemini');
  await tick();
  assert.doesNotMatch(sheet(), /ag-send|ag-read|access-diff/);
  assert.equal(family(s, 'gemini').added, null);
  fire('ag-back');
  assert.equal(conn.add.query, 'Gemini');
  pick('gemini');
  check('acp', false);
  await tick();
  fire('ag-go');
  assert.equal(conn.add.plan, null);
  assert.equal(family(s, 'gemini').added, null);
  const plan = s.planAgent, delayed = Promise.withResolvers();
  s.planAgent = () => delayed.promise;
  check('config', true);
  s.planAgent = plan;
  check('acp', true);
  await tick();
  delayed.resolve({ ok: false, error: 'stale' });
  await tick();
  assert.equal(conn.add.plan.ok, true);
  assert.match(sheet(), /<details class="access-diff"/);
  assert.doesNotMatch(sheet(), /ag-send|ag-read/, '权限留到卡片里改');
  assert.ok(sheet().includes(tr('access.defaults')));
  fire('ag-go');
  fire('ag-go');
  fire('ag-close');
  await tick();
  assert.equal(conn.add.step, 'done');
  assert.match(sheet(), /data-action="ag-next"/);
  assert.deepEqual(family(s, 'gemini').prefs, { send: 'ask', read: 'off' });
  assert.equal(st.CHG.list.length, before + 1);
  assert.deepEqual(leadsOf(st), leads);
  assert.match(sheet(), /data-action="ag-simulate" data-id="gemini"/);
  fire('ag-simulate', { id: 'gemini' });
  assert.equal(family(s, 'gemini').seen.place, 'config');
  assert.doesNotMatch(sheet(), /data-action="ag-simulate"/);
  fire('ag-next');
  assert.equal(conn.add, null);
  assert.equal(conn.checkAgent, 'gemini');
  assert.equal(setupStatus(st).route.check.state, 'ready');
  assert.match(String(verifyRow(st, setupStatus(st)).act), /access-verify/);
  const count = st.T.length;
  s.simulateVerification();
  assert.equal(setupStatus(st).tried, true);
  assert.equal(st.T.length, count);
  s.restoreChange(st.CHG.list[0].id);
  assert.deepEqual(family(s, 'gemini').added.places, ['acp']);
  assert.equal(canLead(st, 'gemini', st.home), false);
  assert.deepEqual(leadsOf(st), leads);
  fire('ag-setup', { id: 'cursor', place: 'acp' });
  await tick();
  assert.equal(conn.add.send, 'yes');
  assert.doesNotMatch(sheet(), /ag-send|ag-read/);
  fire('ag-go');
  await tick();
  assert.equal(family(s, 'cursor').prefs.send, 'yes');
  assert.equal(st.CHG.list.length, before + 2);
  fire('ag-close');

  // 自定义名字一改就要废弃旧计划，即使防抖计时还没结束。
  fire('ag-open');
  pick('other');
  const name = value => fire('ag-name', {}, 'input', { value });
  name('Zed');
  await new Promise(resolve => setTimeout(resolve, 280));
  assert.equal(conn.add.plan.agent, 'x-zed');
  assert.ok(sheet().includes(tr('access.manualNext')));
  name('Warp');
  fire('ag-go');
  assert.equal(st.AGS.custom.length, 0);
  await new Promise(resolve => setTimeout(resolve, 280));
  fire('ag-go');
  await tick();
  assert.equal(st.AGS.custom[0].prefs.read, 'off');
  assert.match(sheet(), /--client x-warp/, '要自己加的那几行在添加后给');
  assert.equal(canLead(st, 'x-warp', st.home), false);
  assert.match(sheet(), /data-action="ag-simulate" data-id="x-warp"/);
  fire('ag-simulate', { id: 'x-warp' });
  assert.equal(canLead(st, 'x-warp', st.home), true);
  assert.deepEqual(leadsOf(st), leads);
  assert.equal(s.planAgent({ agent: 'other', name: 'WARP' }).ok, false);
  s.removeAgent({ agent: 'x-warp' });
  assert.equal(st.CONN[st.home].some(c => c.a === 'x-warp'), false);

  // 补接预览打开后，另一处收回的权限不会被确认操作写回。
  fire('ag-close');
  fire('ag-readd', { id: 'cursor', place: 'config' });
  await tick();
  s.setAgentPref('cursor', 'send', 'no');
  fire('ag-go');
  await tick();
  assert.equal(family(s, 'cursor').prefs.send, 'no');
  assert.equal(st.CHG.list.length, before + 2, '无变化的配置不再重复记账');
  fire('ag-close');

  for (const lang of LANGS) {
    setLang(lang);
    fire('ag-open');
    assert.match(sheet(), /aria-modal="true"/);
    for (const f of st.AGS.list.filter(f => !f.added)) {
      pick(f.id);
      await tick();
      assert.doesNotMatch(sheet(), /undefined|\[object Object\]/);
      fire('ag-back');
    }
    fire('ag-close');
  }
  setLang('zh-Hans');
  // 桌面端指挥不会让插件开关显示为已开启。
  st.ALL_LEADS = [{ agent: 'claude', dev: st.home, place: 'desktop' }];
  const prefs = String(prefsHTML(family(s, 'claude')));
  assert.match(prefs, /aria-checked="false"[^>]*data-place=""/);
  assert.match(prefs, /aria-checked="true"[^>]*data-place="desktop"/);
});

test('全新演示先选指挥和接收方，模拟往返不替用户跳过未完成的检查', () => {
  const s = createStore(createMock(5000000, { fresh: true }), {}, { clock: () => 5000010 });
  s.reloadAgents();
  assert.deepEqual(family(s,'codex').prefs, { send: 'ask', read: 'off' });
  assert.deepEqual(family(s,'cursor').prefs, { send: 'ask', read: 'off' });
  assert.equal(s.simulateVerification(), undefined);
  assert.deepEqual(leadsOf(s.state), []);
  s.recheckSetup('node');
  s.addAgent({ agent: 'codex', places: ['config'] });
  assert.deepEqual(leadsOf(s.state), []);
  s.toggleLead('codex');
  assert.equal(s.simulateVerification(), undefined);
  s.addAgent({ agent: 'deepseek' });
  assert.equal(s.simulateVerification(), true);
  assert.equal(setupStatus(s.state).tried, true);
  assert.equal(s.state.T.length, 0);
});
