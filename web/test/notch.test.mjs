// 刘海收起时的外形、两侧、灯效（core/notch.js）。数和规矩要跟原生那份对得上（mac/Notch 的 LogicTests、ShapeTests）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEVICES, NOTCH0, notchLook, geometry, pipColumns, badgeOf, earPlan, isQuiet, centerWidth, barsVisible, ringPlan, ringGradient, notchInfo, sceneInfo, overviewRows, URGENT, barList, barsDefault, barColor, sortAgents, litAgents, barSegs } from '../src/core/notch.js';
import { barsFromWire, barsToWire } from '../src/backend/adapt.js';
import { mapLive } from '../src/backend/adapt.js';
import { AG } from '../src/core/labels.js';
import { freshState } from './helpers.mjs';

const info = (o = {}) => ({ agents: [], running: [], paused: false, waiting: 0, replies: 0, flying: 0, ...o });
const ag = (...states) => ['claude', 'codex', 'dsh', 'antigravity'].slice(0, states.length).map((a, i) => ({ a, state: states[i] }));

test('外形：刘海贴着上沿，小圆孔自动用灵动岛，设置里选了就照选的', () => {
  const air = geometry(DEVICES.air, 'auto');
  assert.deepEqual({ island: air.island, gap: air.gap, row: air.row, flare: air.flare, radius: air.radius }, { island: false, gap: 0, row: 32, flare: 6, radius: 13 });
  assert.equal(geometry(DEVICES.pro, 'auto').island, false);
  const hole = geometry(DEVICES.hole, 'auto');
  assert.deepEqual({ island: hole.island, gap: hole.gap, row: hole.row, flare: hole.flare, radius: hole.radius }, { island: true, gap: 4, row: 24, flare: 0, radius: 12 });
  // 外接屏没有开孔：自动时还是贴着上沿的一小段；选了灵动岛就是悬着的胶囊，菜单栏矮，上下各留 3
  assert.equal(geometry(DEVICES.none, 'auto').island, false);
  assert.deepEqual([geometry(DEVICES.none, 'island').gap, geometry(DEVICES.none, 'island').row], [3, 18]);
  assert.equal(geometry(DEVICES.hole, 'notch').island, false);
  assert.equal(geometry(DEVICES.air, 'island').island, true);
});

test('两侧：按内容算宽，圆点多了排两行', () => {
  assert.deepEqual([pipColumns(1, 32), pipColumns(2, 32), pipColumns(3, 32), pipColumns(5, 32), pipColumns(4, 18)], [1, 2, 2, 3, 4]);
  const quiet = earPlan(info(), 'full');
  assert.deepEqual([quiet.left, quiet.right, quiet.badge], [0, 0, null]);
  // 一个在干活：10 + 8 + 6
  assert.equal(earPlan(info({ running: ['claude'] }), 'full').left, 24);
  // 四个排成两行两列，和两个一样宽
  assert.equal(earPlan(info({ running: ['claude', 'codex', 'dsh', 'antigravity'] }), 'full').left, earPlan(info({ running: ['claude', 'codex'] }), 'full').left);
  // 展开后排成一行、总是画全
  const open = earPlan(info({ running: ['claude', 'codex', 'dsh'], waiting: 1 }), 'off', 32, true);
  assert.deepEqual([open.cols, open.pips.length, open.badge.kind], [3, 3, 'wait']);
});

test('两侧：照设置长不长', () => {
  const busy = info({ running: ['claude', 'codex'], waiting: 3 });
  const full = earPlan(busy, 'full'), urgent = earPlan(busy, 'urgent'), off = earPlan(busy, 'off');
  assert.ok(full.left > 0 && full.right > 0);
  assert.deepEqual([urgent.left, urgent.right], [0, full.right]);
  assert.deepEqual([off.left, off.right], [0, 0]);
  // 只有在路上的：不是急事，“有事等你才长”时不长
  const fly = info({ flying: 2 });
  assert.equal(earPlan(fly, 'full').badge.kind, 'fly');
  assert.equal(earPlan(fly, 'urgent').right, 0);
  // 暂停了要看得出来
  assert.ok(earPlan(info({ paused: true, running: ['claude'] }), 'urgent').paused);
  assert.equal(earPlan(info({ paused: true }), 'off').left, 0);
  // 右边那个数的先后：等你 > 回信 > 在路上
  assert.equal(badgeOf(info({ waiting: 1, replies: 2, flying: 3 })).kind, 'wait');
  assert.equal(badgeOf(info({ replies: 2, flying: 3 })).kind, 'reply');
});

test('中间那段：开孔那么宽；没有开孔的屏幕上什么事都没有时留一小段', () => {
  assert.ok(isQuiet(info()) && !isQuiet(info({ flying: 1 })) && !isQuiet(info({ paused: true })));
  assert.equal(centerWidth(DEVICES.air, info(), false), 179);
  assert.equal(centerWidth(DEVICES.none, info(), false), 120);
  assert.equal(centerWidth(DEVICES.none, info({ running: ['claude'] }), false), 12);
  assert.equal(centerWidth(DEVICES.none, info(), true), 12);
});

test('灯效：都闲着时一直亮的压暗不动，有动静才亮的不亮', () => {
  const idle = info({ agents: ag('idle', 'done', 'off') });
  const plan = ringPlan(idle, 'always');
  assert.deepEqual([plan.dim, plan.moving], [true, false]);
  assert.deepEqual(plan.colors, [AG.claude.c, AG.codex.c]); // 关掉的那家不算
  assert.equal(ringPlan(idle, 'active'), null);
  assert.ok(barsVisible(idle, 'always') && !barsVisible(idle, 'active'));
  assert.equal(ringPlan(info(), 'always'), null);
  assert.equal(barsVisible(info(), 'always'), false);
});

test('灯效：在干活的颜色流起来，有事等你更快还带红', () => {
  const run = ringPlan(info({ agents: ag('run', 'idle', 'run') }), 'active');
  assert.deepEqual(run, { colors: [AG.claude.c, AG.dsh.c], moving: true, fast: false, dim: false });
  const wait = ringPlan(info({ agents: ag('run', 'wait') }), 'active');
  assert.ok(wait.fast && wait.colors.at(-1) === URGENT);
  const queued = ringPlan(info({ agents: ag('idle'), waiting: 1 }), 'active');
  assert.equal(queued.colors.length, 2);
  assert.equal(queued.colors[0], URGENT);
  assert.ok(barsVisible(info({ agents: ag('idle'), waiting: 1 }), 'active'));
  // 减少动态效果：亮着但不流；全部暂停：不流
  assert.equal(ringPlan(info({ agents: ag('run') }), 'active', true).moving, false);
  assert.equal(ringPlan(info({ agents: ag('run'), paused: true }), 'always').moving, false);
  assert.equal(ringPlan(info({ agents: ag('run'), paused: true }), 'active'), null);
  // 渐变首尾是同一个颜色，铺两遍接得上
  assert.equal(ringGradient(['red', 'blue']), 'linear-gradient(90deg, red, blue, red)');
});

test('设置里的写法：不认识的值用默认；应用的设置读成界面的设置', () => {
  const D = { ...NOTCH0, bars: barList([]) };
  assert.deepEqual(notchLook(undefined), D);
  assert.deepEqual(notchLook({ light: 'pixel', lightWhen: 'active', ears: 'urgent', shape: 'island' }), { light: 'pixel', lightWhen: 'active', ears: 'urgent', shape: 'island', bars: D.bars });
  assert.deepEqual(notchLook({ light: 'rainbow', ears: 7, shape: null, bars: 'x' }), D);
  const st = mapLive({ lofts: [{ id: 'local', name: '这台 Mac', online: true, sessions: [] }], detect: {}, queue: [], notes: [],
    settings: { perch: { notch: false, light: 'aurora', ears: 'off' } } }, Date.now());
  assert.deepEqual([st.settings.notch, st.settings.light, st.settings.ears, st.settings.lightWhen, st.settings.shape], ['off', 'aurora', 'off', 'always', 'auto']);
});

test('从界面的状态里取刘海要的：只算本机的 agent', () => {
  const st = freshState(), n = notchInfo(st);
  assert.ok(n.agents.length > 0 && n.agents.every(x => st.S.some(s => s.agent === x.a && s.dev === st.home)));
  assert.equal(n.waiting, st.Q.length);
  assert.deepEqual(n.running, n.agents.filter(x => x.state === 'run').map(x => x.a));
  // 预览的三种场面
  assert.equal(sceneInfo('idle').running.length, 0);
  assert.ok(sceneInfo('busy').running.length >= 3 && sceneInfo('busy').waiting === 0);
  assert.equal(sceneInfo('wait').waiting, 2);
});

// 横条 perch.bars：和原生的 NotchBar.list(from:)、NotchAppearance 的 sorted / lit / color(of:) 同一套规矩（mac/Notch 的 LogicTests）
test('横条：规整——坏项丢掉、重复只留第一次、颜色统一小写，没写到的按默认顺序接在后面', () => {
  const D = ['claude', 'codex', 'cursor', 'dsh', 'antigravity'].map(a => ({ a, on: true }));
  assert.deepEqual(barList(undefined), D);
  assert.deepEqual(barList({ a: 'codex' }), D);
  assert.deepEqual(barList([]), D);
  assert.ok(barsDefault(undefined) && barsDefault(D) && !barsDefault([{ a: 'codex' }]) && !barsDefault([{ a: 'claude', c: '#ffffff' }]));
  const got = barList([
    { a: 'codex', on: false, c: '#FF7EB6' }, null, 'claude', { a: 'you' }, { a: 'nobody' },
    { a: 'codex', on: true }, { a: 'claude', on: 0, c: 'pink' }, { a: 'dsh', c: '#12345' },
  ]);
  assert.deepEqual(got, [
    { a: 'codex', on: false, c: '#ff7eb6' }, { a: 'claude', on: true }, { a: 'dsh', on: true },
    { a: 'cursor', on: true }, { a: 'antigravity', on: true },
  ]);
});

test('横条：颜色、排序、灯效里画哪几段', () => {
  const bars = [{ a: 'codex', c: '#ff7eb6' }, { a: 'claude', on: false }];
  assert.equal(barColor(bars, 'codex'), '#ff7eb6');
  assert.equal(barColor(bars, 'claude'), AG.claude.c);
  assert.deepEqual(sortAgents(bars, ['dsh', 'claude', 'codex']), ['codex', 'claude', 'dsh']);
  const agents = ag('run', 'run', 'idle', 'wait'); // claude、codex、dsh、antigravity
  assert.deepEqual(litAgents(bars, agents, false).map(x => x.a), ['codex', 'dsh', 'antigravity']);
  // 关掉的 claude 在等你、出错时，横条里照样露出来
  const waiting = ag('wait', 'idle');
  assert.deepEqual(litAgents(bars, waiting, true).map(x => x.a), ['codex', 'claude']);
  assert.deepEqual(litAgents(bars, ag('error'), true).map(x => x.a), ['claude']);
  assert.deepEqual(barSegs(info({ agents: ag('run', 'idle') }), bars).map(x => x.a), ['codex']);
  // 两侧的圆点按横条的顺序排，关掉的也照画
  assert.deepEqual(earPlan(info({ running: ['claude', 'dsh', 'codex'] }), 'full', 32, false, bars).pips, ['codex', 'claude', 'dsh']);
});

test('横条：分段横条、流光照横条的设置，关掉的 agent 有事等你时红色照样在', () => {
  const bars = [{ a: 'codex', c: '#ff7eb6' }, { a: 'claude', on: false }];
  // 只有关掉的 claude 在干活：流光不亮（active），一直亮时只剩 codex 一圈暗的
  const onlyHidden = info({ agents: ag('run', 'idle') });
  assert.equal(ringPlan(onlyHidden, 'active', false, bars), null);
  assert.deepEqual(ringPlan(onlyHidden, 'always', false, bars).colors[0], '#ff7eb6');
  assert.equal(barsVisible(onlyHidden, 'active', bars), false);
  // 关掉的 claude 在等你：红色、流得快；横条里它那段露出来
  const hiddenWait = info({ agents: ag('wait', 'run') });
  const r = ringPlan(hiddenWait, 'active', false, bars);
  assert.deepEqual(r.colors, ['#ff7eb6', URGENT]);
  assert.ok(r.fast && r.moving);
  assert.ok(barsVisible(info({ agents: ag('wait', 'idle') }), 'active', bars));
  // 全都关掉：横条不画；队列里有事等你时流光还是红的
  const none = ['claude', 'codex', 'cursor', 'dsh', 'antigravity'].map(a => ({ a, on: false }));
  assert.equal(barsVisible(info({ agents: ag('idle', 'idle') }), 'always', none), false);
  assert.equal(ringPlan(info({ agents: ag('idle') }), 'always', false, none), null);
  assert.equal(ringPlan(info({ agents: ag('idle'), waiting: 1 }), 'active', false, none).colors[0], URGENT);
  // 没写横条（undefined）就是原来的样子
  assert.deepEqual(ringPlan(info({ agents: ag('run', 'run') }), 'active').colors, [AG.claude.c, AG.codex.c]);
});

test('横条：与原生刘海共用设置文件用例', () => {
  const cases = JSON.parse(readFileSync(new URL('../../tests/fixtures/notch-bars-cases.json', import.meta.url)));
  assert.ok(cases.length >= 2);
  for (const { name, input, expected } of cases) {
    assert.deepEqual(barsToWire(barsFromWire(input)), expected, name);
  }
});

test('横条：设置文件里 DeepSeek 叫 deepseek；写回去时和默认一样就删掉这一项', () => {
  assert.deepEqual(barsFromWire([{ a: 'deepseek', on: false }]).slice(0, 2), [{ a: 'dsh', on: false }, { a: 'claude', on: true }]);
  assert.deepEqual(barsFromWire('坏的'), barList([]));
  assert.equal(barsToWire([]), null);
  assert.equal(barsToWire(barList([])), null);
  assert.deepEqual(barsToWire([{ a: 'dsh', on: false }, { a: 'claude', c: '#FF0000' }]), [
    { a: 'deepseek', on: false }, { a: 'claude', on: true, c: '#ff0000' }, { a: 'codex', on: true }, { a: 'cursor', on: true }, { a: 'antigravity', on: true },
  ]);
});

test('悬停总览：谁发起、派给了谁（和原生刘海共用 tests/fixtures/overview-cases.json）', () => {
  const { cases } = JSON.parse(readFileSync(new URL('../../tests/fixtures/overview-cases.json', import.meta.url), 'utf8'));
  assert.ok(cases.length >= 10);
  for (const c of cases) assert.deepEqual(overviewRows({ S: c.sessions.map(s => ({ agent: 'codex', dev: 'mac', ...s })), T: c.tasks }).map(r => [r.s.id, r.depth, r.by?.id || '', r.sent, r.last, r.rails.map(x => x.depth)]), c.rows, c.name);
  // 网页里标成“回信”的记录没有 reply_to 也不算
  const S = ['a', 'b'].map(id => ({ id, agent: 'codex', dev: 'mac', state: 'run' }));
  assert.deepEqual(overviewRows({ S, T: [{ id: '1', from: 'a', to: 'b', kind: '回信', state: 'home' }] }).map(r => r.depth), [0, 0]);
});
