// 频道输入区的收件人行。原生选择框保留键盘搜索，滑块用档位序号，不假定每个模型都有相同的档位。
import { html, raw } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { TH, ACCESS, ACCESS_TIP, isAcp } from '../core/labels.js';
import { shortDev } from '../core/names.js';
import { accessOf, destination, pinRecipient, recipientIssue, sameSession } from '../core/destination.js';
import { channelOrder, mentionsOf, targetsOf, recipientId } from '../core/channels.js';
import { g } from './parts.js';
import { snoozeTag } from './snooze.js';

export { recipientId };

// 首次改默认指挥的参数时把它固定到草稿中，换目标时丢弃原目标的临时参数。
export function editRecipient(st, c, picks, i, action, value) {
  const next = targetsOf(st, c, picks).slice();
  if (action === 'chan-agent') {
    const m = mentionsOf(st, c).find(x => recipientId(x) === value);
    if (!m || next.some((x, j) => j !== i && recipientId(x) === value)) return null;
    next[i] = { ...pinRecipient(st, c, m), picked: true };
    return next;
  }
  const target = next[i];
  if (action === 'chan-destination') {
    if (!target || target.uncertain || !destination(st, c, target)?.choices.some(x => x.id === value)) return null;
    // 可改是针对那一个目录点的，换目录后回到只读
    const { access, ...rest } = target;
    const changed = { ...rest, picked:true, destinationId:value };
    if (next.some((x,j) => j !== i && recipientId(x) === recipientId(changed))) return null;
    next[i] = changed;
    return next;
  }
  if (action === 'chan-access') {
    if (target?.agent !== 'claude' || st.DEV?.[target.dev]?.link === 'ssh' || !['read', 'edit', 'text'].includes(value) || (value === 'text' && !target.fresh)) return null;
    const { access, destinationId, ...rest } = target;
    // 只发文字不带目录。选回项目时重新核对当前唯一的目录，多个目录照旧要再选一次
    const kept = value === 'text' ? '' : access === 'text' ? undefined : destinationId;
    const changed = { ...rest, picked:true, access:value, ...(kept !== undefined ? { destinationId:kept } : {}) };
    next[i] = pinRecipient(st, c, changed);
    return next;
  }
  const choice = target && channelOrder(st, target);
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
  next[i] = { ...pinRecipient(st, c, target), picked: true, order };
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

function destinationHTML(st, c, m, i, locked, used) {
  if (!m || m.uncertain) return '';
  const route = destination(st, c, m), issue = recipientIssue(st, c, m);
  if (!route && !issue) return '';
  const choices = route?.choices || [], pick = route?.selected;
  // 只有一个本机目录时，频道标题已经显示它。远程始终把目标项目摆在收件人旁边。
  if (!issue && choices.length === 1 && m.dev === st.home) return '';
  const label = t('chan.destination.label', { name:m.label });
  if (issue && (!choices.length || !route?.issue)) return html`<span class="co-route-issue" role="status">${t(issue)}</span>`;
  return html`<label class="co-route ${issue ? 'needs-choice' : ''}" data-tip="${pick?.label || t(issue)}">
    ${icon('folder')}<select id="co-destination-${i}" data-action="chan-destination" data-i="${i}" aria-label="${label}"
      aria-invalid="${!!issue}" ${disabled(locked)}>
      ${!pick ? html`<option value="" selected disabled>${t(issue)}</option>` : ''}
      ${choices.map(x => html`<option value="${x.id}" ${selected(x === pick)} ${disabled(x !== pick && used.has(recipientId({ ...m, destinationId:x.id })))}>${x.label}</option>`)}
    </select></label>`;
}

// Claude Code 这次能做什么。频道没有本机目录时只能发文字，不显示选择。
function accessHTML(st, c, m, i, locked) {
  const now = accessOf(st, c, m);
  if (!now || st.DEV?.[m.dev]?.link === 'ssh' || (now === 'text' && m.access !== 'text')) return '';
  const label = t('chan.access.label', { name:m.label });
  return html`<select id="co-access-${i}" class="${now === 'edit' ? 'can-edit' : ''}" data-action="chan-access" data-i="${i}" aria-label="${label}" data-tip="${ACCESS_TIP[now]}" ${disabled(locked)}>
    ${(m.fresh ? ['read', 'edit', 'text'] : ['read', 'edit']).map(x => html`<option value="${x}" ${selected(x === now)}>${ACCESS[x]}</option>`)}</select>`;
}

export function recipientsHTML(st, c, picks, locked) {
  const list = mentionsOf(st, c), targets = targetsOf(st, c, picks);
  const fresh = list.filter(x => x.fresh), existing = list.filter(x => !x.fresh);
  const used = new Set(targets.map(recipientId));
  const name = (m, compact = false) => {
    const once = m.agent === 'minimax' || (m.agent === 'claude' && !m.acpResume && accessOf(st, c, m) === 'text');
    const hint = compact && once ? t('chan.order.text') : m.agent === 'minimax' ? t('chan.singleText') : m.sub;
    const path = !m.acpResume && m.session && (c.paths || []).filter(x => x.dev === m.dev).length > 1 && sameSession(st, m)?.cwd;
    return [m.label, m.dev !== st.home ? shortDev(st, m.dev, true) : '', path, hint].filter(Boolean).join(' · ');
  };
  const row = (m, i) => {
    const id = m && recipientId(m), explicit = picks.length > 0;
    // 收件人下拉框只选 Agent / 会话，具体项目在相邻的目录选择器中单独确认。
    const matches = x => !!m && (m.fresh && x.fresh ? x.k === m.k
      : recipientId(x) === id && (!m.acpResume || x.cwd === m.cwd));
    const available = id && list.some(matches);
    const tip = !m ? t('chan.order.agent') : !available ? t('chan.pick.unavailable')
      : m.agent === 'opencode' && st.mode === 'live' ? name(m)
      : isAcp(m.agent) ? t('agents.acp.scope') : m.session ? t('chan.order.resume') : name(m);
    const freshTarget = available && m.session && fresh.find(x => x.k === m.k && channelOrder(st, x) && !used.has(recipientId(x)));
    const option = x => {
      const key = recipientId(x), active = available && matches(x);
      const label = active && !explicit ? t('chan.boss.named', { name: name(x, true) }) : name(x, true);
      return html`<option value="${key}" ${selected(active)} ${disabled(!active && used.has(key))}>${label}</option>`;
    };
    return html`<div class="co-row" id="co-row-${i}">
      <span class="co-to" data-tip="${tip}">${m ? g(m.agent, 'sm') : icon('at')}
        <select id="co-agent-${i}" data-action="chan-agent" data-i="${i}" aria-label="${t('chan.order.agent')}" ${disabled(locked || !list.length)}>
          ${available ? '' : html`<option value="" selected disabled>${m && explicit ? [m.label, m.acpResume && m.sub, t('chan.pick.unavailable')].filter(Boolean).join(' · ') : list.length ? t('chan.order.agent') : t('chan.order.empty')}</option>`}
          ${fresh.length ? html`<optgroup label="${t('compose.newSession')}">${fresh.map(option)}</optgroup>` : ''}
          ${existing.length ? html`<optgroup label="${t('chan.mention.existing')}">${existing.map(option)}</optgroup>` : ''}
        </select>
        ${explicit ? html`<button type="button" class="px" data-action="chan-unpick" data-i="${i}" aria-label="${t('chan.pick.remove', { name: m.label })}" ${disabled(locked)}>${icon('x')}</button>` : ''}
      </span>
      ${m ? snoozeTag(st, m.agent) : ''}
      ${available || m?.acpResume ? destinationHTML(st, c, m, i, locked, used) : ''}
      ${available && !m.uncertain ? accessHTML(st, c, m, i, locked) : ''}
      ${m?.uncertain ? html`<span class="co-uncertain" role="status">${t('chan.order.unknown')}
        <button type="button" class="linkbtn" data-action="chan-checked" data-i="${i}" ${disabled(locked)}>${t('chan.order.checked')}</button>
      </span>` : freshTarget ? html`<button type="button" class="co-new-model" data-action="chan-fresh-model" data-i="${i}"
        data-value="${recipientId(freshTarget)}" data-tip="${t('chan.order.resume')}" ${disabled(locked)}>${icon('plus')}${t('chan.order.chooseModel')}</button>`
        : available ? modelHTML(st, m, i, locked) : ''}
    </div>`;
  };
  return html`<div class="co-rows">${targets.length ? targets.map(row) : row(null, 0)}</div>`;
}
