// 频道紧凑任务详情、分派规则单行编辑与接入页内容区滚动测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { createMock } from '../src/data/mock.js';
import { setLang } from '../src/i18n.js';
import { scrollInMain } from '../src/dom.js';
import { listen } from '../src/actions.js';
import { toggleSingleSection, openSectionOf, filesInfo, needsExpand, alignTimelineDetail } from '../src/views/channel-details.js';
import { failureCode, failureText, failureDetail } from '../src/core/failure.js';
import { NOW } from './helpers.mjs';

globalThis.matchMedia = () => ({ matches: false });
const { initTasks } = await import('../src/views/tasks.js');
const { initChannels, taskCardHTML } = await import('../src/views/channels.js');
const { initRoute, isOftenOverridden, ruleRowHTML, rulesHeadHTML, promptFoldHTML } = await import('../src/views/route.js');

function makeDoc() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
    fire(type, target) { for (const fn of listeners.get(type) || []) fn({ target, detail: 1, preventDefault() {}, stopPropagation() {} }); },
  };
}

test('次要信息标签单开互斥且按任务独立', () => {
  const open = new Set();
  assert.equal(toggleSingleSection(open, 't1:trail'), true);
  assert.equal(openSectionOf(open, 't1'), 'trail');
  assert.equal(toggleSingleSection(open, 't1:files'), true);
  assert.equal(openSectionOf(open, 't1'), 'files');
  assert.equal(open.has('t1:trail'), false, '同任务再点另一个标签时自动收起前一个');
  assert.equal(toggleSingleSection(open, 't2:context'), true);
  assert.equal(openSectionOf(open, 't1'), 'files', '其他任务互不影响');
  assert.equal(openSectionOf(open, 't2'), 'context');
  assert.equal(toggleSingleSection(open, 't1:files'), false);
  assert.equal(openSectionOf(open, 't1'), '');
});

test('task.failure 七种失败码在三种语言下都有一句话说明，quota 支持 resetsAt', ctx => {
  ctx.after(() => setLang('zh-Hans'));
  assert.equal(failureText(null), '');
  assert.equal(failureCode(null), '');
  for (const lang of ['zh-Hans', 'zh-Hant', 'en']) {
    setLang(lang);
    for (const code of ['quota', 'auth', 'permission', 'too_long', 'timeout', 'network', 'unknown']) {
      const msg = failureText({ code });
      assert.ok(msg.length > 4 && !msg.includes('task.failure.'), `${lang} ${code}: ${msg}`);
      assert.equal(failureCode({ code }), code);
    }
    const withReset = failureText({ code: 'quota', resetsAt: '14:00' });
    assert.ok(withReset.includes('14:00'), `${lang} reset: ${withReset}`);
  }
  setLang('zh-Hans');
  assert.match(failureText({ code: 'quota', resetsAt: '14:00' }), /额度.*14:00/);
  assert.equal(failureText({ code: 'other_code' }), failureText({ code: 'unknown' }));
  assert.equal(failureCode({ code: 'other_code' }), 'unknown');
  assert.equal(failureDetail({ failure: { code: 'auth' }, error: failureText({ code: 'auth' }) }), '', '报错和说明一样时只说一遍');
});

test('频道任务详情：时间线不重复标题与双方、列表保留标题、去掉详情按钮、验收与接回指令收进更多菜单', ctx => {
  globalThis.document = makeDoc();
  ctx.after(() => { delete globalThis.document; });
  const s = createStore(createMock(NOW), {}, { clock: () => NOW });
  initTasks(s);
  initChannels(s);
  const st = s.state;
  const doneTask = st.T.find(x => x.id === 't-tl-first');
  const tlHtml = String(taskCardHTML(doneTask, { inTimeline: true }));
  assert.doesNotMatch(tlHtml, /class="mh"/, '时间线展开不重复双方头');
  assert.doesNotMatch(tlHtml, /class="td-title"/, '时间线展开不重复标题');
  assert.doesNotMatch(tlHtml, /data-action="msg-more"/, '去掉内层详情按钮');
  assert.match(tlHtml, /class="td-main"/, '正文与产出包在可独立滚动的 .td-main 中');
  assert.match(tlHtml, /class="td-blk td-sent"/);
  assert.match(tlHtml, /class="td-blk td-reply\b/);
  assert.match(tlHtml, /class="act ic"[^>]*data-action="copy-reply"/, '复制回信用图标');
  assert.match(tlHtml, /class="act ic"[^>]*data-action="chan-fwd"/, '转交用图标');
  assert.match(tlHtml, /class="act ic"[^>]*data-action="chan-ask"/, '再问用图标');
  assert.match(tlHtml, /data-action="td-more"[^>]*aria-expanded="false"/, '有更多菜单按钮');
  assert.doesNotMatch(tlHtml, /data-action="review-task"/, '验收默认收在菜单里');
  assert.doesNotMatch(tlHtml, /data-action="copy-read"/, '复制接回指令默认收在菜单里');

  const listHtml = String(taskCardHTML(doneTask, { inTimeline: false }));
  assert.match(listHtml, /class="mh"/, '列表视图保留双方头');
  assert.match(listHtml, /class="td-title"/, '列表视图保留标题');
  assert.doesNotMatch(listHtml, /data-action="msg-more"/, '列表视图也不再有内层详情按钮');

  // 进行中无回信任务显示当前状态，停止按钮留在明面
  const liveTask = st.T.find(x => x.id === 't-8f2c');
  const liveHtml = String(taskCardHTML(liveTask, { inTimeline: true }));
  assert.match(liveHtml, /is-status/);
  assert.match(liveHtml, /data-action="stop-task"/);
});

test('等放行任务超过 3 行时可展开查看完整正文，保留原文与截断提示，状态不重复', ctx => {
  const doc = makeDoc();
  globalThis.document = doc;
  ctx.after(() => { delete globalThis.document; });
  listen(doc);
  const s = createStore(createMock(NOW), {}, { clock: () => NOW });
  initTasks(s);
  initChannels(s);
  const st = s.state;
  const longBody = [
    '第 1 行：准备发布包并执行回归检查',
    '第 2 行：核对 Windows 构建产物与签名',
    '第 3 行：运行端到端校验脚本',
    '第 4 行：检查环境变量配置',
    '第 5 行：NPM_TOKEN=npm_1234567890abcdefghijklmnop',
    '第 6 行：上传产物到暂存目录',
    '第 7 行：比对校验和',
    '第 8 行：清理临时目录',
    '第 9 行：汇总改动文件清单',
    '第 10 行：检查回滚方案',
    '第 11 行：等待确认后发布',
    '第 12 行：完成后回复结果摘要',
  ].join('\n');
  const task = { id: 't-ask-long', time: '10:42', from: 's1', to: 's8', kind: '派活', title: '执行长篇跨设备发布前核对', body: longBody, state: 'asking', dur: '' };
  const q = { id: 'q-ask-long', kind: 'cross', band: 't-ask-long', from: { dev: 'mac', agent: 'claude', session: 's1' }, to: { dev: 'win', agent: 'claude', session: 's8' }, text: longBody, chars: Array.from(longBody).length + 40, preview: task.title, created: NOW - 5000, deadline: NOW + 60000, secrets: ['npm token'] };
  st.T.unshift(task);
  st.Q.push(q);

  const collapsed = String(taskCardHTML(task, { inTimeline: true }));
  assert.match(collapsed, /data-action="reply-more"[^>]*data-k="t-ask-long:s"[^>]*aria-expanded="false"/, '超过 3 行的待放行正文有展开按钮');
  assert.match(collapsed, /class="td-text pre clamp"/);
  assert.doesNotMatch(collapsed, /class="secret"/);
  assert.match(collapsed, /NPM_TOKEN=npm_1234567890abcdefghijklmnop/);
  assert.match(collapsed, /第 12 行/, '正文完整输出供展开查看');
  assert.doesNotMatch(collapsed, /等你确认.*等你放行/, '等放行状态不重复说两遍');
  assert.match(collapsed, /等你确认/);

  // 触发点击“展开”后切换为 full，原文与截断提示依然可见
  const btn = { tagName: 'BUTTON', dataset: { action: 'reply-more', k: 't-ask-long:s', id: 't-ask-long' }, closest: () => null };
  btn.closest = sel => (sel === '[data-action]' ? btn : null);
  doc.fire('click', btn);
  const expanded = String(taskCardHTML(task, { inTimeline: true }));
  assert.match(expanded, /data-action="reply-more"[^>]*data-k="t-ask-long:s"[^>]*aria-expanded="true"/);
  assert.match(expanded, /class="td-text pre full"/);
  assert.match(expanded, /NPM_TOKEN=npm_1234567890abcdefghijklmnop/);
  assert.equal((expanded.match(/class="snote"/g) || []).length, 1, '保留 cutHTML 截断提示');
});

test('task.failure 保留原始报错细节：unknown 直接显示，其他码提供键盘可读悬停提示和过程面板', ctx => {
  const doc = makeDoc();
  globalThis.document = doc;
  ctx.after(() => { delete globalThis.document; });
  listen(doc);
  const s = createStore(createMock(NOW), {}, { clock: () => NOW });
  initTasks(s);
  initChannels(s);
  const st = s.state;

  // quota 示例：概括 + 可键盘聚焦的原始报错提示 + 过程面板可展开查看原始报错
  const quotaTask = st.T.find(x => x.id === 't-quota');
  assert.ok(quotaTask && quotaTask.failure?.code === 'quota');
  const quotaHtml = String(taskCardHTML(quotaTask, { inTimeline: true }));
  assert.match(quotaHtml, /is-fail/);
  assert.match(quotaHtml, /14:00/);
  assert.match(quotaHtml, /class="act pri"[^>]*data-action="task-reroute"/);
  assert.match(quotaHtml, /tabindex="0"[^>]*data-tip="429 Too Many Requests: quota exhausted until 14:00"/, '键盘也能聚焦看到原始报错');
  assert.match(quotaHtml, /data-k="t-quota:trail"/, '有过程标签可展开看原始报错');

  const trailBtn = { tagName: 'BUTTON', dataset: { action: 'msg-section', k: 't-quota:trail' }, closest: () => null };
  trailBtn.closest = sel => (sel === '[data-action]' ? trailBtn : null);
  doc.fire('click', trailBtn);
  const quotaWithTrail = String(taskCardHTML(quotaTask, { inTimeline: true }));
  assert.match(quotaWithTrail, /td-fail-raw-block[^>]*>429 Too Many Requests: quota exhausted until 14:00/);

  // unknown 失败：直接显示原始报错
  const unkTask = { id: 't-unk-err', time: '10:39', from: 's1', to: 's2', kind: '派活', title: '未知错误', state: 'failed', dur: '0:03', error: 'ECONNRESET: socket hang up', failure: { code: 'unknown' } };
  st.T.unshift(unkTask);
  const unkHtml = String(taskCardHTML(unkTask, { inTimeline: true }));
  assert.match(unkHtml, /td-fail-raw[^>]*>ECONNRESET: socket hang up/, 'unknown 直接在概括后显示原始报错');
});

test('文件变更异常和并发归属提示不出现在外层，只在展开文件变更时用简洁说明呈现', ctx => {
  globalThis.document = makeDoc();
  ctx.after(() => { delete globalThis.document; });
  const s = createStore(createMock(NOW), {}, { clock: () => NOW });
  initTasks(s);
  initChannels(s);
  const task = {
    id: 'b-0123456789', from: 's1', to: 's2', time: '10:35', title: '核对样式', state: 'home', dur: '0:40', reply: '完成',
    changes: { state: 'partial', concurrent: ['pg-other123'], truncated: false, files: [{ path: 'web/app.css', kind: 'modified' }] },
  };
  s.state.T.unshift(task);
  const collapsed = String(taskCardHTML(task, { inTimeline: true }));
  assert.doesNotMatch(collapsed, /部分文件|归属不确定|遗漏/);
  assert.match(collapsed, /改了 1 个文件/);
  const info = filesInfo(task, s.state.T);
  assert.match(info.shortNote, /只检查了部分文件。/);
  assert.doesNotMatch(info.shortNote, /遗漏/, '去掉免责口气');
  assert.match(info.shortNote, /归属不确定/);
  assert.equal(needsExpand('简短一句话'), false);
  assert.equal(needsExpand('a\nb\nc\nd'), true);
});

test('alignTimelineDetail 按相邻交接行实际高度预留空间，最后一条不强留下一行', () => {
  const makeRow = (top, bottom) => ({
    classList: { contains: cls => cls === 'tl-event' },
    querySelector: () => ({ getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) }),
    getBoundingClientRect: () => ({ top, bottom, height: bottom - top }),
  });
  const prevEv = makeRow(200, 260);
  const nextEv = makeRow(470, 534); // 64px 高的下一行，超出 515px 视口底部
  const curEv = {
    classList: { contains: cls => cls === 'tl-event' },
    previousElementSibling: prevEv,
    nextElementSibling: nextEv,
  };
  const stream = { scrollTop: 100, getBoundingClientRect: () => ({ top: 0, bottom: 515, height: 515 }) };
  const card = { closest: sel => (sel === '.tl-event' ? curEv : null), getBoundingClientRect: () => ({ top: 262, bottom: 316, height: 54 }) };
  const detail = { getBoundingClientRect: () => ({ top: 316, bottom: 468, height: 152 }) };
  alignTimelineDetail(stream, card, detail);
  // 下一行底 534，加上 4px 余量需把视口底滚到 538，即滚动至少 23px
  assert.ok(stream.scrollTop >= 123, `应滚出完整的 64px 下一行，实际 scrollTop=${stream.scrollTop}`);

  // 确实是最后一条时（无 nextEv），detail 已在视口内则不额外往下滚
  const lastEv = { classList: { contains: cls => cls === 'tl-event' }, previousElementSibling: prevEv, nextElementSibling: null };
  const stream2 = { scrollTop: 100, getBoundingClientRect: () => ({ top: 0, bottom: 515, height: 515 }) };
  const card2 = { closest: sel => (sel === '.tl-event' ? lastEv : null), getBoundingClientRect: () => ({ top: 262, bottom: 316, height: 54 }) };
  alignTimelineDetail(stream2, card2, detail);
  assert.equal(stream2.scrollTop, 100, '最后一条无需给不存在的下一行留高度');
});

test('分派规则：常被改派判断精确，固定列对齐，删除在编辑区，底部预览问号在标题按钮内', () => {
  assert.equal(isOftenOverridden({ n: 5, over: 3 }), true);
  assert.equal(isOftenOverridden({ n: 6, over: 3 }), false, '刚好一半不算超过一半');
  assert.equal(isOftenOverridden({ n: 3, over: 2 }), false, '少于 3 次不算');
  assert.equal(isOftenOverridden({ n: 4, over: 3 }), true);
  assert.equal(isOftenOverridden({ n: 0, over: 0 }), false);

  const s = createStore(createMock(NOW), {}, { clock: () => NOW });
  initRoute(s);
  const st = s.state;
  const r1 = st.RULES.find(r => r.id === 'r1'); // must=false, ask=false, over=0, fb=''
  const r3 = st.RULES.find(r => r.id === 'r3'); // ask=true, n=5, over=3 (often overridden)
  r1.must = false; r1.ask = false;
  const row1 = String(ruleRowHTML(r1, 0));
  assert.doesNotMatch(row1, /<select/, '未展开时不渲染下拉框');
  assert.doesNotMatch(row1, /class="rule-edit"/);
  assert.doesNotMatch(row1, /照做|先问我|常被改派/, '默认值不显示多余小标签');
  assert.match(row1, /aria-expanded="false"/);
  assert.match(row1, /data-action="rule-on"/);
  assert.doesNotMatch(row1, /data-action="del-rule"/, '收起行不留右侧删除按钮');
  assert.match(row1, /class="rule-to-col"/);
  assert.match(row1, /class="rule-fb-col"><\/span>/, '无备用时保留空列以维持对齐');
  assert.match(row1, /class="rule-tags"><\/span>/, '无标签时保留空列以维持对齐');

  const row3 = String(ruleRowHTML(r3, 2));
  assert.match(row3, /先问我/, '非默认 ask=true 显示先问我标签');
  assert.match(row3, /常被改派/, 'over>=3 且超过一半显示常被改派');
  assert.doesNotMatch(row3, /class="rtag must"/, '默认 suggest 不显示照做');

  r1.must = true;
  assert.match(String(ruleRowHTML(r1, 0)), /class="rtag must"[^>]*>照做/);

  // 展开编辑：下拉框和删除按钮都在编辑区里
  st.ui.route.edit = r1.id;
  const expanded = String(ruleRowHTML(r1, 0));
  assert.match(expanded, /aria-expanded="true"/);
  assert.match(expanded, /class="rule-edit"/);
  assert.match(expanded, /data-action="rule-field"[^>]*data-f="to"/);
  assert.match(expanded, /data-action="rule-field"[^>]*data-f="fb"/);
  assert.match(expanded, /data-action="rule-field"[^>]*data-f="must"/);
  assert.match(expanded, /data-action="rule-field"[^>]*data-f="ask"/);
  assert.match(expanded, /data-action="rule-move"/);
  assert.match(expanded, /data-action="del-rule"/, '删除按钮放进展开的编辑区');

  // 规则列表标题行含额度阈值下拉
  const head = String(rulesHeadHTML());
  assert.match(head, /data-action="low"/);
  assert.match(head, /额度低于/);

  // 底部“指挥会看到的内容”默认收起，问号收进标题按钮内
  const folded = String(promptFoldHTML());
  assert.match(folded, /指挥会看到的内容/);
  assert.match(folded, /aria-expanded="false"/);
  assert.doesNotMatch(folded, /id="prompt"/);
  const btnEnd = folded.indexOf('</button>');
  const htipAt = folded.indexOf('class="htip"');
  assert.ok(htipAt > 0 && htipAt < btnEnd, '问号图标收进标题按钮内部');
  st.ui.route.promptOpen = true;
  const unfolded = String(promptFoldHTML());
  assert.match(unfolded, /aria-expanded="true"/);
  assert.match(unfolded, /id="prompt"/);
});

test('接入页小标签跳转只滚动 main，不调用 scrollIntoView 推动外层外壳', () => {
  let scrolledTo = null, intoViewCalled = false;
  const head = { getBoundingClientRect: () => ({ height: 48 }) };
  const main = {
    scrollTop: 100,
    querySelector: sel => (sel === ':scope > .head' ? head : null),
    getBoundingClientRect: () => ({ top: 46 }),
    scrollTo: opts => { scrolledTo = opts; },
  };
  const target = {
    closest: sel => (sel === 'main' ? main : null),
    getBoundingClientRect: () => ({ top: 646 }),
    scrollIntoView: () => { intoViewCalled = true; },
  };
  const prev = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ position: 'sticky' });
  try {
    scrollInMain(target);
  } finally {
    if (prev) globalThis.getComputedStyle = prev; else delete globalThis.getComputedStyle;
  }
  assert.equal(intoViewCalled, false, '不触发会推动外壳的 scrollIntoView');
  assert.deepEqual(scrolledTo, { top: 640, behavior: 'smooth' });
});

test('删掉的分派规则能原位撤回，重复撤回不会多出一条', async () => {
  const src = await import('node:fs').then(fs => fs.readFileSync(new URL('../src/backend/demo.js', import.meta.url), 'utf8'));
  const body = src.match(/restoreRule\(r, i\) \{(.*)\},\n/)[1];
  const st = { RULES: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, ui = { route: {} };
  const restore = new Function('st', 'ui', 'emit', `return (r, i) => {${body}}`)(st, ui, () => {});
  const [gone] = st.RULES.splice(1, 1);
  restore(gone, 1); restore(gone, 1);
  assert.deepEqual(st.RULES.map(r => r.id), ['a', 'b', 'c']);
});

test('重开后没有新事件时，任务详情按创建时间继续计时，终态保留原时长', async ctx => {
  const { initShared } = await import('../src/views/shared.js');
  const doc = makeDoc();
  let now = NOW, tick, cells = [];
  doc.querySelectorAll = selector => selector === '[data-task-start]' ? cells : [];
  globalThis.document = doc;
  ctx.after(() => { delete globalThis.document; });
  ctx.mock.method(globalThis, 'setInterval', fn => { tick = fn; });
  const s = createStore(createMock(NOW), {}, { clock: () => now });
  initTasks(s);
  initChannels(s);
  initShared(s);
  s.state.mode = 'live';
  const task = { ...s.state.T.find(x => x.id === 't-8f2c'), created: NOW - 33000, dur: '0:33', state: 'delivered' };
  const render = () => String(taskCardHTML(task, { inTimeline:true }));
  const card = render();
  assert.match(card, /data-task-start=/);
  cells = [...card.matchAll(/data-task-start="(\d+)"/g)].map(m => ({ dataset: { taskStart:m[1] }, textContent:'0:33' }));
  assert.ok(cells.length);
  now += 10000;
  tick();
  assert.ok(cells.every(el => el.textContent === '0:43'));
  task.state = 'failed';
  assert.doesNotMatch(render(), /data-task-start=/);
  assert.match(render(), /0:33/);
});
