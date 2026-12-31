import { cleanFailure } from './failure.mjs';
// 经 SSH 把活派给另一台电脑上的 Pigeon：设备清单、协议编解码、发起方的连接。接收方在 remote-serve.mjs。
//
// 远端命令固定不变，不含任务内容、标题、路径或编号。全部数据走标准输入输出，一行一个 JSON，非 ASCII 字符都转成 \uXXXX，
// 避开远端 shell 的引号规则和 Windows 的代码页。密钥由用户自己的 SSH 管，Pigeon 不读也不存。
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { isPeer, receiverEnv } from './common.mjs';
import { windows } from './windows.mjs';
import { t } from './i18n.mjs';
import { maskSecrets } from './secrets.mjs';

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { RawSettings } from './common.mjs';
import type { NoteState, Refusal } from './journal.mjs';
import type { Failure } from './failure.mjs';

export type RemotePolicy = 'off' | 'ask' | 'auto';
export type Endpoint = { id?: string; name: string; host: string; port?: number; os?: 'unix' | 'win' };
export type Peer = Endpoint & { id: string; os: 'unix' | 'win' };
export type RemoteConfig = { id: string; name: string; accept: RemotePolicy; devices: Peer[] };
export type DeviceIdentity = { id: string; name: string };
type RemoteAgent = { id?: string | null; name?: string | null; ready: boolean; how: string; snoozeError?: string };
type RemoteProject = { id: string; name: string; path: string };
export type RemoteHello = DeviceIdentity & {
  v?: number; os: 'win' | 'linux' | 'mac'; version: string; accept: RemotePolicy; app: boolean;
  agents: RemoteAgent[]; projects: RemoteProject[];
};
export type RemoteStatus = {
  found: boolean; void: boolean; state: NoteState | ''; reason: Refusal; failure?: Failure;
  error: string; progress: string; model: string; answer: string; outcome: string;
};
export type WireReply = Partial<Omit<RemoteStatus, 'failure'>> & {
  v?: number; ok?: boolean; re?: number; version?: unknown; app?: unknown; accept?: RemotePolicy;
  device?: Partial<DeviceIdentity> & { os?: string }; agents?: Partial<RemoteAgent>[];
  projects?: Partial<RemoteProject>[]; failure?: unknown;
};
type Waiting = { seq: number; timer: NodeJS.Timeout; resolve: (reply: WireReply) => void; reject: (error: Error) => void };
export type Handshake = { hello: RemoteHello; error?: never; reason?: never }
  | { hello?: RemoteHello; error: string; reason?: 'snoozed' };

export const PROTOCOL = 1;
export const MARK = 'PIGEON/';
export const MAX_LINE = 12 << 20;
export const MAX_TEXT = 256 << 10;
export const VIA = 'ssh';
export const METHOD = 'remote';
export const ACCEPT: RemotePolicy[] = ['off', 'ask', 'auto'];
// 登录后就在用户主目录，两种写法分别给 sh 一类和 cmd / PowerShell。
export const COMMANDS = { unix: '.config/pigeon/pigeon-remote', win: '.config\\pigeon\\pigeon-remote.cmd' };

export const newPeerId = () => 'pc-' + crypto.randomBytes(8).toString('hex');
export const cleanLabel = (v: unknown, n = 40) => Array.from(String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()).slice(0, n).join('');
export const safeLabel = (v: unknown, n?: number) => cleanLabel(maskSecrets(typeof v === 'string' ? v : '').text, n);

/* ---------- 编解码 ---------- */
export const encode: (obj: unknown) => string = obj => JSON.stringify(obj).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
export function decode(line: string): Record<string, unknown> | null {
  try { const v: Record<string, unknown> | null = JSON.parse(line); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}
// 按行切，字节数超过上限就断开。返回的函数吃 Buffer
export function lineReader(onLine: (line: string) => void, onOverflow: () => void, max = MAX_LINE): (chunk: Buffer) => void {
  let parts: Buffer[] = [], size = 0;
  return chunk => {
    let from = 0, nl;
    while ((nl = chunk.indexOf(10, from)) >= 0) {
      parts.push(chunk.subarray(from, nl));
      if (size + nl - from > max) return onOverflow();
      const line = Buffer.concat(parts).toString('utf8').replace(/\r$/, '');
      parts = []; size = 0; from = nl + 1;
      onLine(line);
    }
    if (from < chunk.length) { parts.push(chunk.subarray(from)); size += chunk.length - from; }
    if (size > max) onOverflow();
  };
}

/* ---------- 设备清单：设置里的 remote ---------- */
export function remoteCfg(raw: RawSettings | null | undefined): RemoteConfig {
  const r = raw?.remote && typeof raw.remote === 'object' && !Array.isArray(raw.remote) ? raw.remote : {};
  return {
    id: isPeer(r.id) ? r.id! : '',
    name: safeLabel(r.name),
    accept: ACCEPT.includes(r.accept!) ? r.accept! : 'off',
    devices: (Array.isArray(r.devices) ? r.devices : []).filter(d => isPeer(d?.id) && validHost(d.host) && validPort(d.port))
      .map(d => ({ id: d.id!, name: safeLabel(d.name) || d.id!, host: d.host!, ...(d.port ? { port: Number(d.port) } : {}), os: d.os === 'win' ? 'win' : 'unix' })),
  };
}
export function localDevice(raw: RawSettings | null | undefined): DeviceIdentity {
  const { id, name } = remoteCfg(raw);
  return { id, name: name || safeLabel(os.hostname().replace(/\.local$/, '')) || 'Pigeon' };
}
export const deviceOf = (raw: RawSettings | null, id: string) => remoteCfg(raw).devices.find(d => d.id === id) || null;
export const peerDevices: (raw: RawSettings | null) => Peer[] = raw => remoteCfg(raw).devices.filter(d => !raw?.devices?.hidden?.includes?.(d.id));

// user@host、主机名、IP，或 ~/.ssh/config 里的别名。不能以 - 开头，免得被 ssh 当成选项
export const validHost: (h: unknown) => boolean = h => typeof h === 'string' && h.length <= 255 &&
  /^(?:[A-Za-z0-9_][A-Za-z0-9._\\-]*@)?(?:[A-Za-z0-9_][A-Za-z0-9._-]*|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]+(?:%[A-Za-z0-9]+)?)$/.test(h);
export const validPort: (p: unknown) => boolean = p => p === undefined || p === '' || (/^\d{1,5}$/.test(String(p)) && Number(p) > 0 && Number(p) < 65536);

/* ---------- 连接 ---------- */
export const sshBin = () => process.env.PIGEON_SSH_BIN || (windows ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' : '/usr/bin/ssh');
export function sshArgs(device: Endpoint) {
  if (!validHost(device?.host) || !validPort(device.port)) throw new RemoteError('host');
  return ['-T',
    // 不弹密码、不自动信任新主机、不把这台的代理和端口带过去。其余（跳板、别名、密钥）照用户自己的配置。
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no',
    '-o', 'ControlPath=none',
    ...(device.port ? ['-p', String(device.port)] : []),
    '--', device.host, COMMANDS[device.os === 'win' ? 'win' : 'unix']];
}
export function sshEnv(env = process.env) {
  const next = receiverEnv('', env);
  for (const k of ['SSH_AUTH_SOCK', 'USER', 'LOGNAME', 'PATH']) if (env[k] !== undefined && next[k] === undefined) next[k] = env[k];
  return next;
}

// code：host、key、auth、unreachable、missing、timeout、closed、protocol
export class RemoteError extends Error {
  declare code: string;
  constructor(code: string, name = '') { super(t('cli.remote.err.' + code, { name })); this.code = code; }
}
// ssh 的原话可能带用户名和地址，只归类，不写进记录
export function whyClosed(code: number | null, stderr: string) {
  if (/host key verification failed|remote host identification has changed|no .*host key is known/i.test(stderr)) return 'key';
  if (/permission denied|too many authentication failures|no supported authentication/i.test(stderr)) return 'auth';
  if (code === 255) return 'unreachable';
  return 'missing';
}

// 一条 ssh 上来回问答，一次只等一个回复
export class Link {
  declare device: Endpoint;
  declare child: ChildProcessWithoutNullStreams | null;
  declare seq: number;
  declare waiting: Waiting | null;
  declare answered: boolean;
  constructor(device: Endpoint) { this.device = device; this.child = null; this.seq = 0; this.waiting = null; this.answered = false; }

  open() {
    if (this.child) return;
    this.answered = false;
    const bin = sshBin(), args = sshArgs(this.device);
    // 测试替身是脚本，Windows 上不能直接执行
    const [cmd, argv] = /\.mjs$/.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
    const child = this.child = spawn(cmd, argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: sshEnv() });
    let err = '';
    const end: (code: number | null) => void = code => {
      if (this.child !== child) return;
      this.child = null;
      this.settle(new RemoteError(this.answered ? 'closed' : whyClosed(code, err), this.device.name));
    };
    child.stderr.on('data', c => { err = (err + c.toString('latin1')).slice(-4000); });
    child.stdout.on('data', lineReader(line => {
      if (this.child !== child) return;
      // 登录脚本可能往标准输出打字，只认带标记的行
      const at = line.indexOf(MARK);
      if (at < 0) return;
      const m = /^PIGEON\/(\d+) (.*)$/.exec(line.slice(at));
      const reply = m && decode(m[2]);
      if (!reply || reply.re !== this.waiting?.seq) return;
      this.answered = true;
      if (Number(m![1]) !== PROTOCOL) {
        this.settle(new RemoteError('version', this.device.name));
        return this.close();
      }
      this.settle(null, { ...reply, v: Number(m![1]) });
    }, () => { this.settle(new RemoteError('protocol', this.device.name)); this.close(); }));
    child.stdin.on('error', () => {});
    child.on('error', () => end(255));
    child.on('close', end);
  }

  settle(error: Error | null, reply?: WireReply) {
    const w = this.waiting;
    if (!w) return;
    this.waiting = null;
    clearTimeout(w.timer);
    if (error) w.reject(error); else w.resolve(reply!);
  }

  call(op: string, data: object = {}, timeoutMs = 30000): Promise<WireReply> {
    if (this.waiting) throw new Error('上一问还没有回复');
    if (op === 'start' && !this.child) throw new RemoteError('closed', this.device.name);
    this.open();
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.settle(new RemoteError('timeout', this.device.name)); this.close(); }, timeoutMs);
      this.waiting = { seq, resolve, reject, timer };
      this.child!.stdin.write(encode({ ...data, receiver: this.device.id || '', v: PROTOCOL, op, re: seq }) + '\n');
    });
  }

  close() {
    const c = this.child;
    this.child = null;
    this.settle(new RemoteError('closed', this.device.name));
    if (!c) return;
    c.stdin.end();
    // 收到结束后正常会自己退，卡住就停掉这条 ssh。只停这条连接，不影响那边的任务
    const timer = setTimeout(() => c.kill(), 1500);
    timer.unref();
    c.once('close', () => clearTimeout(timer));
    c.unref(); for (const s of [c.stdin, c.stdout, c.stderr]) (s as { unref?: () => void }).unref?.();
  }
}

const list = <T,>(v: T[] | undefined, n: number): T[] => (Array.isArray(v) ? v.slice(0, n) : []);
// 对方报来的都是外来数据：只留认识的字段，限长
export function cleanHello(h: WireReply): RemoteHello {
  return {
    v: h.v, id: isPeer(h.device?.id) ? h.device!.id! : '', name: safeLabel(h.device?.name), os: h.device?.os === 'win' ? 'win' : h.device?.os === 'linux' ? 'linux' : 'mac',
    version: safeLabel(h.version, 20), accept: ACCEPT.includes(h.accept!) ? h.accept! : 'off', app: h.app === true,
    agents: list(h.agents, 40).filter(a => typeof a?.id === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(a.id)).map(a => ({
      id: a.id, name: safeLabel(a.name) || a.id, ready: a.ready === true, how: safeLabel(a.how, 120),
      ...(a.snoozeError ? { snoozeError: safeLabel(a.snoozeError, 200) } : {}),
    })),
    projects: list(h.projects, 100).filter(p => typeof p?.path === 'string' && p.path.length <= 1000 && !maskSecrets(p.path).kinds.length).map(p => ({ id: p.path!, name: safeLabel(p.name) || p.path!, path: p.path! })),
  };
}
// 握手并核对。正文只能在这一步通过以后发。返回 { hello } 或 { error }
export async function handshake(link: Link, me: DeviceIdentity, { agent = '', expect = '' } = {}): Promise<Handshake> {
  const raw = await link.call('hello', { sender: me }, 30000);
  const name = link.device.name;
  if (raw.v !== PROTOCOL) return { error: t('cli.remote.err.version', { name }) };
  if (raw.ok !== true) return { error: safeLabel(raw.error, 300) || t('cli.remote.err.protocol', { name }) };
  const hello = cleanHello(raw);
  if (!hello.id) return { error: t('cli.remote.err.protocol', { name }) };
  if (hello.id === me.id) return { error: t('cli.remote.err.self') };
  if (expect && hello.id !== expect) return { error: t('cli.remote.err.changed', { name }) };
  if (hello.accept === 'off') return { hello, error: t('cli.remote.err.off', { name }) };
  if (!hello.app) return { hello, error: t('cli.remote.err.app', { name }) };
  if (agent) {
    const a = hello.agents.find(x => x.id === agent);
    if (a?.snoozeError) return { hello, reason: 'snoozed', error: t('cli.remote.from', { name }) + a.snoozeError };
    if (!a?.ready) return { hello, error: t('cli.remote.err.agent', { name, agent: a?.name || agent }) };
  }
  return { hello };
}
export const STATES: NoteState[] = ['asking', 'queued', 'flying', 'delivered', 'home', 'refused', 'lost', 'stopped', 'failed'];
export function cleanStatus(r: Omit<WireReply, 'reason'> & { reason?: Refusal | '' }): RemoteStatus {
  return { found: r.found === true, void: r.void === true, state: STATES.includes(r.state as NoteState) ? r.state as NoteState : '', reason: ['blocked', 'timeout', 'no_target', 'max_hops', 'offline', 'snoozed'].includes(r.reason!) ? r.reason as Refusal : 'offline',
    ...(r.state === 'failed' && { failure: cleanFailure(r.failure) || { code: 'unknown' } }),
    error: safeLabel(r.error, 300), progress: safeLabel(r.progress, 200), model: safeLabel(r.model, 80),
    answer: maskSecrets(typeof r.answer === 'string' ? r.answer : '').text, outcome: cleanLabel(r.outcome, 40) };
}
export { isPeer };
