import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, pigeon, deadPort } from './helpers.mjs';
import { consumeTrial } from '../scripts/lib/image-trial.mjs';
import { imageProduct } from '../scripts/lib/image-product.mjs';

const id = 'pg-picf0a1b2c3d4e5f678';
async function fixture(t) {
  const e=makeEnv({settings:{connect:{v:1},leads:[{agent:'claude',loft:'local'}],
    agents:{claude:{added:{places:['plugin']}},codex:{added:{places:[]}}},
    codex:{imageCopy:true,imageMode:'api',imageTransparent:true},outputs:{keepDays:0}}});
  t.after(e.cleanup);
  e.env.TMPDIR=e.root;
  e.env.PIGEON_PORT=String(await deadPort());
  const dir=path.join(e.pigeonHome,'runs'), ticket=path.join(dir,'.image-check-'+id);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(ticket,id,{mode:0o600});
  const start=(extra={},args=[])=>pigeon(['image-check',id,'--json',...args],{...e.env,FAKE_CODEX_OUT:'demo.png',...extra});
  const calls=()=>e.calls().filter(c=>c.argv[0]==='exec');
  return {e,start,dir,ticket,calls};
}

test('试画需要真实入口身份，一次性编号不允许额外参数、跨目录或过期票据', async t=>{
  const {e,start,dir,ticket,calls}=await fixture(t);
  assert.equal((await start({CLAUDE_CODE_SESSION_ID:''})).code,64);
  assert.equal((await start({},['--cwd',e.root])).code,64);
  assert.equal((await start({},['--model','unsafe'])).code,64);
  assert.equal(consumeTrial('../'+id,dir),false);
  assert.equal(consumeTrial(id,dir,Date.now()+601000),false);
  assert.equal(consumeTrial(id,dir),true);
  assert.equal(consumeTrial(id,dir),false);
  const outside=path.join(e.root,'unrelated');
  fs.writeFileSync(outside,id);
  fs.symlinkSync(outside,ticket);
  assert.equal(consumeTrial(id,dir),false);
  assert.equal(fs.readFileSync(outside,'utf8'),id);
  assert.equal(calls().length,0);
});

test('试画复用本机 Codex，禁止复制到项目、另走 API 或重复派单',async t=>{
  const {start,ticket,calls,dir}=await fixture(t);
  const r=await start();
  assert.equal(r.code,0,r.stdout+r.stderr);
  const res=JSON.parse(r.stdout);
  assert.equal(res.status,'done'); assert.equal(res.id,id);
  assert.deepEqual(res.copied,[]); assert.equal(res.outputs.length,1);
  assert.equal(fs.existsSync(ticket),false);
  assert.deepEqual(imageProduct(res.outputs[0]),{name:'demo.png',format:'png',width:1,height:1});
  const meta=JSON.parse(fs.readFileSync(path.join(dir,id+'.meta.json')));
  assert.equal(meta.imageCheck,true); assert.equal(meta.from.agent,'claude');
  assert.ok(meta.from.session);assert.equal(fs.existsSync(meta.cwd),false);
  assert.equal(fs.existsSync(path.join(dir,id+'.order.json')),false);
  const cmd=calls()[0];
  assert.ok(cmd.argv.includes('--ephemeral'));
  assert.doesNotMatch(cmd.argv.at(-1),/用户已确认走 API/);
  assert.equal((await start()).code,64);assert.equal(calls().length,1);
});

test('冒名图片和文字说明不能交付，任务历史如实标为失败', async t=>{
  const {start,dir}=await fixture(t);
  const r=await start({FAKE_CODEX_OUT:'invalid.png,notes.txt'});
  assert.equal(r.code,4,r.stdout+r.stderr);
  const res=JSON.parse(r.stdout);
  assert.equal(res.status,'failed'); assert.equal(res.warning,'no_images');
  assert.deepEqual(res.files,[]);assert.deepEqual(res.copied,[]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,id+'.meta.json'))).status,'failed');
});

test('损坏 PNG、符号链接和硬链接均不能充当收件箱图片', async t=>{
  const {e,start}=await fixture(t);
  const p=JSON.parse((await start()).stdout).outputs[0], b=fs.readFileSync(p);
  const other=path.join(e.root,'other.png');
  fs.writeFileSync(other,b.subarray(0,b.length-6));assert.equal(imageProduct(other),null);
  b[44]^=1;fs.writeFileSync(other,b);assert.equal(imageProduct(other),null);
  const link=path.join(e.root,'linked.png');
  fs.symlinkSync(p,link);assert.equal(imageProduct(link),null);
  fs.unlinkSync(link);fs.linkSync(p,link);assert.equal(imageProduct(link),null);
});

test('图片副本不能通过自定义目录、目录链接或收件箱子路径写到另一个项目', async t=>{
  const {e,start}=await fixture(t);
  const {copyToProject}=await import('../scripts/lib/outputs.mjs');
  const result=JSON.parse((await start()).stdout);
  const project=path.join(e.root,'project'),other=path.join(e.root,'other');
  for (const dir of [project,other]) fs.mkdirSync(dir);
  fs.symlinkSync(other,path.join(project,'.local'),'dir');
  const copy=(dest,files=result.outputs)=>copyToProject(files,result.out_dir,project,dest);
  for (const dest of ['../other',other,'C:\\other','..\\other','.local/generated']) {
    const r=copy(dest);
    assert.equal(r.copied.length,0,dest);assert.equal(r.errors.length,1);
  }
  assert.deepEqual(fs.readdirSync(other),[]);
  assert.equal(copy('art',[path.join(e.root,'outside.png')]).copied.length,0);
  assert.equal(copy('art').copied.length,1);
  assert.equal(copy('art').copied.length,1);
  assert.deepEqual(fs.readdirSync(path.join(project,'art')),['demo.png']);
});
