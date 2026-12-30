// 扩展页：目录合规、哪些能直接用、选中和时段，以及应用里切换主题和取目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCatalog, say, actOf, agentOf, shelfOf, itemsOf, pickedOf, momentAt, momentOf, starText } from '../src/core/extensions.js';
import { check, filesOf, format, load } from '../../tools/ext-catalog.mjs';

const words = JSON.parse(fs.readFileSync(new URL('../i18n/zh-Hans.json', import.meta.url)));
const raw = load(), cat = readCatalog(raw), harbor = cat.items.harbor;
const copy = () => structuredClone(raw);

test('自带的目录合规，素材都在，每一件都放进了某一栏', () => {
  assert.deepEqual(check(), []);
  assert.equal(Object.values(cat.items).filter(x => x.type === 'scene').length, 15);
  assert.equal(filesOf(raw).length, new Set(filesOf(raw).map(f => f.file)).size);
  assert.equal(fs.readFileSync(new URL('../ext/catalog.json', import.meta.url), 'utf8'), format(raw));
  for (const a of cat.agents) for (const s of a.shelves) assert.ok(words[`ext.kind.${s.kind}`], s.kind);
});

test('核对工具能指出缺的翻译、放漏的和对不上的素材', () => {
  const bad = copy();
  delete bad.items.harbor.name.en;
  bad.items.harbor.thumb.sha256 = '0'.repeat(64);
  bad.agents[0].shelves[0].items.push('nope');
  bad.items.lost = { ...bad.items.petdex };
  const out = check(bad).join('\n');
  for (const s of ['缺 en', 'harbor.jpg：校验值对不上', 'nope：栏目里有', 'lost：没放进']) assert.ok(out.includes(s), s);
});

test('网上来的目录：坏的那件跳过，整份读不懂时不用', () => {
  const x = copy();
  x.items.petdex.img = "https://a.example/x');background:url(";
  x.items.context7.url = 'javascript:alert(1)';
  x.items.harbor.moments[0].tint = 'red;}';
  x.items.sunfield.thumb.file = '../../secret.svg';
  const got = readCatalog(x);
  for (const id of ['petdex', 'context7', 'harbor', 'sunfield']) assert.ok(!got.items[id], id);
  assert.ok(got.items.blender);
  assert.ok(!itemsOf(got, shelfOf(agentOf(got, 'claude'), 'theme')).some(y => !y || y.id === 'harbor'));
  // 类型不对的也不能混过去：数组会被正则当成字符串
  const y = copy();
  y.date = '2026-13-01';
  y.items.harbor.thumb.file = [y.items.harbor.thumb.file];
  y.items.sunfield.moments[0].start = 24;
  y.agents[0].sites = [{ 0: 'x', 1: 'https://a.example' }, ['好的', 'https://a.example']];
  const loose = readCatalog(y);
  assert.deepEqual([loose.date, loose.items.harbor, loose.items.sunfield, loose.agents[0].sites.length], ['', undefined, undefined, 1]);
  for (const v of [null, {}, { ...raw, version: 2 }, { ...raw, agents: [] }, { ...raw, rev: '3' }]) assert.equal(readCatalog(v), null);
});

test('只改目录就能加新的 agent、类别和不认识的类型', () => {
  const x = copy();
  x.items.chime = { type: 'sound', name: { en: 'Chime' }, acts: ['new-act', 'open'], url: 'https://a.example', img: 'https://a.example/x.png' };
  x.agents.push({ id: 'newbie', name: 'Newbie', shelves: [{ kind: 'sound', name: { 'zh-Hans': '声音', en: 'Sounds' }, items: ['chime'] }] });
  const got = readCatalog(x), a = agentOf(got, 'newbie'), y = itemsOf(got, a.shelves[0])[0];
  assert.deepEqual([a.name, say(a.shelves[0].name, 'zh-Hans'), say(y.name, 'zh-Hans'), y.type, actOf(y)], ['Newbie', '声音', 'Chime', 'item', 'open']);
});

test('能直接用的只有 Claude 主题，别的都是去主页', () => {
  const caps = { claudeThemes: true, codexPets: true, constructor: true };
  for (const x of Object.values(cat.items)) {
    assert.equal(actOf(x, caps), x.type === 'scene' ? 'claude-theme' : 'open', x.id);
    assert.equal(actOf(x, {}), 'open', x.id);
  }
  assert.equal(actOf({ acts: ['constructor', 'open'] }, caps), 'open');
});

test('主题按时钟换时段，凌晨算前一天的夜里', () => {
  assert.equal(momentAt(harbor, 6).id, 'day');
  assert.equal(momentAt(harbor, 16).id, 'day');
  assert.equal(momentAt(harbor, 17).id, 'sunset');
  assert.equal(momentAt(harbor, 23).id, 'night');
  assert.equal(momentAt(harbor, 3).id, 'night');
});

test('手动选的时段优先，换到没有这个时段的主题时跟着时钟', () => {
  assert.equal(momentOf(harbor, 'night', 12).id, 'night');
  assert.equal(momentOf(harbor, 'sunrise', 12).id, 'day');
  assert.equal(momentOf(harbor, 'auto', 12).id, 'day');
});

test('换到另一家时退回它有的那一栏和第一件', () => {
  assert.equal(shelfOf(agentOf(cat, 'dsh'), 'mcp').kind, 'plugin');
  assert.equal(itemsOf(cat, shelfOf(agentOf(cat, 'dsh'), ''))[0].id, 'dsh-open-market');
  assert.equal(shelfOf(agentOf(cat, 'claude'), 'mcp').kind, 'mcp');
  assert.equal(agentOf(cat, 'gone').id, 'claude');
  const items = itemsOf(cat, shelfOf(agentOf(cat, 'codex'), 'pet'));
  assert.equal(pickedOf(items, 'harbor').id, 'boba');
  assert.equal(pickedOf(items, 'petdex').id, 'petdex');
});

test('星数写成短的', () => {
  assert.deepEqual([22, 1177, 14000, 29447, 173717].map(starText), ['22', '1.2k', '14k', '29.4k', '174k']);
});

test('应用里切换主题和取目录带令牌，失败时留着真实状态', async ctx => {
  const old = globalThis.pigeonSnoozeToken;
  globalThis.pigeonSnoozeToken = 'native-token';
  globalThis.document = { addEventListener() {} };
  globalThis.EventSource = class { addEventListener() {} close() {} };
  ctx.mock.method(globalThis, 'setInterval', () => 0);
  ctx.mock.method(globalThis, 'setTimeout', () => 0);
  ctx.after(() => {
    delete globalThis.document; delete globalThis.EventSource;
    if (old === undefined) delete globalThis.pigeonSnoozeToken; else globalThis.pigeonSnoozeToken = old;
  });
  const sent = [], calls = [];
  let rev = 1, offline = false, hold = null, drop = false;
  let reply = { ok: true, theme: 'harbor', plugin: 'ready' }, status = 200;
  ctx.mock.method(globalThis, 'fetch', async (path, opts = {}) => {
    if (path.startsWith('/api/extensions')) {
      calls.push([path, opts.headers?.['x-pigeon-snooze']]);
      if (path === '/api/extensions') return { ok: true, status: 200, json: async () => ({ ok: true, catalog: { ...raw, rev } }) };
      if (offline) return { ok: false, status: 503, json: async () => ({ ok: false, code: 'unavailable' }) };
      rev += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, updated: true }) };
    }
    if (path !== '/api/themes') return { ok: true, status: 200, json: async () => ({}) };
    sent.push([opts.method, opts.body, opts.headers?.['x-pigeon-snooze']]);
    if (drop && opts.method === 'POST') { drop = false; throw new TypeError('断了'); }
    const wait = hold;
    return { ok: status < 300, status, json: async () => (wait ? await wait : reply) };
  });
  const { connectLive, waitOf } = await import('../src/backend/live.js');
  const { createStore } = await import('../src/store.js');
  assert.equal(waitOf('/api/themes'), 70000);
  const hub = await connectLive({ lofts: [] });
  const store = createStore(hub.data, {}, { backend: hub.backend });
  await store.loadThemes();
  assert.deepEqual(store.state.THEMES, { theme: 'harbor', plugin: 'ready', err: '' });
  reply = { ok: true, theme: 'sunfield', plugin: 'old' };
  await store.setTheme('sunfield');
  assert.deepEqual(store.state.THEMES, { theme: 'sunfield', plugin: 'old', err: '' });
  assert.deepEqual(sent.at(-1), ['POST', '{"theme":"sunfield"}', 'native-token']);
  reply = { ok: false, code: 'failed', theme: 'harbor', plugin: 'ready' }; status = 503;
  await assert.rejects(store.setTheme('sunfield'), e => e.body.code === 'failed');
  assert.equal(store.state.THEMES.theme, 'harbor');

  // 撤回走同一个接口。先发的读取晚到时，不能把新状态盖回去
  reply = { ok: true, theme: 'harbor', plugin: 'ready' }; status = 200;
  await store.undoTheme();
  assert.equal(sent.at(-1)[1], '{"undo":true}');
  let release; hold = new Promise(done => { release = done; });
  const late = store.loadThemes();
  hold = null; reply = { ok: true, theme: 'sunfield', plugin: 'ready' };
  await store.setTheme('sunfield');
  release({ ok: true, theme: 'harbor', plugin: 'ready' });
  await late;
  assert.equal(store.state.THEMES.theme, 'sunfield');
  // 没等到回话时读一次实际状态
  drop = true; reply = { ok: true, theme: 'moon-keep', plugin: 'ready' };
  await assert.rejects(store.setTheme('moon-keep'));
  assert.equal(store.state.THEMES.theme, 'moon-keep');

  // 先显示本机的，网上有更新再换上；没网时留着现在这份
  await store.loadExtensions();
  assert.equal(store.state.EXT.rev, 2);
  assert.deepEqual(calls.map(x => x[0]), ['/api/extensions', '/api/extensions/refresh', '/api/extensions']);
  assert.equal(calls[1][1], 'native-token');
  offline = true;
  await store.loadExtensions();
  assert.deepEqual([store.state.EXT.rev, store.state.EXT_ERR], [2, '']);
});
