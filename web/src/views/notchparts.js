// 刘海收起时那一排的几块标记：两侧、环绕的光、分段横条。演示里的假刘海（hud.js）和设置页的预览（settings.js）都用它，
// 画出来和原生刘海是同一套规矩（core/notch.js）。
import { html } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { AG } from '../core/labels.js';
import { ringGradient, barColor, barSegs } from '../core/notch.js';

const BADGE_IC = { wait: 'hand', reply: 'mail', fly: 'send' };

// 左边：暂停了写“已暂停”，否则每个在干活的 agent 一个圆点（多了排两行）。bars 是横条的设置，圆点用它定的颜色
export const earLeftHTML = (plan, bars) => plan.paused ? html`<span class="paused">${icon('pause')}${t('ear.paused')}</span>`
  : plan.pips.length ? html`<span class="pips" style="--cols:${plan.cols}">${plan.pips.map(a => html`<i class="pip run" style="--c:${barColor(bars, a)}" title="${t('ear.working', { name: AG[a].name })}"></i>`)}</span>` : '';

// 右边：图标加数字。act 为真时等你的那个数能点（展开等你的一队）
export const earRightHTML = (plan, act = false) => {
  const b = plan.badge;
  if (!b) return '';
  const click = act && b.urgent ? html`data-action="hud" data-state="confirm" role="button" tabindex="0"` : '';
  return html`<span class="ebadge num ${b.urgent ? 'need' : ''}" title="${b.help}" ${click}>${icon(BADGE_IC[b.kind])}${b.n}</span>`;
};

// 环绕的光。ring 是 core/notch.js 的 ringPlan 的结果，light 是 aurora 或 pixel
export const ringHTML = (ring, light) => ring
  ? html`<i class="nring" data-light="${light}" ${ring.moving ? html`data-move="1"` : ''} ${ring.fast ? html`data-fast="1"` : ''} ${ring.dim ? html`data-dim="1"` : ''} style="--g:${ringGradient(ring.colors)}"></i>` : '';

// 分段横条：横条设置里开着的 agent 各一段，照它的顺序和颜色（关掉的在等你、出错时也露出来）。
// hidden 时照样占着位置（演示里鸽子要按段找起飞、落地的地方；关掉的那段不画，鸽子也就不往那飞）
export const barsHTML = (info, hidden = false, bars) => html`${barSegs(info, bars).map(x => html`<i class="${x.state}" data-a="${x.a}" style="--c:${barColor(bars, x.a)}${hidden ? ';visibility:hidden' : ''}"></i>`)}`;
