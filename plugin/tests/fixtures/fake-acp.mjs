// 只模拟 stdio 对话。用临时目录里的记录核对 Pigeon 实际发出的消息。
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

const [, , mode, ...args] = process.argv;
const log = entry => fs.appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(entry) + '\n');
const secret = 'fake-secret-勿外传';
const sessionId = 'session-甲';
const line = msg => JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\r\n';
const send = msg => process.stdout.write(line(msg));
const result = (id, result) => send({ id, result });
const error = (id, code) => send({ id, error: { code, message: secret, data: { key: secret } } });
const update = (sessionUpdate, content, session = sessionId) => ({
  method: 'session/update', params: { sessionId: session, update: { sessionUpdate, content } },
});
const text = text => ({ type: 'text', text });
const chunk = value => update('agent_message_chunk', text(value));

log({ pid: process.pid, cwd: process.cwd(), args, home: process.env.HOME });
process.stderr.write(secret + '\n');
setTimeout(() => process.exit(1), 15000).unref();

function init(id) {
  switch (mode) {
    case 'silent': return;
    case 'version': return result(id, { protocolVersion: 2 });
    case 'caps': return result(id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: 'false' } } });
    case 'badLoad': return result(id, { protocolVersion: 1, agentCapabilities: { loadSession: 'true' } });
    case 'resumeOnly': return result(id, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
    case 'probePermission':
      return send({ id, method: 'session/request_permission', params: { sessionId, options: [{ kind: 'allow_once', optionId: 'yes' }] } });
    case 'minimal': return result(id, { protocolVersion: 1 });
    case 'invalid': return process.stdout.write(secret + '\n');
    case 'utf8': return process.stdout.write(Buffer.from([0xc0, 0xaf, 10]));
    case 'envelope': return send({ jsonrpc: '1.0', id, result: { protocolVersion: 1 } });
    case 'both': return send({ id, error: { code: -32000, message: secret }, result: { protocolVersion: 1 } });
    case 'trailing': return process.stdout.write(line({ id, result: { protocolVersion: 1 } }) + secret + '\n');
    case 'unsupported': return error(id, -32601);
    case 'line': return process.stdout.write('x'.repeat(5 * 1024 * 1024));
    case 'total':
      for (let i = 0; i < 17; i++) send({ method: '_log', params: { data: 'x'.repeat(1024 * 1024) } });
      return;
  }
  result(id, { protocolVersion: 1, agentCapabilities: { loadSession: mode === 'stream', futureCapability: { secret } },
    agentInfo: { name: secret, version: '1' }, authMethods: [{ id: 'login', name: secret }] });
}

async function stream(id) {
  // 类型不同的编号、旧响应、其他会话、思考和工具内容都不属于最终回复。
  error(String(id), -32000);
  result(id - 1, { stopReason: 'refusal' });
  send(update('agent_message_chunk', text(secret), 'another'));
  send(update('agent_thought_chunk', text(secret)));
  send(update('user_message_chunk', text(secret)));
  send(update('agent_message_chunk', { ...text(secret), annotations: { audience: ['assistant'] } }));
  send(update('agent_message_chunk', { type: 'image', data: secret }));
  send(update('tool_call', { title: secret }));
  send({ method: '_future_notification', params: { secret } });
  const first = Buffer.from(line(chunk('你好，')));
  const cut = first.indexOf('好') + 1;
  process.stdout.write(first.subarray(0, cut));
  await wait(12);
  process.stdout.write(Buffer.concat([first.subarray(cut), Buffer.from(line(chunk('世界\n')) +
    line(chunk('  🕊️')) + line({ id, result: { stopReason: 'end_turn' } }))]));
}

let promptId, replies = 0;
function ask(id) {
  const request = (id, method, options) => send({ id, method, params: { sessionId, options, toolCall: { title: secret } } });
  const yes = { kind: 'allow_once', optionId: 'yes' }, no = { kind: 'reject_once', optionId: 'no' };
  request(id, 'session/request_permission', [yes, no]);
  request(0, 'session/request_permission', [yes, { kind: 'reject_always', optionId: 'never' }]);
  request('ambiguous', 'session/request_permission', [yes, { ...no, optionId: 'yes' }]);
  request('read', 'fs/read_text_file');
  request('write', 'fs/write_text_file');
  request('run', 'terminal/create');
  request('other', '_extension');
}

for await (const raw of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const msg = JSON.parse(raw);
  log(msg);
  const { id, method } = msg;
  if (method === 'initialize') init(id);
  else if (!method && mode === 'probePermission') result(id, { protocolVersion: 1 });
  else if (method === 'session/new') {
    if (mode === 'auth') error(id, -32000);
    else result(id, { sessionId: mode === 'session' ? '\n' : sessionId,
      ...(args.includes('--approval-mode') ? { modes: { currentModeId: 'plan' } } : {}) });
  } else if (method === 'session/set_mode') {
    if (mode === 'modeUnavailable') error(id, -32601);
    else result(id, {});
  } else if (method === 'session/prompt') {
    promptId = id;
    if (mode === 'stream') await stream(id);
    else if (mode === 'disconnect') {
      send(chunk(secret));
      process.stdout.end();
    }
    else if (mode === 'key') {
      send(chunk('测试 sk-'));
      send(chunk('x'.repeat(24)));
      result(id, { stopReason: 'end_turn' });
    }
    else if (mode === 'ask' || mode === 'askEmpty') ask(id);
    else if (mode === 'authPrompt') error(id, -32000);
    else if (mode === 'quota') error(id, 429);
    else if (mode === 'quotaText') send({ id, error: { code: -32000, message: 'HTTP 429 quota_exceeded' } });
    else if (mode === 'quotaData') send({ id, error: { code: -32000, message: 'Authentication required', data: { code: 'quota_exceeded' } } });
    else if (mode === 'failed') error(id, -32603);
    else if (mode === 'cancelRpc') error(id, -32800);
    else if (mode === 'badText') send(chunk(42));
    else if (mode === 'hang' || mode === 'orphan') {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
      log({ grandchild: child.pid });
      if (mode === 'orphan') process.exit(1);
      process.on('SIGTERM', () => {});
      setTimeout(() => {}, 15000);
      send(update('agent_thought_chunk', text(secret)));
    } else {
      send(chunk(mode === 'empty' ? '  ' : '片段'));
      result(id, { stopReason: mode.startsWith('stop-') ? mode.slice(5) : 'end_turn' });
    }
  } else if (method === 'session/cancel') result(promptId, { stopReason: 'cancelled' });
  else if (!method && ['ask', 'askEmpty'].includes(mode) && ++replies === 7) {
    if (mode === 'ask') send(chunk('未授权'));
    result(promptId, { stopReason: 'end_turn' });
  }
}
