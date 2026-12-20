import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { acpPrompt, probeAcp } from '../scripts/lib/acp.mjs';
import { groupAlive, killGroup } from '../scripts/lib/proc.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url));
const text = '第一行\n第二行 "你好"';
const literal = '参数 $HOME ; *';
const sessionId = 'session-甲';

function fake(t, mode) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon acp-')));
  const file = path.join(cwd, 'requests.jsonl');
  // 探测线程可能刚创建文件或尚未写完一行。只消费带换行的完整记录。
  const log = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0,-1).map(s => JSON.parse(s)) : [];
  const options = { command: process.execPath, args: [fixture, mode, literal], cwd,
    env: { HOME: cwd, TMPDIR: cwd, FAKE_ACP_LOG: file }, timeoutMs: 4000, text };
  t.after(async () => {
    const pid = log()[0]?.pid;
    if (pid && groupAlive(pid)) await killGroup(pid, { graceMs: 100 });
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  return { options, log };
}

const safe = code => e => {
  assert.ok(e instanceof Error);
  assert.equal(e.code, code);
  assert.match(e.message, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(e.stack + JSON.stringify(e), /fake-secret|勿外传|第一行|第二行/);
  return true;
};

test('ACP 只探测 initialize，返回版本和加载声明，不带回对端元数据或发起登录', async t => {
  const { options, log } = fake(t, 'stream');
  let ready = false;
  assert.deepEqual(await probeAcp({ ...options, onReady: () => { ready = true; } }),
    { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  assert.equal(ready, false);
  const [child, ...sent] = log();
  assert.equal(groupAlive(child.pid), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'initialize');
  assert.equal(sent[0].params.protocolVersion, 1);
  assert.deepEqual(sent[0].params.clientCapabilities, {});
  assert.doesNotMatch(JSON.stringify(sent), /第一行/);
});

test('ACP 未声明、明确关闭、仅声明无回放恢复均不能推断支持加载，错误类型拒绝握手', async t => {
  for (const mode of ['minimal', 'probe', 'resumeOnly']) {
    const { options, log } = fake(t, mode);
    assert.deepEqual(await probeAcp(options), { protocolVersion: 1, agentCapabilities: { loadSession: false } });
    assert.deepEqual(log().slice(1).map(m => m.method), ['initialize']);
  }
  await assert.rejects(probeAcp(fake(t, 'badLoad').options), safe('capabilities'));
});

test('ACP 自测期间拒绝反向权限请求，不开启会话', async t => {
  const { options, log } = fake(t, 'probePermission');
  await probeAcp(options);
  const [, init, ...replies] = log();
  assert.equal(init.method, 'initialize');
  assert.deepEqual(replies, [{ jsonrpc: '2.0', id: init.id, result: { outcome: { outcome: 'cancelled' } } }]);
});

test('ACP 同步交给看护进程，参数原样传递，只拼接当前对话的公开文本', async t => {
  const { options, log } = fake(t, 'stream');
  let child;
  const progress = [], ready = [];
  const promise = acpPrompt({ ...options, onSpawn: c => { child = c; }, onUpdate: s => progress.push(s),
    onReady: (...args) => ready.push({ args, methods: log().slice(1).map(m => m.method) }) });
  assert.ok(child?.pid && groupAlive(child.pid));
  assert.equal(child.stderr, null);
  assert.deepEqual(await promise, { answer: '你好，世界\n  🕊️', sessionId });
  assert.deepEqual(ready, [{ args: [], methods: ['initialize', 'session/new'] }]);
  assert.equal(groupAlive(child.pid), false);
  const [start, init, open, prompt, ...extra] = log();
  assert.deepEqual(start, { pid: child.pid, home: options.cwd, cwd: options.cwd, args: [literal] });
  assert.deepEqual([init, open, prompt].map(m => m.method), ['initialize', 'session/new', 'session/prompt']);
  assert.ok([init, open, prompt].every(m => m.jsonrpc === '2.0' && m.id != null));
  assert.equal(new Set([init.id, open.id, prompt.id]).size, 3);
  assert.deepEqual(open.params, { cwd: options.cwd, mcpServers: [] });
  assert.deepEqual(prompt.params, { sessionId, prompt: [{ type: 'text', text }] });
  assert.deepEqual(extra, []);
  assert.deepEqual(progress, ['正在连接 ACP 服务', '正在新建对话', '正在等待回复', '正在思考', '正在使用工具', '正在接收回复']);
});

test('ACP 请求编号可以双向重叠，拒绝权限且不提供读写、终端等能力', async t => {
  const { options, log } = fake(t, 'ask');
  const progress = [];
  assert.deepEqual(await acpPrompt({ ...options, onUpdate: s => progress.push(s) }), { answer: '未授权', sessionId });
  const [, , , prompt, ...replies] = log();
  assert.equal(replies.length, 7);
  assert.equal(replies[0].id, prompt.id);
  assert.deepEqual(replies[0].result, { outcome: { outcome: 'selected', optionId: 'no' } });
  assert.deepEqual(replies.slice(1, 3).map(r => r.id), [0, 'ambiguous']);
  for (const r of replies.slice(1, 3)) assert.deepEqual(r.result, { outcome: { outcome: 'cancelled' } });
  assert.deepEqual(replies.slice(3).map(r => r.id), ['read', 'write', 'run', 'other']);
  for (const r of replies.slice(3)) assert.equal(r.error.code, -32601);
  assert.ok(progress.includes('已拒绝权限请求'));
  assert.doesNotMatch(JSON.stringify({ progress, replies }), /fake-secret/);
});

test('ACP 允许省略默认能力', async t => {
  assert.deepEqual(await acpPrompt(fake(t, 'minimal').options), { sessionId, answer: '片段' });
});

test('ACP 合并后才给分片中的密钥打码', async t => {
  assert.deepEqual(await acpPrompt(fake(t, 'key').options), { sessionId, answer: '测试 ‹API key 已打码›' });
});

for (const cancel of [true, false]) {
  test(`ACP onReady 同步${cancel ? '取消' : '抛错'}时不写正文，不泄露原因`, async t => {
    const { options, log } = fake(t, 'stream');
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(acpPrompt({ ...options, signal: controller.signal, onReady() {
      calls++;
      if (cancel) controller.abort('fake-secret');
      else throw new Error('fake-secret');
    } }), safe(cancel ? 'cancelled' : 'failed'));
    assert.equal(calls, 1);
    assert.deepEqual(log().slice(1).map(m => m.method), ['initialize', 'session/new']);
    assert.equal(groupAlive(log()[0].pid), false);
  });
}

for (const [mode, code] of Object.entries({
  version: 'capabilities', caps: 'capabilities', unsupported: 'capabilities', auth: 'auth', failed: 'failed',
  cancelRpc: 'cancelled', invalid: 'protocol', utf8: 'protocol', both: 'protocol', envelope: 'protocol',
  trailing: 'protocol', disconnect: 'closed',
  session: 'protocol', badText: 'protocol', line: 'too_large', total: 'too_large', empty: 'empty',
  'stop-max_tokens': 'max_tokens', 'stop-max_turn_requests': 'max_turn_requests', 'stop-cancelled': 'cancelled',
  'stop-refusal': 'refusal', 'stop-fake-secret': 'protocol',
})) {
  test(`ACP ${mode} 安全失败，不把半截回复当成完成`, async t => {
    const { options, log } = fake(t, mode);
    let calls = 0;
    await assert.rejects(acpPrompt({ ...options, onReady: () => { calls++; } }), safe(code));
    const [child, ...sent] = log();
    assert.equal(groupAlive(child.pid), false);
    assert.equal(calls, sent.some(m => m.method === 'session/prompt') ? 1 : 0);
    if (code === 'capabilities' || code === 'auth' || mode === 'session' || mode === 'trailing') {
      assert.ok(sent.every(m => ['initialize', 'session/new'].includes(m.method)));
    }
  });
}

test('ACP 启动失败、缺少正文和预取消都不发送', async t => {
  const { options, log } = fake(t, 'stream');
  await assert.rejects(acpPrompt({ ...options, command: path.join(options.cwd, 'fake-secret') }), safe('start'));
  await assert.rejects(acpPrompt({ ...options, args: ['\0fake-secret'] }), safe('start'));
  await assert.rejects(acpPrompt({ ...options, text: '  ' }), safe('text'));
  await assert.rejects(acpPrompt({ ...options, signal: AbortSignal.abort('fake-secret') }), safe('cancelled'));
  assert.deepEqual(log(), []);
});

test('ACP 看护回调失败，清理已启动的进程且不转发异常', async t => {
  const { options } = fake(t, 'stream');
  let pid;
  await assert.rejects(acpPrompt({ ...options, onSpawn(child) {
    pid = child.pid;
    throw new Error('fake-secret');
  } }), safe('failed'));
  assert.ok(pid);
  assert.equal(groupAlive(pid), false);
});

test('ACP 初始化完成后同步取消，不开新对话或报告送达', async t => {
  const { options, log } = fake(t, 'stream');
  const controller = new AbortController();
  let ready = false;
  await assert.rejects(acpPrompt({ ...options, signal: controller.signal,
    onUpdate(s) { if (s === '正在新建对话') controller.abort('fake-secret'); },
    onReady() { ready = true; },
  }), safe('cancelled'));
  assert.equal(ready, false);
  assert.deepEqual(log().slice(1).map(m => m.method), ['initialize']);
});

test('ACP 探测中止，释放监听并关闭子进程', async t => {
  const { options, log } = fake(t, 'silent');
  const controller = new AbortController();
  const checking = assert.rejects(probeAcp({ ...options, signal: controller.signal }), safe('cancelled'));
  for (let i = 0; i < 100 && log().length < 2; i++) await wait(10);
  controller.abort('fake-secret');
  await checking;
  assert.deepEqual(log().slice(1).map(m => m.method), ['initialize']);
  assert.equal(groupAlive(log()[0].pid), false);
});

test('ACP 探测超时也会收尾', async t => {
  const { options, log } = fake(t, 'silent');
  await assert.rejects(probeAcp({ ...options, timeoutMs: 500 }), safe('timeout'));
  const [child, ...sent] = log();
  assert.equal(groupAlive(child.pid), false);
  assert.deepEqual(sent.map(m => m.method), ['initialize']);
});

for (const mode of ['abort', 'timeout', 'orphan']) {
  test(`ACP ${mode} 清理整个进程组，不被孙进程持有的管道拖住`, async t => {
    const { options, log } = fake(t, mode === 'orphan' ? 'orphan' : 'hang');
    const controller = new AbortController();
    await assert.rejects(acpPrompt({ ...options, signal: controller.signal,
      timeoutMs: mode === 'timeout' ? 800 : 4000,
      onUpdate: s => { if (mode === 'abort' && s === '正在思考') controller.abort('fake-secret'); },
    }), safe({ abort: 'cancelled', timeout: 'timeout', orphan: 'closed' }[mode]));
    const entries = log();
    assert.ok(entries.some(m => m.grandchild));
    if (mode !== 'orphan') {
      assert.deepEqual(entries.at(-1), { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    }
    const pid = entries[0].pid;
    for (let i = 0; i < 50 && groupAlive(pid); i++) await wait(10);
    assert.equal(groupAlive(pid), false);
  });
}

test('看护进程异步核对送达时已停止，ACP 新建会话后不会写出任务正文', async t => {
  const { options, log } = fake(t, 'stream');
  await assert.rejects(acpPrompt({ ...options, onReady: async () => {
    await wait(40);
    return false;
  } }), safe('cancelled'));
  assert.deepEqual(log().filter(m => m.method).map(x => x.method), ['initialize', 'session/new']);
});
