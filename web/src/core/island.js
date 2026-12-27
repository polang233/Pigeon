// Windows 悬浮胶囊的纯逻辑：摘要、事件提示、圆角与外壳尺寸上报策略。不碰 DOM。
import { t, tk, lazy } from '../i18n.js';
import { AG, AGENTS, LIVE, agentName } from './labels.js';
import { by, qInfo, worst } from './names.js';
import { sortAgents, sceneInfo } from './notch.js';

export const ISLAND_RADIUS_EXPANDED = 14;
export const ISLAND_NOTICE_MS = 4500;
export const ISLAND_SETTLE_MS = 280;

// 设置页 Windows 预览的三种状态：收起、有事、展开
export const ISLAND_PREVIEW_STATES = lazy([
  ['collapsed', tk('set.prev.winCollapsed')],
  ['notice', tk('set.prev.winNotice')],
  ['expanded', tk('set.prev.winExpanded')],
]);

const compactLine = (s, max = 44) => {
  const clean = String(s || '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : clean;
};

// 从 store.state 汇总收起胶囊所需的数据（应用与演示共用）
export function islandSummary(st) {
  const sessions = Array.isArray(st?.S) ? st.S.filter(s => !s.parent) : [];
  const runningSessions = sessions.filter(s => s.state === 'run');
  const bars = st?.settings?.bars;
  const busyAgents = sortAgents(bars, [...new Set(runningSessions.map(s => s.agent))]);
  const flying = (st?.T || []).filter(x => LIVE.includes(x.state)).length;
  const waiting = (st?.Q || []).length;
  const paused = !!st?.paused?.all;
  const busyCount = runningSessions.length || (flying > 0 ? flying : 0);

  // 底部细色条：优先按本机在线会话，补上正在忙的远程 agent
  const seen = new Set();
  const agentIds = [];
  for (const a of AGENTS) {
    if (sessions.some(s => s.agent === a)) { seen.add(a); agentIds.push(a); }
  }
  for (const s of runningSessions) {
    if (!seen.has(s.agent)) { seen.add(s.agent); agentIds.push(s.agent); }
  }
  const agents = sortAgents(bars, agentIds).map(a => ({
    a,
    state: worst(sessions.filter(s => s.agent === a)),
  }));

  return {
    busyAgents,
    busyCount,
    waiting,
    flying,
    paused,
    quiet: !paused && busyCount === 0 && waiting === 0 && flying === 0,
    agents,
  };
}

// 找最新一条带回信的任务（先看指定 id，再看演示默认，再按任务列表顺序取最近一条）
export function latestReply(st, preferredId = '') {
  const tasks = Array.isArray(st?.T) ? st.T : [];
  if (preferredId) {
    const hit = tasks.find(x => x.id === preferredId && x.reply?.trim());
    if (hit) return hit;
  }
  if (st?.DEMO?.reply) {
    const demo = tasks.find(x => x.id === st.DEMO.reply && x.reply?.trim());
    if (demo) return demo;
  }
  return tasks.find(x => x.state === 'home' && x.reply?.trim()) || null;
}

export function noticeFromQueue(st, q) {
  if (!q) return null;
  const x = qInfo(st, q);
  const title = compactLine(x.title || q.preview || '');
  return {
    kind: 'confirm',
    id: q.id,
    agent: x.from?.agent || 'unknown',
    text: t('island.notice.confirm', { title }),
    targetState: 'confirm',
  };
}

export function noticeFromReply(st, task) {
  if (!task || !task.reply?.trim()) return null;
  const from = by(st, task.to);
  const agent = from?.agent || 'unknown';
  const name = AG[agent]?.name || agentName(agent);
  const joined = task.reply.split('\n').map(l => l.trim()).filter(Boolean).join(' ');
  const text = compactLine(joined || task.title || '');
  return {
    kind: 'reply',
    id: task.id,
    agent,
    text: t('island.notice.reply', { name, text }),
    targetState: 'reply',
  };
}

export function eventSnapshot(st) {
  return {
    qIds: new Set((st?.Q || []).map(q => q.id)),
    replyIds: new Set((st?.T || []).filter(x => x.state === 'home' && x.reply?.trim()).map(x => x.id)),
  };
}

// 对比前后快照，只在“新来了一条待确认”或“新到了一封回信”时返回有事提示
export function detectIslandEvent(prev, st) {
  if (!prev) return null;
  const freshQ = (st?.Q || []).find(q => !prev.qIds.has(q.id));
  if (freshQ) return noticeFromQueue(st, freshQ);
  const freshReply = (st?.T || []).find(x => x.state === 'home' && x.reply?.trim() && !prev.replyIds.has(x.id));
  if (freshReply) return noticeFromReply(st, freshReply);
  return null;
}

export function islandRadius(state, height) {
  if (state === 'expanded') return ISLAND_RADIUS_EXPANDED;
  return Math.max(12, Math.round(height / 2));
}

// 外壳尺寸上报控制器：
// - 放大/展开时立即发一次目标尺寸，让外壳先撑开窗口，不裁切动画；
// - 缩小/收起时等动画结束（transitionend 或兜底计时）再发一次最终尺寸，动画期间不逐帧刷外壳；
// - 减少动态效果时总是立即发；内容在静止时微调走轻量防抖；完全相同的尺寸不重复发。
export function createBoundsController({
  post = () => {},
  reducedMotion = () => false,
  settleMs = ISLAND_SETTLE_MS,
  debounceMs = 60,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let last = null;
  let pending = null;
  let settleTimer = null;
  let observeTimer = null;
  let settling = false;
  let inFlight = false;

  const normalize = box => {
    const width = Math.max(1, Math.ceil(Number(box.width) || 0));
    const height = Math.max(1, Math.ceil(Number(box.height) || 0));
    const state = box.state === 'expanded' || box.state === 'notice' ? box.state : 'collapsed';
    const radius = Math.max(0, Math.round(box.radius ?? islandRadius(state, height)));
    return { width, height, radius, state };
  };
  const same = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height && a.radius === b.radius && a.state === b.state;

  const emit = box => {
    const next = normalize(box);
    if (same(last, next)) return false;
    last = next;
    post(next);
    return true;
  };

  const clearSettle = () => {
    if (settleTimer != null) { clearTimer(settleTimer); settleTimer = null; }
    settling = false;
    inFlight = false;
    pending = null;
  };
  const clearObserve = () => {
    if (observeTimer != null) { clearTimer(observeTimer); observeTimer = null; }
  };

  return {
    last: () => (last ? { ...last } : null),
    isSettling: () => settling,
    // 状态或目标尺寸变化时调用
    update(box, { animating = true } = {}) {
      const next = normalize(box);
      clearObserve();
      const first = !last;
      const growing = first || next.width > last.width || next.height > last.height || (last.state !== 'expanded' && next.state === 'expanded');
      if (!animating || reducedMotion() || growing) {
        clearSettle();
        const changed = emit(next);
        // 放大动画期间也锁住 ResizeObserver，避免过渡中途多发中间帧尺寸
        if (changed && !first && animating && !reducedMotion()) {
          inFlight = true;
          settleTimer = setTimer(() => { clearSettle(); }, settleMs);
        }
        return changed;
      }
      if (same(last, next)) {
        clearSettle();
        return false;
      }
      // 收缩中：不逐帧发，等过渡结束或兜底计时到再发一次
      pending = next;
      settling = true;
      inFlight = true;
      if (settleTimer != null) clearTimer(settleTimer);
      settleTimer = setTimer(() => {
        const finalBox = pending;
        clearSettle();
        if (finalBox) emit(finalBox);
      }, settleMs);
      return false;
    },
    // CSS transitionend 触发时把收缩（或放大后的微小误差）落定
    settle(measuredBox) {
      if (!inFlight && !settling && !measuredBox) return false;
      const target = measuredBox || pending;
      clearSettle();
      return target ? emit(target) : false;
    },
    // ResizeObserver 在静止期捕捉字体、缩放或内容高度变化；过渡动画期间直接跳过
    observe(measuredBox) {
      if (inFlight || settling) return false;
      clearObserve();
      observeTimer = setTimer(() => {
        observeTimer = null;
        if (!inFlight && !settling) emit(measuredBox);
      }, debounceMs);
      return true;
    },
    destroy() {
      clearSettle();
      clearObserve();
    },
  };
}

// 设置页 Windows 预览用的示例摘要与“有事”一句话
export function previewIslandSummary(scene, bars) {
  const info = sceneInfo(scene);
  const busyAgents = sortAgents(bars, info.running);
  const busyCount = busyAgents.length;
  return {
    busyAgents,
    busyCount,
    waiting: info.waiting,
    flying: info.flying,
    paused: false,
    quiet: busyCount === 0 && info.waiting === 0 && info.flying === 0,
    agents: sortAgents(bars, info.agents, x => x.a),
  };
}

export function previewIslandNotice(st, scene) {
  if (scene === 'wait' && st?.Q?.[0]) return noticeFromQueue(st, st.Q[0]);
  const r = latestReply(st);
  if (r) return noticeFromReply(st, r);
  if (st?.Q?.[0]) return noticeFromQueue(st, st.Q[0]);
  return {
    kind: 'reply',
    id: 'preview',
    agent: 'codex',
    text: t('island.notice.reply', { name: AG.codex.name, text: t('hud.state.reply') }),
    targetState: 'reply',
  };
}
