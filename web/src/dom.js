// 和 DOM 打交道的小工具：查元素、局部重画（不丢焦点）、减少动态效果。
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const reduce = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
export const typing = () => /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');

// 一个元素的“焦点键”：重画后靠它找回同一个元素。优先 data-focus，其次 id，再其次动作名加全部参数（悬停说明不算，它会跟着状态变）
const keyOf = el => el.dataset?.focus || el.id || (el.dataset?.action ? JSON.stringify(Object.entries(el.dataset).filter(([k]) => k !== 'tip').sort()) : '');

// 把 el 的内容换成 markup（html`` 的结果或字符串）。outer 为真时连 el 自己一起换，新的标记的根要带同样的 data-part。
// 换之前焦点在里面的话，换完把焦点还给有同一个焦点键的元素，输入框的光标位置也还原。返回换上去的元素。
export function patch(el, markup, outer = false) {
  if (!el) return null;
  const a = document.activeElement, inside = a && a !== document.body && el.contains(a);
  const key = inside ? keyOf(a) : '';
  let sel = null;
  if (key && typeof a.selectionStart === 'number') { try { sel = [a.selectionStart, a.selectionEnd]; } catch (_) { /* 有的输入框不支持选区 */ } }
  let root = el;
  if (outer) {
    const tpl = document.createElement('template'); tpl.innerHTML = String(markup).trim();
    root = tpl.content.firstElementChild || document.createElement('div');
    el.replaceWith(tpl.content);
  } else el.innerHTML = String(markup);
  if (key) {
    const n = [root, ...root.querySelectorAll('[data-focus],[id],[data-action]')].find(x => keyOf(x) === key);
    if (n) {
      n.focus({ preventScroll: true });
      if (sel && n.setSelectionRange) { try { n.setSelectionRange(...sel); } catch (_) { /* 同上 */ } }
    }
  }
  return root;
}
// 换掉 root 里 data-part="name" 的那块（新标记的根也要带 data-part="name"）
export const part = (root, name, markup) => patch(root.querySelector(`[data-part="${name}"]`), markup, true);

// 就地改：把 from 改得和 to 一样，能留的元素都留着（滚动位置、悬停、焦点、展开的 details 都不丢）。
// 带 id 的子元素按 id 对上，其余按位置。details 的 open 是人点出来的，不动它。
export function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) { from.replaceWith(to); return to; }
  if (from.nodeType !== 1) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return from; }
  const keep = from.nodeName === 'DETAILS' ? 'open' : '';
  for (const a of [...from.attributes]) if (a.name !== keep && !to.hasAttribute(a.name)) from.removeAttribute(a.name);
  for (const a of [...to.attributes]) if (a.name !== keep && from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  const ids = new Map();
  for (const c of from.children) if (c.id) ids.set(c.id, c);
  let cur = from.firstChild;
  for (const n of [...to.childNodes]) {
    const hit = n.nodeType === 1 && n.id ? ids.get(n.id) : null;
    if (hit) {
      if (hit === cur) cur = cur.nextSibling; else from.insertBefore(hit, cur);
      ids.delete(n.id); morph(hit, n); continue;
    }
    // 位置上的这个是别处要用的带 id 元素，或者种类不同：新插一个
    if (cur && !(cur.nodeType === 1 && cur.id && ids.has(cur.id)) && cur.nodeType === n.nodeType && cur.nodeName === n.nodeName) {
      const x = cur; cur = cur.nextSibling; morph(x, n); continue;
    }
    from.insertBefore(n, cur);
  }
  while (cur) { const x = cur; cur = cur.nextSibling; x.remove(); }
  return from;
}
// 像 part，但是就地改，不换掉整块
export function mpart(root, name, markup) {
  const el = root.querySelector(`[data-part="${name}"]`);
  if (!el) return null;
  const tpl = document.createElement('template'); tpl.innerHTML = String(markup).trim();
  const to = tpl.content.firstElementChild;
  return to ? morph(el, to) : el;
}

// 只滚动主内容区（main），避免 scrollIntoView 连带推动窗口外壳、侧栏和标题栏。
export function scrollInMain(el) {
  if (!el) return;
  const box = el.closest?.('main');
  if (!box) return;
  const head = box.querySelector?.(':scope > .head');
  const sticky = head && getComputedStyle?.(head)?.position === 'sticky' ? head.getBoundingClientRect().height : 0;
  const top = Math.max(0, box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - sticky - 12);
  if (typeof box.scrollTo === 'function') box.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  else box.scrollTop = top;
}
