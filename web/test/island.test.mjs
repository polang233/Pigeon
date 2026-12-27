// Windows 悬浮胶囊：摘要、事件提示、外壳尺寸上报策略、三态渲染与能力隔离
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ISLAND_RADIUS_EXPANDED,
  islandSummary,
  latestReply,
  eventSnapshot,
  detectIslandEvent,
  islandRadius,
  createBoundsController,
  previewIslandSummary,
  previewIslandNotice,
} from '../src/core/island.js';
import { islandMarkup, islandBodyHTML } from '../src/views/island.js';
import { mapLive } from '../src/backend/adapt.js';
import { setLang, LANGS } from '../src/i18n.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { NOW } from './helpers.mjs';

const freshStore = () => createStore(createMock(NOW), {}, { clock: () => NOW });

test('摘要：空闲更安静，干活时算准 agent 顺序与件数，暂停不算空闲', () => {
  const store = freshStore();
  const st = store.state;
  const active = islandSummary(st);
  assert.equal(active.quiet, false);
  assert.ok(active.busyAgents.length > 0);
  assert.equal(active.busyCount, st.S.filter(s => !s.parent && s.state === 'run').length);
  assert.equal(active.waiting, st.Q.length);

  // 横条自定义顺序影响 agent 图标排列
  st.settings.bars = [{ a: 'dsh', on: true }, { a: 'codex', on: true }, { a: 'claude', on: true }];
  const reordered = islandSummary(st);
  assert.equal(reordered.busyAgents[0], 'dsh');

  // 全部闲着、没有待确认和在途任务时进入 quiet
  for (const s of st.S) s.state = 'idle';
  st.Q = [];
  for (const task of st.T) task.state = 'home';
  const quiet = islandSummary(st);
  assert.deepEqual([quiet.quiet, quiet.busyCount, quiet.waiting, quiet.busyAgents.length], [true, 0, 0, 0]);

  // 全部暂停时不算 quiet
  st.paused.all = true;
  assert.equal(islandSummary(st).quiet, false);
  assert.equal(islandSummary(st).paused, true);
});

test('摘要与最新回信兼容应用模式数据（无 DEMO 字段、capabilities.notch=false）', () => {
  const live = mapLive({
    lofts: { lofts: [{
      id: 'local',
      name: 'Windows PC',
      online: true,
      sessions: [
        { id: 's1', agent: 'codex', title: '修样式', state: 'run' },
        { id: 's2', agent: 'claude', title: '查日志', state: 'idle' },
      ],
    }] },
    detect: { codex: { installed: true }, claude: { installed: true } },
    setup: { capabilities: { notch: false } },
    queue: [{ id: 'q-win-1', kind: 'cross', band: 'b-1', from: { loft: 'local', agent: 'claude', session: 's2' }, to: { loft: 'local', agent: 'codex', session: 's1' }, preview: '确认发到远程', created: Date.now() }],
    notes: [{ band: 'b-reply', from: { loft: 'local', agent: 'claude', session: 's2' }, to: { loft: 'local', agent: 'codex', session: 's1' }, state: 'home', title: '导出', answer_preview: '已经修好了', updated: Date.now() }],
    settings: {},
  }, Date.now());
  const sum = islandSummary(live);
  assert.deepEqual(sum.busyAgents, ['codex']);
  assert.equal(sum.busyCount, 1);
  assert.equal(sum.waiting, 1);
  assert.equal(sum.quiet, false);

  const rep = latestReply(live);
  assert.equal(rep?.id, 'b-reply');
  assert.equal(rep?.reply, '已经修好了');
});

test('有事事件：新待确认和新回信触发一句提示，待确认优先，已有项不重复触发', () => {
  const store = freshStore();
  const st = store.state;
  const snap0 = eventSnapshot(st);
  assert.equal(detectIslandEvent(snap0, st), null);

  // 新到一封回信
  const replyTask = { id: 't-new-reply', from: st.S[0].id, to: st.S[1].id, state: 'home', title: '构建', reply: '测试全过\n可以合并' };
  st.T.unshift(replyTask);
  const evReply = detectIslandEvent(snap0, st);
  assert.equal(evReply?.kind, 'reply');
  assert.equal(evReply?.targetState, 'reply');
  assert.ok(evReply.text.includes('测试全过'));

  // 同时来一件待确认时，待确认优先
  st.Q.push({ id: 'q-fresh', kind: 'relay', from: { dev: st.home, agent: 'claude', session: st.S[0].id }, to: { dev: st.home, agent: 'codex', session: st.S[1].id }, preview: '请审核发布脚本', created: store.clock() });
  const evConfirm = detectIslandEvent(snap0, st);
  assert.equal(evConfirm?.kind, 'confirm');
  assert.equal(evConfirm?.targetState, 'confirm');
  assert.ok(evConfirm.text.includes('请审核发布脚本'));

  // 更新快照后不再重复触发
  const snap1 = eventSnapshot(st);
  assert.equal(detectIslandEvent(snap1, st), null);
});

test('外壳尺寸接口：放大立即报一次，收缩等动画落定报一次，动画期间不逐帧发，去重且支持减少动态效果', () => {
  const sent = [];
  const timers = new Map();
  let tid = 0;
  const setTimer = (fn, ms) => { const id = ++tid; timers.set(id, { fn, ms }); return id; };
  const clearTimer = id => timers.delete(id);

  const ctl = createBoundsController({
    post: msg => sent.push(msg),
    reducedMotion: () => false,
    settleMs: 280,
    debounceMs: 60,
    setTimer,
    clearTimer,
  });

  // 首次收起：立即上报
  ctl.update({ width: 168.2, height: 36, state: 'collapsed' }, { animating: false });
  assert.deepEqual(sent, [{ width: 169, height: 36, radius: 18, state: 'collapsed' }]);

  // 相同尺寸不重复上报
  ctl.update({ width: 168.4, height: 36, state: 'collapsed' }, { animating: true });
  assert.equal(sent.length, 1);

  // 变宽到“有事”：放大立即上报一次
  ctl.update({ width: 320, height: 36, state: 'notice' }, { animating: true });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { width: 320, height: 36, radius: 18, state: 'notice' });

  // 展开面板：放大立即上报一次，圆角切到 14；放大过渡期间的 ResizeObserver 帧同样被忽略
  ctl.update({ width: 420, height: 312, state: 'expanded' }, { animating: true });
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2], { width: 420, height: 312, radius: ISLAND_RADIUS_EXPANDED, state: 'expanded' });
  assert.equal(ctl.observe({ width: 350, height: 180, state: 'expanded' }), false);
  assert.equal(sent.length, 3);

  // 收起面板（收缩）：不立即发，过渡期间 ResizeObserver 逐帧回调被忽略
  ctl.update({ width: 169, height: 36, state: 'collapsed' }, { animating: true });
  assert.equal(sent.length, 3);
  assert.equal(ctl.isSettling(), true);
  assert.equal(ctl.observe({ width: 310, height: 180, state: 'collapsed' }), false);
  assert.equal(ctl.observe({ width: 220, height: 90, state: 'collapsed' }), false);
  assert.equal(sent.length, 3);

  // transitionend 到来：一次性落定最终尺寸
  ctl.settle({ width: 169, height: 36, state: 'collapsed' });
  assert.equal(ctl.isSettling(), false);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent[3], { width: 169, height: 36, radius: 18, state: 'collapsed' });

  // 再次收缩但未收到 transitionend：兜底计时到期后发一次
  ctl.update({ width: 420, height: 300, state: 'expanded' }, { animating: true });
  assert.equal(sent.length, 5);
  ctl.update({ width: 70, height: 32, state: 'collapsed' }, { animating: true });
  assert.equal(sent.length, 5);
  assert.equal(timers.size, 1);
  [...timers.values()][0].fn();
  assert.equal(sent.length, 6);
  assert.deepEqual(sent[5], { width: 70, height: 32, radius: 16, state: 'collapsed' });

  // 减少动态效果：收缩也立即上报，不挂计时器
  const quietSent = [];
  const quietCtl = createBoundsController({ post: m => quietSent.push(m), reducedMotion: () => true, setTimer, clearTimer });
  quietCtl.update({ width: 420, height: 300, state: 'expanded' }, { animating: true });
  quietCtl.update({ width: 70, height: 32, state: 'collapsed' }, { animating: true });
  assert.equal(quietSent.length, 2);
  assert.equal(quietSent[1].state, 'collapsed');

  // 无 post 回调时不报错
  const noopCtl = createBoundsController();
  assert.doesNotThrow(() => noopCtl.update({ width: 120, height: 36, state: 'collapsed' }));
  assert.equal(islandRadius('expanded', 280), ISLAND_RADIUS_EXPANDED);
  assert.equal(islandRadius('collapsed', 32), 16);
});

test('三种状态与四页内容渲染、三语切换，且不引用 Mac 专属 compose/nav 动作', () => {
  const prevLang = 'zh-Hans';
  try {
    for (const l of LANGS) {
      setLang(l);
      const store = freshStore();
      const collapsed = String(islandMarkup(store, { islandState: 'collapsed' }));
      assert.match(collapsed, /data-state="collapsed"/);
      assert.match(collapsed, /data-urgent="1"/);
      assert.match(collapsed, /class="isl-wait num"/);

      const quietSum = previewIslandSummary('idle', store.state.settings.bars);
      const quietHtml = String(islandMarkup(store, { summary: quietSum, islandState: 'collapsed', preview: true }));
      assert.match(quietHtml, /data-quiet="1"/);

      const notice = previewIslandNotice(store.state, 'wait');
      const noticeHtml = String(islandMarkup(store, { islandState: 'notice', notice }));
      assert.match(noticeHtml, /data-state="notice"/);
      assert.match(noticeHtml, /class="isl-ntext"/);

      for (const panel of ['overview', 'confirm', 'reply', 'compose']) {
        const expHtml = String(islandMarkup(store, { islandState: 'expanded', panelState: panel }));
        assert.match(expHtml, /data-state="expanded"/);
        assert.ok(expHtml.includes(`data-panel="${panel}"`));
        // 独立模式下的总览与待确认走 island-open / island-compose，不触发 /api/notch
        const body = String(islandBodyHTML(store, panel));
        assert.doesNotMatch(body, /data-action="compose"/);
        assert.doesNotMatch(body, /data-action="nav"/);
      }
    }
  } finally {
    setLang(prevLang);
  }
});

test('设置页里的胶囊预览点不动真实操作，独立窗口照常', () => {
  const store = freshStore();
  for (const panelState of ['overview', 'confirm', 'reply', 'compose']) {
    const preview = String(islandMarkup(store, { islandState: 'expanded', panelState, preview: true }));
    assert.match(preview, /class="isl-body-in" inert/, panelState);
    assert.doesNotMatch(String(islandMarkup(store, { islandState: 'expanded', panelState })), /isl-body-in" inert/);
  }
});
