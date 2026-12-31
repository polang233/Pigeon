// DeepSeek Harness 和 Antigravity：读对话列表、解析事件；经 pigeon new / send 发过去、等到回信。用假的 dsh 和假的 Antigravity 本机服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { makeEnv, fakeApp, pigeon, until } from './helpers.mjs';
import { dshEvent, readZstdFrames, dshSessions, agyAnswer, agyDenials, agyWaiting, agentOfArg, dshArgs, agySlug, dshPatchYaml, dshHasOwnPigeonMcp, parseDshModels, pickDshModel } from '../scripts/lib/agents.mjs';

const zst = typeof zlib.zstdCompressSync === 'function';
const frames = lines => Buffer.concat(lines.map(l => zlib.zstdCompressSync(Buffer.from(JSON.stringify(l) + '\n'))));
const bandOf = s => (/b-[0-9a-f]{10}/.exec(s) || [])[0];

test('Antigravity 只把明确跳过或拒绝的操作计为权限失败', () => {
  const denied = 'Permission denied: this action requires approval (soft-denied in print mode)';
  assert.deepEqual(agyDenials('Using permission mode request-review\n' + denied), [denied]);
});

test('dsh 的事件：对话编号、正文、最终回复；没正常结束的带原因', () => {
  assert.deepEqual(dshEvent('{"type":"session","sessionId":"session-1","cwd":"/x"}'), { session: 'session-1' });
  assert.deepEqual(dshEvent('{"type":"text","text":"pong"}'), { text: 'pong' });
  assert.deepEqual(dshEvent('{"type":"final","sessionId":"session-1","reason":{"kind":"completed"},"text":"pong"}'), { final: 'pong', session: 'session-1' });
  assert.match(dshEvent('{"type":"final","reason":{"kind":"aborted"},"text":""}').error, /aborted/);
  assert.equal(dshEvent('{"type":"status","phase":"turn_start"}'), null);
  assert.equal(dshEvent('不是 JSON'), null);
  assert.deepEqual(dshArgs({ session: 's', mode: 'read-only' }), ['headless', '--json', '--session-id', 's', '--permission-mode', 'read-only', '-']);
  // 带补丁时：--patch 紧跟在 headless 后面、--json 前面（真的 dsh 只认这个顺序）
  assert.deepEqual(dshArgs({ session: 's', mode: 'read-only', patch: '/p/dsh-mcp.patch.yml' }),
    ['headless', '--patch', '/p/dsh-mcp.patch.yml', '--json', '--session-id', 's', '--permission-mode', 'read-only', '-']);
  assert.deepEqual(dshArgs({ patch: '/p/x.yml' }), ['headless', '--patch', '/p/x.yml', '--json', '-']);
  assert.deepEqual(dshArgs(), ['headless', '--json', '-']);
  assert.equal(agentOfArg('DSH'), 'deepseek');
  assert.equal(agentOfArg('agy'), 'antigravity');
  assert.equal(agentOfArg('cursor'), 'cursor');
  assert.equal(agentOfArg('unknown'), '');
});

test('DSH 的对话列表：几段 zstd 接在一起也读得全，取最后一次起的标题，按改动时间排', { skip: !zst }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-dsh-'));
  const mk = (proj, id, title, mtime) => {
    const d = path.join(root, proj, id); fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, 'session.v4.jsonl.zstd');
    fs.writeFileSync(f, frames([{ type: 'session', id, cwd: '/Users/x/' + proj, createdAt: 1 }, { type: 'session/title', data: { title: '临时' } },
      { type: 'session/title', data: { title } }, { type: 'assistant/message', data: { message: { source: { model: 'deepseek-v4.1-flash' } } } }]));
    fs.utimesSync(f, mtime, mtime);
  };
  mk('a', 'session-old', '旧的', 1000);
  mk('b', 'session-new', '复审改动', 2000);
  assert.match(readZstdFrames(path.join(root, 'b', 'session-new', 'session.v4.jsonl.zstd')), /复审改动/);
  const l = dshSessions({ root });
  assert.deepEqual(l.map(s => [s.id, s.title, s.agent]), [['session-new', '复审改动', 'deepseek'], ['session-old', '旧的', 'deepseek']]);
  assert.equal(l[0].cwd, '/Users/x/b');
  assert.equal(l[0].model, 'deepseek-v4.1-flash');
});

test('Antigravity 的回复：只看 from 之后、最后一段非空的', () => {
  const steps = [{ type: 'CORTEX_STEP_TYPE_USER_INPUT' }, { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'pong' } },
    { type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' }, { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: '先看看' } },
    { type: 'CORTEX_STEP_TYPE_RUN_COMMAND' }, { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: '', modifiedResponse: '' } }];
  assert.equal(agyAnswer(steps, 0), '先看看');
  assert.equal(agyAnswer(steps.slice(0, 2), 0), 'pong');
  assert.equal(agyAnswer(steps.slice(0, 2), 2), '');
  // 停着等用户批准读文件
  const wait = [...steps, { type: 'CORTEX_STEP_TYPE_GENERIC', status: 'CORTEX_STEP_STATUS_WAITING', requestedInteraction: { permission: { resource: { action: 'read_file', target: '/tmp/a.wav' }, actionDescription: 'Analyzing a.wav' } } }];
  assert.equal(agyWaiting(wait), 'Analyzing a.wav：/tmp/a.wav');
  assert.equal(agyWaiting(steps), '');
  assert.equal(agyWaiting(wait, 7), '', '只看 from 之后的');
  const list = [{ id: 'gemini-4-neon', efforts: ['low', 'high'] }, { id: 'gemini-pro-orchestrator-neon', efforts: [] }];
  assert.equal(agySlug('gemini-4-neon', 'low', list), 'gemini-4-neon-low');
  assert.equal(agySlug('gemini-4-neon', '', list), 'gemini-4-neon-high', '没写强度用 high');
  assert.equal(agySlug('gemini-pro-orchestrator-neon', 'high', list), 'gemini-pro-orchestrator-neon', '不分档的原样');
  assert.equal(agySlug('gemini-4-neon-low', '', list), 'gemini-4-neon-low', '已经是完整 id');
  assert.equal(agySlug('flash', '', list), 'flash');
  assert.equal(agySlug('', 'high', list), '');
});

// 假的 dsh：把标准输入的第一行回回去，带上对话编号
function fakeDsh(dir) {
  const f = path.join(dir, 'fake-dsh.mjs');
  fs.writeFileSync(f, `#!/usr/bin/env node
import fs from 'node:fs';
const argv = process.argv.slice(2), i = argv.indexOf('--session-id'), sid = i >= 0 ? argv[i + 1] : 'session-fake-0001';
if (argv.includes('--dump-config')) { try { console.log(fs.readFileSync(process.env.DSH_HOME + '/dump.yml', 'utf8')); } catch {} process.exit(0); }
const model = argv.filter((x, k) => argv[k - 1] === '--patch' && x.includes('dsh-model-')).map(f => fs.readFileSync(f, 'utf8'))[0];
fs.appendFileSync(process.env.FAKE_DSH_LOG, JSON.stringify({ argv, cwd: process.cwd(), model }) + '\\n');
const input = fs.readFileSync(0, 'utf8');
const out = [{ type: 'session', sessionId: sid, cwd: process.cwd() }, { type: 'status', phase: 'step_start', turn: 1, step: 1 },
  { type: 'tool_call', callId: 'c1', tool: 'read', input: { file_path: process.cwd() + '/src/a.js' } }, { type: 'tool_result', callId: 'c1', status: 'completed', result: 'x' },
  { type: 'text', text: '收到：' + input.split('\\n')[0] },
  { type: 'final', sessionId: sid, reason: { kind: process.env.FAKE_DSH_FAIL ? 'aborted' : 'completed' }, text: '收到：' + input.split('\\n')[0] }];
for (const o of out) console.log(JSON.stringify(o));
`, { mode: 0o755 });
  return f;
}

test('DSH 最后一行没有换行时失败照样记成失败，过程里的密钥打码、没做完的步骤不再转圈', async () => {
  const e = makeEnv(), app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const bin = path.join(e.root, 'fail-dsh.mjs'), key = 'sk-' + 'a1B2'.repeat(8);
    fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
fs.readFileSync(0);
const out = [{ type: 'session', sessionId: 'session-fake-0002' }, { type: 'text', text: '还在查' },
  { type: 'tool_call', callId: 'c1', tool: 'read', input: { file_path: '/a.js' } }, { type: 'error', message: 'bad key ${key}' },
  { type: 'final', sessionId: 'session-fake-0002', reason: { kind: 'failed', message: 'quota exceeded' }, text: '' }];
process.stdout.write(out.map(x => JSON.stringify(x)).join('\\n'));
`, { mode: 0o755 });
    Object.assign(e.env, { PIGEON_DSH_BIN: bin, DSH_HOME: path.join(e.root, 'dsh') });
    const band = bandOf((await pigeon(['new', '--agent', 'dsh', '--cwd', e.root, '--title', 't', '查一下'], e.env)).stdout);
    const n = await until(() => e.journal().notes.find(x => x.band === band && ['home', 'failed'].includes(x.state)));
    assert.equal(n.state, 'failed');
    assert.equal(n.failure.code, 'quota');
    const file = path.join(e.pigeonHome, 'trails', band + '.jsonl');
    assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
    // 以前存下的没打过码，读的时候也要遮住
    fs.appendFileSync(file, JSON.stringify({ type: 'error', message: 'old ' + key }) + '\n');
    const r = await pigeon(['trail', band, '--json'], e.env);
    assert.ok(!r.stdout.includes(key));
    assert.ok(JSON.parse(r.stdout.trim().split('\n').at(-1)).steps.every(x => x.s !== 'run'));
  } finally { app.close(); e.cleanup(); }
});

// Pigeon 起 DSH 时带的补丁：往 headless 档案的服务列表里插一个 mcp-pigeon
const DSH_PATCH = wrapper => `- insert:
    - id: mcp-pigeon
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pigeon
        transport: stdio
        command: '${wrapper}'
        args: ['--client', 'deepseek', '--place', 'mcp']
`;

test('新开 DSH 对话、接着已有对话说：回信存下来能读；--sandbox 只读传给 dsh', async () => {
  const e = makeEnv(); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const log = path.join(e.root, 'dsh.log');
    Object.assign(e.env, { PIGEON_DSH_BIN: fakeDsh(e.root), FAKE_DSH_LOG: log, DSH_HOME: path.join(e.root, 'dsh') });
    let r = await pigeon(['new', '--agent', 'dsh', '--cwd', e.root, '--sandbox', 'read-only', '--title', '复审', '复审一下这个改动'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.to.agent, 'deepseek');
    assert.equal(n.to.session, 'session-fake-0001');
    assert.ok(!JSON.stringify(n).includes('复审一下这个改动'), '任务记录里没有正文');
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]);
    // 默认带上 Pigeon MCP：--patch 紧跟在 headless 后面、--json 前面，指着入口目录里 Pigeon 自己生成的补丁
    const patch = path.join(e.pigeonHome, 'dsh-mcp.patch.yml'), wrapper = path.join(e.pigeonHome, 'pigeon-mcp');
    assert.deepEqual(call.argv, ['headless', '--patch', patch, '--json', '--permission-mode', 'read-only', '-']);
    assert.equal(fs.readFileSync(patch, 'utf8'), DSH_PATCH(wrapper), '补丁内容：往 headless 档案里插一个 mcp-pigeon，命令是入口脚本的绝对路径');
    assert.ok(fs.statSync(wrapper).mode & 0o100, '入口脚本在、能执行');
    assert.equal(fs.existsSync(path.join(e.env.DSH_HOME, 'profiles')), false, '不往 DSH 自己的目录里写东西');
    assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(e.root));
    r = await pigeon(['read', band], e.env);
    assert.match(r.stdout, /收到：复审一下这个改动/);
    // 过程：读了哪个文件、说了什么
    r = await pigeon(['trail', band, '--json'], e.env);
    const tr = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.equal(tr.source, 'dsh');
    assert.deepEqual(tr.steps.map(x => [x.k, x.text, x.s]), [['tool', '读 src/a.js', 'ok'], ['say', '收到：复审一下这个改动', 'ok']]);
    assert.ok(!/codex:\/\//.test(r.stdout), '不是 Codex 的对话，不给 codex:// 链接');
    // 参数不对的不发
    r = await pigeon(['new', '--agent', 'dsh', '--sandbox', 'x', 'hi'], e.env);
    assert.equal(r.code, 64);
    r = await pigeon(['new', '--agent', 'unknown', 'hi'], e.env);
    assert.equal(r.code, 64);
  } finally { await app.close(); e.cleanup(); }
});

const DSH_DUMP = `# == base
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: magpie
    model: "go/flash"
    reasoningEffort: low
- id: llm-pi-ai
  config:
    providers:
      magpie:
        apiKeyEnv: X
        models:
          - id: go/flash
            name: Flash
            input:
              - text
            reasoningEfforts:
              off: none
              low: low
              high: high
          - id: go/plain
            name: Plain
      other:
        models:
          - id: o/pro
            reasoningEfforts:
              max: max
- id: jobs
  config:
    provider: spawn`;

test('DSH 的模型配置：读默认和可选项，只写一项时另一项沿用默认', () => {
  const cfg = parseDshModels(DSH_DUMP);
  assert.deepEqual(cfg, { provider: 'magpie', model: 'go/flash', effort: 'low', models: [
    { provider: 'magpie', id: 'go/flash', efforts: ['off', 'low', 'high'] }, { provider: 'magpie', id: 'go/plain', efforts: [] }, { provider: 'other', id: 'o/pro', efforts: ['max'] }], unread: false });
  assert.deepEqual(pickDshModel(cfg, { effort: 'high' }), { provider: 'magpie', model: 'go/flash', effort: 'high' });
  assert.deepEqual(pickDshModel(cfg, { effort: 'none' }), { provider: 'magpie', model: 'go/flash', effort: 'off' });
  assert.deepEqual(pickDshModel(cfg, { model: 'o/pro' }), { provider: 'other', model: 'o/pro', effort: '' }, '新模型没有默认那一档就不写');
  assert.match(pickDshModel(cfg, { effort: 'medium' }).error, /off \/ low \/ high/);
  assert.match(pickDshModel(cfg, { model: 'nope' }).error, /go\/flash/);
  const official = parseDshModels('- id: agent-default-model\n  config:\n    provider: official\n    model: flash');
  assert.deepEqual(pickDshModel(official, { model: 'x', effort: 'high' }), { provider: 'official', model: 'x', effort: 'high' }, '没列出模型的供应商交给 DSH 核对');
});

test('DSH 的模型配置：缩进或写法变了照样读，读不懂的标出来，不当成没有限制', () => {
  const efforts = t => { const c = parseDshModels(t); return [c.unread, c.models.find(m => m.id === 'go/flash')?.efforts]; };
  const full = [false, ['off', 'low', 'high']], inEfforts = /^ {14}(?=\w+: \w+$)/gm;
  const shallow = DSH_DUMP.split('\n').map(l => /^ {10}/.test(l) ? l.slice(2) : l).join('\n');
  assert.deepEqual(efforts(shallow), full, '列表和 models 对齐');
  assert.deepEqual(efforts(DSH_DUMP.replace(inEfforts, ' '.repeat(16))), full, '档位多缩进两格');
  assert.deepEqual(efforts(DSH_DUMP.replaceAll('\n', '\r\n')), full, 'CRLF');
  assert.deepEqual(efforts(DSH_DUMP.replace('off: none', '- off').replace('low: low', '- low').replace('high: high', '- high')), full, '档位写成列表');
  assert.equal(parseDshModels(DSH_DUMP.replace(/reasoningEfforts:\n\s+max: max/, 'reasoningEfforts: {max: max}')).unread, true, '写在一行里的读不懂');
  assert.equal(parseDshModels(DSH_DUMP.replace(/models:\n\s+- id: o\/pro\n\s+reasoningEfforts:\n\s+max: max/, 'models: [{id: o/pro}]')).unread, true);
  assert.equal(parseDshModels(DSH_DUMP.replace(/\n\s+max: max/, '')).unread, true, '写了档位却一项都没有');
  const head = DSH_DUMP.slice(0, DSH_DUMP.indexOf('    providers:'));
  for (const x of ['    providers: {p: {models: [{id: m}]}}', '    providers:\n      p: {models: [{id: m}]}']) assert.equal(parseDshModels(head + x).unread, true, x);
  assert.equal(parseDshModels(DSH_DUMP.replace(/models:\n\s+- id: o\/pro\n\s+reasoningEfforts:\n\s+max: max/, 'models: []')).unread, false, '明确写空的不算');
});

test('派给 DSH 能指定模型和思考强度：只带临时补丁，接着说沿用，参数不对不发', async () => {
  const e = makeEnv(); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const log = path.join(e.root, 'dsh.log');
    Object.assign(e.env, { PIGEON_DSH_BIN: fakeDsh(e.root), FAKE_DSH_LOG: log, DSH_HOME: path.join(e.root, 'dsh') });
    const dump = path.join(e.env.DSH_HOME, 'dump.yml');
    fs.mkdirSync(e.env.DSH_HOME, { recursive: true }); fs.writeFileSync(dump, DSH_DUMP);
    const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(x => JSON.parse(x));
    const home = band => until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    for (const bad of [['--effort', 'medium'], ['--model', 'nope']]) assert.equal((await pigeon(['new', '--agent', 'dsh', ...bad, 'hi'], e.env)).code, 64);
    assert.equal(fs.existsSync(log), false, '参数不对时没有启动');
    let r = await pigeon(['new', '--agent', 'dsh', '--cwd', e.root, '--effort', 'high', 'hi'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const first = bandOf(r.stdout); await home(first);
    const want = "- id: agent-default-model\n  config:\n    provider: 'magpie'\n    model: 'go/flash'\n    reasoningEffort: 'high'\n";
    assert.equal(calls()[0].model, want);
    assert.equal(calls()[0].argv.indexOf('--json'), 5, '两个 --patch 都在 --json 前面');
    assert.equal(fs.existsSync(calls()[0].argv[4]), false, '跑完就删');
    const n = e.journal().notes.find(x => x.band === first);
    assert.deepEqual([n.model, n.effort], ['go/flash', 'high']);
    r = await pigeon(['send', '--to', first, '再来'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    await home(bandOf(r.stdout));
    assert.equal(calls()[1].model, want, '接着说沿用原来的');
    assert.ok(calls()[1].argv.includes('--session-id'));
    // 看护进程被强杀留下的旧补丁顺手清掉，别的文件不碰
    const tmp = path.dirname(calls()[0].argv[4]), day = new Date(Date.now() - 2 * 86400000);
    for (const f of ['dsh-model-b-0123456789.yml', 'dsh-model-mine.yml', 'dsh-model-b-aaaaaaaaaa.yml']) fs.writeFileSync(path.join(tmp, f), 'x');
    for (const f of ['dsh-model-b-0123456789.yml', 'dsh-model-mine.yml']) fs.utimesSync(path.join(tmp, f), day, day);
    r = await pigeon(['send', '--to', first, '三'], e.env);
    await home(bandOf(r.stdout));
    assert.deepEqual(fs.readdirSync(tmp).filter(f => f.startsWith('dsh-model-')).sort(), ['dsh-model-b-aaaaaaaaaa.yml', 'dsh-model-mine.yml']);
    // 原来的档位没有了：说明原因，不发
    fs.writeFileSync(dump, DSH_DUMP.replace(/\n\s+high: high/, ''));
    r = await pigeon(['send', '--to', first, '四'], e.env);
    assert.notEqual(r.code, 0);
    assert.match(r.stdout + r.stderr, /现在用不了/);
    // 配置写法读不懂：不发，不当成没有限制
    fs.writeFileSync(dump, DSH_DUMP.replace(/reasoningEfforts:\n\s+max: max/, 'reasoningEfforts: {max: max}'));
    r = await pigeon(['new', '--agent', 'dsh', '--effort', 'high', 'hi'], e.env);
    assert.notEqual(r.code, 0);
    assert.match(r.stdout + r.stderr, /读不到 DeepSeek Harness 的模型配置/);
    fs.rmSync(dump);
    r = await pigeon(['new', '--agent', 'dsh', '--effort', 'high', 'hi'], e.env);
    assert.notEqual(r.code, 0, '读不到配置就不发，不偷偷用默认的');
    assert.equal(calls().length, 3);
  } finally { await app.close(); e.cleanup(); }
});

test('DSH 往外派活的开关关掉时不带 --patch，也不生成补丁', async () => {
  const e = makeEnv({ settings: { agents: { deepseek: { attachMcp: false } } } });
  const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const log = path.join(e.root, 'dsh.log');
    Object.assign(e.env, { PIGEON_DSH_BIN: fakeDsh(e.root), FAKE_DSH_LOG: log, DSH_HOME: path.join(e.root, 'dsh') });
    const r = await pigeon(['new', '--agent', 'dsh', '--cwd', e.root, 'hi'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]);
    assert.deepEqual(call.argv, ['headless', '--json', '-']);
    assert.equal(fs.existsSync(path.join(e.pigeonHome, 'dsh-mcp.patch.yml')), false);
    // pigeon agents deepseek 如实说：没带
    const show = await pigeon(['agents', 'deepseek', '--json'], e.env);
    const tr = JSON.parse(show.stdout).transport;
    assert.match(tr.outbound, /已关闭，只接活/);
    assert.match(tr.inbound, /headless 档案/);
  } finally { await app.close(); e.cleanup(); }
});

test('你自己的 DSH headless 补丁里已经有 mcp-pigeon：不再叠一份（只读它，不改它）', async () => {
  const e = makeEnv(); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const log = path.join(e.root, 'dsh.log'), dshHome = path.join(e.root, 'dsh');
    Object.assign(e.env, { PIGEON_DSH_BIN: fakeDsh(e.root), FAKE_DSH_LOG: log, DSH_HOME: dshHome });
    const own = path.join(dshHome, 'profiles', 'headless', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    const text = "# 我自己加的\n- insert:\n    - id: mcp-pigeon   # 用我自己的入口\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: pigeon\n        transport: stdio\n        command: /opt/mine/pigeon-mcp\n";
    fs.writeFileSync(own, text);
    const r = await pigeon(['new', '--agent', 'dsh', '--cwd', e.root, 'hi'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]).argv, ['headless', '--json', '-']);
    assert.equal(fs.readFileSync(own, 'utf8'), text, '你的补丁一个字没动');
    assert.equal(fs.existsSync(path.join(e.pigeonHome, 'dsh-mcp.patch.yml')), false);
  } finally { await app.close(); e.cleanup(); }
});

test('DSH 补丁：内容、入口位置变了会重写、认你自己补丁里的 mcp-pigeon；pigeon agents deepseek 说清怎么连的', async () => {
  assert.equal(dshPatchYaml('/a/b/pigeon-mcp'), DSH_PATCH('/a/b/pigeon-mcp'));
  assert.match(dshPatchYaml("/Users/o'neil/x y/pigeon-mcp"), /command: '\/Users\/o''neil\/x y\/pigeon-mcp'\n/, '路径里的单引号按 YAML 的写法转义');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-dshpatch-'));
  const f = path.join(dir, 'profiles', 'headless', 'cordis.patch.yml');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try {
    assert.equal(dshHasOwnPigeonMcp(path.join(dir, 'none')), false, '没有这个文件');
    for (const [text, want] of [
      ['- insert:\n    - id: mcp-pigeon\n', true],
      ['- insert:\n    - id: "mcp-pigeon"\n', true],
      ["- insert:\n    - name: x\n      id: 'mcp-pigeon'  # 说明\n", true],
      ['- insert:\n    - id: mcp-other\n', false],
      ['# - id: mcp-pigeon\n- insert:\n    - id: mcp-pigeon-old\n', false],
    ]) { fs.writeFileSync(f, text); assert.equal(dshHasOwnPigeonMcp(dir), want, JSON.stringify(text)); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  const e = makeEnv();
  try {
    // 入口位置变了（这里把补丁改成指着别处的样子）：下次起 DSH 前按现在的入口重写
    const { ensureDshPatch } = await import('../scripts/lib/agents.mjs');
    const keep = { ...process.env };
    Object.assign(process.env, e.env);
    try {
      const patch = path.join(e.pigeonHome, 'dsh-mcp.patch.yml');
      fs.mkdirSync(e.pigeonHome, { recursive: true });
      fs.writeFileSync(patch, DSH_PATCH('/old/place/pigeon-mcp'));
      assert.equal(ensureDshPatch(), patch);
      assert.equal(fs.readFileSync(patch, 'utf8'), DSH_PATCH(path.join(e.pigeonHome, 'pigeon-mcp')));
      const ino = fs.statSync(patch).ino;
      ensureDshPatch();
      assert.equal(fs.statSync(patch).ino, ino, '内容没变就不重写');
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
    const show = await pigeon(['agents', 'deepseek', '--json'], e.env);
    assert.equal(show.code, 0, show.stdout + show.stderr);
    const j = JSON.parse(show.stdout);
    assert.match(j.transport.inbound, /Pigeon 在后台用它的 headless 档案起 dsh headless --json/);
    assert.match(j.transport.outbound, /Pigeon 起它的时候用 --patch .*dsh-mcp\.patch\.yml 带上/);
    assert.deepEqual(j.transport.configs, [j.storage.dshPatch]);
    const text = await pigeon(['agents', 'deepseek'], e.env);
    assert.match(text.stdout, /往外派：走 Pigeon MCP：Pigeon 起它的时候用 --patch/);
    assert.match(text.stdout, /接活：Pigeon 在后台用它的 headless 档案起/);
  } finally { e.cleanup(); }
});

// 假的 Antigravity：agentapi 脚本 + 本机服务（GetAllCascadeTrajectories、GetCascadeTrajectorySteps），令牌对了才回
async function fakeAgy(root) {
  const convs = new Map(), models = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      if (req.headers['x-codeium-csrf-token'] !== 'tok') { res.writeHead(403); return res.end('{}'); }
      const m = req.url.split('/').at(-1), j = body ? JSON.parse(body) : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      if (m === 'GetAllCascadeTrajectories') return res.end(JSON.stringify({ trajectorySummaries: Object.fromEntries([...convs].map(([id, c]) => [id, { summary: c.title, stepCount: c.steps.length, status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: new Date().toISOString(), annotations: { title: c.title } }])) }));
      if (m === 'GetCascadeTrajectorySteps') return res.end(JSON.stringify({ steps: (convs.get(j.cascadeId) || { steps: [] }).steps }));
      if (m === 'GetAvailableModels') return res.end(JSON.stringify({ response: {
        defaultAgentModelId: 'gemini-4-neon-high',
        agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-pro-orchestrator-neon', 'claude-opus-5-5-low', 'claude-opus-5-5-high'] }] }],
        groupedModels: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon', supportedThinkingLevels: [{ thinkingSuffix: 'low' }, { thinkingSuffix: 'high' }, { thinkingSuffix: 'xhigh' }] },
          'claude-opus-5-5': { displayName: 'Claude Opus 5.5', supportedThinkingLevels: [{ thinkingSuffix: 'low' }, { thinkingSuffix: 'high' }] } },
        models: { 'gemini-4-neon-high': { tagTitle: 'New' }, 'gemini-4-neon-low': {}, 'gemini-pro-orchestrator-neon': { displayName: 'Orchestrator (Neon)' }, 'claude-opus-5-5-low': {}, 'claude-opus-5-5-high': {} } } }));
      // 假 agentapi 用的两个口子
      if (m === 'new') { const id = 'agy-' + (convs.size + 1); models.push(j.model); convs.set(id, { title: j.title || '新对话', steps: [{ type: 'CORTEX_STEP_TYPE_USER_INPUT' }, { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: '收到：' + j.prompt.split('\n')[0] } }] }); return res.end(JSON.stringify({ id })); }
      if (m === 'send') { const c = convs.get(j.id); c.steps.push({ type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' }, { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: '又收到：' + j.content.split('\n')[0] } }); return res.end('{}'); }
      res.end('{}');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, home = path.join(root, 'agy');
  fs.mkdirSync(path.join(home, 'daemon'), { recursive: true });
  fs.writeFileSync(path.join(home, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: port, csrfToken: 'tok' }));
  const api = path.join(root, 'fake-agentapi.mjs');
  fs.writeFileSync(api, `#!/usr/bin/env node
const [cmd, ...rest] = process.argv.slice(2);
if (!process.env.ANTIGRAVITY_LS_ADDRESS || process.env.ANTIGRAVITY_CSRF_TOKEN !== 'tok') { console.log(JSON.stringify({ error: 'ANTIGRAVITY_LS_ADDRESS is not set' })); process.exit(1); }
const post = (m, b) => fetch('http://' + process.env.ANTIGRAVITY_LS_ADDRESS + '/x/' + m, { method: 'POST', headers: { 'x-codeium-csrf-token': 'tok' }, body: JSON.stringify(b) }).then(r => r.json());
const opt = k => (rest.find(a => a.startsWith('--' + k + '=')) || '').split('=')[1] || '';
const plain = rest.filter(a => !a.startsWith('--'));
if (cmd === 'new-conversation') { const r = await post('new', { title: opt('title'), model: opt('model'), prompt: plain[0] }); console.log(JSON.stringify({ response: { newConversation: { prompt: plain[0], conversationId: r.id } } })); }
else if (cmd === 'send-message') { await post('send', { id: plain[0], content: plain[1] }); console.log(JSON.stringify({ response: { sendMessage: { recipientId: plain[0] } } })); }
`, { mode: 0o755 });
  return { home, api, models, close: () => new Promise(r => srv.close(r)) };
}

test('新开 Antigravity 对话、接着说：经 agentapi 发，读它本机服务等到回复', async () => {
  const e = makeEnv(); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  const agy = await fakeAgy(e.root);
  try {
    Object.assign(e.env, { PIGEON_AGY_HOME: agy.home, PIGEON_AGY_AGENTAPI: agy.api, DSH_HOME: path.join(e.root, 'dsh') });
    let r = await pigeon(['new', '--agent', 'antigravity', '--model', 'flash_lite', '--title', '听一下音频', '听听 /tmp/a.wav 有没有爆音'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /完整路径/);
    let band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    let n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.to.agent, 'antigravity');
    assert.equal(n.to.session, 'agy-1');
    assert.equal(n.model, 'flash_lite');
    r = await pigeon(['read', band], e.env);
    assert.match(r.stdout, /收到：听听 \/tmp\/a.wav 有没有爆音/);
    // 对话列表里有它，按标题就能接着发
    r = await pigeon(['send', '--to', '听一下音频', '再听一遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    r = await pigeon(['read', band], e.env);
    assert.match(r.stdout, /又收到：再听一遍/);
    assert.doesNotMatch(r.stdout, /收到：听听/, '只取这次之后的回复');
    // 模型 + 思考强度拼成它认的 id；这个模型没有的强度不发
    r = await pigeon(['new', '--agent', 'antigravity', '--model', 'gemini-4-neon', '--effort', 'xhigh', 'hi'], e.env);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    n = e.journal().notes.find(x => x.band === band);
    assert.deepEqual([n.model, n.effort], ['gemini-4-neon', 'xhigh']);
    assert.equal(agy.models.at(-1), 'gemini-4-neon-xhigh');
    r = await pigeon(['new', '--agent', 'antigravity', '--model', 'claude-opus-5-5', '--effort', 'medium', 'hi'], e.env);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /Claude Opus 5.5 的思考强度只能是 low \/ high/);
    // 什么都没写：用 Antigravity 自己的默认 gemini-4-neon-high，不是老的 flash 档
    r = await pigeon(['new', '--agent', 'antigravity', 'hi'], e.env);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.equal(agy.models.at(-1), 'gemini-4-neon-high');
    // 模型列表：系列并起来、按它推荐的顺序；存一份
    r = await pigeon(['models', '--json'], e.env);
    const l = JSON.parse(r.stdout).antigravity;
    assert.deepEqual(l.models.map(m => [m.id, m.efforts]), [['gemini-4-neon', ['low', 'high', 'xhigh']], ['gemini-pro-orchestrator-neon', []], ['claude-opus-5-5', ['low', 'high']]]);
    assert.deepEqual(l.default, { model: 'gemini-4-neon', effort: 'high' });
    assert.ok(fs.existsSync(path.join(e.env.PIGEON_HOME, 'models', 'antigravity.json')));
  } finally { await agy.close(); await app.close(); e.cleanup(); }
});

test('Antigravity 没开：不发，给提示', async () => {
  const e = makeEnv(); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  try {
    const api = path.join(e.root, 'agentapi'); fs.writeFileSync(api, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    Object.assign(e.env, { PIGEON_AGY_HOME: path.join(e.root, 'none'), PIGEON_AGY_AGENTAPI: api });
    const r = await pigeon(['new', '--agent', 'antigravity', 'hi'], e.env);
    assert.equal(r.code, 3);
    assert.match(r.stdout + r.stderr, /Antigravity 没开/);
  } finally { await app.close(); e.cleanup(); }
});

test('设置里的默认：DSH 的权限、在 Pigeon 应用里派活时的目录、超时；Antigravity 新开对话用接入页选的那一档', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-agcfg-'));
  const e = makeEnv({ settings: { agents: { deepseek: { sandbox: 'read-only', cwd: dir, timeoutMin: 3 } }, devices: { models: { 'antigravity@local': { model: 'pro' } } } } });
  const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  const agy = await fakeAgy(e.root);
  try {
    const log = path.join(e.root, 'dsh.log');
    Object.assign(e.env, { PIGEON_DSH_BIN: fakeDsh(e.root), FAKE_DSH_LOG: log, PIGEON_AGY_HOME: agy.home, PIGEON_AGY_AGENTAPI: agy.api });
    // 应用派的（带 PIGEON_SEND_ID）：没写目录就用设置里的
    let r = await pigeon(['new', '--agent', 'dsh', 'hi'], { ...e.env, PIGEON_SEND_ID: 'x' });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    let band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]);
    const patch = path.join(e.pigeonHome, 'dsh-mcp.patch.yml');
    assert.deepEqual(call.argv, ['headless', '--patch', patch, '--json', '--permission-mode', 'read-only', '-'], '设置里的只读');
    assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(dir));
    const n = e.journal().notes.find(x => x.band === band);
    assert.ok(n.track.deadline - n.created <= 3 * 60000 + 1000, '超时用设置里的 3 分钟');
    // 命令里写了 --sandbox 的以命令为准
    r = await pigeon(['new', '--agent', 'dsh', '--sandbox', 'workspace-write', '--cwd', e.root, 'hi'], e.env);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[1]).argv, ['headless', '--patch', patch, '--json', '--permission-mode', 'workspace-write', '-']);
    // Antigravity 没写 --model：用接入页选的 pro
    r = await pigeon(['new', '--agent', 'antigravity', 'hi'], e.env);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.equal(e.journal().notes.find(x => x.band === band).model, 'pro');
  } finally { await agy.close(); await app.close(); await e.cleanup({ wait:true }); fs.rmSync(dir, { recursive: true, force: true }); }
});

// 假的 agy：读标准输入那一行，回 init、step_update、result；--conversation 接着说；FAKE_AGY_DENY 时在错误输出里说跳过了一个操作
function fakeAgyCli(dir) {
  const f = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(f, `#!/usr/bin/env node
import fs from 'node:fs';
const argv = process.argv.slice(2), opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ''; };
fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
const line = fs.readFileSync(0, 'utf8').split('\\n')[0], msg = JSON.parse(line).message.content.split('\\n')[0];
const id = opt('--conversation') || 'cli-conv-1';
if (process.env.FAKE_AGY_DENY) console.error('Permission denied: run_command "rm -rf build" requires approval (soft-denied in print mode)');
const out = [{ event: 'init', init: { cwd: process.cwd(), permission_mode: 'request-review', model: opt('--model') } },
  { event: 'step_update', step_update: { conversation_id: id, step_index: 0, state: 'DONE', step_type: 'user_input' } },
  { event: 'step_update', step_update: { conversation_id: id, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: '/tmp/x/sfx/hit.wav' } } } },
  { event: 'result', result: { conversation_id: id, status: process.env.FAKE_AGY_STATUS || 'SUCCESS', response: process.env.FAKE_AGY_DENY === 'empty' ? '' : '收到：' + msg, num_turns: 1 } }];
for (const o of out) { console.log(JSON.stringify(o)); if (o.event === 'step_update') await new Promise(r => setTimeout(r, Number(process.env.FAKE_AGY_STEP_MS) || 0)); }
`, { mode: 0o755 });
  return f;
}

test('装了 agy 就经命令行：新开、接着说、模型 + 强度拼成 id、设置里的 --mode；跳过的操作写进回信；设置选“应用”就走 agentapi', async () => {
  const e = makeEnv({ settings: { agents: { antigravity: { mode: 'accept-edits' } } } }); const app = await fakeApp(); e.env.PIGEON_PORT = String(app.port);
  const agy = await fakeAgy(e.root);
  try {
    const log = path.join(e.root, 'agy.log');
    Object.assign(e.env, { PIGEON_AGY_BIN: fakeAgyCli(e.root), FAKE_AGY_LOG: log, PIGEON_AGY_HOME: agy.home, PIGEON_AGY_AGENTAPI: agy.api });
    let r = await pigeon(['new', '--agent', 'antigravity', '--cwd', e.root, '--model', 'gemini-4-neon', '--effort', 'low', '听一下 a.wav'], { ...e.env, FAKE_AGY_DENY: '1', FAKE_AGY_STEP_MS: '400' });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /经 Antigravity 命令行 agy/);
    let band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    let n = e.journal().notes.find(x => x.band === band);
    assert.equal(n.track.method, 'agycli');
    assert.equal(n.to.session, 'cli-conv-1');
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]);
    assert.deepEqual(call.argv.slice(0, 5), ['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json']);
    assert.ok(call.argv.join(' ').includes('--model gemini-4-neon-low'));
    assert.ok(call.argv.join(' ').includes('--mode accept-edits'), '设置里的 --mode');
    assert.ok(!call.argv.join(' ').includes('a.wav'), '正文从标准输入给，不在命令行上');
    assert.ok(call.argv.join(' ').endsWith('--print-timeout 0'), '没设超时就不限，让它做完');
    assert.ok(app.events.some(x => x.band === band && /写 sfx\/hit\.wav（第 1 步）/.test(x.progress || '')), '在做什么报给了应用');
    assert.equal(n.progress || '', '', '做完就清掉');
    assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(e.root));
    r = await pigeon(['read', band], e.env);
    assert.match(r.stdout, /收到：听一下 a.wav/);
    assert.match(r.stdout, /被跳过了：Permission denied: run_command/);
    // 应用看全文：发出去的正文和完整回信
    r = await pigeon(['read', band, '--json'], e.env);
    const full = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.equal(full.state, 'home');
    assert.equal(full.failure, undefined);
    assert.equal(full.body, '听一下 a.wav');
    assert.match(full.answer, /^收到：听一下 a.wav[\s\S]*被跳过了/);
    // 过程：另存的输出里没有开头那行 init；读出来是写了哪个文件
    const tee = fs.readFileSync(path.join(e.env.PIGEON_HOME, 'trails', band + '.jsonl'), 'utf8');
    assert.ok(!tee.includes('"init"') && tee.includes('step_update'));
    r = await pigeon(['trail', band, '--json'], e.env);
    const tr = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.equal(tr.source, 'agycli');
    assert.equal(tr.steps[0].text, '写 sfx/hit.wav');
    // 命令行的对话概况库里有它：按标题接着说，走 --conversation，目录用它原来的
    const home = e.env.PIGEON_AGY_CLI_HOME; fs.mkdirSync(home, { recursive: true });
    execFileSync('sqlite3', [path.join(home, 'conversation_summaries.db'), `CREATE TABLE conversation_summaries (conversation_id text, title text, preview text, status text, workspace_uris text, last_modified_time datetime, nesting_depth integer); INSERT INTO conversation_summaries VALUES ('cli-conv-1', '听音频', '', 'IDLE', '["file://${e.root}"]', '2026-11-24T10:00:00Z', 0);`]);
    r = await pigeon(['send', '--to', '听音频', '再听一遍'], e.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    const call2 = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1));
    assert.ok(call2.argv.join(' ').includes('--conversation cli-conv-1'));
    assert.equal(fs.realpathSync(call2.cwd), fs.realpathSync(e.root));
    // 没正常结束：状态不是 SUCCESS 记成没回音
    r = await pigeon(['new', '--agent', 'antigravity', '--cwd', e.root, 'hi'], { ...e.env, FAKE_AGY_STATUS: 'ERROR' });
    band = bandOf(r.stdout);
    const failed = await until(() => e.journal().notes.find(n => n.band === band && n.state === 'failed'));
    assert.deepEqual(failed.failure, { code: 'unknown' });
    r = await pigeon(['new', '--agent', 'antigravity', '--cwd', e.root, '空回信'], { ...e.env, FAKE_AGY_DENY: 'empty' });
    band = bandOf(r.stdout);
    const empty = await until(() => e.journal().notes.find(n => n.band === band && ['failed', 'home'].includes(n.state)));
    assert.equal(empty.state, 'failed');
    assert.deepEqual(empty.failure, { code: 'permission' });
    // 设置选了“经 Antigravity 应用”：走 agentapi
    fs.writeFileSync(e.settingsFile, JSON.stringify({ agents: { antigravity: { via: 'app' } } }));
    r = await pigeon(['new', '--agent', 'antigravity', 'hi'], e.env);
    band = bandOf(r.stdout);
    await until(() => e.journal().notes.find(n => n.band === band)?.state === 'home');
    assert.equal(e.journal().notes.find(x => x.band === band).track.method, 'agy');
    // 没装 agy、又要走命令行：给提示，不发
    fs.writeFileSync(e.settingsFile, JSON.stringify({ agents: { antigravity: { via: 'cli' } } }));
    r = await pigeon(['new', '--agent', 'antigravity', 'hi'], { ...e.env, PIGEON_AGY_BIN: '' });
    assert.equal(r.code, 3);
    assert.match(r.stdout + r.stderr, /没找到 Antigravity 的命令行 agy/);
  } finally { await agy.close(); await app.close(); e.cleanup(); }
});
