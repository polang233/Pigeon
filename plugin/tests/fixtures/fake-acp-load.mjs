// 独立的 ACP v1 stdio 对端。只记录收到的消息，便于核对失败时是否发了正文。
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.argv[2];
const sessionId = 'ses_原始编号';
const secret = 'fixture-private-勿外传';
const line = msg => JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n';
const send = msg => process.stdout.write(line(msg));
const result = (id, result) => send({ id, result });
const error = (id, code) => send({ id, error: {
  code, message: secret + process.cwd(), data: { directory: process.cwd(), sessionId, secret },
} });
const update = (sessionUpdate, text = secret, id = sessionId) => ({
  method: 'session/update', params: { sessionId: id, update: { sessionUpdate, content: { type: 'text', text } } },
});
const ask = id => send({ id, method: 'session/request_permission', params: {
  sessionId, toolCall: { title: secret }, options: [
    { kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' },
  ],
} });

let loadId, promptId;
function load(id) {
  loadId = id;
  send(update('user_message_chunk'));
  send(update('agent_message_chunk'));
  send(update('agent_thought_chunk'));
  send(update('tool_call'));
  send(update('tool_call_update'));
  switch (mode) {
    case 'permission': return ask('replay');
    case 'missing':
    case 'otherDir': return error(id, -32602);
    case 'wrongId': return result(id, { sessionId: secret });
    case 'nullId': return result(id, { sessionId: null });
    case 'wrongCwd': return result(id, { cwd: process.cwd() + '/' + secret });
    case 'wrongDirectory': return result(id, { directory: secret });
    case 'wrongReplay': send(update('agent_message_chunk', secret, 'another')); break;
    case 'negative': return result(id, { loaded: false });
    case 'cancelRpc': return error(id, -32800);
    case 'failure': return error(id, -32603);
    case 'malformed': return result(id, []);
    case 'disconnect': return process.stdout.end();
    case 'silent': return;
    case 'trailing': return process.stdout.write(line({ id, result: {} }) + secret + '\n');
    case 'explicit': return result(id, { sessionId, cwd: process.cwd() });
  }
  // 同批次紧随 load 响应的通知仍不属于下一轮。
  process.stdout.write(line({ id, result: {} }) + line(update('agent_message_chunk')));
}

process.stderr.write(secret + '\n');
for await (const raw of createInterface({ input: process.stdin })) {
  fs.appendFileSync(process.env.ACP_TRACE, raw + '\n');
  const { id, method } = JSON.parse(raw);
  if (method === 'initialize') {
    const caps = {
      absent: {}, disabled: { loadSession: false }, wrongType: { loadSession: 'true' },
      resumeOnly: { sessionCapabilities: { resume: {} } },
    };
    result(id, { protocolVersion: 1, agentCapabilities: caps[mode] ?? { loadSession: true } });
  } else if (method === 'session/new') result(id, { sessionId });
  else if (method === 'session/load') load(id);
  else if (method === 'session/prompt') {
    promptId = id;
    if (mode === 'permission') ask('live');
    else if (mode === 'hang') send(update('agent_thought_chunk'));
    else {
      send(update('agent_message_chunk', secret, 'another'));
      if (mode !== 'empty') send(update('agent_message_chunk', '新回复'));
      if (mode === 'failedPrompt') error(id, -32603);
      else result(id, { stopReason: 'end_turn' });
    }
  } else if (method === 'session/cancel') result(promptId, { stopReason: 'cancelled' });
  else if (!method && id === 'replay') result(loadId, {});
  else if (!method && id === 'live') result(promptId, { stopReason: 'cancelled' });
}
