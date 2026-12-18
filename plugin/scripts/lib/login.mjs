// 接入页只拿登录结论。命令的输出、错误、登录来源和到期时间都不写进缓存或返回给页面。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function loginState(status) {
  if (!status || typeof status !== 'object') return 'unknown';
  if (status.logged_in === false || status.authenticated === false || status.method === 'none' ||
      status.method === null || status.method === '') return 'loggedOut';
  if (status.method !== 'oauth') return 'unknown';
  const iso = status.token_expires;
  if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso)) return 'unknown';
  const end = Date.parse(iso);
  return !Number.isFinite(end) ? 'unknown' : end <= Date.now() ? 'expired' : 'ok';
}

// 每次 agents list 都是独立进程。短暂复用同一用户、同一份 mmx 的结论，避免刷新时反复启动命令。
// 从根目录启动，不带项目的 PATH、脚本加载选项或工作目录。
export async function mmxLogin(bin) {
  if (!bin || !path.isAbsolute(bin)) return 'unknown';
  const home = os.homedir();
  const config = process.env.XDG_CONFIG_HOME || '';
  const key = createHash('sha256').update(JSON.stringify([home, config, bin])).digest('hex');
  const file = path.join(os.tmpdir(), 'pigeon-mmx-' + key);
  try {
    const s = fs.lstatSync(file), age = Date.now() - s.mtimeMs;
    if (s.isFile() && s.uid === process.getuid() && s.size <= 10 && age >= 0 && age < 8000) {
      const cached = fs.readFileSync(file, 'utf8');
      if (['ok', 'expired', 'loggedOut', 'unknown'].includes(cached)) return cached;
    }
  } catch {}
  const state = await new Promise(resolve => {
    const env = { HOME: home, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' };
    if (path.isAbsolute(config)) env.XDG_CONFIG_HOME = config;
    execFile(bin, ['auth', 'status', '--output', 'json'], {
      env, cwd: '/', timeout: 1600, killSignal: 'SIGKILL', maxBuffer: 16384,
    }, (err, out) => {
      try {
        const value = loginState(JSON.parse(out));
        resolve(err && value !== 'loggedOut' ? 'unknown' : value);
      } catch { resolve('unknown'); }
    }).stdin?.end();
  }).catch(() => 'unknown');
  try {
    const tmp = file + '.' + process.pid;
    fs.writeFileSync(tmp, state, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
  return state;
}
