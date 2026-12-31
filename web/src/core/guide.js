// 第一次使用的引导（纯逻辑，不碰 DOM）：判断是否自动出现、从哪一步接着来、候选指挥与接收方、连接计划、首单进度。
// 复用 core/setup.js 的 setupStatus、checkRoute、verificationOf、nodeState、claudeState、codexState，不另造一套状态。
import { AG, receiveOnly } from './labels.js';
import { canTake, acpEnabled, acpSetupPlace, claudeEnabled, GROK_ACP_PLACE, GROK_ACP_PROVIDER } from './names.js';
import { setupStatus, checkRoute, nodeState, claudeState, codexState, codexLoginCmd, installOf } from './setup.js';
import { mcpPresent } from '../backend/adapt.js';

const LEAD_PRIORITY = ['claude', 'codex', 'cursor', 'antigravity', 'copilot', 'gemini', 'windsurf', 'cline', 'qwen', 'kilo', 'kimi', 'qoder', 'codebuddy', 'kiro', 'droid', 'dsh'];
const RECV_PRIORITY = ['codex', 'dsh', 'antigravity', 'claude', 'cursor', 'gemini', 'opencode', 'copilot', 'cline', 'qwen', 'kilo', 'kimi', 'qoder', 'codebuddy', 'goose', 'vibe', 'minimax'];

const prio = (list, a) => { const i = list.indexOf(a); return i < 0 ? list.length : i; };

export function isGuideSkipped(st, saved = null) {
  return st?.SRV?.guide?.skipped === true || !!saved?.guide?.skipped || !!st?.ui?.guide?.skipped;
}

// 只要验证过或有任何真实任务记录，就算已经在用的老用户，升级后绝不自动弹出引导。
// 进行中但尚未通过的一次首单验证任务不算“老用户记录”，中途关掉仍可继续完成。
export function hasExistingHistory(st) {
  if ((st?.SETUP?.checked || []).length > 0) return true;
  return (st?.T || []).some(t => !t.verification || (t.verification?.v === 1 && t.verification.matched === true));
}

export function shouldAutoGuide(st, saved = null) {
  const S = setupStatus(st);
  if (!S.known || S.ok) return false;
  if (isGuideSkipped(st, saved)) return false;
  if (st.notesKnown === false || hasExistingHistory(st)) return false; // 任务记录没读到时说不准，不弹
  return true;
}

// Node 没问题时完全不提；有问题才插到最前面。
export function guideSteps(st) {
  return nodeState(st?.SETUP) !== 'ok'
    ? ['node', 'lead', 'receiver', 'connect', 'verify']
    : ['lead', 'receiver', 'connect', 'verify'];
}

export function defaultLeadPlace(f) {
  if (!f || !Array.isArray(f.places) || !f.places.length) return '';
  if (f.id === 'deepseek') return 'mcp';
  if (f.id === 'claude') {
    const s = f.places.find(p => p.id === 'desktop')?.st;
    return s && (s.configured || (f.detectedBy?.includes('Claude.app') && !f.detectedBy?.includes('claude') && !s.error && !s.present))
      ? 'desktop' : 'plugin';
  }
  const files = f.places.filter(p => p.kind !== 'manual');
  if (f.id === 'cline' && f.acp?.available) files.sort((a, b) => Number(b.id === 'cli-config') - Number(a.id === 'cli-config'));
  const p = files.find(p => (f.id === 'copilot' ? p.st?.detected : !p.optional || p.st?.detected)
    && !p.st?.error && !p.st?.disabled
    && (!p.st?.present || p.st.configured || (p.st.ours && p.st.identity && p.st.old)))
    || files.find(p => !p.st?.error && !p.st?.disabled)
    || files[0];
  return p ? p.id : '';
}

export const leadRouteKey = (a, place) => (a === 'claude' && place === 'desktop'
  ? 'claude:desktop' : a === 'copilot' && place === 'cli-mcp' ? 'copilot:cli-mcp' : a || '');

export const leadTogglePlace = (a, place) => (a === 'claude' && place === 'desktop' ? 'desktop' : '');

function familiesOf(st) {
  if (st?.AGS?.list?.length) return st.AGS.list;
  // 目录尚未加载时的轻量兜底：只根据本机连接列表构造基础项
  return (st?.CONN?.[st.home] || []).map(c => ({
    a: c.a, id: c.a === 'dsh' ? 'deepseek' : c.a, name: AG[c.a]?.name || c.a,
    detected: !c.na, added: !c.na ? { places: c.how || [] } : null,
    receive: c.inn === 'nope' ? 'none' : 'cli',
    places: c.a === 'claude' ? [{ id: 'plugin', kind: 'manual' }] : [{ id: 'config', kind: 'json', st: { configured: c.how?.includes('mcp') } }],
  }));
}

export function leadCandidates(st) {
  const list = familiesOf(st).filter(f => !receiveOnly(f.id));
  const local = st?.CONN?.[st.home] || [];
  const route = st?.SETUP ? checkRoute(st) : { leads: [], lead: '', place: '' };
  const activeSessions = new Set((st?.S || []).filter(s => s.dev === st.home && !s.relay && !s.stub).map(s => s.agent));

  const items = list.map(f => {
    const place = route.lead === f.a && route.place ? route.place : defaultLeadPlace(f);
    const conn = local.find(c => c.a === f.a);
    const placeObj = f.places?.find(p => p.id === place);
    const detected = !!(f.detected || f.added || (conn && !conn.na));
    const configured = place === 'plugin'
      ? (!!f.added?.places?.includes('plugin') && claudeState(st?.SETUP) === 'ok')
      : place === 'mcp' ? false : !!placeObj?.st?.configured;
    const isLead = route.leads.includes(leadRouteKey(f.a, place));
    const autoLead = f.id !== 'deepseek';
    return {
      a: f.a, id: f.id, name: f.name || AG[f.a]?.name || f.a, place,
      detected, configured, isLead, autoLead,
      hasSession: activeSessions.has(f.a),
      install: !detected ? installOf(st, f.a) : null,
      fam: f,
    };
  });

  const detected = items.filter(x => x.detected && (x.autoLead || x.isLead))
    .sort((x, y) => Number(y.isLead) - Number(x.isLead) || Number(y.hasSession) - Number(x.hasSession) || prio(LEAD_PRIORITY, x.a) - prio(LEAD_PRIORITY, y.a));
  const others = items.filter(x => !detected.includes(x))
    .sort((x, y) => prio(LEAD_PRIORITY, x.a) - prio(LEAD_PRIORITY, y.a));

  const best = (route.lead && detected.find(x => x.a === route.lead)?.a)
    || detected[0]?.a || '';
  return { detected, others, all: [...detected, ...others], best };
}

export function receiverStatus(st, f) {
  if (!f || f.receive === 'none') return { ready: false, issue: 'unsupported', bin: '', cmd: '', place: '' };
  if (f.a === 'codex') {
    const cs = codexState(st?.SETUP);
    if (cs === 'missing') return { ready: false, issue: 'missing', bin: 'codex', cmd: installOf(st, 'codex')?.cmd || 'npm install -g @openai/codex', place: '' };
    if (cs === 'login') return { ready: false, issue: 'login', bin: 'codex', cmd: codexLoginCmd(st?.SETUP), place: '' };
    return { ready: true, issue: '', bin: 'codex', cmd: '', place: '' };
  }
  if (f.a === 'dsh') {
    if (f.receiverError) return { ready: false, issue: 'error', bin: 'dsh', cmd: '', error: f.receiverError, place: '' };
    if (!f.detected || f.receiverAvailable === false) return { ready: false, issue: 'missing', bin: 'dsh', cmd: installOf(st, 'dsh')?.cmd || '', place: '' };
    return { ready: true, issue: '', bin: 'dsh', cmd: '', place: '' };
  }
  if (f.a === 'antigravity') {
    if (f.receiverError) return { ready: false, issue: 'error', bin: 'agy', cmd: '', error: f.receiverError, place: '' };
    const cliOk = st?.mode === 'live' ? !!st.AGY_CLI : (f.detected && st?.AGY_CLI !== false);
    if (!cliOk) return { ready: false, issue: 'missing', bin: 'agy', cmd: installOf(st, 'antigravity')?.cmd || '', place: '' };
    if (st?.SETUP?.agyVia === 'app') return { ready: false, issue: 'agyApp', bin: 'agy', cmd: '', place: '' };
    return { ready: true, issue: '', bin: 'agy', cmd: '', place: '' };
  }
  if (f.a === 'claude') {
    if (!f.claudeCode?.available) return { ready: false, issue: 'missing', bin: 'claude', cmd: 'npm install -g @anthropic-ai/claude-code', place: 'cli' };
    if (['loggedOut', 'expired'].includes(f.claudeCode.login)) return { ready: false, issue: 'login', bin: 'claude', cmd: 'claude auth login', place: 'cli' };
    return { ready: true, issue: '', bin: 'claude', cmd: '', place: 'cli' };
  }
  if (f.a === 'minimax') {
    if (!f.detected) return { ready: false, issue: 'missing', bin: 'mmx', cmd: installOf(st, 'minimax')?.cmd || '', place: '' };
    if (['loggedOut', 'expired'].includes(f.login)) return { ready: false, issue: 'login', bin: 'mmx', cmd: 'mmx auth login', place: '' };
    return { ready: true, issue: '', bin: 'mmx', cmd: '', place: '' };
  }
  if (f.acp || f.receive === 'acp') {
    const place = acpSetupPlace(f);
    if (!place) {
      const inst = installOf(st, f.a);
      return { ready: false, issue: 'missing', bin: inst?.bin || f.acp?.command?.split(' ')[0] || f.a, cmd: inst?.cmd || '', place: 'acp' };
    }
    if (['loggedOut', 'expired'].includes(f.login)) return { ready: false, issue: 'login', bin: f.acp?.command?.split(' ')[0] || f.a, cmd: '', place };
    return { ready: true, issue: '', bin: f.acp?.command?.split(' ')[0] || f.a, cmd: '', place };
  }
  return { ready: !!f.detected, issue: f.detected ? '' : 'missing', bin: '', cmd: installOf(st, f.a)?.cmd || '', place: '' };
}

export function receiverCandidates(st, leadA) {
  const list = familiesOf(st).filter(f => f.a !== leadA && f.receive !== 'none');
  const local = st?.CONN?.[st.home] || [];
  const route = st?.SETUP ? checkRoute(st) : { agent: '', receivers: [] };

  const items = list.map(f => {
    const status = receiverStatus(st, f);
    const conn = local.find(c => c.a === f.a);
    const active = canTake(conn) && route.receivers.includes(f.a);
    // 本机检测到并且可用，或者检测到且有明确的安装/登录一行命令可以就地解决
    const actionable = !!(status.cmd || status.issue === 'login' || status.issue === 'agyApp');
    const usable = status.ready || (!!(f.detected || f.added) && actionable);
    return {
      a: f.a, id: f.id, name: f.name || AG[f.a]?.name || f.a,
      detected: !!(f.detected || f.added), usable, active, ...status, fam: f,
    };
  });

  const detected = items.filter(x => x.usable)
    .sort((x, y) => Number(y.active) - Number(x.active) || Number(y.ready) - Number(x.ready) || prio(RECV_PRIORITY, x.a) - prio(RECV_PRIORITY, y.a));
  const others = items.filter(x => !detected.includes(x))
    .sort((x, y) => prio(RECV_PRIORITY, x.a) - prio(RECV_PRIORITY, y.a));

  const best = (route.agent && route.agent !== leadA && detected.find(x => x.a === route.agent)?.a)
    || detected.find(x => x.ready)?.a
    || detected[0]?.a || '';
  return { detected, others, all: [...detected, ...others], best };
}

// 计算第 3 步“连上它们”需要做的动作（沿用 store.planAgent / store.addAgent / store.toggleLead）
export function connectPlan(st, { lead, leadPlace, receiver, receiverPlace }) {
  const list = familiesOf(st);
  const local = st?.CONN?.[st.home] || [];
  const route = st?.SETUP ? checkRoute(st) : { leads: [], receivers: [] };

  const leadFam = list.find(f => f.a === lead) || null;
  const recvFam = list.find(f => f.a === receiver) || null;
  const leadConn = local.find(c => c.a === lead);
  const recvConn = local.find(c => c.a === receiver);

  const lPlace = leadPlace || (leadFam ? defaultLeadPlace(leadFam) : '');
  const lPlaceObj = leadFam?.places?.find(p => p.id === lPlace);
  const leadNeedsPlugin = lead === 'claude' && lPlace === 'plugin' && claudeState(st?.SETUP) !== 'ok';
  // 手动加好并设为指挥后就不再卡在这一步
  const leadManualMcp = lead === 'dsh' && lPlace === 'mcp' && !route.leads.includes(leadRouteKey(lead, lPlace));
  const leadNeedsAdd = !!leadFam && !(lead === 'dsh' && lPlace === 'mcp') && (
    !leadFam.added
    || (lPlace === 'plugin' && !leadFam.added.places?.includes('plugin'))
    || (lPlace && lPlace !== 'plugin' && !lPlaceObj?.st?.configured)
  );
  const leadPlaces = lPlace ? [lPlace] : [];
  const leadNeedsEnable = !!leadConn && !leadConn.on;
  const leadNeedsToggle = !!lead && !leadManualMcp && !route.leads.includes(leadRouteKey(lead, lPlace));

  const rStatus = recvFam ? receiverStatus(st, recvFam) : { ready: false, place: '' };
  const rPlace = receiverPlace || rStatus.place || '';
  let recvNeedsAdd = false;
  let recvPlaces = [];
  if (recvFam) {
    if (recvFam.acp || recvFam.receive === 'acp') {
      const wantGrok = rPlace === GROK_ACP_PLACE;
      const enabled = wantGrok
        ? (recvFam.grokAcp?.enabled === true && recvFam.added?.acpProvider === GROK_ACP_PROVIDER)
        : acpEnabled(recvFam);
      recvNeedsAdd = !enabled;
      recvPlaces = [rPlace || acpSetupPlace(recvFam) || 'acp'];
    } else if (recvFam.a === 'claude') {
      recvNeedsAdd = !claudeEnabled(recvFam);
      recvPlaces = ['cli'];
    } else if (recvFam.receive === 'text' || recvFam.id === 'deepseek') {
      recvNeedsAdd = !recvFam.added;
      recvPlaces = [];
    } else if (recvFam.a === 'codex' || recvFam.a === 'antigravity') {
      recvNeedsAdd = !recvFam.added;
      recvPlaces = recvFam.added ? [] : ['config'];
    } else {
      recvNeedsAdd = !recvFam.added || !canTake(recvConn);
      recvPlaces = rPlace ? [rPlace] : [];
    }
  }
  const recvNeedsEnable = !!recvConn && !recvConn.on;
  const recvNeedsAgyCli = receiver === 'antigravity' && st?.SETUP?.agyVia === 'app';

  const needsWrite = leadNeedsAdd || recvNeedsAdd || leadNeedsToggle || leadNeedsEnable || recvNeedsEnable || recvNeedsAgyCli;
  const readyForVerify = !needsWrite && !leadNeedsPlugin && !leadManualMcp && rStatus.ready && !!lead && !!receiver;

  return {
    leadFam, recvFam, leadPlace: lPlace, recvPlace: rPlace,
    leadNeedsAdd, leadPlaces, leadNeedsToggle, leadNeedsEnable, leadNeedsPlugin, leadManualMcp,
    recvNeedsAdd, recvPlaces, recvNeedsEnable, recvNeedsAgyCli, recvStatus: rStatus,
    needsWrite, readyForVerify,
    leadAlreadyMcp: !!leadFam && mcpPresent(leadFam),
  };
}

// 中途关掉后下次从没完成的那一步接着来：优先看真实连接状态，再看上次未提交的选择草稿。
// 重新打开时，验证的两端沿用上次在引导里选的，不然会换成别的接收方
export function restoreGuideRoute(ui) {
  const g = ui.guide;
  if (!g.lead || !g.receiver) return;
  ui.conn.checkLead = leadRouteKey(g.lead, g.leadPlace);
  ui.conn.checkAgent = g.receiver;
}

export function guideResumeStep(st, draft = null) {
  if (nodeState(st?.SETUP) !== 'ok') return 'node';
  const S = setupStatus(st);
  if (!S.known || S.ok) return 'lead';
  const r = S.route;
  const preVerifyOk = !!r.lead && !!r.agent && !S.steps.some(s => s.id !== 'verify' && !s.ok);
  if (preVerifyOk) return 'verify';
  if (r.lead && r.agent && S.steps.some(s => s.id === 'claude' && !s.ok)) return 'connect';

  const leads = leadCandidates(st);
  // 上次选的指挥还没装好，就仍停在第一步
  const draftLead = draft?.lead && leads.all.some(x => x.a === draft.lead && x.detected) ? draft.lead : '';
  const effectiveLead = r.lead || draftLead;
  if (!effectiveLead) return 'lead';

  const recvs = receiverCandidates(st, effectiveLead);
  const draftRecv = draft?.receiver && draft.receiver !== effectiveLead
    ? recvs.all.find(x => x.a === draft.receiver) : null;
  const routeRecv = r.agent && r.agent !== effectiveLead
    ? recvs.all.find(x => x.a === r.agent) : null;
  const chosenRecv = routeRecv || draftRecv;
  if (chosenRecv && chosenRecv.ready) return 'connect';
  return 'receiver';
}

// 第 4 步实时四段进度：连上了 → 发出了 → 有回信 → 取回了
export function verifyProgress(check, handshake = false, demoStage = 0) {
  if (demoStage > 0) {
    return [
      { id: 'connected', done: demoStage >= 1, active: demoStage === 1 },
      { id: 'sent', done: demoStage >= 2, active: demoStage === 2 },
      { id: 'reply', done: demoStage >= 3, active: demoStage === 3 },
      { id: 'read', done: demoStage >= 4, active: false },
    ];
  }
  const s = check?.state || 'ready';
  const connected = !!check?.id || s === 'verified' || !!handshake;
  const sent = ['flying', 'delivered', 'returned', 'verified', 'mismatch'].includes(s);
  const reply = ['returned', 'verified', 'mismatch'].includes(s);
  const read = s === 'verified';
  const failed = s === 'failed' || s === 'mismatch';
  const items = [
    { id: 'connected', done: connected },
    { id: 'sent', done: sent },
    { id: 'reply', done: reply },
    { id: 'read', done: read },
  ];
  const nextIdx = failed ? -1 : items.findIndex(x => !x.done);
  return items.map((x, i) => ({ ...x, active: i === nextIdx && (i > 0 || connected) }));
}

export function guideExamples(receiverA) {
  const name = AG[receiverA]?.name || receiverA || 'Codex';
  const keys = receiverA === 'codex'
    ? ['guide.done.ex.review', 'guide.done.ex.image', 'guide.done.ex.debug']
    : ['guide.done.ex.review', 'guide.done.ex.parallel', 'guide.done.ex.debug'];
  return keys.map(key => ({ key, vars: { receiver: name } }));
}
