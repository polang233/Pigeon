import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive, mergeNote } from '../src/backend/adapt.js';
import { mdPreview, mdToHtml, looksMd } from '../src/core/md.js';
import { html } from '../src/html.js';
import { timelineOf, timelineGraph } from '../src/core/timeline.js';
import { stageOverview } from '../src/views/livebar.js';
import { NOW } from './helpers.mjs';

globalThis.matchMedia = () => ({ matches: false });
const { cardHTML } = await import('../src/views/timeline.js');
const { fullHTML, initTasks } = await import('../src/views/tasks.js');
const from = { agent: 'codex', session: 'sender' };
const title = '复核跨端回信';
const preview = '请检查所有文档。\n- 回报完整结果';
const reply = '**完成**\n- `a_b`\n- [报告](https://example.org/q?a=1&b=2)';
const base = { band: 'b-0000000001', from, kind: 'new', created: NOW - 20, updated: NOW, state: 'home' };
const mapped = note => mapLive({ notes: [note] }, NOW).T[0];

for (const agent of ['claude', 'antigravity']) test('Codex → ' + agent + ' 初始事件、补会话、重启和乱序补全都保留指定标题', () => {
  const initial = { ...base, updated: NOW - 10, state: 'queued', to: { agent, title }, preview };
  const last = { ...base, to: { agent, session: agent === 'claude' ? '' : 'new-session' }, answer_preview: reply };
  const start = mergeNote(null, initial);
  const end = mergeNote(start, last);
  const late = mergeNote(mergeNote(null, last), initial);
  for (const n of [start, end, late, { ...last, to: { ...last.to, title } }]) assert.equal(mapped(n).title, title);
  assert.equal(mapped(late).reply, reply);
  assert.equal(mapped(late).preview, preview);
  assert.equal(mapped(late).state, 'home');
  assert.equal(mapped(end).body, undefined);
});

test('已有会话需要显式标题标记，缺标题取预览第一句，队列保留原文', () => {
  const to = { agent: 'antigravity', session: 'existing', title: '旧项目会话' };
  const send = { ...base, kind: 'send', to };
  assert.notEqual(mapped(send).title, to.title);
  assert.equal(mapped({ ...send, preview: '**检查登录**。详细步骤' }).title, '检查登录');
  assert.equal(mapped(mergeNote(null, { ...send, to: { ...to, explicit_title: true, title }, preview })).title, title);
  assert.equal(mapped({ ...base, to: { ...to, title: ' ' }, preview: '- `node` 测试\n- 细节' }).title, 'node 测试');
  assert.equal(Array.from(mapped({ ...send, preview: '🕊'.repeat(81) }).title).length, 40);
  const q = { id: 'q', band: base.band, from, kind: 'relay', to, preview, text: preview };
  const queued = mapLive({ queue: [q] }, NOW).T[0];
  assert.equal(queued.title, '请检查所有文档');
  assert.equal(queued.body, preview);
  assert.equal(mapLive({ queue: [{ ...q, to: { agent: 'claude', title } }] }, NOW).T[0].title, title);
});

test('单行预览消除格式，保留代码和链接名，按字符截断', () => {
  assert.equal(mdPreview(reply), '完成 · a_b · 报告');
  assert.equal(mdPreview('## 结果\r\n> *重点* 与 ~~旧版~~\n1. __通过__\n- [x] `a*b`\n- [ ] 跟进'), '结果 · 重点 与 旧版 · 通过 · a*b · 跟进');
  assert.equal(mdPreview('```js\nx = 2 ** 3;\n```\n\n|项|值|\n|---|---|\n|a|1|'), 'x = 2 ** 3; · 项 · 值 · a · 1');
  assert.equal(mdPreview('**完成** 后续…'), '完成 后续…');
  assert.equal(mdPreview('**处理中…'), '处理中…');
  assert.equal(mdPreview('[链接](https://exam…'), '链接…');
  assert.equal(mdPreview('`😀😀😀😀`', 3), '😀😀…');
  for (const s of ['*说明*', '__标题__', '~~移除~~', '~~~js\nx\n~~~']) assert.ok(looksMd(s));
});

test('预览由模板转义，全文转义标签和链接属性，不能把格式插进 href', () => {
  const input = '<img src=x onerror=bad> [危险](javascript:alert(1)) [**报告**](https://example.org/**a**?q="bad"&b=2) `<svg/onload=x>`';
  const line = mdPreview(input);
  assert.equal(typeof line, 'string');
  const card = String(html`<b data-tip="${line}">${line}</b>`);
  const full = String(mdToHtml(input));
  for (const h of [card, full]) assert.doesNotMatch(h, /<img|<svg|javascript:|<script/i);
  assert.doesNotMatch(card, /<a |<strong>|<code>/);
  assert.match(full, /href="https:\/\/example.org\/\*\*a\*\*\?q=&quot;bad&quot;&amp;b=2"/);
  assert.match(full, /<strong>报告<\/strong><\/a>/);
  assert.match(full, /<code>&lt;svg/);
});

test('顶栏只显示标题，详情从预览切到完整的正文和回信', ctx => {
  const state = mapLive({ notes: [{ ...base, to: { agent: 'claude', title }, preview, answer_preview: reply }] }, NOW);
  const original = globalThis.window;
  ctx.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = { Pigeon: { Brand: { svg: () => '' } } };
  const bar = String(stageOverview(state, state.home));
  assert.match(bar, /复核跨端回信/);
  assert.doesNotMatch(bar, /请检查所有文档/);
  const model = timelineOf(state, { tasks: [base.band] }, { now: NOW });
  const { events } = timelineGraph(model);
  const [out, back] = events.map(event => String(cardHTML(state, event, { pitch: 21 })));
  assert.match(out, /复核跨端回信/);
  assert.doesNotMatch(out, /请检查所有文档/);
  assert.match(back, /完成 · a_b · 报告/);
  assert.doesNotMatch(back, /\*\*|`|<a |https:\/\/example/);
  initTasks({ state });
  const task = state.T[0];
  state.FULL = { [task.id]: { busy: true } };
  assert.match(String(fullHTML(task)), /完成 · a_b · 报告/);
  state.FULL[task.id] = { body: preview, answer: reply };
  const full = String(fullHTML(task));
  assert.match(full, /请检查所有文档/);
  assert.match(full, /<strong>完成<\/strong>/);
  assert.match(full, /<ul><li><code>a_b<\/code>/);
  assert.match(full, /<a href="https:\/\/example.org/);
});
