// 过程：接活的 agent 一步步在做什么（读了什么、跑了什么命令、改了哪些文件、说了什么）。
// 它们都在命令行里跑，人看不到；应用的频道里按这里整理出来的一步步画出来。
//
// 从哪读：
//   - DeepSeek Harness、Antigravity 命令行（agy）：看护进程把它们的输出原样另存一份（trails/<编号>.jsonl），这里再整理
//   - 本机 Codex（排队发给已有对话、新开的对话）：Codex 自己的对话记录（rollout），从带着编号的那一轮开始
//   - pigeon run 交给 Codex 的：runs/<id>.jsonl（codex exec --json 的输出）
//   - 经 Antigravity 应用、经中继站到别的电脑的：读不到过程，只有进度
//
// 一步：{ k: 'say' 说的话 | 'think' 想的（摘要）| 'tool' 动手, text, s: 'run' 在做 | 'ok' | 'err', out?（出错时的一小段说明） }
import fs from 'node:fs';
import path from 'node:path';
import { pigeonDir, runsDir, waitIfStorageMovingSync, ensureDataDir } from './common.mjs';
import { keepDays } from './journal.mjs';
import { AGY_TOOL } from './agents.mjs';
import { readFrom, findRollout, parseLines } from './rollout.mjs';
import { getThread } from './codex-state.mjs';
import { t as tr } from './i18n.mjs';
import { maskSecrets } from './secrets.mjs';

import type { DiskNote, NoteState } from './journal.mjs';
import type { RolloutEvent } from './rollout.mjs';

type StepState = 'ok' | 'err' | 'run';
export type TrailStep = { k: 'tool' | 'say' | 'think'; s: StepState; text: string; out?: string };
type StepPatch = Partial<TrailStep> & Pick<TrailStep, 's'>;
export type Trail = { source: 'relay' | 'ssh' | 'claude-code' | 'acp' | 'mmx' | 'dsh' | 'agycli' | 'agy' | 'codex' | 'run';
  steps: TrailStep[]; total: number; note?: string };
type ToolArgs = Record<string, unknown>;
type TrailEvent = RolloutEvent & {
  payload?: { name?: string; summary?: { text?: string }[]; arguments?: string | ToolArgs; input?: string | ToolArgs;
    call_id?: string; output?: string | { content?: unknown } };
  event?: string;
  step_update?: { step_index?: number; state?: string; step_type?: string; text_delta?: string; tool_name?: string;
    tool_info?: { name?: string; parameters?: ToolArgs; error?: { message?: string } } };
  tool?: string; callId?: string; input?: ToolArgs; status?: string; result?: unknown; error?: unknown; message?: unknown; text?: unknown; phase?: string;
  item?: { id?: string; type?: string; text?: unknown; exit_code?: number; command?: unknown; aggregated_output?: unknown;
    changes?: { path?: string }[]; status?: string; arguments?: ToolArgs; server?: string; tool?: string; error?: { message?: string }; query?: unknown };
};

export const trailsDir = () => path.join(pigeonDir(), 'trails');
const TEE_MAX = 4 * 1024 * 1024; // 一件最多另存 4 MB，再多的不存了（回信另有一份）
const TEXT_MAX = 1600;
const OUT_MAX = 300;
const KEEP = 300; // 最多给最后这么多步

const clip = (s: unknown, n: number) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const line1 = (s: unknown, n: number) => clip(String(s ?? '').replace(/\s+/g, ' ').trim(), n);
const short2: (p: unknown) => string = p => String(p || '').split('/').filter(Boolean).slice(-2).join('/');

/* ---------- 看护进程另存输出 ---------- */
// skip：哪些行不用存（agy 开头那行带着全部工具列表，很长又没用）
export function trailTee(band: string, { skip = () => false }: { skip?: (line: string) => boolean } = {}) {
  let bytes = 0, fd: number | null = null, off = false;
  const open = () => {
    if (fd != null || off) return;
    try {
      waitIfStorageMovingSync();
      const dir = path.join(ensureDataDir(pigeonDir()), 'trails');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fd = fs.openSync(path.join(dir, band + '.jsonl'), 'a', 0o600);
      bytes = fs.fstatSync(fd).size;
    } catch (e) {
      off = true;
      process.stderr.write(`Pigeon 保存过程记录失败（${band}）：${(e as Error)?.message || e}\n`);
    }
  };
  return {
    line(l: string) {
      if (off || bytes >= TEE_MAX || !l.trim() || skip(l)) return;
      l = maskSecrets(l).text; // 报错和命令输出里可能带着密钥
      // 按实际写入的 UTF-8 字节计入换行。放不下就跳过整行，不能截坏 JSON。
      const size = Buffer.byteLength(l) + 1;
      if (size > TEE_MAX) return;
      open(); if (off || fd == null || bytes + size > TEE_MAX) return;
      try { fs.writeFileSync(fd, l + '\n'); bytes += size; } catch (e) {
        off = true;
        process.stderr.write(`Pigeon 写入过程记录失败（${band}）：${(e as Error)?.message || e}\n`);
      }
    },
    close() { if (fd != null) { try { fs.closeSync(fd); } catch {} fd = null; } },
  };
}
export const readTee: (band: string) => TrailEvent[] | null = band => { try { return parseLines(fs.readFileSync(path.join(trailsDir(), band + '.jsonl'), 'utf8')); } catch { return null; } };

// 按 key 更新或追加一步，保持先后
function steps() {
  const list: StepPatch[] = [], at = new Map<string | number, number>();
  return {
    put(key: string | number | null | undefined, step: StepPatch) {
      if (key != null && at.has(key)) { Object.assign(list[at.get(key)!], step); return list[at.get(key)!]; }
      list.push(step); if (key != null) at.set(key, list.length - 1); return step;
    },
    last: () => list[list.length - 1],
    list,
  };
}
// 以前存下的过程没打过码，读的时候再过一遍。先打码再截断，免得截掉一半认不出来
const done: (list: StepPatch[]) => TrailStep[] = list => list.map(s => ({ ...s, text: clip(maskSecrets(s.text).text, TEXT_MAX), ...(s.out ? { out: clip(maskSecrets(s.out).text, OUT_MAX) } : {}) })).filter(s => s.text.trim()) as TrailStep[];

/* ---------- Antigravity 命令行 ---------- */
// step_update：同一个 step_index 的话一段段送来（text_delta），拼成一步；工具一步有 ACTIVE → DONE / ERROR
const agyTarget: (arg: ToolArgs) => unknown = arg => (arg.CommandLine && noCd(arg.CommandLine)) || short2(arg.Path || arg.AbsolutePath || arg.TargetFile || arg.DirectoryPath) || arg.Query || arg.Url || arg.SearchPath || '';
export function agyCliSteps(events?: TrailEvent[] | null) {
  const S = steps();
  for (const e of events || []) {
    const p = e && e.event === 'step_update' && e.step_update;
    if (!p) continue;
    const key = p.step_index, st = p.state === 'ERROR' ? 'err' : p.state === 'DONE' ? 'ok' : 'run';
    if (p.step_type === 'agent_response' || p.step_type === 'planner_response') {
      const cur = S.put(key, { k: 'say', s: st });
      cur.text = (cur.text || '') + (p.text_delta || '');
    } else if (p.step_type === 'tool') {
      const info = p.tool_info || {}, name = p.tool_name || info.name || '', arg = info.parameters || {};
      const err = info.error ? (info.error.message || String(info.error)) : '';
      S.put(key, { k: 'tool', text: `${AGY_TOOL[name] || name} ${line1(agyTarget(arg), 160)}`.trim(), s: st, ...(err ? { out: line1(err, OUT_MAX) } : {}) });
    }
  }
  S.list.forEach(s => { if (s.k === 'say') s.text = s.text!.trim(); });
  return done(S.list);
}

/* ---------- DeepSeek Harness ---------- */
const DSH_TOOL: Record<string, string> = { read: '读', read_image: '看图', write: '写', edit: '改', multiedit: '改', apply_patch: '改文件', bash: '跑命令', grep: '搜', glob: '找文件', list: '看目录', ls: '看目录',
  web_fetch: '读网页', webfetch: '读网页', web_search: '搜网页', websearch: '搜网页', todo_write: '记待办', todowrite: '记待办' };
const dshTarget: (i: ToolArgs) => unknown = i => (i.command && noCd(i.command)) || short2(i.file_path || i.filePath || i.path) || i.pattern || i.url || i.query
  || (Array.isArray(i.queries) ? i.queries.join('；') : '') || (i.patch || i.input ? patchFiles(i.patch || i.input).join('、') : '') || '';
// bash 非零退出也算 completed，退出码写在结果里
const dshExit: (r: unknown) => number = r => { const m = String(r || '').match(/\[exit code:\s*(-?\d+)\]/); return m ? Number(m[1]) : 0; };
export function dshSteps(events?: TrailEvent[] | null) {
  const S = steps();
  let lastSay: StepPatch | null = null;
  for (const e of events || []) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'tool_call') {
      const n = String(e.tool || '');
      S.put('c' + e.callId, { k: 'tool', text: `${DSH_TOOL[n.toLowerCase()] || n} ${line1(dshTarget(e.input || {}), 160)}`.trim(), s: 'run' });
      lastSay = null;
    } else if (e.type === 'tool_result') {
      const ok = (!e.status || e.status === 'completed') && !dshExit(e.result);
      S.put('c' + e.callId, { s: ok ? 'ok' : 'err', ...(ok ? {} : { out: line1(e.result || e.error || e.status, OUT_MAX) }) });
    } else if (e.type === 'text' && e.text) {
      // 有的版本一段段送、有的送到目前为止的全文：新的一段以上一段开头就是全文，换掉；不然接着上一段说的
      const t = String(e.text);
      if (lastSay && t.startsWith(lastSay.text!)) lastSay.text = t;
      else if (lastSay) lastSay.text += t;
      else lastSay = S.put(null, { k: 'say', text: t, s: 'ok' });
    } else if ((e.type === 'thinking' || e.type === 'reasoning') && e.text) {
      S.put(null, { k: 'think', text: String(e.text), s: 'ok' }); lastSay = null;
    } else if (e.type === 'status' && e.phase === 'step_start') {
      lastSay = null;
    } else if (e.type === 'error') {
      S.put(null, { k: 'say', text: String((e as Error).message || e.error || '出错了'), s: 'err' });
    }
  }
  return done(S.list);
}

/* ---------- Codex：对话记录 ---------- */
const textOf: (c: unknown) => string = c => (Array.isArray(c) ? c.map(x => (x && (x.text ?? '')) || '').join('') : String(c || ''));
// /bin/zsh -lc 'xxx' 只留 xxx
// 开头的 cd <目录> && 也去掉（目录就是它干活的地方，写出来只占地方）
export const bareCmd: (c: unknown) => string = c => { const s = Array.isArray(c) ? c.join(' ') : String(c || ''); const m = s.match(/^\S*(?:zsh|bash|sh)\s+-l?c\s+(['"])([\s\S]*)\1$/); return noCd(m ? m[2] : s); };
const noCd: (s: unknown) => string = s => String(s).replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, '');
const patchFiles: (input: unknown) => string[] = input => [...String(input || '').matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(m => short2(m[1].trim()));
// 新版 Codex 的 exec 是一段 JS，里面调 tools.exec_command({cmd:"…"})，可能一次好几条：挑出命令，写第一条和一共几条
const jsStrings = (code: unknown, key: string): string[] => [...String(code).matchAll(new RegExp(key + '\\s*:\\s*(["\'`])((?:(?!\\1)[^\\\\]|\\\\.)*)\\1', 'g'))]
  .map(m => m[1] === '"' ? (() => { try { return JSON.parse(`"${m[2]}"`); } catch { return m[2]; } })() : m[2].replace(/\\(.)/g, '$1'));
function codexExecJs(code: unknown) {
  const files = patchFiles(code);
  if (files.length) return `改文件 ${files.join('、')}`;
  let cmds = jsStrings(code, 'cmd');
  const arr = String(code).match(/cmds\s*=\s*\[([\s\S]*?)\]\s*[;,\n]/);
  if (!cmds.length && arr) cmds = [...arr[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => { try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; } });
  if (cmds.length) return `跑命令 ${line1(cmds[0], 140)}${cmds.length > 1 ? `（一共 ${cmds.length} 条）` : ''}`;
  return `跑代码 ${line1(String(code).split('\n')[0], 120)}`;
}
// 返回 null 的不算一步（比如 wait 只是等上一条命令的输出）
function codexTool(name?: string, args?: string | ToolArgs) {
  let a: ToolArgs = {}; try { a = typeof args === 'string' ? JSON.parse(args) : args || {}; } catch {}
  if (name === 'wait' || name === 'write_stdin') return null;
  if (name === 'exec_command' || name === 'shell' || name === 'local_shell') return `跑命令 ${line1(bareCmd(a.cmd || a.command), 160)}`;
  if (name === 'apply_patch') return `改文件 ${patchFiles(typeof args === 'string' ? args : a.input).join('、')}`;
  if (name === 'exec') return codexExecJs(typeof args === 'string' && !a.code ? args : a.code || args);
  if (name === 'view_image') return `看图 ${short2(a.path)}`;
  if (name === 'js') return `浏览器 ${line1(a.title || String(a.code || '').split('\n')[0], 100)}`;
  if (name === 'update_plan') return '更新计划';
  return `${name}${a.title ? ' ' + line1(a.title, 80) : ''}`;
}
// 输出里的退出码：不是 0 就算出错
const failed: (out: unknown) => boolean = out => { const m = String(out || '').match(/(?:Process exited with code|Exit code:)\s*(-?\d+)/); return m ? m[1] !== '0' : false; };
// 只看带着编号的那一轮：从那条用户消息开始，到这一轮结束为止
export function codexSteps(events: TrailEvent[], band: string) {
  const S = steps(), skip = new Set();
  let on = false, over = false;
  for (const ev of events || []) {
    const p = ev && ev.payload;
    if (!p || typeof p !== 'object') continue;
    const isUser = (ev.type === 'response_item' && p.type === 'message' && p.role === 'user') || p.type === 'user_message';
    if (!on) { if (isUser && textOf(p.content ?? p.message).includes(band)) on = true; continue; }
    if (p.type === 'task_complete' || p.type === 'turn_aborted') { over = true; break; }
    if (ev.type !== 'response_item') continue;
    if (p.type === 'reasoning') {
      const t = (p.summary || []).map(x => x.text || '').join('\n').trim();
      if (t) S.put(null, { k: 'think', text: t, s: 'ok' });
    } else if (p.type === 'message' && p.role === 'assistant') {
      const t = textOf(p.content).trim();
      if (t) S.put(null, { k: 'say', text: t, s: 'ok' });
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const text = codexTool(p.name, p.arguments ?? p.input);
      if (text) S.put(p.call_id || null, { k: 'tool', text, s: 'run' });
      else skip.add(p.call_id);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      if (skip.has(p.call_id)) continue;
      const out = typeof p.output === 'string' ? p.output : textOf(p.output?.content ?? p.output);
      const bad = failed(out);
      S.put(p.call_id || null, { s: bad ? 'err' : 'ok', ...(bad ? { out: line1(out.split(/Output:\s*/).pop(), OUT_MAX) } : {}) });
    }
  }
  if (over) S.list.forEach(s => { if (s.s === 'run') s.s = 'ok'; });
  return { found: on, steps: done(S.list) };
}

/* ---------- pigeon run：codex exec --json ---------- */
export function runSteps(events: TrailEvent[]) {
  const S = steps();
  let end: '' | 'ok' | 'err' = '';
  for (const e of events || []) {
    if (e && (e.type === 'turn.completed' || e.type === 'turn.failed')) end = e.type === 'turn.completed' ? 'ok' : 'err';
    const it = e && e.item;
    if (!it || !/^item\./.test(e.type!)) continue;
    const fin = e.type === 'item.completed', key = it.id;
    if (it.type === 'agent_message' && fin) S.put(key, { k: 'say', text: String(it.text || '').trim(), s: 'ok' });
    else if (it.type === 'reasoning' && fin) S.put(key, { k: 'think', text: String(it.text || '').trim(), s: 'ok' });
    else if (it.type === 'command_execution') {
      const bad = fin && it.exit_code != null && it.exit_code !== 0;
      S.put(key, { k: 'tool', text: `跑命令 ${line1(bareCmd(it.command), 160)}`, s: !fin ? 'run' : bad ? 'err' : 'ok', ...(bad ? { out: line1(it.aggregated_output, OUT_MAX) } : {}) });
    } else if (it.type === 'file_change') {
      S.put(key, { k: 'tool', text: `改文件 ${(it.changes || []).map(c => short2(c.path)).join('、')}`, s: fin ? (it.status === 'failed' ? 'err' : 'ok') : 'run' });
    } else if (it.type === 'mcp_tool_call') {
      const title = it.arguments && it.arguments.title;
      S.put(key, { k: 'tool', text: `${it.server ? it.server + ' · ' : ''}${it.tool || ''}${title ? ' ' + line1(title, 80) : ''}`, s: !fin ? 'run' : it.error ? 'err' : 'ok', ...(it.error ? { out: line1(it.error.message || it.error, OUT_MAX) } : {}) });
    } else if (it.type === 'web_search') {
      S.put(key, { k: 'tool', text: `搜网页 ${line1(it.query, 120)}`, s: fin ? 'ok' : 'run' });
    }
  }
  return done(settle(S.list, end));
}
// 已经结束了，还挂着“在做”的那几步：正常结束算做完，被停下、出错算没做完
function settle<T extends StepPatch>(list: T[], end: '' | 'ok' | 'err') {
  if (end) list.forEach(s => { if (s.s === 'run') s.s = end; });
  return list;
}

/* ---------- 合起来 ---------- */
const tail: (list: TrailStep[]) => Pick<Trail, "steps" | "total"> = list => ({ steps: list.slice(-KEEP), total: list.length });
// 一件任务的过程。返回 { source, steps, total, note? }：source 说是从哪读的；读不到过程时 note 说为什么
const ENDED: Partial<Record<NoteState, 'ok' | 'err'>> = { home: 'ok', lost: 'err', refused: 'err', stopped: 'err', failed: 'err' };
// 还没输出过程时说什么：还没发出去的、在排队的、刚起来的、已经结束却没有记录的（多半是记录过程以前派的）
const noTrailYet: (note: DiskNote) => string = note => note.state === 'asking' ? tr('cli.trail.ask')
  : note.state === 'refused' ? tr('cli.trail.refused')
  : note.state === 'queued' ? tr('cli.trail.queue')
  : ENDED[note.state!] ? tr('cli.trail.none') : tr('cli.trail.start');
export function trailOf(note: DiskNote): Trail {
  const t = note.track || {}, m = t.method || '', end = ENDED[note.state!] || '';
  if (note.via === 'relay' || note.via === 'ssh') return { source: note.via, steps: [], total: 0, note: tr('cli.trail.remote') };
  if (note.to?.agent === 'claude') return { source: 'claude-code', steps: [], total: 0, note: tr('cli.claude.trail') };
  if (m === 'acp') return { source: 'acp', steps: [], total: 0, note: tr('cli.acp.trail') };
  if (note.to?.agent === 'minimax') return { source: 'mmx', steps: [], total: 0, note: tr('cli.trail.mmx') };
  if (m === 'dsh' || m === 'agycli') {
    const ev = readTee(note.band!);
    if (!ev) return { source: m, steps: [], total: 0, note: noTrailYet(note) };
    return { source: m, ...tail(settle(m === 'dsh' ? dshSteps(ev) : agyCliSteps(ev), end)) };
  }
  if (m === 'agy') return { source: m, steps: [], total: 0, note: tr('cli.trail.agy') };
  if (!note.to || !note.to.session) return { source: 'codex', steps: [], total: 0, note: noTrailYet(note) };
  const file = t.rollout || (getThread(note.to.session) || {} as { rollout?: string }).rollout || findRollout(note.to.session);
  const r = file ? readFrom(file, t.offset || 0) : null;
  if (!r) return { source: 'codex', steps: [], total: 0, note: end ? tr('cli.trail.missing') : tr('cli.trail.live') };
  const c = codexSteps(r.lines, note.band!);
  return { source: 'codex', ...tail(settle(c.steps, end)), ...(c.found ? {} : { note: end ? tr('cli.trail.noTurn') : tr('cli.trail.pending') }) };
}
export function runTrailOf(id: string): Trail {
  let text = '';
  try { text = fs.readFileSync(path.join(runsDir(), id + '.jsonl'), 'utf8'); } catch { return { source: 'run', steps: [], total: 0, note: tr('cli.trail.noOutput', { days: keepDays() }) }; }
  return { source: 'run', ...tail(runSteps(parseLines(text))) };
}
