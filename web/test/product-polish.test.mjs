import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { NOW } from './helpers.mjs';
import { outboundPolicy, devicePage, stageRoutes } from '../src/core/pages.js';
import { sectionHTML, followBottom } from '../src/views/channel-details.js';
import { recipientsHTML } from '../src/views/channel-composer.js';
import { afterSend, mentionsOf } from '../src/core/channels.js';

test('每一单的过程、正文和文件独立开合，关闭时仅留下转义的单行摘要',()=>{
  const open=new Set();
  const row=(id,k)=>String(sectionHTML(open,id,k,'发出的内容','**重要**\n- <test>',()=> '完整正文'));
  assert.doesNotMatch(row('a','body'),/完整正文|<test>|\*\*/);
  assert.match(row('a','body'),/重要 · &lt;test&gt;/);
  open.add('a:body');
  assert.match(row('a','body'),/aria-expanded="true"[\s\S]*完整正文/);
  assert.doesNotMatch(row('b','body'),/完整正文/);
  assert.doesNotMatch(row('a','trail'),/完整正文/);
  assert.doesNotMatch(row('a','files'),/完整正文/);
  open.delete('a:body');
  assert.match(row('a','body'),/aria-expanded="false"/);
});

test('贴底时只有新任务拉到底部，不能被正文或过程异步加载拉走',()=>{
  assert.equal(followBottom(true,300,700,new Set(['T'])),true);
  assert.equal(followBottom(true,300,700,new Set(['FULL','TRAIL'])),false);
  assert.equal(followBottom(true,300,700,new Set(['OUTS'])),false);
  assert.equal(followBottom(false,300,700,new Set(['T'])),false);
});

test('反重力可以作为普通 MCP 发件人。点选才显示可转派线，禁止派活时不画，原有记录仍然可追溯',()=>{
  const s=createStore(createMock(NOW,{workspace:true}));s.reloadAgents();
  const st=s.state, agy=st.AGS.list.find(a=>a.id==='antigravity');
  const dev=st.home;
  st.T=[];
  agy.seen={place:'config'};
  const p=devicePage(st,dev), focus=[p.center,...p.nodes].findIndex(n=>n.a==='antigravity');
  const draws=i=>stageRoutes(st,p,i).some(r=>r.state==='available' && r.from==='antigravity' && r.to==='codex');
  agy.prefs.send='ask';
  assert.equal(draws(-1),false);
  assert.equal(outboundPolicy(st,'antigravity',dev),'ask');
  assert.equal(draws(focus),true);
  agy.prefs.send='no';
  assert.equal(draws(focus),false);
  agy.prefs.send='yes';
  assert.equal(outboundPolicy(st,'antigravity',dev),'yes');
  agy.seen=null;
  assert.equal(outboundPolicy(st,'antigravity',dev),'unverified');
  assert.equal(draws(focus),false);
  assert.equal(outboundPolicy(st,'minimax',dev),'');
});

test('停止等待后保留未确认目标，不能把它当成失败项悄悄重发',()=>{
  const s=createStore(createMock(NOW)), ch={members:[],paths:[]};
  const target=mentionsOf(s.state,ch).find(m=>m.agent==='codex'&&m.fresh);
  const pending=afterSend([], [target],[{result:'unknown'}]);
  assert.equal(pending.clear,false);
  assert.equal(pending.picks[0].uncertain,true);
  assert.match(String(recipientsHTML(s.state,ch,pending.picks,false)),/data-action="chan-checked"/);
});
