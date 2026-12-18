// 只用内存里的演示数据和接口样例，不挂载真实后端。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { mapLive, mcpPresent } from '../src/backend/adapt.js';
import { canLead, leadOptions } from '../src/core/names.js';
import { mentionsOf, taskCwd } from '../src/core/channels.js';
import { targets } from '../src/core/route.js';

const demo = () => createStore(createMock(0), {}, { clock: () => 1000 });
const chan = { members: [], paths: [{ dev: 'local', path: '/sample' }] };
const agent = 'minimax';

test('演示中 MiniMax 只在手动添加后接收新文本，不能当指挥、续聊或使用 MCP', () => {
  const s = demo(), st = s.state, k = agent + '@' + st.home;
  assert.equal(s.reloadAgents().list.find(f => f.a === agent).added, null);
  assert.ok(!targets(st).includes(k));
  const plan = s.planAgent({ agent });
  assert.deepEqual([plan.files, plan.manual], [[], []]);
  assert.ok(s.addAgent({ agent }).ok);
  const row = st.CONN[st.home].find(c => c.a === agent);
  assert.deepEqual([row.how, row.out, row.inn, row.singleTurn], [['cli'], 'nope', 'yes', true]);
  assert.equal(s.testAgent(agent).ok, false);
  assert.equal(s.toggleLead(agent).ok, false);
  assert.equal(canLead(st, agent, st.home), false);
  assert.ok(!leadOptions(st).includes(k));
  const pick = mentionsOf(st, chan, agent)[0];
  assert.ok(pick.fresh && pick.k === k);
  const send = x => s.chanSend({ targets: [x], text: '单次文本', chan }).results[0];
  const first = send(pick);
  assert.equal(first.result, 'flying');
  const session = first.task.to;
  s.loadTrail(first.task.id);
  assert.equal(st.TRAIL[first.task.id].steps.length, 0);
  assert.equal(s.retrySession(session), false);
  const second = send({ ...pick, session, fresh: false });
  assert.ok(second.fresh && second.task.to !== session);
  assert.equal(st.S.find(x => x.id === session).cwd, undefined);
  assert.equal(taskCwd(st, first.task), '/sample');
  assert.deepEqual(mentionsOf(st, { ...chan, members: [session] }, agent).map(m => m.fresh), [true]);
  s.removeAgent({ agent });
  assert.ok(!targets(st).includes(k));
});

test('真实接口样例中的错误配置和握手历史互不替代，MiniMax 只在本机可用', () => {
  const st = mapLive({
    lofts: { lofts: [{ id: 'local', sessions: [] }] }, settings: {},
    agents: { agents: [
      { id: agent, name: 'MiniMax', added: {}, detected: true, receive: 'text', login: 'expired', places: [] },
      { id: 'cursor', added: {}, places: [{ id: 'config', kind: 'json' }], seen: { at: 123 },
        status: { config: { present: true, configured: false } } },
    ] },
  }, 0);
  const [mm, cursor] = st.AGS.list;
  assert.equal(mm.login, 'expired');
  assert.equal(mcpPresent(cursor), false);
  assert.equal(cursor.seen.at, 123);
  assert.deepEqual(targets(st), ['minimax@local']);
  assert.deepEqual(leadOptions(st), []);
});

test('接入卡片分开显示配置、握手和入口自测，MiniMax 只展示登录与文本说明', async t => {
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  t.after(() => { delete globalThis.matchMedia; delete globalThis.document; delete globalThis.window; });
  const { initConn, mountConn } = await import('../src/views/conn.js');
  const s = demo(), st = s.state;
  initConn(s);
  s.reloadAgents();
  st.ui.conn.add = { agent, step: 'confirm', plan: s.planAgent({ agent }) };
  const { addSheetHTML } = await import('../src/views/agents.js');
  const sheet = String(addSheetHTML());
  assert.match(sheet, /文本交给 MiniMax/);
  assert.doesNotMatch(sheet, /ag-send|ag-place|会改这些文件/);
  st.ui.conn.add = null;
  s.addAgent({ agent });
  st.ui.conn.open = { ag: { minimax: true, codex: true, cursor: true }, setup: true };
  st.ui.conn.mp = st.home + ':minimax';
  st.ui.conn.test.cursor = { ok: true, tools: ['a'] };
  const cursor = st.AGS.list.find(f => f.a === 'cursor');
  Object.assign(cursor.places[0].st, { configured: false, disabled: true });
  // 捕获各区块输出，避免引入浏览器或网络依赖。
  const parts = {};
  globalThis.document = { createElement: () => ({ get content() { return { text: this.innerHTML }; } }) };
  const render = () => mountConn({ querySelector: key => ({ replaceWith: v => { parts[key] = v.text; } }) })();
  render();
  const cards = parts['[data-part="agents"]'];
  const card = a => cards.split('id="ag-' + a + '"')[1].split('</section>')[0];
  assert.match(card('minimax'), /已登录/);
  assert.match(card('minimax'), /mmx text chat/);
  assert.doesNotMatch(card('minimax'), /ag-test|ag-lead|ag-pref|toggle-lead|ag-panel|接着已有对话|conn-think/);
  assert.match(card('codex'), /已登录/);
  assert.match(card('codex'), /MCP 配置正确/);
  assert.match(card('cursor'), /已禁用/);
  assert.match(card('cursor'), /上次客户端握手/);
  assert.match(card('cursor'), /入口自测/);
  assert.doesNotMatch(card('cursor'), /MCP 配置正确/);
  st.AGS.list.find(f => f.a === agent).added = null;
  render();
  const mcp = parts['[data-part="setup"]'].split('<b>MCP 配置</b>')[1].split('</small>')[0];
  assert.match(mcp, /Codex/);
  assert.doesNotMatch(mcp, /MiniMax|Cursor/);
});
