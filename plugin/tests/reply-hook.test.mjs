import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fakeApp, makeEnv, pigeon, SCRIPTS } from './helpers.mjs';

const exec = promisify(execFile);

test('Claude Code 的 Stop 与下一轮提示只交付本会话未取回的编号', async t => {
  const config = JSON.parse(fs.readFileSync(new URL('../hooks/hooks.json', import.meta.url)));
  for (const event of ['Stop', 'UserPromptSubmit'])
    assert.ok(config.hooks[event].flatMap(g => g.hooks).some(h => h.command.includes('reply-hint.mjs') && h.timeout === 2));
  const settings = {};
  const e = makeEnv();
  const app = await fakeApp({ settings, ask: 'release' });
  e.env.PIGEON_PORT = String(app.port);
  e.env.PIGEON_APPS_DIRS = e.root;
  t.after(async () => { await app.close(); e.cleanup(); });
  const session = e.env.CLAUDE_CODE_SESSION_ID, created = Date.now();
  const from = { agent: 'claude', loft: 'local', session };
  const job = (i, state, sender = from) => ({
    band: 'b-' + String(i).padStart(10, '0'), from: sender, to: { agent: 'codex', loft: 'local', session: '' },
    state, created, updated: created, answer_preview: 'UNTRUSTED', replyReady: true,
  });
  const notes = [job(1, 'home'), job(2, 'failed'), { ...job(3, 'flying'), replyReady: undefined }, job(4, 'lost'),
    job(5, 'home', { ...from, session: 'other' }), job(6, 'failed')];
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  const file = path.join(e.pigeonHome, 'journal.json');
  const legacy = { ...job(8, 'home'), replyReady: undefined };
  fs.writeFileSync(file, JSON.stringify({ notes: [legacy, ...notes] }));
  const run = 'pg-hook001', runs = path.join(e.pigeonHome, 'runs');
  fs.mkdirSync(runs);
  fs.writeFileSync(path.join(runs, run + '.meta.json'), JSON.stringify({ id: run, status: 'failed', from }));
  const readRun = await pigeon(['read', run, '--json', '--passive'], e.env);
  assert.equal(readRun.code, 0);
  const hook = async (event = 'Stop', extra = {}) => {
    const child = exec(process.execPath, [path.join(SCRIPTS, 'reply-hint.mjs')], { env: e.env, timeout: 2000 });
    child.child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: session, ...extra }));
    const { stdout, stderr } = await child;
    assert.equal(stderr, '');
    return stdout && JSON.parse(stdout).hookSpecificOutput;
  };
  // 同一会话 wait 会盖取回标记，别的会话和 --passive 均不会盖。
  await pigeon(['wait', notes[5].band, '--json'], e.env);
  await pigeon(['read', notes[1].band, '--json'], { ...e.env, CLAUDE_CODE_SESSION_ID: 'other' });
  await pigeon(['read', run, '--json'], e.env);
  const result = await pigeon(['run', '--json', '--cwd', e.root, '--', '写摘要'], e.env);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const readyRun = JSON.parse(result.stdout).id;
  assert.equal(JSON.parse(fs.readFileSync(path.join(runs, readyRun + '.meta.json'))).replyReady, true);
  fs.writeFileSync(path.join(runs, 'pg-hook003.meta.json'), JSON.stringify({ id: 'pg-hook003', status: 'done', from }));
  assert.equal(await hook('Stop', { stop_hook_active: true }), '');
  settings.paused = { all: true };
  assert.equal(await hook(), '');
  delete settings.paused;
  settings.devices = { off: { local: ['claude'] } };
  assert.equal(await hook(), '');
  delete settings.devices;
  const stopped = await hook();
  assert.equal(stopped.hookEventName, 'Stop');
  assert.match(stopped.additionalContext, new RegExp(notes[0].band + '.*' + notes[1].band));
  assert.match(stopped.additionalContext, new RegExp(readyRun));
  assert.doesNotMatch(stopped.additionalContext, new RegExp(run + '|pg-hook003|' + legacy.band));
  for (const n of notes.slice(2)) assert.ok(!stopped.additionalContext.includes(n.band), n.band);
  assert.ok(!stopped.additionalContext.includes('UNTRUSTED'));
  assert.equal(await hook(), '');
  assert.equal(await hook('UserPromptSubmit'), '');

  const journal = new URL('../scripts/lib/journal.mjs', import.meta.url).href;
  await exec(process.execPath, ['--input-type=module', '-e',
    `const { patchNote } = await import(${JSON.stringify(journal)});
      await patchNote(process.argv[1], { state: 'failed' });`, notes[2].band], { env: e.env });
  assert.equal(e.journal().notes.find(n => n.band === notes[2].band).replyReady, true);
  assert.equal(e.journal().notes.find(n => n.band === legacy.band).replyReady, undefined);
  const prompt = await hook('UserPromptSubmit');
  assert.equal(prompt.hookEventName, 'UserPromptSubmit');
  assert.match(prompt.additionalContext, new RegExp(notes[2].band));
  assert.equal(await hook(), '');
  // 碰到普通文件以外的任务记录也得立即放行。
  e.env.PIGEON_PORT = '1';
  const last = job(7, 'failed');
  fs.writeFileSync(file, JSON.stringify({ notes: [last] }));
  assert.equal(await hook(), '');
  const executable = path.join(e.root, 'Pigeon.app/Contents/MacOS/Pigeon');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, '');
  if (process.platform !== 'win32') assert.match((await hook()).additionalContext, new RegExp(last.band));
  fs.writeFileSync(file, '{broken json');
  assert.equal(await hook(), '');
});
