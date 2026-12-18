import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { stageFlow } from '../src/core/stage-flow.js';
import { stageRoutes, devicePage, nodeOf } from '../src/core/pages.js';
import { stageCells, stagePath } from '../src/core/layout.js';
import { canTake } from '../src/core/names.js';
import { mountStageSplit, stageSplit } from '../src/views/stage-split.js';
import { NOW } from './helpers.mjs';

function workspace() {
  const s = createStore(createMock(NOW, { workspace: true }));
  s.addAgent({agent:'minimax'});
  s.addAgent({agent:'claude',places:['cli']});
  s.addAgent({agent:'cursor',places:['acp']});
  return s;
}

test('进入指挥台和恢复总览时，路径栏有内容，地图不自动聚焦，两个指挥各自连向所有可接活的本机端点', () => {
  const s = workspace(), st = s.state, stage = st.ui.stage;
  assert.deepEqual(stage.sel,{t:'overview'});
  assert.equal(st.settings.stageLayout,'left');
  assert.equal(st.settings.lines,'pixel');
  assert.equal(stageFlow(st,stage.sel).chain.id,'t-brief');
  const p = devicePage(st, st.home), endpoints = [p.center, ...p.nodes];
  const check = () => {
    const edges = stageRoutes(st,p);
    for (const source of ['claude','codex']) {
      const a = endpoints.findIndex(n => n.a === source && n.dev === st.home);
      const reachable = st.CONN[st.home].filter(c => canTake(c) && c.a !== source).map(c => c.a);
      assert.ok(reachable.includes('cursor') && reachable.includes('minimax'));
      for (const receiver of reachable) {
        const b = endpoints.findIndex(n => n.a === receiver && n.dev === st.home);
        assert.equal(edges.filter(edge => edge.a === a && edge.b === b).length,1,source+' → '+receiver);
      }
    }
    assert.equal(edges.some(r=>r.a===r.b), false);
    const incoming = edges.filter(r=>endpoints[r.b].a==='minimax');
    assert.equal(incoming.length,2);
    assert.deepEqual(incoming.map(r=>r.lane).sort(),[-1,1]);
  };
  check();
  s.select({t:'session',id:'s2'},{id:'t-mini',reply:true});
  const selected = stageFlow(st,stage.sel,stage.flow);
  assert.equal(selected.event.back,true);
  const focused = stageRoutes(st,p,nodeOf(p,'s2'),selected.chain.rows,selected.event);
  const path = focused.find(r=>r.task==='t-mini');
  assert.deepEqual([path.from,path.to,path.state],['minimax','codex','return']);
  assert.ok(focused.filter(r=>r.state==='available').every(r=>r.from==='codex'));
  s.select({t:'overview'});
  assert.deepEqual(stage.flow,{});
  check();
  s.select({t:'session',id:'s1'},{chain:'t-brief'});
  s.setPage(1);
  assert.deepEqual(stage.sel,{t:'overview'});
  assert.deepEqual(stage.flow,{});
  assert.equal(stageFlow(st,stage.sel).scope.d,'win');
});

test('同对端点同时有活跃和历史任务，单击历史回信时优先所选路径，取消焦点后仍能看到正在做的', () => {
  const st=workspace().state, p=devicePage(st,st.home);
  const old=st.T.find(t=>t.id==='t-mini');
  st.T.unshift({...old,id:'busy',state:'delivered',reply:''});
  const selected=stageFlow(st,{t:'overview'},{id:old.id,reply:true});
  const trace=stageRoutes(st,p,-1,selected.chain.rows,selected.event);
  assert.equal(trace.at(-1).task,old.id);
  assert.equal(trace.at(-1).state,'return');
  assert.equal(trace.some(e=>e.task==='busy'),false);
  assert.equal(stageRoutes(st,p).find(e=>e.task==='busy').state,'live');
});

test('折线、曲线和直线都从头像边缘出发，同一接收方两条线错开，跨列绕过其他节点', () => {
  const pts = [[60,50],[60,200],[300,140]].map(([cx,cy])=>({cx,cy,rx:24,ry:24}));
  const boxes = pts.map(({cx,cy})=>({x:cx,y:cy+14,w:90,h:104,c:[cx,cy]}));
  const d = new Set();
  for(const style of ['pixel','arc','direct']) {
    const a=stagePath(pts,boxes,[0,2],style,-1), b=stagePath(pts,boxes,[1,2],style,1);
    assert.equal(a.g[0],89);
    assert.equal(a.g[2],271);
    assert.ok(b.g[3]>a.g[3] && b.g[3]-a.g[3]<=16);
    assert.doesNotMatch(a.d,/NaN|undefined/);
    if(style==='arc') assert.match(a.d,/C/);
    if(style==='direct') assert.doesNotMatch(a.d,/[QC]/);
    if(style==='pixel') assert.match(a.d,/Q/);
    d.add(a.d);
    const middle={x:180,y:100,w:80,h:100,c:[1,0]};
    const around=stagePath(pts,[...boxes,middle],[0,2],style);
    assert.ok(style==='arc' ? around.d.includes(' H') : around.d.split(' L').length>2);
    const open=stagePath(pts,[...boxes,{...middle,y:310}],[0,2],style);
    if (style!=='pixel') assert.equal(open.d,stagePath(pts,boxes,[0,2],style).d);
  }
  assert.equal(d.size,3);
});

test('面板宽度随窗口暂时约束，收起与仅时间线对应不同状态', () => {
  assert.equal(stageSplit(0,1080,1280).size,344);
  assert.equal(stageSplit(460,610,960).size,264);
  assert.equal(stageSplit(460,1080,1280).size,460);
  assert.equal(stageSplit(600,1080,1280).size,540);
  assert.equal(stageSplit(299,980,1280).compact,true);
  assert.equal(stageSplit(300,980,1280).compact,false);
  assert.equal(stageSplit(238,980,1280,false).value,0);
  assert.equal(stageSplit(0,710,794).drawer,true);
});

test('拖边缘、取消、收起再拉出、键盘与双击重置均不用关闭按钮，离开后解除事件', ctx => {
  const win=Object.assign(new EventTarget(),{innerWidth:1280});
  globalThis.window=win;
  globalThis.ResizeObserver=class {observe(){} disconnect(){}};
  ctx.after(()=>{delete globalThis.window;delete globalThis.ResizeObserver;});
  const classes=new Set(), attrs=new Map(), grip=new EventTarget();
  const wrap={clientWidth:1080,style:{setProperty(){}},classList:{
    toggle:(name,on)=>on?classes.add(name):classes.delete(name),
    add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)
  }};
  let captured=false;
  Object.assign(grip,{setAttribute:(k,v)=>attrs.set(k,v),setPointerCapture:()=>{captured=true;},
    releasePointerCapture:()=>{captured=false;},hasPointerCapture:()=>captured,focus(){}});
  const main={querySelector:sel=>sel==='#stage-wrap'?wrap:sel==='#stage-grip'?grip:true};
  const s=workspace(), stage=s.state.ui.stage;
  const split=mountStageSplit(main,s,()=>{});
  const fire=(type,x=0,key='')=>grip.dispatchEvent(Object.assign(new Event(type),{isPrimary:true,pointerId:5,clientX:x,key}));
  const key=k=>fire('keydown',0,k);
  const drag=(a,b,end='pointerup')=>{fire('pointerdown',a);fire('pointermove',b);fire(end,b);};
  assert.equal(attrs.get('aria-valuenow'),'344');
  s.set('ui.stage.flow',{tab:'sessions',id:'t-mini'});
  drag(844,955,'pointercancel');
  assert.deepEqual(stage.flow,{tab:'sessions',id:'t-mini'});
  assert.equal(stage.width,0);
  assert.equal(classes.has('si-slim'),false);
  drag(844,955);
  assert.equal(stage.width,233);
  assert.equal(stage.flow.tab,'path');
  assert.ok(classes.has('si-slim'));
  drag(955,1050);
  assert.equal(stage.insp,false);
  assert.ok(classes.has('insp-fold'));
  assert.equal(attrs.get('aria-valuenow'),'0');
  drag(1199,780);
  assert.equal(stage.width,419);
  assert.equal(stage.insp,true);
  assert.equal(captured,false);
  key('ArrowRight');assert.equal(stage.width,403);
  key('Home');assert.equal(stage.insp,false);
  key('Enter');assert.equal(stage.insp,true);
  key('End');assert.equal(stage.width,540);
  fire('dblclick');assert.equal(stage.width,0);
  fire('pointerdown',844);fire('pointermove',984);key('Escape');
  assert.equal(captured,false);
  assert.equal(attrs.get('aria-valuenow'),'344');
  split.stop();
  key('Home');assert.equal(stage.insp,true);
});

test('空间足够时两位指挥从相对两侧派活，经 Codex 的远端放在 Codex 一侧，预留用户拖过的位置',()=>{
  const st=workspace().state,p=devicePage(st,st.home);
  const cells=stageCells({cols:5,rows:3},p), at=id=>cells[nodeOf(p,id)].c;
  assert.deepEqual(at('s1'),[0,1]);
  assert.deepEqual(at('s2'),[3,1]);
  assert.equal(cells.at(-1).c[0],4);
  assert.ok(cells.slice(2,-1).every(item=>[1,2].includes(item.c[0])));
  assert.deepEqual(stageCells({cols:5,rows:3},p,[[2,1]])[0].c,[2,1]);
});
