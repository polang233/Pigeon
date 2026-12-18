import test from 'node:test';
import assert from 'node:assert/strict';
import { layouts, pinKey, commandLayout, commandGrid, commandCells, commandEdges, commandWires } from '../src/core/command-layout.js';
import { cellsOf, cellXY, roundedSegments } from '../src/core/layout.js';
import { devicePage, stageRoutes } from '../src/core/pages.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { NOW } from './helpers.mjs';

function example() {
  const s=createStore(createMock(NOW,{workspace:true}));
  s.addAgent({agent:'minimax'});
  s.addAgent({agent:'claude',places:['cli']});
  s.addAgent({agent:'cursor',places:['acp']});
  const p=devicePage(s.state,s.state.home);
  return {s,p,nodes:[p.center,...p.nodes],routes:stageRoutes(s.state,p)};
}

function make(layout, prefs={}, pins={}, w=696, h=487) {
  const {p,nodes,routes}=example();
  const G=commandGrid(w,h,prefs,{leads:2,count:nodes.length,leaves:5,
    cellHeight:layout==='left'?90:132,cellWidth:layout==='left'?206:w<610?100:122},nodes,layout);
  const cells=commandCells(G,p,pins,layout);
  const boxes=cells.map(({c,span})=>{
    const [x,y]=cellXY(G,c,span);
    return {x,y,c,w:108,h:106};
  });
  const avatars=boxes.map(o=>({cx:o.x,cy:o.y,rx:28,ry:28}));
  const render=(options={})=>commandWires(nodes,avatars,boxes,routes,
    {layout,height:G.H,focus:-1,style:'arc',...options});
  return {G,cells,boxes,avatars,render};
}

test('默认两位指挥在左，收件人依次排在右列，窄窗滚动而不挤到同一格',()=>{
  assert.equal(commandLayout({}),'left');
  assert.equal(commandLayout({stageLayout:'unsupported'}),'left');
  for(const width of [380,650,960]) {
    const {cells,G}=make('left',{}, {},width);
    assert.ok(cells.slice(0,2).every(o=>o.c[0]===0));
    assert.deepEqual(cells.slice(2).map(o=>o.c),[0,1,2,3,4].map(i=>[G.cols-1,i]));
    assert.equal(G.H,487);
    if (width>=650) assert.equal(G.W,width);
  }
});

test('上下布局沿水平轴镜像，移到另一侧时仍朝头像进出',()=>{
  const top=make('top'), bottom=make('bottom');
  for (let i=0;i<top.cells.length;i++) {
    const [x,y]=top.cells[i].c;
    assert.equal(y,i<2?0:top.G.rows-1);
    assert.deepEqual(bottom.cells[i].c,[x,top.G.rows-1-y]);
  }
  for(const [layout,sign] of [[top,1],[bottom,-1]]) {
    const {junction,wires}=layout.render();
    assert.ok(junction);
    for(const w of wires.filter(w=>!w.stem&&!w.peer)) {
      assert.equal(w.g[3],layout.avatars[w.b].cy-sign*33);
    }
  }
});

test('四种布局使用独立的拖动位置，左右排布沿用旧键。网格不足时保留手动位置',()=>{
  const keys=layouts.map(id=>pinKey('mac',id));
  assert.equal(new Set(keys).size,4);
  assert.equal(pinKey('mac','split'),'mac');
  for (const layout of layouts) {
    for (const prefs of [{cols:2,rows:1},{cols:6,rows:4},{}]) {
      const {cells}=make(layout,prefs,{lead:[0,0],'lead:codex':[0,0]},460,275);
      assert.deepEqual(cells[0].c,[0,0]);
      const slots=cells.flatMap(o=>cellsOf(o.c,o.span));
      assert.equal(new Set(slots).size,slots.length);
    }
  }
});

test('同一对指挥的实际派活、反向可派、待确认和中转共用一条线，点选的回程优先',()=>{
  const nodes=[{kind:'lead',a:'claude'},{kind:'lead',a:'codex'},{kind:'group'}];
  const routes=[
    {task:'direct',state:'live',hops:[0,1]},
    {state:'available',hops:[1,0]},
    {task:'return',state:'return',hops:[1,0]},
    {task:'remote',state:'live',hops:[0,1,2]},
    {task:'confirm',state:'wait',hops:[0,1,2]},
  ];
  const overview=commandEdges(routes,nodes);
  assert.equal(overview.length,2);
  assert.equal(overview.find(x=>x.peer).task,'direct');
  assert.deepEqual(overview.find(x=>!x.peer).hops,[1,2]);
  assert.equal(commandEdges(routes,nodes,'confirm').filter(e=>e.task==='confirm').length,2);
  assert.deepEqual(commandEdges(routes,nodes,'return').find(x=>x.peer).hops,[1,0]);
  assert.deepEqual(routes[3].hops,[0,1,2]);
  const [pair]=commandEdges([],nodes);
  assert.equal(pair.neutral,true);
});

test('居左隐藏指挥互连线，其余预设保留一条，聚焦、拖动与切换线型不丢接收方',()=>{
  for(const id of layouts) {
    const {render}=make(id);
    for(const style of ['arc','pixel','direct']) for (const change of [{},{manual:true},{focus:1},{selected:'t-brief'}]) {
      const {wires}=render({style,...change});
      assert.equal(wires.filter(e=>e.peer).length,id==='left' ? 0 : 1);
      assert.equal(new Set(wires.filter(e=>!e.stem&&!e.peer).map(e=>e.b)).size,5);
      assert.ok(wires.every(e=>e.g.every(Number.isFinite) && !/NaN|undefined/.test(e.d)));
    }
    if(id!=='split') {
      const {wires}=render();
      assert.equal(wires.filter(e=>e.stem).length,2);
      assert.equal(wires.filter(e=>!e.stem&&!e.peer).length,5);
    }
  }
});

test('窄窗仍保留双指挥的相对位置，四个收件人与设备卡能在同一屏显示',()=>{
  for(const layout of layouts) {
    const {G,cells}=make(layout,{}, {},505,505);
    assert.equal(G.W,505);
    assert.equal(G.H,505);
    if(layout==='split') {
      assert.ok(cells[0].c[0]<cells[1].c[0]);
      assert.equal(cells[0].c[1],cells[1].c[1]);
    }
  }
});

test('折线只在拐点倒圆，横排、竖排及信鸽运动共用路径，短边不会折返',()=>{
  assert.equal(roundedSegments([[0,0],[20,0],[20,4],[40,4]]),
    'L18,0 Q20,0 20,2 L20,2 Q20,4 22,4 L40,4');
  for (const layout of ['left','top','bottom']) {
    const {render}=make(layout);
    const {wires}=render({style:'pixel'});
    for (const w of wires.filter(w=>!w.peer)) {
      const [x,y,u,v]=w.g;
      if (x!==u && y!==v) assert.equal(w.d.match(/Q/g)?.length,2);
      if (w.birdPath) assert.ok(w.birdPath.endsWith(w.d.slice(w.d.indexOf(' '))));
    }
    assert.ok(render({style:'direct'}).wires.every(w=>!w.d.includes('Q')));
  }
});
