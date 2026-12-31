// 消息上的附加信息：为什么给它（why）、交出去多少（ctx），以及向应用发问（/api/ask）。
import { request } from './common.mjs';
import { maskSecrets } from './secrets.mjs';

import type { NoteSender, NoteTarget, NoteContext, DispatchReason } from './journal.mjs';
import type { AskKind } from './confirm.mjs';

export type AskAction = 'release' | 'block' | 'timeout';
export type AskRequest = {
  kind?: AskKind; band: string; from: NoteSender; to: Partial<NoteTarget>; preview: string;
  text: string; files?: string[]; project?: string; rule?: string; timeoutSec: number;
};
type Suggestion = { kind?: DispatchReason['kind']; rule?: unknown; ask?: boolean; suggested?: unknown; snoozed?: unknown };

/* ---------- ctx：交出去的上下文 ---------- */
// 没有 --ctx-tokens 时按文字估：汉字等宽字符一个字算 1，其余 4 个字符算 1
export function estimateTokens(text: unknown) {
  let wide = 0, other = 0;
  for (const ch of String(text || '')) { if (/[⺀-鿿가-힯＀-￯]/.test(ch)) wide++; else other++; }
  return wide + Math.ceil(other / 4);
}

export function ctxOf(args: { 'ctx-files'?: unknown; 'ctx-tokens'?: unknown }, text: string): NoteContext {
  const files = String(args['ctx-files'] === true ? '' : args['ctx-files'] || '').split(',').map(s => s.trim()).filter(Boolean);
  const given = Number(args['ctx-tokens']);
  const has = args['ctx-tokens'] != null && args['ctx-tokens'] !== true && Number.isFinite(given) && given >= 0;
  const ctx: NoteContext = { tokens: has ? Math.round(given) : estimateTokens(text), files };
  if (!has) ctx.estimated = true;
  return ctx;
}

/* ---------- why：为什么给它 ---------- */
// 先写指挥给的理由；再问应用的分派规则，拿 kind / rule / suggested。应用没开或没回就是 lead（指挥自己判断）。
// 只等很短的时间：派活不能因为这个慢下来。
export const SUGGEST_TIMEOUT_MS = 1500;
const KINDS = ['rule', 'quota', 'snooze', 'override', 'lead'];

export async function whyOf(reason: unknown, text: string, toKey: string, fromKey = ''): Promise<DispatchReason> {
  const why: DispatchReason = { kind: 'lead', reason: typeof reason === 'string' ? reason.trim() : '' };
  // 匹配规则发生在放行前。只把脱敏后的片段交给规则接口，原文留在确认面板。
  const body: { text: string; to?: string; from?: string } = { text: maskSecrets(text).text.slice(0, 4000) };
  if (toKey) body.to = toKey;
  if (fromKey) body.from = fromKey;
  const r = await request<Suggestion>('POST', '/api/dispatch/suggest', body, SUGGEST_TIMEOUT_MS);
  if (!r || r.status !== 200 || !r.json || typeof r.json !== 'object') return why;
  const j = r.json;
  if (KINDS.includes(j.kind!)) why.kind = j.kind!;
  if (j.rule) why.rule = String(j.rule);
  if (j.ask === true && j.suggested === toKey) why.ask = true;
  const suggested = j.kind === 'snooze' ? j.snoozed : j.suggested;
  if (suggested) {
    const s = String(suggested), at = s.indexOf('@');
    why.suggested = at > 0 ? { agent: s.slice(0, at), loft: s.slice(at + 1) } : { agent: s, loft: '' };
  }
  return why;
}
// 给 /api/dispatch/suggest 的 to：<agent>@<设备 id>
export const toKeyOf: (to: Partial<NoteTarget>) => string = to => `${to.agent || 'codex'}@${to.loft}`;

/* ---------- 问应用：等用户在 Pigeon 自己的面板里决定 ---------- */
export const ASK_ACTIONS: AskAction[] = ['release', 'block', 'timeout'];
// 交给应用确认时带上的正文上限。确认面板要能看到要发出去的全部内容：超过这个长度，面板只收到前面一截，只给“拦下”
export const ASK_MAX_CHARS = 100000;
const chars = (s: unknown, n: number) => Array.from(String(s || '')).slice(0, n).join('');

// 连接一直挂着，直到用户决定。客户端的等待上限是 timeoutSec + 15 秒。
// 返回 'release' | 'block' | 'timeout'；应用没开、请求失败、连接断了、回的东西看不懂，都返回 null（调用方退回系统对话框）。
export async function askApp({ kind = 'cross', band, from, to, preview, text, files, project, rule, timeoutSec }: AskRequest): Promise<AskAction | null> {
  const body: AskRequest & { chars: number; send_id?: string } = {
    kind, band, from,
    to: { loft: to.loft, loft_name: to.loft_name, agent: to.agent || 'codex', session: to.session || '', title: to.title || '' },
    preview, text: chars(text, ASK_MAX_CHARS), chars: Array.from(String(text || '')).length,
    files: files || [], project: project || '', rule: rule || '', timeoutSec,
  };
  // 应用自己派的活（POST /api/send）给子进程带了这个号：应用认出来后先回界面“已排进等你的一队”，不用等到你点确认
  if (process.env.PIGEON_SEND_ID) body.send_id = process.env.PIGEON_SEND_ID;
  const r = await request<{ action?: string }>('POST', '/api/ask', body, (timeoutSec + 15) * 1000);
  if (!r || r.status !== 200 || !r.json || typeof r.json !== 'object') return null;
  // 旧应用要求改写后发送时，不能按原文放行，也不再退回系统确认框。
  if (r.json.action === 'release_masked' || r.json.action === 'mask') return 'block';
  return ASK_ACTIONS.find(action => action === r.json?.action) ?? null;
}
