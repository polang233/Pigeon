// cd mac && swift build 后由 node --test tests/e2e 收录。单独验包只需本文件和 Node：
// PIGEON_TEST_APP="/路径/Pigeon.app" node --test tests/e2e/verified-handoff.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const app = process.env.PIGEON_TEST_APP;
if (app !== undefined) assert.match(app, /\.app\/?$/, 'PIGEON_TEST_APP 必须指向构建好的 .app');
const root = app ? path.join(fs.realpathSync(app), 'Contents') : fileURLToPath(new URL('../../', import.meta.url));
const binary = app ? path.join(root, 'MacOS/Pigeon') : process.env.PIGEON_TEST_BIN || path.join(root, 'mac/.build/debug/Pigeon');
const resources = app ? path.join(root, 'Resources') : root;
const skip = !app && !fs.existsSync(binary) && '先在 mac 目录执行 swift build';
const read = file => fs.readFileSync(file, 'utf8');

// 只会通过 ACP 回显口令。记录实际收到的内容，避免仅靠 Pigeon 自己报告的匹配结果判断。
const cursor = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { createInterface } = require('node:readline');
// 验证任务应在本轮临时目录中另建空目录，不能直接使用指挥的工作目录。
if (process.argv.length !== 3 || process.argv[2] !== 'acp') process.exit(1);
if (!process.cwd().startsWith(fs.realpathSync(process.env.TMPDIR) + '/pigeon-check-') || fs.readdirSync('.').length) process.exit(1);
setTimeout(() => process.exit(1), 10000).unref();
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const sessionId = 'offline';
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
  if (method === 'session/new') send({ id, result: { sessionId } });
  if (method === 'session/prompt' && params.sessionId === sessionId) {
    const body = params.prompt[0].text;
    const [text] = body.match(/PIGEON-[A-F0-9]{12}\b/);
    fs.writeFileSync(__dirname + '/prompt', body, { flag: 'wx' });
    send({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }
    } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
});
`;

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port === 47321 ? freePort() : port;
}

// 应用和 MCP 各自占一个进程组，超时或断言失败也收走随它们启动的命令。
async function withProcess(command, args, env, run) {
  const child = spawn(command, args, { cwd: env.HOME, env, detached: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  await once(child, 'spawn');
  try {
    return await run(child);
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    await closed;
  }
}

// 直接连接回环地址，不读取调用者的代理设置，也不跟随重定向。
function localApi(origin) {
  return async (route, method = 'GET', body, { status = 200, fromPage = true } = {}) => {
    const data = body && Buffer.from(JSON.stringify(body));
    const req = http.request(origin + route, {
      method, agent: false, signal: AbortSignal.timeout(15000),
      headers: {
        ...(fromPage && { origin }),
        ...(data && { 'content-type': 'application/json', 'content-length': data.length }),
      },
    });
    const response = once(req, 'response');
    req.end(data);
    const [res] = await response;
    let text = '';
    for await (const chunk of res.setEncoding('utf8')) text += chunk;
    assert.equal(res.statusCode, status, `${method} ${route} 应返回 ${status}，实际返回 ${res.statusCode}`);
    return route === '/' ? text : JSON.parse(text);
  };
}

async function withHub(baseEnv, run, { magpiePort = 1 } = {}) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...baseEnv, PIGEON_PORT: String(port), PIGEON_HEADLESS: '1', PIGEON_NO_WAKE: '1', MAGPIE_PORT:String(magpiePort) };
  return withProcess(binary, [], env, async child => {
    // 等自己的进程确认监听成功，端口被抢占时不能向别的服务写数据。
    child.stdout.resume();
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    let log = '';
    try {
      for await (const chunk of child.stderr.iterator({ destroyOnReturn: false })) {
        log += chunk;
        if (log.includes(origin + '/')) break;
      }
    } finally { clearTimeout(timer); }
    child.stderr.resume();
    assert.ok(log.includes(origin + '/'), '应用启动失败或超时：' + log);
    const api = localApi(origin);
    assert.ok(await api('/') === read(path.join(resources, 'web/index.html')), '网页应来自本次构建');
    return run(api, env);
  });
}

async function mcpClient(child) {
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  async function rpc(method, params) {
    const id = ++seq;
    send({ id, method, params });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    try {
      while (true) {
        const { value, done } = await lines.next();
        assert.ok(!done, `MCP 提前退出或超时：${params.name || method}`);
        const message = JSON.parse(value);
        assert.equal(message.jsonrpc, '2.0');
        if (message.method && message.id === undefined) continue;
        assert.equal(message.id, id);
        assert.ifError(message.error);
        return message.result;
      }
    } finally { clearTimeout(timer); }
  }
  const init = await rpc('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'codex', version: '1' },
  });
  assert.equal(init.serverInfo.name, 'pigeon');
  assert.equal(init.protocolVersion, '2025-03-26');
  send({ method: 'notifications/initialized' });
  return async (name, args = {}) => {
    const result = await rpc('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    assert.ok(!result.isError, `${name}：${text}`);
    return JSON.parse(text);
  };
}

// 只解析新配置里 Pigeon 写出的两个 JSON 格式的 TOML 值，不借用源码中的解析器。
function codexEntry(config, wrapper) {
  const section = read(config).split(/^\[mcp_servers\.pigeon\]$/m)[1]?.split(/^\[/m)[0];
  assert.ok(section, '缺少 [mcp_servers.pigeon]');
  const command = JSON.parse(section.match(/^command\s*=\s*(.+)$/m)[1]);
  const args = JSON.parse(section.match(/^args\s*=\s*(.+)$/m)[1]);
  assert.equal(command, wrapper);
  assert.deepEqual(args, ['--client', 'codex', '--place', 'config']);
  const script = path.join(resources, 'plugin/scripts/mcp.mjs');
  assert.ok(read(command).includes("SCRIPT='" + script.replaceAll("'", "'\\''") + "'"), '入口必须指向本次构建的插件');
  return { command, args };
}

test('全新安装：Codex 指挥经 MCP 验证 Cursor ACP，人工验收后重启仍能查看全文', { skip }, async t => {
  for (const file of ['plugin/scripts/pigeon.mjs', 'plugin/scripts/mcp.mjs', 'web/index.html']) {
    assert.ok(fs.statSync(path.join(resources, file)).isFile(), file);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, '新用户 Home'), bin = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'cursor-agent'), cursor, { mode: 0o755 });
  // 环境从空白开始。让应用、插件和配置入口各自按默认值找设置、数据和 Codex 目录。
  const baseEnv = {
    HOME: home, CFFIXED_USER_HOME: home, TMPDIR: dir, PATH: bin + ':/usr/bin:/bin',
    PIGEON_SYSTEM_LANGS: 'zh-Hans',
    PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: path.join(home, 'Applications'),
    PIGEON_APPLICATIONS_DIR: path.join(home, 'Applications'),
    PIGEON_CONFIRM_BIN: '/usr/bin/false', PIGEON_CODEX_BIN: path.join(bin,'not-installed'), PIGEON_APP_RUNNING: '0',
    ...(!app && { PIGEON_PLUGIN_ROOT: path.join(root, 'plugin'), PIGEON_WEB_ROOT: path.join(root, 'web') }),
  };
  const config = path.join(home, '.codex/config.toml');
  const settings = path.join(home, 'Library/Application Support/Pigeon/settings.json');
  const wrapper = path.join(home, '.config/pigeon/pigeon-mcp');
  const leads = [{ agent: 'codex', loft: 'local' }];
  let band, body, answer, verification, review;
  async function note(api) {
    const { notes } = await api('/api/notes');
    assert.equal(notes.length, 1);
    const [n] = notes;
    assert.equal(n.band, band);
    assert.equal(n.from.agent, 'codex');
    assert.equal(n.to.agent, 'cursor');
    assert.equal(n.state, 'home', n.error);
    assert.equal(n.verification.matched, true);
    assert.ok(Number.isSafeInteger(n.verification.retrieved) && n.verification.retrieved >= n.created);
    assert.deepEqual(n.verification, verification);
    return n;
  }

  await withHub(baseEnv, async (api, env) => {
    // 写入前核对原生端和插件各自解析出的路径。失败时避免把已有设置或历史全文打到日志里。
    const paths = await api('/api/mcp');
    assert.equal(paths.clients.codex.configPath, config);
    assert.equal(paths.clients.cursor.configPath, path.join(home, '.cursor/mcp.json'));
    assert.equal(paths.wrapper, wrapper);
    assert.equal(paths.script, path.join(resources, 'plugin/scripts/mcp.mjs'));
    assert.equal(Object.keys(await api('/api/settings')).length, 0);
    assert.equal((await api('/api/notes')).notes.length, 0);
    const initial = await api('/api/agents');
    assert.deepEqual(initial.agents.filter(a => a.added).map(a => a.id), []);
    assert.deepEqual(initial.leads, []);
    assert.equal(initial.wrapper, wrapper);
    assert.equal(initial.wrapperOk, false);
    assert.equal(fs.existsSync(config), false);
    await api('/api/agents/add', 'POST', { agent: 'cursor', places: 'acp' }, { status: 400 });
    assert.equal(fs.existsSync(wrapper), false, '格式错误的 places 不能触发默认 MCP 安装');
    assert.equal(fs.existsSync(paths.clients.cursor.configPath), false);
    for (const [agent, place] of [['codex', 'config'], ['cursor', 'acp']]) {
      const added = await api('/api/agents/add', 'POST', { agent, places: [place] });
      assert.equal(added.ok, true);
      assert.equal(added.settings, true);
    }
    const { agents } = await api('/api/agents');
    assert.equal(agents.find(a => a.id === 'codex').status.config.configured, true);
    const receiver = agents.find(a => a.id === 'cursor');
    assert.deepEqual(receiver.added.places, ['acp']);
    assert.equal(receiver.acp.enabled, true);
    assert.equal(receiver.acp.available, true);
    assert.equal(fs.existsSync(paths.clients.cursor.configPath), false);
    const saved = await api('/api/settings', 'PATCH', { leads });
    assert.deepEqual(saved.leads, leads);
    assert.deepEqual(saved.agents.codex.added.places, ['config']);
    assert.deepEqual(saved.agents.cursor.added.places, ['acp']);
    assert.deepEqual(JSON.parse(read(settings)), saved);

    const { command, args } = codexEntry(config, wrapper);
    await withProcess(command, args, env, async child => {
      const tool = await mcpClient(child);
      const me = await tool('pigeon_whoami');
      assert.equal(me.you.agent, 'codex');
      assert.equal(me.you.place, 'config');
      assert.equal(me.youAreLead, true);
      assert.equal(me.dispatch, 'direct');
      ({ band } = await tool('pigeon_verify', { agent: 'cursor' }));
      assert.match(band, /^b-[a-f0-9]{10}$/);
      const waited = await tool('pigeon_wait', { band });
      assert.equal(waited.state, 'home', waited.error);
      body = read(path.join(bin, 'prompt'));
      answer = waited.answer;
      assert.match(answer, /^PIGEON-[A-F0-9]{12}$/);
      assert.ok(body.includes(answer), '回信必须原样带回发给 Cursor 的口令');
      verification = waited.verification;
      assert.equal(verification.via, 'mcp');
      assert.equal(verification.place, 'config');
      assert.equal(verification.matched, true);
      const full = await tool('pigeon_read', { band });
      for (const result of [waited, full]) {
        assert.equal(result.band, band);
        assert.equal(result.body, body);
        assert.equal(result.answer, answer);
        assert.deepEqual(result.verification, verification);
      }
    });

    const route = `/api/tasks/${band}/review`;
    await api(route, 'POST', { accepted: true }, { status: 403, fromPage: false });
    assert.equal((await note(api)).review, undefined, '验证成功不能替代人工验收');
    ({ review } = await api(route, 'POST', { accepted: true }));
    assert.equal(review.accepted, true);
    assert.ok(review.updated > 0);
    assert.deepEqual((await note(api)).review, review);
  });

  await withHub(baseEnv, async api => {
    const saved = await api('/api/settings');
    assert.deepEqual(saved.leads, leads);
    assert.equal(saved.agents.codex.lastVerified.at, verification.retrieved);
    assert.equal(saved.agents.codex.lastVerified.agent, 'cursor');
    assert.deepEqual((await note(api)).review, review);
    const full = await api('/api/notes/' + band);
    assert.equal(full.band, band);
    assert.equal(full.body, body);
    assert.equal(full.answer, answer);
  });
});

// 使用真实 Hub、插件、MCP 和命令行参数。接收程序只模拟官方 CLI 输出，不使用本机登录。
test('Claude Code 只启用命令行接收，登录前拒收，登录后完成 MCP 往返，关闭后恢复拒收', { skip }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-claude-e2e-'));
  t.after(() => fs.rmSync(dir,{ recursive:true, force:true }));
  const home = path.join(dir,'test home'), bin = path.join(home,'.local/bin');
  fs.mkdirSync(bin,{ recursive:true });
  fs.symlinkSync(process.execPath,path.join(bin,'node'));
  const auth = path.join(home,'logged-in'), calls = path.join(home,'calls');
  const mock = String.raw`
    const fs=require('node:fs'), path=require('node:path');
    const home=process.env.HOME, args=process.argv.slice(2), login=fs.existsSync(path.join(home,'logged-in'));
    if (args.join(' ')==='auth status --json') {
      console.log(JSON.stringify({loggedIn:login, email:'PRIVATE_MARKER'})); process.exit(login?0:1);
    }
    const body=fs.readFileSync(0,'utf8');
    if (!login || !args.includes('-p') || args[args.indexOf('--tools')+1]!=='' || !args.includes('--strict-mcp-config') ||
        !args.includes('--no-session-persistence') || !args.includes('--safe-mode') || fs.readdirSync('.').length) process.exit(1);
    const token=body.match(/PIGEON-[A-F0-9]{12}/)?.[0];
    if (/Private-Channel/.test(JSON.stringify([args,body,process.env,process.cwd()]))) process.exit(1);
    const result=token || (body.includes('只读评审') ? '**通过**\n- 没有写文件' : '');
    fs.appendFileSync(path.join(home,'calls'),JSON.stringify({empty:true,token:!!token})+'\n');
    console.log(JSON.stringify({type:'result', subtype:'success',result,is_error:false,stop_reason:'end_turn',num_turns:1}));
  `;
  fs.writeFileSync(path.join(bin,'claude'), '#!'+process.execPath+'\n'+mock, { mode:0o755 });
  const base = {
    HOME:home, CFFIXED_USER_HOME:home, TMPDIR:dir, PATH:bin+':/usr/bin:/bin', PIGEON_BIN_DIRS:bin,
    PIGEON_SYSTEM_LANGS:'zh-Hans', PIGEON_APPS_DIRS:path.join(home,'Applications'), PIGEON_CONFIRM_BIN:'/usr/bin/false',
    PIGEON_CODEX_BIN:'/usr/bin/false', PIGEON_APP_RUNNING:'0',
    ...(!app && { PIGEON_PLUGIN_ROOT:path.join(root,'plugin'), PIGEON_WEB_ROOT:path.join(root,'web') }),
  };
  await withHub(base,async (api,env) => {
    const config = path.join(home,'.codex/config.toml'), wrapper=path.join(home,'.config/pigeon/pigeon-mcp');
    const readClaude=async () => (await api('/api/agents')).agents.find(a=>a.id==='claude');
    const req={agent:'claude',places:['cli']};
    const initial=await readClaude();
    assert.equal(initial.claudeCode.enabled,false);
    assert.equal((await api('/api/agents/add','POST',req)).ok,true);
    assert.equal(fs.existsSync(wrapper),false);
    const first=await readClaude();
    assert.equal(first.claudeCode.login,'loggedOut');
    assert.doesNotMatch(JSON.stringify(first),/PRIVATE_MARKER/);
    await api('/api/send','POST',{to:{loft:'local',agent:'claude'},text:'never delivered'}, {status:409});
    assert.equal(fs.existsSync(calls),false);
    fs.writeFileSync(auth,'1');
    await api('/api/agents/add','POST',{agent:'codex',places:['config']});
    await api('/api/settings','PATCH',{leads:[{agent:'codex',loft:'local'}]});
    const ready = await readClaude();
    assert.equal(ready.claudeCode.login,'ok');
    const {command,args}=codexEntry(config,wrapper);
    await withProcess(command,args,env,async child => {
      const tool=await mcpClient(child);
      assert.equal((await tool('pigeon_whoami')).youAreLead,true);
      const info=(await tool('pigeon_agents',{agent:'claude'})).agents[0];
      assert.equal(info.canTakeWork,true);
      assert.equal(info.available,true);
      assert.match(info.handoff,/Claude Code CLI/);
      const {band}=await tool('pigeon_verify',{agent:'claude'});
      const result=await tool('pigeon_wait',{band,timeout_min:1});
      assert.equal(result.from.agent,'codex');
      assert.equal(result.to.agent,'claude');
      assert.equal(result.verification.matched,true);
      assert.equal(result.state,'home');
      assert.deepEqual(JSON.parse(read(calls)),{empty:true,token:true});
      // 频道名仅存放在本机发件端点。接收方只能看到原文，不能获得频道名或目录。
      const review={to:{loft:'local',agent:'claude'},channel:'Private-Channel',
        text:'只读评审\n按 Markdown 格式给结论，不需要工具。',title:'只读评审'};
      // 写了不存在的目录就不派，也不退回纯文字
      const missing=await api('/api/send','POST',{...review,cwd:'/Private-Channel'});
      assert.equal(missing.ok,false);
      assert.match(missing.error,/目录/);
      const msg=await api('/api/send','POST',review);
      assert.ok(msg.band);
      const ack=await tool('pigeon_wait',{band:msg.band,timeout_min:1});
      assert.equal(ack.state,'home');
      assert.equal(ack.from.agent,'you');
      assert.equal(ack.from.channel,'Private-Channel');
      assert.equal(ack.to.cwd,undefined);
      assert.equal(ack.to.title,'只读评审');
      assert.equal((await api('/api/notes')).notes.find(n=>n.band===msg.band)?.from.channel,'Private-Channel');
      assert.deepEqual(read(calls).trim().split('\n').map(s=>JSON.parse(s).token),[true,false]);
      await api('/api/agents/remove','POST',req);
      const after=await readClaude();
      assert.equal(after.claudeCode.enabled,false);
      assert.equal(after.claudeCode.login,'unknown');
    });
    assert.equal(fs.existsSync(path.join(home,'Library/Application Support/Claude/claude_desktop_config.json')),false);
  });
});

test('常驻频道：预览不写盘、过期拒绝、Claude 提示命中与撤销，不发送真实任务', { skip }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-route-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const bin = path.join(home,'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath,path.join(bin,'node'));
  // 空白 Mac 上没有 Codex。给原生检测和插件相同的假接收端，防止借用宿主机的实际安装或缓存。
  const codex = path.join(bin,'codex');
  fs.writeFileSync(codex,'#!/bin/sh\ncase "$1" in exec|resume) touch "$HOME/unwanted-turn" ;; esac\nexit 1\n',{mode:0o700});
  const base = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR:home, PATH:bin+':/usr/bin:/bin', PIGEON_CODEX_BIN:codex,
    PIGEON_NO_WAKE:'1', MAGPIE_PORT:'1', PIGEON_BIN_DIRS:bin, PIGEON_APPS_DIRS:bin, PIGEON_APPLICATIONS_DIR:bin,
    PIGEON_SYSTEM_LANGS:'zh-Hans',
    ...(app ? {} : {PIGEON_PLUGIN_ROOT:path.join(root,'plugin'),PIGEON_WEB_ROOT:path.join(root,'web')}) };
  const entry='/api/assistant/images', preview = {action:'preview'};
  const original={id:'first',kw:'test-only',to:'codex@local',when:'保留',on:true,ask:true,customField:'untouched'};
  await withHub(base, async (api,env)=>{
    const hook = prompt=>execFileSync(process.execPath,[path.join(resources,'plugin/scripts/prompt-hint.mjs')],
      {cwd:home,env,input:JSON.stringify({prompt}),encoding:'utf8'}).trim();
    await api(entry,'POST',preview,{status:403,fromPage:false});
    await api(entry,'POST',{...preview,to:'arbitrary'},{status:400});
    await api(entry,'POST',preview,{status:409});
    const settings=await api('/api/settings','PATCH',{
      leads:[{agent:'claude',loft:'local',place:'plugin'}],
      agents:{claude:{added:{places:['plugin']}},codex:{added:{places:['config']}}},
      dispatch:{seeded:2,rules:[original]},perch:{expandedWidth:'compact'}});
    const first=await api(entry,'POST',preview);
    assert.equal(first.operation,'add');
    assert.ok(first.keywords.includes('生图'));
    assert.deepEqual(await api('/api/settings'),settings);
    await api('/api/settings','PATCH',{perch:{expandedWidth:'standard'}});
    await api(entry,'POST',{action:'add',token:first.token},{status:409});
    const latest=await api(entry,'POST',preview);
    await api(entry,'POST',{action:'add',token:latest.token});
    await api(entry,'POST',{action:'add',token:latest.token},{status:409});
    const after = await api('/api/settings');
    assert.equal(after.perch.expandedWidth,'standard');
    assert.deepEqual(after.dispatch.rules[0],original);
    assert.equal(after.dispatch.rules.length,2);
    assert.deepEqual(after.leads,settings.leads);
    assert.deepEqual(after.agents,settings.agents);
    const hit=await api('/api/dispatch/suggest','POST',{text:'生图',from:'claude@local'});
    assert.equal(hit.suggested,'codex@local');
    assert.equal(hit.rule,'pigeon-image');
    assert.match(hook('请生图，方形小图标'),/pigeon:codex-delegation/);
    assert.match(hook('請生圖，作為封面'),/pigeon:codex-delegation/);
    assert.equal(hook('不要转派，只讨论生图方案'),'');
    assert.match(hook('Can you generate an image of an orchard?'),/pigeon:codex-delegation/);
    assert.equal(hook('Generate an API client for Docker image metadata'),'');
    for (const [text, matched] of [['Create an image of a tree',true],['Generate an API client for Docker image metadata',false]]) {
      const s=await api('/api/dispatch/suggest','POST',{text,from:'claude@local'});
      assert.equal(s.rule==='pigeon-image',matched);
    }
    assert.equal(hook('阅读当前文档'),'');
    assert.equal((await api('/api/notes')).notes.length,0);
    assert.equal(fs.existsSync(path.join(home,'unwanted-turn')),false,'提示命中和预览均不执行模型任务');
    const undo=await api(entry,'POST',preview);
    assert.equal(undo.operation,'remove');
    await api(entry,'POST',{action:'remove',token:undo.token});
    assert.deepEqual((await api('/api/settings')).dispatch.rules,[original]);
    assert.equal(hook('请生图'),'');
    await api('/api/settings','PATCH',{dispatch:{rules:[{...original,id:'pigeon-image'}]}});
    await api(entry,'POST',preview,{status:409});
  });
});

test('助手试画：同源票据、模拟插件调用、真实收件箱解码、重启与重复派单保护', { skip }, async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-image-')));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const bin = path.join(home,'bin'), codex = path.join(bin,'codex');
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath,path.join(bin,'node'));
  // 验证 CLI 子进程与宿主读的是同一个文件。图片内容为两像素固定夹具，不触及真实模型。
  fs.writeFileSync(codex,String.raw`#!/usr/bin/env node
const fs=require('node:fs'), path=require('node:path'), a=process.argv.slice(2);
if (a[0]==='login') { console.log('Logged in using ChatGPT');process.exit(0); }
if (a[0]!=='exec' || !a.includes('--ephemeral') || !a.includes('--add-dir')) process.exit(2);
fs.appendFileSync(path.join(process.env.HOME,'calls'),'1');
const folder=a[a.indexOf('--add-dir')+1];
fs.writeFileSync(path.join(folder,'proof.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGOoaOph+M8AAAmPAobDVN1JAAAAAElFTkSuQmCC','base64'));
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'fixture'}}));
console.log(JSON.stringify({type:'turn.completed'}));`,{mode:0o700});
  const env = { HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:bin+':/usr/bin:/bin',PIGEON_CODEX_BIN:codex,
    PIGEON_BIN_DIRS:bin,PIGEON_APPS_DIRS:bin,PIGEON_APPLICATIONS_DIR:bin,PIGEON_SYSTEM_LANGS:'zh-Hans',
    ...(app?{}:{PIGEON_PLUGIN_ROOT:path.join(root,'plugin'),PIGEON_WEB_ROOT:path.join(root,'web')}) };
  const route='/api/assistant/image-trial', prepare={action:'prepare'};
  let id;
  await withHub(env,async (api,vars)=>{
    await api(route,'POST',prepare,{status:403,fromPage:false});
    await api(route,'POST',{...prepare,path:'/outside'},{status:400});
    await api(route,'POST',{action:'inspect',id:'../private'},{status:400});
    await api('/api/version/check','POST',{},{status:403,fromPage:false});
    await api('/api/version/check','POST',{url:'https://example.invalid/'},{status:400});
    await api('/api/settings','PATCH',{
      connect:{v:1},leads:[{agent:'claude',loft:'local',place:'plugin'}],
      agents:{claude:{added:{places:['plugin']}},codex:{added:{places:['config']}}},
      dispatch:{seeded:2,rules:[{id:'pigeon-image',when:'生图',kw:'信鸽',to:'codex@local',mode:'must',on:true,ask:false}]}});
    const unclaimed=await api(route,'POST',prepare);
    const cancel={action:'cancel',id:unclaimed.id};
    await api(route,'POST',cancel);
    await api(route,'POST',cancel,{status:409});
    assert.throws(()=>execFileSync(process.execPath,[path.join(resources,'plugin/scripts/pigeon.mjs'),'image-check',unclaimed.id,'--json'],
      {cwd:home,env:{...vars,CLAUDE_CODE_SESSION_ID:'fixture-session'},stdio:['ignore','pipe','pipe'],timeout:15000}),
      error=>error.status===64);
    ({id}=await api(route,'POST',prepare));
    assert.match(id,/^pg-pic[a-f0-9]{16}$/);
    const invoke=()=>execFileSync(process.execPath,[path.join(resources,'plugin/scripts/pigeon.mjs'),'image-check',id,'--json'],
      {cwd:home,env:{...vars,CLAUDE_CODE_SESSION_ID:'fixture-session'},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000});
    assert.equal(fs.existsSync(path.join(home,'calls')),false);
    const result=JSON.parse(invoke());
    assert.equal(result.status,'done');assert.equal(result.id,id);
    assert.equal(result.files.length,1); assert.deepEqual(result.copied,[]);
    assert.throws(invoke,err=>err.status===64);
    await api(route,'POST',{action:'cancel',id},{status:409});
    assert.equal(read(path.join(home,'calls')),'1');
    const meta=(await api('/api/runs')).runs.find(r=>r.id===id);
    assert.equal(meta.imageCheck,true);
    assert.equal(meta.from.agent,'claude');assert.equal(meta.temp,true);
    assert.equal(fs.existsSync(meta.cwd),false);
  });
  await withHub(env,async api=>{
    const proof=await api(route,'POST',{action:'inspect',id});
    assert.equal(proof.state,'ready',JSON.stringify(proof).slice(0,140));
    assert.equal(proof.images.length,1);
    const [img]=proof.images;
    assert.deepEqual([img.name,img.width,img.height],['proof.png',2,1]);
    assert.match(img.thumbnail,/^data:image\/jpeg;base64,/);
    assert.equal(JSON.stringify(proof).includes(home),false);
    const run=(await api('/api/runs')).runs.find(r=>r.id===id);
    fs.writeFileSync(run.outputs[0],'not a picture');
    assert.equal((await api(route,'POST',{action:'inspect',id})).state,'invalid');
  });
});

test('助手使用独立的模拟网关，查询许可、顾问授权和单次文本请求互相分开', {skip}, async t => {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-gateway-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const model='fixture/text-1', events=[];
  const port=await freePort();
  const server=http.createServer(async (req,res)=>{
    const chunks=[];for await(const c of req) chunks.push(c);
    events.push({path:req.url,body:Buffer.concat(chunks).toString(),auth:req.headers.authorization});
    const message={role:'assistant',content:JSON.stringify({intent:'connect',text:'请先查看接入页。'})};
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify(req.url==='/v1/models'?{data:[{id:model}]}:{model,object:'chat.completion',choices:[{index:0,finish_reason:'stop',message}]}));
  });
  server.listen(port,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const bin=path.join(home,'bin');fs.mkdirSync(bin);fs.symlinkSync(process.execPath,path.join(bin,'node'));
  const env={HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:bin+':/usr/bin:/bin',
    PIGEON_BIN_DIRS:bin,PIGEON_APPS_DIRS:bin,PIGEON_APPLICATIONS_DIR:bin,PIGEON_SYSTEM_LANGS:'zh-Hans',
    ...(app?{}:{PIGEON_PLUGIN_ROOT:path.join(root,'plugin'),PIGEON_WEB_ROOT:path.join(root,'web')})};
  await withHub(env,async api=>{
    const route='/api/assistant/advice',request={agent:'magpie',model,message:'如何接入？',lang:'zh-Hans',facts:['node-ready'],gatewayPort:port};
    const patch=data=>api('/api/settings','PATCH',data);
    await patch({integrations:{magpie:{enabled:true}},advisor:{enabled:true,magpie:false}});
    await api(route,'POST',request,{status:403});
    await patch({advisor:{enabled:true,magpie:true}});
    await api(route,'POST',{...request,gatewayPort:1},{status:503});
    assert.equal(events.length,0);
    const result=await api(route,'POST',request);
    assert.deepEqual([result.text,result.intent,result.agent],['请先查看接入页。','connect','magpie']);
    assert.deepEqual(events.map(x=>x.path),['/v1/models','/v1/chat/completions']);
    const payload=JSON.parse(events[1].body);
    assert.equal(payload.model,model);
    assert.equal(payload.messages.length,1);
    assert.equal(payload.tools,undefined);
    assert.ok(events.every(x=>!x.auth && !x.body.includes(home)));
    await patch({integrations:{magpie:{enabled:false}}});
    await api(route,'POST',request,{status:403});
    assert.equal(events.length,2);
  },{magpiePort:port});
});

test('频道 OpenCode 续聊只收根任务号，跨重启不重开，不暴露会话原号，撤权后拒收', {skip}, async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-session-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const bin=path.join(home,'bin'), cwd=path.join(home,'demo project'), id='private-opencode-handle';
  fs.mkdirSync(bin);fs.mkdirSync(cwd);fs.symlinkSync(process.execPath,path.join(bin,'node'));
  fs.writeFileSync(path.join(bin,'opencode'),String.raw`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const sessionId='private-opencode-handle';
const send=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));
const update=text=>send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
let resumed=false;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {method,id,params}=JSON.parse(line);
  fs.appendFileSync(path.join(process.env.HOME,'seen.txt'),method+'\n');
  if (method==='initialize') return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  if (method==='session/new') return send({id,result:{sessionId}});
  if (method==='session/load') {
    if (params.cwd!==process.cwd() || params.sessionId!==sessionId) process.exit(2);
    resumed=true; update('old-message'); return send({id,result:{}});
  }
  if (method==='session/prompt') { update(resumed?'second':'first'); send({id,result:{stopReason:'end_turn'}}); }
});`,{mode:0o700});
  const env={HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:bin+':/usr/bin:/bin',PIGEON_BIN_DIRS:bin,
    PIGEON_APPS_DIRS:bin,PIGEON_APPLICATIONS_DIR:bin,PIGEON_SYSTEM_LANGS:'zh-Hans',
    ...(app?{}:{PIGEON_PLUGIN_ROOT:path.join(root,'plugin'),PIGEON_WEB_ROOT:path.join(root,'web')})};
  const send=async (api,session='')=>{
    const made=await api('/api/send','POST',{to:{agent:'opencode',loft:'local',session}, text:'fixture',...(session?{}:{cwd})});
    assert.equal(made.ok,true,made.error);
    for(let i=0;i<80;i++){
      const notes=await api('/api/notes');
      assert.equal(JSON.stringify(notes).includes(id),false);
      const row=notes.notes.find(n=>n.band===made.band);
      if (row && ['home','lost','refused','stopped'].includes(row.state)){
        assert.equal(row.state,'home',row.error);
        assert.equal(row.to.cwd,cwd);
        assert.equal(row.to.acpResume,true);
        assert.equal(row.to.session,session||row.band);
        const full=await api('/api/notes/'+row.band);
        assert.equal(full.answer,session?'second':'first');
        return row.band;
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.fail('未等到本轮隔离回执');
  };
  let band;
  await withHub(env,async api=>{
    await api('/api/agents/add','POST',{agent:'opencode',places:['acp']});
    await api('/api/settings','PATCH',{agents:{opencode:{resume:true,resumeSince:Date.now()}}});
    await api('/api/send','POST',{to:{agent:'opencode',loft:'local',session:id},text:'no'},{status:400});
    band=await send(api);
  });
  await withHub(env,async api=>{
    await send(api,band);
    await api('/api/settings','PATCH',{agents:{opencode:{resume:false}}});
    await api('/api/send','POST',{to:{agent:'opencode',loft:'local',session:band},text:'no'},{status:400});
  });
  const calls=read(path.join(home,'seen.txt')).trim().split('\n');
  assert.equal(calls.filter(m=>m==='session/new').length,1);
  assert.equal(calls.filter(m=>m==='session/load').length,1);
  assert.equal(calls.filter(m=>m==='session/prompt').length,2);
});

test('安装包冷启动：列表中断后恢复一次，空目录不冒充登录，Copilot CLI 停用不影响 VS Code', { skip }, async t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'pigeon-startup-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  for(const sub of ['bin','.codex','.claude','.copilot','Library/Application Support/Code/User'])
    fs.mkdirSync(path.join(home,sub),{recursive:true});
  const bin=path.join(home,'bin'), attempts=path.join(home,'attempts');
  // 只让首次查询列表的测试子进程自我终止。后续都使用随包脚本和当前 Node。
  fs.writeFileSync(path.join(bin,'node'),`#!/bin/sh
if [ "$2" = agents ] && [ "$3" = list ]; then
  if [ ! -e "$HOME/attempts" ]; then
    echo first > "$HOME/attempts"
    kill -TERM $$
    exit 15
  fi
  echo next >> "$HOME/attempts"
fi
exec "${process.execPath}" "$@"
`, {mode:0o700});
  const cli=path.join(home,'.copilot/mcp-config.json');
  const vs=path.join(home,'Library/Application Support/Code/User/mcp.json');
  const prefs=path.join(home,'.copilot/settings.json');
  const other={command:'other-test',args:['example']};
  fs.writeFileSync(vs,JSON.stringify({servers:{other}}));
  const env={HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,PATH:bin+':/usr/bin:/bin',PIGEON_BIN_DIRS:bin,
    PIGEON_APPS_DIRS:bin,PIGEON_APPLICATIONS_DIR:bin,PIGEON_CODEX_BIN:path.join(bin,'not-present'),
    PIGEON_CONFIRM_BIN:'/usr/bin/false',PIGEON_APP_RUNNING:'0',PIGEON_SYSTEM_LANGS:'zh-Hans',
    ...(!app&&{PIGEON_PLUGIN_ROOT:path.join(root,'plugin'),PIGEON_WEB_ROOT:path.join(root,'web')})};
  const request=places=>({agent:'copilot',places});
  const getStatus=async api=>(await api('/api/agents')).agents.find(x=>x.id==='copilot').status;
  await withHub(env,async api=>{
    const list=await api('/api/agents');
    assert.deepEqual(read(attempts).trim().split('\n'),['first','next']);
    for(const name of ['claude','codex']) assert.equal(list.agents.find(x=>x.id===name).detected,false);
    for(const places of [['cli-mcp'],['config']]){
      const body=request(places);
      const plan=await api('/api/agents/plan','POST',body);
      assert.match(plan.preview,/^[a-f0-9]{64}$/);
      assert.equal((await api('/api/agents/add','POST',{...body,preview:plan.preview})).ok,true);
    }
    assert.equal((await getStatus(api))['cli-mcp'].configured,true);
    assert.deepEqual(JSON.parse(read(vs)).servers.other,other);
    fs.writeFileSync(prefs,JSON.stringify({disabledMcpServers:['pigeon']}));
    const status=await getStatus(api);
    assert.equal(status['cli-mcp'].configured,false);
    assert.equal(status['cli-mcp'].disabled,true);
    assert.equal(status.config.configured,true);
    await api('/api/agents/test','POST',request(['cli-mcp']),{status:409});
    await api('/api/assistant/advice','POST',{}, {fromPage:false,status:403});
  });
  await withHub(env,async api=>{
    const status=await getStatus(api);
    assert.equal(status.config.configured,true);
    assert.equal(status['cli-mcp'].disabled,true);
    await api('/api/agents/remove','POST',request(['config','cli-mcp']));
    assert.equal(fs.existsSync(cli),false);
    assert.deepEqual(JSON.parse(read(vs)),{servers:{other}});
    assert.deepEqual(JSON.parse(read(prefs)),{disabledMcpServers:['pigeon']});
  });
});
