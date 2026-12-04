// 按行比对：Pigeon 改别人的配置前给你看“改之前 → 改之后”，改过的文件里看对比都用它。
// 和插件 plugin/scripts/lib/ledger.mjs 的 lineDiff、hunks 是同一个算法（配置文件小，用最长公共子序列）。纯函数，不碰 DOM。
import { t } from '../i18n.js';

// 返回 [{ t: ' ' | '+' | '-', s, a, b }]，a、b 是这一行在改之前、改之后的行号（从 1 数，没有就是 0）
export function lineDiff(before, after) {
  const A = before == null ? [] : String(before).split('\n'), B = after == null ? [] : String(after).split('\n');
  // 文件末尾的换行不算一行（只差末尾换行时看不出来，这种很少见）
  if (A.at(-1) === '') A.pop();
  if (B.at(-1) === '') B.pop();
  if (A.length * B.length > 4e6) return [{ t: '-', s: t('changes.diff.lines', { n: A.length }), a: 1, b: 0 }, { t: '+', s: t('changes.diff.tooBig', { n: B.length }), a: 0, b: 1 }];
  const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: ' ', s: A[i], a: i + 1, b: j + 1 }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { out.push({ t: '-', s: A[i], a: i + 1, b: 0 }); i++; }
    else { out.push({ t: '+', s: B[j], a: 0, b: j + 1 }); j++; }
  }
  while (i < n) { out.push({ t: '-', s: A[i], a: i + 1, b: 0 }); i++; }
  while (j < m) { out.push({ t: '+', s: B[j], a: 0, b: j + 1 }); j++; }
  return out;
}

// 只留改动的行和前后几行，中间省掉的写成 { t: '…', n: 省了几行 }
export function hunks(diff, ctx = 3) {
  const keep = new Set();
  diff.forEach((d, i) => { if (d.t !== ' ') for (let k = i - ctx; k <= i + ctx; k++) keep.add(k); });
  const out = [];
  let last = -1;
  diff.forEach((d, i) => {
    if (!keep.has(i)) return;
    if (i > last + 1) out.push({ t: '…', n: i - last - 1 });
    out.push(d); last = i;
  });
  if (out.length && last < diff.length - 1) out.push({ t: '…', n: diff.length - 1 - last });
  return out;
}

// 加了几行、去了几行
export const diffCount = diff => ({ add: diff.filter(d => d.t === '+').length, del: diff.filter(d => d.t === '-').length });
