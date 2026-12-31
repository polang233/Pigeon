// 真实临时目录模拟掉电。子进程在实际换目录后退出，下一次运行必须能恢复。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const base = fileURLToPath(new URL('../.local/', import.meta.url));
fs.mkdirSync(base, { recursive: true });
const source = process.env.PIGEON_TEST_APP
  ? pathToFileURL(path.join(process.env.PIGEON_TEST_APP, 'windows/maintenance.mjs'))
  : new URL('maintenance.mjs', import.meta.url);

// 仅在 verify.ps1 刚创建的隔离安装上模拟切换中断，不在安装包中提供故障注入入口。
if (process.argv[2] === '--interrupt-fixture') {
  const target = process.env.PIGEON_TEST_APP;
  const lab = path.relative(base, target).replaceAll('\\', '/');
  assert.match(lab, /^windows\/lab-[a-f0-9]{8}\/local\/Programs\/Pigeon$/);
  assert.equal(path.resolve(process.env.LOCALAPPDATA, 'Programs/Pigeon'), path.resolve(target));
  assert.equal(path.resolve(process.env.HOME), path.resolve(target, '../../../home'));
  const { replace, tree } = await import(source);
  const id = randomUUID().replaceAll('-', ''), work = target + '.work-' + id;
  const tx = { id, work, next: path.join(work, 'new'), old: path.join(work, 'old'), link: path.join(work, 'Pigeon.lnk') };
  fs.mkdirSync(tx.next, { recursive: true });
  fs.writeFileSync(path.join(tx.next, 'new.txt'), 'incomplete');
  replace(target, path.join(work, 'unused.lnk'), tx,
    { format: 1, id, before: tree(target), after: tree(tx.next), link: null },
    phase => { if (phase === 'activate') process.exit(88); });
  assert.fail('未命中模拟断点');
}

const simulation = process.argv[2] === '--simulate';
const root = simulation ? process.env.HOME : fs.mkdtempSync(path.join(base, 'upgrade-'));
if (simulation) assert.match(path.relative(base, root), /^upgrade-[a-zA-Z0-9]{6}$/);
Object.assign(process.env, {
  HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
  PIGEON_SETTINGS_FILE: path.join(root, 'settings.json'), PIGEON_HOME: path.join(root, 'data'),
  PIGEON_NO_WAKE: '1', PIGEON_PORT: '1', CODEX_HOME: path.join(root, 'codex'),
  PIGEON_BIN_DIRS: root, PIGEON_APPS_DIRS: root, XDG_CONFIG_HOME: root, COPILOT_HOME: path.join(root, 'copilot'),
});
const { maintain, replace, recover } = await import(source);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function write(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, 'profile-'));
  const target = path.join(dir, 'Pigeon'), shortcut = path.join(dir, 'Pigeon.lnk');
  function stage(version = 'next') {
    const id = randomUUID().replaceAll('-', '');
    const work = target + '.work-' + id, next = path.join(work, 'new');
    for (const name of ['Pigeon.exe', 'Pigeon.Job.exe', 'plugin/scripts/mcp.mjs', 'windows/server.mjs', 'windows/maintenance.mjs']) {
      write(path.join(next, name), version);
    }
    write(path.join(next, 'node.path'), process.execPath);
    return { id, work, next, old: path.join(work, 'old'), link: path.join(work, 'Pigeon.lnk') };
  }
  function run(action = 'install', version = 'next') {
    const tx = stage(version);
    if (action === 'install' && !fs.existsSync(shortcut)) write(tx.link, 'link');
    maintain(target, shortcut, tx.id, action);
  }
  const exe = path.join(target, 'Pigeon.exe');
  return { dir, target, shortcut, stage, run, exe, read: () => fs.readFileSync(exe, 'utf8') };
}

function interrupt(arg) {
  const { target, shortcut, tx, record, when } = arg;
  assert.match(path.relative(root, target).replaceAll('\\', '/'), /^profile-[a-zA-Z0-9]{6}\/Pigeon$/);
  assert.equal(shortcut, path.join(path.dirname(target), 'Pigeon.lnk'));
  assert.match(record.id, /^[a-f0-9]{32}$/);
  assert.equal(tx.work, target + '.work-' + record.id);
  for (const [field, leaf] of [['next', 'new'], ['old', 'old'], ['link', 'Pigeon.lnk']])
    assert.equal(tx[field], path.join(tx.work, leaf));
  replace(target, shortcut, tx, record, step => { if (step === when) process.exit(88); });
  process.exit(89);
}
if (simulation) interrupt(JSON.parse(process.argv[3]));

test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

test('安装、升级、修复缺失文件、保留外部快捷方式、重复卸载', () => {
  const f = fixture();
  write(f.shortcut, 'foreign');
  f.run('install', 'prev');
  assert.equal(f.read(), 'prev');
  f.run();
  assert.equal(f.read(), 'next');
  fs.unlinkSync(f.exe);
  f.run();
  assert.equal(f.read(), 'next');
  f.run('remove');
  f.run('remove');
  assert.equal(fs.existsSync(f.target), false);
  assert.equal(fs.readFileSync(f.shortcut, 'utf8'), 'foreign');
});

test('文件被隔离后留下空目录也能修复，自己建的空目录照样保护', () => {
  const f = fixture();
  f.run();
  fs.unlinkSync(path.join(f.target, 'plugin/scripts/mcp.mjs'));
  f.run('install', 'fixed');
  assert.ok(fs.existsSync(path.join(f.target, 'plugin/scripts/mcp.mjs')));
  assert.equal(f.read(), 'fixed');
  fs.mkdirSync(path.join(f.target, 'mine'));
  assert.throws(() => f.run(), { exit: 11 });
});

test('开始菜单在另一个盘时照常安装、卸载，中途失败能回滚', () => {
  const f = fixture(), rename = fs.renameSync;
  const link = p => path.basename(p) === 'Pigeon.lnk';
  // 快捷方式和工作目录之间不能改名，同目录里可以
  fs.renameSync = (a, b) => {
    if (link(a) && link(b)) throw Object.assign(Error('EXDEV'), { code: 'EXDEV' });
    return rename(a, b);
  };
  try {
    f.run();
    assert.equal(fs.readFileSync(f.shortcut, 'utf8'), 'link');
    f.run('remove');
    assert.ok(!fs.existsSync(f.shortcut) && !fs.existsSync(f.target));
    const g = fixture(), tx = g.stage();
    fs.rmSync(tx.next, { recursive: true });
    write(path.join(tx.next, 'Pigeon.exe'), 'new'); write(tx.link, 'link');
    assert.throws(() => replace(g.target, g.shortcut, tx, { format: 1, id: tx.id, before: null, after: digest('new'), link: sha('link') },
      step => { if (step === 'shortcut') throw Error('injected'); }), /injected/);
    assert.ok(!fs.existsSync(g.shortcut) && !fs.existsSync(g.target) && !fs.existsSync(g.target + '.pending'));
    assert.deepEqual(fs.readdirSync(g.dir).filter(n => n.endsWith('.tmp')), []);
  } finally { fs.renameSync = rename; }
});

test('刚退出时安装目录还被占着，等放开后照常升级和卸载', async () => {
  const f = fixture();
  f.run();
  for (const action of ['install', 'remove']) {
    // 工作目录在安装目录里的进程会让 Windows 拒绝移动整个目录
    const child = spawn(process.execPath, ['-e', "console.log('ready'); setTimeout(() => {}, 1500)"],
      { cwd: path.join(f.target, 'plugin'), stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = new Promise(resolve => child.once('close', resolve));
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); });
    f.run(action, 'after');
    if (action === 'install') assert.equal(f.read(), 'after');
    else assert.ok(!fs.existsSync(f.target) && !fs.existsSync(f.shortcut));
    assert.ok(!fs.existsSync(f.target + '.pending'));
    await closed;
  }
});

test('文件被编辑、额外文件、未受管目录和伪造旧清单全部保留', () => {
  for (const kind of ['edited', 'extra', 'manual', 'legacy']) {
    const f = fixture();
    if (kind !== 'manual') f.run();
    const file = kind === 'extra' ? path.join(f.target, 'private') : f.exe;
    write(file, 'my data');
    if (kind === 'legacy') write(path.join(f.target, '.pigeon-install'), 'Pigeon.exe\n');
    for (const action of ['install', 'remove']) {
      assert.throws(() => f.run(action), { exit: 11 });
      assert.equal(fs.readFileSync(file, 'utf8'), 'my data');
    }
  }
});

test('任务、排队和活动 run 阻止升级与卸载，配置损坏也不继续', () => {
  const f = fixture();
  f.run('install', 'old');
  for (const [name, body, exit] of [
    ['journal.json', '{"notes":[{"state":"asking"}]}', 10],
    ['journal.json', '{"notes":[{"state":"delivered"}]}', 10],
    ['running/1024.pg-123abc', 'waiting:0', 10],
    ['runs/pg-123abc.meta.json', '{"status":"running"}', 10],
    ['journal.json', '{', null],
  ]) {
    const file = path.join(process.env.PIGEON_HOME, name);
    write(file, body);
    for (const op of ['install', 'remove']) {
      assert.throws(() => f.run(op), exit ? { exit } : SyntaxError);
      assert.equal(f.read(), 'old');
      assert.equal(fs.readFileSync(file, 'utf8'), body);
    }
    fs.unlinkSync(file);
  }
});

test('MCP 仍指向本包时拒绝卸载，升级保留入口和历史。其他服务不被接管', () => {
  const f = fixture();
  f.run('install', 'old');
  const file = path.join(process.env.CODEX_HOME, 'config.toml');
  const other = path.join(root, '.cursor/mcp.json');
  const foreign = JSON.stringify({ mcpServers: { pigeon: { command: process.execPath, args: ['other.mjs'] } } });
  const text = '[mcp_servers.pigeon]\ncommand = "node.exe"\nargs = [' + JSON.stringify(path.join(f.target, 'plugin/scripts/mcp.mjs')) + ']\n';
  write(file, text);
  write(other, foreign);
  const history = path.join(process.env.PIGEON_HOME, 'journal.json');
  write(history, '{"notes":[{"state":"home"}]}');
  f.run();
  assert.equal(f.read(), 'next');
  assert.throws(() => f.run('remove'), { exit: 12 });
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  fs.unlinkSync(file);
  const markets = path.join(root, '.claude/plugins/known_marketplaces.json');
  write(markets, JSON.stringify({ pigeon: { source: { source: 'directory', path: f.target }, installLocation: f.target } }));
  assert.throws(() => f.run('remove'), e => e.exit === 12 && /marketplace remove pigeon/.test(e.message));
  write(markets, JSON.stringify({ pigeon: { installLocation: f.target + '-other' } }));
  f.run('remove');
  fs.unlinkSync(markets);
  assert.equal(fs.readFileSync(other, 'utf8'), foreign);
  assert.equal(fs.readFileSync(history, 'utf8'), '{"notes":[{"state":"home"}]}');
  fs.unlinkSync(other);
  fs.unlinkSync(history);
});

const digest = text => sha(JSON.stringify([['Pigeon.exe', sha(text)]]));
for (const when of ['backup', 'activate', 'shortcut']) {
  test('升级过程异常与强制中断均能恢复旧版，断点 ' + when, () => {
    for (const crash of [false, true]) {
      const f = fixture(), tx = f.stage();
      write(f.exe, 'old');
      fs.rmSync(tx.next, { recursive: true });
      write(path.join(tx.next, 'Pigeon.exe'), 'new');
      write(tx.link, 'link');
      const record = { format: 1, id: tx.id, before: digest('old'), after: digest('new'), link: sha('link') };
      if (crash) {
        const args = JSON.stringify({ target: f.target, shortcut: f.shortcut, tx, record, when });
        const killed = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--simulate', args], { windowsHide: true });
        assert.equal(killed.status, 88);
        assert.ok(fs.existsSync(f.target + '.pending'));
        recover(f.target, f.shortcut);
      } else {
        assert.throws(() => replace(f.target, f.shortcut, tx, record, s => { if (s === when) throw Error('injected'); }), /injected/);
      }
      assert.equal(f.read(), 'old');
      assert.ok(!fs.existsSync(f.target + '.pending'));
      assert.ok(!fs.existsSync(f.shortcut));
    }
  });
}

test('中断后又修改新目录，恢复必须保留旧版、新版和记录', () => {
  const f = fixture(), tx = f.stage();
  write(path.join(tx.old, 'Pigeon.exe'), 'old');
  write(f.exe, 'changed after crash');
  const pending = f.target + '.pending';
  write(pending, JSON.stringify({ format: 1, id: tx.id, before: digest('old'), after: digest('new'), link: null }));
  assert.throws(() => recover(f.target, f.shortcut), { exit: 14 });
  assert.equal(f.read(), 'changed after crash');
  assert.equal(fs.readFileSync(path.join(tx.old, 'Pigeon.exe'), 'utf8'), 'old');
  assert.ok(fs.existsSync(pending));
});

test('恢复路径含上级目录或目录链接时拒绝操作', () => {
  const f = fixture(), tx = f.stage(), pending = f.target + '.pending';
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  write(path.join(outside, 'keep.txt'), 'private');
  write(pending, JSON.stringify({ format: 1, id: '../outside', before: digest('old'), after: null, link: null }));
  assert.throws(() => recover(f.target, f.shortcut), { exit: 14 });
  fs.unlinkSync(pending);
  fs.symlinkSync(outside, f.target, 'junction');
  assert.throws(() => f.run('remove'), { exit: 11 });
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'private');
  assert.ok(fs.existsSync(tx.next));
});

test('安装和卸载在移动快捷方式后失败也能回滚，手动修改的快捷方式保留', () => {
  for (const remove of [false, true]) {
    const f = fixture(), tx = f.stage();
    fs.rmSync(tx.next, { recursive: true });
    if (remove) { write(f.exe, 'old'); write(f.shortcut, 'link'); }
    else { write(path.join(tx.next, 'Pigeon.exe'), 'new'); write(tx.link, 'link'); }
    const record = { format: 1, id: tx.id, before: remove ? digest('old') : null,
      after: remove ? null : digest('new'), link: sha('link') };
    assert.throws(() => replace(f.target, f.shortcut, tx, record, step => {
      if (step === 'shortcut') throw Error('injected');
    }), /injected/);
    assert.equal(fs.existsSync(f.target), remove);
    assert.equal(fs.existsSync(f.shortcut), remove);
    assert.equal(fs.existsSync(f.target + '.pending'), false);
  }
  const f = fixture();
  f.run();
  write(f.shortcut, 'changed');
  f.run('remove');
  assert.equal(fs.readFileSync(f.shortcut, 'utf8'), 'changed');
});

test('没有恢复记录时显式恢复返回独立状态，不把已完成升级算成回滚', () => {
  const f = fixture();
  f.run('install', 'old');
  f.run();
  assert.throws(() => f.run('recover'), { exit: 16 });
  assert.equal(f.read(), 'next');
});

test('未收到安装器启动许可时，维护进程不能写入原安装目录', () => {
  const f = fixture();
  f.run('install', 'old');
  const script = process.env.PIGEON_TEST_APP ? path.join(process.env.PIGEON_TEST_APP, 'windows/maintenance.mjs')
    : fileURLToPath(new URL('maintenance.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'remove', '--managed'], {
    env: { ...process.env, LOCALAPPDATA: f.dir }, input: '', windowsHide: true, timeout: 3000,
  });
  assert.equal(result.status, 13);
  assert.equal(f.read(), 'old');
});

test('安装器转交的系统语言也用于维护失败弹窗', () => {
  for (const [lang, message] of [['zh-Hans', /安装器/], ['zh-Hant', /安裝程式/], ['en', /installer/i]]) {
    const r = spawnSync(process.execPath, [fileURLToPath(source), 'remove', '--managed'], {
      env: { ...process.env, PIGEON_INSTALL_LANG:lang }, input:'', encoding:'utf8', windowsHide:true, timeout:3000,
    });
    assert.equal(r.status, 13, r.stderr);
    assert.match(r.stdout, message);
  }
});
