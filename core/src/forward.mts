#!/usr/bin/env node
// Windows 上代替 forward.sh：只告诉 Pigeon 收到了哪种 hook，不带正文。应用没开时静默结束。
import fs from 'node:fs';
import http from 'node:http';

type HookEvent = { hook_event_name?: unknown };
let event: unknown = '';
try { event = (JSON.parse(fs.readFileSync(0, 'utf8')) as HookEvent | null)?.hook_event_name; } catch {}
if ((['SessionStart', 'UserPromptSubmit'] as unknown[]).includes(event)) {
  const body = JSON.stringify({ hook_event_name: event });
  const req = http.request({ host: '127.0.0.1', port: Number(process.env.PIGEON_PORT) || 47321, path: '/ev', method: 'POST',
    timeout: 1000, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, res => res.resume());
  req.on('timeout', () => req.destroy());
  req.on('error', () => {});
  req.end(body);
}
