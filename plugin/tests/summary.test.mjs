// 假应用和临时对话，核对命令行写下的标题、状态事件和正文边界。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIX, makeEnv, fakeApp, pigeon, until, T } from './helpers.mjs';

test('send 显式标题随日志和事件保留，默认会话名不带标记', async ctx => {
  const e = makeEnv();
  ctx.after(e.cleanup);
  const app = await fakeApp();
  ctx.after(app.close);
  assert.notEqual(app.port, 47321);
  e.env.PIGEON_PORT = String(app.port);
  for (const title of ['本次复查', '']) {
    const text = '检查所有文件\n- 回报结果';
    const args = ['send', '--to', T.local, ...(title ? ['--title', title] : []), '--json', '--', text];
    const r = await pigeon(args, e.env);
    assert.equal(r.code, 0, r.stderr);
    const { band } = JSON.parse(r.stdout);
    const events = () => app.events.filter(x => x.band === band && x.hook_event_name === 'PigeonNote');
    await until(() => events().some(x => x.state === 'home'));
    const saved = e.journal().notes.find(n => n.band === band);
    assert.doesNotMatch(JSON.stringify(saved), /检查所有文件/);
    assert.equal(events()[0].preview, text);
    for (const n of [saved, ...events()]) {
      assert.equal(n.to.title, title || '跑测试');
      assert.equal(n.to.explicit_title, title ? true : undefined);
    }
  }
});

test('Codex 新派给 Claude Code 和 agy，标题贯穿排队、补会话和回信，完整正文独立保存', async ctx => {
  const e = makeEnv({ settings: { leads: [{ agent: 'codex' }], agents: {
    codex: { added: { places: ['config'] } }, claude: { added: { at: 1, places: ['cli'] } },
    antigravity: { added: { at: 1, places: ['cli'] }, via: 'cli' },
  } } });
  ctx.after(e.cleanup);
  const app = await fakeApp();
  ctx.after(app.close);
  assert.notEqual(app.port, 47321);
  const file = name => path.join(e.root, name);
  const reply = '**完成**\n- `test`\n- [报告](https://example.org)';
  fs.mkdirSync(file('bin'));
  fs.writeFileSync(file('scenario'), 'ok');
  fs.writeFileSync(file('bin/claude'), '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(FIX, 'fake-claude.mjs') + '" "$@"\n', { mode: 0o755 });
  fs.writeFileSync(file('bin/agy'), '#!/usr/bin/env node\nimport("node:fs").then(fs => { fs.readFileSync(0); console.log(process.env.FAKE_EVENTS); });\n', { mode: 0o755 });
  Object.assign(e.env, {
    PIGEON_PORT: String(app.port), CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: 'sender', TMPDIR: e.root,
    PIGEON_CLAUDE_BIN: file('bin/claude'), PIGEON_AGY_BIN: file('bin/agy'), PIGEON_AGY_AGENTAPI: '',
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'),
    FAKE_EVENTS: [
      { event: 'step_update', step_update: { conversation_id: 'new-id' } },
      { event: 'result', result: { conversation_id: 'new-id', status: 'SUCCESS', response: reply } },
    ].map(x => JSON.stringify(x)).join('\n'),
  });
  for (const agent of ['claude', 'antigravity']) {
    const title = '核对摘要', text = '只在详情展示\n- 第一步\n- 第二步';
    const r = await pigeon(['new', '--json', '--agent', agent, ...(agent === 'claude' ? [] : ['--cwd', e.root]), '--title', title, '--', text], e.env);
    assert.equal(r.code, 0, r.stderr + r.stdout);
    const { band } = JSON.parse(r.stdout);
    await until(() => app.events.some(n => n.band === band && n.state === 'home'));
    const events = app.events.filter(n => n.hook_event_name === 'PigeonNote' && n.band === band);
    const saved = e.journal().notes.find(n => n.band === band);
    assert.equal(saved.from.agent, 'codex');
    assert.equal(saved.to.session, agent === 'claude' ? '' : 'new-id');
    assert.equal(events[0].preview, text);
    if (agent === 'antigravity') assert.equal(events.at(-1).answer_preview, reply);
    for (const n of [saved, ...events]) assert.equal(n.to.title, title);
    assert.doesNotMatch(JSON.stringify(saved), /只在详情展示/);
    assert.equal(fs.readFileSync(path.join(e.pigeonHome, 'bodies', band + '.md'), 'utf8'), text);
  }
});
