import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../../plugin/scripts/', import.meta.url));
const win = process.platform === 'win32';
function isolated(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'Pigeon 入口 '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, TMPDIR: cwd, PATH: path.dirname(process.execPath), PIGEON_PORT: '59321' };
  if (win) Object.assign(env, { SystemRoot: process.env.SystemRoot, USERPROFILE: cwd, APPDATA: cwd, TMP: cwd, TEMP: cwd });
  return { cwd, env, encoding: 'utf8', timeout: 10000 };
}

test('forward 独立启动，向假应用只传事件名', async t => {
  const options = isolated(t), seen = [];
  const app = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push([req.method, req.url, JSON.parse(body)]);
    res.writeHead(204).end();
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  assert.notEqual(app.address().port, 47321);
  options.env.PIGEON_PORT = String(app.address().port);
  await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(scripts, 'forward.mjs')], options, error => error ? reject(error) : resolve());
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '不应转发' }));
  });
  assert.deepEqual(seen, [['POST', '/ev', { hook_event_name: 'UserPromptSubmit' }]]);
});

test('route-codex 按 hook 入口独立启动，能拦截也能放行', t => {
  const options = isolated(t);
  const run = command => execFileSync(win ? process.execPath : path.join(scripts, 'node-hook.sh'),
    [path.join(scripts, 'route-codex.mjs')], { ...options, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }) });
  const result = JSON.parse(run('codex exec hi')).hookSpecificOutput;
  assert.equal(result.permissionDecision, 'deny');
  assert.ok(result.permissionDecisionReason.includes(path.join(scripts, 'pigeon.mjs')));
  assert.equal(run('codex --version'), '');
});

test('模拟 mmx 子进程实际预加载 mmx-fetch，只使用自己的 undici', t => {
  const options = isolated(t), bin = path.join(options.cwd, 'mmx.mjs');
  const pkg = path.join(options.cwd, 'node_modules', 'undici');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'index.js'), `
    exports.Agent = class { constructor(options) { this.options = options; } };
    exports.setGlobalDispatcher = agent => { globalThis.dispatcher = agent.options; };
  `);
  fs.writeFileSync(bin, `#!/usr/bin/env node
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    assert.deepEqual(globalThis.dispatcher, { headersTimeout: 0, bodyTimeout: 0 });
    assert.equal(process.env.NODE_OPTIONS, undefined);
    fs.readFileSync(0);
    console.log(JSON.stringify({ content: [{ type: 'text', text: '已加载' }] }));
  `, { mode: 0o700 });
  const lib = new URL('../../plugin/scripts/lib/', import.meta.url);
  if (win) {
    // 源码目录没有打包时才提供的 Pigeon.Job.exe。
    options.env.NODE_OPTIONS = '--import=' + new URL('mmx-fetch.mjs', lib).href;
    assert.match(execFileSync(process.execPath, [bin], { ...options, input: '' }), /已加载/);
  } else {
    const code = `
      import { textChat } from ${JSON.stringify(new URL('minimax.mjs', lib).href)};
      const result = await textChat({ bin: process.argv[1], message: '测试', deadline: Date.now() + 5000, onStart() {} });
      console.log(JSON.stringify(result));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code, bin], options);
    assert.equal(JSON.parse(out).answer, '已加载', out);
  }
});
