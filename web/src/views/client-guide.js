// 仅在接入详情中预览首单用到的工具。配置、入口自测和历史握手都不能证明客户端批准过调用。
import { html, raw } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { register } from '../actions.js';
import { mcpPresent } from '../backend/adapt.js';

// 对应 first-order.js 的 checkPrompt 和回信已到时的 check.resume.mcp。
const tools = ['pigeon_whoami', 'pigeon_verify', 'pigeon_wait', 'pigeon_read'];
const selected = root => tools.filter(name => root?.querySelector(`input[value="${name}"]`)?.checked);
const preview = (client, names) => names.length
  ? names.map(name => client === 'antigravity' ? `mcp(pigeon/${name})` : name).join('\n')
  : t('clientGuide.empty');

register('client-guide-preview', ({ el }) => {
  const root = el.closest('[data-client-guide]');
  root.querySelector('output').textContent = preview(root.dataset.clientGuide, selected(root));
}, 'change');

function picker(client, names) {
  return html`<fieldset style="min-inline-size:0;border:0;margin:0;padding:0">
    <legend style="padding:0"><b>${t('clientGuide.pick')}</b></legend>
    <p class="mut">${t('clientGuide.preview')}</p>
    ${tools.map(name => html`<label style="display:flex;align-items:baseline;gap:6px;min-height:30px;padding-block:4px;cursor:pointer">
      <input type="checkbox" data-action="client-guide-preview" value="${name}" id="guide-${client}-${name}"
        autocomplete="off" ${names.includes(name) ? raw('checked') : ''}>
      <span><code class="mono">${name}</code> · ${t(`clientGuide.${name}`)}</span>
    </label>`)}
    <output class="mono" aria-live="polite" aria-label="${t('clientGuide.selected')}"
      style="display:block;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;padding:6px 8px;background:var(--card);border-radius:6px">${preview(client, names)}</output>
  </fieldset>`;
}

function checkSteps(client, names, live) {
  const recheck = live ? t('clientGuide.recheck', {
    setup: t('conn.setup.title'), recheck: t('conn.setup.recheck'), verify: t('check.title'),
  }) : t('check.demo');
  return html`<li><b>${t('clientGuide.unknown')}</b>
      <p>${t(client === 'gemini' ? 'clientGuide.gemini' : 'clientGuide.agy')}</p></li>
    <li>${picker(client, names)}
      <p>${t(client === 'gemini' ? 'clientGuide.prompt' : 'clientGuide.rules')}</p>
      <p class="mut">${t('clientGuide.realTask',{tool:client==='gemini'?'pigeon_new':'mcp(pigeon/pigeon_new)'})}</p></li>
    <li><b>${t('clientGuide.check')}</b>
      <p>${t('clientGuide.identity', { client })}</p>
      <p class="mut">${recheck}</p></li>`;
}

export function clientGuideHTML(f, probe, live) {
  if (!f?.added || f.custom || !['gemini', 'antigravity'].includes(f.id)) return '';
  const client = f.id, id = `client-guide-${client}`;
  // 接入页在刷新清单、入口自测等场景会整块替换。只从仍挂载的同一张卡片保留展开和选择。
  const previous = globalThis.document?.getElementById?.(id);
  const configured = mcpPresent(f);
  const seen = f.seen?.at > 0 && f.seen.place === 'config' && (f.seen.from === 'config' || !live);
  const test = probe?.busy ? t('agents.test.busy') : probe?.ok === true ? t('clientGuide.testOk')
    : probe ? t('clientGuide.testFailed') : t('clientGuide.untested');
  return html`<details class="howfold" id="${id}" data-client-guide="${client}" ${previous?.open ? raw('open') : ''}>
    <summary id="${id}-summary">${icon('key')}<span>${t('clientGuide.title')}</span><span class="sp"></span>${icon('down')}</summary>
    <div class="cpanel howblock">
      <ol class="access-policy" style="display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:0;padding-inline:2em 8px">
        <li><b>${configured ? t('clientGuide.configured') : t('access.repair')}</b>${configured ? html` · ${test}` : ''} · ${seen ? t('access.seen') : t('clientGuide.unseen')}
          <p>${t('clientGuide.boundary')}</p></li>
        ${configured ? checkSteps(client, selected(previous), live)
          : html`<li><b>${t('clientGuide.unknown')}</b><p>${t('clientGuide.repair')}</p></li>`}
      </ol>
    </div>
  </details>`;
}
