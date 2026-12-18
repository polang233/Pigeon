// 指挥台按角色分区。把设备拓扑、时间线和画布分开，换布局不改任务关系。
import { fitGrid, stageSizing, stageGrid, stageCells, loadCell, freeCell, cellsOf, stagePath, roundedSegments } from './layout.js';
import { SETTINGS0 } from './labels.js';

export const layouts = ['left','split','top','bottom'];
export const commandLayout = settings => layouts.includes(settings.stageLayout) ? settings.stageLayout : SETTINGS0.stageLayout;
// 旧版的手动位置留给原来的左右布局。
export const pinKey = (device, layout) => layout === 'split' ? device : JSON.stringify([device,layout]);

export function commandGrid(width, height, prefs, spec, nodes, layout) {
  if (layout === 'split') {
    const fit = fitGrid(width,height,prefs,{
      cellWidth:Math.max(96, Math.ceil(spec.cellWidth)), cellHeight:Math.max(88, Math.ceil(spec.cellHeight)),
    });
    const grid = stageGrid(width,height,fit,spec);
    if (spec.leads !== 2) return grid;
    // 两位指挥各保留一列，避免窗口变窄时退回同侧。优先压缩标签，仍不够才滚动。
    const via = nodes.filter(n=>n.via && n.kind!=='group').length;
    const remote = nodes.filter(n=>n.kind==='group' || (n.remoteOf && !n.via)).length;
    const workers = nodes.length - spec.leads - remote - via;
    const need = 2 + [workers,remote,via].reduce((sum,n)=>sum+Math.ceil(n/grid.rows),0);
    if (grid.cols >= need) return grid;
    return stageGrid(width,height,{cols:need,rows:grid.rows},spec);
  }
  const vertical = layout !== 'left';
  const {leads,cellWidth,cellHeight} = spec, others = nodes.length - leads;
  const across = Math.max(others, leads, 1);
  const fit = fitGrid(width,height,{cols:prefs.cols || 3, rows:prefs.rows || (vertical ? 3 : 1)},spec);
  const cols = Math.max(vertical ? across : 2, fit.cols);
  const rows = Math.max(vertical ? 2 : across, fit.rows);
  const leadHeight = spec.leadHeight || 132;
  const leadWidth = spec.leadWidth || cellWidth;
  const W = Math.max(width, vertical || spec.manual ? cols * cellWidth : leadWidth + cellWidth + 48);
  const H = Math.max(height, rows * cellHeight, vertical ? 0 : leadHeight * leads);
  const cw = W / cols, ch = H / rows;

  // 拖动仍使用整张网格。自动排布按两组的实际尺寸留出走线空间，组内各自居中。
  const {x,y} = stageSizing(prefs);
  const main = vertical ? H : W, cross = vertical ? W : H;
  const first = vertical ? cellHeight : leadWidth;
  const last = vertical ? cellHeight : cellWidth;
  // 居左时，宽窗的部分留白留给两列之间的走线。窄窗和高密度网格保持紧凑。
  const spare = Math.max(0, main - first - last - 180);
  const extra = vertical ? 0 : Math.min(92, spare * .36) * (1 - x);
  const gap = Math.min(main - first - last, Math.min(100, main * .15) * (1 - .5 * (vertical ? y : x)) + extra);
  const start = others ? (main - last - gap)/2 : main/2;
  const end = (main + first + gap)/2;
  const step = (n, size) => {
    const space = cross / Math.max(n, 1);
    const extraRow = Math.min(24, Math.max(0, space - size - 8) * .4);
    return Math.min(space, size + (vertical ? 16 * (1-x) : (8 + extraRow) * (1-y)));
  };
  const leadStep = step(leads, vertical ? cellWidth : leadHeight);
  const peerStep = step(others, vertical ? cellWidth : cellHeight);
  return { cols, rows, W, H, cw, ch, ox:cw/2, oy:ch/2, z:1, start, end, leadStep, peerStep };
}

export function commandCells(G, page, pins, layout) {
  const nodes = [page.center, ...page.nodes];
  const saved = nodes.map(n => pins[n.key] ? loadCell(G,pins[n.key]) : null);
  if (layout === 'split') return stageCells(G,page,saved);
  const leads = [], peers = [], devices = [];
  nodes.forEach((n,i) => {
    if (!i || n.from === -2) leads.push(i);
    else if (n.kind === 'group' || n.remoteOf) devices.push(i);
    else peers.push(i);
  });
  const vertical = layout !== 'left', cross = vertical ? G.cols : G.rows;
  const defaults = [], occupied = new Set(), placed = [], points = [];
  const manual = saved.some(Boolean);
  function distribute(group, far) {
    group.forEach((index,k) => {
      const slot = Math.floor((k+.5)*cross/group.length);
      if (!manual) {
        const axis = far ? G.end : G.start;
        const offset = (k - (group.length-1)/2) * (far ? G.peerStep : G.leadStep);
        points[index] = vertical ? [G.W/2 + offset, layout==='bottom' ? G.H-axis : axis]
          : [axis, G.H/2 + offset];
      }
      defaults[index] = vertical ? [slot,far !== (layout==='bottom') ? G.rows-1 : 0] : [far ? G.cols-1 : 0,slot];
    });
  }
  distribute(leads,false);
  distribute([...peers,...devices],true);
  // 优先保留用户的拖动位置，其次保留其他节点原位，最后只调整冲突的节点。
  const priority = i => saved[i] ? 0 : saved.some(c => c && c[0] === defaults[i][0] && c[1] === defaults[i][1]) ? 2 : 1;
  for (const i of nodes.map((_,i)=>i).sort((a,b)=>priority(a)-priority(b))) {
    const c = freeCell(G,saved[i] || defaults[i],occupied);
    cellsOf(c,1).forEach(key => occupied.add(key));
    placed[i] = {c,span:1,point:points[i],compact:vertical && nodes[i].kind === 'group'};
  }
  return placed;
}

// 按物理端点合并，同一根线不因双向可派、排队或远端中转而重复绘制。
// 保留每个关系中最需要表达的状态，点到某一步时该步拥有最高优先级。
export function commandEdges(routes, nodes, selected) {
  const leaders = nodes.flatMap((n,i)=>['lead','you'].includes(n.kind) ? [i] : []);
  const links = new Map();
  const weight = {bridge:0,available:1,recent:2,queued:3,wait:4,live:5,return:2};
  function put(r) {
    const {a,b} = r, key = a < b ? a+':'+b : b+':'+a;
    const score = (r.task && selected === r.task ? 20 : 0) + weight[r.state];
    if ((links.get(key)?.score ?? -1) >= score) return;
    links.set(key,{...r,score,hops:[a,b]});
  }
  for (const r of routes) {
    for (let i=1; i<r.hops.length; i++) {
      const a=r.hops[i-1], b=r.hops[i];
      const final = i === r.hops.length-1;
      if (!final && r.task !== selected) continue;
      put({...r,a,b,from:nodes[a].a || 'device',to:nodes[b].a || 'device'});
    }
  }
  // 两头都是指挥时，无任务的关系线不暗示彼此已经发过任务。
  for (let i=1;i<leaders.length;i++) {
    const a=leaders[i-1], b=leaders[i];
    if (!links.has(a+':'+b)) put({a,b,from:nodes[a].a,to:nodes[b].a,state:'bridge'});
  }
  return [...links.values()].map(r=>{
    if (!leaders.includes(r.a) || !leaders.includes(r.b)) return r;
    return {...r, peer:true, neutral:!r.task};
  }).sort((a,b)=>a.score-b.score);
}

function segment(start,end,vertical,style) {
  const [x,y]=start,[u,v]=end;
  if (style==='direct') return `L${u},${v}`;
  const m=(x+u)/2, n=(y+v)/2;
  if (style==='arc') return vertical ? `C${x},${n} ${u},${n} ${u},${v}` : `C${m},${y} ${m},${v} ${u},${v}`;
  if (x === u || y === v) return `L${u},${v}`;
  return roundedSegments(vertical
    ? [start, [x,n], [u,n], end]
    : [start, [m,y], [m,v], end]);
}
const path = (p,q,line) => ({d:'M'+p+' '+line, g:[...p,...q], left:p[0]>q[0]});
const port = (a,vertical,dir) => vertical ? [a.cx,a.cy+dir*(a.ry+5)] : [a.cx+dir*(a.rx+5),a.cy];

function peerPath(A,boxes,r,layout,style,height) {
  const a=A[r.a],b=A[r.b];
  if (layout==='split') {
    const dir = Math.sign(b.cx-a.cx) || 1;
    if (a.cx===b.cx) return stagePath(A,boxes,r.hops,style);
    const clear = boxes.every((box,i) => i===r.a || i===r.b ||
      box.x <= Math.min(a.cx,b.cx) || box.x >= Math.max(a.cx,b.cx) ||
      box.y+box.h/2+6 < Math.min(a.cy,b.cy) || box.y-box.h/2-6 > Math.max(a.cy,b.cy));
    if (clear) {
      const p=port(a,false,dir),q=port(b,false,-dir);
      return path(p,q,segment(p,q,false,style));
    }
    const p=port(a,false,-dir), q=port(b,false,dir), bottom=height-7;
    const x=p[0]-dir*20, y=q[0]+dir*20;
    if (style==='pixel') return path(p,q,roundedSegments([p,[x,p[1]],[x,bottom],[y,bottom],[y,q[1]],q]));
    const curve=style==='arc';
    return path(p,q,curve
      ? `Q${x},${p[1]} ${x},${p[1]+22} V${bottom-24} Q${x},${bottom} ${x+dir*24},${bottom} H${y-dir*24} Q${y},${bottom} ${y},${bottom-24} V${q[1]+22} Q${y},${q[1]} ${q}`
      : `H${x} V${bottom} H${y} V${q[1]} H${q[0]}`);
  }
  const dir = Math.sign(b.cx-a.cx) || 1;
  const p=port(a,false,dir),q=port(b,false,-dir);
  return path(p,q,segment(p,q,false,style));
}

// 收件人只接一条支线。指挥侧汇合后再分支，聚焦和直线模式则直接显示对应的收发人。
export function commandWires(nodes,A,boxes,routes,{layout,style,selected,focus,manual,height}) {
  const edges=commandEdges(routes,nodes,selected);
  const lead = i => nodes[i].kind==='lead' || nodes[i].kind==='you';
  const vertical = layout==='top' || layout==='bottom', dir = layout==='bottom' ? -1 : 1;
  const branches=[], wires=[];
  for (const r of edges) {
    // 居左时指挥只向右出线。先过滤再处理拖动与聚焦，外侧绕线和线上信鸽一起省去。
    if (layout === 'left' && r.peer) continue;
    if (manual || (!lead(r.a) && !lead(r.b))) {
      wires.push({...r,...stagePath(A,boxes,r.hops,style,r.peer ? 0 : r.lane)});
    } else if (r.peer) {
      wires.push({...r,...peerPath(A,boxes,r,layout,style,height)});
    } else if (layout==='split') {
      wires.push({...r,...stagePath(A,boxes,r.hops,style,r.lane)});
    } else {
      const sign = lead(r.a) ? dir : -dir;
      const p=port(A[r.a],vertical,sign),q=port(A[r.b],vertical,-sign);
      if (focus>=0 || selected || style==='direct' || !lead(r.a)) {
        wires.push({...r,...path(p,q,segment(p,q,vertical,style))});
      } else branches.push({...r,p,q});
    }
  }
  if (!branches.length) return {wires};
  const heads=new Map(), tails=new Map();
  for (const r of branches) {
    heads.set(r.a,r);
    if (!tails.has(r.b) || tails.get(r.b).score < r.score) tails.set(r.b,r);
  }
  const inputs=[...heads.values()];
  if (inputs.length===1) {
    for (const r of branches) wires.push({...r,...path(r.p,r.q,segment(r.p,r.q,vertical,style))});
    return {wires};
  }
  const mean = (list,fn) => list.reduce((n,r)=>n+fn(r),0)/list.length;
  const junction=[0,1].map(i=>{
    const center=mean(inputs,r=>r.p[i]);
    return i===Number(vertical) ? center*.55+mean(branches,r=>r.q[i])*.45 : center;
  });
  for (const r of inputs) {
    wires.push({...r,stem:true,to:r.from,...path(r.p,junction,segment(r.p,junction,vertical,style))});
  }
  for (const r of tails.values()) {
    const birdPath='M'+r.p+' '+segment(r.p,junction,vertical,style)+' '+segment(junction,r.q,vertical,style);
    wires.push({...r,birdPath,birdStart:r.p,...path(junction,r.q,segment(junction,r.q,vertical,style))});
  }
  return {wires,junction};
}
