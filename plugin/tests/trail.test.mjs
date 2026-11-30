// 过程：各家的输出整理成一步步（读了什么、跑了什么、改了哪些文件、说了什么）
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyCliSteps, dshSteps, codexSteps, runSteps, bareCmd } from '../scripts/lib/trail.mjs';

test('Antigravity 命令行：一段段送来的话拼成一步，工具出错带说明', () => {
  const id = 'c1', up = o => ({ event: 'step_update', step_update: { conversation_id: id, ...o } });
  const steps = agyCliSteps([
    up({ step_index: 0, state: 'DONE', step_type: 'user_input' }),
    up({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '我先' }),
    up({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '看一下目录。' }),
    up({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n' }),
    up({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' } } }),
    up({ step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' }, error: { message: 'user denied permission' } } }),
    up({ step_index: 3, state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file', tool_info: { name: 'view_file', parameters: { AbsolutePath: '/a/b/c/d.txt' } } }),
  ]);
  assert.deepEqual(steps.map(s => [s.k, s.text, s.s]), [['say', '我先看一下目录。', 'ok'], ['tool', '跑命令 ls -la', 'err'], ['tool', '读 c/d.txt', 'run']]);
  assert.equal(steps[1].out, 'user denied permission');
});

test('DSH：工具调用和结果配上，话按一步一段', () => {
  const steps = dshSteps([
    { type: 'session', sessionId: 's' },
    { type: 'tool_call', callId: 'a', tool: 'bash', input: { command: 'npm test' } },
    { type: 'tool_result', callId: 'a', status: 'error', result: '2 failed' },
    { type: 'text', text: '有两个测试' }, { type: 'text', text: '有两个测试没过。' },
    { type: 'status', phase: 'step_start' },
    { type: 'text', text: '改好了。' },
  ]);
  assert.deepEqual(steps.map(s => [s.k, s.text, s.s]), [['tool', '跑命令 npm test', 'err'], ['say', '有两个测试没过。', 'ok'], ['say', '改好了。', 'ok']]);
  assert.equal(steps[0].out, '2 failed');
});

test('Codex 对话记录：只看带编号的那一轮，到这一轮结束；wait 不算一步', () => {
  const ri = payload => ({ type: 'response_item', payload }), em = payload => ({ type: 'event_msg', payload });
  const ev = [
    ri({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '上一轮的话' }] }),
    ri({ type: 'function_call', name: 'exec_command', call_id: 'x0', arguments: '{"cmd":"echo old"}' }),
    em({ type: 'task_complete' }),
    ri({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我看看\n（Pigeon 编号 b-1234567890）' }] }),
    ri({ type: 'reasoning', summary: [{ type: 'summary_text', text: '先看目录' }] }),
    ri({ type: 'function_call', name: 'exec_command', call_id: 'x1', arguments: JSON.stringify({ cmd: "/bin/zsh -lc 'ls src'" }) }),
    ri({ type: 'function_call_output', call_id: 'x1', output: 'Process exited with code 0\nOutput:\na.js' }),
    ri({ type: 'custom_tool_call', name: 'exec', call_id: 'x2', input: 'await tools.exec_command({cmd:"npm test",max_output_tokens:100})' }),
    ri({ type: 'custom_tool_call_output', call_id: 'x2', output: 'Process exited with code 1\nOutput:\n1 failed' }),
    ri({ type: 'function_call', name: 'wait', call_id: 'x3', arguments: '{"cell_id":"1"}' }),
    ri({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'x4', input: '*** Begin Patch\n*** Update File: /r/src/a.js\n@@\n*** End Patch' }),
    ri({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '改好了' }] }),
    ri({ type: 'function_call', name: 'exec_command', call_id: 'x5', arguments: '{"cmd":"git diff"}' }),
    em({ type: 'task_complete' }),
    ri({ type: 'function_call', name: 'exec_command', call_id: 'x6', arguments: '{"cmd":"echo later"}' }),
  ];
  const r = codexSteps(ev, 'b-1234567890');
  assert.ok(r.found);
  assert.deepEqual(r.steps.map(s => [s.k, s.text, s.s]), [
    ['think', '先看目录', 'ok'], ['tool', '跑命令 ls src', 'ok'], ['tool', '跑命令 npm test', 'err'],
    ['tool', '改文件 src/a.js', 'ok'], ['say', '改好了', 'ok'], ['tool', '跑命令 git diff', 'ok']], '这一轮结束了，没等到输出的也算做完');
  assert.equal(r.steps[2].out, '1 failed');
  assert.equal(codexSteps(ev, 'b-0000000000').found, false);
});

test('pigeon run 的输出：命令、改文件、话', () => {
  const steps = runSteps([
    { type: 'thread.started', thread_id: 't' },
    { type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: '我先读一下' } },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'rg foo'", status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'rg foo'", exit_code: 1, aggregated_output: 'no match' } },
    { type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: '/r/a/b.ts', kind: 'update' }] } },
    { type: 'item.started', item: { id: 'i3', type: 'command_execution', command: 'npm test' } },
  ]);
  assert.deepEqual(steps.map(s => [s.k, s.text, s.s]), [['say', '我先读一下', 'ok'], ['tool', '跑命令 rg foo', 'err'], ['tool', '改文件 a/b.ts', 'ok'], ['tool', '跑命令 npm test', 'run']]);
  assert.equal(bareCmd("/bin/bash -lc 'echo hi'"), 'echo hi');
  assert.equal(bareCmd('cd /Users/x/Code/p && sed -n 1,20p a.js'), 'sed -n 1,20p a.js');
  assert.equal(bareCmd('cd "/a b" && ls'), 'ls');
});

import { trailOf } from '../scripts/lib/trail.mjs';
test('复审补的：DSH 非零退出算出错；结束了还挂着的步收尾；新版 exec 的反引号命令；没过程时按状态说', () => {
  const d = dshSteps([
    { type: 'tool_call', callId: 'a', tool: 'bash', input: { command: 'cd /r && npm test' } },
    { type: 'tool_result', callId: 'a', status: 'completed', result: '1 failed\n[exit code: 1]' },
    { type: 'tool_call', callId: 'b', tool: 'web_search', input: { queries: ['pigeon', 'notch'] } },
  ]);
  assert.deepEqual(d.map(s => [s.text, s.s]), [['跑命令 npm test', 'err'], ['搜网页 pigeon；notch', 'run']]);
  const ri = payload => ({ type: 'response_item', payload });
  const c = codexSteps([ri({ type: 'message', role: 'user', content: [{ text: 'x b-1111111111' }] }),
    ri({ type: 'custom_tool_call', name: 'exec', call_id: 'e', input: 'const r = await tools.exec_command({cmd:`rg -n "foo" src`})' })], 'b-1111111111');
  assert.equal(c.steps[0].text, '跑命令 rg -n "foo" src');
  assert.equal(runSteps([{ type: 'item.started', item: { id: 'i', type: 'command_execution', command: 'sleep 9' } }, { type: 'turn.failed' }])[0].s, 'err');
  const n = s => trailOf({ band: 'b-none000000', state: s, track: { method: 'dsh' }, to: {} }).note;
  assert.equal(n('queued'), '在排队，还没开始');
  assert.equal(n('refused'), '没发出去，没有过程');
  assert.match(n('home'), /没有记下过程/);
  assert.equal(n('delivered'), '刚开始，还没有输出');
});

import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, pigeon } from './helpers.mjs';
test('pigeon trail --json：过程很长（超过管道一次装得下的 64 KB）也整行输出', async () => {
  const e = makeEnv();
  try {
    const band = 'b-abcdef1234';
    fs.mkdirSync(path.join(e.pigeonHome, 'trails'), { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band, state: 'home', from: { loft: 'local', agent: 'claude' }, to: { loft: 'local', agent: 'deepseek', session: 's' }, track: { method: 'dsh' }, created: Date.now() }] }));
    const lines = [];
    for (let i = 0; i < 200; i++) lines.push(JSON.stringify({ type: 'tool_call', callId: 'c' + i, tool: 'bash', input: { command: 'echo ' + 'x'.repeat(150) + i } }), JSON.stringify({ type: 'text', text: 'y'.repeat(400) }), JSON.stringify({ type: 'status', phase: 'step_start' }));
    fs.writeFileSync(path.join(e.pigeonHome, 'trails', band + '.jsonl'), lines.join('\n') + '\n');
    const r = await pigeon(['trail', band, '--json'], e.env);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.length > 65536);
    const j = JSON.parse(r.stdout.trim());
    assert.equal(j.total, 400);
    assert.ok(j.steps.every(s => s.s !== 'run'), '已经交回了，挂着的步都收尾');
  } finally { e.cleanup(); }
});
