import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { t, lang, setLang, missing } from '../src/i18n.js';
import { agentIn, intentOf, unsafeText, imageRoute, diagnosis, adviceFacts, reviewers, connectionInfo,
  connectRequest, validPreview, safeHistory, grokModels, grokTemplate, ASSISTANT, INTENTS } from '../src/core/assistant.js';
const before = globalThis.matchMedia;
globalThis.matchMedia ??= () => ({matches:false});
const { panel, assistantState, guardOf } = await import('../src/views/assistant.js');
if (!before) delete globalThis.matchMedia;
import { routeOf, kwList } from '../src/core/route.js';
import { channelsOf } from '../src/core/channels.js';
import { waitOf } from '../src/backend/live.js';
import { NOW } from './helpers.mjs';

function sample({grok=false, fresh=false}={}) {
  const raw=createMock(NOW,{workspace:true,fresh});
  raw.DEMO.grok=grok;
  const s=createStore(raw,{}, { clock:()=>NOW });
  s.reloadAgents();
  if (!fresh) {
    s.addAgent({agent:'minimax'});
    s.addAgent({agent:'claude',places:['cli']});
  }
  return s;
}

test('固定助手不抢项目频道的名字、记录或草稿，离线和本机记录隔离',()=>{
  const s=sample(), st=s.state;
  assert.ok(channelsOf(st).some(c=>c.name==='pigeon' && c.id!==ASSISTANT));
  const tasks=st.T.length;
  s.setChan('p:pigeon');s.chanDraft('项目任务');
  s.setChan(ASSISTANT);
  const session=assistantState(s);
  assert.equal(session.provider,'local');
  session.draft='助手内容';
  s.setChan('p:pigeon');
  assert.equal(s.draftOf(),'项目任务');
  assert.equal(assistantState(s).draft,'助手内容');
  assert.notEqual(assistantState({state:{mode:'live'}}).key,session.key);
  assert.equal(st.T.length,tasks);
  const record={intent:'image',target:'codex',source:'claude'};
  assert.deepEqual(safeHistory([{...record,text:'敏感原文',answer:'账号',token:'令牌',plan:{action:'send'}},
    {...record,intent:'shell'}, {...record,target:'injected'}]),[record]);
  assert.equal(safeHistory(Array(40).fill(record)).length,12);
});

test('本地意图只触发固定面板，敏感文本拦截，不把多 Agent 混成单个配置对象',()=>{
  for (const [q,k] of [['用 Claude 调 Codex 生图','image'],['請設定 MCP','connect'],['check setup for Cursor','connect'],
    ['Grok Build 云端 Mac','grok'],['验证第一单','verify'],['状态检查','diagnose'],['delete all data','help']])
    assert.equal(intentOf(q),k,q);
  assert.equal(agentIn('Connect Cursor / Grok Build'),'cursor');
  assert.equal(agentIn('配置 Claude 与 Codex'),'');
  for (const q of ['API_KEY=mock_value_12345','密码：示例不可发送','Bearer TEST_TOKEN_LONG_000','sk-0123456789012345678912']) assert.ok(unsafeText(q));
  assert.equal(unsafeText('帮我检查接入状态'),false);
  assert.ok(waitOf('/api/assistant/advice')>75000);
});

test('顾问与生图诊断遵循设备暂停、入口、登录和指挥权限',()=>{
  const s=sample(),st=s.state;
  assert.deepEqual(reviewers(st),['claude','minimax']);
  assert.equal(diagnosis(st).lead,true);
  assert.equal(imageRoute(st).via,'cli');
  st.paused.dev[st.home]=true;
  assert.deepEqual(reviewers(st),[]);
  assert.equal(diagnosis(st).paused,true);
  delete st.paused.dev[st.home];
  st.ALL_LEADS=[{agent:'claude',dev:st.home,place:'desktop'}];
  assert.equal(diagnosis(st).lead,false);
  assert.equal(imageRoute(st),null);
  assert.ok(!adviceFacts(st).includes('claude-lead'));
  st.AGS.list.find(f=>f.a==='minimax').login='loggedOut';
  assert.deepEqual(reviewers(st),['claude']);
  st.SETUP=null;
  assert.match(String(panel(st,'image')),/还没读到/);
});

test('预览代理规则、拒绝过期计划、命中不算验证、撤销保留其他规则',()=>{
  const s=sample(),st=s.state;
  const before=structuredClone(st.RULES);
  const plan=s.assistantImages('preview');
  assert.deepEqual(st.RULES,before);
  const guard=guardOf(st,{type:'add'});
  assert.equal(plan.operation,'add');
  assert.equal(diagnosis(st).image,false);
  s.assistantImages('add',plan.token);
  assert.notEqual(guardOf(st,{type:'add'}),guard);
  assert.ok(diagnosis(st).image);
  assert.deepEqual(kwList('生图；"generate an image" log'),['生图','generate an image','log']);
  assert.equal(routeOf(st,'Generate an image of a tree','claude@mac').to,'codex@mac');
  assert.notEqual(routeOf(st,'Generate an API client','claude@mac').r?.id,'pigeon-image');
  assert.ok(!diagnosis(st).verify);
  assert.throws(()=>s.assistantImages('add',plan.token));
  const undo=s.assistantImages('preview');
  assert.equal(undo.operation,'remove');
  s.assistantImages('remove',undo.token);
  assert.deepEqual(st.RULES,before);
  st.RULES.unshift({...before[0],kw:'生图',to:'antigravity@mac'});
  assert.ok(diagnosis(st).conflict);
  assert.doesNotMatch(String(panel(st,'image')),/data-pa="image-plan"/);
});

test('接入只接受指定位置的预览，不带配置、脚本或权限文本到顾问',()=>{
  const s=sample(),st=s.state;
  const body=connectRequest(st,'gemini','config');
  assert.deepEqual(body,{agent:'gemini',places:['config']});
  const plan=s.planAgent(body);
  assert.ok(validPreview(plan,body,false));
  assert.equal(validPreview(plan,body,true),false);
  assert.equal(validPreview({...plan,preview:'a'.repeat(64)},body,true),true);
  assert.equal(validPreview({...plan,agent:'codex'},body,false),false);
  assert.equal(validPreview({...plan,files:[...plan.files,...plan.files]},body,false),false);
  assert.equal(connectRequest(st,'gemini','desktop'),null);
  assert.equal(connectRequest(st,'arbitrary','config'),null);
  assert.equal(connectRequest(st,'codex','config'),null);
  assert.ok(adviceFacts(st).every(k=>/^[a-z-]+$/.test(k)));
  const c=connectionInfo(st,'cursor');
  assert.equal(c.configured,true);
  assert.equal(c.seen,false);
  assert.equal(s.testAgent('cursor',['config']).ok,true);
  assert.equal(connectionInfo(st,'cursor').seen,false);
});

test('Grok Build 桌面、原版与统一 CLI 互斥，助手只展示可用入口',()=>{
  const old=sample(), unified=sample({grok:true});
  assert.equal(connectRequest(old.state,'cursor','grok-acp'),null);
  assert.equal(connectRequest(unified.state,'cursor','acp'),null);
  const body=connectRequest(unified.state,'cursor','grok-acp');
  assert.deepEqual(body,{agent:'cursor',places:['grok-acp']});
  assert.ok(validPreview(unified.planAgent(body),body,false));
  assert.match(String(panel(unified.state,'grok')),/plan-grok-acp/);
  const oldId=old.state.T.length;
  assert.doesNotMatch(String(panel(old.state,'grok')),/plan-grok-acp/);
  assert.equal(old.state.T.length,oldId);
});

test('三语面板在空安装与完整工作区均可渲染，原文不作为 HTML',()=>{
  const original=lang();
  try {
    for (const id of ['zh-Hans','zh-Hant','en']) {
      setLang(id);
      for (const st of [sample().state,sample({fresh:true}).state]) {
        for (const key of INTENTS) {
          const fragment=String(panel(st,key));
          assert.ok(!fragment.includes('undefined') && !fragment.includes('NaN'),key);
          assert.ok(t('assistant.'+key));
        }
      }
    }
    assert.deepEqual([...missing].filter(k=>k.includes('assistant.')),[]);
  } finally { setLang(original); }
});

test('Grok 配置片段只使用已选的本机模型与可信端口，不拼入上游地址、密钥或任意 TOML',()=>{
  const st=sample().state;
  const id='example/test.v1';
  const bad=['group/sample','a"\nextra_headers = {}','../escape','user@example.com','http://other','bad name','sk-'+'x'.repeat(36)];
  st.MP_GATEWAY={ids:[id,id,...bad],port:49123};
  assert.deepEqual(grokModels(st),[id]);
  for (const key of [...bad,'absent']) assert.equal(grokTemplate(st,key),'');
  const snippet=grokTemplate(st,id);
  assert.match(snippet,/base_url = "http:\/\/127\.0\.0\.1:49123\/v1"/);
  assert.match(snippet,/model = "example\/test.v1"/);
  assert.doesNotMatch(snippet,/^api_key|Bearer|extra_headers/m);
  assert.match(snippet,/env_key = "MAGPIE_API_KEY"/);
  assert.match(String(panel(st,'grok','',id)),/copy-local-model/);
  assert.doesNotMatch(String(panel(st,'grok')),/copy-local-model/);
  for (const port of [0,65536,'80',1.2,null]) {
    st.MP_GATEWAY.port=port;
    assert.deepEqual(grokModels(st),[]);
  }
  st.MP_GATEWAY.port=49123;
  st.SRV={integrations:{magpie:{enabled:false}}};
  assert.equal(grokTemplate(st,id),'');
  assert.match(String(panel(st,'grok','',id)),/open-integrations/);
  assert.doesNotMatch(String(panel(st,'grok','',id)),/49123|copy-local-model/);
});
