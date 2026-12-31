// 只模拟 HTTP 和浏览器事件，走设置页的动作、应用后端和实际模板。
import test from 'node:test';
import assert from 'node:assert/strict';
import liveCase from './live-case.mjs';
import { listen } from '../src/actions.js';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { t, LANGS, lang, setLang } from '../src/i18n.js';
import { releaseNotice, checkRelease, releaseHTML, startRelease, cancelRelease, canUpdatePlugin, updatePlugin, releaseIndicator, watchRelease } from '../src/views/release.js';

const media = globalThis.matchMedia;
globalThis.matchMedia ??= () => ({ matches: false });
const { initSettings, mountSettings } = await import('../src/views/settings.js');
if (!media) delete globalThis.matchMedia;

const tagURL = 'https://github.com/polang233/Pigeon/releases/tag/v';
const url = tagURL + '1.10.0';
const hash = 'aB09'.repeat(16);
const release = { ok: true, status: 'available', latestVersion: '1.10.0', releaseURL: url, installable: true, dmgName: 'Pigeon-1.10.0.dmg', sha256: hash };
function nativeToken(ctx) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'pigeonSnoozeToken');
  ctx.after(() => {
    if (previous) Object.defineProperty(globalThis, 'pigeonSnoozeToken', previous);
    else delete globalThis.pigeonSnoozeToken;
  });
  globalThis.pigeonSnoozeToken = 'native-token';
}
const tick = () => new Promise(resolve => setImmediate(resolve));

liveCase('关于页和刷新仅读本机版本；点击只发一次空 JSON，外链沿用应用导航代理', async ctx => {
  const lofts = { lofts: [{ id: 'local', sessions: [], online: true }] };
  const events = {}, requests = [], pending = Promise.withResolvers();
  let reply = pending.promise;
  globalThis.document = { addEventListener() {}, querySelector: () => null, activeElement: null };
  globalThis.EventSource = class {};
  globalThis.fetch = async (path, options) => {
    requests.push({ path, ...options });
    const body = path === '/api/version/check' ? await reply : ({
      '/api/lofts': lofts, '/api/settings': { dispatch: { seeded: 99 } }, '/api/version': { app: '1.9.0' },
    })[path] || {};
    return { ok: true, status: 200, json: async () => body };
  };
  const { data, backend } = await connectLive(lofts);
  const store = createStore(data, {}, { backend });
  store.setView('settings');
  store.set('ui.set.cat', 'about');
  const warn = console.warn;
  ctx.mock.method(console, 'warn', (...args) => {
    if (!String(args[0]).startsWith('动作重名了：')) warn(...args);
  });
  initSettings(store);
  listen({ addEventListener(type, fn) { events[type] = fn; } });
  const parts = [], main = { querySelector(selector) { parts.push(selector); return null; } };
  ctx.after(mountSettings(main));
  const draw = () => { store.emit('VERSION', 'lang'); store.flush(); return main.innerHTML; };
  await tick();
  store.set('ui.set.cat', 'safe');
  const fallback = draw();
  assert.match(fallback, /id="setcat-look"[^>]*aria-selected="true"/);
  assert.doesNotMatch(fallback, /setcat-safe|set-secrets/);
  store.set('ui.set.cat', 'about');
  const initial = draw();
  assert.match(initial, /v1\.9\.0/);
  assert.ok(initial.includes(t('about.release.privacy')));
  assert.doesNotMatch(initial, /releases\/tag\//);
  assert.deepEqual(requests.filter(r => r.path.startsWith('/api/version')).map(r => r.method + ' ' + r.path), ['GET /api/version']);
  const action = initial.match(/data-action="(check-release)"/)[1];
  const click = () => events.click({ target: { closest: () => ({ dataset: { action } }) } });
  const start = requests.length;
  click(); click();
  assert.match(draw(), /data-action="check-release"[^>]* disabled/);
  assert.deepEqual(requests.slice(start).map(({ path, method, body }) => [path, method, body]), [['/api/version/check', 'POST', '{}']]);
  pending.resolve(release);
  await tick();
  assert.ok(parts.includes('[data-part="release"]'));
  assert.ok(draw().includes(`href="${url}" target="_blank" rel="noopener"`));
  assert.doesNotMatch(main.innerHTML, new RegExp(hash, 'i'));
  assert.doesNotMatch(main.innerHTML, /releases\/download|\bdownload=/);
  reply = { ok: false, code: 'rate_limited', retryAfter: 60, error: 'PRIVATE' };
  click(); await tick();
  assert.equal(store.state.ui.set.release.status, 'limited');
  assert.doesNotMatch(draw(), /PRIVATE|releases\/tag\/|<details/);
  click();
  assert.equal(requests.length, start + 2);
});

function fixture(reply, mode = 'live') {
  const store = createStore(createMock(), {}, { clock: () => 1000 });
  store.state.mode = mode;
  store.checkRelease = () => reply;
  return store;
}
const render = store => String(releaseHTML(store.state, (href, label) => href + " " + label));

test('四种比较结果分开显示，切换语言不再请求', async ctx => {
  const original = lang();
  ctx.after(() => setLang(original));
  for (const status of ['available', 'current', 'ahead', 'unknown']) {
    const store = fixture({ ...release, status });
    await checkRelease(store);
    for (const l of LANGS) {
      setLang(l);
      const text = render(store);
      assert.ok(text.includes(t('about.release.' + status, { version: '1.10.0' })));
      assert.ok(text.includes(url));
      assert.doesNotMatch(text, new RegExp(hash, 'i'));
      assert.doesNotMatch(text, /\{\w+\}|disabled/);
    }
  }
});

test('只接受固定发布页、匹配的三段版本号和可信的比较状态', async () => {
  const urls = [null, url + ' ', url + '?x', url + '#x', url.replace('https:', 'http:'),
    url.replace('.com', '.com:443'), url.replace('.com', '.com@evil.invalid'),
    url.replace('Pigeon', 'pigeon'), url.replace('tag/v', 'tag/'), url.replace('tag/v', 'tag/%76'),
    url.replace('tag/', 'tag/../tag/'), url.replace('1.10', '1.11')];
  const versions = ['01.10.0', '1.10', '1.10.0-beta', '1.10.0\n', '1.10.0/..', '18446744073709551616.1.0', ['1.10.0']];
  for (const patch of [{ ok: 1 }, { status: 'demo' }, ...urls.map(releaseURL => ({ releaseURL })),
    ...versions.map(latestVersion => ({ latestVersion, releaseURL: url.replace('1.10.0', latestVersion) }))]) {
    const store = fixture({ ...release, ...patch });
    await checkRelease(store);
    assert.deepEqual(store.state.ui.set.release, { status: 'failed' }, JSON.stringify(patch));
    assert.doesNotMatch(render(store), /releases\/tag\/|<details/);
  }
});

test('缺摘要、摘要不合法或安装包名不符都不提供校验值，仍可看发布页', async () => {
  for (const patch of [{ dmgName: 'Pigeon-1.9.0.dmg' }, { dmgName: null }, { sha256: null },
    { sha256: hash + '\n' }, { sha256: 'z'.repeat(64) }, { sha256: [hash] }, { sha256: '<img>' }]) {
    const store = fixture({ ...release, ...patch });
    await checkRelease(store);
    assert.ok(render(store).includes(url));
    assert.doesNotMatch(render(store), /<details|<img/);
  }
});

test('离线、错误、忙碌和限流不冒充成功，限流过后只恢复按钮', async ctx => {
  const store = fixture(null);
  for (const [body, status] of [[null, 'failed'], [{ ok: false, code: 'busy' }, 'busy'],
    [{ ok: false, code: 'rate_limited', retryAfter: -1 }, 'limited'], [{ ok: false, code: 'invalid' }, 'failed']]) {
    store.checkRelease = async () => { throw Object.assign(Error('PRIVATE'), { body }); };
    await checkRelease(store);
    assert.ok(render(store).includes(t('about.release.' + status)));
    assert.doesNotMatch(render(store), /PRIVATE|disabled|releases\/tag\//);
  }
  let expire, calls = 0;
  ctx.mock.method(globalThis, 'setTimeout', (fn, ms) => { assert.equal(ms, 180000); expire = fn; });
  store.checkRelease = () => { calls++; return { ok: false, code: 'rate_limited', retryAfter: 180 }; };
  await checkRelease(store);
  assert.equal(store.state.ui.set.release.retryAt, 181000);
  assert.match(render(store), / disabled/);
  await checkRelease(store);
  expire();
  assert.doesNotMatch(render(store), / disabled/);
  assert.equal(calls, 1);
});

test('演示不调用后端、不联网也不提供外链', async ctx => {
  const store = fixture(release, 'demo');
  const fetch = ctx.mock.method(globalThis, 'fetch', () => null);
  const check = ctx.mock.method(store, 'checkRelease');
  assert.ok(render(store).includes(t('about.release.demo')));
  await checkRelease(store);
  assert.ok(render(store).includes(t('about.release.available', { version: '1.2.1' })));
  assert.doesNotMatch(render(store), /https?:|href=|<details/);
  assert.ok(render(store).includes(t('about.release.sample1')));
  assert.equal(check.mock.callCount() + fetch.mock.callCount(), 0);
});

test('自动检查更新默认开启，每次启动只查一次，有新版才提示，关闭后不查', async ctx => {
  const { scheduleAutoCheck, resetAutoCheck } = await import('../src/views/release.js');
  let calls = 0, latest = '1.0.0';
  const make = SRV => ({
    state: { mode: 'live', SRV, ui: { set: { release: null } } },
    clock: () => 0,
    set(path, value) { this.state.ui.set.release = value; },
    checkRelease() { calls++; return Promise.resolve({ ok: true, status: latest === '1.0.0' ? 'current' : 'available', latestVersion: latest, releaseURL: tagURL + latest }); },
  });
  ctx.mock.method(globalThis, 'setTimeout', fn => { queueMicrotask(fn); return 1; });
  const found = [];
  resetAutoCheck();
  scheduleAutoCheck(make({}), { delay: 0, onFound: r => found.push(r.version) });
  await tick(); await tick();
  assert.equal(calls, 1);
  assert.deepEqual(found, []);
  // 同一次启动里改别的设置（SRV 变了）再排一次，不会再查
  scheduleAutoCheck(make({}), { delay: 0, onFound: r => found.push(r.version) });
  await tick(); await tick();
  assert.equal(calls, 1);

  resetAutoCheck();
  latest = '9.9.9';
  scheduleAutoCheck(make({}), { delay: 0, onFound: r => found.push(r.version) });
  await tick(); await tick();
  assert.equal(calls, 2);
  assert.deepEqual(found, ['9.9.9']);

  resetAutoCheck();
  scheduleAutoCheck(make({ updates: { autoCheck: false } }), { delay: 0 });
  await tick(); await tick();
  assert.equal(calls, 2);
});

test('Mac 由能力与原生页面令牌共同决定更新按钮，Windows 继续检查', async ctx => {
  const store = fixture(release);
  await checkRelease(store);
  store.state.SETUP = { capabilities: { versionCheck: true } };
  assert.doesNotMatch(render(store), /install-release/);
  store.state.SETUP.capabilities.versionInstall = true;
  assert.doesNotMatch(render(store), /install-release/);
  nativeToken(ctx);
  assert.match(render(store), /class="btn sm" data-action="install-release"/);
  assert.ok(render(store).includes(t('about.release.notes')));
  assert.equal(releaseIndicator(store.state), t('about.release.nav'));

  const count = { start: 0 };
  store.updateRelease = async action => {
    count[action] = (count[action] || 0) + 1;
    return { ok: true, update: action === 'start' ? { phase: 'waiting', count: 2, version: '1.10.0' } :
      { phase: 'available', version: '1.10.0' } };
  };
  await Promise.all([startRelease(store), startRelease(store)]);
  assert.equal(count.start, 1);
  assert.ok(render(store).includes(t('about.release.waiting', { n: 2 })));
  assert.match(render(store), /cancel-release/);
  await cancelRelease(store);
  assert.equal(count.cancel, 1);
  assert.match(render(store), /install-release/);

  for (const code of [undefined, 'location']) {
    store.checkRelease = () => ({ ...release, installable: false, installBlock: code });
    await checkRelease(store);
    assert.doesNotMatch(render(store), /install-release/);
    assert.ok(render(store).includes(t('about.release.error.' + (code || 'asset'))));
    assert.ok(render(store).includes(url));
  }
});

test('原生安装请求携带令牌，提交空对象，普通检查没有安装令牌', async ctx => {
  nativeToken(ctx);
  const sent = [];
  ctx.mock.method(globalThis, 'fetch', async (path, opts) => {
    sent.push([path, opts.method, opts.body, opts.headers['x-pigeon-snooze']]);
    return { ok: true, json: async () => ({ ok: true }) };
  });
  const { api } = await import('../src/backend/live.js');
  await api('/api/version/check', { method: 'POST', body: {} });
  for (const action of ['status', 'start', 'cancel']) {
    await api('/api/version/update/' + action, { method: 'POST', body: {} });
  }
  await api('/api/version/plugin/update', { method: 'POST', body: {} });
  assert.deepEqual(sent, [
    ['/api/version/check', 'POST', '{}', undefined],
    ['/api/version/update/status', 'POST', '{}', 'native-token'],
    ['/api/version/update/start', 'POST', '{}', 'native-token'],
    ['/api/version/update/cancel', 'POST', '{}', 'native-token'],
    ['/api/version/plugin/update', 'POST', '{}', 'native-token'],
  ]);
});

test('重启结果仅提示一次，插件版本确实较旧时才有手动更新按钮', async ctx => {
  nativeToken(ctx);
  const store = fixture(release);
  store.state.SETUP = { capabilities: { versionInstall: true, claudePluginUpdate: true } };
  store.state.VERSION = { app: '1.10.0', plugin: '1.10.0', claudeUserPlugin: '1.9.0' };
  const sent = [], shown = [];
  store.updateRelease = async action => {
    sent.push(action);
    return action === 'status' ? { update: { phase: 'idle' }, installedVersion: '1.10.0' } : { ok: true };
  };
  store.loadVersion = async () => { store.state.VERSION.claudeUserPlugin = '1.10.0'; };
  watchRelease(store, msg => shown.push(msg));
  store.emit('SETUP'); await tick();
  assert.deepEqual(sent, ['status']);
  assert.deepEqual(shown, [t('about.release.updated', { version: '1.10.0' })]);
  assert.equal(canUpdatePlugin(store.state), true);
  assert.match(render(store), /update-release-plugin/);
  await updatePlugin(store);
  assert.deepEqual(sent, ['status', 'plugin']);
  assert.equal(canUpdatePlugin(store.state), false);
  assert.ok(render(store).includes(t('about.release.plugin.done')));
});

test('新版第一次确认失败会接着问，直到确认成功', async ctx => {
  nativeToken(ctx);
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const store = fixture(release);
  store.state.SETUP = { capabilities: { versionInstall: true } };
  const shown = [];
  let n = 0;
  store.updateRelease = async () => {
    if (++n < 3) throw Error('暂时连不上');
    return n === 3 ? { update: { phase: 'restarting', version: '1.10.0' }, installedVersion: '' } : { update: { phase: 'idle' }, installedVersion: '1.10.0' };
  };
  watchRelease(store, msg => shown.push(msg));
  store.emit('SETUP');
  for (let i = 0; i < 6; i++) { await tick(); await tick(); ctx.mock.timers.tick(1000); }
  assert.equal(n, 4);
  assert.deepEqual(shown, [t('about.release.updated', { version: '1.10.0' })]);
});

test('演示可取消等待、显示进度、失败后重试并模拟重启', async ctx => {
  const store = fixture(release, 'demo');
  const fetch = ctx.mock.method(globalThis, 'fetch', () => { throw Error('演示联网'); });
  await checkRelease(store);
  let complete = Promise.withResolvers();
  const waiting = startRelease(store, { delay: () => complete.promise });
  await cancelRelease(store);
  complete.resolve();
  await waiting;
  assert.equal(store.state.ui.set.release.status, 'available');
  const phases = [];
  const delay = async () => {
    phases.push(store.state.ui.set.release.status);
    if (phases.at(-1) === 'downloading') assert.match(render(store), /<progress.*\svalue=/s);
  };
  await startRelease(store, { delay, fail: true });
  assert.ok(render(store).includes(t('about.release.error.signature')));
  assert.ok(render(store).includes(t('about.release.retry')));
  await startRelease(store, { delay });
  assert.deepEqual([...new Set(phases)], ['waiting', 'downloading', 'installing', 'restarting']);
  assert.ok(render(store).includes(t('about.release.updated', { version: '1.2.1' })));
  assert.match(render(store), /update-release-plugin/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('Gatekeeper 拒绝时主按钮打开本次发布页，拒绝状态不再发送安装请求', async ctx => {
  nativeToken(ctx);
  const store = fixture(release);
  store.state.SETUP = { capabilities: { versionInstall: true } };
  await checkRelease(store);
  const requests = [];
  store.updateRelease = async action => {
    requests.push(action);
    return { ok: true, update: { phase: 'failed', version: '1.10.0', code: 'gatekeeper' } };
  };
  await startRelease(store);
  const links = [];
  const text = String(releaseHTML(store.state, (href, label, primary) => { links.push([href, label, primary]); }));
  assert.ok(text.includes(t('about.release.error.gatekeeper')));
  assert.deepEqual(links, [[url, t('about.release.openPage'), true]]);
  assert.doesNotMatch(text, /install-release/);
  await startRelease(store);
  assert.deepEqual(requests, ['start']);
});

test('更新内容只按文字显示，等待、下载、失败、取消仍能查看同一版的说明', async ctx => {
  nativeToken(ctx);
  const store = fixture({ ...release, notes: '- [检查](javascript:alert(1)) <svg onload=alert(1)> 2 < 3 & "引号"\n- 下一条' });
  store.state.SETUP = { capabilities: { versionInstall: true } };
  await checkRelease(store);
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  let phase = 'available';
  store.updateRelease = async () => ({ update: { phase, version: '1.10.0' } });
  watchRelease(store, () => {});
  await tick();
  for (phase of ['available', 'waiting', 'downloading', 'failed']) {
    if (phase === 'waiting') await startRelease(store);
    else if (phase !== 'available') ctx.mock.timers.tick(650);
    await tick();
    const text = render(store);
    assert.equal(store.state.ui.set.release.status, phase);
    assert.match(text, /<li>检查 2 &lt; 3 &amp; &quot;引号&quot;<\/li>/);
    assert.doesNotMatch(text, /javascript:|<svg|onload/);
    assert.ok(text.indexOf(url) > text.indexOf('下一条'));
  }
  store.updateRelease = async () => ({ update: { phase: 'waiting', version: '1.11.0' } });
  await startRelease(store);
  assert.doesNotMatch(render(store), /下一条/);
});

test('无列表时只显示发布页链接，已是最新版时不展示更新列表', async () => {
  for (const patch of [{ notes: '普通段落' }, { notes: null }, { notes: 42 }, { notes: '- 不显示', status: 'current' }]) {
    const store = fixture({ ...release, ...patch });
    await checkRelease(store);
    assert.ok(render(store).includes(url));
    assert.doesNotMatch(render(store), /release-notes|普通段落|不显示/);
  }
});

test('启动提示只用当前语言的第一条，保留版本号，长内容截断', async ctx => {
  const original = lang();
  ctx.after(() => setLang(original));
  const notes = '<!-- whatsnew:zh-Hans -->\n- ' + '好'.repeat(90) + '\n- 第二条\n<!-- /whatsnew -->\n<!-- whatsnew:en -->\n- Fix\n<!-- /whatsnew -->';
  const store = fixture({ ...release, notes });
  await checkRelease(store);
  setLang('zh-Hant');
  assert.match(releaseNotice(store.state.ui.set.release), /1\.10\.0.*好{39}…$/);
  setLang('en');
  assert.match(releaseNotice(store.state.ui.set.release), /1\.10\.0.*Fix$/);
  assert.doesNotMatch(render(store), /第二条/);
});
