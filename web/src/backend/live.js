// 应用后端：页面由 Pigeon 应用的本机服务打开时用。所有数据都是真的，经 HTTP 读写、经 SSE（/events）收更新。
// 和 backend/demo.js 的方法名一样，返回 Promise（规则表这类打字的除外：马上改界面，后台存，存失败再提示）。
// 收到的数据原样存在 raw 里，每次变了用 adapt.js 的 mapLive 整份换一遍，只发真的变了的话题。
// 不假装成功：接口回错就把它的错误交给页面去提示（返回被拒绝的 Promise，或者调 notify）。
//
// 用到的接口见 docs/CONTRACT.md；具体哪几个字段，写在每个函数旁边。
import { readCatalog } from '../core/extensions.js';
import { mapLive, mergeNote, mergeRun, runOut, runStatus, lastSteps, taskResult, sendResult, rulesToWire, RULE2_PATH, at, setAt, keyToWire, toWire, fromWire, HOME, dispatchBody, seedRules, barsToWire } from './adapt.js';
import { openProject } from './project.js';
import { briefTitle } from '../core/md.js';
import { settingsWriter } from './settings.js';
import { magpieEnabled } from '../core/quota.js';
import { isCut, cutNote, by, tById, isPaused, validLead, validLeads, canLead, canTake, cleanName, levelsOf, midLevel, removalImpact, customModelsOf } from '../core/names.js';
import { accessOf, canResumeTask, destination, pinRecipient, recipientIssue, sameSession } from '../core/destination.js';
import { LOOSE, channelsOf, mentionsOf, channelParams, channelName, originOfChan } from '../core/channels.js';
import { APP, isAcp } from '../core/labels.js';
import { promptText, promptTexts, targets, takes } from '../core/route.js';
import { createDemo } from './demo.js';
import { setupStatus, nodeState } from '../core/setup.js';
import { lazy, t, tk } from '../i18n.js';

/* ---------- 发请求 ---------- */
// 等多久没回就算失败（毫秒，0 是不限）。派活、经中继站读远程电脑要等对方，不限；应用要跑命令的（全文、过程、模型列表、中继站、接入）给 70 秒；别的 10 秒。
// SSE（/events）不走这里
const LONG = [/^\/api\/send$/, /^\/api\/lofts\/refresh$/, /^\/api\/storage\/move$/];
const SLOW = [/^\/api\/(notes|trail|runs)\//, /^\/api\/relay$/, /^\/api\/(agents|codex)\/models$/, /^\/api\/lofts\/local$/, /^\/api\/(mcp|autostart|codex\/hooks)$/, /^\/api\/agents(\/|$)/, /^\/api\/changes(\/|$)/, /^\/api\/storage(\/|$)/];
export const waitOf = path => path === '/api/assistant/advice' ? 90000 : (LONG.some(x => x.test(path)) ? 0 : path === '/api/remote/device' || path === '/api/version/plugin/update' || path === '/api/themes' || path === '/api/extensions/refresh' || SLOW.some(x => x.test(path)) ? 70000 : 10000);
const until = ms => (ms && typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});
const late = e => e && (e.name === 'TimeoutError' || e.name === 'AbortError');
// 回 JSON；状态码不是 2xx、或者回的是 { ok: false } 就当失败，错误文字用接口给的 error，回的原文放在错误的 body 里
export async function api(path, { method = 'GET', body } = {}) {
  let r, j = null;
  const wait = until(waitOf(path));
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (globalThis.pigeonSnoozeToken && (path.startsWith('/api/version/update/') || path === '/api/version/plugin/update' || path === '/api/themes' || path === '/api/extensions/refresh' || body?.snoozeOk === true || (path === '/api/settings' && body && Object.hasOwn(body, 'snooze'))))
    headers['x-pigeon-snooze'] = globalThis.pigeonSnoozeToken;
  try {
    r = await fetch(path, { method, cache: 'no-store', ...wait, ...(body !== undefined ? { headers, body: JSON.stringify(body) } : {}) });
  } catch (e) { throw new Error(t(late(e) ? 'live.api.timeout' : 'live.api.unreachable')); }
  try { j = await r.json(); } catch (e) { if (late(e)) throw new Error(t('live.api.timeout')); /* 有的接口只回状态码 */ }
  if (!r.ok || (j && j.ok === false)) {
    const e = new Error((j && j.error) || (r.status === 501 ? t('live.api.unsupported') : t('live.api.status', { status: r.status })));
    e.status = r.status; e.body = j; throw e;
  }
  return j;
}

// 页面由应用打开的吗：GET /api/lofts 回的是 { lofts: [...] } 就是。10 秒没回当不是
export async function probeLive() {
  // 显式预览即使开在应用服务上，也只用演示后端和独立的页面设置。
  const query = new URLSearchParams(globalThis.location?.search);
  if (query.get('workspace') === '1' || query.get('fresh') === '1' || query.get('guide') === '1') return null;
  try {
    const r = await fetch('/api/lofts', { cache: 'no-store', ...until(10000) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && Array.isArray(j.lofts) ? j : null;
  } catch (_) { return null; }
}

const MAX_NOTES = 100, MAX_RUNS = 30;
const get = path => api(path);
const obj0 = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// 中继站操作完成后的一句话
const RELAY_MSG = lazy({ archive: tk('live.relay.archived'), unarchive: tk('live.relay.unarchived'), delete: tk('live.relay.deleted') });
export const relayMsg = (action, r, host) => action === 'use'
  ? (r && r.title ? t(host ? 'live.relay.changedForHost' : 'live.relay.changedShared', { title: r.title }) : t('live.relay.useShared'))
  : Object.hasOwn(RELAY_MSG, action) ? RELAY_MSG[action] : t('live.relay.done');

// 读一遍全部，建好后端。notify(文字) 用来说后台出的错（底部提示）。sendWait：频道派活一件最多等几毫秒（测试里改短）
export async function connectLive(lofts0, { notify = () => {}, sendWait } = {}) {
  const raw = { lofts: lofts0, detect: null, settings: {}, settingsKnown: false, queue: [], codexModels: [], mpModels: null, usage: null, hooks: null, setup: null, autostart: null, mcp: null, agents: null, storage: null };
  const notes = new Map(), runs = new Map();
  // 每样数据推来（或者本机改了）一次记一笔：读全部的回来时，这期间推来过新的那几样不用读到的旧快照盖掉
  const gen = { lofts: 0, detect: 0, settings: 0, queue: 0, autostart: 0, mcp: 0, agents: 0, storage: 0 };
  let loadSeq = 0;
  const hook = { soon: () => {} }; // 后端建好后换成它的 rebuildSoon：补读回来的要重画
  const view = () => ({ ...raw, notes: [...notes.values()], runs: [...runs.values()] });

  function takeNotes(list) {
    for (const n of Array.isArray(list) ? list : []) if (n && n.band) notes.set(n.band, mergeNote(notes.get(n.band) || null, { ...n, ts: n.updated }, Number(n.updated) || Date.now()));
    trim();
  }
  function takeRuns(list) {
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || !r.id) continue;
      const cur = runs.get(r.id);
      if (!cur || (Number(r.updated) || 0) >= (Number(cur.updated) || 0)) {
        runs.set(r.id, {
          id: String(r.id),
          title: String(r.title || ''),
          kind: String(r.kind || ''),
          model: String(r.model || ''),
          cwd: String(r.cwd || ''),
          session: String(r.session || ''),
          status: runStatus(r.status),
          started: Number(r.started) || Date.now(),
          updated: Number(r.updated) || Number(r.started) || Date.now(),
          ...(r.ended ? { ended: Number(r.ended) } : {}),
          thread: String(r.thread || ''),
          detail: String(r.detail || ''),
          summary: String(r.summary || ''),
          ...(r.retry_of ? { retry_of: String(r.retry_of) } : {}), ...(r.retryable ? { retryable: true } : {}),
          ...(Array.isArray(r.last_steps) && r.last_steps.length ? { steps: lastSteps(r.last_steps) } : {}),
          ...runOut({}, r),
          ...taskResult(cur, r),
        });
      } else if (r.review || r.changes) runs.set(r.id, { ...cur, ...taskResult(cur, r) });
    }
    trim();
  }
  function trim() {
    if (notes.size > MAX_NOTES) [...notes.values()].sort((a, b) => b.updated - a.updated).slice(MAX_NOTES).forEach(n => notes.delete(n.band));
    if (runs.size > MAX_RUNS) [...runs.values()].sort((a, b) => b.updated - a.updated).slice(MAX_RUNS).forEach(r => runs.delete(r.id));
  }
  // 本机装了哪些 agent：读不到时留着上次的，过 3 秒再读一次；这期间推来过就不用了
  function detectAgain() {
    const g0 = gen.detect;
    setTimeout(() => get('/api/detect').then(v => { if (gen.detect === g0 && v && typeof v === 'object') { raw.detect = v; gen.detect++; hook.soon(); } }, () => {}), 3000);
  }
  // 新装机器上加载接入插件可能很慢。首屏只短暂等待，迟到的结果不能覆盖更晚一次检测。
  function readCatalog() {
    const seq = ++gen.agents;
    if (!raw.agents) raw.agentLoad = 'loading';
    return get('/api/agents').catch(() => null).then(v => {
      if (seq !== gen.agents) return null;
      const ok = Array.isArray(v?.agents);
      if (ok) raw.agents = v;
      raw.agentLoad = ok ? 'ready' : 'failed';
      return ok;
    });
  }
  hook.catalog = readCatalog;
  // agy models 要启动命令行，可能几秒。首屏同样只短暂等一下，晚到了再补上。
  async function initialModels() {
    const pending = get('/api/agents/models');
    let timer;
    const late = Symbol();
    const result = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve(late), 1200); })]).finally(() => clearTimeout(timer));
    if (result !== late) return result;
    const had = raw.agentModels;
    // 等的时候又读过一遍，就留着后来那份
    pending.then(v => { if (v && typeof v === 'object' && raw.agentModels === had) { raw.agentModels = v; hook.soon(); } }, () => {});
    return had;
  }
  async function initialCatalog() {
    const pending = readCatalog();
    let timer;
    const late = Symbol();
    const result = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve(late), 1200); })]);
    clearTimeout(timer);
    if (result === late) pending.then(ok => { if (ok !== null) hook.soon(); });
  }
  // 全部读一遍：一开始、SSE 断了又连上时、手动刷新时。读不到的那项留着上次的；任务记录读不到再读一次。
  // 后发的先回来时，先发的那次整个不要；读的这段时间里推来过新的那几样，留着推来的
  async function loadAll() {
    const my = ++loadSeq, g0 = { ...gen };
    const optional = (name, url) => lofts0?.capabilities?.[name] === false ? {} : { [name]: get(url) };
    const want = {
      lofts: get('/api/lofts'), detect: get('/api/detect'), settings: get('/api/settings'), notes: get('/api/notes').catch(() => new Promise(r => setTimeout(r, 1500)).then(() => get('/api/notes'))), queue: get('/api/queue'),
      ...optional('usage', '/api/usage'), ...optional('codexModels', '/api/codex/models'), ...(lofts0?.capabilities?.agentModels === false ? {} : { agentModels: my === 1 ? initialModels() : get('/api/agents/models') }),
      setup: get('/api/setup'), runs: get('/api/runs'), ...optional('autostart', '/api/autostart'), ...(lofts0?.capabilities?.legacyMcp === false ? {} : { mcp: get('/api/mcp') }), agents: my === 1 ? initialCatalog() : readCatalog(), storage: get('/api/storage'),
    };
    const keys = Object.keys(want), got = await Promise.allSettled(Object.values(want)), bad = [];
    if (my !== loadSeq) return false;
    got.forEach((g, i) => {
      const k = keys[i];
      if (k in gen && gen[k] !== g0[k]) return;
      if (k === 'detect' && !(g.status === 'fulfilled' && g.value && typeof g.value === 'object')) detectAgain();
      if (g.status !== 'fulfilled') { if (!['usage', 'codexModels', 'agentModels', 'setup', 'runs', 'autostart', 'mcp', 'agents', 'storage'].includes(k)) bad.push(k); return; }
      const v = g.value;
      if (k === 'lofts' && v && Array.isArray(v.lofts)) raw.lofts = v;
      else if (k === 'detect' && v && typeof v === 'object') raw.detect = v;
      else if (k === 'settings' && v && typeof v === 'object' && !Array.isArray(v)) {
        raw.settings = v; raw.settingsKnown = true; hook.reapply?.();
      }
      else if (k === 'notes') { raw.notesKnown = true; takeNotes(v?.notes); }
      else if (k === 'runs') takeRuns(v?.runs);
      else if (k === 'queue') raw.queue = Array.isArray(v?.items) ? v.items : [];
      else if (k === 'usage') raw.usage = v && v.agents ? v : null;
      else if (k === 'codexModels') raw.codexModels = Array.isArray(v) ? v : [];
      else if (k === 'agentModels') raw.agentModels = v && typeof v === 'object' ? v : {};
      else if (k === 'setup') raw.setup = v && typeof v === 'object' ? v : null;
      else if (k === 'autostart') raw.autostart = v && typeof v === 'object' ? v : null;
      else if (k === 'mcp') raw.mcp = v && typeof v === 'object' ? v : null;
      else if (k === 'storage') raw.storage = v && typeof v === 'object' && Array.isArray(v.items) ? v : null;
    });
    if (bad.length) notify(t('live.load.partial', { items: bad.join(t('common.listSeparator')) }));
    return true;
  }
  await loadAll();

  return {
    data: { ...mapLive(view()), SUB: {}, SRV: raw.settings, magpieReady: raw.settingsKnown, notesKnown: !!raw.notesKnown, USAGE: raw.usage, HOOKS: null, STORAGE: raw.storage, link: true },
    backend: ctx => createLive(ctx, { raw, notes, runs, gen, hook, view, loadAll, takeNotes, takeRuns, trim, notify, sendWait }),
  };
}

function createLive(ctx, { raw, notes, runs, gen, hook, view, loadAll, takeNotes, takeRuns, trim, notify, sendWait }) {
  const { state: st, ui, emit, on, m } = ctx;
  const demo = createDemo(ctx); // 只借它改规则表的那几个方法：打字时先改界面，再由这里存
  const writer = settingsWriter(api);
  let enablingMagpie = 0;
  let themeSeq = 0;
  async function changeTheme(body) {
    const n = ++themeSeq;
    const put = r => { if (typeof r?.theme === 'string') { themeSeq++; st.THEMES = { theme: r.theme, plugin: r.plugin || 'none', err: '' }; emit('THEMES'); } };
    try { put(await api('/api/themes', { method: 'POST', body })); }
    catch (e) {
      put(e.body);
      // 没等到回话，应用可能已经换好了，读一次实际状态
      if (!e.body && n === themeSeq) await readThemes();
      throw e;
    }
  }
  // 切换和读取可能交错，只收最后一次发起的结果，晚到的旧状态不要
  function readThemes() {
    const n = ++themeSeq, put = v => { if (n === themeSeq) { st.THEMES = v; emit('THEMES'); } };
    return get('/api/themes').then(r => put({ theme: r.theme || '', plugin: r.plugin || 'none', err: '' }),
      e => put({ theme: '', plugin: 'ready', ...st.THEMES, err: e.message }));
  }

  /* ---------- 整份换一遍：只发真的变了的话题；正在打字的地方先不重画 ---------- */
  const sigs = {};
  const GROUPS = { DEV: ['DEV', 'CONN', 'NAMES', 'HIDDEN', 'MODELS', 'CODEXM', 'MAGPIE', 'CTXW', 'DEF_MODEL', 'CUSTOMM', 'AGY_CLI', 'MCP', 'AGS', 'agentLoad'], S: ['S'], T: ['T'], Q: ['Q'], RULES: ['RULES', 'LOW'], RULES2: ['RULES2'], lead: ['lead', 'leads', 'ALL_LEADS'], paused: ['paused'], SETUP: ['SETUP'], AUTOSTART: ['AUTOSTART'] };
  const noDur = (k, v) => (k === 'dur' || k === 'time' ? undefined : v);
  let held = new Set();
  const holdNow = () => { const a = document.activeElement; return !!a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && (a.classList.contains('rename') || !!a.closest('.cpanel, .setpage, [data-part="rules"]')); };
  const out = topics => { if (!topics.length) return; if (holdNow()) topics.forEach(t => held.add(t)); else emit(...topics); };
  document.addEventListener('focusout', () => setTimeout(() => { if (held.size && !holdNow()) { const t = [...held]; held = new Set(); emit(...t); } }));
  function rebuild() {
    // 关闭立即清空模型。开启要等保存成功，服务端才会接受读取。
    const ready = raw.settingsKnown && !enablingMagpie;
    const enabled = magpieEnabled(raw.settings);
    if (!enabled || !ready) raw.mpModels = null;
    if (st.magpieReady !== ready || sigs.magpieEnabled !== enabled) {
      st.magpieReady = ready; sigs.magpieEnabled = enabled;
      emit('SRV'); // 关闭不能等到输入框失焦
    }
    const d = mapLive(view(), Date.now()), changed = [];
    d.MAGPIE.modelCount = raw.mpModels ? raw.mpModels.length - d.MAGPIE.groups.length : null;
    for (const [topic, keys] of Object.entries(GROUPS)) {
      const sig = JSON.stringify(keys.map(k => d[k]), topic === 'T' ? noDur : undefined);
      keys.forEach(k => { st[k] = d[k]; });
      if (sigs[topic] !== sig) { sigs[topic] = sig; changed.push(topic); }
    }
    for (const k of Object.keys(d.settings)) if (st.settings[k] !== d.settings[k]) { st.settings[k] = d.settings[k]; changed.push('settings.' + k); }
    const srv = JSON.stringify(raw.settings);
    if (sigs.SRV !== srv) { sigs.SRV = srv; st.SRV = raw.settings; changed.push('SRV'); }
    const sto = JSON.stringify(raw.storage);
    if (sigs.STORAGE !== sto) { sigs.STORAGE = sto; st.STORAGE = raw.storage; changed.push('STORAGE'); }
    prune();
    m.afterData();
    out(changed);
  }
  // 全文、过程只留还在任务列表里的那几件
  function prune() {
    const ids = new Set(st.T.map(t => t.id));
    for (const k of ['FULL', 'TRAIL']) for (const id of Object.keys(st[k] || {})) if (!ids.has(id)) delete st[k][id];
  }
  let soon = 0;
  const rebuildSoon = () => { if (!soon) soon = setTimeout(() => { soon = 0; rebuild(); }, 40); };
  hook.soon = rebuildSoon;
  if (st.agentLoad !== raw.agentLoad) rebuildSoon();
  // 第一遍：记下现在的样子，免得开头就重画一次
  for (const [topic, keys] of Object.entries(GROUPS)) sigs[topic] = JSON.stringify(keys.map(k => st[k]), topic === 'T' ? noDur : undefined);
  sigs.SRV = JSON.stringify(raw.settings);
  sigs.magpieEnabled = magpieEnabled(raw.settings);
  sigs.STORAGE = JSON.stringify(raw.storage);

  /* ---------- 改设置：本机先改（界面马上换），再 GET 完整设置、改、PUT 回去 ---------- */
  let lastWritten = '';
  // agent 列表（GET /api/agents）：添加、移除、设置变了以后重读。同时来几次只认最后一次
  const obj0 = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  let lastAgentsSig = JSON.stringify(obj0(raw.settings.agents));
  // 数据目录可能是命令行或自动恢复换掉的：设置里的路径一变就重读存储信息，还在搬就等搬完再读
  const dirsOf = s => { const v = obj0(s.storage); return JSON.stringify([v.dataDir || '', v.tmpDir || '']); };
  let lastDirs = dirsOf(raw.settings), dirsTimer = 0;
  function reloadDirs(left = 30) {
    clearTimeout(dirsTimer);
    be.reloadStorage().then(cur => { if (cur?.moving && left > 0) dirsTimer = setTimeout(reloadDirs, 1000, left - 1); });
  }
  const reloadAgents = async () => {
    const pending = hook.catalog();
    if (!raw.agents) rebuild();
    const ok = await pending;
    if (ok !== null) rebuild();
    return ok === true;
  };
  const local = new Set(); // 本机已经改了、还没写进应用的
  hook.reapply = () => local.forEach(f => f(raw.settings));
  const timers = new Map();
  function settle(saved) {
    lastWritten = JSON.stringify(saved);
    if (!local.size && !timers.size) { raw.settings = saved; raw.settingsKnown = true; gen.settings++; rebuild(); }
  }
  async function refetchSettings() {
    const before = gen.settings;
    try {
      const s = await get('/api/settings');
      if (before !== gen.settings || !s || typeof s !== 'object' || Array.isArray(s)) return;
      raw.settings = s; raw.settingsKnown = true; gen.settings++;
    } catch (_) { return; }
    hook.reapply(); rebuild();
  }
  function write(fn) {
    return writer.update(fn).then(saved => { local.delete(fn); settle(saved); return saved; },
      e => { local.delete(fn); refetchSettings(); throw new Error(t('live.settings.saveError', { error: e.message })); });
  }
  // fn(设置) 就地改。返回写好后的 Promise
  function patch(fn) { fn(raw.settings); local.add(fn); gen.settings++; rebuild(); return write(fn); }
  // 打字这类：本机马上改，停 600 毫秒再写；同一个 key 只写最后那次。存失败由 notify 说
  function patchSoon(key, fn) {
    const old = timers.get(key); if (old) { clearTimeout(old.t); local.delete(old.fn); }
    fn(raw.settings); local.add(fn); gen.settings++;
    timers.set(key, { fn, t: setTimeout(() => { timers.delete(key); write(fn).catch(e => notify(e.message)); }, 600) });
  }
  const bg = p => { p.catch(e => notify(e.message)); };

  /* ---------- SSE：/events ---------- */
  let es = null, down = false, retry = 0, opened = false;
  const setLink = v => { if (st.link !== v) { st.link = v; emit('link'); } };
  // 第一次连上：开头读全部和连上 SSE 之间推的会丢，任务记录、pigeon run、等你的一队再读一次（合并只往前走，读到旧的也不怕）
  function catchUp() {
    const g0 = gen.queue;
    Promise.allSettled([get('/api/notes'), get('/api/runs'), get('/api/queue')]).then(([n, r, q]) => {
      if (n.status === 'fulfilled') takeNotes(n.value?.notes);
      if (r.status === 'fulfilled') takeRuns(r.value?.runs);
      if (q.status === 'fulfilled' && gen.queue === g0) { raw.queue = Array.isArray(q.value?.items) ? q.value.items : []; gen.queue++; }
      rebuildSoon();
    });
  }
  function connect() {
    es = new EventSource('/events');
    es.onopen = () => {
      retry = 0; const first = !opened; opened = true;
      if (down) { down = false; setLink(true); loadAll().then(ok => { if (ok) rebuild(); }); } else if (first) catchUp();
    };
    es.onerror = () => {
      down = true; setLink(false);
      // 浏览器会自己重连；连接被关掉了（比如服务回了错误）才由这里过几秒再连
      if (es.readyState === 2) { es.close(); setTimeout(connect, Math.min(15000, 2000 * ++retry)); }
    };
    es.onmessage = e => {
      let msg; try { msg = JSON.parse(e.data); } catch (_) { return; }
      handle(msg);
    };
  }
  function applyReview(result) {
    const id = result?.id, rows = runs.has(id) ? runs : notes, cur = rows.get(id);
    if (result?.ok !== true) return;
    if (cur) rows.set(id, { ...cur, ...taskResult(cur, { review: result.review }) });
    else if (/^(?:b-[a-f0-9]{10}|pg-[a-z0-9]{6,24})$/.test(id)) refreshResults(id.startsWith('pg-') ? 'runs' : 'notes');
  }
  // 有的完成事件只带摘要，按需补读一次落盘的变更。多件同时收尾时合并请求。
  const pendingResults = new Map();
  function refreshResults(key) {
    if (pendingResults.has(key)) return;
    pendingResults.set(key, setTimeout(() => {
      pendingResults.delete(key);
      get(`/api/${key}`).then(data => {
        if (key === 'runs') takeRuns(data?.runs); else takeNotes(data?.notes);
        rebuildSoon();
      }, () => {});
    }, 200));
  }
  // 推来的消息：detect、hook（PigeonNote、PigeonRun）、usage、settings、queue、lofts
  function handle(msg) {
    switch (msg.type) {
      case 'taskReview': applyReview(msg.result); rebuildSoon(); break;
      case 'detect': if (msg.agents && typeof msg.agents === 'object') { raw.detect = msg.agents; gen.detect++; rebuildSoon(); } break;
      case 'lofts': if (msg.lofts && Array.isArray(msg.lofts.lofts)) { raw.lofts = msg.lofts; gen.lofts++; rebuildSoon(); } break;
      case 'queue': raw.queue = Array.isArray(msg.items) ? msg.items : []; gen.queue++; rebuildSoon(); break;
      case 'usage': if (msg.usage && msg.usage.agents) { st.USAGE = msg.usage; emit('USAGE'); } break;
      case 'autostart': if (msg.autostart && typeof msg.autostart === 'object') { raw.autostart = msg.autostart; gen.autostart++; rebuildSoon(); } break;
      case 'mcp': if (msg.mcp && typeof msg.mcp === 'object') { raw.mcp = msg.mcp; gen.mcp++; rebuildSoon(); } break;
      // 添加、移除了 agent，或者还原了一笔改动：重读 agent 列表和改过的文件
      case 'agents': reloadAgents(); if (st.CHG) be.loadChanges(); break;
      case 'settings': {
        const s = msg.settings;
        if (!s || typeof s !== 'object' || Array.isArray(s) || (JSON.stringify(s) === lastWritten && lastWritten === sigs.SRV)) break;
        raw.settings = s; raw.settingsKnown = true; gen.settings++; hook.reapply();
        if (magpieEnabled(s) !== sigs.magpieEnabled) rebuild(); else rebuildSoon();
        // 已添加、能不能派活这些记在设置里：变了就重读 agent 列表（它要合上配置文件现在的样子）
        if (JSON.stringify(obj0(s.agents)) !== lastAgentsSig) { lastAgentsSig = JSON.stringify(obj0(s.agents)); reloadAgents(); }
        if (dirsOf(s) !== lastDirs) { lastDirs = dirsOf(s); reloadDirs(); }
        break;
      }
      case 'hook': {
        const p = msg.payload || {}, ev = p.hook_event_name, ts = Number(msg.ts) || Date.now();
        if (p.source === 'codex') break; // Codex 自己的事件：对话的状态由应用算好放进 lofts 里
        // 装好插件后第一次收到 Claude Code 的 hook：连接检查里那一步自己变好，不用再点重新检查
        if (raw.setup && !raw.setup.claudePlugin?.hookReceived) recheckSoon();
        // 验收只取应用给出的独立回执。
        delete p.review;
        if (ev === 'PigeonNote' && p.band) {
          notes.set(p.band, mergeNote(notes.get(p.band) || null, p, ts)); trim(); rebuildSoon();
          if ((!p.changes || p.changes.concurrent?.length) && ['home', 'stopped', 'failed', 'lost'].includes(p.state)) refreshResults('notes');
        }
        else if (ev === 'PigeonRun' && p.task_id) {
          const r = mergeRun(runs.get(p.task_id) || null, p, ts);
          // 刚开始的活：插件一开始就存了派活原文，能重发
          if (r && p.phase === 'start') r.retryable = true;
          if (r) { runs.set(r.id, r); trim(); rebuildSoon(); }
          if (p.phase === 'end' && (!r || !p.changes || p.changes.concurrent?.length)) refreshResults('runs');
        }
        break;
      }
    }
  }
  connect();
  /* ---------- 连接检查：GET /api/setup。重新检查时连本机装了哪些 agent 一起重读；node 装好了顺带重读 agent 列表（它要 node） ---------- */
  let checking = null, lastCheck = Date.now(), checkT = 0;
  function recheck() {
    if (checking) return checking;
    const node0 = nodeState(raw.setup), g0 = gen.detect;
    lastCheck = Date.now();
    checking = Promise.allSettled([get('/api/setup'), get('/api/detect')]).then(([s, d]) => {
      checking = null;
      if (d.status === 'fulfilled' && d.value && typeof d.value === 'object' && gen.detect === g0) { raw.detect = d.value; gen.detect++; }
      if (s.status !== 'fulfilled') { rebuild(); throw s.reason; }
      if (s.value && typeof s.value === 'object') raw.setup = s.value;
      rebuild();
      if (node0 !== 'ok' && nodeState(raw.setup) === 'ok') reloadAgents();
      return setupStatus(st);
    });
    return checking;
  }
  function recheckSoon() { clearTimeout(checkT); checkT = setTimeout(() => recheck().catch(() => {}), 800); }
  // 还差几步时：从终端装完 node、登录完 Codex 切回窗口，自己重新检查一遍（隔几秒才查一次）
  globalThis.addEventListener?.('focus', () => { if (setupStatus(st).pending && Date.now() - lastCheck > 4000) recheck().catch(() => {}); });
  // 第一次用这一版：加上三条默认的分派规则（生图给 Codex，做声音给 Antigravity，复审给 DeepSeek Harness）。
  // 加过一次就不再动，不管当时是哪一版
  if (!(Number(obj0(raw.settings.dispatch).seeded) > 0)) bg(patch(s => { seedRules(s); }));
  // 对话列表一分钟再读一次（远程电脑上的变化不一定有推送）
  setInterval(() => { if (down) return; const g0 = gen.lofts; get('/api/lofts').then(v => { if (gen.lofts === g0 && v && Array.isArray(v.lofts)) { raw.lofts = v; gen.lofts++; rebuildSoon(); } }, () => {}); }, 60000);
  // 时间说法（几分钟前、用了多久）跟着走
  setInterval(() => { if (!document.hidden) rebuild(); }, 30000);

  /* ---------- 分派规则写进指挥提示：PUT /api/dispatch { text, low, quota, alive } ---------- */
  let dTimer = 0, lastD = '', lastDErr = '';
  function putDispatch() {
    if (!raw.detect) return; // 还不知道本机装了哪些：指挥会退回 Pigeon，别把应用里的提示改成那样；读到了 DEV 会变，再写
    const wireTexts = Object.fromEntries(Object.entries(promptTexts(st)).map(([k, v]) => [keyToWire(k), v]));
    const body = dispatchBody(promptText(st) || '', st, targets(st), Object.keys(wireTexts).length ? wireTexts : null), sig = JSON.stringify(body);
    if (sig === lastD) return;
    api('/api/dispatch', { method: 'PUT', body }).then(() => { lastD = sig; lastDErr = ''; }, e => { if (e.message !== lastDErr) { lastDErr = e.message; notify(t('live.dispatch.saveError', { error: e.message })); } });
  }
  on(['RULES', 'ruleText', 'RULES2', 'SUB', 'DEV', 'lead', 'settings.crossTimeoutSec'], () => { clearTimeout(dTimer); dTimer = setTimeout(putDispatch, 800); });
  setTimeout(putDispatch, 1500);

  /* ---------- 小工具 ---------- */
  const sid = s => (s && !String(s.id).includes('#') ? s.id : ''); // 占位的对话没有真的会话 id
  const wireEnd = s => ({ loft: s.dev, agent: toWire(s.agent), session: sid(s) });
  const devName = d => st.DEV[d]?.name || t('live.device.unknown');
  const rulesFn = () => s => { at(s, ['dispatch']).rules = rulesToWire(st.RULES); };
  const no = msg => Promise.reject(new Error(msg));
  const NOTCH = { confirm: 'queue' }; // 界面里叫 confirm，接口里叫 queue
  // 发一件：POST /api/send，不抛错，回 { result, band, error? }（result 见 adapt.js 的 sendResult）
  // 不知道发没发出（unknown）的都用同一句，不叫人重发
  const uncertainError = e => !e.status || e.status >= 500 || e.status === 408 || !e.body || e.body.uncertain === true;
  const sendOne = body => api('/api/send', { method: 'POST', body }).then(
    r => { const result = sendResult(r); return { result, band: r?.band || '', ...(result === 'failed' ? { error: r?.error || t('task.refused') } : result === 'unknown' ? { error: t('common.sendUnknown') } : {}) }; },
    // 断网或服务器中断时请求可能已落盘。只有明确的拒绝才允许不经核对重试。
    e => {
      const unknown = uncertainError(e);
      return { result: unknown ? 'unknown' : sendResult({ ...e.body, ok: false }),
        band: e.body?.band || '', error: unknown ? t('common.sendUnknown') : e.message };
    });
  // 频道派活一批最多等多久：比应用等你确认的时限（post.crossTimeoutSec）和应用自己等 /api/send 的 300 秒都长。
  // 整批一个时限，不是每个各等一遍。到点还没回的记成 unknown：不当发出了，也不当没发出
  const hardMs = () => sendWait ?? Math.max(320000, ((Number(st.settings.crossTimeoutSec) || 90) + 30) * 1000);

  const sshDevice = body => api('/api/remote/device', { method: 'POST', body });
  async function refreshSSH() {
    const before = gen.lofts;
    const [lofts] = await Promise.all([get('/api/lofts'), refetchSettings()]);
    if (gen.lofts === before && Array.isArray(lofts?.lofts)) {
      raw.lofts = lofts; gen.lofts++;
    }
    rebuild();
  }

  const resolving = new Set();
  const be = {
    // data/magpie.js 统一发起、取消三个只读请求，模型沿用 mapLive 的分组与上下文映射。
    setMagpieModels(models) {
      if (!st.magpieReady || !magpieEnabled(raw.settings) || JSON.stringify(raw.mpModels) === JSON.stringify(models)) return;
      raw.mpModels = models; rebuild();
    },
    retryMagpieSettings: refetchSettings,
    // 换了界面语言：界面数据里有些字是这里按语言算出来的，整份重算一遍
    relang() { rebuild(); },
    // 连接检查：重读 GET /api/setup，回 core/setup.js 的 setupStatus（还差几步）
    recheckSetup() { return recheck(); },
    // 顾问不能写设置。发送、开关、固定规则确认都由用户分别触发，且不自动重试。
    advisorEnabled(on, gateway = false) {
      return patch(s => {
        const advisor = at(s, ['advisor']);
        advisor.enabled = on === true;
        if (!on || gateway) advisor.magpie = !!(on && gateway);
      });
    },
    checkRelease() { return api('/api/version/check', { method:'POST', body:{} }); },
    updateRelease(action) {
      const path = action === 'plugin' ? '/api/version/plugin/update' : '/api/version/update/' + action;
      return api(path, { method:'POST', body:{} });
    },
    imageTrial(action, id) {
      return api('/api/assistant/image-trial', { method:'POST', body:{ action, ...(id ? {id} : {}) } });
    },
    advisorAsk(body) { return api('/api/assistant/advice', { method:'POST', body }); },
    openGrok() { return api('/api/open', { method:'POST', body:{loft:st.home,agent:'cursor',session:''} }); },
    async assistantImages(action, token) {
      if (local.size || timers.size) throw Error('pending');
      let result;
      try {
        result = await api('/api/assistant/images', { method:'POST', body:{action,...(token ? {token} : {})} });
      } finally {
        if (action !== 'preview') await refetchSettings();
      }
      if (!result?.ok) throw Error('unknown');
      return result;
    },
    assistantTrial() {
      return api('/api/dispatch/suggest',{ method:'POST', body:{text:'生图',from:'claude@local'} });
    },
    async smartSuggest(text) {
      return (await api('/api/dispatch/suggest', { method: 'POST', body: { text } }))?.smart ?? null;
    },
    /* ---------- 接入 agent：添加、移除、试一下（都经应用调插件的 pigeon agents，见 CONTRACT「接入 agent」） ---------- */
    reloadAgents,
    planAgent(body) { return api('/api/agents/plan', { method: 'POST', body }); },
    addAgent(body) { return api('/api/agents/add', { method: 'POST', body }).then(async r => { await reloadAgents(); return r; }); },
    removeAgent(body) { return api('/api/agents/remove', { method: 'POST', body }).then(async r => { await reloadAgents(); return r; }); },
    testAgent(agent, places) { return api('/api/agents/test', { method: 'POST', body: { agent, ...(places ? { places } : {}) } }); },
    // 能不能派活、能不能读别家的对话：记在设置的 agents.<id>.mcp 里
    setAgentPref(id, k, v) { return patch(s => { s.agents = obj0(s.agents); s.agents[id] = obj0(s.agents[id]); s.agents[id].mcp = { ...obj0(s.agents[id].mcp), [k]: v }; }).then(() => reloadAgents()); },
    /* ---------- Pigeon 改过的文件 ---------- */
    loadChanges() {
      st.CHG = { ...(st.CHG || {}), busy: true }; emit('CHG');
      return get('/api/changes').then(r => { st.CHG = { ...st.CHG, list: Array.isArray(r?.changes) ? r.changes : [], busy: false, err: '' }; emit('CHG'); },
        e => { st.CHG = { ...st.CHG, busy: false, err: t('live.hooks.readError', { error: e.message }) }; emit('CHG'); });
    },
    showChange(id) { return get(`/api/changes/${encodeURIComponent(id)}`); },
    restoreChange(id, force = false) { return api(`/api/changes/${encodeURIComponent(id)}/restore`, { method: 'POST', body: { force } }).then(async r => { await Promise.all([be.loadChanges(), reloadAgents()]); return r; }); },
    /* ---------- 暂停：POST /api/pause { on } 或 { loft, on } ---------- */
    togglePause() {
      const on1 = !st.paused.all;
      at(raw.settings, ['paused']).all = on1; gen.settings++; rebuild();
      return api('/api/pause', { method: 'POST', body: { on: on1 } }).then(() => ({ paused: on1, sent: 0 }), e => { refetchSettings(); throw e; });
    },
    togglePauseDev(d) {
      const on1 = !st.paused.dev[d];
      if (st.DEV[d]?.link === 'ssh') return patch(s => { at(s, ['paused', 'lofts'])[d] = on1; }).then(() => ({ paused: on1, sent: 0 }));
      at(raw.settings, ['paused', 'lofts'])[d] = on1; gen.settings++; rebuild();
      return api('/api/pause', { method: 'POST', body: { loft: d, on: on1 } }).then(() => ({ paused: on1, sent: 0 }), e => { refetchSettings(); throw e; });
    },
    // 指挥：读原始设置里的 leads（只要存在 leads 键就以它为准；兼容 loft 或 dev 字段，保留 place）
    setLeads(list) {
      const nextVisible = validLeads(st, list);
      const itemAgent = x => toWire(fromWire(typeof x.agent === 'string' ? x.agent.trim().toLowerCase() : ''));
      const itemDev = x => String((typeof x.loft === 'string' && x.loft.trim()) || (typeof x.dev === 'string' && x.dev.trim()) || HOME);
      const itemPlace = x => (typeof x.place === 'string' ? x.place.trim() : '');
      const rawLeadsOf = s => (Object.hasOwn(s, 'leads')
        ? (Array.isArray(s.leads) ? s.leads.filter(x => x && typeof x === 'object' && !Array.isArray(x) && typeof x.agent === 'string' && x.agent.trim() && x.agent.trim().toLowerCase() !== 'you') : [])
        : s.lead && typeof s.lead === 'object' && !Array.isArray(s.lead)
          ? (s.lead.kind === 'you' || !s.lead.agent ? [] : [{ agent: s.lead.agent, loft: s.lead.loft || s.lead.dev || HOME, ...(s.lead.place ? { place: s.lead.place } : {}) }])
          : []);
      const p = patch(s => {
        const base = rawLeadsOf(s);
        // 保留界面里看不见（不在线、隐藏/远程设备或带接入位置 place）的指挥项，避免拿过滤后的列表把它们冲掉
        const kept = base.filter(x => {
          const pl = itemPlace(x);
          if (pl) return true;
          return !canLead(st, fromWire(itemAgent(x)), itemDev(x));
        });
        const merged = [...kept];
        const seen = new Set(merged.map(x => `${itemAgent(x)}@${itemDev(x)}:${itemPlace(x)}`));
        for (const l of nextVisible) {
          const wAgent = toWire(l.agent), loft = l.dev, pl = typeof l.place === 'string' ? l.place.trim() : '';
          const k = `${wAgent}@${loft}:${pl}`;
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(pl ? { agent: wAgent, loft, place: pl } : { agent: wAgent, loft });
          }
        }
        s.leads = merged;
        s.lead = merged.length
          ? { kind: 'agent', agent: merged[0].agent, loft: itemDev(merged[0]), ...(itemPlace(merged[0]) ? { place: itemPlace(merged[0]) } : {}) }
          : { kind: 'you' };
      });
      ui.stage.sel = ctx.defaultSel(); emit('ui.stage.sel');
      return p.then(() => true);
    },
    toggleLead(agent, dev = st.home, place = '') {
      const wAgent = toWire(agent);
      const wantDev = String(dev || st.home);
      const wantPlace = String(place || '').trim();
      const itemAgent = x => toWire(fromWire(typeof x.agent === 'string' ? x.agent.trim().toLowerCase() : ''));
      const itemDev = x => String((typeof x.loft === 'string' && x.loft.trim()) || (typeof x.dev === 'string' && x.dev.trim()) || HOME);
      const itemPlace = x => (typeof x.place === 'string' ? x.place.trim() : '');
      const rawLeadsOf = s => (Object.hasOwn(s, 'leads')
        ? (Array.isArray(s.leads) ? s.leads.filter(x => x && typeof x === 'object' && !Array.isArray(x) && typeof x.agent === 'string' && x.agent.trim() && x.agent.trim().toLowerCase() !== 'you') : [])
        : s.lead && typeof s.lead === 'object' && !Array.isArray(s.lead)
          ? (s.lead.kind === 'you' || !s.lead.agent ? [] : [{ agent: s.lead.agent, loft: s.lead.loft || s.lead.dev || HOME, ...(s.lead.place ? { place: s.lead.place } : {}) }])
          : []);
      const same = x => itemAgent(x) === wAgent && itemDev(x) === wantDev && itemPlace(x) === wantPlace;
      const curBase = rawLeadsOf(raw.settings || {});
      const alreadyOn = curBase.some(same);
      const on = !alreadyOn;
      if (on && !validLeads(st, [{ agent, dev: wantDev }]).length) return Promise.resolve({ ok: false, on: false });
      // 直接在设置里的 leads 上只增删点的那一个（兼容 loft/dev 与 place、不在线或隐藏设备），其余原样留着
      const p = patch(s => {
        const base = rawLeadsOf(s);
        const entry = wantPlace ? { agent: wAgent, loft: wantDev, place: wantPlace } : { agent: wAgent, loft: wantDev };
        const next = on
          ? (base.some(same) ? base : [...base, entry])
          : base.filter(x => !same(x));
        s.leads = next;
        s.lead = next.length
          ? { kind: 'agent', agent: next[0].agent, loft: itemDev(next[0]), ...(itemPlace(next[0]) ? { place: itemPlace(next[0]) } : {}) }
          : { kind: 'you' };
      });
      ui.stage.sel = ctx.defaultSel(); emit('ui.stage.sel');
      return p.then(() => ({ ok: true, on }));
    },
    setLead(l) {
      if (!validLead(st, l)) return Promise.resolve(false);
      return be.setLeads(l.kind === 'you' ? [] : [{ agent: l.agent, dev: l.dev }]);
    },
    retrySession() { return no(t('live.session.retryUnsupported')); },
    // 跳回对话：POST /api/open { loft, agent, session }
    openSession(id) {
      const s = by(st, id); if (!s) return no(t('live.session.gone'));
      return api('/api/open', { method: 'POST', body: { ...wireEnd(s), ...(s.cli ? { via: 'cli', cwd: s.cwd || '' } : {}) } }).then(() => {
        const title = s.title;
        if (s.cli) return t('live.session.openedTerminal', { title });
        if (s.dev === st.home) {
          const app = APP[s.agent];
          return app ? t('live.session.openedApp', { app, title }) : t('live.session.openedOwnApp', { title });
        }
        return t(st.DEV[s.dev]?.link === 'codex' ? 'live.session.openedLocalCodex' : 'live.session.opened', { title });
      });
    },
    // 中继站对话不一定在对话列表里，按 id 直接在 Codex 里打开
    openRelay(id) { return api('/api/open', { method: 'POST', body: { loft: 'local', agent: 'codex', session: id } }).then(() => t('live.relay.opened')); },
    openQueue(id) {
      const item = st.Q.find(q => q.id === id);
      if (!item || !raw.queue.some(q => q.id === id)) return Promise.resolve();
      if (st.SETUP?.capabilities?.notch === false) {
        if (item.band && st.T.some(task => task.id === item.band)) ctx.m.chanFocus(item.band, 'confirm');
        else ctx.m.setChan('all');
        ctx.m.setView('tasks');
        return Promise.resolve();
      }
      return api('/api/notch', { method: 'POST', body: { state: 'queue', band: item.id, demo: false } });
    },
    // 设置里刘海的演示：POST /api/notch { state, demo: true }，刘海用内置的示例内容演示，不动真数据
    notchDemo(state) {
      return api('/api/notch', { method: 'POST', body: { state: NOTCH[state] || state, target: '', session: '', band: '', demo: true } }).then(() => t('live.notch.demoStarted'));
    },
    // 派活：打开原生刘海的快速派活。POST /api/notch { state: 'compose', target, session }
    compose({ target, mode = 'new', session = '' } = {}) {
      // Claude Code 无可续聊窗口。打开独立的无项目频道，用户确认正文后才会发送。
      if (target?.startsWith('claude@')) {
        const channel = channelsOf(st, ui.chan.extra).find(c => c.id === LOOSE);
        const m = channel && mentionsOf(st, channel).find(x => x.k === target && x.fresh);
        if (!m || mode !== 'new' || session) return no(t('chan.pick.unavailable'));
        ui.chan.mode = 'task';
        ctx.m.setPicks([{ ...m, picked:true }], LOOSE);
        ctx.m.setChan(LOOSE);
        ctx.m.setView('tasks');
        return Promise.resolve(t('agents.claude.once'));
      }
      if (st.SETUP?.capabilities?.projectChannels) {
        if (mode !== 'new' || session || (target && !takes(st, target))) return no(t('chan.pick.unavailable'));
        return openProject(ctx, path => api('/api/projects/validate', { method:'POST', body:{ path } }), target);
      }
      const acp = target && isAcp(target.split('@')[0]);
      if (acp && !takes(st, target)) return no(t('chan.pick.unavailable'));
      const s = !acp && mode === 'msg' && by(st, session);
      return api('/api/notch', { method: 'POST', body: { state: 'compose', target: target ? keyToWire(target) : '', session: s ? sid(s) : '', band: '', demo: false } })
        .then(() => (s ? t('live.notch.composeMessage', { title: s.title }) : t('live.notch.composeTask')));
    },

    /* ---------- 设备和接入：设置里的 devices.* ---------- */
    renameDevice(d, v) {
      const D = st.DEV[d];
      if (!D || v == null) { emit('DEV'); return null; }
      const name = cleanName(v), old = D.name;
      const p = patch(s => { const n = at(s, ['devices', 'names']); if (name && name !== D.def) n[d] = name; else delete n[d]; });
      emit('DEV');
      const now = name || D.def;
      return p.then(() => (now === old ? null : t(name ? 'common.deviceRenamed' : 'common.deviceNameRestored', { name: now })));
    },
    setOnline() {},
    // 重新读一次本机对话（零 token 成本）
    refreshLocal() {
      return api('/api/lofts/local', { method: 'POST', body: {} }).then(async () => {
        if (await loadAll()) rebuild();
        return t('live.device.localRefreshed');
      });
    },
    // 重新读一次远程电脑：POST /api/lofts/refresh（经中继对话，要花 token）
    refreshRemote() { return api('/api/lofts/refresh', { method: 'POST', body: {} }).then(() => t('live.device.remoteRefreshed')); },
    reconnect(d) { return st.DEV[d]?.link === 'ssh' ? be.checkSSH(d) : be.refreshRemote(); },
    async checkSSH(d) {
      try {
        await sshDevice({ action: 'check', target: d });
        return t('conn.ssh.connected');
      } finally { await refreshSSH(); }
    },
    async setSSHReceive(accept) {
      await sshDevice({ action: 'receive', accept });
      await refetchSettings();
    },
    toggleConn(d, a) {
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c || c.na) return no(t('live.conn.unavailable'));
      const w = toWire(a), turnOn = !c.on;
      return patch(s => { const o = at(s, ['devices', 'off']), list = new Set(Array.isArray(o[d]) ? o[d] : []); if (turnOn) list.delete(w); else list.add(w); o[d] = [...list]; });
    },
    setConnModel(d, a, mdl) {
      if (isAcp(a)) return null;
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c) return null;
      const lv = levelsOf(st, a, mdl), think = mdl.startsWith('group/') ? '' : lv.includes(c.think) ? c.think : midLevel(lv);
      delete ui.hud.pick[`${a}@${d}`];
      const k = keyToWire(`${a}@${d}`);
      return patch(s => { const ms = at(s, ['devices', 'models']); if (mdl) ms[k] = { model: mdl, effort: think }; else delete ms[k]; }).then(() => (st.CONN[d] || []).find(x => x.a === a));
    },
    setConnThink(d, a, t) {
      if (isAcp(a)) return null;
      const c = (st.CONN[d] || []).find(x => x.a === a); if (!c) return null;
      delete ui.hud.pick[`${a}@${d}`];
      return patch(s => { at(s, ['devices', 'models'])[keyToWire(`${a}@${d}`)] = { model: c.model, effort: t }; }).then(() => (st.CONN[d] || []).find(x => x.a === a));
    },
    // 自己填的模型名（别的电脑上自定义的模型，本机读不到）：设置里 devices.customModels["agent@设备"]
    addCustomModel(d, a, name) {
      if (isAcp(a)) return null;
      const m = String(name || '').trim().slice(0, 80);
      if (!m) return null;
      if ((st.MODELS[a] || []).some(x => x[0] === m) || customModelsOf(st, a, d).includes(m)) return no(t('common.customModelExists', { model: m }));
      const k = keyToWire(`${a}@${d}`);
      return patch(s => { const cm = at(s, ['devices', 'customModels']); cm[k] = [...(Array.isArray(cm[k]) ? cm[k] : []), m]; }).then(() => t('live.model.added', { model: m }));
    },
    // 去掉的正好是默认模型时，默认也清掉
    removeCustomModel(d, a, m) {
      const k = keyToWire(`${a}@${d}`);
      return patch(s => {
        const cm = at(s, ['devices', 'customModels']); cm[k] = (Array.isArray(cm[k]) ? cm[k] : []).filter(x => x !== m); if (!cm[k].length) delete cm[k];
        const ms = at(s, ['devices', 'models']); if (ms[k] && ms[k].model === m) delete ms[k];
      }).then(() => t('live.model.removed', { model: m }));
    },
    // 版本号：GET /api/version（打开设置时读）。读不到时留着上次的
    loadVersion() {
      return get('/api/version').then(r => { st.VERSION = r; st.VERSION_ERR = ''; emit('VERSION'); },
        e => { st.VERSION_ERR = t('live.version.readError', { error: e.message }); emit('VERSION'); });
    },
    // 扩展页的目录：先拿本机有的，再请应用去网上看一次，有更新就换上。没网、没更新都不打扰
    async loadExtensions() {
      const read = async () => { const v = readCatalog((await get('/api/extensions')).catalog); if (!v) throw new Error(); if (v.rev !== st.EXT?.rev) { st.EXT = v; emit('EXT'); } };
      try { await read(); st.EXT_ERR = ''; } catch { st.EXT_ERR = '1'; emit('EXT_ERR'); }
      try { if ((await api('/api/extensions/refresh', { method: 'POST', body: {} })).updated) { await read(); st.EXT_ERR = ''; } }
      // 留着现在这份。没等到回话时应用可能已经换好了，再读一次
      catch (e) { if (!e.body) await read().catch(() => {}); }
    },
    // Claude 主题：GET /api/themes 回 { theme, plugin }。theme 是正用着的名字，plugin 是 Claude 里的 Pigeon 插件能不能实时换。没读到时留着上次的
    loadThemes: readThemes,
    // 只开这一个主题，空字符串是停用。没成时应用会退回原样，回的也是改完后的真实状态
    setTheme(theme) { return changeTheme({ theme }); },
    // 撤回上一次切换，连同那时关掉的 BackdropKit 插件一起放回去
    undoTheme() { return changeTheme({ undo: true }); },
    async reviewTask(id, accepted) {
      const result = await api(`/api/tasks/${encodeURIComponent(id)}/review`, { method: 'POST', body: { accepted } });
      if (result?.ok !== true || result.id !== id || result.review?.accepted !== accepted || !Number.isSafeInteger(result.review.updated)) {
        throw new Error(t('tasks.review.saveError'));
      }
      applyReview(result); rebuild();
      return result;
    },
    // 一件任务的全文：GET /api/notes/<编号>，发出去的正文和完整回信（原样的 Markdown）。
    // pigeon run 的活（pg- 开头）走 GET /api/runs/<编号>/full：完整的任务说明（brief）和 Codex 的完整回复（answer）。
    // 记下读的时候任务是什么状态；状态变了（比如回信到了）页面会再读一次
    loadFull(band) {
      st.FULL ??= {};
      const f = st.FULL[band], task = st.T.find(x => x.id === band), run = /^pg-/.test(band);
      if (f && f.busy) return Promise.resolve(f);
      st.FULL[band] = { ...(f || {}), busy: true, err: '', state: task ? task.state : '' }; emit('FULL');
      return get(run ? `/api/runs/${encodeURIComponent(band)}/full` : `/api/notes/${encodeURIComponent(band)}`).then(r => {
        if (!r || typeof r !== 'object') throw new Error(t('live.api.empty'));
        if (!st.FULL[band]) return; // 读的时候这件已经不在任务列表里了
        st.FULL[band] = { body: String((run ? r.brief : r.body) || ''), answer: String(r.answer || ''), busy: false, err: '', state: task ? task.state : '' };
      }).catch(e => { if (st.FULL[band]) st.FULL[band] = { ...st.FULL[band], err: t('live.full.readError', { error: e.message }) }; })
        .finally(() => { if (st.FULL[band]) st.FULL[band].busy = false; emit('FULL'); });
    },
    // 一件任务的过程：GET /api/trail/<编号>，接活的 agent 一步步做了什么。还在做的频道里每几秒读一次
    loadTrail(id) {
      st.TRAIL ??= {};
      const f = st.TRAIL[id], task = st.T.find(x => x.id === id);
      if (f && f.busy) return Promise.resolve(f);
      st.TRAIL[id] = { steps: [], total: 0, ...(f || {}), busy: true };
      return get(`/api/trail/${encodeURIComponent(id)}`).then(r => {
        if (!r || typeof r !== 'object') throw new Error(t('live.api.empty'));
        if (!st.TRAIL[id]) return;
        st.TRAIL[id] = { steps: Array.isArray(r.steps) ? r.steps : [], total: Number(r.total) || 0, note: String(r.note || ''), source: String(r.source || ''), busy: false, err: '', state: task ? task.state : '', at: Date.now() };
      }).catch(e => { if (st.TRAIL[id]) st.TRAIL[id] = { ...st.TRAIL[id], err: t('live.trail.readError', { error: e.message }), state: task ? task.state : '', at: Date.now() }; })
        .finally(() => { if (st.TRAIL[id]) st.TRAIL[id].busy = false; emit('TRAIL'); });
    },
    /* ---------- pigeon run 的产出：缩略图、大图、在访达中显示、复制到项目（应用只认这件 meta 里列着的路径） ---------- */
    outputUrl: (id, p) => `/api/runs/${encodeURIComponent(id)}/file?p=${encodeURIComponent(p)}`,
    revealOutput(id, p) { return api(`/api/runs/${encodeURIComponent(id)}/reveal`, { method: 'POST', body: { path: p } }).then(() => null); },
    // 回 { ok, copied, files }。插件还会补报一条 PigeonRun files 事件；这里先照回的改上，事件丢了也对
    copyOutputs(id) {
      return api(`/api/runs/${encodeURIComponent(id)}/copy`, { method: 'POST', body: {} }).then(r => {
        const cur = runs.get(id);
        if (cur && r && typeof r === 'object') { runs.set(id, runOut(cur, { copied: r.copied, files: r.files, copy_errors:r.errors || [] })); rebuild(); }
        return r;
      });
    },
    // 中继站：GET /api/relay 读在用的和用过的；POST /api/relay 换、归档、恢复、删除。改完再读一次
    loadRelay() {
      st.RELAY = { ...(st.RELAY || {}), busy: true, err: '' }; emit('RELAY');
      return get('/api/relay').then(r => { st.RELAY = { ...r, busy: false, err: '' }; emit('RELAY'); }, e => { st.RELAY = { ...(st.RELAY || {}), busy: false, err: t('live.relay.readError', { error: e.message }) }; emit('RELAY'); });
    },
    relayDo(action, id, host = '') {
      st.RELAY = { ...(st.RELAY || {}), busy: true }; emit('RELAY');
      return api('/api/relay', { method: 'POST', body: { action, id, host } })
        .then(r => be.loadRelay().then(() => relayMsg(action, r, host)), e => { st.RELAY = { ...(st.RELAY || {}), busy: false }; emit('RELAY'); throw e; });
    },
    applyPlan() { return no(t('live.conn.planUnsupported')); },
    undoPlan() {},
    // 移除设备：只是不在界面上显示（devices.hidden），不影响那台电脑；在添加设备里能恢复
    removeDevice(d) {
      const D = st.DEV[d]; if (!D || removalImpact(st, d).isLead) return null;
      if (D.link === 'ssh') return sshDevice({ action: 'remove', target: d }).then(async () => {
        await refreshSSH();
        ui.conn.rm = ''; emit('ui.conn.rm');
        return D.name;
      });
      ui.conn.rm = ''; emit('ui.conn.rm');
      return patch(s => { const dv = at(s, ['devices']); dv.hidden = [...new Set([...(Array.isArray(dv.hidden) ? dv.hidden : []), d])]; }).then(() => D.name);
    },
    restoreDevice(d) {
      const x = (st.HIDDEN || []).find(h => h.id === d);
      return patch(s => { const dv = at(s, ['devices']); dv.hidden = (Array.isArray(dv.hidden) ? dv.hidden : []).filter(v => v !== d); }).then(() => x?.name || d);
    },
    async addDevice() {
      const sh = ui.conn.sheet;
      if (sh?.link !== 'ssh') return no(t('live.device.addViaCodex'));
      const r = await sshDevice({ action: 'add', host: sh.host.trim(), port: sh.port, os: sh.os, name: sh.alias.trim() });
      await refreshSSH();
      ui.conn.fresh = r.device.id;
      m.toggleConnDev(r.device.id, true);
      if (ui.conn.sheet === sh) m.closeSheet();
      if (r.error) notify(r.error);
      return r.device.name;
    },

    /* ---------- 分派规则（dispatch.rules、quota.low）和协作的规矩（post.*）：马上改界面，后台存 ---------- */
    toggleRule(id) { demo.toggleRule(id); bg(patch(rulesFn())); },
    setRule(id, f, v) { demo.setRule(id, f, v); if (f === 'when' || f === 'kw') patchSoon('rules', rulesFn()); else bg(patch(rulesFn())); },
    addRule(to) { const r = demo.addRule(to); bg(patch(rulesFn())); return r; },
    delRule(id) { const r = demo.delRule(id); bg(patch(rulesFn())); return r; },
    restoreRule(r, i) { demo.restoreRule(r, i); bg(patch(rulesFn())); },
    moveRule(a, b) { demo.moveRule(a, b); bg(patch(rulesFn())); },
    setLow(v) { demo.setLow(v); bg(patch(s => { at(s, ['quota']).low = v; })); },
    toggleRule2(id) { const r = st.RULES2.find(x => x.id === id), p = RULE2_PATH[id]; if (r && p) bg(patch(s => setAt(s, p, !r.on))); },
    setRule2(id, v) { const p = RULE2_PATH[id]; if (p) bg(patch(s => setAt(s, p, v))); },
    // 设置页里非外观的几项：刘海 perch.notch / light / lightWhen / ears / shape / bars、额度显示 quota.show、跨设备等几秒 post.crossTimeoutSec
    persistSetting(k, v) {
      const P = { lang: [['language'], v], notch: [['perch', 'notch'], v === 'on'], quota: [['quota', 'show'], v], crossTimeoutSec: [['post', 'crossTimeoutSec'], v],
        // 刘海的灯效、什么时候亮、两侧、外形
        light: [['perch', 'light'], v], lightWhen: [['perch', 'lightWhen'], v], ears: [['perch', 'ears'], v], shape: [['perch', 'shape'], v] }[k];
      // 横条：和默认一样时删掉这一项
      if (k === 'bars') { const w = barsToWire(v); return patch(s => { const p = at(s, ['perch']); if (w) p.bars = w; else delete p.bars; }); }
      return P ? patch(s => setAt(s, P[0], P[1])) : undefined;
    },
    // 别的设置（通知 notify.*、交给 Codex 的活 codex.*、中继对话 post.relayThread、存储 storage.*）：path 是一串键
    setServer(path, v) {
      const magpie = path.join('.') === 'integrations.magpie.enabled';
      const resumeSince = path.join('.') === 'agents.opencode.resume' ? Date.now() : 0;
      if (magpie && (!raw.settingsKnown || enablingMagpie)) return no(t('integrations.status.settings'));
      if (magpie && v === true) {
        enablingMagpie++;
        return patch(s => setAt(s, path, v)).catch(e => {
          raw.settingsKnown = false;
          throw e;
        }).finally(() => { enablingMagpie--; rebuild(); });
      }
      const p = patch(s => {
        setAt(s, path, v);
        if (resumeSince) setAt(s, ['agents','opencode','resumeSince'],resumeSince);
        // 关闭本机集成也撤销顾问资格。以后重新打开只恢复查询，不能沿用旧授权发问题。
        if (magpie && !v && s.advisor?.magpie === true) s.advisor.magpie = false;
      });
      if (path[0] === 'storage' || path[0] === 'outputs' || (path[0] === 'codex' && ['imageDir', 'imageCopy'].includes(path[1]))) {
        return p.then(saved => be.reloadStorage().then(() => saved, () => saved));
      }
      return p;
    },
    reloadStorage() {
      return get('/api/storage').then(v => {
        if (v && typeof v === 'object' && Array.isArray(v.items)) { raw.storage = v; gen.storage++; rebuild(); }
        return raw.storage;
      }, () => raw.storage);
    },
    async moveStorage(to, { onProgress, pollMs = 300 } = {}) {
      const wantTo = String(to ?? '').trim();
      const normDir = p => String(p || '').trim().replace(/\/+$/, '');
      const storageMatchesTarget = cur => {
        if (!cur || typeof cur !== 'object') return false;
        if (!wantTo) {
          return !normDir(cur.configuredDataDir) && normDir(cur.dataDir) === normDir(cur.defaultDataDir);
        }
        const w = normDir(wantTo);
        return normDir(cur.configuredDataDir) === w
          || normDir(cur.dataDir) === w
          || normDir(cur.dataDirDisplay) === w;
      };
      const start = await api('/api/storage/move', { method: 'POST', body: { to: String(to ?? '') } });
      let finalRes = start;
      if (start && start.running) {
        onProgress?.({ phase: start.phase || 'preparing', done: Number(start.done) || 0, total: Number(start.total) || 0 });
        let pollErrs = 0;
        for (;;) {
          await new Promise(r => setTimeout(r, pollMs));
          let stMove = null;
          try {
            stMove = await api('/api/storage/move');
            pollErrs = 0;
          } catch (_) {
            // 应用在搬的过程中可能重启了：短暂重试几次，还拿不到再去读存储状态判断
            pollErrs++;
            if (pollErrs < 10) continue;
          }
          if (stMove && stMove.running) {
            onProgress?.({ phase: stMove.phase || 'moving', done: Number(stMove.done) || 0, total: Number(stMove.total) || 0 });
            continue;
          }
          if (stMove && stMove.result) {
            finalRes = stMove.result;
          } else {
            // 拿不到搬家结果（如应用搬家中途重启清空了内存任务态）：重读一次当前存储状态再下结论
            const cur = await be.reloadStorage();
            await refetchSettings();
            if (storageMatchesTarget(cur)) {
              finalRes = {
                ok: true,
                to: cur.dataDir || wantTo,
                toDisplay: cur.dataDirDisplay || wantTo || '~/.config/pigeon',
                dataDir: cur.configuredDataDir ?? '',
                moved: 0,
                recoveredAfterRestart: true,
              };
            } else {
              finalRes = { ok: false, error: t('conn.storage.moveFailed') };
            }
          }
          break;
        }
      }
      if (finalRes && finalRes.ok && !finalRes.recoveredAfterRestart) {
        await Promise.all([be.reloadStorage(), refetchSettings()]);
      }
      return finalRes;
    },
    resetStorageDir() {
      return api('/api/storage/reset-dir', { method: 'POST', body: {} }).then(async r => {
        await Promise.all([be.reloadStorage(), refetchSettings()]);
        return r;
      });
    },
    recoverStorageMove() {
      return api('/api/storage/recover', { method: 'POST', body: {} }).then(async r => {
        if (r && r.storage && Array.isArray(r.storage.items)) {
          raw.storage = r.storage; gen.storage++; rebuild();
        } else {
          await be.reloadStorage();
        }
        await refetchSettings();
        return r;
      });
    },
    abandonStorageMove() {
      return api('/api/storage/abandon', { method: 'POST', body: {} }).then(async r => {
        await Promise.all([be.reloadStorage(), refetchSettings()]);
        return r;
      });
    },
    setAutostart(enable) {
      return api('/api/autostart', { method: 'POST', body: { enable: !!enable } }).then(a => {
        if (a && typeof a === 'object') { raw.autostart = a; gen.autostart++; rebuild(); }
        return t(a?.enabled ? 'set.login.enabled' : 'set.login.disabled');
      });
    },
    setMcp(client, enable) {
      return api('/api/mcp', { method: 'POST', body: { client, enable: !!enable } }).then(m => {
        if (m && typeof m === 'object') { raw.mcp = m; gen.mcp++; rebuild(); }
        const name = { codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor' }[client] || client;
        return t(enable ? 'live.mcp.enabled' : 'live.mcp.disabled', { name });
      });
    },

    /* ---------- 任务 ---------- */
    // 重发：插件存了派活原文的（retryable）才能重发，命令行派的、应用重启以前派的也算。
    // 消息走 POST /api/send { retry_of }，应用交给 pigeon resend 从盘上读原文；pigeon run 的活走 POST /api/runs/<编号>/resend，在后台重派。
    // 结果照应用回的说：等你确认、暂停中排着、那台连不上、对方不在了；别的没发出的把应用的错误交给页面
    confirmRetry(id) {
      if (ui.tasks.retries.get(id) !== 'unknown') return;
      ui.tasks.retries.delete(id);
      emit('ui.tasks');
    },
    async retryTask(id, { snoozeOk = false } = {}) {
      const task = tById(st, id); if (!task) return null;
      if (!task.retryable) return no(t('live.task.retryUnavailable'));
      const retries = ui.tasks.retries;
      if (retries.get(id) === 'sending') return null;
      if (retries.has(id)) return { result: 'unknown', task: { id: '' } };
      retries.set(id, 'sending');
      emit('ui.tasks');
      let result;
      try {
        if (/^pg-/.test(id)) {
          let r;
          try { r = await api(`/api/runs/${encodeURIComponent(id)}/resend`, { method: 'POST', body: snoozeOk ? { snoozeOk: true } : {} }); }
          catch (e) { if (!uncertainError(e)) throw e; }
          if (r?.ok === false && !r.uncertain) throw new Error(r.error || t('live.api.empty'));
          result = r?.ok === true && !r.uncertain && typeof r.id === 'string' && r.id.trim()
            ? { result: 'flying', band: r.id } : { result: 'unknown' };
        } else {
          const to = by(st, task.to); if (!to) return { result: 'no_target', task: { id: '' } };
          const once = isAcp(to.agent) || to.agent === 'claude';
          if (once && !takes(st, `${to.agent}@${to.dev}`)) return no(t('chan.pick.unavailable'));
          const body = once ? { retry_of: id } : { to: wireEnd(to), text: '', title: task.title, project: '', model: '', effort: '', retry_of: id };
          result = await sendOne(snoozeOk ? { ...body, snoozeOk: true } : body);
          if (result.result === 'failed') throw new Error(result.error);
        }
        if (result.band && result.result !== 'unknown') ui.tasks.open = result.band;
        return { result: result.result, task: { id: result.band || '' } };
      } finally {
        if (result?.result === 'unknown') retries.set(id, 'unknown');
        else retries.delete(id);
        emit('ui.tasks');
      }
    },
    // 停下一件还没结束的活：POST /api/notes/<编号>/stop 或 /api/runs/<编号>/stop（应用交给 pigeon stop：整组停、记成已停止、放掉并发位）。
    // 回 { ok, detail }：detail 说撤没撤回（排进了 Codex 队列、经中继站转出去的撤不回）。先照回的改上，推送丢了也对
    stopTask(id) {
      const task = tById(st, id); if (!task) return null;
      const run = /^pg-/.test(id);
      return api(`/api/${run ? 'runs' : 'notes'}/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} }).then(r => {
        if (!r || r.ok === false) throw new Error(r?.error || t('live.api.empty'));
        if (run) { const cur = runs.get(id); if (cur && ['running', 'unconfirmed'].includes(cur.status)) runs.set(id, { ...cur, status: r.status ? runStatus(r.status) : 'stopped', summary: String(r.summary || cur.summary || ''), ended: Date.now(), updated: Date.now() }); }
        const detail = r.outcome === 'remote_unknown' ? t('tasks.ssh.stopUnknown') : String(r.detail || r.summary || '');
        if (!run) {
          const cur = notes.get(id);
          if (cur) notes.set(id, mergeNote(cur, { band: id, state: task.via === 'ssh' ? r.state : r.outcome === 'unconfirmed' ? 'lost' : 'stopped', ...(r.outcome === 'unconfirmed' ? { stop_unconfirmed: true } : {}), error: detail, updated: Date.now() }, Date.now()));
          if (task.via === 'ssh') refreshResults('notes');
        }
        rebuild();
        return { ok: true, detail, ...(tById(st, id)?.unsure ? { unsure: true } : {}) };
      });
    },
    async recoverTask(id) {
      const task = tById(st, id), note = notes.get(id);
      if (task?.via !== 'ssh' || task.state !== 'lost' || !note) return null;
      st.FULL ??= {};
      const stored = st.FULL[id] || {};
      if (stored.busy) return null;
      st.FULL[id] = { ...stored, busy: true, err: '' }; emit('FULL');
      try {
        const r = await sshDevice({ action: 'fetch', band: id });
        const current = notes.get(id);
        if (!current || r?.band !== id) throw new Error(t('live.api.empty'));
        const now = Date.now();
        const updated = mergeNote(current, { ...r, answer_preview: r.answer, updated: now }, now);
        notes.set(id, updated);
        st.FULL[id] = { body: String(r.body || stored.body || ''), answer: String(r.answer || stored.answer || ''), state: updated.state, err: '' };
        rebuild();
        return updated.state;
      } finally {
        if (st.FULL[id]) st.FULL[id].busy = false;
        emit('FULL');
      }
    },
    send() { return no(t('live.notch.composeTask')); },
    // 频道里直接派活：走 POST /api/send，本机新开对话带上频道目录，远程新开带上默认项目
    // targets 先抄一份：发的这段时间页面上的“交给”变了，也按点发出那一刻的发，结果和这份一一对应
    // stop：可选的 Promise，兑现时不再等（页面上的“停止等待”）
    async chanSend({ targets, text, chan, stop, snoozeAgents = [] }) {
      // SSE 和设备列表有 40 ms 的合并重画期。先固定用户看到的选择，再与已到达的最新状态比对。
      const connection = m => (st.CONN[m.dev] || []).find(c => c.a === m.agent);
      const ssh = m => st.DEV[m.dev]?.link === 'ssh';
      const allowed = m => canTake(connection(m)) && (ssh(m) || !(isAcp(m.agent) || m.agent === 'claude') || m.dev === st.home);
      const list = (targets || []).map(m => {
        const once = !ssh(m) && !m.acpResume && (m.agent === 'claude' || (connection(m)?.singleTurn && m.agent !== 'opencode'));
        return pinRecipient(st, chan, once && !m.endpoint ? { ...m, fresh:true, session:'' } : m);
      });
      const takeable = list.filter(allowed);
      if (soon) {
        clearTimeout(soon); soon = 0; rebuild();
        if (list.some(m => allowed(m) !== takeable.includes(m))) {
          return { results:list.map(() => ({ result:'no_target', error:t('chan.pick.unavailable') })) };
        }
      }
      if (!takeable.length) return no(t('chan.send.mentionFirst'));
      // 必须在第一次 POST 之前核对整批路径；一旦开始投递，网络故障才按收件人单独处理。
      const latest = chan?.id ? channelsOf(st, ui.chan.extra).find(x => x.id === chan.id) : chan;
      // 对话频道里派的活带上频道的对话，新开、接着说都留在这个频道。目录频道不带
      const own = originOfChan(st, latest), origin = own && { origin:{ ...own, agent:toWire(own.agent) } };
      const plans = new Map();
      const continuing = m => ['opencode','claude'].includes(m.agent) && !m.fresh && !!m.session && m.acpResume===true &&
        m.dev===st.home && canResumeTask(st, sameSession(st,m));
      for (const m of takeable) {
        const c = connection(m), resume=continuing(m), onlyNew = c.singleTurn && !resume;
        if ((m.agent==='opencode' || m.acpResume) && m.session && !resume) {
          return {results:list.map(()=>({result:'no_target',error:t('chan.destination.session')}))};
        }
        const recipient = onlyNew && !m.endpoint && !ssh(m) ? { ...m, fresh:true, session:'' } : m;
        const pinned = pinRecipient(st, chan, recipient);
        const issue = !latest && chan?.id ? 'chan.destination.changed' : recipientIssue(st, latest, pinned);
        const route = destination(st, latest, pinned)?.selected;
        if (issue || (onlyNew && m.endpoint)) {
          const error = t(issue || 'chan.destination.session');
          return { results:list.map(() => ({ result:'no_target', error })) };
        }
        plans.set(m, { pinned, route, session:pinned.endpoint || sameSession(st, pinned)?.wireSession || pinned.session });
      }
      // 一起发，每个各记各的结果（和 list 一一对应）：一个没发出、出了错都不影响别的，页面只留下没发出的那几个。
      // 整批到点、或者页面点了“停止等待”（stop 兑现）时，还没回的都记成 unknown
      const one = async m => {
        if (!takeable.includes(m)) return { result: 'skip' };
        const c = connection(m);
        const w = toWire(m.agent), isNew = (c.singleTurn && !continuing(m)) || m.fresh || !m.session;
        const { route, session } = plans.get(m);
        const project = route?.project, localCwd = route?.path;
        // 跨设备的自动标题由插件从正文生成。
        const title = m.dev === st.home ? briefTitle(text) : '';
        const channel = w === 'claude' && !ssh(m) && channelName(chan, st.home);
        // 只读也写明。可改只来自这次在收件人旁边的选择，不从设置或上一次沿用
        const access = w === 'claude' && accessOf(st, chan, plans.get(m).pinned);
        const sandbox = access && access !== 'text' ? { sandbox: access === 'edit' ? 'workspace-write' : 'read-only' } : {};
        const body = isNew
          ? { to: { loft: m.dev, agent: w, session: '' }, text, ...(title && title !== text ? { title } : {}), ...(channel ? { channel } : {}), ...channelParams(st, m),
              ...(project ? { project } : {}), ...(localCwd && m.dev === st.home ? { cwd: localCwd } : {}), ...sandbox, ...origin, why: { reason: '你在频道里派的' } }
          : { to: { loft: m.dev, agent: w, session, ...(continuing(m) && st.SETUP?.capabilities?.opencodeResume ? { acpResume: true } : {}) }, text, ...sandbox, ...origin, why: { reason: '你在频道里派的' } };
        const result = await sendOne(snoozeAgents.includes(m.agent) ? { ...body, snoozeOk: true } : body);
        if (ssh(m) && result.band) ctx.m.keepTaskFolder(result.band, chan);
        return result;
      };
      let timer;
      const late = new Promise(r => { timer = setTimeout(r, hardMs()); });
      const cut = (stop ? Promise.race([late, stop]) : late).then(() => ({ result: 'unknown', band: '', error: t('common.sendUnknown') }));
      const rs = await Promise.allSettled(list.map(m => Promise.race([one(m), cut])));
      clearTimeout(timer);
      return { results: rs.map(x => x.status === 'fulfilled' ? x.value : { result: 'failed', band: '', error: x.reason?.message || String(x.reason) }) };
    },

    /* ---------- 等你的一队：POST /api/queue/<id> { action: release | block } ---------- */
    qDo(id, ok, opt = {}) {
      if (down) return { msg: t('live.api.unreachable') };
      if (resolving.has(id)) return null;
      const q = id && st.Q.find(x => x.id === id);
      // SSE 可能已到，界面还在等下一次重画。两份队列都要有这个请求。
      if (!q || !raw.queue.some(x => x.id === id) || (q.deadline != null && q.deadline <= ctx.clock())) return { msg: t('queue.err.gone') };
      if (ok && isCut(q)) return { msg: cutNote(q) };
      if (opt.mask || typeof ok !== 'boolean') return { msg: t('queue.err.gone') };
      const action = ok ? 'release' : 'block';
      const remove = () => {
        if (raw.queue.some(x => x.id === id)) {
          raw.queue = raw.queue.filter(x => x.id !== id);
          gen.queue++;
        }
        rebuild();
      };
      resolving.add(id);
      return api(`/api/queue/${encodeURIComponent(id)}`, { method: 'POST', body: { action } }).then(r => {
        if (r?.ok !== true || (r.action && r.action !== action)) throw new Error(t('queue.err.gone'));
        remove();
        if (!ok) return { msg: t('common.queueBlocked') };
        const d = q.to?.dev;
        if (d && isPaused(st, d)) return { msg: t('live.queue.releasedWhilePaused') };
        return { msg: t('demo.queue.released', { name: devName(d) }) };
      }, e => {
        if (e.status === 404) remove();
        throw e;
      }).finally(() => resolving.delete(id));
    },
    qAuto() { return no(t('live.queue.relayUnsupported')); },
    expire() { return []; }, // 到点没人理由应用判，结果经 SSE 回来
    incoming() { return no(t('live.queue.relayAndSplitUnsupported')); },

    /* ---------- Codex 回调的开关：GET/POST /api/codex/hooks，马上生效，不进设置文件 ---------- */
    loadCodexHooks() {
      st.HOOKS = { ...(st.HOOKS || {}), busy: true }; emit('HOOKS');
      return get('/api/codex/hooks').then(h => { st.HOOKS = { ...h, busy: false }; emit('HOOKS'); }, e => { st.HOOKS = { busy: false, err: t('live.hooks.readError', { error: e.message }) }; emit('HOOKS'); });
    },
    setCodexHooks(enable) {
      const before = st.HOOKS;
      st.HOOKS = { ...(before || {}), busy: true }; emit('HOOKS');
      return api('/api/codex/hooks', { method: 'POST', body: { enable } }).then(h => { st.HOOKS = { ...h, busy: false }; emit('HOOKS'); return h; },
        e => { st.HOOKS = { ...(before || {}), busy: false, err: t('live.hooks.writeError', { error: e.message }) }; emit('HOOKS'); throw e; });
    },
  };
  return be;
}

