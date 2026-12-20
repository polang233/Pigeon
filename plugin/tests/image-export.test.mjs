import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeApp, makeEnv, pigeon } from './helpers.mjs';
import messages from '../i18n/zh-Hans.json' with { type: 'json' };

const message = key => messages[key] ?? key;

async function fixture(t, settings = {}) {
  const e = makeEnv({ settings: { language: 'zh-Hans', outputs: { keepDays: 0 }, ...settings } });
  t.after(e.cleanup);
  const app = await fakeApp();
  t.after(app.close);
  const cwd = fs.mkdirSync(path.join(e.root, 'project'), { recursive: true });
  const tmp = fs.mkdirSync(path.join(e.root, 'tmp'), { recursive: true });
  Object.assign(e.env, { PIGEON_PORT: String(app.port), TMPDIR: tmp, CFFIXED_USER_HOME: e.root });
  const run = extra => pigeon(['run', '--kind=image', '--cwd', cwd, '--temp', '--json', '画图'], { ...e.env, ...extra });
  const copy = id => pigeon(['outputs', 'copy', id, '--json'], e.env);
  const meta = id => JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'runs', `${id}.meta.json`), 'utf8'));
  const generated = path.join(cwd, '.local', 'generated');
  return { ...e, run, copy, meta, generated, app };
}

function receipt(result, code = 0) {
  assert.equal(result.code, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

function assertWarning(result, meta, app) {
  assert.ok(result.copy_errors?.length);
  assert.ok(result.summary.startsWith(message('cli.outputs.incomplete')), result.summary);
  const end = app.events.find(e => e.phase === 'end' && e.task_id === result.id);
  assert.deepEqual(end.copy_errors, result.copy_errors);
  assert.deepEqual(meta(result.id).copy_errors, result.copy_errors);
}

test('原图归档拒绝 raw 目录链接，仍交付有效成品', async t => {
  const { root, run, meta, generated, app, codexHome } = await fixture(t, { outputs: { keepDays: 0, keepRaw: true } });
  const outside = fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
  const bin = path.join(root, 'codex-raw-link');
  const threadId = 'image-export-fixture';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in'); process.exit(0); }
const out = args[args.indexOf('--add-dir') + 1];
const data = Buffer.from(${JSON.stringify(png)}, 'base64');
const thread_id = ${JSON.stringify(threadId)};
const cache = path.join(process.env.CODEX_HOME, 'generated_images', thread_id);
fs.mkdirSync(cache, { recursive: true });
fs.writeFileSync(path.join(cache, 'original.png'), data);
fs.writeFileSync(path.join(out, 'ok.png'), data);
fs.symlinkSync(${JSON.stringify(outside)}, path.join(out, 'raw'), 'dir');
console.log(JSON.stringify({ type: 'thread.started', thread_id }));
console.log(JSON.stringify({ type: 'turn.completed' }));
`, { mode: 0o700 });

  const result = receipt(await run({ PIGEON_CODEX_BIN: bin }));
  assert.equal(result.status, 'done');
  assert.deepEqual(result.files, [path.join(generated, 'ok.png')]);
  assert.deepEqual(result.raw, []);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.readlinkSync(path.join(result.out_dir, 'raw')), outside);
  assert.deepEqual(fs.readFileSync(path.join(codexHome, 'generated_images', threadId, 'original.png')), Buffer.from(png, 'base64'));
  assert.ok(result.copy_errors.some(e => e.includes(message('cli.outputs.unsafeRawDir'))));
  assertWarning(result, meta, app);
});

test('校验拒收的文件留在原处，手动补复制也只交付通过检查的成品', async t => {
  const { run, copy, meta, generated, app } = await fixture(t);
  const result = receipt(await run({ FAKE_CODEX_OUT: 'ok.png,invalid-second.png' }));
  const rejected = path.join(result.out_dir, 'invalid-second.png');
  assert.equal(result.status, 'done');
  assert.deepEqual(result.files, [path.join(generated, 'ok.png')]);
  assert.deepEqual(result.outputs, [path.join(result.out_dir, 'ok.png')]);
  assert.equal(fs.readFileSync(rejected, 'utf8'), 'not an image');
  assert.match(result.copy_errors[0], /已跳过 1 个/);
  assertWarning(result, meta, app);

  const retry = receipt(await copy(result.id));
  assert.deepEqual(retry.files, result.files);
  assert.deepEqual(retry.errors, result.copy_errors);
  assert.deepEqual(meta(result.id).copy_errors, retry.errors);
  assert.equal(fs.readFileSync(rejected, 'utf8'), 'not an image');
});

test('有效成品部分复制失败时保留原件，排除阻塞后可以补复制', async t => {
  const { run, copy, meta, generated, app } = await fixture(t);
  fs.mkdirSync(generated, { recursive: true });
  const blocked = path.join(generated, 'blocked');
  fs.writeFileSync(blocked, '项目里的已有文件');
  const result = receipt(await run({ FAKE_CODEX_OUT: 'ok.png,blocked/second.png' }));
  const saved = path.join(result.out_dir, 'blocked', 'second.png');
  assert.equal(result.status, 'done');
  assert.deepEqual(result.files, [path.join(generated, 'ok.png')]);
  assert.ok(result.outputs.includes(saved));
  assert.match(result.copy_errors[0], /second\.png/);
  assert.equal(fs.readFileSync(blocked, 'utf8'), '项目里的已有文件');
  assertWarning(result, meta, app);

  fs.unlinkSync(blocked);
  const retry = receipt(await copy(result.id));
  const delivered = path.join(blocked, 'second.png');
  assert.deepEqual(new Set(retry.files), new Set([...result.files, delivered]));
  assert.deepEqual(fs.readFileSync(delivered), fs.readFileSync(saved));
  assert.deepEqual(meta(result.id).copy_errors, []);
  assert.deepEqual(fs.readdirSync(generated).sort(), ['blocked', 'ok.png']);
});

test('项目复制全部失败时，仍用收件箱里的有效成品作为返回文件', async t => {
  const { run, meta, generated, app } = await fixture(t);
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  fs.writeFileSync(generated, '项目里的已有文件');
  const result = receipt(await run({ FAKE_CODEX_OUT: 'ok.png,second.png' }));
  assert.equal(result.status, 'done');
  assert.deepEqual(result.copied, []);
  assert.deepEqual(result.files, ['ok.png', 'second.png'].map(file => path.join(result.out_dir, file)));
  assert.ok(result.files.every(file => fs.existsSync(file)));
  assert.equal(result.copy_errors.length, 2);
  assertWarning(result, meta, app);
});

test('补复制绑定最初的项目目录，被替换后不写进同名目录', async t => {
  const { run, copy, root, generated } = await fixture(t, {codex:{imageCopy:false}});
  const result = receipt(await run({FAKE_CODEX_OUT:'ok.png'}));
  const project = path.join(root,'project');
  fs.renameSync(project, project+'-old');
  fs.mkdirSync(project);
  const retry = receipt(await copy(result.id),1);
  assert.equal(retry.error, message('cli.order.projectChanged'));
  assert.ok(!fs.existsSync(generated));
  assert.ok(fs.existsSync(result.outputs[0]));
});

test('试画始终留在收件箱，手动补复制也不会写项目', async t => {
  const { run, copy, pigeonHome, generated } = await fixture(t, {codex:{imageCopy:false}});
  const result = receipt(await run({FAKE_CODEX_OUT:'ok.png'}));
  const file=path.join(pigeonHome,'runs',result.id+'.meta.json');
  const meta=JSON.parse(fs.readFileSync(file,'utf8'));
  fs.writeFileSync(file,JSON.stringify({...meta,imageCheck:true}));
  assert.equal(receipt(await copy(result.id),1).error,message('cli.outputs.trial'));
  assert.ok(!fs.existsSync(generated));
});
