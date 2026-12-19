import assert from 'node:assert/strict';
import test from 'node:test';
import { listen } from '../src/actions.js';
import { agentsFromWire, mapLive, mcpPresent } from '../src/backend/adapt.js';
import { acpSetupPlace, canLead, canReceiveAgent } from '../src/core/names.js';
import { targets } from '../src/core/route.js';
import { demoAgents } from '../src/data/agents-demo.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { setupChoices } from '../src/views/first-order.js';

globalThis.matchMedia = () => ({ matches: false });
globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
const { initConn } = await import('../src/views/conn.js');
const { addSheetHTML, cardActionsHTML, placesHTML } = await import('../src/views/agents.js');

const place = 'grok-acp';
const family = st => st.AGS.list.find(f => f.id === 'cursor');
const tick = () => new Promise(resolve => setImmediate(resolve));
function ui(t, s) {
  globalThis.document = { getElementById: () => null };
  t.after(() => { delete globalThis.document; });
  const warn = console.warn;
  t.mock.method(console, 'warn', (message, ...args) => {
    if (!String(message).startsWith('动作重名了：')) warn(message, ...args);
  });
  initConn(s);
  const listeners = {};
  listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
  return (action, data = {}, type = 'click', props = {}) => {
    const target = { dataset: { action, ...data }, closest: () => target, ...props };
    listeners[type]({ target });
  };
}

test('新版可用性从结构化状态读取，历史 MCP、模糊传输或原版可用状态不会变成 Grok 接收', () => {
  const wire = demoAgents(0, { fresh: true, grok: true });
  const raw = wire.agents.find(f => f.id === 'cursor');
  raw.detectedBy = ['换成任何语言都不影响检测'];
  raw.status[place].configured = true;
  let f = family({ AGS: agentsFromWire(wire) });
  assert.deepEqual(f.grokAcp, { available: true, enabled: false, setupSupported: true, detected: true, error: '' });
  assert.equal(acpSetupPlace(f), place);
  assert.equal(mcpPresent(f), false);
  assert.equal(canReceiveAgent('cursor', [], f), false);
  delete raw.status[place].available;
  f = family({ AGS: agentsFromWire(wire) });
  assert.equal(f.grokAcp.available, null);
  assert.equal(f.grokAcp.setupSupported, false);
  assert.equal(acpSetupPlace(f), '');
  raw.added = { places: ['acp'], acpProvider: 'grok-build' };
  raw.acp = { enabled: true, available: true, command: 'cursor-agent acp' };
  const mismatched = mapLive({ agents: wire });
  assert.equal(family(mismatched).grokAcp.enabled, true);
  assert.equal(family(mismatched).grokAcp.available, false);
  assert.equal(targets(mismatched).includes('cursor@local'), false);
  Object.assign(raw.acp, { provider: 'grok-build', command: 'grok agent stdio' });
  const active = mapLive({
    agents: wire,
    settings: { leads: [{ agent: 'cursor', loft: 'local', place }] },
    lofts: { lofts: [{ id: 'local' }, { id: 'remote-1' }] },
  });
  assert.deepEqual(family(active).grokAcp, { available: true, enabled: true, setupSupported: false, detected: true, error: '' });
  assert.equal(acpSetupPlace(family(active)), '');
  assert.deepEqual(targets(active).filter(x => x.startsWith('cursor@')), ['cursor@local']);
  assert.equal(canLead(active, 'cursor', 'local'), false);
  assert.deepEqual(active.leads, []);
  Object.assign(raw.acp, { available: false, error: '缓存登录缺失' });
  f = family({ AGS: agentsFromWire(wire) });
  assert.deepEqual(f.grokAcp, { available: false, enabled: true, setupSupported: false, detected: true, error: '缓存登录缺失' });
});

test('演示勾选新版后清除已选的 MCP 位置，只模拟新版 ACP 接收、自测与停用', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('演示不访问网络'));
  const mock = createMock(5000000, { fresh: true });
  mock.DEMO.grok = true;
  const s = createStore(mock, {}, { clock: () => 5000010 }), st = s.state;
  const fire = ui(t, s);
  s.reloadAgents();
  s.loadChanges();
  assert.deepEqual(setupChoices(st, false).find(x => x.id === 'cursor'), { a: 'cursor', id: 'cursor', place });
  fire('ag-setup', { id: 'cursor', place: 'config' });
  await tick();
  assert.deepEqual(st.ui.conn.add.places, ['config']);
  fire('ag-place', { id: place }, 'change', { checked: true });
  await tick();
  assert.deepEqual(st.ui.conn.add.places, [place]);
  assert.deepEqual(st.ui.conn.add.plan.files, []);
  assert.doesNotMatch(String(addSheetHTML()), /ag-send|ag-read|access-diff/);
  fire('ag-go');
  await tick();
  assert.equal(st.ui.conn.add.step, 'done');
  const f = family(st);
  assert.deepEqual(f.added.places, ['acp']);
  assert.deepEqual(f.grokAcp, { enabled: true, available: true, setupSupported: true, detected: true, error: '' });
  assert.equal(st.CHG.list.length, 0);
  assert.equal(mcpPresent(f), false);
  assert.equal(canLead(st, 'cursor', st.home), false);
  assert.equal(setupChoices(st, false).some(x => x.id === 'cursor'), false);
  assert.match(String(cardActionsHTML(f)), /data-action="ag-test" data-id="cursor" data-place="grok-acp"/);
  const probe = t.mock.method(s, 'testAgent');
  fire('ag-test', { id: 'cursor', place });
  await tick();
  assert.deepEqual(probe.mock.calls[0].arguments, ['cursor', [place]]);
  assert.equal(st.ui.conn.test['cursor:grok-acp'].protocolVersion, 1);
  assert.match(String(placesHTML(f)), /Grok Build ACP/);
  s.removeAgent({ agent: 'cursor', places: [place] });
  assert.equal(family(st).grokAcp.enabled, false);
  assert.equal(s.testAgent('cursor', [place]).ok, false);
  assert.equal(st.CHG.list.length, 0);
});

test('真实模式的确认只提交新版位置及同一份预览，MCP 计划即使来自接口也不能确认', async t => {
  const raw = demoAgents(0, { fresh: true, grok: true });
  const state = mapLive({ agents: raw });
  const sent = [];
  let poison = true;
  const token = 'a'.repeat(64);
  const plan = body => ({ ok: true, agent: body.agent, preview: token,
    files: poison ? [{ place: 'config', file: '~/.cursor/mcp.json', before: '', after: '{}' }] : [],
    manual: [{ id: place }] });
  const s = createStore(state, {}, { backend: () => ({
    planAgent: plan, addAgent: body => { sent.push(body); return { ok: true, agent: body.agent, results: [] }; },
  }) });
  const fire = ui(t, s);
  fire('ag-setup', { id: 'cursor', place });
  await tick();
  fire('ag-go');
  assert.deepEqual(sent, []);
  poison = false;
  fire('ag-retry');
  await tick();
  fire('ag-go');
  await tick();
  assert.deepEqual(sent, [{ agent: 'cursor', places: [place], preview: token }]);
});
