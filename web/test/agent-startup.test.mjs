import assert from 'node:assert/strict';
import test from './live-case.mjs';
import { createStore } from '../src/store.js';
import { connectLive } from '../src/backend/live.js';

const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const response = body => ({ok:true,json:async()=>body});
const ready = id => response({agents:[{id,name:id,places:[],added:null}]});
async function start(catalog) {
  const lofts = {lofts:[{id:'local',name:'Mac',sessions:[]}]};
  const api = {'/api/lofts':lofts,'/api/notes':{notes:[]},'/api/queue':{items:[]},'/api/settings':{dispatch:{seeded:99}}};
  globalThis.document={addEventListener(){}};
  globalThis.EventSource=class {};
  globalThis.fetch=async path=>path==='/api/agents'?catalog():response(api[path]||{});
  const {data,backend}=await connectLive(lofts);
  return createStore(data,{},{backend});
}

test('首次扫描超出首屏预算时先显示界面，迟到的接入信息不能覆盖新的检测',async()=>{
  let finish, calls=0;
  const slow = new Promise(resolve=>{finish=resolve});
  const store=await start(()=>++calls===1?slow:ready('codex'));
  assert.equal(store.state.agentLoad,'loading');
  assert.equal(await store.reloadAgents(),true);
  finish(ready('claude'));
  await wait(90);
  assert.equal(store.state.agentLoad,'ready');
  assert.deepEqual(store.state.AGS.list.map(x=>x.id),['codex']);
  assert.equal(calls,2);
});
test('首次读取失败和已完成但没有 Agent 分开，重读失败不清空上一次快照',async()=>{
  let failure=true;
  const store=await start(()=>failure?{ok:false,status:500,json:async()=>({error:'fixture'})}:ready('codex'));
  assert.equal(store.state.agentLoad,'failed');
  assert.equal(store.state.AGS,null);
  failure=false;
  assert.equal(await store.reloadAgents(),true);
  assert.equal(store.state.agentLoad,'ready');
  failure=true;
  assert.equal(await store.reloadAgents(),false);
  assert.equal(store.state.agentLoad,'failed');
  assert.equal(store.state.AGS.list[0].id,'codex');
});
test('慢扫描最终成功后自动刷新，只请求一次',async()=>{
  let finish, calls=0;
  const store=await start(()=>{calls++;return new Promise(resolve=>{finish=resolve})});
  assert.equal(store.state.agentLoad,'loading');
  finish(response({agents:[]}));
  await wait(100);
  assert.equal(store.state.agentLoad,'ready');
  assert.deepEqual(store.state.AGS.list,[]);
  assert.equal(calls,1);
});
