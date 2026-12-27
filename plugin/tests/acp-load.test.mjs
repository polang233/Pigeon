import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { acpPrompt } from '../scripts/lib/acp.mjs';
import { t as tr } from '../scripts/lib/i18n.mjs';
import { groupAlive } from '../scripts/lib/proc.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-acp-load.mjs', import.meta.url));
const resumeId = 'ses_原始编号', text = '只发这一轮';
const progress = key => tr('cli.acp.transport.' + key);

function fake(t, mode) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acp-load-private-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, 'trace.jsonl');
  const log = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map(JSON.parse) : [];
  const methods = () => log().filter(m => m.method).map(m => m.method);
  const updates = [];
  let pid, ready = 0;
  const options = {
    command: process.execPath, args: [fixture, mode], cwd, resumeId, text, timeoutMs: 4000,
    env: { HOME: cwd, TMPDIR: cwd, ACP_TRACE: file },
    onSpawn(child) { pid = child.pid; },
    onUpdate(value) { updates.push(value); },
    onReady() { ready++; },
  };
  const stopped = () => {
    assert.ok(pid);
    assert.equal(groupAlive(pid), false);
  };
  const safe = code => e => {
    assert.equal(e.code, code);
    assert.doesNotMatch(e.stack + JSON.stringify([e, updates]), /acp-load-private-|fixture-private|勿外传|原始编号|只发这一轮/);
    return true;
  };
  return { options, log, methods, updates, stopped, safe, get ready() { return ready; } };
}

test('新建只报告本次握手的真实加载能力，保持原有可枚举返回值', async t => {
  for (const mode of ['ok', 'absent', 'disabled', 'resumeOnly']) {
    const f = fake(t, mode);
    const { resumeId: unused, ...options } = f.options;
    const result = await acpPrompt(options);
    assert.equal(result.canLoad, mode === 'ok');
    assert.deepEqual(result, { sessionId: resumeId, answer: '新回复' });
    assert.deepEqual(f.methods(), ['initialize', 'session/new', 'session/prompt']);
    f.stopped();
  }
});

test('加载接受标准空对象或一致的 ID，等回放和异步确认结束后只发新正文', async t => {
  for (const mode of ['ok', 'explicit']) {
    const f = fake(t, mode);
    let atReady;
    const result = await acpPrompt({ ...f.options, async onReady() {
      f.options.onReady();
      await wait(20);
      atReady = f.methods();
    } });
    assert.equal(f.ready, 1);
    assert.deepEqual(atReady, ['initialize', 'session/load']);
    assert.deepEqual(f.methods(), [...atReady, 'session/prompt']);
    const [, load, prompt] = f.log();
    assert.deepEqual(load.params, { sessionId: resumeId, cwd: f.options.cwd, mcpServers: [] });
    assert.deepEqual(prompt.params, { sessionId: resumeId, prompt: [{ type: 'text', text }] });
    assert.deepEqual(result, { answer: '新回复', sessionId: resumeId });
    assert.equal(result.canLoad, true);
    assert.deepEqual(f.updates, ['connecting', 'waiting', 'receiving'].map(progress));
    f.stopped();
  }
});

test('无效或敏感 ID、缺少绝对工作目录、Grok 加载均在启动前拒绝', async t => {
  const f = fake(t, 'ok');
  for (const id of [undefined, null, false, 0, {}, '', '  ', ' id ', 'a\nb', 'a\0b', 'x'.repeat(1025), 'sk-' + 'x'.repeat(24)]) {
    await assert.rejects(acpPrompt({ ...f.options, resumeId: id }), f.safe('protocol'));
  }
  for (const cwd of [undefined, '', '.']) {
    await assert.rejects(acpPrompt({ ...f.options, cwd }), f.safe('start'));
  }
  await assert.rejects(acpPrompt({ ...f.options, grokCachedAuth: true }), f.safe('capabilities'));
  assert.equal(f.ready, 0);
  assert.deepEqual(f.log(), []);
});

test('没有明确声明 loadSession 时只握手，绝不改用 new 或 resume', async t => {
  for (const mode of ['absent', 'disabled', 'resumeOnly', 'wrongType']) {
    const f = fake(t, mode);
    await assert.rejects(acpPrompt(f.options), f.safe('capabilities'));
    assert.deepEqual(f.methods(), ['initialize']);
    assert.equal(f.ready, 0);
    f.stopped();
  }
});

for (const [mode, code] of Object.entries({
  missing: 'capabilities', otherDir: 'capabilities', wrongId: 'protocol', nullId: 'protocol',
  wrongCwd: 'protocol', wrongDirectory: 'protocol', wrongReplay: 'protocol', negative: 'failed',
  failure: 'failed', cancelRpc: 'cancelled', malformed: 'protocol', trailing: 'protocol', disconnect: 'closed',
})) {
  test('加载失败即停止，不确认送达、不重开、不泄露错误或回放内容 · ' + mode, async t => {
    const f = fake(t, mode);
    await assert.rejects(acpPrompt(f.options), f.safe(code));
    assert.deepEqual(f.methods(), ['initialize', 'session/load']);
    assert.equal(f.ready, 0);
    assert.deepEqual(f.updates, [progress('connecting')]);
    f.stopped();
  });
}

test('回放与新一轮的反向授权请求都拒绝，只有新一轮报告拒绝进度', async t => {
  const f = fake(t, 'permission');
  await assert.rejects(acpPrompt(f.options), error =>
    f.safe('cancelled')(error) && error.failure?.code === 'permission');
  const replies = f.log().filter(m => !m.method);
  assert.deepEqual(replies.map(m => m.id), ['replay', 'live']);
  for (const m of replies) assert.deepEqual(m.result, { outcome: { outcome: 'selected', optionId: 'no' } });
  assert.deepEqual(f.updates, ['connecting', 'waiting', 'denied'].map(progress));
  f.stopped();
});

test('新一轮为空或失败时不返回历史或半截回复', async t => {
  for (const mode of ['empty', 'failedPrompt']) {
    const f = fake(t, mode);
    await assert.rejects(acpPrompt(f.options), f.safe(mode === 'empty' ? 'empty' : 'failed'));
    assert.deepEqual(f.methods(), ['initialize', 'session/load', 'session/prompt']);
    f.stopped();
  }
});

test('拒绝送达或确认回调异常时不发送正文', async t => {
  for (const code of ['cancelled', 'failed']) {
    const f = fake(t, 'ok');
    await assert.rejects(acpPrompt({ ...f.options, async onReady() {
      if (code === 'failed') throw Error('fixture-private');
      return false;
    } }), f.safe(code));
    assert.deepEqual(f.methods(), ['initialize', 'session/load']);
    f.stopped();
  }
});

for (const stage of ['load', 'ready', 'prompt']) {
  test('超时或中止均能收尾，只取消实际发出的 prompt · ' + stage, { timeout: 8000 }, async t => {
    for (const code of ['cancelled', 'timeout']) {
      const f = fake(t, { load: 'silent', ready: 'ok', prompt: 'hang' }[stage]);
      const controller = new AbortController();
      const checking = assert.rejects(acpPrompt({ ...f.options,
        signal: controller.signal, timeoutMs: code === 'timeout' ? 600 : 4000,
        onReady() {
          f.options.onReady();
          if (stage === 'ready') return new Promise(() => {});
        },
      }), f.safe(code));
      if (code === 'cancelled') {
        const reached = () => stage === 'ready' ? f.ready : f.methods().includes('session/' + stage);
        for (let i = 0; i < 150 && !reached(); i++) await wait(10);
        controller.abort('fixture-private');
      }
      await checking;
      assert.equal(f.ready, stage === 'load' ? 0 : 1);
      assert.deepEqual(f.methods(), ['initialize', 'session/load', ...(stage === 'prompt' ? ['session/prompt', 'session/cancel'] : [])]);
      if (stage === 'prompt') assert.deepEqual(f.log().at(-1).params, { sessionId: resumeId });
      f.stopped();
    }
  });
}
