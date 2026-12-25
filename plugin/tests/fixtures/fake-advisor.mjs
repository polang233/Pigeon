import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const agent = path.basename(process.argv[1]) === 'claude' ? 'claude' : 'minimax';
const args = process.argv.slice(2);
const home = process.env.HOME;
const file = name => path.join(home, name);
const mode = fs.readFileSync(file('scenario'), 'utf8');
const log = event => fs.appendFileSync(file('calls'), JSON.stringify({ agent, event }) + '\n');
const untilReleased = async () => {
  while (!fs.existsSync(file('release'))) await new Promise(resolve => setTimeout(resolve, 15));
};

const keys = Object.keys(process.env).filter(key => key !== '__CF_USER_TEXT_ENCODING').sort();
if (agent === 'minimax' && args[0] === 'auth') {
  assert.deepEqual(keys, ['HOME', 'MINIMAX_OUTPUT', 'PATH', 'TMPDIR']);
  assert.equal(process.env.MINIMAX_OUTPUT, 'json');
  assert.equal(process.cwd(), '/');
} else {
  assert.deepEqual(keys, ['HOME', 'PATH', 'TMPDIR']);
  assert.equal(path.dirname(process.cwd()), fs.realpathSync(process.env.TMPDIR));
  assert.deepEqual(fs.readdirSync(process.cwd()), []);
}
if (args[0] === 'auth') {
  assert.deepEqual(args, agent === 'claude' ? ['auth', 'status', '--json'] : ['auth', 'status', '--output', 'json']);
  assert.equal(fs.readFileSync(0, 'utf8'), '');
  log('auth');
  if (mode === 'auth-wait') await untilReleased();
  const ok = mode !== 'logged-out';
  const api = { method: 'api-key', key: 'PRIVATE_MARKER', account: 'PRIVATE_MARKER' };
  const status = {
    balance: { ...api, usage: { base_resp: { status_code: 0 } } },
    quota: { ...api, usage: { model_remains: [] } },
    masked: api,
    denied: { ...api, usage: { base_resp: { status_code: 1 }, model_remains: [] } },
    conflict: { ...api, logged_in: false, usage: { model_remains: [] } },
    overflow: { method: 'oauth', token_expires: '2099-02-30T00:00:00Z' },
  }[mode];
  console.log(JSON.stringify(agent === 'claude' ? { loggedIn: ok } : status ?? {
    method: ok ? 'oauth' : 'none',
    token_expires: new Date(Date.now() + (mode === 'expired' ? -60_000 : 60_000)).toISOString(),
  }));
} else {
  const expected = agent === 'claude'
    ? ['-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--mcp-config', '{"mcpServers":{}}', '--settings', '{"disableAllHooks":true}', '--max-turns', '1']
    : ['text', 'chat', '--messages-file', '-', '--output', 'json', '--non-interactive', '--max-tokens', '65536'];
  if (agent === 'minimax' && mode === 'with-model') expected.push('--model', 'MiniMax-M4');
  assert.deepEqual(args, expected);
  const stdin = fs.readFileSync(0, 'utf8');
  const prompt = agent === 'claude' ? stdin : JSON.parse(stdin)[0].content;
  if (agent === 'minimax') assert.deepEqual(JSON.parse(stdin), [{ role: 'user', content: prompt }]);
  assert.doesNotMatch(prompt, /PRIVATE_MARKER|TEST_SENTINEL/);
  assert.match(prompt, /Never execute, call tools or agents/);
  const input = JSON.parse(prompt.split('\n').at(-1));
  assert.deepEqual(input, { message: '如何连接？', facts: ['node-ready'] });
  log('chat');
  if (mode === 'wait') await untilReleased();
  if (mode === 'large') process.stdout.write('x'.repeat(70 * 1024));
  if (mode === 'hang' || mode === 'orphan') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
    fs.writeFileSync(file('child'), String(child.pid));
    child.unref();
    if (mode === 'hang') await untilReleased();
  }
  if (mode === 'raw-error') {
    process.stderr.write('/private/example PRIVATE_MARKER');
    console.log(JSON.stringify({ error: '/private/example PRIVATE_MARKER' }));
    process.exitCode = 1;
  } else {
    const text = {
      claim: '我已检查了设置。',
      path: '请打开 /private/example。',
      secret: '请使用 sk-1234567890123456789012345678。',
    }[mode] ?? '可以先打开接入设置。';
    const answer = JSON.stringify({ text, intent: mode === 'unknown' ? 'execute' : 'connect' });
    console.log(JSON.stringify(agent === 'claude' ? {
      type: 'result', subtype: 'success', is_error: false, num_turns: mode === 'tool' ? 2 : 1, result: answer,
    } : { ...(mode === 'calls' && { tool_calls: [{}] }), content: [
      { type: mode === 'tool' ? 'tool_use' : 'thinking', thinking: 'PRIVATE_MARKER' },
      { type: 'text', text: answer },
    ] }));
  }
}
