// 设置 → 关于。应用负责下载、等待任务和重启，网页只发送用户操作并读取进度。
import { html } from '../html.js';
import { releaseNotes } from '../core/release-notes.js';
import { lang, locale, t } from '../i18n.js';

const path = 'ui.set.release';
const tag = 'https://github.com/polang233/Pigeon/releases/tag/v';
const stable = /^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/;

const validVersion = n => typeof n === 'string' && stable.test(n)
  && n.split('.').every(x => BigInt(x) <= 18446744073709551615n);
const native = st => st.SETUP?.capabilities?.versionInstall === true && !!globalThis.pigeonSnoozeToken;
const active = r => ['starting', 'waiting', 'downloading', 'installing', 'restarting', 'cancelling'].includes(r?.status);
const demoVersion = '1.2.1';
const releases = 'https://github.com/polang233/Pigeon/releases';
export const openAbout = store => { store.set('ui.set.cat', 'about'); store.setView('settings'); };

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
  const { status, latestVersion: version, releaseURL } = body;
  // 和原生一样只认三段 UInt。逐字比对，避免 URL 解析器替我们去掉端口、空白或路径段。
  if (!['available', 'current', 'ahead', 'unknown'].includes(status)
      || !validVersion(version) || releaseURL !== tag + version) return { status: 'failed' };
  return { status, version, ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
    ...(body.installable === true ? { installable: true } : {}),
    ...(body.installBlock === 'location' ? { installBlock: 'location' } : {}) };
}

export async function checkRelease(store) {
  const { mode, ui } = store.state;
  if (mode !== 'live') return store.set(path, { status: 'available', version: demoVersion, installable: true });
  const last = ui.set.release;
  if (last?.status === 'checking' || last?.retryAt || active(last)) return;
  store.set(path, { status: 'checking' });
  let result;
  try {
    result = summary(await store.checkRelease());
    // 纵深防御：本机版本已经不旧于发布页时，不显示「发现新版本」
    const mine = (store.state.VERSION || store.state.SETUP?.version)?.app;
    if (result.status === 'available' && validVersion(mine) && !older(mine, result.version)) {
      result.status = mine === result.version ? 'current' : 'ahead';
    }
  } catch (error) {
    // live.api 对 ok:false 也会抛错。只读错误码和等待时间，不展示原文。
    result = failure(error?.body);
  }
  if (result.seconds) {
    result.retryAt = store.clock() + result.seconds * 1000;
    // 到期只恢复按钮，不自动重试。
    setTimeout(() => { if (store.state.ui.set.release === result) store.set(path, null); }, result.seconds * 1000)?.unref?.();
  }
  store.set(path, result);
}

// 自动检查每次启动一次，只有用户点击「更新并重启」才会发安装请求。
let autoDone = false;
export function scheduleAutoCheck(store, { delay = 5000, onFound = () => {} } = {}) {
  if (autoDone || store.state.mode !== 'live' || store.state.SETUP?.capabilities?.versionCheck === false || store.state.SRV?.updates?.autoCheck === false) return () => {};
  let started = false;
  const timer = setTimeout(async () => {
    if (autoDone || store.state.SRV?.updates?.autoCheck === false) return;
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

const errors = new Set(['check', 'asset', 'location', 'download', 'checksum', 'image', 'bundle',
  'signature', 'gatekeeper', 'gatekeeperUnavailable', 'copy', 'restart', 'rollback', 'restore', 'network']);

function applyUpdate(store, body) {
  const current = store.state.ui.set.release;
  const r = body?.update;
  if (validVersion(body?.installedVersion)) {
    store.set(path, { status: 'updated', version: body.installedVersion });
  } else if (r && ['starting', 'waiting', 'downloading', 'installing', 'restarting', 'cancelling', 'available', 'failed'].includes(r.phase)) {
    const version = validVersion(r.version) ? r.version : current?.version;
    const code = errors.has(r.code) ? r.code : undefined;
    store.set(path, { status: r.phase, version,
      ...(version === current?.version && current?.notes ? { notes: current.notes } : {}),
      installable: code !== 'gatekeeper', code,
      count: Number.isSafeInteger(r.count) && r.count > 0 ? r.count : 0,
      received: Number.isSafeInteger(r.received) && r.received >= 0 ? r.received : 0,
      total: Number.isSafeInteger(r.total) && r.total > 0 ? r.total : undefined });
  }
}

const controls = new WeakMap();
function control(store) {
  if (!controls.has(store)) controls.set(store, { sequence: 0 });
  return controls.get(store);
}

async function updateRequest(store, action) {
  const c = control(store);
  const seq = ++c.sequence;
  try {
    const result = await store.updateRelease(action);
    if (seq === c.sequence) applyUpdate(store, result);
    return true;
  } catch {
    if (seq !== c.sequence || action === 'status') return false;
    store.set(path, { ...store.state.ui.set.release, status: 'failed', code: 'network', installable: true });
  }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function startRelease(store, { delay = pause, fail = false } = {}) {
  const { mode, ui } = store.state;
  const r = ui.set.release;
  if (active(r) || !r?.installable || (mode === 'live' && !native(store.state))) return;
  if (mode === 'live') {
    store.set(path, { ...r, status: 'starting' });
    await updateRequest(store, 'start');
    return;
  }
  const c = control(store), seq = ++c.sequence;
  const step = (status, extra = {}) => store.set(path, { ...r, status, code: undefined, ...extra });
  step('waiting', { count: 2 });
  await delay(2000);
  if (seq !== c.sequence) return;
  for (const received of [0, 8, 19, 36, 48]) {
    step('downloading', { received: received * 1048576, total: 48 * 1048576 });
    await delay(450);
  }
  step('installing');
  await delay(1100);
  if (fail) return step('failed', { code: 'signature' });
  step('restarting');
  await delay(850);
  step('updated');
}

export async function cancelRelease(store) {
  const r = store.state.ui.set.release;
  if (r?.status !== 'waiting') return;
  if (store.state.mode !== 'live') {
    control(store).sequence++;
    store.set(path, { ...r, status: 'available' });
  } else if (native(store.state)) {
    store.set(path, { ...r, status: 'cancelling' });
    await updateRequest(store, 'cancel');
  }
}

export function watchRelease(store, toast) {
  let polling = false, connected = false, request = null, misses = 0;
  const update = async () => {
    if (!native(store.state) || polling) return;
    polling = true;
    const ok = await updateRequest(store, 'status');
    polling = false;
    misses = ok ? 0 : misses + 1;
    // 新版刚打开时要靠这一问确认启动，问失败了就再问，不然会被当成没起来而退回旧版
    if (ok === false && misses <= 90 && request == null) request = setTimeout(() => { request = null; void update(); }, 1000);
    else schedule();
  };
  const schedule = () => {
    if (!native(store.state) || !active(store.state.ui.set.release) || request != null || polling) return;
    request = setTimeout(() => { request = null; void update(); }, 650);
  };
  const setup = () => {
    if (native(store.state) && !connected) {
      connected = true;
      void update();
    }
  };
  store.on(['SETUP'], setup);
  store.on(['link'], () => { if (connected && store.state.link === true) void update(); });
  store.on(['ui.set.release'], () => {
    schedule();
    const r = store.state.ui.set.release;
    if (r?.status === 'updated') {
      toast(t('about.release.updated', { version: r.version }), { label: t('about.release.view'), run: () => openAbout(store) });
    } else if (r?.code === 'rollback' || r?.code === 'restore') {
      toast(message(r), { label: t('about.release.view'), run: () => openAbout(store) });
    }
  });
  setup();
}

export function canUpdatePlugin(st) {
  if (st.mode !== 'live') return st.ui.set.release?.status === 'updated';
  const v = st.VERSION || st.SETUP?.version;
  return native(st) && st.SETUP?.capabilities?.claudePluginUpdate === true &&
    validVersion(v?.claudeUserPlugin) && validVersion(v?.plugin) && older(v.claudeUserPlugin, v.plugin);
}

export async function updatePlugin(store) {
  if (!canUpdatePlugin(store.state) || store.state.ui.set.releasePlugin === 'working') return;
  const key = 'ui.set.releasePlugin';
  store.set(key, 'working');
  try {
    if (store.state.mode === 'live') {
      await store.updateRelease('plugin');
      await store.loadVersion();
    } else await pause(650);
    store.set(key, 'done');
  } catch {
    store.set(key, 'failed');
  }
}

function message(r) {
  const { version, count: n } = r;
  switch (r.status) {
    case 'checking': return t('about.release.checking');
    case 'available': return t('about.release.available', { version });
    case 'current': return t('about.release.current', { version });
    case 'ahead': return t('about.release.ahead', { version });
    case 'unknown': return t('about.release.unknown', { version });
    case 'busy': return t('about.release.busy');
    case 'starting': return t('about.release.starting');
    case 'waiting': return t('about.release.waiting', { n });
    case 'cancelling': return t('about.release.cancelling');
    case 'downloading': return t('about.release.downloading', { size: (r.received / 1048576).toFixed(1) });
    case 'installing': return t('about.release.installing');
    case 'restarting': return t('about.release.restarting');
    case 'updated': return t('about.release.updated', { version });
    case 'limited': {
      if (!r.retryAt) return t('about.release.limited');
      const time = new Date(r.retryAt).toLocaleString(locale(), {
        month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
      });
      return t('about.release.retryAt', { time });
    }
    default: return t(r.code ? `about.release.error.${r.code}` : 'about.release.failed');
  }
}

export function releaseIndicator(st) {
  const r = st.ui.set.release;
  const key = r?.status === 'available' ? 'nav' : active(r) ? 'navActive' : r?.code ? 'navFailed' : '';
  return key ? t(`about.release.${key}`) : '';
}

const button = (action, key, { primary = false, disabled = false } = {}) =>
  html`<button type="button" class="${primary ? 'btn' : 'ghost'} sm" data-action="${action}" ${disabled ? 'disabled' : ''}>${t(`about.release.${key}`)}</button>`;

export function releaseNotice(r) {
  const first = releaseNotes(r.notes, lang())[0];
  if (!first) return message(r);
  const chars = Array.from(first);
  return message(r) + ' · ' + (chars.length > 40 ? chars.slice(0, 39).join('') + '…' : first);
}

export function releaseHTML(st, ext) {
  const r = st.ui.set.release, live = st.mode === 'live';
  const blockedBySystem = r?.status === 'failed' && r.code === 'gatekeeper';
  const install = (!live || native(st)) && r?.installable && ['available', 'failed'].includes(r.status);
  const block = native(st) && r?.status === 'available' && !r.installable;
  const plugin = st.ui.set.releasePlugin;
  const page = validVersion(r?.version) ? tag + r.version : releases;
  const showNotes = r?.status === 'available' || active(r) || r?.status === 'failed';
  const notes = !showNotes ? [] : live ? releaseNotes(r.notes, lang())
    : [t('about.release.sample1'), t('about.release.sample2'), t('about.release.sample3')];
  const link = live && !blockedBySystem && (r?.version || r?.status === 'failed')
    ? ext(page, t(r?.status === 'failed' || block ? 'about.release.openPage' : 'about.release.notes')) : '';
  return html`<div class="srow" data-part="release">
    <div class="sl" style="display:grid;overflow-wrap:anywhere">
      <b>${t('about.release.title')}</b>
      <small>${live ? t('about.release.privacy') : t('about.release.demo')}</small>
      <div role="status">${r ? message(r) : ''}</div>
      ${notes.length ? html`<ul class="release-notes">${notes.map(note => html`<li>${note}</li>`)}</ul>` : ''}
      ${link ? html`<div>${link}</div>` : ''}
      ${block ? html`<small>${t(`about.release.error.${r.installBlock || 'asset'}`)}</small>` : ''}
      ${r?.status === 'downloading' ? html`<progress aria-label="${t('about.release.progress')}"
        ${r.total ? html`value="${Math.min(r.received, r.total)}" max="${r.total}"` : ''}></progress>` : ''}
      ${plugin ? html`<small role="status">${t(`about.release.plugin.${plugin}`)}</small>` : ''}
    </div>
    <div class="sc">
      ${r?.status === 'waiting' ? button('cancel-release', 'cancel') : ''}
      ${install ? button('install-release', r.status === 'failed' ? 'retry' : 'install', { primary: true }) : ''}
      ${blockedBySystem ? ext(page, t('about.release.openPage'), true) : ''}
      ${!blockedBySystem && !install && !active(r) ? button('check-release', r?.status === 'failed' ? 'retry' : 'check', { disabled: r?.status === 'checking' || !!r?.retryAt }) : ''}
      ${canUpdatePlugin(st) && plugin !== 'done' && !active(r)
        ? button('update-release-plugin', 'plugin.update', { disabled: plugin === 'working' }) : ''}
    </div>
  </div>`;
}
