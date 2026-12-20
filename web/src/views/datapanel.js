// 设置页的“数据”一类：列出 Pigeon（应用加插件）在这台 Mac 上留下的文件和改动，一键清理并退出。
// 清单来自应用的 GET /api/data，清理是 POST /api/data/reset（见 docs/CONTRACT.md「数据：列清单、清理并退出」）。
// 点“清理并退出”先在下面展开一块确认，再列一遍会处理什么；确认后应用清完自己退出。
// 演示模式用一份编的清单，点清理只提示，不真做。
// 设置页只用这两个导出：dataHTML() 画内容，initData(store) 注册它要的动作。
import { html, bool } from '../html.js';
import { registerAll, guard } from '../actions.js';
import { api } from '../backend/live.js';
import { toast } from './toast.js';
import { t, tk, lazy, fmtNum, locale } from '../i18n.js';

let store, st;
// inv 清单，err 读失败的原因，loading 在读，ask 展开了确认，busy 正在清，done 清完了（应用在退出），opt 勾选的可选项
const S = { inv: null, err: '', loading: false, ask: false, busy: false, done: null, quitting: false, opt: {} };
const live = () => st?.mode === 'live';
const redraw = () => store?.emit('settings');

const GROUPS = lazy([
  ['ours', tk('data.group.ours')],
  ['others', tk('data.group.others')],
  ['system', tk('data.group.system')],
]);
const TAG = lazy({
  delete: tk('data.tag.delete'), strip: tk('data.tag.strip'), unregister: tk('data.tag.unregister'),
  auto: tk('data.tag.auto'), keep: tk('data.tag.keep'), manual: tk('data.tag.manual'),
});
// 会被处理的：存在、动作是删 / 去掉 / 取消，可选的要勾上
const willDo = it => it.exists && ['delete', 'strip', 'unregister'].includes(it.action) && (!it.optional || S.opt[it.id]);

const size = n => {
  if (n == null || n === 0) return '';
  if (n < 1024) return `${fmtNum(n)} B`;
  if (n < 1048576) return `${fmtNum(Math.round(n / 1024))} KB`;
  const mb = new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${mb.format(n / 1048576)} MB`;
};
const facts = it => [size(it.size), it.count ? t(it.id === 'images' ? 'data.count.images' : 'data.count.files', { n: it.count }) : '', it.detail || ''].filter(Boolean).join(' · ');

const DEMO = lazy({
  home: '/Users/you', testHome: false, packaged: true, busy: 1,
  items: [
    { id: 'data', group: 'ours', title: tk('data.item.data'), what: tk('data.item.data.what'), paths: ['/Users/you/.config/pigeon'], action: 'delete', exists: true, size: 2412000, count: 186,
      get detail() { return [t('data.count.journal', { n: 42 }), t('data.count.runs', { n: 17 }), t('data.count.answers', { n: 30 })].join(t('common.listSep')); } },
    { id: 'settings', group: 'ours', title: tk('data.item.settings'), what: tk('data.item.settings.what'), paths: ['/Users/you/Library/Application Support/Pigeon'], action: 'delete', exists: true, size: 9800, count: 2 },
    { id: 'changes', group: 'ours', title: tk('data.item.changes'), what: tk('data.item.changes.what'), paths: ['/Users/you/.config/pigeon/changes'], action: 'delete', exists: true, count: 4, get detail() { return t('data.item.changes.detail', { n: 4 }); } },
    { id: 'backups', group: 'ours', title: tk('data.item.backupsOld'), what: tk('data.item.backupsOld.what'), paths: [], action: 'delete', exists: false, count: 0 },
    { id: 'mcp-codex', group: 'others', get title() { return t('data.item.mcp', { name: t('agents.codex.place.config') }); }, what: tk('data.item.mcp.whatEntry'), paths: ['/Users/you/.codex/config.toml'], action: 'strip', exists: true, detail: tk('data.item.mcp.detailToml') },
    { id: 'mcp-antigravity', group: 'others', get title() { return t('data.item.mcp', { name: t('agents.antigravity.place.config') }); }, what: tk('data.item.mcp.whatEntry'), paths: ['/Users/you/.gemini/config/mcp_config.json'], action: 'strip', exists: false },
    { id: 'mcp-cursor', group: 'others', get title() { return t('data.item.mcp', { name: t('agents.cursor.place.config') }); }, what: tk('data.item.mcp.whatEntry'), paths: ['/Users/you/.cursor/mcp.json'], action: 'strip', exists: true, get detail() { return t('data.item.mcp.detailJson', { key: 'mcpServers.pigeon' }); } },
    { id: 'codex-hooks', group: 'others', title: tk('data.item.hooks'), get what() { return t('data.item.hooks.what', { n: 8 }); }, paths: ['/Users/you/.codex/hooks.json'], action: 'strip', exists: true, detail: tk('data.item.hooks.detail') },
    { id: 'login', group: 'system', title: tk('data.item.login'), what: tk('data.item.login.what'), paths: [], action: 'unregister', exists: true },
    { id: 'prefs', group: 'system', title: tk('data.item.prefs'), what: tk('data.item.prefs.what'), paths: ['/Users/you/Library/Preferences/dev.polang.pigeon.plist'], action: 'delete', exists: true, size: 4000 },
    { id: 'webdata', group: 'system', title: tk('data.item.webdata'), what: tk('data.item.webdata.what'), paths: ['/Users/you/Library/WebKit/dev.polang.pigeon', '/Users/you/Library/Caches/dev.polang.pigeon'], action: 'delete', exists: true, size: 1210000 },
    { id: 'hotkey', group: 'system', title: tk('data.item.hotkey'), what: tk('data.item.hotkey.what'), paths: [], action: 'auto', exists: true },
    { id: 'images', group: 'keep', title: tk('data.item.images'), what: tk('data.item.images.what'), paths: ['/Users/you/Code/site/.local/generated'], action: 'keep', exists: true, count: 6 },
    { id: 'claude-plugin', group: 'manual', title: tk('data.item.claude'), get what() { return t('data.item.claude.what', { dir: '~/.claude' }); }, paths: ['/Users/you/.claude/plugins'], action: 'manual', exists: true, optional: true, on: false, commands: ['claude plugin uninstall pigeon@pigeon', 'claude plugin marketplace remove pigeon'], detail: tk('data.item.claude.cli') },
    { id: 'notify', group: 'manual', title: tk('data.item.notify'), what: tk('data.item.notify.what'), paths: [], action: 'manual', exists: true },
    { id: 'threads', group: 'manual', title: tk('data.item.threads'), what: tk('data.demo.threadsWhat'), paths: [], action: 'manual', exists: true,
      get detail() { return t('data.demo.threadsDetail', { n: 1, made: t('data.item.threads.made', { n: 5 }) }); } },
    { id: 'app', group: 'manual', title: tk('data.item.app'), what: tk('data.item.app.what'), paths: ['/Applications/Pigeon.app'], action: 'manual', exists: true },
  ],
});

async function load() {
  if (S.loading) return;
  S.loading = true; S.err = '';
  if (!live()) { S.inv = DEMO; S.loading = false; redraw(); return; }
  try { S.inv = await api('/api/data'); } catch (e) { S.err = e.message || String(e); }
  S.loading = false;
  for (const it of S.inv?.items || []) if (it.optional && !(it.id in S.opt)) S.opt[it.id] = !!it.on;
  redraw();
}

/* ---------- 零件 ---------- */
const pathList = ps => (ps?.length ? html`<span class="dp-paths">${ps.map(p => html`<code>${p}</code>`)}</span>` : '');
const cmdBox = cmd => html`<span class="cmdbox"><code>${cmd}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${cmd}">${t('common.copy')}</button></span>`;
const tag = it => html`<span class="dp-tag ${it.exists ? 'a-' + it.action : 'none'}">${it.exists || ['keep', 'manual', 'auto'].includes(it.action) ? TAG[it.action] : t('common.none')}</span>`;
const pick = it => html`<button class="sw" type="button" role="switch" aria-checked="${bool(!!S.opt[it.id])}" data-action="data-opt" data-id="${it.id}" aria-label="${it.title}" ${S.busy || S.done ? 'disabled' : ''}></button>`;

const itemRow = it => html`<div class="srow dp-row ${it.exists ? '' : 'off'}">
  <div class="sl"><b>${it.title}</b><small>${it.what}</small>${facts(it) ? html`<small class="dp-facts">${facts(it)}</small>` : ''}${pathList(it.paths)}
    ${it.commands?.length ? html`<span class="dp-cmds">${it.commands.map(cmdBox)}</span>` : ''}
    ${it.id === 'changes' && it.exists ? html`<span><button class="ghost sm" type="button" data-action="goto-changes">${t('data.gotoChanges')}</button></span>` : ''}</div>
  <div class="sc">${it.optional ? html`<span class="dp-opt">${t(it.action === 'manual' ? 'data.opt.uninstall' : 'data.opt.delete')}${pick(it)}</span>` : tag(it)}</div>
</div>`;

const confirmHTML = items => {
  const todo = items.filter(willDo), busy = S.inv?.busy || 0;
  return html`<section class="setsec dp-confirm" aria-live="polite"><h2>${t('data.confirm.title')}</h2><div class="panel">
    <div class="dp-list">
      <p>${t('data.confirm.intro')}</p>
      <ul>${todo.map(it => html`<li><b>${it.title}</b> · ${TAG[it.action]}${it.paths?.length ? html`<br><code>${it.paths.join('\n')}</code>` : ''}</li>`)}</ul>
      ${busy ? html`<p class="warn-t">${t('data.confirm.busy', { n: busy })}</p>` : ''}
      <p class="mut">${t('data.confirm.warning')}</p>
    </div>
    <div class="dp-btns"><button class="btn danger" type="button" data-action="data-go" ${S.busy ? 'disabled' : ''}>${t(S.busy ? 'data.cleaning' : 'data.confirm.title')}</button><button class="ghost" type="button" data-action="data-cancel" ${S.busy ? 'disabled' : ''}>${t('common.cancel')}</button></div>
  </div></section>`;
};

const doneHTML = () => html`<section class="setsec"><h2>${t(S.quitting ? 'data.done.title' : 'data.done.skipped')}</h2><div class="panel"><div class="dp-list">
  <ul>${S.done.map(r => html`<li class="${r.ok ? '' : 'warn-t'}">${r.ok ? '✓' : '✗'} ${r.detail}</li>`)}</ul>
  ${S.quitting ? html`<p class="mut">${t('data.done.quitting')}</p>`
    : html`<p><button class="ghost" type="button" data-action="data-reload">${t('data.done.reload')}</button></p>`}</div></div></section>`;

/* ---------- 画 ---------- */
export function dataHTML() {
  if (S.done) return doneHTML();
  if (!S.inv && !S.err) { load(); return html`<p class="hint">${t('data.loading')}</p>`; }
  if (!S.inv) return html`<p class="hint warn-t">${t('data.loadError', { error: S.err })} <button class="linkbtn" type="button" data-action="data-reload">${t('common.retry')}</button></p>`;
  const items = S.inv.items || [];
  const of = g => items.filter(it => it.group === g);
  const todo = items.filter(willDo).length;
  return html`
    ${GROUPS.map(([g, title]) => (of(g).length ? html`<section class="setsec"><h2>${title}</h2><div class="panel">${of(g).map(itemRow)}</div></section>` : ''))}
    ${of('keep').length ? html`<section class="setsec"><h2>${t('data.group.keep')}</h2><div class="panel">${of('keep').map(itemRow)}</div></section>` : ''}
    ${of('manual').length ? html`<section class="setsec"><h2>${t('data.group.manual')}</h2><div class="panel">${of('manual').map(itemRow)}</div></section>` : ''}
    ${S.ask ? confirmHTML(items) : html`<div class="dp-btns">
      <button class="btn danger" type="button" data-action="data-ask" ${todo ? '' : 'disabled'}>${t('data.cleanAndQuit')}</button>
      <button class="ghost" type="button" data-action="data-reload">${t('data.reload')}</button>
      ${S.inv.testHome ? html`<span class="mut dp-note">${t('data.testHome')}</span>` : ''}
      ${todo ? '' : html`<span class="mut dp-note">${t('data.nothingToClean')}</span>`}</div>`}`;
}

export function initData(s) {
  store = s; st = s.state;
  registerAll({
    // 正在读、正在清时不重读（清理中途把确认框换掉会再发一遍）
    'data-reload': () => { if (S.loading || S.busy || S.quitting) return; S.inv = null; S.err = ''; S.ask = false; S.done = null; load(); redraw(); },
    'data-opt': ({ d }) => { S.opt[d.id] = !S.opt[d.id]; redraw(); },
    'data-ask': () => { S.ask = true; redraw(); },
    'data-cancel': () => { S.ask = false; redraw(); },
    // 破坏性操作：入口同步拦住连点，清完（应用在退出）也不再发
    'data-go': guard(async () => {
      if (S.busy || S.done) return;
      if (!live()) { toast(t('data.demo.noCleanup')); S.ask = false; redraw(); return; }
      S.busy = true; redraw();
      try {
        const r = await api('/api/data/reset', { method: 'POST', body: { confirm: 'reset', claudePlugin: !!S.opt['claude-plugin'], devLeftover: !!S.opt.devleftover } });
        S.done = r.results || []; S.quitting = r.quitting !== false;
      } catch (e) { toast(t('data.cleanError', { error: e.message || e })); }
      S.busy = false; S.ask = false; redraw();
    }),
  });
}
