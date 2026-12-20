import assert from 'node:assert/strict';
import test from 'node:test';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { mapLive, mergeRun, taskResult } from '../src/backend/adapt.js';
import { channelsOf } from '../src/core/channels.js';
import { gatewayModels, reviewers, agentIn, intentOf, connectionInfo, senderRoute, connectRequest, validPreview } from '../src/core/assistant.js';
import { trialState, trialOf, usableImage } from '../src/core/image-trial.js';
import { verificationOf, checkRoute } from '../src/core/setup.js';
import { t } from '../src/i18n.js';
import { NOW } from './helpers.mjs';

const before = globalThis.matchMedia;
globalThis.matchMedia ??= () => ({matches:false});
const { panel, trialPanel, cloudTask, guardOf } = await import('../src/views/assistant.js');
if (!before) delete globalThis.matchMedia;

const sample=()=>{
  const s=createStore(createMock(NOW,{workspace:true}),{},{clock:()=>NOW});
  s.reloadAgents();
  return s;
};

test('普通发件方向明确，先问、禁止和指挥分别说明，不替用户改权限',()=>{
  for(const text of ['反重力可以派给 Codex 写代码吗','Gemini CLI → Codex','Delegate from Antigravity to Codex']) {
    assert.equal(intentOf(text),'delegate');
    assert.equal(agentIn(text),text.startsWith('Gemini')?'gemini':'antigravity');
  }
  assert.notEqual(intentOf('Codex → Gemini'),'delegate');
  const s=sample(),st=s.state;
  s.addAgent({agent:'antigravity',places:['config']});
  const src=st.AGS.list.find(x=>x.a==='antigravity');
  src.prefs={send:'ask'};st.leads=[{agent:'codex',dev:st.home}];st.lead={kind:'agent',...st.leads[0]};
  st.mode='live';
  const r=senderRoute(st,'antigravity');
  assert.equal(r.mode,'ask');
  assert.ok(r.ready);
  const view=String(panel(st,'delegate','antigravity'));
  assert.ok(view.includes(t('assistant.dispatch.ask')));
  assert.match(view,/pigeon_verify.+dispatch/);
  assert.match(view,/copy-dispatch/);
  assert.equal(src.prefs.send,'ask');
  src.prefs.send='no';
  assert.equal(senderRoute(st,'antigravity').mode,'blocked');
  assert.doesNotMatch(String(panel(st,'delegate','antigravity')),/copy-dispatch/);
  src.prefs.send='yes';st.leads.push({agent:'antigravity',dev:st.home});
  assert.equal(senderRoute(st,'antigravity').mode,'lead');
});

test('普通验证记录不冒充指挥首单，刷新接入后过期',()=>{
  const s=sample(),st=s.state;
  const v={v:1,lead:'antigravity',agent:'codex',place:'config',via:'mcp',retrieved:NOW,matched:true,purpose:'dispatch'};
  const item={...taskResult(null,{verification:v}),id:'b-1234567890',state:'home',created:NOW-1000};
  st.T=[item];
  const info=(...args)=>verificationOf(st,'antigravity','codex','config','mcp',...args);
  assert.equal(info('dispatch').state,'verified');
  assert.equal(info().state,'ready');
  item.verification.retrieved=0;
  assert.equal(info('dispatch').state,'returned');
  item.verification.matched=false;item.verification.retrieved=NOW;
  assert.equal(info('dispatch').state,'mismatch');
  st.AGS.list.find(x=>x.a==='codex').added.changedAt=NOW;
  assert.equal(info('dispatch').state,'ready');
});

test('助手按 Copilot 所选位置绑定预览，入口之间不能交换确认结果',()=>{
  const s=sample(),st=s.state;
  const body=connectRequest(st,'copilot','cli-mcp');
  assert.deepEqual(body,{agent:'copilot',places:['cli-mcp']});
  const plan=s.planAgent(body);
  assert.ok(validPreview(plan,body,false));
  assert.equal(validPreview(plan,{agent:'copilot',places:['config']},false),false);
  assert.equal(connectRequest(st,'gemini','cli-mcp'),null);
  assert.ok(s.addAgent(body).ok);
  assert.equal(connectionInfo(st,'copilot','cli-mcp').configured,true);
  assert.equal(connectionInfo(st,'copilot').configured,false);
  assert.ok(s.addAgent({agent:'copilot',places:['config']}).ok);
  st.leads=st.ALL_LEADS=[{agent:'copilot',dev:st.home}];
  st.ui.conn.checkLead='copilot:cli-mcp';
  const route=checkRoute(st);
  assert.deepEqual(route.leads,['copilot','copilot:cli-mcp']);
  assert.equal(route.place,'cli-mcp');
  assert.equal(route.lead,'copilot');
});

test('试画只有本次编号的回执与有效缩略图齐全才显示可验收，关掉后不缓存成功',()=>{
  const id='pg-picf0a1b2c3d4e5f678',now=NOW;
  const figure={name:'proof.png',width:2,height:1,thumbnail:'data:image/jpeg;base64,AAAA'};
  const current={id,until:now+1000};
  const st={T:[]};
  assert.equal(trialState(st,current,now),'waiting');
  assert.equal(trialState(st,current,now+1001),'expired');
  st.T.push({id,imageCheck:true,via:'run',state:'flying'});
  assert.equal(trialState(st,current,now),'running');
  st.T[0].state='home';
  assert.equal(trialState(st,current,now),'returned');
  assert.equal(usableImage({...figure,thumbnail:'https://external.invalid'}),false);
  current.proof={state:'ready',images:[]};
  assert.equal(trialState(st,current,now),'invalid');
  current.proof={state:'ready',images:[figure]};
  assert.equal(trialState(st,current,now),'ready');
  assert.match(String(trialPanel(st,current)),/2 × 1/);
  assert.match(String(trialPanel(st,current)),/prepare-picture/);
  assert.equal(trialState(st,trialOf(st,null),now),'returned');
  st.T[0].state='failed';
  assert.equal(trialState(st,current,now),'failed');
  assert.doesNotMatch(String(trialPanel(st,current)),/data:image/);
  assert.equal(trialState(st,{id:'../outside'}),'idle');
});

test('试画状态可以重启后回读，已删除的临时目录不变成项目频道',()=>{
  const id='pg-pic0000000000000001';
  const run=mergeRun(null,{phase:'start',kind:'image',task_id:id,imageCheck:true,from:{agent:'claude',session:'a'},cwd:'/tmp/pigeon-check-z',temp:true},NOW);
  assert.equal(run.imageCheck,true);
  const st=mapLive({lofts:{lofts:[{id:'local'}]},runs:[run]});
  assert.equal(trialOf(st,null).id,id);
  assert.ok(!channelsOf(st).some(x=>x.name==='pigeon-check-z'));
});

test('云端验证明确区分系统与随附源码，不引用过时版本，也不会调用模型',()=>{
  const mac=cloudTask('macOS','source'),win=cloudTask('Windows','source');
  assert.match(mac,/tools\/verify-macos\.sh/);
  assert.match(win,/windows\/verify\.ps1/);
  assert.doesNotMatch(mac+win,/codex\/0\.9|v0\.9\.1|api_key|47321/);
  assert.equal(cloudTask('invalid','source'),mac);
  const installer=cloudTask('macOS'), setup=cloudTask('Windows');
  assert.match(installer,/\.dmg.*SHA-256/s);
  assert.match(installer,/Gatekeeper/);
  assert.match(setup,/PigeonSetup\.exe/);
  assert.match(setup,/WebView2/);
  assert.doesNotMatch(installer+setup,/verify-macos|verify\.ps1|47321/);
  assert.equal(cloudTask('Windows','other'),setup);
  const plan = String(panel(sample().state,'grok','cursor','','','Windows'));
  assert.match(plan,/data-pa="cloud-kind" data-a="installer" aria-pressed="true"/);
  assert.match(plan,/PigeonSetup\.exe/);
});

test('只有网关列出的具体模型可选，端口、授权和模型改变都会作废发送预览',()=>{
  const st=sample().state;
  st.MP_GATEWAY={port:45555,ids:['provider/text-2','group/text-2','auto/model','provider/auto','auto','user/data?','private','provider/text-2']};
  st.magpieReady=true;
  st.SRV={...st.SRV,advisor:{enabled:true,magpie:true},integrations:{magpie:{enabled:true}}};
  assert.deepEqual(gatewayModels(st),['provider/text-2']);
  assert.ok(reviewers(st).includes('magpie'));
  const plan={type:'ask',agent:'magpie',model:'provider/text-2',gatewayPort:45555};
  const before=guardOf(st,plan);
  st.MP_GATEWAY.port++;assert.notEqual(guardOf(st,plan),before);st.MP_GATEWAY.port--;
  st.MP_GATEWAY.ids=[];assert.notEqual(guardOf(st,plan),before);
  st.MP_GATEWAY.ids=[plan.model];st.SRV.advisor.magpie=false;assert.notEqual(guardOf(st,plan),before);
  st.SRV.integrations.magpie.enabled=false;
  assert.equal(reviewers(st).includes('magpie'),false);
});
