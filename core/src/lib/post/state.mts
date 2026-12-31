import { classifyFailure, failureText } from '../failure.mjs';
import { loadSettings } from '../common.mjs';
import { getNote, patchNote, TERMINAL } from '../journal.mjs';
import { relayIds } from '../relays.mjs';
import { AGENT_NAME } from '../agents.mjs';
import { saveLofts } from '../lofts.mjs';
import { t as tr } from '../i18n.mjs';
import { CLAUDE_METHOD } from '../claude.mjs';
import { finishChanges, discardChanges } from '../changes.mjs';
import { METHOD as REMOTE, VIA as SSH } from '../remote.mjs';
import { CHECK_LIMIT } from '../verification.mjs';
import { messageHead, report, saveAnswer } from './message.mjs';
import type { PostSettings } from '../common.mjs';
import type { DiskNote, NotePatch, NoteTrack, TaskChanges } from '../journal.mjs';
import type { EventText } from './message.mjs';

type Sampling = { id: string; cwd: string; result?: Promise<TaskChanges>; flushing?: Promise<void> };

export const pollMs = () => Number(process.env.PIGEON_POLL_MS) || 2000;

// 看护进程自己跑的几种：本机新开的 Codex 对话、接着 run / 新开的对话说（resume）、DSH、Antigravity
export const OTHER_WATCH = ['dsh', 'agy', 'agycli', 'mmx', 'acp', CLAUDE_METHOD, REMOTE];
// 看护进程自己起的 Codex 进程：到点停下就是活也停了，所以不按“等回信多久”算
export const OWN_CODEX = ['exec', 'resume'];
export const OWN_WATCH = [...OWN_CODEX, ...OTHER_WATCH];

// 看护进程最多跟多久。
// - 本机新开的 Codex 对话（codex exec，Pigeon 自己起的进程）：到点就是把它停掉、活也停了，所以和 DSH、agy 一样不按“等回信”算，只留 OPEN_MAX_MIN 的上限；
// - 发给已有对话的：到点只是记成“没回音”，对方照样在做，回信后来到了还会改成“已回信”；
// - 经中继站的要多留几分钟：中继站自己也要等 waitTimeoutMin，再加上它排队和跑模型的时间。
export const OPEN_MAX_MIN = 240;
export function deadlineOf(note: DiskNote, post: PostSettings, from = note.created!) {
  if (note.verification) return from + CHECK_LIMIT;
  if (note.via === SSH) return from + post.waitTimeoutMin * 60000;
  if (OWN_WATCH.includes(note.track?.method!)) return from + (Number(note.track!.limit) > 0 ? Number(note.track!.limit) : OPEN_MAX_MIN) * 60000;
  return from + (post.waitTimeoutMin + (note.via === 'relay' ? 3 : 0)) * 60000;
}

// 一个看护进程只跟一件活。先取文件变化再发布终态，避免页面读到已回信却缺变更的瞬间。
let sampling: Sampling | null = null;
export function startSampling(band: string, cwd: string) {
  sampling = { id: band, cwd };
}
export function discardSampling(band: string) {
  discardChanges(band);
  sampling = null;
}
async function endSampling(band: string) {
  const s = sampling;
  if (s?.id !== band) return;
  s.result ??= finishChanges(s);
  const changes = await s.result;
  if (sampling === s && !s.flushing) sampling = null;
  return changes;
}
export async function flushSampling(band: string) {
  const s = sampling;
  if (s?.id !== band) return;
  s.flushing ??= (async () => {
    try {
      const changes = await endSampling(band);
      if (changes) await move(band, { changes }, undefined, true);
    } finally {
      if (sampling === s) sampling = null;
    }
  })();
  await s.flushing;
}

// 状态变了才发事件；force 时即使状态没变（比如只是标上暂停）也发一条
export async function move(band: string, patch: NotePatch, extra?: EventText, force = false, onlyIf?: (current: DiskNote) => boolean): Promise<DiskNote | null> {
  if (sampling?.id === band && TERMINAL.has(patch.state)) {
    const changes = await endSampling(band);
    if (changes) patch = { ...patch, changes };
  }
  const r = await patchNote(band, patch, undefined, onlyIf);
  // 扫描期间可能已经被外部 stop 抢先标成终态。只补变化，不让迟到的回信改写停止状态。
  if (!r && patch.changes && patch.state) return move(band, { changes: patch.changes }, undefined, true);
  if (r && (r.moved || force)) await report(r.note, extra);
  return r ? r.note : getNote(band);
}

// 只有 Pigeon 新起的单次执行有这条终态。续聊的等待仍可能从对方取到回信。
export async function failExecution(note: DiskNote, detail: unknown, { code, error, track }: { code?: string; error?: string; track?: Partial<NoteTrack> } = {}) {
  const failure = classifyFailure(detail, code);
  const owned = note.kind === 'new' && note.via === 'queue' && OWN_WATCH.includes(note.track?.method!);
  return move(note.band!, { ...(owned ? { state: 'failed', failure } : { state: 'lost' }),
    progress: '', error: owned ? failureText(failure, error) : error || failureText(failure), ...(track && { track }) });
}

// 回信已经收到。副本落盘失败不重跑，也不通知指挥去取一份不存在的副本。
export function finishReply(band: string, answer: string, patch: NotePatch = {}) {
  // 对方做完了但没写回复，没有东西要存，照样提醒
  if (answer && !saveAnswer(band, answer)) {
    patch.replyReady = false;
    patch.error = [patch.error, tr('cli.post.answerUnsaved')].filter(Boolean).join('\n');
  }
  return move(band, { ...patch, state: 'home' }, { answer_preview: messageHead(answer, 160) });
}

// 拿到回信：存一份，记成已回信，顺手刷新本机对话列表（新开的对话要出现在指挥台上）
export async function finishOther(band: string, answer: string, agyTotalTokens: number | null = null) {
  // 和终态一起落盘，Hub 离线也能补读。track 不进 PigeonNote。
  const receipt = agyTotalTokens == null ? {} : { track: { agyTotalTokens } };
  await finishReply(band, answer, receipt);
  try { const { post } = await loadSettings(); saveLofts({ relays: relayIds(post) }); } catch {}
}
export function elapsed(note: DiskNote) {
  const ms = Date.now() - note.created!;
  return ms < 60000 ? tr('cli.post.seconds', { s: Math.round(ms / 1000) })
    : tr('cli.post.minutes', { m: Math.floor(ms / 60000), s: Math.round((ms % 60000) / 1000) });
}
export const timedOutMsg = (note: DiskNote) => note.track?.limit
  ? tr('cli.post.limit', { min: note.track.limit })
  : tr('cli.post.timeout', { time: elapsed(note) });
// 在做什么：写进任务，指挥台和任务页上看得到。几秒最多报一次
export function progressReporter(band: string) {
  let last = '', at = 0, timer: NodeJS.Timeout | null = null, pending = Promise.resolve();
  const flush = () => { timer = null; at = Date.now(); const v = last; pending = pending.then(async () => { const n = await patchNote(band, { progress: v }); if (n) await report(getNote(band) || n.note); }).catch(() => {}); };
  return {
    set(text: string) { if (!text || text === last) return; last = text; if (timer) return; const wait = Math.max(0, 3000 - (Date.now() - at)); timer = setTimeout(flush, wait); },
    async done() { if (timer) { clearTimeout(timer); timer = null; } await pending; },
  };
}

/* ---------- 停下 ---------- */
const stopName: (note: DiskNote) => { name: string } = note => ({ name: AGENT_NAME[note.to!.agent!] || 'Codex' });
export const killedText: (note: DiskNote) => string = note => tr('cli.stop.outcome.killed', stopName(note));
// 停了却查不到进程停没停：不写已停止
export const unsureStop: (note: DiskNote) => { state: 'lost'; stop_unconfirmed: true; progress: string; error: string } = note => ({ state: 'lost', stop_unconfirmed: true, progress: '', error: tr('cli.stop.outcome.unconfirmed', stopName(note)) });
