// 只运行临时目录里的假 mmx。对照 MiniMax-AI/cli v1.0.31 的 test/fixtures/text-chat-response.json。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mmxAnswer, textChat, exitError } from '../scripts/lib/minimax.mjs';

const thinking = { type: 'thinking', thinking: 'PRIVATE', text: 'PRIVATE' };
const text = { type: 'text', text: '正文' };
const message = {
  id: 'msg_fixture', role: 'assistant', type: 'message', model: 'MiniMax-M3.1-Flash',
  content: [thinking, { type: 'text', text: ' 第一段\n' }, text], stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 8 },
};

function fakeChat(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mmx-result-'));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const bin = path.join(home, 'mmx.mjs');
  fs.writeFileSync(bin, '#!' + process.execPath + '\n' + `
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const { model, code } = JSON.parse(fs.readFileSync('config'));
    const args = ['text','chat','--messages-file','-','--output','json','--non-interactive','--max-tokens','65536'];
    if (model) args.push('--model', model);
    // 截止时间在 5 秒后，请求超时跟着它走
    assert.deepEqual(process.argv.slice(2, -2), args);
    assert.equal(process.argv.at(-2), '--timeout');
    assert.ok(Number(process.argv.at(-1)) >= 1 && Number(process.argv.at(-1)) <= 5);
    assert.deepEqual(JSON.parse(fs.readFileSync(0)), [{role:'user',content:'写摘要'}]);
    fs.appendFileSync('calls', '1');
    console.error(JSON.stringify({error:{code, message:'PRIVATE', hint:'PRIVATE'}}));
    process.stdout.write(fs.readFileSync('response'));
    process.exitCode = code;
  `, { mode: 0o700 });
  return async (response, code = 0, model = '') => {
    fs.writeFileSync(path.join(home, 'config'), JSON.stringify({ model, code }));
    fs.writeFileSync(path.join(home, 'response'), Buffer.isBuffer(response) ? response : JSON.stringify(response));
    fs.writeFileSync(path.join(home, 'calls'), '');
    let started = 0;
    const result = await textChat({ bin, message: '写摘要', model, deadline: Date.now() + 5000,
      onStart: () => { started++; } });
    assert.equal(started, 1);
    assert.equal(fs.readFileSync(path.join(home, 'calls'), 'utf8'), '1');
    return result;
  };
}

test('单次非流式 Messages 只交付公开文本，不写模型就用默认的，输出上限放宽', async t => {
  const chat = fakeChat(t);
  assert.deepEqual(await chat(message), { answer: '第一段\n正文', model: message.model });
  assert.deepEqual(await chat({ content: [text], model: 'PRIVATE@example.invalid' }, 0, 'MiniMax-M4'),
    { answer: '正文', model: '' });
  for (const stop_reason of [undefined, null, 'stop', 'end_turn']) {
    assert.equal(mmxAnswer({ content: [text, thinking, text], stop_reason }), '正文正文');
  }
});

test('顾问与单次任务都拒绝截断、工具、错误和不明响应，诊断只返回枚举', async t => {
  const chat = fakeChat(t);
  const partial = { type: 'text', text: 'PRIVATE' };
  for (const [error, fields] of [
    ['max_tokens', { stop_reason: 'max_tokens', content: [thinking], usage: { output_tokens: 4096 } }],
    ['max_tokens', { stop_reason: 'max_tokens' }],
    ['max_tokens', { finish_reason: 'length' }],
    ['thinking', { content: [thinking, { type: 'text', text: '  ' }], usage: { output_tokens: 4096 } }],
    ['empty', { content: [] }],
    ['tool', { stop_reason: 'tool_use' }],
    ['tool', { content: [partial, { type: 'tool_use', input: { name: 'PRIVATE' } }] }],
    ['tool', { content: [{ type: 'tool_result', content: 'PRIVATE' }, partial] }],
    ['tool', { tool_calls: [{ name: 'PRIVATE' }] }],
    ['tool', { function_call: { arguments: 'PRIVATE' } }],
    ['api', { error: { message: 'PRIVATE' } }],
    ['api', { base_resp: { status_code: 1027, status_msg: 'PRIVATE' } }],
    ['api', { type: 'error' }],
    ['filtered', { stop_reason: 'refusal' }],
    ['stopped', { stop_reason: 'PRIVATE' }],
    ['format', { content: [partial, { type: 'unknown', text: 'PRIVATE' }] }],
    ['format', { content: [partial, { type: 'text', text: 1 }] }],
    ['format', { role: 'user' }],
  ]) {
    const data = { ...message, content: [partial], model: 'PRIVATE', ...fields };
    assert.equal(mmxAnswer(data), '');
    assert.deepEqual(await chat(data), { error });
  }
});

test('登录结果、流式汇总、其他接口和损坏的输出都不能充当非流式回答', async t => {
  const chat = fakeChat(t);
  for (const data of [
    { method: 'oauth', account: 'PRIVATE' }, { authenticated: false, message: 'PRIVATE' },
    { content: 'PRIVATE' }, { choices: [{ message: { content: 'PRIVATE' } }] },
    { data: message }, Buffer.from('PRIVATE\n' + JSON.stringify(message)), Buffer.alloc(0),
    Buffer.concat([Buffer.from('{"content":[{"type":"text","text":"'), Buffer.from([255]), Buffer.from('"}]}')]),
  ]) assert.deepEqual(await chat(data), { error: 'format' });
  assert.deepEqual(await chat(Buffer.alloc(4 * 1024 * 1024 + 1)), { error: 'too_large' });
});

test('随 mmx 加载的脚本取消 undici 的 300 秒限制，找不到 undici 也照常运行', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon mmx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'mmx.mjs'), dep = path.join(root, 'node_modules/undici');
  fs.writeFileSync(bin, '#!' + process.execPath + `\nconsole.log(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(globalThis.seen ?? null) }] }));`, { mode: 0o700 });
  const run = () => textChat({ bin, message: '写摘要', model: '', deadline: Date.now() + 5000, onStart() {} });
  assert.equal((await run()).answer, 'null');
  fs.mkdirSync(dep, { recursive: true });
  fs.writeFileSync(path.join(dep, 'index.js'), 'exports.Agent = class { constructor(o) { this.o = o; } }; exports.setGlobalDispatcher = a => { globalThis.seen = a.o; };');
  assert.deepEqual(JSON.parse((await run()).answer), { headersTimeout: 0, bodyTimeout: 0 });
});

test('等满 5 分钟才断开的算没写完，早早断开的才是连不上', () => {
  assert.equal(exitError(6, 301_000), 'cli_timeout');
  assert.equal(exitError(6, 2_000), 'network');
  assert.equal(exitError(6, 900_000), 'network');
  assert.equal(exitError(4, 301_000), 'quota');
});

test('退出码优先于看似成功的 stdout，CLI 超时与看护超时分开', async t => {
  const chat = fakeChat(t);
  for (const [code, error] of [[1, 'cli'], [2, 'usage'], [3, 'auth'], [4, 'quota'],
    [5, 'cli_timeout'], [6, 'network'], [10, 'filtered'], [99, 'cli']]) {
    assert.deepEqual(await chat(message, code), { error });
  }
  assert.deepEqual(await textChat({ deadline: Date.now() - 1, onStart: () => assert.fail() }), { error: 'timeout' });
});
