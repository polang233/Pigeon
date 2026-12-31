// 临时停用某个 agent（用户在 Pigeon 里点的“暂时不用”）。设置里的 snooze：{ "<agent>": { at, until, reason } }，毫秒；until 0 是直到用户恢复。
// 和 disabledAgent（移除、停用接入）是两回事：到点自己失效，只拦新派给它的活，不拦它往外派，正在跑的也不管。
// 网页（web/src/core/snooze.js）、Mac（Snooze.swift）判法一样，共用用例 tests/fixtures/snooze-cases.json。
import { t } from './i18n.mjs';
import { familyOf } from './catalog.mjs';

export type Snooze = { until: number; reason: string };
export type SnoozeSettings = { snooze?: Record<string, unknown> };

export const cleanReason: (v: unknown) => string = v => Array.from((typeof v === 'string' ? v : '').replace(/[\s\p{Cc}]+/gu, ' ').trim()).slice(0, 40).join('');

export function activeSnooze(entry: unknown, now = Date.now()): Snooze | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const until = (entry as { until?: unknown }).until;
  if (typeof until !== 'number' || !Number.isFinite(until) || until < 0 || (until && until <= now)) return null;
  return { until, reason: cleanReason((entry as { reason?: unknown }).reason) };
}
export function snoozeOf(raw: SnoozeSettings | null | undefined, agent: string, now = Date.now()) {
  const all = raw?.snooze;
  return all && typeof all === 'object' && Object.hasOwn(all, agent) ? activeSnooze(all[agent], now) : null;
}

// “到 18:00，降智”
export function snoozeDetail(s: Snooze, now = Date.now()) {
  const two: (n: number) => string = n => String(n).padStart(2, '0'), d = new Date(s.until), end = new Date(now);
  end.setHours(24, 0, 0, 0);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const until = !s.until ? t('cli.snooze.manual') : s.until === end.getTime() ? t('cli.snooze.today')
    : t('cli.snooze.until', { time: s.until < end.getTime() ? clock : `${d.getMonth() + 1}/${d.getDate()} ${clock}` });
  return [until, s.reason].filter(Boolean).join(t('cli.snooze.sep'));
}
export const snoozeName: (agent: string) => string = agent => familyOf(agent)?.name || agent;
// 发起方的「这次照派」管不到接收方的停用，所以对方看到的说明不提它。
export const snoozeMessage = (agent: string, s: Snooze, remote = false) => t(remote ? 'cli.snooze.refusedThere' : 'cli.snooze.refused', { name: snoozeName(agent), detail: snoozeDetail(s) });
