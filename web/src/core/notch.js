// 刘海收起时长什么样：外形、两侧多宽、灯效怎么亮。纯函数，不碰 DOM。
// 和原生刘海是同一套规矩（mac/Notch 的 NotchGeometry、EarLayout、LightLogic），网页里的演示刘海和设置页的预览照它画。
import { t, tk, lazy } from '../i18n.js';
import { AGENTS, AG, LIVE } from './labels.js';
import { worst } from './names.js';

// 设置里的选项：[值, 名字, 一句说明]
export const LIGHTS = lazy([
  ['bars', tk('notch.light.bars'), tk('notch.light.bars.tip')],
  ['aurora', tk('notch.light.aurora'), tk('notch.light.aurora.tip')],
  ['pixel', tk('notch.light.pixel'), tk('notch.light.pixel.tip')],
  ['off', tk('common.off'), tk('notch.light.off.tip')],
]);
export const LIGHT_WHEN = lazy([['always', tk('notch.when.always')], ['active', tk('notch.when.active')]]);
export const EARS = lazy([['full', tk('notch.ears.full')], ['urgent', tk('notch.ears.urgent')], ['off', tk('notch.ears.off')]]);
export const SHAPES = lazy([['auto', tk('notch.shape.auto')], ['notch', tk('notch.shape.notch')], ['island', tk('notch.shape.island')]]);
export const NOTCH0 = { light: 'bars', lightWhen: 'always', ears: 'full', shape: 'auto', bars: [] };
// 读进来的设置里写了不认识的值：用默认
const pick = (list, v, def) => (list.some(([k]) => k === v) ? v : def);
export const notchLook = p => ({
  light: pick(LIGHTS, p?.light, NOTCH0.light), lightWhen: pick(LIGHT_WHEN, p?.lightWhen, NOTCH0.lightWhen),
  ears: pick(EARS, p?.ears, NOTCH0.ears), shape: pick(SHAPES, p?.shape, NOTCH0.shape),
  bars: barList(p?.bars),
});

// 横条（perch.bars）：灯效里显示哪些 agent、什么顺序，每个 agent 在刘海里用什么颜色。
// 写法是有序数组 [{ a, on, c }]：a 是 agent（这里用界面的叫法，dsh 在设置文件里叫 deepseek，由 backend/adapt.js 换），
// on 只有写 false 才算关，c 是 #rrggbb、可省。不认识的、重复的、写坏的丢掉；没写到的按默认顺序、开、默认色接在后面。
// 所以规整的结果永远是 AGENTS 里的每个 agent 各一项。原生那边是同一套（mac/Notch 的 NotchBar）
const HEX = /^#[0-9a-f]{6}$/i;
export function barList(raw) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== 'object' || !AGENTS.includes(x.a) || seen.has(x.a)) continue;
    seen.add(x.a);
    out.push({ a: x.a, on: x.on !== false, ...(typeof x.c === 'string' && HEX.test(x.c) ? { c: x.c.toLowerCase() } : {}) });
  }
  for (const a of AGENTS) if (!seen.has(a)) out.push({ a, on: true });
  return out;
}
// 和什么都没写一样：默认顺序、全开、默认色
export const barsDefault = raw => barList(raw).every((x, i) => x.a === AGENTS[i] && x.on && !x.c);
// 这个 agent 在刘海里的颜色：自己选的，没选就是身份色（CSS 变量）
export const barColor = (bars, a) => barList(bars).find(x => x.a === a)?.c || AG[a]?.c || '#999';
// 按横条的顺序排。key 取出 agent（默认就是元素本身，或者 { a } 的 a）
export function sortAgents(bars, xs, key = x => (typeof x === 'string' ? x : x.a)) {
  const at = new Map(barList(bars).map((x, i) => [x.a, i]));
  return xs.map((x, i) => [x, at.get(key(x)) ?? AGENTS.length + i]).sort((p, q) => p[1] - q[1]).map(([x]) => x);
}
// 灯效里画哪些：排好序、只留开着的。keepUrgent：关掉的 agent 在等你或出错时也留下，要你处理的事不会因为隐藏就漏掉
export function litAgents(bars, agents, keepUrgent) {
  const on = new Map(barList(bars).map(x => [x.a, x.on]));
  return sortAgents(bars, agents).filter(x => on.get(x.a) !== false || (keepUrgent && (x.state === 'wait' || x.state === 'error')));
}

// 预览用的几种屏幕。w、h 是开孔（刘海）的宽和菜单栏的高，都是示意：应用里按系统报的实际尺寸画，不靠这张表
export const DEVICES = lazy({
  air: { name: 'MacBook Air', note: tk('notch.dev.air.note'), w: 179, h: 32, cut: true },
  pro: { name: 'MacBook Pro 14 / 16', note: tk('notch.dev.pro.note'), w: 185, h: 38, cut: true },
  hole: { name: tk('notch.dev.hole'), note: tk('notch.dev.hole.note'), w: 46, h: 32, cut: true },
  none: { name: tk('notch.dev.none'), note: tk('notch.dev.none.note'), w: 12, h: 24, cut: false },
});
// 开孔比这窄就当成小圆孔（原生那边的 NotchGeometry.holeMaxWidth）
export const HOLE_MAX = 110;
// 没有刘海的屏幕上什么事都没有时，留这么宽一小段当入口
export const QUIET_TAB = 120;

// 外形、尺寸：island 悬在菜单栏里的胶囊，否则贴着上沿
export function geometry(dev, shape) {
  const island = shape === 'island' || (shape === 'auto' && dev.cut && dev.w < HOLE_MAX);
  const gap = island ? (dev.h < 28 ? 3 : 4) : 0, row = dev.h - 2 * gap, flare = island ? 0 : 6;
  return { island, gap, row, flare, radius: island ? row / 2 : Math.min(13, (dev.h - flare) / 2), openRadius: island ? 28 : 24 };
}

// 两侧。和原生的 EarLayout 一样的数：靠外留 10、靠开孔留 6，圆点 8、间隔 4，图标 13 加间隔 4 再加数字
const LEAD = 10, TRAIL = 6, PIP = 8, GAP = 4, SYM = 13, DIGIT = 7.5, PAUSED_W = 13 + 4 + 36;
export const pipColumns = (n, row) => (n <= 2 || row < 22 ? n : Math.ceil(n / 2));
// 右边那个数：等你 > 回信 > 在路上
export function badgeOf(info) {
  if (info.waiting > 0) return { kind: 'wait', n: info.waiting, urgent: true, help: t('ear.wait', { n: info.waiting }) };
  if (info.replies > 0) return { kind: 'reply', n: info.replies, urgent: false, help: t('ear.reply', { n: info.replies }) };
  if (info.flying > 0) return { kind: 'fly', n: info.flying, urgent: false, help: t('ear.fly', { n: info.flying }) };
  return null;
}
// info：{ running: [agent…], paused, waiting, replies, flying }。open 展开后两侧总是画全、两边一样宽
// bars：横条的设置，在干活的圆点照它的顺序排（圆点不因为横条里关掉而不画）
export function earPlan(info, ears, row = 32, open = false, bars) {
  const mode = open ? 'full' : ears, b = badgeOf(info);
  const paused = info.paused && mode !== 'off';
  const pips = mode === 'full' && !info.paused ? sortAgents(bars, info.running) : [];
  const badge = !b || mode === 'off' || (mode === 'urgent' && !b.urgent) ? null : b;
  const cols = open ? pips.length : pipColumns(pips.length, row);
  const left = paused ? LEAD + PAUSED_W + TRAIL : pips.length ? LEAD + cols * PIP + (cols - 1) * GAP + TRAIL : 0;
  const right = badge ? TRAIL + SYM + GAP + String(badge.n).length * DIGIT + LEAD : 0;
  return { paused, pips, cols, badge, left, right };
}
// 什么都没有：两侧不长，只剩开孔那么宽
export const isQuiet = info => !info.paused && !info.running.length && !badgeOf(info);
// 中间那段多宽：开孔本身；没有开孔的屏幕上什么事都没有时留一小段
export const centerWidth = (dev, info, open) => (!dev.cut && !open && isQuiet(info) ? QUIET_TAB : dev.w);

// 灯效。agents：[{ a, state }]，state 是 run、wait、error、done、idle、off
const busy = s => s === 'run' || s === 'wait' || s === 'error';
export const URGENT = '#ff6b5e';
// 分段横条画哪几段（排好序，关掉的只在等你、出错时露出来）
export const barSegs = (info, bars) => litAgents(bars, info.agents, true);
export function barsVisible(info, when, bars) {
  const segs = barSegs(info, bars);
  return segs.length > 0 && (when === 'always' || info.waiting > 0 || segs.some(x => busy(x.state)));
}
// 环绕的光：{ colors, moving, fast, dim }，不该亮时是 null。colors 是 CSS 颜色（自己选的色或身份色变量）。
// 颜色只取横条里开着的、按横条的顺序；急不急（加红、流得快）照全部 agent 算：关掉的 agent 在等你、出错，红色照样有
export function ringPlan(info, when, still = false, bars) {
  const shown = litAgents(bars, info.agents, false);
  const on = shown.filter(x => x.state !== 'off'), active = on.filter(x => busy(x.state));
  const urgent = info.waiting > 0 || info.agents.some(x => x.state === 'wait' || x.state === 'error');
  const spread = cs => (cs.length === 1 ? [cs[0], `color-mix(in srgb, ${cs[0]} 55%, #fff)`] : cs);
  const color = x => barColor(bars, x.a);
  if (info.paused || (!active.length && !urgent)) {
    if (when !== 'always' || !on.length) return null;
    return { colors: spread(on.map(color)), moving: false, fast: false, dim: true };
  }
  const colors = active.map(color);
  if (urgent) colors.push(URGENT);
  return colors.length ? { colors: spread(colors), moving: !still, fast: urgent, dim: false } : null;
}
// 一条首尾相接的横向渐变（铺两遍正好接上）
export const ringGradient = colors => `linear-gradient(90deg, ${[...colors, colors[0]].join(', ')})`;

// 从界面的状态里取出刘海要的那几样（演示里的假刘海用）
export function notchInfo(st) {
  const agents = AGENTS.filter(a => st.S.some(s => s.agent === a && s.dev === st.home)).map(a => ({ a, state: worst(st.S.filter(s => s.agent === a && s.dev === st.home)) }));
  return {
    agents, paused: !!st.paused.all, waiting: st.Q.length, replies: 0,
    running: agents.filter(x => x.state === 'run').map(x => x.a),
    flying: st.T.filter(t => LIVE.includes(t.state)).length,
  };
}
// 设置页预览里的三种场面：都闲着、在干活、有事等你
export const SCENES = lazy([['idle', tk('notch.scene.idle')], ['busy', tk('notch.scene.busy')], ['wait', tk('notch.scene.wait')]]);
export function sceneInfo(scene) {
  const st = { idle: ['idle', 'done', 'idle', 'idle'], busy: ['run', 'run', 'idle', 'run'], wait: ['run', 'wait', 'idle', 'idle'] }[scene] || [];
  const agents = ['claude', 'codex', 'dsh', 'antigravity'].map((a, i) => ({ a, state: st[i] || 'idle' }));
  return { agents, paused: false, waiting: scene === 'wait' ? 2 : 0, replies: 0, flying: scene === 'busy' ? 1 : 0, running: agents.filter(x => x.state === 'run').map(x => x.a) };
}

/* ---------- 悬停总览：谁发起、派给了谁 ---------- */
// 正在进行的对话按派活关系排：发起的在前，它派出去的紧跟在下面，派了又派的再缩一层（最多两层）。
// 关系取最近一件真的送出去的活，回信和没放行的不算。返回 { s, depth, by, sent, last, rails }：
// by 是派活的那个对话（发起方已经不在进行中时 depth 是 0，by 还在），sent 是它派出、正在进行的有几个，last 是同一层的最后一个，
// rails 是要从这一行旁边穿过去的上层连线（上一层后面还有别的对话）。
const NOT_SENT = ['asking', 'refused'];
export function overviewRows(st) {
  const live = st.S.filter(s => s.state !== 'idle' && !s.parent), at = new Map(live.map(s => [s.id, s]));
  // 回信：种类写着回信的，或者送回给对方的；接着派、转派给别家时也带 reply_to，仍算派活
  const answers = x => { const y = x.reply_to && st.T.find(o => o.id === x.reply_to); return (x.kind === '回信' && !x.why) || (!!y && y.from === x.to && y.to === x.from); };
  const from = new Map(); // 接活的对话 → 派活的对话
  // 从最早派的那件连起，互相派过活时先派的算发起，后来绕回去的不连
  const links = live.map(s => [s, st.T.findIndex(x => x.to === s.id && x.from !== s.id && !NOT_SENT.includes(x.state) && !answers(x))]).filter(([, i]) => i >= 0).sort((a, b) => b[1] - a[1]);
  for (const [s, i] of links) {
    let src = st.S.find(x => x.id === st.T[i].from);
    if (src?.parent) src = st.S.find(x => x.id === src.parent) || src; // 子代理派的算到它的主对话头上
    if (!src) continue;
    let up = src.id; while (up && up !== s.id) up = from.get(up)?.id;
    if (!up) from.set(s.id, src);
  }
  const kidsOf = id => live.filter(s => from.get(s.id)?.id === id), rows = [];
  const put = (s, depth, last, rails) => {
    const ks = kidsOf(s.id);
    rows.push({ s, depth: Math.min(depth, 2), by: from.get(s.id) || null, sent: ks.length, last, rails });
    const on = depth && depth < 2 && !last ? [...rails, { depth, a: from.get(s.id).agent }] : rails;
    ks.forEach((k, i) => put(k, depth + 1, i === ks.length - 1, on));
  };
  for (const s of live) if (!at.has(from.get(s.id)?.id)) put(s, 0, true, []);
  return rows;
}
