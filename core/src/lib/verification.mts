// 默认验证指挥首单。普通发件人必须显式选择 dispatch，结果只留在这次任务里。
import { randomBytes } from 'node:crypto';
import { LOCAL, disabledAgent, dispatchPermission, fingerprint, isLeadAgent, patchSettings, sender } from './common.mjs';
import { agentOfArg, agyCliBin } from './agents.mjs';
import { familyOf } from './catalog.mjs';
import { claudeCodeEnabled } from './claude.mjs';
import { placeStatus } from './connect.mjs';
import { t } from './i18n.mjs';

import type { RawSettings, Sender, AgentSettings } from './common.mjs';
import type { DiskNote, NoteVerification } from './journal.mjs';

type CheckIdentity = Pick<NoteVerification, 'lead' | 'via' | 'place' | 'client' | 'purpose'>;
export type DispatchCheck = { startedAt: number; approved: boolean };
export type Challenge = { error: string; text?: never; verification?: never }
  | { error?: never; text: string; verification: NoteVerification };
export type VerifiedReceipt = Partial<NoteVerification> & { retrieved: number; matched: boolean };
export type LastVerified = Pick<NoteVerification, 'agent' | 'via' | 'place'> & { started: number; at: number };

export const CHECK_LIMIT = 3 * 60_000;
export const CHECK_RECONNECT = '当前 MCP 连接与接入页的配置位置不一致，或早于最近一次接入配置。请重新连接 Pigeon MCP，再用 pigeon_whoami 核对身份。';

export function mcpCheckNeedsReconnect(raw: RawSettings | null | undefined, agent: string, place: string, startedAt: number) {
  const added = raw?.agents?.[agent]?.added, family = familyOf(agent);
  if (!added || !family) return false;
  const filePlaces = family.places.filter(p => p.file);
  const registered = Array.isArray(added.places) ? added.places : [];
  // 手工、自定义入口没有受管文件。也认出用户后来配置正确、但尚未记入 places 的位置。
  const expected = filePlaces.filter(p => registered.includes(p.id) || placeStatus(family, p).configured);
  if (!expected.length && !filePlaces.some(p => p.id === place)) return false;
  const changedAt = Math.max(Number(added.at) || 0, Number(added.changedAt) || 0);
  return !expected.some(p => p.id === place) || !Number.isFinite(startedAt) || startedAt <= 0 || startedAt < changedAt;
}

// 普通发件验证同时要求登记、当前文件和本次连接一致。不能用另一连接的最近握手代替。
export function dispatchCheckPermission(raw: RawSettings | null | undefined, agent: string, place: string, startedAt: number) {
  if (!['antigravity', 'gemini'].includes(agent)) return 'no';
  const places = raw?.agents?.[agent]?.added?.places;
  const family = familyOf(agent)!, entry = family.places.find(p => p.file && p.id === place);
  const source = { viaMcp: true, source: 'config', place };
  if (!entry || !Array.isArray(places) || !places.includes(place) || !placeStatus(family, entry).configured ||
      mcpCheckNeedsReconnect(raw, agent, place, startedAt) || isLeadAgent(raw, agent, LOCAL, source)) return 'no';
  return dispatchPermission({ agent }, raw, source);
}

// MCP 连接在 initialize 后有独立的随机标记，探测进程没有。CLI 仅接受工具自己给的会话号。
// 用来区分同一客户端的不同入口，不能充当防范本机恶意进程的安全凭据。
function identity(raw: RawSettings, from: Sender, purpose?: unknown): CheckIdentity | null {
  const viaMcp = process.env.PIGEON_VIA_MCP === '1';
  const source = process.env.PIGEON_FROM_SOURCE || '';
  const place = viaMcp ? process.env.PIGEON_FROM_PLACE || '' : from.agent === 'claude' ? 'plugin' : '';
  const session = viaMcp ? process.env.PIGEON_CHECK_CLIENT : from.agent === 'claude'
    ? process.env.CLAUDE_CODE_SESSION_ID : from.agent === 'codex' ? process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID : '';
  if (!session || !raw?.agents?.[from.agent]?.added || (!viaMcp && session !== from.session)) return null;
  if (purpose === 'dispatch') {
    if (!viaMcp || source !== 'config' ||
        dispatchCheckPermission(raw, from.agent, place, Number(process.env.PIGEON_FROM_MCP_STARTED_AT)) === 'no') return null;
  } else if (purpose !== undefined || !isLeadAgent(raw, from.agent, LOCAL, { viaMcp, source, place })) return null;
  return { lead: from.agent, via: viaMcp ? 'mcp' : 'cli', place, client: fingerprint(session) };
}

export function challenge(raw: RawSettings, target: unknown, mode?: unknown): Challenge {
  const from = sender(), env = process.env;
  // 已在运行的旧版 MCP 也会调用更新后的 CLI，缺少连接启动时间时不能给受管位置发单。
  if (env.PIGEON_VIA_MCP === '1' && env.PIGEON_FROM_SOURCE === 'config' && env.PIGEON_CHECK_CLIENT &&
      mcpCheckNeedsReconnect(raw, from.agent, env.PIGEON_FROM_PLACE || '', Number(env.PIGEON_FROM_MCP_STARTED_AT))) {
    return { error: CHECK_RECONNECT };
  }
  const who = identity(raw, from, mode), agent = agentOfArg(target);
  if (mode === 'dispatch') {
    if (!who || agent !== 'codex') return { error: t('cli.check.dispatchIdentity') };
    who.purpose = mode;
  }
  if (!who) return { error: t('cli.check.identity') };
  if (!agent || who.lead === agent || (agent === 'claude' && !claudeCodeEnabled(raw)) || !raw.agents?.[agent]?.added || disabledAgent(raw, agent))
    return { error: t('cli.check.target') };
  if (agent === 'antigravity' && (raw.agents[agent]!.via === 'app' || !agyCliBin()))
    return { error: t('cli.check.agy') };
  const code = 'PIGEON-' + randomBytes(6).toString('hex').toUpperCase();
  return { text: t('cli.check.message', { code }),
    verification: { v: 1, ...who, agent, expected: fingerprint(code) } };
}

function sameConnection(raw: RawSettings, v: Partial<NoteVerification>, started: number) {
  if (v.agent === 'claude' && !claudeCodeEnabled(raw)) return false;
  return [v.lead, v.agent].every(id => {
    const added = raw.agents?.[id!]?.added;
    return added && !(added.at! > started || added.changedAt! > started) && !disabledAgent(raw, id!);
  });
}

// 排队或暂停期间可能重新接入、被停用，或从直发改成需要确认。确认只随本次看护进程传递。
export function canLaunchDispatchCheck(raw: RawSettings, note: DiskNote, check?: DispatchCheck) {
  const v = note.verification!;
  if (!check || v.agent !== 'codex' || !sameConnection(raw, v, note.created!)) return false;
  const permission = dispatchCheckPermission(raw, v.lead!, v.place!, check.startedAt);
  return permission === 'direct' || (permission === 'ask' && check.approved === true);
}

export function verifiedReceipt(note: DiskNote, answer: string, raw: RawSettings): VerifiedReceipt | null {
  const v = note?.verification;
  if (v?.v !== 1 || v.retrieved || !answer || note.state !== 'home' || note.kind !== 'new' || note.retry_of ||
      note.from?.agent !== v.lead || note.to?.agent !== v.agent || note.to!.loft !== LOCAL) return null;
  if (!sameConnection(raw, v, note.created!)) return null;
  const from = sender();
  if (v.purpose === 'dispatch' && (v.agent !== 'codex' || note.from!.loft !== LOCAL || note.from!.session !== from.session)) return null;
  const who = identity(raw, from, v.purpose);
  if (!who || who.lead !== v.lead || who.via !== v.via || who.place !== v.place || who.client !== v.client) return null;
  return { ...v, retrieved: Date.now(), matched: fingerprint(answer.trim()) === v.expected };
}

// 正文跟随任务的留存周期清理。设置只保留最近一次成功的两端、入口和时间，重新添加后需要重验。
export async function rememberCheck(v: VerifiedReceipt | null, started: number) {
  if (!v?.matched || v.purpose !== undefined) return;
  await patchSettings(raw => {
    const owner = raw.agents?.[v.lead!] as (AgentSettings & { lastVerified?: Partial<LastVerified> }) | undefined;
    if (!sameConnection(raw, v, started) || owner!.lastVerified?.started! > started) return;
    owner!.lastVerified = { agent: v.agent, via: v.via, place: v.place, started, at: v.retrieved };
  });
}
