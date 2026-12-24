import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { connectLive } from '../src/backend/live.js';
import { channelsOf, mentionsOf, taskChan } from '../src/core/channels.js';
import { destination } from '../src/core/destination.js';
import { editRecipient, recipientId, recipientsHTML } from '../src/views/channel-composer.js';
import liveCase from './live-case.mjs';

test('演示 SSH 走添加设备、原频道收件人、放行、回信补取和停止', async t => {
  let now = Date.now();
  const store = createStore(createMock(now), {}, { clock: () => now });
  const st = store.state;
  store.openSheet();
  const before = { document: globalThis.document, window: globalThis.window, matchMedia: globalThis.matchMedia };
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  globalThis.document = { querySelector: () => null, createElement: () => ({ get content() { return { text: this.innerHTML }; } }) };
  globalThis.matchMedia = () => ({ matches: false });
  t.after(() => Object.assign(globalThis, before));
  const { initConn, mountConn } = await import('../src/views/conn.js');
  const { initTasks, mountTasks } = await import('../src/views/tasks.js');
  initConn(store);
  initTasks(store);
  const parts = {};
  const render = name => {
    mountConn({ querySelector: key => ({ replaceWith: v => { parts[key] = v.text; } }) })();
    return parts[`[data-part="${name}"]`];
  };
  assert.match(render('sheet'), /data-link="ssh"/);
  store.sheetSet({ step: 2, link: 'ssh', host: 'user@demo', alias: '测试电脑' });
  assert.match(render('sheet'), /data-f="host"/);
  assert.doesNotMatch(render('sheet'), /role="alert"/);
  store.sheetSet({ err: '无法通过 SSH 连接 user@demo。' });
  assert.match(render('sheet'), /role="alert">无法通过 SSH 连接 user@demo。/);
  store.sheetSet({ err: '' });
  assert.doesNotMatch(render('sheet'), /data-action="sheet-app"|name="band"/);
  assert.equal(store.addDevice(), '测试电脑');
  const peer = Object.keys(st.DEV).find(d => st.DEV[d].link === 'ssh');
  assert.match(render('devs'), /测试电脑[\s\S]*data-action="ssh-check"[\s\S]*Copilot/);
  store.toggleConnDev(st.home, true);
  assert.match(render('devs'), /id="ssh-receive"/);
  store.setSSHReceive('ask');
  assert.equal(st.SRV.remote.accept, 'ask');
  assert.ok(store.checkSSH(peer));

  const chan = channelsOf(st).find(c => c.id === 'p:pigeon') || channelsOf(st).find(c => c.key && !c.conv);
  assert.ok(chan);
  const list = mentionsOf(st, chan).filter(m => m.dev === peer);
  assert.deepEqual(list.map(m => m.agent), ['copilot', 'dsh']);
  // 远程的收件人不能带“本机单次”一类说明
  assert.deepEqual([...new Set(list.map(m => m.sub))], ['新开对话']);
  const [pick] = editRecipient(st, chan, [], 0, 'chan-agent', recipientId(list[0]));
  assert.match(String(recipientsHTML(st, chan, [pick], false)), /Copilot[\s\S]*测试电脑/);

  const send = () => store.chanSend({ targets: [pick], text: '核对文案', chan }).results[0].task;
  const queued = send();
  assert.equal(queued.state, 'asking');
  assert.equal(taskChan(st, queued), chan.id);
  store.qDo(st.Q.find(q => q.band === queued.id).id, true);
  assert.equal(queued.state, 'delivered');
  assert.ok(queued.doing);
  now += 4000;
  store.expire(now);
  assert.equal(queued.state, 'lost');
  store.openTask(queued.id);
  mountTasks({ querySelector: key => ({ replaceWith: v => { parts[key] = v.text; } }) })();
  const drawer = parts['[data-part="drawer"]'];
  assert.match(drawer, /data-action="recover-task"/);
  assert.match(drawer, /data-action="stop-task"/);
  assert.doesNotMatch(drawer, /data-action="retry-task"|<span class="mono">/);
  assert.equal(store.recoverTask(queued.id), 'home');
  assert.ok(st.FULL[queued.id].answer);
  assert.equal(taskChan(st, queued), chan.id);

  const next = send();
  store.qDo(st.Q.find(q => q.band === next.id).id, true);
  store.stopTask(next.id);
  now += 4000;
  store.expire(now);
  assert.equal(next.state, 'stopped');
  assert.ok(mentionsOf(st, chan).filter(m => m.dev === peer).every(m => m.fresh));
  assert.equal(store.removeDevice(peer), '测试电脑');
  assert.equal(mentionsOf(st, chan).some(m => m.dev === peer), false);
  assert.ok(st.T.includes(queued));
});

test('空工作区接入 SSH 后可直接在未分组频道派活', () => {
  const store = createStore(createMock(Date.now(), { fresh: true }));
  store.openSheet();
  store.sheetSet({ link: 'ssh', step: 2, host: 'user@demo' });
  store.addDevice();
  const chan = channelsOf(store.state).find(c => c.id === 'p:');
  assert.ok(chan);
  assert.ok(mentionsOf(store.state, chan).some(m => m.agent === 'copilot'));
});

liveCase('应用 SSH 使用设备接口和频道原入口，以任务状态补取与停止', async () => {
  const posts = [], id = 'pc-0123456789abcdef', band = 'b-0123456789', stopped = 'b-9876543210';
  const device = { id, host: 'user@host', name: '工作电脑', os: 'win' };
  const project = { id: 'D:\\work\\different', path: 'D:\\work\\different', name: 'different' };
  const local = { id: 'local', sessions: [{ agent: 'codex', id: 'local-session', cwd: '/work/pigeon', title: '现有对话' }] };
  const remote = { id, os: 'win', online: true, checked: 12, agents: [{ id: 'copilot', ready: true }, { id: 'codex', ready: false }], projects: [project] };
  const settings = { dispatch: { seeded: 99 }, remote: { devices: [], accept: 'off' } };
  const wireNote = i => ({ band: i, state: 'lost', via: 'ssh', kind: 'new', from: { agent: 'you', loft: 'local' },
    to: { agent: 'copilot', loft: id, loft_name: device.name, title: '远程任务' }, created: Date.now() });
  let stopCount = 0;
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  globalThis.fetch = async (url, opts) => {
    const b = opts.body && JSON.parse(opts.body);
    if (opts.method === 'POST') posts.push([url, b]);
    const reply = value => ({ ok: true, json: async () => structuredClone(value) });
    if (url === '/api/lofts') return reply({ lofts: settings.remote.devices.length ? [local, remote] : [local] });
    if (url === '/api/settings') return reply(settings);
    if (url === '/api/notes') return reply({ notes: [wireNote(band), wireNote(stopped)] });
    if (url === '/api/send') return reply({ ok: true, state: 'asking', band });
    if (url === `/api/notes/${stopped}/stop`) return reply(++stopCount === 1
      ? { ok: true, state: 'lost', outcome: 'remote_unknown', detail: stopped }
      : { ok: true, state: 'stopped', outcome: 'remote_stopped' });
    if (url === '/api/remote/device') {
      if (b.action === 'add') settings.remote.devices = [device];
      if (b.action === 'receive') settings.remote.accept = b.accept;
      if (b.action === 'remove') settings.remote.devices = [];
      if (b.action === 'check' && !remote.online) return { ok: false, status: 409, json: async () => ({ ok: false, error: 'offline' }) };
      if (b.action === 'fetch') return reply({ ...wireNote(b.band), state: 'home', body: '原文', answer: '完整回信' });
      return reply({ ok: true, device, connected: true });
    }
    return reply({});
  };
  const { data, backend } = await connectLive({ lofts: [local] });
  const store = createStore(data, {}, { backend }), st = store.state;
  store.openSheet();
  store.sheetSet({ link: 'ssh', step: 2, host: device.host, port: '2222', alias: device.name, os: 'win' });
  assert.equal(await store.addDevice(), device.name);
  assert.deepEqual(posts.at(-1), ['/api/remote/device', { action: 'add', host: device.host, port: '2222', name: device.name, os: 'win' }]);
  assert.equal(st.DEV[id].host, device.host);
  await store.setSSHReceive('auto');
  assert.equal(st.SRV.remote.accept, 'auto');
  remote.online = false;
  await assert.rejects(store.checkSSH(id), /offline/);
  assert.equal(st.DEV[id].online, false);
  remote.online = true;
  await store.checkSSH(id);

  const chan = channelsOf(st).find(c => c.id === 'p:pigeon');
  const target = mentionsOf(st, chan).find(m => m.dev === id && m.agent === 'copilot');
  assert.ok(target);
  const choices = destination(st, chan, target).choices;
  assert.equal(choices[0].project, '');
  const [pick] = editRecipient(st, chan, [target], 0, 'chan-destination', choices[1].id);
  const { results } = await store.chanSend({ targets: [pick], chan, text: '原文' });
  assert.equal(results[0].result, 'asking');
  assert.deepEqual(posts.at(-1)[1].to, { loft: id, agent: 'copilot', session: '' });
  assert.equal(posts.at(-1)[1].project, project.id);
  assert.equal(taskChan(st, st.T.find(task => task.id === band)), chan.id);
  assert.equal(await store.recoverTask(band), 'home');
  assert.deepEqual(posts.at(-1), ['/api/remote/device', { action: 'fetch', band }]);
  assert.equal(st.FULL[band].answer, '完整回信');
  assert.equal(st.T.find(task => task.id === band).reply, '完整回信');
  await store.stopTask(stopped);
  assert.equal(st.T.find(task => task.id === stopped).state, 'lost');
  await store.stopTask(stopped);
  assert.equal(st.T.find(task => task.id === stopped).state, 'stopped');
  await store.removeDevice(id);
  assert.equal(st.DEV[id].configured, false);
  assert.ok(st.T.some(task => task.id === band));
});
