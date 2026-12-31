// 连接检查（core/setup.js）：哪几步必须、哪几步可选，还差几步；打开时先到哪一页；演示里的“重新检查”。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupStatus, installOf, nodeState, codexState, claudeState, landingView, nodeCmd, codexLoginCmd } from '../src/core/setup.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { NOW } from './helpers.mjs';

const ids = S => S.steps.filter(s => !s.ok).map(s => s.id);

test('已验证示例完成；全新安装需要明确选指挥与验证，不能预选 Claude', () => {
  const S = setupStatus(createMock(NOW));
  assert.equal(S.known, true);
  assert.equal(S.pending, 0);
  assert.equal(S.ok, true);
  assert.equal(S.tried, true);
  const F = setupStatus(createMock(NOW, { fresh: true }));
  assert.deepEqual(F.steps.map(s => s.id), ['node', 'lead', 'receiver', 'codex', 'verify']);
  assert.deepEqual(ids(F), ['node', 'lead', 'codex', 'verify']);
  assert.equal(F.pending, 4);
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

test('只检查当次验证的客户端和接收方', () => {
  const st = createMock(NOW, { fresh: true });
  st.lead = { kind: 'agent', agent: 'claude', dev: st.home };
  st.CONN[st.home] = st.CONN[st.home].filter(c => c.a !== 'codex');
  assert.deepEqual(ids(setupStatus(st)), ['node', 'claude', 'receiver', 'verify']);
  assert.ok(!setupStatus(st).opt.some(o => o.id === 'hooks'), '没有 Codex 也就没有 Codex 回调那一项');
  st.CONN[st.home] = st.CONN[st.home].filter(c => c.a !== 'claude');
  assert.deepEqual(ids(setupStatus(st)), ['node', 'lead', 'receiver', 'verify'], '已移除的 Claude 不能算可用指挥');
});

test('接入检查不会把禁用的同名 MCP 或此前握手当成可用指挥', () => {
  const st = createMock(NOW);
  st.lead = { kind: 'agent', agent: 'codex', dev: st.home };
  st.CONN[st.home].find(c => c.a === 'codex').out = 'nope';
  st.AGS = { list: [{ added: {}, seen: { at: 20 }, places: [{ st: { present: true, configured: false } }] }] };
  assert.ok(ids(setupStatus(st)).includes('lead'));
  assert.equal(setupStatus(st).opt.find(o => o.id === 'mcp').ok, false);
});

test('没选指挥时还差选指挥和验证', () => {
  const st = createMock(NOW);
  st.lead = { kind: 'you' }; st.leads = [];
  assert.deepEqual(ids(setupStatus(st)), ['lead', 'verify']);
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
  assert.equal(s.recheckSetup('node').pending, 3);
  s.toggleLead('claude', s.state.home);
  assert.equal(s.recheckSetup('claude').pending, 3);
  assert.equal(claudeState(s.state.SETUP), 'noHook');
  assert.equal(s.recheckSetup('claude').pending, 2);
  assert.equal(s.recheckSetup('codex').pending, 1);
  assert.equal(s.recheckSetup('').pending, 1);
});

test('已有普通任务、另一客户端的回信、CLI 口令都不能通过 Codex MCP 验证', () => {
  const st = createMock(NOW);
  st.lead = { kind: 'agent', dev: st.home, agent: 'codex' };
  st.ui = { conn: { checkAgent: 'dsh' } };
  st.SETUP.checked = [];
  st.SETUP.codex = { found: false };
  st.SETUP.claudePlugin = { installed: false };
  assert.deepEqual(ids(setupStatus(st)), ['verify'], '只有 MCP 指挥并不依赖 Codex CLI 或 Claude 插件');
  const task = { id: 'b-1111111111', created: NOW, state: 'home',
    verification: { v: 1, lead: 'codex', agent: 'dsh', via: 'cli', retrieved: NOW + 40, matched: true } };
  st.T.unshift(task);
  assert.equal(setupStatus(st).tried, false);
  Object.assign(task.verification, { via: 'mcp', place: 'config', retrieved: 0 });
  assert.equal(setupStatus(st).route.check.state, 'returned');
  Object.assign(task.verification, { retrieved: NOW + 80, matched: false });
  assert.equal(setupStatus(st).route.check.state, 'mismatch');
  task.verification.matched = true;
  assert.equal(setupStatus(st).ok, true);
  st.ui.conn.checkAgent = 'antigravity';
  assert.equal(setupStatus(st).tried, false);
  st.ui.conn.checkAgent = 'dsh';
  st.AGS = { list: [{ a: 'dsh', added: { at: NOW + 100 }, places: [] }] };
  assert.equal(setupStatus(st).tried, false, '移除再添加后必须重新验证');
});

test('首单区直接配置已经添加、还没配 MCP 的 Codex。不能替用户接管同名配置', async () => {
  const { setupChoices } = await import('../src/views/first-order.js');
  const st = createMock(NOW, { fresh: true });
  const c = { a: 'codex', id: 'codex', added: { places: [] }, places: [{ id: 'config', kind: 'toml', st: { present: false } }] };
  st.AGS = { list: [c] };
  assert.deepEqual(setupChoices(st), [{ a: 'codex', id: 'codex', place: 'config' }]);
  c.places[0].st = { present: true, ours: false };
  assert.deepEqual(setupChoices(st), []);
});

test('验证话术按配置位置区分 Claude Code 和 Claude 桌面应用；重连可明确选择另验', async () => {
  const { checkPrompt, verifyRow } = await import('../src/views/first-order.js');
  const st = createMock(NOW);
  st.SETUP.pigeonScript = "/Applications/测试 ' 空格/pigeon.mjs";
  st.ALL_LEADS = [{ agent: 'claude', dev: st.home }, { agent: 'claude', dev: st.home, place: 'desktop' }];
  st.AGS = { list: [{ a: 'claude', places: [{ id: 'desktop', st: { configured: true } }] }] };
  const cli = checkPrompt(st.SETUP, setupStatus(st).route);
  assert.ok(cli.includes("测试 '\\'' 空格"));
  assert.match(cli, /verify --agent codex --wait/);
  st.ui = { conn: { checkLead: 'claude:desktop' } };
  st.SETUP.claudePlugin = {};
  assert.deepEqual(ids(setupStatus(st)), ['verify']);
  const route = setupStatus(st).route;
  assert.equal(route.via, 'mcp');
  assert.match(checkPrompt(st.SETUP, route), /pigeon_whoami.*pigeon_verify.*pigeon_wait/);
  st.T.unshift({ id: 'b-1234567890', created: NOW, state: 'home', verification: {
    v: 1, via: 'mcp', lead: 'claude', place: 'desktop', agent: 'codex' } });
  const body = String(verifyRow(st, setupStatus(st)).body);
  assert.match(body, /pigeon_read/);
  assert.match(body, /<details.*pigeon_verify/s);
});

test('只重接一个位置也使旧回执失效，换了指挥的接入位置不沿用历史', () => {
  const st = createMock(NOW);
  st.AGS = { list: [{ a: 'codex', added: { at: 1, changedAt: NOW }, places: [] }] };
  assert.equal(setupStatus(st).tried, false);
  st.AGS.list[0].added.changedAt = NOW - 65000;
  assert.equal(setupStatus(st).tried, true);
  st.SETUP.checked[0].place = 'desktop';
  assert.equal(setupStatus(st).tried, false);
});

test('没装的几家都给得出安装命令；npm 包名和 Windows 找命令用的一致，不认识的不编', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../plugin/scripts/lib/windows.mjs', import.meta.url), 'utf8');
  const st = createMock(NOW);
  for (const [bin, pkg, id = bin] of [['copilot', '@github/copilot'], ['gemini', '@google/gemini-cli'], ['opencode', 'opencode-ai'],
    ['cline', 'cline'], ['qwen', '@qwen-code/qwen-code'], ['kilo', '@kilocode/cli'],
    ['kimi', '@moonshot-ai/kimi-code'], ['qodercli', '@qoder-ai/qodercli', 'qoder'], ['codebuddy', '@tencent-ai/codebuddy-code']]) {
    assert.deepEqual(installOf(st, id), { bin, cmd: 'npm install -g ' + pkg });
    assert.ok(src.includes(`['${bin}', '${pkg}']`), bin);
  }
  assert.match(installOf(st, 'dsh').cmd, /@deepseek-ai\/dsh/);
  for (const a of ['windsurf', '']) assert.equal(installOf(st, a), null);
});
