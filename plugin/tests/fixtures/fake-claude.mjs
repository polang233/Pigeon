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
// 带目录的活：照真实命令行的规则，只有列出 Write 才写得了，续聊只认存过的会话号
const after = name => args[args.indexOf(name) + 1];
const project = args.includes('--restricted');
if (project && !auth) {
  const session = file('session-' + (args.includes('--resume') ? after('--resume') : after('--session-id')));
  if (args.includes('--resume') && !fs.existsSync(session)) { console.error('No conversation found'); process.exit(1); }
  fs.writeFileSync(session, '');
  if (after('--tools').split(',').includes('Write')) fs.writeFileSync(path.join(cwd, 'made.txt'), input);
}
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
} else if (mode === 'stderrQuota') {
  console.error('You have hit your usage limit PRIVATE_MARKER');
  process.exitCode = 1;
} else if (mode === 'killed') {
  process.kill(process.pid, 'SIGKILL');
} else if (mode === 'unsupported') {
  console.error('unknown option --safe-mode PRIVATE_MARKER');
  process.exitCode = 1;
} else {
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'PRIVATE_MARKER',
    num_turns: 1, stop_reason: 'end_turn', permission_denials: [], session_id: 'PRIVATE_MARKER' };
  if (project) result.num_turns = 4;
  if (mode === 'ok' || mode === 'blocked') result.result = input.match(/PIGEON-[A-F0-9]{12}/)?.[0] || '收到 🕊️';
  if (mode === 'denied') result.result = '';
  if (mode === 'exit') process.exitCode = 1;
  if (mode === 'error') result.is_error = true;
  if (mode === 'denied' || mode === 'blocked') result.permission_denials.push({ tool_name: 'PRIVATE_MARKER' });
  if (mode === 'tool') result.stop_reason = 'tool_use';
  if (mode === 'refusal') result.stop_reason = 'refusal';
  if (mode === 'invalid') delete result.type;
  console.log(JSON.stringify(result));
}
