import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewGroups } from '../src/views/livebar.js';
import { stageFlow, stageCounts } from '../src/core/stage-flow.js';
import { freshState } from './helpers.mjs';
import { t } from '../src/i18n.js';

// dom.js 读取减弱动态偏好，图标用没有像素画时的字母回退。
const originalMedia = globalThis.matchMedia;
globalThis.matchMedia = () => ({ matches: true });
const { stageInspectorHTML, drawStageInspector } = await import('../src/views/stage-inspector.js');
if (originalMedia) globalThis.matchMedia = originalMedia;
else delete globalThis.matchMedia;

function inspectorTest(title, run) {
  test(title, ctx => {
    const original = globalThis.window;
    globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
    ctx.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
    run(ctx);
  });
}
const agent = (a, d = 'mac') => ({ t: 'agent', a, d });
const session = id => ({ t: 'session', id, detail: true });
const render = (st, sel, choice = {}) => {
  const data = { ...st, ui: { ...st.ui, stage: { sel, flow:choice } } };
  return String(stageInspectorHTML(data, sel, Object.keys(st.DEV).map(key => ({ key }))));
};
const task = (id, from, to, state, more) => ({ id, from, to, title: id, state, ...more });
const tasks = h => [...h.matchAll(/data-action="open-task" data-id="([^"]+)"/g)].map(m => m[1]);
const choices = h => [...h.matchAll(/<option\s+value="([^"]+)"/g)].map(m => m[1]);
const steps = h => [...h.matchAll(/data-si-step="([^"]+)"/g)].map(m => m[1]);

inspectorTest('默认指挥只展开一条路径，切换器包含本设备的往来。明确点进对话后缩小范围', () => {
  const st = freshState();
  st.T = [
    task('child', 's1a', 's2', 'delivered'),
    task('in', 's2', 's1', 'asking'),
    task('remote', 's8', 's6', 'queued'),
    task('out', 's1', 's3', 'home'),
    task('unrelated', 's8', 's6', 'home'),
  ];
  const main = render(st, { t: 'session', id: 's1' });
  assert.equal(main, render(st, agent('claude')));
  assert.deepEqual(choices(main), ['child', 'in', 'out']);
  assert.deepEqual(tasks(main), ['child']);
  assert.doesNotMatch(main, /id="si-sessions"|id="si-other"|data-si-step="remote"/);
  assert.match(render(st,agent('claude'),{tab:'sessions'}), /id="si-sessions"/);
  assert.deepEqual(tasks(render(st,agent('claude'),{chain:'in'})), ['in']);
  for (const action of ['lead', 'nav', 'go-dev']) assert.ok(main.includes(`data-action="${action}"`));
  assert.doesNotMatch(main, /data-action="new" data-a="claude"/);
  st.CONN.mac.find(c => c.a === 'claude').inn = 'yes';
  assert.match(render(st, agent('claude')), /data-action="new" data-a="claude"/);
  const one = render(st, session('s1'));
  assert.deepEqual(choices(one), ['in', 'out']);
  assert.match(one, /data-si-session="s1a"/);
  assert.match(one, /data-action="select" data-t="agent" data-a="claude" data-dev="mac"/);
  assert.doesNotMatch(one, /data-action="(?:msg|jump)" data-s="s1"/);
});

inspectorTest('占位对话不占对话行，仍能看到任务、最新步骤和原始端点的目录', () => {
  const st = freshState();
  const path = 'F:\\' + '名'.repeat(180) + '\\<project>&';
  for (const id of ['temp', 'temp2']) st.S.push({ id, agent: 'codex', dev: 'mac', title: 'stub title', stub: true });
  st.T = [
    task('a', 's1', 'temp', 'flying', { toCwd: path, doing: 'old progress' }),
    task('b', 'temp2', 's2', 'home', { toCwd: '/original' }),
    task('gone', 's2', 'missing', 'queued'),
  ];
  st.TRAIL = { a: { steps: [{ text: '<last step>' }] } };
  const h = render(st, agent('codex'));
  assert.equal(h, render(st, { t: 'session', id: 'temp' }));
  assert.deepEqual(choices(h), ['a', 'b']);
  assert.deepEqual(tasks(h), ['a']);
  assert.doesNotMatch(h, /stub title|data-si-session="temp|old progress|<project>|<last step>/);
  assert.match(h, /&lt;last step&gt;/);
  assert.match(h, /<code dir="ltr">F:.*&lt;project&gt;&amp;<\/code>/);
  assert.match(render(st,agent('codex'),{id:'b'}), /<bdi dir="ltr">\/original<\/bdi>/);
});

inspectorTest('转交不冒充回信，单独回信和任务自带的回信各出现一次', () => {
  const st = freshState();
  st.T = [
    task('answer', 's5', 's1', 'home', { reply_to: 'next', reply: 'explicit reply' }),
    task('next', 's2', 's5', 'home', { reply_to: 'first', reply: 'duplicate' }),
    task('first', 's1', 's2', 'home', { reply: 'duplicate' }),
    task('round', 's1', 's2', 'home', { reply: 'inline reply' }),
  ];
  const h = render(st, agent('claude'));
  assert.deepEqual(choices(h), ['first','round']);
  assert.deepEqual(steps(h), ['first','next','answer']);
  assert.deepEqual(tasks(h), ['answer']);
  assert.equal(h.split('class="si-focus"')[0].match(/explicit reply/g)?.length, 1);
  const second = render(st,agent('claude'),{chain:'round'});
  assert.deepEqual(steps(second), ['round','round']);
  assert.equal(second.split('class="si-focus"')[0].match(/inline reply/g)?.length, 1);
  assert.match(second, /<b>Codex<\/b>\s*<span>已回信<\/span>/);
  assert.ok(h.includes(t('chan.timeline.handedOff')));
  assert.ok(h.includes(t('chan.timeline.toParent')));
  assert.doesNotMatch(h, /duplicate/);
  assert.doesNotMatch(render(st, agent('codex')), /duplicate/);
});

inspectorTest('子对话继承父目录，保留错误重试和单轮限制，空闲、失效选择和缺目录都可渲染', () => {
  const st = freshState();
  st.T = [];
  assert.match(render(st, session('s6b')), /F:\\Code\\pigeon/);
  assert.match(render(st, session('s9')), /data-action="retry-session"/);
  st.mode = 'live';
  assert.doesNotMatch(render(st, session('s9')), /data-action="retry-session"/);
  assert.doesNotMatch(render(st, session('s4')), /data-action="(msg|jump)"/);
  st.S = [];
  const empty = render(st, agent('codex'));
  assert.ok(empty.includes(t('state.idle')));
  assert.ok(empty.includes(t('stage.insp.noHistory')));
  assert.doesNotMatch(render(st, session('gone')), /undefined/);
  st.S.push({ id: 'x', agent: 'codex', dev: 'mac', title: 'x', state: 'idle' });
  st.T = [task('held', 'you', 'x', 'asking')];
  st.Q = [{ band: 'held', paused: true }];
  const you = render(st, { t: 'you' });
  assert.ok(you.includes(t('parts.held')));
  assert.match(you, /data-action="compose"/);
  assert.match(you, /class="si-path"/);
  assert.doesNotMatch(you, /undefined|null/);
});

inspectorTest('空闲时按实际交回顺序排列，切换每条路径不改写历史', () => {
  const st = freshState();
  st.T = Array.from({ length: 6 }, (_, i) => task('t' + i, 's1', 's2', 'home', { created: 100 - i, ended: 200 + i }));
  const before = structuredClone(st.T);
  assert.deepEqual(tasks(render(st, agent('codex'))), ['t5']);
  assert.deepEqual(choices(render(st, agent('codex'))), ['t5', 't4', 't3', 't2', 't1', 't0']);
  for (const {id} of st.T) assert.deepEqual(tasks(render(st,agent('codex'),{id})),[id]);
  assert.deepEqual(st.T, before);
});

inspectorTest('键盘选节点后聚焦标题，点进指挥对话携带明确选择，Esc 收起并还原节点焦点', ctx => {
  const original = globalThis.document;
  ctx.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  const st = freshState(), calls = [];
  st.ui.stage = { sel: agent('claude') };
  const node = { matches: () => true, focus: () => calls.push('node') };
  globalThis.document = { activeElement: node };
  const close = { getAttribute: ()=>'true', click() { calls.push('close'); } };
  const panel = {
    dataset: {}, contains: () => false,
    querySelector: s => s === 'h2' ? { focus: () => calls.push('title') } : s === '.close' ? close : null,
  };
  const root = { querySelector: s => s === '#insp' ? panel : s.includes('toggle-insp') ? close : node };
  const store = { select: sel => { st.ui.stage.sel = sel; } };
  drawStageInspector({ st, root, store });
  panel.onclick({ target: { closest: s => s === '[data-si-session]' ? { dataset: { siSession: 's1' } } : null } });
  assert.deepEqual(st.ui.stage.sel, session('s1'));
  drawStageInspector({ st, root, store });
  assert.ok(panel.innerHTML.includes(st.S.find(s => s.id === 's1').title));
  assert.doesNotMatch(panel.innerHTML, /data-action="msg" data-s="s1"/);
  panel.onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, ['title', 'title', 'close', 'node']);
  assert.doesNotMatch(panel.innerHTML,/close-insp/);
});

inspectorTest('并发任务不共用对话的最后动态，收件方缺目录时标明发件方目录', () => {
  const st = freshState();
  const s = st.S.find(s => s.id === 's2');
  s.note = 'session-only progress';
  delete s.cwd;
  st.T = [
    task('one', 's1', 's2', 'flying', { fromCwd: '/sender' }),
    task('two', 's1', 's2', 'delivered', { doing: 'task-only progress' }),
  ];
  const h = render(st, agent('claude'));
  assert.doesNotMatch(h, /session-only progress/);
  assert.doesNotMatch(h, /task-only progress/);
  assert.match(render(st, agent('claude'), { id: 'two' }), /task-only progress/);
  assert.ok(h.includes(t('stage.inspector.path', { name: 'Claude Code' })));
  assert.match(h, /<code dir="ltr">\/sender<\/code>/);
});

inspectorTest('点下游也保留上游与并行分支，单独回信和隐含回信不会串线', () => {
  const st = freshState();
  st.T = [
    task('noise','s1','s4','flying'),
    task('left','s2','s5','home',{parent_id:'root',reply:'branch done'}),
    task('right','s2','s-agy-timeline','flying',{parent_id:'root',doing:'branch running'}),
    task('root','s1','s2','delivered'),
  ];
  const agy=agent('antigravity'), f=stageFlow(st,agy);
  assert.deepEqual(f.related.map(c=>c.id),['root']);
  assert.deepEqual(f.graph.events.map(e=>e.row.id),['root','right','left','left']);
  assert.equal(f.graph.events[2].source,'root');
  assert.equal(f.graph.events[3].target,'root');
  assert.equal(f.step.id,'right');
  const h=render(st,agy);
  assert.match(h,/branch running/);
  assert.match(h,/branch done/);
  assert.doesNotMatch(h,/noise/);
  assert.equal(steps(h).length,4);
  assert.equal(h.match(/class="tl-svg"/g).length,5);
  const other=render(st,agy,{id:'left',reply:true});
  assert.deepEqual(tasks(other),['left']);
  assert.match(other,/id="si-detail-left-1"/);
  assert.match(other,/data-id="left" data-step="back"/);
  assert.match(other,/DeepSeek Harness<\/b>\s*<span>已回信/);
  const sessionView=render(st,agy,{tab:'sessions'});
  assert.doesNotMatch(sessionView,/data-si-step/);
  assert.match(sessionView,/data-si-session="s-agy-timeline"/);
});

inspectorTest('不根据相同标题、孤立的链号或错误的父任务拼出上下游', () => {
  const st = freshState();
  st.T = [
    task('bogus','s4','s5','flying',{ parent_id:'base', chain:'base', title:'same' }),
    task('base','s1','s2','delivered',{ title:'same' }),
  ];
  assert.deepEqual(steps(render(st,agent('claude'))),['base']);
  assert.deepEqual(steps(render(st,agent('dsh'))),['bogus']);
  st.T.shift();
  assert.deepEqual(tasks(render(st,agent('claude'),{id:'bogus'})),['base']);
});
test('当前设备的概况按任务数计算，显式回信不重复计入，不包含纯远端协作', () => {
  const st=freshState();
  st.T=[
    task('work','s1','s2','delivered'),
    task('confirm','s1','s7','asking'),
    task('remote','s6','s9','flying'),
    task('reply','s2','s1','home',{reply_to:'first',kind:'回信'}),
    task('first','s1','s2','home'),
  ];
  const counts=stageCounts(st,'mac');
  assert.deepEqual(counts.ask.map(r=>r.id),['confirm']);
  assert.deepEqual(counts.run.map(r=>r.id),['work']);
  assert.deepEqual(counts.done.map(r=>r.id),['first']);
});

test('概况按设备列出未生成纸条的待确认请求，不重复计入已有的纸条', () => {
  const st = freshState();
  st.T = [task('request','s1','s2','asking')];
  st.Q = [
    {id:'q1',band:'request',from:{dev:'mac'}},
    {id:'q2',kind:'relay',from:{dev:'win'},to:{dev:'mac'},created:100},
    {id:'q3',kind:'split',from:{dev:'win'},parts:[{to:{dev:'mac'}}],created:200},
    {id:'q4',kind:'cross',from:{dev:'win'},to:{dev:'win'}},
  ];
  assert.deepEqual(overviewGroups(st,'mac').ask.map(r=>r.id),['request','q2','q3']);
  assert.deepEqual(overviewGroups(st,'win').ask.map(r=>r.id),['q4','q2','q3']);
});

test('临时 Codex 指挥的原会话与指挥会话按方向标注，交回行在原处打开，保持原始时间线',async()=>{
  const {timelineOf,timelineGraph}=await import('../src/core/timeline.js');
  const {runParty,cardHTML}=await import('../src/views/timeline.js');
  const st=freshState();
  st.S.push({...st.S.find(s=>s.id==='s2'),id:'child',title:'临时指挥'});
  st.T=[
    {id:'leaf',parent_id:'run',state:'home',from:'child',to:'s1',reply:'**可以**\n- 已核对',title:'核对文案'},
    {id:'run',via:'run',state:'home',from:'s2',to:'child',title:'并行审核',reply:'**完成**\n1. 等待验收'}
  ];
  const {events}=timelineGraph(timelineOf(st,{tasks:st.T.map(t=>t.id)}),{expanded:true});
  const run=events.filter(e=>e.row.id==='run'), row=run[0].row;
  assert.equal(run.length,2);
  assert.equal(runParty(row,row.from),t('chan.run.origin'));
  assert.equal(runParty(row,row.to),t('chan.run.lead'));
  assert.equal(runParty({...row,branches:0},row.to),t('chan.run.child'));
  assert.equal(runParty({...row,task:{...row.task,via:'queue'}},row.to),'');
  assert.equal(runParty({...row,to:{...row.to,dev:'remote'}},row.from),'');
  assert.equal(runParty({...row,to:row.from},row.to),'');
  const render=(e,back)=>String(cardHTML(st,e,{pitch:18,detailId:'run',detailBack:back,detail:(r,b)=>b?'reply-slot':'dispatch-slot'}));
  const dispatch=render(run[0],true),reply=render(run[1],true);
  assert.match(dispatch,/data-back="false"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(dispatch,/tl-detail-/);
  assert.match(reply,/data-back="true"[^>]*aria-expanded="true"/);
  assert.match(reply,/reply-slot/);
  assert.match(reply,/指挥会话.*原会话/);
  assert.match(dispatch,/原会话.*指挥会话/);
  assert.doesNotMatch(reply,/\*\*完成|1\. 等待/);
  assert.match(render(run[0],false),/dispatch-slot/);
  assert.doesNotMatch(render(run[1],false),/tl-detail-/);
});
