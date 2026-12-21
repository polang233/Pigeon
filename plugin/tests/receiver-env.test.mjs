// 只用临时 HOME、假 CLI 和随机回环端口。进程记录只取键名和本测试生成的值。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { childAgentEnv, receiverEnv, watcherEnv, sender } from '../scripts/lib/common.mjs';
import { makeEnv, fakeApp, PIGEON, FIX, T, pigeon } from './helpers.mjs';

const band = 'b-1234567890';
const privateKeys = [
  'PIGEON_FROM_AGENT', 'PIGEON_FROM_SESSION', 'PIGEON_FROM_TITLE', 'PIGEON_FROM_CWD', 'PIGEON_FROM_SOURCE',
  'PIGEON_FROM_PLACE', 'PIGEON_FROM_MCP_STARTED_AT', 'PIGEON_VIA_MCP', 'PIGEON_CHECK_CLIENT', 'PIGEON_SEND_ID',
  'PIGEON_PARENT_ID', 'PIGEON_CHAIN', 'PIGEON_COUNT', 'PIGEON_RETRY_OF', 'PIGEON_REPLY_TO', 'PIGEON_FUTURE_SECRET', 'PIGEON_CONFIRM_BIN',
  'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTIGRAVITY_CSRF_TOKEN', 'ANTIGRAVITY_LS_ADDRESS',
  'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'DEEPSEEK_API_KEY', 'MINIMAX_API_KEY',
  'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'CURSOR_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN',
  'OPENCODE_CONFIG_CONTENT', 'GROK_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK', 'GIT_ASKPASS',
  'NODE_OPTIONS', 'NODE_PATH', 'BASH_ENV', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'FAKE_SECRET', 'UNRELATED',
];
const mcp = { ...Object.fromEntries(privateKeys.map(k => [k, 'mock'])), PIGEON_VIA_MCP: '1',
  PIGEON_WORKER_AGENT: 'cursor', PIGEON_TASK_ID: 'pg-previous', PIGEON_BAND: 'b-0123456789' };

test('MCP 看护和二次启动均只继承收件配置，未知工具也不透传；旧任务和发件权限不复用', () => {
  const config = { codex: 'CODEX_HOME', deepseek: 'DSH_HOME', cursor: 'CURSOR_CONFIG_DIR', gemini: 'GEMINI_CLI_HOME',
    opencode: 'OPENCODE_CONFIG_DIR', copilot: 'GH_CONFIG_DIR', antigravity: 'PIGEON_AGY_CLI_HOME' };
  const paths = Object.fromEntries(Object.values(config).map(k => [k, '/mock/' + k]));
  const shared = { PATH: '/mock/bin', HOME: '/mock', TMPDIR: '/mock/tmp', XDG_CONFIG_HOME: '/mock/config',
    XDG_DATA_HOME: '/mock/data', https_proxy: 'http://proxy.invalid', NO_PROXY: '127.0.0.1,localhost',
    NODE_EXTRA_CA_CERTS: '/mock/root.pem', PIGEON_AGY_BIN: '', PIGEON_BIN_DIRS: '/mock/cli' };
  const outer = Object.freeze({ ...shared, ...mcp, ...paths, GROK_HOME: '/mock/grok' });
  for (const agent of [...Object.keys(config), 'minimax', 'claude', 'unknown', 'constructor']) {
    const key = Object.hasOwn(config, agent) && config[agent];
    const expected = key ? { ...shared, [key]: paths[key] } : shared;
    const watch = watcherEnv(agent, outer);
    assert.deepEqual(watch, agent === 'cursor' ? { ...expected, GROK_HOME: outer.GROK_HOME } : expected);
    for (const parent of [watch, outer]) {
      const child = childAgentEnv(agent, band, parent);
      assert.deepEqual(child, { ...expected, PIGEON_BAND: band, PIGEON_WORKER_AGENT: agent });
    }
  }
  assert.deepEqual(watcherEnv(undefined, outer), { ...shared, CODEX_HOME: paths.CODEX_HOME });
  const run = childAgentEnv('codex', 'pg-current1', outer);
  assert.equal(run.PIGEON_TASK_ID, 'pg-current1');
  assert.ok(!('PIGEON_BAND' in run));
  assert.equal(sender(run).agent, 'codex');
  assert.equal(sender(run).session, '');
});

test('终端本家登录按工具拆分，MCP 同名变量不覆盖本机登录，Claude 和 Grok 走独立认证', () => {
  const login = { codex: 'OPENAI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', minimax: 'MINIMAX_API_KEY',
    cursor: 'CURSOR_API_KEY', gemini: 'GEMINI_API_KEY', copilot: 'GITHUB_TOKEN', opencode: 'OPENCODE_API_KEY' };
  const env = { ...Object.fromEntries(Object.values(login).map(k => [k, 'mock'])), ANTHROPIC_API_KEY: 'mock', GROK_API_KEY: 'mock' };
  for (const [agent, key] of Object.entries(login)) {
    const watch = watcherEnv(agent, env);
    assert.deepEqual(watch, { [key]: 'mock' });
    assert.deepEqual(receiverEnv(agent, watch), watch);
    assert.deepEqual(watcherEnv(agent, { ...env, PIGEON_VIA_MCP: '1' }), {});
  }
  assert.deepEqual(watcherEnv('claude', env), {});
  assert.deepEqual(watcherEnv(undefined, env), {});
});

test('Windows 混合大小写不会漏掉系统路径或绕过 MCP，盘符、空格和代理不重写', () => {
  const env = { Path: 'D:\\工具;C:\\Program Files\\bin', SystemRoot: 'C:\\Windows', ComSpec: 'cmd.exe',
    AppData: 'D:\\甲 乙', LocalAppData: 'D:\\本地', UserProfile: 'C:\\Users\\甲', Temp: 'D:\\tmp',
    Pigeon_Home: 'D:\\信 鸽', Pigeon_Settings_File: 'D:\\配置\\settings.json', Https_Proxy: 'http://proxy.invalid' };
  const dirty = { ...env, PiGeOn_Via_McP: '1', openai_api_KEY: 'mock', PiGeOn_FrOm_Agent: 'claude', CodeX_Thread_Id: 'old' };
  assert.deepEqual(receiverEnv('codex', dirty, 'win32'), Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])));
  const posix = { http_proxy: 'http://one.invalid', HTTP_PROXY: 'http://two.invalid' };
  assert.deepEqual(receiverEnv('codex', posix, 'linux'), posix);
  const relative = receiverEnv('codex', { PIGEON_HOME: './data', PIGEON_SETTINGS_FILE: 'test/config' });
  assert.equal(relative.PIGEON_HOME, path.resolve('data'));
  assert.equal(relative.PIGEON_SETTINGS_FILE, path.resolve('test/config'));
});

async function setup(t) {
  const e = makeEnv({ settings: { leads: [{ agent: 'codex', loft: 'local' }],
    agents: { gemini: { added: { places: ['acp'] } } } } });
  t.after(e.cleanup);
  const app = await fakeApp();
  t.after(app.close);
  assert.notEqual(app.port, 47321);
  const file = name => path.join(e.root, name);
  const log = file('witness.jsonl');
  const bin = (name, code) => {
    const script = file(name + '.mjs');
    fs.writeFileSync(script, `#!/usr/bin/env node
      import fs from 'node:fs';
      const { PIGEON_WORKER_AGENT, PIGEON_BAND, PIGEON_TASK_ID, PIGEON_HOME, PIGEON_PORT, PIGEON_SETTINGS_FILE,
        CODEX_HOME, DSH_HOME, NO_PROXY } = process.env;
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name: '${name}', verb: process.argv[2],
        keys: Object.keys(process.env), PIGEON_WORKER_AGENT, PIGEON_BAND, PIGEON_TASK_ID, PIGEON_HOME,
        PIGEON_PORT, PIGEON_SETTINGS_FILE, CODEX_HOME, DSH_HOME, NO_PROXY }) + '\\n');
      ${code}`, { mode: 0o700 });
    return script;
  };
  const env = {
    HOME: e.root, TMPDIR: e.root, PATH: process.env.PATH, NO_PROXY: 'localhost,127.0.0.1',
    PIGEON_HOME: e.pigeonHome, PIGEON_PORT: String(app.port), PIGEON_SETTINGS_FILE: e.settingsFile,
    PIGEON_APP_RUNNING: '1', PIGEON_NO_WAKE: '1', PIGEON_POLL_MS: '50', PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PIGEON_BIN_DIRS: e.root, PIGEON_APPS_DIRS: e.root, PIGEON_CLAUDE_BIN: '',
    CODEX_HOME: e.codexHome, DSH_HOME: file('dsh home'), OPENAI_API_KEY: 'mock', DEEPSEEK_API_KEY: 'mock',
    ANTHROPIC_AUTH_TOKEN: 'mock', GEMINI_API_KEY: 'mock', MINIMAX_API_KEY: 'mock', PIGEON_FUTURE_SECRET: 'mock', UNRELATED: 'mock',
    PIGEON_CODEX_BIN: bin('codex', `await import(${JSON.stringify(pathToFileURL(path.join(FIX, 'fake-codex.mjs')).href)})`),
    PIGEON_DSH_BIN: bin('deepseek', `
      fs.readFileSync(0);
      console.log(JSON.stringify({type:'session', sessionId:'test-session'}));
      console.log(JSON.stringify({type:'final', sessionId:'test-session', reason:{kind:'completed'}, text:'收到'}));`),
    PIGEON_AGY_BIN: bin('antigravity', `
      if (process.argv[2] === 'models') console.log('mock\\tMock');
      else {
        fs.readFileSync(0);
        console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'mock',response:'收到'}}));
      }`),
    PIGEON_MMX_BIN: bin('minimax', `
      fs.readFileSync(0);
      console.log(JSON.stringify({content:[{type:'text',text:'收到'}]}));`),
  };
  const gemini = bin('gemini', `
    process.env.FAKE_ACP_LOG = ${JSON.stringify(file('acp.log'))};
    process.argv.splice(2, 0, 'stream');
    await import(${JSON.stringify(pathToFileURL(path.join(FIX, 'fake-acp.mjs')).href)});`);
  fs.symlinkSync(gemini, file('gemini'));
  return { ...e, env, file, records: () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('真实 MCP → CLI → 看护 → DSH / MiniMax / ACP / Antigravity / Codex，以及直接 queue，均不携带发件凭据', async t => {
  const { env, root, file, records, journal } = await setup(t);
  // 如果看护先继承 NODE_OPTIONS，进入 childAgentEnv 前加载器就已经运行了。
  const marker = file('loaded');
  fs.writeFileSync(file('probe.mjs'), `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(marker)}, process.argv[2] + '\\n')`);
  fs.mkdirSync(file('caller'));
  const child = spawn(process.execPath, [PIGEON, 'mcp', '--client', 'codex', '--place', 'config'], {
    cwd: file('caller'), timeout: 20000, env: { ...env, PIGEON_HOME: '../pigeon',
      PIGEON_SETTINGS_FILE: '../settings.json', NODE_OPTIONS: '--import=' + pathToFileURL(file('probe.mjs')).href,
      CODEX_THREAD_ID: 'source', PIGEON_FROM_AGENT: 'codex', PIGEON_FROM_TITLE: '发件对话', PIGEON_CHAIN: 'old' },
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.stdin.end();
    await closed;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value } = await lines.next();
    assert.ok(value, method);
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    return reply.result;
  }
  await rpc('initialize', { clientInfo: { name: 'codex', version: 'test' } });
  for (const agent of ['deepseek', 'minimax', 'gemini', 'antigravity', 'codex', 'queue']) {
    const queue = agent === 'queue';
    const target = queue ? { to: T.local } : { agent: agent === 'deepseek' ? 'dsh' : agent, title: '检查', cwd: root };
    const result = await rpc('tools/call', { name: queue ? 'pigeon_send' : 'pigeon_new',
      arguments: { ...target, message: '检查', wait: true, timeout_min: 0.1 } });
    const receipt = JSON.parse(result.content[0].text);
    assert.equal(receipt.state, 'home', result.content[0].text);
    assert.equal(journal().notes.find(n => n.band === receipt.band).from.session, 'source');
    const row = records().at(-1);
    assert.equal(row.name, queue ? 'codex' : agent);
    assert.deepEqual(row.keys.filter(k => privateKeys.includes(k)), []);
    for (const k of ['PIGEON_PORT', 'NO_PROXY']) assert.equal(row[k], env[k]);
    // 相对地址按 MCP 进程的真实 cwd 固定，临时目录经符号链接（如 macOS 的 /var）时得到的是真实路径。
    const real = f => path.join(fs.realpathSync(path.dirname(f)), path.basename(f));
    for (const k of ['PIGEON_HOME', 'PIGEON_SETTINGS_FILE']) assert.ok(path.isAbsolute(row[k]) && real(row[k]) === real(env[k]), k);
    assert.equal(row.CODEX_HOME, row.name === 'codex' ? env.CODEX_HOME : undefined);
    assert.equal(row.DSH_HOME, agent === 'deepseek' ? env.DSH_HOME : undefined);
    const worker = !queue && agent !== 'minimax';
    assert.equal(row.PIGEON_WORKER_AGENT, worker ? agent : undefined);
    assert.equal(row.PIGEON_BAND, worker ? receipt.band : undefined);
    assert.equal(row.PIGEON_TASK_ID, undefined);
    if (queue) assert.equal(row.verb, 'queue');
  }
  const models = records().find(r => r.verb === 'models');
  assert.ok(models);
  assert.deepEqual(models.keys.filter(k => privateKeys.includes(k)), []);
  const loaded = fs.readFileSync(marker, 'utf8').split('\n');
  assert.ok(loaded.includes('mcp') && loaded.includes('new'));
  assert.ok(!loaded.includes('_watch'));
});

test('终端 run 沿用 OpenAI 登录，只给新任务编号，其他提供商的密钥不进 Codex', async t => {
  const { env, root, records } = await setup(t);
  const r = await pigeon(['run', '--temp', '--json', '--cwd', root, '--', '检查'], env);
  assert.equal(r.code, 0, r.stderr);
  const row = records().at(-1);
  assert.equal(row.verb, 'exec');
  assert.deepEqual(row.keys.filter(k => privateKeys.includes(k)), ['OPENAI_API_KEY']);
  assert.equal(row.PIGEON_TASK_ID, JSON.parse(r.stdout).id);
  assert.equal(row.PIGEON_WORKER_AGENT, 'codex');
  assert.equal(row.PIGEON_BAND, undefined);
});

test('ACP 登录探测隔离', async t => {
  const { env, records } = await setup(t);
  const r = await pigeon(['agents', 'test', 'gemini', '--places', 'acp', '--json'], { ...env, PIGEON_VIA_MCP: '1' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(records()[0].name, 'gemini');
  assert.deepEqual(records()[0].keys.filter(k => privateKeys.includes(k)), []);
});
