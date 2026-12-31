// MCP 只查询已接入的家族。不能调用整张接入页的 list()，它会迁移设置并探测两家登录。
import { canonId, familyOf, isCustomId } from './catalog.mjs';
import { disabledAgent, leadsFromSettings } from './common.mjs';
import { cleanPrefs, detect, listedAddition, listedClaudeAddition, placeStatus, readSeen, receiverStatus } from './connect.mjs';
import { acpStatus, grokCliDiagnostic } from './acp-agents.mjs';
import { AGY_CLI_MODES } from './agents.mjs';
import { claudeCodeEnabled, claudeCodeError, claudeCodeStatus } from './claude.mjs';
import { mmxBin } from './minimax.mjs';
import { mmxLogin } from './login.mjs';
import { snoozeOf, snoozeDetail } from './snooze.mjs';
import { handoff, receiverId, viaAgyCli } from './handoff.mjs';

import type { AgentSettings, DispatchPermission, Lead, RawSettings } from './common.mjs';
import type { Family, Place } from './catalog.mjs';
import type { SeenClients, SeenClient, PlaceStatus } from './connect.mjs';
import type { LoginState } from './login.mjs';
import type { ClaudeStatus } from './claude.mjs';
import type { Snooze } from './snooze.mjs';

type Evidence = ReturnType<typeof receiverStatus> & {
  login: LoginState; claudeCode?: ClaudeStatus; via?: 'cli' | 'app'; acp?: NonNullable<ReturnType<typeof acpStatus>>;
};
type Receiver = { enabled: boolean; available: boolean | null; error?: string; evidence?: Evidence };
type Action = 'new' | 'send';
export type RosterEntry = Partial<Evidence> & {
  id: string; name: string; canTakeWork: boolean; how: string; available: boolean | null; isLead: boolean; isYou: boolean;
  snoozed?: Snooze; supports?: { local: Action[]; remote: Action[] };
  remote?: { available: false | null; confirmRemote: boolean; how: string };
  detected?: boolean; resume?: string; localNewPermissions?: string; handoff?: string;
};
export type McpRoster = { ok: false; error: string } |
  { ok?: never; agents: RosterEntry[]; dispatch: DispatchPermission | ''; localPaused?: true; note: string };

// 与 connect.list 的本机指挥一致。配置型入口核对当前文件；手工入口才看握手。
// Claude 的插件、桌面位置已由 leadsFromSettings 分开核对。调用者自身权限另按实际连接计算。
function leadMatches(lead: Lead, family: Family | null, entry: AgentSettings, handshake: () => SeenClient | undefined, status: (place: Place) => PlaceStatus) {
  const { agent, place } = lead;
  if (agent === 'claude') return true;
  if (agent === 'deepseek' || !family) {
    const places = entry.added!.places, seen = handshake();
    if (agent === 'deepseek' && !(Array.isArray(places) && places.includes('mcp') && seen?.place === 'mcp')) return false;
    return seen?.from === 'config' && seen.at! > 0 && (!place || place === seen.place);
  }
  return family.places.some(p => p.kind !== 'manual' && (!place || place === p.id) && status(p).configured);
}

// 只在点名、启用且未停用时调用已有的登录检查。只传枚举，绝不带出命令输出。
async function textReceiver(raw: RawSettings, id: string, detail: boolean): Promise<Receiver> {
  const claude = id === 'claude';
  if (!detail) {
    if (claude && !claudeCodeEnabled(raw)) return { enabled: false, available: false, error: '未启用 Claude CLI 接活' };
    return { enabled: true, available: null };
  }
  if (claude) {
    const cli = await claudeCodeStatus(raw);
    const error = claudeCodeError(cli);
    return { enabled: cli.enabled, available: !error, error,
      evidence: { claudeCode: cli, receiverAvailable: cli.available, login: cli.login } };
  }
  const bin = mmxBin();
  const login = bin ? await mmxLogin(bin) : 'unknown';
  const error = !bin ? '未找到 mmx' : login === 'expired' ? 'MiniMax 登录已过期' : login === 'loggedOut' ? 'MiniMax 未登录' : '';
  return { enabled: true, available: error ? false : login === 'ok' ? true : null, error,
    evidence: { receiverAvailable: !!bin, login } };
}

async function receiver(raw: RawSettings, id: string, type: Family['receive'], detail: boolean): Promise<Receiver> {
  if (disabledAgent(raw, id)) return { enabled: false, available: false, error: '本机已停用' };
  if (type === 'none') return { enabled: false, available: false, error: '不支持接活' };
  if (type === 'text' || type === 'claude-code') return textReceiver(raw, id, detail);
  if (type === 'acp') {
    // acpStatus 只核对选择的安装入口，不能在查清单时启动 ACP、验证账户或切换提供方。
    const acp = acpStatus(raw, id)!;
    const error = !acp.enabled ? '未启用 ACP 接活' : !acp.available ? acp.error || 'ACP 入口不可用' : '';
    return { enabled: acp.enabled, available: acp.enabled && acp.available, error,
      evidence: { acp, receiverAvailable: acp.available, login: 'unknown' } };
  }
  const route = receiverStatus(id, raw.agents![id]!.via);
  const via = id === 'antigravity' ? (viaAgyCli(raw) ? 'cli' : 'app') : '';
  const command = via ? (via === 'cli' ? 'agy' : 'agentapi') : receiverId(id);
  const error = route.receiverError ? 'DSH 运行环境不兼容' : !route.receiverAvailable ? '未找到 ' + command : '';
  return { enabled: true, available: route.receiverAvailable, error,
    evidence: { ...route, login: 'unknown', ...(via && { via }) } };
}

// 只回传本机新开的权限档，不猜已有对话的授权，不透传任意配置值。
function localPermissions(id: string, raw: RawSettings, via?: string) {
  const entry = raw.agents![id]!;
  if (id === 'codex') {
    const sandbox = raw.codex?.sandbox;
    if (!sandbox || sandbox === 'auto') return 'workspace-write';
    return ['read-only', 'workspace-write', 'danger-full-access'].includes(sandbox) ? sandbox : 'unknown';
  }
  if (id === 'deepseek') return ['read-only', 'workspace-write'].includes(entry.sandbox!) ? entry.sandbox : 'CLI 默认';
  if (via === 'cli') return AGY_CLI_MODES.includes(entry.mode!) ? entry.mode : 'CLI 默认';
  if (via === 'app') return '需应用运行，授权由应用处理';
}

export async function mcpRoster(raw: RawSettings, caller: string, dispatch: DispatchPermission | '', { agent, deliverable }: { agent?: unknown; deliverable?: string }): Promise<McpRoster> {
  const detail = agent !== undefined;
  const selected = typeof agent === 'string' && canonId(agent);
  const missing: Extract<McpRoster, { ok: false }> = { ok: false, error: '未接入该 agent。' };
  if (detail && !selected) return missing;
  const leads = leadsFromSettings(raw).filter(l => l.loft === 'local');
  const agents: RosterEntry[] = [];
  let seen: SeenClients | undefined;
  for (const id of detail ? [selected as string] : Object.keys(raw.agents || {})) {
    const entry = raw.agents?.[id], family = familyOf(id);
    if (!entry?.added || (!family && !isCustomId(id))) continue;
    const type = family?.receive || 'none';
    const places: Record<string, PlaceStatus> = {};
    const status: (p: Place) => PlaceStatus = p => places[p.id] ??= placeStatus(family!, p);
    const handshake = () => (seen ??= readSeen())[id];
    let detected;
    if (id === 'claude' && !listedClaudeAddition(entry)) continue;
    if ((type === 'cli' || type === 'codex-app') && entry.added.by === 'migrated' && !entry.added.changedAt) {
      detected = detect(family!).found;
      family!.places.forEach(status);
      if (!listedAddition(id, entry.added, places, detected, handshake(), cleanPrefs(entry.mcp))) continue;
    }

    const isLead = leads.some(l => l.agent === id && leadMatches(l, family, entry, handshake, status));
    const { available, enabled, error, evidence } = await receiver(raw, id, type, detail);
    const resting = enabled ? snoozeOf(raw, id) : null;
    const canTakeWork = enabled && available !== false && !resting;
    const resume = type === 'codex-app' || type === 'cli';
    const analysisMode = evidence?.acp?.analysisMode;
    const mode = resume ? '可续聊' : type === 'acp' ? analysisMode ? `ACP 单轮分析（${analysisMode}）` : 'ACP 单轮'
      : type === 'claude-code' ? '文本或项目目录' : '单次文本';
    const how = error || (resting && '用户暂时停用中，' + snoozeDetail(resting) + '，勿派给它') || ('agent=' + receiverId(id) + '，' + mode + (available === null ? '待核对' : ''));
    const row: RosterEntry = { id, name: family?.name || String(entry.name || id), canTakeWork, how, available, isLead, isYou: id === caller, ...(resting && { snoozed: resting }) };
    agents.push(row);
    if (!detail) continue;

    // supports 只描述协议能力。新开看本机所选入口，续聊还要看原对话，远端要另查目标设备。
    row.supports = { local: resume || type === 'claude-code' ? ['new', 'send'] : type === 'none' ? [] : ['new'], remote: id === 'codex' ? ['new', 'send'] : [] };
    if (id === 'codex') {
      row.remote = { available: evidence?.receiverAvailable === false ? false : null, confirmRemote: raw.post?.confirmRemote !== false,
        how: 'Codex 中继需要本机 Codex 应用和中继站，新开给 loft、project，续聊用 to=对话@设备。SSH 设备用 pigeon_agents(loft) 查。' };
    }
    if (family && (evidence || type === 'none')) {
      row.detected = detected ?? (detect(family).found || !!evidence?.acp?.available || (id === 'cursor' && grokCliDiagnostic() === 'unified'));
    }
    if (evidence) Object.assign(row, evidence);
    if (enabled && id === 'opencode' && raw.agents?.opencode?.resume === true) {
      row.resume = '只可对已交回且 to.acpResume=true 的本机任务用 pigeon_send，to 填原 Pigeon 编号。限同一发件会话和原目录。';
    }
    if (enabled && id === 'claude') {
      row.resume = '只可对带过目录、已交回且 to.acpResume=true 的本机任务用 pigeon_send，to 填原 Pigeon 编号。权限逐轮决定，默认只读。';
      row.localNewPermissions = '无目录纯文字；带 cwd 默认 read-only，workspace-write 改文件每次由用户确认，不能运行命令';
    }
    if (enabled && resume) row.localNewPermissions = localPermissions(id, raw, evidence!.via);
    if (enabled && analysisMode) row.localNewPermissions = `分析模式 ${analysisMode}，拒绝额外 ACP 权限请求`;
    if (enabled) row.handoff = handoff(id, raw, deliverable);
  }
  if (detail && !agents.length) return missing;
  const paused = raw.paused?.all === true || raw.paused?.lofts?.local === true;
  return { agents, dispatch, ...(paused && { localPaused: true }),
    note: detail ? 'available 看本机入口，登录看 login。isLead 按本机接入，dispatch 按当前连接，规则仍可要求确认。'
      : 'available 看本机入口，null 待确认。单次文本仅列启用状态。SSH 设备用 pigeon_lofts 查编号，传 loft 列对方能接活的 agent。' };
}
