// 设置 → 关于。只在点击时请求，结果留在当前页面的内存里，换语言时重新取词。
import { html } from '../html.js';
import { locale, t } from '../i18n.js';

const path = 'ui.set.release';
const tag = 'https://github.com/polang233/Pigeon/releases/tag/v';
const stable = /^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/;

function failure(body) {
  if (body?.ok === false) {
    if (body.code === 'busy') return { status: 'busy' };
    if (body.code === 'rate_limited') {
      const n = body.retryAfter;
      return { status: 'limited', seconds: Number.isInteger(n) && n > 0 && n <= 86400 ? n : 0 };
    }
  }
  return { status: 'failed' };
}

function summary(body) {
  if (body?.ok !== true) return failure(body);
  const { status, latestVersion: version, releaseURL, dmgName, sha256 } = body;
  // 和原生一样只认三段 UInt。逐字比对，避免 URL 解析器替我们去掉端口、空白或路径段。
  if (!['available', 'current', 'ahead', 'unknown'].includes(status)
      || typeof version !== 'string' || !stable.test(version)
      || version.split('.').some(n => BigInt(n) > 18446744073709551615n)
      || releaseURL !== tag + version) return { status: 'failed' };

  const result = { status, version };
  if (dmgName === `Pigeon-${version}.dmg` && typeof sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(sha256)) {
    result.dmgName = dmgName;
    result.sha256 = sha256.toLowerCase();
  }
  return result;
}

export async function checkRelease(store) {
  const { mode, ui } = store.state;
  if (mode !== 'live') return store.set(path, { status: 'demo' });
  const last = ui.set.release;
  if (last?.status === 'checking' || last?.retryAt) return;
  store.set(path, { status: 'checking' });
  let result;
  try {
    result = summary(await store.checkRelease());
  } catch (error) {
    // live.api 对 ok:false 也会抛错。只读错误码和等待时间，不展示原文。
    result = failure(error?.body);
  }
  if (result.seconds) {
    result.retryAt = store.clock() + result.seconds * 1000;
    // 到期只恢复按钮，不自动重试。
    setTimeout(() => store.set(path, null), result.seconds * 1000);
  }
  store.set(path, result);
}

// 自动更新只做安全的版本检查。下载和替换仍由用户从 GitHub 发布页确认，
// 避免在没有公证或用户正在工作时悄悄覆盖应用。
export function scheduleAutoCheck(store, delay = 5000) {
  if (store.state.mode !== 'live' || store.state.SRV?.updates?.autoCheck === false) return () => {};
  let cancelled = false;
  const timer = setTimeout(() => {
    if (!cancelled && !store.state.ui.set.release) checkRelease(store);
  }, Math.max(0, Number(delay) || 0));
  return () => { cancelled = true; clearTimeout(timer); };
}

function message(r) {
  const version = r.version;
  switch (r.status) {
    case 'checking': return t('about.release.checking');
    case 'available': return t('about.release.available', { version });
    case 'current': return t('about.release.current', { version });
    case 'ahead': return t('about.release.ahead', { version });
    case 'unknown': return t('about.release.unknown', { version });
    case 'demo': return t('about.release.example', { version: '1.2.3' });
    case 'busy': return t('about.release.busy');
    case 'limited': {
      if (!r.retryAt) return t('about.release.limited');
      const time = new Date(r.retryAt).toLocaleString(locale(), {
        month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
      });
      return t('about.release.retryAt', { time });
    }
    default: return t('about.release.failed');
  }
}

export function releaseHTML(st, ext) {
  const r = st.ui.set.release, live = st.mode === 'live';
  const disabled = r?.status === 'checking' || r?.retryAt;
  return html`<div class="srow" data-part="release">
    <div class="sl" style="display:grid;overflow-wrap:anywhere">
      <b>${t('about.release.title')}</b>
      <small id="release-info">${live ? t('about.release.privacy') : t('about.release.demo')}</small>
      <div role="status">${r ? message(r) : ''}
        ${live && r?.version ? ext(tag + r.version, t('about.releases')) : ''}</div>
      ${live && r?.sha256 ? html`<details class="check-again"><summary>${t('about.release.hash', { name: r.dmgName })}</summary>
        <code>${r.sha256}</code></details>` : ''}
    </div>
    <div class="sc"><button type="button" class="ghost sm" data-action="check-release"
      aria-describedby="release-info" ${disabled ? 'disabled' : ''}>${t('about.release.check')}</button></div>
  </div>`;
}
