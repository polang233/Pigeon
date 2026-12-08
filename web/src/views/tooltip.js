// 小说明都放在悬停提示里：带 data-tip 的元素悬停时出一个小气泡。文字用 textContent 放，不当标记解析。
let tip, cur = null;

// data-tip-hidden：只在自己的文字（里面的 span）被收起来不显示时才提示，比如侧栏收窄成一排图标时
const SEL = '[data-tip],[data-tip-hidden]';
const textOf = t => t.dataset.tip ?? (t.querySelector(':scope > span')?.offsetParent === null ? t.dataset.tipHidden : '');

export function showTip(t) {
  cur = t;
  const text = t && textOf(t);
  if (!text) return tip.classList.remove('on');
  tip.textContent = text; tip.classList.add('on');
  const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  // 侧栏这种贴着左边的一排：提示放在右边
  if (t.dataset.tipSide === 'right') {
    tip.style.left = Math.min(innerWidth - w - 6, r.right + 8) + 'px';
    tip.style.top = Math.max(4, r.top + r.height / 2 - h / 2) + 'px';
    return;
  }
  let y = r.top - h - 8; if (y < 4) y = r.bottom + 8;
  tip.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px'; tip.style.top = y + 'px';
}

export function mountTooltip() {
  tip = document.createElement('div'); tip.className = 'gtip'; tip.setAttribute('role', 'tooltip'); document.body.append(tip);
  document.addEventListener('mouseover', e => { const t = e.target.closest(SEL); if (t !== cur) showTip(t); });
  document.addEventListener('scroll', () => showTip(null), true);
  // 键盘聚焦到带小说明的元素上时也出来
  document.addEventListener('focusin', e => { if (e.target.matches?.(SEL) && e.target.matches(':focus-visible')) showTip(e.target); });
  document.addEventListener('focusout', e => { if (e.target === cur) showTip(null); });
  // 点了之后按钮的说明可能变了（展开 / 收起），重画完再读一遍
  document.addEventListener('click', () => setTimeout(() => { if (cur) showTip(cur.isConnected ? cur : null); }, 60));
}
