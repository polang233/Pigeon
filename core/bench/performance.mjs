// 仓库根目录执行 node core/bench/performance.mjs reap .local/core-ts/baseline-J3 5
// 可选 reap、lofts、lofts-busy、rollout、trail，最后加 pilot 只跑基线。
// 每档只造一份数据。每次测量用新进程，交替交换基线和当前版的先后次序。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const [item, baseline, count = '5', mode] = process.argv.slice(2);
const MiB = 1024 * 1024;
const sizes = [[50, 1], [400, 20], [2000, 100]];
const band = 'b-0000000000';
const median = values => {
  values.sort((a,b) => a-b);
  const mid = values.length >> 1;
  return (values[mid] + values[values.length % 2 ? mid : mid-1]) / 2;
};

function prepare(home, tasks, size) {
  const data = path.join(home, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, '.pigeon-data'), '{}');
  fs.writeFileSync(path.join(home, 'settings.json'), '{"version":1}');
  const updated = Date.now() - 180000;
  const notes = Array.from({length:tasks}, (_, i) => ({
    band: 'b-' + i.toString(16).padStart(10, '0'), kind: 'send', state: 'delivered', via: 'queue',
    created: updated, updated, from: {agent:'you', loft:'local'}, to: {agent:'codex', loft:'local', session:'thread'},
    track: {machine:os.hostname(), watcher:process.pid, turn:'one', rollout:path.join(home,'rollout.jsonl'), offset:0},
  }));
  fs.writeFileSync(path.join(data,'journal.json'), JSON.stringify({version:1,notes}));
  const event = payload => JSON.stringify({type:'event_msg',payload:{turn_id:'one',...payload}}) + '\n';
  const head = event({type:'task_started'}) + event({type:'user_message',message:band});
  const line = event({type:'agent_message',message:'这是一条过程记录。'.repeat(128)});
  const file = path.join(home, 'rollout.jsonl');
  const fd = fs.openSync(file, 'w');
  fs.writeSync(fd,head);
  let left = size*MiB - Buffer.byteLength(head);
  const block = line.repeat(64);
  for (const part of [block,line]) {
    const n = Buffer.byteLength(part);
    while (left >= n) { fs.writeSync(fd,part); left -= n; }
  }
  if (left) fs.writeSync(fd,' '.repeat(left-1)+'\n');
  fs.closeSync(fd);
  assert.equal(fs.statSync(file).size, size*MiB);
  if (item.startsWith('lofts')) {
    const codex = path.join(home,'codex');
    fs.mkdirSync(codex);
    const sql = `CREATE TABLE threads(id,rollout_path,title,cwd,source,approval_mode,archived,updated_at_ms,updated_at,name,project_id);
      CREATE TABLE projects(id,name,position); CREATE TABLE project_roots(project_id,path);
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${tasks})
      INSERT INTO threads SELECT i,'','对话 '||i,'/tmp','vscode','on-request',0,i,i,'','' FROM n;`;
    const db = spawnSync('sqlite3',[path.join(codex,'state_5.sqlite'),sql]);
    assert.equal(db.status,0,String(db.stderr));
    const sample = zlib.zstdCompressSync(Buffer.from('{"type":"session","id":"fixture","cwd":"/tmp"}\n'));
    for (let i=0; i<tasks; i++) {
      const folder = path.join(home,'dsh','sessions','p','session-'+i);
      fs.mkdirSync(folder,{recursive:true});
      fs.writeFileSync(path.join(folder,'session.v4.jsonl.zstd'),sample);
    }
    fs.writeFileSync(path.join(data,'lofts.json'),'{"lofts":[]}');
    if (item === 'lofts-busy') {
      const daemon = path.join(home,'agy','daemon');
      fs.mkdirSync(daemon,{recursive:true});
      fs.writeFileSync(path.join(daemon,'hub_fake.json'),'{"httpPort":1,"csrfToken":"fixture"}');
      const trajectorySummaries = Object.fromEntries(Array.from({length:15},(_, i)=>['s'+i,{status:'RUNNING'}]));
      // 只启动临时替身，不请求任何服务。额外保留进程创建及管道开销。
      fs.writeFileSync(path.join(home,'curl'),`#!/bin/sh
/bin/sleep 0.005
case "$*" in
  *GetAllCascadeTrajectories*) echo '${JSON.stringify({trajectorySummaries})}' ;;
  *) echo '{"steps":[]}' ;;
esac
`,{mode:0o700});
    }
  }
}

async function sample() {
  const lib = path.resolve(baseline,'plugin/scripts/lib');
  const load = name => import(pathToFileURL(path.join(lib,name+'.mjs')));
  const home = process.env.HOME, journal = path.join(home,'data/journal.json');
  assert.match(path.basename(home), /^pigeon-bench-/);
  assert.equal(process.cwd(), fs.realpathSync(home));
  assert.equal(process.env.PIGEON_HOME, path.join(home,'data'));
  assert.equal(process.env.PIGEON_PORT, '59321');
  const rollout = path.join(home,'rollout.jsonl');
  let reads = 0, bytes = 0, nested = 0;
  const readFile = fs.readFileSync, read = fs.readSync, open = fs.openSync, close = fs.closeSync;
  const tracked = new Set();
  // 统计目标文件的逻辑读取，readFileSync 内部的 readSync 不重复计数。
  // 设备列表另计 sqlite3 和 curl 的响应字节，无法由这里推断 SQLite 的物理读盘量。
  const target = p => item.startsWith('lofts') ? typeof p === 'string' && p.startsWith(home+'/') : item === 'reap' ? p === journal : p === rollout;
  fs.openSync = (p,...rest) => { const fd = open(p,...rest); if (target(p)) tracked.add(fd); return fd; };
  fs.closeSync = fd => { tracked.delete(fd); return close(fd); };
  fs.readFileSync = (p,...args) => {
    nested++;
    try {
      const result = readFile(p,...args);
      if (target(p)) { reads++; bytes += Buffer.byteLength(result); }
      return result;
    } finally { nested--; }
  };
  fs.readSync = (fd,...args) => {
    const n = read(fd,...args);
    if (!nested && tracked.has(fd)) { reads++; bytes += n; }
    return n;
  };

  let action;
  if (item === 'reap') {
    const {reapAll} = await load('post/progress');
    action = async () => { assert.equal(await reapAll(),0); return {}; };
  } else if (item === 'rollout') {
    const {step} = await load('post/progress');
    action=async()=>{
      for (let i=0; i<10; i++) {
        const note=await step(band);
        assert.equal(note.state,'delivered');
        assert.equal(note.track.turn,'one');
      }
      return {};
    };
  } else if (item === 'trail') {
    const {trailTee,trailsDir}=await load('trail');
    const file=path.join(trailsDir(),band+'.jsonl');
    fs.rmSync(file,{force:true});
    action=async()=>{
      // 输入来自同一份中文 JSONL，分别统计输入和真正写到过程文件的字节数。
      const fd=fs.openSync(rollout,'r'), buf=Buffer.alloc(256*1024);
      const tee=trailTee(band), decoder=new StringDecoder('utf8');
      let pending='', n;
      try {
        while((n=fs.readSync(fd,buf,0,buf.length,null))) {
          const lines=(pending+decoder.write(buf.subarray(0,n))).split('\n');
          pending=lines.pop();
          for(const line of lines) tee.line(line);
        }
        tee.line(pending+decoder.end());
      } finally { fs.closeSync(fd); tee.close(); }
      return {written:fs.statSync(file).size};
    };
  } else if (item.startsWith('lofts')) {
    let sqlMs=0, rpcMs=0, sql=0, rpc=0, started=0;
    const sync=cp.spawnSync, exec=cp.execFileSync, asyncExec=cp.execFile;
    cp.execFileSync=(file,...args)=>{
      const t=performance.now(), out=exec(file,...args);
      if(file==='sqlite3'){sql++;sqlMs+=performance.now()-t;reads++;bytes+=Buffer.byteLength(out);}
      return out;
    };
    cp.spawnSync=(file,...args)=>{
      const t=performance.now(), out=sync(file,...args);
      if(file==='curl'){rpc++;rpcMs+=performance.now()-t;reads++;bytes+=Buffer.byteLength(out.stdout);}
      return out;
    };
    cp.execFile=(file,args,opts,cb)=>{
      const t=performance.now();
      return asyncExec(file,args,opts,(err,stdout,stderr)=>{
        if(file==='curl'){rpc++;rpcMs+=performance.now()-t;reads++;bytes+=Buffer.byteLength(stdout);}
        cb(err,stdout,stderr);
      });
    };
    syncBuiltinESMExports();
    const {createMcpHandler}=await load('../mcp');
    const h=createMcpHandler({probe:true});
    const ping=Promise.withResolvers();
    // 第一次读设置后即将开始本地枚举。在下一轮事件循环发送 ping，计入它等待主线程的时间。
    const reader=fs.readFileSync;
    fs.readFileSync=(p,...args)=>{
      const out=reader(p,...args);
      if(p===process.env.PIGEON_SETTINGS_FILE && !started) {
        started=performance.now();
        setImmediate(async()=>{await h({jsonrpc:'2.0',id:2,method:'ping'});ping.resolve(performance.now()-started);});
      }
      return out;
    };
    action=async()=>{
      reads=bytes=0;
      const r=await h({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'pigeon_lofts',arguments:{limit:1}}});
      assert.ok(!r.result.isError,r.result.content[0].text);
      assert.equal(JSON.parse(r.result.content[0].text).lofts[0].totalSessions,item==='lofts-busy'?70:55);
      const pingMs=await ping.promise;
      h.stop();
      return {pingMs,sql,sqlMs,rpc,rpcMs};
    };
  } else throw new Error(item);
  const start = performance.now();
  const extra = await action();
  console.log(JSON.stringify({ms:performance.now()-start,reads,bytes,peakKiB:process.resourceUsage().maxRSS,...extra}));
}

if (mode === 'sample') await sample();
else {
  const runs = Number(count);
  assert.ok(Number.isInteger(runs) && runs>0);
  for (const [tasks,size] of sizes) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-bench-'));
    try {
      prepare(home,tasks,size);
      const env = { HOME:home, USERPROFILE:home, TMPDIR:home, PIGEON_PORT:'59321',
        PATH:home+':/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', PIGEON_HOME:path.join(home,'data'),
        PIGEON_SETTINGS_FILE:path.join(home,'settings.json'), CODEX_HOME:path.join(home,'codex'),
        PIGEON_BIN_DIRS:home,PIGEON_APPS_DIRS:home,PIGEON_AGY_HOME:path.join(home,'agy'),
        PIGEON_AGY_CLI_HOME:path.join(home,'agy-cli'), DSH_HOME:path.join(home,'dsh'), PIGEON_NO_WAKE:'1',
        PIGEON_SYSTEM_LANGS:'zh-Hans' };
      const results = {before:[], after:[]};
      for(let i=0;i<runs;i++) {
        const order = mode==='pilot'?['before']:i%2?['after','before']:['before','after'];
        for(const key of order) {
          const tree=path.resolve(key==='before'?baseline:'.');
          const r=spawnSync(process.execPath,[import.meta.filename,item,tree,String(tasks),'sample'],
            {cwd:home, env,timeout:55000,encoding:'utf8'});
          assert.ifError(r.error);
          assert.equal(r.status,0,r.stderr);
          results[key].push(JSON.parse(r.stdout));
        }
      }
      for(const [key,rows] of Object.entries(results)) if (rows.length) {
        const med = Object.fromEntries(Object.keys(rows[0]).map(k=>[k,median(rows.map(r=>r[k]))]));
        console.log(JSON.stringify({item,tasks,size,runs,key,med,rows}));
      }
    } finally { fs.rmSync(home,{recursive:true,force:true}); }
  }
}
