// 演示后端：在内存里模拟“真的去做”。数据来自 data/mock.js，方法马上返回结果。
// 应用模式换成 backend/live.js，方法名和返回的样子一样（那边返回 Promise）。
// ctx 是 store 给的：state、ui、emit、clock、newId、defaultSel，m 是 store 的界面方法（hud、target、pickOf……）。
import { AGENTS, AG, APP, catText, isAcp, ACP_COMMANDS, LIVE } from '../core/labels.js';
import { briefTitle } from '../core/md.js';
import { accessOf, destination } from '../core/destination.js';
import { singleTurn, channelParams, channelName } from '../core/channels.js';
import { by, keyOf, agOf, dvOf, levelsOf, midLevel, qInfo, qDevs, nameOf, tById, leadSession, leadsOf, isLead, askOn, isPaused, online, endOf, removalImpact, validLead, validLeads, cleanName, customModelsOf, isCut, cutNote } from '../core/names.js';
import { targets, takes, routeOf, kindOf, selfLead } from '../core/route.js';
import { snoozeId, snoozeOf } from '../core/snooze.js';
import { rankDispatch, readOnlyReceiver, stayLocal, taskTypes } from '../core/smart-rank.js';
import { kindsIn, maskSecrets } from '../core/secrets.js';
import { t, tk, lazy } from '../i18n.js';
import { IMAGE_ID, IMAGE_WORDS, intentOf } from '../core/assistant.js';
import { setAt, agentsFromWire, toWire, mcpPresent, acpConn, claudeConn, sshConnections } from './adapt.js';
import { demoSshLoft } from '../data/ssh-demo.js';
import { CATALOG, FILES, WRAPPER, demoAfter, demoAgents, demoChanges } from '../data/agents-demo.js';
import { outputsKeep, baseOf } from '../core/outputs.js';

const DEMO_IMG = { 'empty-state-1.png': 'art/manor/hall-day.jpg', 'empty-state-2.png': 'art/manor/hall-night.jpg',
  'pigeon-mark.png': 'assets/mark.png', 'codex-done.png': 'art/manor/codex/done.png', 'claude-work.png': 'art/manor/claude/work.png',
  'cursor-idle.png': 'art/manor/cursor/idle.png', 'codex-think.png': 'art/manor/codex/think.png' };
import { setupStatus } from '../core/setup.js';
import { GROK_ACP_PLACE, GROK_ACP_PROVIDER, isAcpPlace } from '../core/names.js';

// 界面重画时按当前语言取词，保留状态里原有的字符串接口。
function setText(row, field, key, vars) {
  Object.defineProperty(row, field, { configurable: true, enumerable: true, get: () => t(key, vars) });
}

export function createDemo({ state: st, ui, emit, clock, newId, defaultSel, m }) {
  let seq = 0;
  const fresh = !!st.DEMO?.fresh; // ?fresh=1：全新安装，只有 Claude Code 和 Codex，还没改过别的应用的文件
  const guide = !!st.DEMO?.guide; // ?guide=1：引导预览
  const grok = st.DEMO?.grok === true || new URLSearchParams(globalThis.location?.search).get('grok') === '1';
  // 应用模式也借用这个后端的规则编辑方法，示例变更只填给演示里的两件任务。
  if (st.mode === 'demo') {
    st.MODELS.claude = [];
    // 接入页还没打开时也要清掉旧样例的接收能力。历史对话仍留在原设备上。
    for (const [dev, rows] of Object.entries(st.CONN)) {
      const c = rows.find(x => x.a === 'claude');
      if (!c) continue;
      if (dev === st.home) Object.assign(c, claudeConn(null, c.on));
      else Object.assign(c, { inn: 'nope', model: '', think: '' });
    }
    const art = tById(st, 't-7e3a'), audit = tById(st, 't-5c11');
    if (art) art.changes = { state: 'ok', concurrent: [], truncated: false,
      files: art.out.copied.map(path => ({ path: `.local/generated/${baseOf(path)}`, kind: 'added', preexisting: false })) };
    if (audit) audit.changes = { state: 'ok', files: [], concurrent: [], truncated: false };
  }
  const ag = { wire: null, chg: fresh || guide ? [] : demoChanges(clock()) }; // 演示里的 agent 列表和改过的文件
  const DEMO_HOME = '/Users/you';
  const FORBIDDEN_HOME_DIRS = new Set(['desktop', 'documents', 'downloads', 'pictures', 'movies', 'music', 'library', 'applications', 'public', 'sites']);
  const FORBIDDEN_HOME_TREES = ['.codex', '.claude', '.cursor', '.gemini', 'library/application support/pigeon'];
  const FORBIDDEN_EXACT = new Set(['/', '/users', '/applications', '/library', '/system', '/volumes', '/private', '/etc', '/usr', '/bin', '/sbin', '/var', '/opt', '/tmp', '/private/tmp', '/private/var', '/private/etc']);
  const FORBIDDEN_PREFIXES = ['/system/', '/bin/', '/sbin/', '/usr/'];
  function normPosix(p) {
    const out = [];
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return '/' + out.join('/');
  }
  function checkDemoDir(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return { ok: true, empty: true, display: '~/.config/pigeon', resolved: `${DEMO_HOME}/.config/pigeon` };
    if (/[\0\r\n]/.test(s)) return { ok: false, error: t('conn.storage.err.invalid') };
    if (s === '~') return { ok: false, error: t('conn.storage.err.forbidden') };
    if (!s.startsWith('/') && !s.startsWith('~/')) return { ok: false, error: t('conn.storage.err.notAbsolute') };
    const resolved = normPosix(s.startsWith('~/') ? `${DEMO_HOME}/${s.slice(2)}` : s);
    const lower = resolved.toLowerCase(), homeLower = DEMO_HOME.toLowerCase();
    if (FORBIDDEN_EXACT.has(lower) || FORBIDDEN_PREFIXES.some(p => lower.startsWith(p))) return { ok: false, error: t('conn.storage.err.forbidden') };
    if (lower.startsWith('/volumes/')) {
      const rest = lower.slice('/volumes/'.length);
      if (rest && !rest.includes('/')) return { ok: false, error: t('conn.storage.err.forbidden') };
    }
    if (lower === homeLower || homeLower.startsWith(lower + '/')) return { ok: false, error: t('conn.storage.err.forbidden') };
    if (lower.startsWith(homeLower + '/')) {
      const rel = lower.slice(homeLower.length + 1);
      if (!rel.includes('/') && FORBIDDEN_HOME_DIRS.has(rel)) return { ok: false, error: t('conn.storage.err.forbidden') };
      if (FORBIDDEN_HOME_TREES.some(tree => rel === tree || rel.startsWith(tree + '/'))) return { ok: false, error: t('conn.storage.err.forbidden') };
    }
    const display = resolved === DEMO_HOME ? '~' : resolved.startsWith(DEMO_HOME + '/') ? '~' + resolved.slice(DEMO_HOME.length) : resolved;
    return { ok: true, empty: false, display, resolved };
  }
  function buildDemoStorage() {
    const cfg = st.SRV?.storage || {};
    const keepDays = Math.max(1, Math.min(365, Math.round(Number(cfg.keepDays)) || 7));
    const configuredDataDir = typeof cfg.dataDir === 'string' ? cfg.dataDir.trim() : '';
    const dataDirDisplay = configuredDataDir || '~/.config/pigeon';
    const configuredTmpDir = typeof cfg.tmpDir === 'string' ? cfg.tmpDir.trim() : '';
    const tmpDirDisplay = configuredTmpDir || `${dataDirDisplay}/tmp`;
    const imageDir = (st.SRV?.codex?.imageDir && String(st.SRV.codex.imageDir).trim()) || '.local/generated';
    const outKeep = outputsKeep(st.SRV);
    return {
      ok: true,
      dataDir: dataDirDisplay,
      dataDirDisplay,
      defaultDataDir: '~/.config/pigeon',
      defaultDataDirDisplay: '~/.config/pigeon',
      configuredDataDir,
      envOverride: false,
      keepDays,
      tmpDir: tmpDirDisplay,
      tmpDirDisplay,
      configuredTmpDir,
      wrapper: '~/.config/pigeon/pigeon-mcp',
      hookScript: '~/.config/pigeon/codex-hook.sh',
      dshPatch: '~/.config/pigeon/dsh-mcp.patch.yml',
      imageDir,
      items: [
        { id: 'journal', path: `${dataDirDisplay}/journal.json`, display: `${dataDirDisplay}/journal.json`, size: 48200, files: 1, keep: 'days', keepDays },
        { id: 'bodies', path: `${dataDirDisplay}/bodies`, display: `${dataDirDisplay}/bodies`, size: 186000, files: 42, keep: 'days', keepDays },
        { id: 'answers', path: `${dataDirDisplay}/answers`, display: `${dataDirDisplay}/answers`, size: 312000, files: 30, keep: 'days', keepDays },
        { id: 'trails', path: `${dataDirDisplay}/trails`, display: `${dataDirDisplay}/trails`, size: 1240000, files: 24, keep: 'days', keepDays },
        { id: 'runs', path: `${dataDirDisplay}/runs`, display: `${dataDirDisplay}/runs`, size: 520000, files: 17, keep: 'days', keepDays },
        { id: 'outputs', path: `${dataDirDisplay}/outputs`, display: `${dataDirDisplay}/outputs`, size: 6830000, files: 9, keep: 'days', keepDays: outKeep },
        { id: 'tmp', path: tmpDirDisplay, display: tmpDirDisplay, size: 180, files: 1, keep: 'tmp' },
        { id: 'changes', path: `${dataDirDisplay}/changes`, display: `${dataDirDisplay}/changes`, size: 14800, files: 4, keep: 'entries', maxEntries: 300 },
        { id: 'images', path: imageDir, display: imageDir, dirs: [`~/Code/site/${imageDir}`], size: 4120000, files: 6, keep: 'forever' },
      ],
    };
  }
  st.STORAGE ??= buildDemoStorage();
  const end = s => ({ dev: s.dev, agent: s.agent, session: s.id === 'you' ? '' : s.id });
  const sshFixtures = new Map(), sshPending = new Map(), sshSeen = new Set();
  const ssh = s => st.DEV[s?.dev]?.link === 'ssh';
  function finishSSH(task, now) {
    const to = by(st, task.to);
    task.state = 'home'; task.ended = now;
    delete task.error; delete task.doing;
    setText(task, 'reply', 'conn.ssh.demoAnswer');
    if (to) { to.state = 'done'; delete to.activity; }
    sshPending.delete(task.id);
  }

  /* ---------- 任务怎么发出去 ---------- */
  const approvals = new WeakMap();
  const snoozeRecord = a => JSON.stringify(st.SRV?.snooze?.[snoozeId(a)]);
  // 送出去：对方开始干活
  function send(t) {
    const to = by(st, t.to);
    if (to && snoozeOf(st, to.agent, clock()) && approvals.get(t) !== snoozeRecord(to.agent)) {
      refuse(t, 'snoozed');
      return false;
    }
    approvals.delete(t);
    t.state = 'flying'; delete t.paused; t.dur = '0:01';
    if (to) { to.state = 'run'; to.activity = 'thinking'; setText(to, 'note', 'demo.session.received'); delete to.error; }
    if (t.via === 'ssh') {
      const interrupted = !sshSeen.has(to.dev);
      sshSeen.add(to.dev);
      t.state = 'delivered';
      setText(t, 'doing', 'conn.ssh.demoWorking');
      sshPending.set(t.id, { at: clock() + 3000, interrupted });
    }
    return true;
  }
  // 没发出：reason 见 labels.js 的 REASON。在等确认的那个对话回到空闲
  function refuse(t, reason) {
    if (!t) return;
    approvals.delete(t);
    t.state = 'refused'; t.reason = reason; delete t.paused;
    const to = by(st, t.to);
    if (to && to.state === 'wait') { to.state = 'idle'; setText(to, 'note', 'state.idle'); delete to.activity; }
  }
  // 一件新任务按规矩走：对方不在了、连不上就没发出；跨设备且规矩要问就排进等你的一队（asking）；暂停中先排着（queued + paused）；否则送出。
  // ask 为假表示已经问过了（放行转派、拆活时）。返回走到了哪一步
  function launch(t, { ask = true, fresh = false, snoozeOk = false } = {}) {
    const to = by(st, t.to), from = by(st, t.from);
    if (!to || !st.DEV[to.dev]) { refuse(t, 'no_target'); return 'no_target'; }
    if (to.agent === 'claude' && from.dev !== st.home && !ssh(to)) { refuse(t, 'no_target'); return 'no_target'; }
    if (singleTurn(st, to) && (to.dev !== st.home && !ssh(to) || !takes(st, keyOf(to)) || !fresh)) {
      refuse(t, 'no_target'); return 'no_target';
    }
    // 暂时停用中的不收新活，除非用户点了“这次照派”
    if (snoozeOf(st, to.agent, clock())) {
      if (!snoozeOk) { refuse(t, 'snoozed'); return 'snoozed'; }
      approvals.set(t, snoozeRecord(to.agent));
    }
    if (!online(st, to.dev)) { refuse(t, 'offline'); return 'offline'; }
    const askKind = t.access === 'edit' ? 'edit' : from.dev !== to.dev && askOn(st, 'cross') ? 'cross' : '';
    if (ask && askKind) {
      t.state = 'asking';
      // 新开的、或者闲着的对话：标成等你（它在等这件确认）；正在干活的不动
      if (fresh || to.state === 'idle' || to.state === 'done') { to.state = 'wait'; to.activity = 'waiting'; setText(to, 'note', 'demo.session.waitingForApproval'); }
      const found = kindsIn(t.body || t.title), now = clock();
      st.Q.push({ id: newId('q'), kind: askKind, band: t.id, from: end(from), to: end(to), preview: t.title.slice(0, 80), ...(t.why?.rule ? { rule: t.why.rule } : {}),
        created: now, deadline: now + st.settings.crossTimeoutSec * 1000,
        ...(askKind === 'edit' ? { project: to.cwd } : {}),
        ...(askKind === 'edit' || t.via === 'ssh' ? { text: t.body, chars: Array.from(t.body).length } : {}), ...(found.length ? { secrets: found } : {}) });
      return 'asking';
    }
    if (isPaused(st, to.dev)) { t.state = 'queued'; t.paused = true; if (fresh) setText(to, 'note', 'demo.session.queuedWhilePaused'); return 'paused'; }
    return send(t) ? 'flying' : 'snoozed';
  }
  // 给 agent@设备 找一个能接活的对话（不是指挥、不是子对话），没有就新开一个；fresh 为真时一定新开
  function sessionFor(k, title, model, fresh = false) {
    const L = leadSession(st), once = singleTurn(st, endOf(k));
    const s = !fresh && !once && st.S.find(x => keyOf(x) === k && !x.parent && x !== L && x.state !== 'error');
    if (s) return [s, false];
    const [a, d] = [agOf(k), dvOf(k)], c = (st.CONN[d] || []).find(x => x.a === a), gate = (st.CONN[d] || []).find(x => x.role === 'gate');
    const n = lazy({ id: newId('n'), agent: a, dev: d, title: Array.from(briefTitle(title)).slice(0, 24).join(''), state: 'idle', model: isAcp(a) || a === 'claude' ? '' : model?.m || c?.model || '', think: once ? '' : model?.t ?? c?.think ?? '', note: tk('demo.session.new'), ...(c?.role === 'via' && gate ? { via: gate.a } : {}) });
    if (a === 'claude') n.stub = true;
    st.S.push(n);
    return [n, true];
  }
  function newTask(from, to, title, extra = {}) {
    const t = { id: newId('t-'), time: st.DEMO.clock, created: clock(), from: from.id, to: to.id, kind: '派活', title: briefTitle(title), body: title, state: 'queued', dur: '', ...extra };
    st.T.unshift(t);
    return t;
  }
  // 转派、拆活放行后，新出来的任务（已经问过了，不再排队问）
  function addTask(from, k, title, why, extra = {}) {
    const [s, fresh] = sessionFor(k, title);
    return launch(newTask(from, s, title, { kind: '转派', why, ctx: { tokens: 800, window: 200000, files: [] }, ...extra }), { ask: false, fresh });
  }
  // 你派的活为什么给它：和规则的建议对照着打标签
  function whyFor(text, k) {
    const res = routeOf(st, text, 'you');
    if (!res.r) return lazy({ kind: 'lead', reason: tk('demo.why.assignedByYou') });
    const kind = kindOf(res, k);
    if (kind === 'quota' || kind === 'snooze') return { kind, rule: res.r.id, suggested: endOf(res.r.to) };
    if (kind === 'rule') return { kind, rule: res.r.id };
    return lazy({ kind: 'override', rule: res.r.id, suggested: endOf(res.to), reason: tk('demo.why.chosenByYou') });
  }

  /* ---------- 等你处理的一队 ---------- */
  // 放行或拦下：真的去做
  function perform(q, ok, opt = {}) {
    const x = qInfo(st, q);
    if (q.kind === 'cross' || (q.kind === 'edit' && x.t)) {
      if (!ok) { refuse(x.t, 'blocked'); return { msg: t('common.queueBlocked') }; }
      if (agOf(x.to) === 'claude' && (q.kind === 'edit' ? !takes(st, x.to) : x.t?.via !== 'ssh')) { refuse(x.t, 'no_target'); return { msg: t('chan.pick.unavailable') }; }
      const d = dvOf(x.to);
      if (!online(st, d)) {
        refuse(x.t, 'offline');
        const name = st.DEV[d]?.name;
        return { msg: name ? t('demo.queue.offline', { name }) : t('demo.queue.targetOffline') };
      }
      const masked = q.secrets?.length && (st.settings.secrets === 'mask' || opt.mask);
      if (x.t && !send(x.t)) return { msg: t('snooze.refused') };
      return { msg: t(masked ? 'demo.queue.releasedMasked' : 'demo.queue.released', { name: st.DEV[d].name }), fly: [x.from.agent, agOf(x.to)] };
    }
    if (q.kind === 'relay' || q.kind === 'edit') {
      if (!ok) return { msg: t('demo.queue.relayBlocked', { name: AG[x.from.agent].name }) };
      const r = q.kind === 'edit' ? addTask(x.from, x.to, x.text, lazy({ kind: 'lead', reason: tk('demo.why.assignedByYou') }), { access: 'edit', toCwd: q.project })
        : addTask(x.from, x.to, x.text, { kind: 'rule', rule: q.rule });
      return { msg: t(r === 'snoozed' ? 'snooze.refused' : r === 'no_target' ? 'chan.pick.unavailable' : r === 'offline' ? 'demo.queue.offline' : 'demo.queue.relayed', { name: nameOf(st, x.to) }) };
    }
    if (!ok) return { msg: t('demo.queue.splitBlocked') };
    x.parts.forEach(([k, v]) => addTask(x.from, k, v, lazy({ kind: 'lead', reason: tk('demo.why.splitApproved') })));
    return { msg: t('demo.queue.splitSent', { n: x.parts.length }) };
  }
  // 暂停解除后：放行过、排着的先送出去，暂停时直接派的也送出去
  function resume() {
    let n = 0;
    for (const q of [...st.Q]) if (q.paused && !qDevs(q).some(d => isPaused(st, d))) {
      st.Q.splice(st.Q.indexOf(q), 1);
      perform(q, true, q.opt || {});
      const task = tById(st, q.band);
      if (task?.state === 'refused') emit('Q', 'T', 'S');
      else n++;
    }
    for (const t of st.T) if (t.paused && t.state === 'queued' && !st.Q.some(q => q.band === t.id) && !isPaused(st, by(st, t.to)?.dev)) {
      const to = by(st, t.to);
      if (singleTurn(st, to) && !takes(st, keyOf(to))) {
        refuse(t, 'no_target'); emit('T', 'S'); continue;
      }
      if (send(t)) n++;
      else emit('T', 'S');
    }
    if (n) { m.clampQueue(); emit('Q', 'T', 'S'); }
    return n;
  }

  const ruleAt = id => st.RULES.find(r => r.id === id);

  // 旧演示调用传下标，只认初始样例的 ID，队列变化后不能用旧下标批准补位项。
  const sampleIDs = st.Q.map(q => q.id);
  const be = {
    advisorEnabled(on, gateway=false) {
      st.SRV = { ...st.SRV, advisor:{ enabled:on === true, magpie:!!(on && gateway) } };
      emit('SRV');
    },
    advisorAsk({message,agent}) {
      return {ok:true,agent,intent:intentOf(message),text:t('assistant.demoAdvice')};
    },
    assistantImages(action, token) {
      const before = JSON.stringify(st.RULES), idx = st.RULES.findIndex(r=>r.id===IMAGE_ID);
      const operation = idx < 0 ? 'add' : 'remove';
      if (action === 'preview') return {ok:true,operation,token:before,keywords:IMAGE_WORDS};
      if (token !== before || action !== operation) throw Error('stale');
      if (idx < 0) st.RULES.push({id:IMAGE_ID,when:t('assistant.imageLabel'),kw:IMAGE_WORDS,
        to:'codex@'+st.home,fb:'',ask:false,on:true,must:true,n:0,over:0});
      else st.RULES.splice(idx,1);
      emit('RULES');
      return {ok:true,operation};
    },
    /* ---------- 暂停、指挥 ---------- */
    // 全部暂停 / 继续。继续时把排着的送出去，返回 { paused, sent }
    togglePause() { st.paused.all = !st.paused.all; emit('paused'); return { paused: st.paused.all, sent: st.paused.all ? 0 : resume() }; },
    togglePauseDev(d) { st.paused.dev[d] = !st.paused.dev[d]; emit('paused'); return { paused: st.paused.dev[d], sent: st.paused.dev[d] ? 0 : resume() }; },
    // 指挥：支持多个；同时同步 st.lead 兼容旧读取方
    setLeads(list) {
      const next = validLeads(st, list);
      // 演示每家只选一个指挥入口，只有桌面 MCP 时不能显示成插件指挥。
      for (const lead of next) if (lead.agent === 'claude' && !st.CONN[lead.dev].find(c => c.a === 'claude').how.includes('plugin')) {
        lead.place = 'desktop';
      }
      st.leads = next;
      st.lead = next.length ? { kind: 'agent', ...next[0] } : { kind: 'you' };
      ui.stage.sel = defaultSel();
      emit('lead', 'ui.stage.sel');
      return true;
    },
    toggleLead(agent, dev = st.home, place = '') {
      if (agent === 'claude' && place === 'cli') return { ok: false, on: false };
      const cur = leadsOf(st);
      const on = !isLead(st, agent, dev);
      if (on && !validLeads(st, [{ agent, dev }]).length) return { ok: false, on: false };
      const next = on ? [...cur, { agent, dev }] : cur.filter(l => !(l.agent === agent && l.dev === dev));
      be.setLeads(next);
      return { ok: true, on };
    },
    // 兼容旧的单项设置：{ kind: 'agent', agent, dev } 或 { kind: 'you' }
    setLead(l) {
      if (!validLead(st, l)) return false;
      return be.setLeads(l.kind === 'you' ? [] : [{ agent: l.agent, dev: l.dev }]);
    },
    // 出错的对话重试：那台连不上就还是出错
    retrySession(id) {
      const s = by(st, id); if (!s || singleTurn(st, s)) return false;
      if (!online(st, s.dev)) { setText(s, 'error', 'demo.session.offline', { name: st.DEV[s.dev].name }); emit('S'); return false; }
      s.state = 'run'; s.activity = 'thinking'; setText(s, 'note', 'demo.session.retrying'); delete s.error;
      emit('S');
      return true;
    },
    // 跳回发起的对话：演示里不跳，返回一句提示
    openSession(id) {
      const s = by(st, id); if (!s) return '';
      return s.dev === st.home ? t('demo.session.openLocal', { app: APP[s.agent], title: s.title }) : t('demo.session.openRemote', { title: s.title });
    },
    // 设置里刘海的演示按钮：演示里就是网页画的刘海
    notchDemo(state) { m.hud(state); },

    /* ---------- 设备和接入 ---------- */
    // v 为 null 是取消：不改，但要重画把输入框换回去。清空就恢复原来的名字
    renameDevice(d, v) {
      const D = st.DEV[d]; if (!D) return null;
      const old = D.name;
      if (v != null) {
        D.name = cleanName(v) || D.def;
        if (D.name !== D.def) st.NAMES[d] = D.name; else delete st.NAMES[d];
      }
      emit('DEV');
      return v != null && D.name !== old ? t(cleanName(v) ? 'common.deviceRenamed' : 'common.deviceNameRestored', { name: D.name }) : null;
    },
    // 连不连得上（设置里“演示：断开”用）
    setOnline(d, on) { if (st.DEV[d]) { st.DEV[d].online = on; emit('DEV'); } },
    // 接入页、指挥台的“重试”：把那台连回来
    reconnect(d) {
      if (st.DEV[d]?.link === 'ssh') return be.checkSSH(d);
      be.setOnline(d, true);
      return t('demo.device.reconnected', { name: st.DEV[d].name });
    },
    checkSSH(d) {
      const fixture = sshFixtures.get(d);
      if (!fixture || st.DEV[d]?.configured === false) return null;
      st.CONN[d] = sshConnections(fixture.agents);
      st.DEV[d].checked = clock();
      be.setOnline(d, true);
      return t('conn.ssh.connected');
    },
    setSSHReceive(accept) {
      st.SRV = { ...st.SRV, remote: { accept } };
      emit('SRV');
    },
    toggleConn(d, a) { const c = st.CONN[d].find(x => x.a === a); c.on = !c.on; emit('DEV'); },
    // 接入页里改一个 agent 的默认模型、思考强度。刘海派活那边记的选择跟着作废，下次按新的默认来
    setConnModel(d, a, mdl) {
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c || a === 'claude' || (c.singleTurn && isAcp(a))) return null;
      c.model = mdl; const lv = levelsOf(st, a, mdl); if (!lv.includes(c.think)) c.think = midLevel(lv);
      delete ui.hud.pick[`${a}@${d}`]; emit('DEV');
      return c;
    },
    setConnThink(d, a, t) {
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c || c.singleTurn) return null;
      c.think = t; delete ui.hud.pick[`${a}@${d}`]; emit('DEV');
      return c;
    },
    // 自己填的模型名（演示里只记在页面上）
    addCustomModel(d, a, name) {
      if (isAcp(a) || a === 'claude') return null;
      const m = String(name || '').trim().slice(0, 80); if (!m) return null;
      const k = `${a}@${d}`, cur = customModelsOf(st, a, d);
      if ((st.MODELS[a] || []).some(x => x[0] === m) || cur.includes(m)) return t('common.customModelExists', { model: m });
      st.CUSTOMM = { ...(st.CUSTOMM || {}), [k]: [...cur, m] }; emit('DEV');
      return t('demo.model.added', { model: m });
    },
    removeCustomModel(d, a, m) {
      const k = `${a}@${d}`; st.CUSTOMM = { ...(st.CUSTOMM || {}), [k]: customModelsOf(st, a, d).filter(x => x !== m) };
      const c = (st.CONN[d] || []).find(x => x.a === a); if (c && c.model === m) c.model = '';
      emit('DEV'); return t('demo.model.removed', { model: m });
    },
    openRelay() { return t('demo.relay.cannotOpen'); },
    // 接入页里各 agent 的设置（演示）：只记在页面上，形状和应用的设置文件一样
    setServer(path, v) {
      if (path[0] === 'storage' && (path[1] === 'dataDir' || path[1] === 'tmpDir')) {
        const chk = checkDemoDir(v);
        if (!chk.ok) return Promise.reject(new Error(chk.error));
      }
      st.SRV = st.SRV && typeof st.SRV === 'object' ? st.SRV : {};
      setAt(st.SRV, path, v);
      if (path[0] === 'storage' || path[0] === 'outputs' || (path[0] === 'codex' && ['imageDir', 'imageCopy'].includes(path[1]))) {
        st.STORAGE = buildDemoStorage();
        emit('SRV', 'STORAGE');
      } else {
        emit('SRV');
      }
      return null;
    },
    smartSuggest(text) {
      if (st.SRV?.dispatch?.smart === false || !text.trim() || stayLocal(text)) return null;
      const rule = routeOf(st, text);
      if (rule.r || rule.steps.some(step => step.st === 'gone')) return null;
      const now = clock();
      const self = selfLead(st);
      const candidates = targets(st).filter(key => dvOf(key) === st.home && key !== self).map(key => {
        const agent = toWire(agOf(key));
        return { agent, quota: st.SUB[key]?.left, readOnly: readOnlyReceiver(st.SRV, agent),
          paused: isPaused(st, st.home) || !!snoozeOf(st, agOf(key), now) };
      });
      const outcomes = { home: 'answered', failed: 'failed', lost: 'noReply' };
      const records = st.T.flatMap(task => {
        const to = by(st, task.to), outcome = outcomes[task.state];
        if (!outcome || to?.dev !== st.home || task.kind === '回信' || task.verification) return [];
        const types = task.out?.files?.length ? ['imageMake'] : taskTypes(task.body || task.title);
        return [{ agent: toWire(to.agent), conversation: to.id, outcome, types, at: task.ended ?? task.created ?? st.DEMO.at, review: task.review }];
      });
      return rankDispatch(text, candidates, records, now, st.LOW);
    },
    reloadStorage() { st.STORAGE = buildDemoStorage(); emit('STORAGE'); return st.STORAGE; },
    moveStorage(to) {
      const chk = checkDemoDir(to);
      if (!chk.ok) return { ok: false, error: chk.error };
      const cur = checkDemoDir(st.SRV?.storage?.dataDir || '');
      if (cur.resolved === chk.resolved) return { ok: false, error: t('conn.storage.err.same') };
      st.SRV = st.SRV && typeof st.SRV === 'object' ? st.SRV : {};
      const val = chk.display === '~/.config/pigeon' ? '' : String(to || '').trim();
      setAt(st.SRV, ['storage', 'dataDir'], val);
      st.STORAGE = buildDemoStorage();
      emit('SRV', 'STORAGE');
      return { ok: true, from: cur.display, to: chk.display, toDisplay: chk.display, dataDir: val, moved: 118 };
    },
    resetStorageDir() {
      st.SRV = st.SRV && typeof st.SRV === 'object' ? st.SRV : {};
      setAt(st.SRV, ['storage', 'dataDir'], '');
      st.STORAGE = buildDemoStorage();
      emit('SRV', 'STORAGE');
      return { ok: true, dataDir: '', defaultDataDirDisplay: '~/.config/pigeon', volume: '' };
    },
    recoverStorageMove() {
      st.STORAGE = buildDemoStorage();
      emit('STORAGE');
      return { ok: true, recovered: true, storage: st.STORAGE };
    },
    abandonStorageMove() {
      st.STORAGE = buildDemoStorage();
      emit('STORAGE');
      return { ok: true, abandoned: true, fromDisplay: '~/.config/pigeon', toDisplay: '', inOldDir: [], inNewDir: [], fromAccessible: true, toAccessible: true };
    },
    setMcp(client, enable) {
      const M = st.MCP || (st.MCP = { clients: {} }); M.clients = { ...M.clients, [client]: { ...(M.clients?.[client] || {}), installed: !!enable } };
      emit('DEV'); return t(enable ? 'demo.mcp.enabled' : 'demo.mcp.disabled', { name: AG[client === 'deepseek' ? 'dsh' : client]?.name || client });
    },
    /* ---------- 接入 agent（演示）：在页面上模拟添加、移除、试一下和改过的文件，不碰任何文件 ---------- */
    reloadAgents() {
      ag.wire ??= demoAgents(clock(), { fresh, grok, guide });
      for (const w of ag.wire.agents) {
        if (w.claudeCode) {
          const enabled = !!w.added?.places.includes('cli');
          Object.assign(w.claudeCode, { enabled, login: enabled ? 'ok' : 'unknown' });
        }
        if (w.acp) {
          w.acp.enabled = !!w.added?.places.includes('acp');
          if (w.id === 'cursor') {
            const selected = w.acp.enabled && w.added?.acpProvider === GROK_ACP_PROVIDER;
            const available = selected ? w.status[GROK_ACP_PLACE].available : !fresh && !guide && !grok;
            w.acp = { enabled: w.acp.enabled, available, command: selected ? 'grok agent stdio' : ACP_COMMANDS.cursor,
              ...(selected ? { provider: GROK_ACP_PROVIDER } : {}) };
          }
        }
        for (const s of Object.values(w.status)) if (s.kind !== 'manual') s.configured = !!s.present;
      }
      st.AGS = agentsFromWire(ag.wire);
      // 本机一行行的接入跟着“已添加”走：加了的出现，移除的去掉（原来就有的几家用 mock 里写好的那一行）
      const home = st.CONN[st.home] || (st.CONN[st.home] = []);
      for (const f of [...st.AGS.list, ...st.AGS.custom]) {
        const i = home.findIndex(c => c.a === f.a);
        if (f.added && (f.acp || f.claudeCode)) {
          const c = (f.acp ? acpConn : claudeConn)(f, home[i]?.on ?? true);
          if (i < 0) home.push(c); else home[i] = c;
          continue;
        }
        if (f.added && i < 0) {
          const how = f.receive === 'text' || f.a === 'dsh' ? ['cli']
            : f.a === 'codex' ? ['codexapp'] : f.a === 'antigravity' ? ['agentapi'] : ['mcp'];
          home.push({ a: f.a, how, ...(f.receive === 'text' ? { singleTurn: true } : {}),
            out: 'nope', inn: f.receive === 'none' || (f.receive === 'text' && !f.detected) ? 'nope' : 'yes', on: true, model: '', think: '' });
        }
        if (f.added && f.receive !== 'text' && f.a !== 'claude' && f.a !== 'dsh') {
          const c = home.find(x => x.a === f.a);
          const ok = f.custom ? !!f.seen : mcpPresent(f);
          c.out = ok ? 'yes' : 'nope';
          if (f.receive === 'none') c.inn = 'nope';
          if (f.receive !== 'none') c.how = [...c.how.filter(h => h !== 'mcp'), ...(ok ? ['mcp'] : [])];
        }
        if (f.added && f.a === 'dsh' && f.seen?.from === 'config') {
          const c = home.find(x => x.a === 'dsh');
          c.out = 'yes'; c.how = [...new Set([...c.how, 'mcp'])];
        }
        if (!f.added && i >= 0) home.splice(i, 1);
      }
      emit('DEV');
      return st.AGS;
    },
    planAgent({ agent, places = [], name = '' }) {
      if (agent === 'other' || /^x-/.test(agent)) {
        const id = /^x-/.test(agent) ? agent : 'x-' + String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
        if (id === 'x-') return { ok: false, error: t('demo.agents.needName') };
        if (agent === 'other' && ag.wire?.custom.some(x => x.id === id)) return { ok: false, error: t('access.duplicate') };
        const args = ['--client', id];
        return { ok: true, agent: id, custom: true, name, files: [], manual: [{ id: 'manual', label: t('agents.custom.manualLabel'),
          json: JSON.stringify({ mcpServers: { pigeon: { command: WRAPPER, args } } }, null, 2), command: `${WRAPPER} ${args.join(' ')}`,
          toml: `[mcp_servers.pigeon]\ncommand = "${WRAPPER}"\nargs = ["--client", "${id}"]\n` }] };
      }
      const f = CATALOG.find(x => x.id === agent); if (!f) return { ok: false, error: t('demo.agents.unknown', { agent }) };
      if (places.includes(GROK_ACP_PLACE) && (places.length !== 1 || agent !== 'cursor' || !grok)) {
        return { ok: false, error: catText('agents.grokAcp.unavailable', 'Grok Build 本机接活当前不可用。') };
      }
      const pick = f.places.filter(p => p.kind !== 'manual' && (places.length ? places.includes(p.id) : !p.optional));
      const files = pick.map(p => {
        const original = FILES[p.file] ?? null;
        const after = demoAfter(f, p, original);
        const already = !!ag.wire?.agents.find(x => x.id === agent)?.status[p.id]?.present;
        return { place: p.id, label: p.label, file: p.file, kind: p.kind, before: already ? after : original,
          after, exists: already || original != null, already, same: already, restart: p.restart || '' };
      });
      const manual = f.places.filter(p => p.kind === 'manual' && (places.length ? places.includes(p.id) : !p.optional || p.id === 'mcp')).map(p => ({ id: p.id, label: p.label, how: p.how || '',
        commands: p.id === 'cli' || p.id === GROK_ACP_PLACE ? [] : p.id === 'acp' ? [ACP_COMMANDS[agent]] : f.id === 'claude' ? ['/plugin marketplace add /Applications/Pigeon.app/Contents/Resources/plugin', '/plugin install pigeon@pigeon'] : [`${WRAPPER} --client ${f.id} --place ${p.id}`] }));
      return { ok: true, agent: f.id, name: f.name, files, manual };
    },
    addAgent(body) {
      const p = be.planAgent(body); if (!p.ok) return p;
      ag.wire ??= demoAgents(clock(), { fresh, grok, guide });
      const changes = {};
      const now = clock(), places = [...p.files.map(x => x.place), ...p.manual.map(x => x.id)];
      const grokSelected = places.includes(GROK_ACP_PLACE);
      const storedPlaces = places.map(id => id === GROK_ACP_PLACE ? 'acp' : id);
      if (p.custom) ag.wire.custom.push({ id: p.agent, name: p.name, custom: true, color: '#9aa0a6', letter: String(p.name).slice(0, 2), receive: 'none', added: { at: now, places: [], by: 'app' }, prefs: { send: body.send || 'ask', read: body.read || 'off' }, seen: null, places: [], status: {}, snippets: p.manual[0] });
      else {
        const w = ag.wire.agents.find(x => x.id === p.agent);
        const provider = grokSelected ? GROK_ACP_PROVIDER : places.includes('acp') ? undefined : w.added?.acpProvider;
        const changed = storedPlaces.some(id => !w.added?.places.includes(id)) || p.files.some(fp => !fp.same)
          || w.added?.acpProvider !== provider;
        w.added = w.added ? { ...w.added, ...(changed ? { changedAt: now } : {}), places: [...new Set([...w.added.places, ...storedPlaces])] }
          : { at: now, places: storedPlaces, by: 'app' };
        // 演示里当作用户已经在 DeepSeek Harness 里加好 MCP 并新开过对话
        if (p.agent === 'deepseek' && places.includes('mcp')) { w.seen = { from: 'config', at: now, place: 'mcp' }; }
        if (provider) w.added.acpProvider = provider;
        else delete w.added.acpProvider;
        if (w.receive !== 'text' && ((!w.acp && !w.claudeCode) || p.files.length)) w.prefs = { ...w.prefs, ...(body.send ? { send: body.send } : {}), ...(body.read ? { read: body.read } : {}) };
        for (const fp of p.files.filter(fp => !fp.same)) { w.status[fp.place] = { ...w.status[fp.place], present: true }; changes[fp.place] = `demo-${++seq}`; ag.chg.unshift({ id: changes[fp.place], at: now, file: fp.file, get why() { return t('demo.chg.add', { name: p.name, place: catText(`agents.${p.agent}.place.${fp.place}`, fp.label) }); }, agent: p.agent, op: 'add', effect: 'add', now: 'same', beforeText: fp.before, afterText: fp.after }); }
      }
      be.reloadAgents(); if (st.CHG) be.loadChanges();
      return { ok: true, agent: p.agent, results: p.files.map(x => ({ place: x.place, file: x.file, ok: true, changed: !x.same, change: changes[x.place] || '' })), manual: p.manual };
    },
    removeAgent({ agent, places = [] }) {
      ag.wire ??= demoAgents(clock(), { fresh, grok, guide });
      const c = ag.wire.custom.findIndex(x => x.id === agent);
      if (c >= 0) {
        ag.wire.custom.splice(c, 1);
        st.CONN[st.home] = st.CONN[st.home].filter(row => row.a !== agent);
      }
      const w = ag.wire.agents.find(x => x.id === agent);
      if (w) {
        for (const [pid, s0] of Object.entries(w.status)) if (s0.present && (!places.length || places.includes(pid))) {
          s0.present = false; const fp = CATALOG.find(x => x.id === agent).places.find(x => x.id === pid);
          const before = FILES[fp.file] ?? '';
          ag.chg.unshift({ id: `demo-${++seq}`, at: clock(), file: fp.file, get why() { return t('demo.chg.remove', { name: w.name, place: fp.label }); }, agent, op: 'remove', effect: 'remove', now: 'same', beforeText: demoAfter(w, fp, before), afterText: before });
        }
        const dropGrok = places.includes(GROK_ACP_PLACE) && w.added?.acpProvider === GROK_ACP_PROVIDER;
        const left = w.added?.places.filter(x => places.length && !places.includes(x) && !(dropGrok && x === 'acp'));
        w.added = left?.length ? { ...w.added, changedAt: clock(), places: left } : null;
        if (w.added && !left.includes('acp')) delete w.added.acpProvider;
      }
      const curLeads = leadsOf(st);
      const lostSender = w?.claudeCode && !w.added?.places.some(p => p === 'plugin' || p === 'desktop');
      if ((!w?.added || lostSender) && curLeads.some(l => l.dev === st.home && toWire(l.agent) === agent)) {
        const next = curLeads.filter(l => l.dev !== st.home || toWire(l.agent) !== agent);
        st.leads = next;
        st.lead = next.length ? { kind: 'agent', ...next[0] } : { kind: 'you' };
        emit('lead');
      }
      be.reloadAgents(); if (st.CHG) be.loadChanges();
      return { ok: true, agent, results: [] };
    },
    // 演示里的自测也只验证入口。由用户单独模拟客户端连接或首单往返。
    simulateHandshake(agent) {
      if (st.mode !== 'demo' || !ag.wire) return;
      const w = [...ag.wire.custom, ...ag.wire.agents].find(x => x.id === agent);
      const place = w?.places.find(p => w.status[p.id]?.configured);
      if (!w?.added || (!w.custom && !place)) return;
      w.seen = { at: clock(), from: 'config', clientName: w.name, place: place?.id || '' };
      be.reloadAgents();
    },
    simulateVerification() {
      if (st.mode !== 'demo') return;
      const { route, steps } = setupStatus(st);
      if (!route?.lead || !route.agent || steps.some(s => s.id !== 'verify' && !s.ok)) return;
      const { lead, agent, via, place } = route, at = clock();
      const other = (st.SETUP.checked || []).filter(v => v.lead !== lead || v.agent !== agent || v.place !== place || v.via !== via);
      st.SETUP.checked = [{ lead, agent, via, place, started: at, at }, ...other];
      emit('SETUP');
      return true;
    },
    testAgent(agent, places) {
      if (agent === 'minimax') return { ok: false, agent, error: t('conn.how.minimax.out') };
      const w = (ag.wire?.agents || []).find(x => x.id === agent) || (ag.wire?.custom || []).find(x => x.id === agent);
      if (w?.claudeCode && places?.includes('cli')) {
        const { enabled, available, login } = w.claudeCode;
        return { ok: enabled && available && login === 'ok', agent, claudeCode: { ...w.claudeCode } };
      }
      if (places?.some(isAcpPlace) || agent === 'opencode') {
        if (!w?.acp?.enabled) return { ok: false, agent, error: t('agents.acp.disabled') };
        if (places?.includes(GROK_ACP_PLACE) && w.acp.provider !== GROK_ACP_PROVIDER)
          return { ok: false, agent, error: t('agents.acp.disabled') };
        if (!w.acp.available) return { ok: false, agent, error: t('agents.acp.missing', { command: w.acp.command }) };
        return { ok: true, agent, protocolVersion: 1 };
      }
      return { ok: true, agent, tools: ['pigeon_whoami', 'pigeon_agents', 'pigeon_rules', 'pigeon_lofts', 'pigeon_new', 'pigeon_send', 'pigeon_wait', 'pigeon_read', 'pigeon_stop', 'pigeon_conversation', 'pigeon_log', 'pigeon_models'], seen: w?.seen || null };
    },
    // 演示里模拟把缺命令或没登录的 agent 准备好
    demoFixAgent(a) {
      if (st.mode !== 'demo') return;
      ag.wire ??= demoAgents(clock(), { fresh, grok, guide });
      const wid = toWire(a);
      const w = ag.wire.agents.find(x => x.id === wid);
      if (w) {
        w.detected = true;
        if (w.acp) w.acp.available = true;
        if (w.claudeCode) { w.claudeCode.available = true; w.claudeCode.login = 'ok'; }
        if (w.receive === 'text') w.login = 'ok';
      }
      if (a === 'antigravity') st.AGY_CLI = true;
      if (a === 'codex' && st.SETUP) st.SETUP.codex = { ...st.SETUP.codex, found: true, loggedIn: true, via: 'authFile' };
      be.reloadAgents();
      emit('SETUP');
    },
    setAgentPref(id, k, v) {
      if (id === 'minimax' || id === 'opencode') return null;
      ag.wire ??= demoAgents(clock(), { fresh, grok, guide });
      const w = [...ag.wire.agents, ...ag.wire.custom].find(x => x.id === id); if (w) w.prefs = { ...w.prefs, [k]: v };
      be.reloadAgents(); return null;
    },
    // 列表里的一笔照原样带着 getter（“为什么改”读的时候才取词，换了语言跟着变），只去掉三份原文
    loadChanges() { st.CHG = { ...(st.CHG || {}), list: ag.chg.map(e => { const o = Object.defineProperties({}, Object.getOwnPropertyDescriptors(e)); delete o.beforeText; delete o.afterText; delete o.currentText; return o; }), busy: false, err: '' }; emit('CHG'); },
    showChange(id) { const e = ag.chg.find(x => x.id === id); return e ? { ...e, currentText: e.currentText ?? (e.now === 'same' ? e.afterText : e.currentText) } : null; },
    restoreChange(id, force = false) {
      const e = ag.chg.find(x => x.id === id); if (!e) return { ok: false, error: t('demo.chg.noSuch') };
      if (e.op === 'legacy' && !force) return { ok: false, needForce: true, error: t('demo.chg.legacyNeedForce') };
      e.restoredBy = `demo-${++seq}`;
      const how = e.now === 'same' || e.op === 'legacy' ? 'whole' : 'surgical';
      ag.chg.unshift({ id: e.restoredBy, at: clock(), file: e.file, get why() { return t('demo.chg.restore', { id: e.id, why: e.why }); }, agent: e.agent, op: 'restore', effect: e.effect === 'add' ? 'remove' : 'add', now: 'same', beforeText: e.currentText ?? e.afterText, afterText: how === 'whole' ? e.beforeText : (e.currentText || '').replace(/,\n\s*"pigeon"[\s\S]*?\n\s*\]\n\s*\}/, '') });
      const w = ag.wire?.agents.find(x => x.id === e.agent);
      const place = w?.places.find(p => p.file === e.file);
      if (place) {
        const present = e.effect === 'remove';
        w.status[place.id].present = present;
        const remaining = new Set(w.added?.places || []);
        if (present) remaining.add(place.id); else remaining.delete(place.id);
        const initial = e.op === 'add' && Math.abs(e.at - w.added?.at) < 60000;
        w.added = remaining.size || (w.added && w.receive !== 'none' && !initial)
          ? { ...(w.added || { at: clock(), by: 'restore' }), changedAt: clock(), places: [...remaining] } : null;
        be.reloadAgents();
        if (!w.added) be.setLeads(leadsOf(st).filter(l => l.dev !== st.home || toWire(l.agent) !== e.agent));
      }
      be.loadChanges();
      return { ok: true, how, note: t(how === 'whole' ? 'demo.chg.restoredWhole' : 'demo.chg.restoredSurgical') };
    },
    loadCodexHooks() { emit('HOOKS'); },
    // 连接检查（演示）：点哪一步的“重新检查”就当那一步做好了（插件先“装好了还没连上”，再点一次连上）；回还差几步
    recheckSetup(id) {
      const S0 = st.SETUP;
      if (!S0) return setupStatus(st);
      if (id === 'node') S0.node = { ok: true, path: '/opt/homebrew/bin/node', version: 'v24.11.1', zstd: true, manager: 'brew', hint: '' };
      if (id === 'claude') S0.claudePlugin = { installed: true, hookReceived: !!S0.claudePlugin?.installed };
      if (id === 'codex') S0.codex = { ...S0.codex, found: true, loggedIn: true, via: 'authFile' };
      emit('SETUP');
      return setupStatus(st);
    },
    setCodexHooks(enable) { st.HOOKS = lazy({ ...(st.HOOKS || {}), installed: !!enable, working: !!enable, detail: tk(enable ? 'demo.hooks.received' : 'demo.hooks.notInstalled') }); emit('HOOKS'); return st.HOOKS; },
    // 中继站（演示）：示例数据在 mock 里，换、归档、删除只改页面上的
    loadRelay() { emit('RELAY'); },
    // 一件任务的过程（演示）：照任务内容编几步，在做的最后一步是“在做”
    loadTrail(id) {
      st.TRAIL ??= {};
      const t = st.T.find(x => x.id === id);
      if (!t) return;
      const trail = ['minimax', 'claude'].includes(by(st, t.to)?.agent) ? { steps: [], total: 0, source: 'demo', note: '' } : demoTrail(t);
      st.TRAIL[id] = lazy({ ...trail, busy: false, err: '', state: t.state, at: Date.now() });
      emit('TRAIL');
    },
    reviewTask(id, accepted) {
      const task = tById(st, id);
      if (!task || task.state !== 'home' || !task.reply?.trim()) return null;
      task.review = { accepted, by: 'user', updated: Math.max(clock(), (task.review?.updated || 0) + 1) };
      emit('T');
      return { ok: true, id, review: task.review };
    },
    // 一件任务的全文：演示里正文就是要发的内容或标题，回信就是 reply
    loadFull(band) {
      st.FULL ??= {};
      const t = st.T.find(x => x.id === band);
      if (t) st.FULL[band] = { body: t.body || t.title, answer: t.reply || '', busy: false, err: '', state: t.state };
      emit('FULL');
    },
    // 派活产出（演示）：图换成仓库里的；访达打不开；复制到项目只改页面上的
    outputUrl: (id, p) => DEMO_IMG[baseOf(p)] || '',
    revealOutput(id, p) { return t('demo.outputs.reveal', { name: baseOf(p) }); },
    copyOutputs(id) {
      const task = st.T.find(x => x.id === id), o = task?.out;
      if (!o || !o.outputs.length) return Promise.reject(new Error(t('outputs.copy.none')));
      const cwd = by(st, task.to)?.cwd || by(st, task.from)?.cwd || '/Users/demo/Code/pigeon';
      const dir = `${cwd}/${String(st.SRV?.codex?.imageDir || '.local/generated').replace(/^\/+|\/+$/g, '')}`;
      o.copied = o.outputs.map(p => `${dir}/${baseOf(p)}`); o.files = [...o.copied];
      emit('T');
      return { ok: true, copied: o.copied, files: o.files };
    },
    relayDo(action, id, host = '') {
      const R = st.RELAY, row = R.relays.find(r => r.id === id);
      if (action === 'use') {
        if (host) { if (id) R.byHost = { ...R.byHost, [host]: id }; else { const b = { ...R.byHost }; delete b[host]; R.byHost = b; } } else R.shared = id;
        R.relays.forEach(r => { r.shared = r.id === R.shared; r.hosts = Object.keys(R.byHost).filter(h => R.byHost[h] === r.id); });
      } else if (row) {
        if (row.shared || row.hosts.length) return Promise.reject(new Error(t('demo.relay.inUse')));
        if (action === 'delete') R.relays = R.relays.filter(r => r !== row); else row.archived = action === 'archive';
      }
      emit('RELAY');
      if (action === 'use') return id ? t('demo.relay.changed', { title: row?.title || id }) : t('demo.relay.useShared');
      const key = { archive: 'demo.relay.archived', unarchive: 'demo.relay.unarchived', delete: 'demo.relay.deleted' }[action];
      return key ? t(key) : null;
    },
    // 一键接入本机全部。返回改之前的样子，撤回时交回来
    applyPlan() {
      const before = (st.CONN[st.home] || []).map(c => c.on);
      ui.conn.plan = false; (st.CONN[st.home] || []).forEach(c => (c.on = true)); emit('DEV', 'ui.conn.plan');
      return before;
    },
    undoPlan(before) { (st.CONN[st.home] || []).forEach((c, i) => (c.on = before[i] ?? c.on)); emit('DEV'); },
    // 指挥在那台上时不让删，返回 null
    removeDevice(d) {
      const D = st.DEV[d]; if (!D) return null;
      if (D.link === 'ssh') {
        D.configured = false; D.online = false; delete st.CONN[d];
        ui.conn.rm = '';
        emit('DEV', 'ui.conn.rm');
        return D.name;
      }
      const imp = removalImpact(st, d);
      if (imp.isLead) return null;
      const f = st.FOUND.find(x => x.name === D.host);
      for (let i = st.Q.length - 1; i >= 0; i--) {
        const q = st.Q[i], t = q.band && tById(st, q.band), sess = t && [by(st, t.from), by(st, t.to)];
        if (q.from.dev === d || qDevs(q).includes(d) || (sess && sess.some(s => s?.dev === d))) st.Q.splice(i, 1);
      }
      delete st.DEV[d]; delete st.CONN[d]; if (f) f.added = false;
      for (let i = st.S.length - 1; i >= 0; i--) if (st.S[i].dev === d) {
        const id = st.S[i].id; st.S.splice(i, 1);
        for (let j = st.T.length - 1; j >= 0; j--) if (st.T[j].from === id || st.T[j].to === id) st.T.splice(j, 1);
      }
      // 选中的对话跟着没了就退回指挥
      const sel = ui.stage.sel;
      if ((sel.t === 'session' && !by(st, sel.id)) || (sel.t === 'agent' && sel.d === d)) ui.stage.sel = defaultSel();
      ui.conn.rm = '';
      m.clampQueue();
      emit('DEV', 'S', 'T', 'Q', 'ui.stage.sel', 'ui.conn.rm');
      return D.name;
    },
    addDevice() {
      const sh = ui.conn.sheet, codex = sh.link === 'codex', viaMp = sh.link === 'magpie', id = 'd' + clock().toString(36);
      if (sh.link === 'ssh') {
        const host = sh.host.trim(), peer = Object.keys(st.DEV).find(k => st.DEV[k].link === 'ssh' && st.DEV[k].host === host) || newId('ssh-');
        const def = host.split('@').pop(), fixture = demoSshLoft(sh.os);
        sshFixtures.set(peer, fixture);
        st.DEV[peer] = { name: cleanName(sh.alias) || def, def, host, os: fixture.os, projects: fixture.projects, link: 'ssh', configured: true };
        be.checkSSH(peer);
        ui.conn.fresh = peer;
        m.toggleConnDev(peer, true);
        m.closeSheet();
        return st.DEV[peer].name;
      }
      const f = st.FOUND.find(x => x.name === sh.name), mf = st.MP_FOUND.find(x => x.id === sh.mp);
      const host = viaMp ? mf.host : codex ? sh.name : sh.host.trim().split('@').pop();
      st.DEV[id] = { name: cleanName(sh.alias) || host, def: host, host, os: viaMp ? mf.os : codex ? f.os : 'linux', link: sh.link, online: true, mp: viaMp ? mf.id : undefined };
      if (viaMp) {
        mf.added = true;
        st.CONN[id] = AGENTS.filter(a => a !== 'claude' && sh.apps.includes(a) && mf.apps.includes(a)).map(a => ({ a, how: ['viamagpie'], out: 'part', inn: 'yes', on: true }));
      } else {
        if (f) f.added = true;
        const apps = AGENTS.filter(a => a !== 'claude' && sh.apps.includes(a));
        st.CONN[id] = codex && sh.only
          ? [{ a: 'codex', role: 'gate', how: ['inapp'], out: 'nope', inn: 'yes', on: true }, ...apps.filter(a => a !== 'codex').map(a => ({ a, role: 'via', how: ['viacodex'], out: 'nope', inn: 'part', on: true }))]
          : apps.map(a => ({ a, how: codex ? ['mcp', 'hook'] : ['ssh'], out: codex ? 'part' : 'nope', inn: 'part', on: true }));
      }
      st.CONN[id].forEach(c => {
        if (isAcp(c.a)) c.inn = 'nope';
        [c.model, c.think] = st.DEF_MODEL[c.a];
      });
      ui.conn.fresh = id; ui.conn.sheet = null;
      emit('DEV', 'ui.conn.sheet');
      return st.DEV[id].name;
    },

    /* ---------- 分派规则 ---------- */
    toggleRule(id) { const r = ruleAt(id); r.on = !r.on; emit('RULES'); },
    // when、kw 是打字，只发 ruleText；交给谁、改派、问不问发 RULES
    setRule(id, f, v) {
      const r = ruleAt(id); if (!r) return;
      r[f] = f === 'ask' || f === 'must' ? v === '1' || v === true : v;
      emit(f === 'when' || f === 'kw' ? 'ruleText' : 'RULES');
    },
    addRule(to) {
      const r = { id: 'r' + clock().toString(36) + (++seq), when: '', kw: '', to: to || targets(st)[0] || `claude@${st.home}`, fb: '', ask: false, on: true, must: false, n: 0, over: 0 };
      st.RULES.push(r); emit('RULES');
      return r;
    },
    delRule(id) { const i = st.RULES.findIndex(r => r.id === id); const [r] = st.RULES.splice(i, 1); ui.route.hit = -1; emit('RULES', 'ui.route.hit'); return r; },
    restoreRule(r, i) { if (st.RULES.some(x => x.id === r.id)) return; st.RULES.splice(Math.min(i, st.RULES.length), 0, r); ui.route.hit = -1; emit('RULES', 'ui.route.hit'); },
    moveRule(from, to) { st.RULES.splice(to, 0, st.RULES.splice(from, 1)[0]); emit('RULES'); },
    setLow(v) { st.LOW = v; emit('RULES'); },
    toggleRule2(id) { const r = st.RULES2.find(x => x.id === id); r.on = !r.on; emit('RULES2'); },
    // 下拉的那几条。跨设备等几秒（xto）也是设置里的 crossTimeoutSec，写进提示的原文要跟着变
    setRule2(id, v) {
      const r = st.RULES2.find(x => x.id === id); r.v = v; emit('RULES2');
      if (id === 'xto') { st.settings.crossTimeoutSec = v; emit('settings.crossTimeoutSec'); }
    },

    /* ---------- 任务 ---------- */
    // 没回音、没人理、连不上的重发：新任务带 retry_of，照样按规矩走。返回走到了哪一步
    retryTask(id, { snoozeOk = false } = {}) {
      const o = tById(st, id); if (!o) return null;
      let to = by(st, o.to);
      if (to?.agent === 'claude' && (to.dev !== st.home || !takes(st, keyOf(to)) || by(st, o.from)?.dev !== st.home)) return { result: 'no_target' };
      const fresh = singleTurn(st, to);
      if (fresh) {
        const cwd = to.cwd;
        [to] = sessionFor(keyOf(to), o.title);
        if (cwd && (isAcp(to.agent) || o.access)) to.cwd = cwd;
      }
      if (to && to.state === 'error') { to.state = 'idle'; delete to.error; setText(to, 'note', 'state.idle'); }
      const t = newTask(by(st, o.from) || by(st, 'you'), to || { id: o.to }, o.title, { kind: o.kind, body: o.body, why: o.why, ctx: o.ctx, ...(o.access ? { access: o.access, ...(o.toCwd ? { toCwd: o.toCwd } : {}) } : {}), retry_of: o.id });
      if (to?.agent === 'claude' && o.channel) t.channel = o.channel;
      const r = launch(t, { fresh, snoozeOk });
      ui.tasks.open = t.id;
      if (r === 'asking') { ui.hud.q = st.Q.length - 1; }
      emit('T', 'S', 'Q', 'ui.tasks');
      return { result: r, task: t };
    },

    // 停下一件还没结束的活（演示：只改状态，说一句做到哪了）
    stopTask(id) {
      const o = tById(st, id); if (!o || !(['queued', 'flying', 'delivered'].includes(o.state) || o.unsure || o.via === 'ssh' && o.state === 'lost')) return null;
      sshPending.delete(id);
      if (o.via === 'ssh') { st.Q = st.Q.filter(q => q.band !== id); m.clampQueue(); }
      o.state = 'stopped'; o.ended = clock(); delete o.unsure; delete o.doing; delete o.paused;
      setText(o, 'error', 'demo.task.stopped');
      const to = by(st, o.to);
      if (to && to.state === 'run') { to.state = 'idle'; delete to.activity; setText(to, 'note', 'state.idle'); }
      emit('T', 'S', ...(o.via === 'ssh' ? ['Q'] : []));
      return { ok: true, detail: t('demo.task.stopped') };
    },
    recoverTask(id) {
      const task = tById(st, id), job = sshPending.get(id);
      if (task?.via !== 'ssh' || task.state !== 'lost' || !job) return null;
      finishSSH(task, clock());
      be.loadFull(id);
      emit('T', 'S');
      return task.state;
    },

    /* ---------- 刘海上派活、等你的一队 ---------- */
    // 发出：生成一件任务（发件人是你），按规矩走：跨设备且要问就排进等你的一队，暂停中先排着，否则送出。
    // 返回 { empty } 或 { result, task, fresh }，提示由调用的一方说
    send({ snoozeOk = false } = {}) {
      const v = ui.hud.draft.trim(), k = m.target();
      if (!v) return { empty: true };
      if (agOf(k) === 'claude' && (dvOf(k) !== st.home || !takes(st, k))) return { result: 'no_target' };
      if (isAcp(agOf(k)) && dvOf(k) !== st.home) return { result: 'no_target' };
      const p = m.pickOf(k), msgTo = ui.hud.mode === 'msg' && by(st, ui.hud.session);
      const [to, fresh] = msgTo && !singleTurn(st, msgTo) && keyOf(msgTo) === k ? [msgTo, false] : sessionFor(k, v, p);
      const t = newTask(by(st, 'you'), to, v, { why: whyFor(v, k), ctx: { tokens: Math.max(200, v.length * 40), window: 200000, files: [] } });
      const result = launch(t, { fresh, snoozeOk });
      ui.hud.draft = ''; ui.hud.suggest = '';
      if (result === 'asking') { ui.hud.q = st.Q.length - 1; m.hud('confirm'); } else m.hud('idle');
      emit('T', 'S', 'Q', 'draft');
      return { result, task: t, fresh };
    },
    // 频道里发出去：targets 是 @ 了谁（没 @ 时页面已经换成指挥），每个各派一件，发件人是你。
    // 0.3a 正文就是你写的这句；以后（0.3b）会附上频道背景：成员名单和最近几条的摘要
    chanSend({ targets, text, chan, snoozeAgents = [] }) {
      const v = text.trim();
      if (!v || !targets.length) return { empty: true };
      const results = targets.map(x => {
        const k = x.k || keyOf(x), once = singleTurn(st, endOf(k));
        const peer = ssh(endOf(k));
        if (peer && (x.session || !takes(st, k)) || !peer && (once || isAcp(agOf(k))) && (dvOf(k) !== st.home || !takes(st, k))) return { result: 'no_target' };
        const given = !once && !x.fresh && x.session && by(st, x.session);
        const { model, effort } = channelParams(st, x);
        const body = peer ? maskSecrets(v) : v;
        const [to, fresh] = given && keyOf(given) === k ? [given, false] : sessionFor(k, body, { m: model, t: effort || '' }, true);
        const target = { ...x, session:'', fresh, dev:to.dev, agent:to.agent };
        const at = destination(st, chan, target)?.selected, access = fresh ? accessOf(st, chan, target) : '';
        if (access && access !== 'text' && !at) return { result: 'no_target' };
        const textOnly = to.agent === 'minimax' || access === 'text';
        if (fresh && at && !textOnly && !to.cwd) to.cwd = at.path;
        const why = x.lead && !x.picked ? lazy({ kind: 'lead', reason: tk('demo.why.channelLeader') }) : whyFor(v, k);
        const t = newTask(by(st, 'you'), to, body, { why, ctx: { tokens: Math.max(200, v.length * 40) + 900, window: 200000, files: [] } });
        // 单次文本没有可续聊的项目会话，目录只用于把记录留在当前频道。
        // 在对话频道里派的活留在那条对话的频道
        if (chan?.conv) t.conv = chan.conv;
        if (access && !textOnly) t.access = access;
        if (peer) { t.via = 'ssh'; to.noResume = true; m.keepTaskFolder(t.id, chan); }
        else if (to.agent === 'claude') t.channel = channelName(chan, st.home);
        else if (textOnly && at) t.toCwd = at.path;
        return { result: launch(t, { fresh, snoozeOk: snoozeAgents.includes(to.agent) }), task: t, fresh };
      });
      emit('T', 'S', 'Q');
      return { results };
    },
    // 放行或拦下指定请求，暂停中放行的沿用这次选定的正文。
    qDo(id, ok, opt = {}) {
      if (Number.isInteger(id)) id = st.Q[id]?.id === sampleIDs[id] ? sampleIDs[id] : null;
      const i = st.Q.findIndex(q => q.id === id), q = st.Q[i];
      if (!id || !q || (!q.paused && q.deadline != null && q.deadline <= clock())) return { msg: t('queue.err.gone') };
      if (opt.auto && q.kind !== 'relay') return { msg: t('queue.err.gone') };
      if (ok && isCut(q)) return { msg: cutNote(q) };
      if (ok && q.paused) return { msg: t('demo.queue.alreadyReleased') };
      if (ok && q.kind !== 'split') {
        const x = qInfo(st, q), text = q.text || x.text, mode = st.settings.secrets;
        const mask = opt.mask || ((mode === 'mask' || (mode === 'warn' && !opt.raw)) && (q.secrets?.length || kindsIn(text).length));
        if (mask) {
          opt = { ...opt, mask: true };
          q.text = maskSecrets(text);
          q.preview = maskSecrets(q.preview);
          if (x.t) {
            x.t.body = q.text;
            x.t.title = maskSecrets(x.t.title);
          }
        }
      }
      if (ok && q.kind === 'relay' && opt.auto) {
        const rule = st.RULES2.find(x => x.id === 'relay');
        if (rule) rule.on = false;
        emit('RULES2');
      }
      if (ok && qDevs(q).some(d => isPaused(st, d))) {
        q.paused = true; q.opt = opt;
        const task = q.band && tById(st, q.band);
        if (task) { task.state = 'queued'; task.paused = true; }
        emit('Q', 'T');
        return { msg: t('demo.queue.heldWhilePaused') };
      }
      st.Q.splice(i, 1);
      const r = perform(q, ok, opt);
      if (ok && q.kind === 'relay' && opt.auto) r.msg = t('notch.queue.autoRelay.tip');
      m.clampQueue();
      emit('Q', 'T', 'S');
      return r;
    },
    // 转派以后不再问：关掉协作规矩里那一条，再放行这一件
    qAuto(id) { return be.qDo(id, true, { auto: true }); },
    // 到期仍未确认的任务记成 timeout。
    expire(now = clock()) {
      const out = [];
      let changed = false;
      for (const [id, job] of sshPending) {
        const task = tById(st, id);
        if (!task || now < job.at || task.state !== 'delivered') continue;
        if (job.interrupted) {
          task.state = 'lost'; task.ended = now; delete task.doing;
          setText(task, 'error', 'tasks.ssh.noReply');
        } else finishSSH(task, now);
        changed = true;
      }
      for (let i = st.Q.length - 1; i >= 0; i--) {
        const q = st.Q[i];
        if (!['cross', 'edit'].includes(q.kind) || q.paused || !q.deadline || q.deadline > now) continue;
        st.Q.splice(i, 1);
        const t = q.band && tById(st, q.band);
        refuse(t, 'timeout');
        out.push(t || { title: q.preview });
      }
      if (out.length) { m.clampQueue(); emit('Q', 'T', 'S'); }
      else if (changed) emit('T', 'S');
      return out;
    },
    // 演示：来一件转派或拆活。规矩开着就排进等你的一队，关了直接做
    incoming(kind) {
      const ev = structuredClone(st.DEMO[kind]);
      const ask = kind === 'edit' || (kind === 'relay' ? askOn(st, 'relay') : askOn(st, 'split') && ev.parts.length >= 3);
      const q = { id: newId('q'), kind, ...ev, created: clock() };
      if (ask) { st.Q.push(q); ui.hud.q = st.Q.length - 1; m.hud('confirm'); emit('Q'); return { asked: true }; }
      const r = perform(q, true);
      emit('Q', 'T', 'S');
      return { asked: false, msg: r.msg };
    },
  };
  // 快速派活保留已选的 Claude。接收停用时阻止发送，不让通用回退把草稿交给别家。
  if (st.mode === 'demo') {
    const { target, compose, pickOf, pickModel, pickThink } = m;
    const selected = () => agOf(ui.hud.target || '') === 'claude';
    be.target = () => selected() ? ui.hud.target : target();
    be.compose = (opts = {}) => compose(opts.target && agOf(opts.target) === 'claude' ? { target: opts.target } : opts);
    be.pickOf = k => agOf(k) === 'claude' ? { m: '', t: '' } : pickOf(k);
    be.pickModel = v => { if (!selected()) pickModel(v); };
    be.pickThink = v => { if (!selected()) pickThink(v); };
  }
  return be;
}

// 演示里的过程：几步读、跑、改，加一两句话。在做的停在中间某一步
function demoTrail(task) {
  // 双指挥预览用路径对应的进度。文字评审和画面构思不会生成改文件、跑测试等无关记录。
  if (task.id === 't-brief' || task.parent_id === 't-brief' || task.chain === 'csv' || task.id === 'csv-tests') {
    const live = LIVE.includes(task.state);
    const steps = [
      { k:'say', text:task.title, s:'ok' },
      { k:'say', text:(live ? task.doing : task.reply) || task.title, s:live ? 'run' : 'ok' },
    ];
    return { steps, total:steps.length, source:'demo', note:'' };
  }
  // 示例的过程也跟着界面语言（词表的 sample.trail.*）
  const all = [
    { k: 'say', text: t('sample.trail.start', { title: task.title }), s: 'ok' },
    { k: 'tool', text: t('sample.trail.read'), s: 'ok' },
    { k: 'tool', text: t('sample.trail.search'), s: 'ok' },
    { k: 'think', text: t('sample.trail.think'), s: 'ok' },
    { k: 'tool', text: t('sample.trail.edit'), s: 'ok' },
    { k: 'tool', text: t('sample.trail.run'), s: 'err', out: t('sample.trail.runFail') },
    { k: 'say', text: t('sample.trail.fix'), s: 'ok' },
    { k: 'tool', text: t('sample.trail.editTest'), s: 'ok' },
    { k: 'tool', text: t('sample.trail.run'), s: 'ok' },
    { k: 'say', text: task.reply || t('sample.trail.done'), s: 'ok' },
  ];
  const live = LIVE.includes(task.state), bad = ['lost', 'failed', 'stopped'].includes(task.state);
  const n = ['queued', 'asking', 'refused'].includes(task.state) ? 0 : live || bad ? 3 + (task.id.charCodeAt(task.id.length - 1) % 5) : all.length;
  // 在做的停在最后一步；没回音的最后一步没做完
  const steps = all.slice(0, n).map((s, i) => (i === n - 1 && (live || bad) ? { ...s, s: live ? 'run' : 'err' } : s));
  const note = n ? (bad ? t('demo.trail.stopped') : '') : t(task.state === 'refused' ? 'demo.trail.notSent' : 'demo.trail.notStarted');
  return { steps, total: steps.length, source: 'demo', note };
}
