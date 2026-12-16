// 接入页里“添加 agent”这一套：添加的面板、每家卡片上的接法和更多设置、“Pigeon 改过的文件”。
// 数据：state.AGS（GET /api/agents，插件的 pigeon agents list 换成界面的样子，见 backend/adapt.js 的 agentsFromWire），
//       state.CHG（GET /api/changes，改过的文件）。演示模式由 backend/demo.js 在内存里模拟。
// 界面状态：ui.conn.add 添加面板（step pick 挑一家 / confirm 看会改什么、选一两项再确认）、ui.conn.rmag 等确认移除的那家、
//          ui.conn.test 每家“试一下”的结果、ui.conn.chg 改过的文件（open 展开对比的那笔、cmp 跟改完比还是跟现在比、ask 等确认还原的那笔、ag 只看哪家）。
import { html, raw, bool, fill } from '../html.js';
import { icon, brand } from '../icons.js';
import { AG, catText } from '../core/labels.js';
import { isLead, canLead } from '../core/names.js';
import { lineDiff, hunks, diffCount } from '../core/diff.js';
import { whenZh } from '../core/time.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';
import { toWire, fromWire, mcpPresent } from '../backend/adapt.js';
import { t, tk, lazy } from '../i18n.js';

let store, st, ui;
const live = () => st.mode === 'live';
const A = () => st.AGS || { list: [], custom: [], other: {}, wrapper: '' };
export const famOf = a => [...A().list, ...A().custom].find(f => f.a === a) || null;
const filePlaces = f => f.places.filter(p => p.kind !== 'manual');
const SURF = lazy({ cli: tk('agents.surface.cli'), desktop: tk('agents.surface.desktop'), both: tk('agents.surface.both') });
const SEND = lazy([['ask', tk('agents.send.ask')], ['yes', tk('agents.send.yes')], ['no', tk('agents.send.no')]]);
const READ = lazy([['off', tk('agents.read.off')], ['masked', tk('agents.read.masked')]]);
const ago = at => { const s = Math.max(0, (Date.now() - at) / 1000); return s < 90 ? t('time.justNow') : s < 3600 ? t('time.minAgo', { n: Math.round(s / 60) }) : s < 86400 ? t('time.hourAgo', { n: Math.round(s / 3600) }) : whenZh(at); };
// agent 描述里的字（插件 catalog.mjs 的原文）：按统一的键取词，取不到用原文
const blurbOf = f => catText(`agents.${f.id}.blurb`, f.blurb);
const placeText = (fid, pid, k, text) => catText(`agents.${fid}.place.${pid}${k ? '.' + k : ''}`, text);
// 手动接法里的命令：只有还带着中文占位（catalog 的原样）的才取词，换成真路径的照原样
const cmdText = (fid, pid, i, c) => (/[\u4e00-\u9fff]/.test(c) ? placeText(fid, pid, `cmd${i}`, c) : c);
const copyBox = (text, label = t('common.copy')) => html`<span class="cmdbox"><code>${text}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${text}">${icon('copy')}${label}</button></span>`;

/* ---------- 对比 ---------- */
export function diffHTML(before, after, { ctx = 3, title = '' } = {}) {
  const d = lineDiff(before, after), n = diffCount(d), h = hunks(d, ctx);
  if (!n.add && !n.del) return html`<p class="mut dfnone">${title ? t('changes.diff.sameTitled', { title }) : t('changes.diff.same')}</p>`;
  return html`<div class="dfwrap">${title ? html`<div class="dfhead"><span>${title}</span><span class="sp"></span><span class="dfn"><b class="add">+${n.add}</b> <b class="del">−${n.del}</b></span></div>` : ''}
    <pre class="diff" role="region" aria-label="${t('changes.diff.aria')}">${h.map(x => (x.t === '…' ? html`<span class="dl skip">${t('changes.diff.skip', { n: x.n })}</span>`
      : html`<span class="dl ${x.t === '+' ? 'add' : x.t === '-' ? 'del' : ''}"><i aria-hidden="true">${x.t === ' ' ? '' : x.t}</i>${x.s || ' '}</span>`))}</pre></div>`;
}

/* ---------- 添加的面板 ---------- */
function pickHTML() {
  const fams = [...A().list].sort((x, y) => (!!x.added - !!y.added) || (!!y.detected - !!x.detected));
  const card = f => html`<button type="button" class="agpick ${f.added ? 'done' : ''}" data-action="ag-pick" data-id="${f.id}" data-tip="${blurbOf(f)}" ${f.added ? raw('disabled') : ''}>
      <span class="g">${brand(f.a)}</span><span class="agp-t"><b>${f.name}</b>${f.added ? html`<em class="ok">${t('agents.pick.added')}</em>` : f.detected ? html`<em data-tip="${f.detectedBy.join(t('common.listSep')) || t('agents.pick.foundTip')}">${t('agents.pick.detected')}</em>` : ''}</span></button>`;
  return html`<p class="mut agp-lead">${t('agents.pick.lead')}</p>
    <div class="agpicks">${fams.map(card)}
      <button type="button" class="agpick other" data-action="ag-pick" data-id="other" data-tip="${t('agents.pick.otherBlurb')}"><span class="g"><i class="agmono plug">${icon('plug')}</i></span><span class="agp-t"><b>${catText('agents.other.name', '别的支持 MCP 的客户端')}</b></span></button>
    </div>`;
}

function fileHTML(fp, fid) {
  if (fp.error) return html`<div class="agfile bad"><b class="mono">${fp.file}</b><p class="bad">${fp.error}</p></div>`;
  return html`<div class="agfile"><div class="agf-head"><b class="mono">${fp.file}</b>${fp.exists ? '' : html`<span class="chip2">${t('agents.file.new')}</span>`}${fp.already ? html`<span class="chip2" data-tip="${t('agents.file.alreadyTip')}">${t('agents.file.already')}</span>` : ''}<span class="sp"></span><small class="mut">${placeText(fid, fp.place, '', fp.label)}</small></div>
    ${fp.same ? html`<p class="mut">${t('agents.file.same')}</p>` : diffHTML(fp.before, fp.after, { ctx: 2 })}
    ${fp.restart ? html`<small class="mut">${t('agents.file.restart', { how: placeText(fid, fp.place, 'restart', fp.restart) })}</small>` : ''}</div>`;
}
// fid 是哪一家（接口里的 id）；自己接的客户端（别的支持 MCP 的）没有
function manualHTML(m, fid) {
  const cmds = m.commands || [];
  const label = fid ? placeText(fid, m.id, '', m.label) : m.id === 'manual' ? t('agents.custom.manualLabel') : m.label;
  return html`<div class="agfile manual"><div class="agf-head"><b>${label}</b><span class="chip2">${t('agents.manual.chip')}</span></div>
    ${m.how ? html`<p class="mut">${fid ? placeText(fid, m.id, 'how', m.how) : m.how}</p>` : ''}
    ${cmds.map((c, i) => copyBox(fid ? cmdText(fid, m.id, i, c) : c))}
    ${m.json ? html`<p class="mut">${t('agents.manual.json')}</p><div class="snip"><pre class="mono">${m.json}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.json}">${icon('copy')}${t('common.copy')}</button></div>
      <p class="mut">${t('agents.manual.toml')}</p><div class="snip"><pre class="mono">${m.toml}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.toml}">${icon('copy')}${t('common.copy')}</button></div>
      <p class="mut">${t('agents.manual.command')}</p>${copyBox(m.command)}` : ''}</div>`;
}

function confirmHTML(ad) {
  if (ad.agent === 'other') {
    const p = ad.plan;
    return html`<h3>${t('agents.custom.nameTitle')}</h3><input class="field2" data-action="ag-name" data-focus="ag-name" maxlength="24" value="${ad.name || ''}" placeholder="${t('agents.custom.namePlaceholder')}" autocomplete="off" aria-label="${t('agents.custom.nameAria')}">
      <small class="mut">${t('agents.custom.nameNote')}</small>
      ${p && p.ok ? manualHTML(p.manual[0]) : p && p.error ? html`<p class="bad">${p.error}</p>` : ''}
      <h3>${t('agents.send.title')}</h3>${segHTML('ag-send', SEND, ad.send)}`;
  }
  const f = famOf(fromWire(ad.agent)); if (!f) return '';
  const ps = f.places, many = ps.length > 1;
  const p = ad.plan;
  const summary = html`<div class="agsum"><span class="g">${brand(f.a)}</span><div><b>${f.name}</b><small class="mut">${blurbOf(f)}</small></div></div>`;
  if (f.receive === 'text') return html`${summary}
    <p class="mut">${t('conn.how.minimax.out')}</p>
    ${f.detected ? loginHTML(f.login) : html`<p class="warn">${t('agents.minimax.missing')}</p>`}
    ${p && !p.ok ? html`<p class="bad">${p.error}</p>` : ''}`;
  const mcpable = ps.some(x => x.kind !== 'manual') || f.id === 'deepseek';
  return html`${summary}
    ${many ? html`<h3>${t('agents.confirm.places')} <small class="mut">${t('agents.confirm.placesNote')}</small></h3>
      <div class="agplaces">${ps.map(x => html`<label class="agplace"><input type="checkbox" data-action="ag-place" data-id="${x.id}" ${ad.places.includes(x.id) ? raw('checked') : ''}><span><b>${placeText(f.id, x.id, '', x.label)}</b><small class="mut">${SURF[x.surface] || ''}${x.file ? html` · <span class="mono">${x.file}</span>` : x.kind === 'manual' ? ` · ${t('agents.manual.chip')}` : ''}</small></span></label>`)}</div>` : ''}
    ${mcpable ? html`<h3>${t('agents.send.title')} <small class="mut">${t('agents.send.note')}</small></h3>${segHTML('ag-send', SEND, ad.send)}` : ''}
    <h3>${t('agents.confirm.files')} <small class="mut">${t('agents.confirm.filesNote')}</small></h3>
    ${ad.busy && !p ? html`<p class="mut" role="status">${t('agents.confirm.planning')}</p>` : ''}
    ${p && !p.ok ? html`<p class="bad">${p.error}</p>` : ''}
    ${p && p.ok ? html`${p.files.length ? p.files.map(fp => fileHTML(fp, f.id)) : html`<p class="mut">${t('agents.confirm.noFiles')}</p>`}${(p.manual || []).map(m => manualHTML(m, f.id))}` : ''}`;
}
const segHTML = (action, opts, cur) => html`<span class="seg" role="group">${opts.map(([v, l]) => html`<button type="button" data-action="${action}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>`;

export function addSheetHTML() {
  const ad = ui.conn.add;
  if (!ad) return html`<div data-part="agsheet"></div>`;
  const p = ad.plan, n = p && p.ok ? p.files.filter(x => !x.error && !x.same).length : 0;
  const ready = ad.step === 'confirm' && p && p.ok && !ad.busy && !(p.files || []).some(x => x.error);
  const label = ad.agent === 'other' ? t('agents.add.save') : n ? t('agents.add.confirmFiles', { n }) : t('agents.add.confirm');
  return html`<div data-part="agsheet"><div class="scrim" data-action="ag-close"></div>
    <div class="sheet agsheet" role="dialog" aria-label="${t('agents.add.title')}">
      <div class="sheet-head"><h2>${t('agents.add.title')}</h2><span class="dots"><i class="${ad.step === 'pick' ? 'on' : ''}"></i><i class="${ad.step === 'confirm' ? 'on' : ''}"></i></span><span class="sp"></span><button class="x" type="button" data-action="ag-close" aria-label="${t('agents.add.close')}">${icon('x')}</button></div>
      <div class="sheet-body">${ad.step === 'pick' ? pickHTML() : confirmHTML(ad)}${ad.err ? html`<p class="bad" role="alert">${ad.err}</p>` : ''}</div>
      <div class="sheet-foot">${ad.step === 'confirm' ? html`<button class="ghost" type="button" data-action="ag-back">${t('agents.add.back')}</button>` : ''}<span class="sp"></span>
        ${ad.step === 'confirm' ? html`<button class="btn" type="button" data-action="ag-go" ${ready ? '' : raw('disabled')}>${ad.busy && p ? t('agents.add.busy') : label}</button>` : ''}</div>
    </div></div>`;
}

/* ---------- 卡片上：接在哪儿、最近一次连上来、试一下 ---------- */
export function loginHTML(login) {
  const state = ['ok', 'expired', 'loggedOut'].includes(login) ? login : 'unknown';
  return html`<span class="lb">${t('agents.login.label')}</span> <span class="${state === 'ok' ? 'ok' : 'warn'}">${t(`agents.login.${state}`)}</span>`;
}

// 接法一行行：每个位置写着配置里那一项在不在；手动的给命令
export function placesHTML(f) {
  if (!f || f.receive === 'text') return '';
  const lb = (text, tip) => html`<span class="lb" ${tip ? html`data-tip="${tip}"` : ''}>${text}</span>`;
  const rows = f.places.filter(p => p.kind !== 'manual' || f.custom).map(p => {
    const s = p.st || {};
    const state = s.error ? html`<span class="bad">${s.error}</span>`
      : s.configured ? html`<span class="ok">${t('agents.place.present', { file: p.file })}</span>`
      : s.present ? html`<span class="warn">${t(s.disabled ? 'agents.place.disabled' : s.ours && s.identity && s.old ? 'agents.place.presentOld' : 'agents.place.invalid', { file: p.file })}
          ${s.ours && s.identity && s.old && !s.disabled ? html`<button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.readd')}</button>` : ''}</span>`
      : (f.added?.places || []).includes(p.id) ? html`<span class="warn">${t('agents.place.gone', { file: p.file })} <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.readd')}</button></span>`
      : html`<span class="mut">${t('agents.place.none')} <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.add')}</button></span>`;
    return html`${lb(SURF[p.surface] ? `MCP · ${SURF[p.surface]}` : 'MCP', placeText(f.id, p.id, '', p.label))}${state}`;
  });
  if (f.custom) rows.push(html`${lb('MCP', t('agents.place.customTip'))}<span class="cmdcol"><span class="mut">${t('agents.place.customHow')}</span>${copyBox(f.snippets?.command || '')}</span>`);
  const seen = f.seen;
  const seenPlace = seen?.place && f.places.length > 1 ? f.places.find(x => x.id === seen.place) : null;
  const fp0 = filePlaces(f)[0];
  if (seen || fp0 || f.custom) rows.push(html`${lb(t('agents.seen.label'), t('agents.seen.tip'))}<span class="${seen ? 'mut' : 'warn'}">${seen ? `${ago(seen.at)} · ${seen.clientName || t('agents.seen.noName')} ${seen.clientVersion || ''}${seen.place && f.places.length > 1 ? ` · ${seenPlace?.label ? placeText(f.id, seenPlace.id, '', seenPlace.label) : seen.place}` : ''}` : (mcpPresent(f) || f.custom ? t('agents.seen.never', { how: fp0?.restart ? placeText(f.id, fp0.id, 'restart', fp0.restart) : t('agents.seen.newSession') }) : t('agents.seen.noMcp'))}</span>`);
  const tr = (ui.conn.test || {})[f.id];
  if (tr) rows.push(html`${lb(t('agents.test.label'))}<span class="${tr.busy ? 'mut' : tr.ok ? 'ok' : 'bad'}" role="status">${tr.busy ? t('agents.test.busy') : tr.ok ? t('agents.test.ok', { n: (tr.tools || []).length }) : tr.error}</span>`);
  return rows;
}

// 卡片右上角：试一下、看改动、移除
export function cardActionsHTML(f) {
  if (!f) return '';
  const canTest = f.receive !== 'text' && (mcpPresent(f) || f.custom);
  return html`${canTest ? html`<button type="button" class="chip2" data-action="ag-test" data-id="${f.id}" data-tip="${t('agents.test.tip')}">${icon('plug')}<span>${t('agents.test.label')}</span></button>` : ''}
    ${f.custom || f.receive === 'text' ? '' : html`<button type="button" class="chip2" data-action="chg-of" data-id="${f.id}" data-tip="${t('agents.changes.tip')}">${icon('undo')}<span>${t('agents.changes.btn')}</span></button>`}
    <button type="button" class="ghost icon" data-action="ag-rm" data-id="${f.id}" data-tip="${t('agents.remove.tip')}">${icon('trash')}</button>`;
}
export function removeAskHTML(f) {
  if (!f || ui.conn.rmag !== f.id) return '';
  const files = filePlaces(f).filter(p => p.st?.present).map(p => p.file);
  const ask = files.length ? fill(t('agents.remove.askFiles', { name: f.name }), { files: html`<span class="mono">${files.join(t('common.listSep'))}</span>` }) : t('agents.remove.askNoFiles', { name: f.name });
  return html`<div class="rmask" role="alert"><p>${ask}${isLead(st, f.a, st.home) ? t('agents.remove.leadNote') : ''}</p>
    <span><button class="btn danger sm" type="button" data-action="ag-rm-ok" data-id="${f.id}">${t('agents.remove.ok')}</button><button class="ghost sm" type="button" data-action="ag-rm" data-id="">${t('common.cancel')}</button></span></div>`;
}

// 更多设置里的一块：能不能派活、能不能读别家的对话、是不是指挥
export function prefsHTML(f) {
  if (!f || f.receive === 'text') return '';
  const lb = (text, tip) => html`<span class="lb" data-tip="${tip}">${text}</span>`;
  const on = isLead(st, f.a, st.home), can = on || canLead(st, f.a, st.home);
  return html`<h4>${t('agents.prefs.title')}</h4>
    ${lb(t('agents.prefs.send'), t('agents.prefs.sendTip'))}<span>${segHTML2(f.id, 'send', SEND, f.prefs.send)}</span>
    ${lb(t('agents.prefs.read'), t('agents.prefs.readTip'))}<span>${segHTML2(f.id, 'read', READ, f.prefs.read)}${f.prefs.read === 'masked' ? html` <small class="mut">${t('agents.prefs.readNote', { n: 20 })}</small>` : ''}</span>
    ${lb(t('agents.prefs.lead'), t('agents.prefs.leadTip'))}<span><button class="sw" type="button" role="switch" aria-checked="${bool(on)}" data-action="ag-lead" data-a="${f.a}" aria-label="${t('agents.prefs.lead')}" ${can ? '' : raw('disabled')}></button>${on ? html` <small class="ok">${t('agents.prefs.isLead')}</small>` : ''}</span>`;
}
const segHTML2 = (id, k, opts, cur) => html`<span class="seg" role="group">${opts.map(([v, l]) => html`<button type="button" data-action="ag-pref" data-id="${id}" data-k="${k}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>`;

/* ---------- Pigeon 改过的文件 ---------- */
const NOW = lazy({ same: [tk('changes.now.same'), ''], changed: [tk('changes.now.changed'), 'warn'], gone: [tk('changes.now.gone'), 'warn'], unknown: [tk('changes.now.legacy'), ''] });
function chgRow(e) {
  const C = ui.conn.chg || {}, open = C.open === e.id, ask = C.ask === e.id;
  const restored = !!e.restoredBy, legacy = e.op === 'legacy';
  const tag = restored ? html`<span class="chip2 ok">${t('changes.restored')}</span>` : NOW[e.now] ? html`<span class="chip2 ${NOW[e.now][1]}">${NOW[e.now][0]}</span>` : '';
  const d = open ? (C.detail && C.detail.id === e.id ? C.detail : null) : null;
  const cmp = C.cmp || 'after';
  let body = '';
  if (open) {
    if (!d) body = html`<p class="mut" role="status">${t('changes.loading')}</p>`;
    else if (legacy) body = diffHTML(d.beforeText, d.currentText, { title: t('changes.cmp.legacyNow') });
    else body = html`${e.now === 'changed' ? html`<span class="seg" role="group"><button type="button" data-action="chg-cmp" data-v="after" aria-pressed="${bool(cmp === 'after')}">${t('changes.cmp.after')}</button><button type="button" data-action="chg-cmp" data-v="now" aria-pressed="${bool(cmp === 'now')}">${t('changes.cmp.now')}</button></span>` : ''}
      ${cmp === 'now' && e.now === 'changed' ? diffHTML(d.beforeText, d.currentText, { title: t('changes.cmp.now') }) : diffHTML(d.beforeText, d.afterText, { title: t(e.op === 'remove' ? 'changes.cmp.removed' : e.op === 'restore' ? 'changes.cmp.restored' : e.op === 'migrate' ? 'changes.cmp.migrated' : 'changes.cmp.added') })}`;
  }
  const askText = t(legacy ? 'changes.ask.legacy' : e.now === 'same' ? 'changes.ask.same' : e.now === 'gone' ? 'changes.ask.gone' : 'changes.ask.changed');
  return html`<div class="chg ${restored ? 'done' : ''}">
    <div class="chg-row"><span class="chg-when mono">${whenZh(e.at)}</span>${e.agent ? html`<span class="g sm">${brand(fromWire(e.agent))}</span>` : ''}<span class="chg-main"><b class="mono">${e.file}</b><small class="mut">${e.why}</small></span>${tag}<span class="sp"></span>
      <button class="ghost sm" type="button" data-action="chg-open" data-id="${e.id}" aria-expanded="${bool(open)}">${open ? t('common.collapse') : t('changes.btn.diff')}</button>
      ${restored ? '' : html`<button class="ghost sm" type="button" data-action="chg-ask" data-id="${ask ? '' : e.id}">${t('changes.btn.restore')}</button>`}</div>
    ${ask ? html`<div class="rmask"><p>${askText}</p><span><button class="btn sm ${legacy || e.now === 'gone' ? 'danger' : ''}" type="button" data-action="chg-restore" data-id="${e.id}" data-force="${legacy || e.now === 'gone' ? '1' : ''}">${legacy ? t('changes.btn.whole') : t('changes.btn.restore')}</button><button class="ghost sm" type="button" data-action="chg-ask" data-id="">${t('common.cancel')}</button></span></div>` : ''}
    ${open ? html`<div class="chg-body">${body}</div>` : ''}</div>`;
}
export const changesHTML = () => html`<div data-part="chg">${changesInner()}</div>`;
function changesInner() {
  const C = st.CHG, filt = (ui.conn.chg || {}).ag || '';
  if (!C) { setTimeout(() => store.loadChanges?.()); return html`<p class="mut" role="status">${t('changes.loading')}</p>`; }
  if (C.err && !C.list) return html`<p class="bad">${C.err} <button class="linkbtn" type="button" data-action="chg-reload">${t('changes.retry')}</button></p>`;
  const list = (C.list || []).filter(e => !filt || e.agent === filt);
  const name = filt ? (famOf(fromWire(filt))?.name || filt) : '';
  return html`${filt ? html`<p class="chgfilt"><span class="chip2">${t('changes.filter', { name })}<button class="mx" type="button" data-action="chg-of" data-id="" aria-label="${t('changes.filterAll')}">${icon('x')}</button></span></p>` : ''}
    ${list.length ? html`<div class="panel chgs">${list.map(chgRow)}</div>` : html`<p class="note">${filt ? t('changes.emptyFor', { name }) : t('changes.empty')}</p>`}`;
}

/* ---------- 动作 ---------- */
async function replan() {
  const ad = ui.conn.add; if (!ad || ad.step !== 'confirm') return;
  ad.busy = true; ad.plan = null; ad.err = ''; store.emit('ui.conn.add');
  const my = (ad.seq = (ad.seq || 0) + 1);
  try {
    const body = { agent: ad.agent, places: ad.places, ...(ad.agent === 'other' ? { name: ad.name } : {}) };
    const p = await Promise.resolve(store.planAgent(body));
    if (ui.conn.add !== ad || ad.seq !== my) return;
    ad.plan = p;
  } catch (e) { ad.err = e.message || String(e); }
  ad.busy = false; store.emit('ui.conn.add');
}

export function initAgents(s) {
  store = s; st = s.state; ui = st.ui;
  ui.conn.test ??= {};
  const set = (patch) => { Object.assign(ui.conn.add, patch); store.emit('ui.conn.add'); };
  let nameT = 0;
  registerAll({
    'ag-open': () => { ui.conn.add = { step: 'pick', agent: '', places: [], send: 'ask', read: 'off', name: '', plan: null, busy: false, err: '' }; store.emit('ui.conn.add'); if (ui.view !== 'conn') store.setView('conn'); if (!st.AGS) store.reloadAgents?.(); },
    'ag-close': () => { ui.conn.add = null; store.emit('ui.conn.add'); },
    'ag-back': () => set({ step: 'pick', plan: null, err: '' }),
    'ag-pick': ({ d }) => {
      const f = famOf(fromWire(d.id));
      const places = f ? f.places.filter(p => !p.optional).map(p => p.id) : [];
      set({ step: 'confirm', agent: d.id, places, plan: null, send: 'ask', name: '' });
      if (d.id !== 'other') replan();
    },
    'ag-place': ({ d }) => { const ad = ui.conn.add; ad.places = ad.places.includes(d.id) ? ad.places.filter(x => x !== d.id) : [...ad.places, d.id]; replan(); },
    'ag-send': ({ d }) => set({ send: d.v }),
    'ag-name': [({ value }) => { ui.conn.add.name = value; clearTimeout(nameT); nameT = setTimeout(replan, 250); }, 'input'],
    'ag-go': async () => {
      const ad = ui.conn.add; if (!ad?.plan?.ok) return;
      set({ busy: true, err: '' });
      try {
        const r = await Promise.resolve(store.addAgent({ agent: ad.agent, places: ad.places, ...(ad.agent === 'minimax' ? {} : { send: ad.send }), ...(ad.agent === 'other' ? { name: ad.name } : {}) }));
        if (!r || r.ok === false) { set({ busy: false, err: r?.error || t('agents.add.failed') }); return; }
        ui.conn.add = null; store.emit('ui.conn.add');
        const a = fromWire(r.agent), f = famOf(a);
        const bad = (r.results || []).filter(x => !x.ok);
        toast(bad.length ? t('agents.add.partial', { name: f?.name || a, n: bad.length, error: bad[0].error }) : t(live() ? 'agents.add.done' : 'agents.add.doneDemo', { name: f?.name || a }));
        // 添加成功：展开卡片和更多设置，滚过去
        store.toggleConnAg?.(a, true);
        ui.conn.ap = f?.receive === 'text' ? '' : a; store.emit('ui.conn.mp');
        setTimeout(() => document.getElementById(`ag-${a}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      } catch (e) { set({ busy: false, err: e.message || String(e) }); }
    },
    'ag-readd': ({ d }) => after(store.addAgent({ agent: d.id, places: [d.place] }), r => toast(r?.ok === false ? t('agents.add.failedWith', { error: r.error }) : t('agents.add.readded'))),
    'ag-rm': ({ d }) => { ui.conn.rmag = d.id; store.emit('ui.conn.mp'); },
    'ag-rm-ok': ({ d }) => { ui.conn.rmag = ''; after(store.removeAgent({ agent: d.id }), r => toast(r?.ok === false ? t('agents.remove.failed', { error: r.error }) : t(live() ? 'agents.remove.done' : 'agents.remove.doneDemo', { name: famOf(fromWire(d.id))?.name || d.id }))); },
    'ag-test': ({ d }) => {
      ui.conn.test[d.id] = { busy: true }; store.emit('ui.conn.mp');
      Promise.resolve(store.testAgent(d.id)).then(r => { ui.conn.test[d.id] = r || { ok: false, error: t('agents.test.noReply') }; store.emit('ui.conn.mp'); },
        e => { ui.conn.test[d.id] = { ok: false, error: e.message || String(e) }; store.emit('ui.conn.mp'); });
    },
    'ag-pref': ({ d }) => after(store.setAgentPref(d.id, d.k, d.v), () => toast(t(d.k === 'send' ? 'agents.prefs.sendToast' : 'agents.prefs.readToast', { name: famOf(fromWire(d.id))?.name, v: (d.k === 'send' ? SEND : READ).find(x => x[0] === d.v)[1] }))),
    'ag-lead': ({ d }) => after(store.toggleLead(d.a, st.home), r => { if (r && r.ok) toast(t(r.on ? 'agents.prefs.leadToast' : 'agents.prefs.unleadToast', { name: AG[d.a]?.name || d.a })); }),
    'chg-reload': () => { st.CHG = null; store.loadChanges(); },
    'chg-of': ({ d }) => {
      ui.conn.chg = { ...(ui.conn.chg || {}), ag: d.id ? toWire(d.id) : '' }; store.emit('ui.conn.chg');
      if (d.id) { store.toggleConnChg?.(true); store.flush?.(); setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); }
    },
    'chg-open': ({ d }) => {
      const C = (ui.conn.chg = { ...(ui.conn.chg || {}) });
      if (C.open === d.id) { C.open = ''; store.emit('ui.conn.chg'); return; }
      C.open = d.id; C.detail = null; C.cmp = 'after'; store.emit('ui.conn.chg');
      Promise.resolve(store.showChange(d.id)).then(x => { if (ui.conn.chg.open === d.id) { ui.conn.chg.detail = x ? { ...x, id: d.id } : { id: d.id, beforeText: '', afterText: '' }; store.emit('ui.conn.chg'); } },
        e => toast(t('changes.readFailed', { error: e.message })));
    },
    'chg-cmp': ({ d }) => { ui.conn.chg.cmp = d.v; store.emit('ui.conn.chg'); },
    'chg-ask': ({ d }) => { ui.conn.chg = { ...(ui.conn.chg || {}), ask: d.id }; store.emit('ui.conn.chg'); },
    'chg-restore': ({ d }) => {
      ui.conn.chg.ask = ''; store.emit('ui.conn.chg');
      after(store.restoreChange(d.id, d.force === '1'), r => toast(r?.ok === false ? t('changes.restoreFailed', { error: r.error }) : r?.note || t('changes.restoredToast')));
    },
    'goto-changes': () => { store.setView('conn'); store.toggleConnChg?.(true); store.flush?.(); setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); },
  });
}
