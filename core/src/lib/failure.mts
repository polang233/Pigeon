// 终态只存类别和明确的重置时刻。未分类时保留适配器的简短诊断。
import { lang, locale, t } from './i18n.mjs';
import { maskSecrets } from './secrets.mjs';

export type FailureCode = keyof typeof SIGNALS | 'unknown';
export type Failure = { code: FailureCode; resetsAt?: number };
type IntegerCheck = (input: unknown) => input is number;
type FailureFields = {
  code?: unknown; type?: unknown; message?: unknown; resetsAt?: unknown; resets_at?: unknown; reset_at?: unknown;
};

export const FAILURE_CODES: FailureCode[] = ['quota', 'auth', 'permission', 'too_long', 'timeout', 'network', 'unknown'];

export function cleanFailure(value: unknown): Failure | undefined {
  if (!FAILURE_CODES.includes((value as FailureFields | null)?.code as FailureCode)) return undefined;
  const resetsAt = (value as FailureFields).resetsAt;
  return { code: (value as { code: FailureCode }).code, ...((Number.isSafeInteger as IntegerCheck)(resetsAt) && resetsAt > 0 && resetsAt <= 8.64e15 && { resetsAt }) };
}

const SIGNALS = {
  quota: /\b(?:quota|resource_exhausted|rate_limit(?:ed|_error|_exceeded)?|usage_limit_reached|quota_exceeded|insufficient_quota)\b|(?:rate|usage|spending) limit|额度|額度|用量上限|次数用完/i,
  auth: /\b(?:auth(?:entication)?(?:_failed|_error)?|unauthenticated|unauthorized|invalid_api_key|missing_credential)\b|not logged in|log[ -]?in|sign[ -]?in|api key|登录|登入|鉴权|驗證失敗/i,
  permission: /\b(?:permission_(?:denied|error)|forbidden)\b|permission denied|requires approval|approval required|soft-denied|权限不足|權限不足|没有权限|沒有權限/i,
  too_long: /\b(?:max_tokens|max_output_tokens|max_turn_requests|context_length_exceeded|model_context_window_exceeded|output_token_limit|too_large)\b|too\s*large|(?:output|context|maximum).{0,24}(?:token limit|too long)|token.{0,16}(?:上限|过长|過長)/i,
  timeout: /\b(?:timeout|cli_timeout|etimedout|deadline_exceeded)\b|timed?\s*out|deadline exceeded|超时|逾時|超過.{0,8}分鐘|超过.{0,8}分钟/i,
  network: /\b(?:network|econnrefused|econnreset|enotfound|enetwork|eai_again|enetunreach|ehostunreach|unavailable)\b|connection (?:refused|reset|failed|closed)|failed to connect|could not connect|fetch failed|连接不上|連線失敗|连不上|连接中断|連線中斷/i,
};

const HTTP: Partial<Record<string, FailureCode>> = { 401: 'auth', 403: 'permission', 429: 'quota' };
// 只认写明是状态码的数字，“429 tokens”不算
const STATUS = /(?:\b(?:http|status|code|error)\b[^\w\n]{0,4}(?:status|code)?[^\w\n]{0,4}(401|403|429)\b)|^\s*(401|403|429)\b(?!\s*tokens?\b)|\b(401|403|429)\s+(?:too many|unauthorized|forbidden)/i;
// 描述里原样带出来的错误标识，比“login”“api key”这类常见词可靠
const TOKENS: Partial<Record<FailureCode, RegExp>> = {
  too_long: /\b(?:context_length_exceeded|model_context_window_exceeded|max_output_tokens|output_token_limit)\b/i,
  quota: /\b(?:resource_exhausted|usage_limit_reached|quota_exceeded|insufficient_quota|rate_limit_(?:error|exceeded))\b/i,
  auth: /\b(?:invalid_api_key|missing_credential|unauthenticated)\b/i,
  permission: /\bpermission_(?:denied|error)\b|permission denied/i,
};

function resetTime(value: unknown): number | undefined {
  if ((Number.isSafeInteger as IntegerCheck)(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value !== 'string') return undefined;
  if (/^\d{10}(?:\d{3})?$/.test(value)) return resetTime(Number(value));
  // 日期、时间与时区齐全才可以换算为绝对时刻。
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    ? Date.parse(value) : undefined;
}

export function classifyFailure(detail: unknown, code?: string): Failure {
  const info: FailureFields = typeof detail === 'object' && detail ? detail as FailureFields : { message: detail };
  const text = [info.code, info.type, info.message].filter(s => typeof s === 'string' || typeof s === 'number').join(' ');
  // 先信结构化的错误码，再看描述里的 HTTP 状态和错误标识，最后才按常见说法猜
  const kind: (value: unknown) => string | undefined = value => HTTP[value as string] || Object.keys(SIGNALS).find(k => SIGNALS[k as keyof typeof SIGNALS].test(String(value ?? '')));
  code ||= FAILURE_CODES.includes(info.code as FailureCode) ? info.code as FailureCode
    : kind(info.code) || kind(info.type) || HTTP[STATUS.exec(text)?.slice(1).find(Boolean)!]
      || Object.keys(SIGNALS).find(k => TOKENS[k as FailureCode]?.test(text)) || Object.keys(SIGNALS).find(k => SIGNALS[k as keyof typeof SIGNALS].test(text)) || 'unknown';
  const explicit = /(?:resets?\s+at|reset[_ ]time|重置时间|重設時間)\s*[:：]?\s*(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})|\d{13}|\d{10})\b/i.exec(text)?.[1];
  const resetsAt = resetTime(info.resetsAt ?? info.resets_at ?? info.reset_at ?? explicit);
  return cleanFailure({ code, ...(code === 'quota' && { resetsAt }) }) || { code: 'unknown' };
}

export function failureText(failure: Failure | null | undefined, diagnostic = '') {
  const code = failure?.code || 'unknown';
  if (code === 'quota' && failure!.resetsAt) {
    const time = new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(failure!.resetsAt);
    return t('task.failure.quotaAt', { time });
  }
  if (code === 'unknown' && diagnostic) {
    const text = maskSecrets(String(diagnostic)).text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    const detail = Array.from(text).slice(0, 240).join('').replace(/[.!?。！？]+$/, '');
    // 英文诊断以冒号、分号收尾时，不再叠加一个句号。
    if (detail) return t('task.failure.detailNext', { detail: lang() === 'en' ? detail.replace(/[:;：；]+$/, '') : detail });
  }
  return t(`task.failure.${code}`);
}
