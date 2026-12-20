// 派活产出：生图活的收件箱（<数据目录>/outputs/<任务编号>/）、复制进项目、按设置留一份、pigeon outputs copy|list、过期清理。
// 用假 codex（fixtures/fake-codex.mjs）：FAKE_CODEX_OUT 往收件箱放成品，FAKE_CODEX_RAW 往假的 generated_images 放原图。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeEnv, fakeApp, pigeon } from './helpers.mjs';
import { pruneArtifacts } from '../scripts/lib/journal.mjs';
import { PIGEON_ENTRIES } from '../scripts/lib/common.mjs';

const runImage = (e, extra = {}, args = []) => pigeon(['run', '--json', '--kind', 'image', '--cwd', e.root, ...args, '--', '画一个图标'], { ...e.env, ...extra });
const execCall = e => e.calls().filter(c => c.argv[0] === 'exec').at(-1);
const metaOf = (e, id) => JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'runs', id + '.meta.json'), 'utf8'));
const FIELDS = ['files', 'outputs', 'copied', 'raw', 'out_dir'];

test('生图：成品放进收件箱，复制进项目的 .local/generated（新建 .local 时放 .gitignore），收件箱留一份', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const app = await fakeApp();
  t.after(app.close);
  e.env.PIGEON_PORT = String(app.port);
  const r = await runImage(e, { FAKE_CODEX_OUT: 'icon.png' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  const outDir = path.join(e.pigeonHome, 'outputs', res.id);
  const copy = path.join(e.root, '.local/generated/icon.png');
  assert.equal(res.out_dir, outDir);
  assert.deepEqual(res.outputs, [path.join(outDir, 'icon.png')]);
  assert.deepEqual(res.copied, [copy]);
  assert.deepEqual(res.files, [copy]);
  assert.deepEqual(res.raw, []);
  assert.equal(fs.readFileSync(copy).subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual(fs.readFileSync(path.join(outDir, 'icon.png')), fs.readFileSync(copy), '收件箱留着一份');
  assert.equal(fs.readFileSync(path.join(e.root, '.local/.gitignore'), 'utf8'), '*\n');

  // --add-dir 指向收件箱；说明里只让它放进收件箱，不提项目里的图片目录
  const argv = execCall(e).argv;
  assert.equal(argv[argv.indexOf('--add-dir') + 1], outDir);
  const prompt = argv.at(-1);
  assert.ok(prompt.includes(`放到 ${outDir}，不要写进项目目录`), prompt);
  assert.ok(!prompt.includes('.local/generated'), prompt);

  // meta、end 事件、--json 三处字段一样
  const meta = metaOf(e, res.id);
  const end = app.events.find(ev => ev.hook_event_name === 'PigeonRun' && ev.phase === 'end');
  for (const k of FIELDS) {
    assert.deepEqual(meta[k], res[k], 'meta ' + k);
    assert.deepEqual(end[k], res[k], 'end ' + k);
  }
  // 完整任务说明：发给 Codex 的原文，只有自己能读写
  const brief = path.join(e.pigeonHome, 'runs', res.id + '.brief.md');
  assert.equal(fs.statSync(brief).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(brief, 'utf8'), prompt);

  // 不是生图的活：不开收件箱，不加 --add-dir
  const code = await pigeon(['run', '--json', '--kind', 'code', '--cwd', e.root, '--', '改个 bug'], e.env);
  assert.equal(code.code, 0, code.stdout + code.stderr);
  const cr = JSON.parse(code.stdout);
  assert.deepEqual([cr.files, cr.outputs, cr.copied, cr.raw, cr.out_dir], [[], [], [], [], '']);
  assert.ok(!execCall(e).argv.includes('--add-dir'));
  assert.equal(fs.existsSync(path.join(e.pigeonHome, 'outputs', cr.id)), false);
});

test('生图：文字输出写清项目里的副本和 Pigeon 留的那份', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const r = await pigeon(['run', '--kind', 'image', '--cwd', e.root, '--', '画'], { ...e.env, FAKE_CODEX_OUT: 'icon.png' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const id = execCall(e).env.PIGEON_TASK_ID;
  assert.ok(r.stdout.includes('产出文件（已复制进项目的 .local/generated/）：\n  ' + path.join(e.root, '.local/generated/icon.png')), r.stdout);
  assert.ok(r.stdout.includes('Pigeon 留的一份（留 30 天）：' + path.join(e.pigeonHome, 'outputs', id)), r.stdout);
});

test('生图：收件箱是空的，从 Codex 缓存（generated_images/<会话id>）拿原图当成品', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const r = await runImage(e, { FAKE_CODEX_RAW: '2' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  const outDir = res.out_dir;
  assert.deepEqual(res.outputs, [path.join(outDir, 'codex-0199ffff.png'), path.join(outDir, 'codex-0199ffff-2.png')]);
  assert.deepEqual(res.copied, [path.join(e.root, '.local/generated/codex-0199ffff.png'), path.join(e.root, '.local/generated/codex-0199ffff-2.png')]);
  assert.deepEqual(res.files, res.copied);
  assert.deepEqual(res.raw, [], 'keepRaw 没开，不另留原图草稿');
  assert.equal(res.copied.length, 2);
  assert.notDeepEqual(...res.copied.map(f => fs.readFileSync(f)));
  assert.deepEqual(res.copied.map(f => fs.readFileSync(f)), res.outputs.map(f => fs.readFileSync(f)));

  const text = await pigeon(['run', '--kind', 'image', '--cwd', e.root, '--', '画'], { ...e.env, FAKE_CODEX_RAW: '1' });
  assert.match(text.stdout, /Codex 没往收件箱放成品，用的是它生成的原图/);
});

test('生图：keepRaw 开着时把原图草稿留在收件箱的 raw/，不当成品', async t => {
  const e = makeEnv({ settings: { outputs: { keepRaw: true } } });
  t.after(e.cleanup);
  const r = await runImage(e, { FAKE_CODEX_OUT: 'icon.png', FAKE_CODEX_RAW: '2' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  assert.deepEqual(res.outputs, [path.join(res.out_dir, 'icon.png')]);
  assert.deepEqual(res.raw, [path.join(res.out_dir, 'raw/ig_1.png'), path.join(res.out_dir, 'raw/ig_2.png')]);
  assert.deepEqual(res.copied, [path.join(e.root, '.local/generated/icon.png')], '原图草稿不复制进项目');
  assert.notDeepEqual(fs.readFileSync(res.raw[1]), fs.readFileSync(res.raw[0]));
});

test('生图：keepDays 为 0 时复制进项目后就删收件箱', async t => {
  const e = makeEnv({ settings: { outputs: { keepDays: 0, keepRaw: true } } });
  t.after(e.cleanup);
  const r = await runImage(e, { FAKE_CODEX_OUT: 'icon.png', FAKE_CODEX_RAW: '1' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  const copy = path.join(e.root, '.local/generated/icon.png');
  assert.deepEqual([res.outputs, res.raw, res.copied, res.files], [[], [], [copy], [copy]]);
  assert.equal(fs.existsSync(res.out_dir), false);
  assert.equal(fs.existsSync(copy), true);
  assert.deepEqual(metaOf(e, res.id).outputs, []);

  const text = await pigeon(['run', '--kind', 'image', '--cwd', e.root, '--', '画'], { ...e.env, FAKE_CODEX_OUT: 'b.png' });
  assert.match(text.stdout, /Pigeon 没留副本/);
});

test('生图：imageCopy 关着时不复制进项目，files 是收件箱里的；keepDays 0 视同 30 天；之后 outputs copy 补复制', async t => {
  const e = makeEnv({ settings: { codex: { imageCopy: false }, outputs: { keepDays: 0 } } });
  t.after(e.cleanup);
  const app = await fakeApp();
  t.after(app.close);
  e.env.PIGEON_PORT = String(app.port);
  const r = await runImage(e, { FAKE_CODEX_OUT: 'icon.png' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  const inbox = path.join(res.out_dir, 'icon.png');
  assert.deepEqual([res.outputs, res.copied, res.files], [[inbox], [], [inbox]]);
  assert.equal(fs.existsSync(inbox), true, '不复制时 0 天不能删，不然图就没了');
  assert.equal(fs.existsSync(path.join(e.root, '.local')), false);

  const text = await pigeon(['run', '--kind', 'image', '--cwd', e.root, '--', '画'], { ...e.env, FAKE_CODEX_OUT: 'b.png' });
  assert.match(text.stdout, /没复制进项目（设置关了复制），要的话跑 pigeon outputs copy pg-/);

  // 补复制：复制进设置里的图片目录，更新记录，给应用补报一条 files 事件
  const c = await pigeon(['outputs', 'copy', res.id, '--json'], e.env);
  assert.equal(c.code, 0, c.stdout + c.stderr);
  const copy = path.join(e.root, '.local/generated/icon.png');
  assert.deepEqual(JSON.parse(c.stdout), { ok: true, copied: [copy], files: [copy] });
  assert.equal(fs.readFileSync(copy).subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(fs.readFileSync(path.join(e.root, '.local/.gitignore'), 'utf8'), '*\n');
  const meta = metaOf(e, res.id);
  assert.deepEqual([meta.copied, meta.files, meta.outputs], [[copy], [copy], [inbox]]);
  const ev = app.events.find(x => x.hook_event_name === 'PigeonRun' && x.phase === 'files');
  assert.deepEqual({ task_id: ev.task_id, files: ev.files, outputs: ev.outputs, copied: ev.copied, raw: ev.raw },
    { task_id: res.id, files: [copy], outputs: [inbox], copied: [copy], raw: [] });

  // 再复制一次：同名同内容的不再多一份
  const again = JSON.parse((await pigeon(['outputs', 'copy', res.id, '--json'], e.env)).stdout);
  assert.deepEqual(again.copied, [copy]);
  assert.deepEqual(fs.readdirSync(path.join(e.root, '.local/generated')), ['icon.png']);

  // 出错时 { ok: false, error }
  for (const bad of ['nope', 'pg-zzzz']) {
    const x = await pigeon(['outputs', 'copy', bad, '--json'], e.env);
    assert.equal(x.code, 1);
    const j = JSON.parse(x.stdout);
    assert.equal(j.ok, false);
    assert.ok(j.error, bad);
  }
});

test('生图：项目里有同名不同内容的图时加序号；自定义图片目录不建 .local', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const dir = path.join(e.root, '.local/generated');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon.png'), '以前的图');
  const r = await runImage(e, { FAKE_CODEX_OUT: 'icon.png,sub/small.png' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  assert.deepEqual(res.copied, [path.join(dir, 'icon-2.png'), path.join(dir, 'sub/small.png')]);
  assert.equal(fs.readFileSync(path.join(dir, 'icon.png'), 'utf8'), '以前的图', '原来的不动');
  assert.equal(fs.existsSync(path.join(e.root, '.local/.gitignore')), false, '.local 不是 Pigeon 建的，不放 .gitignore');

  const e2 = makeEnv({ settings: { codex: { imageDir: 'art/gen' } } });
  t.after(e2.cleanup);
  const r2 = JSON.parse((await runImage(e2, { FAKE_CODEX_OUT: 'icon.png' })).stdout);
  assert.deepEqual(r2.copied, [path.join(e2.root, 'art/gen/icon.png')]);
  assert.equal(fs.existsSync(path.join(e2.root, '.local')), false);
});

test('pigeon outputs list：列出留着的产出，新的在前', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const empty = JSON.parse((await pigeon(['outputs', '--json'], e.env)).stdout);
  assert.deepEqual(empty, { ok: true, dir: path.join(e.pigeonHome, 'outputs'), keepDays: 30, items: [] });
  const a = JSON.parse((await runImage(e, { FAKE_CODEX_OUT: 'a.png' }, ['--title', '第一件'])).stdout);
  const b = JSON.parse((await runImage(e, { FAKE_CODEX_OUT: 'b.png,c.png' }, ['--title', '第二件'])).stdout);
  const r = await pigeon(['outputs', 'list', '--json'], e.env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const items = JSON.parse(r.stdout).items;
  assert.deepEqual(items.map(x => [x.id, x.title, x.count]), [[b.id, '第二件', 2], [a.id, '第一件', 1]]);
  assert.ok(items.every(x => x.size > 0 && x.time > 0 && x.path === path.join(e.pigeonHome, 'outputs', x.id) && x.cwd === e.root));
  const text = await pigeon(['outputs'], e.env);
  assert.match(text.stdout, /^Pigeon 留着的派活产出（.*，留 30 天）：/);
  assert.ok(text.stdout.includes(`- ${b.id}  第二件  `), text.stdout);
});

test('pruneArtifacts：收件箱按 outputs.keepDays 清，-1 不清，0 时只删已复制进项目的；.brief.md 跟着 runs 清', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-outputs-'));
  try {
    fs.writeFileSync(path.join(dir, '.pigeon-data'), '{"version":1}\n');
    const now = Date.now();
    const day = 24 * 3600 * 1000;
    const inbox = (id, ageDays, copied) => {
      const d = path.join(dir, 'outputs', id);
      fs.mkdirSync(path.join(d, 'raw'), { recursive: true });
      fs.writeFileSync(path.join(d, 'a.png'), 'x');
      fs.writeFileSync(path.join(d, 'raw/r.png'), 'x');
      if (copied) {
        fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'runs', id + '.meta.json'), JSON.stringify({ id, copied }));
      }
      const t = new Date(now - ageDays * day);
      fs.utimesSync(d, t, t);
      return d;
    };
    const old = inbox('pg-old', 40), fresh = inbox('pg-new', 1);
    const brief = path.join(dir, 'runs', 'pg-old.brief.md');
    fs.mkdirSync(path.dirname(brief), { recursive: true });
    fs.writeFileSync(brief, '说明');
    fs.utimesSync(brief, new Date(now - 10 * day), new Date(now - 10 * day));
    fs.mkdirSync(path.join(dir, 'outputs', 'not-a-task'));
    fs.utimesSync(path.join(dir, 'outputs', 'not-a-task'), new Date(now - 99 * day), new Date(now - 99 * day));

    // -1：一个都不删
    pruneArtifacts(dir, now, { force: true, ms: 7 * day, outputsKeepDays: -1 });
    assert.equal(fs.existsSync(old), true);
    assert.equal(fs.existsSync(brief), false, '.brief.md 和 .last.md 一样按 keepDays 清');

    pruneArtifacts(dir, now, { force: true, ms: 7 * day, outputsKeepDays: 30 });
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
    assert.equal(fs.existsSync(path.join(dir, 'outputs', 'not-a-task')), true, '不是任务编号的目录不动');

    // 0：复制进项目了的马上删；没复制的（唯一一份）先按 30 天留
    const copied = inbox('pg-copied', 0, ['/p/a.png']), notCopied = inbox('pg-kept', 2, []);
    pruneArtifacts(dir, now, { force: true, ms: 7 * day, outputsKeepDays: 0 });
    assert.equal(fs.existsSync(copied), false);
    assert.equal(fs.existsSync(notCopied), true);
    assert.equal(fs.existsSync(fresh), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('存储：outputs 单独一项、跟着搬家；images 只算复制进项目的（旧记录按 files 算）', async t => {
  assert.ok(PIGEON_ENTRIES.includes('outputs'), '换数据目录时 outputs 跟着搬');
  const e = makeEnv({ settings: { outputs: { keepDays: -1 } } });
  t.after(e.cleanup);
  const res = JSON.parse((await runImage(e, { FAKE_CODEX_OUT: 'icon.png' })).stdout);
  // 一条旧记录：没有 copied 字段，files 指着项目里的图
  const legacy = path.join(e.root, 'assets/generated/old.png');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, '旧图');
  fs.writeFileSync(path.join(e.pigeonHome, 'runs', 'pg-legacy.meta.json'), JSON.stringify({ id: 'pg-legacy', files: [legacy] }));

  const r = await pigeon(['data', 'storage', '--json'], e.env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const by = Object.fromEntries(JSON.parse(r.stdout).items.map(i => [i.id, i]));
  assert.deepEqual({ path: by.outputs.path, keep: by.outputs.keep, keepDays: by.outputs.keepDays, files: by.outputs.files },
    { path: path.join(e.pigeonHome, 'outputs'), keep: 'days', keepDays: -1, files: 1 });
  assert.equal(by.images.files, 2, '收件箱里的不算进项目的图');
  // 测试里 HOME 就是 e.root，目录写成 ~/…
  assert.deepEqual(by.images.dirs.sort(), [path.dirname(res.copied[0]), path.dirname(legacy)].map(d => '~' + d.slice(e.root.length)).sort());
  const text = await pigeon(['data', 'storage'], e.env);
  assert.match(text.stdout, /派活产出 .*一直留着/);
});

test('pigeon settings 写清生图存放和 Pigeon 留几天', async () => {
  const plain = makeEnv();
  try {
    const r = await pigeon(['settings'], plain.env);
    assert.match(r.stdout, /生图存放：Codex 把成品放进 Pigeon 的收件箱（.*\/outputs\/<任务编号>\/），跑完复制到项目的 \.local\/generated\//);
    assert.match(r.stdout, /Pigeon 留的一份：留 30 天；原图草稿：不留/);
  } finally { plain.cleanup(); }
  const custom = makeEnv({ settings: { codex: { imageCopy: false }, outputs: { keepDays: -1, keepRaw: true } } });
  try {
    const r = await pigeon(['settings'], custom.env);
    assert.match(r.stdout, /不复制进项目（要时用 pigeon outputs copy <任务编号>）/);
    assert.match(r.stdout, /Pigeon 留的一份：一直留着；原图草稿：也留一份/);
  } finally { custom.cleanup(); }
});
