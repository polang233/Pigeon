// 只用接口样例和内存演示，不启动客户端、网络服务或浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive, mcpPresent } from '../src/backend/adapt.js';
import { createMock } from '../src/data/mock.js';
import { demoAgents } from '../src/data/agents-demo.js';
import { createStore } from '../src/store.js';
import { by, canLead, canReceiveAgent, leadOptions, validLeads } from '../src/core/names.js';
import { checkRoute } from '../src/core/setup.js';
import { targets, takes } from '../src/core/route.js';
import { mentionsOf, targetsOf, taskCwd, taskChan, channelsOf, channelName } from '../src/core/channels.js';
import { setupChoices } from '../src/views/first-order.js';
import { accessOf } from '../src/core/destination.js';
import { editRecipient, recipientId, recipientsHTML } from '../src/views/channel-composer.js';
import { listen } from '../src/actions.js';

const agent = 'claude', cli = { agent, places: ['cli'] };
const family = st => st.AGS.list.find(f => f.a === agent);
const row = st => st.CONN[st.home].find(c => c.a === agent);
const demo = fresh => createStore(createMock(1000, { fresh }), {}, { clock: () => 2000 });
const chan = { members: ['s1', 's8'], paths: [{ dev: 'win', path: 'D:\\remote' }, { dev: 'mac', path: '/sample' }] };

function sample({ places = ['cli'], enabled = true, available = true, login = 'ok', source = 'cli', desktop = false, off = false } = {}) {
  const f = demoAgents(0).agents.find(x => x.id === agent);
  f.added = places && { places };
  f.claudeCode = { enabled, available, login, source };
  f.status.cli = f.status.plugin = { configured: true }; // 手动位置不能冒充 MCP
  f.status.desktop = { configured: desktop };
  f.seen = { at: 1, place: 'desktop' };
  const leads = [{ agent, place: 'cli' }, { agent, place: 'desktop' }, { agent }];
  return mapLive({ agents: { agents: [f] }, settings: { leads, devices: { off: { local: off ? [agent] : [] } } },
    setup: { checked: [] }, lofts: { lofts: [{ id: 'local' }, { id: 'win' }] } });
}

test('仅显式添加、可执行且登录成功的本机 CLI 能接收，手动位置不算 MCP 或指挥', () => {
  for (const args of [{ places: null }, { places: 'cli' }, { places: ['plugin'] }, { enabled: false },
    { available: false }, { available: 'yes' }, { login: 'loggedOut' }, { login: 'unknown' }, { login: 'invalid' }]) {
    const st = sample(args), f = family(st);
    assert.equal(canReceiveAgent(agent, [], f), false);
    assert.equal(mcpPresent(f), false);
    assert.deepEqual(mentionsOf(st, chan, agent), []);
    assert.ok(!targets(st).includes('claude@local'));
    if (!f.claudeCode.enabled) assert.equal(f.claudeCode.login, 'unknown');
  }
  for (const source of ['cli', 'desktop']) {
    const st = sample({ source }), c = row(st);
    assert.deepEqual(family(st).claudeCode, { enabled: true, available: true, login: 'ok', source });
    assert.deepEqual([c.inn, c.out, c.singleTurn, c.model, c.think, c.how], ['yes', 'nope', true, '', '', ['cli']]);
    assert.deepEqual(st.leads, []);
    assert.ok(!st.ALL_LEADS.some(l => l.place === 'cli'));
    assert.deepEqual(leadOptions(st), []);
    assert.equal(takes(st, 'claude@local'), true);
    assert.equal(takes(st, 'claude@win'), false);
  }
  assert.equal(takes(sample({ off: true }), 'claude@local'), false);
});

test('插件、桌面聊天 MCP 和单次文本接收互不授予权限，首单不派给自己', () => {
  const both = sample({ places: ['plugin', 'desktop', 'cli'], desktop: true });
  assert.deepEqual(checkRoute(both).leads, ['claude:desktop', 'claude']);
  assert.deepEqual(validLeads(both, [{ agent, dev: 'local', place: 'cli' }]), []);
  assert.deepEqual(checkRoute(both).receivers, []);
  const desktop = sample({ places: ['desktop'], desktop: true, login: 'loggedOut' });
  assert.deepEqual(checkRoute(desktop).leads, ['claude:desktop']);
  assert.deepEqual(row(desktop).how, ['mcp']);
  assert.equal(canLead(desktop, agent, desktop.home), true);
  assert.equal(row(desktop).inn, 'nope');
  const plugin = sample({ places: ['plugin', 'cli'], login: 'unknown' });
  assert.deepEqual(checkRoute(plugin).leads, ['claude']);
  assert.equal(row(plugin).inn, 'nope');
});

test('演示和全新安装都要用户明确添加 CLI，补接和停用保留原位置、偏好和指挥', t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('演示不得请求网络'));
  for (const fresh of [false, true]) {
    const s = demo(fresh), st = s.state, k = agent + '@' + st.home;
    assert.equal(takes(st, k), false);
    assert.ok(!targets(st).includes('claude@win'));
    s.reloadAgents();
    assert.equal(family(st).claudeCode.login, 'unknown');
    assert.ok(!s.planAgent({ agent }).manual.some(m => m.id === 'cli'));
    const plan = s.planAgent(cli);
    assert.deepEqual(plan.files, []);
    assert.deepEqual(plan.manual.map(m => [m.id, m.commands]), [['cli', []]]);
    s.addAgent({ agent, places: ['desktop'], send: 'yes', read: 'masked' });
    s.loadChanges();
    const leads = structuredClone(st.leads), count = st.CHG.list.length;
    s.addAgent({ ...cli, send: 'no', read: 'off' });
    assert.equal(takes(st, k), true);
    assert.equal(s.toggleLead(agent, st.home, 'cli').ok, false);
    s.removeAgent(cli);
    assert.equal(takes(st, k), false);
    assert.deepEqual(family(st).added.places, ['plugin', 'desktop']);
    assert.deepEqual(family(st).prefs, { send: 'yes', read: 'masked' });
    assert.equal(mcpPresent(family(st)), true);
    assert.deepEqual(st.leads, leads);
    assert.equal(st.CHG.list.length, count);
    s.removeAgent({ agent });
    s.addAgent(cli);
    assert.equal(canLead(st, agent, st.home), false);
    assert.equal(s.toggleLead(agent).ok, false);
    s.addAgent({ agent, places: ['desktop'] });
    assert.equal(s.toggleLead(agent).ok, true);
    assert.ok(checkRoute(st).leads.includes('claude:desktop'));
    s.removeAgent({ agent, places: ['desktop'] });
    assert.equal(canLead(st, agent, st.home), false);
    assert.equal(takes(st, k), true);
    assert.ok(!st.leads.some(l => l.agent === agent));
  }
});

test('频道、快速派活和重发只开本机新一轮，停用后保留草稿且不转给别家', () => {
  const s = demo(false), st = s.state, k = 'claude@mac';
  const channel = { ...chan, lead: 's1' };
  assert.deepEqual(targetsOf(st, channel, []), []);
  assert.equal(s.qDo(st.Q.findIndex(q => q.kind === 'cross'), true).fly, undefined);
  assert.equal(st.T.find(t => t.id === 't-3a07').reason, 'no_target');
  s.addAgent(cli);
  const picks = mentionsOf(st, channel, agent);
  assert.deepEqual(picks.map(x => [x.k, x.session, x.fresh]), [[k, '', true]]);
  const stale = { ...picks[0], session: 's1', fresh: false };
  assert.equal(targetsOf(st, channel, [stale])[0].session, '');
  assert.equal(targetsOf(st, channel, [])[0].session, '');
  const send = pick => s.chanSend({ targets: [pick], text: '只处理这句话', chan: channel }).results[0];
  assert.equal(send({ agent, dev: 'win' }).result, 'no_target');
  const first = send(stale);
  assert.equal(first.result, 'flying');
  assert.deepEqual([first.task.access, taskCwd(st, first.task)], ['read', '/sample'], '频道有目录时默认只读');
  const plain = send({ ...picks[0], access: 'text' });
  assert.deepEqual([plain.task.access, taskCwd(st, plain.task), by(st, plain.task.to).cwd], [undefined, '', undefined]);
  assert.equal(taskChan(st, first.task), 'p:sample');
  assert.equal(channelsOf(st).find(c => c.tasks.includes(first.task.id)).name, 'sample');
  assert.equal(channelName({key:'remote',name:'Remote',paths:[]}, 'local'), 'Remote');
  assert.equal(channelName({key:'a',name:'../untrusted'}, 'local'), '');
  s.loadTrail(first.task.id);
  assert.deepEqual(st.TRAIL[first.task.id].steps, []);
  assert.equal(s.retrySession(first.task.to), false);
  s.stopTask(first.task.id);
  const retry = s.retryTask(first.task.id);
  assert.deepEqual([retry.task.access, taskCwd(st, retry.task)], ['read', '/sample']);
  assert.equal(taskChan(st, retry.task), 'p:sample');
  s.compose({ target: k, mode: 'msg', session: 's1' });
  assert.equal(st.ui.hud.session, '');
  s.pickModel('old');
  s.pickThink('high');
  assert.deepEqual(s.pickOf(k), { m: '', t: '' });
  assert.equal(s.setConnModel(st.home, agent, 'old'), null);
  s.setDraft('快速派活');
  const quick = s.send();
  const ids = [first, retry, quick].map(x => x.task.to);
  assert.equal(new Set(['s1', ...ids]).size, 4);
  for (const id of ids) {
    const to = by(st, id);
    assert.deepEqual([to.agent, to.dev, to.model, to.think, to.cwd], [agent, st.home, '', '', id === quick.task.to ? undefined : '/sample']);
  }
  s.togglePause();
  const queued = send(stale);
  s.setTarget(k);
  s.setDraft('保留草稿');
  s.removeAgent(cli);
  assert.equal(s.togglePause().sent, 0);
  assert.equal(queued.task.reason, 'no_target');
  assert.equal(s.target(), k);
  assert.equal(s.send().result, 'no_target');
  assert.equal(st.ui.hud.draft, '保留草稿');
  assert.equal(s.retryTask(first.task.id).result, 'no_target');
  assert.equal(send(stale).result, 'no_target');
});

test('从首单入口启用接收只提交 cli，缺少命令、未登录和已登录给出不同操作', async t => {
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  t.after(() => { delete globalThis.matchMedia; delete globalThis.window; });
  const { initAgents, addSheetHTML, placesHTML, defaultPlaces } = await import('../src/views/agents.js');
  const s = demo(true), st = s.state;
  s.reloadAgents();
  s.addAgent({ agent: 'codex', places: ['config'] });
  s.toggleLead('codex');
  assert.ok(setupChoices(st, false).some(x => x.id === agent && x.place === 'cli'));
  assert.deepEqual(defaultPlaces(family(st), 'receiver'), ['cli']);
  assert.deepEqual(defaultPlaces(family(st)), ['plugin']);
  const add = t.mock.method(s, 'addAgent');
  initAgents(s);
  const events = {};
  listen({ addEventListener: (name, fn) => { events[name] = fn; } });
  const fire = async action => {
    const target = { dataset: { action, id: agent, place: 'cli' }, closest: () => target };
    events.click({ target });
    await new Promise(resolve => setImmediate(resolve));
  };
  await fire('ag-setup');
  const sheet = String(addSheetHTML());
  assert.match(sheet, /data-id="cli" checked/);
  assert.doesNotMatch(sheet, /ag-send|ag-read|access-diff|plugin install|claude auth login/);
  await fire('ag-go');
  assert.deepEqual(add.mock.calls[0].arguments, [cli]);
  assert.ok(checkRoute(st).receivers.includes(agent));
  const rows = () => String(placesHTML(family(st)));
  assert.match(rows(), /ag-claude-off/);
  assert.doesNotMatch(rows(), /claude auth login/);
  family(st).claudeCode.login = 'loggedOut';
  assert.match(rows(), /claude auth login/);
  family(st).claudeCode.login = 'unknown';
  assert.doesNotMatch(rows(), /claude auth login|ag-claude-login/);
  const cliInfo = family(st).claudeCode;
  cliInfo.login = 'loggedOut';
  cliInfo.source = 'desktop';
  assert.doesNotMatch(rows(), /claude auth login|ag-claude-login/);
  const login = t.mock.fn(async () => ({ ok:false, code:'cancelled' }));
  globalThis.window.webkit = { messageHandlers:{ pigeonClaudeLogin:{ postMessage:login } } };
  await fire('ag-claude-login');
  assert.equal(login.mock.callCount(), 0);
  st.mode = 'live';
  assert.match(rows(), /data-action="ag-claude-login"/);
  assert.doesNotMatch(rows(), /claude auth login/);
  await fire('ag-claude-login');
  assert.deepEqual(login.mock.calls[0].arguments,['login']);
  assert.equal(st.ui.conn.claudeLogin,false);
  cliInfo.login = 'unknown';
  await fire('ag-claude-login');
  assert.equal(login.mock.callCount(),1);
  cliInfo.available = false;
  assert.doesNotMatch(rows(), /claude auth login|ag-claude-login/);
  assert.match(rows(), /ag-claude-off/);
});

test('应用频道请求丢弃旧会话和历史模型，刷新登录状态后拒绝失效目标', async t => {
  const { connectLive } = await import('../src/backend/live.js');
  const f = demoAgents(0).agents.find(x => x.id === agent);
  f.added = { places: ['cli'] };
  f.claudeCode = { enabled: true, available: true, login: 'ok', source: 'desktop' };
  const lofts = { lofts: [{ id: 'local' }, { id: 'win' }] };
  const responses = {
    '/api/lofts': lofts, '/api/agents': { agents: [f] },
    '/api/settings': { dispatch: { seeded: 99 }, devices: { models: { 'claude@local': { model: 'old', effort: 'high' } } } },
    '/api/send': { ok: true, band: 'b-example', state: 'flying' },
  };
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    if (opts.method === 'POST') posts.push([path, JSON.parse(opts.body)]);
    return { ok: true, json: async () => responses[path] || {} };
  });
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  t.after(() => { delete globalThis.document; delete globalThis.EventSource; });
  const { data, backend } = await connectLive(lofts);
  const s = createStore(data, {}, { backend });
  const local = { agent, dev: 'local', session: 'old' };
  const request = { targets: [local, { ...local, dev: 'win' }], text: '本机测试', chan: { key: 'remote', name: 'remote', paths: [chan.paths[0]] } };
  await s.compose({ target: 'claude@local' });
  assert.equal(s.state.ui.chan.id, 'p:');
  assert.deepEqual(s.picksOf().map(m => [m.k, m.fresh]), [['claude@local', true]]);
  assert.equal(posts.length, 0);
  await assert.rejects(s.compose({ target: 'claude@win' }));
  await assert.rejects(s.compose({ target: 'claude@local', mode: 'msg', session: 'old' }));
  const sent = await s.chanSend(request);
  assert.deepEqual(sent.results.map(x => x.result), ['flying', 'skip']);
  assert.deepEqual(posts, [['/api/send', { to: { agent, loft: 'local', session: '' }, text: request.text, channel: 'remote', why: { reason: '你在频道里派的' } }]]);
  f.claudeCode.login = 'loggedOut';
  await s.reloadAgents();
  await assert.rejects(s.compose({ target: 'claude@local' }));
  await assert.rejects(s.chanSend(request));
  assert.equal(posts.length, 1);
});

test('有目录默认只读，可改要在收件人旁边选，换目录后回到只读，没有目录只发文字', () => {
  const s = demo(false), st = s.state;
  s.addAgent(cli);
  const one = { ...chan, lead: 's1' }, two = { ...one, paths: [...chan.paths, { dev: 'mac', path: '/other' }] }, none = { ...one, paths: [] };
  const pick = ch => mentionsOf(st, ch, agent)[0];
  assert.equal(accessOf(st, one, pick(one)), 'read');
  assert.equal(accessOf(st, none, pick(none)), 'text');
  assert.doesNotMatch(String(recipientsHTML(st, none, [pick(none)], false)), /chan-access/);
  const edit = (ch, list, action, value) => editRecipient(st, ch, list, 0, action, value);
  const changed = edit(one, [pick(one)], 'chan-access', 'edit');
  assert.equal(accessOf(st, one, changed[0]), 'edit');
  assert.match(String(recipientsHTML(st, one, changed, false)), /class="can-edit"[^]*value="edit" selected/);
  for (const bad of ['bypass', '', 'workspace-write']) assert.equal(edit(one, [pick(one)], 'chan-access', bad), null);
  const codex = mentionsOf(st, one, 'codex').find(m => m.fresh);
  assert.equal(edit(one, [codex], 'chan-access', 'edit'), null);
  // 多个目录先选目录，换一个就不再是可改
  assert.equal(s.chanSend({ targets: [pick(two)], text: '看一下', chan: two }).results[0].result, 'no_target');
  const ids = JSON.parse(JSON.stringify(['/sample', '/other'])).map(p => JSON.stringify(['mac', p, '']));
  const chosen = edit(two, edit(two, [pick(two)], 'chan-destination', ids[0]), 'chan-access', 'edit');
  assert.equal(accessOf(st, two, chosen[0]), 'edit');
  assert.equal(accessOf(st, two, edit(two, chosen, 'chan-destination', ids[1])[0]), 'read');
  const text = edit(two, chosen, 'chan-access', 'text');
  assert.equal(accessOf(st, two, text[0]), 'text');
  assert.equal(s.chanSend({ targets: text, text: '只看这句', chan: two }).results[0].result, 'flying');
  assert.notEqual(recipientId(edit(two, text, 'chan-access', 'read')[0]), '');
  const done = s.chanSend({ targets: changed, text: '改一下', chan: one }).results[0].task;
  assert.deepEqual([done.access, taskCwd(st, done)], ['edit', '/sample']);
  assert.equal(done.state, 'asking');
  const approval = st.Q.find(q => q.band === done.id);
  assert.deepEqual([approval.kind, approval.project], ['edit', '/sample']);
  s.qDo(approval.id, true);
  assert.equal(done.state, 'flying');
  assert.equal(accessOf(st, one, targetsOf(st, one, [])[0]), 'read', '上一次的选择不沿用');
});

test('别的 agent 想让 Claude 改文件，演示里总要排队，写明目录，没有以后直接放行', () => {
  const s = demo(false), st = s.state;
  assert.equal(s.incoming('edit').asked, true);
  assert.match(s.qDo(st.Q.at(-1).id, true).msg, /接不了活|unavailable/);
  assert.equal(st.T[0].reason, 'no_target');
  s.addAgent(cli);
  assert.equal(s.incoming('edit').asked, true);
  const q = st.Q.at(-1);
  assert.deepEqual([q.kind, q.project], ['edit', '/Users/demo/Code/pigeon']);
  assert.deepEqual(s.qAuto(q.id).fly, undefined);
  assert.ok(st.Q.includes(q));
  s.qDo(q.id, true);
  assert.deepEqual([st.T[0].access, st.T[0].state, taskCwd(st, st.T[0])], ['edit', 'flying', q.project]);
});

test('应用频道把目录和权限交给接口，交回后可以续聊，换过接入就作废', async t => {
  const { connectLive } = await import('../src/backend/live.js');
  const f = demoAgents(0).agents.find(x => x.id === agent), band = 'b-123456789a', cwd = '/projects/shop';
  f.added = { at: 50, places: ['cli'] };
  f.claudeCode = { enabled: true, available: true, login: 'ok', source: 'cli' };
  const lofts = { lofts: [{ id: 'local' }] }, note = { band, chain: band, kind: 'new', state: 'home', access: 'edit', created: 100, updated: 120,
    from: { agent: 'you', loft: 'local' }, to: { agent, loft: 'local', session: band, acpResume: true, cwd }, preview: '看项目', answer_preview: '好' };
  const settings = { dispatch: { seeded: 99 }, agents: { claude: { added: { at: 50, places: ['cli'] } } } };
  const responses = { '/api/lofts': lofts, '/api/agents': { agents: [f] }, '/api/settings': settings, '/api/notes': { notes: [note] },
    '/api/send': { ok: true, band: 'b-3333333333', state: 'flying' } };
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    if (opts.method === 'POST') posts.push(JSON.parse(opts.body));
    return { ok: true, json: async () => responses[path] || {} };
  });
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  t.after(() => { delete globalThis.document; delete globalThis.EventSource; });
  const { data, backend } = await connectLive(lofts);
  const s = createStore(data, {}, { backend }), st = s.state, ch = channelsOf(st).find(c => c.key === 'shop');
  assert.equal(st.T[0].access, 'edit');
  const [resume, fresh] = mentionsOf(st, ch, agent);
  assert.deepEqual([resume.session, resume.acpResume, resume.fresh, fresh.fresh], [band, true, false, true]);
  assert.equal(accessOf(st, ch, resume), 'read', '上一轮可改，这一轮仍默认只读');
  const html = String(recipientsHTML(st, ch, [resume], false));
  assert.match(html, /chan-access/);
  assert.doesNotMatch(html, /value="text"/);
  const send = target => s.chanSend({ targets: [target], text: '继续', chan: ch });
  const why = { reason: '你在频道里派的' };
  await send(resume);
  await send(editRecipient(st, ch, [resume], 0, 'chan-access', 'edit')[0]);
  await send(fresh);
  await send({ ...fresh, access: 'text' });
  assert.deepEqual(posts, [
    { to: { loft: 'local', agent, session: band }, text: '继续', sandbox: 'read-only', why },
    { to: { loft: 'local', agent, session: band }, text: '继续', sandbox: 'workspace-write', why },
    { to: { loft: 'local', agent, session: '' }, text: '继续', channel: 'shop', cwd, sandbox: 'read-only', why },
    { to: { loft: 'local', agent, session: '' }, text: '继续', channel: 'shop', why },
  ]);
  f.added = { at: 50, changedAt: 200, places: ['cli'] };
  await s.reloadAgents();
  assert.equal((await send(resume)).results[0].result, 'no_target');
  assert.equal(posts.length, 4);
});
