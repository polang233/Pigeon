// 只模拟 HTTP 和浏览器事件，走设置页的动作、应用后端和实际模板。
import test from 'node:test';
import assert from 'node:assert/strict';
import liveCase from './live-case.mjs';
import { listen } from '../src/actions.js';
import { connectLive } from '../src/backend/live.js';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { t, LANGS, lang, setLang } from '../src/i18n.js';
import { checkRelease, releaseHTML } from '../src/views/release.js';

const media = globalThis.matchMedia;
globalThis.matchMedia ??= () => ({ matches: false });
const { initSettings, mountSettings } = await import('../src/views/settings.js');
if (!media) delete globalThis.matchMedia;

const tagURL = 'https://github.com/polang233/Pigeon/releases/tag/v';
const url = tagURL + '1.10.0';
const hash = 'aB09'.repeat(16);
const release = { ok: true, status: 'available', latestVersion: '1.10.0', releaseURL: url, dmgName: 'Pigeon-1.10.0.dmg', sha256: hash };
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
  assert.ok(main.innerHTML.includes(hash.toLowerCase()));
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
const render = store => String(releaseHTML(store.state, href => href));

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
      assert.ok(text.includes(url) && text.includes(hash.toLowerCase()));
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
  assert.ok(render(store).includes(t('about.release.example', { version: '1.2.3' })));
  assert.doesNotMatch(render(store), /https?:|href=|<details/);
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
