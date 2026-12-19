// 主窗口专用入口。只有临时 HOME 里的假程序可执行，不启动 Hub 或浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const entry = fs.realpathSync(fileURLToPath(new URL('../scripts/lib/claude.mjs', import.meta.url)));
const flag = '--pigeon-mac-login';
const status = ['auth', 'status', '--json'], login = ['auth', 'login', '--claudeai'];

// 写到临时目录作为独立的假 claude。记录调用的形状，不记录输出。
function fakeCLI() {
  const fs = require('node:fs');
  const home = process.env.HOME;
  const mode = fs.readFileSync(home + '/mode', 'utf8');
  const args = process.argv.slice(2);
  const cwd = process.cwd();
  const nullDevice = fd => fs.fstatSync(fd).rdev === fs.statSync('/dev/null').rdev;
  fs.appendFileSync(home + '/calls', JSON.stringify({ args, pid: process.pid, cwd,
    files: fs.readdirSync(cwd), mode: fs.statSync(cwd).mode & 0o777, env: Object.keys(process.env).sort(),
    ignored: [0, 1, 2].map(nullDevice) }) + '\n');
  const signingIn = args[1] === 'login';
  const after = fs.existsSync(home + '/done');
  const secret = 'https://example.invalid/oauth?code=' + 'NOT_FOR_PIGEON';
  console.error(secret);
  const hang = mode === (signingIn ? 'hang-login' : 'hang-status');
  if (hang || (signingIn && mode === 'orphan')) {
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
    child.unref();
    if (hang) process.on('SIGTERM', () => {});
    fs.writeFileSync(home + '/child', String(child.pid));
  }
  if (hang) {
    setInterval(() => {}, 1000);
  } else if (signingIn) {
    console.log(secret.repeat(10000));
    fs.writeFileSync(home + '/done', '');
    if (mode === 'login-error') process.exitCode = 1;
  } else if (mode === 'invalid' || (after && mode === 'invalid-after')) {
    console.log(secret);
  } else if (mode === 'too-large') {
    console.log(JSON.stringify({ loggedIn: false, error: secret.repeat(10000) }));
  } else {
    if (mode === 'disable') fs.writeFileSync(home + '/Library/Application Support/Pigeon/settings.json', '{}');
    if (mode === 'replace') {
      fs.copyFileSync(process.argv[1], home + '/updated');
      fs.renameSync(home + '/updated', process.argv[1]);
    }
    const ok = after ? mode !== 'still-out' : mode === 'already';
    console.log(JSON.stringify({ loggedIn: mode === 'unknown' ? 'false' : ok,
      error: mode === 'error' || (after && mode === 'error-after') ? secret : undefined, email: 'PRIVATE_MARKER' }));
    process.exitCode = mode === 'bad-code' || (after && mode === 'bad-code-after') ? 2 : ok ? 0 : 1;
  }
}

function fixture(t, mode = 'ok') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-login-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = name => path.join(home, name);
  const bin = file('bin/claude'), tmp = file('tmp'), settings = file('Library/Application Support/Pigeon/settings.json');
  for (const dir of [path.dirname(bin), tmp, path.dirname(settings)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(bin, '#!' + process.execPath + '\n(' + fakeCLI.toString() + ')();\n', { mode: 0o700 });
  const enable = (places = ['cli'], devices = {}) => fs.writeFileSync(settings,
    JSON.stringify({ agents: { claude: { added: { places } } }, devices }));
  enable();
  fs.writeFileSync(file('mode'), mode);
  // 即使本机装了 CLI，模拟缺失、桌面内置等情况时也不允许回退到真实安装。
  fs.writeFileSync(file('isolate.mjs'), [
    "import fs from 'node:fs';",
    "import cp from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "const access = fs.accessSync, spawn = cp.spawn, home = process.env.HOME + '/';",
    "fs.accessSync = (file, mode) => { if (!file.startsWith(home)) throw Error(); return access(file, mode); };",
    "cp.spawn = (file, args, options) => {",
    "  if (!fs.realpathSync(file).startsWith(home)) process.exit(99);",
    "  if (Object.keys(options.env).sort().join() !== 'HOME,PATH,TMPDIR') process.exit(98);",
    "  return spawn(file, args, options);",
    "};",
    "syncBuiltinESMExports();",
  ].join('\n'));
  const calls = () => fs.existsSync(file('calls')) ? fs.readFileSync(file('calls'), 'utf8').trim().split('\n').map(JSON.parse) : [];
  async function run({ extra = [], env = {}, stop, input = 'pipe', script = entry } = {}) {
    const child = spawn(process.execPath, ['--import', file('isolate.mjs'), script, flag, ...extra], {
      cwd: home, stdio: [input, 'pipe', 'pipe'], env: { HOME: home, PATH: file('bin'), TMPDIR: tmp,
        CLAUDECODE: '1', ANTHROPIC_API_KEY: 'PRIVATE_MARKER', CODEX_THREAD_ID: 'PRIVATE_MARKER', ...env },
    });
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', chunk => { output += chunk; });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 9000);
    try {
      if (stop) {
        const end = Date.now() + 5000;
        while (!fs.existsSync(file('child')) && child.exitCode == null && Date.now() < end) await delay(20);
        assert.ok(fs.existsSync(file('child')));
        stop(child);
      }
      const code = await closed;
      assert.equal(output.length, 0, '入口不应透传任何输出');
      assert.deepEqual(fs.readdirSync(tmp), []);
      return code;
    } finally {
      clearTimeout(timer);
      child.stdin?.destroy();
    }
  }
  return { bin, file, settings, enable, calls, run };
}

test('只运行状态、官方订阅登录、状态，登录三个描述符直连空设备，环境和工作目录隔离', async t => {
  const e = fixture(t);
  const original = fs.readFileSync(e.settings);
  assert.equal(await e.run(), 20);
  const calls = e.calls();
  assert.deepEqual(calls.map(c => c.args), [status, login, status]);
  assert.deepEqual(calls[1].ignored, [true, true, true]);
  assert.equal(new Set(calls.map(c => c.cwd)).size, 3);
  for (const c of calls) {
    assert.equal(c.mode, 0o700);
    assert.deepEqual(c.files, []);
    // spawn 边界已逐项检查。macOS 的 Core Foundation 还可能在子进程里补上文本编码。
    assert.deepEqual(c.env.filter(k => k !== '__CF_USER_TEXT_ENCODING'), ['HOME', 'PATH', 'TMPDIR']);
    assert.equal(path.dirname(c.cwd), e.file('tmp'));
    assert.ok(!fs.existsSync(c.cwd));
  }
  assert.deepEqual(fs.readFileSync(e.settings), original);
  assert.deepEqual(fs.readdirSync(e.file('')).sort(), ['Library', 'bin', 'calls', 'done', 'isolate.mjs', 'mode', 'tmp']);
});

test('禁用、缺失、路径覆盖或额外命令都不运行 CLI', async t => {
  const e = fixture(t);
  for (const [places, devices] of [[['desktop', 'plugin']], [['cli'], { hidden: ['local'] }], [['cli'], { off: { local: ['claude'] } }]]) {
    e.enable(places, devices);
    assert.equal(await e.run(), 21);
  }
  e.enable();
  assert.equal(await e.run({ input: 'ignore' }), 22);
  for (const key of ['PIGEON_CLAUDE_BIN', 'PIGEON_BIN_DIRS', 'PIGEON_SETTINGS_FILE']) {
    assert.equal(await e.run({ env: { [key]: e.bin } }), 22);
  }
  assert.notEqual(await e.run({ extra: ['--bin', e.bin] }), 20);
  fs.unlinkSync(e.bin);
  assert.equal(await e.run(), 22);
  assert.deepEqual(e.calls(), []);
});

test('桌面附带的本机 CLI 也只运行同一组 auth 命令', async t => {
  const e = fixture(t);
  const embedded = e.file('Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude');
  fs.mkdirSync(path.dirname(embedded), { recursive: true });
  fs.renameSync(e.bin, embedded);
  assert.equal(await e.run(), 20);
  assert.deepEqual(e.calls().map(c => c.args), [status, login, status]);
});

for (const mode of ['already', 'unknown', 'error', 'bad-code', 'invalid', 'too-large', 'disable', 'replace']) {
  test('复查时不启动登录：' + mode, async t => {
    const e = fixture(t, mode);
    assert.equal(await e.run(), mode === 'already' ? 20 : mode === 'disable' ? 21 : 22);
    assert.deepEqual(e.calls().map(c => c.args), [status]);
  });
}

for (const mode of ['login-error', 'still-out', 'bad-code-after', 'invalid-after', 'error-after']) {
  test('登录或最终状态异常时不报告成功：' + mode, async t => {
    const e = fixture(t, mode);
    assert.equal(await e.run(), 24);
    assert.deepEqual(e.calls().map(c => c.args), mode === 'login-error' ? [status, login] : [status, login, status]);
  });
}

for (const reason of ['timeout', 'signal', 'eof', 'orphan']) {
  test('回收整个 CLI 进程组：' + reason, async t => {
    const e = fixture(t, { timeout: 'hang-status', orphan: 'orphan' }[reason] ?? 'hang-login');
    const stop = { signal: child => child.kill('SIGTERM'), eof: child => child.stdin.end() }[reason];
    assert.equal(await e.run({ stop }), { timeout: 23, orphan: 20 }[reason] ?? 24);
    const calls = e.calls();
    assert.deepEqual(calls.map(c => c.args), { timeout: [status], orphan: [status, login, status] }[reason] ?? [status, login]);
    const pid = calls[reason === 'timeout' ? 0 : 1].pid;
    for (const id of [pid, -pid, Number(fs.readFileSync(e.file('child')))]) {
      assert.throws(() => process.kill(id, 0), { code: 'ESRCH' });
    }
  });
}

test('登录助手经目录链接启动，和直接运行只调用同一条 CLI', async t => {
  const e = fixture(t);
  fs.symlinkSync(path.dirname(entry), e.file('linked lib'), 'dir');
  assert.equal(await e.run({script:e.file('linked lib/claude.mjs')}), 20);
  assert.deepEqual(e.calls().map(c => c.args), [status, login, status]);
});
