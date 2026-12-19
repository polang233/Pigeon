// MiniMax CLI 是一次性文本接口。只传正文，不把项目文件、工具或会话交给模型。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killGroup } from './proc.mjs';

export const MMX = 'minimax';

// 接入页会自动查询登录状态，不能在当前项目里搜索可执行文件。
export function mmxBin() {
  const dirs = process.env.PIGEON_BIN_DIRS != null ? process.env.PIGEON_BIN_DIRS.split(':')
    : [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const candidates = process.env.PIGEON_MMX_BIN != null ? [process.env.PIGEON_MMX_BIN]
    : dirs.filter(d => path.isAbsolute(d)).map(d => path.join(d, 'mmx'));
  for (const bin of candidates) {
    if (!path.isAbsolute(bin)) continue;
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch {}
  }
  return '';
}

export function mmxAnswer(data) {
  if (!Array.isArray(data?.content) || data.error || data.stop_reason === 'tool_use') return '';
  return data.content.filter(x => x?.type === 'text' && typeof x.text === 'string')
    .map(x => x.text).join('').trim();
}

export function mmxTextArgs(model) {
  const args = ['text', 'chat', '--messages-file', '-', '--output', 'json', '--non-interactive'];
  if (model) args.push('--model', model);
  return args;
}

export async function textChat({ bin, message, model, deadline, onStart }) {
  const args = mmxTextArgs(model);
  const child = spawn(bin, args, { cwd: os.homedir(), detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  let output = '', failed = '';
  const stop = why => {
    if (failed) return;
    failed = why;
    if (child.pid) killGroup(child.pid).catch(() => {});
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (output.length + chunk.length > 4 * 1024 * 1024) stop('too_large');
    else if (!failed) output += chunk;
  });
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => stop('timeout'), Math.max(1, deadline - Date.now()));
  onStart(child);
  child.stdin.end(JSON.stringify([{ role: 'user', content: message }]));
  const code = await closed;
  clearTimeout(timer);
  if (failed || code !== 0) return { error: failed || 'cli' };
  // 只取公开回答。错误对象、思考块和诊断流可能含账号或请求内容，一律不写进记录。
  let data;
  try { data = JSON.parse(output); } catch {}
  const answer = mmxAnswer(data);
  return answer ? { answer, model: typeof data.model === 'string' ? data.model : '' } : { error: 'empty' };
}
