import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { normalizeAgentName, pigeonPathOverrides } from '../common.mjs';
import type { callerOf } from '../origin.mjs';
import type { ReceiptInput } from '../receipt.mjs';
import type { LoftCache } from '../lofts.mjs';
import type { RemoteHello } from '../remote.mjs';

export type CliOptions = {
  stdinText?: string | null; client?: string; place?: string; source?: string; checkClient?: string; startedAt?: number;
  caller?: ReturnType<typeof callerOf>; cwd?: string; timeoutMs?: number; signal?: AbortSignal;
};
export type CliResult = { code: number; stdout: string; stderr: string; timedOut?: boolean; cancelled?: boolean };

type CliData = ReceiptInput & Partial<LoftCache> & { hello?: Partial<RemoteHello> };

function lastJsonLine(text: unknown): CliData | null {
  const lines = String(text || '').trim().split('\n').map(s => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

// 命令行的 --json 输出：有的是一行，有的（lofts）是排好版的多行，先整段读，读不了再找最后一行
export function cliJson(text: unknown): CliData | null {
  const t = String(text || '').trim();
  if (t) { try { const v: unknown = JSON.parse(t); if (v && typeof v === 'object') return v as CliData; } catch {} }
  return lastJsonLine(t);
}

export function bindCli(PIGEON_SCRIPT: string) {
  function runPigeonCli(args: string[], { stdinText = null, client = '', place = '', source = '', checkClient = '', startedAt, caller = null, cwd = '', timeoutMs = 60000, signal }: CliOptions = {}): Promise<CliResult> {
    return new Promise(resolve => {
      // 经 MCP 来的都标上 PIGEON_VIA_MCP、PIGEON_FROM_SOURCE、PIGEON_FROM_PLACE：
      // 认不出或仅凭握手自报客户端名的不能免确认（见 common.mjs 的 isRelayFrom）
      const env: NodeJS.ProcessEnv = { ...process.env, ...pigeonPathOverrides(), PIGEON_VIA_MCP: '1', PIGEON_FROM_SOURCE: source || 'unknown' };
      const configured = source === 'config' && !!client;
      const outerAgent = normalizeAgentName(env.PIGEON_FROM_AGENT);
      const worker = normalizeAgentName(env.PIGEON_WORKER_AGENT);
      const sameWorker = configured && worker === client;
      if (checkClient) env.PIGEON_CHECK_CLIENT = checkClient;
      else delete env.PIGEON_CHECK_CLIENT;
      if (startedAt !== undefined) env.PIGEON_FROM_MCP_STARTED_AT = String(startedAt);
      else delete env.PIGEON_FROM_MCP_STARTED_AT;
      if (client) env.PIGEON_FROM_AGENT = client;
      else delete env.PIGEON_FROM_AGENT;
      if (place) env.PIGEON_FROM_PLACE = place;
      else delete env.PIGEON_FROM_PLACE;
      // 不把启动服务的外层对话误当成本次工具调用的发件会话。
      if (!configured || outerAgent !== client) {
        delete env.PIGEON_FROM_SESSION;
        delete env.PIGEON_FROM_TITLE;
        delete env.PIGEON_FROM_CWD;
      }
      if (!sameWorker) {
        delete env.PIGEON_WORKER_AGENT;
        delete env.PIGEON_BAND;
        delete env.PIGEON_TASK_ID;
      }
      if (!configured || client !== 'codex' || (outerAgent && outerAgent !== client) || (worker && !sameWorker)) {
        delete env.CODEX_THREAD_ID;
        delete env.CODEX_SESSION_ID;
      }
      if (client !== 'claude') delete env.CLAUDE_CODE_SESSION_ID;
      // 只供频道归类，不进 PIGEON_FROM_SESSION，见 lib/origin.mjs
      delete env.PIGEON_FROM_ORIGIN_SESSION;
      delete env.PIGEON_FROM_ORIGIN_ROOT;
      if (configured && caller) Object.assign(env, { PIGEON_FROM_ORIGIN_SESSION: caller.session, PIGEON_FROM_ORIGIN_ROOT: caller.root });
      if (cwd) env.PIGEON_FROM_CWD = cwd;
      const child = execFile(process.execPath, [PIGEON_SCRIPT, ...args], {
        env,
        cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
        ...(signal ? { signal } : {}),
      }, (err, stdout, stderr) => {
        resolve({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: stdout || '',
          stderr: stderr || '',
          timedOut: !!(err && err.killed && !(signal && signal.aborted)),
          cancelled: !!(signal && signal.aborted),
        });
      });
      if (stdinText != null) child.stdin!.end(String(stdinText));
      else child.stdin!.end();
    });
  }
  return runPigeonCli;
}
