// 只跑 MCP 处理器与 Claude hook。设置来自临时目录，应用和 CLI 都用替身。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { SCRIPTS, fakeApp } from './helpers.mjs';
import { buildInstructions, createMcpHandler, TOOLS } from '../scripts/mcp.mjs';
import { estimateTokens } from '../scripts/lib/meta.mjs';

const rules = [
  ['插图', 'codex'], ['复审', 'deepseek'], ['音效', 'antigravity'], ['宣传文案', 'minimax'],
  ['规划', 'claude'], ['测试覆盖', 'cursor'], ['听音频', 'antigravity'],
].map(([when, agent], i) => ({ id: 'r' + i, when, kw: when, to: agent + '@local', mode: i ? 'suggest' : 'must', on: true }));
const alive = [...new Set(rules.map(r => r.to))];
const text = ['派活建议（Pigeon 写进来的）：', ...rules.map(r => '- ' + r.when + ' → ' + r.to), '派活时附一句理由。'].join('\n');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-handoff-'));
  const app = await fakeApp();
  const previous = process.env;
  t.after(async () => {
    process.env = previous;
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.notEqual(app.port, 47321);
  process.env = { HOME: root, TMPDIR: root, PIGEON_HOME: root, PIGEON_SETTINGS_FILE: path.join(root, 'settings.json'),
    PIGEON_PORT: String(app.port), PIGEON_AGY_BIN: '', PIGEON_BIN_DIRS: root, PIGEON_SYSTEM_LANGS: 'zh-Hans' };
  const settings = {
    leads: [{ agent: 'codex' }, { agent: 'claude' }], dispatch: { seeded: 2, rules },
    agents: Object.fromEntries(alive.map(k => [k.split('@')[0],
      { added: { places: k === 'claude@local' ? ['plugin'] : ['config'] } }])),
  };
  const save = (data = { text, alive }) => {
    fs.writeFileSync(process.env.PIGEON_SETTINGS_FILE, JSON.stringify(settings));
    fs.writeFileSync(path.join(root, 'dispatch.json'), JSON.stringify(data));
  };
  save();
  const calls = [];
  const handle = createMcpHandler({ client: 'codex', place: 'config', probe: true, cliRunner: async (args, opts) => {
    calls.push({ args, opts });
    return { code: 0, stdout: JSON.stringify({ ok: true, band: 'b-0123456789', ...(args[0] === 'read' && { state: 'home', answer: '实际回信' }) }) };
  } });
  const rpc = async (method, params = {}) => (await handle({ jsonrpc: '2.0', id: 1, method, params })).result;
  const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).content[0].text;
  // Node 24.24 的子进程可直接继承系统环境。显式传入当前替身，不能让它回到外层的 HOME。
  const hook = (prompt, ...args) => execFileSync(process.execPath, [path.join(SCRIPTS, 'prompt-hint.mjs'), ...args],
    { env: process.env, input: JSON.stringify({ prompt }), encoding: 'utf8' });
  return { rpc, tool, hook, save, settings, calls, root };
}

test('交接开销：七条规则，分别量握手、工具、单次命中和普通轮次', async t => {
  const { rpc, tool, hook, calls } = await fixture(t);
  const prompt = '请复审这个改动';
  const samples = {
    init: (await rpc('initialize')).instructions, tools: JSON.stringify(TOOLS),
    rules: await tool('pigeon_rules', { prompt }), agents: await tool('pigeon_agents'),
    ordinary: hook('把这个函数改成 async'), hit: hook(prompt),
  };
  // 同一 fixture 在改动前的共享工作区实测。按 Unicode 码点计字符，按项目统一口径估算 token。
  const before = { init: [889, 544], tools: [4782, 2059], rules: [1902, 588], agents: [1484, 441], ordinary: [186, 76], hit: [366, 174] };
  for (const [key, s] of Object.entries(samples)) {
    const [chars, tokens] = before[key];
    t.diagnostic(`${key} 字符 ${chars} → ${[...s].length}，估算 token ${tokens} → ${estimateTokens(s)}`);
  }
  assert.equal(samples.ordinary, '');
  assert.doesNotMatch(samples.init, /派活建议|deepseek@local/);
  assert.match(samples.hit, /pigeon:pigeon-post.*--agent dsh/);
  assert.doesNotMatch(samples.hit, /派活建议|宣传文案/);
  for (const key of ['init', 'hit', 'rules']) assert.ok(estimateTokens(samples[key]) < before[key][1] / 2, key);
  assert.equal(calls.length, 0);
});

test('交接：两端按需查规则，MCP 命中只给工具参数，不带其他规则或聊天内容', async t => {
  const { rpc, tool, hook, save, calls } = await fixture(t);
  const texts = { 'claude@local': '插件专用', 'codex@local': '本机指挥专用' };
  save({ alive, text, texts });
  const list = (await rpc('tools/list')).tools;
  assert.ok(list.find(x => x.name === 'pigeon_rules').inputSchema.properties.full);
  assert.ok(list.find(x => x.name === 'pigeon_agents').inputSchema.properties.agent);
  const prompt = '复审 模拟私有内容';
  const short = JSON.parse(await tool('pigeon_rules', { prompt }));
  assert.deepEqual(Object.keys(short), ['hits']);
  assert.equal(short.hits.length, 1);
  assert.match(short.hits[0].hint, /pigeon_new agent=dsh.*sandbox=read-only/);
  assert.doesNotMatch(JSON.stringify(short), /pigeon:|模拟私有内容|宣传文案|--agent/);
  const none = JSON.parse(await tool('pigeon_rules', { prompt: '无关' }));
  assert.deepEqual(none.hits, []);
  // 没有规则命中才给推荐，只含对象和理由
  assert.ok((none.smart?.choices || []).every(c => Object.keys(c).sort().join() === 'agent,limited,reason'));
  const full = JSON.parse(await tool('pigeon_rules', { prompt, full: true }));
  assert.deepEqual(full.hits, short.hits);
  assert.equal(full.promptText, texts['codex@local']);
  assert.deepEqual(full.rules, rules);
  const resource = await rpc('resources/read', { uri: 'pigeon://rules' });
  assert.deepEqual(JSON.parse(resource.contents[0].text), JSON.parse(await tool('pigeon_rules')));
  assert.equal(hook('', '--rules').trim(), texts['claude@local']);
  assert.equal(calls.length, 0);
});

test('交接：按需查一家，区分 CLI、应用、ACP、纯文本与生图，不把 MCP 当成 ACP', async t => {
  const { tool, hook, save, settings, root, calls } = await fixture(t);
  const one = async agent => {
    const data = JSON.parse(await tool('pigeon_agents', { agent }));
    assert.equal(data.agents.length, 1);
    return data.agents[0];
  };
  assert.ok(JSON.parse(await tool('pigeon_agents')).agents.every(a => !a.handoff));
  assert.equal((await one('dsh')).id, 'deepseek');
  assert.equal((await one('deepseek')).handoff, hook('', '--agent', 'dsh').trim());
  assert.match((await one('codex')).handoff, /生图工具.*语言/);
  assert.match((await one('minimax')).handoff, /纯文本.*不能读文件.*续聊/);
  assert.match((await one('antigravity')).handoff, /应用.*绝对路径/);
  settings.agents.antigravity.via = 'cli';
  save();
  assert.match((await one('antigravity')).handoff, /agy CLI.*cwd/);
  assert.match(hook('听音频'), /agy.*cwd/);
  assert.equal((await one('cursor')).canTakeWork, false);
  assert.equal(hook('测试覆盖'), '');
  fs.writeFileSync(path.join(root, 'cursor-agent'), '', { mode: 0o700 });
  settings.agents.cursor.added.places.push('acp');
  save();
  const cursor = await one('cursor');
  assert.equal(cursor.available, true);
  assert.match(cursor.handoff, /ACP.*项目权限.*sandbox/);
  assert.match(hook('测试覆盖'), /--agent cursor.*ACP/);
  assert.equal((await one('claude')).canTakeWork, false);
  assert.equal(JSON.parse(await tool('pigeon_agents', { agent: 'unknown' })).ok, false);
  assert.equal(calls.length, 0);
});

test('交接：额度低改派、确认、跨设备与自己做都按当前设置，缓存不能授予身份', async t => {
  const { tool, hook, save, settings } = await fixture(t);
  const hit = async prompt => JSON.parse(await tool('pigeon_rules', { prompt })).hits;
  const remote = 'codex@win';
  settings.dispatch.rules = [
    { kw: '协作', to: 'deepseek@local', fb: remote, mode: 'must' },
    { kw: '检查', to: 'deepseek@local', ask: true },
    { kw: '计划', to: 'claude@local', mode: 'must' },
    { kw: '计划', to: 'deepseek@local' },
  ];
  save({ alive: [...alive, remote], low: 10, quota: { 'deepseek@local': 9 } });
  assert.match(hook('协作'), /改派.*win.*用户确认.*pigeon:pigeon-post/);
  const [h] = await hit('协作');
  assert.equal(h.to, remote);
  assert.match(h.hint, /确认.*pigeon_lofts.*loft=win.*project/);
  assert.match((await hit('检查'))[0].hint, /用户确认/);
  assert.match(hook('计划'), /自己做/);
  assert.doesNotMatch(hook('计划'), /dsh/);
  settings.devices = { hidden: ['win'] };
  settings.leads = [{ agent: 'claude', place: 'desktop' }];
  save({ alive: [...alive, remote], quota: { 'deepseek@local': 0 }, text, leads: [{ agent: 'codex' }] });
  assert.equal((await hit('协作'))[0].to, 'deepseek@local');
  assert.equal(hook('协作'), '');
  assert.equal(hook('', '--rules'), '');
  assert.equal(JSON.parse(await tool('pigeon_whoami')).youAreLead, false);
});

test('交接：自报与位置不符不能冒充指挥，禁派不执行 CLI', async t => {
  const { settings, save, rpc, calls } = await fixture(t);
  settings.leads = [{ agent: 'codex', place: 'other' }];
  settings.agents.codex.mcp = { send: 'no', read: 'masked' };
  save();
  const init = await rpc('initialize');
  assert.match(init.instructions, /你不是指挥.*\n禁止外派.*可读脱敏/);
  assert.doesNotMatch(init.instructions, /pigeon_new/);
  const denied = await rpc('tools/call', { name: 'pigeon_rules', arguments: { prompt: '复审' } });
  assert.match(denied.content[0].text, /禁止外派/);
  assert.doesNotMatch(denied.content[0].text, /pigeon_new/);
  for (const name of ['pigeon_send', 'pigeon_new']) {
    const res = await rpc('tools/call', { name, arguments: { to: 'test', title: 'test', message: 'test' } });
    assert.equal(res.isError, true);
  }
  assert.equal(calls.length, 0);
  settings.agents.codex.mcp.send = 'yes';
  const handshake = buildInstructions({ agent: 'codex', place: 'other', from: 'handshake' }, settings);
  assert.match(handshake, /握手自报.*你不是指挥.*\n.*用户放行.*无权读/);
  assert.match(buildInstructions({ agent: '', from: '' }, settings), /认不出你是哪个 agent.*\n.*用户放行/);
});

test('交接：new 和 send 原样传正文，保留身份与父编号，按 band 等并读取真实回答', async t => {
  const { rpc, tool, calls } = await fixture(t);
  const { instructions } = await rpc('initialize');
  assert.match(instructions, /parent_id.*reply_to/);
  assert.match(instructions, /本轮最终回复.*不另发/);
  const message = '  只转达这句\nKeep `x` unchanged.  \n';
  for (const [name, args, parent_id] of [
    ['pigeon_new', { agent: 'dsh', title: '只读检查', sandbox: 'read-only' }, 'pg-abc123'],
    ['pigeon_send', { to: '构建@win' }, 'b-1234567890'],
  ]) {
    const result = JSON.parse(await tool(name, { ...args, message, reason: '复审', parent_id, wait: true }));
    assert.deepEqual([result.state, result.answer], ['home', '实际回信']);
    assert.deepEqual(calls.map(x => x.args[0]), [name.slice(7), 'wait', 'read']);
    const [sent, wait, read] = calls.splice(0);
    assert.equal(sent.opts.stdinText, message);
    assert.deepEqual([sent.opts.client, sent.opts.source, sent.opts.place], ['codex', 'config', 'config']);
    assert.ok(sent.args.includes('--parent-id=' + parent_id));
    assert.ok(sent.args.includes('--reason=复审'));
    assert.ok(!sent.args.some(a => a.startsWith('--reply-to')));
    assert.ok(sent.args.includes(args.to ? '--to=构建@win' : '--sandbox=read-only'));
    assert.deepEqual(wait.args, ['wait', result.band]);
    assert.deepEqual(read.args, ['read', result.band, '--json']);
  }
});

test('交接：Claude 传话不按正文改派，只提到工具或发件方停用时不提示', async t => {
  const { hook, settings, save } = await fixture(t);
  const note = hook('告诉 Codex 那个对话，复审时先别动插图');
  assert.match(note, /pigeon:pigeon-post/);
  assert.doesNotMatch(note, /dsh|codex-delegation/);
  assert.equal(hook('Codex 的配置说明写在哪里？'), '');
  settings.devices = { off: { local: ['claude'] } };
  save();
  assert.equal(hook('请 Codex 复审'), '');
});

test('交接：经 stdio 探测握手和只读查询，不派活或记录握手', async t => {
  const { root } = await fixture(t);
  const requests = [
    { method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { method: 'tools/call', params: { name: 'pigeon_rules', arguments: { prompt: '复审' } } },
    { method: 'tools/call', params: { name: 'pigeon_agents', arguments: { agent: 'dsh' } } },
  ];
  const output = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(SCRIPTS, 'mcp.mjs'), '--probe', '--client', 'codex', '--place', 'config'],
      { cwd: root, env: process.env, timeout: 5000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.end(requests.map((r, id) => JSON.stringify({ id, jsonrpc: '2.0', ...r })).join('\n') + '\n');
  });
  const responses = output.trim().split('\n').map(JSON.parse).sort((a, b) => a.id - b.id);
  assert.equal(responses.length, requests.length);
  assert.match(responses[0].result.instructions, /你是：Codex（config）.*其中一位指挥/);
  assert.doesNotMatch(responses[0].result.instructions, /派活建议/);
  assert.match(responses[1].result.content[0].text, /pigeon_new agent=dsh/);
  assert.match(responses[2].result.content[0].text, /sandbox=read-only/);
  assert.ok(!fs.existsSync(path.join(root, 'mcp-seen.json')));
});

test('交接：用户明确不转派时不附工具建议，长文只看开头的显式指令', async t => {
  const { tool, hook, calls } = await fixture(t);
  for (const prompt of ['请你自己完成复审，这次不要转派', '不要派活，复审这个改动', 'Please do not delegate. 复审']) {
    assert.equal(hook(prompt), '');
    assert.deepEqual(JSON.parse(await tool('pigeon_rules',{prompt})),{hits:[]});
  }
  const long = '说明文字'.repeat(480);
  assert.equal(hook(long + '需要复审'), '');
  assert.match(hook('请让 Codex 检查以下内容：\n' + long), /codex-delegation/);
  assert.equal(calls.length,0);
});

test('交接：构思、出图、代码、复核按需取一份，不能把文本入口当成生图工具', async t => {
  const { tool, hook, calls } = await fixture(t);
  const guide = async (agent,deliverable) => JSON.parse(await tool('pigeon_agents',{agent,deliverable})).agents[0].handoff;
  assert.match(await guide('antigravity','concept'),/两种不同方向/);
  assert.doesNotMatch(await guide('antigravity'),/两种不同方向/);
  assert.match(await guide('codex','image'),/查看成图/);
  assert.match(await guide('minimax','image'),/不能作为图片交付/);
  assert.match(await guide('minimax','code'),/不可声称已改文件/);
  assert.match(await guide('dsh','review'),/复现条件/);
  assert.equal((await guide('dsh','review')),hook('', '--agent','dsh','review').trim());
  assert.equal(await guide('codex','不应透传'),await guide('codex'));
  assert.equal(calls.length,0);
});

test('交接：new/send 等待超时、暂停或读取异常都不能退回受理成功', async t => {
  await fixture(t);
  const band = 'b-0123456789';
  const json = data => ({ code: 0, stdout: JSON.stringify({ ok: true, band, ...data }) });
  const sent = json({ state: 'flying' }), waiting = json({ state: 'delivered', body: '派出原文' });
  const broken = { code: 1, stdout: '{"body":"派出原文"', stderr: '' };
  for (const name of ['pigeon_new', 'pigeon_send']) {
    for (const [replies, outcome] of [
      [[broken], 'unconfirmed'],
      [[{ ...broken, timedOut: true }], 'timeout'],
      [[json({ state: 'queued', paused: true })], 'waiting'],
      [[sent, { code: 2 }, waiting], 'timeout'],
      [[sent, { code: 1, timedOut: true }, waiting], 'timeout'],
      [[sent, { code: 2 }, broken], 'timeout'],
      [[sent, { code: 0 }, broken], 'read_error'],
      [[sent, { code: 0 }, json({ state: 'home', answer: '  ' })], 'unconfirmed'],
      [[sent, { code: 2 }, json({ state: 'home', answer: '刚到' })], 'answered'],
    ]) {
      const calls = [];
      const handle = createMcpHandler({ client: 'codex', probe: true, cliRunner: async args => {
        calls.push(args[0]);
        return replies[calls.length - 1];
      } });
      const args = { title: '检查', to: '检查', message: '派出原文', wait: true };
      const { result } = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
      const receipt = JSON.parse(result.content[0].text);
      assert.deepEqual(calls, [name.slice(7), 'wait', 'read'].slice(0, replies.length));
      assert.equal(receipt.outcome, outcome);
      assert.equal(!!result.isError, !['waiting', 'answered'].includes(outcome));
      assert.equal(receipt.ok, outcome === 'answered');
      assert.doesNotMatch(result.content[0].text, /派出原文/);
      if (replies.length > 1) assert.equal(receipt.band, band);
      if (receipt.ok) assert.equal(receipt.answer, '刚到');
      else assert.match(receipt.next, /勿.*重发/);
    }
  }
});

test('MCP 新任务的相对目录只解析一次，发件归档与 CLI 收到同一绝对目录',async t=>{
  const {tool,calls}=await fixture(t);
  await tool('pigeon_new',{agent:'codex',title:'相对目录',message:'检查目录',cwd:'  pkg  '});
  const call=calls.find(x=>x.args[0]==='new');
  assert.equal(call.opts.cwd,path.resolve('pkg'));
  assert.ok(call.args.includes('--cwd='+call.opts.cwd));
});
