// 首单只验证本机某个指挥到另一家接收方的来回。普通历史、入口探测、界面查看和手动重发都不算。
import { randomBytes } from 'node:crypto';
import { LOCAL, disabledAgent, fingerprint, isLeadAgent, patchSettings, sender } from './common.mjs';
import { agentOfArg, agyCliBin } from './agents.mjs';
import { claudeCodeEnabled } from './claude.mjs';
import { t } from './i18n.mjs';

export const CHECK_LIMIT = 3 * 60_000;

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
  const who = identity(raw, sender()), agent = agentOfArg(target);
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
