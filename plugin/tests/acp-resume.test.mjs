import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deadPort, makeEnv, pigeon, until } from './helpers.mjs';

const cli = String.raw`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const file=name=>path.join(process.env.HOME,name);
const id='private-original-session';
const send=msg=>console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
const result=(id,result)=>send({id,result});
const update=text=>send({method:'session/update',params:{sessionId:id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
let loaded=false;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line), p=m.params;
  fs.appendFileSync(file('requests.log'), JSON.stringify({method:m.method,cwd:p?.cwd,session:p?.sessionId})+'\n');
  if(m.method==='initialize') return result(m.id,{protocolVersion:1,agentCapabilities:{loadSession:!fs.existsSync(file('cannot-load'))}});
  if(m.method==='session/new') return result(m.id,{sessionId:id});
  if(m.method==='session/load'){
    if (p.sessionId!==id || fs.existsSync(file('bad-session'))) return send({id:m.id,error:{code:-32602,message:'private-original-session'}});
    loaded=true;update('replayed-secret');
    return result(m.id,{});
  }
  if(m.method==='session/prompt') {
    const finish=()=>{update(loaded?'second':'first');result(m.id,{stopReason:'end_turn'})};
    if (fs.existsSync(file('hold'))) {
      const delay=setInterval(()=>{if (!fs.existsSync(file('hold'))) { clearInterval(delay); finish(); }},40);
    } else finish();
  }
});
`;

async function setup(t,resume=true) {
  const e=makeEnv({settings:{connect:{v:1},agents:{opencode:{added:{places:['acp'],at:1},resume,resumeSince:1},
    claude:{added:{places:['plugin']}}},leads:[{agent:'claude',loft:'local'}]}});
  t.after(e.cleanup);
  const bin=path.join(e.root,'bin'), cwd=path.join(e.root,'project with space');
  const executable=path.join(bin,'opencode');
  fs.mkdirSync(bin);fs.mkdirSync(cwd);
  fs.writeFileSync(executable,cli,{mode:0o700});
  const env={...e.env,PIGEON_PORT:String(await deadPort()),PIGEON_BIN_DIRS:bin,PIGEON_APPS_DIRS:bin};
  const home=env.HOME;
  const json=async (args,override={})=>{
    const r=await pigeon([...args,'--json'],{...env,...override});
    assert.doesNotMatch(r.stdout+r.stderr,/private-original-session|replayed-secret/);
    return JSON.parse(r.stdout);
  };
  const dispatch=async args=>{
    const res=await json(args);
    assert.equal(res.ok,true,JSON.stringify(res));
    await until(()=>['home','lost','refused'].includes(e.journal().notes.find(x=>x.band===res.band)?.state));
    return json(['read',res.band]);
  };
  const begin=()=>dispatch(['new','--agent','opencode','--cwd',cwd,'--title','one','first prompt']);
  const send=band=>['send','--to',band,'next prompt'];
  const calls=()=>fs.readFileSync(path.join(home,'requests.log'),'utf8').trim().split('\n').map(JSON.parse);
  const config=patch=>{
    const s=JSON.parse(fs.readFileSync(e.settingsFile));Object.assign(s.agents.opencode,patch);
    fs.writeFileSync(e.settingsFile,JSON.stringify(s));
  };
  return {...e,home,cwd,executable,json,dispatch,begin,send,calls,config};
}

test('OpenCode 单轮默认不保留加载入口，客户端未声明能力也不能继续', async t=>{
  for(const resume of [false,true]){
    const h=await setup(t,resume);
    if(resume) fs.writeFileSync(path.join(h.home,'cannot-load'),'1');
    const first=await h.begin();
    assert.equal(first.state,'home');
    assert.equal(first.answer,'first');
    assert.ok(!first.to.acpResume);
    assert.equal((await h.json(h.send(first.band))).ok,false);
    assert.equal(h.calls().filter(c=>c.method==='session/new').length,1);
  }
});

test('OpenCode 经 Pigeon 新建、退出、按原任务续聊，回放不进入回信，原始会话号不出现在日志接口',async t=>{
  const h=await setup(t), first=await h.begin();
  assert.equal(first.to.acpResume,true);
  assert.equal(first.to.session,first.band);
  const second=await h.dispatch(h.send(first.band));
  assert.equal(second.answer,'second');
  assert.equal(second.to.session,first.band);
  assert.equal(second.to.acpResume,true);
  const third=await h.dispatch(h.send(second.band));
  assert.equal(third.answer,'second');
  await h.json(['log']);
  const requests=h.calls();
  assert.equal(requests.filter(c=>c.method==='session/new').length,1);
  const loads=requests.filter(c=>c.method==='session/load');
  assert.equal(loads.length,2);
  assert.ok(loads.every(l=>l.cwd===h.cwd && l.session==='private-original-session'));
});

test('拒绝其他发件会话、另一个目录、撤销接入、重建目录和替换入口，不悄悄新开',async t=>{
  const h=await setup(t), first=await h.begin();
  const args=h.send(first.band);
  assert.equal((await h.json(args,{CLAUDE_CODE_SESSION_ID:'unrelated'})).ok,false);
  assert.equal((await h.json([...args,'--cwd',h.home])).ok,false);
  h.config({resume:false});assert.equal((await h.json(args)).ok,false);
  h.config({resume:true,resumeSince:Date.now()});assert.equal((await h.json(args)).ok,false);
  h.config({resumeSince:1});
  const old=h.cwd+'-old';
  fs.renameSync(h.cwd,old);fs.mkdirSync(h.cwd);
  assert.equal((await h.json(args)).ok,false);
  fs.rmdirSync(h.cwd);fs.renameSync(old,h.cwd);
  fs.appendFileSync(h.executable,'\n// upgraded');
  assert.equal((await h.json(args)).ok,false);
  assert.equal(h.calls().filter(x=>x.method==='session/prompt').length,1);
});

test('原会话已不存在时不新开、不再送正文；并发续聊只有一件能进入原会话',async t=>{
  const h=await setup(t), first=await h.begin(), args=h.send(first.band);
  const bad=path.join(h.home,'bad-session'),hold=path.join(h.home,'hold');
  fs.writeFileSync(bad,'1');
  const failed=await h.dispatch(args);
  assert.equal(failed.state,'lost'); assert.ok(!failed.answer);
  fs.unlinkSync(bad);
  fs.writeFileSync(hold,'1'); t.after(()=>fs.rmSync(hold,{force:true}));
  const waiting=h.dispatch(args);
  await until(()=>h.calls().filter(x=>x.method==='session/prompt').length===2);
  try {
    const busy=await h.dispatch(args);
    assert.equal(busy.state,'lost');
  } finally { fs.unlinkSync(hold); }
  assert.equal((await waiting).answer,'second');
  assert.equal(h.calls().filter(x=>x.method==='session/new').length,1);
  assert.equal(h.calls().filter(x=>x.method==='session/prompt').length,2);
});
