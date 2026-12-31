#!/usr/bin/env node
// Stop 只在回信已经落盘时继续一轮。输入、网络或存储异常时静默结束。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dispatchPermission, journalFile, readMovingMarker, readSettingsFile, request, runsDir } from './lib/common.mjs';
import { claimReply, replyOwner, validSession } from './lib/reply-receipts.mjs';
import { pickLang, setLang, t } from './lib/i18n.mjs';

import type { PauseSettings, RawSettings } from './lib/common.mjs';
import type { Journal } from './lib/journal.mjs';
import type { RunMeta } from './lib/proc.mjs';

function readMeta<T>(file: string, limit: number): T | null {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) return null;
    const data = Buffer.alloc(stat.size);
    return JSON.parse(data.toString('utf8', 0, fs.readSync(fd, data)));
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function* completed(session: string, paused?: PauseSettings) {
  const notes = readMeta<Partial<Journal>>(journalFile(), 8 * 1024 * 1024)?.notes;
  for (const n of Array.isArray(notes) ? notes : []) {
    if (n?.replyReady === true && ['home', 'failed'].includes(n.state!) && !n.paused && !paused?.lofts?.[n.to?.loft!] &&
        replyOwner(n.from, session) && typeof n.band === 'string' && /^b-[a-f0-9]{10}$/.test(n.band))
      yield n.band;
  }
  const dir = runsDir();
  let files;
  try { files = fs.readdirSync(dir); } catch { return; }
  const until = Date.now() + 100;
  for (const file of files.reverse()) {
    if (Date.now() >= until) break;
    if (!/^pg-[a-z0-9]{6,24}\.meta\.json$/.test(file)) continue;
    const r = readMeta<RunMeta>(path.join(dir, file), 256 * 1024);
    const id = file.slice(0, -10);
    if (r?.replyReady === true && (r.id || r.task_id) === id && ['done', 'failed'].includes(r.status!) && replyOwner(r.from, session))
      yield id;
  }
}

function installed() {
  const configured = process.env.PIGEON_APPS_DIRS;
  const win = process.platform === 'win32';
  const dirs = configured !== undefined ? configured.split(path.delimiter).filter(d => path.isAbsolute(d))
    : win ? [path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs')]
      : process.platform === 'darwin' ? ['/Applications', path.join(os.homedir(), 'Applications')] : [];
  const executable = win ? 'Pigeon/Pigeon.exe' : 'Pigeon.app/Contents/MacOS/Pigeon';
  return dirs.some(dir => fs.statSync(path.join(dir, executable), { throwIfNoEntry: false })?.isFile());
}

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as { hook_event_name?: string; session_id?: string; stop_hook_active?: unknown };
  const event = input?.hook_event_name, session = input?.session_id;
  if (!validSession(session) || !['Stop', 'UserPromptSubmit'].includes(event!) ||
      (event === 'Stop' && input.stop_hook_active)) return;
  const response = await request<RawSettings>('GET', '/api/settings', null, 250);
  const raw = response?.status === 200 ? response.json : installed() ? readSettingsFile().raw : null;
  if (!raw || readMovingMarker() || raw.paused?.all || raw.paused?.lofts?.local ||
      raw.agents?.claude?.mcp?.send === 'no' || dispatchPermission({ agent: 'claude', loft: 'local' }, raw, { viaMcp: false, place: 'plugin' }) === 'no') return;
  const languages = process.env.PIGEON_SYSTEM_LANGS?.split(',') ||
    [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG].filter(Boolean).map(s => s!.split('.')[0]);
  setLang(pickLang(raw.language, languages));
  const message = t('cli.hook.replies');
  const ids = [];
  for (const id of completed(session!, raw.paused)) {
    if (claimReply(id)) ids.push(id);
    if (ids.length === 12) break;
  }
  if (ids.length) {
    const additionalContext = message.replace('{ids}', ids.join(', '));
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }) + '\n');
  }
}

const deadline = setTimeout(() => process.exit(0), 900).unref();
try { await main(); } catch {} finally { clearTimeout(deadline); }
