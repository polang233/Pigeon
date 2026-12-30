// 扩展：各家 agent 的主题、宠物、插件、skills、MCP，一处看效果。
// 内容全在目录里（ext/catalog.json，应用里可能是联网取来的新版），这里只管怎么摆。格式和怎么加见 docs/EXTENSIONS.md。
// Claude 主题能在这里预览和切换。别的都是一张图加一个地址，点了去它的主页，安装在那边做。
// 选中的状态在 ui.ext：agent、kind 看哪一栏，pick 正在预览哪个主题，moment 时段（auto 跟着时钟），scene 演示里启用着的 Claude 主题，busy 正在切换。
import { html, bool } from '../html.js';
import { t, lang, fmtDate } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { patch, mpart, reduce } from '../dom.js';
import { readCatalog, say, actOf, agentOf, shelfOf, itemsOf, pickedOf, momentOf, starText } from '../core/extensions.js';
import { registerAll } from '../actions.js';
import { REPO } from './settings.js';
import { canUpdatePlugin, updatePlugin } from './release.js';
import { toast } from './toast.js';

let store, ui;
const KIND_IC = { theme: 'look', pet: 'bird', plugin: 'puzzle', skill: 'wand', mcp: 'plug', status: 'term' };
const live = () => store.state.mode === 'live';
const cat = () => store.state.EXT;
const now = () => { const agent = agentOf(cat(), ui.ext.agent), shelf = shelfOf(agent, ui.ext.kind), items = itemsOf(cat(), shelf); return { agent, shelf, items, x: pickedOf(items.filter(y => y.type === 'scene'), ui.ext.pick) }; };
const nameOf = x => say(x.name, lang());
// 目录里新加的类别，应用还没有名字和图标时用目录写的
const kindName = s => (Object.hasOwn(KIND_IC, s.kind) ? t(`ext.kind.${s.kind}`) : say(s.name, lang()) || s.kind);
// 演示页照 Mac 应用现在会的来
const act = x => actOf(x, live() ? store.state.SETUP?.capabilities : { claudeThemes: true });
const theme = x => act(x) === 'claude-theme';
const real = x => live() && theme(x);
const sceneOn = () => (live() ? store.state.THEMES?.theme || '' : ui.ext.scene);
// Claude 里的 Pigeon 插件没装或是旧版时，选了也显示不出来：none、old，能用时是空的
const pluginGap = x => { const s = store.state.THEMES; return real(x) && s && !s.err && s.plugin !== 'ready' ? s.plugin : ''; };
const isOn = x => theme(x) && sceneOn() === x.id;
// 主题的画面：应用里经本机服务读（可能是缓存的），演示页直接读文件
const art = f => `${live() ? `/api/extensions/file/${f.file.split('/').pop()}` : f.file}?v=${f.sha256.slice(0, 8)}`;
const link = (href, text, cls = 'extl') => html`<a class="${cls}" href="${href}" target="_blank" rel="noopener noreferrer">${text}${icon('ext')}</a>`;
// 没取到的图（被删、连不上），换成名字的开头。重新打开这一页时再试
const broken = new Set();

/* ---------- 大预览 ---------- */
function sceneHTML(x) {
  const m = momentOf(x, ui.ext.moment, new Date().getHours());
  return html`<div class="ext-win" data-dark="${bool(m.dark)}" style="--tint:${m.tint};--glass:${Math.round(m.opacity * 100)}%">
    <img src="${art(m)}" alt="">
    <div class="ext-side" aria-hidden="true"><b>Claude</b><i></i><i></i><i></i><i></i></div>
    <div class="ext-chat" aria-hidden="true"><p class="me">${t('ext.chat.ask')}</p><p>${t('ext.chat.reply')}</p><div class="ext-box">${t('ext.chat.box')}</div></div>
  </div>`;
}
function momentsHTML(x) {
  if (x.type !== 'scene' || x.moments.length < 2) return '';
  const cur = x.moments.find(y => y.id === ui.ext.moment)?.id || 'auto';
  return html`<div class="seg" role="group" aria-label="${t('ext.moment')}">${[['auto', t('ext.moment.auto')], ...x.moments.map(y => [y.id, say(y.name, lang())])].map(([id, name]) => html`<button type="button" data-action="ext-moment" data-v="${id}" aria-pressed="${bool(cur === id)}">${name}</button>`)}</div>`;
}
function actionsHTML(x) {
  if (!theme(x)) return link(x.url, t('ext.visit'), 'btn');
  const on = isOn(x), s = store.state.THEMES;
  if (real(x) && s?.err) return html`<button class="ghost" type="button" data-action="ext-reload" data-focus="ext-go">${t('ext.reload')}</button>`;
  // 插件用不了时不给启用：选了也显示不出来。已经启用的随时能停用
  const wait = real(x) && (!!ui.ext.busy || !s || (!on && !!pluginGap(x)));
  return html`<button class="${on ? 'ghost' : 'btn'}" type="button" data-action="ext-use" data-focus="ext-go" ${wait ? 'disabled' : ''}>${real(x) && ui.ext.busy ? t('ext.switching') : t(on ? 'ext.off' : 'ext.on')}</button>`;
}
function noteOf(x) {
  const s = store.state.THEMES;
  if (real(x) && s?.err) return t('ext.readError', { error: s.err });
  if (pluginGap(x)) return t(`ext.plugin.${pluginGap(x)}`);
  return theme(x) ? t('ext.scope') : '';
}
// 正在用的主题不在目录里（目录更新时去掉了，或是用户自己装的），卡片上点不到，在这里停用
function lostHTML(agent) {
  const id = sceneOn();
  if (!live() || agent.id !== 'claude' || !id || (Object.hasOwn(cat().items, id) && theme(cat().items[id]))) return '';
  return html`<p class="ext-note">${t('ext.lost', { name: id })} <button class="linkbtn" type="button" data-action="ext-stop" ${ui.ext.busy ? 'disabled' : ''}>${t('ext.off')}</button></p>`;
}
function heroHTML(x) {
  return html`<section class="ext-preview" aria-label="${t('ext.preview', { name: nameOf(x) })}">
    ${sceneHTML(x)}
    <div class="ext-bar"><h2>${nameOf(x)}</h2>${momentsHTML(x)}<span class="sp"></span>
      ${theme(x) ? link(x.url, x.by ? say(x.by, lang()) : t('ext.visit')) : ''}${actionsHTML(x)}</div>
    <p class="ext-note">${noteOf(x)}${pluginGap(x) ? html` <button class="linkbtn" type="button" data-action="ext-plugin">${t(canUpdatePlugin(store.state) ? 'ext.plugin.update' : 'ext.plugin.open')}</button>` : ''}</p>
  </section>`;
}

/* ---------- 卡片 ---------- */
// 主题点了在上面预览
const sceneCardHTML = (x, cur) => html`<button type="button" class="ext-card" id="ext-${x.id}" data-action="ext-pick" data-v="${x.id}" aria-pressed="${bool(x === cur)}">
  <img src="${art(x.thumb)}" alt="" loading="lazy"><span class="ext-name">${nameOf(x)}</span>${isOn(x) ? html`<em>${t('ext.inUse')}</em>` : ''}</button>`;
// 别的点了去主页。图在别人的网站上，不带来源地址去取；整张放的那些，空出来的地方用同一张图铺底
const picHTML = x => (broken.has(x.id) ? html`<b aria-hidden="true">${[...nameOf(x)].slice(0, 2).join('')}</b>`
  : x.type === 'pet' ? html`<i class="ext-pet" style="background-image:url('${x.img}')"></i><img hidden src="${x.img}" alt="" data-shot="${x.id}" referrerpolicy="no-referrer">`
  : html`<img src="${x.img}" alt="" data-shot="${x.id}" loading="lazy" referrerpolicy="no-referrer">`);
const linkCardHTML = x => html`<a class="ext-card" id="ext-${x.id}" href="${x.url}" target="_blank" rel="noopener noreferrer">
  <span class="ext-pic" data-type="${x.type}" data-fit="${x.fit || ''}" ${x.fit === 'contain' && !broken.has(x.id) ? html`style="--shot:url('${x.img}')"` : ''}>${picHTML(x)}<span class="ext-go" aria-hidden="true">${icon('ext')}</span></span>
  <span class="ext-name">${nameOf(x)}${x.stars ? html`<span class="ext-star">★ ${starText(x.stars)}</span>` : ''}</span>${x.about ? html`<small>${say(x.about, lang())}</small>` : ''}</a>`;
// 推荐扩展：打开 Pigeon 仓库的新议题，标题和要填的几项先写好
const issueURL = () => `${REPO}/issues/new?${new URLSearchParams({ title: t('ext.submit.title'), body: t('ext.submit.body') })}`;
const submitHTML = () => html`<a class="ext-card ext-submit" href="${issueURL()}" target="_blank" rel="noopener"><span class="ext-pic">${icon('plus')}</span><span class="ext-name">${t('ext.submit')}</span><small>${t('ext.submit.how')}</small></a>`;

function bodyHTML() {
  if (!cat()) return html`<div class="body ext" data-part="ext"><p class="ext-note">${store.state.EXT_ERR ? html`${t('ext.loadError')} <button class="linkbtn" type="button" data-action="ext-load">${t('ext.reload')}</button>` : ''}</p></div>`;
  const { agent, shelf, items, x } = now();
  // 主题和宠物用小格子，别的用大图；这一栏全是大图时，第一件放得更大
  const small = items.filter(y => y.type !== 'item'), big = items.filter(y => y.type === 'item');
  const group = (list, cls, more = '') => html`<div class="ext-grid ${cls}" role="group" aria-label="${kindName(shelf)}">${list.map(y => (y.type === 'scene' ? sceneCardHTML(y, x) : linkCardHTML(y)))}${more}</div>`;
  return html`<div class="body ext" data-part="ext">
    <div class="ext-tabs">
      <div class="seg" role="group" aria-label="${t('ext.agents')}">${cat().agents.map(a => html`<button type="button" data-action="ext-agent" data-v="${a.id}" aria-pressed="${bool(a === agent)}">${brand(a.id)}${say(a.name, lang())}</button>`)}</div>
      <div class="ext-kinds" role="group" aria-label="${t('ext.kinds')}">${agent.shelves.map(s => html`<button type="button" data-action="ext-kind" data-v="${s.kind}" aria-pressed="${bool(s === shelf)}">${icon(KIND_IC[s.kind] || 'puzzle')}${kindName(s)}</button>`)}</div>
    </div>
    ${lostHTML(agent)}${x ? heroHTML(x) : ''}
    ${small.length ? html`${group(small, 'small')}<h2 class="ext-more">${t('ext.more')}</h2>` : ''}
    ${group(big, !small.length && big.length > 2 ? 'lead' : '', submitHTML())}
    ${agent.sites.length ? html`<p class="ext-sites"><span>${t('ext.sites')}</span>${agent.sites.map(([n, u]) => link(u, say(n, lang())))}</p>` : ''}
    <p class="ext-note">${t('ext.source')}${cat().date ? ` ${t('ext.updated', { date: fmtDate(new Date(`${cat().date}T12:00:00`).getTime()) })}` : ''}</p>
  </div>`;
}

// 应用里先显示本机有的那份，再去网上看有没有更新的。演示页读同目录的文件
async function load() {
  if (live()) return store.loadExtensions();
  if (cat()) return;
  try {
    const res = await fetch('ext/catalog.json'), v = res.ok && readCatalog(await res.json());
    if (!v) throw new Error();
    store.set('EXT_ERR', '', true); store.set('EXT', v);
  } catch { store.set('EXT_ERR', '1'); }
}

export function mountExtensions(main) {
  const head = () => html`<div class="head" data-part="ext-head"><h1>${t('nav.ext')}</h1>${live() ? '' : html`<span class="badge">${t('ext.demo')}</span>`}</div>`;
  patch(main, html`${head()}${bodyHTML()}`);
  // 就地改：换选中、换时段时，没变的动画和滚动位置都留着
  const draw = () => { mpart(main, 'ext-head', head()); mpart(main, 'ext', bodyHTML()); };
  broken.clear();
  const noImg = e => { const id = e.target.dataset?.shot; if (id && !broken.has(id)) { broken.add(id); draw(); } };
  main.addEventListener('error', noImg, true);
  const off = store.on(['ui.ext', 'THEMES', 'EXT', 'EXT_ERR', 'SETUP'], draw);
  if (live()) store.loadThemes();
  load();
  const clock = setInterval(draw, 60000);
  return () => { off(); clearInterval(clock); main.removeEventListener('error', noImg, true); };
}

const ERRORS = ['busy', 'cli', 'missing', 'failed', 'stuck', 'config', 'plugin', 'undo'];
// 应用里真的切换。成没成以应用回来的状态为准
async function switchTheme(id) {
  if (ui.ext.busy) return;
  const before = sceneOn(), x = cat().items[id || before];
  store.set('ui.ext.busy', id || before);
  try {
    await store.setTheme(id);
    toast(t(id ? 'ext.live.on' : 'ext.live.off', { name: x ? nameOf(x) : id || before }), { label: t('conn.toast.undo'), run: undoTheme });
  } catch (e) { failed(e); } finally { store.set('ui.ext.busy', ''); }
}
async function undoTheme() {
  if (ui.ext.busy) return;
  store.set('ui.ext.busy', 'undo');
  try { await store.undoTheme(); toast(t('ext.live.undone')); } catch (e) { failed(e); } finally { store.set('ui.ext.busy', ''); }
}
const failed = e => toast(ERRORS.includes(e.body?.code) ? t(`ext.err.${e.body.code}`) : e.message);

export function initExtensions(s) {
  store = s; ui = s.state.ui;
  const st = s.state;
  const open = (key, v) => { store.set('ui.ext.pick', '', true); store.set(`ui.ext.${key}`, v); };
  registerAll({
    // 换一家就看它最有看头的那一栏，也就是目录里的第一栏
    'ext-agent': ({ d }) => { store.set('ui.ext.kind', '', true); open('agent', d.v); },
    'ext-kind': ({ d }) => open('kind', d.v),
    'ext-moment': ({ d }) => store.set('ui.ext.moment', d.v),
    'ext-pick': ({ el, d }) => {
      store.set('ui.ext.pick', d.v);
      el.closest('main')?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    },
    'ext-reload': () => store.loadThemes(),
    'ext-load': load,
    'ext-stop': () => switchTheme(''),
    // 有新版就当场更新，没装或更新不了的去接入页处理
    'ext-plugin': async () => {
      if (!canUpdatePlugin(st)) return store.setView('conn');
      await updatePlugin(store);
      await store.loadThemes();
      toast(t(st.THEMES.plugin === 'ready' ? 'ext.plugin.done' : 'ext.plugin.failed'));
    },
    // 演示页只记在页面上，不碰本机的 agent
    'ext-use': () => {
      const { x } = now(), before = ui.ext.scene, put = v => store.set('ui.ext.scene', v);
      if (real(x)) return void switchTheme(isOn(x) ? '' : x.id);
      const on = !isOn(x);
      put(on ? x.id : '');
      toast(t(on ? 'ext.toast.on' : 'ext.toast.off', { name: nameOf(x) }), { label: t('conn.toast.undo'), run: () => put(before) });
    },
  });
}
