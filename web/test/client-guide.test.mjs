// 只读接口样例和内存演示。选择预览走接入页实际使用的事件委托。
import test from 'node:test';
import assert from 'node:assert/strict';
import { listen } from '../src/actions.js';
import { agentsFromWire } from '../src/backend/adapt.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { LANGS, setLang, t } from '../src/i18n.js';
import { clientGuideHTML } from '../src/views/client-guide.js';
import { checkPrompt } from '../src/views/first-order.js';

const family = (id, config = {}) => agentsFromWire({ agents: [{
  id, added: { places: ['config'] }, places: [{ id: 'config', kind: 'json' }],
  status: { config: { present: true, configured: true, ...config } },
  seen: { at: 1, place: 'config', from: 'config' }, prefs: { send: 'yes' },
}] }).list[0];
const guide = (f, probe) => String(clientGuideHTML(f, probe, true));

test('本机接入详情才显示折叠指引，入口自测和其他卡片保持独立', async ctx => {
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  ctx.after(() => { delete globalThis.matchMedia; delete globalThis.window; delete globalThis.document; });
  const { initConn, mountConn } = await import('../src/views/conn.js');
  const store = createStore(createMock(0), {}, { clock: () => 1000 });
  initConn(store);
  store.reloadAgents();
  store.addAgent({ agent: 'gemini', places: ['config'] });
  const { ui, AGS } = store.state;
  AGS.list.find(f => f.a === 'dsh').receiverError = 'DSH <offline>';
  ui.conn.open = { ag: { dsh: true, codex: true } };
  ui.conn.test.gemini = { ok: true };
  const parts = {};
  globalThis.document = { createElement: () => ({ get content() { return { text: this.innerHTML }; } }) };
  const render = () => {
    mountConn({ querySelector: key => ({ replaceWith: v => { parts[key] = v.text; } }) })();
    return parts['[data-part="agents"]'];
  };
  assert.doesNotMatch(render(), /data-client-guide/);
  Object.assign(ui.conn.open.ag, { gemini: true, antigravity: true });
  const cards = render();
  assert.equal(cards.match(/data-client-guide=/g).length, 2);
  assert.match(cards, /DSH &lt;offline&gt;/);
  for (const id of ['gemini', 'antigravity']) {
    const card = cards.split(`id="ag-${id}"`)[1].split('</section>')[0];
    assert.ok(card.includes(`data-client-guide="${id}"`));
    assert.match(card, /<details class="howfold" id="client-guide-\w+" data-client-guide="\w+"\s*>\s*<summary/);
    assert.ok(card.includes(t('check.demo')));
    assert.ok(card.includes(t(id === 'gemini' ? 'clientGuide.testOk' : 'clientGuide.untested')));
  }
  assert.equal(guide({ ...family('gemini'), added: null }), '');
  assert.equal(guide({ ...family('gemini'), custom: true }), '');
});

test('Gemini 仅接收 ACP 时不引导信任目录或授权 MCP 工具', () => {
  const store = createStore(createMock(0), {}, { clock: () => 1000 });
  store.reloadAgents();
  store.addAgent({ agent: 'gemini', places: ['acp'] });
  const f = store.state.AGS.list.find(f => f.id === 'gemini');
  assert.deepEqual(f.added.places, ['acp']);
  const text = guide(f);
  assert.ok(text.includes(t('clientGuide.repair')));
  assert.doesNotMatch(text, /<input|pigeon_whoami|Trust folder/);
});

test('自测、历史握手和客户端审批分开，错误配置优先于旧记录', () => {
  const f = family('gemini');
  const ready = guide(f, { ok: true });
  for (const key of ['clientGuide.configured', 'clientGuide.testOk', 'access.seen', 'clientGuide.unknown'])
    assert.ok(ready.includes(t(key)), key);
  assert.match(ready, /Disabled.*\/permissions.*确认安全.*Trust folder/);
  assert.match(ready, /you\.agent.*gemini.*direct.*ask.*no/);
  assert.doesNotMatch(ready, /agy -p/);
  for (const st of [{ disabled: true }, { error: 'invalid' }, { ours: false }, { old: true }]) {
    const text = guide(family('gemini', st), { ok: true });
    assert.ok(text.includes(t('access.repair')));
    assert.ok(!text.includes(t('clientGuide.configured')));
    assert.ok(text.includes(t('clientGuide.repair')));
    assert.doesNotMatch(text, /<input|pigeon_whoami/);
  }
  for (const seen of [null, { at: 1, place: 'acp', from: 'config' }, { at: 1, place: 'config', from: 'handshake' }])
    assert.ok(guide({ ...f, seen }, { ok: true }).includes(t('clientGuide.unseen')));
  assert.ok(guide(f, { busy: true }).includes(t('agents.test.busy')));
  assert.ok(guide(f, { ok: false }).includes(t('clientGuide.testFailed')));
});

test('三语首单提示与取回提示对应四个选项，不预选、不提供批量授权', () => {
  try {
    for (const lang of LANGS) {
      setLang(lang);
      for (const id of ['gemini', 'antigravity']) {
        const text = guide(family(id));
        const steps = checkPrompt({}, { lead: id, agent: 'cursor' }) + ' ' + t('check.resume.mcp', { id: 'b-1' });
        const names = [...steps.matchAll(/pigeon_\w+/g)].map(m => m[0]);
        assert.equal(names.length, 4);
        assert.deepEqual([...text.matchAll(/<label [^>]*>\s*<input type="checkbox"[^>]*value="(pigeon_\w+)"/g)].map(m => m[1]), names);
        assert.doesNotMatch(text, /clientGuide\.|\{\w+\}|\bchecked\b|\*|--yolo|--dangerously|<button|<form/);
        assert.match(text, /<output [^>]*aria-live="polite"/);
        if (id === 'antigravity') {
          assert.match(text, /agy -p/);
          assert.match(text, /\/permissions → Project/);
          assert.doesNotMatch(text, /Trust folder/);
        }
      }
    }
  } finally { setLang('zh-Hans'); }
});

test('预览只响应本卡的勾选，刷新保留展开和选择，取消后清空', ctx => {
  ctx.mock.method(globalThis, 'fetch', () => assert.fail('预览不能请求服务'));
  const handlers = {}, output = {}, checked = new Set(['pigeon_wait', 'pigeon_whoami', '*']);
  listen({ addEventListener: (event, fn) => { handlers[event] = fn; } });
  const root = { open: true, dataset: { clientGuide: 'antigravity' },
    querySelector: s => s === 'output' ? output : { checked: checked.has(s.split('"')[1]) } };
  const input = { dataset: { action: 'client-guide-preview' }, closest: s => s === '[data-action]' ? input : root };
  const change = () => handlers.change({ target: input });
  change();
  assert.equal(output.textContent, 'mcp(pigeon/pigeon_whoami)\nmcp(pigeon/pigeon_wait)');
  globalThis.document = { getElementById: id => id === 'client-guide-antigravity' ? root : null };
  ctx.after(() => { delete globalThis.document; });
  const refreshed = guide(family('antigravity'));
  assert.match(refreshed, /<details [^>]* open>/);
  assert.equal(refreshed.match(/ checked/g).length, 2);
  assert.ok(refreshed.includes(output.textContent));
  assert.doesNotMatch(guide(family('gemini')), / checked| open>|mcp\(pigeon\//);
  root.dataset.clientGuide = 'gemini';
  checked.delete('pigeon_wait');
  change();
  assert.equal(output.textContent, 'pigeon_whoami');
  checked.clear();
  change();
  assert.equal(output.textContent, t('clientGuide.empty'));
});
