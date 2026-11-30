// html`` 的转义：数据里来的字符串（包括写在属性里的）一律转义，raw() 和嵌套的 html`` 原样放
import test from 'node:test';
import assert from 'node:assert/strict';
import { html, raw, bool, esc, join } from '../src/html.js';

test('文字里的尖括号、& 转义', () => {
  assert.equal(String(html`<b>${'<img src=x onerror=alert(1)> & co'}</b>`), '<b>&lt;img src=x onerror=alert(1)&gt; &amp; co</b>');
});

test('属性里的引号转义，data-tip 也一样', () => {
  const name = '他说"你好" \'嗨\'';
  assert.equal(String(html`<i data-tip="在 ${name}">x</i>`), '<i data-tip="在 他说&quot;你好&quot; &#39;嗨&#39;">x</i>');
  assert.equal(String(html`<input value="${'"><script>'}">`), '<input value="&quot;&gt;&lt;script&gt;">');
});

test('raw() 和嵌套的 html`` 不再转义一遍', () => {
  const inner = html`<i>${'a<b'}</i>`;
  assert.equal(String(html`<p>${inner}${raw('<svg/>')}</p>`), '<p><i>a&lt;b</i><svg/></p>');
  assert.equal(String(raw(raw('<x>'))), '<x>');
});

test('数组按顺序拼起来，每项照样转义', () => {
  assert.equal(String(html`<ul>${['<1>', html`<li>2</li>`, 3]}</ul>`), '<ul>&lt;1&gt;<li>2</li>3</ul>');
  assert.equal(String(join(['a', '<b>'], raw('<br>'))), 'a<br>&lt;b&gt;');
});

test('null、undefined、false 什么都不出；0 和 true 照常出', () => {
  assert.equal(String(html`[${null}${undefined}${false}${0}${true}]`), '[0true]');
  assert.equal(bool(false), 'false');
  assert.equal(String(html`<b aria-pressed="${bool(0)}">`), '<b aria-pressed="false">');
});

test('多行的回信不会被当成标记', () => {
  const reply = '两处建议：\n1. <b>超时</b>';
  assert.equal(String(html`<div class="reply">${reply}</div>`), '<div class="reply">两处建议：\n1. &lt;b&gt;超时&lt;/b&gt;</div>');
  assert.equal(esc(5), '5');
});

test('放行按钮：卡片和详情共用；疑似密钥时打码后放行是主按钮；看不全只给拦下；暂停中不给', async () => {
  const { decideHTML } = await import('../src/views/parts.js');
  const st = { settings: { secrets: 'warn' } }, t = { id: 'b-1', state: 'asking' };
  const plain = String(decideHTML(st, t, { band: 'b-1', text: '看看构建', chars: 4 }));
  assert.match(plain, /class="btn"[^>]*data-action="release"[^>]*>放行</);
  const sec = String(decideHTML(st, t, { band: 'b-1', text: 'x', chars: 1, secrets: ['npm token'] }, { pri: 'act pri', sec: 'act' }));
  assert.match(sec, /class="act pri"[^>]*data-mask="1">打码后放行</);
  assert.match(sec, /class="act"[^>]*>原样放行</);
  const cut = String(decideHTML(st, t, { band: 'b-1', text: '前面', chars: 100001 }));
  assert.doesNotMatch(cut, /data-action="release"/); assert.match(cut, /拦下/);
  const held = String(decideHTML(st, t, { band: 'b-1', text: 'x', paused: true }));
  assert.match(held, /拦下/); assert.doesNotMatch(held, /data-action="release"/);
  assert.match(String(decideHTML(st, t, { band: 'b-1', kind: 'split' })), />全部放行</);
  assert.equal(String(decideHTML(st, t, null)), '');
});

test('倒计时：没有时限的（拆活）不写，暂停中写已放行；secsLeft 不出 NaN', async () => {
  const { leftHTML } = await import('../src/views/parts.js');
  const { secsLeft } = await import('../src/core/names.js');
  assert.equal(String(leftHTML({ kind: 'split' }, 0)), '');
  assert.match(String(leftHTML({ paused: true }, 0)), /已放行/);
  assert.match(String(leftHTML({ deadline: 30500 }, 0)), /剩 31 秒/);
  assert.equal(secsLeft({}, 0), 0);
});
