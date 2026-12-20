import assert from 'node:assert/strict';
import liveCase from './live-case.mjs';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { demoAgents } from '../src/data/agents-demo.js';
import { channelsOf, mentionsOf } from '../src/core/channels.js';

const agent = 'opencode', cwd = 'C:\\团队 文档\\测试项目', band = 'b-0123456789';
const capabilities = { projectChannels:true, notch:false, opencodeResume:true, autostart:false,
  legacyMcp:false, usage:false, agentModels:false, codexModels:false };

async function host(t, notes = []) {
  const agents = demoAgents(0).agents.filter(f => f.id === agent);
  agents[0].added = { at:1, places:['acp'] };
  Object.assign(agents[0].acp, { enabled:true, available:true });
  const lofts = { capabilities, lofts:[{ id:'local', os:'win' }] };
  const routes = { '/api/lofts':lofts, '/api/notes':{ notes }, '/api/setup':{ capabilities, platform:'windows' },
    '/api/settings':{ dispatch:{ seeded:99 }, agents:{ opencode:{ added:agents[0].added, resume:true, resumeSince:2 } } },
    '/api/agents':{ agents }, '/api/send':{ ok:true, band:'b-3333333333', state:'flying' } };
  const calls = [], picked = [], events = new EventTarget();
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const body = opts.body && JSON.parse(opts.body);
    calls.push({ url, body });
    return { ok:true, json:async () => url === '/api/projects/validate' ? body : structuredClone(routes[url] || {}) };
  });
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  const old = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  t.after(() => { if (old) Object.defineProperty(globalThis, 'chrome', old); else delete globalThis.chrome; });
  events.postMessage = message => {
    assert.match(message, /^choose-project:[0-9a-f-]{36}$/);
    const token = message.split(':')[1];
    events.dispatchEvent(new MessageEvent('message', { data:'project:old:C:\\not-selected' }));
    events.dispatchEvent(new MessageEvent('message', { data:'cancelled' }));
    events.dispatchEvent(new MessageEvent('message', { data:'project:' + token + ':' + picked.shift() }));
  };
  globalThis.chrome = { webview:events };
  const { data, backend } = await connectLive(lofts);
  const store = createStore(data, {}, { backend });
  return { calls, store, picked, state:store.state };
}

liveCase('Windows 空白机器选项目进入频道，取消无副作用，发单使用完整路径', async t => {
  const { calls, store, picked, state } = await host(t);
  assert.equal(channelsOf(state).length, 0);
  assert.ok(!calls.some(({ url }) => ['/api/autostart', '/api/usage', '/api/mcp', '/api/version/check'].includes(url)));
  picked.push('');
  await store.compose();
  assert.equal(channelsOf(state).length, 0);
  picked.push(cwd);
  await store.compose({ target:agent+'@local' });
  const [channel] = channelsOf(state);
  assert.equal(channel.name, '测试项目');
  assert.equal(state.ui.view, 'tasks');
  assert.equal(channel.paths[0].path, cwd);
  assert.equal(calls.some(r => r.url === '/api/send' || r.url === '/api/notch'), false);
  const picks = store.picksOf(channel.id);
  assert.equal(picks.length, 1);
  await store.chanSend({ targets:picks, text:'本机任务', chan:channel });
  const sent = calls.filter(r => r.url === '/api/send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.cwd, cwd);
  assert.equal(sent[0].body.to.session, '');
});

liveCase('Windows 同名项目不覆盖既有草稿或自动选错目录', async t => {
  const { calls, store, picked, state } = await host(t);
  picked.push(cwd, 'D:\\另一处\\测试项目');
  await store.compose();
  state.ui.chan.drafts[state.ui.chan.id] = '保留';
  await store.compose({ target:agent+'@local' });
  const [chan] = channelsOf(state);
  assert.equal(chan.paths.length, 2);
  assert.equal(store.picksOf(chan.id).length, 0);
  assert.equal(state.ui.chan.drafts[chan.id], '保留');
  const result = await store.chanSend({ targets:mentionsOf(state,chan), text:'未指定', chan });
  assert.equal(result.results[0].result, 'no_target');
  assert.ok(!calls.some(r => r.url === '/api/send'));
});

liveCase('只有用户明确点选的 Windows 续聊带上原始编号和加载声明', async t => {
  const { state, store, calls } = await host(t, [{ band, state:'home', kind:'new', chain:band, created:5,
    from:{agent:'you',loft:'local'}, to:{agent,loft:'local',session:band,acpResume:true,cwd}, updated:10 }]);
  const [chan] = channelsOf(state);
  const resume = mentionsOf(state,chan).find(x => !x.fresh);
  assert.equal(resume.acpResume, true);
  await store.chanSend({targets:[resume], text:'继续', chan});
  assert.deepEqual(calls.find(x => x.url === '/api/send').body.to, { loft:'local', agent, session:band, acpResume:true });
});

liveCase('Windows 空输入框换到同名目录，沿用原收件人种类也只发到新目录',async t=>{
  const {calls,store,picked,state}=await host(t);
  const next='D:\\工作\\测试项目';
  picked.push(cwd,next);
  await store.compose({target:agent+'@local'});
  const id=state.ui.chan.id, first=store.picksOf(id)[0].destinationId;
  await store.compose({target:agent+'@local'});
  const targets=store.picksOf(id);
  assert.notEqual(targets[0].destinationId,first);
  assert.equal(targets.length,1);
  await store.chanSend({targets,chan:channelsOf(state)[0],text:'第二个目录'});
  assert.deepEqual(calls.filter(x=>x.url==='/api/send').map(x=>x.body.cwd),[next]);
});
liveCase('Windows 有草稿和收件人时选择另一个同名目录，重新确认后才能发',async t=>{
  const {store,picked,state}=await host(t);
  picked.push(cwd,'D:\\工作\\测试项目');
  await store.compose({target:agent+'@local'});
  const id=state.ui.chan.id;
  store.chanDraft('只发给原项目',id);
  const message=await store.compose({target:agent+'@local'});
  assert.ok(message);
  assert.equal(store.draftOf(id),'只发给原项目');
  assert.equal(store.picksOf(id).length,0);
  assert.equal(state.ui.chan.requirePick[id],true);
});
liveCase('Windows 登录占用或文件夹选择异常立即解除等待，忽略迟到回执',async t=>{
  const {store,picked,state,calls}=await host(t);
  picked.push('busy','failed',cwd);
  for(let i=0;i<2;i++){
    await assert.rejects(store.compose());
    assert.equal(state.ui.chan.choosing,false);
  }
  assert.ok(!calls.some(x=>x.url==='/api/projects/validate'));
  await store.compose();
  assert.deepEqual(calls.filter(x=>x.url==='/api/projects/validate').map(x=>x.body.path),[cwd]);
});

liveCase('Windows 原生选择器不可用时，改用完整路径输入，取消或提交后只处理一次', async t => {
  const { store, picked, calls } = await host(t);
  const dialogs = [];
  let dialog, input, form;
  document.createElement = tag => {
    const element = { append() {}, setAttribute() {}, focus() {}, remove() {} };
    if (tag === 'input') input = element;
    if (tag === 'form') form = element;
    if (tag === 'dialog') {
      dialog = element;
      element.close = (value = '') => { dialog.returnValue = value; dialog.onclose(); };
      element.showModal = () => {
        dialogs.push(dialog);
        if (dialogs.length === 1) dialog.close();
        else { input.value = cwd; form.onsubmit({ preventDefault() {} }); }
      };
    }
    return element;
  };
  document.body = { append() {} };
  picked.push('', 'manual', 'manual');
  await store.compose();
  assert.equal(dialogs.length, 0);
  await store.compose();
  assert.equal(dialogs.length, 1);
  assert.equal(calls.some(x => x.url === '/api/projects/validate'), false);
  await store.compose();
  assert.equal(dialogs.length, 2);
  assert.deepEqual(calls.filter(x => x.url === '/api/projects/validate').map(x => x.body.path), [cwd]);
  assert.equal(calls.some(x => x.url === '/api/send'), false);
});
