import { canonId, familyOf } from '../catalog.mjs';
import { createRequire } from 'node:module';
import { acpReceiveOnly, isAcp } from '../acp-agents.mjs';
import path from 'node:path';
import type { PlaceStatus, placeStatus } from '../connect.mjs';
import { LOCAL, isPeer, isBand } from './text.mjs';
import { journalFile, runsDir } from './data-paths.mjs';
import { readJson } from './json-files.mjs';
import type { AgentAddition, Lead, RawSettings } from './settings.mjs';

export type Sender = { agent: string; loft: string; session: string; title: string; cwd?: string };
export type SenderIdentity = Partial<Pick<Sender, 'agent' | 'loft' | 'session'>>;
export type DispatchContext = { viaMcp?: boolean; place?: string; source?: string };
export type DispatchPermission = 'direct' | 'ask' | 'no';
export type ClaudePlaceStatus = Pick<PlaceStatus, 'disabled' | 'installed' | 'configured'>;
export type Delegation = { parent_id: string; chain: string; count: number }
  | { parent_id?: never; chain?: never; count?: never };
type ParentTask = {
  band?: string; id?: string; thread?: string; to?: SenderIdentity; chain?: string; count?: number;
};

const SENDER_AGENTS: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'cursor',
  deepseek: 'deepseek',
  dsh: 'deepseek',
  antigravity: 'antigravity',
  agy: 'antigravity',
  you: 'you',
};
// 认得的还有 catalog.mjs 里描述过的几家（gemini、windsurf……）和自己接的 x-<名字>
export function normalizeAgentName(v: unknown) {
  const s = String(v || '').trim().toLowerCase();
  return Object.hasOwn(SENDER_AGENTS, s) ? SENDER_AGENTS[s] : canonId(s);
}

// 与 Swift 的 Dispatch.Roster 同步。迁移后移除的客户端即使还没退出，也不保留指挥权限。
export function disabledAgent(raw: RawSettings | null | undefined, agent: string, loft = LOCAL) {
  if (raw?.devices?.hidden?.includes?.(loft) || raw?.devices?.off?.[loft]?.includes?.(agent)) return true;
  if (isPeer(loft)) return false; // 能不能接由那台电脑决定，派之前握手时核对
  if (loft !== LOCAL) return agent === 'minimax' || isAcp(agent);
  const entry = raw?.agents?.[agent];
  return (raw?.connect?.v! >= 1 || Object.hasOwn(entry || {}, 'added')) && !entry?.added;
}

// connect 也依赖 common，等同步鉴权时再取它的单位置检查，避免初始化循环和整表登录探测。
const require: (id: '../connect.mjs') => { placeStatus: typeof placeStatus } = createRequire(import.meta.url);
export function claudeSenderAvailable(added: AgentAddition | null | undefined, place: string, status?: ClaudePlaceStatus) {
  if (place !== 'plugin' && place !== 'desktop') return false;
  if (!added) return true; // 旧手工入口，移除和未添加由 disabledAgent 判断
  if (Array.isArray(added.places) && !added.places.includes(place)) return false;
  if (!status) {
    const family = familyOf('claude')!;
    status = require('../connect.mjs').placeStatus(family, family.places.find(p => p.id === place)!);
  }
  if (status.disabled) return false;
  // 用户亲自添加或修订过的位置可以手工使用。未修订的迁移项需要本位置的证据。
  if (added.by !== 'migrated' || (Number.isFinite(added.changedAt) && added.changedAt! > 0)) return true;
  return place === 'plugin' ? status.installed === true : status.configured === true;
}

// 仅接收的位置不能沿用指挥或 MCP 的派活权限。Claude 未指定位置的旧指挥指向插件。
function receiveOnly(raw: RawSettings | null | undefined, agent: string, place = '', loft = LOCAL) {
  if (agent === 'minimax' || acpReceiveOnly(agent)) return true;
  const places = raw?.agents?.[agent]?.added?.places;
  if (agent === 'claude') {
    const sender = place || 'plugin';
    return !claudeSenderAvailable(loft === LOCAL ? raw?.agents?.claude?.added : null, sender);
  }
  if (agent === 'copilot') {
    if (place && place !== 'config' && place !== 'cli-mcp') return true;
    if (!Array.isArray(places)) return false;
    const senders: string[] = places.filter(p => p === 'config' || p === 'cli-mcp');
    return place ? !senders.includes(place) : !senders.length;
  }
  return isAcp(agent) && Array.isArray(places) && !places.includes('config');
}

// 指挥列表：只要设置里存在 leads 这个键就以它为准（格式不对或非数组不再退回旧的 lead，格式不对的项丢掉）；
// 没有 leads 键时才从旧的 settings.lead 迁移（kind === 'you' 迁成空数组）。
// 设置里既没有 leads 也没有 lead 时返回空数组：默认不凭空多出一个免确认的指挥。
export function leadsFromSettings(raw: RawSettings | null | undefined): Lead[] {
  if (raw && typeof raw === 'object' && Object.hasOwn(raw, 'leads')) {
    if (!Array.isArray(raw.leads)) return [];
    const seen = new Set<string>(), out: Lead[] = [];
    for (const x of raw.leads) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
      const agent = normalizeAgentName(x.agent);
      const loftRaw = typeof x.loft === 'string' ? x.loft.trim() : typeof x.dev === 'string' ? x.dev.trim() : '';
      const loft = loftRaw || LOCAL;
      const place = typeof x.place === 'string' ? x.place.trim() : '';
      const k = `${agent}@${loft}:${place}`;
      if (!agent || agent === 'you' || seen.has(k) || disabledAgent(raw, agent, loft) || receiveOnly(raw, agent, place, loft)) continue;
      seen.add(k);
      out.push(place ? { agent, loft, place } : { agent, loft });
    }
    return out;
  }
  const lead = raw && raw.lead;
  if (lead && typeof lead === 'object' && !Array.isArray(lead)) {
    if (lead.kind === 'you') return [];
    const agent = normalizeAgentName(lead.agent || '');
    const place = typeof lead.place === 'string' ? lead.place.trim() : '';
    if (!agent || agent === 'you') return [];
    const loftRaw = typeof lead.loft === 'string' ? lead.loft.trim() : typeof lead.dev === 'string' ? lead.dev.trim() : '';
    const loft = loftRaw || LOCAL;
    if (disabledAgent(raw, agent, loft) || receiveOnly(raw, agent, place, loft)) return [];
    return [place ? { agent, loft, place } : { agent, loft }];
  }
  return [];
}
// 判某个发件人是不是明确勾选的指挥：
// - 经 MCP 来且身份只来自握手自报（handshake / unknown）一律不算
// - 指挥项带了 place 时必须匹配接入位置；claude 有插件和桌面应用两处，没写 place: 'desktop' 时经 MCP 连的 Claude 桌面应用不算免确认的指挥
export function isLeadAgent(raw: RawSettings | null | undefined, agent: string, loft = LOCAL, { viaMcp = false, place = '', source = '' }: DispatchContext = {}) {
  const a = normalizeAgentName(agent);
  if (!a || a === 'you') return false;
  if (a === 'claude' && place && place !== (viaMcp ? 'desktop' : 'plugin')) return false;
  if (a === 'copilot' && receiveOnly(raw, a, place)) return false;
  if (viaMcp && source !== 'config') return false;
  return leadsFromSettings(raw).some(l => {
    if (l.agent !== a || (l.loft && l.loft !== loft)) return false;
    if (a === 'claude') return (l.place || 'plugin') === (place || (!viaMcp ? 'plugin' : ''));
    if (l.place) return !!place && l.place === place;
    return true;
  });
}

// 身份和派活许可分开判断。旧的 Claude 插件没有指挥设置时仍然能用。
export function dispatchPermission(from: SenderIdentity | null | undefined, raw: RawSettings | null | undefined, { viaMcp = process.env.PIGEON_VIA_MCP === '1',
  source = process.env.PIGEON_FROM_SOURCE || '', place = process.env.PIGEON_FROM_PLACE || '' }: DispatchContext = {}): DispatchPermission {
  const a = from?.agent;
  // 别的电脑经 SSH 派来的：只看这台的接收设置，那边报来的身份不能换来免确认
  if (isPeer(from?.loft)) {
    if (raw?.devices?.hidden?.includes?.(from!.loft!)) return 'no';
    const policy = raw?.remote?.accept;
    if (policy === 'ask') return 'ask';
    return policy === 'auto' ? 'direct' : 'no';
  }
  if (!viaMcp && (!a || a === 'you')) return 'direct';
  if (!a || a === 'unknown' || a === 'you') return 'ask';
  if (a === 'claude' && place && place !== (viaMcp ? 'desktop' : 'plugin')) return 'no';
  const senderPlace = a === 'claude' && !place ? (viaMcp ? 'desktop' : 'plugin') : place;
  if (receiveOnly(raw, a, senderPlace) || disabledAgent(raw, a)) return 'no';
  const send = raw?.agents?.[a]?.mcp?.send;
  if (send !== undefined && !['ask', 'yes', 'no'].includes(send)) return 'no';
  if (!viaMcp && a === 'claude' && !raw?.connect?.v && !raw?.lead && !Object.hasOwn(raw || {}, 'leads')) return 'direct';
  if (isLeadAgent(raw, a, LOCAL, { viaMcp, place, source })) return 'direct';
  if (send === 'no') return 'no';
  // 自报名字和环境里的身份都不足以取得 MCP 的免确认权限。
  if (viaMcp && source !== 'config') return 'ask';
  if (raw?.post?.askRelay === false || (viaMcp && send === 'yes')) return 'direct';
  return 'ask';
}

export function isRelayFrom(from: SenderIdentity | null | undefined, raw: RawSettings | null | undefined) {
  return dispatchPermission(from, raw) !== 'direct';
}

// 先认配置里写明的 MCP 客户端，再认实际执行命令的进程。指挥名单不参与署名。
export function sender(env = process.env): Sender {
  const fixed = normalizeAgentName(env.PIGEON_FROM_AGENT);
  const viaMcp = env.PIGEON_VIA_MCP === '1';
  const worker = normalizeAgentName(env.PIGEON_WORKER_AGENT);
  const codex = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  const agent = viaMcp ? (fixed && fixed !== 'you' ? fixed : 'unknown')
    : fixed || worker || (codex ? 'codex' : env.CLAUDE_CODE_SESSION_ID ? 'claude' : 'you');
  if (agent === 'you') return { loft: LOCAL, agent, session: '', title: '' };
  const native = agent === 'codex' ? codex : agent === 'claude' && !viaMcp ? env.CLAUDE_CODE_SESSION_ID : '';
  // 只有 Pigeon 启动的同类工作进程能从自己的上游恢复会话。调用参数不参与署名。
  const upstream = worker === agent && workerTaskId(env);
  const session = (fixed && env.PIGEON_FROM_SESSION) || native ||
    (upstream && delegationParent(upstream, agent, LOCAL)?.target.session) || '';
  return { loft: LOCAL, agent, session, title: env.PIGEON_FROM_TITLE || '', cwd: env.PIGEON_FROM_CWD || process.cwd() };
}

const workerTaskId: (env: NodeJS.ProcessEnv) => string | undefined = env => env.PIGEON_BAND || env.PIGEON_TASK_ID;

function delegationParent(id: string, agent: string, loft?: string) {
  let parent: ParentTask | null | undefined, target: SenderIdentity | undefined;
  if (isBand(id)) {
    parent = (readJson(journalFile(), null) as { notes?: ParentTask[] } | null)?.notes?.find(n => n.band === id);
    target = parent?.to;
  } else if (/^pg-[a-z0-9]{6,24}$/.test(id)) {
    parent = readJson(path.join(runsDir(), id + '.meta.json'), null) as ParentTask | null;
    if (parent?.id === id) target = { agent: 'codex', loft: LOCAL, session: parent.thread };
  }
  if (target && target.agent === agent && target.loft === loft) return { parent, target };
}

// 父编号只用于连任务链。没有两端会话可比对时，只认工作进程自己的上游。
export function delegationContext(from: SenderIdentity | null | undefined, id = workerTaskId(process.env)): Delegation {
  if (!id || !from?.agent || from.agent === 'you' || from.agent === 'unknown') return {};
  const link = delegationParent(id, from.agent, from.loft);
  if (!link) return {};
  const { parent, target } = link;
  if (target.session && from.session && target.session !== from.session) return {};
  if ((!target.session || !from.session) &&
      (id !== workerTaskId(process.env) || normalizeAgentName(process.env.PIGEON_WORKER_AGENT) !== from.agent)) return {};
  return { parent_id: id, chain: parent!.chain || id, count: (Number(parent!.count) || 1) + 1 };
}
