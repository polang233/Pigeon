// 设置 → Magpie。开关走现有的 srv-sw，演示后端只改页面内存。
import { html, bool } from '../html.js';
import { t } from '../i18n.js';
import { registerAll, guard } from '../actions.js';
import { magpieEnabled } from '../core/quota.js';
import { refreshAgyQuota } from '../data/magpie.js';
import { toast } from './toast.js';

const stat = (label, value) => html`<div><dt>${label}</dt><dd>${value ?? '—'}</dd></div>`;

export function integrationsHTML(st) {
  const mp = st.MPQ, enabled = magpieEnabled(st.SRV), demo = st.mode !== 'live';
  const unknown = st.magpieReady === false;
  const checking = st.magpieChecking || (mp.state === 'wait' && !unknown);
  const status = unknown ? 'settings' : !enabled ? 'disabled' : checking ? 'wait'
    : demo && st.DEMO?.fresh ? 'empty' : mp.state;
  const models = st.MAGPIE.modelCount, groups = st.MAGPIE.groups.length;
  const details = enabled && !unknown && (mp.state === 'live' || mp.state === 'demo' || (mp.state === 'off' && (mp.ver || models != null)));
  return html`<section class="setsec integrations">
    <h2>${t('integrations.title')}</h2>
    <div class="panel">
      <div class="srow">
        <div class="sl"><b>${t('integrations.read')}</b><small>${t(demo ? 'integrations.demo' : 'integrations.readonly')}</small></div>
        ${unknown ? html`<button class="sw unknown" type="button" disabled aria-label="${t('integrations.status.settings')}"></button>`
          : html`<button class="sw" type="button" role="switch" aria-checked="${bool(enabled)}" aria-label="${t('integrations.read')}"
          data-action="srv-sw" data-path="integrations.magpie.enabled"></button>`}
      </div>
      <div class="srow">
        <div class="sl" role="status" data-status="${status}">
          <b>${t(`integrations.status.${status}`)}</b>
          ${details && mp.at ? html`<small>${t('integrations.time', { at: mp.at })}</small>` : ''}
        </div>
        ${(enabled || unknown) ? html`<button type="button" class="ghost sm" data-action="refresh-magpie" ${checking ? 'disabled' : ''}>
          ${t(unknown ? 'common.retry' : demo ? 'integrations.example' : 'integrations.check')}
        </button>` : ''}
      </div>
      ${!demo && enabled && !unknown ? html`<div class="srow">
        <div class="sl"><b>${t('integrations.textAdvisor')}</b><small>${t(st.SRV?.advisor?.enabled === true && st.SRV?.advisor?.magpie === true ?
          'integrations.textOn' : 'integrations.textOff')}</small></div>
        ${st.SRV?.advisor?.magpie === true ? html`<button type="button" class="ghost sm" data-action="disable-magpie-advisor">${t('integrations.textDisable')}</button>`:''}
      </div>`:''}
      ${details ? html`<dl class="mp-stats">
        ${stat(t('integrations.version'), mp.ver || null)}
        ${stat(t('integrations.cards'), mp.state === 'off' ? null : mp.cards)}
        ${stat(t('integrations.models'), models)}
        ${stat(t('integrations.groups'), models == null ? null : groups)}
      </dl>` : ''}
    </div>
  </section>`;
}

export function initIntegrations(store) {
  registerAll({
    'disable-magpie-advisor': guard(async () => {
      try { await store.setServer(['advisor','magpie'],false); }
      catch { toast(t('assistant.failed')); }
    }),
    'open-integrations': () => {
      store.hud('idle');
      store.set('ui.set.cat', 'integrations');
      store.setView('settings');
    },
    // 正在检查时再点会中断重来，直接忽略
    'refresh-magpie': () => { if (!store.state.magpieChecking) store.emit('refresh-magpie'); },
    'refresh-agy-quota': () => {
      if (store.state.mode !== 'live') toast(t('integrations.agy.demo'));
      return refreshAgyQuota(store);
    },
  });
}
