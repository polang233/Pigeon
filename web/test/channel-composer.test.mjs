import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { mapLive, mergeRun } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { channelOrder, channelParams, mentionsOf, afterSend, targetsOf, channelsOf } from '../src/core/channels.js';
import { editRecipient, recipientId, recipientsHTML } from '../src/views/channel-composer.js';
import { freshState, NOW } from './helpers.mjs';

const ch = { id: 'p:demo', members: ['s2'], paths: [{ dev: 'mac', path: '/demo' }] };
const target = (agent, dev = 'mac', order) => ({ agent, dev, k: agent + '@' + dev, session: '', fresh: true, order });

test('频道选择器区分新会话、续聊和设备，按接收能力显示控件', () => {
  const st = freshState();
  const all = mentionsOf(st, ch), codex = all.find(m => m.agent === 'codex' && m.dev === st.home && m.fresh);
  const session = all.find(m => m.session === 's2');
  const render = picks => String(recipientsHTML(st, ch, picks, false));
  assert.match(render([]), /data-action="chan-agent"/);
  assert.doesNotMatch(render([session]), /chan-model|chan-effort/);
  assert.doesNotMatch(render([all.find(m => m.agent === 'dsh')]), /chan-model|chan-effort/);
  const html = render([session, codex]);
  assert.equal(html.match(/data-action="chan-agent"/g).length, 2);
  assert.equal(html.match(/data-action="chan-model"/g).length, 1);
  assert.match(html, /type="range"[^>]+max="5"[^>]+value="1"[^>]+aria-valuetext=/);
  assert.equal(html.match(/<i title=/g).length, 6);
  const remote = all.find(m => m.fresh && m.k === 'codex@win');
  assert.match(render([remote]), /local\/qwen3-coder/);
  assert.doesNotMatch(render([codex]), /local\/qwen3-coder/);
  assert.match(render([{ ...codex, order: { custom: true, model: 'a"><b>' } }]), /a&quot;&gt;&lt;b&gt;/);
  assert.match(String(recipientsHTML(st, ch, [codex], true)), /type="range"[^>]+disabled/);
});

test('切换模型、拖动滑块、改为续聊和恢复默认，只改变指定行', () => {
  const st = freshState(), list = mentionsOf(st, ch);
  const local = list.find(m => m.fresh && m.k === 'codex@mac');
  const remote = list.find(m => m.fresh && m.k === 'codex@win');
  const session = list.find(m => m.session === 's2');
  const edit = (picks, action, value) => editRecipient(st, ch, picks, 0, action, value);
  const start = edit([], 'chan-agent', recipientId(local));
  const changed = edit([...start, remote], 'chan-model', 'm:GPT-6.2-Astra');
  const tuned = edit(changed, 'chan-effort', '3');
  assert.deepEqual(channelParams(st, tuned[0]), { model: 'GPT-6.2-Astra', effort: 'high' });
  assert.equal(tuned[1], remote);
  assert.equal(start[0].order, undefined);
  assert.equal(edit(tuned, 'chan-agent', recipientId(remote)), null);
  const resumed = edit(tuned, 'chan-agent', recipientId(session));
  assert.equal(resumed[0].order, undefined);
  assert.deepEqual(channelParams(st, resumed[0]), {});
  const manual = edit(edit(tuned, 'chan-model', 'custom'), 'chan-custom', 'my-model');
  assert.deepEqual(channelParams(st, manual[0]), { model: 'my-model' });
  assert.deepEqual(channelParams(st, edit(manual, 'chan-reset')[0]), { model: 'GPT-6.2-Sol', effort: 'medium' });
  st.CONN = {};
  assert.match(String(recipientsHTML(st, ch, [], false)), /data-action="chan-agent"[^>]+disabled/);
});

test('只接受该模型声明的档位，无档位和不支持的接收端不带力度', () => {
  const st = freshState();
  const order = { model: 'GPT-6.2-Astra', effort: 'minimal' };
  for (const agent of ['claude', 'cursor', 'dsh', 'gemini', 'copilot', 'opencode', 'minimax']) {
    st.CONN.mac = st.CONN.mac.filter(c => c.a !== agent);
    st.CONN.mac.push({ a: agent, inn: 'yes', on: true, model: 'old', think: 'high', singleTurn: agent !== 'dsh' });
    const m = target(agent, 'mac', { model: 'M4', effort: 'high' });
    assert.deepEqual(channelParams(st, m), agent === 'minimax' ? { model: 'M4' } : {});
  }
  const m = target('codex', 'mac', order);
  assert.deepEqual(channelParams(st, m), { model: 'GPT-6.2-Astra' });
  assert.deepEqual(channelParams(st, { ...m, fresh: false, session: 's2' }), {});
  assert.deepEqual(channelParams(st, target('codex', 'mac', { model: 'group/smart', effort: 'low' })), { model: 'group/smart' });
  assert.deepEqual(channelOrder(st, target('codex', 'mac', { model: 'unlisted' })).steps, []);
  assert.deepEqual(channelParams(st, target('antigravity', 'mac', { model: 'gemini-4-neon', effort: 'xhigh' })), { model: 'gemini-4-neon', effort: 'xhigh' });
});

test('部分失败后仅未发出的对象留在原频道，演示发单不读写快速派活或接入偏好', () => {
  const s = createStore(createMock(NOW)), st = s.state;
  const conn = structuredClone(st.CONN);
  const a = target('codex', 'mac', { model: 'GPT-6.2-Astra', effort: 'low' });
  const b = target('codex', 'win', { model: 'GPT-6.2-Sol', effort: 'xhigh' });
  s.chanDraft('draft', ch.id);
  s.setPicks([a, b], ch.id);
  const result = afterSend(s.picksOf(ch.id), [a, b], [{ result: 'flying' }, { result: 'failed' }]);
  s.setPicks(result.picks, ch.id);
  s.setChan('p:other');
  assert.deepEqual(s.picksOf(), []);
  s.setChan(ch.id);
  assert.deepEqual(s.picksOf(), [b]);
  assert.equal(s.draftOf(), 'draft');
  const send = x => {
    const { task } = s.chanSend({ targets: [x], text: 'test', chan: ch }).results[0];
    const to = st.S.find(v => v.id === task.to);
    return [to.model, to.think];
  };
  assert.deepEqual(send(a), ['GPT-6.2-Astra', 'low']);
  assert.deepEqual(send(target('codex')), ['GPT-6.2-Sol', 'medium']);
  assert.deepEqual(st.CONN, conn);
  assert.deepEqual(st.ui.hud.pick, {});
  const text = '## 调整通知文字\n第二行是约束条件，保留在正文，不要放进标题。';
  const [one,two]=s.chanSend({targets:[a,target('antigravity')], text, chan:ch}).results;
  for (const {task} of [one,two]) {
    assert.equal(task.title,'调整通知文字');
    assert.equal(task.body,text);
    s.loadFull(task.id);
    assert.equal(st.FULL[task.id].body,text);
  }
});

test('应用后端按收件人生成请求，续聊与 DSH 不带模型，远程保留项目', async ctx => {
  const posts = [];
  const routes = {
    '/api/lofts': { lofts: [{ id: 'local', sessions: [{ id:'old',agent:'codex',cwd:'/demo' }] }, { id: 'win', sessions: [], projects: [{ id: 'p',path:'F:\\demo' }] }] },
    '/api/detect': { codex: { installed: true }, deepseek: { installed: true } },
    '/api/settings': { dispatch: { seeded: 99 }, devices: { models: {
      'codex@local': { model: 'main', effort: 'high' }, 'deepseek@local': { model: 'old', effort: 'low' },
    } } },
    '/api/codex/models': [{ slug: 'small', efforts: ['minimal', 'none', 'medium', 'other'] }, { slug: 'main', efforts: ['low', 'high'] }],
    '/api/send': { ok: true, band: 'b-1', state: 'flying' },
  };
  ctx.mock.method(globalThis, 'fetch', async (path, opts) => {
    if (opts.method === 'POST') posts.push([path, JSON.parse(opts.body)]);
    return { ok: true, json: async () => routes[path] || {} };
  });
  ctx.mock.method(globalThis, 'setInterval', () => 0);
  ctx.mock.method(globalThis, 'setTimeout', () => 0);
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class {};
  ctx.after(() => { delete globalThis.document; delete globalThis.EventSource; });
  const { data, backend } = await connectLive(routes['/api/lofts']);
  const s = createStore(data, {}, { backend });
  const local = target('codex', 'local', { model: 'small', effort: 'minimal' });
  assert.deepEqual(channelOrder(s.state, local).steps, ['', 'none', 'minimal', 'medium']);
  const targets = [local, target('codex', 'win', { model: 'main', effort: 'low' }),
    { ...local, fresh: false, session: 'old' }, target('dsh', 'local', local.order)];
  const chan = { paths: [{ dev: 'local', path: '/demo' }, { dev:'win', path:'F:\\demo' }] };
  await s.chanSend({ targets, text: 'send', chan });
  await s.chanSend({ targets: [target('codex', 'local')], text: 'again', chan });
  assert.deepEqual(posts.map(([path, { to, model, effort, cwd, project }]) =>
    [path, to.agent, to.session, model, effort, cwd, project]), [
    ['/api/send', 'codex', '', 'small', 'minimal', '/demo', undefined],
    ['/api/send', 'codex', '', 'main', 'low', undefined, 'p'],
    ['/api/send', 'codex', 'old', undefined, undefined, undefined, undefined],
    ['/api/send', 'deepseek', '', undefined, undefined, '/demo', undefined],
    ['/api/send', 'codex', '', 'main', 'high', '/demo', undefined],
  ]);
  const text = '核对 **通知** 文案。\n先核对成功状态，再核对失败状态。';
  await s.chanSend({targets:[local],text,chan});
  assert.equal(posts.at(-1)[1].title,'核对 通知 文案');
  assert.equal(posts.at(-1)[1].text,text);
  s.state.S.push({id:'temporary',agent:'codex',dev:'local',noResume:true});
  const {results}=await s.chanSend({targets:[{...local,fresh:false,session:'temporary'},local],text,chan});
  assert.deepEqual(results.map(x=>x.result),['no_target','no_target']);
  assert.equal(posts.length,6,'会话失效时整批都要在请求前停住');
  await s.chanSend({targets:[targets[1]],text,chan});
  assert.equal(posts.at(-1)[1].to.loft,'win');
  assert.equal(posts.at(-1)[1].title,undefined);
  assert.equal(posts.at(-1)[1].text,text);
});

test('临时指挥会话与不含会话编号的占位记录不会进入续聊候选，仍可选同一客户端新开', () => {
  const start=mergeRun(null,{phase:'start',task_id:'pg-job',from:{agent:'codex',session:'origin'},temp:true,title:'汇总',cwd:'/demo'});
  assert.equal(start.temp,true);
  const st=mapLive({settings:{leads:[{loft:'local',agent:'codex'}]},
    detect:{codex:{installed:true}},lofts:{lofts:[{id:'local'}]},
    runs:[{...start,thread:'temp-thread',status:'done',ended:NOW}],
    notes:[{band:'b-xx',kind:'new',from:{agent:'codex',session:'temp-thread'},to:{agent:'codex',title:'单次回信',cwd:'/demo'},state:'home',created:NOW}]});
  const c=channelsOf(st).find(c=>c.tasks.includes('pg-job'));
  const picks=mentionsOf(st,c);
  assert.ok(picks.some(m=>m.agent==='codex'&&m.fresh));
  assert.ok(picks.some(m=>m.session==='origin'));
  assert.ok(!picks.some(m=>m.session==='temp-thread'||m.session.startsWith('codex@local#')));
  const [choice]=targetsOf(st,{...c,lead:'temp-thread'},[]);
  assert.equal(choice.fresh,true);
  assert.equal(choice.session,'');
});
