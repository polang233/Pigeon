// 从真正的命令入口验证身份、授权与接力。模拟外部 CLI，不访问模型或账号。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, fakeApp, pigeon, until, PIGEON } from './helpers.mjs';
import { sender, childAgentEnv, dispatchPermission } from '../scripts/lib/common.mjs';
import { mmxAnswer } from '../scripts/lib/minimax.mjs';

const cl = { agent: 'claude', loft: 'local' }, cx = { agent: 'codex', loft: 'local' };
const envFor = async (t, settings = { leads: [cl] }, ask = 'release') => {
  const e = makeEnv({ settings }), app = await fakeApp({ ask, suggest: { kind: 'lead' } });
  t.after(e.cleanup);
  t.after(app.close);
  const fake = (name, code) => {
    const f = path.join(e.root, name + '.mjs');
    fs.writeFileSync(f, '#!/usr/bin/env node\n' + code, { mode: 0o700 });
    return f;
  };
  const agy = fake('agy', `
    import fs from 'node:fs';
    const { message } = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (process.env.PIGEON_WORKER_AGENT !== 'antigravity' || process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID || process.env.PIGEON_FROM_AGENT) process.exit(5);
    console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',conversation_id:'design',response:'已完成'}}));
  `);
  Object.assign(e.env, { PIGEON_PORT: String(app.port), PIGEON_AGY_BIN: agy, PIGEON_MMX_BIN: '' });
  const send = async (agent, env = {}, args = []) => {
    const r = await pigeon(['new', '--agent', agent, '--json', '--cwd', e.root, ...args, '--', '整理内容'], { ...e.env, ...env });
    return JSON.parse(r.stdout);
  };
  const wait = band => until(() => e.journal().notes.find(n => n.band === band && ['home', 'lost', 'failed', 'refused'].includes(n.state)));
  return { ...e, app, fake, send, wait };
};

test('显式身份、工具原生环境和发件渠道互不冒充', () => {
  const outer = { CLAUDE_CODE_SESSION_ID: 'cl', CODEX_THREAD_ID: 'cx', CODEX_SESSION_ID: 'other' };
  assert.equal(sender({}).agent, 'you');
  assert.equal(sender(outer).session, 'cx');
  assert.equal(sender({ CODEX_SESSION_ID: 'cx' }).agent, 'codex');
  assert.equal(sender({ ...outer, PIGEON_FROM_AGENT: 'you' }).agent, 'you');
  assert.equal(sender({ ...outer, PIGEON_VIA_MCP: '1' }).agent, 'unknown');
  assert.equal(sender({ ...outer, PIGEON_FROM_AGENT: 'cursor' }).session, '');
  const inner = childAgentEnv('deepseek', 'b-0011223344', { ...outer, PIGEON_VIA_MCP: '1',
    PIGEON_FROM_AGENT: 'codex', PIGEON_FROM_PLACE: 'config', PIGEON_TASK_ID: 'pg-abcdef' });
  assert.deepEqual(inner, { PIGEON_BAND: 'b-0011223344', PIGEON_WORKER_AGENT: 'deepseek' });
  assert.equal(sender(inner).agent, 'deepseek');
  assert.equal(dispatchPermission(cx, { leads: [cx] }, { viaMcp: true, source: 'handshake' }), 'ask');
  assert.equal(dispatchPermission(cl, { leads: [cx] }), 'ask');
});

test('Codex 从终端直接给反重力派活，仍按指挥和转派许可处理', async t => {
  const e = await envFor(t);
  const info = JSON.parse((await pigeon(['whoami', '--json'], { ...e.env, CODEX_THREAD_ID: 'cx-original' })).stdout);
  assert.deepEqual([info.from.agent, info.dispatch, info.via, info.leads], ['codex', 'ask', 'cli', [cl]]);
  assert.deepEqual(info.mcp, { configured: [], lastHandshake: null });
  const { band } = await e.send('antigravity', { CODEX_THREAD_ID: 'cx-original' });
  const n = await e.wait(band);
  assert.equal(n.state, 'home');
  assert.equal(n.from.agent, 'codex');
  assert.equal(n.from.session, 'cx-original');
  assert.equal(n.to.agent, 'antigravity');
  assert.equal(n.to.cwd, e.root);
  const read = JSON.parse((await pigeon(['read', band, '--json'], e.env)).stdout);
  const { origin, ...readFrom } = read.from;
  assert.deepEqual(readFrom, info.from);
  assert.ok(!origin?.session, '终端里已有会话号，不重复记');
  assert.equal(e.app.asks.length, 1);
  assert.equal(e.app.asks[0].from.agent, 'codex');
  assert.equal(e.app.suggests[0].from, 'codex@local');
  assert.ok(e.app.events.filter(x => x.band === band).every(x => x.from.agent === 'codex'));
});

test('Claude → Codex → 反重力，后台转派带父编号和真实身份，无需猜测相邻任务', async t => {
  const e = await envFor(t);
  e.env.PIGEON_CODEX_BIN = e.fake('cx', `
    import { execFileSync } from 'node:child_process';
    console.log(JSON.stringify({type: 'thread.started', thread_id: 'cx-child'}));
    console.log(JSON.stringify({type: 'turn.started'}));
    const out = JSON.parse(execFileSync(process.execPath, [${JSON.stringify(PIGEON)}, 'new', '--agent', 'antigravity', '--json', '--', '看设计'],
      { encoding: 'utf8', env: { ...process.env, CODEX_THREAD_ID: 'cx-child' } }));
    if (!out.ok) process.exit(3);
    execFileSync(process.execPath, [${JSON.stringify(PIGEON)}, 'wait', out.band, '--timeout', '0.1']);
    console.log(JSON.stringify({type: 'item.completed', item: {type: 'agent_message', text:'已核对'}}));
    console.log(JSON.stringify({type: 'turn.completed', usage: {input_tokens: 3, cached_input_tokens: 0, output_tokens: 2}}));
  `);
  const { band } = await e.send('codex');
  const n = await e.wait(band);
  assert.equal(n.state, 'home', n.error);
  const sub = e.journal().notes.find(x => x.parent_id === band);
  assert.equal(sub.chain, band);
  assert.equal(sub.count, 2);
  assert.equal(sub.reply_to, '');
  assert.equal(n.from.agent, 'claude');
  assert.deepEqual([sub.from.agent, sub.from.session, sub.to.agent, sub.state], ['codex', 'cx-child', 'antigravity', 'home']);
  assert.equal(e.app.asks.length, 1);
  assert.equal(e.app.asks[0].band, sub.band);
  assert.equal(e.app.events.find(x => x.band === sub.band).parent_id, band);
  const wrong = await e.send('antigravity', { CODEX_THREAD_ID: 'cx-other' }, ['--parent-id', band]);
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /parent-id/);
});

test('转派遵守上限与明确禁用，即便全局关闭询问也不能绕过', async t => {
  const e = await envFor(t, { leads: [cl], post: { askRelay: false, maxHops: 1 }, agents: { codex: { mcp: { send: 'no' } } } });
  const r = await e.send('antigravity', { CODEX_THREAD_ID: 'cx' });
  assert.equal(r.reason, 'blocked');
  assert.equal(e.app.asks.length, 0);
  const { band } = await e.send('antigravity');
  await e.wait(band);
  const nested = await e.send('codex', { PIGEON_WORKER_AGENT: 'antigravity', PIGEON_BAND: band });
  assert.equal(nested.reason, 'max_hops');
  assert.equal(e.calls().length, 0);
});

test('MiniMax 只用标准输入传单次文本，回信只取可见文本，支持重发但不可续聊', async t => {
  const e = await envFor(t);
  e.env.PIGEON_MMX_BIN = e.fake('mmx', `
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2, -2), ['text','chat','--messages-file','-','--output','json','--non-interactive','--max-tokens','65536','--model','MiniMax-M4']);
    assert.ok(process.argv.at(-2) === '--timeout' && Number(process.argv.at(-1)) > 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(0,'utf8')), [{ role:'user', content:'整理内容' }]);
    console.log(JSON.stringify({model:'MiniMax-M4',content:[{type:'thinking',thinking:'PRIVATE'},{type:'text',text:'初稿'}]}));
  `);
  const a = await e.send('minimax', {}, ['--model', 'MiniMax-M4']);
  const n = await e.wait(a.band);
  assert.equal(n.state, 'home', n.error);
  assert.equal(n.to.session, '');
  const read = await pigeon(['read', a.band, '--json'], e.env);
  assert.equal(JSON.parse(read.stdout).answer, '初稿');
  assert.doesNotMatch(read.stdout + JSON.stringify(e.app.events), /PRIVATE/);
  const b = JSON.parse((await pigeon(['resend', a.band, '--json'], e.env)).stdout);
  assert.equal((await e.wait(b.band)).retry_of, a.band);
  const sent = await pigeon(['send', '--to', a.band, '继续'], e.env);
  assert.equal(sent.code, 64);
  assert.match(sent.stderr, /单次文本/);
  assert.equal(e.calls().length, 0);
});

test('MiniMax 缺少命令、没有正文、命令出错时不报成功，也不记录登录信息', async t => {
  const e = await envFor(t);
  const a = await e.send('mmx');
  assert.equal(a.reason, 'offline');
  assert.equal((await e.wait(a.band)).state, 'refused');
  assert.equal(mmxAnswer({content:[{type:'thinking', text:'PRIVATE'}]}), '');
  assert.equal(mmxAnswer({content:[{type:'text',text:'{"te'}, {type:'thinking',text:'PRIVATE'},
    {type:'text',text:'xt":"ok"}'}]}), '{"text":"ok"}');
  assert.equal(mmxAnswer({error:{}, content:[{type:'text', text:'PRIVATE'}]}), '');
  e.env.PIGEON_MMX_BIN = e.fake('mmx', "console.error('PRIVATE'); process.exit(3);");
  const b = await e.send('minimax');
  const failed = await e.wait(b.band);
  assert.equal(failed.state, 'failed');
  assert.deepEqual(failed.failure, { code: 'auth' });
  assert.doesNotMatch(JSON.stringify(e.journal()) + JSON.stringify(e.app.events), /PRIVATE/);
});

test('已停用或移除的指挥不能靠旧的指挥配置继续派活', async t => {
  const e = await envFor(t, { connect: { v: 1 }, leads: [cl, cx], agents: { claude: { added: {} }, codex: { added: null } } });
  const env = { CODEX_THREAD_ID: 'cx' };
  const info = JSON.parse((await pigeon(['whoami', '--json'], { ...e.env, ...env })).stdout);
  assert.deepEqual(info.leads, [cl]);
  assert.equal(info.dispatch, 'no');
  assert.equal((await e.send('antigravity', env)).reason, 'blocked');
  assert.equal(dispatchPermission(cx, { leads: [cx], devices: { off: { local: ['codex'] } } }), 'no');
  assert.equal((await e.send('codex')).reason, 'blocked', '停用的接收方不再接新活');
  assert.equal(e.calls().length, 0);
});
