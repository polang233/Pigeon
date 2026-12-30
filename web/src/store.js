// 唯一的状态对象，和改它的方法。
// - 页面不直接改 state 里的数据，一律调这里的方法（或者 set() 改界面状态）；方法改完发一个“话题”，订阅了的部分自己重画。
// - on(话题们, fn) 订阅，返回取消订阅的函数。订阅 'settings' 能收到 'settings.theme' 这类子话题（前缀匹配）。
// - 同一轮事件里发的话题攒到微任务里一起通知，一个订阅者只被叫一次；要马上画出来（比如接着要聚焦新出来的输入框）就调 flush()。
// 不碰 DOM。本机是哪台读 state.home，指挥读 state.lead。
//
// 这里只管界面状态（选中、展开、刘海、输入框里的字）。“真的去做”的方法（放行、暂停、改名、改规则、派活……）
// 来自注入的后端：createStore(data, saved, { backend })。
//   - 演示：backend/demo.js，在内存里模拟，方法马上返回结果。不传 backend 时用它（测试也用它）。
//   - 应用：backend/live.js，经应用的本机服务去做，方法返回 Promise；数据变化经 SSE 回来，由它换掉 state 里的数据再发话题。
// 两个后端的方法名和返回的样子一样，页面不用分；只有演示里才有的按钮（演示断开、来一件转派……）由页面按 state.mode 决定画不画。
//
// 话题：
//   DEV        设备、在不在线、每台接了哪些 agent、设备名（也包括 FOUND、MP_FOUND 的“加过了”、应用里移除过的设备）
//   lead       指挥换了
//   S  T       对话、任务
//   RULES      分派规则和额度阈值；ruleText 只是规则的文字改了（输入框自己已经是新值，不用重画表格）
//   RULES2     协作的规矩
//   SUB        订阅额度和它从哪来（MPQ）
//   Q          等你处理的一队
//   paused     全部暂停、每台暂停
//   settings.* 设置的每一项
//   SRV        设置文件里的完整设置变了（通知、交给各 agent 的活怎么跑、中继对话这些；演示里只记在页面上）
//   USAGE      用量统计（演示里是示例数字）
//   HOOKS      Codex 回调的开关状态
//   RELAY      中继站：在用的和用过的、各自的模型和上下文大小（接入页打开远程设备的设置时读）
//   FULL       任务的全文：发出去的正文和完整回信（打开任务详情、频道里展开时读），state.FULL[编号]
//   TRAIL      任务的过程：接活的 agent 一步步做了什么（频道里读），state.TRAIL[编号]
//   link       和应用的连接断了或者连上了（只有应用模式）
//   NOTES      频道里的留言
//   SETUP      连接检查（应用的 GET /api/setup；演示里是示例）
//   ui.*       界面状态：ui.view 当前页（打开时按连接检查定，见 core/setup.js 的 landingView）、ui.open 远程设备展开、ui.stage.page/sel、ui.tasks、ui.chan、ui.route.try/hit、
//              ui.conn.plan/mp/ap/dp/rdel/sheet/rm/up/um（up、um 是用量看哪段时间、按什么算）、ui.hud、ui.ext（扩展页）、ui.set（设置页：cat 哪一类，tab 外观里看界面还是刘海，dev、scene 刘海预览的机型和场面）；
//              sheetText、draft 是输入框打字（不重画输入框本身），hudTarget 是打字时按规则自动换了派活对象；
//              ui.chan.picks 是每个频道输入框里 @ 了谁（picksOf），打字本身不发话题；ui.chan.draft 是草稿被清掉了（发完），输入框跟着清
//   art        有图片加载失败，要退回像素标志
import { SETTINGS0, isAcp } from './core/labels.js';
import { by, keyOf, agOf, levelsOf, midLevel, leadsOf, isYou, validLead, validLeads } from './core/names.js';
import { routeOf, takes } from './core/route.js';
import { snoozeId, untilOf, cleanReason } from './core/snooze.js';
import { pinRecipient } from './core/destination.js';
import { channelsOf, targetsOf, taskChan, seqNow, recipientId } from './core/channels.js';
import { landingView } from './core/setup.js';
import { shouldAutoGuide, isGuideSkipped, guideResumeStep, restoreGuideRoute } from './core/guide.js';
import { createDemo } from './backend/demo.js';
import { fmtTime } from './i18n.js';

const matches = (sub, changed) => changed === sub || changed.startsWith(sub + '.');

// clock：现在几点（毫秒），测试里换成固定的。backend：见文件开头
export function createStore(data, saved = {}, { clock = () => Date.now(), backend = createDemo } = {}) {
  const state = {
    mode: 'demo',
    ...data,
    NAMES: { ...(data.NAMES || {}), ...(saved.names || {}) },
    NOTES: data.NOTES || {},
    MPQ: { state: 'demo', ver: '', at: '', cards: 0 }, // 额度从哪来：demo 全是示例，live 本机 magpie，off 连不上 magpie，wait 还没读
    paused: data.paused || { all: false, dev: {} },
    settings: { ...SETTINGS0, ...(data.settings || {}), ...(saved.settings || {}) },
    ui: {
      view: 'stage',
      open: { ...(saved.open || {}) },
      stage: { page: 0, sel: { t: 'overview' }, flow: {}, insp: saved.stageInsp !== false, width: saved.stageWidth || 0 },
      tasks: { open: data.DEMO.openTask, filter: 'all', retries: new Map() },
      // 频道：id 选中的频道（空串是还没选，'all' 是全部任务），focus 要滚到并亮一下的那件任务，
      // picks 每个频道输入框里 @ 了谁，mode task 派活 / note 留言，drafts 每个频道输入框里的字，seen 每个频道看过几封回信，extra 手动拉进来的对话，people 右栏开没开
      chan: { id: '', focus: '', focusKind: '', picks: {}, draftTargets: {}, requirePick: {}, unchecked: {}, mode: 'task', drafts: {}, seen: {}, extra: {}, people: true, taskFolders: { ...saved.taskFolders } },
      route: { try: '', hit: -1, hitTo: '', hitFb: false },
      // setupFold：还差几步时检查清单默认展开，用户点了收起（只记这一次打开）；checking：正在重新检查
      conn: { plan: false, mp: '', ap: '', dp: '', rdel: '', sheet: null, fresh: '', rm: '', up: 'week', um: 'all', ut: 'received', storageDraft: null, movingStorage: false, setupFold: false, checking: false, checkLead: '', checkAgent: '',
        open: { ag: { ...(saved.connOpen?.ag || {}) }, dev: { ...(saved.connOpen?.dev || {}) }, setup: !!saved.connOpen?.setup, storage: !!saved.connOpen?.storage, chg: !!saved.connOpen?.chg } },
      // 刘海：state 五种样子，pinned 鼠标移开也不收，target 派活对象，mode new 新开对话 / msg 发给 session 那个对话，
      // auto 打字时按规则自动选对象（手动点过对象就不自动了），suggest 规则建议的对象，pick 每个对象选过的模型，q 等你的一队选中第几件
      hud: { state: 'idle', pinned: false, target: data.DEMO.target, mode: 'new', session: '', auto: true, suggest: '', draft: '', pick: {}, q: 0 },
      // 设置页：cat 看哪一类；dev、scene 是刘海预览用的机型和场面（只是预览，不存）
      set: { cat: 'look', tab: 'ui', dev: 'air', scene: 'busy' },
      // 第一次使用的引导：open 占满内容区显示，step 当前步骤，lead/receiver 本次选择草稿，skipped 跳过标记
      guide: {
        open: false,
        step: '',
        lead: saved.guide?.lead || '',
        leadPlace: saved.guide?.leadPlace || '',
        restartHint: saved.guide?.restartHint || '',
        receiverPicked: !!saved.guide?.receiverPicked,
        receiver: saved.guide?.receiver || '',
        receiverPlace: saved.guide?.receiverPlace || '',
        skipped: !!saved.guide?.skipped,
        forced: !!saved.guide?.forced,
        manual: false,
        moreLead: false,
        moreRecv: false,
        plans: null,
        planBusy: false,
        planErr: '',
        saving: false,
        connected: false,
        undoIds: [],
        demoStage: 0,
      },
      // 扩展页：字段说明见 views/extensions.js
      ext: { agent: 'claude', kind: 'theme', pick: 'harbor', moment: 'auto', scene: '', busy: '' },
      petBad: {},
    },
  };
  delete state.settings.face; // 上一版的“形象”设置已经去掉
  for (const d in state.NAMES) if (state.DEV[d]) state.DEV[d].name = state.NAMES[d];
  if (Array.isArray(saved.leads)) {
    state.leads = validLeads(state, saved.leads);
    state.lead = state.leads.length ? { kind: 'agent', ...state.leads[0] } : { kind: 'you' };
  } else if (Array.isArray(saved.lead)) {
    state.leads = validLeads(state, saved.lead);
    state.lead = state.leads.length ? { kind: 'agent', ...state.leads[0] } : { kind: 'you' };
  } else if (validLead(state, saved.lead)) {
    state.lead = { ...saved.lead };
    state.leads = saved.lead.kind === 'agent' ? [{ agent: saved.lead.agent, dev: saved.lead.dev }] : [];
  } else if (!Array.isArray(state.leads)) {
    state.leads = leadsOf(state);
  }

  // 打开时先到哪一页：连接检查里必须的几步没做完就到接入页（读不到检查结果时照旧指挥台）。
  // landed 是已经按检查结果定过一次了；moved 是用户自己换过页，之后数据再变也不强行跳
  state.ui.view = landingView(state);
  state.ui.landed = !!state.SETUP;
  state.ui.moved = false;
  if (state.ui.guide.forced || shouldAutoGuide(state, saved)) {
    state.ui.guide.open = true;
    restoreGuideRoute(state.ui);
    state.ui.guide.step = state.ui.guide.forced && !state.SETUP ? 'lead' : guideResumeStep(state, state.ui.guide);
  }

  /* ---------- 订阅和通知 ---------- */
  const subs = new Set();
  let dirty = new Set(), queued = false;
  function flush() {
    queued = false;
    if (!dirty.size) return;
    const changed = dirty; dirty = new Set();
    // 一个订阅者出错不拦着后面的：每个都照样收到这一轮的话题，错误记到控制台
    for (const s of [...subs]) if (subs.has(s) && s.topics.some(t => [...changed].some(c => matches(t, c)))) {
      try { s.fn(changed); } catch (e) { console.error('重画出错', s.topics.join(','), e); }
    }
  }
  function emit(...topics) {
    topics.forEach(t => dirty.add(t));
    if (!queued) { queued = true; queueMicrotask(flush); }
  }
  function on(topics, fn) {
    const s = { topics: [].concat(topics), fn };
    subs.add(s);
    return () => subs.delete(s);
  }
  // 改界面状态：path 是 state 里的路径（比如 'ui.stage.page'），话题就是这个路径；quiet 只改不通知
  function set(path, value, quiet) {
    const ks = path.split('.'), last = ks.pop();
    ks.reduce((o, k) => o[k], state)[last] = value;
    if (!quiet) emit(path);
  }
  // 在 changed 里有没有落在这些话题下的
  const touched = (changed, ...topics) => [...changed].some(c => topics.some(t => matches(t, c)));

  const st = state, ui = state.ui;
  let seq = 0;
  const newId = p => `${p}${(++seq).toString(36)}${clock().toString(36).slice(-3)}`;
  // 切换指挥、移除设备时一并释放旧路径。不从最近一件任务猜测用户的选择。
  const defaultSel = () => {
    ui.stage.flow = {};
    return { t: 'overview' };
  };

  /* ---------- 设置、页面 ---------- */
  const views = {
    setView(v) {
      if (!v) return false;
      // 点了当前页也算用户自己碰过导航：之后读到的检查结果不再把人跳去接入页
      ui.moved = true;
      const wasGuide = ui.guide.open;
      if (wasGuide) { ui.guide.open = false; ui.guide.manual = false; }
      if (ui.view === v && !wasGuide) return false;
      ui.view = v;
      emit('ui.view', ...(wasGuide ? ['ui.guide'] : []));
      return true;
    },
    openGuide({ step } = {}) {
      ui.guide.open = true;
      ui.guide.manual = true;
      restoreGuideRoute(ui);
      ui.guide.step = step || guideResumeStep(st, ui.guide);
      ui.guide.plans = null;
      ui.guide.planErr = '';
      ui.guide.demoStage = 0;
      emit('ui.guide', 'ui.view');
    },
    closeGuide(targetView = '') {
      const wasOpen = ui.guide.open;
      ui.guide.open = false;
      ui.guide.manual = false;
      ui.guide.demoStage = 0;
      if (targetView) {
        ui.moved = true;
        ui.view = targetView;
      }
      if (wasOpen || targetView) emit('ui.guide', 'ui.view');
    },
    skipGuide() {
      ui.guide.skipped = true;
      ui.guide.open = false;
      ui.guide.manual = false;
      ui.guide.demoStage = 0;
      ui.moved = true;
      emit('ui.guide', 'ui.view');
      return be.setServer?.(['guide', 'skipped'], true);
    },
    setGuide(patch) {
      Object.assign(ui.guide, patch);
      emit('ui.guide');
    },
    // 改一项设置：界面马上换；应用模式下非外观的那几项（刘海、额度显示、查密钥）由后端存进应用的设置，返回它的 Promise
    setSetting(k, v) {
      st.settings[k] = v; emit('settings.' + k);
      if (k === 'notch' || k === 'secrets') methods.hud('idle');
      return be.persistSetting?.(k, v);
    },
    // 数据整份换过之后（应用推来的新数据）：选中的东西没了就退回默认
    afterData() {
      const sel = ui.stage.sel;
      if ((sel.t === 'session' && !by(st, sel.id)) || (sel.t === 'agent' && !st.DEV[sel.d]) || (sel.t === 'you' && !isYou(st))) { ui.stage.sel = defaultSel(); emit('ui.stage.sel'); }
      methods.clampQueue();
      // 一打开时检查结果没读到、后来读到了：用户还没换过页、还差几步，就到接入页（只跳这一次）
      if (!ui.landed && st.SETUP) {
        ui.landed = true;
        if (!ui.moved && ui.view === 'stage' && landingView(st) === 'conn') {
          ui.view = 'conn';
          if (shouldAutoGuide(st, saved)) {
            ui.guide.open = true;
            restoreGuideRoute(ui);
            ui.guide.step = guideResumeStep(st, ui.guide);
            emit('ui.guide');
          }
          emit('ui.view');
        }
      } else if (ui.guide.open && !ui.guide.forced && !ui.guide.manual && isGuideSkipped(st)) {
        // 同步到服务端“已跳过”设置时不再自动停留
        ui.guide.open = false;
        emit('ui.guide', 'ui.view');
      }
    },
    // 等你的一队变短了：选中的那件别越界；刘海停在“等你处理”而队空了就收起
    clampQueue() { ui.hud.q = Math.max(0, Math.min(ui.hud.q, st.Q.length - 1)); if (ui.hud.state === 'confirm' && !st.Q.length) methods.hud('idle'); },
  };

  /* ---------- 指挥台 ---------- */
  const stage = {
    setPage(i) {
      ui.stage.page = i;
      ui.stage.sel = defaultSel();
      emit('ui.stage.page', 'ui.stage.sel', 'ui.stage.flow');
    },
    select(sel, flow = {}) { ui.stage.sel = sel; ui.stage.flow = flow; emit('ui.stage.sel', 'ui.stage.flow'); },
    toggleStageInsp(open) { ui.stage.insp = open === undefined ? !ui.stage.insp : !!open; emit('ui.stage.insp'); },
    // 远程设备在指挥那页上展开或收起
    setOpen(d, open) { ui.open[d] = open; emit('ui.open'); },
    markPetBad(a) { ui.petBad[a] = true; emit('art'); },
  };

  /* ---------- 接入页的界面状态 ---------- */
  const conn = {
    togglePlan() { ui.conn.plan = !ui.conn.plan; emit('ui.conn.plan'); },
    toggleModelPanel(key) { ui.conn.mp = ui.conn.mp === key ? '' : key; emit('ui.conn.mp'); },
    // 接入页卡片和检查清单的展开/收起（记在这台电脑上，刷新数据不收起）
    toggleConnAg(a, open) { const next = open === undefined ? !ui.conn.open.ag[a] : !!open; if (next) ui.conn.open.ag[a] = true; else delete ui.conn.open.ag[a]; emit('ui.conn.open'); },
    toggleConnDev(d, open) { const next = open === undefined ? !ui.conn.open.dev[d] : !!open; if (next) ui.conn.open.dev[d] = true; else delete ui.conn.open.dev[d]; emit('ui.conn.open'); },
    toggleConnSetup(open) { ui.conn.open.setup = open === undefined ? !ui.conn.open.setup : !!open; emit('ui.conn.open'); },
    toggleConnStorage(open) { ui.conn.open.storage = open === undefined ? !ui.conn.open.storage : !!open; emit('ui.conn.open'); },
    toggleConnChg(open) { ui.conn.open.chg = open === undefined ? !ui.conn.open.chg : !!open; emit('ui.conn.open'); },
    // 接入页 agent 卡片上的“设置”（交给它的活怎么跑），同时只开一个
    toggleAgentPanel(a) { ui.conn.ap = ui.conn.ap === a ? '' : a; emit('ui.conn.mp'); },
    // 远程设备卡片上的“设置”（中继站）；同时只开一台的。rdel 是点了一次“删除”、等再点一次确认的那条
    toggleDevPanel(d) { ui.conn.dp = ui.conn.dp === d ? '' : d; ui.conn.rdel = ''; emit('ui.conn.mp'); },
    askRelayDelete(id) { ui.conn.rdel = id; emit('ui.conn.mp'); },
    // 移除设备先确认：rm 是等确认的那台
    askRemove(d) { ui.conn.rm = d; emit('ui.conn.rm'); },
    cancelRemove() { ui.conn.rm = ''; emit('ui.conn.rm'); },
    // 添加设备的面板
    openSheet() {
      const link = st.SETUP?.capabilities?.remote === false ? 'ssh' : 'codex';
      ui.conn.sheet = { step: 1, link, only: link === 'codex', apps: ['claude', 'cursor'], name: '', host: '', port: '', os: 'unix', alias: '', mp: '' };
      emit('ui.conn.sheet');
    },
    closeSheet() { ui.conn.sheet = null; emit('ui.conn.sheet'); },
    sheetSet(patch) { Object.assign(ui.conn.sheet, patch); emit('ui.conn.sheet'); },
    sheetToggleApp(a) { const sh = ui.conn.sheet; sh.apps = sh.apps.includes(a) ? sh.apps.filter(x => x !== a) : [...sh.apps, a]; emit('ui.conn.sheet'); },
    // 输入框打字：只记下来，不重画输入框
    sheetText(field, v) { if (ui.conn.sheet) { ui.conn.sheet[field] = v; emit('sheetText'); } },
  };

  /* ---------- 分派规则、任务的界面状态 ---------- */
  const pages = {
    setTry(v) { ui.route.try = v; emit('ui.route.try'); },
    // 流向图上亮哪条：i 是规则的序号（-1 不亮，-2 是“其他的”），to 亮哪家，fb 走的是不是改派那条线
    setHit(i, to = '', fb = false) { Object.assign(ui.route, { hit: i, hitTo: to, hitFb: fb }); emit('ui.route.hit'); },
    openTask(id) { ui.tasks.open = id; emit('ui.tasks'); },
    /* ---------- 频道 ---------- */
    setChan(id) { if (ui.chan.id !== id) { ui.chan.id = id; ui.chan.focus = ''; ui.chan.focusKind = ''; } emit('ui.chan'); },
    keepTaskFolder(id, ch) {
      if (!id || !ch || ch.conv || !ch.id?.startsWith('p:')) return;
      const folders = ui.chan.taskFolders;
      folders[id] = ch.key ? ch.name : '';
      const keys = Object.keys(folders);
      for (const k of keys.slice(0, Math.max(0, keys.length - 250))) delete folders[k];
      emit('ui.chan.taskFolders', 'T');
    },
    // 从别处点开一件任务：没在看“全部”就翻到它所在的频道，滚过去亮一下
    chanFocus(taskId, kind = '') {
      const t = st.T.find(x => x.id === taskId); if (!t) return;
      if (ui.chan.id !== 'all' || kind) ui.chan.id = taskChan(st, t);
      ui.chan.focus = taskId; ui.chan.focusKind = kind; emit('ui.chan');
    },
    // 交给谁也按频道各记一份（和草稿一样）：没发出的那几个换频道再回来还在
    picksOf(id = ui.chan.id) { return ui.chan.picks[id] || []; },
    // 收件人行可以删，未确认的发件状态仍属于原频道、原会话。重新选中也要先核对。
    setPicks(list, id = ui.chan.id) {
      const c = ui.chan;
      delete c.draftTargets[id];
      if (list.length) {
        for (const m of list) if (m.uncertain) (c.unchecked[id] ??= new Set()).add(recipientId(m));
        c.picks[id] = list.map(m => c.unchecked[id]?.has(recipientId(m)) ? { ...m, uncertain:true } : m);
      } else {
        if (c.picks[id]?.length && c.drafts[id]?.trim()) c.requirePick[id] = true;
        delete c.picks[id];
      }
      emit('ui.chan.picks');
    },
    confirmRecipient(index, id = ui.chan.id) {
      const next = pages.picksOf(id).slice(), item = next[index];
      if (!item?.uncertain) return;
      ui.chan.unchecked[id]?.delete(recipientId(item));
      if (!ui.chan.unchecked[id]?.size) delete ui.chan.unchecked[id];
      next[index] = { ...item, uncertain:false };
      pages.setPicks(next, id);
    },
    chanPick(m, id = ui.chan.id) { const xs = pages.picksOf(id); if (!xs.some(x => recipientId(x) === recipientId(m))) pages.setPicks([...xs, m], id); ui.chan.mode = 'task'; emit('ui.chan.picks'); },
    chanUnpick(i, id = ui.chan.id) { pages.setPicks(pages.picksOf(id).filter((_, j) => j !== i), id); },
    chanMode(mode) { ui.chan.mode = mode; emit('ui.chan.picks'); },
    // 输入框里的字按频道各记一份，换频道不带过去
    chanDraft(v, id = ui.chan.id) {
      const c = ui.chan;
      if (!v) { delete c.drafts[id]; delete c.draftTargets[id]; return; }
      // 从开始输入就固定默认收件人，防止回信或设备刷新途中把草稿交给另一条会话。
      if (v.trim() && !c.drafts[id]?.trim() && !c.picks[id]?.length && c.mode === 'task') {
        const ch = channelsOf(st, c.extra).find(x => x.id === id);
        if (ch) c.draftTargets[id] = targetsOf(st, ch, []).map(m => pinRecipient(st, ch, m));
      }
      c.drafts[id] = v;
    },
    draftOf(id = ui.chan.id) { return ui.chan.drafts[id] || ''; },
    // 发完清草稿：要通知输入框跟着清（打字不发话题，这个发）
    clearDraft(id = ui.chan.id) { delete ui.chan.drafts[id]; delete ui.chan.draftTargets[id]; delete ui.chan.requirePick[id]; emit('ui.chan.draft'); },
    chanSeen(id, n) { if ((ui.chan.seen[id] || 0) !== n) { ui.chan.seen[id] = n; emit('ui.chan.seen'); } },
    togglePeople() { ui.chan.people = !ui.chan.people; emit('ui.chan'); },
    // 把一个对话拉进频道（0.3a 只记在这个页面里，刷新就没了）
    chanPull(id, sid) { const xs = (ui.chan.extra[id] ??= []); if (!xs.includes(sid)) xs.push(sid); emit('ui.chan'); },
    // 留言：只记在频道里，不送给任何 agent
    chanNote(id, text) {
      const now = clock(), live = st.mode === 'live', demoTime = live ? '' : st.DEMO.clock;
      (st.NOTES[id] ??= []).push({
        id: newId('n-'),
        seq: seqNow(st, now) + (st.NOTES[id].length * 1e-3),
        get time() { return live ? fmtTime(now) : demoTime; },
        text,
      });
      emit('NOTES');
    },
    setTaskFilter(f) { ui.tasks.filter = f; emit('ui.tasks'); },
  };

  /* ---------- 刘海（演示里用网页画；应用里刘海是原生的，这几样只给派活前选对象用） ---------- */
  const hud = {
    // 刘海面板：idle 收起、overview 悬停总览、confirm 等你处理、reply 回信到了、compose 快速派活。pin 为假时鼠标移开就收起
    hud(state, pin = true) { ui.hud.state = state; ui.hud.pinned = pin && state !== 'idle'; emit('ui.hud'); },
    hudSel(i) { ui.hud.q = i; emit('ui.hud'); },
    hudStep(d) { const n = st.Q.length; if (n) { ui.hud.q = (ui.hud.q + d + n) % n; emit('ui.hud'); } },
    // 打开快速派活。target 预先选好的对象，mode new 新开对话 / msg 发给 session 那个对话。应用模式由后端换成打开原生刘海
    compose({ target, mode = 'new', session = '' } = {}) {
      if (target && isAcp(agOf(target))) { mode = 'new'; session = ''; }
      Object.assign(ui.hud, { mode, session, auto: !target, suggest: '' });
      if (target) ui.hud.target = target;
      hud.hud('compose');
    },
    // ACP 停用后保留原选择并阻止发送，不能把给它的项目内容悄悄转给 Codex。
    target() {
      const k = ui.hud.target;
      if (!takes(st, k) && !isAcp(agOf(k))) ui.hud.target = `codex@${st.home}`;
      return ui.hud.target;
    },
    // 手动选了对象：不再按规则自动换；换到别的对象就不是发给原来那个对话了
    setTarget(k) {
      ui.hud.target = k; ui.hud.auto = false;
      if (ui.hud.mode === 'msg' && keyOf(by(st, ui.hud.session) || {}) !== k) ui.hud.mode = 'new';
      emit('ui.hud');
    },
    // 每个对象各记一份选过的模型和思考强度；没选过就用它在接入里配的
    pickOf(k) {
      if (isAcp(agOf(k))) return { m: '', t: '' };
      return (ui.hud.pick[k] ??= (() => {
        const [a, d] = k.split('@'), c = (st.CONN[d] || []).find(x => x.a === a), list = st.MODELS[a] || [];
        const m = c && (list.some(x => x[0] === c.model) || c.model?.startsWith('group/')) ? c.model : list[0]?.[0] || '', lv = levelsOf(st, a, m);
        return { m, t: lv.includes(c?.think) ? c.think : midLevel(lv) };
      })());
    },
    pickModel(m) { const k = hud.target(), p = hud.pickOf(k), lv = levelsOf(st, agOf(k), m); p.m = m; if (!lv.includes(p.t)) p.t = midLevel(lv); emit('ui.hud'); },
    pickThink(t) { hud.pickOf(hud.target()).t = t; emit('ui.hud'); },
    // 打字：记下来；按规则算出建议的对象，没手动选过对象（也不是发给某个对话）时直接换过去。建议是指挥自己做、它又接不了活时不换
    setDraft(v) {
      ui.hud.draft = v;
      const res = v.trim() ? routeOf(st, v, 'you') : { r: null }, k = res.r && takes(st, res.to) ? res.to : '';
      ui.hud.suggest = k;
      if (k && ui.hud.auto && ui.hud.mode === 'new' && k !== ui.hud.target) { ui.hud.target = k; emit('hudTarget'); }
      emit('draft');
    },
  };

  /* ---------- 额度（magpie 的读数，两种模式都由 data/magpie.js 换） ---------- */
  const quota = {
    // 换一整份额度。mpq 是 { state, ver, at, cards }；quiet 只换数据不通知（数字没变、只是读取时间变了）
    setQuota(sub, mpq, quiet) {
      for (const k in st.SUB) delete st.SUB[k];
      Object.assign(st.SUB, sub);
      Object.assign(st.MPQ, mpq);
      if (!quiet) emit('SUB');
    },
  };

  const methods = { ...views, ...stage, ...conn, ...pages, ...hud, ...quota };
  // 后端：拿到状态、发话题、时钟、起 id、默认选中和上面这些界面方法，返回“真的去做”的那些方法
  const be = backend({ state, ui, emit, on, clock, newId, defaultSel, m: methods });
  Object.assign(methods, be);
  // 暂时不用某个 agent：duration 是 hour / today / manual，空串是恢复。只改 snooze 这一项，接入配置不动
  methods.snooze = (a, duration, reason = '') => {
    const now = clock();
    return be.setServer(['snooze', snoozeId(a)], duration ? { at: now, until: untilOf(duration, now), reason: cleanReason(reason) } : null);
  };
  return { state, on, emit, set, flush, touched, clock, ...methods };
}
