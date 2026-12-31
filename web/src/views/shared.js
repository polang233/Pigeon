// 几个页面都用的动作：切页、全部暂停、跳回对话、派活、给它发消息、放行和拦下等你的那件。
// 方法来自 store 的后端（演示马上有结果，应用返回 Promise），用 after() 一样处理，出错就提示。
import { registerAll, onKey, guard } from '../actions.js';
import { by, keyOf, secsLeft, isCut, cutNote } from '../core/names.js';
import { durZh } from '../core/time.js';
import { $$ } from '../dom.js';
import { t } from '../i18n.js';
import { toast, after } from './toast.js';

let fly = null;
// 演示里放行时刘海上飞一只鸽子：hud.js 挂上来
export const setFly = fn => { fly = fn; };

// 只按渲染按钮时绑定的请求 ID 操作，不能按任务号或当前位置找替补。
export function doQ(store, id, ok, opt = {}) {
  const q = id && store.state.Q.find(item => item.id === id);
  if (!q || (!q.paused && q.deadline != null && q.deadline <= store.clock())) return toast(t('queue.err.gone'));
  if (ok && isCut(q)) return toast(cutNote(q));
  if (opt.auto && (q.kind !== 'relay' || q.paused || store.state.mode !== 'demo')) return;
  return after(store.qDo(id, ok, opt), r => {
    if (!r) return;
    if (r.fly && fly) setTimeout(() => fly(...r.fly), 380);
    toast(r.msg);
  });
}

export function initShared(store) {
  const st = store.state;
  onKey(e => {
    if (!e.repeat || !['Enter', ' '].includes(e.key) || !e.target.closest?.('button[data-qid]')) return false;
    e.preventDefault();
    return true;
  });
  // 倒计时：每秒改一下“剩几秒”；演示里到点的跨设备那件不发（应用里由应用判，结果经推送回来）
  const drawDeadlines = now => {
    for (const el of $$('[data-deadline]')) {
      const n = secsLeft({ deadline: +el.dataset.deadline }, now);
      el.textContent = t(el.dataset.long ? 'time.leftLong' : 'time.left', { n });
    }
  };
  store.on(['lang'], () => drawDeadlines(store.clock()));
  setInterval(() => {
    const now = store.clock();
    drawDeadlines(now);
    for (const el of $$('[data-task-start]')) {
      const value = durZh(now - Number(el.dataset.taskStart));
      if (el.textContent !== value) el.textContent = value;
    }
    after(store.expire(now), gone => {
      if (gone?.length) toast(t('shared.expired', { titles: gone.map(note => note.title).join(t('common.listSep')).slice(0, 40) }));
    });
  }, 1000);
  const say = v => after(v, msg => { if (msg) toast(msg); });
  registerAll({
    // 切页。从刘海、详情里跳过去的顺手收起刘海；点侧栏的不动刘海
    nav: ({ d }) => { if (!d.side) store.hud('idle'); store.setView(d.v); },
    // 全部暂停 / 继续：结果回来前再点不算（连点会暂停又继续）
    pause: guard(() => after(store.togglePause(), r => toast(r.paused ? t('shared.paused')
      : r.sent ? t('shared.resumedSent', { n: r.sent }) : t('shared.resumed')))),
    // 跳回发起的对话：回到它自己的应用里
    jump: ({ d }) => say(store.openSession(d.s)),
    // 派活：指挥台的“派活”、总览里的“派活”。应用模式打开原生刘海
    compose: guard(() => say(store.compose())),
    // 详情里的“给它发消息”（发给这个对话）和“新开对话派活”（对象选好，新开一个对话）
    msg: ({ d }) => { const s2 = by(st, d.s); if (s2) say(store.compose({ target: keyOf(s2), mode: 'msg', session: s2.id })); },
    new: ({ d }) => say(store.compose({ target: `${d.a}@${d.dev}`, mode: 'new' })),
    // 任务页和频道共用。忽略双击的第二下，避免误点刚刚补位的按钮。
    release: ({ d, e }) => { if (!d.mask && !(e.detail > 1)) doQ(store, d.qid, true); },
    block: ({ d, e }) => { if (!(e.detail > 1)) doQ(store, d.qid, false); },
  });
}
