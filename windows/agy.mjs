// 读一次反重力的额度。和 Mac 的 AntigravityQuota.swift 对齐：只认已知的桶，账号、分组名和报错原文都不往外带。
import { execFile } from 'node:child_process';
import os from 'node:os';
import { agyCliBin } from '../plugin/scripts/lib/connect.mjs';
import { receiverEnv } from '../plugin/scripts/lib/common.mjs';

const failure = code => ({ ok: false, code });
const resetTime = value => {
  const ms = typeof value === 'string' && value.length <= 40 && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
};

export function quotaOf(text, now = Date.now()) {
  let report;
  try { report = JSON.parse(text); } catch { return failure('invalid'); }
  if (typeof report?.status === 'string' && /^(error|failed|failure)$/i.test(report.status)) return failure('unavailable');
  const source = report?.command?.data?.groups;
  if (!Array.isArray(source)) return failure('invalid');
  const buckets = source.flatMap(g => Array.isArray(g?.buckets) ? g.buckets : []);
  const groups = ['gemini', '3p'].map(id => ({ id, windows: ['weekly', '5h'].flatMap(window => {
    const b = buckets.find(x => x?.id === `${id}-${window}`), left = b?.remaining_fraction;
    if (b?.window !== window || typeof left !== 'number' || !Number.isFinite(left)) return [];
    return [{ window, remaining: Math.round(Math.min(1, Math.max(0, left)) * 10000) / 100, resetsAt: resetTime(b.reset_time) }];
  }) })).filter(g => g.windows.length);
  return groups.length ? { ok: true, readAt: new Date(now).toISOString(), groups } : failure('invalid');
}

let running = null;
export function agyUsage(bin = agyCliBin(), args = [], timeout = 20000) {
  if (!bin) return Promise.resolve(failure('missing'));
  // 页面开了几个窗口也只跑一次
  return running ??= new Promise(resolve => {
    const child = execFile(bin, [...args, 'usage', '--json'], {
      env: receiverEnv('antigravity'), cwd: os.homedir(), windowsHide: true, timeout, maxBuffer: 512 * 1024, encoding: 'utf8',
    }, (err, out) => resolve(err?.killed ? failure('timeout') : err ? failure('unavailable') : quotaOf(out)));
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  }).finally(() => { running = null; });
}
