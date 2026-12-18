// 频道输入区的收件人行。原生选择框保留键盘搜索，滑块用档位序号，不假定每个模型都有相同的档位。
import { html, raw } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { TH, isAcp } from '../core/labels.js';
import { shortDev } from '../core/names.js';
import { channelOrder, mentionsOf, targetsOf } from '../core/channels.js';
import { g } from './parts.js';

export const recipientId = m => JSON.stringify([m.k, m.session || '']);

// 首次改默认指挥的参数时把它固定到草稿中，换目标时丢弃原目标的临时参数。
export function editRecipient(st, c, picks, i, action, value) {
  const next = targetsOf(st, c, picks).slice();
  if (action === 'chan-agent') {
    const m = mentionsOf(st, c).find(x => recipientId(x) === value);
    if (!m || next.some((x, j) => j !== i && recipientId(x) === value)) return null;
    next[i] = { ...m, picked: true };
    return next;
  }
  const target = next[i], choice = target && channelOrder(st, target);
  if (!choice) return null;
  let order;
  if (action === 'chan-effort') {
    order = { ...target.order, model: choice.model, effort: choice.steps[+value] };
  } else if (action === 'chan-custom') {
    order = { custom: true, model: value };
  } else if (action === 'chan-model' && value === 'custom') {
    order = { custom: true, model: '' };
  } else if (action === 'chan-model' && value) {
    order = { model: value.slice(2) };
  }
  next[i] = { ...target, picked: true, order };
  return next;
}

const selected = on => on ? raw('selected') : '';
const disabled = on => on ? raw('disabled') : '';
const effortName = e => TH[e]?.[0] || t(e === 'none' ? 'conn.effort.none' : e === 'minimal' ? 'conn.effort.minimal' : 'conn.auto');

function modelHTML(st, m, i, locked) {
  const choice = channelOrder(st, m);
  if (!choice) return '';
  const { models, model, effort, steps } = choice;
  const name = m.dev === st.home ? m.label : [m.label, shortDev(st, m.dev, true)].join(' · ');
  const label = t('chan.order.model', { name });
  const picker = m.order?.custom ? html`<span class="co-custom">
    <input id="co-custom-${i}" data-action="chan-custom" data-i="${i}" value="${m.order.model}" maxlength="101" autocomplete="off" spellcheck="false" placeholder="${t('chan.order.custom')}" aria-label="${label}" ${disabled(locked)}>
    <button type="button" class="px" data-action="chan-reset" data-i="${i}" aria-label="${t('common.restoreDefault')}" ${disabled(locked)}>${icon('x')}</button></span>`
    : html`<select id="co-model-${i}" data-action="chan-model" data-i="${i}" aria-label="${label}" data-tip="${m.dev !== st.home ? t('chan.order.remote') : label}" ${disabled(locked)}>
      <option value="" ${selected(!model)}>${t('conn.dev.defaultModel')}</option>
      ${[...models].map(([id, text]) => html`<option value="m:${id}" ${selected(model === id)}>${text}</option>`)}
      <option value="custom">${t('compose.customModel')}…</option>
    </select>`;
  if (steps.length < 2) return picker;
  const value = steps.indexOf(effort), text = effortName(effort), title = t('chan.order.effort', { name });
  return html`${picker}<label class="co-effort" data-tip="${title}">
    <span class="co-caption">${t('compose.effort')}</span>
    <span class="co-track"><input type="range" id="co-effort-${i}" data-action="chan-effort" data-i="${i}" min="0" max="${steps.length - 1}" step="1" value="${value}" aria-label="${title}" aria-valuetext="${text}" ${disabled(locked)}>
      <span class="co-ticks" aria-hidden="true">${steps.map(step => html`<i title="${effortName(step)}"></i>`)}</span></span>
    <span>${text}</span></label>`;
}

export function recipientsHTML(st, c, picks, locked) {
  const list = mentionsOf(st, c), targets = targetsOf(st, c, picks);
  const fresh = list.filter(x => x.fresh), existing = list.filter(x => !x.fresh);
  const used = new Set(targets.map(recipientId));
  const name = (m, compact = false) => {
    const once = m.agent === 'minimax' || m.agent === 'claude';
    const hint = compact && once ? t('chan.order.text') : m.agent === 'minimax' ? t('chan.singleText') : m.sub;
    return [m.label, m.dev !== st.home ? shortDev(st, m.dev, true) : '', hint].filter(Boolean).join(' · ');
  };
  const row = (m, i) => {
    const id = m && recipientId(m), explicit = picks.length > 0;
    const available = id && list.some(x => recipientId(x) === id);
    const tip = !m ? t('chan.order.agent') : !available ? t('chan.pick.unavailable')
      : isAcp(m.agent) ? t('agents.acp.scope') : m.session ? t('chan.order.resume') : name(m);
    const freshTarget = available && m.session && fresh.find(x => x.k === m.k && channelOrder(st, x) && !used.has(recipientId(x)));
    const option = x => {
      const key = recipientId(x), active = id === key;
      const label = active && !explicit ? t('chan.boss.named', { name: name(x, true) }) : name(x, true);
      return html`<option value="${key}" ${selected(active)} ${disabled(!active && used.has(key))}>${label}</option>`;
    };
    return html`<div class="co-row" id="co-row-${i}">
      <span class="co-to" data-tip="${tip}">${m ? g(m.agent, 'sm') : icon('at')}
        <select id="co-agent-${i}" data-action="chan-agent" data-i="${i}" aria-label="${t('chan.order.agent')}" ${disabled(locked || !list.length)}>
          ${available ? '' : html`<option value="" selected disabled>${m && explicit ? [m.label, t('chan.pick.unavailable')].join(' · ') : list.length ? t('chan.order.agent') : t('chan.order.empty')}</option>`}
          ${fresh.length ? html`<optgroup label="${t('compose.newSession')}">${fresh.map(option)}</optgroup>` : ''}
          ${existing.length ? html`<optgroup label="${t('chan.mention.existing')}">${existing.map(option)}</optgroup>` : ''}
        </select>
        ${explicit ? html`<button type="button" class="px" data-action="chan-unpick" data-i="${i}" aria-label="${t('chan.pick.remove', { name: m.label })}" ${disabled(locked)}>${icon('x')}</button>` : ''}
      </span>
      ${m?.uncertain ? html`<span class="co-uncertain" role="status">${t('chan.order.unknown')}
        <button type="button" class="linkbtn" data-action="chan-checked" data-i="${i}" ${disabled(locked)}>${t('chan.order.checked')}</button>
      </span>` : freshTarget ? html`<button type="button" class="co-new-model" data-action="chan-fresh-model" data-i="${i}"
        data-value="${recipientId(freshTarget)}" data-tip="${t('chan.order.resume')}" ${disabled(locked)}>${icon('plus')}${t('chan.order.chooseModel')}</button>`
        : available ? modelHTML(st, m, i, locked) : ''}
    </div>`;
  };
  return html`<div class="co-rows">${targets.length ? targets.map(row) : row(null, 0)}</div>`;
}
