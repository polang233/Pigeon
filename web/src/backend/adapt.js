import { IMAGE_INTENT, imageRuleKeywords } from '../core/route.js';
// 应用模式的适配层：把应用接口给的数据（docs/CONTRACT.md）换成界面用的形状（和 data/mock.js 一样），
// 以及界面改了以后要写回设置里的样子。纯函数，不碰 DOM，不发请求（测试见 test/adapt.test.mjs）。
//
// 接口上和界面里叫法不同的两处，只在这里换：
//   - 设备：接口里是 loft（本机固定是 local），界面里是 dev
//   - DeepSeek Harness：接口里是 deepseek，界面里是 dsh（图片文件名也用 dsh）
import { LANG_SETTING, t } from '../i18n.js';
import { FAILURE_CODES, failureText } from '../core/failure.js';
import { AG, ST, ACT, TH, agentName, registerAgent, isAcp, ACP_COMMANDS } from '../core/labels.js';
import { mdPreview, briefTitle } from '../core/md.js';
import { maskSecrets } from '../core/secrets.js';
import { taskRows } from '../core/timeline.js';
import { canResumeTask } from '../core/destination.js';
import { cleanName, canReceiveAgent, GROK_ACP_PLACE, GROK_ACP_PROVIDER, isAcpPlace } from '../core/names.js';
import { whenZh, durZh } from '../core/time.js';
import { notchLook, barList, barsDefault } from '../core/notch.js';

export const HOME = 'local';
const peerId = id => /^pc-[0-9a-f]{16}$/.test(id);
export function sshConnections(agents = [], off = []) {
  const rows = new Map();
  for (const agent of agents) {
    const a = fromWire(agent?.id);
    if (!a || a === 'you' || !Object.hasOwn(AG, a)) continue;
    const ready = agent.ready === true;
    rows.set(a, { a, how: ['ssh'], on: ready && !off.includes(agent.id), inn: ready ? 'yes' : 'nope',
      out: 'nope', singleTurn: true, model: '', think: '' });
  }
  return [...rows.values()];
}
const LEAD_KNOWN = new Set(['claude', 'codex', 'deepseek', 'antigravity', 'cursor', 'gemini', 'windsurf', 'copilot', 'cline', 'qwen', 'kilo']);
const LEAD_ALIAS = { dsh: 'deepseek', 'deepseek-harness': 'deepseek', agy: 'antigravity', 'claude-code': 'claude', 'claude-desktop': 'claude', vscode: 'copilot' };
const isCustomLeadAgent = s => /^x-[a-z0-9-]{1,24}$/.test(s);
export const canonWireAgent = v => {
  const s = String(v || '').trim().toLowerCase();
  if (!s || s === 'you') return '';
  if (LEAD_KNOWN.has(s)) return s;
  if (LEAD_ALIAS[s]) return LEAD_ALIAS[s];
  return isCustomLeadAgent(s) ? s : '';
};
export const fromWire = a => {
  const s = String(a || '').trim().toLowerCase();
  if (!s) return '';
  const c = LEAD_ALIAS[s] || s;
  return c === 'deepseek' ? 'dsh' : c;
};
export const toWire = a => {
  const s = String(a || '').trim().toLowerCase();
  if (!s) return '';
  return LEAD_ALIAS[s] || s;
};
// 刘海的横条 perch.bars：设置文件里 DeepSeek 叫 deepseek，界面里叫 dsh。读进来规整成完整的一份；
// 写回去时和默认一样就是 null（删掉这一项，“整项没写就是默认”）
export const barsFromWire = raw => barList(Array.isArray(raw) ? raw.map(x => (x && typeof x === 'object' ? { ...x, a: fromWire(x.a) } : x)) : raw);
export const barsToWire = list => (barsDefault(list) ? null : barList(list).map(x => ({ a: toWire(x.a), on: x.on, ...(x.c ? { c: x.c } : {}) })));
// “agent@设备”：设备 id 里可能有冒号，没有 @
const splitKey = k => { const i = String(k || '').indexOf('@'); return i < 0 ? [String(k || ''), ''] : [k.slice(0, i), k.slice(i + 1)]; };
export const keyFromWire = k => { if (!k) return ''; const [a, d] = splitKey(k); return `${fromWire(a)}@${d}`; };
export const keyToWire = k => { if (!k) return ''; const [a, d] = splitKey(k); return `${toWire(a)}@${d}`; };
export const endFromWire = e => ({ dev: e?.loft || HOME, agent: fromWire(e?.agent), session: e?.session || '' });

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const oneLine = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const baseName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
function folderTitle(cwd) {
  const name = baseName(cwd).replace(/\s+/g, ' ').trim();
  return /^(?:\.{1,2}|[a-z]:)$/i.test(name) ? '' : head(maskSecrets(name), 40);
}
const STALE = 2 * 3600e3; // 契约：超过 2 小时没有新消息的纸条算过期
const WEEK = 7 * 86400e3;
const DONE_FOR = 10 * 60e3; // 刚完成：一轮结束后 10 分钟内

/* ---------- 纸条：GET /api/notes 和 SSE 的 PigeonNote 合成一份 ---------- */
const NOTE_STATES = ['asking', 'queued', 'flying', 'delivered', 'home', 'refused', 'lost', 'stopped', 'failed'];
const TERMINAL = new Set(['home', 'refused', 'lost', 'stopped', 'failed']);
function failureOf(value) {
  if (!FAILURE_CODES.includes(value?.code)) return undefined;
  const resetsAt = value.resetsAt;
  return { code: value.code, ...(Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt <= 8.64e15 && { resetsAt }) };
}
const failureMessage = (failure, diagnostic = '') =>
  diagnostic && ['unknown', 'timeout'].includes(failure.code) ? maskSecrets(diagnostic) : failureText(failure);
const linkKeys = ['chain', 'parent_id', 'reply_to', 'retry_of'];
const links = p => Object.fromEntries(linkKeys.filter(k => p?.[k]).map(k => [k, String(p[k])]));
// 验收和任务进度各有自己的更新时间。用户结论优先，撤销也保留记录。
export function taskResult(prev, p) {
  const failure = (p?.state === 'failed' || p?.status === 'failed') && failureOf(p.failure) || failureOf(prev?.failure);
  const fields = failure ? { failure } : {}, review = p?.review, changes = p?.changes;
  const check = p?.verification;
  if (check?.v === 1 && check.lead && check.agent && (check.via === 'mcp' || check.via === 'cli') &&
      (!prev?.verification?.retrieved || check.retrieved >= prev.verification.retrieved)) {
    fields.verification = { v: 1, ...(check.purpose === 'dispatch' ? { purpose:'dispatch' } : {}), lead: fromWire(check.lead), agent: fromWire(check.agent), via: check.via,
      place: check.place || '', retrieved: Number(check.retrieved) || 0, matched: check.matched === true };
  } else if (prev?.verification) fields.verification = prev.verification;
  const old = prev?.review, lead = review?.by === 'lead';
  if (typeof review?.accepted === 'boolean' && Number.isSafeInteger(review.updated) && review.updated > 0 &&
      (lead ? (!old || old.by === 'lead' && review.updated > old.updated) : (!old || old.by === 'lead' || review.updated > old.updated))) {
    fields.review = { accepted: review.accepted, updated: review.updated,
      ...((lead || review.by === 'user') && { by: review.by }),
      ...(lead && typeof review.agent === 'string' && { agent: review.agent }),
      ...(lead && !review.accepted && typeof review.reason === 'string' && { reason: maskSecrets(review.reason) }),
    };
  } else if (prev?.review) fields.review = prev.review;
  if (['ok', 'partial', 'unavailable'].includes(changes?.state) && Array.isArray(changes.files)) fields.changes = changes;
  else if (prev?.changes) fields.changes = prev.changes;
  // Claude Code 这次能对项目做什么。派出时定下，之后不变
  const access = prev?.access || p?.access;
  if (['read', 'edit'].includes(access)) fields.access = access;
  return fields;
}
const taskLinks = p => ({
  ...links(p),
  ...(p?.from?.agent === 'you' && p?.to?.agent === 'claude' && p.from.channel ? { channel: String(p.from.channel) } : {}),
  ...(p?.from?.cwd ? { fromCwd: String(p.from.cwd) } : {}),
  ...(p?.to?.cwd ? { toCwd: String(p.to.cwd) } : {}),
  ...(p?.from?.origin?.project ? { project: String(p.from.origin.project) } : {}),
});
// 保留预览中的行界和 Markdown，详情、复制和单行预览分别消费。
function head(src, limit) {
  const chars = Array.from(String(src || '').trim());
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
}
// 确认面板的 to.title 和 text 可能是放行前的原文。纸条事件另有经过筛查的标题。
const queueTarget = q => endpoint(q.secrets?.length ? { ...q.to, title: '' } : q.to);
function noteTitle(n, q) {
  if (n?.verification) return t('check.title');
  // new 开出会话后也会补上 session。send 沿用的目标会话名不能当作任务标题。
  const to = n?.to || q?.to;
  const fresh = n ? n.kind === 'new' : !to?.session;
  const heading = n?.to?.title || (!q?.secrets?.length && q?.to?.title);
  const title = (fresh || to?.explicit_title === true) && mdPreview(maskSecrets(heading || ''), 40);
  if (title) return title;
  const preview = !q?.secrets?.length && (n?.preview || q?.preview);
  const summary = preview && briefTitle(head(maskSecrets(preview), 160));
  if (summary) return summary;
  // 重启后可能只剩任务记录。只用这次派活的端点和编号，不借用会话名、回信或重发副本。
  const { from, band, id } = n || q;
  const route = `${agentName(fromWire(from?.agent))} → ${agentName(fromWire(to?.agent))}`;
  const folder = folderTitle(to?.cwd) || folderTitle(from?.cwd);
  return [route, folder, n?.via === 'ssh' || peerId(to?.loft) ? '' : band || id].filter(Boolean).join(' · ');
}
const sameAddress = (a, b) => ['loft', 'agent', 'session', 'cwd'].every(k => !a?.[k] || !b?.[k] || a[k] === b[k]);
const endpoint = (o, old = {}) => {
  const v = obj(o), out = { ...old };
  for (const k of ['loft', 'loft_name', 'agent', 'session', 'title', 'cwd', 'channel']) {
    if (v[k] == null || v[k] === '' || (k === 'title' && !String(v[k]).trim())) continue;
    out[k] = String(v[k]);
  }
  // 发起的对话（插件 lib/origin.mjs）。只用于归类和显示
  const origin = Object.entries(obj(v.origin)).filter(([k, x]) => ['loft', 'agent', 'session', 'root', 'title', 'project'].includes(k) && typeof x === 'string' && x);
  if (origin.length) out.origin = Object.fromEntries(origin);
  if (v.explicit_title === true) out.explicit_title = true;
  if (Object.hasOwn(v, 'acpResume')) out.acpResume = v.acpResume === true && ['opencode', 'claude'].includes(out.agent);
  else if (old.acpResume && !sameAddress(old, out)) delete out.acpResume;
  out.loft = out.loft || HOME; out.agent = out.agent || ''; out.session = out.session || ''; out.title = out.title || '';
  return out;
};
// 状态只往前走。到终态后，只有 lost 能补成 home。
// 页面看到的是隔一阵的样子，可能跳过中间几步（比如断线时 asking 一路走到了 delivered），所以只比先后，不要求一步一步走
const RANK = { asking: 0, queued: 1, flying: 2, delivered: 3, home: 4, refused: 4, lost: 4, stopped: 4, failed: 4 };
export const canMove = (a, b, via, unsure = false) => a === b || (TERMINAL.has(a)
  ? a === 'lost' && (b === 'home' || (unsure && b === 'stopped') || (via === 'ssh' && ['stopped', 'refused', 'failed'].includes(b))) : RANK[b] > RANK[a]);
// 合并纸条时，状态回退或时间更旧的消息只补固定字段，
// 除非它让状态往前走了：那只拿它的状态（和暂停），对话、回信预览、进度这些留着手上新的，错误和原因只补空的；
// 从 lost 补成 home 的例外：错误和原因清掉，回信预览拿它的（手上那份是没回音时的，没有回信）
export function mergeNote(prev, p, ts = Date.now()) {
  const at1 = Number(p.updated || p.ts) || ts, s = NOTE_STATES.includes(p.state) ? p.state : null;
  // 快照可能比 SSE 旧，但带回了事件缺少的固定关系。只补缺项，不回退进度。
  const via = prev?.via || p.via;
  // 停止途中的快照会先写已停止，核对不到进程再改成无法确认
  const go = () => canMove(prev.state, s, via, prev.stop_unconfirmed) || (prev.state === 'stopped' && s === 'lost' && p.stop_unconfirmed === true && at1 >= prev.updated);
  if (prev && (at1 < prev.updated || (s && !go()))) {
    const missing = taskResult(prev, p);
    if (p.kind === 'new' && prev.kind !== 'new') missing.kind = 'new';
    if (!prev.preview && p.preview) missing.preview = head(p.preview, 80);
    if (Number(p.created) && p.created < prev.created) missing.created = Number(p.created);
    for (const k of linkKeys) if (p[k] && (!prev[k] || (k === 'chain' && prev.chain === prev.band && p.chain !== prev.chain))) missing[k] = String(p[k]);
    for (const k of ['from', 'to']) {
      const extra = Object.entries(obj(p[k])).filter(([key, v]) => {
        if (key === 'acpResume') return v === true && prev[k]?.acpResume === undefined && s === 'home' && sameAddress(prev[k], p[k]);
        return v && (!prev[k]?.[key] || (key === 'loft' && !prev[k]?.agent));
      });
      if (extra.length) missing[k] = endpoint(Object.fromEntries(extra), prev[k]);
    }
    if (Object.keys(missing).length) prev = { ...prev, ...missing };
  }
  if (prev && s && !go()) return prev;
  if (prev && at1 < (Number(prev.updated) || 0)) {
    if (!s || s === prev.state) return prev;
    const n = { ...prev, state: s };
    if ('paused' in p) n.paused = !!p.paused;
    if (prev.state === 'lost' && s === 'home') {
      n.error = ''; delete n.reason;
      if (p.answer_preview) n.answer_preview = head(p.answer_preview, 160);
    } else {
      if (!n.error && p.error) n.error = String(p.error);
      if (!n.reason && p.reason) n.reason = String(p.reason);
    }
    if (!['queued', 'asking'].includes(n.state)) delete n.paused;
    if (n.state !== 'lost') delete n.stop_unconfirmed;
    return n;
  }
  const n = prev ? { ...prev } : { band: p.band, chain: p.band, count: 1, kind: 'send', via: '', state: 'queued', from: endpoint(), to: endpoint(), preview: '', answer_preview: '', error: '', created: ts, updated: ts };
  for (const k of [...linkKeys, 'kind', 'via', 'reason', 'model', 'effort']) if (p[k]) n[k] = String(p[k]);
  if (Number(p.count) > 0) n.count = Number(p.count);
  if (p.from) n.from = endpoint(p.from, n.from);
  if (p.to) n.to = endpoint(p.to, n.to);
  if (p.preview) n.preview = head(p.preview, 80);
  if (p.answer_preview) n.answer_preview = head(p.answer_preview, 160);
  if (p.error != null && p.state) n.error = String(p.error || '');
  if (p.progress != null) n.progress = oneLine(String(p.progress || ''), 120);
  if (p.why && typeof p.why === 'object') n.why = p.why;
  if (p.ctx && typeof p.ctx === 'object') n.ctx = p.ctx;
  if ('paused' in p) n.paused = !!p.paused;
  if ('retryable' in p) n.retryable = !!p.retryable;
  Object.assign(n, taskResult(prev, p));
  if (p.created) n.created = Number(p.created);
  if (Number(p.ended) > 0) n.ended = Number(p.ended);
  if (!prev && !p.created) n.created = Number(p.ts) || ts;
  // 用于排序的接收时间不能作为新授权的证据。
  if (!prev && !p.created && n.to.acpResume) delete n.to.acpResume;
  n.updated = Math.max(at1, prev ? Number(prev.updated) || 0 : 0);
  if (s) n.state = s;
  if (n.state !== 'lost') delete n.stop_unconfirmed;
  else if (p.stop_unconfirmed === true) n.stop_unconfirmed = true;
  // 暂停只叠在排队和等你确认上
  if (!['queued', 'asking'].includes(n.state)) delete n.paused;
  return n;
}

/* ---------- pigeon run：经包装层交给 Codex 的活（快照和 PigeonRun 事件） ---------- */
// 产出（docs/CONTRACT.md「派活产出」）：files 给人用的那份，outputs 收件箱里的，copied 复制进项目的，raw 原图草稿，out_dir 收件箱。
// 给了的才换，没给的留着原来的
const OUT_KEYS = ['files', 'outputs', 'copied', 'raw'];
const paths = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x).map(String) : null);
export function runOut(r, p) {
  // 刷新时 takeRuns 也从这里取扩展字段，和 SSE 共用一套映射。
  const o = { ...r, ...links(p), ...taskResult(r, p) };
  if (p?.from?.agent) o.from = endpoint(p.from, r.from);
  if (p?.temp === true) o.temp = true;
  if (p?.imageCheck === true) o.imageCheck = true;
  if (Array.isArray(p?.copy_errors)) o.copyIncomplete = p.copy_errors.length > 0;
  for (const k of OUT_KEYS) { const v = paths(p?.[k]); if (v) o[k] = v; else o[k] ??= []; }
  if (typeof p?.out_dir === 'string') o.out_dir = p.out_dir; else o.out_dir ??= '';
  return o;
}
// 派活记录的状态：running、done、stopped（被停下，不算失败）、unconfirmed（没法确认停没停），别的都算 failed
export const runStatus = s => (['running', 'done', 'stopped', 'unconfirmed'].includes(s) ? s : 'failed');
// 最后几步（meta 的 last_steps）：{ k: 'cmd' | 'edit', text }，最多 5 条
export const lastSteps = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x.text === 'string' && x.text).slice(-5).map(x => ({ k: x.k === 'edit' ? 'edit' : 'cmd', text: oneLine(x.text, 120) }));
export function mergeRun(prev, p, ts = Date.now()) {
  if (p.phase === 'start' && !prev) return runOut({ id: p.task_id, title: head(p.title, 40), kind: p.kind || '', model: p.model || '', cwd: p.cwd || '', session: p.session_id || '', status: 'running', started: Number(p.ts) || ts, updated: ts, thread: '', detail: '', summary: '' }, p);
  if (!prev) return null;
  const r = runOut(prev, p);
  if (p.phase === 'start') return r;
  r.updated = Math.max(prev.updated || 0, ts);
  if (p.phase === 'thread') r.thread = p.thread_id || r.thread;
  if (p.phase === 'activity') r.detail = oneLine(p.detail, 80);
  if (p.phase === 'end') {
    r.status = runStatus(p.status); r.summary = head(p.summary, r.status === 'failed' ? 480 : 300); r.thread = p.thread_id || r.thread; r.ended = ts;
    if (Array.isArray(p.last_steps)) r.steps = lastSteps(p.last_steps);
    if (p.warning === 'no_images') r.warning = p.warning;
  }
  return r;
}
const RUN_KIND = { image: '生图', review: '审查', code: '写代码' };

/* ---------- 分派规则的命中次数：近 7 天的纸条里，why.rule 是它的算一次；why.kind 是 override 的算“没照做” ---------- */
export function ruleHits(notes, now = Date.now()) {
  const out = {};
  for (const n of notes || []) {
    const w = n && n.why, at = Number(n?.created) || 0;
    if (!w || !w.rule || now - at > WEEK) continue;
    const h = (out[w.rule] ??= { n: 0, over: 0 });
    h.n++; if (w.kind === 'override') h.over++;
  }
  return out;
}

/* ---------- 规则在设置里的样子（dispatch.rules）和界面里的样子互换 ---------- */
export const rulesFromWire = (list, hits = {}) => (Array.isArray(list) ? list : []).filter(r => r && r.id).map(r => ({
  id: String(r.id), when: String(r.when || ''), kw: String(imageRuleKeywords(r) || ''), to: keyFromWire(r.to), fb: keyFromWire(r.fb || ''), ask: !!r.ask, on: r.on !== false, must: r.mode === 'must',
  n: hits[r.id]?.n || 0, over: hits[r.id]?.over || 0,
}));
// Antigravity 的模型：GET /api/agents/models 的 antigravity.models（应用跑 pigeon models 读它本机服务）→ [系列 id, 几档思考强度, 显示名]
// 思考强度只留界面认得的几档；Leaving Soon 这类标签写在名字后面
export const agyModelsOf = am => (Array.isArray(obj(obj(am).antigravity).models) ? am.antigravity.models : [])
  .filter(m => m && m.id).map(m => {
    const name = String(m.name || m.id);
    return [String(m.id), (Array.isArray(m.efforts) ? m.efforts : []).filter(e => TH[e]).join(' '), m.tag && m.tag !== 'New' ? t('live.model.tagged', { name, tag: String(m.tag) }) : name];
  });
// 第一次打开时只放三条关键的：两件要靠别家才能做成的事（生图、做声音），加一条换个 agent 复审。别的由用户自己加。
// 原来“生图先交给 Codex”是 Codex 设置里的开关，开关关着的那条也关着。
// 交给的那家没装时这条不往提示里写（见 promptText），装上了自己就生效。交给的正好是指挥时，提示里写成“你自己做”
export function defaultRules(settings) {
  const preferImages = obj(obj(settings).codex).preferForImages !== false;
  return [
    { id: 'seed-image', when: '生图、改图（插画、图标、头图、像素图、抠图）', kw: IMAGE_INTENT, to: 'codex@local', fb: '', ask: false, on: preferImages, mode: 'must' },
    // 做声音要能听成品，Claude 听不见，照做
    { id: 'seed-audio-make', when: '做声音：音效、提示音、配乐、配音、语音（要能听成品）', kw: '做个音效 做音效 做声音 提示音 音效 配乐 配音 作曲 铃声 语音合成 tts bgm 合成声音', to: 'antigravity@local', fb: '', ask: false, on: true, mode: 'must' },
    { id: 'seed-review', when: '复审、复核：让另一个 agent 再看一遍改动，审查可以宽松些', kw: '复审 复核 再审 二审 再看一遍 帮我审 审一下 review', to: 'deepseek@local', fb: '', ask: false, on: true, mode: 'suggest' },
  ];
}
// dispatch.seeded 记默认规则的版本。加过一次（不管哪一版）就不再动用户的规则，删掉的也不会回来
export const SEED_VERSION = 3;
export function seedRules(settings) {
  const d = at(settings, ['dispatch']);
  if (Number(d.seeded) > 0) return false;
  const old = (Array.isArray(d.rules) ? d.rules : []).filter(r => r && typeof r === 'object');
  const have = new Set(old.map(r => r.id)), text = old.map(r => `${r.when || ''} ${r.kw || ''}`).join(' ');
  // 已经自己写过同一类的规则就不再加那条
  const same = { 'seed-image': /生图|画图|插画|图标/, 'seed-audio-make': /音效|配乐|提示音|做声音/, 'seed-review': /复审|复核|审查|review/i };
  d.rules = [...old, ...defaultRules(settings).filter(r => !have.has(r.id) && !same[r.id].test(text))];
  d.seeded = SEED_VERSION;
  return true;
}
// mode：suggest 只是建议、由指挥判断；must 照做：命中就交给它，除非用户明确说不要
export const rulesToWire = list => list.map(r => ({ id: r.id, when: r.when, kw: r.kw, to: keyToWire(r.to), fb: keyToWire(r.fb), ask: !!r.ask, on: !!r.on, mode: r.must ? 'must' : 'suggest' }));

/* ---------- 协作的规矩：设置里的 post.* ---------- */
const withV = (opts, v) => (opts.includes(v) ? opts : [...opts, v].sort((x, y) => x - y));
export function rules2Of(settings) {
  const p = obj(settings.post), xto = Number(p.crossTimeoutSec) || 90, hops = Number(p.maxHops) || 10, wait = Number(p.waitTimeoutMin) || 10;
  return [
    { id: 'cross', t: t('live.rules.cross'), tip: t('live.rules.cross.tip'), kind: 'sw', on: p.confirmRemote !== false },
    { id: 'xto', t: t('live.rules.crossTimeout'), tip: t('live.rules.crossTimeout.tip'), kind: 'pick', v: xto, opts: withV([30, 60, 90, 100], xto), unit: t('unit.sec') },
    { id: 'relay', t: t('live.rules.relay'), tip: t('live.rules.relay.tip'), kind: 'sw', on: p.askRelay !== false },
    { id: 'split', t: t('live.rules.split'), tip: t('live.rules.split.tip'), kind: 'sw', on: p.askSplit !== false },
    { id: 'hops', t: t('live.rules.hops'), tip: t('live.rules.hops.tip'), kind: 'pick', v: hops, opts: withV([3, 5, 10, 20, 50], hops), unit: t('unit.times') },
    { id: 'wait', t: t('live.rules.wait'), tip: t('live.rules.wait.tip'), kind: 'pick', v: wait, opts: withV([5, 10, 20, 30, 60, 120], wait), unit: t('unit.min') },
  ];
}
// 协作的规矩里每一条写在设置的哪里
export const RULE2_PATH = { cross: ['post', 'confirmRemote'], xto: ['post', 'crossTimeoutSec'], relay: ['post', 'askRelay'], split: ['post', 'askSplit'], hops: ['post', 'maxHops'], wait: ['post', 'waitTimeoutMin'] };

// 在设置对象里找到（没有就建出）这一层：at(s, ['devices', 'names'])
export const at = (o, path) => path.reduce((x, k) => (x[k] && typeof x[k] === 'object' && !Array.isArray(x[k]) ? x[k] : (x[k] = {})), o);
export const setAt = (o, path, v) => { at(o, path.slice(0, -1))[path.at(-1)] = v; return o; };

/* ---------- 设备和每台接了哪些 agent ---------- */
// 设备的系统图标：按对话、项目的路径猜，猜不出用一个普通的显示器
function osOf(l) {
  if (l.id === HOME) return l.os === 'win' ? 'win' : 'mac';
  const paths = [...(l.sessions || []).map(s => s.cwd), ...(l.projects || []).map(p => p.path)].filter(Boolean).map(String);
  if (paths.some(p => /^[A-Za-z]:[\\/]/.test(p))) return 'win';
  if (paths.some(p => p.startsWith('/Users/'))) return 'mac';
  if (paths.some(p => p.startsWith('/home/'))) return 'linux';
  return 'win';
}
const effortOk = e => (TH[e] ? e : '');
const modelOf = (models, k) => { const m = obj(obj(models)[keyToWire(k)]); return { model: String(m.model || ''), think: m.model && String(m.model).startsWith('group/') ? '' : effortOk(m.effort) }; };

// GET /api/agents 给的（插件的 pigeon agents list）→ 界面用的：每家的描述、加没加、配置里那一项在不在、最近一次连上来。
// 顺带把后加的几家（Gemini CLI……）登记进 AG，别处照常用名字和颜色
export function agentsFromWire(v) {
  const o = obj(v);
  if (!Array.isArray(o.agents)) return null;
  const fam = x => {
    const a = fromWire(String(x.id || '')), places = (Array.isArray(x.places) ? x.places : []).map(p => ({ ...obj(p), st: obj(obj(x.status)[p.id]) }));
    registerAgent(a, { name: x.name, short: x.short, color: x.color, letter: x.letter });
    const acp = x.receive === 'acp' && isAcp(x.id) && !x.custom;
    const grokPlace = acp && x.id === 'cursor' ? places.find(p => p.id === GROK_ACP_PLACE && p.kind === 'manual') : null;
    const grokEnabled = !!grokPlace && x.added?.acpProvider === GROK_ACP_PROVIDER && x.acp?.enabled === true
      && Array.isArray(x.added?.places) && x.added.places.includes('acp');
    const grokSetupSupported = typeof grokPlace?.st.available === 'boolean';
    const grokAvailable = grokEnabled ? x.acp?.provider === GROK_ACP_PROVIDER && x.acp?.available === true
      : grokSetupSupported ? grokPlace.st.available && x.acp?.available !== true : null;
    const grokError = grokEnabled && typeof x.acp?.error === 'string' ? x.acp.error : grokPlace?.st.error;
    const claude = x.id === 'claude' && x.receive === 'claude-code' && !x.custom;
    const cli = x.claudeCode;
    const enabled = claude && Array.isArray(x.added?.places) && x.added.places.includes('cli') && cli?.enabled === true;
    return { a, id: String(x.id || ''), name: String(x.name || a), color: String(x.color || ''), blurb: String(x.blurb || ''), receive: String(x.receive || 'none'),
      ...(claude ? { claudeCode: { enabled, available: cli?.available === true,
        login: enabled && ['ok', 'loggedOut'].includes(cli.login) ? cli.login : 'unknown',
        source: ['cli', 'desktop'].includes(cli?.source) ? cli.source : '' } } : {}),
      ...(acp ? { acp: { enabled: x.acp?.enabled === true, available: x.acp?.available === true,
        command: String(x.acp?.command || ACP_COMMANDS[a]),
        ...(['plan', 'ask'].includes(x.acp?.analysisMode) ? { analysisMode: x.acp.analysisMode } : {}),
        ...(x.acp?.provider === GROK_ACP_PROVIDER ? { provider: GROK_ACP_PROVIDER } : {}),
        ...(typeof x.acp?.error === 'string' ? { error: x.acp.error } : {}) } } : {}),
      ...(grokPlace ? { grokAcp: { enabled: grokEnabled, available: grokAvailable, setupSupported: grokSetupSupported,
        detected: grokEnabled || grokPlace.st.detected === true, error: typeof grokError === 'string' ? grokError : '' } } : {}),
      detected: x.detected === true, detectedBy: Array.isArray(x.detectedBy) ? x.detectedBy.map(String) : [], added: x.added && typeof x.added === 'object' ? x.added : null,
      ...(typeof x.receiverAvailable === 'boolean' ? { receiverAvailable: x.receiverAvailable } : {}),
      ...(x.id === 'deepseek' && x.receiverAvailable === false && typeof x.receiverError === 'string'
        ? { receiverError: x.receiverError } : {}),
      explicitPrefs: { ...(['ask', 'yes', 'no'].includes(x.explicitPrefs?.send) ? { send: x.explicitPrefs.send } : {}),
        ...(['off', 'masked'].includes(x.explicitPrefs?.read) ? { read: x.explicitPrefs.read } : {}) },
      prefs: { send: ['ask', 'yes', 'no'].includes(obj(x.prefs).send) ? x.prefs.send : 'ask', read: obj(x.prefs).read === 'masked' ? 'masked' : 'off' },
      login: ['ok', 'expired', 'loggedOut'].includes(x.login) ? x.login : 'unknown',
      seen: x.seen && typeof x.seen === 'object' ? x.seen : null, places, custom: !!x.custom, snippets: obj(x.snippets) };
  };
  return { list: o.agents.map(fam), custom: (Array.isArray(o.custom) ? o.custom : []).map(fam), other: obj(o.other), wrapper: String(o.wrapper || ''), unknownSeen: o.unknownSeen || null };
}
// 有同名项不代表能用。入口、身份和位置由插件核验，真实握手另看 seen。
const usableMcp = ({ kind, id, st }) => kind !== 'manual' && !isAcpPlace(id) && st?.configured === true &&
  !st.disabled && !st.error && !st.old && st.ours !== false && st.present !== false;
export const mcpPresent = f => !!f && f.places.some(p => (f.id !== 'claude' || p.id === 'desktop') && usableMcp(p));
// 仅手工接入没有可核验的配置文件。DSH 接收任务时也会自动握手，另需用户选过桌面 MCP。
const manualMcp = f => f?.seen?.from === 'config' && f.seen.at > 0 && (f.custom ||
  (f.id === 'deepseek' && Array.isArray(f.added?.places) && f.added.places.includes('mcp') && f.seen.place === 'mcp'));

function pluginReady(f, setup) {
  const plugin = f?.places.find(p => p.id === 'plugin')?.st;
  if (plugin?.disabled || setup?.disabled) return false;
  if (setup?.hookReceived === true) return true;
  const installed = plugin?.installed ?? setup?.installed;
  return installed === undefined ? undefined : installed === true;
}

// agent 列表比模型列表先到，两边谁说有 agy 都算
const agyCliOf = raw => obj(obj(raw.agentModels).antigravity).cli === true ||
  (Array.isArray(obj(raw.agents).agents) && raw.agents.agents.some(x => x?.id === 'antigravity' && x.receiverCli === true));

// /api/setup 另有原生端的实际 hook 和登录检测。兼容仍返回旧迁移记录的列表，保留原始设置供管理。
function liveAgents(raw) {
  const ags = agentsFromWire(raw.agents);
  if (!ags) return null;
  for (const f of [...ags.list, ...ags.custom]) {
    const saved = raw.settings?.agents?.[f.id];
    if (saved?.added === null) { f.added = null; continue; }
    if (!['claude', 'codex', 'deepseek', 'antigravity'].includes(f.id)) continue;
    const claude = f.id === 'claude';
    const plugin = claude && (f.places.some(p => p.id === 'plugin' && p.st.installed === true) ||
      pluginReady(f, raw.setup?.claudePlugin) === true);
    const native = claude ? plugin : raw.detect?.[f.id]?.installed === true ||
      (f.id === 'codex' && raw.setup?.codex?.found === true) || (f.id === 'antigravity' && agyCliOf(raw));
    // 老版这四家只把目录作为路径返回。应用名和命令检测的本地化文案不参与解析。
    const dirsOnly = f.detectedBy.length && f.detectedBy.every(reason => /^(?:~\/|\/)/.test(reason));
    f.detected = native || f.receiverAvailable === true || f.claudeCode?.available === true || (f.detected && !dirsOnly);
    if (!f.added && native && saved?.added?.by === 'migrated') f.added = saved.added;
    const a = f.added;
    if (a?.by !== 'migrated' || a.changedAt || (claude ? plugin : f.detected)) continue;
    if (Array.isArray(a.places) && a.places.some(p => !claude || p !== 'plugin')) continue;
    if (!f.seen?.at && !Object.keys(f.explicitPrefs).length && !f.places.some(p => p.st.ours || p.st.legacy || usableMcp(p))) f.added = null;
  }
  return ags;
}

// 两种模式共用。没有可用的 ACP 时仍保留已核验的 MCP 身份，反过来也一样。
export function acpConn(f, on) {
  const send = f.id !== 'opencode' && mcpPresent(f), receive = canReceiveAgent(f.a, [], f);
  return { a: f.a, how: [...(send ? ['mcp'] : []), ...(receive ? ['acp'] : [])], singleTurn: true,
    out: send ? 'yes' : 'nope', inn: receive ? 'yes' : 'nope', on, model: '', think: '' };
}

// 插件、桌面 MCP、CLI 接收分别核对。模拟数据和旧列表缺安装状态时只沿用明确选择的位置。
export function claudeConn(f, on, installed) {
  const places = f?.added?.places;
  const selected = id => !f || (Array.isArray(places) && places.includes(id));
  const plugin = selected('plugin') && (installed ?? true);
  const desktop = selected('desktop') && mcpPresent(f), receive = canReceiveAgent('claude', [], f);
  return { a: 'claude', how: [...(plugin ? ['plugin', 'hook'] : []), ...(desktop ? ['mcp'] : []), ...(receive ? ['cli'] : [])],
    singleTurn: true, out: plugin || desktop ? 'yes' : 'nope', inn: receive ? 'yes' : 'nope', on, model: '', think: '' };
}

// 本机：添加了的才列（接口给了 agent 列表时）；还没有列表（旧版应用、读失败）时照旧按检测到的列，还不知道检测结果就一个都不列。
// Codex、Antigravity 接了统一 MCP 后也能主动发出；Cursor 和后加的几家接上 MCP 后能当指挥。
function localConn(raw, off, models, ags) {
  const det = a => obj(raw.detect?.[toWire(a)]), out = [];
  const agyCli = agyCliOf(raw), plugin = raw.setup?.claudePlugin;
  const fam = a => ags && [...ags.list, ...ags.custom].find(f => f.a === a);
  const has = ags ? a => !!fam(a)?.added : a => {
    const entry = raw.settings?.agents?.[toWire(a)];
    if ((raw.settings?.connect?.v >= 1 || Object.hasOwn(entry || {}, 'added')) && !entry?.added) return false;
    if (a === 'claude' && entry?.added) return Array.isArray(entry.added.places) && entry.added.places.includes('plugin') && pluginReady(null, plugin) === true;
    return det(a).installed === true;
  };
  const isOff = a => (Array.isArray(off) ? off : []).includes(toWire(a));
  const hasMcp = ags ? a => mcpPresent(fam(a)) : a => !(raw.settings?.connect?.v >= 1) && raw.mcp?.clients?.[a]?.installed === true;
  const claude = fam('claude');
  if (has('claude')) out.push({ ...claudeConn(claude, !isOff('claude'), pluginReady(claude, plugin) ?? (claude?.added?.by !== 'migrated')), det: det('claude') });
  // 这三家的 MCP 配置独立于接收程序。只有配置时可以往外派，不能据此收件。
  for (const a of ['codex', 'dsh', 'antigravity']) {
    if (!has(a)) continue;
    const receive = ags ? fam(a).receiverAvailable ?? fam(a).detected : det(a).installed;
    const send = a === 'dsh' ? manualMcp(fam(a)) : hasMcp(a);
    const via = a === 'codex' ? ['codexapp'] : a === 'dsh' ? ['cli'] : agyCli ? ['cli', 'agentapi'] : ['agentapi'];
    out.push({ a, how: [...(receive ? via : []), ...(send ? ['mcp'] : [])], out: send ? 'yes' : 'nope',
      inn: receive ? 'yes' : 'nope', on: !isOff(a), ...modelOf(models, `${a}@${HOME}`), det: det(a) });
  }
  if (has('cursor') && !fam('cursor')?.acp) {
    if (hasMcp('cursor') || ags) out.push({ a: 'cursor', how: ['mcp'], out: hasMcp('cursor') ? 'yes' : 'nope', inn: 'nope', on: !isOff('cursor'), model: '', think: '', det: det('cursor') });
    else out.push({ a: 'cursor', how: [], out: 'nope', inn: 'nope', on: false, na: true, det: det('cursor') });
  }
  // 后加的几家和自己接的：配置里那一项不在（或者是自己接的、还没连上来过）就先不能发出
  for (const f of ags ? [...ags.list, ...ags.custom] : []) {
    if (f.added && f.acp) {
      out.push({ ...acpConn(f, !isOff(f.a)), det: det(f.a) });
      continue;
    }
    if (!f.added || ['claude', 'codex', 'dsh', 'antigravity', 'cursor'].includes(f.a)) continue;
    if (f.receive === 'text') {
      out.push({ a: f.a, how: ['cli'], singleTurn: true, out: 'nope', inn: f.detected ? 'yes' : 'nope',
        on: !isOff(f.a), ...modelOf(models, `${f.a}@${HOME}`), think: '', det: det(f.a) });
      continue;
    }
    const ok = f.custom ? manualMcp(f) : mcpPresent(f);
    out.push({ a: f.a, how: ok ? ['mcp'] : [], out: ok ? 'yes' : 'nope', inn: 'nope', on: !isOff(f.a), model: '', think: '', det: {} });
  }
  return out;
}
// 远程：第一版只经 Codex 应用内连，Codex 是入口
const remoteConn = (id, off, models) => [{ a: 'codex', role: 'gate', how: ['inapp'], out: 'nope', inn: 'yes', on: !(Array.isArray(off) ? off : []).includes('codex'), ...modelOf(models, `codex@${id}`) }];

/* ---------- 对话 ---------- */
function sessionOf(s, dev) {
  const state = ST[s.state] ? s.state : 'idle', agent = fromWire(s.agent || 'codex');
  const error = state === 'error' ? maskSecrets(s.error || '').trim() || t('session.err.unfinished') : '';
  const note = error || (s.detail ? oneLine(s.detail, 80) : state === 'run' && ACT[s.activity] ? ACT[s.activity] : ST[state][0]);
  return {
    id: String(s.id), agent, dev, title: oneLine(maskSecrets(s.title || ''), 40), state, ...(state === 'run' || state === 'wait' ? { activity: s.activity || (state === 'wait' ? 'waiting' : '') } : {}),
    ...(error ? { error } : {}), model: String(s.model || ''), think: effortOk(s.effort), ...(s.parent ? { parent: String(s.parent) } : {}),
    ...(s.projectId ? { projectId: String(s.projectId) } : {}),
    note: s.relay ? (note ? t('live.session.relayWithNote', { note }) : t('live.session.relay')) : note, cwd: s.cwd || '', ...(s.relay ? { relay: true } : {}), updated: Number(s.updated) || 0,
    // Antigravity 命令行 agy 里的对话：Antigravity 应用里看不到，在终端里用 agy -r 接着看
    ...(agent === 'antigravity' && s.via === 'cli' ? { cli: true } : {}),
  };
}

/* ---------- POST /api/send 回的样子 → 界面认的结果 ---------- */
// asking 先在刘海上确认、paused 暂停中排着、flying 发出了、sent 交出去了还不知道状态；没发出的是 offline、no_target，别的原因是 failed
// 回的不是对象（2xx 但不是 JSON、空的）：不知道发没发出，记成 unknown，不当交出去了，也不当没发出（免得叫人重发）
export function sendResult(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'unknown';
  const o = r;
  if (o.uncertain === true) return 'unknown';
  if (o.ok === false || o.state === 'refused') return ['offline', 'no_target', 'snoozed'].includes(o.reason) ? o.reason : 'failed';
  if (typeof o.band !== 'string' || !o.band.trim()) return 'unknown';
  if (o.state === 'asking') return 'asking';
  if (o.paused) return 'paused';
  return ['flying', 'delivered', 'home'].includes(o.state) ? 'flying' : 'sent';
}

/* ---------- 全部换一遍 ---------- */
// raw：{ lofts, detect, settings, notes: [...], runs: [...], queue: [...], codexModels: [...], mpModels: [...] }，都是接口原样给的
export function mapLive(raw, now = Date.now()) {
  const S0 = obj(raw.settings), dv = obj(S0.devices), names = obj(dv.names), hidden = new Set(Array.isArray(dv.hidden) ? dv.hidden : []), off = obj(dv.off), models = obj(dv.models);
  const lofts = (Array.isArray(raw.lofts?.lofts) ? raw.lofts.lofts : []).filter(l => l && l.id);
  const peers = new Map((Array.isArray(S0.remote?.devices) ? S0.remote.devices : []).filter(d => typeof d?.id === 'string' && peerId(d.id)).map(d => [d.id, d]));
  if (!lofts.some(l => l.id === HOME)) lofts.unshift({ id: HOME, name: '这台 Mac', online: true, sessions: [] });

  const DEV = {}, CONN = {}, S = [], HIDDEN = [], NAMES = {}, AGS = liveAgents(raw);
  const addDev = (id, name, l) => {
    // 本机没改过名时，插件写的默认名“这台 Mac”按界面语言显示
    const def = id === HOME && (!name || name === '这台 Mac') ? t('device.thisMac') : name || id, nm = cleanName(names[id]);
    const ssh = peerId(id), peer = peers.get(id);
    DEV[id] = { name: nm || def, def, host: peer?.host || (id === HOME && name === '这台 Mac' ? def : name || id), os: osOf(l || { id }),
      ...(ssh ? { configured: !!peer, checked: l?.checked || 0 } : {}),
      link: id === HOME ? 'local' : ssh ? 'ssh' : 'codex', online: ssh ? l?.online === true : (l?.online !== false) };
    if (id !== HOME && Array.isArray(l?.projects)) DEV[id].projects = l.projects.filter(p => p?.id)
      .map(p => ({ id:String(p.id), name:String(p.name || ''), path:String(p.path || '') }));
    if (nm && nm !== def) NAMES[id] = nm;
    CONN[id] = id === HOME ? localConn(raw, off[HOME], models, AGS)
      : ssh ? sshConnections(peer && Array.isArray(l?.agents) ? l.agents : [], Array.isArray(off[id]) ? off[id] : []) : remoteConn(id, off[id], models);
  };
  // 设备之间、不同工具之间可能复用会话编号。只给撞号的那份分配界面编号。
  const ids = new Set();
  const identify = s => {
    if (ids.has(s.id)) {
      s.wireSession = s.id;
      s.id = `${s.agent}@${s.dev}#${s.id}`;
    }
    ids.add(s.id);
    S.push(s);
    return s.id;
  };
  const find = (dev, sid, agent) => S.find(s => s.dev === dev && (!agent || agent === s.agent) && (s.wireSession || s.id) === sid);
  for (const l of lofts) {
    if (peerId(l.id) && !peers.has(l.id)) continue;
    if (l.id !== HOME && hidden.has(l.id)) { HIDDEN.push({ id: l.id, name: cleanName(names[l.id]) || l.name || l.id }); continue; }
    addDev(l.id, peers.get(l.id)?.name || l.name, l);
    for (const s of l.sessions || []) if (s && s.id) identify(sessionOf(s, l.id));
  }
  for (const [id, peer] of peers) if (!DEV[id] && !hidden.has(id)) addDev(id, peer.name, { id, os:peer.os === 'win' ? 'win' : 'mac' });
  for (const s of S) if (s.parent) {
    const parent = find(s.dev, s.parent, s.agent);
    if (parent) s.parent = parent.id;
    else delete s.parent;
  }

  // 纸条、队列里提到、但对话列表里没有的对话：补一个占位的。
  function party(e, tag, { title = '', state = 'idle' } = {}) {
    const a = fromWire(e.agent);
    if (a === 'you') return 'you';
    if (!AG[a]) return null;
    const dev = e.loft || HOME;
    if (dev !== HOME && hidden.has(dev)) return null;
    if (!DEV[dev]) addDev(dev, e.loft_name || '', null);
    // send 的显式标题只属于这件任务。同一对话可能在较早的记录里才带有名称或目录。
    const label = mdPreview(maskSecrets((!e.explicit_title && e.title) || title || ''), 40);
    const s = e.session && find(dev, e.session, a);
    if (s) {
      if (e.cwd && !s.cwd) s.cwd = e.cwd;
      if (s.stub && !s.title) s.title = label;
      return s.id;
    }
    const id = e.session || `${a}@${dev}#${tag}`;
    if (!e.session && ids.has(id)) return id;
    return identify({ id, agent: a, dev, title: label, state, model: '', think: '', note: t(e.session ? 'live.session.unlisted.tip' : 'live.session.new.tip'), stub: true, ...(!e.session ? { noResume:true } : {}), ...(e.cwd ? { cwd: e.cwd } : {}) });
  }

  // 发件的对话。会话号可能只记在 origin 里；子代理挂到它的顶层对话下，标题属于顶层对话。
  // 从 origin 认出的对话不拿这件活的目录当自己的目录，两者可以不同。
  function sender(e, tag, opt) {
    const o = obj(e.origin), session = e.session || o.session || '', root = o.root || session;
    if (!root || fromWire(e.agent) === 'you') return party(e, tag, opt);
    const top = party({ ...e, session: root, title: o.title || (root === session ? e.title : ''), cwd: root === e.session ? e.cwd : '' }, tag, opt);
    if (!session || root === session || !top) return top;
    const id = party({ ...e, session, cwd: e.session ? e.cwd : '' }, tag, opt), s = S.find(x => x.id === id);
    if (s && s.id !== top && !s.parent) s.parent = top;
    return id;
  }

  // 你在对话频道里派的活：发件人仍是你，origin 记着是哪条对话的频道
  const chanOf = (e, tag) => {
    const o = obj(e?.origin), session = o.root || o.session;
    const id = e?.agent === 'you' && session && o.agent && party({ loft: o.loft, agent: o.agent, session, title: o.title }, `${tag}:chan`);
    return id && id !== 'you' ? { conv: id } : {};
  };

  const notes = (Array.isArray(raw.notes) ? raw.notes : []).filter(n => n && n.band)
    .sort((a, b) => b.created - a.created || String(b.band).localeCompare(String(a.band)));
  // 每轮保留独立任务。根任务还在快照中时，以它的授权时间和目录为准。
  const byBand = new Map(notes.map(n => [n.band, n]));
  const resumeNote = n => n.state === 'home' && !n.verification && ['opencode', 'claude'].includes(n.to?.agent) &&
    (n.to.loft || HOME) === HOME && n.to.acpResume === true && n.to.session && n.to.cwd;
  const context = { mode:'live', home:HOME, SRV:S0, CONN, AGS };
  const queue = (Array.isArray(raw.queue) ? raw.queue : []).filter(q => q && q.id && ['cross', 'relay', 'split', 'edit'].includes(q.kind));
  const qByBand = new Map(queue.filter(q => q.band).map(q => [q.band, q]));
  const T = [];
  const live = s => ['queued', 'flying', 'delivered', 'asking'].includes(s);
  for (const n of notes) {
    const q = qByBand.get(n.band), title = noteTitle(n, q);
    const from = sender(endpoint(n.from), `${n.band}:from`), to = party(endpoint(n.to), n.band);
    if (!from || !to) continue;
    let state = NOTE_STATES.includes(n.state) ? n.state : 'queued';
    const stale = live(state) && state !== 'asking' && now - (Number(n.updated) || 0) > STALE;
    if (stale) state = 'lost';
    const failure = state === 'failed' && failureOf(n.failure);
    const w = n.why && typeof n.why === 'object' ? n.why : null, c = n.ctx && typeof n.ctx === 'object' ? n.ctx : null;
    const created = Number(n.created) || now, ended = live(state) ? now : Number(n.ended) || Number(n.updated) || created;
    if (resumeNote(n)) {
      const s = S.find(x => x.id === to), root = byBand.get(n.to.session) || n;
      if (s?.stub && s.cwd === n.to.cwd && resumeNote(root) && root.to.session === n.to.session && root.to.cwd === n.to.cwd) {
        const proof = { acpResume:true, acpCreated:root.created };
        if (canResumeTask(context, { ...s, ...proof })) {
          Object.assign(s, proof);
          if (!s.title || n === root) s.title = title;
        }
      }
    }
    T.push({
      id: n.band, time: whenZh(created, now), created, from, to, kind: n.kind === 'new' ? '新开对话' : '发消息',
      title, ...(n.preview ? { preview: n.preview } : {}), state, dur: durZh(ended - created), ...(live(state) ? {} : { ended }),
      ...(state === 'refused' && n.reason ? { reason: n.reason } : {}),
      ...(w && !n.verification ? { why: { kind: w.kind || 'lead', ...(w.rule ? { rule: String(w.rule) } : {}), ...(w.suggested ? { suggested: { agent: fromWire(w.suggested.agent), dev: w.suggested.loft || HOME } } : {}), ...(w.reason ? { reason: String(w.reason) } : {}) } } : {}),
      ...(c && Number(c.tokens) >= 0 ? { ctx: { tokens: Number(c.tokens) || 0, window: Number(c.window) || 0, files: Array.isArray(c.files) ? c.files.map(String) : [] } } : {}),
      ...taskLinks(n), ...chanOf(n.from, n.band), ...taskResult(null, n), ...(n.paused && ['queued', 'asking'].includes(state) ? { paused: true } : {}),
      ...(n.answer_preview ? { reply: n.answer_preview } : {}), ...(n.retryable && state !== 'lost' ? { retryable: true } : {}),
      ...(failure ? { failure, error: failureMessage(failure, n.error) }
        : state === 'lost' && !(n.stop_unconfirmed && n.error) ? { error: t('task.lost.next') } : n.error ? { error: maskSecrets(n.error) } : {}),
      ...(state === 'lost' && n.stop_unconfirmed ? { unsure: true } : {}), ...(stale ? { stale: true } : {}), ...(q?.text ? { body: String(q.text) } : {}), via: n.via || '',
      ...(peerId(n.from?.loft) ? { fromDevice: n.from.loft_name || DEV[n.from.loft]?.name || t('device.other') } : {}),
      ...(n.progress && live(state) ? { doing: n.progress } : {}),
      // 新开对话时指定的模型和思考强度（发给已有对话的没有，用那个对话自己的）
      ...(n.model ? { model: String(n.model), think: effortOk(n.effort) } : {}),
    });
  }
  // 队列里有、纸条还没到的：先按队列里的样子记一件“等你确认”
  const seen = new Set(T.map(t => t.id));
  for (const q of queue) if ((q.kind === 'cross' || (['relay', 'edit'].includes(q.kind) && q.band)) && !seen.has(q.band || q.id)) {
    const from = sender(endpoint(q.from), `${q.band || q.id}:from`), to = party(queueTarget(q), q.band || q.id);
    if (!from || !to) continue;
    const created = Number(q.created) || now;
    T.push({ id: q.band || q.id, ...taskLinks(q), ...chanOf(q.from, q.band || q.id), time: whenZh(created, now), created, from, to, kind: '发消息', title: noteTitle(null, q), state: 'asking', dur: durZh(now - created), ...(q.text ? { body: String(q.text) } : {}), via: peerId(q.to?.loft) ? 'ssh' : '',
      ...(peerId(q.from?.loft) ? { fromDevice: q.from.loft_name || t('device.other') } : {}) });
  }
  // 新 run 认发件端点。旧记录仍按本机会话找，找不到时沿用 Claude 占位。
  for (const r of Array.isArray(raw.runs) ? raw.runs : []) {
    if (!r || !r.id) continue;
    const recent = r.ended && now - r.ended < DONE_FOR;
    const sstate = r.status === 'running' ? 'run' : !recent ? 'idle'
      : r.status === 'failed' ? 'error' : r.status === 'done' ? 'done' : 'idle';
    const title = mdPreview(maskSecrets(r.title || ''), 40) || t('notify.codexTask');
    const failure = r.status === 'failed' && failureOf(r.failure);
    const error = failure && r.warning !== 'no_images' ? failureMessage(failure, r.summary)
      : r.status === 'failed' ? maskSecrets(r.summary || '').trim() || t('session.err.unfinished') : '';
    const from = r.from?.agent ? sender(endpoint(r.from), `${r.id}:from`)
      : (r.session && find(HOME, r.session)?.id) || party({ loft: HOME, agent: 'claude' }, 'run-lead', { title: t('live.run.leadSession') });
    const thread = r.from?.agent || (r.thread && find(HOME, r.thread, 'codex')) ? r.thread : '';
    const to = party({ loft: HOME, agent: 'codex', session: thread, cwd: r.imageCheck ? '' : r.cwd }, `run:${r.id}`, { title, state: sstate });
    if (!from || !to) continue;
    const ss = S.find(s => s.id === to);
    // --temp 的 Codex 仍报告线程编号，结束后不能用该编号继续发单。
    if (ss && r.temp === true) ss.noResume = true;
    // 同一线程可能跑过多次。只用最新一轮补占位状态，不覆盖 /api/lofts 的真实状态。
    if (ss?.stub && (!ss.updated || r.started >= ss.updated)) {
      ss.updated = r.started;
      ss.state = sstate;
      if (sstate === 'error') { ss.error = error; ss.failedTask = r.id; }
      else { delete ss.error; delete ss.failedTask; }
      ss.note = r.status === 'running' ? (r.detail || t('live.run.running')) : error || r.summary || t('live.run.finished');
      if (r.model) ss.model = r.model;
    }
    T.push({ id: r.id, time: whenZh(r.started, now), created: r.started, from, to, kind: RUN_KIND[r.kind] || '派活', title, dur: durZh((r.ended || now) - r.started), ...(r.ended ? { ended: r.ended } : {}),
      state: r.status === 'running' ? (r.thread ? 'delivered' : 'flying') : r.status === 'done' ? 'home' : r.status === 'stopped' ? 'stopped' : r.status === 'unconfirmed' ? 'lost' : 'failed', ...(r.status === 'unconfirmed' ? { unsure: true, error: r.summary || t('task.lost.next') } : {}), ...(r.summary && r.status !== 'unconfirmed' ? { reply: error || r.summary } : {}), ...(error ? { error } : {}), via: 'run', files: r.files || [], ...(r.model ? { model: String(r.model) } : {}),
      ...taskLinks(r), ...chanOf(r.from, r.id), ...taskResult(null, r), ...(r.cwd && !r.imageCheck ? { toCwd: r.cwd } : {}), ...(r.retryable && r.status !== 'unconfirmed' ? { retryable: true } : {}), ...(r.steps && r.steps.length ? { steps: r.steps } : {}),
      ...(r.imageCheck === true ? { imageCheck:true } : {}),
      ...(r.status === 'running' && r.detail ? { doing: r.detail } : {}),
      out: { ...(r.copyIncomplete || r.copy_errors?.length ? { incomplete:true } : {}), files: r.files || [], outputs: r.outputs || [], copied: r.copied || [], raw: r.raw || [], dir: r.out_dir || '' } });
  }
  T.sort((a, b) => b.created - a.created || String(b.id).localeCompare(String(a.id)));
  // reply_to 也用于旧式接力，只有实际返程才是回信。
  for (const { task, kind, forwarded, returned } of taskRows({ S, T, home: HOME }).values()) {
    if (kind === 'reply') { task.kind = '回信'; delete task.why; }
    if (forwarded || returned) task.separateReply = true;
  }

  const Q = [];
  for (const q of queue) {
    const from = sender(endpoint(q.from), `${q.band || q.id}:from`);
    const parts = Array.isArray(q.parts) ? q.parts.map(p => ({ to: endFromWire(p.to), preview: String(p.preview || '') })) : undefined;
    if (!from || (q.kind !== 'split' && !party(queueTarget(q), q.band || q.id))) continue;
    Q.push({ id: String(q.id), kind: q.kind, ...(q.band ? { band: q.band } : {}), from: { ...endFromWire(q.from), session: from === 'you' ? '' : from }, ...(q.to ? { to: endFromWire(q.to) } : {}), ...(parts ? { parts } : {}),
      ...(/^pc-[0-9a-f]{16}$/.test(q.from?.loft) ? { fromDevice: String(q.from.loft_name || q.from.loft) } : {}),
      preview: String(q.preview || ''), ...(q.rule ? { rule: String(q.rule) } : {}), created: Number(q.created) || now, ...(q.deadline ? { deadline: Number(q.deadline) } : {}),
      ...(Array.isArray(q.secrets) && q.secrets.length ? { secrets: q.secrets.map(String) } : {}), ...(q.text ? { text: String(q.text) } : {}),
      ...(q.kind === 'edit' && q.project ? { project: String(q.project) } : {}),
      ...(q.chars ? { chars: Number(q.chars) } : {}), ...(Array.isArray(q.files) ? { files: q.files.map(String) } : {}), ...(q.paused ? { paused: true } : {}) });
  }

  // 等所有端点补齐再取目录名。占位对话仍保留原有的跳转限制和提示。
  for (const s of S) if (!s.title) {
    const sid = s.wireSession || s.id;
    const unnamed = !s.stub ? 'live.session.untitled' : s.noResume ? 'live.session.new' : 'live.session.unlisted';
    // 没有目录的旧记录只展示标准会话编号的尾段，避免把任意外部标识当标题。
    const suffix = s.stub && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(sid) ? sid.slice(-8) : '';
    s.title = folderTitle(s.cwd) || (suffix ? `${t('live.session.untitled')} · ${suffix}` : t(unnamed));
  }

  // 指挥：只要设置里存在 leads 这个键就以它为准（格式不对不再退回旧的 lead，坏项丢掉）；
  // 没有 leads 键时从旧的 settings.lead 迁移。未选择时没有指挥，和插件的身份判定一致。
  // ALL_LEADS 保留全部已配置的指挥（含不在线、隐藏设备、带 place 的项），供接入页展示和取消；
  // leads 仍只含当前可见且已接上的指挥，供指挥台和分派规则使用。
  const hasLeadsKey = Object.hasOwn(S0, 'leads');
  const rawLeads = hasLeadsKey
    ? (Array.isArray(S0.leads) ? S0.leads : [])
    : S0.lead && typeof S0.lead === 'object' && !Array.isArray(S0.lead)
      ? (S0.lead.kind === 'you' ? [] : [{ agent: S0.lead.agent || '', loft: S0.lead.loft || S0.lead.dev || HOME, ...(S0.lead.place ? { place: S0.lead.place } : {}) }])
      : [];
  const leads = [], seenL = new Set();
  const ALL_LEADS = [], seenAll = new Set();
  for (const item of rawLeads) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const wire = canonWireAgent(typeof item.agent === 'string' ? item.agent : '');
    if (!wire) continue;
    const agent = fromWire(wire);
    const dev = String((typeof item.loft === 'string' && item.loft.trim()) || (typeof item.dev === 'string' && item.dev.trim()) || HOME);
    const place = typeof item.place === 'string' ? item.place.trim() : '';
    if (agent === 'claude' && place === 'cli') continue;
    const family = dev === HOME && AGS?.list.find(f => f.a === agent);
    const row = CONN[dev]?.find(c => c.a === agent);
    const sender = !!row?.on && row.out === 'yes' && !isAcpPlace(place) && (!family ||
      (agent === 'claude' ? (place === 'desktop' ? row.how.includes('mcp') : (!place || place === 'plugin') && row.how.includes('plugin'))
        : !place || family.places.some(p => p.id === place && usableMcp(p)) || (manualMcp(family) && family.seen.place === place)));
    // 手工指挥可以暂时离线。实际连接仍由 sender 标示，权限按插件核对过的位置。
    const enabled = agent === 'claude' && family ? family.places.find(p => p.id === (place || 'plugin'))?.st.leadEnabled : undefined;
    const effective = typeof enabled === 'boolean' ? enabled && row?.on : sender;
    const ak = `${agent}@${dev}:${place}`;
    if (!seenAll.has(ak)) {
      seenAll.add(ak);
      const isOnline = !!(effective && sender && DEV[dev] && DEV[dev].online !== false);
      ALL_LEADS.push({ agent, dev, ...(place ? { place } : {}), online: isOnline });
    }
    const k = `${agent}@${dev}`;
    // 失效的本机指挥仍可在 ALL_LEADS 中取消。远程设备保留原来的入口语义。
    if ((effective || (dev !== HOME && row?.on)) && !seenL.has(k) && AG[agent] && DEV[dev]) {
      seenL.add(k); leads.push({ agent, dev });
    }
  }
  const lead = leads.length ? { kind: 'agent', ...leads[0] } : { kind: 'you' };
  const P = obj(S0.paused), q0 = obj(S0.quota), mpModels = Array.isArray(raw.mpModels) ? raw.mpModels : [];
  const efforts = m => (Array.isArray(m.efforts) ? m.efforts : []).filter(e => TH[e]).join(' ');
  const groups = mpModels.filter(m => String(m.id || '').startsWith('group/'));
  return {
    ...context, agentLoad:raw.agentLoad, DEV, NAMES, HIDDEN, S, T, Q, lead, leads, ALL_LEADS,
    RULES: rulesFromWire(obj(S0.dispatch).rules, ruleHits(notes, now)), LOW: Number(q0.low) || 20, RULES2: rules2Of(S0),
    paused: { all: !!P.all, dev: { ...obj(P.lofts) } },
    settings: { lang: LANG_SETTING.includes(S0.language) ? S0.language : 'system', ...notchLook(obj(S0.perch)), bars: barsFromWire(obj(S0.perch).bars), notch: obj(S0.perch).notch === false ? 'off' : 'on', quota: q0.show === 'always' ? 'always' : 'hover', secrets: ['warn', 'mask', 'off'].includes(obj(S0.secrets).mode) ? S0.secrets.mode : 'warn', crossTimeoutSec: Number(obj(S0.post).crossTimeoutSec) || 90 },
    AGY_CLI: agyCliOf(raw),
    CUSTOMM: Object.fromEntries(Object.entries(obj(dv.customModels)).filter(([k]) => k.lastIndexOf('@') > 0).map(([k, v]) => { const i = k.lastIndexOf('@'); return [`${fromWire(k.slice(0, i))}@${k.slice(i + 1)}`, (Array.isArray(v) ? v : []).map(x => String(x).trim()).filter(Boolean)]; }).filter(([, v]) => v.length)),
    MODELS: { claude: [], codex: (Array.isArray(raw.codexModels) ? raw.codexModels : []).filter(m => m && m.slug).map(m => [String(m.slug), efforts(m), String(m.name || m.slug)]), cursor: [], dsh: [], antigravity: agyModelsOf(raw.agentModels) },
    DEF_MODEL: { claude: ['', ''], codex: ['', ''], cursor: ['', ''], dsh: ['', ''], antigravity: ['', ''] },
    CODEXM: (Array.isArray(raw.codexModels) ? raw.codexModels : []).filter(m => m && m.slug).map(m => ({ slug: String(m.slug), name: String(m.name || m.slug), efforts: (Array.isArray(m.efforts) ? m.efforts : []).map(String) })),
    MAGPIE: { on: groups.length > 0, groups: groups.map(m => [String(m.id), m.context_window ? t('magpie.group.context', { n: Math.round(m.context_window / 1000) }) : t('magpie.group')]) },
    CTXW: Object.fromEntries(mpModels.filter(m => m.id && m.context_window).map(m => [String(m.id), Number(m.context_window)])),
    SETUP: raw.setup && typeof raw.setup === 'object' ? { ...raw.setup,
      checked: Object.entries(obj(S0.agents)).flatMap(([id, a]) => {
        const v = a?.lastVerified, peer = obj(S0.agents)[v?.agent];
        if (!v?.agent || !v.at || !v.started || !a?.added || !peer?.added ||
            (a.added.changedAt || a.added.at) > v.started || (peer.added.changedAt || peer.added.at) > v.started) return [];
        return [{ lead: fromWire(id), agent: fromWire(v.agent), via: v.via, place: v.place || '', started: v.started, at: v.at }];
      }), agyVia: S0.agents?.antigravity?.via || 'auto' } : null,
    AUTOSTART: raw.autostart && typeof raw.autostart === 'object' ? raw.autostart : null,
    MCP: raw.mcp && typeof raw.mcp === 'object' ? raw.mcp : null,
    FOUND: [], MP_FOUND: [], PLAN: [], DEMO: { openTask: '', reply: '', target: `codex@${HOME}`, clock: '' },
  };
}

// PUT /api/dispatch 的请求体：写进指挥提示的原文（多个指挥时 texts 按每个指挥一份）、阈值、各家额度、能接活的对象
export const dispatchBody = (text, st, alive, texts = null) => ({
  text: text || '', ...(texts ? { texts } : {}), low: st.LOW,
  quota: Object.fromEntries(Object.entries(st.SUB).filter(([, q]) => q && q.left != null).map(([k, q]) => [keyToWire(k), q.left])),
  alive: alive.map(keyToWire),
});
