// 设置 → 关于。点击检查或启动后自动检查一次，结果留在当前页面的内存里，换语言时重新取词。
import { html } from '../html.js';
import { locale, t } from '../i18n.js';

const path = 'ui.set.release';
const tag = 'https://github.com/polang233/Pigeon/releases/tag/v';
const stable = /^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/;

// a 比 b 旧（都是三段十进制）
const older = (a, b) => {
  const x = a.split('.').map(BigInt), y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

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
    // 纵深防御：本机版本已经不旧于发布页时，不显示「发现新版本」
    const mine = (store.state.VERSION || store.state.SETUP?.version)?.app;
    if (result.status === 'available' && typeof mine === 'string' && stable.test(mine) && !older(mine, result.version)) {
      result.status = mine === result.version ? 'current' : 'ahead';
    }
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
// 避免在没有公证或用户正在工作时悄悄覆盖应用。每次启动最多自动查一次，
// 改别的设置不会再触发；查到新版由 onFound 提示（侧栏红点和一条可点的提示）。
let autoDone = false;
export function scheduleAutoCheck(store, { delay = 5000, onFound = () => {} } = {}) {
  if (autoDone || store.state.mode !== 'live' || store.state.SRV?.updates?.autoCheck === false) return () => {};
  let started = false;
  const timer = setTimeout(async () => {
    if (autoDone) return;
    autoDone = started = true;
    // 用户启动后已经手动查过，就不再自动查、也不再重复提示
    if (store.state.ui.set.release) return;
    await checkRelease(store);
    const r = store.state.ui.set.release;
    // 查的途中用户关掉了自动检查，就不提示
    if (r?.status === 'available' && store.state.SRV?.updates?.autoCheck !== false) onFound(r);
  }, Math.max(0, Number(delay) || 0));
  // 已经开始查的不取消：设置变了（SRV）会重排，但不该吞掉这次的结果
  return () => { if (!started) clearTimeout(timer); };
}
// 只给测试用：模拟重新启动
export const resetAutoCheck = () => { autoDone = false; };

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
