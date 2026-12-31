import path from 'node:path';
import {
  pigeonDir, readJson, leadsFromSettings, isLeadAgent, dispatchPermission, disabledAgent, ensureDataDir,
  readMovingMarker, recoverInterruptedMoveSync, replaceTextFile, withLockSync,
} from '../common.mjs';
import { familyOf, familyFromClientName } from '../catalog.mjs';
import { NO_SESSION } from '../origin.mjs';
import type { RawSettings } from '../common.mjs';
import type { SeenClient, SeenClients, McpPrefs } from '../connect.mjs';

export type ClientIdentity = {
  agent: string; place: string; from: 'config' | 'handshake' | ''; clientName: string; clientVersion: string;
};
export type McpConnection = {
  connection: string; identified: '' | 'lead' | 'dispatch'; activeClient: string; who: ClientIdentity;
  subs: Set<string>; watchTimer: NodeJS.Timeout | null; lastDispatchSig: string;
};

// 握手的客户端名 → 哪一家（配置里没写 --client 时才用）
export function inferClientFromName(name: string) {
  return familyFromClientName(name) || '';
}
// 名字：catalog 里的、自己接的（设置里记的名字）
export function agentLabel(id: string, raw: RawSettings = {}) {
  if (!id) return '认不出的客户端';
  if (id === 'you') return 'Pigeon';
  return familyOf(id)?.name || raw?.agents?.[id]?.name || id;
}
// 记一笔握手：接入页“试一下”看最近一次是什么时候、哪个客户端
// 搬家或恢复期间不阻塞 MCP 握手，记不上就直接跳过，避免客户端握手超时
export function recordSeen(key: string, info: SeenClient) {
  try {
    const mv = readMovingMarker();
    if (mv) {
      if (mv.alive) return;
      const rec = recoverInterruptedMoveSync({ quiet: true, waitForLock: false });
      if (!rec.recovered) return;
    }
    const dir = ensureDataDir(pigeonDir());
    const f = path.join(dir, 'mcp-seen.json');
    // 几家客户端常常同时连上，锁里重读再写，免得互相盖掉。最多等约半秒，不耽误握手
    withLockSync(f, () => {
      const cur: SeenClients = readJson(f, {}) as SeenClients | null || {};
      cur[key] = { ...(cur[key] || {}), ...info };
      const tmp = `${f}.${process.pid}.tmp`;
      replaceTextFile(f, tmp, JSON.stringify(cur, null, 2));
    }, { tries: 20 });
  } catch (e) {
    process.stderr.write(`Pigeon 记录 MCP 握手失败（${key}）：${(e as Error)?.message || e}\n`);
  }
}
// 这一家能不能派活、能不能读别家的对话（接入页里设的；没设时：派活先问你，读对话不行）
export function prefsOf(raw: RawSettings, id: string): Required<McpPrefs> {
  const m = (id && raw?.agents?.[id]?.mcp) || {};
  return { send: ['ask', 'yes', 'no'].includes(m.send!) ? m.send! : 'ask', read: m.read === 'masked' ? 'masked' : 'off' };
}
// dispatch.json 是分派提示的缓存。指挥和免确认权限只认当前设置，与执行命令时一致。
const mcpSource: (who: ClientIdentity) => { viaMcp: true; place: string; source: string } = who => ({ viaMcp: true, place: who.place, source: who.from || 'unknown' });
export const isLeadOf = (raw: RawSettings, who: ClientIdentity) => isLeadAgent(raw, who.agent, 'local', mcpSource(who));
export const permission = (raw: RawSettings, who: ClientIdentity) => dispatchPermission(who, raw, mcpSource(who));

export function buildInstructions(who: ClientIdentity, raw: RawSettings = {}) {
  const leads = leadsFromSettings(raw);
  const names = leads.map(l => agentLabel(l.agent, raw) + (l.loft !== 'local' ? '@' + l.loft : '')).join('、');
  const me = who.agent ? `你是：${agentLabel(who.agent, raw)}${who.place ? `（${who.place}）` : ''}${who.from === 'handshake' ? '（仅握手自报）' : ''}` : '认不出你是哪个 agent';
  const role = isLeadOf(raw, who) ? (leads.length > 1 ? '你是其中一位指挥' : '你就是指挥') : '你不是指挥';
  const send = permission(raw, who);
  const read = who.agent && who.from === 'config' && !disabledAgent(raw, who.agent) && prefsOf(raw, who.agent).read === 'masked';
  return [
    `Pigeon 协作。指挥：${names || '用户'}。${me}，${role}。`,
    (send === 'no' ? '禁止外派。' : send === 'ask' ? '派活须等用户放行。' : '可直接派活，跨设备和规则确认按设置执行。')
      + (read ? '可读脱敏对话。' : '无权读别家对话。'),
    send !== 'no' && '用户指示优先。考虑分工时先用 pigeon_rules(prompt) 查当前任务，按需用 pigeon_agents 查接收方。新开用 pigeon_new，续聊用 pigeon_send。写清目标、范围、验收，理由放 reason。转达原话照录，勿附聊天记录。',
    send !== 'no' && '仅分派子任务时把收到的任务编号（b-… 或 pg-…）填入 parent_id，与 reply_to 互斥。用 pigeon_wait 等 b-…，只采信 outcome=answered 的 answer，勿自行重发。',
    isLeadOf(raw, who) && !NO_SESSION.includes(who.agent) && '自己的任务回信核对完，用 pigeon_check 记一次结论（首单验证除外）。',
    '接活后在原任务本轮最终回复中交回结果，不另发消息。',
  ].filter(Boolean).join('\n');
}

// 连接在 initialize 时可能重置。异步调用返回后仍要读当前连接，不能复制一份旧身份。
export type Session = Readonly<Pick<McpConnection, 'connection' | 'activeClient'>> & Pick<McpConnection, 'identified'>;
