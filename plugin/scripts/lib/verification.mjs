// 首单只验证本机某个指挥到另一家接收方的来回。普通历史、入口探测、界面查看和手动重发都不算。
import { randomBytes } from 'node:crypto';
import { LOCAL, disabledAgent, fingerprint, isLeadAgent, patchSettings, sender } from './common.mjs';
import { agentOfArg, agyCliBin } from './agents.mjs';
import { familyOf } from './catalog.mjs';
import { claudeCodeEnabled } from './claude.mjs';
import { placeStatus } from './connect.mjs';
import { t } from './i18n.mjs';

export const CHECK_LIMIT = 3 * 60_000;
export const CHECK_RECONNECT = '当前 MCP 连接与接入页的配置位置不一致，或早于最近一次接入配置。请重新连接 Pigeon MCP，再用 pigeon_whoami 核对身份。';

export function mcpCheckNeedsReconnect(raw, agent, place, startedAt) {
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

// MCP 连接在 initialize 后有独立的随机标记，探测进程没有。CLI 仅接受工具自己给的会话号。
// 用来区分同一客户端的不同入口，不能充当防范本机恶意进程的安全凭据。
function identity(raw, from) {
  const viaMcp = process.env.PIGEON_VIA_MCP === '1';
  const source = process.env.PIGEON_FROM_SOURCE || '';
  const place = viaMcp ? process.env.PIGEON_FROM_PLACE || '' : from.agent === 'claude' ? 'plugin' : '';
  const session = viaMcp ? process.env.PIGEON_CHECK_CLIENT : from.agent === 'claude'
    ? process.env.CLAUDE_CODE_SESSION_ID : from.agent === 'codex' ? process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID : '';
  if (!session || !raw?.agents?.[from.agent]?.added || (!viaMcp && session !== from.session) ||
      !isLeadAgent(raw, from.agent, LOCAL, { viaMcp, source, place })) return null;
  return { lead: from.agent, via: viaMcp ? 'mcp' : 'cli', place, client: fingerprint(session) };
}

export function challenge(raw, target) {
  const from = sender(), env = process.env;
  // 已在运行的旧版 MCP 也会调用更新后的 CLI，缺少连接启动时间时不能给受管位置发单。
  if (env.PIGEON_VIA_MCP === '1' && env.PIGEON_FROM_SOURCE === 'config' && env.PIGEON_CHECK_CLIENT &&
      mcpCheckNeedsReconnect(raw, from.agent, env.PIGEON_FROM_PLACE || '', Number(env.PIGEON_FROM_MCP_STARTED_AT))) {
    return { error: CHECK_RECONNECT };
  }
  const who = identity(raw, from), agent = agentOfArg(target);
  if (!who) return { error: t('cli.check.identity') };
  if (!agent || who.lead === agent || (agent === 'claude' && !claudeCodeEnabled(raw)) || !raw.agents?.[agent]?.added || disabledAgent(raw, agent))
    return { error: t('cli.check.target') };
  if (agent === 'antigravity' && (raw.agents[agent].via === 'app' || !agyCliBin()))
    return { error: t('cli.check.agy') };
  const code = 'PIGEON-' + randomBytes(6).toString('hex').toUpperCase();
  return { text: t('cli.check.message', { code }),
    verification: { v: 1, ...who, agent, expected: fingerprint(code) } };
}

function sameConnection(raw, v, started) {
  if (v.agent === 'claude' && !claudeCodeEnabled(raw)) return false;
  return [v.lead, v.agent].every(id => {
    const added = raw.agents?.[id]?.added;
    return added && !(added.at > started || added.changedAt > started) && !disabledAgent(raw, id);
  });
}

export function verifiedReceipt(note, answer, raw) {
  const v = note?.verification;
  if (v?.v !== 1 || v.retrieved || !answer || note.state !== 'home' || note.kind !== 'new' || note.retry_of ||
      note.from?.agent !== v.lead || note.to?.agent !== v.agent || note.to.loft !== LOCAL) return null;
  if (!sameConnection(raw, v, note.created)) return null;
  const who = identity(raw, sender());
  if (!who || who.lead !== v.lead || who.via !== v.via || who.place !== v.place || who.client !== v.client) return null;
  return { ...v, retrieved: Date.now(), matched: fingerprint(answer.trim()) === v.expected };
}

// 正文跟随任务的留存周期清理。设置只保留最近一次成功的两端、入口和时间，重新添加后需要重验。
export async function rememberCheck(v, started) {
  if (!v?.matched) return;
  await patchSettings(raw => {
    const owner = raw.agents?.[v.lead];
    if (!sameConnection(raw, v, started) || owner.lastVerified?.started > started) return;
    owner.lastVerified = { agent: v.agent, via: v.via, place: v.place, started, at: v.retrieved };
  });
}
