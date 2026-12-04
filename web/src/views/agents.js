// 接入页里“添加 agent”这一套：添加的面板、每家卡片上的接法和更多设置、“Pigeon 改过的文件”。
// 数据：state.AGS（GET /api/agents，插件的 pigeon agents list 换成界面的样子，见 backend/adapt.js 的 agentsFromWire），
//       state.CHG（GET /api/changes，改过的文件）。演示模式由 backend/demo.js 在内存里模拟。
// 界面状态：ui.conn.add 添加面板（step pick 挑一家 / confirm 看会改什么、选一两项再确认）、ui.conn.rmag 等确认移除的那家、
//          ui.conn.test 每家“试一下”的结果、ui.conn.chg 改过的文件（open 展开对比的那笔、cmp 跟改完比还是跟现在比、ask 等确认还原的那笔、ag 只看哪家）。
import { html, raw, bool } from '../html.js';
import { icon, brand } from '../icons.js';
import { AG } from '../core/labels.js';
import { lineDiff, hunks, diffCount } from '../core/diff.js';
import { whenZh } from '../core/time.js';
import { registerAll } from '../actions.js';
import { toast, after } from './toast.js';
import { toWire, fromWire, mcpPresent } from '../backend/adapt.js';

let store, st, ui;
const live = () => st.mode === 'live';
const A = () => st.AGS || { list: [], custom: [], other: {}, wrapper: '' };
export const famOf = a => [...A().list, ...A().custom].find(f => f.a === a) || null;
const filePlaces = f => f.places.filter(p => p.kind !== 'manual');
const SURF = { cli: '命令行', desktop: '桌面端', both: '命令行和桌面端' };
const SEND = [['ask', '先问我'], ['yes', '直接派'], ['no', '不行']];
const READ = [['off', '不行'], ['masked', '打码后能读']];
const ago = t => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 90 ? '刚刚' : s < 3600 ? `${Math.round(s / 60)} 分钟前` : s < 86400 ? `${Math.round(s / 3600)} 小时前` : whenZh(t); };
const copyBox = (text, label = '复制') => html`<span class="cmdbox"><code>${text}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${text}">${label}</button></span>`;

/* ---------- 对比 ---------- */
export function diffHTML(before, after, { ctx = 3, title = '' } = {}) {
  const d = lineDiff(before, after), n = diffCount(d), h = hunks(d, ctx);
  if (!n.add && !n.del) return html`<p class="mut dfnone">${title ? title + '：' : ''}一样，没有改动</p>`;
  return html`<div class="dfwrap">${title ? html`<div class="dfhead"><span>${title}</span><span class="sp"></span><span class="dfn"><b class="add">+${n.add}</b> <b class="del">−${n.del}</b></span></div>` : ''}
    <pre class="diff" role="region" aria-label="改动对比">${h.map(x => (x.t === '…' ? html`<span class="dl skip">⋯ ${x.n} 行没变</span>`
      : html`<span class="dl ${x.t === '+' ? 'add' : x.t === '-' ? 'del' : ''}"><i aria-hidden="true">${x.t === ' ' ? '' : x.t}</i>${x.s || ' '}</span>`))}</pre></div>`;
}

/* ---------- 添加的面板 ---------- */
function pickHTML() {
  const fams = [...A().list].sort((x, y) => (!!x.added - !!y.added) || (!!y.detected - !!x.detected));
  const card = f => html`<button type="button" class="agpick ${f.added ? 'done' : ''}" data-action="ag-pick" data-id="${f.id}" ${f.added ? raw('disabled') : ''}>
      <span class="g">${brand(f.a)}</span><span class="agp-t"><b>${f.name}</b>${f.added ? html`<em class="ok">已添加</em>` : f.detected ? html`<em data-tip="${f.detectedBy.join('、') || '这台 Mac 上找到了它'}">本机有</em>` : ''}</span>
      <small>${f.blurb}</small></button>`;
  return html`<p class="mut agp-lead">挑一个。Pigeon 只往它的配置里加一项指向 Pigeon 的 MCP 服务，改之前先给你看会改哪几行，确认了才写。</p>
    <div class="agpicks">${fams.map(card)}
      <button type="button" class="agpick other" data-action="ag-pick" data-id="other"><span class="g"><i class="agmono" style="--c:var(--mut)">+</i></span><span class="agp-t"><b>别的支持 MCP 的客户端</b></span><small>Pigeon 不替你改文件：给出要加的那几行，你自己放进它的 MCP 配置。</small></button>
    </div>`;
}

function fileHTML(fp) {
  if (fp.error) return html`<div class="agfile bad"><b class="mono">${fp.file}</b><p class="bad">${fp.error}</p></div>`;
  return html`<div class="agfile"><div class="agf-head"><b class="mono">${fp.file}</b>${fp.exists ? '' : html`<span class="chip2">新建</span>`}${fp.already ? html`<span class="chip2" data-tip="里面已经有一项 pigeon，会原位换成新的写法">已经有了，换成新的</span>` : ''}<span class="sp"></span><small class="mut">${fp.label}</small></div>
    ${fp.same ? html`<p class="mut">已经是这样了，不用改。</p>` : diffHTML(fp.before, fp.after, { ctx: 2 })}
    ${fp.restart ? html`<small class="mut">加好以后：${fp.restart}。</small>` : ''}</div>`;
}
function manualHTML(m) {
  const cmds = m.commands || [];
  return html`<div class="agfile manual"><div class="agf-head"><b>${m.label}</b><span class="chip2">要你自己做</span></div>
    ${m.how ? html`<p class="mut">${m.how}</p>` : ''}
    ${cmds.map(c => copyBox(c))}
    ${m.json ? html`<p class="mut">放进它的 MCP 配置（JSON 写法，大多数客户端都是这样；键名可能是 mcpServers 或 servers）：</p><div class="snip"><pre class="mono">${m.json}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.json}">复制</button></div>
      <p class="mut">TOML 写法（像 Codex 那样的）：</p><div class="snip"><pre class="mono">${m.toml}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.toml}">复制</button></div>
      <p class="mut">只要一条命令的：</p>${copyBox(m.command)}` : ''}</div>`;
}

function confirmHTML(ad) {
  if (ad.agent === 'other') {
    const p = ad.plan;
    return html`<h3>它叫什么</h3><input class="field2" data-action="ag-name" data-focus="ag-name" maxlength="24" value="${ad.name || ''}" placeholder="比如 Zed、Warp" autocomplete="off" aria-label="客户端的名字">
      <small class="mut">Pigeon 用这个名字认出是它：写进那几行的 --client 里。认不出的客户端也能用，但当不了指挥，派的活一律先等你放行。</small>
      ${p && p.ok ? manualHTML(p.manual[0]) : p && p.error ? html`<p class="bad">${p.error}</p>` : ''}
      <h3>它能往外派活吗</h3>${segHTML('ag-send', SEND, ad.send)}`;
  }
  const f = famOf(fromWire(ad.agent)); if (!f) return '';
  const ps = f.places, many = ps.length > 1;
  const p = ad.plan;
  const mcpable = ps.some(x => x.kind !== 'manual') || f.id === 'deepseek';
  return html`<div class="agsum"><span class="g">${brand(f.a)}</span><div><b>${f.name}</b><small class="mut">${f.blurb}</small></div></div>
    ${many ? html`<h3>接哪儿 <small class="mut">命令行和桌面端的配置分开时各接各的，在 Pigeon 里算同一个 agent</small></h3>
      <div class="agplaces">${ps.map(x => html`<label class="agplace"><input type="checkbox" data-action="ag-place" data-id="${x.id}" ${ad.places.includes(x.id) ? raw('checked') : ''}><span><b>${x.label}</b><small class="mut">${SURF[x.surface] || ''}${x.file ? html` · <span class="mono">${x.file}</span>` : x.kind === 'manual' ? ' · 要你自己做' : ''}</small></span></label>`)}</div>` : ''}
    ${mcpable ? html`<h3>它能往外派活吗 <small class="mut">不是指挥时。指挥派活不用问；往别的电脑发照样先问你</small></h3>${segHTML('ag-send', SEND, ad.send)}` : ''}
    <h3>会改这些文件 <small class="mut">只加 Pigeon 这一项，别的一个字不动；改之前存一份原文，能在“改过的文件”里看对比、一键还原</small></h3>
    ${ad.busy && !p ? html`<p class="mut" role="status">在看会改什么…</p>` : ''}
    ${p && !p.ok ? html`<p class="bad">${p.error}</p>` : ''}
    ${p && p.ok ? html`${p.files.length ? p.files.map(fileHTML) : html`<p class="mut">不用改任何文件。</p>`}${(p.manual || []).map(manualHTML)}` : ''}`;
}
const segHTML = (action, opts, cur) => html`<span class="seg" role="group">${opts.map(([v, l]) => html`<button type="button" data-action="${action}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>`;

export function addSheetHTML() {
  const ad = ui.conn.add;
  if (!ad) return html`<div data-part="agsheet"></div>`;
  const p = ad.plan, n = p && p.ok ? p.files.filter(x => !x.error && !x.same).length : 0;
  const ready = ad.step === 'confirm' && p && p.ok && !ad.busy && !(p.files || []).some(x => x.error);
  const label = ad.agent === 'other' ? '记下来' : n ? `确认，改这 ${n} 个文件` : '确认添加';
  return html`<div data-part="agsheet"><div class="scrim" data-action="ag-close"></div>
    <div class="sheet agsheet" role="dialog" aria-label="添加 agent">
      <div class="sheet-head"><h2>添加 agent</h2><span class="dots"><i class="${ad.step === 'pick' ? 'on' : ''}"></i><i class="${ad.step === 'confirm' ? 'on' : ''}"></i></span><span class="sp"></span><button class="x" type="button" data-action="ag-close" aria-label="关闭">×</button></div>
      <div class="sheet-body">${ad.step === 'pick' ? pickHTML() : confirmHTML(ad)}${ad.err ? html`<p class="bad" role="alert">${ad.err}</p>` : ''}</div>
      <div class="sheet-foot">${ad.step === 'confirm' ? html`<button class="ghost" type="button" data-action="ag-back">上一步</button>` : ''}<span class="sp"></span>
        ${ad.step === 'confirm' ? html`<button class="btn" type="button" data-action="ag-go" ${ready ? '' : raw('disabled')}>${ad.busy && p ? '在改…' : label}</button>` : ''}</div>
    </div></div>`;
}

/* ---------- 卡片上：接在哪儿、最近一次连上来、试一下 ---------- */
// 接法一行行：每个位置写着配置里那一项在不在；手动的给命令
export function placesHTML(f) {
  if (!f) return '';
  const lb = (t, tip) => html`<span class="lb" ${tip ? html`data-tip="${tip}"` : ''}>${t}</span>`;
  const rows = f.places.filter(p => p.kind !== 'manual' || f.custom).map(p => {
    const s = p.st || {};
    const state = s.error ? html`<span class="bad">${s.error}</span>`
      : s.present ? html`<span class="ok">已接上：${p.file} 里有 Pigeon 这一项${s.old ? '（旧写法，重新添加一次换成新的）' : ''}</span>`
      : (f.added?.places || []).includes(p.id) ? html`<span class="warn">${p.file} 里 Pigeon 那一项不见了 <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">重新加上</button></span>`
      : html`<span class="mut">没接 <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">也接上</button></span>`;
    return html`${lb(SURF[p.surface] ? `MCP · ${SURF[p.surface]}` : 'MCP', p.label)}${state}`;
  });
  if (f.custom) rows.push(html`${lb('MCP', '自己接的：Pigeon 没改它的文件')}<span class="cmdcol"><span class="mut">把这几行加进它的 MCP 配置（Pigeon 不替你改）：</span>${copyBox(f.snippets?.command || '')}</span>`);
  const seen = f.seen;
  if (seen || mcpPresent(f) || f.custom) rows.push(html`${lb('连上来过', '它最近一次和 Pigeon 的 MCP 服务握手')}<span class="${seen ? 'mut' : 'warn'}">${seen ? `${ago(seen.at)} · ${seen.clientName || '没报名字'} ${seen.clientVersion || ''}${seen.place && f.places.length > 1 ? ` · ${(f.places.find(x => x.id === seen.place) || {}).label || seen.place}` : ''}` : (mcpPresent(f) || f.custom ? `还没连上来过：${(filePlaces(f)[0] || {}).restart || '在它里面新开一个对话'}，问一句“pigeon 有哪些工具”` : '还没接 MCP')}</span>`);
  const t = (ui.conn.test || {})[f.id];
  if (t) rows.push(html`${lb('试一下')}<span class="${t.busy ? 'mut' : t.ok ? 'ok' : 'bad'}" role="status">${t.busy ? '在试…' : t.ok ? `Pigeon 这边的入口能用：${(t.tools || []).length} 个工具。${t.seen ? `它最近一次连上来是 ${ago(t.seen.at)}（${t.seen.clientName || '没报名字'}）` : '它还没连上来过'}` : t.error}</span>`);
  return rows;
}

// 卡片右上角：试一下、看改动、移除
export function cardActionsHTML(f) {
  if (!f) return '';
  const canTest = mcpPresent(f) || f.custom;
  return html`${canTest ? html`<button type="button" class="chip2" data-action="ag-test" data-id="${f.id}" data-tip="经 Pigeon 的 MCP 入口握一次手，再看它最近一次连上来是什么时候">${icon('plug')}<span>试一下</span></button>` : ''}
    ${f.custom ? '' : html`<button type="button" class="chip2" data-action="chg-of" data-id="${f.id}" data-tip="Pigeon 为它改过哪些文件">${icon('undo')}<span>改动</span></button>`}
    <button type="button" class="ghost icon" data-action="ag-rm" data-id="${f.id}" data-tip="移除：只去掉 Pigeon 加的那一项">${icon('x')}</button>`;
}
export function removeAskHTML(f) {
  if (!f || ui.conn.rmag !== f.id) return '';
  const files = filePlaces(f).filter(p => p.st?.present).map(p => p.file);
  return html`<div class="rmask" role="alert"><p>移除 ${f.name}：${files.length ? html`只去掉 <span class="mono">${files.join('、')}</span> 里 Pigeon 加的那一项，别的不动（记在“改过的文件”里，能还原）。` : '它的配置里没有 Pigeon 加的东西，只是不再在这里列出来。'}它的设置留着，再加回来还在。${st.lead?.agent === f.a ? '它现在是指挥，移除后由你自己当指挥。' : ''}</p>
    <span><button class="btn danger sm" type="button" data-action="ag-rm-ok" data-id="${f.id}">确认移除</button><button class="ghost sm" type="button" data-action="ag-rm" data-id="">取消</button></span></div>`;
}

// 更多设置里的一块：能不能派活、能不能读别家的对话
export function prefsHTML(f) {
  if (!f) return '';
  const lb = (t, tip) => html`<span class="lb" data-tip="${tip}">${t}</span>`;
  return html`<h4>经 MCP 来的时候</h4>
    ${lb('能往外派活吗', '它不是指挥时，经 MCP 往外派的活怎么办。指挥派活不用问；往别的电脑发照样先问你')}<span>${segHTML2(f.id, 'send', SEND, f.prefs.send)}</span>
    ${lb('能读别家的对话吗', '让它用 pigeon_conversation 读别的 agent（Codex、Claude Code、DeepSeek Harness）的对话。只给最近几条你说的话和回答，不含工具输出；疑似密钥一律打码；每读一次都记下来')}<span>${segHTML2(f.id, 'read', READ, f.prefs.read)}${f.prefs.read === 'masked' ? html` <small class="mut">只给最近 20 条，密钥打码</small>` : ''}</span>
    ${lb('当指挥', '同一时间只有一个指挥：它读分派规则、负责拆活')}<span>${st.lead?.kind === 'agent' && st.lead.agent === f.a ? html`<span class="ok">现在就是指挥</span>` : html`<button class="ghost sm" type="button" data-action="ag-lead" data-a="${f.a}">让它当指挥</button>`}</span>`;
}
const segHTML2 = (id, k, opts, cur) => html`<span class="seg" role="group">${opts.map(([v, l]) => html`<button type="button" data-action="ag-pref" data-id="${id}" data-k="${k}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>`;

/* ---------- Pigeon 改过的文件 ---------- */
const NOW = { same: ['之后没再改过', ''], changed: ['之后又改过', 'warn'], gone: ['文件现在不在了', 'warn'], unknown: ['旧备份', ''] };
function chgRow(e) {
  const C = ui.conn.chg || {}, open = C.open === e.id, ask = C.ask === e.id;
  const restored = !!e.restoredBy, legacy = e.op === 'legacy';
  const tag = restored ? html`<span class="chip2 ok">已还原</span>` : NOW[e.now] ? html`<span class="chip2 ${NOW[e.now][1]}">${NOW[e.now][0]}</span>` : '';
  const d = open ? (C.detail && C.detail.id === e.id ? C.detail : null) : null;
  const cmp = C.cmp || 'after';
  let body = '';
  if (open) {
    if (!d) body = html`<p class="mut" role="status">在读…</p>`;
    else if (legacy) body = diffHTML(d.beforeText, d.currentText, { title: '旧备份 → 现在' });
    else body = html`${e.now === 'changed' ? html`<span class="seg" role="group"><button type="button" data-action="chg-cmp" data-v="after" aria-pressed="${bool(cmp === 'after')}">Pigeon 改了什么</button><button type="button" data-action="chg-cmp" data-v="now" aria-pressed="${bool(cmp === 'now')}">改之前 → 现在</button></span>` : ''}
      ${cmp === 'now' && e.now === 'changed' ? diffHTML(d.beforeText, d.currentText, { title: '改之前 → 现在' }) : diffHTML(d.beforeText, d.afterText, { title: `改之前 → 改之后（${e.op === 'remove' ? '去掉了' : e.op === 'restore' ? '还原' : '加了'}）` })}`;
  }
  const askText = legacy ? '这是 0.5.0 之前留的旧备份，不知道当时改了哪几行，只能整份换回旧的样子，会盖掉之后的改动（现在的样子会另记一笔，能再换回来）。'
    : e.now === 'same' ? '文件从那以后没被动过：整份换回改之前的样子，逐字节一样。'
    : e.now === 'gone' ? '这个文件现在不在了：整份换回改之前的样子。'
    : '这个文件在那之后又改过：只撤掉 Pigeon 那一项，你后来的改动留着。';
  return html`<div class="chg ${restored ? 'done' : ''}">
    <div class="chg-row"><span class="chg-when mono">${whenZh(e.at)}</span>${e.agent ? html`<span class="g sm">${brand(fromWire(e.agent))}</span>` : ''}<span class="chg-main"><b class="mono">${e.file}</b><small class="mut">${e.why}</small></span>${tag}<span class="sp"></span>
      <button class="ghost sm" type="button" data-action="chg-open" data-id="${e.id}" aria-expanded="${bool(open)}">${open ? '收起' : '对比'}</button>
      ${restored ? '' : html`<button class="ghost sm" type="button" data-action="chg-ask" data-id="${ask ? '' : e.id}">还原</button>`}</div>
    ${ask ? html`<div class="rmask"><p>${askText}</p><span><button class="btn sm ${legacy || e.now === 'gone' ? 'danger' : ''}" type="button" data-action="chg-restore" data-id="${e.id}" data-force="${legacy || e.now === 'gone' ? '1' : ''}">${legacy ? '整份换回' : '还原'}</button><button class="ghost sm" type="button" data-action="chg-ask" data-id="">取消</button></span></div>` : ''}
    ${open ? html`<div class="chg-body">${body}</div>` : ''}</div>`;
}
export const changesHTML = () => html`<div data-part="chg">${changesInner()}</div>`;
function changesInner() {
  const C = st.CHG, filt = (ui.conn.chg || {}).ag || '';
  if (!C) { setTimeout(() => store.loadChanges?.()); return html`<p class="mut" role="status">在读…</p>`; }
  if (C.err && !C.list) return html`<p class="bad">${C.err} <button class="linkbtn" type="button" data-action="chg-reload">再试一次</button></p>`;
  const list = (C.list || []).filter(e => !filt || e.agent === filt);
  const name = filt ? (famOf(fromWire(filt))?.name || filt) : '';
  return html`${filt ? html`<p class="chgfilt"><span class="chip2">只看 ${name}<button class="mx" type="button" data-action="chg-of" data-id="" aria-label="看全部">${icon('x')}</button></span></p>` : ''}
    ${list.length ? html`<div class="panel chgs">${list.map(chgRow)}</div>` : html`<p class="note">${filt ? `Pigeon 还没为 ${name} 改过文件。` : 'Pigeon 还没改过别的应用的文件。'}</p>`}
    <p class="note">每次改别的应用的配置，Pigeon 都先把原文存进 <span class="mono">~/.pigeon/changes</span>，不在别人的目录里留备份。命令行里也能看：<span class="mono">pigeon changes</span>、<span class="mono">pigeon changes show &lt;编号&gt;</span>、<span class="mono">pigeon changes restore &lt;编号&gt;</span>。</p>`;
}

/* ---------- 动作 ---------- */
async function replan() {
  const ad = ui.conn.add; if (!ad || ad.step !== 'confirm') return;
  ad.busy = true; ad.plan = null; ad.err = ''; store.emit('ui.conn.add');
  const my = (ad.seq = (ad.seq || 0) + 1);
  try {
    const body = { agent: ad.agent, places: ad.places, ...(ad.agent === 'other' ? { name: ad.name } : {}) };
    const p = await Promise.resolve(store.planAgent(body));
    if (ui.conn.add !== ad || ad.seq !== my) return;
    ad.plan = p;
  } catch (e) { ad.err = e.message || String(e); }
  ad.busy = false; store.emit('ui.conn.add');
}

export function initAgents(s) {
  store = s; st = s.state; ui = st.ui;
  ui.conn.test ??= {};
  const set = (patch) => { Object.assign(ui.conn.add, patch); store.emit('ui.conn.add'); };
  let nameT = 0;
  registerAll({
    'ag-open': () => { ui.conn.add = { step: 'pick', agent: '', places: [], send: 'ask', read: 'off', name: '', plan: null, busy: false, err: '' }; store.emit('ui.conn.add'); if (ui.view !== 'conn') store.setView('conn'); if (!st.AGS) store.reloadAgents?.(); },
    'ag-close': () => { ui.conn.add = null; store.emit('ui.conn.add'); },
    'ag-back': () => set({ step: 'pick', plan: null, err: '' }),
    'ag-pick': ({ d }) => {
      const f = famOf(fromWire(d.id));
      const places = f ? f.places.filter(p => !p.optional).map(p => p.id) : [];
      set({ step: 'confirm', agent: d.id, places, plan: null, send: 'ask', name: '' });
      if (d.id !== 'other') replan();
    },
    'ag-place': ({ d }) => { const ad = ui.conn.add; ad.places = ad.places.includes(d.id) ? ad.places.filter(x => x !== d.id) : [...ad.places, d.id]; replan(); },
    'ag-send': ({ d }) => set({ send: d.v }),
    'ag-name': [({ value }) => { ui.conn.add.name = value; clearTimeout(nameT); nameT = setTimeout(replan, 250); }, 'input'],
    'ag-go': async () => {
      const ad = ui.conn.add; if (!ad?.plan?.ok) return;
      set({ busy: true, err: '' });
      try {
        const r = await Promise.resolve(store.addAgent({ agent: ad.agent, places: ad.places, send: ad.send, ...(ad.agent === 'other' ? { name: ad.name } : {}) }));
        if (!r || r.ok === false) { set({ busy: false, err: r?.error || '没加上' }); return; }
        ui.conn.add = null; store.emit('ui.conn.add');
        const a = fromWire(r.agent), f = famOf(a);
        const bad = (r.results || []).filter(x => !x.ok);
        toast(bad.length ? `加上了 ${f?.name || a}，但有 ${bad.length} 个文件没改成：${bad[0].error}` : `加上了 ${f?.name || a}${live() ? '' : '（示例）'}。下面是它的更多设置`);
        // 添加成功：展开它的更多设置，滚过去
        ui.conn.ap = a; store.emit('ui.conn.mp');
        setTimeout(() => document.getElementById(`ag-${a}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      } catch (e) { set({ busy: false, err: e.message || String(e) }); }
    },
    'ag-readd': ({ d }) => after(store.addAgent({ agent: d.id, places: [d.place] }), r => toast(r?.ok === false ? `没加上：${r.error}` : '加上了')),
    'ag-rm': ({ d }) => { ui.conn.rmag = d.id; store.emit('ui.conn.mp'); },
    'ag-rm-ok': ({ d }) => { ui.conn.rmag = ''; after(store.removeAgent({ agent: d.id }), r => toast(r?.ok === false ? `没移除干净：${r.error}` : `移除了 ${famOf(fromWire(d.id))?.name || d.id}${live() ? '' : '（示例）'}`)); },
    'ag-test': ({ d }) => {
      ui.conn.test[d.id] = { busy: true }; store.emit('ui.conn.mp');
      Promise.resolve(store.testAgent(d.id)).then(r => { ui.conn.test[d.id] = r || { ok: false, error: '没回话' }; store.emit('ui.conn.mp'); },
        e => { ui.conn.test[d.id] = { ok: false, error: e.message || String(e) }; store.emit('ui.conn.mp'); });
    },
    'ag-pref': ({ d }) => after(store.setAgentPref(d.id, d.k, d.v), () => toast(d.k === 'send' ? `${famOf(fromWire(d.id))?.name}：派活${SEND.find(x => x[0] === d.v)[1]}` : `${famOf(fromWire(d.id))?.name}：读别家的对话${READ.find(x => x[0] === d.v)[1]}`)),
    'ag-lead': ({ d }) => after(store.setLead({ kind: 'agent', agent: d.a, dev: st.home }), ok => { if (ok) toast(`${AG[d.a]?.name || d.a} 当指挥了`); }),
    'chg-reload': () => { st.CHG = null; store.loadChanges(); },
    'chg-of': ({ d }) => {
      ui.conn.chg = { ...(ui.conn.chg || {}), ag: d.id ? toWire(d.id) : '' }; store.emit('ui.conn.chg');
      if (d.id) setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
    },
    'chg-open': ({ d }) => {
      const C = (ui.conn.chg = { ...(ui.conn.chg || {}) });
      if (C.open === d.id) { C.open = ''; store.emit('ui.conn.chg'); return; }
      C.open = d.id; C.detail = null; C.cmp = 'after'; store.emit('ui.conn.chg');
      Promise.resolve(store.showChange(d.id)).then(x => { if (ui.conn.chg.open === d.id) { ui.conn.chg.detail = x ? { ...x, id: d.id } : { id: d.id, beforeText: '', afterText: '' }; store.emit('ui.conn.chg'); } },
        e => toast(`读不到这一笔：${e.message}`));
    },
    'chg-cmp': ({ d }) => { ui.conn.chg.cmp = d.v; store.emit('ui.conn.chg'); },
    'chg-ask': ({ d }) => { ui.conn.chg = { ...(ui.conn.chg || {}), ask: d.id }; store.emit('ui.conn.chg'); },
    'chg-restore': ({ d }) => {
      ui.conn.chg.ask = ''; store.emit('ui.conn.chg');
      after(store.restoreChange(d.id, d.force === '1'), r => toast(r?.ok === false ? `没还原：${r.error}` : r?.note || '还原了'));
    },
    'goto-changes': () => { store.setView('conn'); setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); },
  });
}
