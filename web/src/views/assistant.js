// 常驻频道将设置意图和真实项目分开。对话中的执行按钮只出自当前页面的受限操作。
import { html, raw } from '../html.js';
import { t, lang } from '../i18n.js';
import { brand, icon } from '../icons.js';
import { AG } from '../core/labels.js';
import { suggest, whenOf } from '../core/route.js';
import { checkPrompt } from './first-order.js';
import { patch } from '../dom.js';
import { toast } from './toast.js';
import { INTENTS, DESTS, isEnabled, unsafeText, agentIn, intentOf, reviewers, diagnosis, imageRoute, connectionInfo, connectRequest, validPreview, verification, adviceFacts, safeHistory, grokModels, grokTemplate } from '../core/assistant.js';

const strings = (k, args) => t(`assistant.${k}`, args);
const agentName = id => id === 'cursor' ? 'Grok Build / Cursor' : AG[id]?.name || id;
const button = (op, label, primary = false, id = '') => html`<button type="button" class="${primary?'btn sm':'ghost sm'}" data-pa="${op}" data-a="${id}">${label}</button>`;
const group = (...buttons) => html`<div class="pa-buttons">${buttons}</div>`;
const actions = () => group(...INTENTS.slice(0,5).map(k=>button('topic',strings(k),false,k)));
const status = (key, ok, value) => html`<div class="pa-row"><i class="${ok?'ok':''}"></i>
  <span>${strings(key)}</span><b>${value || strings(ok ? 'ready':'pending')}</b></div>`;
const message = (text, who = 'Pigeon') => html`<div class="pa-said"><b>${who}</b><div>${text}</div></div>`;
const nav = (id = 'conn') => button('go',t(`nav.${id}`),false,id);
const echo = (k, a) => message(strings(k, a));
const threads = new WeakMap();

export function assistantState(store) {
  if (threads.has(store)) return threads.get(store);
  const key = 'pigeon.assistant.' + store.state.mode;
  let log = [];
  try { log = safeHistory(JSON.parse(localStorage.getItem(key))); } catch {}
  const session = { key, log, draft:'', provider:'local', model:'', grokModel:'', pending:false, plan:null, feedback:'', refresh:null };
  threads.set(store,session);
  return session;
}

function verifyPanel(st, route, image = false) {
  if (!route || !route.lead || !route.agent) return html`<p>${strings('noPair')}</p>${group(nav())}`;
  const name = agentName(route.lead) + ' → ' + agentName(route.agent), check = route.check;
  const done = check.state === 'verified';
  const state = done ? (st.mode === 'demo' ? 'examplePass' : 'verified')
    : check.state === 'returned' ? 'returned' : ['failed','mismatch'].includes(check.state) ? 'notVerified'
    : check.id ? 'inFlight' : 'notTested';
  const prompt = checkPrompt(st.SETUP, route);
  return html`<div class="pa-box">
    <div class="pa-between"><strong>${name}</strong><small>${strings(state)}</small></div>
    <p>${strings(image ? 'verifyImage':'verifyInfo')}</p>
    ${!done && !check.id ? html`<details><summary>${strings('prompt')}</summary><pre>${prompt}</pre></details>` : ''}
    ${group(!done && (!check.id || ['failed','mismatch'].includes(check.state)) ?
        button('copy-check',strings('copyCheck'),true,image?'image':'verify') : '',
      check.id ? button('task',strings('viewTask'),false,check.id) : '',nav())}
  </div>`;
}

function images(st) {
  if (!st.SETUP) return html`<p>${strings('notLoaded')}</p>${group(button('scan',strings('refresh')),nav())}`;
  const d=diagnosis(st);
  const blocked=!d.node || !d.claude || !d.lead || !d.codex || d.paused;
  const guide = !d.node ? 'nodeMissing' : !d.claude ? 'pluginMissing' : !d.lead ? 'leadMissing'
    : !d.codex ? 'codexMissing' : d.paused ? 'paused' : d.conflict ? 'ruleConflict' : d.image ? 'routed' : 'routeNeeded';
  return html`<p>${strings(guide)}</p>
    ${d.claude && !d.hook ? html`<p>${strings('hookPending')}</p>` : ''}
    <div class="pa-list">${status('plugin',d.claude&&d.hook,d.claude && !d.hook ? strings('noHook') : '')}
      ${status('lead',d.lead)}${status('recipient',d.codex)}
      ${status('match',d.image,d.conflict ? strings('otherRule') : '')}</div>
    ${group(!d.lead && d.canLead && d.claude ? button('lead-plan',strings('leadPlan'),true) : '',
      !d.codex ? button('topic',strings('connect'),false,'connect') : '',
      (d.managed || (!blocked && !d.image && !d.conflict)) ?
        button('image-plan',strings(d.managed?'undoPlan':'imagePlan'),!d.managed) : '',
      !blocked ? button('trial',strings('trial')) : '', nav(blocked?'conn':'route'))}
    ${!blocked && d.image && d.hook ? verifyPanel(st,d.route,true) : ''}`;
}

function connect(st, id) {
  const info=connectionInfo(st,id);
  if (!info) return html`<p>${strings('choose')}</p>
    ${group(...DESTS.filter(x=>connectionInfo(st,x)).map(x=>button('client',agentName(x),false,x)),nav())}`;
  return html`<div class="pa-between"><strong>${agentName(id)}</strong>
    <small>${strings(!info.enabled?'disabled':info.added?'added':info.detected?'found':'notFound')}</small></div>
    <div class="pa-list">
      ${info.hasMcp ? html`${status('entry',info.configured)}${status('handshake',info.configured&&info.seen,
        strings(info.configured&&info.seen?'seen':'noEvidence'))}` : ''}
      ${status('receive',info.canReceive)}
    </div>
    ${group(info.canConnect ? button('plan-config',strings('planMcp'),true,id) : '',
        info.canAcp ? button('plan-'+info.acpPlace,strings(info.acpPlace==='grok-acp'?'grokPlan':'planAcp'),true,id) : '',
        info.canTest ? button('test-config',strings('selfTest'),false,id) : '',
        info.testAcp ? button('test-acp',strings('testAcp'),false,id) : '',nav())}`;
}

function localModels(st, selected) {
  const ids=grokModels(st), snippet=grokTemplate(st,selected);
  return html`<details class="pa-box pa-local-models"><summary>${strings('mpTitle')}</summary>
    <p>${strings('mpScope')}</p>
    ${ids.length ? html`<label>${strings('mpPick')}
      <select class="pa-model" id="pa-grok-model">
        <option value="" ${snippet?'':raw('selected')}>${strings('mpSelect')}</option>
        ${ids.map(id=>html`<option value="${id}" ${selected===id?raw('selected'):''}>${id}</option>`)}
      </select></label>
      ${snippet?html`<p>${strings('mpSetup')}</p><pre>${snippet}</pre>
        ${group(button('copy-local-model',strings('mpCopy')))}<small>${strings('mpCheck')}</small>`:''}`
      :html`<p>${strings('mpUnavailable')}</p><button type="button" class="ghost sm" data-action="open-integrations">${t('integrations.title')}</button>`}
  </details>`;
}

export function panel(st, intent, target, model = '') {
  if (intent === 'connect') return connect(st,target);
  if (intent === 'image') return images(st);
  if (intent === 'grok') return html`<p>${strings('grokHelp')}</p>
    ${connect(st,'cursor')}
    ${localModels(st,model)}
    <div class="pa-box"><strong>${strings('cloud')}</strong>
    <p>${strings('cloudInfo')}</p>
    <details><summary>${strings('cloudPrompt')}</summary><pre>${strings('cloudTask')}</pre></details>
    ${group(button('cloud-copy',strings('copyCloud')),button('grok',strings('openGrok'),true))}</div>`;
  if (intent === 'verify') {
    const s=verification(st);
    return s?.steps?.some(x=>x.id!=='verify'&&!x.ok) || !s?.known ?
      html`<p>${strings('noPair')}</p>${group(button('topic',strings('diagnose'),true,'diagnose'),nav())}` :
      verifyPanel(st,s.route);
  }
  if (intent !== 'diagnose') return html`<p>${strings('scope')}</p>${actions()}`;
  const s=verification(st), route=s?.route;
  return html`<p>${strings(!s?.known ? 'notLoaded':s.pending?'remaining':'healthy',{n:s?.pending||0})}</p>
    ${s?.known ? html`<div class="pa-list">${status('node',s.steps.find(x=>x.id==='node')?.ok)}
      ${status('leader',!!route.lead,route.lead && agentName(route.lead))}
      ${status('receiver',!!route.agent,route.agent && agentName(route.agent))}
      ${status('first',s.tried,s.tried&&st.mode==='demo'?strings('examplePass'):'')}</div>`:''}
    ${group(button('scan',strings('refresh'),true),button('topic',strings('verify'),false,'verify'),nav())}`;
}

// 外部回信永远只作文本。仅对绑定的本地授权范围失效，任务状态变化不干扰无关预览。
export function guardOf(st,p) {
  if (p.type==='ask'||p.type==='enable'||p.type==='disable') return JSON.stringify([isEnabled(st),p.type==='ask' && adviceFacts(st)]);
  if (p.target) return JSON.stringify(connectionInfo(st,p.target));
  const d=diagnosis(st);
  return JSON.stringify([d.node,d.lead,d.canLead,d.claude,d.codex,d.image,d.paused,d.conflict,d.managed]);
}

function preview(plan) {
  if (!plan) return '';
  const title = strings('confirm.'+plan.type);
  return html`<div class="pa-box pa-confirm" role="group" aria-label="${title}"><strong>${title}</strong>
    <p>${strings('about.'+plan.type,{name:plan.name||'',agent:agentName(plan.agent),n:plan.facts?.length||0})}</p>
    ${plan.line ? html`<pre>${plan.line}</pre>` : ''}
    ${plan.facts?.length ? html`<small>${plan.facts.map(x=>strings('fact.'+x)).join(t('common.listSep'))}</small>` : ''}
    ${group(button('commit',strings(plan.type==='ask'?'sendOnce':'confirmWrite'),true),button('cancel',t('common.cancel')))}</div>`;
}
function historyItem(row) {
  return html`<article><div class="pa-user">${row.text || strings(row.intent)}${!row.text&&row.target?' · '+agentName(row.target):''}</div>
    ${row.answer ? message(row.answer,agentName(row.source)) : ''}
    ${row.result ? echo(row.result) : ''}</article>`;
}
function transcript(st,s) {
  const last=s.log.at(-1);
  if (!last && s.plan) return html`<div class="pa-thread">${preview(s.plan)}</div>`;
  if (!last) return html`<div class="pa-welcome"><div class="pa-logo">${brand('you')}</div>
    <h2>${strings('hello')}</h2><p>${strings('intro')}</p>
    <div class="pa-prompts">${['image','diagnose','connect','grok','verify'].map((k,i)=>html`<button type="button" data-pa="topic" data-a="${k}">
      ${icon(['route','shield','plug','mac','check'][i])}<span>${strings('example.'+k)}</span>${icon('jump')}</button>`)}</div></div>`;
  return html`<div class="pa-thread">${s.log.slice(0,-1).map(historyItem)}
    <div class="pa-current">${historyItem(last)}
      <div class="pa-response"><div class="pa-label">${brand('you')}Pigeon <small>${strings(st.mode==='demo'?'demo':'local')}</small></div>
        ${panel(st,last.intent,last.target,s.grokModel)}
      </div>
      ${preview(s.plan)}
    </div></div>`;
}
function composer(st,s) {
  const opts=reviewers(st), canAsk=opts.includes(s.provider);
  const enabled=isEnabled(st);
  return html`<div class="pa-tools"><label class="pa-picker">${brand(canAsk?s.provider:'you')}
    <select id="pa-agent" aria-label="${strings('who')}">
      ${['local',...opts].map(a=>html`<option value="${a}" ${a===s.provider?raw('selected'):''}>${a==='local'?strings('local'):agentName(a)}</option>`)}
    </select></label>
    ${canAsk && s.provider==='minimax'? html`<input class="pa-model" id="pa-model" list="pa-models" maxlength="101"
      aria-label="${strings('model')}" placeholder="${strings('defaultModel')}" value="${s.model}">
      <datalist id="pa-models"><option value="MiniMax-M4"></option><option value="MiniMax-M3.1-Flash"></option></datalist>`:''}
    ${canAsk && s.provider==='claude'?html`<small>${strings('defaultModel')}</small>`:''}
    ${enabled?button('disable-plan',strings('disable')):''}
    <span class="sp"></span>
    <button type="button" class="btn sm" data-pa="send" ${s.pending || s.plan ? raw('disabled'):''}>${icon('send')}${strings(canAsk?'preview':'send')}</button>
  </div>`;
}

function remember(s) {
  // 持久化的是选择过的话题，不保存原话、模型回复、待确认请求和真实配置。
  try { localStorage.setItem(s.key,JSON.stringify(safeHistory(s.log))); } catch {}
}
function record(s, row) {
  s.log.push({target:'',source:'local',...row});
  s.log=s.log.slice(-12);
  s.plan=null; s.feedback=''; remember(s);
}

export function mountAssistant(root,store) {
  const s=assistantState(store), st=store.state, demo=st.mode==='demo';
  const controller = new AbortController(), opts = { signal:controller.signal };
  s.plan=null;
  root.className='chmain pa';
  patch(root,html`<header class="pa-head" data-drag><div class="pa-label">${brand('you')}Pigeon</div>
    <span class="sp"></span>${button('clear',strings('clear'))}</header>
    <div class="pa-scroll"></div>
    <div class="pa-foot"><div class="pa-notice" role="status" aria-live="polite"></div>
      <div class="pa-shortcuts"></div>
      <div class="pa-input">
        <textarea rows="2" id="pa-input" maxlength="1200" aria-label="${strings('input')}" placeholder="${strings('input')}"></textarea>
        <div class="pa-controls"></div>
      </div><div class="pa-privacy"></div>
    </div>`);
  const find = k => root.querySelector(k);
  const scroll=find('.pa-scroll'), input=find('#pa-input');
  input.value=s.draft;
  let lastMarkup='', lastBar='';
  function paint(bottom=false) {
    if (controller.signal.aborted) return;
    if (s.provider!=='local' && !reviewers(st).includes(s.provider)) {
      s.provider='local';
      if (['enable','ask'].includes(s.plan?.type)) s.plan=null;
      s.feedback='unavailable';
    }
    if (s.plan && !s.pending && s.plan.guard !== guardOf(st,s.plan)) {
      s.plan=null; s.feedback='stale';
    }
    // 任务事件只刷新状态，内容没变化时不重建输入区、焦点和动画。
    if (s.grokModel && !grokModels(st).includes(s.grokModel)) s.grokModel='';
    const details=[...scroll.querySelectorAll('details')].map(x=>x.open);
    const position=scroll.scrollTop, near=scroll.scrollHeight-position-scroll.clientHeight<35;
    const next=transcript(st,s);
    if (String(next)!==lastMarkup) { patch(scroll,next); lastMarkup=String(next); }
    scroll.querySelectorAll('details').forEach((x,i)=>{x.open=!!details[i]});
    scroll.scrollTop=(bottom || near) ? scroll.scrollHeight : position;
    patch(find('.pa-shortcuts'),s.log.length?actions():'');
    const bar=composer(st,s);
    if (String(bar)!==lastBar) { patch(find('.pa-controls'),bar); lastBar=String(bar); }
    find('.pa-privacy').textContent=strings(demo?'demoPrivacy':s.provider==='local'?'privacy':'sendPrivacy');
    find('.pa-notice').textContent=s.pending?strings('working'):s.feedback ? strings(s.feedback,s.feedbackArgs) : '';
    if (!s.pending && input.value!==s.draft && document.activeElement!==input) input.value=s.draft;
    root.querySelectorAll('button[data-pa],button[data-action="open-integrations"],select,input,textarea').forEach(el=>{
      if (s.pending || (s.plan&&!['cancel','commit'].includes(el.dataset.pa))) el.disabled=true;
      else if (!s.plan) el.disabled=false;
    });
  }
  s.refresh=paint;
  function show(k) { s.feedback=k; s.refresh?.(true); }
  function plan(value) {
    s.feedback='';
    s.plan={...value,guard:guardOf(st,value)};
  }
  async function run(fn) {
    if (s.pending) return;
    s.pending=true; paint(true);
    try { await fn(); } catch(e) {
      const code=['preview_conflict','invalid_preview'].includes(e.body?.code) ? 'stale' : e.body?.code;
      s.feedback=['disabled','secret','unavailable','busy','invalid','failed','timeout','stale'].includes(code)?code:'failed';
    } finally { s.pending=false; s.refresh?.(true); }
  }
  const clearInput=()=>{s.draft='';input.value='';};
  const ask=()=> {
    s.feedback='';
    const text=input.value.trim();
    if (!text || s.pending || s.plan) return;
    if (unsafeText(text)) return show('secret');
    const id=s.provider;
    if (id==='local') {
      record(s,{intent:intentOf(text),target:agentIn(text),text});clearInput(); paint(true);return;
    }
    if (!reviewers(st).includes(id)) return show('unavailable');
    if (!isEnabled(st)) {plan({type:'enable'});paint(true);return;}
    const model = id==='minimax' ? s.model.trim() : '';
    if (new TextEncoder().encode(text).length>1600 || (model && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(model)||unsafeText(model)))) return show('invalid');
    plan({type:'ask',agent:id,name:agentName(id)+(model?' · '+model:''),model,line:text,facts:adviceFacts(st)});
    paint(true);
  };

  async function commit(p) {
    if (!p) return;
    s.plan=null;
    if (p.guard!==guardOf(st,p)) return show('stale');
    if (p.type==='ask') {
      if (!isEnabled(st)||!reviewers(st).includes(p.agent)) return show('unavailable');
      const result=await store.advisorAsk({agent:p.agent,message:p.line,lang:lang(),facts:p.facts,...(p.model?{model:p.model}:{})});
      if (!result?.ok || result.agent!==p.agent || typeof result.text!=='string') return show('failed');
      const local=intentOf(p.line), intent=local==='help'&&INTENTS.includes(result.intent)?result.intent:local;
      record(s,{text:p.line,source:p.agent,target:agentIn(p.line),intent,answer:result.text});
      clearInput();
    } else if (p.type==='enable'||p.type==='disable') {
      await store.advisorEnabled(p.type==='enable');
      if (p.type==='disable') s.provider='local';
      show(p.type==='enable'?'enabled':'turnedOff');
    } else if (p.type==='lead') {
      const d=diagnosis(st);
      if (d.lead || !d.canLead || !d.claude) return show('stale');
      const r=await store.toggleLead('claude',st.home);
      show(r?.ok && diagnosis(st).lead?'leadDone':'failed');
    } else if (p.type==='add'||p.type==='remove') {
      const r=await store.assistantImages(p.type,p.token);
      show(r?.operation===p.type && r.ok ? (p.type==='add'?'saved':'removed'):'failed');
    } else if (p.type==='config'||p.type==='acp'||p.type==='grok-acp') {
      const body=connectRequest(st,p.target,p.type);
      if (!body || body.agent!==p.agent) return show('stale');
      const result=await store.addAgent({...body,...(p.preview?{preview:p.preview}:{})});
      const info=connectionInfo(st,p.target);
      show(result?.ok && (p.type==='config'?info?.configured:info?.testAcp)?'configured':'recheck');
    }
  }

  async function act(op,a) {
    if (s.pending || (s.plan&&!['commit','cancel'].includes(op))) return;
    if (op==='send') { ask();return; }
    s.feedback='';
    if (op==='clear') {
      s.log=[];s.plan=null;s.feedback='';s.provider='local';s.model='';s.grokModel='';clearInput();remember(s);paint();return;
    }
    if (op==='cancel') {s.plan=null;show('cancelled');return;}
    if (op==='commit') return run(()=>commit(s.plan));
    if (op==='topic'||op==='client') {
      record(s,op==='topic'?{intent:a}:{intent:'connect',target:a});paint(true);return;
    }
    if (op==='go') {store.setView(a);return;}
    if (op==='task') { store.chanFocus(a);return; }
    if (op==='lead-plan'||op==='disable-plan') {
      plan({type:op==='lead-plan'?'lead':'disable'});paint(true);return;
    }
    if (op==='copy-local-model') {
      const text=grokTemplate(st,s.grokModel);
      if (!text || text!==find('.pa-local-models pre')?.textContent) return show('stale');
      try { await navigator.clipboard.writeText(text); show('mpCopied'); }
      catch { show('copyFailed'); }
      return;
    }
    if (op==='copy-check'||op==='cloud-copy') {
      const route = a==='image'?imageRoute(st):verification(st)?.route;
      if (op==='copy-check' && !route?.agent) return show('noPair');
      try {
        await navigator.clipboard.writeText(op==='cloud-copy'?strings('cloudTask'):checkPrompt(st.SETUP,route));
        show(op==='cloud-copy'?'copied':'paste');
      } catch { show('copyFailed'); }
      return;
    }
    if (op==='grok') {
      if (demo) return show('demoOpen');
      return run(async()=>{await store.openGrok(); show('opened');});
    }
    if (op==='scan') return run(async()=>{
      await Promise.all([store.recheckSetup(),store.reloadAgents()]); show('refreshed');
    });
    if (op==='image-plan') return run(async()=>{
      const r=await store.assistantImages('preview');
      if (!r?.ok || !['add','remove'].includes(r.operation) || !r.token) return show('failed');
      if (!controller.signal.aborted) plan({type:r.operation,token:r.token,line:r.keywords});
    });
    if (op==='trial') return run(async()=>{
      const result=demo?suggest(st,'生图',null,'claude@'+st.home):await store.assistantTrial();
      const rule = st.RULES.find(x=>x.id===result?.rule);
      s.feedbackArgs={rule:rule?whenOf(rule)||rule.id:'',agent:agentName(result?.suggested?.split('@')[0] || '')};
      show(!rule?'trialMiss':result.fb?'trialFallback':result.suggested==='codex@'+st.home?'trialOK':'trialOther');
    });
    if (op.startsWith('plan-')) return run(async()=>{
      const type=op.slice(5), body=connectRequest(st,a,type);
      if (!body) return show('stale');
      const r=await store.planAgent(body);
      if (!validPreview(r,body,!demo)) return show('inspect');
      if (!controller.signal.aborted) plan({type,agent:body.agent,target:a,name:agentName(a),
        line:type==='config'?r.files[0].file:r.manual[0].commands?.[0],preview:r.preview});
    });
    if (op.startsWith('test-')) return run(async()=>{
      const info=connectionInfo(st,a), acp=op==='test-acp';
      if (!(acp?info?.testAcp:info?.canTest)) return show('stale');
      const result=await store.testAgent(info.id,[acp?info.acpPlace:'config']);
      show(result?.ok?'selfPassed':'failed');
    });
  }

  root.addEventListener('click',e=>{
    const el=e.target.closest('[data-pa]');
    if (el&&!el.disabled) act(el.dataset.pa,el.dataset.a).catch(()=>toast(strings('failed')));
  },opts);
  root.addEventListener('change',e=>{
    if (e.target.id==='pa-grok-model') {
      s.grokModel=e.target.value; s.feedback=''; paint();
      find('.pa-local-models .pa-buttons')?.scrollIntoView({block:'nearest'});
      return;
    }
    if (e.target.id!=='pa-agent') return;
    s.provider=e.target.value; s.feedback=''; paint();
  },opts);
  input.addEventListener('keydown',e=>{
    if (e.key==='Enter'&&!e.isComposing&&!e.shiftKey) {e.preventDefault();ask();}
  },opts);
  root.addEventListener('input',e=>{
    if (e.target===input) s.draft=input.value;
    if (e.target.id==='pa-model') s.model=e.target.value;
  },opts);
  const off=store.on(['SRV','SETUP','AGS','lead','DEV','paused','RULES','T','MP_GATEWAY','settings.lang'],()=>paint());
  paint(true);
  return ()=>{controller.abort();off();s.refresh=null;s.plan=null;};
}
