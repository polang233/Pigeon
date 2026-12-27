// 第一次使用的引导：占满内容区，一次只问一件事（Node 前提仅在有问题时插入 → 选指挥 → 选接收方 → 连上它们 → 派第一单）。
// 复用 core/setup.js（setupStatus、checkRoute、verificationOf）、views/first-order.js（checkPrompt）和 views/agents.js（diffHTML）。
import { html, raw, bool, fill } from '../html.js';
import { t } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, mpart, patch, reduce } from '../dom.js';
import { AG, catText } from '../core/labels.js';
import { checkRoute, nodeState, claudeState, nodeCmd, NODE_MIN } from '../core/setup.js';
import {
  guideSteps, guideResumeStep, leadCandidates, receiverCandidates,
  connectPlan, verifyProgress, guideExamples, leadRouteKey, leadTogglePlace,
} from '../core/guide.js';
import { checkPrompt } from './first-order.js';
import { diffHTML } from './agents.js';
import { cmdBox } from './parts.js';
import { registerAll, guard } from '../actions.js';
import { toast } from './toast.js';

let store, st, ui;
const live = () => st.mode === 'live';

const extLink = (href, text) => html`<a class="extl" href="${href}" target="_blank" rel="noopener">${text}${icon('ext')}</a>`;
const placeLabel = (f, pid, fallback) => catText(`agents.${f?.id}.place.${pid}`, fallback || pid);
const restartLabel = (f, pid, fallback) => catText(`agents.${f?.id}.place.${pid}.restart`, fallback || '');

const agentLabel = (a, place = '') => {
  if (a === 'claude' && place === 'desktop') return t('check.desktop');
  if (a === 'copilot' && place === 'cli-mcp') return 'Copilot CLI';
  return AG[a]?.name || a;
};

function pigeonArt(kind = 'rest') {
  const fn = globalThis.window?.Pigeon?.Brand?.pigeon;
  if (typeof fn !== 'function') return html`<span class="guide-mark" aria-hidden="true"></span>`;
  const sprite = fn('#268777', kind);
  return html`<i class="guide-bird ${kind}" style="background-image:${raw(sprite.url)}" aria-hidden="true"></i>`;
}

/* ---------- 同步当前步骤与默认选择 ---------- */
function ensureSelection() {
  const g = ui.guide;
  const steps = guideSteps(st);
  if (!g.step || !steps.includes(g.step)) g.step = guideResumeStep(st, g);
  // Node 装好了自动离开 node 步骤
  if (g.step === 'node' && nodeState(st.SETUP) === 'ok') g.step = guideResumeStep(st, g);

  const leads = leadCandidates(st);
  if (!g.lead || !leads.all.some(x => x.a === g.lead)) {
    const pick = leads.all.find(x => x.a === leads.best);
    if (pick) { g.lead = pick.a; g.leadPlace = pick.place; }
  } else {
    const cur = leads.all.find(x => x.a === g.lead);
    if (cur && !g.leadPlace) g.leadPlace = cur.place;
  }

  const recvs = receiverCandidates(st, g.lead);
  // 默认选中的还没装好，后来有别家可用了，就换成能直接用的。用户自己点过的不动
  const waiting = !g.receiverPicked && g.step === 'receiver' && !recvs.all.find(x => x.a === g.receiver)?.ready && recvs.all.find(x => x.a === recvs.best)?.ready;
  if (!g.receiver || g.receiver === g.lead || waiting || !recvs.all.some(x => x.a === g.receiver)) {
    const pick = recvs.all.find(x => x.a === recvs.best);
    if (pick) { g.receiver = pick.a; g.receiverPlace = pick.place; }
    else { g.receiver = ''; g.receiverPlace = ''; }
  } else {
    const cur = recvs.all.find(x => x.a === g.receiver);
    if (cur && cur.place && !g.receiverPlace) g.receiverPlace = cur.place;
  }
  return { steps, leads, recvs };
}

/* ---------- 第 3 步：自动请求预览计划（与添加弹窗同一套 planAgent） ---------- */
let planSeq = 0;
function planKeyOf(cp, g) {
  return JSON.stringify([
    g.lead, cp.leadPlace, cp.leadNeedsAdd ? cp.leadPlaces : [],
    g.receiver, cp.recvPlace, cp.recvNeedsAdd ? cp.recvPlaces : [],
    !!st.AGS,
  ]);
}
async function ensurePlans() {
  const g = ui.guide;
  if (!g.open || g.step !== 'connect' || g.saving || !st.AGS) return;
  const cp = connectPlan(st, g);
  const key = planKeyOf(cp, g);
  if (g.plans?.key === key || (g.planBusy && g.planKey === key)) return;
  if (g.planErr && g.planFailKey === key) return; // 失败后停在报错，等点“重试”或换选择
  if (!cp.leadNeedsAdd && !cp.recvNeedsAdd) {
    g.plans = { key, leadPlan: null, recvPlan: null };
    g.planBusy = false; g.planErr = '';
    store.emit('ui.guide');
    return;
  }
  const seq = ++planSeq;
  g.planBusy = true; g.planKey = key; g.planErr = '';
  store.emit('ui.guide');
  try {
    const [leadPlan, recvPlan] = await Promise.all([
      cp.leadNeedsAdd ? Promise.resolve(store.planAgent({ agent: cp.leadFam.id, places: cp.leadPlaces })) : null,
      cp.recvNeedsAdd ? Promise.resolve(store.planAgent({ agent: cp.recvFam.id, places: cp.recvPlaces })) : null,
    ]);
    if (seq !== planSeq) return; // 中途离开也照样收下，回来就能用
    g.plans = { key, leadPlan, recvPlan };
    g.planBusy = false;
    g.planErr = (leadPlan && !leadPlan.ok ? leadPlan.error : '') || (recvPlan && !recvPlan.ok ? recvPlan.error : '');
    store.emit('ui.guide');
  } catch (e) {
    if (seq !== planSeq) return;
    g.planBusy = false; g.planErr = e.message || String(e); g.planFailKey = key;
    store.emit('ui.guide');
  }
}

/* ---------- 顶部步骤条 + 先跳过 ---------- */
function topBarHTML(steps, curStep, done) {
  const idx = steps.indexOf(curStep);
  const labelOf = s => t(`guide.step.${s}`);
  return html`<header class="guide-top">
    <ol class="guide-steps" aria-label="${t('guide.progressAria')}">
      ${steps.map((s, i) => {
        const past = done || i < idx;
        const cur = !done && i === idx;
        const canBack = !done && i < idx && !ui.guide.saving;
        return html`<li class="${past ? 'done' : cur ? 'cur' : ''}">
          ${canBack
            ? html`<button type="button" class="guide-dot-btn" data-action="guide-goto" data-step="${s}" aria-label="${labelOf(s)}"><i></i><span>${labelOf(s)}</span></button>`
            : html`<span class="guide-dot" ${cur ? raw('aria-current="step"') : ''}><i></i><span>${labelOf(s)}</span></span>`}
        </li>`;
      })}
    </ol>
    ${done ? '' : html`<button class="ghost sm guide-skip" type="button" data-action="guide-skip">${t('guide.skip')}</button>`}
  </header>`;
}

/* ---------- 前提：Node.js（只在真有问题时出现） ---------- */
function nodeStepHTML() {
  const S0 = st.SETUP || {}, state = nodeState(S0), n = S0.node || {}, cmd = nodeCmd(S0);
  const title = state === 'old' ? t('guide.node.oldTitle', { min: NODE_MIN })
    : state === 'broken' ? t('guide.node.brokenTitle') : t('guide.node.missingTitle');
  const sub = state === 'old' ? t('guide.node.oldSub', { ver: n.version, min: NODE_MIN })
    : state === 'broken' ? t('guide.node.brokenSub', { path: n.path }) : t('guide.node.missingSub', { min: NODE_MIN });
  return html`<div class="guide-stage" data-step="node">
    <div class="guide-head">
      ${pigeonArt('rest')}
      <h1 id="guide-heading" tabindex="-1">${title}</h1>
      <p class="mut">${sub}</p>
    </div>
    <div class="guide-box">
      ${cmd ? html`<div class="guide-cmd">${cmdBox(cmd)}</div>` : ''}
      <p class="mut guide-link-line">${fill(t(cmd ? 'guide.node.orDownload' : 'guide.node.download'), { link: extLink('https://nodejs.org', 'nodejs.org') })}</p>
    </div>
    <div class="guide-wait" role="status">
      <i class="guide-pulse" aria-hidden="true"></i>
      <span>${t('guide.node.auto')}</span>
      ${!live() ? html`<button class="ghost sm" type="button" data-action="guide-demo-fix" data-kind="node">${t('guide.demo.done')}</button>` : ''}
    </div>
  </div>`;
}

/* ---------- 第 1 步：你平时在哪个 agent 里说话？（指挥） ---------- */
function leadOptionHTML(item, selected) {
  const tag = item.isLead ? t('guide.tag.lead') : item.configured ? t('guide.tag.connected') : '';
  return html`<button type="button" class="guide-opt ${selected ? 'on' : ''}" role="radio" aria-checked="${bool(selected)}"
    data-action="guide-pick-lead" data-a="${item.a}" data-place="${item.place}">
    <span class="g lg">${brand(item.a)}</span>
    <span class="guide-opt-name"><b>${agentLabel(item.a, item.place)}</b></span>
    ${tag ? html`<span class="guide-tag">${tag}</span>` : ''}
    <span class="guide-check" aria-hidden="true">${selected ? icon('check') : ''}</span>
  </button>`;
}

function leadFixHTML(cur) {
  if (!cur || cur.detected) return '';
  return html`<div class="guide-fix" role="status">
    <p class="warn">${cur.install ? t('guide.needInstall', { bin: cur.install.bin }) : t('guide.notInstalled', { name: cur.name })}</p>
    ${cur.install ? cmdBox(cur.install.cmd) : ''}
    <div class="guide-wait">
      <i class="guide-pulse" aria-hidden="true"></i>
      <span>${t('guide.autoDetect')}</span>
      ${!live() ? html`<button class="ghost sm" type="button" data-action="guide-demo-fix" data-kind="agent" data-a="${cur.a}">${t('guide.demo.done')}</button>` : ''}
    </div>
  </div>`;
}

// 说明紧跟在选中的那一项下面，列表再长也看得到
const withFix = (item, selected, option, fix) => html`${option(item, selected)}${selected ? fix(item) : ''}`;

function leadStepHTML(leads) {
  const g = ui.guide;
  const loading = !st.AGS && st.agentLoad === 'loading';
  const cur = leads.all.find(x => x.a === g.lead) || null;
  const inOthers = !!cur && leads.others.some(x => x.a === cur.a);
  const canNext = !!cur && cur.detected;
  return html`<div class="guide-stage" data-step="lead">
    <div class="guide-head">
      ${pigeonArt('rest')}
      <h1 id="guide-heading" tabindex="-1">${t('guide.lead.title')}</h1>
      <p class="mut">${t('guide.lead.sub')}</p>
    </div>
    ${loading ? html`<p class="mut guide-loading" role="status">${t('guide.detecting')}</p>`
      : html`
        ${leads.detected.length ? html`<div class="guide-list" role="radiogroup" aria-label="${t('guide.lead.title')}">
          ${leads.detected.map(x => withFix(x, x.a === g.lead, leadOptionHTML, leadFixHTML))}
        </div>` : html`<p class="mut guide-empty" role="status">${t('guide.lead.noneDetected')}</p>`}
        ${leads.others.length ? html`<details class="guide-more" ${g.moreLead || inOthers || !leads.detected.length ? raw('open') : ''}>
          <summary data-action="guide-more-lead">${t('guide.more')} <span class="num">${leads.others.length}</span>${icon('down')}</summary>
          <div class="guide-list" role="radiogroup" aria-label="${t('guide.more')}">
            ${leads.others.map(x => withFix(x, x.a === g.lead, leadOptionHTML, leadFixHTML))}
          </div>
        </details>` : ''}
      `}
    <footer class="guide-foot">
      <span class="sp"></span>
      <button class="btn" type="button" data-action="guide-next" ${canNext ? '' : raw('disabled')}>${t('guide.next')}</button>
    </footer>
  </div>`;
}

/* ---------- 第 2 步：想让谁帮忙干活？（接收方） ---------- */
function recvOptionHTML(item, selected) {
  const tag = item.issue === 'login' ? t('guide.tag.login')
    : item.issue === 'missing' ? t('guide.tag.missing')
    : item.issue === 'agyApp' ? t('guide.tag.switchCli')
    : item.active ? t('guide.tag.ready') : '';
  const warn = !item.ready && item.issue !== 'agyApp';
  return html`<button type="button" class="guide-opt ${selected ? 'on' : ''}" role="radio" aria-checked="${bool(selected)}"
    data-action="guide-pick-recv" data-a="${item.a}" data-place="${item.place || ''}">
    <span class="g lg">${brand(item.a)}</span>
    <span class="guide-opt-name"><b>${item.name}</b></span>
    ${tag ? html`<span class="guide-tag ${warn ? 'warn' : ''}">${tag}</span>` : ''}
    <span class="guide-check" aria-hidden="true">${selected ? icon('check') : ''}</span>
  </button>`;
}

function recvFixHTML(cur) {
  if (!cur || cur.ready) return '';
  if (cur.issue === 'agyApp') {
    return html`<div class="guide-fix" role="status">
      <p class="mut">${t('guide.recv.agyApp')}</p>
    </div>`;
  }
  const msg = cur.issue === 'login'
    ? t('guide.needLogin', { name: cur.name })
    : cur.issue === 'error'
      ? cur.error
      : cur.cmd
        ? t('guide.needInstall', { bin: cur.bin || cur.name })
        : t('guide.notInstalled', { name: cur.name });
  return html`<div class="guide-fix" role="status">
    <p class="warn">${msg}</p>
    ${cur.cmd ? cmdBox(cur.cmd) : ''}
    <div class="guide-wait">
      <i class="guide-pulse" aria-hidden="true"></i>
      <span>${t(cur.issue === 'login' ? 'guide.autoLogin' : 'guide.autoDetect')}</span>
      ${!live() ? html`<button class="ghost sm" type="button" data-action="guide-demo-fix" data-kind="${cur.a === 'codex' ? 'codex' : 'agent'}" data-a="${cur.a}">${t('guide.demo.done')}</button>` : ''}
    </div>
  </div>`;
}

function receiverStepHTML(recvs) {
  const g = ui.guide;
  const cur = recvs.all.find(x => x.a === g.receiver) || null;
  const inOthers = !!cur && recvs.others.some(x => x.a === cur.a);
  const canNext = !!cur && (cur.ready || cur.issue === 'agyApp');
  return html`<div class="guide-stage" data-step="receiver">
    <div class="guide-head">
      <div class="guide-context">
        <span class="g sm">${brand(g.lead)}</span>
        <span>${agentLabel(g.lead, g.leadPlace)}</span>
      </div>
      <h1 id="guide-heading" tabindex="-1">${t('guide.recv.title')}</h1>
      <p class="mut">${t('guide.recv.sub')}</p>
    </div>
    ${recvs.detected.length ? html`<div class="guide-list" role="radiogroup" aria-label="${t('guide.recv.title')}">
      ${recvs.detected.map(x => withFix(x, x.a === g.receiver, recvOptionHTML, recvFixHTML))}
    </div>` : html`<p class="mut guide-empty" role="status">${t('guide.recv.noneDetected')}</p>`}
    ${recvs.others.length ? html`<details class="guide-more" ${g.moreRecv || inOthers || !recvs.detected.length ? raw('open') : ''}>
      <summary data-action="guide-more-recv">${t('guide.more')} <span class="num">${recvs.others.length}</span>${icon('down')}</summary>
      <div class="guide-list" role="radiogroup" aria-label="${t('guide.more')}">
        ${recvs.others.map(x => withFix(x, x.a === g.receiver, recvOptionHTML, recvFixHTML))}
      </div>
    </details>` : ''}
    <footer class="guide-foot">
      <button class="ghost" type="button" data-action="guide-back">${t('guide.back')}</button>
      <span class="sp"></span>
      <button class="btn" type="button" data-action="guide-next" ${canNext ? '' : raw('disabled')}>${t('guide.next')}</button>
    </footer>
  </div>`;
}

/* ---------- 第 3 步：连上它们 ---------- */
function connectFilesHTML(cp, plans) {
  const entries = [];
  for (const [plan, fam] of [[plans?.leadPlan, cp.leadFam], [plans?.recvPlan, cp.recvFam]]) {
    if (!plan?.files) continue;
    for (const fp of plan.files) entries.push({ fp, fam });
  }
  const errors = entries.filter(x => x.fp.error);
  const changed = entries.filter(x => !x.fp.error && !x.fp.same);
  if (errors.length) {
    return html`<div class="guide-box">${errors.map(({ fp }) => html`<div class="guide-file-err"><code class="mono">${fp.file}</code><p class="bad">${fp.error}</p></div>`)}</div>`;
  }
  if (!changed.length) {
    if (cp.leadManualMcp && !cp.needsWrite) {
      const mcpCmd = `${st.AGS?.wrapper || st.MCP?.wrapper || '~/.config/pigeon/pigeon-mcp'} --client deepseek --place mcp`;
      return html`<div class="guide-box">
        <p class="mut">${t('guide.connect.dshManual')}</p>
        ${cmdBox(mcpCmd)}
      </div>`;
    }
    return cp.leadNeedsPlugin ? '' : html`<p class="mut guide-nofile">${t('guide.connect.noFiles')}</p>`;
  }
  return html`<div class="guide-files">
    ${changed.map(({ fp, fam }) => html`<details class="guide-diff" id="gdiff-${fam.id}-${fp.place}">
      <summary>
        <span class="guide-diff-line">${t(fp.exists ? 'guide.connect.willEdit' : 'guide.connect.willCreate')} <code class="mono">${fp.file}</code></span>
        <span class="guide-diff-more">${t('guide.connect.viewDiff')}${icon('down')}</span>
      </summary>
      <div class="guide-diff-body">
        ${diffHTML(fp.before, fp.after, { ctx: 2 })}
        ${fp.restart ? html`<small class="mut">${restartLabel(fam, fp.place, fp.restart)}</small>` : ''}
      </div>
    </details>`)}
  </div>`;
}

function claudePluginHTML(cp) {
  if (!cp.leadNeedsPlugin) return '';
  const S0 = st.SETUP || {}, state = claudeState(S0);
  if (state === 'transient') {
    return html`<div class="guide-box"><p class="bad">${t('conn.transient')}</p></div>`;
  }
  const cmd1 = S0.marketplacePath ? `/plugin marketplace add ${S0.marketplacePath}` : '';
  return html`<div class="guide-box guide-plugin">
    <p>${t(state === 'noHook' ? 'guide.claude.noHook' : 'guide.claude.install')}</p>
    ${state === 'install' ? html`<div class="cmdlist">${cmd1 ? cmdBox(cmd1) : ''}${cmdBox('/plugin install pigeon@pigeon')}</div>` : ''}
    <div class="guide-wait" role="status">
      <i class="guide-pulse" aria-hidden="true"></i>
      <span>${t('guide.claude.waiting')}</span>
      ${!live() ? html`<button class="ghost sm" type="button" data-action="guide-demo-fix" data-kind="claude">${t('guide.demo.connected')}</button>` : ''}
    </div>
  </div>`;
}

function connectStepHTML() {
  const g = ui.guide;
  const cp = connectPlan(st, g);
  const plans = g.plans;
  const hasFileError = [plans?.leadPlan, plans?.recvPlan].some(p => p?.files?.some(fp => fp.error));
  const waitingPlan = g.planBusy || ((cp.leadNeedsAdd || cp.recvNeedsAdd) && !plans && !g.planErr);
  const canConnect = !g.saving && !waitingPlan && !g.planErr && !hasFileError && (cp.needsWrite || !cp.leadNeedsPlugin);
  const leadName = agentLabel(g.lead, cp.leadPlace);
  const recvName = agentLabel(g.receiver, cp.recvPlace);
  const needsOnlyPlugin = !cp.needsWrite && cp.leadNeedsPlugin;

  return html`<div class="guide-stage" data-step="connect">
    <div class="guide-head">
      <div class="guide-pair">
        <span class="guide-end"><span class="g">${brand(g.lead)}</span><b>${leadName}</b></span>
        <span class="guide-arrow" aria-hidden="true">→</span>
        <span class="guide-end"><span class="g">${brand(g.receiver)}</span><b>${recvName}</b></span>
      </div>
      <h1 id="guide-heading" tabindex="-1">${t('guide.connect.title')}</h1>
      <p class="mut">${t(needsOnlyPlugin ? 'guide.connect.pluginSub' : cp.leadNeedsPlugin ? 'guide.connect.thenPlugin' : cp.leadManualMcp && !cp.needsWrite ? 'guide.connect.manualSub' : 'guide.connect.sub')}</p>
    </div>
    ${waitingPlan ? html`<p class="mut guide-loading" role="status">${t('agents.confirm.planning')}</p>`
      : g.planErr && !g.saving ? html`<p class="bad" role="alert">${g.planErr} <button class="ghost sm" type="button" data-action="guide-replan">${t('changes.retry')}</button></p>${cp.leadManualMcp && !cp.needsWrite ? connectFilesHTML(cp, null) : ''}`
      : html`${connectFilesHTML(cp, plans)}${claudePluginHTML(cp)}`}
    <footer class="guide-foot">
      <button class="ghost" type="button" data-action="guide-back" ${g.saving ? raw('disabled') : ''}>${t('guide.back')}</button>
      ${g.undoIds.length ? html`<button class="ghost" type="button" data-action="guide-undo" ${g.saving ? raw('disabled') : ''}>${icon('undo')}${t('guide.connect.undo')}</button>` : ''}
      <span class="sp"></span>
      ${needsOnlyPlugin ? ''
        : cp.leadManualMcp && !cp.needsWrite
          ? html`<button class="btn" type="button" data-action="guide-manual-done" ${g.saving ? raw('disabled') : ''}>${t('guide.connect.manualDone')}</button>`
        : cp.readyForVerify
          ? html`<button class="btn" type="button" data-action="guide-next">${t('guide.next')}</button>`
          : html`<button class="btn" type="button" data-action="guide-connect" ${canConnect ? '' : raw('disabled')}>${g.saving ? t('guide.connect.busy') : t('guide.connect.go')}</button>`}
    </footer>
  </div>`;
}

/* ---------- 第 4 步：派第一单 + 完成画面 ---------- */
function doneScreenHTML(route) {
  const leadName = agentLabel(route.lead || ui.guide.lead, route.place || ui.guide.leadPlace);
  const recvA = route.agent || ui.guide.receiver;
  const recvName = agentLabel(recvA);
  const examples = guideExamples(recvA);
  return html`<div class="guide-stage guide-done" data-step="done">
    <div class="guide-done-grid">
      <div class="guide-done-main">
        ${pigeonArt('fly')}
        <h1 id="guide-heading" tabindex="-1">${t('guide.done.title')}</h1>
        <p class="guide-done-pair">
          <span class="g sm">${brand(route.lead || ui.guide.lead)}</span><b>${leadName}</b>
          <span class="mut" aria-hidden="true">→</span>
          <span class="g sm">${brand(recvA)}</span><b>${recvName}</b>
        </p>
        <p class="mut">${t('guide.done.sub', { lead: leadName, receiver: recvName })}</p>
        <div class="guide-done-acts">
          <button class="btn" type="button" data-action="guide-finish">${t('guide.done.goStage')}</button>
        </div>
      </div>
      <aside class="guide-examples" aria-label="${t('guide.done.tryTitle')}">
        <h2>${t('guide.done.tryTitle')}</h2>
        <div class="guide-ex-list">
          ${examples.map(({ key, vars }) => {
            const text = t(key, vars);
            return html`<div class="guide-ex">
              <span>${text}</span>
              <button class="ghost sm" type="button" data-action="copy-cmd" data-v="${text}" aria-label="${t('common.copy')}">${icon('copy')}${t('common.copy')}</button>
            </div>`;
          })}
        </div>
      </aside>
    </div>
  </div>`;
}

function verifyStepHTML() {
  const g = ui.guide;
  const route = checkRoute(st);
  const c = route.check || { state: 'ready' };
  const verified = c.state === 'verified' && g.demoStage === 0;
  if (verified) return doneScreenHTML(route);

  const leadA = route.lead || g.lead;
  const leadPlace = route.place || g.leadPlace;
  const recvA = route.agent || g.receiver;
  const leadName = agentLabel(leadA, leadPlace);
  const recvName = agentLabel(recvA);
  const prompt = route.lead && route.agent ? checkPrompt(st.SETUP || {}, route) : '';
  // 接收方这时用不了，没有那句话可复制，说清是谁、怎么办
  const recv = prompt ? null : receiverCandidates(st, leadA).all.find(x => x.a === recvA);
  const notReady = prompt ? '' : recv && !recv.ready ? recvFixHTML(recv)
    : html`<div class="guide-box"><p class="warn">${t('guide.verify.notReady', { name: recvName })}</p></div>`;
  const progress = verifyProgress(c, route.handshake, g.demoStage);
  const failed = ['failed', 'mismatch'].includes(c.state);
  const returned = c.state === 'returned';
  // 已经派出去就别再摆出新的验证指令，照着点会重派一单、再耗一次额度
  const start = !c.id || failed || g.demoStage > 0;
  const statusKey = g.demoStage > 0
    ? ['guide.verify.demo1', 'guide.verify.demo2', 'guide.verify.demo3', 'guide.verify.demo4'][g.demoStage - 1]
    : c.id ? `check.state.${c.paused ? 'paused' : c.state}` : '';

  return html`<div class="guide-stage" data-step="verify">
    <div class="guide-head">
      <div class="guide-pair">
        <span class="guide-end"><span class="g">${brand(leadA)}</span><b>${leadName}</b></span>
        <span class="guide-arrow" aria-hidden="true">→</span>
        <span class="guide-end"><span class="g">${brand(recvA)}</span><b>${recvName}</b></span>
      </div>
      <h1 id="guide-heading" tabindex="-1">${t('guide.verify.title')}</h1>
      <p class="mut">${!prompt || !start ? '' : g.restartHint ? t('guide.verify.restartSub', { how: g.restartHint }) : t('guide.verify.sub', { lead: leadName })}</p>
    </div>

    ${returned ? html`<div class="guide-box">
      <p class="mut">${t('guide.verify.resumeHint', { lead: leadName })}</p>
      ${cmdBox(t(c.via === 'cli' ? 'check.resume.cli' : 'check.resume.mcp', { id: c.id }))}
    </div>` : ''}
    ${!start ? '' : prompt ? html`<div class="guide-prompt">
      <p class="guide-prompt-text">${prompt}</p>
      <div class="guide-prompt-acts">
        <button class="btn sm" type="button" data-action="copy-cmd" data-v="${prompt}">${icon('copy')}${t('guide.verify.copy')}</button>
        ${!live() ? html`<button class="ghost sm" type="button" data-action="guide-demo-verify" ${g.demoStage > 0 ? raw('disabled') : ''}>${g.demoStage > 0 ? t('guide.verify.simulating') : t('guide.verify.simulate')}</button>` : ''}
      </div>
    </div>` : notReady}

    <ol class="guide-flow" aria-live="polite" aria-label="${t('guide.verify.progressAria')}">
      ${progress.map(p => html`<li class="${p.done ? 'done' : p.active ? 'active' : ''}">
        <span class="guide-flow-dot" aria-hidden="true">${p.done ? icon('check') : html`<i></i>`}</span>
        <span>${t(`guide.verify.stage.${p.id}`)}</span>
      </li>`)}
    </ol>

    ${statusKey ? html`<p class="guide-status ${failed ? 'warn' : 'mut'}" role="status">${t(statusKey, { name: leadName, id: c.id || '' })}</p>` : ''}
    ${failed && c.error ? html`<p class="warn">${c.error}</p>` : ''}
    ${returned && prompt ? html`<details class="check-again"><summary>${t('check.reconnect')}</summary>
      <small class="mut">${t('check.retryCost')}</small>
      <div class="cmdlist">${cmdBox(prompt)}</div>
    </details>` : ''}

    <footer class="guide-foot">
      <button class="ghost" type="button" data-action="guide-back" ${g.demoStage > 0 ? raw('disabled') : ''}>${t('guide.back')}</button>
      ${c.id ? html`<button class="ghost" type="button" data-action="open-task" data-id="${c.id}">${t('check.task')}</button>` : ''}
      <span class="sp"></span>
    </footer>
  </div>`;
}

/* ---------- 整页拼装 ---------- */
export function guideHTML() {
  const { steps, leads, recvs } = ensureSelection();
  const g = ui.guide;
  const route = st.SETUP ? checkRoute(st) : { check: { state: 'ready' } };
  const done = g.step === 'verify' && route.check?.state === 'verified' && g.demoStage === 0;
  let body;
  if (g.step === 'node') body = nodeStepHTML();
  else if (g.step === 'lead') body = leadStepHTML(leads);
  else if (g.step === 'receiver') body = receiverStepHTML(recvs);
  else if (g.step === 'connect') body = connectStepHTML();
  else body = verifyStepHTML();
  return html`<div class="guide" data-part="guide">
    <div class="guide-inner ${done ? 'wide' : ''}">
      ${topBarHTML(steps, g.step, done)}
      ${body}
    </div>
  </div>`;
}

/* ---------- 挂载、自动轮询与键盘支持 ---------- */
let demoTimers = [];
function clearDemoTimers() {
  for (const id of demoTimers) clearTimeout(id);
  demoTimers = [];
}

function needsAutoPoll() {
  if (!live() || !ui?.guide?.open) return false;
  const g = ui.guide;
  if (g.step === 'node') return nodeState(st.SETUP) !== 'ok';
  if (g.step === 'lead') {
    const cur = leadCandidates(st).all.find(x => x.a === g.lead);
    return !!cur && !cur.detected;
  }
  if (g.step === 'receiver') {
    const cur = receiverCandidates(st, g.lead).all.find(x => x.a === g.receiver);
    return !!cur && !cur.ready && cur.issue !== 'agyApp';
  }
  if (g.step === 'connect') {
    const cp = connectPlan(st, g);
    return cp.leadNeedsPlugin;
  }
  return false;
}

export function mountGuide(main) {
  if (!st.AGS && !st.agentLoad) store.reloadAgents?.();
  let lastStep = '';
  let lastClaudeWaiting = false;

  const draw = () => {
    const g = ui.guide;
    const prevStep = lastStep;
    // 如果在“连上它们”等 Claude 插件，连上后自动去第 4 步
    if (g.step === 'connect' && lastClaudeWaiting && !g.saving) {
      const cp = connectPlan(st, g);
      if (cp.readyForVerify) {
        g.step = 'verify';
        lastClaudeWaiting = false;
      }
    }
    const content = guideHTML();
    if (!main.querySelector('[data-part="guide"]')) patch(main, content);
    else mpart(main, 'guide', content);

    if (g.step === 'connect') {
      const cp = connectPlan(st, g);
      lastClaudeWaiting = !cp.needsWrite && cp.leadNeedsPlugin;
      ensurePlans();
    } else {
      lastClaudeWaiting = false;
    }

    lastStep = g.step;
    if (prevStep && prevStep !== g.step) {
      $('#guide-heading', main)?.focus({ preventScroll: true });
    }
  };

  // 自动发现：在缺 Node、缺命令、没登录、等插件连上时后台静默复查，不用点“重新检查”
  let polling = false, lastPoll = 0;
  const poll = () => {
    if (polling || document.hidden || !needsAutoPoll()) return;
    if (Date.now() - lastPoll < 1500) return;
    polling = true; lastPoll = Date.now();
    Promise.allSettled([store.recheckSetup?.(), store.reloadAgents?.()])
      .finally(() => { polling = false; });
  };
  const timer = setInterval(poll, 3000);
  const onFocus = () => poll();
  globalThis.addEventListener?.('focus', onFocus);

  // 键盘走完：单选列表支持上下左右方向键切换选择
  const onKeys = e => {
    if (e.isComposing || !ui.guide.open) return;
    const btn = e.target?.closest?.('.guide-opt[role="radio"]');
    if (!btn) return;
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    const group = btn.closest('[role="radiogroup"]');
    if (!group) return;
    const items = [...group.querySelectorAll('.guide-opt[role="radio"]')];
    const i = items.indexOf(btn);
    if (i < 0 || items.length < 2) return;
    e.preventDefault();
    const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = items[(i + dir + items.length) % items.length];
    next.focus();
    next.click();
  };
  main.addEventListener?.('keydown', onKeys);

  draw();
  const offs = [
    store.on(['ui.guide', 'SETUP', 'DEV', 'lead', 'T', 'S', 'SRV', 'CHG'], draw),
  ];
  return () => {
    clearInterval(timer);
    clearDemoTimers();
    globalThis.removeEventListener?.('focus', onFocus);
    main.removeEventListener?.('keydown', onKeys);
    offs.forEach(f => f());
  };
}

/* ---------- 动作 ---------- */
async function runConnect() {
  const g = ui.guide;
  if (g.saving) return;
  const cp = connectPlan(st, g);
  const plans = g.plans;
  if ((cp.leadNeedsAdd && !plans?.leadPlan?.ok) || (cp.recvNeedsAdd && !plans?.recvPlan?.ok)) {
    await ensurePlans();
    return;
  }
  store.setGuide({ saving: true, planErr: '' });
  // 只记这次接入返回的编号。拿全部改动前后对比，会把以前接好的也算进来
  const note = r => { g.undoIds = [...new Set([...g.undoIds, ...(r?.results || []).map(x => x.change).filter(Boolean)])]; };
  const restarts = [];
  try {
    if (cp.leadNeedsAdd) {
      const p = plans.leadPlan;
      const r = await store.addAgent({
        agent: cp.leadFam.id,
        places: cp.leadPlaces,
        ...(typeof p.preview === 'string' ? { preview: p.preview } : {}),
      });
      if (r && r.ok === false) throw new Error(r.error || t('agents.add.failed'));
      note(r);
      for (const fp of p.files || []) if (fp.restart && !fp.same) restarts.push(restartLabel(cp.leadFam, fp.place, fp.restart));
    }
    if (cp.recvNeedsAdd) {
      const p = plans.recvPlan;
      const r = await store.addAgent({
        agent: cp.recvFam.id,
        places: cp.recvPlaces,
        ...(typeof p.preview === 'string' ? { preview: p.preview } : {}),
      });
      if (r && r.ok === false) throw new Error(r.error || t('agents.add.failed'));
      note(r);
    }
    if (cp.leadNeedsEnable) await store.toggleConn(st.home, g.lead);
    if (cp.recvNeedsEnable) await store.toggleConn(st.home, g.receiver);
    if (cp.recvNeedsAgyCli) await store.setServer(['agents', 'antigravity', 'via'], 'cli');

    const latest = connectPlan(st, g);
    if (latest.leadNeedsToggle) {
      const r = await store.toggleLead(g.lead, st.home, leadTogglePlace(g.lead, latest.leadPlace));
      if (r && r.ok === false) throw new Error(t('agents.add.failed'));
    }

    // 同步首单校验路由指向本次选好的两端
    store.set('ui.conn.checkLead', leadRouteKey(g.lead, latest.leadPlace));
    store.set('ui.conn.checkAgent', g.receiver);

    await store.loadChanges?.();
    const afterPlan = connectPlan(st, g);
    const nextStep = afterPlan.leadNeedsPlugin || afterPlan.leadManualMcp ? 'connect' : 'verify';
    store.setGuide({
      saving: false,
      plans: null,
      connected: true,
      restartHint: restarts[0] || g.restartHint,
      step: nextStep,
    });
  } catch (e) {
    store.setGuide({ saving: false, plans: null, planErr: e.message || String(e), planFailKey: planKeyOf(connectPlan(st, g), g) });
  }
}

// DeepSeek Harness 的 MCP 要在它的应用里手动加，加好后才把它设为指挥
async function runManualDone() {
  const g = ui.guide;
  if (g.saving || !connectPlan(st, g).leadManualMcp) return;
  store.setGuide({ saving: true, planErr: '' });
  let error = '';
  try {
    // 先记下这个手动入口，它才算能往外派活
    const added = await store.addAgent({ agent: 'deepseek', places: ['mcp'] });
    if (added && added.ok === false) throw new Error(added.error || t('guide.connect.manualFailed'));
    const r = await store.toggleLead(g.lead, st.home, '');
    if (r && r.ok === false) error = r.error || t('guide.connect.manualFailed');
    await store.reloadAgents?.();
  } catch (e) { error = e.message || String(e); }
  const cp = connectPlan(st, g);
  if (!error && cp.leadManualMcp) error = t('guide.connect.manualFailed');
  if (error) return store.setGuide({ saving: false, planErr: error, planFailKey: planKeyOf(cp, g) });
  store.set('ui.conn.checkLead', leadRouteKey(g.lead, cp.leadPlace));
  store.set('ui.conn.checkAgent', g.receiver);
  store.setGuide({ saving: false, plans: null, connected: true, step: cp.needsWrite ? 'connect' : 'verify' });
}

async function runUndo() {
  const g = ui.guide;
  if (g.saving || !g.undoIds.length) return;
  store.setGuide({ saving: true, planErr: '' });
  try {
    for (const id of [...g.undoIds]) {
      const r = await store.restoreChange?.(id, false);
      if (r && r.ok === false) throw new Error(r.error || t('changes.restoreFailed', { error: '' }));
    }
    store.setGuide({ saving: false, undoIds: [], plans: null, connected: false, restartHint: '' });
    toast(t('changes.restoredToast'));
  } catch (e) {
    store.setGuide({ saving: false, planErr: e.message || String(e) });
  }
}

function runDemoVerify() {
  if (live() || ui.guide.demoStage > 0) return;
  clearDemoTimers();
  const route = checkRoute(st);
  if (!route.lead || !route.agent) return;
  const gap = reduce ? 60 : 420;
  store.setGuide({ demoStage: 1 });
  demoTimers.push(setTimeout(() => store.setGuide({ demoStage: 2 }), gap));
  demoTimers.push(setTimeout(() => store.setGuide({ demoStage: 3 }), gap * 2));
  demoTimers.push(setTimeout(() => {
    store.setGuide({ demoStage: 4 });
    store.simulateVerification?.();
    demoTimers.push(setTimeout(() => store.setGuide({ demoStage: 0 }), reduce ? 0 : 280));
  }, gap * 3));
}

export function initGuide(s) {
  store = s; st = s.state; ui = st.ui;
  registerAll({
    'guide-open': () => store.openGuide(),
    'guide-skip': () => {
      clearDemoTimers();
      store.skipGuide();
    },
    'guide-finish': () => {
      clearDemoTimers();
      store.closeGuide('stage');
    },
    'guide-goto': ({ d }) => {
      if (ui.guide.saving) return;
      clearDemoTimers();
      store.setGuide({ step: d.step, plans: null, planErr: '', demoStage: 0 });
    },
    'guide-more-lead': () => { ui.guide.moreLead = !ui.guide.moreLead; },
    'guide-more-recv': () => { ui.guide.moreRecv = !ui.guide.moreRecv; },
    'guide-pick-lead': ({ d }) => {
      if (ui.guide.saving) return;
      const patch = { lead: d.a, leadPlace: d.place || '', plans: null, planErr: '' };
      if (ui.guide.receiver === d.a) { patch.receiver = ''; patch.receiverPlace = ''; }
      store.setGuide(patch);
    },
    'guide-pick-recv': ({ d }) => {
      if (ui.guide.saving) return;
      store.setGuide({ receiver: d.a, receiverPlace: d.place || '', receiverPicked: true, plans: null, planErr: '' });
    },
    'guide-next': () => {
      const steps = guideSteps(st);
      const i = steps.indexOf(ui.guide.step);
      if (i < 0 || i >= steps.length - 1) return;
      const next = steps[i + 1];
      if (next === 'verify') {
        const cp = connectPlan(st, ui.guide);
        store.set('ui.conn.checkLead', leadRouteKey(ui.guide.lead, cp.leadPlace));
        store.set('ui.conn.checkAgent', ui.guide.receiver);
      }
      store.setGuide({ step: next, plans: null, planErr: '', demoStage: 0 });
    },
    'guide-back': () => {
      if (ui.guide.saving) return;
      clearDemoTimers();
      const steps = guideSteps(st);
      const i = steps.indexOf(ui.guide.step);
      if (i > 0) store.setGuide({ step: steps[i - 1], plans: null, planErr: '', demoStage: 0 });
    },
    'guide-replan': () => {
      store.setGuide({ plans: null, planErr: '' });
      ensurePlans();
    },
    'guide-connect': guard(runConnect, 'guide-connect'),
    'guide-manual-done': guard(runManualDone, 'guide-manual-done'),
    'guide-undo': guard(runUndo, 'guide-undo'),
    'guide-demo-verify': runDemoVerify,
    'guide-demo-fix': ({ d }) => {
      if (live()) return;
      if (d.kind === 'node') {
        store.recheckSetup?.('node');
      } else if (d.kind === 'codex') {
        store.recheckSetup?.('codex');
      } else if (d.kind === 'claude') {
        if (!st.SETUP?.claudePlugin?.installed) store.recheckSetup?.('claude');
        store.recheckSetup?.('claude');
      } else if (d.kind === 'agent' && d.a) {
        store.demoFixAgent?.(d.a);
      }
    },
  });
}
