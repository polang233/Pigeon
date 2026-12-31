import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entry = new URL('../../plugin/scripts/mcp.mjs', import.meta.url);
const version = JSON.parse(fs.readFileSync(new URL('../.claude-plugin/plugin.json', entry))).version;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-mcp-entry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data'), settings = path.join(root, 'settings.json');
  fs.mkdirSync(data);
  fs.writeFileSync(settings, JSON.stringify({ leads: [{ agent: 'codex' }] }));
  return { cwd: root, timeout: 15000, encoding: 'utf8', env: {
    HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root, PIGEON_PORT: '59321',
    PIGEON_BIN_DIRS: root, PIGEON_APPS_DIRS: root, PIGEON_SETTINGS_FILE: settings, PIGEON_HOME: data,
    PIGEON_NO_WAKE: '1', PIGEON_SYSTEM_LANGS: 'zh-Hans',
  } };
}

test('MCP 从其他目录启动仍报插件实际版本，并用原 pigeon.mjs 读取回信', t => {
  const opts = fixture(t), band = 'b-1234567890', data = opts.env.PIGEON_HOME;
  fs.mkdirSync(path.join(data, 'answers'));
  fs.writeFileSync(path.join(data, 'answers', band + '.md'), '入口核对');
  fs.writeFileSync(path.join(data, 'journal.json'), JSON.stringify({ version: 1, notes: [
    { band, state: 'home', via: 'queue', to: { agent: 'codex', loft: 'local' }, from: { agent: 'you' } },
  ] }));
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pigeon_read', arguments: { band } } },
  ].map(r => JSON.stringify(r)).join('\n');
  const raw = execFileSync(process.execPath, [fileURLToPath(entry), '--probe'], { ...opts, input });
  const replies = raw.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 2);
  assert.ok(version && version !== '0');
  assert.equal(replies.find(r => r.id === 1).result.serverInfo.version, version);
  assert.equal(JSON.parse(replies.find(r => r.id === 2).result.content[0].text).answer, '入口核对');
});

test('两个 MCP 连接的身份、重新握手和订阅各自独立', t => {
  const code = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { setTimeout as wait } from 'node:timers/promises';
    const { createMcpHandler } = await import(${JSON.stringify(entry.href)});
    const events = [[], []];
    const [a, b] = ['codex', 'cursor'].map((client, i) => createMcpHandler({
      client, place: 'config', watchIntervalMs: 50, notify: msg => events[i].push(msg),
    }));
    const req = (h, method, params = {}) => h({ jsonrpc: '2.0', id: 1, method, params });
    const who = async h => JSON.parse((await req(h, 'tools/call', { name: 'pigeon_whoami' })).result.content[0].text);
    const rules = { uri: 'pigeon://rules' };
    const change = async i => {
      fs.writeFileSync(process.env.PIGEON_HOME + '/dispatch.json', ' '.repeat(i) + '{}');
      for (let n = 0; n < 60 && !events[i].length; n++) await wait(25);
      assert.equal(events[i][0]?.params.uri, rules.uri);
    };
    try {
      await Promise.all([req(a, 'initialize'), req(b, 'initialize')]);
      assert.equal((await who(a)).youAreLead, true);
      assert.equal((await who(b)).youAreLead, false);
      await req(a, 'resources/subscribe', rules);
      await change(0);
      assert.equal(events[1].length, 0);
      await req(b, 'initialize', { clientInfo: { name: 'codex' } });
      assert.equal((await who(b)).you.agent, 'cursor');
      assert.equal((await who(a)).you.agent, 'codex');
      await req(a, 'resources/unsubscribe', rules);
      await req(b, 'resources/subscribe', rules);
      a.stop();
      await change(1);
      assert.equal(events[0].length, 1);
    } finally { a.stop(); b.stop(); }
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', code], fixture(t));
});

test('MCP 读取设备期间可 ping 和取消，取消后不再查下一条会话', { skip: process.platform === 'win32', timeout: 12000 }, async t => {
  const opts = fixture(t), home = opts.cwd;
  const dir = path.join(home, 'daemon');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'hub_test.json'), '{"httpPort":1,"csrfToken":"fixture"}');
  fs.writeFileSync(path.join(home, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.at(-1).endsWith('GetAllCascadeTrajectories')) {
  console.log(JSON.stringify({trajectorySummaries:{
    first:{status:'RUNNING',summary:'第一条'}, second:{status:'RUNNING',summary:'第二条'}
  }}));
} else {
  const id=JSON.parse(process.argv[process.argv.indexOf('--data-binary')+1]).cascadeId;
  fs.appendFileSync('calls',id+'\\n');
  if(fs.existsSync('fast')) console.log(JSON.stringify({steps:[{status:'WAITING',requestedInteraction:{permission:{actionDescription:'读取'}}}]}));
  else {
    process.on('SIGTERM',()=>{fs.writeFileSync('stopped','');process.exit(0)});
    fs.writeFileSync('started','');
    setTimeout(()=>fs.writeFileSync('expired',''),2000);
  }
}
`, {mode:0o700});
  const child = spawn(process.execPath, [fileURLToPath(entry),'--probe'], { cwd:home,
    env:{...opts.env, PATH:home, PIGEON_AGY_HOME:home}, stdio:['pipe','pipe','inherit'] });
  const closed = once(child,'close');
  try {
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const send = (id,method,params) => child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const wait = async file => {
      for(let i=0;i<600 && !fs.existsSync(path.join(home,file));i++) await delay(10);
      assert.ok(fs.existsSync(path.join(home,file)),file);
    };
    send(1,'tools/call',{name:'pigeon_lofts'});
    await wait('started');
    send(2,'ping');
    assert.equal(JSON.parse((await lines.next()).value).id,2);
    assert.ok(!fs.existsSync(path.join(home,'expired')));
    send(undefined,'notifications/cancelled',{requestId:1});
    await wait('stopped');
    assert.equal(fs.readFileSync(path.join(home,'calls'),'utf8'),'first\n');
    fs.writeFileSync(path.join(home,'fast'),'');
    send(3,'tools/call',{name:'pigeon_lofts'});
    child.stdin.end();
    const next = JSON.parse((await lines.next()).value);
    assert.equal(next.id,3);
    const local = JSON.parse(next.result.content[0].text).lofts[0];
    assert.deepEqual(local.sessions.map(s=>[s.id,s.state]),[['first','wait'],['second','wait']]);
    assert.ok((await lines.next()).done);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
});
