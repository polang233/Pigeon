// 添加 agent、台账、还原、旧开关迁移、MCP 认身份和权限。
// 全部经子进程跑（HOME 指到临时目录），不在测试进程里直接 import connect.mjs：那样 os.homedir() 是真的主目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { makeEnv, deadPort, PIGEON } from './helpers.mjs';

function env0(settings = {}) {
  const e = makeEnv({ settings });
  e.env.PIGEON_APPS_DIRS = path.join(e.root, 'Applications');
  e.env.PIGEON_BIN_DIRS = path.join(e.root, 'bin');
  fs.mkdirSync(e.env.PIGEON_APPS_DIRS, { recursive: true });
  delete e.env.CLAUDE_CODE_SESSION_ID;
  e.cli = (...args) => {
    const r = spawnSync(process.execPath, [PIGEON, ...args], { env: e.env, encoding: 'utf8' });
    let json = null; try { json = JSON.parse(r.stdout); } catch {}
    return { code: r.status, out: r.stdout, err: r.stderr, json };
  };
  e.file = rel => path.join(e.root, rel);
  e.settings = () => JSON.parse(fs.readFileSync(e.settingsFile, 'utf8'));
  return e;
}

// 一次 MCP 会话：发完所有请求后关掉输入，服务端把在跑的都回完再退出
function mcp(e, args, reqs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PIGEON, 'mcp', ...args], { env: e.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { err += c; });
    child.on('error', reject);
    child.on('close', () => {
      const msgs = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
      resolve({ byId: id => msgs.find(m => m.id === id), msgs, err });
    });
    for (const r of reqs) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n');
    child.stdin.end();
  });
}
const init = (name = 'test-client') => ({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name, version: '9.9' } } });
const call = (id, name, args = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });
const body = m => JSON.parse(m.result.content[0].text);

const CURSOR = '{\n  // 我自己的\n  "mcpServers": {\n    "mine": { "command": "x", "args": ["--a"] } // 别动\n  },\n  "theme": "dark"\n}\n';
const TOML = 'model = "gpt-5"\n\n# 我的服务\n[mcp_servers.mine]\ncommand = "x"\n\n[profiles.fast]\nmodel = "mini"\n';

test('添加 Cursor：只多那一项，注释格式都在；移除后逐字节一样；台账里两笔', () => {
  const e = env0();
  try {
    fs.mkdirSync(e.file('.cursor'));
    fs.writeFileSync(e.file('.cursor/mcp.json'), CURSOR);
    const plan = e.cli('agents', 'plan', 'cursor', '--json').json;
    assert.equal(plan.ok, true);
    assert.equal(plan.files[0].before, CURSOR);
    assert.match(plan.files[0].after, /"pigeon": \{/);
    assert.equal(fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8'), CURSOR, '看一眼不写');

    const add = e.cli('agents', 'add', 'cursor', '--send', 'no', '--json').json;
    assert.equal(add.ok, true, JSON.stringify(add));
    const after = fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8');
    assert.equal(after, plan.files[0].after);
    assert.ok(after.includes('// 我自己的') && after.includes('// 别动') && after.includes('"theme": "dark"'));
    assert.match(after, /"args": \["--client", "cursor", "--place", "config"\]/);
    assert.ok(fs.existsSync(path.join(e.pigeonHome, 'pigeon-mcp')), '写了入口脚本');
    const s = e.settings();
    assert.deepEqual(s.agents.cursor.added.places, ['config']);
    assert.equal(s.agents.cursor.mcp.send, 'no');
    assert.equal(s.keepMe.x, 1);

    const rm = e.cli('agents', 'remove', 'cursor', '--json').json;
    assert.equal(rm.ok, true);
    assert.equal(fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8'), CURSOR);
    assert.equal(e.settings().agents.cursor.added, null);
    assert.equal(e.settings().agents.cursor.mcp.send, 'no', '移除不丢它的设置，再加回来还在');

    const list = e.cli('changes', 'list', '--json').json.changes;
    assert.equal(list.length, 2);
    assert.deepEqual(list.map(c => c.op), ['remove', 'add']);
    const show = e.cli('changes', 'show', list[1].id, '--json').json;
    assert.equal(show.beforeText, CURSOR);
    assert.equal(show.afterText, after);
    assert.equal(fs.readdirSync(e.file('.cursor')).length, 1, '别人的目录里没留备份');
  } finally { e.cleanup(); }
});

test('还原：文件没被动过就整份换回；用户后来改过就只撤 Pigeon 那一项', () => {
  const e = env0({ connect: { v: 1 }, agents: { codex: { added: { at: 1, places: [], by: 'migrated' } } } });
  try {
    fs.writeFileSync(path.join(e.codexHome, 'config.toml'), TOML, { mode: 0o600 });
    fs.mkdirSync(e.file('.cursor'));
    fs.writeFileSync(e.file('.cursor/mcp.json'), CURSOR);
    e.cli('agents', 'add', 'codex', '--json');
    e.cli('agents', 'add', 'cursor', '--json');
    const toml = fs.readFileSync(path.join(e.codexHome, 'config.toml'), 'utf8');
    assert.ok(toml.startsWith(TOML), 'TOML 只在后面加了一张表');
    assert.match(toml, /\n\[mcp_servers\.pigeon\]\ncommand = ".*pigeon-mcp"\nargs = \["--client", "codex", "--place", "config"\]\n$/);
    assert.equal(fs.statSync(path.join(e.codexHome, 'config.toml')).mode & 0o777, 0o600, '权限照旧');

    // 用户事后改了 Cursor 的配置
    const edited = fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8').replace('"theme": "dark"', '"theme": "light"');
    fs.writeFileSync(e.file('.cursor/mcp.json'), edited);

    const [cur, cx] = e.cli('changes', 'list', '--json').json.changes;
    assert.equal(cur.now, 'changed');
    assert.equal(cx.now, 'same');
    const r1 = e.cli('changes', 'restore', cx.id, '--json').json;
    assert.equal(r1.how, 'whole');
    assert.equal(fs.readFileSync(path.join(e.codexHome, 'config.toml'), 'utf8'), TOML);
    const r2 = e.cli('changes', 'restore', cur.id, '--json').json;
    assert.equal(r2.how, 'surgical', JSON.stringify(r2));
    assert.equal(fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8'), CURSOR.replace('"theme": "dark"', '"theme": "light"'), '用户后来的改动留着');
    assert.equal(e.settings().agents.cursor.added, null, '还原掉添加，Cursor 就不算已添加了');
    assert.ok(e.settings().agents.codex.added, '早就添加了的 Codex 不靠 MCP 也能接活，还算已添加');
    assert.deepEqual(e.settings().agents.codex.added.places, []);
    const again = e.cli('changes', 'restore', cur.id, '--json');
    assert.equal(again.json.ok, false, '同一笔不还原两次');
    assert.equal(e.cli('changes', 'list', '--json').json.changes.length, 4, '还原也记一笔');
  } finally { e.cleanup(); }
});

test('空的配置文件、新建的文件、链接：移除后和原来一样', () => {
  const e = env0();
  try {
    fs.mkdirSync(e.file('.gemini/config'), { recursive: true });
    fs.writeFileSync(e.file('.gemini/config/mcp_config.json'), '');
    // Cursor 的配置是个链接，指到别处
    fs.mkdirSync(e.file('dotfiles'));
    fs.writeFileSync(e.file('dotfiles/cursor-mcp.json'), '{\n  "mcpServers": {}\n}\n', { mode: 0o640 });
    // umask 077 会收窄创建权限。明确建立原来就可供同组读取的夹具，再断言添加、移除都不改变它。
    fs.chmodSync(e.file('dotfiles/cursor-mcp.json'), 0o640);
    fs.mkdirSync(e.file('.cursor'));
    fs.symlinkSync(e.file('dotfiles/cursor-mcp.json'), e.file('.cursor/mcp.json'));
    for (const a of ['antigravity', 'cursor', 'gemini']) assert.equal(e.cli('agents', 'add', a, '--json').json.ok, true, a);
    assert.ok(fs.lstatSync(e.file('.cursor/mcp.json')).isSymbolicLink(), '链接还是链接');
    assert.match(fs.readFileSync(e.file('dotfiles/cursor-mcp.json'), 'utf8'), /"mcpServers": \{\n {4}"pigeon"/);
    assert.equal(fs.statSync(e.file('dotfiles/cursor-mcp.json')).mode & 0o777, 0o640);
    assert.ok(fs.existsSync(e.file('.gemini/settings.json')), 'Gemini CLI 的配置是新建的');
    for (const a of ['antigravity', 'cursor', 'gemini']) e.cli('agents', 'remove', a, '--json');
    assert.equal(fs.readFileSync(e.file('.gemini/config/mcp_config.json'), 'utf8'), '');
    assert.equal(fs.readFileSync(e.file('dotfiles/cursor-mcp.json'), 'utf8'), '{\n  "mcpServers": {}\n}\n');
    assert.equal(fs.statSync(e.file('dotfiles/cursor-mcp.json')).mode & 0o777, 0o640);
    assert.ok(!fs.existsSync(e.file('.gemini/settings.json')), '新建的文件删掉');
  } finally { e.cleanup(); }
});

test('旧版的 .pigeon-bak 挪进台账，只能确认后整份换回', () => {
  const e = env0();
  try {
    fs.mkdirSync(e.file('.cursor'));
    fs.writeFileSync(e.file('.cursor/mcp.json'), '{"mcpServers":{"pigeon":{"command":"/old"}}}');
    fs.writeFileSync(e.file('.cursor/mcp.json.pigeon-bak'), '{"mcpServers":{}}');
    const list = e.cli('changes', 'list', '--json').json.changes;
    assert.equal(list.length, 1);
    assert.equal(list[0].op, 'legacy');
    assert.ok(!fs.existsSync(e.file('.cursor/mcp.json.pigeon-bak')), '旧备份从别人的目录里挪走了');
    const no = e.cli('changes', 'restore', list[0].id, '--json').json;
    assert.equal(no.ok, false);
    assert.equal(no.needForce, true);
    const yes = e.cli('changes', 'restore', list[0].id, '--force', '--json').json;
    assert.equal(yes.ok, true);
    assert.equal(fs.readFileSync(e.file('.cursor/mcp.json'), 'utf8'), '{"mcpServers":{}}');
  } finally { e.cleanup(); }
});

test('旧开关的用户：已经在用的自动算已添加，原来的设置不动', async () => {
  const e = env0({ devices: { off: { local: ['deepseek'] } }, agents: { deepseek: { timeoutMin: 7 } } });
  try {
    e.env.PIGEON_PORT = String(await deadPort());
    delete e.env.PIGEON_CLAUDE_BIN;
    fs.mkdirSync(e.env.PIGEON_BIN_DIRS);
    fs.writeFileSync(e.file('bin/claude'), '#!/bin/sh\ntouch "$HOME/unexpected-login"\n', { mode: 0o755 });
    for (const a of ['ChatGPT.app', 'DeepSeek Harness.app']) fs.mkdirSync(path.join(e.env.PIGEON_APPS_DIRS, a));
    fs.mkdirSync(e.file('.cursor'));
    fs.writeFileSync(e.file('.cursor/mcp.json'), '{"mcpServers":{"pigeon":{"command":"/x/.pigeon/pigeon-mcp","args":["--client","cursor"]}}}');
    const r = e.cli('agents', 'list', '--json').json;
    const s = e.settings();
    assert.equal(s.connect.v, 1);
    assert.deepEqual(Object.keys(s.agents).filter(k => s.agents[k].added).sort(), ['claude', 'codex', 'cursor', 'deepseek']);
    assert.deepEqual(s.agents.claude.added.places, ['plugin']);
    assert.deepEqual(r.agents.find(a => a.id === 'claude').claudeCode,
      { enabled: false, available: true, login: 'unknown', source: 'cli' });
    assert.ok(!fs.existsSync(e.file('unexpected-login')));
    assert.deepEqual(s.agents.cursor.added.places, ['config']);
    assert.equal(s.agents.deepseek.timeoutMin, 7);
    assert.deepEqual(s.devices.off.local, ['deepseek']);
    assert.equal(r.agents.find(a => a.id === 'cursor').status.config.old, true, '旧写法（没有 --place）认得出来');
    // 第二次不再迁移：用户移除了的不会又冒出来
    e.cli('agents', 'remove', 'deepseek', '--json');
    e.cli('agents', 'list', '--json');
    assert.equal(e.settings().agents.deepseek.added, null);
    assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'changes')), '迁移和移除 DSH 都没碰别人的文件');
  } finally { e.cleanup(); }
});

test('MCP 认身份：配置里的 --client、握手的名字、认不出的；握手记下来给“试一下”', async () => {
  const e = env0({ lead: { kind: 'agent', agent: 'gemini', loft: 'local' } });
  try {
    const a = await mcp(e, ['--client', 'gemini', '--place', 'config'], [init('gemini-cli-mcp-client'), call(2, 'pigeon_whoami')]);
    assert.match(a.byId(1).result.instructions, /你是：Gemini CLI（config）/);
    assert.match(a.byId(1).result.instructions, /你就是指挥/);
    const w = body(a.byId(2));
    assert.equal(w.you.agent, 'gemini');
    assert.equal(w.youAreLead, true);
    assert.equal(w.dispatch, 'direct');

    const b = await mcp(e, [], [init('Cursor'), call(2, 'pigeon_whoami')]);
    assert.equal(body(b.byId(2)).you.agent, 'cursor');
    assert.equal(body(b.byId(2)).dispatch, 'ask');

    const c = await mcp(e, [], [init('some-new-editor'), call(2, 'pigeon_whoami')]);
    assert.equal(body(c.byId(2)).you.agent, '');
    assert.match(c.byId(1).result.instructions, /认不出你是哪个 agent/);

    const seen = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'mcp-seen.json'), 'utf8'));
    assert.equal(seen.gemini.clientName, 'gemini-cli-mcp-client');
    assert.equal(seen.gemini.place, 'config');
    assert.equal(seen.cursor.from, 'handshake');
    assert.equal(seen._unknown.clientName, 'some-new-editor');

    // 默认设置下没有免确认的 MCP 指挥：Claude Desktop 不能跳过确认
    const eDef = env0({});
    try {
      const cd = await mcp(eDef, ['--client', 'claude', '--place', 'desktop'], [init('claude-ai'), call(2, 'pigeon_whoami')]);
      const cw = body(cd.byId(2));
      assert.equal(cw.youAreLead, false, '默认设置下 Claude Desktop 不是指挥');
      assert.equal(cw.dispatch, 'ask', '默认设置下 Claude Desktop 派活要先问');
    } finally { eDef.cleanup(); }

    // 即使 Codex 是指挥，仅凭 MCP 握手自报名字（没带 --client）也不能免确认
    const eHs = env0({ leads: [{ agent: 'codex', loft: 'local' }] });
    try {
      const hs = await mcp(eHs, [], [init('codex'), call(2, 'pigeon_whoami')]);
      const hw = body(hs.byId(2));
      assert.equal(hw.you.agent, 'codex');
      assert.equal(hw.youAreLead, false, '握手自报不能当成指挥');
      assert.equal(hw.dispatch, 'ask', '握手自报不能免确认');
      const hsSeen = JSON.parse(fs.readFileSync(path.join(eHs.pigeonHome, 'mcp-seen.json'), 'utf8'));
      assert.equal(hsSeen.codex.from, 'handshake');
    } finally { eHs.cleanup(); }

    // “试一下”自己握手，不算它连上来过
    const t = e.cli('agents', 'test', 'windsurf', '--json').json;
    assert.equal(t.ok, false, '入口脚本还没写');
    e.cli('agents', 'add', 'windsurf', '--json');
    const t2 = e.cli('agents', 'test', 'windsurf', '--json').json;
    assert.equal(t2.ok, true, JSON.stringify(t2));
    assert.ok(t2.tools.includes('pigeon_conversation'));
    assert.equal(t2.seen, null);
  } finally { e.cleanup(); }
});

test('MCP 权限：不让派活的被拒；读别家对话默认不行，打开后打码、记一笔', async () => {
  const e = env0({ agents: { cursor: { added: { places: ['config'] }, mcp: { send: 'no' } }, windsurf: { mcp: { read: 'masked' } } } });
  try {
    const n = await mcp(e, ['--client', 'cursor'], [init(), call(2, 'pigeon_new', { agent: 'dsh', title: 't', message: 'm' }), call(3, 'pigeon_conversation', { id: 'abc' })]);
    assert.equal(n.byId(2).result.isError, true);
    assert.match(body(n.byId(2)).error, /不能往外派活/);
    assert.match(body(n.byId(3)).error, /没允许/);

    const sid = '0123abcd-0000-4000-8000-000000000001';
    fs.mkdirSync(e.file('.claude/projects/-tmp-x'), { recursive: true });
    const line = (type, content) => JSON.stringify({ type, message: { role: type, content } });
    fs.writeFileSync(e.file(`.claude/projects/-tmp-x/${sid}.jsonl`), [
      line('user', '<system-reminder>不算</system-reminder>'),
      line('user', '帮我部署，key 是 sk-abcdefghijklmnopqrstuvwxyz123456，数据库 password=hunter2hunter2'),
      line('assistant', [{ type: 'text', text: '好的，部署完了' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat .env' } }]),
      line('user', [{ type: 'tool_result', content: 'SECRET=xyz' }]),
    ].join('\n'));
    const r = await mcp(e, ['--client', 'windsurf'], [init(), call(2, 'pigeon_conversation', { id: sid, agent: 'claude' })]);
    const conv = body(r.byId(2));
    assert.equal(conv.ok, true, JSON.stringify(conv));
    assert.equal(conv.messages.length, 2);
    assert.doesNotMatch(JSON.stringify(conv), /sk-abcdef|hunter2|SECRET|cat \.env|不算/);
    assert.deepEqual(conv.masked.sort(), ['API key', '疑似密钥']);
    const reads = fs.readFileSync(path.join(e.pigeonHome, 'reads.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(reads[0].reader, 'windsurf');
    assert.equal(reads[0].agent, 'claude');
  } finally { e.cleanup(); }
});

test('MCP prompts 和资源订阅', async () => {
  const e = env0();
  try {
    const r = await mcp(e, ['--client', 'codex'], [init(), { id: 2, method: 'prompts/list' }, { id: 3, method: 'prompts/get', params: { name: 'delegate', arguments: { task: '画一只鸽子', agent: 'codex' } } }, { id: 4, method: 'resources/subscribe', params: { uri: 'pigeon://rules' } }]);
    assert.deepEqual(r.byId(1).result.capabilities.prompts, {});
    assert.deepEqual(r.byId(2).result.prompts.map(p => p.name), ['delegate', 'status', 'rules']);
    assert.match(r.byId(3).result.messages[0].content.text, /交给 codex：\n\n画一只鸽子/);
    assert.deepEqual(r.byId(4).result, {});
  } finally { e.cleanup(); }
});

test('别的客户端：不写文件，只给那几行；起名字后记成已添加', () => {
  const e = env0();
  try {
    const p = e.cli('agents', 'plan', 'other', '--name', 'Zed Editor', '--json').json;
    assert.equal(p.agent, 'x-zed-editor');
    assert.equal(p.files.length, 0);
    assert.match(p.manual[0].json, /"--client",\s*"x-zed-editor"/);
    e.cli('agents', 'add', 'other', '--name', 'Zed Editor', '--json');
    assert.equal(e.settings().agents['x-zed-editor'].name, 'Zed Editor');
    assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'changes')), '没改任何文件');
  } finally { e.cleanup(); }
});

test('同名外部 MCP：预览提示冲突，直接添加、移除都保留原文', () => {
  const e = env0();
  try {
    fs.mkdirSync(e.file('.cursor'));
    const file = e.file('.cursor/mcp.json'), before = '{"mcpServers":{"pigeon":{"command":"/other/tool"}}}';
    fs.writeFileSync(file, before);
    const preview = e.cli('agents', 'plan', 'cursor', '--json').json;
    assert.ok(preview.files[0].error);
    assert.equal(e.cli('agents', 'add', 'cursor', '--json').json.ok, false);
    assert.equal(e.cli('agents', 'remove', 'cursor', '--json').json.ok, true);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally { e.cleanup(); }
});

test('重加已有 Codex 入口只补位置，撤销这一步不会删掉整张表或覆盖用户后来的改动', () => {
  const e = env0();
  try {
    const file = path.join(e.codexHome, 'config.toml');
    const before = '[mcp_servers.pigeon]\ncommand = ' + JSON.stringify(path.join(e.pigeonHome, 'pigeon-mcp')) +
      '\nargs = ["--client", "codex"] # 留着\ndisabled_tools = ["pigeon_send"]\n[mcp_servers.pigeon.env]\nSAMPLE = "test"\n';
    fs.writeFileSync(file, before);
    const result = e.cli('agents', 'add', 'codex', '--json').json;
    assert.equal(result.ok, true);
    const id = result.results[0].change, actual = fs.readFileSync(file, 'utf8');
    assert.equal(actual, before.replace('"codex"]', '"codex", "--place", "config"]'));
    fs.appendFileSync(file, '# later\n');
    const conflict = e.cli('changes', 'restore', id, '--json').json;
    assert.equal(conflict.needForce, true);
    assert.equal(fs.readFileSync(file, 'utf8'), actual + '# later\n');
    fs.writeFileSync(file, actual);
    assert.equal(e.cli('changes', 'restore', id, '--json').json.how, 'whole');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally { e.cleanup(); }
});

test('撤销添加会识别被换掉的同名服务', () => {
  const e = env0();
  try {
    const id = e.cli('agents', 'add', 'cursor', '--json').json.results[0].change;
    const file = e.file('.cursor/mcp.json');
    const external = '{"mcpServers":{"pigeon":{"command":"/another-command"}}}';
    fs.writeFileSync(file, external);
    assert.ok(e.cli('changes', 'restore', id, '--json').json.needForce);
    assert.equal(fs.readFileSync(file, 'utf8'), external);
  } finally { e.cleanup(); }
});

test('只补接 ACP 不改初次添加时间，重复添加不让刚通过的验证过期', () => {
  const e = env0({ agents: { cursor: { added: { at: 1, places: ['config'] } } } });
  try {
    const place = verb => e.cli('agents', verb, 'cursor', '--places', 'acp', '--json').json;
    assert.equal(place('add').ok, true);
    const { at, changedAt } = e.settings().agents.cursor.added;
    assert.equal(at, 1);
    assert.ok(changedAt > at);
    assert.equal(place('add').ok, true);
    assert.equal(e.settings().agents.cursor.added.changedAt, changedAt);
    assert.equal(place('remove').ok, true);
    assert.ok(e.settings().agents.cursor.added.changedAt > changedAt);
  } finally { e.cleanup(); }
});
