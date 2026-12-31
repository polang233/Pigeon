import { replaceFile } from '../windows.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { DataDirUnavailableError, checkVolumeMounted, volumeUnmountedMessage } from './data-paths.mjs';

export function writeJsonAtomic(file: string, obj: unknown) {
  const dir = path.dirname(file);
  const vol = checkVolumeMounted(dir);
  if (!vol.ok) throw new DataDirUnavailableError(volumeUnmountedMessage(vol.volume, dir), { ...vol, dir });
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  replaceTextFile(file, tmp, JSON.stringify(obj, null, 2), { sync: true });
}

// 只有打开临时文件后才负责清理。写入、同步、关闭或替换失败都保留原错。
export function replaceTextFile(file: string, tmp: string, text: string | Uint8Array, { sync = false } = {}) {
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    try {
      fs.writeFileSync(fd, Buffer.from(text));
      if (sync) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    replaceFile(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}
export function readJson(file: string | URL, fallback?: unknown): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export type JsonReadResult =
  | { ok: true; data: unknown; missing?: never; bad?: never; io?: never; error?: never }
  | { ok: false; missing: true; bad?: never; io?: never; error?: never }
  | { ok: false; missing?: never; bad: true; io?: never; error: string }
  | { ok: false; missing?: never; bad?: never; io: true; error: string };

// 读 JSON 文件，分清“没有”“坏了”和“这会儿读不了”：{ ok, data, missing, bad, io }
// 只有内容不是 JSON 才算坏（bad）；权限、磁盘这类读错误（io）不能当成坏文件去改名重置
export function readJsonStrict(file: string): JsonReadResult {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: false, missing: true } : { ok: false, io: true, error: (e as Error).message }; }
  try { return { ok: true, data: JSON.parse(text) }; } catch (e) { return { ok: false, bad: true, error: (e as Error).message }; }
}
// 坏掉的文件改名留底，返回留底的路径
export function backupBad(file: string) {
  const to = `${file}.bad-${Date.now()}`;
  try { fs.renameSync(file, to); return to; } catch { return ''; }
}
