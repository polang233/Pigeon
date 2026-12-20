// 派活产出：频道卡片和任务详情里的那一块。图片给缩略图（最多 4 张，多的写 +N），点开看大图；别的文件列名字。
// 按钮：在访达中显示；还没复制进项目、Pigeon 里留着的给“复制到项目”。数据见 core/outputs.js，文件经 store.outputUrl 取
// （应用里是 /api/runs/<编号>/file?p=，演示里换成仓库里现成的图）。
// 大图盖在整个窗口上（挂在 body 上，频道、任务详情共用一个）：Esc 关，左右键换张。
import { html, raw } from '../html.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { patch } from '../dom.js';
import { registerAll, cool } from '../actions.js';
import { by } from '../core/names.js';
import { outputsView, canCopy, baseOf, copiedDir } from '../core/outputs.js';
import { toast, after } from './toast.js';

let store, st;
let box = null; // 正在看的大图：{ id, i, from（打开前焦点在哪，关了还回去） }
const copying = new Set();

const urlOf = (id, p) => (store?.outputUrl ? store.outputUrl(id, p) : '') || '';
const cwdOf = task => task.toCwd || by(st, task.to)?.cwd || by(st, task.from)?.cwd || '';
// 一张缩略图：有地址就是图，没有（演示里没对上）画个占位
const thumb = (id, p, i, more = 0) => {
  const u = urlOf(id, p), name = baseOf(p);
  return html`<button type="button" class="othumb ${more ? 'has-more' : ''}" data-action="out-open" data-id="${id}" data-i="${i}" aria-label="${more ? t('outputs.more', { n: more }) : t('outputs.open', { name })}" data-tip="${name}">
    ${u ? html`<img src="${u}" alt="" loading="lazy" decoding="async" draggable="false">` : html`<span class="oph">${icon('look')}</span>`}${more ? html`<span class="omore num">+${more}</span>` : ''}</button>`;
};

// 卡片、详情里的那一块；没有产出就是空的
export function outputsHTML(task) {
  const o = task?.out;
  if (!o) return '';
  const v = outputsView(o), copy = !task.imageCheck && canCopy(o);
  const warning = o.incomplete ? html`<p class="note" role="status">${t('outputs.incomplete')}</p>` : '';
  if (!v.all.length) return warning;
  if (store?.state.SETUP?.capabilities?.outputActions === false) {
    return html`<div class="outs">${warning}<div class="ofiles">${v.all.map(file => html`<code>${file}</code>`)}</div></div>`;
  }
  const where = o.copied?.length ? t('outputs.where.project', { dir: copiedDir(o.copied, cwdOf(task)) })
    : o.outputs?.length ? t('outputs.where.pigeon') : '';
  const busy = copying.has(task.id);
  return html`<div class="outs" id="out-${task.id}">${warning}
    ${v.thumbs.length ? html`<div class="othumbs">${v.thumbs.map((p, i) => thumb(task.id, p, i, i === v.thumbs.length - 1 ? v.more : 0))}</div>` : ''}
    ${v.other.length ? html`<div class="ofiles">${v.other.map(p => html`<button type="button" class="ofile" data-action="out-reveal" data-id="${task.id}" data-p="${p}" data-tip="${t('outputs.revealTip', { path: p })}">${icon('note')}<code>${baseOf(p)}</code></button>`)}</div>` : ''}
    <div class="obar"><span class="mut owhere">${t('outputs.count', { n: v.all.length })}${where ? html` · ${where}` : ''}</span><span class="sp"></span>
      <button type="button" class="act" data-action="out-reveal" data-id="${task.id}" data-p="${v.all[0]}">${icon('folder')}${t('outputs.reveal')}</button>
      ${copy ? html`<button type="button" class="act pri" data-action="out-copy" data-id="${task.id}" ${busy ? raw('disabled aria-busy="true"') : ''}>${icon('copy')}${t(busy ? 'outputs.copy.busy' : 'outputs.copy')}</button>` : ''}</div>
  </div>`;
}

/* ---------- 大图 ---------- */
const layer = () => {
  let el = document.getElementById('lightbox');
  if (!el) { el = Object.assign(document.createElement('div'), { id: 'lightbox' }); el.hidden = true; document.body.append(el); }
  return el;
};
function drawBox() {
  const el = layer();
  const task = box && st.T.find(x => x.id === box.id), imgs = task ? outputsView(task.out).imgs : [];
  if (!box || !imgs.length) { if (!el.hidden) { el.hidden = true; el.replaceChildren(); } return; }
  box.i = Math.min(Math.max(0, box.i), imgs.length - 1);
  const p = imgs[box.i], u = urlOf(box.id, p), many = imgs.length > 1;
  patch(el, html`<div class="lbscrim" data-action="out-close"></div>
    <figure class="lbox" role="dialog" aria-modal="true" aria-label="${baseOf(p)}">
      <header><b class="ell">${baseOf(p)}</b>${many ? html`<span class="mut num">${box.i + 1} / ${imgs.length}</span>` : ''}<span class="sp"></span>
        <button type="button" class="ghost sm" data-action="out-reveal" data-id="${box.id}" data-p="${p}">${icon('folder')}${t('outputs.reveal')}</button>
        <button type="button" class="x" data-action="out-close" aria-label="${t('menu.close')}">${icon('x')}</button></header>
      <div class="lbimg">${many ? html`<button type="button" class="lbnav prev" data-action="out-step" data-v="-1" aria-label="${t('outputs.prev')}">‹</button>` : ''}
        ${u ? html`<img src="${u}" alt="${baseOf(p)}" draggable="false">` : html`<span class="oph big">${icon('look')}</span>`}
        ${many ? html`<button type="button" class="lbnav next" data-action="out-step" data-v="1" aria-label="${t('outputs.next')}">›</button>` : ''}</div>
      <figcaption class="mut mono ell" data-tip="${p}">${p}</figcaption>
    </figure>`);
  el.hidden = false;
}
function openBox(id, i) {
  box = { id, i: Number(i) || 0, from: document.activeElement };
  drawBox();
  layer().querySelector('.x')?.focus();
}
function closeBox() {
  if (!box) return;
  const from = box.from; box = null; drawBox();
  if (from?.isConnected) from.focus();
}

export function initOutputs(s) {
  store = s; st = s.state;
  registerAll({
    'out-open': ({ d }) => openBox(d.id, d.i),
    'out-close': () => closeBox(),
    'out-step': ({ d }) => { if (box) { const n = outputsView(st.T.find(x => x.id === box.id)?.out).imgs.length || 1; box.i = (box.i + Number(d.v) + n) % n; drawBox(); } },
    // 在访达中显示：连点会开好几个窗口，冷却一下
    'out-reveal': cool(({ d }) => after(store.revealOutput?.(d.id, d.p), msg => { if (msg) toast(msg); }), 800, ({ d }) => `out-reveal:${d.id}:${d.p}`),
    'out-copy': ({ d }) => {
      if (copying.has(d.id) || !store.copyOutputs) return;
      const task = st.T.find(x => x.id === d.id), cwd = task ? cwdOf(task) : '';
      if (!task || task.imageCheck || !canCopy(task.out)) return;
      copying.add(d.id); store.emit('OUTS');
      const done = () => { copying.delete(d.id); store.emit('OUTS'); };
      after(Promise.resolve(store.copyOutputs(d.id)).then(r => { done(); return r; }, e => { done(); throw e; }),
        r => toast(r?.errors?.length ? t('outputs.incomplete') : t('outputs.copied', { n: (r?.copied || []).length, dir: copiedDir(r?.copied, cwd) })));
    },
  });
  // Esc 关大图，左右键换张；开着大图时这几个键不给别处
  document.addEventListener('keydown', e => {
    if (!box) return;
    if (e.key === 'Escape') closeBox();
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey) {
      const n = outputsView(st.T.find(x => x.id === box.id)?.out).imgs.length || 1;
      box.i = (box.i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n; drawBox();
    } else return;
    e.preventDefault(); e.stopPropagation();
  }, { capture: true });
  // 产出变了（复制好了、这件不在了）：开着的大图跟着换
  store.on(['T'], () => { if (box) drawBox(); });
}
