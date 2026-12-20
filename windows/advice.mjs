// 顾问使用与主线相同的长度帧协议，原始字节只交给隔离子进程。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { magpiePort } from './magpie.mjs';
import { gatewayJSON } from '../plugin/scripts/lib/magpie-advisor.mjs';

const script = fileURLToPath(new URL('../plugin/scripts/lib/advisor.mjs', import.meta.url));
const failed = code => ({ ok: false, code });
export async function advice(bytes, hubPort, signal) {
  if (!bytes.length || bytes.length > 4096) return failed('invalid');
  let selection;
  try { selection = gatewayJSON(new TextDecoder('utf8', { fatal: true }).decode(bytes)); }
  catch { return failed('invalid'); }
  if (!['magpie', 'claude', 'minimax'].includes(selection?.agent)) return failed('unavailable');
  const gateway = selection.agent === 'magpie';
  const endpoint = gateway ? magpiePort() : null;
  if (gateway && (endpoint === hubPort || selection.gatewayPort !== endpoint)) return failed('unavailable');
  if (signal.aborted) return failed('failed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-advice-'));
  const env = Object.fromEntries(['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','SystemRoot','ProgramFiles',
    'PIGEON_BIN_DIRS','PIGEON_SETTINGS_FILE','XDG_CONFIG_HOME'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  Object.assign(env, { TEMP: tmp, TMP: tmp, TMPDIR: tmp, PIGEON_PORT: String(hubPort), PATH: path.dirname(process.execPath) });
  if (gateway) env.PIGEON_ADVISOR_MAGPIE_PORT = String(endpoint);
  try {
    const child = spawn(process.execPath, [script, '--pigeon-mac-advice'], {
      windowsHide: true, cwd: tmp, env, stdio: ['pipe','pipe','ignore'],
    });
    const frame = Buffer.alloc(4);
    frame.writeUInt32BE(bytes.length);
    const stop = () => child.stdin.destroy();
    const timer = setTimeout(stop, 75000), hard = setTimeout(() => child.kill(), 78000);
    const check = gateway && setInterval(() => { if (magpiePort() !== endpoint) stop(); }, 100);
    signal.addEventListener('abort', stop, { once: true });
    try {
      const output = [];
      const status = new Promise(resolve => {
        child.once('close', resolve);
        child.once('error', () => resolve(1));
      });
      child.stdin.on('error', () => {});
      child.stdin.write(Buffer.concat([frame, bytes]));
      let count = 0;
      for await (const part of child.stdout) {
        if ((count += part.length) > 16384) { stop(); return failed('failed'); }
        output.push(part);
      }
      if ((await status) !== 0 || signal.aborted || (gateway && magpiePort() !== endpoint)) return failed('failed');
      const reply = JSON.parse(Buffer.concat(output));
      if (reply?.ok === false) return failed(reply.code);
      if (reply?.ok !== true || reply.agent !== selection.agent || typeof reply.text !== 'string' ||
          !reply.text.trim() || Buffer.byteLength(reply.text) > 1600 ||
          !['diagnose', 'image', 'connect', 'verify', 'help'].includes(reply.intent)) return failed('failed');
      return { ok: true, agent: reply.agent, text: reply.text, intent: reply.intent };
    } finally {
      clearTimeout(timer); clearTimeout(hard); clearInterval(check);
      signal.removeEventListener('abort', stop);
      stop();
    }
  } catch { return failed('failed'); }
  finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); }
}
