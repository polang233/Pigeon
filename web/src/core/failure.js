// 失败原因的说明：一句原因加一句下一步，词和命令行、原生共用 task.failure.*。
import { locale, t } from '../i18n.js';
import { taskError } from './names.js';

export const FAILURE_CODES = ['quota', 'auth', 'permission', 'too_long', 'timeout', 'network', 'unknown'];
export const failureCode = failure => !failure || typeof failure !== 'object' ? '' : FAILURE_CODES.includes(failure.code) ? failure.code : 'unknown';

export function failureText(failure) {
  const code = failureCode(failure);
  if (!code) return '';
  const at = failure.resetsAt;
  if (code === 'quota' && at) {
    const time = typeof at === 'number' ? new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(at) : String(at);
    return t('task.failure.quotaAt', { time });
  }
  return t(`task.failure.${code}`);
}
// 类别不明时，整理过的报错比笼统的说明有用
export const failureLine = task => failureCode(task.failure) === 'unknown' && taskError(task) || failureText(task.failure);
// 说明之外的原始报错。和说明一样时不再显示一遍
export const failureDetail = task => {
  const error = task.failure && taskError(task) || '';
  return error === failureLine(task) ? '' : error;
};
