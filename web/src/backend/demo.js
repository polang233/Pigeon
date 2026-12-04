// 演示后端：在内存里模拟“真的去做”。数据来自 data/mock.js，方法马上返回结果。
// 应用模式换成 backend/live.js，方法名和返回的样子一样（那边返回 Promise）。
// ctx 是 store 给的：state、ui、emit、clock、newId、defaultSel，m 是 store 的界面方法（hud、target、pickOf……）。
import { AGENTS, AG, APP } from '../core/labels.js';
import { by, keyOf, agOf, dvOf, levelsOf, midLevel, qInfo, qDevs, nameOf, tById, leadSession, askOn, isPaused, online, endOf, removalImpact, validLead, cleanName, customModelsOf, isCut, cutNote } from '../core/names.js';
import { targets, routeOf } from '../core/route.js';
import { kindsIn } from '../core/secrets.js';
import { t, tk, lazy } from '../i18n.js';
import { setAt } from './adapt.js';

// 界面重画时按当前语言取词，保留状态里原有的字符串接口。
function setText(row, field, key, vars) {
  Object.defineProperty(row, field, { configurable: true, enumerable: true, get: () => t(key, vars) });
}

export function createDemo({ state: st, ui, emit, clock, newId, defaultSel, m }) {
  let seq = 0;
  const end = s => ({ dev: s.dev, agent: s.agent, session: s.id === 'you' ? '' : s.id });

  /* ---------- 任务怎么发出去 ---------- */
  // 送出去：对方开始干活
  function send(t) {
    const to = by(st, t.to);
    t.state = 'flying'; delete t.paused; t.dur = '0:01';
    if (to) { to.state = 'run'; to.activity = 'thinking'; setText(to, 'note', 'demo.session.received'); delete to.error; }
  }
  // 没发出：reason 见 labels.js 的 REASON。在等确认的那个对话回到空闲
  function refuse(t, reason) {
    if (!t) return;
    t.state = 'refused'; t.reason = reason; delete t.paused;
    const to = by(st, t.to);
    if (to && to.state === 'wait') { to.state = 'idle'; setText(to, 'note', 'state.idle'); delete to.activity; }
  }
  // 一件新任务按规矩走：对方不在了、连不上就没发出；跨设备且规矩要问就排进等你的一队（asking）；暂停中先排着（queued + paused）；否则送出。
  // ask 为假表示已经问过了（放行转派、拆活时）。返回走到了哪一步
  function launch(t, { ask = true, fresh = false } = {}) {
    const to = by(st, t.to), from = by(st, t.from);
    if (!to || !st.DEV[to.dev]) { refuse(t, 'no_target'); return 'no_target'; }
    if (!online(st, to.dev)) { refuse(t, 'offline'); return 'offline'; }
    if (ask && from.dev !== to.dev && askOn(st, 'cross')) {
      t.state = 'asking';
      // 新开的、或者闲着的对话：标成等你（它在等这件确认）；正在干活的不动
      if (fresh || to.state === 'idle' || to.state === 'done') { to.state = 'wait'; to.activity = 'waiting'; setText(to, 'note', 'demo.session.waitingForApproval'); }
      const found = kindsIn(t.body || t.title), now = clock();
      st.Q.push({ id: newId('q'), kind: 'cross', band: t.id, from: end(from), to: end(to), preview: t.title.slice(0, 80), ...(t.why?.rule ? { rule: t.why.rule } : {}),
        created: now, deadline: now + st.settings.crossTimeoutSec * 1000, ...(found.length ? { secrets: found } : {}) });
      return 'asking';
    }
    if (isPaused(st, to.dev)) { t.state = 'queued'; t.paused = true; if (fresh) setText(to, 'note', 'demo.session.queuedWhilePaused'); return 'paused'; }
    send(t);
    return 'flying';
  }
  // 给 agent@设备 找一个能接活的对话（不是指挥、不是子对话），没有就新开一个；fresh 为真时一定新开
  function sessionFor(k, title, model, fresh = false) {
    const L = leadSession(st);
    const s = !fresh && st.S.find(x => keyOf(x) === k && !x.parent && x !== L && x.state !== 'error');
    if (s) return [s, false];
    const [a, d] = [agOf(k), dvOf(k)], c = (st.CONN[d] || []).find(x => x.a === a), gate = (st.CONN[d] || []).find(x => x.role === 'gate');
    const n = lazy({ id: newId('n'), agent: a, dev: d, title: title.slice(0, 24), state: 'idle', model: model?.m || c?.model || '', think: model?.t ?? c?.think ?? '', note: tk('demo.session.new'), ...(c?.role === 'via' && gate ? { via: gate.a } : {}) });
    st.S.push(n);
    return [n, true];
  }
  function newTask(from, to, title, extra = {}) {
    const t = { id: newId('t-'), time: st.DEMO.clock, from: from.id, to: to.id, kind: '派活', title, state: 'queued', dur: '', ...extra };
    st.T.unshift(t);
    return t;
  }
  // 转派、拆活放行后，新出来的任务（已经问过了，不再排队问）
  function addTask(from, k, title, why) {
    const [s, fresh] = sessionFor(k, title);
    return launch(newTask(from, s, title, { kind: '转派', why, ctx: { tokens: 800, window: 200000, files: [] } }), { ask: false, fresh });
  }
  // 你派的活为什么给它：和规则的建议对照着打标签
  function whyFor(text, k) {
    const res = routeOf(st, text);
    if (!res.r) return lazy({ kind: 'lead', reason: tk('demo.why.assignedByYou') });
    if (res.to === k) return res.fb ? { kind: 'quota', rule: res.r.id, suggested: endOf(res.r.to) } : { kind: 'rule', rule: res.r.id };
    return lazy({ kind: 'override', rule: res.r.id, suggested: endOf(res.to), reason: tk('demo.why.chosenByYou') });
  }

  /* ---------- 等你处理的一队 ---------- */
  // 放行或拦下：真的去做
  function perform(q, ok, opt = {}) {
    const x = qInfo(st, q);
    if (q.kind === 'cross') {
      if (!ok) { refuse(x.t, 'blocked'); return { msg: t('common.queueBlocked') }; }
      const d = dvOf(x.to);
      if (!online(st, d)) {
        refuse(x.t, 'offline');
        const name = st.DEV[d]?.name;
        return { msg: name ? t('demo.queue.offline', { name }) : t('demo.queue.targetOffline') };
      }
      const masked = q.secrets?.length && (st.settings.secrets === 'mask' || opt.mask);
      if (x.t) send(x.t);
      return { msg: t(masked ? 'demo.queue.releasedMasked' : 'demo.queue.released', { name: st.DEV[d].name }), fly: [x.from.agent, agOf(x.to)] };
    }
    if (q.kind === 'relay') {
      if (!ok) return { msg: t('demo.queue.relayBlocked', { name: AG[x.from.agent].name }) };
      const r = addTask(x.from, x.to, x.text, { kind: 'rule', rule: q.rule });
      return { msg: t(r === 'offline' ? 'demo.queue.offline' : 'demo.queue.relayed', { name: nameOf(st, x.to) }) };
    }
    if (!ok) return { msg: t('demo.queue.splitBlocked') };
    x.parts.forEach(([k, v]) => addTask(x.from, k, v, lazy({ kind: 'lead', reason: tk('demo.why.splitApproved') })));
    return { msg: t('demo.queue.splitSent', { n: x.parts.length }) };
  }
  // 暂停解除后：放行过、排着的先送出去，暂停时直接派的也送出去
  function resume() {
    let n = 0;
    for (const q of [...st.Q]) if (q.paused && !qDevs(q).some(d => isPaused(st, d))) { st.Q.splice(st.Q.indexOf(q), 1); perform(q, true, q.opt || {}); n++; }
    for (const t of st.T) if (t.paused && t.state === 'queued' && !st.Q.some(q => q.band === t.id) && !isPaused(st, by(st, t.to)?.dev)) { send(t); n++; }
    if (n) { m.clampQueue(); emit('Q', 'T', 'S'); }
    return n;
  }

  const ruleAt = id => st.RULES.find(r => r.id === id);

  const be = {
    /* ---------- 暂停、指挥 ---------- */
    // 全部暂停 / 继续。继续时把排着的送出去，返回 { paused, sent }
    togglePause() { st.paused.all = !st.paused.all; emit('paused'); return { paused: st.paused.all, sent: st.paused.all ? 0 : resume() }; },
    togglePauseDev(d) { st.paused.dev[d] = !st.paused.dev[d]; emit('paused'); return { paused: st.paused.dev[d], sent: st.paused.dev[d] ? 0 : resume() }; },
    // 换指挥：{ kind: 'agent', agent, dev } 或 { kind: 'you' }。不能发出的 agent 不行。在路上的任务不受影响
    setLead(l) {
      if (!validLead(st, l)) return false;
      st.lead = l.kind === 'you' ? { kind: 'you' } : { kind: 'agent', agent: l.agent, dev: l.dev };
      ui.stage.sel = defaultSel();
      emit('lead', 'ui.stage.sel');
      return true;
    },
    // 出错的对话重试：那台连不上就还是出错
    retrySession(id) {
      const s = by(st, id); if (!s) return false;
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
    reconnect(d) { be.setOnline(d, true); return t('demo.device.reconnected', { name: st.DEV[d].name }); },
    toggleConn(d, a) { const c = st.CONN[d].find(x => x.a === a); c.on = !c.on; emit('DEV'); },
    // 接入页里改一个 agent 的默认模型、思考强度。刘海派活那边记的选择跟着作废，下次按新的默认来
    setConnModel(d, a, mdl) {
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c) return null;
      c.model = mdl; const lv = levelsOf(st, a, mdl); if (!lv.includes(c.think)) c.think = midLevel(lv);
      delete ui.hud.pick[`${a}@${d}`]; emit('DEV');
      return c;
    },
    setConnThink(d, a, t) {
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c) return null;
      c.think = t; delete ui.hud.pick[`${a}@${d}`]; emit('DEV');
      return c;
    },
    // 自己填的模型名（演示里只记在页面上）
    addCustomModel(d, a, name) {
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
    setServer(path, v) { st.SRV = st.SRV && typeof st.SRV === 'object' ? st.SRV : {}; setAt(st.SRV, path, v); emit('SRV'); return null; },
    setMcp(client, enable) {
      const M = st.MCP || (st.MCP = { clients: {} }); M.clients = { ...M.clients, [client]: { ...(M.clients?.[client] || {}), installed: !!enable } };
      emit('DEV'); return t(enable ? 'demo.mcp.enabled' : 'demo.mcp.disabled', { name: AG[client === 'deepseek' ? 'dsh' : client]?.name || client });
    },
    loadCodexHooks() { emit('HOOKS'); },
    setCodexHooks(enable) { st.HOOKS = lazy({ ...(st.HOOKS || {}), installed: !!enable, working: !!enable, detail: tk(enable ? 'demo.hooks.received' : 'demo.hooks.notInstalled') }); emit('HOOKS'); return st.HOOKS; },
    // 中继站（演示）：示例数据在 mock 里，换、归档、删除只改页面上的
    loadRelay() { emit('RELAY'); },
    // 一件任务的过程（演示）：照任务内容编几步，在做的最后一步是“在做”
    loadTrail(id) {
      st.TRAIL ??= {};
      const t = st.T.find(x => x.id === id);
      if (!t) return;
      st.TRAIL[id] = lazy({ ...demoTrail(t), busy: false, err: '', state: t.state, at: Date.now() });
      emit('TRAIL');
    },
    // 一件任务的全文：演示里正文就是要发的内容或标题，回信就是 reply
    loadFull(band) {
      st.FULL ??= {};
      const t = st.T.find(x => x.id === band);
      if (t) st.FULL[band] = { body: t.body || t.title, answer: t.reply || '', busy: false, err: '', state: t.state };
      emit('FULL');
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
      const f = st.FOUND.find(x => x.name === sh.name), mf = st.MP_FOUND.find(x => x.id === sh.mp);
      const host = viaMp ? mf.host : codex ? sh.name : sh.host.trim().split('@').pop();
      st.DEV[id] = { name: cleanName(sh.alias) || host, def: host, host, os: viaMp ? mf.os : codex ? f.os : 'linux', link: sh.link, online: true, mp: viaMp ? mf.id : undefined };
      if (viaMp) {
        mf.added = true;
        st.CONN[id] = AGENTS.filter(a => sh.apps.includes(a) && mf.apps.includes(a)).map(a => ({ a, how: ['viamagpie'], out: 'part', inn: 'yes', on: true }));
      } else {
        if (f) f.added = true;
        const apps = AGENTS.filter(a => sh.apps.includes(a));
        st.CONN[id] = codex && sh.only
          ? [{ a: 'codex', role: 'gate', how: ['inapp'], out: 'nope', inn: 'yes', on: true }, ...apps.filter(a => a !== 'codex').map(a => ({ a, role: 'via', how: ['viacodex'], out: 'nope', inn: 'part', on: true }))]
          : apps.map(a => ({ a, how: codex ? ['mcp', 'hook'] : ['ssh'], out: codex ? 'part' : 'nope', inn: 'part', on: true }));
      }
      st.CONN[id].forEach(c => ([c.model, c.think] = st.DEF_MODEL[c.a]));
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
    retryTask(id) {
      const o = tById(st, id); if (!o) return null;
      const to = by(st, o.to);
      if (to && to.state === 'error') { to.state = 'idle'; delete to.error; setText(to, 'note', 'state.idle'); }
      const t = newTask(by(st, o.from) || by(st, 'you'), to || { id: o.to }, o.title, { kind: o.kind, body: o.body, why: o.why, ctx: o.ctx, retry_of: o.id });
      const r = launch(t);
      ui.tasks.open = t.id;
      if (r === 'asking') { ui.hud.q = st.Q.length - 1; }
      emit('T', 'S', 'Q', 'ui.tasks');
      return { result: r, task: t };
    },

    /* ---------- 刘海上派活、等你的一队 ---------- */
    // 发出：生成一件任务（发件人是你），按规矩走：跨设备且要问就排进等你的一队，暂停中先排着，否则送出。
    // 返回 { empty } 或 { result, task, fresh }，提示由调用的一方说
    send() {
      const v = ui.hud.draft.trim(), k = m.target();
      if (!v) return { empty: true };
      const p = m.pickOf(k), msgTo = ui.hud.mode === 'msg' && by(st, ui.hud.session);
      const [to, fresh] = msgTo && keyOf(msgTo) === k ? [msgTo, false] : sessionFor(k, v, p);
      if (fresh) { to.model = p.m; to.think = p.t; }
      const t = newTask(by(st, 'you'), to, v, { why: whyFor(v, k), ctx: { tokens: Math.max(200, v.length * 40), window: 200000, files: [] } });
      const result = launch(t, { fresh });
      ui.hud.draft = ''; ui.hud.suggest = '';
      if (result === 'asking') { ui.hud.q = st.Q.length - 1; m.hud('confirm'); } else m.hud('idle');
      emit('T', 'S', 'Q', 'draft');
      return { result, task: t, fresh };
    },
    // 频道里发出去：targets 是 @ 了谁（没 @ 时页面已经换成指挥），每个各派一件，发件人是你。
    // 0.3a 正文就是你写的这句；以后（0.3b）会附上频道背景：成员名单和最近几条的摘要
    chanSend({ targets, text, chan }) {
      const v = text.trim();
      if (!v || !targets.length) return { empty: true };
      const results = targets.map(x => {
        const k = x.k, p = m.pickOf(k), given = x.session && by(st, x.session);
        const [to, fresh] = given ? [given, false] : sessionFor(k, v, p, !!x.fresh);
        if (fresh) { to.model = p.m; to.think = p.t; const at = chan?.paths?.find(x => x.dev === to.dev) || chan?.paths?.[0]; if (at && !to.cwd) to.cwd = at.path; } // 新开的对话放进这个频道的项目目录
        const why = x.lead && !x.picked ? lazy({ kind: 'lead', reason: tk('demo.why.channelLeader') }) : whyFor(v, k);
        const t = newTask(by(st, 'you'), to, v, { why, ctx: { tokens: Math.max(200, v.length * 40) + 900, window: 200000, files: [] } });
        return { result: launch(t, { fresh }), task: t, fresh };
      });
      emit('T', 'S', 'Q');
      return { results };
    },
    // 放行或拦下等你的第 i 件。暂停中（全部或那台）点放行：留在队里标 paused，继续后再送出。
    // 返回 { msg 提示, fly [从谁, 到谁] 刘海上飞一只鸽子 }
    qDo(i, ok, opt = {}) {
      const q = st.Q[i]; if (!q) return null;
      if (ok && isCut(q)) return { msg: cutNote(q) };
      if (ok && q.paused) return { msg: t('demo.queue.alreadyReleased') };
      if (ok && qDevs(q).some(d => isPaused(st, d))) {
        q.paused = true; q.opt = opt;
        const task = q.band && tById(st, q.band);
        if (task) { task.state = 'queued'; task.paused = true; }
        emit('Q', 'T');
        return { msg: t('demo.queue.heldWhilePaused') };
      }
      st.Q.splice(i, 1);
      const r = perform(q, ok, opt);
      m.clampQueue();
      emit('Q', 'T', 'S');
      return r;
    },
    // 转派以后不再问：关掉协作规矩里那一条，再放行这一件
    qAuto(i) { const r = st.RULES2.find(x => x.id === 'relay'); if (r) r.on = false; emit('RULES2'); return be.qDo(i, true); },
    // 跨设备的到点没人理：不发，reason=timeout。返回超时的那几件任务
    expire(now = clock()) {
      const out = [];
      for (let i = st.Q.length - 1; i >= 0; i--) {
        const q = st.Q[i];
        if (q.kind !== 'cross' || q.paused || !q.deadline || q.deadline > now) continue;
        st.Q.splice(i, 1);
        const t = q.band && tById(st, q.band);
        refuse(t, 'timeout');
        out.push(t || { title: q.preview });
      }
      if (out.length) { m.clampQueue(); emit('Q', 'T', 'S'); }
      return out;
    },
    // 演示：来一件转派或拆活。规矩开着就排进等你的一队，关了直接做
    incoming(kind) {
      const ev = structuredClone(st.DEMO[kind]);
      const ask = kind === 'relay' ? askOn(st, 'relay') : askOn(st, 'split') && ev.parts.length >= 3;
      const q = { id: newId('q'), kind, ...ev, created: clock() };
      if (ask) { st.Q.push(q); ui.hud.q = st.Q.length - 1; m.hud('confirm'); emit('Q'); return { asked: true }; }
      const r = perform(q, true);
      emit('Q', 'T', 'S');
      return { asked: false, msg: r.msg };
    },
  };
  return be;
}

// 演示里的过程：几步读、跑、改，加一两句话。在做的停在中间某一步
function demoTrail(task) {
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
  const live = ['queued', 'flying', 'delivered'].includes(task.state), bad = ['lost', 'failed'].includes(task.state);
  const n = ['queued', 'asking', 'refused'].includes(task.state) ? 0 : live || bad ? 3 + (task.id.charCodeAt(task.id.length - 1) % 5) : all.length;
  // 在做的停在最后一步；没回音的最后一步没做完
  const steps = all.slice(0, n).map((s, i) => (i === n - 1 && (live || bad) ? { ...s, s: live ? 'run' : 'err' } : s));
  const note = n ? (bad ? t('demo.trail.stopped') : '') : t(task.state === 'refused' ? 'demo.trail.notSent' : 'demo.trail.notStarted');
  return { steps, total: steps.length, source: 'demo', note };
}
