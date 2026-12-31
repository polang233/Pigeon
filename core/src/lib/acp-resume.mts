// OpenCode 续聊只认本机 Pigeon 自己发出的原始任务编号，不接收客户端原始 session id 或外部路径。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBand, LOCAL, disabledAgent, fingerprint, receiverEnv } from './common.mjs';
import { acpEnabled } from './acp-agents.mjs';
import { getNote, updateJournal } from './journal.mjs';
import { detectSecrets } from './secrets.mjs';

import type { RawSettings, Sender } from './common.mjs';
import type { AcpProfile } from './acp-agents.mjs';
import type { DiskNote, NotePatch, NoteTrack } from './journal.mjs';

export type AcpBinding = NonNullable<NoteTrack['acpBinding']>;
type ResumeSender = Partial<Sender> | null | undefined;

const agent = 'opencode';
export const resumeEnabled: (raw: RawSettings) => boolean = raw => acpEnabled(raw,agent) && !disabledAgent(raw,agent) && raw.agents?.opencode?.resume === true;

function stamp(file: string, dir = false) {
  if (!file || !path.isAbsolute(file)) throw new Error('absolute path required');
  const real = fs.realpathSync(file), stat = fs.statSync(real,{bigint:true});
  if (dir ? !stat.isDirectory() : !stat.isFile()) throw new Error('invalid path');
  return [real,String(stat.dev),String(stat.ino),...(dir ? [] : [String(stat.size), String(stat.mtimeNs)])];
}

// 项目重建、可执行文件更新或接入重配时保守失效。只记录摘要，不带账号值。
export function scopeOf(raw: RawSettings, profile?: AcpProfile | null, cwd?: string) {
  if (!resumeEnabled(raw) || !profile || !cwd) return '';
  try {
    const env = receiverEnv(agent), opts = raw.agents!.opencode!, added = opts.added!;
    const dirs = ['HOME','USERPROFILE','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME',
      'APPDATA','LOCALAPPDATA','OPENCODE_CONFIG','OPENCODE_CONFIG_DIR'].map(k=>env[k] || '');
    return fingerprint(JSON.stringify([os.hostname(), os.homedir(), dirs, stamp(cwd,true), stamp(profile.command),
      profile.args.map(a=>path.isAbsolute(a)? stamp(a) : a), opts.resumeSince || 0, added.at || 0, added.changedAt || 0]));
  } catch { return ''; }
}

const goodId: (id: unknown) => boolean = id => typeof id === 'string' && id.trim() === id && !!id && id.length <= 1024 &&
  !/[\x00-\x1f\x7f]/.test(id) && !detectSecrets(id).length;

export function aliasOf(note?: DiskNote | null): string {
  const id = note?.to?.session;
  if (note?.state !== 'home' || note.verification || note.to?.agent !== agent || note.to!.loft !== LOCAL ||
      note.to.acpResume !== true || !isBand(id) || note.track?.method !== 'acp' || note.track.machine !== os.hostname()) return '';
  return id!;
}

// 目录按真实路径比较：同一目录经符号链接（如 macOS 的 /var）写法不同也算同一个；不存在或不同目录一律不认。
export function sameDir(a: unknown, b: unknown) {
  if (typeof a !== 'string' || typeof b !== 'string' || !path.isAbsolute(a) || !path.isAbsolute(b)) return false;
  try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

// 经本机界面明确点选，或同一发件方同一条对话。未报告来源会话的 MCP 不能猜历史。
export function sameSender(from: ResumeSender, first: DiskNote) {
  return from?.loft === LOCAL && (from.agent === 'you' || !!(from.agent && from.agent !== 'unknown' && from.session &&
    from.agent === first.from?.agent && from.session === first.from.session &&
    first.from.loft === LOCAL && sameDir(first.from.cwd,from.cwd)));
}

export function boundSession(raw: RawSettings, profile: AcpProfile | null | undefined, root: string, from: ResumeSender, cwd?: string): AcpBinding | null {
  if (!isBand(root)) return null;
  const first = getNote(root);
  if (aliasOf(first) !== root || first!.kind !== 'new' || !sameDir(first!.to!.cwd,cwd) || !sameDir(first!.track!.cwd,cwd)) return null;
  const binding = first!.track!.acpBinding;
  if (!binding?.scope || !goodId(binding.id) || binding.scope !== scopeOf(raw,profile,cwd)) return null;
  return sameSender(from, first!) ? binding : null;
}

export function recordBinding(note: DiskNote, details: { canLoad?: boolean; sessionId?: string } | null | undefined, scope: string): Pick<NotePatch, 'to' | 'track'> {
  if (!scope || note.verification || note.kind !== 'new' || note.to!.agent !== agent ||
      note.to!.loft !== LOCAL || !details?.canLoad || !goodId(details.sessionId)) return {};
  return { to:{ session:note.band, acpResume:true }, track:{ acpBinding:{ id:details.sessionId!, scope } } };
}

// 领取续聊权和检查冲突在同一份任务账本锁里完成。终态自动释放，停止或崩溃时不留独立锁。
export function claimResume(band: string,root: string) {
  return updateJournal(notes=>{
    const mine = notes.find(n=>n?.band===band);
    if (!mine || mine.state!=='flying' || !['opencode','claude'].includes(mine.to?.agent!) || mine.to!.session!==root ||
        !mine.track || typeof mine.track !== 'object' || Array.isArray(mine.track) ||
        notes.some(n=>n && n.band!==band && n.track?.acpWriter===root && ['flying','delivered'].includes(n.state!))) return false;
    mine.track.acpWriter=root;
    return true;
  });
}
