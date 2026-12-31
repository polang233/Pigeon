// Mac 服务经标准输入调用本模块。Windows、CLI 提示和 MCP 直接调用同一个只读入口。
import fs from 'node:fs';
import path from 'node:path';
import { CATALOG } from './catalog.mjs';
import { disabledAgent, isEntryScript, isSameHost, pigeonDir, readSettingsFile } from './common.mjs';
import { claudeCodeEnabled, claudeCommand } from './claude.mjs';
import { acpStatus } from './acp-agents.mjs';
import { receiverStatus } from './connect.mjs';
import { agyCliBin, agyHub } from './agents.mjs';
import { mmxBin } from './minimax.mjs';
import { isBandId, isRunId } from './proc.mjs';
import { hitsRule } from './hint.mjs';
import { snoozeOf } from './snooze.mjs';
import { readTaskReview } from './task-review.mjs';
import { rankDispatch, readOnlyReceiver, smartReason, stayLocal, taskTypes } from './smart-rank.mjs';
import { t } from './i18n.mjs';

import type { RawSettings } from './common.mjs';
import type { Family } from './catalog.mjs';
import type { DiskNote } from './journal.mjs';
import type { RunMeta, SavedOrder } from './proc.mjs';
import type { RuleOptions } from './hint.mjs';
import type { DispatchRecord, TaskType } from './smart-rank.mjs';

export type DispatchCache = Pick<RuleOptions, 'alive' | 'quota' | 'low'> & { texts?: Record<string, unknown>; text?: unknown };
type HistoryNote = DiskNote & { preview?: string };
type Timestamp = { created?: number; ended?: number; updated?: number };
export type SmartDispatch = ReturnType<typeof smartDispatch>;

const DAY = 86400000;
const LIMIT = 100;

function readObject<T>(file: string, max: number): T | null {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > max) return null;
    const bytes = Buffer.alloc(stat.size);
    const count = (fs.readSync as (fd: number, buf: Buffer, offset: number, length: number) => number)(fd, bytes, 0, bytes.length);
    return JSON.parse(bytes.toString('utf8', 0, count));
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

export const smartCache = () => readObject<DispatchCache>(path.join(pigeonDir(), 'dispatch.json'), 256 * 1024) || {};

function ready(raw: RawSettings, cache: DispatchCache, family: Family) {
  const { id, receive } = family;
  if (receive === 'none' || !raw.agents?.[id]?.added || disabledAgent(raw, id)) return false;
  if (receive === 'acp') {
    const status = acpStatus(raw, id)!;
    // 统一入口在接活时才核对账户和计费。建议不跑这些探测。
    return status.enabled && status.available && !status.provider;
  }
  if (id === 'claude') return cache.alive?.includes?.('claude@local') && claudeCodeEnabled(raw) && !!claudeCommand();
  if (id === 'minimax') return cache.alive?.includes?.('minimax@local') && !!mmxBin();
  const via = raw.agents[id]!.via;
  if (id === 'antigravity' && (via === 'app' || (via !== 'cli' && !agyCliBin()))) {
    try { if (!agyHub()) return false; } catch { return false; }
  }
  return receiverStatus(id, via).receiverAvailable;
}

const stamp: (row: Timestamp) => number | undefined = row => row.ended ?? row.updated ?? row.created;
const byTime = (a: Timestamp, b: Timestamp) => (Number(stamp(b)) || 0) - (Number(stamp(a)) || 0);
const fresh = (at: number | undefined, now: number) => Number.isFinite(at) && at! <= now && at! > now - 14 * DAY;
const noReply: (error: unknown) => boolean = error => /没(?:等到|读到|收到|有)(?:最终)?(?:回信|回复|回覆|回答|结果)|没有返回回答|等了.{0,40}还没完成|no (?:reply|answer)|timed out/i.test(String(error ?? ''));

function noteHistory(root: string, now: number): DispatchRecord[] {
  const rows = readObject<{ notes?: HistoryNote[] }>(path.join(root, 'journal.json'), 8 * 1024 * 1024)?.notes;
  if (!Array.isArray(rows)) return [];
  const bodies = path.join(root, 'bodies');
  return rows.filter(row => row?.to?.loft === 'local' && row.track?.machine && isSameHost(row.track.machine) &&
    !row.verification && ['home', 'lost', 'failed'].includes(row.state!) && isBandId(row.band) && fresh(stamp(row), now))
    .sort(byTime).slice(0, LIMIT).flatMap(row => {
      const order = readObject<Partial<SavedOrder>>(path.join(bodies, row.band + '.order.json'), 96 * 1024);
      const input = order?.id === row.band && order!.text || row.preview || ((row.kind === 'new' || row.to!.explicit_title) ? row.to!.title : '');
      if (typeof input !== 'string' || !input.trim()) return [];
      const outcome = row.state === 'home' ? 'answered'
        : row.state === 'failed' || row.track!.exec_failed || !noReply(row.error) ? 'failed' : 'noReply';
      return [{ agent: row.to!.agent!, conversation: row.to!.session, at: stamp(row)!, types: taskTypes(input), outcome,
        review: readTaskReview(row.band!, row.review, root) }];
    });
}

function runHistory(root: string, now: number): DispatchRecord[] {
  const dir = path.join(root, 'runs');
  let files;
  try {
    files = fs.readdirSync(dir).flatMap(name => {
      if (!name.endsWith('.meta.json') || !isRunId(name.slice(0, -10))) return [];
      const file = path.join(dir, name), stat = fs.lstatSync(file, { throwIfNoEntry: false });
      return stat?.isFile() && stat.mtimeMs > now - 14 * DAY ? [{ file, at: stat.mtimeMs }] : [];
    }).sort((a, b) => b.at - a.at).slice(0, LIMIT);
  } catch { return []; }
  return files.flatMap(({ file }) => {
    const row = readObject<RunMeta>(file, 512 * 1024);
    if (!row?.host || !isSameHost(row.host) || row.imageCheck || !isRunId(row.id) ||
        !fresh(stamp(row), now) || (row.status !== 'done' && !(row.status === 'failed' && (row.pgid || row.thread)))) return [];
    const types: TaskType[] = row.kind === 'image' ? ['imageMake'] : row.kind === 'code' || row.kind === 'review' ? [row.kind] : taskTypes(row.prompt);
    const outcome = row.status === 'done' ? 'answered' : !row.failure && noReply(row.summary) ? 'noReply' : 'failed';
    return [{ agent: 'codex', conversation: row.thread, at: stamp(row)!, types, outcome,
      review: readTaskReview(row.id!, row.review, root) }];
  });
}

export function smartDispatch(raw: RawSettings, cache: DispatchCache, text: unknown, from = '', now = Date.now()) {
  if (raw.dispatch?.smart === false || typeof text !== 'string' || !text.trim() || stayLocal(text) ||
      (Array.isArray(raw.dispatch?.rules) && raw.dispatch.rules.some(rule => rule && rule.on !== false && hitsRule(rule, text)))) return null;
  const homePaused = raw.paused?.all === true || raw.paused?.lofts?.local === true;
  const candidates = homePaused ? [] : CATALOG.flatMap(family => {
    const agent = family.id, key = agent + '@local';
    if (from === key || snoozeOf(raw, agent, now) || !ready(raw, cache, family)) return [];
    return [{ agent, quota: cache.quota?.[key], readOnly: readOnlyReceiver(raw, agent) }];
  });
  const root = pigeonDir();
  const records = candidates.length ? [...noteHistory(root, now), ...runHistory(root, now)] : [];
  const result = rankDispatch(text, candidates, records, now, cache.low ?? raw.quota?.low ?? 20);
  return {
    ...result,
    choices: result.choices.map(choice => ({ ...choice, reason: smartReason(t, result.types, choice) })),
  };
}

// 用户要找别的 agent 做，但没说是谁
export const wantsHelper: (text: unknown) => boolean = text => /(?:派|交|转|轉|分)(?:给|給|出去|到)?.{0,6}(?:别的|別的|其他|其它|合适|合適|谁|誰|别人|別人)|(?:找|让|讓|叫|换|換).{0,4}(?:别的|別的|其他|其它|合适|合適|别人|別人).{0,6}(?:agent|模型|来|來|做|看|写|寫)|派出去|\b(?:delegate|hand (?:this |it )?off|another agent|other agents?)\b/i.test(String(text ?? ''));

export function smartHint(result: SmartDispatch, brief = false) {
  if (!result?.choices.length) return '';
  if (brief) {
    const { agent, reason } = result.choices[0];
    return `${t('smart.title')} · ${CATALOG.find(family => family.id === agent)?.name || agent}：${reason}`;
  }
  const lines = result.choices.map(({ agent, reason }, index) => {
    const name = CATALOG.find(family => family.id === agent)?.name || agent;
    return t(index === 0 ? 'smart.first' : 'smart.backup') + ' · ' + name + '：' + reason;
  });
  return [t('smart.title'), ...lines, t('smart.manual')].join('\n');
}

if (isEntryScript(import.meta.url)) {
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as { text?: unknown; from?: string };
  const raw = readSettingsFile().raw || {};
  console.log(JSON.stringify({ smart: smartDispatch(raw, smartCache(), input.text, input.from) }));
}
