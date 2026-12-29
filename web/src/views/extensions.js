// 扩展：各家 agent 的主题、宠物、插件、skills、MCP，一处看效果。
// 内容全在目录里（ext/catalog.json，应用里可能是联网取来的新版），这里只管怎么摆。格式和怎么加见 docs/EXTENSIONS.md。
// 每一件按应用现在会的动作分三级：use 应用自己切换（现在只有 Claude 主题），ask 把话写好交给 agent、由用户自己发，open 只能去看。
// 选中的状态在 ui.ext：agent、kind 看哪一栏，pick 正在看哪件，moment 时段（auto 跟着时钟），scene 演示里启用着的 Claude 主题，busy 正在切换。
import { html, bool } from '../html.js';
import { t, lang, fmtDate } from '../i18n.js';
import { icon, brand } from '../icons.js';
import { patch, mpart, reduce } from '../dom.js';
import { takes } from '../core/route.js';
import { readCatalog, say, actOf, levelOf, agentOf, shelfOf, itemsOf, pickedOf, momentOf, starText } from '../core/extensions.js';
import { registerAll } from '../actions.js';
import { REPO } from './settings.js';
import { canUpdatePlugin, updatePlugin } from './release.js';
import { toast } from './toast.js';

let store, ui;
const KIND_IC = { theme: 'look', pet: 'bird', plugin: 'puzzle', skill: 'wand', mcp: 'plug', status: 'term' };
const live = () => store.state.mode === 'live';
const cat = () => store.state.EXT;
const now = () => { const agent = agentOf(cat(), ui.ext.agent), shelf = shelfOf(agent, ui.ext.kind), items = itemsOf(cat(), shelf); return { agent, shelf, items, x: pickedOf(items, ui.ext.pick) }; };
const nameOf = x => say(x.name, lang());
// 目录里新加的类别，应用还没有名字和图标时用目录写的
const kindName = s => (Object.hasOwn(KIND_IC, s.kind) ? t(`ext.kind.${s.kind}`) : say(s.name, lang()) || s.kind);
// 演示页照 Mac 应用现在会的来
const act = x => actOf(x, live() ? store.state.SETUP?.capabilities : { claudeThemes: true });
const level = x => levelOf(act(x));
const theme = x => act(x) === 'claude-theme';
const real = x => live() && theme(x);
const sceneOn = () => (live() ? store.state.THEMES?.theme || '' : ui.ext.scene);
// Claude 里的 Pigeon 插件没装或是旧版时，选了也显示不出来：none、old，能用时是空的
const pluginGap = x => { const s = store.state.THEMES; return real(x) && s && !s.err && s.plugin !== 'ready' ? s.plugin : ''; };
const isOn = x => theme(x) && sceneOn() === x.id;
// 主题的画面：应用里经本机服务读（可能是缓存的），演示页直接读文件
const art = f => `${live() ? `/api/extensions/file/${f.file.split('/').pop()}` : f.file}?v=${f.sha256.slice(0, 8)}`;
const link = (href, text, cls = 'extl') => html`<a class="${cls}" href="${href}" target="_blank" rel="noopener noreferrer">${text}${icon('ext')}</a>`;
// 图在别人的网站上，不带来源地址去取
const shot = (url, x) => html`<img src="${url}" alt="${t('ext.shot', { name: nameOf(x) })}" data-fit="${x.fit || 'cover'}" loading="lazy" referrerpolicy="no-referrer">`;
const petHTML = x => html`<i class="ext-pet" style="background-image:url('${x.img}')"></i>`;

/* ---------- 大预览 ---------- */
function sceneHTML(x) {
  const m = momentOf(x, ui.ext.moment, new Date().getHours());
  return html`<div class="ext-win" data-dark="${bool(m.dark)}" style="--tint:${m.tint};--glass:${Math.round(m.opacity * 100)}%">
    <img src="${art(m)}" alt="">
    <div class="ext-side" aria-hidden="true"><b>Claude</b><i></i><i></i><i></i><i></i></div>
    <div class="ext-chat" aria-hidden="true"><p class="me">${t('ext.chat.ask')}</p><p>${t('ext.chat.reply')}</p><div class="ext-box">${t('ext.chat.box')}</div></div>
  </div>`;
}
const petStageHTML = x => html`<div class="ext-win ext-desk">
  <div class="ext-chat" aria-hidden="true"><p class="me">${t('ext.chat.ask')}</p><p>${t('ext.chat.reply')}</p><div class="ext-box">${t('ext.chat.box')}</div></div>${petHTML(x)}</div>`;

function momentsHTML(x) {
  if (x.type !== 'scene' || x.moments.length < 2) return '';
  const cur = x.moments.find(y => y.id === ui.ext.moment)?.id || 'auto';
  return html`<div class="seg" role="group" aria-label="${t('ext.moment')}">${[['auto', t('ext.moment.auto')], ...x.moments.map(y => [y.id, say(y.name, lang())])].map(([id, name]) => html`<button type="button" data-action="ext-moment" data-v="${id}" aria-pressed="${bool(cur === id)}">${name}</button>`)}</div>`;
}
function actionsHTML(x) {
  if (level(x) === 'open') return link(x.url, t('ext.visit'), 'btn');
  if (level(x) === 'ask') return html`<button class="btn" type="button" data-action="ext-ask" data-focus="ext-go">${icon('send')}${t('ext.ask')}</button>`;
  const on = isOn(x), s = store.state.THEMES;
  if (real(x) && s?.err) return html`<button class="ghost" type="button" data-action="ext-reload" data-focus="ext-go">${t('ext.reload')}</button>`;
  const wait = real(x) && (!!ui.ext.busy || !s);
  return html`<button class="${on ? 'ghost' : 'btn'}" type="button" data-action="ext-use" data-focus="ext-go" ${wait ? 'disabled' : ''}>${real(x) && ui.ext.busy ? t('ext.switching') : t(on ? 'ext.off' : 'ext.on')}</button>`;
}
function noteOf(x) {
  const s = store.state.THEMES;
  if (real(x) && s?.err) return t('ext.readError', { error: s.err });
  if (pluginGap(x)) return t(`ext.plugin.${pluginGap(x)}`);
  if (level(x) === 'use') return t('ext.scope');
  if (level(x) === 'open') return t('ext.how.site');
  return x.type === 'pet' ? t('ext.petScope') : t(`ext.how.${x.how || 'script'}`);
}
function heroHTML(x) {
  return html`<section class="ext-preview" aria-label="${t('ext.preview', { name: nameOf(x) })}">
    ${x.type === 'scene' ? sceneHTML(x) : x.type === 'pet' ? petStageHTML(x) : html`<div class="ext-win ext-shot" style="--shot:url('${x.img}')">${shot(x.full, x)}</div>`}
    <div class="ext-bar"><h2>${nameOf(x)}</h2>${x.stars ? html`<span class="ext-star">★ ${starText(x.stars)}</span>` : ''}${momentsHTML(x)}<span class="sp"></span>
      ${level(x) === 'open' ? '' : link(x.url, x.by ? say(x.by, lang()) : x.url.startsWith('https://github.com/') ? 'GitHub' : t('ext.visit'))}${actionsHTML(x)}</div>
    ${x.about ? html`<p>${say(x.about, lang())}</p>` : ''}
    <p class="ext-note">${noteOf(x)}${pluginGap(x) ? html` <button class="linkbtn" type="button" data-action="ext-plugin">${t(canUpdatePlugin(store.state) ? 'ext.plugin.update' : 'ext.plugin.open')}</button>` : ''}</p>
  </section>`;
}

/* ---------- 卡片 ---------- */
const cardHTML = (x, cur) => html`<button type="button" class="ext-card" data-type="${x.type}" data-action="ext-pick" data-v="${x.id}" aria-pressed="${bool(x === cur)}">
  ${x.type === 'scene' ? html`<img src="${art(x.thumb)}" alt="" loading="lazy">` : x.type === 'pet' ? html`<span class="ext-petbox">${petHTML(x)}</span>` : shot(x.img, x)}
  <span class="ext-name">${nameOf(x)}</span>${x.type === 'item' ? html`<small>${x.stars ? `★ ${starText(x.stars)} · ` : ''}${t(`ext.tag.${x.how === 'patch' && level(x) === 'ask' ? 'patch' : level(x)}`)}</small>` : ''}
  ${isOn(x) ? html`<em>${t('ext.inUse')}</em>` : ''}</button>`;
// 推荐扩展：打开 Pigeon 仓库的新议题，标题和要填的几项先写好
const issueURL = () => `${REPO}/issues/new?${new URLSearchParams({ title: t('ext.submit.title'), body: t('ext.submit.body') })}`;
const submitHTML = () => html`<a class="ext-card ext-submit" href="${issueURL()}" target="_blank" rel="noopener"><span class="ext-petbox">${icon('plus')}</span><span class="ext-name">${t('ext.submit')}</span><small>${t('ext.submit.how')}</small></a>`;

function bodyHTML() {
  if (!cat()) return html`<div class="body ext" data-part="ext"><p class="ext-note">${store.state.EXT_ERR ? html`${t('ext.loadError')} <button class="linkbtn" type="button" data-action="ext-load">${t('ext.reload')}</button>` : ''}</p></div>`;
  const { agent, shelf, items, x } = now();
  const ready = items.filter(y => y.type !== 'item'), rest = items.filter(y => y.type === 'item');
  const group = (list, cls, more = '') => html`<div class="ext-grid ${cls}" data-kind="${shelf.kind}" role="group" aria-label="${kindName(shelf)}">${list.map(y => cardHTML(y, x))}${more}</div>`;
  return html`<div class="body ext" data-part="ext">
    <div class="ext-tabs">
      <div class="seg" role="group" aria-label="${t('ext.agents')}">${cat().agents.map(a => html`<button type="button" data-action="ext-agent" data-v="${a.id}" aria-pressed="${bool(a === agent)}">${brand(a.id)}${say(a.name, lang())}</button>`)}</div>
      <div class="ext-kinds" role="group" aria-label="${t('ext.kinds')}">${agent.shelves.map(s => html`<button type="button" data-action="ext-kind" data-v="${s.kind}" aria-pressed="${bool(s === shelf)}">${icon(KIND_IC[s.kind] || 'puzzle')}${kindName(s)}</button>`)}</div>
    </div>
    ${heroHTML(x)}
    ${ready.length ? html`${group(ready, 'small')}<h2 class="ext-more">${t('ext.more')}</h2>` : ''}
    ${group(rest, '', submitHTML())}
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
  const off = store.on(['ui.ext', 'THEMES', 'EXT', 'EXT_ERR', 'SETUP'], draw);
  if (live()) store.loadThemes();
  load();
  const clock = setInterval(draw, 60000);
  return () => { off(); clearInterval(clock); };
}

// 应用里真的切换。成没成以应用回来的状态为准
async function switchTheme(id, undo = true) {
  if (ui.ext.busy) return;
  const before = sceneOn(), x = cat().items[id || before];
  store.set('ui.ext.busy', id || before);
  try {
    await store.setTheme(id);
    toast(t(id ? 'ext.live.on' : 'ext.live.off', { name: x ? nameOf(x) : id || before }), undo ? { label: t('conn.toast.undo'), run: () => switchTheme(before, false) } : undefined);
  } catch (e) {
    const code = e.body?.code;
    toast(['busy', 'cli', 'missing', 'failed'].includes(code) ? t(`ext.err.${code}`) : e.message);
  } finally { store.set('ui.ext.busy', ''); }
}

export function initExtensions(s) {
  store = s; ui = s.state.ui;
  const st = s.state;
  const open = (key, v) => { store.set('ui.ext.pick', '', true); store.set(`ui.ext.${key}`, v); };
  registerAll({
    'ext-agent': ({ d }) => open('agent', d.v),
    'ext-kind': ({ d }) => open('kind', d.v),
    'ext-moment': ({ d }) => store.set('ui.ext.moment', d.v),
    'ext-pick': ({ el, d }) => {
      store.set('ui.ext.pick', d.v);
      el.closest('main')?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    },
    'ext-reload': () => store.loadThemes(),
    'ext-load': load,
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
    // 只把话写进快速派活，不替用户发
    'ext-ask': () => {
      const { agent, x } = now(), k = `${agent.id}@${st.home}`;
      store.setDraft(t('ext.askText', { name: nameOf(x), url: x.url }));
      store.compose({ target: takes(st, k) ? k : store.target() });
    },
  });
}
