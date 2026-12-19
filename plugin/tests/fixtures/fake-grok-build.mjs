import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const [mode, ...args] = process.argv.slice(2);
const log = row => fs.appendFileSync(path.join(process.env.HOME, 'grok-mock.jsonl'), JSON.stringify(row) + '\n');
const send = packet => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
log({ args, keyInherited: ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY', 'GROK_API_KEY', 'CODEX_THREAD_ID']
  .some(key => key in process.env),
  keyAuthDisabled: process.env.GROK_DISABLE_API_KEY_AUTH === '1',
  retryLimit: JSON.parse(process.env.GROK_CONFIG || '{}').models?.max_retries });

if (args.join(' ') === '--no-auto-update whoami --format json') {
  if (mode === 'bad-status') console.log('malformed fake-auth-secret');
  else console.log(JSON.stringify({ isAuthenticated:mode !== 'not-signed-in', hasAccessToken:true, hasRefreshToken:mode !== 'api-token' }));
  process.exit(0);
}
if (args.includes('--version')) {
  if (args.join(' ') !== '--no-auto-update --version' || mode === 'no-update-flag') process.exit(2);
  console.log(mode === 'wrong-version' ? 'grok 1.0.99 (1234abcd)' : 'grok 2.0.18 (1234abcd, public 1.0.105) [unified]');
  process.exit(0);
}
if (args.join(' ') !== '--no-auto-update --permission-mode default --no-subagents agent --no-leader --model grok-4.7 stdio') process.exit(2);

const result = (id, value) => send({ id, result: value });
const error = (id, code) => send({ id, error: { code, message: 'fake-auth-secret', data: { secret: 'fake-auth-secret' } } });
const sessionId = 'grok-fake-session';
let authenticated = false, promptId;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const { id, method, params } = message;
  log(message);
  if (method === 'initialize') {
    const ids = ['cached_token', 'grok.com'];
    if (mode === 'signed-out') ids.shift();
    if (mode === 'api-offered') ids.push('xai.api_key');
    if (mode === 'double-cache') ids.push('cached_token');
    result(id, { protocolVersion: 1, authMethods: ids.map(id => ({ id, name: id,
      ...(mode === 'terminal-cache' && id === 'cached_token' ? { type: 'terminal' } : {}) })) });
  } else if (method === 'authenticate') {
    authenticated = mode !== 'auth-rejected' && params.methodId === 'cached_token' && params._meta?.headless === true;
    if (authenticated) result(id, {});
    else error(id, -32000);
  } else if (method === 'session/new') {
    if (!authenticated) error(id, -32000);
    else if (mode === 'unknown-model') result(id, { sessionId });
    else if (mode === 'legacy-model-field') result(id, { sessionId, models: { currentModelId: 'grok-4.7' } });
    else {
      const configOptions = [{ id: 'model', category: 'model', currentValue: mode === 'wrong-model' ? 'auto-smart' : 'grok-4.7' }];
      if (mode === 'fast') configOptions.push({ id: 'speed', category: 'speed', currentValue: 'fast' });
      result(id, { sessionId, configOptions });
      if (mode === 'model-switched') send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', category: 'model', currentValue: 'auto-smart' }],
      } } });
    }
  } else if (method === 'session/prompt') {
    if (mode === 'quota') error(id, -32002);
    else {
      promptId = id;
      send({ id: 99, method: 'session/request_permission', params: { sessionId, options: [
        { kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' },
      ] } });
    }
  } else if (id === 99) {
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Grok 本机模拟回复' } } } });
    result(promptId, { stopReason: 'end_turn' });
  }
}
