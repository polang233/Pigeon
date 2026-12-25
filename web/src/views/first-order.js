// 真实首单只能从用户选的指挥发起。演示模式只在内存里模拟往返。
import { html, raw } from '../html.js';
import { t } from '../i18n.js';
import { brand, icon } from '../icons.js';
import { AG } from '../core/labels.js';
import { GROK_ACP_PLACE, acpEnabled, acpSetupPlace } from '../core/names.js';
import { checkRoute } from '../core/setup.js';
import { toWire } from '../backend/adapt.js';
import { whenZh } from '../core/time.js';
import { cmdBox } from './parts.js';

const name = id => AG[id]?.name || id;
const label = (id, place) => id === 'copilot:cli-mcp' || id === 'copilot' && place === 'cli-mcp' ? 'Copilot CLI' :
  id === 'copilot' && place === 'config' ? 'Copilot · VS Code' : id === 'claude:desktop' || (id === 'claude' && place === 'desktop') ? t('check.desktop') : name(id);
const select = (ids, current, action, aria, place) => html`<span class="check-person">
  ${brand(current.split(':')[0])}${ids.length < 2 ? html`<b>${label(current, place)}</b>` :
    html`<select class="pick" data-action="${action}" aria-label="${aria}">${ids.map(id =>
      html`<option value="${id}" ${id === current ? raw('selected') : ''}>${label(id, id === current ? place : action === 'check-lead' ? 'config' : '')}</option>`)}</select>`}
</span>`;

export const addForCheck = (setup = 'lead') => html`<button class="ghost sm" type="button" data-action="ag-open" data-setup="${setup}">${icon('plus')}${t('conn.agents.add')}</button>`;

// 检测到入口和已加入清单是两件事。迁移时加入的 Codex 可能还没有 MCP 配置。
export function setupChoices(st, lead = true) {
  const quick = [], selected = !lead && st.SETUP ? checkRoute(st).lead : '';
  for (const f of st.AGS?.list || []) {
    const c = (st.CONN?.[st.home] || []).find(x => x.a === f.a);
    const acp = acpSetupPlace(f);
    if (c && !c.on) continue;
    if (!lead && f.a === 'claude' && f.claudeCode?.available && !f.claudeCode.enabled && selected !== f.a) {
      quick.push({ a: f.a, id: f.id, place: 'cli' });
    } else if (!lead && acp && f.a !== selected
        && !(acp === GROK_ACP_PLACE ? f.grokAcp?.enabled : acpEnabled(f))) {
      quick.push({ a: f.a, id: f.id, place: acp });
    } else if (lead && (f.added || f.detected) && !c?.how?.includes('mcp')) {
      const cli = f.id === 'copilot' && f.places.some(p => p.id === 'cli-mcp' && p.st?.detected)
        && !f.places.some(p => p.id === 'config' && p.st?.detected);
      const place = f.places.find(p => p.id === (cli ? 'cli-mcp' : 'config') && p.kind !== 'manual' && !p.st?.error &&
        (!p.st?.present || (p.st.ours && p.st.identity && p.st.old && !p.st.disabled)));
      if (place) quick.push({ a: f.a, id: f.id, place: place.id });
    }
  }
  return quick;
}

export function setupLinks(st, lead = true) {
  return setupChoices(st, lead).map(({ a, id, place }) => html`<button class="ghost sm check-link" type="button" data-action="ag-setup" data-id="${id}" data-place="${place}">
    ${brand(a)}${t(lead ? 'check.connect' : place === 'cli' ? 'agents.claude.enable' : 'check.enable', { name: name(a) })}</button>`);
}

// 已经添加、却还不能接活的几家：说清缺什么，给出能照抄的命令
export const blockedHTML = list => list.map(b => html`<div class="check-blocked">
  <span class="check-person">${brand(b.a)}<b>${name(b.a)}</b></span>
  <small class="warn">${b.error || (b.app ? t('check.agyApp') : t('check.noCli', { bin: b.bin }))}</small>
  ${b.cmd ? cmdBox(b.cmd) : ''}
</div>`);

export function receiverRow(st, r, state, recheck = '') {
  const grok = r.agent === 'cursor' && st.AGS?.list.find(f => f.a === 'cursor')?.grokAcp?.enabled;
  const pair = html`<div class="check-pair">
    <span class="access-end"><small class="mut">${t('stage.leader')}</small>${r.lead ? select(r.leads, r.key, 'check-lead', t('check.lead'), r.place) : html`<span class="mut">${t('check.noLead')}</span>`}</span>
    <span class="mut" aria-hidden="true">→</span>
    <span class="access-end"><small class="mut">${t('access.receiver')}</small>${r.agent ? select(r.receivers, r.agent, 'check-agent', t('check.receiver')) : html`<span class="mut">${t('check.noAgent')}</span>`}</span>
  </div>`;
  return { body: html`${pair}${r.agent === 'claude' || grok ? html`<small class="mut">${t(grok ? 'agents.acp.scope' : 'agents.claude.scope')}</small>` : ''}${state === 'ok' ? '' : html`${r.blocked.length ? blockedHTML(r.blocked) : html`<small class="mut">${t(state === 'login' ? 'check.login' : 'check.add')}</small>`}
    <div class="check-links">${setupLinks(st, false)}${r.blocked.length ? recheck : ''}</div>`}`, act: addForCheck('receiver') };
}

// 包含空格及单引号的应用路径也能复制到 shell 使用。
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
export function checkPrompt(setup, route) {
  const { lead, place, agent } = route, cli = lead === 'claude' && place !== 'desktop';
  const script = setup.pigeonScript;
  const command = script ? 'node ' + shellQuote(script) : 'pigeon';
  return t(cli ? 'check.prompt.cli' : 'check.prompt.mcp',
    { command, lead: toWire(lead), agent: agent === 'dsh' ? 'dsh' : toWire(agent) }) +
    (lead === 'copilot' ? ' ' + t('check.copilotPlace', { place, name: label(lead,place) }) : '');
}

export function verifyRow(st, state) {
  const { route: r, steps } = state, { lead, place, check: c, agent } = r;
  const name = label(lead, place), cli = lead === 'claude' && place !== 'desktop';
  const act = c.id ? html`<button class="ghost sm" type="button" data-action="open-task" data-id="${c.id}">${t('check.task')}</button>` : '';
  if (st.mode === 'demo' && c.state === 'verified') return {
    desc: t('access.demoPassed', { lead: name, agent: label(agent) }),
    act: html`<button class="ghost sm" type="button" data-action="access-verify">${t('access.replay')}</button>`,
  };
  if (c.state === 'verified') return { desc: t('check.passed', { lead: name, agent: label(agent), at: whenZh(c.at) }), act,
    body: html`<details class="check-again"><summary>${t('check.again')}</summary>
      <small class="mut">${t('check.retryCost')}</small>
      <div class="cmdlist">${cmdBox(checkPrompt(st.SETUP, r))}</div>
    </details>` };
  if (steps.some(s => !s.ok && s.id !== 'verify')) return { desc: t('conn.setup.tryWait') };
  if (st.mode === 'demo' && !c.id) return {
    desc: t('access.demoCheck'),
    act: html`<button class="btn sm" type="button" data-action="access-verify">${t('access.simulate')}</button>`,
  };
  const before = !c.id, failed = ['failed', 'mismatch'].includes(c.state), returned = c.state === 'returned';
  const progress = [
    ['identity', !before],
    ['sent', ['flying', 'delivered', 'returned', 'mismatch'].includes(c.state)],
    ['reply', returned || c.state === 'mismatch'],
    ['read', c.state === 'mismatch'],
  ];
  const status = c.paused ? 'paused' : c.state;
  const desc = before ? t(cli ? 'check.plugin' : r.handshake ? 'check.seen' : 'check.unseen', { name })
    : t(`check.state.${status}`, { name, id: c.id });
  const start = before || failed;
  return { desc, act, body: html`<div class="check-content">
    ${before ? '' : html`<ol class="check-progress" aria-live="polite">${progress.map(([key, done]) =>
      html`<li class="${done ? 'done' : ''}">${done ? icon('check') : html`<i></i>`}${t(`check.step.${key}`)}</li>`)}</ol>`}
    ${failed && c.error ? html`<small class="warn">${c.error}</small>` : ''}
    ${start ? html`<small>${t('check.paste', { name })}</small><div class="cmdlist">${cmdBox(checkPrompt(st.SETUP, r))}</div>
      <small class="mut">${t(st.mode === 'demo' ? 'check.demo' : 'check.cost')}</small>` : ''}
    ${returned ? html`<div class="cmdlist">${cmdBox(t(c.via === 'cli' ? 'check.resume.cli' : 'check.resume.mcp', { id: c.id }))}</div>
      <details class="check-again"><summary>${t('check.reconnect')}</summary>
        <small class="mut">${t('check.retryCost')}</small>
        <div class="cmdlist">${cmdBox(checkPrompt(st.SETUP, r))}</div>
      </details>` : ''}
  </div>` };
}
