// 演示模式的全部示例数据都在这里，别的文件里不该有假数据。createMock() 每次返回一份新的，store 拿它当初始状态。
// 应用模式不用这个文件：backend/adapt.js 把应用接口的数据换成同样形状的对象。字段名照 docs/CONTRACT.md 的“新界面要的数据”。
// 本机的设备 id 是 home（这里叫 mac，应用里是 local），别处一律读 st.home，不写死。契约里的 loft 在界面里叫 dev，deepseek 叫 dsh。
// now 是“现在”，等你处理的一队按它算倒计时；测试里传一个固定的值。
// fresh 为真时是“全新安装、还有几步没做”（演示页加 ?fresh=1）：只有这台 Mac，只装了 Claude Code 和 Codex，还没有对话和任务，
// 连接检查里 Node 没装、插件没装、Codex 没登录。

import { t } from '../i18n.js';

// 示例里的字（对话标题、任务内容、回信……）也跟着界面语言走，取自词表的 sample.*；换语言时 main.js 用新语言再建一份，把没动过的字换掉
export function createMock(now = Date.now(), { fresh = false, workspace = false, example = false, guide = false } = {}) {
  const home = 'mac';

  // 设备。link：别的电脑是怎么连上的。codex = 用 Codex 应用自带的远程，ssh = 经 SSH，magpie = 经 magpie（两台都装 magpie，经它的 MCP 路由交给那台的 Pigeon 小助手）
  // name 是界面上显示的名字，用户可以自己改；host 是那台电脑自己的名字，改名不影响它；def 是没改名时用的名字；os 决定图标；online 连不连得上
  const DEV = {
    mac: { name: t('sample.dev.mac.name'), def: t('sample.dev.mac.name'), host: 'MacBook-Air', os: 'mac', link: 'local', online: true },
    win: { name: 'CHEN-Y9000P2023', def: 'CHEN-Y9000P2023', host: 'CHEN-Y9000P2023', os: 'win', link: 'codex', online: true },
  };
  // 每台设备接了哪些 agent、怎么接的。how 见 views/parts.js 的 HOW；role：gate 是远程设备上的入口，via 是经入口带起的；
  // out、inn 能不能发、能不能收：yes 能，part 部分能，nope 不能（不能发的不能当指挥）；model、think 是 Pigeon 派活时默认用的模型和思考强度
  const CONN = {
    mac: [
      { a: 'claude', how: ['plugin', 'hook'], out: 'yes', inn: 'part', on: true, model: 'Opus 5.5', think: 'high' },
      { a: 'codex', how: ['mcp', 'hook'], out: 'yes', inn: 'yes', on: true, model: 'GPT-6.2-Sol', think: 'medium' },
      { a: 'cursor', how: ['mcp'], out: 'yes', inn: 'nope', on: true, model: '', think: '' },
      { a: 'dsh', how: ['plugin', 'ui'], out: 'part', inn: 'part', on: true, model: 'DeepSeek V4 Pro', think: 'high' },
      { a: 'antigravity', how: ['agentapi', 'mcp'], out: 'yes', inn: 'yes', on: true, model: 'gemini-4-neon', think: 'high' },
    ],
    win: [
      { a: 'codex', role: 'gate', how: ['inapp'], out: 'nope', inn: 'yes', on: true, model: 'GPT-6.2-Sol', think: 'high' },
      { a: 'claude', role: 'via', how: ['viacodex'], out: 'nope', inn: 'part', on: true, model: 'Sonnet 5.5', think: 'medium' },
      { a: 'cursor', role: 'via', how: ['viacodex'], out: 'nope', inn: 'nope', on: true, model: '', think: '' },
    ],
  };
  // 指挥（契约里设置的 lead）：kind agent 时是哪台上的哪家，它最近一次派活的那个对话画在指挥台中心；kind you 是你自己在 Pigeon 里派活
  const lead = { kind: 'agent', agent: 'claude', dev: home };

  // 订阅剩多少。按“agent@设备”记，同一个 agent 在两台电脑上可能登的是不同的账号。
  // 这里是示例数字；用 tools/serve.py 打开时，本机这几家换成从 magpie 读到的（data/magpie.js）。字段见 core/quota.js
  const SUB = {
    'claude@mac': { plan: 'Claude Max', left: 62, win: t('sample.sub.win'), reset: t('sample.sub.reset'), more: t('sample.sub.more') },
    'codex@mac': { plan: 'ChatGPT Pro', left: 34, win: t('sample.sub.win'), reset: t('sample.sub.reset2'), more: t('sample.sub.more2') },
    'cursor@mac': { plan: 'Cursor Pro', left: 81, win: t('sample.sub.win2'), reset: t('sample.sub.reset3') },
    'codex@win': { plan: 'ChatGPT Plus', left: 16, win: t('sample.sub.win'), reset: t('sample.sub.reset4'), more: t('sample.sub.more3') },
  };
  // 新加的 agent 默认用什么模型、思考强度
  const DEF_MODEL = { claude: ['Sonnet 5.5', 'medium'], codex: ['GPT-6.2-Sol', 'medium'], cursor: ['Composer 2', ''], dsh: ['DeepSeek V4.1 Flash', 'low'], antigravity: ['gemini-4-neon', 'high'] };
  // 演示模型以本机客户端公布的名称和思考档位为准。新开对话和单次派活共用同一份 Codex 示例。
  const codexEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const CODEXM = ['GPT-6.2-Sol', 'GPT-6.2-Astra'].map(name => ({ slug: name.toLowerCase(), name, efforts: [...codexEfforts] }));
  const MODELS = {
    claude: [['Opus 5.5', 'low medium high xhigh'], ['Sonnet 5.5', 'low medium high xhigh'], ['Haiku 5.5', 'low medium high']],
    codex: CODEXM.map(m => [m.name, m.efforts.join(' ')]),
    cursor: [['Composer 2', ''], ['Sonnet 5.5', 'low medium high'], ['GPT-6.2-Sol', 'low medium high']],
    dsh: [['DeepSeek V4 Pro', 'low high'], ['DeepSeek V4.1 Flash', 'low high']],
    antigravity: [['gemini-4-neon', 'low medium high xhigh', 'Gemini 4 Neon'], ['gemini-4-hydrogen', 'low medium high xhigh', 'Gemini 4 Hydrogen'], ['gemini-4-carbon', 'low medium high', 'Gemini 4 Carbon'], ['claude-opus-5-5', 'low medium high', 'Claude Opus 5.5']],
  };

  // 对话。state 取 run、wait、idle、done、error（error 带一句 error）；activity 是在做什么，形象按它挑动作；
  // via 表示这个对话要经那台设备上的 Codex 带起；parent 是它从哪个对话拆出来的；cwd 是它的项目目录，频道按目录名把对话归成一个项目（子对话跟着父对话）
  const S = [
    { id: 's1', cwd: '/Users/demo/Code/pigeon', agent: 'claude', dev: 'mac', title: t('sample.s.s1.title'), state: 'run', activity: 'delegating', model: 'Opus 5.5', think: 'high', note: t('sample.s.s1.note') },
    { id: 's2', cwd: '/Users/demo/Code/pigeon', agent: 'codex', dev: 'mac', title: t('sample.s.s2.title'), state: 'run', activity: 'typing', model: 'GPT-6.2-Sol', think: 'medium', note: t('sample.s.s2.note') },
    { id: 's3', cwd: '/Users/demo/Code/pigeon', agent: 'codex', dev: 'mac', title: t('sample.s.s3.title'), state: 'done', model: 'GPT-6.2-Sol', think: 'high', note: t('sample.s.s3.note') },
    { id: 's4', cwd: '/Users/demo/Code/pigeon', agent: 'cursor', dev: 'mac', title: t('sample.s.s4.title'), state: 'run', activity: 'typing', model: 'Composer 2', think: '', note: t('sample.s.s4.note') },
    { id: 's5', cwd: '/Users/demo/Code/site', agent: 'dsh', dev: 'mac', title: t('sample.s.s5.title'), state: 'run', activity: 'building', model: 'DeepSeek V4.1 Flash', think: 'low', note: t('sample.s.s5.note') },
    { id: 's6', cwd: 'F:\\Code\\pigeon', agent: 'codex', dev: 'win', title: t('sample.s.s6.title'), state: 'run', activity: 'building', model: 'GPT-6.2-Sol', think: 'high', note: t('sample.s.s6.note') },
    { id: 's7', cwd: 'F:\\Code\\pigeon', agent: 'codex', dev: 'win', title: t('sample.s.s7.title'), state: 'idle', model: 'GPT-6.2-Sol', think: 'low', note: t('sample.s.s7.note') },
    { id: 's8', cwd: 'F:\\Code\\pigeon', agent: 'claude', dev: 'win', via: 'codex', title: t('sample.s.s8.title'), state: 'wait', activity: 'waiting', model: 'Sonnet 5.5', think: 'medium', note: t('sample.s.s8.note') },
    { id: 's9', cwd: 'F:\\Code\\pigeon-installer', agent: 'cursor', dev: 'win', via: 'codex', title: t('sample.s.s9.title'), state: 'error', error: t('sample.s.s9.error'), model: 'Composer 2', think: '', note: t('sample.s.s9.note') },
    { id: 's-agy-timeline', cwd: '/Users/demo/Code/pigeon', agent: 'antigravity', dev: 'mac', title: t('sample.timeline.redraw'), state: 'done', model: 'gemini-4-neon', think: 'high' },
    { id: 's-dsh-timeline', cwd: '/Users/demo/Code/pigeon', agent: 'dsh', dev: 'mac', title: t('sample.timeline.failed'), state: 'idle', model: 'DeepSeek V4.1 Flash', think: 'low' },
    { id: 's1a', agent: 'claude', dev: 'mac', parent: 's1', title: t('sample.s.s1a.title'), state: 'run', activity: 'reading', model: 'Haiku 5.5', think: 'low', note: t('sample.s.s1a.note') },
    { id: 's6a', agent: 'codex', dev: 'win', parent: 's6', title: t('sample.s.s6a.title'), state: 'run', activity: 'testing', model: 'GPT-6.2-Astra', think: 'low', note: t('sample.s.s6a.note') },
    { id: 's6b', agent: 'codex', dev: 'win', parent: 's6', title: t('sample.s.s6b.title'), state: 'done', model: 'GPT-6.2-Astra', think: 'low', note: t('sample.s.s6b.note') },
  ];
  // 生图产出的示例路径：复制进项目的放在项目的 .local/generated，Pigeon 自己留的在数据目录的 outputs/<任务编号>
  const PROJ = '/Users/demo/Code/pigeon/.local/generated', BOX = '/Users/demo/.config/pigeon/outputs';
  const SPRITES = ['codex-done.png', 'claude-work.png', 'cursor-idle.png', 'codex-think.png', 'pigeon-mark.png', 'sprites.json'];
  // 任务（契约里的纸条），从新到旧。state 取 asking 等你确认、queued 排队、flying 进行中、delivered 已送达、home 已回信、refused 没发出、lost 没回音；
  // refused 带 reason（blocked 你拦下、timeout 没人理、no_target 对方不在了、max_hops 来回超过上限、offline 那台连不上）；
  // 重发的带 retry_of；暂停中的带 paused: true（叠在 queued 或 asking 上）。from、to 是对话 id，你派的活 from 是 'you'
  const T = [
    { id: 't-8f2c', time: '10:41', from: 's1', to: 's2', kind: t('sample.t.t8f2c.kind'), title: t('sample.t.t8f2c.title'), state: 'flying', dur: '2:10' },
    { id: 't-c0d5', time: '10:40', from: 's2', to: 's5', kind: t('sample.t.tc0d5.kind'), title: t('sample.t.tc0d5.title'), state: 'flying', dur: '0:40' },
    { id: 't-5a2e', time: '10:40', from: 's1', to: 's4', kind: t('sample.t.t5a2e.kind'), title: t('sample.t.t5a2e.title'), state: 'queued', dur: '' },
    { id: 't-71ab', time: '10:39', from: 's1', to: 's6', kind: t('sample.t.t71ab.kind'), title: t('sample.t.t71ab.title'), state: 'delivered', dur: '4:02' },
    { id: 't-tl-failed', time: '10:38', from: 's1', to: 's-dsh-timeline', kind: t('common.assign'), title: t('sample.timeline.failed'), state: 'failed', dur: '2:05', error: t('sample.timeline.error') },
    { id: 't-quota', time: '10:38', from: 's1', to: 's-agy-timeline', kind: t('common.assign'), title: t('sample.quota.title'), body: t('sample.quota.body'), state: 'failed', dur: '0:04', error: '429 Too Many Requests: quota exhausted until 14:00', failure: { code: 'quota', resetsAt: '14:00' } },
    { id: 't-tl-return', time: '10:37', from: 's-agy-timeline', to: 's2', kind: '回信', title: t('sample.timeline.return'), state: 'home', chain: 't-tl-first', reply_to: 't-tl-relay', dur: '0:02' },
    { id: 't-tl-contrast', time: '10:36', from: 's2', to: 's-dsh-timeline', kind: t('common.assign'), title: t('sample.timeline.contrast'), state: 'home',
      chain: 't-tl-first', parent_id: 't-tl-first', dur: '0:22', reply: t('sample.timeline.checked') },
    { id: 't-tl-relay', time: '10:36', from: 's2', to: 's-agy-timeline', kind: t('common.assign'), title: t('sample.timeline.redraw'), state: 'home', chain: 't-tl-first', parent_id: 't-tl-first', dur: '0:44' },
    { id: 't-tl-first', time: '10:35', from: 's1', to: 's2', kind: t('common.assign'), title: t('sample.timeline.draft'), state: 'home', chain: 't-tl-first', dur: '2:06', reply: t('sample.timeline.handoff'),
      changes: { state: 'ok', concurrent: [], truncated: false, files: [
        { path: 'web/art/empty/dawn.png', kind: 'added' }, { path: 'web/art/empty/night.png', kind: 'added' },
        { path: 'web/src/views/channels.js', kind: 'modified', preexisting: true },
      ] } },
    // 交给 Codex 的生图活（经 pigeon run）：out 是产出，见 core/outputs.js。一件已经复制进项目；一件只留在 Pigeon 里（还没复制）
    { id: 't-7e3a', time: '10:35', from: 's1', to: 's3', kind: t('sample.t.t7e3a.kind'), title: t('sample.t.t7e3a.title'), state: 'home', dur: '1:46', reply: t('sample.t.t7e3a.reply'), via: 'run',
      out: { files: [`${PROJ}/empty-state-1.png`, `${PROJ}/empty-state-2.png`], outputs: [`${BOX}/pg-mx7e3a01/empty-state-1.png`, `${BOX}/pg-mx7e3a01/empty-state-2.png`],
        copied: [`${PROJ}/empty-state-1.png`, `${PROJ}/empty-state-2.png`], raw: [], dir: `${BOX}/pg-mx7e3a01` } },
    { id: 't-66d0', time: '10:34', from: 's1', to: 's4', kind: t('sample.t.t5a2e.kind'), title: t('sample.t.t66d0.title'), state: 'flying', dur: '6:48' },
    { id: 't-3a07', time: '10:34', from: 's1', to: 's8', kind: t('sample.t.t3a07.kind'), title: t('sample.t.t3a07.title'), state: 'asking', dur: '' },
    { id: 't-2c9f', time: '10:33', from: 's1', to: 's3', kind: t('sample.t.t7e3a.kind'), title: t('sample.t.t2c9f.title'), state: 'home', dur: '3:12', reply: t('sample.t.t2c9f.reply'), via: 'run',
      out: (d => ({ files: SPRITES.map(f => `${d}/${f}`), outputs: SPRITES.map(f => `${d}/${f}`), copied: [], raw: [], dir: d }))(`${BOX}/pg-mx2c9f02`) },
    { id: 't-5c11', time: '10:30', from: 's1', to: 's3', kind: t('sample.t.t5c11.kind'), title: t('sample.t.t5c11.title'), state: 'home', dur: '0:52', reply: t('sample.t.t5c11.reply') },
    { id: 't-tl-roundtrip', time: '10:24', from: 'you', to: 's1', kind: t('common.assign'), title: t('sample.timeline.plan'), state: 'home', dur: '0:52', reply: t('sample.timeline.planned') },
    { id: 't-4b90', time: '10:22', from: 's2', to: 's1', kind: '回信', title: t('sample.t.t4b90.title'), state: 'home', dur: '0:04', reply: t('sample.t.t4b90.reply') },
    { id: 't-29e4', time: '09:58', from: 's1', to: 's5', kind: t('sample.t.t29e4.kind'), title: t('sample.t.t29e4.title'), state: 'refused', reason: 'blocked', dur: '' },
    { id: 't-0e12', time: '09:41', from: 's1', to: 's7', kind: t('sample.t.t0e12.kind'), title: t('sample.t.t0e12.title'), state: 'refused', reason: 'timeout', dur: '' },
    { id: 't-9d31', time: '09:20', from: 's1', to: 's9', kind: t('sample.t.t5a2e.kind'), title: t('sample.t.t9d31.title'), state: 'lost', dur: '30:00' },
    { id: 't-tl-earlier', time: '09:10', from: 's1', to: 's3', kind: t('common.assign'), title: t('sample.timeline.earlier'), state: 'lost', unsure: true, error: t('sample.unsure'), dur: '1:30' },
  ];
  // 每件任务的 why（为什么交给它）、ctx（交出去的上下文）、body（跨设备要发的原文）。字段照契约：
  // why.kind：rule 照规则、quota 额度不够改派、override 指挥没照建议、lead 没有规则命中由指挥判断；suggested 是规则建议给谁，reason 是指挥写的一句理由。
  // 回信没有 why。ctx：tokens 约多少 token（估算），window 对方模型的上下文长度，files 带了哪些文件
  const MORE = {
    't-8f2c': { why: { kind: 'rule', rule: 'r1' }, ctx: { tokens: 1200, window: 400000, files: [] } },
    't-5a2e': { why: { kind: 'rule', rule: 'r4' }, ctx: { tokens: 900, window: 200000, files: ['web/settings.js'] } },
    't-71ab': { why: { kind: 'override', rule: 'r3', suggested: { agent: 'claude', dev: 'win' }, reason: t('sample.more.t71ab.reason') }, ctx: { tokens: 3800, window: 400000, files: ['Cargo.toml', 'build.rs'] } },
    't-66d0': { why: { kind: 'lead', reason: t('sample.more.t66d0.reason') }, ctx: { tokens: 61000, window: 200000, files: ['web/settings.js', 'web/settings.css', 'docs/archive/PRD.md', 'docs/CONTRACT.md', t('sample.more.t66d0')] } },
    't-3a07': { why: { kind: 'quota', rule: 'r3', suggested: { agent: 'codex', dev: 'win' } }, ctx: { tokens: 2400, window: 200000, files: ['tests/README.md'] }, body: t('sample.more.t3a07.body') },
    't-7e3a': { why: { kind: 'rule', rule: 'r1' }, ctx: { tokens: 700, window: 400000, files: [] } },
    't-2c9f': { why: { kind: 'rule', rule: 'r1' }, ctx: { tokens: 1500, window: 400000, files: ['web/art/manor.js'] } },
    't-5c11': { why: { kind: 'rule', rule: 'r2' }, ctx: { tokens: 18000, window: 400000, files: ['src/confirm.rs', 'src/timeout.rs'] } },
    't-29e4': { why: { kind: 'rule', rule: 'r5' }, ctx: { tokens: 900, window: 128000, files: [] } },
    't-0e12': { why: { kind: 'lead', reason: t('sample.more.t0e12.reason') }, ctx: { tokens: 300, window: 400000, files: [] } },
    't-9d31': { why: { kind: 'lead', reason: t('sample.more.t9d31.reason') }, ctx: { tokens: 5200, window: 200000, files: ['scripts/install.ps1'] } },
  };
  T.forEach(t => Object.assign(t, MORE[t.id]));

  // 分派规则：when 一句话、kw 关键词、to 交给谁、fb 额度不够时改派给谁、ask 发之前问不问、n 本周命中几次、over 指挥没照做几次
  const RULES = [
    { id: 'r1', when: t('sample.rule.r1.when'), kw: t('sample.rule.r1.kw'), to: 'codex@mac', fb: '', ask: false, on: true, n: 14, over: 0 },
    { id: 'r2', when: t('sample.rule.r2.when'), kw: t('sample.rule.r2.kw'), to: 'codex@mac', fb: 'cursor@mac', ask: false, on: true, n: 9, over: 1 },
    { id: 'r3', when: t('sample.rule.r3.when'), kw: t('sample.rule.r3.kw'), to: 'codex@win', fb: 'claude@win', ask: true, on: true, n: 5, over: 3 },
    { id: 'r4', when: t('sample.rule.r4.when'), kw: t('sample.rule.r4.kw'), to: 'cursor@mac', fb: 'claude@mac', ask: false, on: true, n: 3, over: 0 },
    { id: 'r5', when: t('sample.rule.r5.when'), kw: t('sample.rule.r5.kw'), to: 'dsh@mac', fb: '', ask: false, on: true, n: 2, over: 0 },
    // 要创想的活交给 Antigravity，它额度不够时 Claude Code 也能做；规划、拆解交给 Claude Code（它是指挥时就是“自己做”）
    { id: 'r6', when: t('sample.rule.r6.when'), kw: t('sample.rule.r6.kw'), to: 'antigravity@mac', fb: 'claude@mac', ask: false, on: true, n: 2, over: 0 },
    { id: 'r7', when: t('sample.rule.r7.when'), kw: t('sample.rule.r7.kw'), to: 'claude@mac', fb: '', ask: false, on: true, n: 4, over: 0 },
  ];
  // 协作的规矩。kind：sw 开关，pick 下拉（v 是选中的，opts 是可选的），lock 不能关。
  // cross、relay、split 三个开关对应契约设置里的 post.confirmRemote、post.askRelay、post.askSplit：关掉哪条，那类事就不进等你的一队，直接做
  const RULES2 = [
    { id: 'talk', t: t('sample.rule2.talk.t'), tip: t('sample.rule2.talk.tip'), kind: 'sw', on: true },
    { id: 'cross', t: t('sample.rule2.cross.t'), tip: t('sample.rule2.cross.tip'), kind: 'sw', on: true },
    { id: 'xto', t: t('sample.rule2.xto.t'), tip: t('sample.rule2.xto.tip'), kind: 'pick', v: 90, opts: [30, 60, 90, 100], unit: t('sample.rule2.xto.unit') },
    { id: 'relay', t: t('sample.rule2.relay.t'), tip: t('sample.rule2.relay.tip'), kind: 'sw', on: true },
    { id: 'split', t: t('sample.rule2.split.t'), tip: t('sample.rule2.split.tip'), kind: 'sw', on: true },
    { id: 'hops', t: t('sample.rule2.hops.t'), tip: t('sample.rule2.hops.tip'), kind: 'pick', v: 10, opts: [3, 5, 10, 20] },
    { id: 'sign', t: t('sample.rule2.sign.t'), tip: t('sample.rule2.sign.tip'), kind: 'lock' },
  ];
  // 等你处理的一队（契约里的 GET /api/queue），从旧到新。kind：cross 跨设备发送（band 指向任务，deadline 到点就不发）、
  // relay 接活的 agent 往下转派、split 指挥拆活（parts 拆成的几件）。from、to 是 { dev, agent, session }，还没建对话的 session 是空串
  const ago = s => now - s * 1000;
  const Q = [
    { id: 'q2', kind: 'relay', from: { dev: 'mac', agent: 'codex', session: 's2' }, to: { dev: 'mac', agent: 'dsh', session: '' }, preview: t('sample.t.tc0d5.title'), rule: 'r5', created: ago(300) },
    { id: 'q3', kind: 'split', from: { dev: 'mac', agent: 'claude', session: 's1' }, created: ago(150),
      parts: [{ to: { dev: 'mac', agent: 'cursor', session: '' }, preview: t('sample.q.preview') }, { to: { dev: 'mac', agent: 'codex', session: '' }, preview: t('sample.q.preview2') }, { to: { dev: 'mac', agent: 'dsh', session: '' }, preview: t('sample.q.preview3') }] },
    { id: 'q1', kind: 'cross', band: 't-3a07', from: { dev: 'mac', agent: 'claude', session: 's1' }, to: { dev: 'win', agent: 'claude', session: 's8' }, preview: t('sample.t.t3a07.title'), rule: 'r3', created: ago(25), deadline: ago(25) + 90000, secrets: ['npm token'] },
  ];

  // 频道里你写的留言（只记在频道里，不送给任何 agent），按频道 id 分。seq 决定排在哪两件任务之间：任务从旧到新是 1、2、3……
  const NOTES = { 'c:mac/claude/s1': [{ id: 'n-1', seq: T.length - T.findIndex(t => t.id === 't-2c9f') + 0.5, time: '10:33', text: t('sample.note.n1.text') }] };

  // 同一个 Codex 账号下能找到的其他电脑
  const FOUND = [{ name: 'LIN-MBP16', os: 'mac' }, { name: 'home-ubuntu', os: 'linux' }, { name: 'CHEN-Y9000P2023', os: 'win', added: true }];
  // 本机 magpie 里加过的远程 magpie：id 是它在 magpie 里的名字，mcp 是“把它的 MCP 服务加进 Library”开没开，helper 是那台装没装 Pigeon 小助手，apps 是小助手在那台找到的应用
  const MP_FOUND = [
    { id: 'office', host: 'STUDIO-PC', os: 'win', addr: '192.168.1.20:3425', mcp: true, helper: true, apps: ['codex', 'claude', 'cursor'] },
    { id: 'nas', host: 'home-nas', os: 'linux', addr: '192.168.1.8:3425', mcp: true, helper: false, apps: [] },
    { id: 'lab', host: 'LAB-MINI', os: 'mac', addr: '100.86.4.12:3425', mcp: false, helper: true, apps: ['codex', 'dsh'] },
  ];
  // 本机装了 magpie 时，默认模型里能直接选它的路由组
  const MAGPIE = { on: true, groups: [['group/smart', t('sample.magpie')], ['group/cheap', t('sample.magpie2')], ['group/coding', t('sample.magpie3')]] };
  // 一键接入本机时会改的文件：[文件, 改什么]
  const PLAN = [['~/.claude/settings.json', t('sample.plan')], ['~/.codex/config.toml', t('sample.plan2')], ['~/.codex/hooks.json', t('sample.plan3')], ['~/.cursor/mcp.json', t('sample.plan4')], ['~/.cursor/hooks.json', t('sample.plan5')]];

  // 演示用：任务页先展开哪件、刘海“回信到了”演示哪件、刘海派活默认发给谁、新任务记的时间；
  // 设置里“演示”那行的“来一件转派 / 来一件拆活”用的两件事（经过协作规矩：开着就进等你的一队，关了直接做）
  const DEMO = {
    openTask: 't-3a07', reply: 't-5c11', target: 'codex@win', clock: '10:43', at: now,
    relay: { from: { dev: 'mac', agent: 'cursor', session: 's4' }, to: { dev: 'mac', agent: 'codex', session: '' }, preview: t('sample.demo.preview'), rule: 'r2' },
    edit: { from: { dev: 'mac', agent: 'codex', session: 's2' }, to: { dev: 'mac', agent: 'claude', session: '' }, preview: t('sample.demo.preview5'), project: '/Users/demo/Code/pigeon' },
    split: { from: { dev: 'mac', agent: 'claude', session: 's1' }, parts: [{ to: { dev: 'mac', agent: 'codex', session: '' }, preview: t('sample.demo.preview2') }, { to: { dev: 'mac', agent: 'cursor', session: '' }, preview: t('sample.demo.preview3') }, { to: { dev: 'mac', agent: 'dsh', session: '' }, preview: t('sample.demo.preview4') }] },
  };

  // 中继站（接入页远程设备的设置里看）：共用的那条上下文已经很大，另有一条归档了的旧的
  const hrsAgo = h => Date.now() - h * 3600000;
  const RELAY = { shared: 'rl-1', byHost: {}, warnAt: 150000, relays: [
    { id: 'rl-1', title: t('sample.relay.rl1.title'), model: 'GPT-6.2-Sol', effort: 'xhigh', context: 262000, window: 400000, tokensUsed: 39800000, updated: hrsAgo(2), shared: true, hosts: [], archived: false, missing: false },
    { id: 'rl-2', title: t('sample.relay.rl2.title'), model: 'GPT-6.2-Astra', effort: 'low', context: 18000, window: 400000, tokensUsed: 260000, updated: hrsAgo(30), shared: false, hosts: [], archived: false, missing: false },
    { id: 'rl-0', title: t('sample.relay.rl0.title'), model: 'GPT-6.2-Sol', effort: 'high', context: 410000, window: 400000, tokensUsed: 61000000, updated: hrsAgo(240), shared: false, hosts: [], archived: true, missing: false },
  ] };
  // 用量（契约里的 GET /api/usage）：今天和近 7 天，按 agent 记 token，model 是它最近用的那个
  const USAGE = { day: '2026-11-13', agents: {
    claude: { model: 'claude-opus-5-5', today: { input: 3100, output: 182000, cacheRead: 21400000, cacheWrite: 640000, messages: 164 }, week: { input: 15800, output: 912000, cacheRead: 98200000, cacheWrite: 3010000, messages: 811 } },
    subagent: { model: 'claude-haiku-5-5', today: { input: 900, output: 26000, cacheRead: 2100000, cacheWrite: 90000, messages: 38 }, week: { input: 4200, output: 141000, cacheRead: 11600000, cacheWrite: 430000, messages: 205 } },
    codex: { model: 'gpt-6.2-sol', today: { input: 2240000, output: 61000, cacheRead: 9800000, cacheWrite: 0, messages: 21 }, week: { input: 9100000, output: 288000, cacheRead: 47300000, cacheWrite: 0, messages: 96 } },
  } };
  // 接入页 agent 卡片里的开关：Codex 的回调、统一 MCP 装没装
  const HOOKS = { installed: true, working: true, detail: t('sample.hooks.detail') };
  const MCP = { nodeOk: true, wrapper: '~/.config/pigeon/pigeon-mcp', clients: { codex: { installed: true }, antigravity: { installed: true }, cursor: { installed: true } } };
  // 自己填的模型名：那台电脑上自定义的模型
  const CUSTOMM = { 'codex@win': ['local/qwen3-coder'] };

  // 连接检查（契约里的 GET /api/setup）：示例里都好了
  const SETUP = {
    checked: [{ lead: 'claude', agent: 'codex', via: 'cli', place: 'plugin', started: now - 64000, at: now - 61000 }],
    node: { ok: true, path: '/opt/homebrew/bin/node', version: 'v24.11.1', zstd: true, manager: 'brew', hint: '' },
    claudePlugin: { installed: true, hookReceived: true },
    codex: { found: true, bin: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', loggedIn: true, via: 'authFile' },
    codexHooks: HOOKS, marketplacePath: '/Applications/Pigeon.app/Contents/Resources', marketplaceTransient: false, localSessions: 9,
  };

  const all = { mode: 'demo', home, DEV, CONN, lead, SUB, DEF_MODEL, MODELS, S, T, RULES, LOW: 20, RULES2, Q, NOTES, FOUND, MP_FOUND, MAGPIE, PLAN, DEMO, RELAY, CUSTOMM, USAGE, HOOKS, MCP, CODEXM, SETUP };
  if (workspace && !fresh && example === 'conversation') return conversationExample(all);
  if (workspace && !fresh && example) return exportExample(all);
  if (workspace && !fresh) {
    // 宽窄窗口下预览两位指挥和仅接收文本的客户端，不改变原来的演示与全新安装。
    S.push({ id: 's-mini', dev: home, agent: 'minimax', title: t('sample.grid.title'), cwd: '/Users/demo/Code/pigeon',
      state: 'idle', model: 'MiniMax-M3.1-Flash', note: '', singleTurn: true });
    T.unshift({ id: 't-mini', from: 's2', to: 's-mini', time: '10:42', title: t('sample.grid.title'),
      kind: t('common.assign'), state: 'home', dur: '0:03', reply: t('sample.grid.reply') });
    all.USAGE.agents.gemini = { model: 'gemini', today: { input: 7200, output: 3100, cacheRead: 400, messages: 2 },
      week: { input: 1345000, output: 385000, cacheRead: 540000, messages: 154 } };
    all.USAGE.agents.antigravity = { today: { totalTokens: 148000 }, week: { totalTokens: 1324000 } };
    // 同一件工作里，一支已交回、一支仍在做。只根据明确的 parent_id 画分支。
    S.push({ id:'s-brief', dev:home, agent:'codex', cwd:'/Users/demo/Code/pigeon',
      title:t('sample.flow.brief'), state:'run', model:'GPT-6.2-Sol', think:'medium', activity:'delegating', note:t('sample.flow.collect') });
    S.push({ id:'s-brief-review', dev:home, agent:'dsh', cwd:'/Users/demo/Code/pigeon',
      title:t('sample.flow.review'), state:'done', model:'DeepSeek V4.1 Flash', note:t('sample.flow.result') });
    S.push({ id:'s-visual', dev:home, agent:'antigravity', cwd:'/Users/demo/Code/pigeon',
      title:t('sample.flow.visual'), state:'run', model:'gemini-4-neon', think:'medium', activity:'reading', note:t('sample.flow.visualDoing') });
    T.unshift(
      { id:'t-brief-review', parent_id:'t-brief', time:'10:42', from:'s-brief', to:'s-brief-review', kind:t('common.assign'), title:t('sample.flow.review'), body:t('sample.flow.request'), state:'home', dur:'0:24', reply:t('sample.flow.result') },
      { id:'t-brief-visual', parent_id:'t-brief', time:'10:42', from:'s-brief', to:'s-visual', kind:t('common.assign'), title:t('sample.flow.visual'), state:'flying', dur:'0:45', doing:t('sample.flow.visualDoing') },
      { id:'t-brief', time:'10:41', from:'s1', to:'s-brief', kind:t('common.assign'), title:t('sample.flow.brief'), state:'delivered', dur:'1:20', doing:t('sample.flow.collect') });
    RULES[0].must = true;
    all.leads = [{ agent: 'claude', dev: home }, { agent: 'codex', dev: home }];
    all.settings = { palette: 'classic', theme: 'light', lang: 'zh-Hans' };
  }
  return fresh ? freshOf(all) : guide ? guideOf(all) : all;
}

// 对话频道示例（?workspace=1&example=conversation）。第一条对话照真实的一次交接编排：先后派出 5 件活，用了 4 个工作目录，
// 其中一件是给已有对话接着发的，另有它的子对话派出的一件，和你在这个频道里直接新开的一件。这些都归进同一个频道。
// 旁边有同项目的另一条对话、没有会话号的旧记录，和你在目录频道里派的活，用来对照。
function conversationExample(all) {
  const home = all.home, atlas = '/Users/demo/Code/atlas', work = atlas + '/.local/video';
  const session = (id, agent, title, cwd, more = {}) => {
    const { model, think } = all.CONN[home].find(c => c.a === agent);
    return { id, agent, dev: home, title, cwd, state: 'done', model, think, note: '', ...more };
  };
  const S = [
    // 对话自己的目录可以和它派活的目录不同
    session('launch', 'codex', t('sample.conv.atlas.title'), '/Users/demo/Code', { state: 'run', activity: 'delegating' }),
    session('launch-sub', 'codex', t('sample.conv.atlas.sub'), '', { parent: 'launch' }),
    session('film', 'claude', t('sample.conv.atlas.film'), ''),
    session('review', 'antigravity', t('sample.conv.atlas.review'), work + '/toolbox-v2/review'),
    session('outro', 'claude', t('sample.conv.atlas.outro'), '', { state: 'run', activity: 'typing', note: t('sample.conv.atlas.outroNote') }),
    session('copy', 'antigravity', t('sample.conv.atlas.copy'), atlas + '/.local/launch/materials'),
    session('frames', 'dsh', t('sample.conv.atlas.frames'), atlas + '/.local/recordings'),
    session('check', 'antigravity', t('sample.conv.atlas.check'), work + '/toolbox-v2'),
    session('fix', 'claude', t('sample.conv.fix.title'), atlas, { state: 'idle' }),
    session('fix-code', 'codex', t('sample.conv.fix.code'), atlas),
    session('fix-review', 'dsh', t('sample.conv.fix.review'), atlas),
    session('codex@mac#old:from', 'codex', t('sample.conv.old.title'), '/Users/demo/Code/billing/review', { stub: true, noResume: true }),
    session('old-review', 'dsh', t('sample.conv.old.title'), '/Users/demo/Code/billing/review'),
    session('links', 'dsh', t('sample.conv.you.title'), '/Users/demo/Code/site'),
  ];
  const job = (id, time, from, to, title, toCwd, more = {}) => ({ id, time, from, to, title, kind: '新开对话', state: 'home', dur: '1:20', ...(toCwd ? { toCwd, fromCwd: toCwd } : {}), ...more });
  const mine = { project: atlas };
  const T = [
    job('check', '10:43', 'you', 'check', t('sample.conv.atlas.check'), work + '/toolbox-v2', { conv: 'launch', reply: t('sample.conv.atlas.checkReply') }),
    job('outro', '10:41', 'launch', 'outro', t('sample.conv.atlas.outro'), work + '/toolbox-v2', { ...mine, state: 'flying', dur: '4:42', doing: t('sample.conv.atlas.outroNote') }),
    job('copy-2', '10:36', 'launch', 'copy', t('sample.conv.atlas.copy2'), atlas + '/.local/launch/materials', { ...mine, kind: '发消息', reply: t('sample.conv.atlas.copyReply') }),
    job('copy-1', '10:34', 'launch', 'copy', t('sample.conv.atlas.copy'), atlas + '/.local/launch/materials', mine),
    job('review', '10:30', 'launch', 'review', t('sample.conv.atlas.review'), work + '/toolbox-v2/review', { ...mine, reply: t('sample.conv.atlas.reviewReply') }),
    job('fix-review', '10:28', 'fix-code', 'fix-review', t('sample.conv.fix.review'), atlas, { ...mine, parent_id: 'fix-code', chain: 'fix-code', reply: t('sample.conv.fix.reviewReply') }),
    job('fix-code', '10:25', 'fix', 'fix-code', t('sample.conv.fix.code'), atlas, { ...mine, chain: 'fix-code', reply: t('sample.conv.fix.codeReply') }),
    job('film', '10:20', 'launch', 'film', t('sample.conv.atlas.film'), work + '/toolbox', { ...mine, reply: t('sample.conv.atlas.filmReply') }),
    job('frames', '10:12', 'launch-sub', 'frames', t('sample.conv.atlas.frames'), atlas + '/.local/recordings', { ...mine, reply: t('sample.conv.atlas.framesReply') }),
    job('links', '10:05', 'you', 'links', t('sample.conv.you.title'), '/Users/demo/Code/site'),
    job('old', '09:40', 'codex@mac#old:from', 'old-review', t('sample.conv.old.title'), '/Users/demo/Code/billing/review'),
  ];
  return { ...all, DEV: { [home]: all.DEV[home] }, CONN: { [home]: all.CONN[home].filter(c => S.some(s => s.agent === c.a)) }, S, T, Q: [], NOTES: {},
    settings: { palette: 'classic', theme: 'light', lang: 'zh-Hans', stageLayout: 'top', stageIcon: 80 } };
}

// 频道示例：同一笔修复分两路复查，汇总后再补一项回归测试。其他项目只在频道列表出现。
function exportExample(all) {
  const session = (agent, title, state, activity, note) => {
    const { model, think } = all.CONN.mac.find(c => c.a === agent);
    return { id: 'export-' + agent, cwd: '/Users/demo/Code/ledger', dev: all.home, agent,
      title, state, activity, model, think, note };
  };
  const plan = t('sample.export.plan'), code = t('sample.export.code'), review = t('sample.export.review');
  const result = t('sample.export.result'), reply = t('sample.export.reply');
  const S = [session('claude', plan, 'run', 'reading', t('sample.export.check')),
    session('codex', code, 'done', '', result), session('antigravity', review, 'done', '', reply),
    session('dsh', t('sample.export.format'), 'done', '', t('sample.export.verified')),
    { ...session('codex', t('sample.export.regression'), 'run', 'testing', t('sample.export.testing')), id: 'export-tests' },
    ...all.S.filter(s => s.id === 's3' || s.id === 's5')];
  const task = { kind: t('common.assign'), chain: 'csv', state: 'home' };
  const T = [
    { id: 'csv-tests', time: '10:42', from: 'export-claude', to: 'export-tests', kind: task.kind,
      title: t('sample.export.regression'), state: 'flying', dur: '0:18', doing: t('sample.export.testing') },
    // AGY 的显式回信在 DSH 复查之后到达，两条复查分支同时存在。
    { ...task, id: 'csv-return', reply_to: 'csv-review', kind: '回信', time: '10:41',
      from: 'export-antigravity', to: 'export-codex', title: reply, body: reply, dur: '0:34' },
    { ...task, id: 'csv-format', parent_id: 'csv', time: '10:40', from: 'export-codex', to: 'export-dsh',
      title: t('sample.export.format'), body: t('sample.export.verify'), dur: '0:21', reply: t('sample.export.verified') },
    { ...task, id: 'csv-review', parent_id: 'csv', time: '10:40', from: 'export-codex', to: 'export-antigravity',
      title: review, body: t('sample.export.request'), dur: '0:34' },
    { ...task, id: 'csv', time: '10:38', from: 'export-claude', to: 'export-codex', title: code,
      body: t('sample.export.brief'), dur: '3:12', reply: result,
      changes: { state: 'ok', concurrent: [], truncated: false, files: [
        { path: 'src/export.ts', kind: 'modified' }, { path: 'tests/export.test.ts', kind: 'added' },
      ] } },
  ];
  // 复用两个独立项目已有的任务，每个项目的收件对话都在上面的 S 中。
  for (const item of all.T) {
    if (item.id === 't-c0d5') T.push({ ...item, from: 'you' });
    if (item.id === 't-5c11') T.push({ ...item, from: 'you' });
  }
  const mac = all.CONN.mac.filter(c => S.some(s => s.agent === c.a));
  return { ...all, DEV: { mac: all.DEV.mac }, CONN: { mac }, S, T, Q: [], NOTES: {},
    settings: { palette: 'classic', theme: 'light', lang: 'zh-Hans', stageLayout: 'top', stageIcon: 80 } };
}

// 全新安装：只留这台 Mac 上的 Claude Code 和 Codex，规则只留交给它俩的，别的都是空的
function freshOf(all) {
  const home = all.home, here = a => all.CONN[home].find(c => c.a === a);
  const CONN = { [home]: [{ ...here('claude'), how: ['plugin'] }, { ...here('codex'), how: ['codexapp'], out: 'nope' }] };
  const keep = k => !k || CONN[home].some(c => `${c.a}@${home}` === k);
  const HOOKS = { installed: false, working: false, detail: '' };
  return {
    ...all, DEV: { [home]: all.DEV[home] }, CONN, lead: { kind: 'you' }, leads: [], SUB: {}, S: [], T: [], Q: [], NOTES: {},
    RULES: all.RULES.filter(r => keep(r.to)).map(r => ({ ...r, fb: keep(r.fb) ? r.fb : '', n: 0, over: 0 })),
    MAGPIE: { on: false, groups: [] }, PLAN: [], RELAY: { shared: '', byHost: {}, warnAt: 150000, relays: [] }, CUSTOMM: {},
    USAGE: { day: all.USAGE.day, agents: {} }, HOOKS,
    MCP: { nodeOk: false, wrapper: all.MCP.wrapper, clients: { codex: { installed: false }, antigravity: { installed: false }, cursor: { installed: false } } },
    DEMO: { ...all.DEMO, fresh: true, openTask: '', reply: '', target: `codex@${home}` },
    SETUP: {
      node: { ok: false, path: '', version: '', zstd: false, manager: '', hint: '' },
      claudePlugin: { installed: false, hookReceived: false },
      codex: { found: true, bin: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', loggedIn: false, via: 'cli' },
      codexHooks: HOOKS, marketplacePath: all.SETUP.marketplacePath, marketplaceTransient: false, localSessions: 0,
    },
  };
}

// 引导预览（?guide=1）：Node 正常（不插入前提步骤），本机检测到常用几家且尚未完成首单验证，方便走完 4 步并体验配置差异与模拟往返
function guideOf(all) {
  const f = freshOf(all), home = all.home;
  return {
    ...f,
    CONN: { [home]: [] },
    AGY_CLI: false,
    DEMO: { ...f.DEMO, fresh: false, guide: true },
    MCP: { ...f.MCP, nodeOk: true },
    SETUP: {
      ...f.SETUP,
      checked: [],
      node: { ok: true, path: '/opt/homebrew/bin/node', version: 'v24.11.1', zstd: true, manager: 'brew', hint: '' },
      claudePlugin: { installed: false, hookReceived: false },
      codex: { found: true, bin: '/opt/homebrew/bin/codex', loggedIn: true, via: 'authFile' },
    },
  };
}
