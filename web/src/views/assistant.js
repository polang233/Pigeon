// 常驻频道将设置意图和真实项目分开。对话中的执行按钮只出自当前页面的受限操作。
import { html, raw } from '../html.js';
import { t, lang } from '../i18n.js';
import { brand, icon } from '../icons.js';
import { AG } from '../core/labels.js';
import { suggest, whenOf, kwLabel } from '../core/route.js';
import { checkPrompt } from './first-order.js';
import { patch } from '../dom.js';
import { toast } from './toast.js';
import { validTrialId, trialOf, trialState, usableImage } from '../core/image-trial.js';
import { gatewayModels, senderRoute, INTENTS, DESTS, isEnabled, unsafeText, agentIn, intentOf, reviewers, diagnosis, imageRoute, connectionInfo, connectRequest, validPreview, verification, adviceFacts, safeHistory, grokModels, grokTemplate } from '../core/assistant.js';

const strings = (k, args) => t(`assistant.${k}`, args);
const agentName = id => id === 'magpie' ? 'Magpie' : id === 'cursor' ? 'Grok Build / Cursor' : AG[id]?.name || id;
const button = (op, label, primary = false, id = '') => html`<button type="button" class="${primary?'btn sm':'ghost sm'}" data-pa="${op}" data-a="${id}">${label}</button>`;
const group = (...buttons) => html`<div class="pa-buttons">${buttons}</div>`;
const actions = () => group(...INTENTS.filter(k=>k!=='help').map(k=>button('topic',strings(k),false,k)));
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
  const session = { key, log, draft:'', provider:'local', model:'', grokModel:'', cloudOS:'macOS', cloudKind:'installer', pending:false, plan:null, feedback:'', refresh:null };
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

export function trialPanel(st, current, canStart = true) {
  const trial = trialOf(st,current), state = trialState(st,trial);
  const waiting = state === 'waiting', active = ['waiting','running'].includes(state);
  const ready = state === 'ready';
  return html`<div class="pa-box pa-trial">
    <div class="pa-between"><strong>${strings('picture.title')}</strong><small>${strings('picture.'+state)}</small></div>
    <p>${strings(ready ? 'picture.review' : waiting ? 'picture.paste' : 'picture.cost')}</p>
    ${waiting ? html`<details><summary>${strings('prompt')}</summary><pre>${strings('picture.prompt',{id:trial.id})}</pre></details>` : ''}
    ${ready ? html`<div class="pa-pictures">${trial.proof.images.filter(usableImage).slice(0,3).map(x=>html`<figure>
      <img src="${x.thumbnail}" alt="${x.name}" width="112" height="112"><figcaption>${x.width} × ${x.height}</figcaption>
    </figure>`)}</div>` : ''}
    ${group(canStart && !active && state!=='returned' ? button('prepare-picture',strings(state==='idle'?'picture.start':'picture.again'),state==='idle') : '',
      waiting ? button('copy-picture',strings('picture.copy'),true,trial.id) : '',
      waiting ? button('cancel-picture',strings('picture.cancel'),false,trial.id) : '',
      ['returned','ready','invalid','missing','unavailable'].includes(state) ? button('inspect-picture',strings('picture.inspect'),!ready,trial.id) : '',
      trial && !['waiting','expired'].includes(state) ? button('task',strings('viewTask'),false,trial.id) : '')}
  </div>`;
}

function images(st, trial) {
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
    ${!blocked && d.image && d.hook ? verifyPanel(st,d.route,true) : ''}
    ${st.mode==='live' && (!blocked && d.image && d.hook || trialOf(st,trial)) ? trialPanel(st,trial,!blocked && d.image && d.hook) : ''}`;
}

function dispatchText(route) {
  const {source,check,mode}=route;
  if (check.state==='returned') return strings('dispatch.resume',{id:check.id});
  return strings('dispatch.prompt',{ agent:source, args:mode==='lead'?'{"agent":"codex"}':'{"agent":"codex","mode":"dispatch"}' });
}

function delegatePanel(st, target) {
  const source=target==='gemini'?'gemini':'antigravity';
  const other=source==='gemini'?'antigravity':'gemini';
  const r=senderRoute(st,source), {mode,check}=r;
  const copy=r.ready && ['ready','returned','failed','mismatch'].includes(check.state);
  const step=check.state==='verified'?'ok':check.state==='returned'?'returned':
    ['failed','mismatch'].includes(check.state)?'failed':check.state==='asking'?'asking':check.id?'running':'notTested';
  return html`<div class="pa-between"><strong>${agentName(source)} → Codex</strong>
    ${button('sender',strings('dispatch.switch',{name:agentName(other)}),false,other)}</div>
    <p>${strings('dispatch.'+mode)}</p>
    <div class="pa-list">${status('entry',mode!=='missing')}
      ${status('handshake',r.seen,r.seen?strings('seen'):strings('noEvidence'))}
      ${status('recipient',r.codex)}
      ${status('dispatch.return',step==='ok',strings('dispatch.state.'+step))}</div>
    ${r.ready ? html`<p>${strings('dispatch.client',{name:agentName(source)})}</p>` : ''}
    ${copy ? html`<details><summary>${strings('prompt')}</summary><pre>${dispatchText(r)}</pre></details>` : ''}
    ${group(mode==='missing'?button('client',strings('dispatch.setup',{name:agentName(source)}),true,source):'',
      !r.codex?button('client',strings('dispatch.setup',{name:'Codex'}),true,'codex'):'',
      copy && st.mode==='live'?button('copy-dispatch',strings('copyCheck'),true,source):'',
      check.id?button('task',strings('viewTask'),false,check.id):'',nav())}
    ${r.ready ? html`<div class="pa-box"><strong>${strings('dispatch.example')}</strong>
      <p>${strings('dispatch.request')}</p>
      <small>${strings('dispatch.scope')}</small></div>` : ''}`;
}

function connect(st, id) {
  const info=connectionInfo(st,id);
  if (!info) return html`<p>${strings('choose')}</p>
    ${group(...DESTS.filter(x=>connectionInfo(st,x)).map(x=>button('client',agentName(x),false,x)),nav())}`;
  const paired = id === 'copilot' && connectionInfo(st,id,'cli-mcp')?.hasMcp;
  const entry = (place,label) => {
    const slot = connectionInfo(st,id,place);
    if (!slot?.hasMcp) return '';
    return html`<div class="pa-entry">
      ${label ? html`<strong>${label}</strong>` : ''}
      <div class="pa-list">${status('entry',slot.configured)}
        ${status('handshake',slot.configured&&slot.seen,strings(slot.configured&&slot.seen?'seen':'noEvidence'))}</div>
      ${slot.canConnect || slot.canTest ? group(
        slot.canConnect ? button('plan-'+place,strings('planMcp'),true,id) : '',
        slot.canTest ? button('test-'+place,strings('selfTest'),false,id) : '') : ''}
    </div>`;
  };
  return html`<div class="pa-between"><strong>${agentName(id)}</strong>
    <small>${strings(!info.enabled?'disabled':info.added?'added':info.detected?'found':'notFound')}</small></div>
    ${entry('config',paired?'VS Code':'')}${paired?entry('cli-mcp','Copilot CLI'):''}
    <div class="pa-list">${status('receive',info.canReceive)}</div>
    ${group(info.canAcp ? button('plan-'+info.acpPlace,strings(info.acpPlace==='grok-acp'?'grokPlan':'planAcp'),true,id) : '',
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

export function cloudTask(os, kind = 'installer') {
  if (kind !== 'source') {
    const win = os === 'Windows';
    return strings('cloudInstall', {os:win?'Windows':'macOS',file:win?'PigeonSetup.exe':'Pigeon.dmg',
      steps:strings(win?'cloudWindows':'cloudMac')});
  }
  return strings('cloudTask', { os:os==='Windows'?'Windows':'macOS',
    command:os==='Windows'?'windows/verify.ps1':'/bin/bash -p tools/verify-macos.sh' });
}
function cloudPanel(os, canOpen, kind) {
  const platform = os==='Windows' ? os : 'macOS';
  return html`<div class="pa-box pa-cloud">
    <div class="pa-between"><strong>${strings('cloud')}</strong>
      <div class="seg sm" role="group" aria-label="${strings('cloudPlatform')}">
        ${['macOS','Windows'].map(x=>html`<button type="button" data-pa="cloud-platform" data-a="${x}" aria-pressed="${platform===x?'true':'false'}">${x}</button>`)}
      </div>
    </div>
    <div class="pa-between">
      <div class="seg sm" role="group" aria-label="${strings('cloudMaterial')}">
        ${['installer','source'].map(x=>html`<button type="button" data-pa="cloud-kind" data-a="${x}" aria-pressed="${(kind||'installer')===x?'true':'false'}">${strings('cloudKind.'+x)}</button>`)}
      </div>
    </div>
    <p>${strings(kind==='source'?'cloudInfo':'cloudInstallerInfo',{os:platform, file:platform==='Windows'?'.exe':'.dmg'})}</p>
    <details><summary>${strings('cloudPrompt')}</summary><pre>${cloudTask(platform,kind)}</pre></details>
    ${group(button('cloud-copy',strings('copyCloud')),canOpen ? button('grok',strings('openGrok'),true) : '')}
    <small>${strings('cloudBoundary')}</small>
  </div>`;
}

export function panel(st, intent, target, model = '', trial = null, cloudOS = 'macOS', cloudKind = 'installer') {
  if (intent === 'connect') return connect(st,target);
  if (intent === 'image') return st.SETUP?.capabilities?.imageTrial === false ? html`<p>${t('live.api.unsupported')}</p>` : images(st, trial);
  if (intent === 'delegate') return delegatePanel(st,target);
  if (intent === 'grok') return html`<p>${strings('grokHelp')}</p>
    ${cloudPanel(cloudOS, st.SETUP?.capabilities?.openGrok !== false, cloudKind)}
    ${localModels(st,model)}
    <details class="pa-box"><summary>${strings('connectLocalGrok')}</summary>${connect(st,'cursor')}</details>`;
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
  if (p.type==='ask'||p.type==='enable'||p.type==='enableGateway'||p.type==='disable') {
    const gateway=p.agent==='magpie' || p.type==='enableGateway';
    return JSON.stringify([isEnabled(st),p.type==='ask' && adviceFacts(st),
      gateway && [st.SRV?.advisor?.magpie,st.MP_GATEWAY?.port,gatewayModels(st).includes(p.model)]]);
  }
  if (p.target) return JSON.stringify(connectionInfo(st,p.target,p.type==='cli-mcp'?'cli-mcp':'config'));
  const d=diagnosis(st);
  return JSON.stringify([d.node,d.lead,d.canLead,d.claude,d.codex,d.image,d.paused,d.conflict,d.managed]);
}

function preview(plan) {
  if (!plan) return '';
  const kind = plan.type==='ask' && plan.agent==='magpie' ? 'gatewayAsk' : plan.type;
  const title = strings('confirm.'+kind);
  return html`<div class="pa-box pa-confirm" role="group" aria-label="${title}"><strong>${title}</strong>
    <p>${strings('about.'+kind,{name:plan.name||'',agent:agentName(plan.agent),n:plan.facts?.length||0,port:plan.gatewayPort||''})}</p>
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
    <div class="pa-prompts">${['image','delegate','diagnose','connect','grok','verify'].filter(k=>k!=='image'||st.SETUP?.capabilities?.imageTrial!==false).map(k=>html`<button type="button" data-pa="topic" data-a="${k}">
      ${icon(({image:'route',delegate:'send',diagnose:'shield',connect:'plug',grok:'mac',verify:'check'})[k])}<span>${strings('example.'+k)}</span>${icon('jump')}</button>`)}</div></div>`;
  return html`<div class="pa-thread">${s.log.slice(0,-1).map(historyItem)}
    <div class="pa-current">${historyItem(last)}
      <div class="pa-response"><div class="pa-label">${brand('you')}Pigeon <small>${strings(st.mode==='demo'?'demo':'local')}</small></div>
        ${panel(st,last.intent,last.target,s.grokModel,s.trial,s.cloudOS,s.cloudKind)}
      </div>
      ${preview(s.plan)}
    </div></div>`;
}
function composer(st,s) {
  const opts=reviewers(st), canAsk=opts.includes(s.provider);
  const enabled=isEnabled(st);
  return html`<div class="pa-tools"><label class="pa-picker">${canAsk && s.provider==='magpie'?icon('plug'):brand(canAsk?s.provider:'you')}
    <select id="pa-agent" aria-label="${strings('who')}">
      ${['local',...opts].map(a=>html`<option value="${a}" ${a===s.provider?raw('selected'):''}>${a==='local'?strings('local'):agentName(a)}</option>`)}
      ${st.mode==='live' && st.SETUP?.codex?.found ? html`<option disabled value="codex" title="${strings('codexUnavailable')}">Codex · ${strings('dispatch.notAdvisor')}</option>` : ''}
    </select></label>
    ${canAsk && s.provider==='magpie'?html`<select class="pa-model" id="pa-gateway-model" aria-label="${strings('model')}">
      <option value="" ${s.model?'':raw('selected')}>${strings('mpSelect')}</option>
      ${gatewayModels(st).map(id=>html`<option value="${id}" ${id===s.model?raw('selected'):''}>${id}</option>`)}
    </select>`:''}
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
      s.provider='local';s.model='';
      if (['enable','enableGateway','ask'].includes(s.plan?.type)) s.plan=null;
      s.feedback='unavailable';
    }
    if (s.plan && !s.pending && s.plan.guard !== guardOf(st,s.plan)) {
      s.plan=null; s.feedback='stale';
    }
    if (s.provider==='magpie' && !gatewayModels(st).includes(s.model)) s.model='';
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
    find('.pa-privacy').textContent=strings(demo?'demoPrivacy':s.provider==='local'?'privacy':s.provider==='magpie'?'gatewayPrivacy':'sendPrivacy');
    find('.pa-notice').textContent=s.pending?strings('working'):s.feedback ? strings(s.feedback,s.feedbackArgs) : '';
    if (!s.pending && input.value!==s.draft && document.activeElement!==input) input.value=s.draft;
    root.querySelectorAll('button[data-pa],button[data-action="open-integrations"],select,input,textarea').forEach(el=>{
      if (s.pending || (s.plan&&!['cancel','commit'].includes(el.dataset.pa))) el.disabled=true;
      else if (!s.plan) el.disabled=false;
    });
  }
  s.refresh=paint;
  let expiry;
  const refreshTicket = () => {
    clearTimeout(expiry);
    if (s.trial?.until > Date.now()) expiry=setTimeout(() => s.refresh?.(), s.trial.until-Date.now()+50);
  };
  refreshTicket();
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
      if (intentOf(text)==='grok') s.cloudKind=/源码|原始碼|源代[码碼]|\bsource\b|verify-macos\.sh|verify\.ps1/i.test(text)?'source':'installer';
      if (intentOf(text)==='grok' && /windows|\bwin(?:10|11)?\b/i.test(text)) s.cloudOS='Windows';
      else if (intentOf(text)==='grok' && /macos|\bmac\b/i.test(text)) s.cloudOS='macOS';
      record(s,{intent:intentOf(text),target:agentIn(text),text});clearInput(); paint(true);return;
    }
    if (!reviewers(st).includes(id)) return show('unavailable');
    const gateway = id==='magpie', port=st.MP_GATEWAY?.port;
    if (gateway && !gatewayModels(st).includes(s.model)) return show('mpSelect');
    if (gateway && (!isEnabled(st) || st.SRV?.advisor?.magpie!==true)) {
      plan({type:'enableGateway',agent:id,name:s.model,model:s.model,gatewayPort:port});paint(true);return;
    }
    if (!isEnabled(st)) {plan({type:'enable'});paint(true);return;}
    const model = gateway ? s.model : id==='minimax' ? s.model.trim() : '';
    if (new TextEncoder().encode(text).length>1600 || (!gateway && model && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(model)||unsafeText(model)))) return show('invalid');
    plan({type:'ask',agent:id,name:agentName(id)+(model?' · '+model:''),model,line:text,facts:adviceFacts(st),...(gateway?{gatewayPort:port}:{})});
    paint(true);
  };

  async function commit(p) {
    if (!p) return;
    s.plan=null;
    if (p.guard!==guardOf(st,p)) return show('stale');
    if (p.type==='ask') {
      if (!isEnabled(st)||!reviewers(st).includes(p.agent)) return show('unavailable');
      if (p.agent==='magpie' && (st.SRV?.advisor?.magpie!==true || !gatewayModels(st).includes(p.model) || p.gatewayPort!==st.MP_GATEWAY?.port)) return show('stale');
      const result=await store.advisorAsk({...(p.gatewayPort?{gatewayPort:p.gatewayPort}:{}),agent:p.agent,message:p.line,lang:lang(),facts:p.facts,...(p.model?{model:p.model}:{})});
      if (!result?.ok || result.agent!==p.agent || typeof result.text!=='string') return show('failed');
      const local=intentOf(p.line), intent=local==='help'&&INTENTS.includes(result.intent)?result.intent:local;
      record(s,{text:p.line,source:p.agent,target:agentIn(p.line),intent,answer:result.text});
      clearInput();
    } else if (p.type==='enable'||p.type==='enableGateway'||p.type==='disable') {
      await store.advisorEnabled(p.type!=='disable',p.type==='enableGateway');
      if (p.type==='disable') s.provider='local';
      show(p.type!=='disable'?'enabled':'turnedOff');
    } else if (p.type==='lead') {
      const d=diagnosis(st);
      if (d.lead || !d.canLead || !d.claude) return show('stale');
      const r=await store.toggleLead('claude',st.home);
      show(r?.ok && diagnosis(st).lead?'leadDone':'failed');
    } else if (p.type==='add'||p.type==='remove') {
      const r=await store.assistantImages(p.type,p.token);
      show(r?.operation===p.type && r.ok ? (p.type==='add'?'saved':'removed'):'failed');
    } else if (p.type==='config'||p.type==='cli-mcp'||p.type==='acp'||p.type==='grok-acp') {
      const body=connectRequest(st,p.target,p.type);
      if (!body || body.agent!==p.agent) return show('stale');
      const result=await store.addAgent({...body,...(p.preview?{preview:p.preview}:{})});
      const mcp=p.type==='config'||p.type==='cli-mcp';
      const info=connectionInfo(st,p.target,mcp?p.type:'config');
      show(result?.ok && (mcp?info?.configured:info?.testAcp)?'configured':'recheck');
    }
  }

  async function act(op,a) {
    if (s.pending || (s.plan&&!['commit','cancel'].includes(op))) return;
    if (op==='send') { ask();return; }
    s.feedback='';
    if (op==='clear') {
      s.log=[];s.plan=null;s.trial=null;s.feedback='';s.provider='local';s.model='';s.grokModel='';s.cloudOS='macOS';s.cloudKind='installer';clearInput();remember(s);paint();return;
    }
    if (op==='cancel') {s.plan=null;show('cancelled');return;}
    if (op==='commit') return run(()=>commit(s.plan));
    if (op==='topic'||op==='client') {
      record(s,op==='topic'?{intent:a}:{intent:'connect',target:a});paint(true);return;
    }
    if (op==='sender' && ['gemini','antigravity'].includes(a)) {
      record(s,{intent:'delegate',target:a});paint(true);return;
    }
    if (op==='copy-dispatch' && !demo) {
      const route=senderRoute(st,a);
      if (!route?.ready || !['ready','returned','failed','mismatch'].includes(route.check.state)) return show('stale');
      try { await navigator.clipboard.writeText(dispatchText(route)); show('paste'); }
      catch { show('copyFailed'); }
      return;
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
    if (op==='cloud-kind' && ['installer','source'].includes(a)) {
      s.cloudKind=a; s.feedback=''; paint();return;
    }
    if (op==='cloud-platform' && ['Windows','macOS'].includes(a)) {
      s.cloudOS=a; s.feedback=''; paint();return;
    }
    if (op==='copy-check'||op==='cloud-copy') {
      const route = a==='image'?imageRoute(st):verification(st)?.route;
      if (op==='copy-check' && !route?.agent) return show('noPair');
      try {
        await navigator.clipboard.writeText(op==='cloud-copy'?cloudTask(s.cloudOS,s.cloudKind):checkPrompt(st.SETUP,route));
        show(op==='cloud-copy'?'copied':'paste');
      } catch { show('copyFailed'); }
      return;
    }
    if (op==='grok') {
      if (demo) return show('demoOpen');
      return run(async()=>{await store.openGrok(); show('opened');});
    }
    if (op==='scan') return run(async()=>{
      const [, ok] = await Promise.all([store.recheckSetup(),store.reloadAgents()]);
      show(ok === false ? 'scanFailed' : 'refreshed');
    });
    if (op==='prepare-picture' && !demo) return run(async()=>{
      const d=diagnosis(st);
      if (!d.image || !d.hook || !d.node || d.paused) return show('stale');
      const res=await store.imageTrial('prepare');
      if (!res?.ok || !validTrialId(res.id)) return show('failed');
      s.trial={ id:res.id, until:Date.now()+600000 };
      if (!controller.signal.aborted) refreshTicket();
      show('picture.prepared');
    });
    if (op==='cancel-picture' && !demo) return run(async()=>{
      if (!validTrialId(a) || s.trial?.id!==a || trialState(st,s.trial)!=='waiting') return show('stale');
      try {
        const result=await store.imageTrial('cancel',a);
        if (!result?.ok) return show('failed');
        s.trial=null; clearTimeout(expiry); show('picture.withdrawn');
      } catch(e) {
        if (e.body?.code==='claimed') return show('picture.claimed');
        throw e;
      }
    });
    if (op==='copy-picture' && !demo) {
      if (!validTrialId(a) || s.trial?.id!==a || trialState(st,s.trial)!=='waiting') return show('stale');
      try { await navigator.clipboard.writeText(strings('picture.prompt',{id:a})); show('picture.paste'); }
      catch { show('copyFailed'); }
      return;
    }
    if (op==='inspect-picture' && !demo) return run(async()=>{
      const trial=trialOf(st,s.trial);
      if (!trial || a!==trial.id || !st.T.some(t=>t.id===a&&t.state==='home')) return show('stale');
      s.trial={id:a};
      const proof=await store.imageTrial('inspect',a);
      if (s.trial?.id===a) s.trial={id:a,proof};
      show('picture.'+trialState(st,s.trial));
    });
    if (op==='image-plan') return run(async()=>{
      const r=await store.assistantImages('preview');
      if (!r?.ok || !['add','remove'].includes(r.operation) || !r.token) return show('failed');
      if (!controller.signal.aborted) plan({type:r.operation,token:r.token,line:kwLabel(r.keywords)});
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
        line:type==='config'||type==='cli-mcp'?r.files[0].file:r.manual[0].commands?.[0],preview:r.preview});
    });
    if (op.startsWith('test-')) return run(async()=>{
      const acp=op==='test-acp', place=op==='test-cli-mcp'?'cli-mcp':'config';
      const info=connectionInfo(st,a,place);
      if (!(acp?info?.testAcp:info?.canTest)) return show('stale');
      const result=await store.testAgent(info.id,[acp?info.acpPlace:place]);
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
    if (e.target.id==='pa-gateway-model') { s.model=e.target.value;s.feedback='';paint();return; }
    if (e.target.id!=='pa-agent') return;
    s.model='';s.provider=e.target.value; s.feedback=''; paint();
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
  return ()=>{clearTimeout(expiry);controller.abort();off();s.refresh=null;s.plan=null;};
}
