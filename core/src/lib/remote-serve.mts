// 经 SSH 收活的这一边。
//   pigeon _remote       SSH 登录后运行的固定入口（由 pigeon-remote 脚本启动），从标准输入收请求，一行一问一答
//   pigeon _remote-run   由本机的 Pigeon 应用启动，真正开始一件收下的活
// 任务不挂在 SSH 会话下面：断线不影响它，也不受 SSH 会话的限制（Windows 会连带结束子进程，macOS 读不到钥匙串）。
// 收不收、问不问由这台电脑的设置决定。能 SSH 登录的人本来就能运行命令，所以这是防误用的开关，不是安全边界。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { LOCAL, LOCAL_NAME, HOME, homeDir, isBand, loadSettings, request, readJson, disabledAgent, normalizeAgentName, shSingleQuote, pigeonPathOverrides } from './common.mjs';
import { updateJournal, getNote, TERMINAL } from './journal.mjs';
import { listProjects } from './codex-state.mjs';
import { windows, replaceFile } from './windows.mjs';
import { t } from './i18n.mjs';
import { PROTOCOL, MARK, MAX_TEXT, encode, decode, lineReader, remoteCfg, localDevice, isPeer, safeLabel, cleanLabel, cleanStatus } from './remote.mjs';
import { agentOfArg } from './agents.mjs';
import { maskSecrets } from './secrets.mjs';
import { claudeCommand } from './claude.mjs';
import { mmxBin } from './minimax.mjs';
import { snoozeOf, snoozeMessage } from './snooze.mjs';

import type { RawSettings } from './common.mjs';
import type { DiskNote, NoteSender, NoteState, Refusal } from './journal.mjs';
import type { ReceiverId } from './agents.mjs';
import type { DeviceIdentity, RemotePolicy, WireReply } from './remote.mjs';
import type { McpRoster } from './mcp-roster.mjs';

export type RemoteRequest = {
  op?: string; re?: unknown; v?: number; receiver?: string; sender?: Partial<DeviceIdentity> | null; band?: string; agent?: string;
  count?: number; title?: unknown; from?: unknown; project?: unknown; model?: unknown; effort?: unknown;
  reason?: unknown; text?: unknown; settle?: boolean;
};
export type IncomingTask = {
  band: string; count: number; agent: ReceiverId; from: NoteSender; title: string; text: string;
  cwd: string; project: string; model: string; effort: string; reason: string;
};
type Problem = { ok: false; error: string; reason?: Refusal };
type TaskCheck = { ok: true; task: IncomingTask } | Problem;
type Claim = Pick<IncomingTask, 'band' | 'from'> & { count?: number; title?: string; agent: ReceiverId | '' };
type Negotiated = { sender: string; receiver: string; agents: string[] };
export type ReceiverInfo = {
  ok: true; v: number; id: string; version: string; accept: RemotePolicy;
  agents: { id: string; name: string; ready: boolean; how: string; snoozeError?: string }[];
  projects: { name: string; path?: string }[];
};
type Response = WireReply & { ok: boolean };
type Handler = (req: RemoteRequest, raw: RawSettings, negotiated?: Negotiated | null) => Promise<Response>;

const IDLE_MS = 5 * 60000;
export const CLAIM_MS = 60000; // 收下以后多久还没开始就算没启动成
const TEXT_ONLY = ['claude', 'minimax'];
const version = () => (readJson(new URL('../../.claude-plugin/plugin.json', import.meta.url), {}) as { version?: string })?.version || '';
const platform = () => (windows ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux');
export const deviceName: (raw: RawSettings) => string = raw => localDevice(raw).name;

/* ---------- 入口脚本 ---------- */
export const entryFile = () => path.join(homeDir(), '.config', 'pigeon', windows ? 'pigeon-remote.cmd' : 'pigeon-remote');
export function entryText(node: string, script: string, home = os.homedir(), win = windows, env: NodeJS.ProcessEnv = {}) {
  const vars = Object.entries({ ...env, ...pigeonPathOverrides(env) }).filter(([k, v]) =>
    ['PIGEON_HOME', 'PIGEON_PORT', 'PIGEON_SETTINGS_FILE', 'XDG_CONFIG_HOME'].includes(k) && v && !/[\x00-\x1f"]/.test(v));
  if (!win) return ['#!/bin/sh', '# 别的电脑经 SSH 派活时用的入口，由 Pigeon 维护。',
    ...vars.map(([k, v]) => `export ${k}=${shSingleQuote(v)}`),
    `exec ${shSingleQuote(node)} ${shSingleQuote(script)} _remote`, ''].join('\n');
  // cmd 按当前代码页读脚本。主目录换成变量，路径里的用户名就不用写出来；别处还有非 ASCII 字符时先切到 UTF-8
  const q: (p: string) => string = p => {
    const inHome = p.toLowerCase().startsWith(home.toLowerCase() + '\\');
    return '"' + (inHome ? '%USERPROFILE%' : '') + (inHome ? p.slice(home.length) : p).replace(/%/g, '%%') + '"';
  };
  const run = `${q(node)} ${q(script)} _remote`;
  const lines = [...vars.map(([k, v]) => `set "${k}=${v!.replace(/%/g, '%%')}"`), run];
  return ['@echo off', 'setlocal DisableDelayedExpansion', ...(/[^\x00-\x7f]/.test(lines.join('')) ? ['chcp 65001 >nul 2>nul'] : []), ...lines, ''].join('\r\n');
}
export function writeEntry(script: string) {
  const file = entryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, entryText(process.execPath, script, homeDir(), windows, process.env), { mode: 0o700, flag: 'wx' });
    replaceFile(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

/* ---------- 核对请求 ---------- */
const bad: (error: string) => Problem = error => ({ ok: false, error });
function senderOf(req: RemoteRequest): DeviceIdentity | null {
  const id = req.sender?.id;
  return isPeer(id) ? { id, name: safeLabel(req.sender!.name) || id } as DeviceIdentity : null;
}
// 目录：对方写的已知项目名或本机绝对路径；没写就用这台给这家 agent 设的目录。不猜，也不落到主目录里干活
export function resolveWorkdir(raw: RawSettings, agent: string, project: unknown, projects = listProjects()) {
  if (TEXT_ONLY.includes(agent)) return { cwd: '' };
  const want = typeof project === 'string' ? project.trim() : '';
  const hits = want ? projects.filter(p => p.name === want || p.path === want || p.id === want) : [];
  if (hits.length > 1) return { error: t('cli.remote.in.projectMany', { project: safeLabel(want, 80) }) };
  const set = String(raw?.agents?.[agent]?.cwd || '').trim().replace(/^~(?=[\\/]|$)/, () => HOME);
  const dir = hits[0]?.path || want || set;
  if (!dir) return { error: t('cli.remote.in.projectNeeded') };
  // 相对路径、网络共享和根目录都不收
  const local: (p: string) => boolean = p => path.isAbsolute(p) && !/[\x00-\x1f]/.test(p) && !/^[\\/]{2}/.test(p)
    && (!windows || /^[a-z]:[\\/]/i.test(p)) && path.parse(p).root !== path.resolve(p) && !maskSecrets(p).kinds.length;
  if (local(dir)) {
    try {
      const real = fs.realpathSync(dir);
      if (local(real) && fs.statSync(real).isDirectory()) return { cwd: real };
    } catch {}
  }
  return { error: t('cli.remote.in.project', { project: safeLabel(want || dir, 80) }) };
}
// ssh 入口和真正开始之前各核对一遍，两次之间设置可能改了
export function checkTask(raw: RawSettings, req: RemoteRequest, resolveDirectory = false): TaskCheck {
  const sender = senderOf(req), cfg = remoteCfg(raw);
  if (!sender || sender.id === cfg.id || !cfg.id || req.receiver !== cfg.id || req.v !== PROTOCOL || !isBand(req.band)) return bad(t('cli.remote.in.bad'));
  if (cfg.accept === 'off' || raw?.devices?.hidden?.includes?.(sender.id)) return { ...bad(t('cli.remote.in.off')), reason: 'blocked' };
  const agent = typeof req.agent === 'string' && agentOfArg(req.agent);
  if (!agent || !raw?.agents?.[agent]?.added || disabledAgent(raw, agent)) return { ...bad(t('cli.remote.in.agent')), reason: 'blocked' };
  const resting = snoozeOf(raw, agent);
  if (resting) return { ...bad(snoozeMessage(agent, resting, true)), reason: 'snoozed' };
  const text = req.text;
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_TEXT) return bad(t('cli.remote.in.text'));
  const project = agent === 'claude' ? '' : req.project;
  if (typeof project !== 'string' || project.length > 1000 || /[\x00-\x1f]/.test(project) || maskSecrets(project).kinds.length)
    return bad(t('cli.remote.in.bad'));
  const short = (v: unknown, n: number) => (typeof v === 'string' && v.length <= n && !/[\x00-\x1f]/.test(v) && !maskSecrets(v).kinds.length ? v.trim() : '');
  const count = Number.isSafeInteger(req.count) && req.count! > 0 ? req.count! : 1;
  const dir = resolveDirectory ? resolveWorkdir(raw, agent, project) : { cwd: '' };
  if (dir.error) return { ...bad(dir.error), reason: 'no_target' };
  return { ok: true, task: {
    band: req.band!, count, agent, text, title: cleanLabel(typeof req.title === 'string' ? req.title : '', 40), project, cwd: dir.cwd!,
    model: short(req.model, 100), effort: short(req.effort, 20), reason: safeLabel(req.reason, 200),
    from: { loft: sender.id, loft_name: sender.name, agent: normalizeAgentName(typeof req.from === 'string' ? req.from : '') || 'unknown', session: '', title: '' },
  } };
}

/* ---------- 问答 ---------- */
const mine = (note: DiskNote, sender: DeviceIdentity) => note?.track?.inbound && note.from?.loft === sender.id;
const claimOf: (req: RemoteRequest) => string = req => createHash('sha256').update(encode(req)).digest('hex');
const stub = (task: Claim, patch: DiskNote = {}): DiskNote => {
  const now = Date.now();
  return { band: task.band, chain: task.band, count: task.count || 1, kind: 'new', reply_to: '', model: '', effort: '',
    from: task.from, to: { loft: LOCAL, loft_name: LOCAL_NAME, agent: task.agent || 'codex', session: '', title: task.title || '' },
    via: 'queue', state: 'queued', created: now, updated: now, error: '', track: { machine: os.hostname(), inbound: 'claimed' }, ...patch };
};
async function statusOf(note?: DiskNote | null): Promise<Response> {
  if (!note) return { ok: true, found: false };
  const { answerOf } = await import('./post.mjs');
  const home = note.state === 'home';
  // 给另一台的说法不变：已停止但未确认，由那边写成没确认
  const unsure = note.stop_unconfirmed && { state: 'stopped' as const, outcome: note.track?.stop_outcome || 'unconfirmed' };
  return { ...cleanStatus({ ...note, found: true, outcome: note.track?.stop_outcome, ...unsure, ...(home ? { answer: answerOf(note).answer || '' } : {}) }), ok: true };
}

// 通过正在运行的应用检查，使用它找到的本机 agent 入口。
export async function describeReceiver(): Promise<ReceiverInfo> {
  const { raw } = await loadSettings(), cfg = remoteCfg(raw);
  const info: ReceiverInfo = { ok: true, v: PROTOCOL, id: cfg.id, version: version(), accept: cfg.accept, agents: [], projects: [] };
  if (cfg.accept === 'off') return info;
  const { mcpRoster } = await import('./mcp-roster.mjs');
  const { agents } = await mcpRoster(raw, '', '', {}) as Extract<McpRoster, { agents: unknown }>;
  info.agents = agents.filter(a => agentOfArg(a.id)).map(a => ({
    id: a.id, name: safeLabel(a.name), ready: a.canTakeWork
      && (a.id !== 'minimax' || !!mmxBin()) && (a.id !== 'claude' || !!claudeCommand()), how: safeLabel(a.how, 120),
    ...(a.snoozed ? { snoozeError: safeLabel(snoozeMessage(a.id, a.snoozed, true), 400) } : {}),
  }));
  info.projects = listProjects().filter(p => !maskSecrets(p.path).kinds.length).slice(0, 100).map(p => ({ name: safeLabel(p.name), path: p.path }));
  return info;
}

const ops: { hello: Handler; start: Handler; status: (req: RemoteRequest) => Promise<Response>; stop: Handler } = {
  async hello(req, raw) {
    const cfg = remoteCfg(raw), sender = senderOf(req);
    const off = cfg.accept === 'off' || (sender && raw?.devices?.hidden?.includes?.(sender.id));
    const device = { id: cfg.id, name: deviceName(raw), os: platform() };
    // 不收活时不透露装了什么、有哪些项目
    if (off) return { ok: true, device, accept: 'off' };
    const r = await request<Partial<ReceiverInfo>>('GET', '/api/remote/ready', null, 7000);
    const info = (r?.status === 200 && r.json) as Partial<ReceiverInfo> | null;
    if (info && (info.v !== PROTOCOL || info.id !== cfg.id)) return bad(t('cli.remote.in.version'));
    return { ok: true, device, accept: info?.accept ?? cfg.accept, version: version(), app: !!info,
      agents: info?.agents || [], projects: info?.projects || [] };
  },

  async start(req, raw, negotiated) {
    const checked = checkTask(raw, req);
    if (!checked.ok) return checked;
    if (!negotiated!.agents.includes(req.agent!)) return bad(t('cli.remote.in.agent'));
    const { task } = checked;
    // 先占住编号。同一编号只启动一次，已经有的只报状态
    const body = { v: PROTOCOL, receiver: req.receiver, sender: senderOf(req), band: task.band, agent: task.agent,
      from: task.from.agent, count: task.count, title: task.title, project: task.project, model: task.model, effort: task.effort,
      reason: task.reason, text: task.text };
    const claim = claimOf(body);
    const existing = await updateJournal(notes => {
      const old = notes.find(n => n.band === task.band);
      if (!old) {
        const n = stub(task);
        n.track!.claim = claim;
        notes.push(n);
      }
      return old && structuredClone(old);
    });
    if (existing) return mine(existing, senderOf(req)!) && existing.track!.inbound !== 'void' ? statusOf(existing) : bad(t('cli.remote.in.bad'));
    const r = await request<{ ok?: boolean }>('POST', '/api/remote/run', body, 10000);
    if (r?.status === 202 && r.json?.ok) return { ok: true, found: true, state: 'queued' };
    // 应用没收下。没回话时它也可能已经启动了，所以只作废还没开始的
    const error = t('cli.remote.in.app');
    if (await giveUp(task.band, error)) return { ...bad(error), reason: 'offline' };
    return statusOf(getNote(task.band));
  },

  // settle：发起方不确定正文到没到。没有这个编号就留一条作废记录，迟到的正文不会再执行
  async status(req) {
    const sender = senderOf(req);
    if (!sender || !isBand(req.band)) return bad(t('cli.remote.in.bad'));
    let note: DiskNote | null | undefined = getNote(req.band!);
    if (!note && req.settle === true) {
      const task = { band: req.band!, agent: agentOfArg(typeof req.agent === 'string' ? req.agent : ''), from: { loft: sender.id, loft_name: sender.name, agent: 'unknown', session: '', title: '' } };
      note = await updateJournal(notes => {
        const old = notes.find(n => n.band === req.band);
        if (!old) notes.push(stub(task, { state: 'refused', reason: 'offline', ended: Date.now(), error: t('cli.remote.in.void'), track: { machine: os.hostname(), inbound: 'void' } }));
        return old && structuredClone(old);
      });
      if (!note) return { ok: true, found: false, void: true };
    }
    if (!note || !mine(note, sender)) return { ok: true, found: false };
    if (note.track!.inbound === 'void') return { ok: true, found: false, void: true };
    if (note.track!.inbound === 'claimed' && !TERMINAL.has(note.state) && Date.now() - note.created! > CLAIM_MS) await giveUp(note.band!, t('cli.remote.in.app'));
    const { step } = await import('./post.mjs');
    return statusOf(await step(req.band!) || note);
  },

  async stop(req) {
    const now = await ops.status({ ...req, settle: true });
    if (!now.ok || !now.found || TERMINAL.has(now.state as NoteState)) return now;
    // 等放行的在应用里撤，应用才能同时收掉那条提问
    const r = await request<{ ok?: boolean; outcome?: string }>('POST', `/api/notes/${req.band}/stop`, {}, 15000);
    let res = r?.status === 200 && r.json?.ok ? r.json : null;
    if (!res) res = await (await import('./post.mjs')).stopNote(req.band!);
    const result = await statusOf(getNote(req.band!));
    return { ...result, outcome: result.outcome || res?.outcome || '' };
  },
};

// 还没开始的才能作废。和 begin 在同一把锁里分先后，两边只有一个成
const giveUp = (band: string, error: string) => updateJournal(notes => {
  const n = notes.find(x => x.band === band);
  if (!n || n.track?.inbound !== 'claimed' || TERMINAL.has(n.state)) return n?.state === 'refused';
  Object.assign(n, { state: 'refused', reason: 'offline', error, updated: Date.now(), ended: Date.now() });
  return true;
});

export async function serve(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
  // 主机名、报错这些进不了协议行；日志也不写请求内容
  const reply = (re: unknown, body: Response) => new Promise<void>(r => output.write(`${MARK}${PROTOCOL} ${encode({ ...body, re })}\n`, r as () => void));
  let queue = Promise.resolve(), timer: NodeJS.Timeout | undefined, finish!: () => void, negotiated: Negotiated | null | undefined, pending = 0, closed = false;
  const done = new Promise<void>(r => { finish = r; });
  const alive = () => { clearTimeout(timer); timer = setTimeout(finish, IDLE_MS); };
  const handle: (line: string) => Promise<void> = async line => {
    const req: RemoteRequest | null = decode(line);
    if (!req) return reply(0, bad('bad request'));
    if (req.v !== PROTOCOL) return reply(req.re, bad(t('cli.remote.in.version')));
    const op = Object.hasOwn(ops, req.op!) ? ops[req.op as keyof typeof ops] : null;
    if (!op) return reply(req.re, bad(t('cli.remote.in.bad')));
    try {
      const { raw } = await loadSettings(), cfg = remoteCfg(raw);
      const sender = senderOf(req);
      if (req.op !== 'hello' && (!sender || sender.id === cfg.id || !cfg.id || cfg.id !== req.receiver))
        return reply(req.re, bad(t('cli.remote.in.bad')));
      if (req.op === 'start' && (sender!.id !== negotiated?.sender || cfg.id !== negotiated?.receiver))
        return reply(req.re, bad(t('cli.remote.in.agent')));
      const result = await op(req, raw, negotiated);
      if (req.op === 'hello') negotiated = result.app && result.ok && sender
        ? { sender: sender.id, receiver: cfg.id, agents: result.agents!.filter(a => a.ready).map(a => a.id!) } : null;
      await reply(req.re, result);
    }
    catch { await reply(req.re, bad(t('cli.remote.in.failed'))); }
  };
  const stop = () => { closed = true; input.pause(); finish(); };
  output.on('error', stop);
  input.on('error', stop);
  input.on('data', lineReader(line => {
    if (closed || !line.trim()) return;
    if (pending) return stop();
    pending++;
    alive();
    queue = queue.then(async () => {
      if (!closed) await handle(line);
      pending--;
    });
  }, stop));
  input.on('end', () => queue.then(finish));
  alive();
  await done;
  clearTimeout(timer);
  return 0;
}

// 应用启动的那一步：请求从标准输入来，核对后当成一件本机的活做，发件人记成那台电脑
export async function runInbound(input: AsyncIterable<Buffer> = process.stdin) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of input) {
    if ((size += c.length) > (2 << 20)) return 64;
    chunks.push(c);
  }
  const req: RemoteRequest | null = decode(Buffer.concat(chunks).toString('utf8'));
  if (!req || !isBand(req.band)) return 64;
  const begun = await updateJournal(notes => {
    const n = notes.find(x => x.band === req.band);
    if (!n || n.track?.inbound !== 'claimed' || TERMINAL.has(n.state) || n.track.claim !== claimOf(req)) return false;
    n.track = { ...n.track, inbound: 'running', asker: process.pid };
    delete n.track.claim;
    n.updated = Date.now();
    return true;
  });
  if (!begun) return 1;
  const refuse = (error: string, reason: Refusal = 'offline') => updateJournal(notes => {
    const n = notes.find(x => x.band === req.band);
    if (n && !TERMINAL.has(n.state)) Object.assign(n, { state: 'refused', reason, error, updated: Date.now(), ended: Date.now() });
  });
  const checked = checkTask((await loadSettings()).raw, req, true);
  if (!checked.ok) { await refuse(checked.error, checked.reason); return 1; }
  const { task } = checked;
  const { newCmd } = await import('./post.mjs');
  let last = '';
  try {
    const code = await newCmd({ _: [task.text], json: true, agent: task.agent, onResult: r => { last = r.error || ''; },
      ...Object.fromEntries(['title', 'cwd', 'model', 'effort', 'reason'].filter(k => task[k as keyof IncomingTask]).map(k => [k, task[k as keyof IncomingTask]])) }, null, task);
    // 参数不合用时命令不建任务就退出，占位的那条要跟着结束
    if (code !== 0) await refuse(last || t('cli.remote.in.failed'));
    return code;
  } catch { await refuse(t('cli.remote.in.failed')); return 1; }
}
