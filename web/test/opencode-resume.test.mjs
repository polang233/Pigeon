import test from 'node:test';
import assert from 'node:assert/strict';
import liveCase from './live-case.mjs';
import { mapLive, mergeNote } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { demoAgents } from '../src/data/agents-demo.js';
import { afterSend, channelsOf, mentionsOf, targetsOf, singleTurn, channelParams } from '../src/core/channels.js';
import { recipientIssue } from '../src/core/destination.js';
import { timelineOf } from '../src/core/timeline.js';
import { stageFlow } from '../src/core/stage-flow.js';
import { editRecipient, recipientId, recipientsHTML } from '../src/views/channel-composer.js';

const agent = 'opencode', band = 'b-123456789a', cwd = '/projects/shop';
const note = () => ({
  band, chain:band, kind:'new', state:'home', created:100, updated:120, from:{ agent:'you', loft:'local' },
  to:{ agent, loft:'local', session:band, acpResume:true, cwd }, preview:'检查订单', answer_preview:'已完成',
});
const raw = () => {
  const agents = demoAgents(0).agents.filter(f => f.acp);
  for (const f of agents) {
    f.added = { at:60, places:['acp'] };
    Object.assign(f.acp, { enabled:true, available:true });
  }
  return { agents:{ agents }, notes:[note()], lofts:{ lofts:[{ id:'local' }] },
    settings:{ dispatch:{ seeded:99 }, agents:{ opencode:{ added:{ at:60, places:['acp'] }, resume:true, resumeSince:100 } } } };
};
const shop = st => channelsOf(st).find(c => c.key === 'shop');
const choices = (st, ch = shop(st)) => mentionsOf(st, ch, agent);
const existing = st => choices(st).find(m => !m.fresh);

test('快照和事件合并保留明确的加载声明，不凭握手、原始会话号或旧快照开通', () => {
  const first = note(), pending = { ...first, state:'delivered', updated:110, to:{ agent, cwd } };
  const done = mergeNote(mergeNote(null, pending), first);
  assert.equal(done.to.acpResume, true);
  assert.equal(mergeNote(done, { band, updated:130, to:{ title:'标题' } }).to.acpResume, true);
  const denied = mergeNote(done, { band, updated:140, to:{ acpResume:false } });
  assert.equal(mergeNote(denied, first).to.acpResume, false);
  const moved = mergeNote(done, { band, updated:140, to:{ cwd:'/other/shop' } });
  assert.equal(moved.to.acpResume, undefined);
  assert.equal(mergeNote(moved, first).to.acpResume, undefined);
  assert.equal(mergeNote(null, { ...first, created:undefined }).to.acpResume, undefined);
  assert.equal(existing(mapLive({ ...raw(), notes:[{ ...first, verification:{ v:1 } }] })), undefined);
  for (const to of [{ acpResume:'true' }, { acpResume:undefined }, { session:'ses_real' }, { session:'' },
    { loft:'other' }, { cwd:'relative/shop' }, { cwd:'/a/../shop' }, { cwd:'' }, { agent:'cursor' }, { agent:'gemini' }, { agent:'copilot' }]) {
    const st = mapLive({ ...raw(), notes:[{ ...first, to:{ ...first.to, ...to } }] });
    assert.ok(st.S.every(s => singleTurn(st, s)), JSON.stringify(to));
  }
  for (const state of ['delivered','failed','stopped','lost']) {
    assert.equal(existing(mapLive({ ...raw(), notes:[{ ...first, state }] })), undefined);
  }
});

test('只有本机同一项目可以显式续聊，保留新开选择，不自动续、不换目录、不能选模型', () => {
  const data = raw();
  data.lofts.lofts[0].sessions = [{ agent:'codex', id:'second', cwd:'/another/shop' }];
  const st = mapLive(data), ch = shop(st);
  const [resume, fresh] = choices(st);
  assert.deepEqual([resume.agent,resume.dev,resume.session,resume.endpoint,resume.fresh,resume.acpResume,resume.cwd],
    [agent,st.home,band,band,false,true,cwd]);
  assert.deepEqual([fresh.session, fresh.fresh, fresh.acpResume], ['',true,undefined]);
  assert.equal(targetsOf(st, { ...ch, lead:band }, [])[0].fresh, true);
  assert.equal(singleTurn(st, resume), false);
  assert.equal(singleTurn(st, fresh), true);
  assert.equal(st.S.find(s => s.id === band).stub, true);
  assert.equal(stageFlow(st, { t:'session', id:band, detail:true }).scope.t, 'agent', '不提供跳转或刘海发消息的对话操作');
  const picked = editRecipient(st, ch, [], 0, 'chan-agent', recipientId(resume));
  assert.equal(recipientIssue(st, ch, picked[0]), '');
  assert.equal(editRecipient(st, ch, picked, 0, 'chan-destination', fresh.destinationId), null);
  assert.equal(editRecipient(st, ch, picked, 0, 'chan-model', 'm:model'), null);
  assert.deepEqual(channelParams(st, { ...resume, order:{ model:'other', effort:'high' } }), {});
  const html = String(recipientsHTML(st, ch, picked, false));
  assert.match(html, /续聊.*检查订单.*b-123456789a.*\/projects\/shop/);
  assert.doesNotMatch(html, /data-action="(?:chan-destination|chan-model|chan-effort|jump)"/);
  const switched = editRecipient(st, ch, picked, 0, 'chan-agent', recipientId(fresh));
  assert.equal(switched[0].fresh, true);
  assert.equal(switched[0].acpResume, undefined);
  for (const paths of [[], [{ dev:'local', path:'/another/shop' }], [{ dev:'other', path:cwd }]]) {
    const wrong = { ...ch, paths };
    assert.deepEqual(choices(st, wrong).map(m => m.session), ['']);
    assert.equal(recipientIssue(st, wrong, resume), 'chan.destination.session');
  }
  const changed = mapLive({ ...data, notes:[{ ...note(), to:{ ...note().to, cwd:'/another/shop' } }] });
  assert.equal(recipientIssue(changed, shop(changed), resume), 'chan.destination.session');
  assert.match(String(recipientsHTML(changed, shop(changed), picked, false)), /selected disabled>OpenCode.*\/projects\/shop/);
});

test('同一根编号只显示一个续聊目标，各轮时间线独立，重新接入、关闭或重开均不降级', () => {
  const data = raw(), second = 'b-2222222222';
  data.notes.push({ ...note(), kind:'send', band:second, chain:second, created:200, updated:220 });
  const st = mapLive(data), ch = shop(st), picked = existing(st);
  assert.equal(choices(st).length, 2);
  assert.deepEqual(timelineOf(st, ch).rows.map(r => r.chain), [band, second]);
  for (const cfg of [{ resume:false }, { resume:undefined }, { resume:'true' }, { resumeSince:101 },
    { added:{ at:101 } }, { added:{ at:50, changedAt:101 } }, { added:null }]) {
    const next = structuredClone(data);
    Object.assign(next.settings.agents.opencode, cfg);
    const changed = mapLive(next);
    assert.equal(existing(changed), undefined);
    for (const m of [picked, { ...picked, endpoint:undefined }]) {
      assert.equal(targetsOf(changed, ch, [m])[0], m);
      assert.equal(recipientIssue(changed, ch, m), 'chan.destination.session');
    }
    assert.match(String(recipientsHTML(changed, ch, [picked], false)), /原对话或目录已变化/);
  }
  st.AGS.list.find(f => f.id === agent).added.changedAt = 101;
  assert.equal(recipientIssue(st, ch, picked), 'chan.destination.session');
});

liveCase('应用频道发送沿用根任务编号，撞号时也只发一次，失效拦住整批，新开仍走原目录', async ctx => {
  const data = raw(), posts = [], settings = [];
  data.lofts.lofts[0].sessions = [{ agent:'codex', id:band, cwd:'/elsewhere' }];
  const routes = { '/api/lofts':data.lofts, '/api/notes':{ notes:data.notes }, '/api/settings':data.settings,
    '/api/agents':data.agents, '/api/send':{ ok:true, band:'b-3333333333', state:'flying' } };
  ctx.mock.method(globalThis, 'fetch', async (path, o) => {
    if (o.method === 'POST') posts.push([path, JSON.parse(o.body)]);
    if (o.method === 'PATCH' && path === '/api/settings') {
      const change = JSON.parse(o.body).agents.opencode;
      settings.push(change);
      Object.assign(data.settings.agents.opencode, change);
    }
    return { ok:true, json:async () => structuredClone(routes[path] || {}) };
  });
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  const { data:initial, backend } = await connectLive(data.lofts);
  const store = createStore(initial, {}, { backend }), st = store.state, chan = shop(st);
  const [resume, fresh] = choices(st);
  assert.notEqual(resume.session, band);
  const send = targets => store.chanSend({ targets, text:'继续', chan });
  const wire = { ...resume, session:resume.endpoint };
  await send([wire]);
  assert.deepEqual(posts, [['/api/send', { to:{ loft:'local', agent, session:band }, text:'继续', why:{ reason:'你在频道里派的' } }]]);
  routes['/api/send'] = { ok:true, state:'refused', error:'加载失败' };
  const failed = await send([wire]);
  const draft = afterSend([resume], [resume], failed.results);
  assert.equal(draft.clear, false);
  assert.deepEqual(draft.picks, [resume]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.pop(), posts[0], '拒绝加载后没有追加新开请求');
  routes['/api/send'] = { ok:true, band:'b-4444444444', state:'flying' };
  for (const invalid of [{ cwd:'/another/shop' }, { acpResume:false }, { fresh:true }, { session:'' }]) {
    const r = await send([{ ...wire, ...invalid }, fresh]);
    assert.deepEqual(r.results.map(x => x.result), ['no_target','no_target']);
  }
  await store.setServer(['agents',agent,'resume'], false);
  await send([wire, fresh]);
  await store.setServer(['agents',agent,'resume'], true);
  assert.deepEqual(settings.map(c => c.resume), [false,true]);
  assert.ok(settings[0].resumeSince > 100);
  assert.equal(existing(st), undefined);
  await send([wire, fresh]);
  assert.equal(posts.length, 1);
  await send([fresh]);
  assert.deepEqual(posts[1][1].to, { loft:'local', agent, session:'' });
  assert.equal(posts[1][1].cwd, cwd);
  await store.compose({ target:resume.k, mode:'msg', session:resume.session });
  assert.equal(posts[2][0], '/api/notch');
  assert.equal(posts[2][1].session, '');
});
