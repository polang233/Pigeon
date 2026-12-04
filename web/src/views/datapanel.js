// 设置页的“数据”一类：列出 Pigeon（应用加插件）在这台 Mac 上留下的文件和改动，一键清理并退出。
// 清单来自应用的 GET /api/data，清理是 POST /api/data/reset（见 docs/CONTRACT.md「数据：列清单、清理并退出」）。
// 点“清理并退出”先在下面展开一块确认，再列一遍会处理什么；确认后应用清完自己退出。
// 演示模式用一份编的清单，点清理只提示，不真做。
// 设置页只用这两个导出：dataHTML() 画内容，initData(store) 注册它要的动作。
import { html, bool } from '../html.js';
import { registerAll } from '../actions.js';
import { api } from '../backend/live.js';
import { toast } from './toast.js';

let store, st;
// inv 清单，err 读失败的原因，loading 在读，ask 展开了确认，busy 正在清，done 清完了（应用在退出），opt 勾选的可选项
const S = { inv: null, err: '', loading: false, ask: false, busy: false, done: null, quitting: false, opt: {} };
const live = () => st?.mode === 'live';
const redraw = () => store?.emit('settings');

const GROUPS = [
  ['ours', 'Pigeon 自己的文件'],
  ['others', '别的应用的配置里 Pigeon 加的'],
  ['system', '登记在系统里的'],
];
const TAG = { delete: '删掉', strip: '只去掉加的那段', unregister: '取消', auto: '退出就放开', keep: '不会动', manual: '要你自己处理' };
// 会被处理的：存在、动作是删 / 去掉 / 取消，可选的要勾上
const willDo = it => it.exists && ['delete', 'strip', 'unregister'].includes(it.action) && (!it.optional || S.opt[it.id]);

const size = n => (n == null || n === 0 ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const facts = it => [size(it.size), it.count ? `${it.count} ${it.id === 'images' ? '张图' : '个文件'}` : '', it.detail || ''].filter(Boolean).join(' · ');

const DEMO = {
  home: '/Users/you', testHome: false, packaged: true, busy: 1,
  items: [
    { id: 'data', group: 'ours', title: 'Pigeon 的数据目录', what: '消息和派活记录、设备和对话的缓存、派活建议、MCP 入口和 Codex 事件转发脚本', paths: ['/Users/you/.pigeon'], action: 'delete', exists: true, size: 2412000, count: 186, detail: '消息记录 42 条、派活记录 17 份、回信 30 份' },
    { id: 'settings', group: 'ours', title: '应用设置', what: '设置（分派规则、通知、刘海……）和用量统计', paths: ['/Users/you/Library/Application Support/Pigeon'], action: 'delete', exists: true, size: 9800, count: 2 },
    { id: 'changes', group: 'ours', title: 'Pigeon 改过的文件的台账', what: '每次改别的应用的配置都记一笔，存着改之前和改之后的原文。在数据目录里，跟着一起删', paths: ['/Users/you/.pigeon/changes'], action: 'delete', exists: true, count: 4, detail: '4 笔。要先还原哪一笔，在“接入 → 改过的文件”里还原' },
    { id: 'backups', group: 'ours', title: '配置文件的旧备份', what: '0.5.0 之前 Pigeon 改配置前在旁边存的一份旧版（.pigeon-bak）。打开接入页时会挪进台账', paths: [], action: 'delete', exists: false, count: 0 },
    { id: 'mcp-codex', group: 'others', title: 'Codex 应用和 codex 命令行（共用这一份）里的 Pigeon MCP', what: '配置里 Pigeon 加的那一项（指向 Pigeon 的 MCP 服务）', paths: ['/Users/you/.codex/config.toml'], action: 'strip', exists: true, detail: '只去掉 [mcp_servers.pigeon] 一段，文件里别的内容原样不动' },
    { id: 'mcp-antigravity', group: 'others', title: 'Antigravity 应用里的 Pigeon MCP', what: '配置里 Pigeon 加的那一项（指向 Pigeon 的 MCP 服务）', paths: ['/Users/you/.gemini/config/mcp_config.json'], action: 'strip', exists: false },
    { id: 'mcp-cursor', group: 'others', title: 'Cursor（编辑器和 cursor-agent 命令行共用）里的 Pigeon MCP', what: '配置里 Pigeon 加的那一项（指向 Pigeon 的 MCP 服务）', paths: ['/Users/you/.cursor/mcp.json'], action: 'strip', exists: true, detail: '只去掉 mcpServers.pigeon 一项，文件里别的内容原样不动' },
    { id: 'codex-hooks', group: 'others', title: 'Codex 的事件回调', what: 'hooks.json 里指向 Pigeon 转发脚本的 8 条', paths: ['/Users/you/.codex/hooks.json'], action: 'strip', exists: true, detail: '只去掉 Pigeon 的条目，你自己的 hook 原样不动' },
    { id: 'login', group: 'system', title: '登录时自动打开', what: '系统设置 → 通用 → 登录项里的 Pigeon', paths: [], action: 'unregister', exists: true },
    { id: 'prefs', group: 'system', title: '应用偏好', what: '窗口位置这类系统替应用记的东西', paths: ['/Users/you/Library/Preferences/dev.polang.pigeon.plist'], action: 'delete', exists: true, size: 4000 },
    { id: 'webdata', group: 'system', title: '网页数据和缓存', what: '窗口里网页记的外观设置、看到哪了，以及缓存', paths: ['/Users/you/Library/WebKit/dev.polang.pigeon', '/Users/you/Library/Caches/dev.polang.pigeon'], action: 'delete', exists: true, size: 1210000 },
    { id: 'hotkey', group: 'system', title: '全局快捷键', what: '应用开着时才占用，退出就放开，不留东西', paths: [], action: 'auto', exists: true },
    { id: 'images', group: 'keep', title: '派活生成的图', what: '在各个项目里（默认 assets/generated/），是你的成果，不会删', paths: ['/Users/you/Code/site/assets/generated'], action: 'keep', exists: true, count: 6 },
    { id: 'claude-plugin', group: 'manual', title: 'Claude Code 里的 Pigeon 插件', what: '是你自己在 Claude Code 里装的，应用从没往 ~/.claude 写过东西。在 Claude Code 里用 /plugin 卸掉，或在终端跑下面两条', paths: ['/Users/you/.claude/plugins'], action: 'manual', exists: true, optional: true, on: false, commands: ['claude plugin uninstall pigeon@pigeon', 'claude plugin marketplace remove pigeon'], detail: '找到了 Claude Code 的命令行，可以勾上让 Pigeon 用它的官方命令替你卸' },
    { id: 'notify', group: 'manual', title: '通知授权', what: '系统设置 → 通知 → Pigeon，可以在那里关掉或移除', paths: [], action: 'manual', exists: true },
    { id: 'threads', group: 'manual', title: '在别的 agent 里开的对话', what: 'Codex 里的中继站对话、Pigeon 帮你新开的对话。它们是那些应用的数据，要在那边归档或删除', paths: [], action: 'manual', exists: true, detail: '中继站对话 1 个；Pigeon 新开的对话 5 个' },
    { id: 'app', group: 'manual', title: 'Pigeon 应用本身', what: '清理完会自动退出。不用了就把它拖进废纸篓', paths: ['/Applications/Pigeon.app'], action: 'manual', exists: true },
  ],
};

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
const cmdBox = cmd => html`<span class="cmdbox"><code>${cmd}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${cmd}">复制</button></span>`;
const tag = it => html`<span class="dp-tag ${it.exists ? 'a-' + it.action : 'none'}">${it.exists || ['keep', 'manual', 'auto'].includes(it.action) ? TAG[it.action] : '没有'}</span>`;
const pick = it => html`<button class="sw" type="button" role="switch" aria-checked="${bool(!!S.opt[it.id])}" data-action="data-opt" data-id="${it.id}" aria-label="${it.title}" ${S.busy || S.done ? 'disabled' : ''}></button>`;

const itemRow = it => html`<div class="srow dp-row ${it.exists ? '' : 'off'}">
  <div class="sl"><b>${it.title}</b><small>${it.what}</small>${facts(it) ? html`<small class="dp-facts">${facts(it)}</small>` : ''}${pathList(it.paths)}
    ${it.commands?.length ? html`<span class="dp-cmds">${it.commands.map(cmdBox)}</span>` : ''}
    ${it.id === 'changes' && it.exists ? html`<span><button class="ghost sm" type="button" data-action="goto-changes">看改过的文件、还原</button></span>` : ''}</div>
  <div class="sc">${it.optional ? html`<span class="dp-opt">${it.action === 'manual' ? '替我卸' : '一起删'}${pick(it)}</span>` : tag(it)}</div>
</div>`;

const confirmHTML = items => {
  const todo = items.filter(willDo), busy = S.inv?.busy || 0;
  return html`<section class="setsec dp-confirm" aria-live="polite"><h2>确认清理并退出</h2><div class="panel">
    <div class="dp-list">
      <p>下面这些会被处理，处理完 Pigeon 自己退出：</p>
      <ul>${todo.map(it => html`<li><b>${it.title}</b> · ${TAG[it.action]}${it.paths?.length ? html`<br><code>${it.paths.join('\n')}</code>` : ''}</li>`)}</ul>
      ${busy ? html`<p class="warn-t">还有 ${busy} 件活在进行，会被停掉。</p>` : ''}
      <p class="mut">删掉的找不回来。派活生成的图、Claude Code 里的插件（没勾的话）不会动。</p>
    </div>
    <div class="dp-btns"><button class="btn danger" type="button" data-action="data-go" ${S.busy ? 'disabled' : ''}>${S.busy ? '在清理…' : '确认清理并退出'}</button><button class="ghost" type="button" data-action="data-cancel" ${S.busy ? 'disabled' : ''}>取消</button></div>
  </div></section>`;
};

const doneHTML = () => html`<section class="setsec"><h2>${S.quitting ? '清理完了' : '没有清理'}</h2><div class="panel"><div class="dp-list">
  <ul>${S.done.map(r => html`<li class="${r.ok ? '' : 'warn-t'}">${r.ok ? '✓' : '✗'} ${r.detail}</li>`)}</ul>
  ${S.quitting ? html`<p class="mut">Pigeon 正在退出，退出后会再扫一遍。再打开就和刚装好时一样。</p>`
    : html`<p><button class="ghost" type="button" data-action="data-reload">处理好了，重新读一遍</button></p>`}</div></div></section>`;

/* ---------- 画 ---------- */
export function dataHTML() {
  if (S.done) return doneHTML();
  if (!S.inv && !S.err) { load(); return html`<p class="hint">在读…</p>`; }
  if (!S.inv) return html`<p class="hint warn-t">读不到清单：${S.err} <button class="linkbtn" type="button" data-action="data-reload">再试一次</button></p>`;
  const items = S.inv.items || [];
  const of = g => items.filter(it => it.group === g);
  const todo = items.filter(willDo).length;
  return html`
    ${GROUPS.map(([g, title]) => (of(g).length ? html`<section class="setsec"><h2>${title}</h2><div class="panel">${of(g).map(itemRow)}</div></section>` : ''))}
    ${of('keep').length ? html`<section class="setsec"><h2>不会动的</h2><div class="panel">${of('keep').map(itemRow)}</div></section>` : ''}
    ${of('manual').length ? html`<section class="setsec"><h2>要你自己处理的</h2><div class="panel">${of('manual').map(itemRow)}</div></section>` : ''}
    ${S.ask ? confirmHTML(items) : html`<div class="dp-btns">
      <button class="btn danger" type="button" data-action="data-ask" ${todo ? '' : 'disabled'}>清理并退出</button>
      <button class="ghost" type="button" data-action="data-reload">重新读一遍</button>
      ${S.inv.testHome ? html`<span class="mut dp-note">测试环境：登录项、偏好和网页数据不动</span>` : ''}
      ${todo ? '' : html`<span class="mut dp-note">没有要清理的</span>`}</div>`}`;
}

export function initData(s) {
  store = s; st = s.state;
  registerAll({
    'data-reload': () => { S.inv = null; S.err = ''; S.ask = false; S.done = null; load(); redraw(); },
    'data-opt': ({ d }) => { S.opt[d.id] = !S.opt[d.id]; redraw(); },
    'data-ask': () => { S.ask = true; redraw(); },
    'data-cancel': () => { S.ask = false; redraw(); },
    'data-go': async () => {
      if (!live()) { toast('演示模式：不会真的清理'); S.ask = false; redraw(); return; }
      S.busy = true; redraw();
      try {
        const r = await api('/api/data/reset', { method: 'POST', body: { confirm: 'reset', claudePlugin: !!S.opt['claude-plugin'], devLeftover: !!S.opt.devleftover } });
        S.done = r.results || []; S.quitting = r.quitting !== false;
      } catch (e) { toast('没清成：' + (e.message || e)); }
      S.busy = false; S.ask = false; redraw();
    },
  });
}
