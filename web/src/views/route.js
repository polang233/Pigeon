// 分派规则：哪类活交给谁。上面是流向图和“试一句”，下面是紧凑的单行规则表（点一行展开编辑），底部是默认收起的“指挥会看到的内容”。
// 判断逻辑都在 core/route.js。几块：flow 流向图、tryout 试算结果（输入框本身不重画）、rules-head 标题与额度阈值、rules 规则表、prompt 指挥提示。
// 左边是当前指挥（设置里的 lead）。交给的正好是指挥时，这条的意思是“指挥自己做”：右边那一家标成“指挥自己做”，提示里写成“你自己做”。
import { html, raw, bool, fill } from '../html.js';
import { t, fmtNum } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, $$, part, patch } from '../dom.js';
import { AG } from '../core/labels.js';
import { agOf, dvOf, leadSessionFor, leadsOf, leadKeys, isYou, shortDev, nameOf } from '../core/names.js';
import { qLeft, lowQ, alive, isSelf, targets, routeOf, promptText, asks, whenOf, resting, usesFallback, kwLabel, IMAGE_INTENT } from '../core/route.js';
import { snoozeText } from '../core/snooze.js';
import { smartReason, stayLocal } from '../core/smart-rank.js';
import { fromWire } from '../backend/adapt.js';
import { qc, qTip } from '../core/quota.js';
import { g } from './parts.js';
import { snoozeBar } from './snooze.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';

let store, st, ui;

// 一条规则经常被改派：改派次数不少于 3 且超过命中数一半。
export const isOftenOverridden = r => {
  const over = Number(r?.over) || 0, n = Number(r?.n) || 0;
  return over >= 3 && over * 2 > n;
};

const qmini = k => {
  const q = st.SUB[k];
  return q && q.left != null
    ? html`<span class="qmini ${q.left < st.LOW ? 'low' : ''}" data-tip="${qTip(q)}"><i style="--q:${q.left}%;--qc:${qc(q.left)}"></i>${t('common.percent', { pct: q.left })}</span>`
    : html`<span class="qmini none" data-tip="${q ? qTip(q) : t('common.noSubscription')}">${t(q && q.none ? 'common.notRead' : 'route.quota.metered')}</span>`;
};

// 规则里交给的那家为什么不算数：设备移除了、没接上、在接入里关着、或者它还不能接活
function goneWhy(k) {
  const d = dvOf(k), c = (st.CONN[d] || []).find(x => x.a === agOf(k)), name = AG[agOf(k)]?.name || agOf(k);
  if (!st.DEV[d]) return t('route.gone.device');
  if (!c) return t('route.gone.disconnected', { device: shortDev(st, d, true), name });
  if (!c.on) return t('route.gone.disabled', { name });
  return t('route.gone.cantTake', { name });
}
// 规则表下拉里的一项怎么写：指挥自己的标出来
const optName = k => t(isSelf(st, k) ? 'route.option.self' : 'route.option.agent', { name: AG[agOf(k)].name, device: shortDev(st, dvOf(k)) });

// 暂时停用中的小标记
const restMark = k => { const s = resting(st, k); return s ? html`<i class="askm" data-tip="${snoozeText(s)}">${t('snooze.mark')}</i>` : ''; };
function flowHTML() {
  const LS = leadsOf(st), dst = [...new Set(st.RULES.flatMap(r => [r.to, r.fb]).filter(k => alive(st, k)))];
  const srcBoxes = [
    html`<div class="box f-pigeon" data-src>${g('you')}<div><b>${AG.you.name}</b><small>${t(LS.length ? 'route.flow.pigeonRole' : 'route.flow.you')}</small></div></div>`,
    ...LS.map(l => {
      const s = leadSessionFor(st, l), detail = s ? s.title : shortDev(st, l.dev, true);
      return html`<div class="box" data-src data-tip="${t('route.flow.lead', { detail })}">${g(l.agent)}<div><b>${AG[l.agent].name}</b><small>${detail}</small></div></div>`;
    }),
  ];
  return html`<div class="flow2" data-part="flow">
    <div class="f-col f-src">${srcBoxes}</div>
    <div class="f-col f-rules">${st.RULES.map((r, i) => {
      const gone = r.on && r.to && !alive(st, r.to);
      return html`<div class="box f-rule ${r.on ? '' : 'off'} ${gone ? 'gone' : ''}" data-r="${i}" ${gone ? html`data-tip="${goneWhy(r.to)}"` : ''}><span class="rn">${fmtNum(i + 1)}</span><b class="ell">${whenOf(r) || html`<span class="mut">${t('route.unwritten')}</span>`}</b>${gone ? html`<i class="askm gonem">${t('route.skip')}</i>` : r.ask && !isSelf(st, r.to) ? html`<i class="askm" data-tip="${t('route.askTip')}">${t('route.askMark')}</i>` : ''}</div>`;
    })}
      <div class="box f-rule other" data-r="-2"><span class="rn">·</span><span class="mut ell">${t('route.flow.other')}</span></div></div>
    <div class="f-col f-dsts">${dst.map(k => html`<div class="box f-dst ${isSelf(st, k) ? 'self' : ''}" data-k="${k}" ${isSelf(st, k) ? html`data-tip="${t('route.flow.selfTip')}"` : ''}>${g(agOf(k), 'sm')}<span class="ell"><b>${AG[agOf(k)].name}</b><small>${isSelf(st, k) ? t('route.flow.self') : shortDev(st, dvOf(k), true)}</small></span>${restMark(k)}${qmini(k)}</div>`)}</div>
    <svg class="f-lines" aria-hidden="true"></svg>
  </div>`;
}

function ruleEditorHTML(r, i, ks, opts) {
  const first = i === 0, last = i === st.RULES.length - 1;
  return html`<div class="rule-edit" id="rule-edit-${r.id}">
    <div class="rule-grid">
      <label class="rule-field"><span>${t('route.col.when')}</span>
        <input class="field2" data-action="rule-text" data-id="${r.id}" data-f="when" data-focus="rule-when:${r.id}" value="${whenOf(r)}" placeholder="${t('route.whenPlaceholder')}" autocomplete="off"></label>
      <label class="rule-field"><span>${t('route.keywords')}${String(r.kw).includes(IMAGE_INTENT) ? html` <i class="htip" data-tip="${t('route.kwImageTip')}">${icon('help')}</i>` : ''}</span>
        <input class="field2 mono" data-action="rule-text" data-id="${r.id}" data-f="kw" data-focus="rule-kw:${r.id}" value="${r.kw}" placeholder="${t('route.keywordsPlaceholder')}" autocomplete="off"></label>
      <label class="rule-field"><span>${t('common.assignTo')}</span>
        <span class="who2">${g(agOf(r.to), 'sm')}<select class="pick" data-action="rule-field" data-id="${r.id}" data-f="to" aria-label="${t('common.assignTo')}">${opts(r.to)}</select></span></label>
      <label class="rule-field"><span data-tip="${t('route.col.lowTip', { pct: st.LOW })}">${t('route.col.low')}</span>
        <span class="who2">${r.fb ? g(agOf(r.fb), 'sm') : ''}<select class="pick" data-action="rule-field" data-id="${r.id}" data-f="fb" aria-label="${t('route.fallback')}">${opts(r.fb, true)}</select></span></label>
      <label class="rule-field"><span data-tip="${t('route.col.leadTip')}">${t('route.col.mode')}</span>
        <select class="pick" data-action="rule-field" data-id="${r.id}" data-f="must" aria-label="${t('route.mode')}" data-tip="${t('route.modeTip')}"><option value="0" ${r.must ? '' : raw('selected')}>${t('route.mode.suggest')}</option><option value="1" ${r.must ? raw('selected') : ''}>${t('route.mode.require')}</option></select></label>
      <label class="rule-field"><span>${t('route.col.beforeSending')}</span>
        <select class="pick" data-action="rule-field" data-id="${r.id}" data-f="ask" aria-label="${t('route.ask')}"><option value="0" ${r.ask ? '' : raw('selected')}>${t('route.ask.send')}</option><option value="1" ${r.ask ? raw('selected') : ''}>${t('route.ask.always')}</option></select></label>
    </div>
    <div class="rule-edit-foot">
      <button class="ghost sm" type="button" data-action="rule-move" data-id="${r.id}" data-dir="-1" ${first ? raw('disabled') : ''}>${icon('up')}${t('route.row.moveUp')}</button>
      <button class="ghost sm" type="button" data-action="rule-move" data-id="${r.id}" data-dir="1" ${last ? raw('disabled') : ''}>${icon('down')}${t('route.row.moveDown')}</button>
      <span class="sp"></span>
      <button class="ghost sm rdel-edit" type="button" data-action="del-rule" data-id="${r.id}">${icon('x')}${t('route.delete')}</button>
      <button class="ghost sm" type="button" data-action="rule-toggle" data-id="${r.id}">${t('common.collapse')}</button>
    </div>
  </div>`;
}

export function ruleRowHTML(r, i) {
  const ks = [...new Set([...targets(st), ...leadKeys(st)])].filter(k => alive(st, k));
  const opts = (cur, none) => html`${none ? html`<option value="" ${cur ? '' : raw('selected')}>${t('route.option.noFallback')}</option>` : ''}${ks.map(k => html`<option value="${k}" ${k === cur ? raw('selected') : ''}>${optName(k)}</option>`)}${cur && !alive(st, cur) ? html`<option value="${cur}" selected>${t(st.DEV[dvOf(cur)] ? 'route.option.unavailable' : 'route.option.removed', { name: AG[agOf(cur)]?.name || agOf(cur) })}</option>` : ''}`;
  const gone = r.on && r.to && !alive(st, r.to);
  const low = lowQ(st, r.to), live = usesFallback(st, r), often = isOftenOverridden(r);
  const expanded = ui.route.edit === r.id;
  const hitsTip = r.over ? t('route.stats.hitsWithOverrides', { n: r.n, overrides: t('route.stats.count', { n: r.over }) }) : t('route.stats.hits', { n: r.n });
  // 这一行窄：本机只写名字；接不了活也只写名字，原因放在旁边的“跳过”里
  const label = k => alive(st, k) && (isSelf(st, k) || dvOf(k) !== st.home) ? optName(k) : AG[agOf(k)]?.name || agOf(k);
  const fbGone = r.on && r.fb && !alive(st, r.fb);
  return html`<div class="rule-item ${r.on ? '' : 'off'} ${expanded ? 'open' : ''}" data-r="${i}" data-id="${r.id}">
    <div class="rule-row">
      <button class="sw" type="button" role="switch" aria-checked="${bool(r.on)}" data-action="rule-on" data-id="${r.id}" aria-label="${t('route.enable')}"></button>
      <span class="grip" draggable="true" data-tip="${t('route.drag')}">${icon('grip')}</span>
      <button type="button" class="rule-main" id="rule-btn-${r.id}" data-action="rule-toggle" data-id="${r.id}" aria-expanded="${bool(expanded)}" aria-controls="rule-edit-${r.id}">
        <span class="rule-say">
          <b class="rule-when ell">${whenOf(r) || html`<span class="mut">${t('route.unwritten')}</span>`}</b>
          ${r.kw ? html`<span class="rule-kw ell" data-tip="${kwLabel(r.kw)}">${kwLabel(r.kw)}</span>` : ''}
        </span>
        <span class="rule-to-col">
          <span class="arrowto" aria-hidden="true">→</span>
          <span class="rule-who">${g(agOf(r.to), 'sm')}<span class="ell">${label(r.to)}</span>${low ? html`<i class="qlow" data-tip="${t('route.quota.left', { pct: qLeft(st, r.to) })}">${t('common.percent', { pct: qLeft(st, r.to) })}</i>` : ''}${gone ? html`<i class="qlow" data-tip="${goneWhy(r.to)}">${t('route.skip')}</i>` : ''}${restMark(r.to)}</span>
        </span>
        <span class="rule-fb-col">${r.fb ? html`<span class="rule-fb ${live ? 'live' : ''}" ${live ? html`data-tip="${resting(st, r.to) ? t('snooze.fallbackActive') : t('route.quota.fallbackActive', { pct: st.LOW })}"` : ''}>${fill(t('route.row.fallback'), { name: html`<span class="rule-fb-who">${g(agOf(r.fb), 'sm')}<span class="ell">${label(r.fb)}</span>${fbGone ? html`<i class="qlow" data-tip="${goneWhy(r.fb)}">${t('route.skip')}</i>` : ''}</span>` })}</span>` : ''}</span>
        <span class="rule-tags">${r.must ? html`<span class="rtag must" data-tip="${t('route.modeTip')}">${t('route.mode.require')}</span>` : ''}${r.ask ? html`<span class="rtag ask" data-tip="${t('route.askTip')}">${t('route.row.askFirst')}</span>` : ''}${often ? html`<span class="rtag warn" data-tip="${hitsTip}">${t('route.row.oftenOver')}</span>` : ''}</span>
        <span class="num stat" data-tip="${hitsTip}">${t('route.stats.count', { n: r.n })}</span>
        <span class="rchev" aria-hidden="true">${icon(expanded ? 'up' : 'down')}</span>
      </button>
    </div>
    ${expanded ? ruleEditorHTML(r, i, ks, opts) : ''}
  </div>`;
}

export const rulesHeadHTML = () => html`<div class="rules-head" data-part="rules-head">
  <h2>${t('route.rules')}</h2>
  <label class="rules-low" data-tip="${t('route.quota.note')}">${fill(t('route.quota.inline'), {
    select: html`<select class="pick sm" data-action="low" aria-label="${t('route.quota.threshold')}">${[10, 20, 30, 50].map(v => html`<option value="${v}" ${v === st.LOW ? raw('selected') : ''}>${fmtNum(v)}</option>`)}</select>`,
  })}</label>
</div>`;

export const rulesHTML = () => html`<div class="panel t-rules" data-part="rules">
  ${st.RULES.length ? st.RULES.map(ruleRowHTML) : html`<div class="empty pad"><p>${t('route.empty')}</p><button class="ghost" type="button" data-action="addrule">${icon('plus')}${t('route.add')}</button></div>`}
  <div class="rule-other"><span class="mut">${t('route.other')}</span><span class="arrowto" aria-hidden="true">→</span><span class="mut">${t('route.otherDetail')}</span></div>
</div>`;

export const promptFoldHTML = () => {
  const open = !!ui.route.promptOpen;
  return html`<section class="foldsec route-prompt ${open ? 'open' : 'fold'}" data-part="prompt">
    <div class="foldsec-h">
      <button type="button" class="foldsec-main" id="route-prompt-btn" data-action="route-prompt" aria-expanded="${bool(open)}" aria-controls="route-prompt-body">
        <h2>${t('route.prompt.foldTitle')}</h2>
        ${!isYou(st) ? html`<i class="htip" data-tip="${t('route.prompt.note', { name: leadKeys(st).map(k => nameOf(st, k)).join(t('common.listSep')) })}">${icon('help')}</i>` : ''}
        ${!isYou(st) ? html`<span class="lead-minis">${leadsOf(st).map(l => html`<span class="g xs" data-tip="${AG[l.agent].name}">${brand(l.agent)}</span>`)}</span>` : ''}
        <span class="sp"></span>
        ${icon(open ? 'up' : 'down')}
      </button>
    </div>
    ${open ? html`<div class="foldsec-body" id="route-prompt-body"><div class="panel pad">${isYou(st)
      ? html`<p class="note" style="margin-top:0">${t('route.prompt.you')}</p><button class="ghost" type="button" data-action="nav" data-v="conn">${icon('via')}${t('common.changeLeader')}</button>`
      : html`<pre class="prompt" id="prompt">${promptText(st) || t('route.prompt.empty')}</pre>`}</div></div>` : ''}
  </section>`;
};

// 流向图的线：量好三列方框的位置再画
function flowLines(root) {
  const box = $('.flow2', root); if (!box) return;
  const R = box.getBoundingClientRect(), srcs = $$('[data-src]', box), out = [];
  const pt = (el, side) => { const r = el.getBoundingClientRect(); return [(side === 'r' ? r.right : r.left) - R.left, r.top - R.top + r.height / 2]; };
  const curve = ([x0, y0], [x1, y1]) => { const m = (x0 + x1) / 2; return `M${x0},${y0} C${m},${y0} ${m},${y1} ${x1},${y1}`; };
  $$('.f-rule', box).forEach(rb => {
    const i = +rb.dataset.r, r = st.RULES[i];
    for (const src of srcs) out.push(html`<path data-r="${i}" class="in ${r && !r.on ? 'off' : ''}" d="${curve(pt(src, 'r'), pt(rb, 'l'))}"/>`);
    if (!r) return;
    const tb = $(`.f-dst[data-k="${CSS.escape(r.to)}"]`, box), fb = r.fb && $(`.f-dst[data-k="${CSS.escape(r.fb)}"]`, box), weak = usesFallback(st, r) && fb;
    if (tb) out.push(html`<path data-r="${i}" class="to ${weak ? 'weak' : ''} ${r.on ? '' : 'off'}" d="${curve(pt(rb, 'r'), pt(tb, 'l'))}"/>`);
    if (fb) out.push(html`<path data-r="${i}" class="fb ${weak ? 'live' : ''} ${r.on ? '' : 'off'}" d="${curve(pt(rb, 'r'), pt(fb, 'l'))}"/>`);
  });
  const sv = $('.f-lines', box); sv.setAttribute('viewBox', `0 0 ${R.width} ${R.height}`); sv.innerHTML = String(html`${out}`);
  paintRoute(root);
}
// 走到的那条规则、那条线、那一家亮起来，其他的变淡
function paintRoute(root) {
  const { hit, hitTo, hitFb } = ui.route, any = hit !== -1;
  $$('.flow2 .f-rule', root).forEach(el => { const me = +el.dataset.r === hit; el.classList.toggle('hit', me); el.classList.toggle('dim', any && !me); });
  $$('.flow2 .f-dst', root).forEach(el => { const me = !!hitTo && el.dataset.k === hitTo; el.classList.toggle('hit', any && me); el.classList.toggle('dim', any && !me); });
  $$('.flow2 path', root).forEach(el => {
    const me = +el.dataset.r === hit, goes = me && (el.classList.contains('in') || (el.classList.contains('to') ? !!hitTo && !hitFb : hitFb));
    el.classList.toggle('hit', goes); el.classList.toggle('dim', any && !goes);
  });
  $$('.t-rules .rule-item[data-r]', root).forEach(el => el.classList.toggle('hl', +el.dataset.r === hit));
}
function smartSwitch() {
  const on = st.SRV?.dispatch?.smart !== false;
  return html`<div class="smart-switch" data-part="smart-switch"><button type="button" class="sw" role="switch" aria-checked="${bool(on)}" aria-labelledby="smart-label" data-action="smart-toggle"></button><span id="smart-label">${t('smart.title')}</span></div>`;
}

function smartHTML(result) {
  if (!result) return '';
  if (!result.choices.length) return html`<p class="mut">${t('smart.none')}</p>`;
  return html`<dl class="smart-result">${result.choices.map((choice, index) => {
    const agent = fromWire(choice.agent);
    return html`<dt>${t(index === 0 ? 'smart.first' : 'smart.backup')} · ${AG[agent]?.name || agent}</dt><dd>${smartReason(t, result.types, choice)}</dd>`;
  })}</dl>`;
}

function tryRoute(root, requestSmart) {
  const out = $('#try-out', root); if (!out) return;
  const v = ui.route.try.trim();
  out.hidden = !v;
  if (!v) { patch(out, ''); store.setHit(-1); return; }
  const res = routeOf(st, v), lab = { off: t('route.trace.off'), gone: t('route.trace.gone'), miss: t('route.trace.miss'), hit: t('route.trace.hit'), fb: t('route.trace.fallback'), rest: t('snooze.trace') };
  const steps = res.steps.map(x => html`<li class="s-${x.st}" ${x.st === 'gone' ? html`data-tip="${goneWhy(x.r.to)}"` : ''}><span class="rn">${fmtNum(st.RULES.indexOf(x.r) + 1)}</span><span class="ell">${whenOf(x.r) || t('route.unwritten')}</span><em>${x.st === 'hit' && isSelf(st, x.r.to) ? t('route.trace.self') : x.st === 'fb' && res.rest ? t('snooze.traceFallback') : lab[x.st]}</em></li>`);
  let end;
  if (res.r) {
    const k = res.to, self = isSelf(st, k), ask = !!k && asks(st, res.r, k);
    let key, vars;
    if (res.rest) {
      vars = { original: nameOf(st, res.r.to), detail: snoozeText(res.rest) };
      key = !k ? 'snooze.try.none' : self ? 'snooze.try.self' : ask ? 'snooze.try.fallbackAsk' : 'snooze.try.fallback';
    } else if (res.fb) {
      vars = { original: nameOf(st, res.r.to), pct: qLeft(st, res.r.to) };
      key = self ? 'route.try.selfFallback' : ask ? 'route.try.fallbackAsk' : 'route.try.fallback';
    } else if (res.low) {
      vars = { pct: qLeft(st, k) };
      key = self ? 'route.try.selfLow' : ask ? 'route.try.lowAsk' : 'route.try.low';
    } else key = self ? 'route.try.self' : ask ? 'route.try.assignAsk' : 'route.try.assign';
    end = fill(t(key, vars), k ? { name: html`<b>${nameOf(st, k)}</b>` } : {});
  } else end = t('route.try.noMatch');
  patch(out, html`<ol class="trace">${steps}</ol><p class="res">${end}</p><div data-part="smart-result" aria-live="polite"></div>`);
  store.setHit(res.r ? st.RULES.indexOf(res.r) : -2, res.to || '', !!res.fb);
  if (!res.r && !res.steps.some(step => step.st === 'gone') && st.SRV?.dispatch?.smart !== false && !stayLocal(v)) requestSmart(v);
}

export function mountRoute(main) {
  patch(main, html`<div class="head"><h1>${t('nav.route')}</h1><i class="htip" data-tip="${t('route.desc')}">${icon('help')}</i><span class="sp"></span><button class="ghost" type="button" data-action="snooze-open" data-tip="${t('snooze.tip')}">${icon('pause')}${t('snooze.openAny')}</button><button class="btn" type="button" data-action="addrule">${icon('plus')}${t('route.add')}</button></div>
    <div class="body">${snoozeBar(st)}<div class="panel">
      ${flowHTML()}
      <div class="try"><label for="try">${t('route.try.label')}</label><input id="try" data-action="try" placeholder="${t('route.try.placeholder')}" autocomplete="off" value="${ui.route.try}">${smartSwitch()}<div class="try-out" id="try-out"></div></div>
    </div>
    ${rulesHeadHTML()}
    ${rulesHTML()}
    ${promptFoldHTML()}</div>`);
  const flow = () => { part(main, 'flow', flowHTML()); flowLines(main); };
  let timer, query = 0;
  const updateTry = () => {
    clearTimeout(timer);
    const ticket = ++query;
    tryRoute(main, text => {
      const show = result => {
        if (ticket !== query) return;
        const out = $('[data-part="smart-result"]', main);
        if (out) patch(out, smartHTML(result));
      };
      if (st.mode === 'demo') show(store.smartSuggest(text));
      else timer = setTimeout(() => store.smartSuggest(text).then(show, () => show(null)), 220);
    });
  };
  flowLines(main); updateTry();

  const offs = [
    // 规则的结构、额度、设备、指挥变了：除了试算的输入框都重画
    store.on(['RULES', 'RULES2', 'SUB', 'DEV', 'S', 'lead'], () => {
      if (ui.route.edit && !st.RULES.some(r => r.id === ui.route.edit)) ui.route.edit = '';
      flow(); part(main, 'snooze', snoozeBar(st)); part(main, 'rules-head', rulesHeadHTML()); part(main, 'rules', rulesHTML()); part(main, 'prompt', promptFoldHTML()); updateTry();
    }),
    store.on(['ui.route.edit'], () => { part(main, 'rules', rulesHTML()); paintRoute(main); }),
    store.on(['ui.route.promptOpen'], () => part(main, 'prompt', promptFoldHTML())),
    // 只是规则的文字改了：编辑器里的输入框已经是新值，只同步摘要行、流向图和提示
    store.on(['ruleText'], () => {
      flow();
      const edited = ui.route.edit && st.RULES.find(r => r.id === ui.route.edit);
      if (edited) {
        const item = $(`.t-rules .rule-item[data-id="${CSS.escape(edited.id)}"]`, main);
        const w = item && $('.rule-when', item);
        if (w) patch(w, whenOf(edited) ? html`${whenOf(edited)}` : html`<span class="mut">${t('route.unwritten')}</span>`);
        const say = item && $('.rule-say', item);
        if (say) {
          let kw = $('.rule-kw', say);
          if (edited.kw) {
            if (!kw) { kw = document.createElement('span'); kw.className = 'rule-kw ell'; say.append(kw); }
            kw.textContent = kw.dataset.tip = kwLabel(edited.kw);
          } else kw?.remove();
        }
      }
      const pr = $('#prompt', main); if (pr) pr.textContent = promptText(st) || t('route.prompt.empty');
      updateTry();
    }),
    store.on(['SRV', 'T', 'paused', 'ui.route.try'], () => { part(main, 'smart-switch', smartSwitch()); updateTry(); }),
    store.on(['ui.route.hit'], () => paintRoute(main)),
  ];
  // 悬停规则（流向图里的或规则表里的）：走到的那条线动起来。试算框里有字时让给试算
  const over = e => {
    if (ui.route.try.trim()) return;
    const r = e.target.closest('.t-rules .rule-item[data-r], .flow2 .f-rule[data-r]'), n = r ? +r.dataset.r : -1;
    if (n === ui.route.hit) return;
    const R = st.RULES[n], fb = !!R && usesFallback(st, R);
    store.setHit(n, R ? (fb ? R.fb : R.to) : '', fb);
  };
  // 键盘操作：Esc 收起编辑回到规则行；方向键在规则间移动；Alt+上下调整顺序
  const keydown = e => {
    if (e.isComposing) return;
    const item = e.target.closest?.('.t-rules .rule-item[data-r]');
    if (!item) return;
    if (e.key === 'Escape' && ui.route.edit === item.dataset.id) {
      e.preventDefault(); e.stopPropagation();
      const id = item.dataset.id;
      store.set('ui.route.edit', '');
      store.flush();
      $(`#rule-btn-${CSS.escape(id)}`, main)?.focus();
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const i = +item.dataset.r, next = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (next >= 0 && next < st.RULES.length) {
        e.preventDefault();
        const id = item.dataset.id;
        store.moveRule(i, next);
        store.flush();
        $(`#rule-btn-${CSS.escape(id)}`, main)?.focus();
        toast(t('route.moved'));
      }
      return;
    }
    if (e.target.matches?.('.rule-main') && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey) {
      const rows = $$('.t-rules .rule-main', main);
      const idx = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : rows.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1);
      if (rows[idx]) { e.preventDefault(); rows[idx].focus(); }
    }
  };
  // 拖动左边的把手调整规则的先后
  let from = -1;
  const clearDrop = () => $$('.t-rules .rule-item.drop', main).forEach(x => x.classList.remove('drop'));
  const dragstart = e => { const gp = e.target.closest?.('.t-rules .grip'); if (!gp) return; const row = gp.closest('.rule-item'); from = +row.dataset.r; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); try { e.dataTransfer.setDragImage(row, 24, 20); } catch (_) { /* 有的浏览器不支持 */ } };
  const dragover = e => { if (from < 0) return; const r = e.target.closest('.t-rules .rule-item[data-r]'); if (!r) return; e.preventDefault(); $$('.t-rules .rule-item.drop', main).forEach(x => x !== r && x.classList.remove('drop')); r.classList.add('drop'); };
  const drop = e => { if (from < 0) return; const r = e.target.closest('.t-rules .rule-item[data-r]'); if (!r) return; e.preventDefault(); const to = +r.dataset.r, f = from; from = -1; clearDrop(); if (to === f) return; store.moveRule(f, to); toast(t('route.moved')); };
  const dragend = () => { from = -1; clearDrop(); };
  const resize = () => flowLines(main);
  const L = [['mouseover', over], ['keydown', keydown], ['dragstart', dragstart], ['dragover', dragover], ['drop', drop], ['dragend', dragend]];
  L.forEach(([t, f]) => main.addEventListener(t, f));
  addEventListener('resize', resize);
  return () => { clearTimeout(timer); query++; offs.forEach(f => f()); L.forEach(([t, f]) => main.removeEventListener(t, f)); removeEventListener('resize', resize); };
}

export function initRoute(s) {
  store = s; st = s.state; ui = st.ui;
  const addRule = () => {
    const r = store.addRule();
    ui.route.edit = r.id;
    if (ui.view !== 'route') store.setView('route');
    store.flush();
    document.querySelector(`[data-focus="rule-when:${r.id}"]`)?.focus();
  };
  registerAll({
    addrule: addRule,
    'rule-toggle': ({ d }) => {
      const next = ui.route.edit === d.id ? '' : d.id;
      store.set('ui.route.edit', next);
      store.flush();
      if (next) document.querySelector(`[data-focus="rule-when:${next}"]`)?.focus({ preventScroll: true });
      else document.getElementById(`rule-btn-${d.id}`)?.focus({ preventScroll: true });
    },
    'rule-move': ({ d }) => {
      const i = st.RULES.findIndex(r => r.id === d.id), to = i + Number(d.dir);
      if (i < 0 || to < 0 || to >= st.RULES.length) return;
      store.moveRule(i, to);
      store.flush();
      toast(t('route.moved'));
    },
    'route-prompt': () => store.set('ui.route.promptOpen', !ui.route.promptOpen),
    'del-rule': ({ d }) => {
      if (ui.route.edit === d.id) ui.route.edit = '';
      const i = st.RULES.findIndex(x => x.id === d.id), r = store.delRule(d.id);
      toast(r.when ? t('route.deleted', { rule: whenOf(r) }) : t('route.deletedUnwritten'),
      { label: t('conn.toast.undo'), run: () => store.restoreRule(r, i) });
    },
    'rule-on': ({ d }) => store.toggleRule(d.id),
    'rule-text': [({ d, value }) => store.setRule(d.id, d.f, value), 'input'],
    'rule-field': [({ d, value }) => store.setRule(d.id, d.f, value), 'change'],
    low: [({ value }) => { store.setLow(+value); toast(t('route.quota.changed', { pct: st.LOW })); }, 'change'],
    try: [({ value }) => store.setTry(value), 'input'],
    'smart-toggle': () => after(store.setServer(['dispatch', 'smart'], st.SRV?.dispatch?.smart === false)),
  });
}
