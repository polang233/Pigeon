// 临时停用某个 agent（“暂时不用”）。设置里的 snooze：{ "<agent>": { at, until, reason } }，毫秒；until 0 是直到我恢复。
// 和接入页的移除、开关是两回事：不改接入配置，到点自己失效，也不拦它往外派活。按 agent 算，每台设备上的它都停。
// 判法和插件（plugin/scripts/lib/snooze.mjs）、应用（mac 的 Snooze.swift）一样，共用用例 tests/fixtures/snooze-cases.json
import { t, fmtTime, fmtDay } from '../i18n.js';

export const REASON_MAX = 40;
export const DURATIONS = ['hour', 'today', 'manual'];
// 设置文件里 DeepSeek Harness 叫 deepseek
export const snoozeId = a => (a === 'dsh' ? 'deepseek' : a);
export const cleanReason = v => Array.from((typeof v === 'string' ? v : '').replace(/[\s\p{Cc}]+/gu, ' ').trim()).slice(0, REASON_MAX).join('');

// 一条记录现在还算不算数：算就给 { until, reason }，过期、写坏了都是 null
export function activeSnooze(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const until = entry.until;
  if (typeof until !== 'number' || !Number.isFinite(until) || until < 0 || (until && until <= now)) return null;
  return { until, reason: cleanReason(entry.reason) };
}
export const snoozeOf = (st, a, now = Date.now()) => activeSnooze(st.SRV?.snooze?.[snoozeId(a)], now);
// 下一次有谁到期（毫秒），没有就是 0
export const nextExpiry = (st, now = Date.now()) => Math.min(...Object.values(st.SRV?.snooze || {})
  .map(x => activeSnooze(x, now)?.until || Infinity), Infinity);
// 三种时长 → 到什么时候。“今天”是到本地的今晚零点
export function untilOf(duration, now = Date.now()) {
  if (duration === 'manual') return 0;
  if (duration === 'hour') return now + 3600e3;
  const d = new Date(now); d.setHours(24, 0, 0, 0);
  return d.getTime();
}
export function untilText(until, now = Date.now()) {
  if (!until) return t('snooze.until.manual');
  const end = new Date(now); end.setHours(24, 0, 0, 0);
  if (until === end.getTime()) return t('snooze.until.today');
  return t('snooze.until.time', { time: until < end.getTime() ? fmtTime(until) : `${fmtDay(until)} ${fmtTime(until)}` });
}
// “到 18:00 · 降智”
export const snoozeText = (s, now) => [untilText(s.until, now), s.reason].filter(Boolean).join(' · ');
