// 连接检查（core/setup.js）：哪几步必须、哪几步可选，还差几步；打开时先到哪一页；演示里的“重新检查”。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupStatus, nodeState, codexState, claudeState, landingView, nodeCmd, codexLoginCmd } from '../src/core/setup.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { NOW } from './helpers.mjs';

const ids = S => S.steps.filter(s => !s.ok).map(s => s.id);

test('示例数据都好了；全新安装还差 Node、插件、Codex 登录三步，指挥默认 Claude Code 也算选好', () => {
  const S = setupStatus(createMock(NOW));
  assert.equal(S.known, true);
  assert.equal(S.pending, 0);
  assert.equal(S.ok, true);
  assert.equal(S.tried, true);
  const F = setupStatus(createMock(NOW, { fresh: true }));
  assert.deepEqual(F.steps.map(s => s.id), ['node', 'claude', 'codex', 'lead']);
  assert.deepEqual(ids(F), ['node', 'claude', 'codex']);
  assert.equal(F.pending, 3);
  assert.equal(F.tried, false);
});

test('可选的几项不算进还差几步：Codex 回调没开、本机没有对话，照样都好了', () => {
  const st = createMock(NOW);
  st.HOOKS = { installed: false };
  st.SETUP.localSessions = 0;
  st.S = [];
  const S = setupStatus(st);
  assert.equal(S.pending, 0);
  assert.deepEqual(S.opt.map(o => [o.id, o.ok]), [['hooks', false], ['sessions', false]]);
});

test('Claude Code 插件只在本机有 Claude Code 时算，Codex 登录只在 Codex 已添加时算', () => {
  const st = createMock(NOW, { fresh: true });
  st.CONN[st.home] = st.CONN[st.home].filter(c => c.a !== 'codex');
  assert.deepEqual(ids(setupStatus(st)), ['node', 'claude']);
  assert.ok(!setupStatus(st).opt.some(o => o.id === 'hooks'), '没有 Codex 也就没有 Codex 回调那一项');
  st.CONN[st.home] = st.CONN[st.home].filter(c => c.a !== 'claude');
  assert.deepEqual(ids(setupStatus(st)), ['node', 'lead'], '已移除的 Claude 不能算可用指挥');
});

test('接入检查不会把禁用的同名 MCP 或此前握手当成可用指挥', () => {
  const st = createMock(NOW);
  st.lead = { kind: 'agent', agent: 'codex', dev: st.home };
  st.CONN[st.home].find(c => c.a === 'codex').out = 'nope';
  st.AGS = { list: [{ added: {}, seen: { at: 20 }, places: [{ st: { present: true, configured: false } }] }] };
  assert.ok(ids(setupStatus(st)).includes('lead'));
  assert.equal(setupStatus(st).opt.find(o => o.id === 'mcp').ok, false);
});

test('没选指挥（只有你自己）算一步没做', () => {
  const st = createMock(NOW);
  st.lead = { kind: 'you' }; st.leads = [];
  assert.deepEqual(ids(setupStatus(st)), ['lead']);
});

test('读不到检查结果时不催人：不算还差几步，打开照旧到指挥台', () => {
  const st = createMock(NOW, { fresh: true });
  st.SETUP = null;
  assert.deepEqual(setupStatus(st), { known: false, steps: [], pending: 0, ok: true, opt: [], sessN: 0, tried: false });
  assert.equal(landingView(st), 'stage');
});

test('每一步的几种样子', () => {
  assert.equal(nodeState({ node: { ok: false } }), 'missing');
  assert.equal(nodeState({ node: { ok: true, path: '/x/node', version: '' } }), 'broken');
  assert.equal(nodeState({ node: { ok: true, version: 'v20.18.0', zstd: false } }), 'old');
  assert.equal(nodeState({ node: { ok: true, version: 'v24.1.0', zstd: true } }), 'ok');
  assert.equal(claudeState({ claudePlugin: { installed: false } }), 'install');
  assert.equal(claudeState({ claudePlugin: { installed: false }, marketplaceTransient: true }), 'transient');
  assert.equal(claudeState({ claudePlugin: { installed: true, hookReceived: false } }), 'noHook');
  assert.equal(claudeState({ claudePlugin: { installed: true, hookReceived: true } }), 'ok');
  assert.equal(codexState({}), 'ok', '旧版应用没有 codex 这一项：不拦');
  assert.equal(codexState({ codex: { found: false, loggedIn: true } }), 'missing');
  assert.equal(codexState({ codex: { found: true, loggedIn: false } }), 'login');
  assert.equal(codexState({ codex: { found: true, loggedIn: null } }), 'unsure');
  // 说不准登没登录：不算一步没做（派活时插件自己会说）
  const st = createMock(NOW);
  st.SETUP.codex = { found: true, bin: 'codex', loggedIn: null, via: '' };
  assert.equal(setupStatus(st).pending, 0);
});

test('给的命令：没装 node 用 brew 装，太旧按谁装的给升级命令，看不出来只给 nodejs.org；Codex 在应用里时写全路径', () => {
  assert.equal(nodeCmd({ node: { ok: false } }), 'brew install node');
  assert.equal(nodeCmd({ node: { ok: true, version: 'v20.1.0', zstd: false, manager: 'brew' } }), 'brew upgrade node');
  assert.equal(nodeCmd({ node: { ok: true, version: 'v20.1.0', zstd: false, manager: 'nvm' } }), 'nvm install --lts');
  assert.equal(nodeCmd({ node: { ok: true, version: 'v20.1.0', zstd: false, manager: '' } }), '');
  assert.equal(nodeCmd({ node: { ok: true, version: 'v24.1.0', zstd: true } }), '');
  assert.equal(codexLoginCmd({ codex: { bin: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' } }), '"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" login');
  assert.equal(codexLoginCmd({ codex: { bin: '/opt/homebrew/bin/codex' } }), 'codex login');
});

test('打开时先到哪：还差几步到接入页，都好了到指挥台', () => {
  assert.equal(createStore(createMock(NOW, { fresh: true })).state.ui.view, 'conn');
  assert.equal(createStore(createMock(NOW)).state.ui.view, 'stage');
});

test('检查结果后来才读到：用户没换过页才跳到接入页，只跳一次；换过页就不动', () => {
  const late = () => { const d = createMock(NOW, { fresh: true }), S0 = d.SETUP; d.SETUP = null; return { d, S0 }; };
  {
    const { d, S0 } = late(), s = createStore(d);
    assert.equal(s.state.ui.view, 'stage');
    s.state.SETUP = S0; s.afterData();
    assert.equal(s.state.ui.view, 'conn');
    s.setView('stage'); s.afterData();
    assert.equal(s.state.ui.view, 'stage', '跳过一次就不再跳');
  }
  {
    const { d, S0 } = late(), s = createStore(d);
    s.setView('route');
    s.setView('stage');
    s.state.SETUP = S0; s.afterData();
    assert.equal(s.state.ui.view, 'stage', '用户自己换过页，不强行跳');
  }
});

test('演示里的重新检查：点哪一步就当那一步做好了，插件要点两次（先装好、再连上）', () => {
  const s = createStore(createMock(NOW, { fresh: true }));
  assert.equal(s.recheckSetup('node').pending, 2);
  assert.equal(s.recheckSetup('claude').pending, 2);
  assert.equal(claudeState(s.state.SETUP), 'noHook');
  assert.equal(s.recheckSetup('claude').pending, 1);
  assert.equal(s.recheckSetup('codex').pending, 0);
  assert.equal(s.recheckSetup('').pending, 0);
});
