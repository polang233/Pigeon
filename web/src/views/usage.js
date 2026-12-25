// 接入页用量。只画快照，读取 CLI 由打开接入页和手动刷新触发。
import { html, bool } from '../html.js';
import { t, tk, lazy, fmtDay, fmtTime, fmtNum, fmtList } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { AG } from '../core/labels.js';
import { qc, PROV } from '../core/quota.js';
import { agyQuota, magpieAgyGroups, magpieCards, taskUsage, tokenUsage, fmtTokens, METRIC, PERIOD } from '../core/usage.js';

const UMETRICS = lazy([
  ['input', tk('conn.usage.input')], ['output', tk('conn.usage.output')],
  ['cacheRead', tk('conn.usage.cacheRead')], ['cacheWrite', tk('conn.usage.cacheWrite')],
]);
const demoTag = demo => demo ? html`<small class="usage-demo">${t('common.demo')}</small>` : '';
const providerAgent = new Map(Object.entries(PROV).map(([a, [, label]]) => [label,a]));
const logo = a => html`<span aria-hidden="true" class="usage-brand">${brand(a)}</span>`;
const when = ms => `${fmtDay(ms)} ${fmtTime(ms)}`;

function selector(k, map, current) {
  return html`<span class="seg sm" role="group" aria-label="${t(k === 'up' ? 'conn.usage.period' : k === 'ut' ? 'usage.tasks.title' : 'conn.usage.metric')}">
    ${Object.entries(map).map(([v, label]) => html`<button type="button" data-action="use-set" data-k="${k}" data-v="${v}" aria-pressed="${bool(current === v)}">${label}</button>`)}
  </span>`;
}

const percent = share => share > 0 && share < 1 ? '<1%' : share > 99 && share < 100 ? '>99%' : Math.round(share) + '%';
const bar = (a, width) => html`<span aria-hidden="true" class="usage-share"><i style="width:${width}%;--bar:${AG[a]?.c || 'var(--accent)'}"></i></span>`;

function tokensHTML(st, conn) {
  const period = conn.up === 'today' ? 'today' : 'week', metric = conn.um === 'output' ? 'output' : 'all';
  const { total, rows, missing } = tokenUsage(st, period, metric);
  return html`<section class="usage-block" aria-labelledby="usage-tokens">
    <div class="usage-title"><h3 id="usage-tokens">${t('usage.local.used')}</h3>${demoTag(st.mode === 'demo')}
      <strong class="num" aria-live="polite" data-tip="${total == null ? '' : fmtNum(total)}">${total == null ? '—' : fmtTokens(total)}</strong>
    </div>
    <div class="usage-options">${selector('up', PERIOD, period)}${selector('um', METRIC, metric)}</div>
    ${rows.length ? html`<ul class="usage-readings" role="list">${rows.map(r => {
      const detail = UMETRICS.filter(([k]) => Number.isSafeInteger(r.t[k]) && r.t[k] >= 0)
        .map(([k, label]) => `${label} ${fmtNum(r.t[k])}`).join(t('common.sep'));
      const share = total > 0 ? 100 * r.n / total : 0;
      return html`<li data-tip="${detail}">
        <span class="usage-person">${logo(r.a)}<span>${r.name}</span></span>
        <small class="num">${total ? percent(share) : '—'}</small>
        <b class="num">${fmtNum(r.n)}</b>
        ${bar(r.a, share)}
        ${detail ? html`<span class="usage-sr">${detail}</span>` : ''}
      </li>`;
    })}</ul>` : html`<p class="usage-note">${t('usage.local.empty')}</p>`}
    ${rows.some(r => r.k === 'antigravity' && Number.isSafeInteger(r.t.totalTokens)) ? html`<p class="usage-note">${t('usage.local.antigravity')}</p>` : ''}
    ${missing.length ? html`<p class="usage-note">${t('usage.local.missing', { names: fmtList(missing) })}</p>` : ''}
  </section>`;
}

const switches = lazy({ on: tk('usage.tasks.on'), off: tk('conn.dev.off'), na: tk('conn.notWired') });
const SIDES = lazy({ received: tk('usage.tasks.received'), sent: tk('usage.tasks.sent') });

// 一次看一侧：谁收到了多少，或者谁发出了多少。点圆环或上面的切换换另一侧
function taskChart(rows, side) {
  const total = rows.reduce((n, r) => n + r[side], 0);
  let end = 0;
  const parts = rows.filter(r => r[side]).sort((a, b) => b[side] - a[side]).map(r => {
    const start = end;
    end += 100 * r[side] / total;
    return { ...r, n: r[side], color: AG[r.a]?.c || 'var(--accent)', start, end };
  });
  // 相邻两块留一道缝，颜色相近的两家也分得开
  const fill = !parts.length ? 'var(--line)' : parts.length === 1 ? parts[0].color
    : `conic-gradient(${parts.map(p => `var(--card) ${p.start}% ${p.start + Math.min(.6, (p.end - p.start) / 4)}%,${p.color} 0 ${p.end}%`).join(',')})`;
  const other = side === 'sent' ? 'received' : 'sent';
  return html`<div class="usage-summary num">
    <button type="button" class="usage-ring" data-action="use-set" data-k="ut" data-v="${other}" aria-label="${t('usage.tasks.switch', { side: SIDES[side], n: fmtNum(total), other: SIDES[other] })}" data-tip="${t('usage.tasks.switchTip', { other: SIDES[other] })}">
      <span aria-hidden="true" style="background:${fill}"></span>
      <small>${SIDES[side]}</small><strong class="${total >= 10000 ? 'compact' : ''}">${fmtNum(total)}</strong>
    </button>
    <ul class="usage-legend" role="list">${parts.map(p => html`<li>
      <i aria-hidden="true" style="background:${p.color}"></i><span>${p.name}</span>
      <b>${fmtNum(p.n)}</b> <small>${percent(100 * p.n / total)}</small>
    </li>`)}</ul>
  </div>`;
}

function tasksHTML(st, conn) {
  const { total, rows } = taskUsage(st), side = conn.ut === 'sent' ? 'sent' : 'received';
  // 两列共用峰值，横向、纵向都能比较收发次数。
  const peak = rows.reduce((max, r) => Math.max(max, r.sent, r.received), 0);
  const cell = (a, n) => html`<td>${fmtNum(n)}${bar(a, peak ? 100 * n / peak : 0)}</td>`;
  return html`<section class="usage-block" aria-labelledby="usage-tasks">
    <div class="usage-title"><h3 id="usage-tasks">${t('usage.tasks.title')}</h3>${demoTag(st.mode === 'demo')}
      ${total ? '' : html`<strong class="num">${total == null ? '—' : fmtNum(total)}</strong>`}
    </div>
    ${total ? html`<div class="usage-options">${selector('ut', SIDES, side)}</div>${taskChart(rows, side)}` : ''}
    <p class="usage-note">${total === 0 ? t('flow.noTasks') : t('usage.tasks.scope')}</p>
    ${total && rows.length ? html`<table class="usage-tasks num" aria-labelledby="usage-tasks">
      <thead><tr><th scope="col">${t('usage.tasks.agent')}</th><th scope="col">${t('usage.tasks.local')}</th>
        <th scope="col">${t('usage.tasks.sent')}</th><th scope="col">${t('usage.tasks.received')}</th></tr></thead>
      <tbody>${rows.map(r => html`<tr>
        <th scope="row"><span class="usage-person">${logo(r.a)}<span>${r.name}</span></span></th>
        <td>${switches[r.status] || '—'}</td>${cell(r.a, r.sent)}${cell(r.a, r.received)}
      </tr>`)}</tbody>
    </table>` : ''}
  </section>`;
}

function windowsHTML(windows) {
  return html`<div class="usage-windows">${[...windows].sort((a,b) => Number(b.name === 'fiveHours') - Number(a.name === 'fiveHours')).map(w => html`<div>
    <div class="usage-left"><span>${t(`quota.window.${w.name}`)}</span>
      <b class="num">${t('usage.quota.left', { pct: w.remaining })}</b></div>
    <div class="usage-meter" aria-hidden="true"><i style="width:${w.remaining}%;background:${qc(w.remaining)}"></i></div>
    ${w.resetAt == null ? '' : html`<small class="num">${t('usage.quota.reset', { time: when(w.resetAt) })}</small>`}
  </div>`)}</div>`;
}

const errors = lazy({
  missing: tk('usage.agy.missing'), unavailable: tk('usage.agy.unavailable'),
  invalid: tk('usage.agy.invalid'), timeout: tk('usage.agy.timeout'),
});
function agyHTML(st) {
  const q = agyQuota(st.AGY_QUOTA), busy = q.state === 'loading';
  // 本机 agy 读不到时，用 Magpie 里反重力那张卡
  const spare = !q.groups.length && !busy ? magpieAgyGroups(st.MPQ) : null, groups = spare?.groups || q.groups;
  const status = spare ? t('usage.agy.fromMagpie', { time: spare.readAt == null ? '—' : when(spare.readAt) }) : busy ? t('usage.quota.loading') : q.state === 'idle' ? t(st.mode === 'demo' ? 'integrations.agy.demo' : 'usage.agy.idle')
    : q.state === 'error' ? errors[q.code] : !q.groups.length ? t('magpie.quotaUnread')
    : q.readAt == null ? '' : t('usage.quota.read', { time: when(q.readAt) });
  return html`<section class="usage-block" aria-labelledby="usage-agy">
    <div class="usage-title">${logo('antigravity')}<h4 id="usage-agy">${t('usage.agy.title')}</h4>${demoTag(st.mode === 'demo')}
      <button class="ghost sm" type="button" data-action="refresh-agy-quota" ${busy ? html`disabled` : ''}>${t('usage.agy.refresh')}</button>
    </div>
    <p class="usage-note">${t('usage.agy.scope')}</p>
    <div role="status" class="usage-note">${status}</div>
    <div class="usage-accounts">${groups.map(g => html`<div class="usage-account">
      <b>${g.id === 'gemini' ? t('usage.agy.gemini') : t('usage.agy.shared')}</b>
      ${windowsHTML(g.windows)}</div>`)}</div>
  </section>`;
}

function magpieHTML(mpq) {
  const cards = magpieCards(mpq), state = mpq?.state;
  const status = state === 'wait' ? t('usage.quota.loading') : state === 'disabled' ? t('usage.mp.disabled')
    : state === 'off' ? t('magpie.unreachable') : !cards.length ? t('magpie.quotaUnread') : '';
  return html`<section class="usage-block" aria-labelledby="usage-magpie">
    <div class="usage-title"><h4 id="usage-magpie">${t('usage.mp.title')}</h4>${demoTag(state === 'demo')}
      <button class="ghost sm" type="button" data-action="open-integrations">${icon('gear')}${t('usage.mp.settings')}</button>
    </div>
    <div role="status" class="usage-note">${status}</div>
    <div class="usage-accounts">${cards.map(c => html`<div class="usage-account">
      <div class="usage-card-title">${logo(providerAgent.get(c.provider))}<b>${c.provider}${c.plan ? ` ${c.plan}` : ''}</b>
        ${c.account ? html`<span>${t('usage.mp.account', { n: c.account })}</span>` : ''}
        ${c.readAt != null ? html`<small>${t('usage.quota.read', { time: when(c.readAt) })}</small>` : ''}
      </div>
      ${c.balance == null ? '' : html`<p class="num">${t('usage.mp.balance', { amount: c.balance })}</p>`}
      ${c.windows.length ? windowsHTML(c.windows) : ''}
    </div>`)}</div>
  </section>`;
}

export function usageHTML(st, ui = st.ui) {
  return html`<div data-part="usage" class="usage">
    <div class="sechead"><h2 id="sec-use">${t('conn.usage.title')}</h2></div>
    <div class="panel usage-pair">${tokensHTML(st, ui?.conn || {})}${tasksHTML(st, ui?.conn || {})}</div>
    <section class="panel usage-quota" aria-labelledby="usage-quota">
      <h3 id="usage-quota">${t('usage.quota.title')}</h3>
      ${st.SETUP?.capabilities?.agyQuota === false ? '' : agyHTML(st)}${magpieHTML(st.MPQ)}
    </section>
  </div>`;
}
