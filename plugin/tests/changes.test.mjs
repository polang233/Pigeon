// 全部在临时 HOME 的测试仓库里运行，Git 不继承开发机配置，派活只连假应用和假 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { beginChanges, discardChanges, finishChanges } from '../scripts/lib/changes.mjs';
import { makeEnv, fakeApp, pigeon, until } from './helpers.mjs';

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-changes-')));
  const data = path.join(root, 'data');
  const env = {
    HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'), PIGEON_HOME: data,
    CODEX_HOME: path.join(root, 'codex'), PIGEON_SETTINGS_FILE: path.join(root, 'settings.json'),
    GIT_CEILING_DIRECTORIES: root, PIGEON_NO_WAKE: '1', PIGEON_PORT: '1',
  };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const k of Object.keys(env)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, data, ...repository(root) };
}

function repository(root, dir = '项目') {
  const cwd = path.join(root, dir);
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=polang233',
    '-c', 'user.email=test@localhost', ...args], { cwd, encoding: 'utf8',
    env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '' } });
  git('init', '--quiet', '--template=');
  const file = name => path.join(cwd, name);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
  };
  const record = () => { git('add', '-A'); git('commit', '--quiet', '-m', '测试基准'); };
  return { cwd, git, file, write, record, task: { id: 'pg-test0001', cwd } };
}

const diff = (path, kind, preexisting = false) => ({ path, kind, preexisting });
const empty = { state: 'ok', files: [], concurrent: [], truncated: false };
const activeFile = dir => path.join(dir, fs.readdirSync(dir).find(name => name.startsWith('.active-')));

function finishInChild(task, options = []) {
  const module = new URL('../scripts/lib/changes.mjs', import.meta.url);
  const code = 'import { finishChanges } from ' + JSON.stringify(module.href)
    + '; console.log(JSON.stringify(await finishChanges(' + JSON.stringify(task) + ')));';
  return JSON.parse(execFileSync(process.execPath, [...options, '--input-type=module', '-e', code],
    { encoding: 'utf8', timeout: 6000 }));
}

test('按工作树净变化验收，区分原有修改、再次编辑、原有删除后恢复和新文件', async t => {
  const { data, task, file, write, record, git } = setup(t);
  write('.gitignore', '*.tmp\n');
  for (const name of ['clean', 'dirty', 'gone', 'missing', 'rename', 'revert', 'same', 'staged']) write(name, '原文');
  record();
  for (const name of ['dirty', 'revert', 'same', 'staged', 'new', 'old']) write(name, '私人草稿');
  fs.unlinkSync(file('missing'));
  git('add', 'staged');
  await beginChanges(task);
  const snapshot = path.join(data, 'runs', task.id + '.changes.json');
  assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
  const text = fs.readFileSync(snapshot, 'utf8');
  for (const v of ['私人草稿', '原文', 'clean', task.cwd]) assert.ok(!text.includes(v));
  write('clean', '修改');
  write('dirty', '同长修改');
  write('staged', '再改');
  write('revert', '原文');
  write('missing', '原文');
  write('new', '内容不同');
  write('same', '私人草稿');
  fs.unlinkSync(file('old'));
  fs.unlinkSync(file('gone'));
  git('mv', 'rename', 'renamed');
  write('忽略.tmp', '不应出现');
  write('子 目录/新\n文件', '新内容');
  const result = await finishChanges(task);
  assert.deepEqual(result, { ...empty, files: [
    diff('clean', 'modified'), diff('dirty', 'modified', true), diff('gone', 'deleted'),
    diff('missing', 'added', true), diff('new', 'modified', true), diff('old', 'deleted', true),
    diff('rename', 'deleted'), diff('renamed', 'added'), diff('revert', 'modified', true),
    diff('staged', 'modified', true), diff('子 目录/新\n文件', 'added'),
  ] });
  assert.deepEqual(fs.readdirSync(path.dirname(snapshot)), []);
  assert.equal((await finishChanges(task)).state, 'unavailable');
});

test('只暂存原有草稿或改动后还原不算新变化，期间 HEAD 前移仍按开工时比', async t => {
  const { task, write, record, git } = setup(t);
  write('a', 'a');
  write('b', 'b');
  record();
  write('a', '新');
  await beginChanges(task);
  git('add', 'a');
  write('b', '另一个内容');
  write('b', 'b');
  assert.deepEqual(await finishChanges(task), empty);
  await beginChanges(task);
  write('b', '提交后的内容');
  write('c', '新');
  record();
  assert.deepEqual(await finishChanges(task), { ...empty, files: [diff('b', 'modified'), diff('c', 'added')] });
});

test('同一工作树下并发双向提示，跨进程收尾、不串其他仓库或后续任务', async t => {
  const { root, task, file, write } = setup(t);
  write('nested/a', '初始');
  const second = { id: 'b-1234567890', cwd: file('nested') };
  const other = { id: 'pg-other001', cwd: repository(root, '其他').cwd };
  await Promise.all([beginChanges(task), beginChanges(second), beginChanges(other)]);
  write('nested/a', '改动');
  const result = finishInChild(second);
  assert.deepEqual(result, { ...empty, files: [diff('nested/a', 'modified', true)], concurrent: [task.id] });
  assert.deepEqual(await finishChanges(task), { ...result, concurrent: [second.id] });
  assert.deepEqual(await finishChanges(other), empty);
  await beginChanges(task);
  assert.deepEqual(await finishChanges(task), empty);
});

test('应用先回收了 run，后来的任务不再与它并发，早先确实重叠的记录仍在', async t => {
  const { data, task, cwd } = setup(t);
  const dir = path.join(data, 'runs');
  const old = { id: 'b-1234567890', cwd }, next = { id: 'pg-next01', cwd };
  const meta = path.join(dir, task.id + '.meta.json');
  await beginChanges(task);
  fs.writeFileSync(meta, JSON.stringify({ id: task.id, status: 'running' }));
  await beginChanges(old);
  const ended = JSON.stringify({ id: task.id, status: 'stopped', ended: Date.now() });
  fs.writeFileSync(meta, ended);
  await beginChanges(next);
  assert.ok(!fs.existsSync(path.join(dir, task.id + '.changes.json')));
  assert.equal(fs.readFileSync(meta, 'utf8'), ended);
  assert.deepEqual(await finishChanges(next), { ...empty, concurrent: [old.id] });
  assert.deepEqual(await finishChanges(old), { ...empty, concurrent: [task.id, next.id] });
  assert.deepEqual(fs.readdirSync(dir), [task.id + '.meta.json']);
});

test('只认本任务的终态，元数据缺失、损坏或编号不符时保留重叠提示', async t => {
  const { data, task, cwd } = setup(t);
  const dir = path.join(data, 'runs'), next = { id: 'b-abcdef0123', cwd };
  const meta = path.join(dir, task.id + '.meta.json');
  for (const text of [null, '{', JSON.stringify({ id: 'pg-other01', status: 'done' }),
    JSON.stringify({ id: task.id, status: 'unknown' })]) {
    await beginChanges(task);
    if (text) fs.writeFileSync(meta, text);
    await beginChanges(next);
    assert.deepEqual(await finishChanges(next), { ...empty, concurrent: [task.id] });
    assert.deepEqual(await finishChanges(task), { ...empty, concurrent: [next.id] });
  }
});

test('登记时清理过期快照和已结束的纸条，不误删仍在收尾的纸条', async t => {
  const { data, task, cwd } = setup(t);
  const dir = path.join(data, 'runs');
  const ended = { id: 'b-0123456789', cwd }, active = { id: 'b-9876543210', cwd };
  await beginChanges(task);
  await beginChanges(ended);
  await beginChanges(active);
  const file = activeFile(dir);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  rows.find(x => x.id === task.id).at -= 86400001;
  fs.writeFileSync(file, JSON.stringify(rows));
  fs.writeFileSync(path.join(data, 'journal.json'), JSON.stringify({ notes: [
    { band: ended.id, state: 'home' },
    { band: active.id, state: 'stopped', track: { watcher: process.pid } },
  ] }));
  const next = { id: 'pg-next02', cwd };
  await beginChanges(next);
  for (const id of [task.id, ended.id]) assert.ok(!fs.existsSync(path.join(dir, id + '.changes.json')));
  assert.deepEqual(await finishChanges(next), { ...empty, concurrent: [active.id] });
  assert.deepEqual((await finishChanges(active)).concurrent, [task.id, ended.id, next.id]);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('编号只接受正式的纸条和 run 字符串，名单里的无效编号不能引起文件清理', async t => {
  const { data, task, cwd } = setup(t);
  const invalid = ['abc123', 'pg-12345', 'pg-' + 'a'.repeat(25), 'pg-ABC123', 'b-abcdef123', 'b-abcdef12345',
    'b-abcdef123g', 'pg-abc123\n', '../pg-abc123', null, 123, [task.id]];
  for (const id of invalid) {
    await beginChanges({ id, cwd });
    assert.equal((await finishChanges({ id, cwd })).state, 'unavailable');
  }
  assert.ok(!fs.existsSync(data));
  const dir = path.join(data, 'runs');
  await beginChanges(task);
  const file = activeFile(dir);
  const [row] = JSON.parse(fs.readFileSync(file, 'utf8'));
  const unrelated = path.join(dir, 'abc123.changes.json');
  fs.copyFileSync(path.join(dir, task.id + '.changes.json'), unrelated);
  const foreign = 'pg-other01.changes.json';
  fs.writeFileSync(path.join(dir, foreign), JSON.stringify({ key: '0'.repeat(64) }));
  fs.writeFileSync(file, JSON.stringify([{ ...row, peers: invalid },
    { id: 'abc123', at: 1, peers: [] }, { id: 'pg-other01', at: 1, peers: [] }]));
  for (const id of invalid) discardChanges(id);
  const next = { id: 'pg-' + 'a'.repeat(24), cwd };
  await beginChanges(next);
  assert.deepEqual(await finishChanges(task), { ...empty, concurrent: [next.id] });
  assert.deepEqual(await finishChanges(next), { ...empty, concurrent: [task.id] });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['abc123.changes.json', foreign]);
});

test('工作树和 PATH 里的同名程序都不能替代系统 Git', async t => {
  const { task, root, cwd, write, file } = setup(t);
  write('git', '#!/bin/sh\ntouch "$HOME/ran-project-git"\nexit 1\n');
  fs.chmodSync(file('git'), 0o700);
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  process.env.PATH = ['.', '', cwd, original].join(path.delimiter);
  await beginChanges(task);
  write('a', '新增');
  assert.deepEqual(await finishChanges(task), { ...empty, files: [diff('a', 'added')] });
  assert.ok(!fs.existsSync(path.join(root, 'ran-project-git')));
});

test('不执行过滤器或 fsmonitor，不改索引，不沿链接读取外部内容', async t => {
  const { root, task, file, write, record, git } = setup(t);
  write('src/a', '原文');
  write('f', '原文');
  write('d/a', '原文');
  const outside = path.join(root, '外部');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'a'), '原文');
  fs.symlinkSync(outside, file('link'));
  record();
  write('.gitattributes', '* filter=test\n');
  git('config', 'filter.test.clean', 'touch "$HOME/clean"; cat');
  git('config', 'filter.test.process', 'touch "$HOME/process"');
  git('config', 'core.fsmonitor', 'touch "$HOME/fsmonitor"');
  git('config', 'diff.external', 'touch "$HOME/diff"');
  const index = () => fs.statSync(file('.git/index'), { bigint: true }).mtimeNs;
  const stamp = index();
  await beginChanges(task);
  fs.renameSync(file('src'), file('dest'));
  fs.symlinkSync(outside, file('src'));
  fs.writeFileSync(path.join(outside, 'a'), '不应出现');
  fs.chmodSync(file('f'), 0o755);
  write('d/a', '修改');
  const result = await finishChanges(task);
  assert.deepEqual(result, { ...empty, files: [
    diff('d/a', 'modified'), diff('dest/a', 'added'), diff('f', 'modified'), diff('src', 'added'), diff('src/a', 'deleted'),
  ] });
  assert.equal(index(), stamp);
  for (const name of ['clean', 'process', 'fsmonitor', 'diff']) assert.ok(!fs.existsSync(path.join(root, name)));
  assert.ok(!JSON.stringify(result).includes(root));
});

test('非仓库、仓库被替换、无效编号、存储在项目内均不误报或写入项目', async t => {
  const { root, data, task, file } = setup(t);
  const none = { ...empty, state: 'unavailable' };
  const nonGit = path.join(root, '普通目录');
  fs.mkdirSync(nonGit);
  for (const args of [{ ...task, cwd: nonGit }, { ...task, id: '../越界' }, { ...task, cwd: '' }]) {
    await beginChanges(args);
    assert.deepEqual(await finishChanges(args), none);
  }
  assert.ok(!fs.existsSync(data));
  await beginChanges(task);
  assert.deepEqual(await finishChanges({ ...task, cwd: repository(root, '另一个').cwd }), none);
  process.env.PIGEON_HOME = file('不能新建');
  await beginChanges(task);
  assert.deepEqual(await finishChanges(task), none);
  assert.ok(!fs.existsSync(process.env.PIGEON_HOME));
});

test('大文件只看元数据，新增过多明确截断，不把漏扫的原有文件当新增', async t => {
  const { task, file, write } = setup(t);
  write('big', '');
  fs.truncateSync(file('big'), 1024 ** 3);
  await beginChanges(task);
  fs.truncateSync(file('big'), 1024 ** 3 + 1);
  assert.deepEqual(await finishChanges(task), { ...empty, state: 'partial', files: [diff('big', 'modified', true)] });
  await beginChanges(task);
  for (let i = 0; i < 120; i++) write('path' + i, '内容');
  const r = await finishChanges(task);
  assert.equal(r.state, 'partial');
  assert.ok(r.truncated);
  assert.equal(r.files.length, 100);
  assert.ok(r.files.every(f => f.kind === 'added' && f.path.startsWith('path')));
});

test('run 完成、失败、被停止或超时时，CLI、元数据与 PigeonRun 终态使用同一份 changes', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const app = await fakeApp({ ask: 'release', suggest: { kind: 'lead' } });
  t.after(app.close);
  const { cwd, file, write, record } = repository(e.root);
  write('a', '原文');
  record();
  const bin = path.join(e.root, '测试工具');
  fs.writeFileSync(bin, '#!/usr/bin/env node\n'
    + "if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0); }\n"
    + "if (process.argv[2] !== 'exec' || !process.env.PIGEON_TASK_ID) process.exit(64);\n"
    + "require('node:fs').writeFileSync('a', process.env.TEST_RESULT);\n"
    + "if (['stopped', 'timeout'].includes(process.env.TEST_RESULT)) setTimeout(() => process.exit(1), 15000);\n"
    + "else if (process.env.TEST_RESULT === 'failed') process.exit(1);\n"
    + "else console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '改好了' } }));\n", { mode: 0o700 });
  const env = { ...e.env, PIGEON_PORT: String(app.port), PIGEON_CODEX_BIN: bin };
  for (const [status, code] of [['done', 0], ['failed', 1], ['stopped', 5], ['timeout', 2]]) {
    if (status === 'timeout') fs.writeFileSync(e.settingsFile, JSON.stringify({ codex: { timeoutMin: 0.02 } }));
    const id = 'pg-changes' + status;
    const expected = { ...empty, files: [diff('a', 'modified', status !== 'done')] };
    const pending = pigeon(['run', '--json', '--cwd', cwd, '--kind=code', '--task-id=' + id, '--', '改入口'], { ...env, TEST_RESULT: status });
    if (status === 'stopped') {
      await until(() => fs.readFileSync(file('a'), 'utf8') === status);
      const stop = await pigeon(['stop', id, '--json'], env);
      assert.equal(stop.code, 0, stop.stderr);
      assert.deepEqual(JSON.parse(stop.stdout).changes, expected);
    }
    const r = await pending;
    assert.equal(r.code, code, r.stderr || r.stdout);
    const cli = JSON.parse(r.stdout);
    const meta = JSON.parse(fs.readFileSync(path.join(e.pigeonHome, 'runs', id + '.meta.json'), 'utf8'));
    const ends = app.events.filter(ev => ev.task_id === id && ev.phase === 'end');
    assert.equal(ends.length, 1);
    for (const row of [cli, meta, ends[0]]) {
      assert.equal(row.status, status === 'timeout' ? 'failed' : status);
      if (status === 'timeout' || status === 'failed')
        assert.deepEqual(row.failure, { code: status === 'timeout' ? 'timeout' : 'unknown' });
      assert.deepEqual(row.changes, expected);
      assert.deepEqual(row.files, []); // 图片产出不混入 Git 变化
    }
    assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'runs', id + '.changes.json')));
  }
});

// 仅在测试子进程替换 Git，生产代码不接受自定义命令路径。
function fakeGit(bin) {
  const code = `
    import { ChildProcess } from 'node:child_process';
    const spawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function (opts) {
      if (opts.file === '/usr/bin/git') opts.file = ${JSON.stringify(bin)};
      return spawn.call(this, opts);
    };
  `;
  return '--import=data:text/javascript;base64,' + Buffer.from(code).toString('base64');
}

test('取基准期间收到停止，清除快照，不再启动 Codex', async t => {
  const e = makeEnv();
  t.after(e.cleanup);
  const app = await fakeApp({ ask: 'release', suggest: { kind: 'lead' } });
  t.after(app.close);
  const { cwd } = repository(e.root);
  const bin = path.join(e.root, 'git');
  fs.writeFileSync(bin, '#!/bin/sh\n'
    + 'case "$*" in *ls-files*) touch "$HOME/scanning"; exec /bin/sleep 1;; esac\n'
    + 'exec /usr/bin/git "$@"\n', { mode: 0o700 });
  const env = { ...e.env, PIGEON_PORT: String(app.port), NODE_OPTIONS: fakeGit(bin) };
  const id = 'pg-stopped1';
  const pending = pigeon(['run', '--json', '--cwd', cwd, '--task-id=' + id, '--', '别启动'], env);
  await until(() => fs.existsSync(path.join(e.root, 'scanning')));
  const stop = await pigeon(['stop', id, '--json'], env);
  const r = await pending;
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(r.code, 5, r.stdout);
  assert.deepEqual(JSON.parse(r.stdout).changes, { ...empty, state: 'unavailable' });
  assert.ok(!e.calls().some(c => c.argv[0] === 'exec'));
  assert.ok(!fs.readdirSync(path.join(e.pigeonHome, 'runs')).some(s => s.endsWith('.changes.json')));
  assert.equal(app.events.filter(ev => ev.task_id === id && ev.phase === 'end').length, 1);
});

test('读取总量封顶后，不把未比对的脏文件算成新增，仍可确认其他路径增删', async t => {
  const { task, file, write } = setup(t);
  for (let i = 0; i < 10; i++) {
    write('old' + i, '');
    fs.truncateSync(file('old' + i), 2 * 1024 ** 2);
  }
  await beginChanges(task);
  fs.unlinkSync(file('old0'));
  write('new', '新增');
  assert.deepEqual(await finishChanges(task), {
    state: 'partial', truncated: true, concurrent: [], files: [diff('new', 'added'), diff('old0', 'deleted', true)],
  });
});

test('空仓库能查新增，快照损坏不能把未核实的路径当作结果', async t => {
  const { data, task, write } = setup(t);
  await beginChanges(task);
  write('a', '内容');
  assert.deepEqual(await finishChanges(task), { ...empty, files: [diff('a', 'added')] });
  await beginChanges(task);
  const file = path.join(data, 'runs', task.id + '.changes.json');
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...snapshot, head: '--help' }));
  assert.deepEqual(await finishChanges(task), { ...empty, state: 'unavailable' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

test('Git 卡住时限时返回，子进程退出，不泄漏 Git 诊断里的路径', { timeout: 8000 }, async t => {
  const { task, root } = setup(t);
  await beginChanges(task);
  const bin = path.join(root, 'git');
  fs.writeFileSync(bin, '#!/bin/sh\necho $$ > "$HOME/pid"\necho "$PWD" >&2\nexec /bin/sleep 20\n', { mode: 0o700 });
  const result = finishInChild(task, [fakeGit(bin)]);
  assert.deepEqual(result, { ...empty, state: 'partial', truncated: true });
  const pid = Number(fs.readFileSync(path.join(root, 'pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
