// 分派规则：哪类活交给谁。上面是流向图和“试一句”，下面是能直接改的规则表，再下面是额度阈值和指挥可按需查询的完整预览。
// 判断逻辑都在 core/route.js。几块：flow 流向图、tryout 试算结果（输入框本身不重画）、rules 规则表、cols 阈值和提示原文。
// 左边是当前指挥（设置里的 lead）。交给的正好是指挥时，这条的意思是“指挥自己做”：右边那一家标成“指挥自己做”，提示里写成“你自己做”。
import { html, raw, bool, fill } from '../html.js';
import { t, fmtNum } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { $, $$, part, patch } from '../dom.js';
import { AG } from '../core/labels.js';
import { agOf, dvOf, leadSessionFor, leadsOf, leadKeys, isYou, shortDev, nameOf } from '../core/names.js';
import { qLeft, lowQ, alive, isSelf, targets, routeOf, promptText, asks, whenOf, resting, usesFallback } from '../core/route.js';
import { snoozeText } from '../core/snooze.js';
import { smartReason, stayLocal } from '../core/smart-rank.js';
import { fromWire } from '../backend/adapt.js';
import { qc, qTip } from '../core/quota.js';
import { g } from './parts.js';
import { snoozeBar } from './snooze.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';

let store, st, ui;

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

function ruleRow(r, i) {
  // 能选的：能接活的各家，加上所有指挥自己（自己做）
  const ks = [...new Set([...targets(st), ...leadKeys(st)])].filter(k => alive(st, k));
  const opts = (cur, none) => html`${none ? html`<option value="" ${cur ? '' : raw('selected')}>${t('route.option.noFallback')}</option>` : ''}${ks.map(k => html`<option value="${k}" ${k === cur ? raw('selected') : ''}>${optName(k)}</option>`)}${cur && !alive(st, cur) ? html`<option value="${cur}" selected>${t(st.DEV[dvOf(cur)] ? 'route.option.unavailable' : 'route.option.removed', { name: AG[agOf(cur)]?.name || agOf(cur) })}</option>` : ''}`;
  const gone = r.on && r.to && !alive(st, r.to);
  const low = lowQ(st, r.to), live = usesFallback(st, r);
  const hitsTip = r.over ? t('route.stats.hitsWithOverrides', { n: r.n, overrides: t('route.stats.count', { n: r.over }) }) : t('route.stats.hits', { n: r.n });
  return html`<div class="trow ${r.on ? '' : 'off'}" data-r="${i}">
    <button class="sw" type="button" role="switch" aria-checked="${bool(r.on)}" data-action="rule-on" data-id="${r.id}" aria-label="${t('route.enable')}"></button>
    <span class="grip" draggable="true" data-tip="${t('route.drag')}">${icon('grip')}</span>
    <span class="rwhen"><input class="cell" data-action="rule-text" data-id="${r.id}" data-f="when" data-focus="rule-when:${r.id}" value="${whenOf(r)}" placeholder="${t('route.whenPlaceholder')}" aria-label="${t('route.col.when')}" autocomplete="off"><input class="cell kw" data-action="rule-text" data-id="${r.id}" data-f="kw" data-focus="rule-kw:${r.id}" value="${r.kw}" placeholder="${t('route.keywordsPlaceholder')}" aria-label="${t('route.keywords')}" autocomplete="off"></span>
    <span class="arrowto">→</span>
    <span class="who2">${g(agOf(r.to), 'sm')}<select class="pick" data-action="rule-field" data-id="${r.id}" data-f="to" aria-label="${t('common.assignTo')}">${opts(r.to)}</select>${low ? html`<i class="qlow" data-tip="${t('route.quota.left', { pct: qLeft(st, r.to) })}">${t('common.percent', { pct: qLeft(st, r.to) })}</i>` : ''}${gone ? html`<i class="qlow" data-tip="${goneWhy(r.to)}">${t('route.skip')}</i>` : ''}${restMark(r.to)}</span>
    <span class="who2 fbc ${live ? 'live' : ''}" ${live ? html`data-tip="${resting(st, r.to) ? t('snooze.fallbackActive') : t('route.quota.fallbackActive', { pct: st.LOW })}"` : ''}>${r.fb ? g(agOf(r.fb), 'sm') : ''}<select class="pick" data-action="rule-field" data-id="${r.id}" data-f="fb" aria-label="${t('route.fallback')}">${opts(r.fb, true)}</select></span>
    <select class="pick" data-action="rule-field" data-id="${r.id}" data-f="must" aria-label="${t('route.mode')}" data-tip="${t('route.modeTip')}"><option value="0" ${r.must ? '' : raw('selected')}>${t('route.mode.suggest')}</option><option value="1" ${r.must ? raw('selected') : ''}>${t('route.mode.require')}</option></select>
    <select class="pick" data-action="rule-field" data-id="${r.id}" data-f="ask" aria-label="${t('route.ask')}"><option value="0" ${r.ask ? '' : raw('selected')}>${t('route.ask.send')}</option><option value="1" ${r.ask ? raw('selected') : ''}>${t('route.ask.always')}</option></select>
    <span class="num stat" data-tip="${hitsTip}">${t('route.stats.count', { n: r.n })}${r.over ? html`<small>${t('route.stats.overrides', { n: r.over })}</small>` : ''}</span>
    <button class="rdel" type="button" data-action="del-rule" data-id="${r.id}" aria-label="${t('route.delete')}" data-tip="${t('route.delete')}">${icon('x')}</button></div>`;
}
const rulesHTML = () => html`<div class="panel t-rules" data-part="rules"><div class="trow head-row"><span></span><span></span><span>${t('route.col.when')}</span><span></span><span>${t('common.assignTo')}</span><span data-tip="${t('route.col.lowTip', { pct: st.LOW })}">${t('route.col.low')}</span><span data-tip="${t('route.col.leadTip')}">${t('route.col.mode')}</span><span>${t('route.col.beforeSending')}</span><span>${t('route.col.week')}</span><span></span></div>
    ${st.RULES.length ? st.RULES.map(ruleRow) : html`<div class="empty pad"><p>${t('route.empty')}</p><button class="ghost" type="button" data-action="addrule">${icon('plus')}${t('route.add')}</button></div>`}
    <div class="trow other"><span></span><span></span><span class="mut">${t('route.other')}</span><span class="arrowto">→</span><span class="mut">${t('route.otherDetail')}</span></div></div>`;
const colsHTML = () => html`<div class="cols" data-part="cols">
    <div><h2>${t('common.quota')}<i class="htip" data-tip="${t('route.quota.note')}">${icon('help')}</i></h2><div class="panel pad"><p>${fill(t('route.quota.rule'), { select: html`<select class="pick" data-action="low" aria-label="${t('route.quota.threshold')}">${[10, 20, 30, 50].map(v => html`<option value="${v}" ${v === st.LOW ? raw('selected') : ''}>${fmtNum(v)}</option>`)}</select>` })}</p></div></div>
    <div><h2>${t('route.prompt.title')}${!isYou(st) ? html`<i class="htip" data-tip="${t('route.prompt.note', { name: leadKeys(st).map(k => nameOf(st, k)).join(t('common.listSep')) })}">${icon('help')}</i><span class="sp"></span><span class="lead-minis">${leadsOf(st).map(l => html`<span class="g xs" data-tip="${AG[l.agent].name}">${brand(l.agent)}</span>`)}</span>` : ''}</h2><div class="panel pad">${isYou(st)
      ? html`<p class="note" style="margin-top:0">${t('route.prompt.you')}</p><button class="ghost" type="button" data-action="nav" data-v="conn">${icon('via')}${t('common.changeLeader')}</button>`
      : html`<pre class="prompt" id="prompt">${promptText(st) || t('route.prompt.empty')}</pre>`}</div></div>
  </div>`;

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
  $$('.t-rules .trow[data-r]', root).forEach(el => el.classList.toggle('hl', +el.dataset.r === hit));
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
  if (!v) { patch(out, html`<span class="mut">${t('route.try.empty')}</span>`); store.setHit(-1); return; }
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
    <h2>${t('route.rules')}</h2>
    ${rulesHTML()}
    ${colsHTML()}</div>`);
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
    store.on(['RULES', 'RULES2', 'SUB', 'DEV', 'S', 'lead'], () => { flow(); part(main, 'snooze', snoozeBar(st)); part(main, 'rules', rulesHTML()); part(main, 'cols', colsHTML()); updateTry(); }),
    // 只是规则的文字改了：表格里的输入框已经是新值，不重画表格
    store.on(['ruleText'], () => { flow(); const pr = $('#prompt', main); if (pr) pr.textContent = promptText(st) || t('route.prompt.empty'); updateTry(); }),
    store.on(['SRV', 'T', 'paused', 'ui.route.try'], () => { part(main, 'smart-switch', smartSwitch()); updateTry(); }),
    store.on(['ui.route.hit'], () => paintRoute(main)),
  ];
  // 悬停规则（流向图里的或表格里的）：走到的那条线动起来。试算框里有字时让给试算
  const over = e => {
    if (ui.route.try.trim()) return;
    const r = e.target.closest('.t-rules .trow[data-r], .flow2 .f-rule[data-r]'), n = r ? +r.dataset.r : -1;
    if (n === ui.route.hit) return;
    const R = st.RULES[n], fb = !!R && usesFallback(st, R);
    store.setHit(n, R ? (fb ? R.fb : R.to) : '', fb);
  };
  // 拖动左边的把手调整规则的先后
  let from = -1;
  const clearDrop = () => $$('.t-rules .trow.drop', main).forEach(x => x.classList.remove('drop'));
  const dragstart = e => { const gp = e.target.closest?.('.t-rules .grip'); if (!gp) return; const row = gp.closest('.trow'); from = +row.dataset.r; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); try { e.dataTransfer.setDragImage(row, 24, 20); } catch (_) { /* 有的浏览器不支持 */ } };
  const dragover = e => { if (from < 0) return; const r = e.target.closest('.t-rules .trow[data-r]'); if (!r) return; e.preventDefault(); $$('.t-rules .trow.drop', main).forEach(x => x !== r && x.classList.remove('drop')); r.classList.add('drop'); };
  const drop = e => { if (from < 0) return; const r = e.target.closest('.t-rules .trow[data-r]'); if (!r) return; e.preventDefault(); const to = +r.dataset.r, f = from; from = -1; clearDrop(); if (to === f) return; store.moveRule(f, to); toast(t('route.moved')); };
  const dragend = () => { from = -1; clearDrop(); };
  const resize = () => flowLines(main);
  const L = [['mouseover', over], ['dragstart', dragstart], ['dragover', dragover], ['drop', drop], ['dragend', dragend]];
  L.forEach(([t, f]) => main.addEventListener(t, f));
  addEventListener('resize', resize);
  return () => { clearTimeout(timer); query++; offs.forEach(f => f()); L.forEach(([t, f]) => main.removeEventListener(t, f)); removeEventListener('resize', resize); };
}

export function initRoute(s) {
  store = s; st = s.state; ui = st.ui;
  const addRule = () => {
    const r = store.addRule();
    if (ui.view !== 'route') store.setView('route');
    store.flush();
    document.querySelector(`[data-focus="rule-when:${r.id}"]`)?.focus();
  };
  registerAll({
    addrule: addRule,
    'del-rule': ({ d }) => { const r = store.delRule(d.id); toast(r.when ? t('route.deleted', { rule: whenOf(r) }) : t('route.deletedUnwritten')); },
    'rule-on': ({ d }) => store.toggleRule(d.id),
    'rule-text': [({ d, value }) => store.setRule(d.id, d.f, value), 'input'],
    'rule-field': [({ d, value }) => store.setRule(d.id, d.f, value), 'change'],
    low: [({ value }) => { store.setLow(+value); toast(t('route.quota.changed', { pct: st.LOW })); }, 'change'],
    try: [({ value }) => store.setTry(value), 'input'],
    'smart-toggle': () => after(store.setServer(['dispatch', 'smart'], st.SRV?.dispatch?.smart === false)),
  });
}
