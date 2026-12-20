// 桌面软件不该犯的小毛病：连点重复发请求、重复打开的浮层回到第一步、Esc 一下关掉好几层
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { listen, guard, busy } from '../src/actions.js';

globalThis.matchMedia = () => ({ matches: false });
globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
const { initConn, escTop } = await import('../src/views/conn.js');
const { initData } = await import('../src/views/datapanel.js');
const demo = () => createStore(createMock(5000000), {}, { clock: () => 5000010 });
const tick = () => new Promise(resolve => setImmediate(resolve));

const listeners = {};
listen({ addEventListener: (type, fn) => { listeners[type] = fn; } });
const fire = (action, data = {}) => {
  const target = { dataset: { action, ...data }, closest: () => target, tagName: 'BUTTON', getAttribute: () => null };
  listeners.click({ target });
  return target;
};

test('连点保护：结果回来前同一把锁上的再点不算，按钮当下置灰，结束后解锁', async () => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const h = guard(() => { calls++; return gate.promise; }, 'k');
  const el = { disabled: false, dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
  h({ el, d: {} }); h({ el, d: {} }); h({ el, d: {} });
  assert.equal(calls, 1);
  assert.equal(el.disabled, true);
  assert.equal(el.attrs['aria-busy'], 'true');
  assert.ok(busy('k'));
  gate.resolve();
  await tick();
  assert.equal(busy('k'), false);
  assert.equal(el.disabled, false);
  h({ el, d: {} });
  assert.equal(calls, 2, '解锁后能再点');
  // 演示后端马上有结果：不加锁
  let sync = 0;
  const s = guard(() => { sync++; }, 'sync');
  s({ d: {} }); s({ d: {} });
  assert.equal(sync, 2);
});

test('清理并退出连点只发一次请求，清完不再发', async t => {
  const posts = [], gate = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (path, o) => {
    posts.push(path);
    await gate.promise;
    return { ok: true, json: async () => ({ ok: true, results: [{ ok: true, detail: 'x' }], quitting: true }) };
  });
  initData({ state: { mode: 'live' }, emit() {} });
  fire('data-go'); fire('data-go'); fire('data-go');
  assert.deepEqual(posts, ['/api/data/reset']);
  fire('data-reload');
  gate.resolve();
  await tick(); await tick();
  fire('data-go');
  assert.equal(posts.length, 1, '清完（应用在退出）不再发');
});

test('添加设备已经开着时再点不回到第一步；三个浮层互斥；Esc 一次只关最上面一层', async t => {
  globalThis.document = { querySelector: () => null, activeElement: null };
  t.after(() => { delete globalThis.document; });
  const s = demo(), conn = s.state.ui.conn;
  initConn(s);
  s.reloadAgents();
  fire('adddev');
  fire('sheetnext');
  assert.equal(conn.sheet.step, 2);
  fire('adddev');
  assert.equal(conn.sheet.step, 2, '重复打开保持现状');
  // 添加 agent 打开时收起添加设备，反过来也一样
  fire('ag-open');
  assert.equal(conn.sheet, null);
  assert.equal(conn.add.step, 'pick');
  fire('ag-pick', { id: 'gemini' });
  await tick();
  fire('ag-open');
  assert.equal(conn.add.step, 'confirm', '添加 agent 重复打开也不回到第一步');
  fire('adddev');
  assert.equal(conn.add, null);
  assert.equal(conn.sheet.step, 1);
  // 移除确认盖在上面：Esc 先关它，再关添加设备，最后才轮到刘海
  conn.rm = Object.keys(s.state.DEV).find(d => d !== s.state.home);
  assert.equal(escTop(), true);
  assert.equal(conn.rm, '');
  assert.ok(conn.sheet, '下面那层还开着');
  assert.equal(escTop(), true);
  assert.equal(conn.sheet, null);
  assert.equal(escTop(), false);
});

test('连点开关只写一次；移除设备的确认按钮第二下不再删', async t => {
  const box = { replaceChildren() {}, append() {}, classList: { toggle() {}, add() {}, remove() {} } };
  globalThis.document = { querySelector: () => box, createElement: () => ({}), activeElement: null };
  t.after(() => { delete globalThis.document; });
  const s = demo(), st = s.state;
  initConn(s);
  const gate = Promise.withResolvers(), calls = [];
  s.setCodexHooks = on => { calls.push(on); return gate.promise; };
  fire('cx-hooks'); fire('setup-cx-hooks'); fire('cx-hooks');
  assert.equal(calls.length, 1, '两个入口共用一把锁');
  gate.resolve({ installed: true });
  await tick();
  const dev = Object.keys(st.DEV).find(d => d !== st.home);
  let removed = 0;
  s.removeDevice = d => { removed++; st.ui.conn.rm = ''; return Promise.resolve(d); };
  st.ui.conn.rm = dev;
  fire('rm-dev-ok', { dev }); fire('rm-dev-ok', { dev });
  assert.equal(removed, 1);
});
