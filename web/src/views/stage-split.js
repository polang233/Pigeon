// 只存用户拖出的宽度，窗口变窄时先临时约束，不覆盖宽屏偏好。
import { t } from '../i18n.js';

export const SPLIT_MIN = 196, SPLIT_DETAIL = 300;
export function stageSplit(width, area, viewport, open = true) {
  const drawer = viewport <= 820;
  const limit = Math.max(SPLIT_MIN, Math.min(540, Math.floor(drawer ? area * .93 : area - 346)));
  const normal = drawer ? 340 : viewport <= 1080 ? 312 : Math.max(344, Math.min(396, Math.round(viewport * .26)));
  const desired = Number.isFinite(width) && width > 0 ? width : normal;
  const size = Math.min(limit, Math.max(SPLIT_MIN, Math.round(desired)));
  return { drawer, limit, size, value: open ? size : 0, compact: size < SPLIT_DETAIL };
}

export function mountStageSplit(main, store, onToggle) {
  const wrap = main.querySelector('#stage-wrap'), grip = main.querySelector('#stage-grip');
  const abort = new AbortController(), opts = { signal:abort.signal }, stage = store.state.ui.stage;
  let drag, current;
  const isOpen = () => window.innerWidth <= 820 ? wrap.classList.contains('open') : stage.insp;
  const sync = (width = stage.width, open = isOpen()) => {
    current = stageSplit(width, wrap.clientWidth, window.innerWidth, open);
    const { value, limit, size, compact, drawer } = current;
    wrap.style.setProperty('--si-width', size + 'px');
    wrap.classList.toggle('si-slim', compact);
    if (compact && stage.flow.tab === 'sessions' && main.querySelector('[data-si-tab="path"]')) {
      store.set('ui.stage.flow',{...stage.flow,tab:'path'});
    }
    wrap.classList.toggle('insp-fold', !drawer && !open);
    if (drawer) wrap.classList.toggle('open', open);
    else wrap.classList.remove('open');
    grip.setAttribute('aria-valuenow', String(value));
    grip.setAttribute('aria-valuemax', String(limit));
    grip.setAttribute('aria-valuetext', !open ? t('flow.folded') : t(compact ? 'flow.timelineWidth' : 'flow.panelWidth', { n:size }));
    onToggle();
  };
  function commit(width, open) {
    if (open) store.set('ui.stage.width', width);
    if (window.innerWidth > 820 && open !== stage.insp) store.toggleStageInsp(open);
    sync(width, open);
  }
  function finish(cancel) {
    if (!drag) return;
    const { id, moved, start, open, initialFlow } = drag;
    drag = null;
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    if (cancel || !moved) {
      if (initialFlow?.tab === 'sessions' && stage.flow.tab === 'path') store.set('ui.stage.flow', initialFlow);
      sync(start, open);
    } else commit(current.size, current.value > 0);
    wrap.classList.remove('si-sizing');
  }
  grip.addEventListener('pointerdown', e => {
    if (e.button || !e.isPrimary || drag) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.focus({ preventScroll:true });
    drag = { id:e.pointerId, x:e.clientX, width:current.value, start:stage.width, open:isOpen(), initialFlow:stage.flow };
    wrap.classList.add('si-sizing');
  },opts);
  grip.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = drag.x - e.clientX;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    const width = drag.width + dx;
    // 从已收起的边缘拖出只需一小段距离。单次拖动使用固定阈值。
    const open = width >= (drag.open ? SPLIT_MIN - 36 : 34);
    sync(Math.max(SPLIT_MIN, width), open);
  },opts);
  grip.addEventListener('pointerup', e => { if (e.pointerId === drag?.id) finish(false); },opts);
  for (const name of ['lostpointercapture','pointercancel']) grip.addEventListener(name, () => finish(true),opts);
  window.addEventListener('blur', () => finish(true),opts);
  grip.addEventListener('dblclick', () => commit(0,true),opts);
  grip.addEventListener('keydown', e => {
    const { value, limit } = current;
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'Escape' && drag) finish(true);
    else if (e.key === 'ArrowLeft') commit(Math.min(limit,Math.max(SPLIT_MIN,value + step)),true);
    else if (e.key === 'ArrowRight') commit(Math.max(SPLIT_MIN,value - step),value > SPLIT_MIN);
    else if (e.key === 'Home') commit(stage.width,false);
    else if (e.key === 'End') commit(limit,true);
    else if (e.key === 'Enter') commit(stage.width,!value);
    else return;
    e.stopPropagation(); e.preventDefault();
  },opts);
  const off = store.on(['ui.stage.insp','ui.stage.width'], () => { if (!drag) sync(); });
  const observer = new ResizeObserver(() => { if (!drag) sync(); });
  observer.observe(wrap);
  sync();
  return { sync: () => sync(), stop(){ finish(true); off(); observer.disconnect(); abort.abort(); } };
}
