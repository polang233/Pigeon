import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { progressOf, reapAll } from '../../plugin/scripts/lib/post/progress.mjs';
import { readFrom, readTurns, digest, localProgress } from '../../plugin/scripts/lib/rollout.mjs';
import { relayProgress, loftsProgress } from '../../plugin/scripts/lib/relay.mjs';

function isolated(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-performance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { HOME:root, PIGEON_HOME:root, PIGEON_SETTINGS_FILE:path.join(root,'settings.json'), PIGEON_PORT:'59321' };
  for (const [k,v] of Object.entries(env)) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  fs.writeFileSync(path.join(root, '.pigeon-data'), '{}');
  return root;
}

const task = i => ({ band: 'b-' + i.toString(16).padStart(10,'0'), state:'queued', created: Date.now()-180000,
  via:'queue', from:{agent:'you'}, to:{agent:'codex'}, track:{asker:1} });

test('在途任务的看护都在时，reapAll 只读一次账本', async t => {
  const file = path.join(isolated(t), 'journal.json');
  const notes = Array.from({length:400},(_, i) => ({ ...task(i), track: { watcher: process.pid } }));
  fs.writeFileSync(file, JSON.stringify({version:1,notes}));
  const reader = t.mock.method(fs,'readFileSync');
  assert.equal(await reapAll(),0);
  assert.equal(reader.mock.calls.filter(c=>c.arguments[0]===file).length,1);
});

for (const ordinal of [1, 2]) test('回收前看护刚登记，保留任务 · ' + (ordinal === 1 ? '快照后' : '复读后拿锁前'), async t => {
  const file = path.join(isolated(t), 'journal.json');
  const note = task(1), write = () => fs.writeFileSync(file, JSON.stringify({version:1, notes:[note]}));
  write();
  let reads = 0;
  const read = fs.readFileSync;
  t.mock.method(fs,'readFileSync',(p,...args)=>{
    const result = read(p,...args);
    if (p === file && ++reads === ordinal) {
      note.track.watcher = process.pid;
      write();
    }
    return result;
  });
  assert.equal(await reapAll(),0);
  assert.ok(reads >= ordinal);
  assert.deepEqual(JSON.parse(read(file)).notes,[note]);
});

const band = 'b-1234567890';
const event = payload => JSON.stringify({type:'event_msg', payload}) + '\n';
const start = id => event({type:'task_started',turn_id:id}) + event({type:'user_message',message:band});
const done = id => event({type:'task_complete',turn_id:id,last_agent_message:'收到 🐦'});
const local = (file, offset=0) => ({band, via:'queue', to:{session:'thread'}, track:{rollout:file,offset}});

test('rollout 不变时十次跟进只读一遍，追加时只解析新增事件', t => {
  const file = path.join(isolated(t),'rollout');
  const first = start('one') + event({type:'agent_message',message:'中'.repeat(8000)});
  fs.writeFileSync(file,first);
  const note = local(file);
  let bytes=0, parsed=0;
  const read=fs.readSync, parse=JSON.parse;
  t.mock.method(fs,'readSync',(...args)=>{const n=read(...args);bytes+=n;return n;});
  t.mock.method(JSON,'parse',(s,...args)=>{if(s.includes('event_msg')) parsed++;return parse(s,...args);});
  for(let i=0;i<10;i++) assert.equal(progressOf(note).state,'delivered');
  assert.equal(bytes,Buffer.byteLength(first));
  assert.equal(parsed,3);
  fs.appendFileSync(file,done('one'));
  assert.equal(progressOf(note).state,'home');
  assert.equal(parsed,4);
});

test('rollout 截断、同名替换、起点变化和原地重写后不沿用旧轮次', t => {
  const file=path.join(isolated(t),'stream'), note=local(file);
  fs.writeFileSync(file,start('one')+done('one'));
  assert.equal(progressOf(note).state,'home');
  fs.truncateSync(file,0);
  assert.equal(progressOf(note).state,'');
  fs.appendFileSync(file,start('two'));
  assert.equal(progressOf(note).turn,'two');
  fs.writeFileSync(file+'.tmp',start('tri'));
  fs.renameSync(file+'.tmp',file);
  assert.equal(progressOf(note).turn,'tri');
  fs.writeFileSync(file,start('new')+done('new'));
  assert.equal(progressOf(note).turn,'new');
  const padding = event({type:'agent_message',message:'相同的尾部'.repeat(100)});
  fs.writeFileSync(file,start('new')+padding);
  assert.equal(progressOf(note).turn,'new');
  fs.writeFileSync(file,start('alt')+padding+done('alt'));
  assert.equal(progressOf(note).turn,'alt');
  const at=fs.statSync(file).size;
  fs.appendFileSync(file,start('end'));
  assert.equal(progressOf(local(file,at)).turn,'end');
  assert.equal(progressOf(note).turn,'alt');
  fs.unlinkSync(file);
  assert.equal(progressOf(note).state,'');
});

test('看护进程重启后从交接起点重新读，账本没有新增游标字段', t => {
  const root=isolated(t), file=path.join(root,'rollout'), journal=path.join(root,'journal.json');
  const old=start('old')+done('old');
  fs.writeFileSync(file,old+start('new'));
  const note={...task(0),...local(file,Buffer.byteLength(old)),state:'delivered'};
  note.track.turn='new';
  const initial=JSON.stringify({version:1,notes:[note]});
  fs.writeFileSync(journal,initial);
  const url=new URL('../../plugin/scripts/lib/post/progress.mjs',import.meta.url).href;
  const code=`import { step } from ${JSON.stringify(url)};console.log((await step('${band}')).state)`;
  const check=()=>execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:root,encoding:'utf8'}).trim();
  assert.equal(check(),'delivered');
  assert.equal(fs.readFileSync(journal,'utf8'),initial);
  fs.appendFileSync(file,done('new'));
  assert.equal(check(),'home');
  assert.deepEqual(JSON.parse(fs.readFileSync(journal)).notes[0].track,note.track);
});

test('rollout 随机字节切块，半行、跨块中文、多轮和中继结果每次等于全量解析', async t => {
  const file=path.join(isolated(t),'stream');
  const prefix=Buffer.from(start('跳过')+done('跳过'));
  const rpc=(tool,args,result)=>event({type:'item_completed',item:{type:'McpToolCall',server:'codex_app',tool,arguments:args,status:'completed',result:{structuredContent:result}}});
  const data=Buffer.from(start('一')+'bad json\n'+event({type:'agent_message',message:'中文 🐦'})+
    rpc('send_message_to_thread',{threadId:'thread'},{threadId:'thread'})+
    rpc('wait_threads',{}, {polls:[{thread:{id:'thread'},latestAssistantMessage:{text:'收到🐦',phase:'final_answer'}}]})+
    event({type:'task_started',turn_id:'二'})+event({type:'user_message',message:band})+
    event({type:'user_message',turn_id:'一',message:'插回第一轮'})+done('二')+
    event({type:'task_complete',turn_id:'一',error:{message:'错误一'},last_agent_message:'仍有回复'})+
    event({type:'turn_aborted',turn_id:'一',reason:'错误二'})+done('一')+'未结束');
  const note=local(file,prefix.length);
  const relay={...note,via:'relay',track:{relay_rollout:file,relay_offset:prefix.length}};
  for (let seed=1;seed<=6;seed++) {
    fs.writeFileSync(file,prefix);
    let random=seed;
    for(let i=0;i<data.length;){
      random=(Math.imul(random,1664525)+1013904223)>>>0;
      const end=Math.min(data.length,i+(seed===1?1:1+random%63));
      fs.appendFileSync(file,data.subarray(i,end));
      i=end;
      const {lines}=readFrom(file,prefix.length);
      const result=readTurns(file,prefix.length);
      assert.deepEqual(result.turns,digest(lines).turns);
      assert.deepEqual(progressOf(note),{...localProgress(lines,band),rollout:file});
      assert.deepEqual(progressOf(relay),relayProgress(lines,band,{threadId:'thread'}));
      assert.deepEqual(loftsProgress(result,band),loftsProgress(lines,band));
    }
    assert.equal(progressOf({...note,track:{...note.track,method:'exec'}}).error,'错误一');
  }
});

test('trail 按打码后的 UTF-8 字节和换行计量，只保留完整 JSON 行', async t => {
  const {trailTee}=await import('../../plugin/scripts/lib/trail.mjs');
  const root=isolated(t), file=path.join(root,'trails',band+'.jsonl');
  const cap=4*1024*1024;
  const line=JSON.stringify({text:'中文 🐦'.repeat(1200)});
  const secret=JSON.stringify({text:'sk-'+'x'.repeat(80)});
  const masked=JSON.stringify({text:'‹API key 已打码›'});
  const tee=trailTee(band);
  const count=Math.floor((cap-Buffer.byteLength(masked)-1)/(Buffer.byteLength(line)+1));
  const padding=cap-(Buffer.byteLength(line)+1)*count-Buffer.byteLength(masked)-2;
  try {
    for(let i=0;i<count;i++) tee.line(line);
    tee.line('"'+'a'.repeat(padding-2)+'"');
    tee.line(secret);
    tee.line(JSON.stringify({text:'溢出'}));
  } finally { tee.close(); }
  const data=fs.readFileSync(file);
  assert.equal(data.length,cap);
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
  assert.ok(text.endsWith(masked+'\n'));
  for(const row of text.trimEnd().split('\n')) JSON.parse(row);
  const again=trailTee(band);
  try { again.line('{}'); } finally { again.close(); }
  assert.equal(fs.statSync(file).size,cap);
});

test('trail 剩余空间装不下换行或表情时跳过整行，后面的短行仍可写', async t => {
  const {trailTee}=await import('../../plugin/scripts/lib/trail.mjs');
  const root=isolated(t), file=path.join(root,'trails',band+'.jsonl');
  const cap=4*1024*1024, tee=trailTee(band);
  try {
    tee.line('"'+'a'.repeat(cap-9)+'"');
    tee.line('"🐦"');
    tee.line('123456');
    tee.line('12345');
  } finally { tee.close(); }
  const data=fs.readFileSync(file);
  assert.equal(data.length,cap);
  assert.equal(data.subarray(-6).toString(),'12345\n');
});
