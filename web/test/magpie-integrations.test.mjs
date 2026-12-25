// 只在内存里模拟 HTTP、推送、计时器和点击，不启动服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { connectLive, probeLive } from '../src/backend/live.js';
import { fromCards } from '../src/core/quota.js';
import { listen } from '../src/actions.js';

const media = globalThis.matchMedia;
globalThis.matchMedia ??= () => ({ matches: false });
const { startMagpie, autoAgyQuota, refreshAgyQuota } = await import('../src/data/magpie.js');
const { integrationsHTML } = await import('../src/views/integrations.js');
const { initSettings } = await import('../src/views/settings.js');
if (!media) delete globalThis.matchMedia;

const tick = () => new Promise(resolve => setImmediate(resolve));
const path = ['integrations', 'magpie', 'enabled'];
const iso = '2026-12-01T12:34:56Z';
const card = (provider, used = 17) => ({ provider, readAt: iso, windows: [{ name: '5h', used, resetsAt: iso }] });
const settings = enabled => ({ dispatch: { seeded: 99 }, integrations: { magpie: { enabled }, other: true }, quota: { show: 'always' } });
const sample = {
  quotas: { data: [{ ...card('gemini'), extra: 'omit' }, { ...card('claude'), from: 'remote' }] },
  hello: { version: '1.2.3' },
  models: { localPort: 43425, data: [{ id: 'group/sample', context_window: 200000 }, { id: 'm' }, { id: 'other' }] },
};
const usage = { ok: true, readAt: iso, groups: [{ id: 'gemini', windows: [{ window: 'weekly', remaining: 0, resetsAt: '' }] },
  { id: '3p', windows: [{ window: '5h', remaining: 99.5, resetsAt: iso }] }] };

function install(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  globalThis[name] = value;
  t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
}

async function live(t, enabled) {
  const calls = [], intervals = [], events = {}, lofts = { lofts: [{ id: 'local', online: true, sessions: [] }] };
  const env = { srv: enabled === null ? null : settings(enabled), mp: sample, usage };
  t.mock.method(globalThis, 'setInterval', fn => intervals.push(fn));
  t.mock.method(globalThis, 'setTimeout', () => 0);
  install(t, 'document', {
    activeElement: null, querySelector: () => null,
    addEventListener(k, fn) { (events[k] ??= []).push(fn); },
  });
  install(t, 'EventSource', class { constructor() { env.es = this; } });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const method = options.method || 'GET';
    calls.push({ url, method, options });
    let data = { '/api/lofts': lofts, '/api/detect': {}, '/api/notes': { notes: [] }, '/api/usage': { agents: { codex: { n: 4 } } } }[url] || {};
    if (url === '/api/settings') {
      if (method === 'PATCH') {
        if (env.save) await env.save;
        env.srv.integrations.magpie.enabled = JSON.parse(options.body).integrations.magpie.enabled;
      }
      data = env.srv;
    }
    if (url.startsWith('/api/magpie/')) data = await env.mp[url.split('/').at(-1)];
    if (url === '/api/antigravity/usage') data = await env.usage;
    return { ok: data != null && data.ok !== false, status: data == null ? 502 : 200, json: async () => structuredClone(data) };
  });
  const { data, backend } = await connectLive(lofts);
  const s = createStore(data, {}, { backend });
  startMagpie(s);
  await tick();
  return Object.assign(env, { s, st: s.state, calls,
    mpCalls: () => calls.filter(c => c.url.startsWith('/api/magpie/')),
    push(v) { env.es.onmessage({ data: JSON.stringify({ type: 'settings', settings: settings(v) }) }); },
    poll() { intervals.forEach(fn => fn()); events.visibilitychange.forEach(fn => fn()); s.emit('DEV', 'lang', 'refresh-magpie'); },
  });
}

test('三种订阅只认本机对应客户端，Gemini CLI 不给反重力提供派活额度', () => {
  for (const names of [['minimax', 'opencode', 'gemini'], ['MiniMax Code', 'opencode-go', 'gemini_cli']]) {
    const sub = fromCards([...names.map(p => card(p)), { ...card('gemini', 100), last: true, from: 'remote' }], 'here');
    for (const a of ['minimax', 'opencode', 'gemini']) assert.equal(sub[a + '@here'].left, 83);
    assert.equal(sub['antigravity@here'].left, undefined);
    assert.equal(sub['antigravity@here'].src, undefined);
  }
});

test('启动时已禁用，计时、切回、语言、手动刷新、重连均不发 Magpie 请求', async t => {
  const e = await live(t, false);
  e.poll(); e.es.onerror(); e.es.onopen(); await tick();
  assert.equal(e.mpCalls().length, 0);
  assert.deepEqual(e.st.MPQ, { state: 'disabled', cards: 0, quotaCards: [], at: '', ver: '' });
  assert.deepEqual(e.st.SUB, {});
  assert.equal(e.st.MAGPIE.on, false);
  assert.doesNotMatch(String(integrationsHTML(e.st)), /data-action="refresh-magpie"/);
  const saved = Promise.withResolvers();
  e.save = saved.promise;
  const enabling = e.s.setServer(path, true);
  await tick(); e.poll(); await tick();
  assert.equal(e.mpCalls().length, 0);
  saved.resolve(); await enabling; await tick();
  assert.equal(e.mpCalls().length, 3);
  assert.equal(e.st.MPQ.state, 'live');
  assert.equal(e.st.MAGPIE.on, true);
  assert.deepEqual(JSON.parse(e.calls.find(c => c.method === 'PATCH').options.body), { integrations: { magpie: { enabled: true } } });
});

test('设置没读到时保持等待，重试先确认设置，保存开启失败不偷跑', async t => {
  const e = await live(t, null);
  assert.equal(e.st.MPQ.state, 'wait');
  const pane = String(integrationsHTML(e.st));
  assert.match(pane,/class="sw unknown" type="button" disabled/);
  assert.doesNotMatch(pane,/aria-checked|data-action="srv-sw"/);
  assert.match(pane,/data-action="refresh-magpie"/);
  await assert.rejects(e.s.setServer(path, false));
  await assert.rejects(e.s.setServer(path, true));
  assert.equal(e.calls.filter(c=>c.method==='PATCH').length,0);
  assert.equal(e.mpCalls().length, 0);
  e.srv = settings(false);
  e.s.emit('refresh-magpie'); await tick();
  assert.equal(e.st.MPQ.state, 'disabled');
  const saving = Promise.withResolvers();
  e.save = saving.promise;
  const on = e.s.setServer(path, true);
  await tick();
  saving.reject(new Error('failed'));
  await assert.rejects(on);
  await tick();
  e.poll(); await tick();
  assert.equal(e.st.MPQ.state, 'disabled');
  assert.equal(e.mpCalls().length, 0);
});

test('默认开启，真实检查只读本机卡、版本与模型。关闭后重画也不恢复缓存或删历史', async t => {
  const e = await live(t);
  const { st, s } = e;
  assert.equal(e.mpCalls().length, 3);
  assert.ok(e.mpCalls().every(c => c.method === 'GET' && c.options.mode === 'same-origin'));
  assert.equal(st.MPQ.cards, 1);
  assert.deepEqual(st.MPQ.quotaCards, [card('gemini')]);
  assert.equal(st.MAGPIE.modelCount, 2);
  assert.deepEqual(st.MP_GATEWAY, { port:43425, ids:['group/sample','m','other'] });
  assert.equal(st.MAGPIE.groups.length, 1);
  assert.equal(st.CTXW['group/sample'], 200000);
  assert.equal(st.SUB['gemini@local'].left, 83);
  assert.match(String(integrationsHTML(st)), /1\.2\.3/);
  const before = structuredClone(st.USAGE);
  e.mp = { ...sample, hello: { version: '<late>' } };
  s.emit('refresh-magpie'); await tick();
  assert.match(String(integrationsHTML(st)), /&lt;late&gt;/);
  await s.setServer(path, false); await tick();
  e.poll(); await tick();
  assert.equal(e.mpCalls().length, 6);
  assert.equal(st.MPQ.state, 'disabled');
  assert.deepEqual(st.MPQ.quotaCards, []);
  assert.deepEqual(st.SUB, {});
  assert.deepEqual(st.MAGPIE.groups, []);
  assert.equal(st.MP_GATEWAY, null);
  assert.deepEqual(st.CTXW, {});
  assert.deepEqual(st.USAGE, before);
  assert.equal(st.SRV.integrations.other, true);
  assert.equal(st.settings.quota, 'always');
});

test('推送关闭立即生效，关开后旧请求即使无视取消也不会覆盖新卡、版本和模型', async t => {
  const e = await live(t);
  const old = Promise.withResolvers();
  e.mp = { ...sample, quotas: old.promise, hello: { version: 'stale' }, models: { data: [{ id: 'group/stale' }] } };
  e.s.emit('refresh-magpie'); await tick();
  document.activeElement = { tagName: 'INPUT', classList: { contains: () => true } };
  e.push(false); await tick();
  assert.equal(e.st.MPQ.state, 'disabled');
  assert.ok(e.mpCalls().at(-1).options.signal.aborted);
  document.activeElement = null;
  e.mp = sample;
  e.push(true); await tick();
  old.resolve({ data: [card('codex')] }); await tick();
  assert.equal(e.st.MPQ.ver, '1.2.3');
  assert.deepEqual(e.st.MPQ.quotaCards, [card('gemini')]);
  assert.equal(e.st.MAGPIE.groups[0][0], 'group/sample');
});

test('连接失败清掉上次的结果，点击后可恢复，用量入口能跳转到连接设置', async t => {
  const e = await live(t);
  initSettings(e.s);
  const events = {};
  listen({ addEventListener(k, fn) { events[k] = fn; } });
  const click = action => events.click({ target: { closest: () => ({ dataset: { action } }) } });
  click('open-integrations');
  assert.equal(e.st.ui.view, 'settings');
  assert.equal(e.st.ui.set.cat, 'integrations');
  e.mp = {};
  click('refresh-magpie'); await tick();
  assert.equal(e.st.MPQ.state, 'off');
  assert.deepEqual(e.st.MPQ.quotaCards, []);
  assert.equal(e.st.MAGPIE.on, false);
  e.mp = sample;
  click('refresh-magpie'); await tick();
  assert.equal(e.st.MPQ.state, 'live');
  assert.equal(e.st.AGY_QUOTA.state, 'idle');
  click('refresh-agy-quota'); await tick();
  assert.equal(e.st.AGY_QUOTA.state, 'ready');
});

test('打开接入页时自动读一次反重力：没有 agy、已关闭、十分钟内都不读，重读时先留着旧数字', async t => {
  const e = await live(t, false);
  const { st, s } = e, sent = () => e.calls.filter(c => c.url === '/api/antigravity/usage').length;
  st.AGY_CLI = false;
  await autoAgyQuota(s, Date.now());
  assert.equal(sent(), 0);
  st.AGY_CLI = true;
  await autoAgyQuota(s);
  assert.equal(st.AGY_QUOTA.state, 'ready');
  await autoAgyQuota(s);
  assert.equal(sent(), 1);
  const states = [];
  s.on(['AGY_QUOTA'], () => states.push([st.AGY_QUOTA.state, st.AGY_QUOTA.groups.length]));
  await autoAgyQuota(s, Date.now() + 11 * 60000);
  assert.deepEqual(states, [['loading', 2], ['ready', 2]]);
  st.SETUP = { ...st.SETUP, capabilities: { agyQuota: false } };
  await autoAgyQuota(s, Date.now() + 60 * 60000);
  assert.equal(sent(), 2);
});

test('反重力不随轮询读，手动查询同源 POST，重复点击合并，结果不改变派活额度', async t => {
  const e = await live(t, false);
  const { st, s } = e, before = structuredClone(st.SUB);
  const sent = () => e.calls.filter(c => c.url === '/api/antigravity/usage');
  e.poll(); await tick();
  assert.equal(sent().length, 0);
  const states = [];
  s.on(['AGY_QUOTA'], () => states.push(st.AGY_QUOTA.state));
  await Promise.all([refreshAgyQuota(s), refreshAgyQuota(s)]);
  await tick();
  assert.deepEqual(states, ['loading', 'ready']);
  assert.equal(sent().length, 1);
  assert.equal(sent()[0].method, 'POST');
  assert.equal(sent()[0].options.mode, 'same-origin');
  assert.deepEqual(st.AGY_QUOTA.groups, usage.groups);
  assert.deepEqual(st.SUB, before);
  for (const code of ['missing', 'unavailable', 'timeout', 'invalid']) {
    e.usage = { ok: false, code, extra: 'secret' };
    await refreshAgyQuota(s);
    assert.deepEqual(st.AGY_QUOTA, { state: 'error', code, readAt: '', groups: [] });
  }
  for (const remaining of [-1, 101, '50', null]) {
    e.usage = structuredClone(usage);
    e.usage.groups[0].windows[0].remaining = remaining;
    await refreshAgyQuota(s);
    assert.equal(st.AGY_QUOTA.code, 'invalid');
  }
  assert.equal(e.mpCalls().length, 0);
});

test('预览与全新安装不探测真实服务，示例开关与手动查询均不发请求', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('演示禁止请求'));
  install(t, 'location', { search: '' });
  for (const fresh of [false, true]) {
    location.search = fresh ? '?fresh=1' : '?workspace=1';
    assert.equal(await probeLive(), null);
    const s = createStore(createMock(Date.now(), { fresh, workspace: !fresh })), st = s.state;
    startMagpie(s); await tick();
    assert.equal(st.MPQ.state, 'demo');
    assert.equal(st.MPQ.cards > 0, !fresh);
    assert.equal(st.AGY_QUOTA.state, 'idle');
    s.setServer(path, false); await tick();
    assert.equal(st.MPQ.state, 'disabled');
    assert.equal(st.MAGPIE.on, false);
    assert.deepEqual(st.SUB, {});
    s.setServer(path, true); await tick();
    assert.equal(st.MAGPIE.on, !fresh);
    await refreshAgyQuota(s);
    assert.equal(st.AGY_QUOTA.state, 'ready');
    assert.deepEqual(st.AGY_QUOTA.groups.map(g => g.id), ['gemini', '3p']);
  }
  assert.equal(fetch.mock.callCount(), 0, fetch.mock.calls.map(c => c.arguments[0] + ' ' + c.error?.stack).join('\n'));
});
