// 指挥台浮层与「设置 → 外观」用同一份控件，按本机浏览器保存。
import { html, raw, bool } from '../html.js';
import { t } from '../i18n.js';
import { GRID_SIZES, stagePrefs } from '../core/layout.js';
import { commandLayout, layouts } from '../core/command-layout.js';
import { SETTINGS0 } from '../core/labels.js';
import { registerAll } from '../actions.js';

// 实心点是指挥，空心点是接收方。
const diagrams = {
  left:   ['M6 7H13V21H6M13 14H24M32 4H24V24H32M24 14H32', [[6,7],[6,21]], [[32,4],[32,14],[32,24]]],
  split:  ['M4 14H34M19 5V23M4 14V26H34V14', [[4,14],[34,14]], [[19,5],[19,14],[19,23]]],
  top:    ['M11 4H27M19 4V15M5 23V15H33V23M19 15V23', [[11,4],[27,4]], [[5,23],[19,23],[33,23]]],
  bottom: ['M11 24H27M19 24V13M5 5V13H33V5M19 13V5', [[11,24],[27,24]], [[5,5],[19,5],[33,5]]],
};
function layoutFields(settings) {
  const selected = commandLayout(settings);
  return html`<section class="layout-select" role="group" aria-label="${t('grid.preset')}">
    ${layouts.map(id => {
      const [d, leads, workers] = diagrams[id];
      return html`<button type="button" data-action="stage-layout" data-v="${id}" aria-pressed="${bool(selected === id)}">
        <svg viewBox="0 0 38 30" width="38" height="30" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">
          <path d="${d}" opacity=".72"/>
          ${leads.map(([x,y]) => html`<circle cx="${x}" cy="${y}" r="3" fill="currentColor"/>`)}
          ${workers.map(([x,y]) => html`<circle cx="${x}" cy="${y}" r="2.5" fill="var(--card)"/>`)}
        </svg>${t(`grid.${id}`)}</button>`;
    })}
  </section>`;
}
const samples = {
  pixel: 'M2 3H13Q16 3 16 6V10Q16 13 19 13H30',
  arc: 'M2 3C18 3 14 13 30 13',
  direct: 'M2 3L30 13',
};
const strokes = ['auto','dashed','solid','dotted'];
export const stageStroke = settings => strokes.includes(settings.stageStroke) ? settings.stageStroke : 'auto';

export function lineFields(settings) {
  const selected = Object.hasOwn(samples,settings.lines) ? settings.lines : SETTINGS0.lines;
  const stroke = stageStroke(settings);
  return html`<div class="line-options"><div class="line-fields" role="group" aria-label="${t('set.lines')}">
    ${Object.entries(samples).map(([key, d])=>html`<button type="button" data-action="line-style" data-v="${key}"
       aria-pressed="${bool(selected === key)}">
      <svg width="32" height="16" viewBox="0 0 32 16" aria-hidden="true">
        <path d="${d}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
        <circle cx="2" cy="3" r="2" fill="currentColor"/><circle cx="30" cy="13" r="2" fill="currentColor"/>
      </svg>${t(`set.lines.${key}`)}</button>`)}
  </div>
  <label class="stroke-field"><span>${t('grid.stroke')}</span>
    <select class="pick" data-action="stage-stroke">
      ${strokes.map(key => html`<option value="${key}" ${key === stroke ? raw('selected') : ''}>${t(`grid.stroke.${key}`)}</option>`)}
    </select>
  </label></div>`;
}

export function gridFields(settings, options = {}) {
  const { cols, rows, icon } = stagePrefs(settings);
  const field = (key, label, values, current) => html`<label><span>${label}</span>
    <select class="pick" data-action="grid-setting" data-k="${key}" aria-label="${label}">
      ${values.map(n => html`<option value="${n}" ${n === current ? raw('selected') : ''}>${!n ? t('grid.auto') : key === 'stageIcon' ? n + ' px' : n}</option>`)}
    </select></label>`;
  return html`<div class="grid-fields" data-part="stage-grid">
    ${layoutFields(settings)}
    ${field('stageCols', t('grid.cols'), [0,2,3,4,5,6,7,8,9,10,11,12], cols)}
    ${field('stageRows', t('grid.rows'), [0,1,2,3,4,5,6,7,8,9,10,11,12], rows)}
    ${field('stageIcon', t('grid.icon'), GRID_SIZES, icon)}
    ${options.menu ? html`<section class="line-picker"><strong>${t('set.lines')}</strong>${lineFields(settings)}</section>` : ''}
    <div><button class="linkbtn" type="button" data-action="grid-default">${t('common.restoreDefaults')}</button></div>
  </div>`;
}
export function initStageGrid(store) {
  registerAll({
    'stage-layout': ({d}) => { if (layouts.includes(d.v)) store.setSetting('stageLayout',d.v); },
    'line-style': ({d}) => { if (Object.hasOwn(samples,d.v)) store.setSetting('lines',d.v); },
    'stage-stroke': [({value}) => {
      if (strokes.includes(value)) store.setSetting('stageStroke',value);
    }, 'change'],
    'grid-setting': [({ d, value }) => store.setSetting(d.k, Number(value)), 'change'],
    'grid-default': ({el}) => {
      if (el.closest('.grid-pop')) {
        store.setSetting('lines',SETTINGS0.lines);
        store.setSetting('stageStroke',stageStroke(SETTINGS0));
      }
      for (const [k, v] of Object.entries({stageLayout: SETTINGS0.stageLayout, stageCols: 0, stageRows: 0, stageIcon: 56})) store.setSetting(k, v);
    },
  });
}
