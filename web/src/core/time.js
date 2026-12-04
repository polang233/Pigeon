// 时间的说法。纯函数，now 可以传进来，方便测试。跟着界面语言走（../i18n.js）。
import { t, fmtTime, fmtDay, fmtWeekday } from '../i18n.js';

// 多久后重置：不到一天写“时:分 后重置”，再久写“几天后重置”
export const untilZh = (at, now = Date.now()) => {
  const m = Math.round((at - now) / 60000);
  return m <= 0 ? t('time.resetSoon') : m < 1440 ? t('time.resetIn', { hm: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` }) : t('time.resetInDays', { n: Math.round(m / 1440) });
};
// 几点几分（本地时间，照当前语言的习惯：10:42、上午10:42、10:42 AM）
export const hm = ms => fmtTime(ms);
// 任务记的时间：今天的只写几点几分，更早的带上几月几号
export const whenZh = (ms, now = Date.now()) => { const d = new Date(ms), n = new Date(now); return d.toDateString() === n.toDateString() ? hm(ms) : `${fmtDay(ms)} ${hm(ms)}`; };
// 用了多久：分:秒，超过一小时写 时:分:秒
export const durZh = ms => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
// 示意的时钟（演示的菜单栏、设置页刘海预览）：一个星期四的 10:42，照当前语言写（周四 10:42、週四 上午10:42、Thu 10:42 AM）
export const demoClock = () => { const d = new Date(2026, 10, 12, 10, 42); return `${fmtWeekday(d)} ${fmtTime(d)}`; };
// 一条额度什么时候重置：读来的有具体时间，示例数据直接写好了一句
export const rst = (q, now) => q.resetAt ? untilZh(q.resetAt, now) : q.reset;
