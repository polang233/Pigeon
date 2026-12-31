import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState, rehome } from './helpers.mjs';
import { stageFlow } from '../src/core/stage-flow.js';
import { devicePage, stageRoutes, nodeOf } from '../src/core/pages.js';
import { cellXY, cellsOf, deviceZones, stageGrid, stagePrefs, stageCells, stagePath } from '../src/core/layout.js';
import { registerAgent } from '../src/core/labels.js';
import { brand } from '../src/icons.js';
import { g } from '../src/views/parts.js';
import { plainFace } from '../src/views/faces.js';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../src/data/agents-demo.js';

const dual = () => {
  const st = rehome(freshState(), 'here');
  st.leads = ['claude', 'codex'].map(agent => ({agent, dev: st.home}));
  st.CONN[st.home].push({ a: 'minimax', on: true, inn: 'yes', out: 'nope' });
  st.S.push({id: 'mm', dev: st.home, agent: 'minimax', state: 'idle'});
  return st;
};

test('两位指挥的首尾都按纸条显示，回信后保留最近一次派活，未发出的不画成已发送', () => {
  const st = dual();
  st.T = [
    {id: 'new', state: 'refused', from: 's1', to: 'mm'},
    {id: 'last', state: 'home', from: 's2', to: 'mm'},
    {id: 'old', state: 'home', from: 's1', to: 'mm'},
    {id: 'run', state: 'flying', from: 's1', to: 's5'},
    {id: 'ask', state: 'asking', from: 's2', to: 's6'},
  ];
  for (let i = 0; i < 2; i++) {
    st.lead = { kind: 'agent', ...st.leads[0] };
    const p = devicePage(st, st.home);
    const lines = stageRoutes(st, p, nodeOf(p, 's1'));
    const drawn = lines.filter(r => r.task);
    assert.deepEqual(drawn.map(r => r.task).sort(), ['ask','last','run']);
    for (const r of drawn) {
      const t = st.T.find(x => x.id === r.task);
      assert.equal(r.hops[0], nodeOf(p,t.from));
      assert.equal(r.hops.at(-1), nodeOf(p,t.to));
    }
    assert.equal(drawn.find(r => r.task === 'last').from, 'codex');
    assert.equal(drawn.find(r => r.task === 'ask').state, 'wait');
    st.leads.reverse();
  }
});

test('点 Codex 可见 MiniMax，禁用、只发送、已暂停及自己不显示为可派发', () => {
  const st = dual();
  st.T = [];
  const available = () => {
    const p = devicePage(st, st.home);
    const i = nodeOf(p,'s2');
    return stageRoutes(st, p, i).filter(r => r.state === 'available').map(r => {
      assert.equal(r.from,'codex');
      return r.to;
    });
  };
  assert.ok(available().includes('minimax'));
  assert.ok(!available().includes('codex'));
  assert.ok(!available().includes('cursor'));
  st.CONN.here.at(-1).on = false;
  assert.ok(!available().includes('minimax'));
  st.paused.all = true;
  assert.deepEqual(available(), []);
});

test('自动、手动和空间不足时，每个位置只放一个节点，拖过的位置优先', () => {
  assert.deepEqual(stagePrefs({stageRows: -1, stageCols: 99, stageIcon: '56'}), {cols:0,rows:0,icon:56});
  const st = dual();
  for (const open of [true,false]) for (const [stageCols,stageRows] of [[0,0],[2,1],[5,3],[8,9],[12,1]]) {
    st.ui.open.win = open;
    const p = devicePage(st,st.home), all = [p.center,...p.nodes];
    const grid = stageGrid(540,316,stagePrefs({stageCols,stageRows}),{
      count:all.length, leads:2, leaves:6, cellWidth:118, cellHeight:158,
    });
    assert.ok(grid.ch >= 158 && grid.cw >= 118);
    assert.equal(grid.cols, stageCols || 4);
    const placed = stageCells(grid,p,[[0,0],[0,0]]);
    assert.deepEqual(placed[0].c,[0,0]);
    const seen = new Set();
    for (const {c,span} of placed) {
      for (const cell of cellsOf(c,span)) { assert.ok(!seen.has(cell)); seen.add(cell); }
      const [x,y] = cellXY(grid,c,span);
      assert.ok(x >= 59 && grid.W - x >= 59 && y >= 79 && grid.H - y >= 79);
    }
  }
});

test('框选展开的远端设备时排除插在中间的本机节点', () => {
  const boxes = [[1,1],[1,0],[2,0],[2,1]].map(c => ({c,span:1}));
  const remote = {remoteOf:'away'};
  const zones = deviceZones(boxes,[remote,{},remote,remote]);
  assert.equal(zones.length,2);
  assert.deepEqual(zones.flatMap(z => z[1]),[boxes[0],boxes[2],boxes[3]]);
  assert.equal(deviceZones(boxes,[remote,remote,remote,remote]).length,1);
});

test('同列绕过名称，跨列绕过中间行，折线和弧线保留多跳方向', () => {
  const A = [{cx:60,cy:60},{cx:60,cy:240},{cx:200,cy:60},{cx:340,cy:60}].map(o=>({...o,rx:28,ry:28}));
  const boxes = A.map(o=>({x:o.cx,y:o.cy+24,w:108,h:108,c:[o.cx, o.cy === 60 ? 0 : 1]}));
  for (const arc of [true,false]) {
    assert.match(stagePath(A,boxes,[0,1],arc).d,/^M93,60/);
    assert.ok(stagePath(A,boxes,[0,3],arc).d.includes('143'));
    assert.equal(stagePath(A,boxes,[3,2,0],arc).left,true);
    assert.doesNotMatch(stagePath(A,boxes,[3,2,0],arc).d,/NaN|undefined/);
  }
});

test('接入、频道和指挥台直接画扩展标志，轮廓与原图一致，不依赖外部文件，不留渐变 id', () => {
  const sprite = readFileSync(new URL('../assets/agent-logos.svg', import.meta.url), 'utf8');
  const symbols = new Map([...sprite.matchAll(/<symbol id="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)].map(([, id, body]) => [id, body]));
  const paths = svg => [...new Set([...svg.matchAll(/<path\b[^>]* d="([^"]+)"/g)].map(m => m[1]))];
  for (const { id, name, short, color, letter } of CATALOG.map(f => f.id === 'deepseek' ? { ...f, id: 'dsh' } : f)) {
    registerAgent(id, { name, short, color, letter });
    const svg = String(brand(id));
    assert.match(svg, /^<svg class="px agent-logo" .*aria-hidden="true">/, id);
    // 带渐变的包成独立小图，页面里不留 id，也不引用外部文件
    assert.doesNotMatch(svg, /<use|url\(| id=/, id);
    const inner = svg.match(/ href="data:image\/svg\+xml,([^"]+)"/);
    if (!inner) assert.doesNotMatch(svg, /href=/, id);
    assert.deepEqual(paths(inner ? decodeURIComponent(inner[1]) : svg), paths(symbols.get(id)), id);
    assert.ok(String(g(id, 'bare')).includes(svg), id);
    // Claude、Codex 和 DSH 的头像另有会动的形象
    if (!['claude', 'codex', 'dsh'].includes(id)) assert.ok(String(plainFace({ a: id }, 'sleeping', {})).includes(svg), id);
  }
});

test('未知身份有内联问号，自定义缩写不会注入标记或样式', () => {
  for (const id of ['unknown', 'other', undefined, '', 'x-', '\u200b']) {
    assert.match(String(brand(id)), /<svg .*<path .*stroke="currentColor"/);
    assert.ok(String(plainFace({ a: id }, 'happy', {})).includes(String(brand(id))));
  }
  registerAgent('x-printer', { name: '印刷机', letter: '<img src=test>', color: '#ffffff;display:none' });
  assert.match(String(brand('x-printer')), /&lt;i<\/i>/);
  assert.doesNotMatch(String(g('x-printer', 'bare')), /<img|display:none/);
  assert.match(String(brand('x-测试机')), />测试<\/i>/);
  assert.match(String(brand('constructor')), />co<\/i>/);
});

test('同一对端点选中历史回信，箭头转向实际发件人，不能被另一件新任务盖住', () => {
  const st = dual();
  st.T = [
    { id:'new', state:'flying', from:'s2', to:'mm' },
    { id:'old', state:'home', from:'s2', to:'mm', reply:'done' },
  ];
  const p = devicePage(st,st.home), i = nodeOf(p,'s2'), mm = nodeOf(p,'mm');
  const pick = (id,reply) => {
    const f = stageFlow(st,{t:'agent',a:'codex',d:st.home},{id,reply});
    return stageRoutes(st,p,i,f.chain.rows,f.event).filter(r => r.task);
  };
  const [returned] = pick('old',true);
  assert.equal(returned.task,'old');
  assert.equal(returned.state,'return');
  assert.deepEqual([returned.from,returned.to],['minimax','codex']);
  assert.deepEqual(returned.hops,[mm,i]);
  assert.deepEqual(pick('old',false).map(r=>r.hops),[[i,mm]]);
  assert.deepEqual(pick('new',false).map(r=>r.task),['new']);
  st.T.unshift({id:'reply',state:'home',from:'mm',to:'s2',kind:'回信',reply_to:'old'});
  const [explicit] = pick('reply',true);
  assert.equal(explicit.task,'reply');
  assert.deepEqual(explicit.hops,[mm,i]);
});

test('Claude Code 只有收件占位记录时，允许连到头像，不能推断出发件会话', () => {
  const st = dual();
  st.S = st.S.filter(s => s.agent !== 'claude');
  st.S.push({id:'receiver', agent:'claude', dev:st.home, stub:true, state:'done'});
  st.T = [{id:'text',from:'s2',to:'receiver',state:'home'}];
  const p = devicePage(st,st.home);
  assert.equal(p.center.sel.t,'agent');
  assert.equal(nodeOf(p,'receiver'),0);
  assert.equal(stageRoutes(st,p).find(r=>r.task==='text').to,'claude');
});

test('排队未送出的任务使用单独状态，不作为进行中或已回信', () => {
  const st = dual();
  st.T = [{id:'pending',state:'queued',from:'s2',to:'mm'}];
  const p = devicePage(st,st.home);
  const queue = stageRoutes(st,p).find(edge => edge.task === 'pending');
  assert.equal(queue.state,'queued');
  assert.equal(queue.from,'codex');
});
