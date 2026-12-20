import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { makeEnv, fakeApp, deadPort, pigeon, PIGEON, SCRIPTS } from './helpers.mjs';

const nodeHook = path.join(SCRIPTS, 'node-hook.sh');
const shellQuote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const routeInput = { tool_name: 'Bash', tool_input: { command: 'codex exec hi' } };
const hintInput = { prompt: '让 Codex 看看这个函数' };
const runHook = (bin, args, env, input) => spawnSync(bin, args, {
  env, input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
});

function hookEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-node-hook-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  return { root, env: { HOME: home, PATH: '/usr/bin:/bin' } };
}

function writeNode(home, subpath, mode = 0o755, command = 'exec ' + shellQuote(process.execPath) + ' "$@"') {
  const file = path.join(home, subpath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\n' + command + '\n', { mode });
}

test('hooks.json：两个 hook 都能从精简 PATH 启动，并收到输入', t => {
  const { env } = hookEnv(t);
  env.CLAUDE_PLUGIN_ROOT = path.join(SCRIPTS, '..');
  writeNode(env.HOME, '.volta/bin/node');
  const { hooks } = JSON.parse(fs.readFileSync(path.join(env.CLAUDE_PLUGIN_ROOT, 'hooks/hooks.json'), 'utf8'));
  const cases = [
    [hooks.PreToolUse.find(h => h.matcher === 'Bash|mcp__codex.*').hooks[0].command, routeInput, /"permissionDecision":"deny"/],
    [hooks.UserPromptSubmit[0].hooks[1].command, hintInput, /pigeon:codex-delegation/],
  ];
  for (const [command, input, expected] of cases) {
    assert.ok(command.includes('/scripts/node-hook.sh"'));
    const r = runHook('/bin/sh', ['-c', command], env, input);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, expected);
  }
});

test('node-hook：缺 Node 时两个 hook 都安静退出，装在 Volta 后能运行', t => {
  const { root, env } = hookEnv(t);
  // 系统路径可能有真 Node。只在临时脚本里把这两处路径指向空目录。
  const isolated = path.join(root, 'node-hook.sh');
  const source = fs.readFileSync(nodeHook, 'utf8')
    .replace("'/opt/homebrew/bin/node'", shellQuote(path.join(root, 'homebrew/node')))
    .replace("'/usr/local/bin/node'", shellQuote(path.join(root, 'local/node')));
  fs.writeFileSync(isolated, source, { mode: 0o755 });
  if (['/usr/bin/node', '/bin/node'].some(p => fs.existsSync(p))) env.PATH = root;

  const cases = [['route-codex.mjs', routeInput], ['prompt-hint.mjs', hintInput]];
  for (const [script, input] of cases) {
    const r = runHook(isolated, [path.join(SCRIPTS, script)], env, input);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  }
  writeNode(env.HOME, '.volta/bin/node');
  const r = runHook(isolated, [path.join(SCRIPTS, 'route-codex.mjs')], env, routeInput);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');

  fs.rmSync(path.join(env.HOME, '.volta'), { recursive: true });
  for (const v of ['v9.99.99', 'v22.9.99', 'v22.10.2']) writeNode(env.HOME, '.nvm/versions/node/' + v + '/bin/node', 0o755, 'exit 9');
  writeNode(env.HOME, '.nvm/versions/node/v22.10.11/bin/node');
  writeNode(env.HOME, '.nvm/versions/node/v23.0.0/bin/node', 0o644, 'exit 9');
  const nvm = runHook(isolated, [path.join(SCRIPTS, 'route-codex.mjs')], env, routeInput);
  assert.equal(nvm.status, 0, nvm.stderr);
  assert.equal(JSON.parse(nvm.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('run：没登录时不派活、不占位，记录失败，设置 API key 后能重发', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  assert.equal(e.env.PIGEON_PORT, '1');
  const app = await fakeApp();
  t.after(app.close);
  e.env.PIGEON_PORT = String(app.port);
  fs.unlinkSync(path.join(e.codexHome, 'auth.json'));

  const args = ['run', '--cwd', e.root, '--', '检查登录'];
  const r = await pigeon(args, e.env);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /还没登录/);
  // 只问过 codex login status，没有真的派出去
  assert.ok(e.calls().every(c => c.argv[0] !== 'exec'), JSON.stringify(e.calls()));
  assert.ok(e.calls().some(c => c.argv[0] === 'login' && c.argv[1] === 'status'));
  assert.equal(fs.existsSync(path.join(e.pigeonHome, 'running')), false);
  assert.deepEqual(app.events.map(ev => ev.phase), ['start', 'end']);
  const id = app.events[0].task_id;
  assert.ok(r.stdout.includes(`pigeon resend ${id}`));
  const meta = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'runs', id + '.meta.json'), 'utf8'));
  assert.equal(meta.status, 'failed');
  assert.match(meta.summary, /还没登录/);
  assert.equal(app.events[1].task_id, id);
  assert.equal(app.events[1].status, meta.status);
  assert.equal(app.events[1].summary, meta.summary);
  assert.equal(app.asks.length, 0);

  const withKey = await pigeon(['resend', id], { ...e.env, OPENAI_API_KEY: 'fake-key' });
  assert.equal(withKey.code, 0, withKey.stdout + withKey.stderr);
  assert.equal(app.events[2].retry_of, id);
  assert.ok(e.calls().some(c => c.argv[0] === 'exec' && c.argv.at(-1).startsWith('检查登录')));
});

test('run：生图没产出时提示并退出 4，记录和 end 事件均标记未交付', async t => {
  const e = makeEnv({ settings: { codex: { imageDir: '测试图片' } } });
  t.after(e.cleanup);
  const app = await fakeApp();
  t.after(app.close);
  e.env.PIGEON_PORT = String(app.port);
  const args = ['--kind', 'image', '--cwd', e.root, '--', '画一张图'];
  const r = await pigeon(['run', ...args], e.env);
  assert.equal(r.code, 4, r.stdout + r.stderr);
  assert.match(r.stdout, /^Codex 结束了，但没有产出图片/);
  assert.ok(r.stdout.includes('收件箱 ' + path.join(e.pigeonHome, 'outputs', e.calls().find(c => c.argv[0] === 'exec').env.PIGEON_TASK_ID) + ' 里没有成品'), r.stdout);
  assert.match(r.stdout, /完整记录：/);

  const j = await pigeon(['run', '--json', ...args], e.env);
  assert.equal(j.code, 4, j.stdout + j.stderr);
  const result = JSON.parse(j.stdout);
  assert.equal(result.warning, 'no_images');
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.files, []);
  assert.deepEqual([result.outputs, result.copied, result.raw], [[], [], []]);
  // 什么都没产出：空的收件箱不留，项目里也没建图片目录
  assert.equal(result.out_dir, path.join(e.pigeonHome, 'outputs', result.id));
  assert.equal(fs.existsSync(result.out_dir), false);
  assert.equal(fs.existsSync(path.join(e.root, '测试图片')), false);
  const runs = path.join(e.pigeonHome, 'runs');
  const metas = fs.readdirSync(runs).filter(f => f.endsWith('.meta.json'));
  assert.equal(metas.length, 2);
  for (const f of metas) assert.equal(JSON.parse(fs.readFileSync(path.join(runs, f), 'utf8')).status, 'failed');
  assert.deepEqual(app.events.filter(ev => ev.hook_event_name === 'PigeonRun' && ev.phase === 'end').map(ev => ev.status), ['failed', 'failed']);
});

test('run：产图时正常完成，新记录仅自己可读写', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  // Codex 只往收件箱（--add-dir）里放成品，Pigeon 再复制进项目的 .local/generated
  const r = await pigeon(['run', '--kind', 'image', '--cwd', e.root, '--', '画一张图'], { ...e.env, FAKE_CODEX_OUT: 'test.png' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Codex 完成/);
  const image = path.join(e.root, '.local/generated/test.png');
  assert.ok(r.stdout.includes(image), r.stdout);

  const id = e.calls().find(c => c.argv[0] === 'exec').env.PIGEON_TASK_ID;
  const runs = path.join(e.pigeonHome, 'runs');
  assert.equal(fs.statSync(runs).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(e.pigeonHome, 'outputs', id)).mode & 0o777, 0o700);
  for (const suffix of ['.meta.json', '.last.md', '.jsonl', '.brief.md']) {
    assert.equal(fs.statSync(path.join(runs, id + suffix)).mode & 0o777, 0o600, suffix);
  }
});

test('doctor：优先用 PATH，找不到时按版本找 Claude 桌面应用的命令', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  e.env.PIGEON_PORT = String(await deadPort());
  delete e.env.PIGEON_BIN_DIRS;
  delete e.env.PIGEON_CLAUDE_BIN;
  const entry = path.join(e.root, 'doctor.mjs');
  // 把系统安装位置也指到临时 HOME，避免本机是否装了 Claude 影响结果。
  fs.writeFileSync(entry, [
    "import fs from 'node:fs';",
    'const { accessSync, existsSync } = fs;',
    'const systemBins = ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"];',
    'fs.accessSync = (p, mode) => accessSync(systemBins.includes(p) ? process.env.HOME + p : p, mode);',
    'fs.existsSync = p => existsSync(p === "/Applications/Claude.app" ? process.env.HOME + p : p);',
    'await import(' + JSON.stringify(pathToFileURL(PIGEON).href) + ');',
  ].join('\n'));
  const doctor = () => pigeon(['doctor'], e.env, entry);
  const bundled = (version, hash) => path.join(e.root, 'Library/Application Support/Claude/claude-code', version, hash, 'claude.app/Contents/MacOS/claude');
  const install = (file, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode });
  };
  e.env.PATH = path.join(e.root, 'bin');
  const project = path.join(e.root, 'project');
  install(path.join(project, 'claude'), 0o755);
  const native = e.env.PATH;
  e.env.PATH = [project, '.', native].join(':');
  assert.match((await doctor()).stdout, /^Claude Code：没找到命令/m);
  fs.mkdirSync(path.join(e.root, 'Applications/Claude.app'), { recursive: true });
  assert.match((await doctor()).stdout, /^Claude Code：没在 PATH 里，可以在 Claude 桌面应用的 Code 页里用/m);

  const latest = bundled('2.1.331', 'bb');
  install(bundled('2.1.99', 'aa'), 0o755);
  install(latest, 0o755);
  install(bundled('2.1.331', 'aa'), 0o644);
  install(bundled('2.1.400', 'cc'), 0o644);
  const r = await doctor();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('Claude Code：Claude 桌面应用自带（' + latest + '）'), r.stdout);

  const fixed = path.join(e.root, 'Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude');
  install(fixed, 0o755);
  assert.ok((await doctor()).stdout.includes('Claude Code：Claude 桌面应用自带（' + fixed + '）'));
  const cli = path.join(native, 'claude');
  install(cli, 0o755);
  assert.ok((await doctor()).stdout.includes('Claude Code：' + cli + '；'));
});

test('pigeon run 没设超时时按任务类型：写代码、审查 30 分钟，生图和其他 10 分钟；自己设过的照旧', async () => {
  const { timeoutMinFor, TIMEOUT_BY_KIND } = await import('../scripts/lib/common.mjs');
  assert.equal(timeoutMinFor('code', {}), 30);
  assert.equal(timeoutMinFor('review', { timeoutMin: 0 }), 30);
  assert.equal(timeoutMinFor('image', {}), 10);
  assert.equal(timeoutMinFor('general', {}), 10);
  assert.equal(timeoutMinFor('weird', {}), TIMEOUT_BY_KIND.general);
  // 存过自定义值的用户：所有类型都用它，不受新默认影响
  assert.equal(timeoutMinFor('code', { timeoutMin: 10 }), 10);
  assert.equal(timeoutMinFor('image', { timeoutMin: 45 }), 45);
  assert.equal(timeoutMinFor('code', { timeoutMin: '12' }), 12);
});

test('pigeon settings 写清超时怎么算', () => {
  const plain = makeEnv();
  try {
    const r = spawnSync(process.execPath, [PIGEON, 'settings'], { env: plain.env, encoding: 'utf8' });
    assert.match(r.stdout, /超时：按任务类型，写代码、审查 30 分钟，生图和其他 10 分钟/);
  } finally { plain.cleanup(); }
  const custom = makeEnv({ settings: { codex: { timeoutMin: 15 } } });
  try {
    const r = spawnSync(process.execPath, [PIGEON, 'settings'], { env: custom.env, encoding: 'utf8' });
    assert.match(r.stdout, /超时：15 分钟（自己设的，所有类型都用它）/);
  } finally { custom.cleanup(); }
});

test('DeepSeek Harness 没配 key 时把原因说清楚，不只写“没有正常结束”', async () => {
  const { dshEvent } = await import('../scripts/lib/agents.mjs');
  const line = JSON.stringify({ type: 'final', reason: { kind: 'error', error: { message: 'llm-deepseek: no API key', code: 'MISSING_CREDENTIAL' } }, text: '' });
  assert.match(dshEvent(line).error, /还没配模型的 API key/);
  const other = JSON.stringify({ type: 'final', reason: { kind: 'error', error: { message: 'boom', code: 'X' } }, text: '' });
  assert.equal(dshEvent(other).error, '没有正常结束（error：boom）');
  assert.equal(dshEvent(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'ok' })).error, undefined);
});

test('run：没有 auth.json 但 codex login status 说登录了（凭据在钥匙串里）时照常派出去', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  fs.unlinkSync(path.join(e.codexHome, 'auth.json'));
  const r = await pigeon(['run', '--cwd', e.root, '--', '检查登录'], { ...e.env, FAKE_CODEX_LOGIN: 'keyring' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(e.calls().some(c => c.argv[0] === 'exec'));
});
