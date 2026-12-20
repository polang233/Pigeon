import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { mapLive } from '../src/backend/adapt.js';
import { connectLive } from '../src/backend/live.js';
import { channelsOf, mentionsOf, targetsOf, recipientId } from '../src/core/channels.js';
import { destination, destinations, pathKey, recipientIssue } from '../src/core/destination.js';
import { editRecipient, recipientsHTML } from '../src/views/channel-composer.js';

const session = (id, cwd, projectId, updated) => ({ id, cwd, agent:'codex', title:id, projectId, updated });
const server = () => ({ lofts:[
  { id:'local', name:'Mac', sessions:[session('a', '/A/shop'), session('b','/B/shop')] },
  { id:'pc', name:'Win', online:true, projects:[{id:'not-shop'}, {id:'shop-project'}], sessions:[
    session('c','F:\\work\\shop','shop-project',10), session('d','F:\\work\\other','not-shop',20),
  ] },
] });
const shop = st => channelsOf(st).find(x => x.key === 'shop');
const fresh = (st, ch) => mentionsOf(st, ch).filter(m => m.agent === 'codex' && m.fresh);
const boot = async (ctx, lofts) => {
  const posts = [], api = { '/api/lofts':lofts, '/api/detect':{codex:{installed:true}},
    '/api/settings':{lead:{kind:'you'},dispatch:{seeded:99}}, '/api/notes':{notes:[]}, '/api/queue':{items:[]} };
  ctx.mock.method(globalThis,'fetch', async (p,o) => {
    if (p === '/api/send') posts.push(JSON.parse(o.body));
    return {ok:true,json:async()=>structuredClone(p === '/api/send' ? {ok:true,band:'b-demo',state:'flying'} : api[p] || {})};
  });
  ctx.mock.method(globalThis,'setTimeout',()=>({}));
  ctx.mock.method(globalThis,'setInterval',()=>0);
  const {document,EventSource} = globalThis;
  globalThis.document={addEventListener(){}};
  let stream;
  globalThis.EventSource=class { constructor() { stream = this; } };
  ctx.after(()=>Object.assign(globalThis,{document,EventSource}));
  const {data,backend}=await connectLive(lofts);
  const push = latest => stream.onmessage({data:JSON.stringify({type:'lofts',lofts:latest})});
  return {s:createStore(data,{},{backend}), posts, push};
};

test('目录身份保留 POSIX 大小写，Windows 的大小写、分隔符和尾斜杠不制造歧义', () => {
  assert.notEqual(pathKey('/A/Shop'), pathKey('/A/shop'));
  assert.equal(pathKey('D:\\Work\\SHOP\\'), pathKey('d:/work/shop'));
  assert.equal(pathKey('\\\\Host\\Share\\shop\\'),pathKey('\\\\host\\share\\SHOP'));
});

for (const reverse of [false,true]) test('同名项目和多个设备，发送前整批检查，明确选择后只到指定目录 · ' + (reverse?'逆序':'原序'), async ctx => {
  const lofts=server();
  if (reverse) lofts.lofts.forEach(l => l.sessions.reverse());
  const {s,posts}=await boot(ctx,lofts), st=s.state, chan=shop(st);
  const options=fresh(st,chan);
  const local=options.find(x=>x.dev==='local'), pc=options.find(x=>x.dev==='pc');
  assert.equal(destination(st,chan,pc).selected.project,'shop-project');
  assert.equal(recipientIssue(st,chan,local),'chan.destination.choose');
  const html=String(recipientsHTML(st,chan,[local,pc],false));
  assert.match(html,/data-action="chan-destination"/);
  assert.match(html,/\/A\/shop/); assert.match(html,/\/B\/shop/);
  assert.doesNotMatch(html,/not-shop|work\\other/);
  const send=targets=>s.chanSend({chan,targets,text:'隔离测试'});
  const {results}=await send([pc,local]);
  assert.deepEqual(results.map(r=>r.result), ['no_target','no_target']);
  assert.equal(posts.length,0);
  const folder=destinations(st,chan,'local').find(p=>p.path==='/B/shop');
  const fixed=editRecipient(st,chan,[local,pc],0,'chan-destination',folder.id);
  assert.equal(editRecipient(st,chan,fixed,0,'chan-destination','bogus'),null);
  st.S.reverse(); await send(fixed);
  assert.deepEqual(posts.map(x=>[x.to.loft,x.cwd,x.project]),[['local','/B/shop',undefined],['pc',undefined,'shop-project']]);
  st.S.find(x=>x.id==='b').cwd='/C/shop';
  await send(fixed);
  assert.equal(posts.length,2,'目录消失后不能用旧选择更换目录');
  st.S.find(x=>x.id==='b').cwd='/B/shop';
  st.DEV.pc.projects = [{id:'not-shop', name:'shop-project', path:'F:\\work\\other'}];
  await send(fixed);
  assert.equal(posts.length,2,'远端目录消失后不能发到碰巧同名的项目');
});

test('已选对话与新开目标分别验证，列表刷新或会话撞号不能改变收件人', async ctx => {
  const {s,posts}=await boot(ctx,server()), st=s.state, chan=shop(st);
  const chosen=mentionsOf(st,chan).filter(x=>['a','c'].includes(x.session));
  assert.equal(chosen.length,2);
  st.S.reverse();
  await s.chanSend({targets:chosen,chan,text:'复用'});
  assert.deepEqual(posts.map(x=>x.to.session).sort(),['a','c']);
  assert.ok(posts.every(x=>!x.cwd && !x.project));
  st.S.find(x=>x.id==='a').cwd='/somewhere/else';
  await s.chanSend({targets:chosen,chan,text:'再发'});
  assert.equal(posts.length,2);
});

test('输入草稿时固定默认目标，设备离线和项目消失后不接替，清空才重新计算', () => {
  const lofts=server();lofts.lofts[0].sessions.pop();
  const data=mapLive({lofts,detect:{codex:{installed:true}},settings:{lead:{kind:'you'}}});
  const s=createStore(data), st=s.state, ch=shop(st);
  st.lead={kind:'agent',agent:'codex',dev:'local'};st.leads=[{agent:'codex',dev:'local'}];
  s.chanDraft('已开始编辑',ch.id);
  const picked=targetsOf(st,shop(st),[]);
  assert.equal(picked.length,1);
  assert.equal(picked[0].endpoint,'a');
  st.S=st.S.filter(x=>x.id!=='a');
  assert.equal(targetsOf(st,shop(st),[])[0].endpoint,'a');
  assert.equal(recipientIssue(st,shop(st),picked[0]),'chan.destination.session');
  s.clearDraft(ch.id);
  assert.ok(!st.ui.chan.draftTargets[ch.id]);
  st.DEV.pc.online=false;
  assert.equal(recipientIssue(st,shop(st),fresh(st,shop(st)).find(x=>x.dev==='pc')),'chan.destination.offline');
});

test('不将唯一但无关的目录作为目标；没有对应会话时可使用目录匹配的项目', () => {
  const lofts=server(), dev=lofts.lofts[1];dev.sessions=[];dev.projects=[{id:'bad',path:'D:/other'}];
  const st=mapLive({lofts,detect:{codex:{installed:true}}}), ch=shop(st);
  assert.deepEqual(destinations(st,ch,'pc'),[]);
  st.DEV.pc.projects.push({id:'ok',path:'D:/shop'});
  assert.deepEqual(destinations(st,ch,'pc').map(x=>x.project),['ok']);
  st.DEV.pc.projects.push({id:'other',path:'D:/shop'});
  const dst = destination(st,ch,{dev:'pc',fresh:true,agent:'codex'});
  assert.equal(dst.issue,'choose');
  assert.equal(new Set(dst.choices.map(x=>x.label)).size,2);
});

test('转交只附选定片段并保留旧草稿，取消收件人选择不能回落到指挥',async()=>{
  const {excerpt,quotedDraft}=await import('../src/views/forward.js');
  const full='🌱'.repeat(509)+'\n只引用这一段\n后面未选';
  assert.equal(Array.from(excerpt(full)).length,480);
  assert.equal(excerpt(full,'只引用这一段'),'只引用这一段');
  const draft=quotedDraft('旧的草稿','Codex',excerpt(full,'只引用这一段'));
  assert.match(draft,/^旧的草稿\n\n/);
  assert.match(draft,/>\s只引用这一段\n@$/);
  assert.doesNotMatch(draft,/🌱|后面未选/);
  const st=mapLive({lofts:server(),detect:{codex:{installed:true}}});
  const s=createStore(st), c=shop(s.state);
  s.state.ui.chan.requirePick[c.id]=true;
  s.chanDraft(draft,c.id);
  assert.deepEqual(targetsOf(s.state,c,[]),[]);
});

test('远端同名项目不按会话活跃度筛选，可分别派发且不能重复选同一目录',async ctx=>{
  const lofts=server(), pc=lofts.lofts[1];
  pc.projects=[{id:'A',path:'F:/work/shop'},{id:'B',path:'F:/backup/shop'}];
  pc.sessions=[session('c','F:/work/shop','A',10)];
  const {s,posts}=await boot(ctx,lofts), st=s.state, chan=shop(st);
  const m=fresh(st,chan).find(x=>x.dev==='pc');
  const options=destinations(st,chan,'pc');
  assert.deepEqual(options.map(x=>x.project).sort(),['A','B']);
  assert.equal(recipientIssue(st,chan,m),'chan.destination.choose');
  const to=key=>options.find(o=>o.project===key).id;
  const [first]=editRecipient(st,chan,[m],0,'chan-destination',to('A'));
  s.chanPick(first,chan.id);
  s.chanPick(m,chan.id);
  const picks=s.picksOf(chan.id);
  assert.equal(picks.length,2);
  assert.equal(editRecipient(st,chan,picks,1,'chan-destination',to('A')),null);
  const pair=editRecipient(st,chan,picks,1,'chan-destination',to('B'));
  assert.equal(new Set(pair.map(recipientId)).size,2);
  assert.equal((String(recipientsHTML(st,chan,pair,false)).match(/data-action="chan-destination"/g)||[]).length,2);
  await s.chanSend({chan,targets:pair,text:'同时核对两个目录'});
  assert.deepEqual(posts.map(p=>p.project),['A','B']);
});

test('收到项目更改后还没重绘，整批停止，不能只发给本机',async ctx=>{
  const lofts=server();
  lofts.lofts[0].sessions.pop();
  const {s,posts,push}=await boot(ctx,lofts),st=s.state,chan=shop(st),targets=fresh(st,chan);
  assert.equal(targets.length,2);
  const update=structuredClone(lofts);
  update.lofts[1].projects=[{id:'new',path:'F:/work/shop'}];
  push(update);
  const result=await s.chanSend({chan,targets,text:'同时处理订单'});
  assert.deepEqual(result.results.map(x=>x.result),['no_target','no_target']);
  assert.equal(posts.length,0);
});

test('旧回信的会话已切换项目时，频道保留旧记录，但不能通过原会话再次发出',()=>{
  const lofts=server(),now=Date.now();
  const st=mapLive({lofts,detect:{codex:{installed:true}},notes:[{
    band:'b-0000001111',kind:'send',state:'home',from:{agent:'you',loft:'local'},
    to:{agent:'codex',session:'a',loft:'local',cwd:'/A/shop'},created:now-1,updated:now,
  }]});
  st.S.find(s=>s.id==='a').cwd='/A/pay';
  const ch=shop(st);
  assert.ok(ch.tasks.includes('b-0000001111'));
  assert.ok(!mentionsOf(st,ch).some(x=>x.session==='a'));
  assert.equal(recipientIssue(st,ch,{agent:'codex',dev:'local',session:'a',fresh:false}),'chan.destination.session');
});
