// 从状态里查东西、起名字。纯函数，第一个参数都是状态对象 st（见 store.js），不碰 DOM。
// 约定：本机是哪台一律读 st.home，不写死；指挥读 st.lead（{ kind: 'agent', agent, dev } 或 { kind: 'you' }）。
import { AG, APP, isAcp } from './labels.js';
import { t } from '../i18n.js';

// “agent@设备”这种写法：规则、额度、派活对象都用它
export const agOf = k => k.split('@')[0];
export const dvOf = k => k.split('@')[1];
export const keyOf = s => `${s.agent}@${s.dev}`;
// 契约里的 { dev, agent } 和 “agent@设备” 互换
export const keyOfEnd = e => `${e.agent}@${e.dev}`;
export const endOf = k => ({ agent: agOf(k), dev: dvOf(k) });

// 你自己：你在 Pigeon 里派的活，发件人是这个（契约里 from.agent 是 you）
export const youOf = st => ({ id: 'you', agent: 'you', dev: st.home, title: t('names.youSession'), state: 'idle', note: '' });
export const by = (st, id) => (id === 'you' ? youOf(st) : st.S.find(s => s.id === id));
export const kids = (st, s) => st.S.filter(x => x.parent === s.id);
export const tById = (st, id) => st.T.find(t => t.id === id);
export const ruleById = (st, id) => st.RULES.find(r => r.id === id);
export const cross = (st, t) => by(st, t.from).dev !== by(st, t.to).dev;

/* ---------- 指挥（支持多个；用户随时都能经 Pigeon 派活） ---------- */
// 规范化的指挥列表：[{ agent, dev }, ...]。兼容只改了 st.lead 的旧状态/测试
export function leadsOf(st) {
  if (Array.isArray(st?.leads)) {
    const l = st.lead, first = st.leads[0];
    if (l && l.kind === 'you' && st.leads.length) return [];
    if (l && l.kind === 'agent' && (!first || first.agent !== l.agent || first.dev !== l.dev)) return [{ agent: l.agent, dev: l.dev }];
    return st.leads;
  }
  const l = st?.lead;
  if (l && l.kind === 'agent' && l.agent && l.dev) return [{ agent: l.agent, dev: l.dev }];
  return [];
}
export const leadKeys = st => leadsOf(st).map(l => `${l.agent}@${l.dev}`);
export const isLead = (st, a, d) => leadsOf(st).some(l => l.agent === a && l.dev === d);
export const isLeadKey = (st, k) => !!k && leadKeys(st).includes(k);
export const isYou = st => leadsOf(st).length === 0;
// 主指挥在哪台：没有 agent 指挥时算本机
export const leadDev = st => leadsOf(st)[0]?.dev || st.home;
export const leadKey = st => leadKeys(st)[0] || 'you';
// Claude 单轮接收生成的占位记录不能充当插件或桌面聊天的发件对话。
const leadCandidate = (st, s, l) => s.agent === l.agent && s.dev === l.dev && !s.parent
  && (s.agent !== 'claude' || !s.stub || st.T.some(task => task.from === s.id));
// 某个指挥的对话：它在那台上最近一次派活的对话；没派过活就是它在那台上的第一个对话
export function leadSessionFor(st, l) {
  if (!l || !l.agent || !l.dev) return null;
  const mine = st.S.filter(s => leadCandidate(st, s, l));
  const t = st.T.find(t => mine.some(s => s.id === t.from)); // T 从新到旧
  return t ? by(st, t.from) : mine[0] || null;
}
// 第一个指挥的那个对话；没有 agent 指挥时为 null
export function leadSession(st) {
  const ls = leadsOf(st);
  return ls.length ? leadSessionFor(st, ls[0]) : null;
}
// 所有指挥在各自设备上的顶层对话
export function allLeadSessions(st) {
  const seen = new Set(), out = [];
  for (const l of leadsOf(st)) {
    const first = leadSessionFor(st, l);
    const list = first ? [first, ...st.S.filter(s => s !== first && leadCandidate(st, s, l))] : [];
    for (const s of list) if (!seen.has(s.id)) { seen.add(s.id); out.push(s); }
  }
  return out;
}
// 能不能当指挥：接入页里能发出（out 不是 nope）、开着的 agent
const leadable = c => c.a !== 'minimax' && c.a !== 'opencode' && c.on && c.out !== 'nope';
export const canLead = (st, a, d) => (st.CONN[d] || []).some(c => c.a === a && leadable(c));
export const leadOptions = st => Object.keys(st.DEV).flatMap(d => (st.CONN[d] || []).filter(leadable).map(c => `${c.a}@${d}`));
// 旧演示的 Claude 中继标为 part，不是本机 CLI 接收入口。
export const canTake = c => !!c && c.on && (c.a === 'claude' ? c.inn === 'yes' : c.inn !== 'nope');
export const claudeEnabled = f => f?.id === 'claude' && f.receive === 'claude-code'
  && Array.isArray(f.added?.places) && f.added.places.includes('cli') && f.claudeCode?.enabled === true;
export const GROK_ACP_PLACE = 'grok-acp';
export const GROK_ACP_PROVIDER = 'grok-build';
export const isAcpPlace = place => place === 'acp' || place === GROK_ACP_PLACE;
// ACP 接收和 MCP 外派互相独立。添加过编辑器或找到命令都不能代替显式启用。
export const acpEnabled = f => isAcp(f?.id) && f.receive === 'acp' && f.acp?.enabled === true
  && Array.isArray(f.added?.places) && f.added.places.includes('acp');
export const legacyAcpAvailable = f => f?.acp?.available === true && f.added?.acpProvider !== GROK_ACP_PROVIDER
  && f.acp.provider !== GROK_ACP_PROVIDER;
export const acpSetupPlace = f => legacyAcpAvailable(f) ? 'acp'
  : f?.grokAcp?.setupSupported && f.grokAcp.available === true ? GROK_ACP_PLACE : '';
// 照 catalog.mjs 的 receive 决定卡片上写“可接活”还是“只往外派”
export function canReceiveAgent(a, rows = [], fam = null) {
  if (a === 'dsh' && fam?.receiverAvailable === false) return false;
  if (a === 'claude') return claudeEnabled(fam) && fam.claudeCode.available === true && fam.claudeCode.login === 'ok';
  if (fam?.receive === 'acp') return acpEnabled(fam) && (fam.added.acpProvider === GROK_ACP_PROVIDER
    ? fam.grokAcp?.enabled === true && fam.grokAcp.available === true : legacyAcpAvailable(fam));
  if (fam?.receive === 'text') return fam.detected;
  if (fam && typeof fam.receive === 'string') return fam.receive !== 'none';
  return rows.some(([, c]) => c && c.inn !== 'nope');
}
// 读进来的指挥还能不能用：Pigeon（无 agent 指挥），或者还接着、能发出的那个 agent
export const validLead = (st, l) => !!l && (l.kind === 'you' || (l.kind === 'agent' && !isAcpPlace(l.place)
  && !(l.agent === 'claude' && l.place === 'cli') && canLead(st, l.agent, l.dev)));
export function validLeads(st, list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const l of list) {
    if (!l || !l.agent || !l.dev || (l.agent === 'claude' && l.place === 'cli')) continue;
    const k = `${l.agent}@${l.dev}`;
    if (seen.has(k) || !canLead(st, l.agent, l.dev)) continue;
    seen.add(k); out.push({ agent: l.agent, dev: l.dev });
  }
  return out;
}
// 设备名、规则文字里不留尖括号、引号和 &，最多 24 个字
export const cleanName = v => String(v || '').replace(/[<>"&]/g, '').trim().slice(0, 24);

// 一组对话合起来算什么状态：等你 > 出错 > 在干活 > 刚完成 > 空闲
export const worst = ss => ['wait', 'error', 'run', 'done', 'idle'].find(x => ss.some(s => s.state === x)) || 'idle';

// 设备改过名没有
export const named = (st, d) => !!st.DEV[d] && st.DEV[d].name !== st.DEV[d].def;
const defaultMac = (st, d) => d === st.home && st.DEV[d]?.name === '这台 Mac';
export const devName = (st, d) => defaultMac(st, d) ? t('device.thisMac') : (st.DEV[d]?.name ?? (st.HIDDEN || []).find(h => h.id === d)?.name ?? d);
// 没改过名时，本机叫“本机”，别的电脑取电脑名“-”前那一段；改过名就用新名字；已隐藏/不在线的设备也能安全显示名字
export const shortDev = (st, d, full) => {
  const D = st.DEV[d];
  if (!D) {
    const h = (st.HIDDEN || []).find(x => x.id === d);
    return h ? h.name : d;
  }
  if (named(st, d) || (full && defaultMac(st, d))) return devName(st, d);
  if (d === st.home) return t('device.here');
  return full ? D.name : D.name.split('-')[0];
};
// 界面上的“Codex（本机）”，跟着界面语言
export const nameOf = (st, k) => {
  if (k === 'you') return t('agent.you');
  const a = agOf(k), d = dvOf(k), D = st.DEV[d];
  const device = !D ? t('names.removedDevice') : d === st.home && !named(st, d) ? t('device.here') : devName(st, d);
  return t('names.agentAt', { name: AG[a]?.name || a, device });
};
// 写进给指挥看的提示里的同一个名字：总是简体（提示原文不跟界面语言走，见 core/route.js 的 promptText）
const AG_ZH = { you: 'Pigeon' };
export const promptName = (st, k) => {
  if (k === 'you') return AG_ZH.you;
  const a = agOf(k), d = dvOf(k), D = st.DEV[d];
  const device = !D ? '已移除的设备' : d === st.home && !named(st, d) ? '本机' : D.name;
  return `${a === 'you' ? AG_ZH.you : AG[a]?.name || a}（${device}）`;
};
export const online = (st, d) => !!st.DEV[d] && st.DEV[d].online !== false;
export const taskError = task => task.via === 'ssh' && task.state === 'lost' ? t('tasks.ssh.noReply') : task.error;

// 回到它自己的应用里看这个对话。本机的在它自己的应用里打开，别的电脑上的经本机 Codex 的远程打开
export const jumpLabel = (st, s) => s.cli ? t('names.jump.terminal')
  : s.dev === st.home ? (APP[s.agent] ? t('names.jump.app', { app: APP[s.agent] }) : t('names.jump.ownApp'))
  : st.DEV[s.dev]?.link === 'codex' ? t('names.jump.localCodex') : t('names.jump.session');

// 全部暂停，或者只停这一台
export const isPaused = (st, d) => st.paused.all || !!st.paused.dev[d];
// 协作的规矩里那一条开没开（cross 跨设备先问、relay 转派先问、split 拆 3 件以上先问）
export const askOn = (st, id) => st.RULES2.find(r => r.id === id)?.on !== false;

// 一个模型分哪几档思考强度（空的不分）；换模型时原来那档没有，就落到中间那档
// 一个模型分哪几档思考强度。列表里没有的（自己填的模型名，多半是别的电脑上自定义的）不知道分几档，几档都列出来，由对方建对话时校验
export const ALL_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const levelsOf = (st, a, m) => {
  if (a === 'minimax' || a === 'claude') return [];
  const hit = (st.MODELS[a] || []).find(x => x[0] === m);
  if (hit) return (hit[1] || '').split(' ').filter(Boolean);
  return m && !m.startsWith('group/') ? ALL_LEVELS : [];
};
// 某台设备上某个 agent 自己填的模型名（设置里 devices.customModels）
export const customModelsOf = (st, a, d) => ((st.CUSTOMM || {})[`${a}@${d}`] || []);
export const midLevel = lv => lv[Math.floor((lv.length - 1) / 2)] || '';

// 某台设备上开着的 agent
export const onAgents = (st, d) => (st.CONN[d] || []).filter(c => c.on);

// 刘海里等你的一件事，展开成界面要用的样子：from 发起的对话，to 发给谁（agent@设备），text 原文，title 一句话，t 对应的任务，parts 拆活的几件
export function qInfo(st, q) {
  const from = by(st, q.from.session) || youOf(st);
  if (q.kind === 'cross') {
    const t = q.band && tById(st, q.band);
    return { from, to: keyOfEnd(q.to), text: t ? (t.body || t.title) : q.preview, title: t ? t.title : q.preview, t };
  }
  if (q.kind === 'relay' || q.kind === 'edit') return { from, to: keyOfEnd(q.to), text: q.text || q.preview, title: q.preview, t: q.band && tById(st, q.band) };
  return { from, parts: q.parts.map(p => [keyOfEnd(p.to), p.preview]), title: t('names.splitTitle', { title: from.title, n: q.parts.length }) };
}
// 这件事要送到的几台设备
export const qDevs = q => (q.kind === 'split' ? q.parts.map(p => p.to.dev) : [q.to.dev]);
// 跨设备那件还剩几秒
// 正文被截过：面板里看到的比要发出去的短（chars 是插件按码点数的全长）。看不全就只能拦下，应用那边也会拒绝放行
export const isCut = q => !!q && q.kind !== 'split' && (q.chars || 0) > Array.from(q.text || '').length;
export const cutNote = q => t('notch.queue.cut', { total: q.chars, got: Array.from(q.text || '').length });
export const secsLeft = (q, now) => Number.isFinite(q.deadline) ? Math.max(0, Math.ceil((q.deadline - now) / 1000)) : 0;
// 几分钟前
export const agoZh = (at, now) => { const m = Math.floor((now - at) / 60000); return m < 1 ? t('time.justNow') : m < 60 ? t('time.minAgo', { n: m }) : t('time.hourAgo', { n: Math.floor(m / 60) }); };

// 移除一台设备会一起去掉多少：对话、任务、等你的一队里几件
export function removalImpact(st, d) {
  const ids = new Set(st.S.filter(s => s.dev === d).map(s => s.id));
  const tasks = st.T.filter(t => ids.has(t.from) || ids.has(t.to));
  const tids = new Set(tasks.map(t => t.id));
  const q = st.Q.filter(x => (x.band && tids.has(x.band)) || x.from.dev === d || qDevs(x).includes(d));
  return { sessions: ids.size, tasks: tasks.length, queue: q.length, isLead: leadsOf(st).some(l => l.dev === d) };
}
