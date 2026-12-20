// 只用内存台账和模拟接口。测试不启动 CLI，也不访问本机服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive, mcpPresent } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { canLead, canReceiveAgent, by, keyOf } from '../src/core/names.js';
import { mentionsOf, targetsOf, singleTurn, taskCwd } from '../src/core/channels.js';
import { takes, targets } from '../src/core/route.js';
import { demoAgents } from '../src/data/agents-demo.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { listen } from '../src/actions.js';

const ids = ['cursor', 'gemini', 'copilot', 'opencode'];
const chan = { members: [], paths: [{ dev: 'win', path: 'D:\\sample' }, { dev: 'local', path: '/sample' }] };
const family = (st, id) => st.AGS.list.find(f => f.id === id);
const row = (st, id) => st.CONN[st.home].find(c => c.a === id);
const demo = () => createStore(createMock(0), {}, { clock: () => 1000 });
function wire(id, { places = ['acp'], enabled = true, available = true, mcp = false } = {}) {
  const f = demoAgents(0).agents.find(x => x.id === id);
  f.added = places && { places };
  Object.assign(f.acp, { enabled, available });
  f.status.acp = { configured: true }; // 手动接收位置不能算 MCP
  if (f.status.config) f.status.config = { present: true, configured: mcp };
  return f;
}

test('ACP 四家只认显式接收位置和独立的命令检测，不能由 MCP 或历史握手推断', () => {
  const agents = ids.map(id => wire(id));
  const st = mapLive({ agents: { agents }, settings: { leads: ids.map(agent => ({ agent })) } });
  assert.deepEqual(targets(st), ids.map(a => a + '@local'));
  assert.deepEqual(st.leads, []);
  assert.deepEqual(st.AGS.list.map(f => f.acp.command), ['cursor-agent acp', 'gemini --acp', 'copilot --acp --stdio', 'opencode acp']);
  for (const id of ids) {
    const f = family(st, id), c = row(st, id);
    assert.equal(f.login, 'unknown');
    assert.equal(mcpPresent(f), false);
    assert.equal(canLead(st, id, st.home), false);
    assert.deepEqual([c.how, c.inn, c.out, c.singleTurn], [['acp'], 'yes', 'nope', true]);
  }
  for (const opts of [{ places: null }, { places: ['config'] }, { places: 'acp' }, { enabled: false }, { available: false }]) {
    const x = mapLive({ agents: { agents: [wire('cursor', { ...opts, mcp: true })] } });
    assert.equal(canReceiveAgent('cursor', [], family(x, 'cursor')), false);
    assert.deepEqual(mentionsOf(x, chan), []);
    assert.equal(canLead(x, 'cursor', x.home), opts.places !== null);
    assert.deepEqual(targets(x), []);
  }
  const both = mapLive({ agents: { agents: [wire('gemini', { places: ['config', 'acp'], mcp: true })] } });
  assert.equal(canLead(both, 'gemini', 'local'), true);
  assert.equal(takes(both, 'gemini@local'), true);
  assert.deepEqual(row(both, 'gemini').how, ['mcp', 'acp']);
  const disabled = mapLive({ agents: { agents }, settings: { devices: { off: { local: ids } } } });
  assert.deepEqual(mentionsOf(disabled, chan), []);
});

test('演示只改内存，补加和停用 ACP 都保留 MCP 配置、偏好和指挥身份', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('演示不能发请求'));
  const s = demo(), st = s.state;
  s.reloadAgents();
  s.removeAgent({ agent: 'cursor' });
  s.addAgent({ agent: 'cursor', send: 'yes' });
  assert.deepEqual(family(st, 'cursor').added.places, ['config']);
  assert.equal(s.toggleLead('cursor').ok, true);
  assert.deepEqual(targetsOf(st, { ...chan, lead: 's4' }, []), []);
  assert.deepEqual(mentionsOf(st, chan, 'cursor'), []);
  s.loadChanges();
  const before = st.CHG.list.length;
  s.addAgent({ agent: 'cursor', places: ['acp'], send: 'no' });
  assert.deepEqual(family(st, 'cursor').added.places, ['config', 'acp']);
  assert.equal(family(st, 'cursor').prefs.send, 'yes');
  assert.equal(s.testAgent('cursor', ['acp']).protocolVersion, 1);
  assert.ok(s.testAgent('cursor').tools.length);
  assert.equal(mentionsOf(st, chan, 'cursor').length, 1);
  s.removeAgent({ agent: 'cursor', places: ['acp'] });
  assert.equal(s.testAgent('cursor', ['acp']).ok, false);
  assert.equal(canLead(st, 'cursor', st.home), true);
  assert.ok(st.leads.some(x => x.agent === 'cursor'));
  assert.equal(takes(st, 'cursor@' + st.home), false);
  assert.equal(st.CHG.list.length, before);
  s.addAgent({ agent: 'copilot', places: ['acp', 'config'] });
  assert.equal(family(st, 'copilot').detected, true);
  assert.equal(row(st, 'copilot').inn, 'nope');
  assert.equal(row(st, 'copilot').out, 'yes');
  assert.equal(s.testAgent('copilot', ['acp']).ok, false);
  assert.equal(fetch.mock.callCount(), 0);
});

test('演示中 ACP 仅新开本机项目会话，旧草稿、快速派活和重发都不续聊', () => {
  const s = demo(), st = s.state, agent = 'opencode', dev = st.home;
  const p = s.planAgent({ agent });
  assert.deepEqual(p.files, []);
  assert.deepEqual(p.manual[0].commands, ['opencode acp']);
  s.addAgent({ agent, places: ['acp'] });
  const channel = { members: [], paths: [...chan.paths, { dev, path: '/demo' }] };
  const [m] = mentionsOf(st, channel, agent);
  assert.ok(m.fresh && m.sub.includes('ACP'));
  assert.equal(s.setConnModel(dev, agent, 'old'), null);
  assert.equal(s.setConnThink(dev, agent, 'high'), null);
  const first = s.chanSend({ targets: [m], text: '读项目', chan: channel }).results[0];
  const old = by(st, first.task.to);
  assert.equal(old.cwd, '/demo');
  assert.equal(s.retrySession(old.id), false);
  channel.members.push(old.id);
  const stale = { ...m, fresh: false, session: old.id };
  assert.deepEqual(mentionsOf(st, channel, agent).map(x => x.session), ['']);
  assert.equal(targetsOf(st, channel, [stale])[0].session, '');
  assert.equal(targetsOf(st, { ...channel, lead: old.id }, [])[0].session, '');
  const second = s.chanSend({ targets: [stale], chan: channel, text: '再读一次' }).results[0];
  const retry = s.retryTask(first.task.id);
  assert.equal(taskCwd(st, retry.task), '/demo');
  s.compose({ target: keyOf(old), mode: 'msg', session: old.id });
  s.setDraft('快速派活');
  const quick = s.send();
  assert.equal(new Set([old.id, second.task.to, retry.task.to, quick.task.to]).size, 4);
  assert.deepEqual(s.pickOf(m.k), { m: '', t: '' });
  s.removeAgent({ agent });
  assert.ok(singleTurn(st, old));
  assert.equal(s.chanSend({ targets: [m], text: '已移除' }).results[0].result, 'no_target');
});

test('暂停期间停用 ACP，恢复后不发送，旧目标也不会被换成别家', () => {
  const s = demo(), st = s.state, agent = 'gemini', places = ['acp'];
  s.addAgent({ agent, places });
  const [m] = mentionsOf(st, chan, agent);
  s.togglePause();
  const result = s.chanSend({ targets: [m], text: '等恢复再做', chan }).results[0];
  assert.equal(result.result, 'paused');
  assert.equal(by(st, result.task.to).cwd, undefined, '频道没有本机路径时不用别的设备的目录');
  s.setTarget(m.k);
  s.removeAgent({ agent, places });
  assert.equal(s.togglePause().sent, 0);
  assert.equal(result.task.reason, 'no_target');
  assert.equal(s.target(), m.k);
  assert.equal(takes(st, s.target()), false);
});

test('OpenCode 接入详情独立控制续聊，自测只报告握手，演示不冒充本机结果', async t => {
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  t.after(() => { delete globalThis.matchMedia; delete globalThis.window; });
  const { initAgents, placesHTML } = await import('../src/views/agents.js');
  const agent = 'opencode', s = demo(), st = s.state;
  s.addAgent({ agent, places: ['acp'] });
  initAgents(s);
  const events = {};
  listen({ addEventListener: (name, fn) => { events[name] = fn; } });
  const probe = async result => {
    s.testAgent = async (id, places) => {
      assert.deepEqual([id, places], [agent, ['acp']]);
      return result;
    };
    const target = { dataset: { action: 'ag-test', id: agent, place: 'acp' }, closest: () => target };
    events.click({ target });
    await new Promise(resolve => setImmediate(resolve));
    return String(placesHTML(family(st, agent)));
  };
  const ok = { ok: true, agent, protocolVersion: 1, singleTurn: true };
  const declared = { ...ok, agentCapabilities: { loadSession: true } };
  const simulated = await probe(declared);
  assert.match(simulated, /模拟 ACP 握手成功/);
  assert.doesNotMatch(simulated, /session\/load|ag-opencode-resume/);
  st.mode = 'live';
  const calls = [];
  s.setServer = (path, value) => calls.push([path, value]);
  const toggle = on => {
    const target = { dataset: { action: 'ag-opencode-resume', on: String(on) }, closest: () => target };
    events.click({ target });
  };
  const render = () => String(placesHTML(family(st, agent)));
  assert.match(render(), /aria-checked="false"[^>]+ag-opencode-resume/);
  assert.match(render(), /仅限本机同一项目.*加载仍可能失败.*绝不另开/);
  assert.doesNotMatch(String(placesHTML(family(st, 'cursor'))), /ag-opencode-resume/);
  row(st, agent).on = false;
  toggle(false);
  assert.equal(calls.length, 0);
  row(st, agent).on = true;
  toggle(false);
  st.SRV = { agents: { opencode: { resume: true } } };
  assert.match(render(), /aria-checked="true"[^>]+ag-opencode-resume/);
  toggle(true);
  family(st, agent).acp.enabled = false;
  assert.doesNotMatch(render(), /ag-opencode-resume/);
  toggle(true);
  assert.deepEqual(calls, [true, false].map(v => [['agents', 'opencode', 'resume'], v]));
  family(st, agent).acp.enabled = true;
  for (const [result, expected] of [
    [declared, /agent 声明支持加载会话/],
    [{ ...ok, agentCapabilities: { loadSession: false } }, /agent 未声明支持加载会话/],
    [ok, /加载会话能力未知/],
    [{ ...ok, agentCapabilities: { loadSession: 'true' } }, /加载会话能力未知/],
  ]) {
    const rows = await probe(result);
    assert.match(rows, expected);
    assert.match(rows, /未尝试加载对话/);
    assert.doesNotMatch(rows, /仅支持 ACP 单轮|不能续聊/);
    assert.equal(row(st, agent).singleTurn, true);
  }
  const failed = await probe({ ...declared, ok: false, error: '握手超时' });
  assert.match(failed, /握手超时/);
  assert.doesNotMatch(failed, /握手成功|session\/load/);
});

test('应用请求中 ACP 自测只发握手参数，频道不传旧会话、远程路径或模型选项', async t => {
  const posts = [], agent = 'gemini', lofts = { lofts: [{ id: 'local' }, { id: 'win' }] };
  const agents = [wire(agent, { places: ['acp', 'config'], mcp: true }), wire('cursor', { available: false })];
  const routes = { '/api/lofts': lofts, '/api/agents': { agents }, '/api/settings': { dispatch: { seeded: 99 } },
    '/api/agents/test': { ok: true, agent, protocolVersion: 1, agentCapabilities: { loadSession: true }, singleTurn: true },
    '/api/send': { ok: true, band: 'b-demo', state: 'flying' } };
  t.mock.method(globalThis, 'fetch', async (path, o) => {
    if (o.method === 'POST') posts.push([path, JSON.parse(o.body)]);
    return { ok: true, json: async () => routes[path] || {} };
  });
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const { document, EventSource } = globalThis;
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  t.after(() => Object.assign(globalThis, { document, EventSource }));
  const { data, backend } = await connectLive(lofts);
  const s = createStore(data, {}, { backend });
  await s.testAgent(agent);
  assert.deepEqual(await s.testAgent(agent, ['acp']), routes['/api/agents/test']);
  assert.deepEqual(posts, [['/api/agents/test', { agent }], ['/api/agents/test', { agent, places: ['acp'] }]]);
  Object.assign(row(s.state, agent), { model: 'old', think: 'high' });
  const local = { agent, dev: 'local', session: 'old' };
  const result = await s.chanSend({ targets: [local, { ...local, dev: 'win' }, { ...local, agent: 'cursor' }], text: '测试', chan });
  assert.deepEqual(result.results.map(x => x.result), ['flying', 'skip', 'skip']);
  assert.deepEqual(posts.slice(2), [['/api/send', { to: { loft: 'local', agent, session: '' }, text: '测试', cwd: '/sample', why: { reason: '你在频道里派的' } }]]);
  agents[0].acp.available = false;
  await s.reloadAgents();
  await assert.rejects(s.chanSend({ targets: [local], text: '不会发出', chan }));
  assert.equal(posts.length, 3);
});
