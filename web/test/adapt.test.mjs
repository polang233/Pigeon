// 应用模式的适配层：接口给的数据（docs/CONTRACT.md）→ 界面的状态；纸条合并；规则命中次数；设置的读、改、写
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLive, mergeNote, mergeRun, ruleHits, rulesToWire, rulesFromWire, keyFromWire, keyToWire, rules2Of, dispatchBody, canMove, sendResult } from '../src/backend/adapt.js';
import { locale } from '../src/i18n.js';
import { pagesOf } from '../src/core/pages.js';
import { settingsWriter, diff } from '../src/backend/settings.js';
import { targets, promptText } from '../src/core/route.js';
import { leadOptions, canLead } from '../src/core/names.js';

const NOW = Date.parse('2026-11-14T10:00:00+08:00');
const R = 'remote-control:env_x1';
const ME = { loft: 'local', agent: 'claude', session: 'cl-1' };
function raw() {
  return {
    lofts: { version: 1, updated: NOW, lofts: [
      { id: 'local', name: '这台 Mac', online: true, sessions: [
        { id: 'cl-1', agent: 'claude', title: '', cwd: '/Users/demo/Code/pigeon', updated: NOW, state: 'run', activity: 'delegating', model: 'claude-opus-5-5', effort: 'high' },
        { id: 'cl-1:tu', agent: 'claude', title: '子代理', parent: 'cl-1', state: 'run', activity: 'reading' },
        { id: 'th-r', agent: 'codex', title: '中继', relay: true },
        { id: 'th-x', agent: 'codex', title: '没父对话', parent: 'gone', state: 'done' },
      ] },
      { id: R, name: 'STUDIO-WIN', online: false, sessions: [{ id: 'th-w', agent: 'codex', title: '构建', cwd: 'D:\\Code', state: 'error', error: '进程退出' }] },
      { id: 'remote-control:env_hidden', name: 'OLD-PC', online: true, sessions: [{ id: 'th-h', agent: 'codex', title: '旧的' }] },
    ] },
    detect: { claude: { installed: true }, codex: { installed: true }, cursor: { installed: true }, deepseek: { installed: false } },
    settings: {
      lead: { kind: 'agent', agent: 'claude', loft: 'local' }, paused: { all: false, lofts: { [R]: true } },
      devices: { names: { [R]: '书房<b>' }, hidden: ['remote-control:env_hidden'], off: { local: ['codex'] }, models: { [`codex@${R}`]: { model: 'gpt-6.1-sol', effort: 'high' } } },
      dispatch: { rules: [{ id: 'r1', when: '生图', kw: '图 画', to: 'codex@local', fb: '', ask: false, on: true }, { id: 'r2', when: '批量', kw: '批量', to: 'deepseek@local', fb: `codex@${R}`, ask: true }] },
      quota: { low: 30, show: 'always' }, secrets: { mode: 'mask' }, perch: { notch: false }, post: { confirmRemote: false, crossTimeoutSec: 120, maxHops: 7 },
    },
    notes: [
      { band: 'b-1', kind: 'send', state: 'home', from: ME, to: { loft: 'local', agent: 'codex', session: 'th-r' }, preview: '画个图标', answer_preview: '好了', created: NOW - 60e3, updated: NOW - 30e3,
        why: { kind: 'rule', rule: 'r1' }, ctx: { tokens: 1200, window: 400000, files: ['a.js'] } },
      { band: 'b-2', kind: 'new', state: 'asking', from: { loft: 'local', agent: 'you', session: '' }, to: { loft: R, loft_name: 'STUDIO-WIN', agent: 'codex', session: '' }, preview: '跑测试', created: NOW - 10e3, updated: NOW - 10e3,
        why: { kind: 'override', rule: 'r1', suggested: { agent: 'deepseek', loft: 'local' }, reason: '那台有环境' } },
      { band: 'b-3', kind: 'send', state: 'refused', reason: 'timeout', retryable: true, from: ME, to: { loft: 'remote-control:env_new', loft_name: 'NEW-PC', agent: 'codex', session: 'th-n' }, preview: '装 Node', created: NOW - 3600e3, updated: NOW - 3500e3 },
      { band: 'b-4', kind: 'send', state: 'flying', from: ME, to: { loft: 'local', agent: 'codex', session: 'th-r' }, preview: '很久以前的', created: NOW - 5 * 3600e3, updated: NOW - 3 * 3600e3 },
      { band: 'b-5', kind: 'send', state: 'home', from: ME, to: { loft: 'remote-control:env_hidden', agent: 'codex', session: 'th-h' }, preview: '在被移除的设备上', created: NOW - 1000, updated: NOW - 500 },
      { band: 'b-6', kind: 'send', state: 'home', from: ME, to: { loft: 'local', agent: 'codex', session: 'th-r' }, preview: '上周的', created: NOW - 9 * 86400e3, updated: NOW - 9 * 86400e3, why: { kind: 'rule', rule: 'r1' } },
    ],
    runs: [],
    queue: [{ id: 'q1', kind: 'cross', band: 'b-2', from: { loft: 'local', agent: 'you', session: '' }, to: { loft: R, agent: 'codex', session: '' }, preview: '跑测试', created: NOW - 10e3, deadline: NOW + 80e3, secrets: ['npm token'], text: '跑测试 npm_xxx', chars: 12, files: [] }],
    codexModels: [{ slug: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: ['minimal', 'low', 'medium', 'high'] }],
    mpModels: [{ id: 'group/smart', context_window: 200000 }, { id: 'codex/gpt-6.1-sol', context_window: 400000 }],
  };
}

test('设备：移除的不显示、改的名字去掉尖括号、离线、按路径猜系统；本机叫 local', () => {
  const st = mapLive(raw(), NOW);
  assert.equal(st.mode, 'live');
  assert.equal(st.home, 'local');
  assert.deepEqual(Object.keys(st.DEV).sort(), ['local', R, 'remote-control:env_new'].sort(), '纸条里提到的、列表里没有的设备补上');
  assert.equal(st.DEV[R].name, '书房b');
  assert.equal(st.DEV[R].def, 'STUDIO-WIN');
  assert.equal(st.DEV[R].online, false);
  assert.equal(st.DEV[R].os, 'win');
  assert.equal(st.DEV[R].link, 'codex');
  assert.deepEqual(st.HIDDEN, [{ id: 'remote-control:env_hidden', name: 'OLD-PC' }]);
  assert.ok(!st.T.some(t => t.id === 'b-5'), '移除的设备上的任务不显示');
});

test('每台接了哪些：本机 Claude Code 能发不能收，Codex 能收；Cursor 检测到了标还没接上；远程只有 Codex 入口', () => {
  const st = mapLive(raw(), NOW);
  assert.deepEqual(st.CONN.local.map(c => [c.a, c.out, c.inn, c.on, !!c.na]), [['claude', 'yes', 'nope', true, false], ['codex', 'nope', 'yes', false, false], ['cursor', 'nope', 'nope', false, true]]);
  assert.deepEqual(st.CONN[R].map(c => [c.a, c.role, c.how[0], c.model, c.think]), [['codex', 'gate', 'inapp', 'gpt-6.1-sol', 'high']]);
  assert.deepEqual(leadOptions(st), ['claude@local'], '只有本机 Claude Code 能当指挥');
  assert.ok(!canLead(st, 'codex', R));
  assert.deepEqual(targets(st), [`codex@${R}`, 'codex@remote-control:env_new'], '本机 Codex 关了；能交给的只剩远程 Codex');
});

test('对话：状态、在做什么、模型和思考强度、子对话；父对话不在的当普通对话；标题空的用目录名', () => {
  const st = mapLive(raw(), NOW), s = id => st.S.find(x => x.id === id);
  assert.equal(s('cl-1').title, 'pigeon');
  assert.equal(s('cl-1').activity, 'delegating');
  assert.equal(s('cl-1').think, 'high');
  assert.equal(s('cl-1:tu').parent, 'cl-1');
  assert.equal(s('th-x').parent, undefined);
  assert.equal(s('th-w').state, 'error');
  assert.equal(s('th-w').error, '进程退出');
  assert.equal(s('th-r').relay, true);
  assert.ok(!st.S.some(x => x.id === 'th-h'), '移除的设备上的对话不显示');
});

test('任务：状态、原因、为什么给它（deepseek → dsh）、上下文、回信、能不能重发；过期的算没回音；你派的发件人是 you', () => {
  const st = mapLive(raw(), NOW), t = id => st.T.find(x => x.id === id);
  assert.deepEqual(st.T.map(x => x.id), ['b-2', 'b-1', 'b-3', 'b-4', 'b-6'], '从新到旧');
  assert.equal(t('b-1').state, 'home');
  assert.equal(t('b-1').reply, '好了');
  assert.deepEqual(t('b-1').ctx, { tokens: 1200, window: 400000, files: ['a.js'] });
  assert.equal(t('b-2').from, 'you');
  assert.equal(t('b-2').state, 'asking');
  assert.equal(t('b-2').kind, '新开对话');
  assert.deepEqual(t('b-2').why, { kind: 'override', rule: 'r1', suggested: { agent: 'dsh', dev: 'local' }, reason: '那台有环境' });
  assert.equal(t('b-2').body, '跑测试 npm_xxx', '等你确认的原文来自队列');
  const to = st.S.find(x => x.id === t('b-2').to);
  assert.equal(to.dev, R); assert.ok(to.stub, '还没建好的对话补一个占位的');
  assert.equal(t('b-3').reason, 'timeout');
  assert.equal(t('b-3').retryable, true);
  assert.equal(t('b-4').state, 'lost'); assert.equal(t('b-4').stale, true);
});

test('等你的一队：from、to 换成界面的样子；你发的 session 是空的', () => {
  const st = mapLive(raw(), NOW), [q] = st.Q;
  assert.deepEqual(q.from, { dev: 'local', agent: 'you', session: '' });
  assert.deepEqual(q.to, { dev: R, agent: 'codex', session: '' });
  assert.deepEqual(q.secrets, ['npm token']);
  assert.equal(q.deadline, NOW + 80e3);
});

test('设置：指挥、暂停、阈值、额度显示、查密钥、刘海、协作的规矩、模型、magpie 路由组', () => {
  const st = mapLive(raw(), NOW);
  assert.deepEqual(st.lead, { kind: 'agent', agent: 'claude', dev: 'local' });
  assert.deepEqual(st.paused, { all: false, dev: { [R]: true } });
  assert.equal(st.LOW, 30);
  // 刘海的灯效、两侧、外形没写过：用默认
  const { bars, ...rest } = st.settings;
  assert.deepEqual(rest, { lang: 'system', notch: 'off', quota: 'always', secrets: 'mask', crossTimeoutSec: 120, light: 'bars', lightWhen: 'always', ears: 'full', shape: 'auto' });
  // 横条没写过：五个 agent 默认顺序、全开、默认色
  assert.deepEqual(bars.map(x => [x.a, x.on, x.c]), [['claude', true, undefined], ['codex', true, undefined], ['cursor', true, undefined], ['dsh', true, undefined], ['antigravity', true, undefined]]);
  // 写过：deepseek 换成 dsh，坏的颜色当没写，没写到的接在后面
  const withBars = mapLive({ ...raw(), settings: { ...raw().settings, perch: { bars: [{ a: 'deepseek', on: false, c: '#6F8BFF' }, { a: 'codex', c: 'green' }, { a: 'claude', on: false }] } } }, NOW).settings.bars;
  assert.deepEqual(withBars, [{ a: 'dsh', on: false, c: '#6f8bff' }, { a: 'codex', on: true }, { a: 'claude', on: false }, { a: 'cursor', on: true }, { a: 'antigravity', on: true }]);
  const r2 = Object.fromEntries(st.RULES2.map(r => [r.id, r.kind === 'sw' ? r.on : r.v]));
  assert.deepEqual(r2, { cross: false, xto: 120, relay: true, split: true, hops: 7, wait: 10 });
  assert.ok(st.RULES2.find(r => r.id === 'hops').opts.includes(7), '设置里的值不在下拉里也要列出来');
  assert.deepEqual(st.MODELS.codex, [['gpt-6.1-sol', 'low medium high', 'GPT-6.1 Sol']], '思考强度只留界面认得的几档');
  assert.deepEqual(st.MAGPIE.groups.map(g => g[0]), ['group/smart']);
  assert.equal(st.CTXW['codex/gpt-6.1-sol'], 400000);
  assert.deepEqual(mapLive({ ...raw(), settings: { lead: { kind: 'you' } } }, NOW).lead, { kind: 'you' });
});

test('规则：deepseek ↔ dsh 换过来再换回去不变；命中次数只算近 7 天，没照做的另算', () => {
  const st = mapLive(raw(), NOW);
  assert.deepEqual(st.RULES.map(r => [r.id, r.to, r.fb, r.ask, r.on, r.n, r.over]), [['r1', 'codex@local', '', false, true, 2, 1], ['r2', 'dsh@local', `codex@${R}`, true, true, 0, 0]]);
  assert.deepEqual(rulesToWire(st.RULES), raw().settings.dispatch.rules.map(r => ({ ...r, on: r.on !== false, mode: 'suggest' })));
  // 照做：mode 是 must 的读成 must，写回去还是 must
  const m = rulesFromWire([{ id: 'm', to: 'codex@local', mode: 'must' }, { id: 's', to: 'codex@local', mode: '乱写' }]);
  assert.deepEqual(m.map(r => r.must), [true, false]);
  assert.deepEqual(rulesToWire(m).map(r => r.mode), ['must', 'suggest']);
  assert.deepEqual(ruleHits(raw().notes, NOW), { r1: { n: 2, over: 1 } });
  assert.equal(keyFromWire('deepseek@remote-control:env_a:b'), 'dsh@remote-control:env_a:b');
  assert.equal(keyToWire('dsh@local'), 'deepseek@local');
  assert.deepEqual(rulesFromWire([{ id: 'x' }, null, { when: '没 id' }]).map(r => r.id), ['x']);
});

test('写进指挥提示的原文和 PUT /api/dispatch 的请求体；指挥是你时原文是空串', () => {
  const st = { ...mapLive(raw(), NOW), SUB: { 'codex@local': { left: 16 }, 'dsh@local': { none: true } } };
  // 这份数据里两条规则交给的那家都不在（本机没接 Codex、DeepSeek 还没接上）：没有能交出去的规则，就不往提示里写
  assert.equal(promptText(st), '');
  st.RULES[0].to = `codex@${R}`;
  const b = dispatchBody(promptText(st), st, targets(st));
  assert.match(b.text, /^派活建议/);
  assert.match(b.text, /生图 → /);
  assert.deepEqual(b.quota, { 'codex@local': 16 });
  assert.deepEqual(b.alive, [`codex@${R}`, 'codex@remote-control:env_new']);
  assert.equal(b.low, 30);
  const you = { ...st, lead: { kind: 'you' } };
  assert.equal(dispatchBody(promptText(you), you, []).text, '');
});

test('纸条合并：已经回信的不会回到路上；暂停只叠在排队上；预览只在第一条里带', () => {
  let n = mergeNote(null, { band: 'b-1', state: 'queued', paused: true, preview: '第一条', from: ME, to: { loft: 'local', agent: 'codex' }, ts: 1 }, 1);
  assert.equal(n.paused, true);
  n = mergeNote(n, { band: 'b-1', state: 'flying', ts: 2 }, 2);
  assert.equal(n.paused, undefined);
  n = mergeNote(n, { band: 'b-1', state: 'home', answer_preview: '好', ts: 3 }, 3);
  n = mergeNote(n, { band: 'b-1', state: 'flying', ts: 4 }, 4);
  assert.equal(n.state, 'home');
  assert.equal(n.preview, '第一条');
  assert.equal(n.answer_preview, '好');
});

test('纸条合并：状态只往前走（可以跳过中间几步），到了头不再动，只有 lost 能补成 home；比手上旧的不要', () => {
  let n = mergeNote(null, { band: 'b-9', state: 'asking', from: ME, to: { loft: 'local', agent: 'codex' }, updated: 10 }, 10);
  n = mergeNote(n, { band: 'b-9', state: 'delivered', progress: '在改', updated: 30 }, 30);
  assert.equal(n.state, 'delivered', '断线时错过了 queued、flying，照样往前走');
  assert.equal(mergeNote(n, { band: 'b-9', state: 'flying', updated: 20 }, 20), n, '旧快照里的 flying 不要');
  assert.equal(mergeNote(n, { band: 'b-9', state: 'flying', updated: 40 }, 40).state, 'delivered', '新的也不能往回走');
  assert.equal(mergeNote(n, { band: 'b-9', progress: '旧的', updated: 20 }, 20).progress, '在改', '旧的不带状态的也不要');
  assert.equal(mergeNote(n, { band: 'b-9', progress: '新的', updated: 35 }, 35).progress, '新的');
  const home = mergeNote(n, { band: 'b-9', state: 'home', answer_preview: '好了', updated: 50 }, 50);
  const back = mergeNote(home, { band: 'b-9', state: 'lost', error: '没回音', updated: 60 }, 60);
  assert.equal(back.state, 'home'); assert.equal(back.error, ''); assert.equal(back.updated, 50);
  const lost = mergeNote(n, { band: 'b-9', state: 'lost', updated: 50 }, 50);
  assert.equal(mergeNote(lost, { band: 'b-9', state: 'home', answer_preview: '补取到了', updated: 70 }, 70).state, 'home');
  assert.equal(mergeNote(lost, { band: 'b-9', state: 'refused', updated: 70 }, 70).state, 'lost');
  assert.ok(canMove('asking', 'refused') && canMove('asking', 'queued') && canMove('queued', 'flying'));
  assert.ok(!canMove('refused', 'home') && !canMove('home', 'lost') && !canMove('delivered', 'queued'));
});

test('派活的结果：等你确认、暂停中排着、发出了、连不上、对方不在了、别的没发出', () => {
  assert.equal(sendResult({ ok: true, band: 'b-1', state: 'asking' }), 'asking');
  assert.equal(sendResult({ ok: true, band: 'b-1', state: 'queued', paused: true }), 'paused');
  assert.equal(sendResult({ ok: true, band: 'b-1', state: 'flying' }), 'flying');
  assert.equal(sendResult({ ok: true, band: 'b-1' }), 'sent');
  assert.equal(sendResult({ ok: false, state: 'refused', reason: 'offline', error: '连不上' }), 'offline');
  assert.equal(sendResult({ ok: false, state: 'refused', reason: 'no_target' }), 'no_target');
  assert.equal(sendResult({ ok: false, state: 'refused', reason: 'blocked' }), 'failed');
  assert.equal(sendResult({ ok: false, error: '没有要发的内容' }), 'failed');
  // 2xx 但不是 JSON（api() 回 null）、或者回的不是对象：不知道发没发出，不当成交出去了，也不当没发出（免得叫人重发）
  for (const v of [null, undefined, 'ok', 1, []]) assert.equal(sendResult(v), 'unknown', JSON.stringify(v));
});

test('纸条合并：比手上旧的快照把 lost 补成 home，错误和原因清掉，回信预览拿它的', () => {
  let n = mergeNote(null, { band: 'b-7', state: 'flying', from: ME, to: { loft: 'win', agent: 'codex' }, updated: 10 }, 10);
  n = mergeNote(n, { band: 'b-7', state: 'lost', error: '没回音', reason: 'timeout', updated: 60 }, 60);
  assert.equal(n.error, '没回音');
  const h = mergeNote(n, { band: 'b-7', state: 'home', answer_preview: '做完了', error: '', updated: 40 }, 40);
  assert.equal(h.state, 'home');
  assert.equal(h.error, '');
  assert.equal(h.reason, undefined);
  assert.equal(h.answer_preview, '做完了');
  assert.equal(h.updated, 60, '时间还是手上新的');
  // 别的往前走（旧快照）还是只补空的错误
  const d = mergeNote(mergeNote(null, { band: 'b-8', state: 'flying', error: '先前的', updated: 30 }, 30), { band: 'b-8', state: 'delivered', error: '旧的', updated: 20 }, 20);
  assert.equal(d.state, 'delivered'); assert.equal(d.error, '先前的');
});

test('还不知道装了哪些（detect 是 null）：本机一个都不列，不当成全都装了', () => {
  const st = mapLive({ ...raw(), detect: null }, NOW);
  assert.deepEqual(st.CONN.local, []);
  assert.deepEqual(st.lead, { kind: 'you' }, '指挥 Claude Code 也没检测到，先当你自己是指挥');
  assert.deepEqual(st.CONN[R].map(c => c.a), ['codex'], '远程照旧');
});

test('设置里的指挥不对（那台隐藏了、不在了、没接这个 agent、不认识的 agent）：退回你自己当指挥，指挥台照样画得出来', () => {
  for (const lead of [{ kind: 'agent', agent: 'codex', loft: 'remote-control:env_hidden' }, { kind: 'agent', agent: 'codex', loft: 'gone' }, { kind: 'agent', agent: 'claude', loft: R }, { kind: 'agent', agent: 'gemini', loft: 'local' }]) {
    const r = raw(); r.settings.lead = lead;
    const st = mapLive(r, NOW);
    assert.deepEqual(st.lead, { kind: 'you' }, JSON.stringify(lead));
    assert.doesNotThrow(() => pagesOf({ ...st, ui: { open: {} } }));
  }
  const ok = raw(); ok.settings.lead = { kind: 'agent', agent: 'codex', loft: R };
  assert.deepEqual(mapLive(ok, NOW).lead, { kind: 'agent', agent: 'codex', dev: R });
  // 指挥台自己也挡一下：状态里的指挥那台不在了
  const st = mapLive(raw(), NOW);
  const ps = pagesOf({ ...st, lead: { kind: 'agent', agent: 'codex', dev: 'gone' }, ui: { open: {} } });
  assert.equal(ps[0].center.kind, 'you');
});

test('pigeon run 的活也记成任务：在跑、做完、出错', () => {
  let r = mergeRun(null, { phase: 'start', task_id: 'pg-1', title: '补 aria-label', kind: 'code', session_id: 'cl-1', ts: NOW - 5000 }, NOW - 5000);
  const st1 = mapLive({ ...raw(), runs: [r] }, NOW), t1 = st1.T.find(t => t.id === 'pg-1');
  assert.equal(t1.state, 'flying'); assert.equal(t1.from, 'cl-1'); assert.equal(t1.via, 'run');
  assert.equal(st1.S.find(s => s.id === t1.to).state, 'run');
  r = mergeRun(r, { phase: 'end', task_id: 'pg-1', status: 'failed', summary: '测试没过' }, NOW - 1000);
  const t2 = mapLive({ ...raw(), runs: [r] }, NOW).T.find(t => t.id === 'pg-1');
  assert.equal(t2.state, 'failed'); assert.equal(t2.reply, '测试没过');
});

test('pigeon run 的产出：end 带 files/outputs/copied/raw/out_dir，复制到项目后补报的 files 只换产出', () => {
  const box = '/d/outputs/pg-2', proj = '/p/.local/generated';
  let r = mergeRun(null, { phase: 'start', task_id: 'pg-2', title: '画图标', kind: 'image', ts: NOW - 9000 }, NOW - 9000);
  assert.deepEqual([r.files, r.outputs, r.copied, r.raw, r.out_dir], [[], [], [], [], '']);
  r = mergeRun(r, { phase: 'end', task_id: 'pg-2', status: 'done', summary: '好了', files: [`${box}/a.png`], outputs: [`${box}/a.png`], copied: [], raw: [`${box}/raw/x.png`, 3], out_dir: box }, NOW - 5000);
  assert.deepEqual(r.raw, [`${box}/raw/x.png`], '不是字符串的丢掉');
  let t = mapLive({ ...raw(), runs: [r] }, NOW).T.find(x => x.id === 'pg-2');
  assert.deepEqual(t.out, { files: [`${box}/a.png`], outputs: [`${box}/a.png`], copied: [], raw: [`${box}/raw/x.png`], dir: box });
  assert.deepEqual(t.files, [`${box}/a.png`], '旧的 files 照旧带着');
  r = mergeRun(r, { phase: 'files', task_id: 'pg-2', files: [`${proj}/a.png`], copied: [`${proj}/a.png`] }, NOW - 1000);
  t = mapLive({ ...raw(), runs: [r] }, NOW).T.find(x => x.id === 'pg-2');
  assert.deepEqual([t.out.files, t.out.copied, t.out.outputs, t.out.dir], [[`${proj}/a.png`], [`${proj}/a.png`], [`${box}/a.png`], box]);
  assert.equal(t.state, 'home', 'files 不改状态');
  assert.equal(mergeRun(null, { phase: 'files', task_id: 'pg-x', files: [] }), null, '没见过的那件不凭空建');
});

test('协作的规矩：没写的用默认（都开、90 秒、10 次、10 分钟）', () => {
  assert.deepEqual(rules2Of({}).map(r => [r.id, r.kind === 'sw' ? r.on : r.v]), [['cross', true], ['xto', 90], ['relay', true], ['split', true], ['hops', 10], ['wait', 10]]);
});

/* ---------- 设置的读、改、写 ---------- */
function fakeApi(initial) {
  let saved = structuredClone(initial); const calls = [];
  const api = async (path, { method = 'GET', body } = {}) => {
    calls.push([method, path, body && structuredClone(body)]);
    if (method === 'GET') return structuredClone(saved);
    if (fakeApi.fail) throw new Error(fakeApi.fail);
    // 和应用一样合并：对象逐层合并，null 删掉，其余整个换
    const merge = (base, patch) => { for (const [k, v] of Object.entries(patch)) { if (v === null) delete base[k]; else if (v && typeof v === 'object' && !Array.isArray(v)) merge((base[k] = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? base[k] : {}), v); else base[k] = v; } };
    if (method === 'PATCH') merge(saved, structuredClone(body)); else saved = structuredClone(body);
    return structuredClone(saved);
  };
  return { api, calls, get saved() { return saved; } };
}

test('存设置：先读完整设置再改，别的模块的字段、不认识的字段原样留着', async () => {
  const f = fakeApi({ version: 1, codex: { model: 'x', future: 1 }, mystery: { keep: [1, 2] }, devices: { names: { a: '甲' }, extra: true } });
  const w = settingsWriter(f.api);
  const out = await w.update(s => { (s.devices.names ??= {}).b = '乙'; });
  assert.deepEqual(out, { version: 1, codex: { model: 'x', future: 1 }, mystery: { keep: [1, 2] }, devices: { names: { a: '甲', b: '乙' }, extra: true } });
  assert.deepEqual(f.calls.map(c => c[0]), ['GET', 'PATCH']);
  assert.deepEqual(f.calls[1][2], { devices: { names: { b: '乙' } } }, '只把改了的那一处交给应用');
});

test('存设置：同时到的几次改动合成一次写；后来的在前面的结果上改', async () => {
  const f = fakeApi({ quota: { low: 20 }, other: 'x' });
  const w = settingsWriter(f.api);
  const a = w.update(s => { s.quota.low = 30; }), b = w.update(s => { s.quota.show = 'always'; });
  await Promise.all([a, b]);
  assert.deepEqual(f.saved, { quota: { low: 30, show: 'always' }, other: 'x' });
  assert.equal(f.calls.filter(c => c[0] === 'PATCH').length, 1);
  await w.update(s => { s.lead = { kind: 'you' }; });
  assert.deepEqual(f.saved, { quota: { low: 30, show: 'always' }, other: 'x', lead: { kind: 'you' } });
});

test('存设置：只交改动，所以读和写之间别处改的设置不会被盖掉；没改就不写', async () => {
  const f = fakeApi({ quota: { low: 20 }, paused: { all: false, lofts: {} } });
  const w = settingsWriter(async (path, opt = {}) => {
    const out = await f.api(path, opt);
    // 页面读完之后、写之前，你在刘海上点了全部暂停
    if (!opt.method) await f.api('/api/settings', { method: 'PATCH', body: { paused: { all: true } } });
    return out;
  });
  await w.update(s => { s.quota.low = 30; });
  assert.deepEqual(f.saved, { quota: { low: 30 }, paused: { all: true, lofts: {} } });
  const n = f.calls.length;
  await w.update(() => {});
  assert.equal(f.calls.length - n, 2, '没改动：只读了一次（加上测试里插的那一次），不写');
  assert.deepEqual(diff({ a: 1, b: { c: [1, 2], d: 'x' }, gone: true }, { a: 1, b: { c: [1, 3], d: 'x' }, e: {} }), { b: { c: [1, 3] }, gone: null, e: {} });
  assert.equal(diff({ a: { b: 1 } }, { a: { b: 1 } }), undefined);
});

test('存设置：应用回错时这次的 Promise 被拒绝，下一次照常写', async () => {
  const f = fakeApi({ a: 1 });
  const w = settingsWriter(f.api);
  fakeApi.fail = '磁盘满了';
  await assert.rejects(w.update(s => { s.a = 2; }), /磁盘满了/);
  fakeApi.fail = '';
  await w.update(s => { s.b = 3; });
  assert.deepEqual(f.saved, { a: 1, b: 3 });
});

test('自己填的模型名：按“agent@设备”记，deepseek 换成 dsh；列表里没有的模型几档思考强度都列出来', async () => {
  const { levelsOf, customModelsOf, ALL_LEVELS } = await import('../src/core/names.js');
  const st = mapLive({ ...raw(), settings: { devices: { customModels: { 'codex@remote-control:env_x': ['local/qwen3', ' ', 'my-model'], 'deepseek@local': ['ds-x'], bad: ['y'], 'codex@local': 'nope' } } } }, NOW);
  assert.deepEqual(st.CUSTOMM, { 'codex@remote-control:env_x': ['local/qwen3', 'my-model'], 'dsh@local': ['ds-x'] });
  assert.deepEqual(customModelsOf(st, 'codex', 'remote-control:env_x'), ['local/qwen3', 'my-model']);
  assert.deepEqual(customModelsOf(st, 'codex', 'local'), []);
  assert.deepEqual(levelsOf(st, 'codex', 'local/qwen3'), ALL_LEVELS);
  assert.ok(ALL_LEVELS.includes('max') && ALL_LEVELS.includes('ultra'));
  assert.deepEqual(levelsOf(st, 'codex', ''), [], '没指定模型就不分档');
  assert.deepEqual(levelsOf(st, 'codex', 'group/smart'), [], 'magpie 的路由组由它决定');
});

test('中继站操作完成后的提示', async () => {
  const { relayMsg } = await import('../src/backend/live.js');
  assert.equal(relayMsg('use', { title: '中转用' }, ''), '共用的中继站换成「中转用」');
  assert.equal(relayMsg('use', { title: '给 Windows' }, 'h'), '这台中继站换成「给 Windows」');
  assert.equal(relayMsg('use', { ok: true }, 'h'), '这台跟着共用的中继站');
  assert.equal(relayMsg('delete', {}), '删掉了');
});

test('默认规则：第一次只加三条关键的；旧的生图开关关着时那条也关着；已有同类的不重复加；加过一次不再加', async () => {
  const { seedRules, SEED_VERSION } = await import('../src/backend/adapt.js');
  let s = { codex: { preferForImages: false }, dispatch: { rules: [{ id: 'mine', when: '', kw: '', to: 'codex@local' }] } };
  assert.equal(seedRules(s), true);
  assert.deepEqual(s.dispatch.rules.map(r => [r.id, r.to, r.fb, r.mode, r.on]), [['mine', 'codex@local', undefined, undefined, undefined],
    ['seed-image', 'codex@local', '', 'must', false], ['seed-audio-make', 'antigravity@local', '', 'must', true], ['seed-review', 'deepseek@local', '', 'suggest', true]]);
  assert.equal(s.dispatch.seeded, SEED_VERSION);
  assert.equal(seedRules(s), false, '加过一次不再加');
  s = { dispatch: { rules: [{ id: 'r1', when: '生图、改图', kw: '图 画', to: 'codex@local' }, { id: 'r2', when: '代码审查', kw: 'review', to: 'codex@local' }] } };
  seedRules(s);
  assert.deepEqual(s.dispatch.rules.map(r => r.id), ['r1', 'r2', 'seed-audio-make']);
  s = {}; seedRules(s);
  assert.equal(s.dispatch.rules[0].on, true, '没写过开关的当成开着');
});

test('默认规则：以前加过的不管哪一版，规则原样留着，删掉的也不回来', async () => {
  const { seedRules } = await import('../src/backend/adapt.js');
  for (const seeded of [1, 2]) {
    const rules = [{ id: 'seed-quick', when: '简单、要快的小活', kw: '小改', to: 'deepseek@local', on: false }];
    const s = { dispatch: { seeded, rules: structuredClone(rules) } };
    assert.equal(seedRules(s), false);
    assert.deepEqual(s.dispatch, { seeded, rules });
  }
});

test('Antigravity 的模型：从应用给的列表来，系列 + 几档思考强度；不是 New 的标签写在名字后面', async () => {
  const { agyModelsOf } = await import('../src/backend/adapt.js');
  const { levelsOf } = await import('../src/core/names.js');
  const am = { antigravity: { models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high', 'xhigh', '怪的'], tag: 'New' }, { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low'], tag: 'Leaving Soon' }, { id: 'orch', name: 'Orchestrator', efforts: [] }, { name: '没 id' }] } };
  assert.deepEqual(agyModelsOf(am), [['gemini-4-neon', 'low high xhigh', 'Gemini 4 Neon'], ['gemini-4-argon', 'low', 'Gemini 4 Argon（Leaving Soon）'], ['orch', '', 'Orchestrator']]);
  assert.deepEqual(agyModelsOf(null), []);
  const st = mapLive({ ...raw(), agentModels: am }, NOW);
  assert.deepEqual(levelsOf(st, 'antigravity', 'gemini-4-neon'), ['low', 'high', 'xhigh']);
  assert.deepEqual(levelsOf(st, 'antigravity', 'orch'), [], '不分档的');
});

test('默认规则关键词不误伤普通句子，仍能命中真实意图', async () => {
  const { defaultRules, rulesFromWire } = await import('../src/backend/adapt.js');
  const { suggest } = await import('../src/core/route.js');
  const rules = rulesFromWire(defaultRules({})).map((r, i) => ({ ...r, must: defaultRules({})[i].mode === 'must' }));
  const st = { home: 'local', DEV: { local: {} }, CONN: { local: [{ a: 'codex', on: true, inn: 'yes' }, { a: 'dsh', on: true, inn: 'yes' }, { a: 'antigravity', on: true, inn: 'yes' }] }, RULES: rules, RULES2: [], SUB: {}, LOW: 20, settings: {} };
  assert.equal(suggest(st, '帮我画流程图并简单解释一下').rule, '');
  assert.equal(suggest(st, '画一张登录页插图').rule, 'seed-image');
  assert.equal(suggest(st, '设计一个图标').rule, 'seed-image');
  assert.equal(suggest(st, '给按钮做个音效').rule, 'seed-audio-make');
  assert.equal(suggest(st, '这次改动再看一遍').rule, 'seed-review');
  for (const text of ['顺手改一下这个按钮', '把这个需求拆解成几步', '解释一下这段代码的设计', '解释一下这个函数']) assert.equal(suggest(st, text).rule, '', text);
});

test('统一 MCP 已接入时：codex、antigravity 双向可发可收，cursor 标为已接上且可当指挥', () => {
  const base = raw();
  base.detect.antigravity = { installed: true };
  base.mcp = {
    wrapper: '/tmp/pigeon-mcp',
    nodeOk: true,
    clients: {
      codex: { installed: true, configPath: '/tmp/codex.toml' },
      antigravity: { installed: true, configPath: '/tmp/agy.json' },
      cursor: { installed: true, configPath: '/tmp/cursor.json' },
    },
  };
  base.settings.devices.off = {};
  const st = mapLive(base, NOW);
  const cx = st.CONN.local.find(c => c.a === 'codex');
  const ag = st.CONN.local.find(c => c.a === 'antigravity');
  const cur = st.CONN.local.find(c => c.a === 'cursor');
  assert.equal(cx.out, 'yes');
  assert.ok(cx.how.includes('mcp'));
  assert.equal(ag.out, 'yes');
  assert.ok(ag.how.includes('mcp'));
  assert.equal(cur.out, 'yes');
  assert.equal(cur.na, undefined);
  assert.deepEqual(cur.how, ['mcp']);
  assert.ok(leadOptions(st).includes('codex@local'));
  assert.ok(leadOptions(st).includes('antigravity@local'));
  assert.ok(leadOptions(st).includes('cursor@local'));
});

test('纸条：比手上旧、但让状态往前走了的，只拿它的状态，别的字段不拿旧的盖', () => {
  const to = { loft: 'local', agent: 'codex', session: 'th-1' };
  let n = mergeNote(null, { band: 'b-1', state: 'delivered', from: { loft: 'local', agent: 'you' }, to, progress: '在改第二个文件', answer_preview: '', created: 100, updated: 200 });
  n = mergeNote(n, { band: 'b-1', state: 'home', to: { loft: 'local', agent: 'codex', session: 'th-old' }, progress: '旧的进度', answer_preview: '旧的回信', error: '旧的错', updated: 150 });
  assert.equal(n.state, 'home');
  assert.equal(n.to.session, 'th-1');
  assert.equal(n.progress, '在改第二个文件');
  assert.equal(n.answer_preview, '');
  assert.equal(n.updated, 200);
  assert.equal(n.error, '旧的错', '手上没有错误时补上');
  // 手上有错误的不盖；排队里暂停的状态跟着它走
  let q = mergeNote(null, { band: 'b-2', state: 'asking', error: '新的', updated: 300 });
  q = mergeNote(q, { band: 'b-2', state: 'queued', paused: true, error: '旧的', updated: 250 });
  assert.equal(q.state, 'queued'); assert.equal(q.paused, true); assert.equal(q.error, '新的');
  // 旧的、状态也没变的整条不要
  assert.equal(mergeNote(q, { band: 'b-2', state: 'queued', progress: 'x', updated: 100 }), q);
});

test('ALL_LEADS 与 leads 严格优先：格式不对时不退回旧 lead；不在线/隐藏/带 place 的指挥全保留在 ALL_LEADS', () => {
  // leads 存在但不是数组：不再退回旧的 lead
  const rBad = raw();
  rBad.settings.leads = 'broken';
  rBad.settings.lead = { kind: 'agent', agent: 'claude', loft: 'local' };
  const stBad = mapLive(rBad, NOW);
  assert.deepEqual(stBad.leads, []);
  assert.deepEqual(stBad.ALL_LEADS, []);
  assert.deepEqual(stBad.lead, { kind: 'you' });

  // leads 里有坏项、带 place、和隐藏/不在线设备上的指挥
  const rMix = raw();
  rMix.settings.leads = [
    'bad-item',
    null,
    { agent: 'claude', loft: 'local', place: 'desktop' },
    { agent: 'codex', dev: 'remote-control:env_hidden' },
    { agent: 'cursor', loft: 'gone-mac' },
  ];
  const stMix = mapLive(rMix, NOW);
  assert.equal(stMix.ALL_LEADS.length, 3);
  assert.deepEqual(stMix.ALL_LEADS[0], { agent: 'claude', dev: 'local', place: 'desktop', online: true });
  assert.deepEqual(stMix.ALL_LEADS[1], { agent: 'codex', dev: 'remote-control:env_hidden', online: false });
  assert.deepEqual(stMix.ALL_LEADS[2], { agent: 'cursor', dev: 'gone-mac', online: false });
});

test('任务快照与增量区分明确失败和未确认结果，保留重置时间', () => {
  const r = raw(), source = { ...r.notes[0], state: 'flying', retryable: true, updated: NOW };
  const failure = { code: 'quota', resetsAt: NOW + 60000 };
  const failed = mergeNote(source, { band: source.band, state: 'failed', failure: { ...failure, private: 'discard' }, updated: NOW + 1000 });
  const lost = { ...source, band: 'b-lost', state: 'lost', error: '原始说明' };
  r.notes = [failed, lost];
  const tasks = mapLive(r, NOW + 1000).T;
  const a = tasks.find(t => t.id === source.band), b = tasks.find(t => t.id === lost.band);
  assert.equal(a.state, 'failed');
  assert.deepEqual(a.failure, failure);
  const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'short' }).format(failure.resetsAt);
  assert.ok(a.error.includes(date), a.error);
  assert.equal(a.retryable, true);
  assert.equal(b.state, 'lost');
  assert.equal(b.failure, undefined);
  assert.equal(b.retryable, undefined);
});

test('网页保留未知失败诊断与超时的进度摘要', () => {
  const r = raw(), n = r.notes[0];
  r.notes = [{ ...n, state: 'failed', failure: { code: 'unknown' }, error: '接收方返回了不支持的结果。请查看日志。' }];
  r.runs = [{ id: 'pg-timeout', status: 'failed', failure: { code: 'timeout' }, summary: '执行超时。最后在做 npm run dev。', started: NOW - 1000, ended: NOW }];
  const st = mapLive(r, NOW);
  assert.match(st.T.find(t => t.id === n.band).error, /不支持的结果/);
  assert.match(st.T.find(t => t.id === 'pg-timeout').error, /npm run dev/);
});
