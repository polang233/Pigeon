// 只读测试 HOME 中的场景文件。记录参数和环境变量名，检查调用方是否泄漏身份。
import fs from 'node:fs';
import path from 'node:path';

const file = name => path.join(process.env.HOME, name);
const mode = fs.readFileSync(file('scenario'), 'utf8');
const args = process.argv.slice(2);
const auth = args[0] === 'auth';
const input = fs.readFileSync(0, 'utf8');
const cwd = process.cwd();
fs.appendFileSync(file('calls'), JSON.stringify({ pid: process.pid, cwd, args, input, env: Object.keys(process.env),
  mode: fs.statSync(cwd).mode & 0o777, entries: fs.readdirSync(cwd) }) + '\n');
console.error('PRIVATE_MARKER');
if (auth) {
  if (mode === 'badAuth') console.log('PRIVATE_MARKER');
  else console.log(JSON.stringify({ loggedIn: mode !== 'logout', email: 'PRIVATE_MARKER' }));
  process.exitCode = ['logout', 'failedAuth'].includes(mode) ? 1 : 0;
} else if (mode === 'hang') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
} else if (mode === 'large') {
  process.stdout.write('x'.repeat(5 * 1024 * 1024));
} else if (mode === 'unsupported') {
  console.error('unknown option --safe-mode PRIVATE_MARKER');
  process.exitCode = 1;
} else {
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'PRIVATE_MARKER',
    num_turns: 1, stop_reason: 'end_turn', permission_denials: [], session_id: 'PRIVATE_MARKER' };
  if (mode === 'ok') result.result = input.match(/PIGEON-[A-F0-9]{12}/)?.[0] || '收到 🕊️';
  if (mode === 'exit') process.exitCode = 1;
  if (mode === 'error') result.is_error = true;
  if (mode === 'denied') result.permission_denials.push({ tool_name: 'PRIVATE_MARKER' });
  if (mode === 'tool') result.stop_reason = 'tool_use';
  if (mode === 'refusal') result.stop_reason = 'refusal';
  if (mode === 'invalid') delete result.type;
  console.log(JSON.stringify(result));
}
