// 云机复现。Windows 分支在独立进程内选择，仍使用宿主机的临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { makeEnv, pigeon, PIGEON, until } from './helpers.mjs';

test('停止回执按最终核实的结果报告 killed', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  fs.mkdirSync(e.pigeonHome, { recursive: true });
  for (const [pgid, outcome] of [[2147483646, 'killed'], [undefined, 'unconfirmed']]) {
    const band = 'b-0123456789';
    const note = { band, kind: 'new', via: 'queue', state: 'delivered', created: Date.now(),
      from: { agent: 'you' }, to: { agent: 'codex' }, track: { method: 'exec', pgid } };
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ version: 1, notes: [note] }));
    const r = await pigeon(['stop', band, '--json'], e.env);
    const j = JSON.parse(r.stdout);
    assert.equal(j.outcome, outcome, r.stdout);
    assert.equal(j.killed, outcome === 'killed');
  }
});

test('英文任务详情保留对方原文并使用英文标点', async t => {
  const e = makeEnv({ mode: 'fail', settings: { language: 'en' } });
  t.after(e.cleanup);
  const r = await pigeon(['new', '--loft', 'local', '--cwd', e.root, '--json', 'test'], e.env);
  const n = await until(() => e.journal().notes.find(n => n.band === JSON.parse(r.stdout).band && n.state === 'failed'));
  assert.match(n.error, /: model exploded\. Check/);
  assert.doesNotMatch(n.error, /[\p{Script=Han}：。]/u);
});

test('重开应用后，运行中和已结束的 Codex 任务区分缺少记录的原因', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const file = new URL('../scripts/lib/trail.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', 'import {trailOf} from ' + JSON.stringify(file) + ';' +
    'for (const state of ["delivered","failed"]) console.log(trailOf({state,to:{session:"id"},track:{method:"exec",watcher:process.pid,rollout:process.env.HOME+"/missing"}}).note)'],
    { env: e.env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split('\n'), ['还在运行，暂时没有过程记录', '没找到 Codex 的对话记录']);
});

for (const args of [[], ['--json'], ['--reset','--yes'], ['move','--to','target'], ['move','--default'], ['move','--recover'], ['move','--abandon'], ['use-default'], ['migrate-default'], ['fix-paths']]) {
  test('Windows data 只读 ' + args.join(' '), t => {
    const e = makeEnv();
    t.after(e.cleanup);
    const appdata = path.join(e.root, 'AppData', 'Roaming');
    const file = path.join(appdata, 'Pigeon', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"language":"en"}');
    const env = { ...e.env, APPDATA: appdata, USERPROFILE:e.root };
    delete env.PIGEON_SETTINGS_FILE;
    fs.mkdirSync(e.pigeonHome);
    fs.writeFileSync(path.join(e.pigeonHome,'journal.json'), '{"notes":[]}');
    const before = fs.readdirSync(e.root, { recursive:true }).sort();
    const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})', PIGEON, 'data', ...args], { cwd:e.root, env, encoding:'utf8' });
    assert.doesNotMatch(r.stdout + r.stderr, /Application Support|Pigeon\.app|on this Mac|这台 Mac/i);
    if (args.length && args[0] !== '--json') {
      assert.notEqual(r.status, 0);
      assert.match(r.stdout + r.stderr, /Windows.*(support|available)/i);
    } else {
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.stdout.includes(file) || (args[0] === '--json' && JSON.parse(r.stdout).settingsFile === file), r.stdout);
    }
    assert.deepEqual(fs.readdirSync(e.root, { recursive:true }).sort(), before);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"language":"en"}');
  });
}

test('清理前等仍在写入的看护进程退出', async t => {
  const e = makeEnv();
  fs.mkdirSync(e.pigeonHome);
  const child = spawn(process.execPath, ['-e', 'process.on("message", () => process.exit(0)); process.send("ready")'],
    { env: e.env, stdio: ['ignore','ignore','ignore','ipc'] });
  t.after(() => { if (child.connected) child.kill(); e.cleanup(); });
  await once(child, 'message');
  fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({ notes: [{ state:'home', track:{ watcher:child.pid } }] }));
  const done = once(child, 'exit');
  setImmediate(() => { if (child.connected) child.send('finish'); });
  await e.cleanup({ wait: true });
  assert.ok(!child.connected);
  await done;
  assert.ok(!fs.existsSync(e.root));
});
