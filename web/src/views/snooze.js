// “暂时不用”：选多久、写原因的弹窗，停用中的小标签，和点名派给停用中的 agent 时问一句“这次照派吗”。
// 接入页、指挥台右栏、分派规则都用这里的按钮；判断在 core/snooze.js。用浏览器自带的 <dialog>：焦点留在里面，Esc 只关它自己。
import { html, raw, bool } from '../html.js';
import { t, tk, lazy } from '../i18n.js';
import { icon } from '../icons.js';
import { AG, agentName } from '../core/labels.js';
import { targets } from '../core/route.js';
import { agOf } from '../core/names.js';
import { snoozeOf, snoozeText, nextExpiry, DURATIONS, REASON_MAX } from '../core/snooze.js';
import { registerAll, guard } from '../actions.js';
import { patch } from '../dom.js';
import { g } from './parts.js';
import { toast, after } from './toast.js';

let store, st;
const LABEL = lazy({ hour: tk('snooze.for.hour'), today: tk('snooze.for.today'), manual: tk('snooze.for.manual') });
const name = a => AG[a]?.name || agentName(a);
const joined = list => list.map(name).join(t('common.listSep'));
// 能接活的才谈得上暂时不用；正停用着的始终给恢复入口
const receivers = st => [...new Set(targets(st).map(agOf))];
export const canSnooze = (st, a) => receivers(st).includes(a) || !!snoozeOf(st, a);

export const snoozeTag = (st, a) => {
  const s = snoozeOf(st, a);
  return s ? html`<span class="chip2 pz" data-tip="${t('snooze.tip')}">${icon('pause')}<span>${t('snooze.on', { detail: snoozeText(s) })}</span></span>` : '';
};
export const snoozeBtn = (st, a, cls = 'ghost sm') => !canSnooze(st, a) ? '' : snoozeOf(st, a)
  ? html`<button class="${cls}" type="button" data-action="snooze-end" data-id="${a}" aria-label="${t('snooze.endAria', { name: name(a) })}">${icon('play')}${t('snooze.end')}</button>`
  : html`<button class="${cls}" type="button" data-action="snooze-open" data-id="${a}" data-tip="${t('snooze.tip')}">${icon('pause')}${t('snooze.open')}</button>`;

/* ---------- 弹窗 ---------- */
function dialog(cls, label) {
  const el = document.createElement('dialog');
  el.className = `dlg ${cls}`; el.setAttribute('aria-label', label);
  // Esc 到此为止，不再去收刘海、关别的浮层
  el.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });
  el.addEventListener('click', e => { if (e.target === el) el.close(); });
  el.addEventListener('close', () => el.remove());
  document.body.append(el);
  return el;
}
let draft = null;
function draw() {
  const { el, a, list, duration } = draft;
  patch(el, html`<div class="dlg-in">
    <h2>${t('snooze.title')}</h2>
    ${list.length > 1 ? html`<label class="dlg-row"><span>${t('snooze.who')}</span><select class="field2" data-action="snooze-who">${list.map(x => html`<option value="${x}" ${x === a ? raw('selected') : ''}>${name(x)}</option>`)}</select></label>`
      : html`<p class="dlg-who">${g(a)}<b>${name(a)}</b></p>`}
    <div class="dlg-row"><span>${t('snooze.long')}</span><span class="seg" role="group" aria-label="${t('snooze.long')}">${DURATIONS.map(d => html`<button type="button" data-action="snooze-for" data-v="${d}" aria-pressed="${bool(d === duration)}">${LABEL[d]}</button>`)}</span></div>
    <label class="dlg-row"><span>${t('snooze.reason')}</span><input class="field2" id="snooze-reason" maxlength="${REASON_MAX}" value="${draft.reason}" data-action="snooze-reason" placeholder="${t('snooze.reasonPh')}" autocomplete="off"></label>
    <p class="mut">${t('snooze.note')}</p>
    <div class="dlg-foot"><button class="ghost" type="button" data-action="snooze-cancel">${t('common.cancel')}</button><button class="btn" type="button" data-action="snooze-save">${t('snooze.open')}</button></div>
  </div>`);
}
function openSnooze(a) {
  const list = a ? [a] : receivers(st).filter(x => !snoozeOf(st, x));
  if (!list.length) return toast(t('snooze.none'));
  draft?.el.close();
  draft = { el: dialog('snooze-dlg', t('snooze.title')), a: list[0], list, duration: 'hour', reason: '' };
  draw();
  draft.el.showModal();
}

// 点名派给停用中的：问用户这一次照不照派。没有停用中的直接算可以。回 true / false
export function askSnoozed(st, agents) {
  const now = Date.now();
  const list = [...new Set(agents)].map(a => [a, snoozeOf(st, a, now)]).filter(([, rest]) => rest);
  if (!list.length) return Promise.resolve(true);
  const title = t('snooze.ask.title', { names: joined(list.map(([a]) => a)) });
  const el = dialog('snooze-ask', title);
  patch(el, html`<div class="dlg-in">
    <h2>${title}</h2>
    ${list.map(([a, rest]) => html`<p class="dlg-who">${g(a)}<b>${name(a)}</b><span class="mut">${snoozeText(rest, now)}</span></p>`)}
    <p class="mut">${t('snooze.ask.note')}</p>
    <div class="dlg-foot"><button class="ghost" type="button" value="">${t('common.cancel')}</button><button class="btn" type="button" value="once">${t('snooze.ask.once')}</button></div>
  </div>`);
  return new Promise(done => {
    el.addEventListener('click', e => {
      const button = e.target.closest('button');
      if (button && e.isTrusted) el.close(button.value);
    });
    el.addEventListener('close', () => done(el.returnValue === 'once'));
    el.showModal();
  });
}
export const anySnoozed = (st, agents) => agents.some(a => snoozeOf(st, a));

/* ---------- 分派规则页顶上那一行：现在停用着谁 ---------- */
export const snoozeBar = st => {
  const on = Object.keys(AG).filter(a => snoozeOf(st, a));
  return html`<div class="snooze-bar" data-part="snooze">${on.map(a => html`<span class="snooze-one">${g(a, 'sm')}<b>${name(a)}</b>${snoozeTag(st, a)}${snoozeBtn(st, a)}</span>`)}</div>`;
};

export function initSnooze(s) {
  store = s; st = s.state;
  // 停用、恢复、到期都会改变“谁能接活”：规则、设备、指挥台一起重画。到期只看时钟，不写设置
  let sig = '', timer = 0;
  const watch = () => {
    clearTimeout(timer);
    const now = Date.now(), at = nextExpiry(st, now);
    const cur = JSON.stringify(Object.keys(st.SRV?.snooze || {}).sort().map(k => [k, snoozeOf(st, k, now)]));
    if (cur !== sig) { sig = cur; store.emit('RULES', 'DEV'); }
    // setTimeout 最长约 24.8 天，超过的到时再排一次
    if (Number.isFinite(at)) { timer = setTimeout(watch, Math.min(at - now + 50, 2 ** 31 - 1)); timer.unref?.(); }
  };
  store.on(['SRV'], watch);
  watch();
  // 合盖睡眠时定时器会停，回到前台再看一次
  document.addEventListener('visibilitychange', () => { if (!document.hidden) watch(); });

  registerAll({
    'snooze-open': ({ d }) => openSnooze(d.id),
    'snooze-end': guard(({ d }) => after(store.snooze(d.id, ''), () => toast(t('snooze.ended', { name: name(d.id) })))),
    'snooze-who': [({ value }) => { draft.a = value; }, 'change'],
    'snooze-for': ({ d }) => { draft.duration = d.v; draw(); },
    'snooze-reason': [({ value }) => { draft.reason = value; }, 'input'],
    'snooze-cancel': () => draft?.el.close(),
    'snooze-save': guard(() => {
      const { a, duration, reason, el } = draft;
      return after(store.snooze(a, duration, reason), () => { el.close(); toast(t('snooze.started', { name: name(a) }), { label: t('snooze.end'), run: () => after(store.snooze(a, '')) }); });
    }, 'snooze-save'),
  });
}
