// pigeon data：清单和应用没开时的清理。全程临时 HOME，不碰真的文件；端口指向不通的地方，当作应用没开。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIGEON } from './helpers.mjs';

const USER_TOML = `# 我自己的 Codex 配置
model = "gpt-6.2-sol"

[mcp_servers.other]
command = "other-mcp"
args = ["--x"]

[profiles.fast]
model_reasoning_effort = "low"
`;
const USER_HOOKS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/my-stop-hook' }] }] }, note: '我自己的' };
const USER_CURSOR = { mcpServers: { github: { command: 'gh-mcp' } }, theme: 'dark' };

// Pigeon 的默认目录（HOME 下面）。旧版本用的 ~/.pigeon 另有测试：见下面“旧位置”几条和 default-migrate.test.mjs
const DIR = '.config/pigeon';

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  const w = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  // 用户自己的配置 + Pigeon 加上去的
  w('.codex/config.toml', USER_TOML + '\n[mcp_servers.pigeon]\ncommand = "' + path.join(home, DIR, 'pigeon-mcp') + '"\nargs = ["--client", "codex"]\n');
  w('.codex/config.toml.pigeon-bak', USER_TOML);
  const ours = { type: 'command', command: `"${path.join(home, DIR, 'codex-hook.sh')}"` };
  const hooks = structuredClone(USER_HOOKS);
  hooks.hooks.Stop.push({ hooks: [ours] });
  hooks.hooks.SessionStart = [{ hooks: [ours] }];
  w('.codex/hooks.json', JSON.stringify(hooks, null, 2));
  w('.cursor/mcp.json', JSON.stringify({ ...USER_CURSOR, mcpServers: { ...USER_CURSOR.mcpServers, pigeon: { command: path.join(home, DIR, 'pigeon-mcp'), args: ['--client', 'cursor'] } } }));
  // Pigeon 自己的
  w(DIR + '/journal.json', JSON.stringify({ version: 1, notes: [{ band: 'b-0000000001', state: 'home', kind: 'new' }] }));
  w(DIR + '/runs/pg-1.meta.json', JSON.stringify({ id: 'pg-1', files: [path.join(home, 'proj/assets/generated/a.png')] }));
  w(DIR + '/codex-hook.sh', '#!/bin/sh\n');
  w('Library/Application Support/Pigeon/settings.json', '{"dispatch":{"seeded":2}}');
  w('Library/Preferences/dev.polang.pigeon.plist', 'x');
  w('Library/WebKit/dev.polang.pigeon/data', 'x');
  w('Library/Caches/dev.polang.pigeon/c', 'x');
  // 不能动的：用户生成的图、Claude Code 的插件目录、别人的东西
  w('proj/assets/generated/a.png', 'png');
  w('.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'pigeon@pigeon': [{ version: '0.4.0' }] } }));
  w('Library/WebKit/com.other.app/keep', 'x');
  return home;
}

const runWith = (env, home, ...args) => spawnSync(process.execPath, [PIGEON, 'data', ...args], {
  encoding: 'utf8',
  env: { ...process.env, HOME: home, PIGEON_PORT: '1', PIGEON_HOME: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', PATH: '/usr/bin:/bin', ...env },
});
const run = (home, ...args) => runWith({}, home, ...args);

test('pigeon data 列出全部东西，不加 --yes 不动', () => {
  const home = makeHome();
  try {
    const r = run(home, '--json');
    assert.equal(r.status, 0, r.stderr);
    const inv = JSON.parse(r.stdout);
    assert.equal(inv.via, 'cli');
    assert.equal(inv.testHome, true);
    const by = Object.fromEntries(inv.items.map(i => [i.id, i]));
    for (const id of ['data', 'settings', 'backups', 'mcp-codex', 'mcp-cursor', 'codex-hooks', 'prefs', 'webdata']) assert.equal(by[id].exists, true, id);
    assert.equal(by['mcp-antigravity'].exists, false);
    assert.equal(by.images.action, 'keep');
    assert.equal(by.images.count, 1);
    assert.deepEqual(by.images.paths, [path.join(home, 'proj/assets/generated')]);
    assert.equal(by['claude-plugin'].action, 'manual');
    assert.deepEqual(by['claude-plugin'].commands, ['claude plugin uninstall pigeon@pigeon', 'claude plugin marketplace remove pigeon']);
    assert.match(by.data.detail, /消息记录 1 条/);

    const dry = run(home, '--reset');
    assert.equal(dry.status, 1);
    assert.match(dry.stdout, /再加 --yes/);
    assert.ok(fs.existsSync(path.join(home, DIR, 'journal.json')), '没加 --yes 不该删');
    assert.deepEqual(by.data.paths, [path.join(home, DIR)]);
    assert.equal(by['data-legacy'], undefined, '没有旧目录就不列');
    assert.equal(by['legacy-entry'], undefined);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('pigeon data --reset --yes：删我们的，别人的配置只去掉我们那一段，用户的东西一个字不少', () => {
  const home = makeHome();
  try {
    const r = run(home, '--reset', '--yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const gone = [DIR, 'Library/Application Support/Pigeon', 'Library/Preferences/dev.polang.pigeon.plist',
      'Library/WebKit/dev.polang.pigeon', 'Library/Caches/dev.polang.pigeon', '.codex/config.toml.pigeon-bak'];
    for (const g of gone) assert.equal(fs.existsSync(path.join(home, g)), false, g + ' 应该删掉');
    // config.toml 回到用户原来的样子
    assert.equal(fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8'), USER_TOML);
    // hooks.json：用户的 hook 和别的字段原样
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.codex/hooks.json'), 'utf8')), USER_HOOKS);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.cursor/mcp.json'), 'utf8')), USER_CURSOR);
    // 不动的
    assert.equal(fs.readFileSync(path.join(home, 'proj/assets/generated/a.png'), 'utf8'), 'png');
    assert.ok(fs.existsSync(path.join(home, '.claude/plugins/installed_plugins.json')), '不能动 ~/.claude');
    assert.ok(fs.existsSync(path.join(home, 'Library/WebKit/com.other.app/keep')), '不能动别的应用');
    // 改 cursor 时存的备份也在清理范围里：这次写出来的新备份不该留下
    assert.equal(fs.existsSync(path.join(home, '.cursor/mcp.json.pigeon-bak')), false);

    // 再列一遍：都没有了
    const inv = JSON.parse(run(home, '--json').stdout);
    for (const it of inv.items) if (['delete', 'strip'].includes(it.action) && it.id !== 'devleftover') assert.equal(it.exists, false, it.id);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('只装过 Pigeon 的 hooks.json、config.toml，去掉后是空的就删掉', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  try {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex/config.toml'), '[mcp_servers.pigeon]\ncommand = ' + JSON.stringify(path.join(home, DIR, 'pigeon-mcp')) + '\n');
    fs.writeFileSync(path.join(home, '.codex/hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `"${path.join(home, '.pigeon/codex-hook.sh')}"` }] }] } }));
    assert.equal(run(home, '--reset', '--yes').status, 0);
    assert.equal(fs.existsSync(path.join(home, '.codex/config.toml')), false);
    assert.equal(fs.existsSync(path.join(home, '.codex/hooks.json')), false);
    assert.ok(fs.existsSync(path.join(home, '.codex')), '.codex 目录本身不删');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('pigeon 不是用 [mcp_servers.pigeon] 表写的：不自动改，报出来', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  try {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const text = '[mcp_servers]\npigeon = { command = "x" }\n';
    fs.writeFileSync(path.join(home, '.codex/config.toml'), text);
    const r = run(home, '--reset', '--yes');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /没有自动改/);
    assert.equal(fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8'), text);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('没有 sh 路径拼接：HOME 带空格、引号也只删清单里的', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  const home = path.join(base, "it's a home");
  try {
    fs.mkdirSync(path.join(home, DIR), { recursive: true });
    fs.writeFileSync(path.join(home, DIR, 'x'), 'x');
    fs.writeFileSync(path.join(base, 'sibling'), 'keep');
    assert.equal(run(home, '--reset', '--yes').status, 0);
    assert.equal(fs.existsSync(path.join(home, DIR)), false);
    assert.ok(fs.existsSync(home));
    assert.ok(fs.existsSync(path.join(base, 'sibling')));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});


test('有一处配置去不掉就整个停下：什么都不删，免得那份配置指着不存在的文件', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  try {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(home, DIR), { recursive: true });
    fs.writeFileSync(path.join(home, DIR, 'pigeon-mcp'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(home, '.codex/config.toml'), '[mcp_servers]\npigeon = { command = "x" }\n');
    const r = run(home, '--reset', '--yes');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /什么都没删/);
    assert.ok(fs.existsSync(path.join(home, DIR, 'pigeon-mcp')), '入口脚本要留着');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('Cursor、Antigravity 的配置去掉 pigeon 后只剩空壳就删掉；还有别的服务就留着', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-'));
  try {
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini/config'), { recursive: true });
    fs.writeFileSync(path.join(home, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { pigeon: { command: path.join(home, DIR, 'pigeon-mcp') } } }));
    fs.writeFileSync(path.join(home, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { pigeon: { command: path.join(home, DIR, 'pigeon-mcp') }, other: { command: 'o' } } }));
    assert.equal(run(home, '--reset', '--yes').status, 0);
    assert.equal(fs.existsSync(path.join(home, '.cursor/mcp.json')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.gemini/config/mcp_config.json'), 'utf8')), { mcpServers: { other: { command: 'o' } } });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('自定义数据目录清理：带 .pigeon-data 时删清单含 .bad-* 与锁文件，留着用户自己的文件和目录本身', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-custom-'));
  try {
    const customDir = path.join(home, 'my-pigeon-data');
    fs.mkdirSync(path.join(customDir, 'bodies'), { recursive: true });
    fs.mkdirSync(path.join(customDir, 'lofts.json.lock'), { recursive: true });
    fs.mkdirSync(path.join(customDir, 'running.lock'), { recursive: true });
    fs.mkdirSync(path.join(home, 'Library/Application Support/Pigeon'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ storage: { dataDir: customDir } }));
    fs.writeFileSync(path.join(customDir, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(customDir, 'journal.json'), JSON.stringify({ version: 1, notes: [] }));
    fs.writeFileSync(path.join(customDir, 'journal.json.bad-999'), 'bad');
    fs.writeFileSync(path.join(customDir, 'bodies/b-1.md'), 'hi');
    fs.writeFileSync(path.join(customDir, 'keep-me.txt'), 'user-file');
    const r = run(home, '--reset', '--yes');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(path.join(customDir, 'journal.json')), false, 'Pigeon 文件应删掉');
    assert.equal(fs.existsSync(path.join(customDir, 'journal.json.bad-999')), false, '.bad-* 应删掉');
    assert.equal(fs.existsSync(path.join(customDir, 'lofts.json.lock')), false, 'lofts.json.lock 应删掉');
    assert.equal(fs.existsSync(path.join(customDir, 'running.lock')), false, 'running.lock 应删掉');
    assert.equal(fs.existsSync(path.join(customDir, '.pigeon-data')), false, '.pigeon-data 应删掉');
    assert.equal(fs.existsSync(path.join(customDir, 'bodies')), false, 'Pigeon 子目录应删掉');
    assert.equal(fs.existsSync(customDir), true, '自定义目录本身绝不能删');
    assert.equal(fs.readFileSync(path.join(customDir, 'keep-me.txt'), 'utf8'), 'user-file', '目录里的其他文件必须保留');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('自定义数据目录缺少 .pigeon-data 标记：重置什么都不删并报告', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-nomarker-'));
  try {
    const customDir = path.join(home, 'user-ml-dir');
    fs.mkdirSync(path.join(customDir, 'runs'), { recursive: true });
    fs.mkdirSync(path.join(customDir, 'models'), { recursive: true });
    fs.mkdirSync(path.join(home, 'Library/Application Support/Pigeon'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ storage: { dataDir: customDir } }));
    fs.writeFileSync(path.join(customDir, 'runs/train.log'), 'important');
    fs.writeFileSync(path.join(customDir, 'models/weights.bin'), 'weights');
    const r = run(home, '--reset', '--yes', '--json');
    assert.equal(r.status, 1, '缺少标记应报错并跳过');
    const parsed = JSON.parse(r.stdout);
    const customNote = parsed.results.find(x => x.id === 'data-custom');
    assert.ok(customNote && customNote.ok === false, '结果里应报告自定义目录无标记已跳过');
    assert.match(customNote.detail, /\.pigeon-data/);
    assert.equal(fs.existsSync(path.join(customDir, 'runs/train.log')), true, '无标记目录绝不能删 runs/');
    assert.equal(fs.existsSync(path.join(customDir, 'models/weights.bin')), true, '无标记目录绝不能删 models/');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('pigeon data move：不再接受 --from，只能指定目标目录', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-move-cli-'));
  try {
    const r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--from', path.join(home, '.pigeon'), '--to', path.join(home, 'next'), '--json'], {
      env: { ...process.env, HOME: home, PIGEON_PORT: '1', PIGEON_HOME: '' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 64);
    assert.equal(JSON.parse(r.stdout).ok, false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('外部同名服务没有指向 Pigeon 入口，清理时不列为待删除，也不动它的配置', () => {
  const home = makeHome();
  try {
    const file = path.join(home, '.cursor/mcp.json');
    const before = JSON.stringify({ mcpServers: { pigeon: { command: '/other-mcp', args: ['--local'] } } });
    fs.writeFileSync(file, before);
    const inv = JSON.parse(run(home, '--json').stdout);
    assert.equal(inv.items.find(it => it.id === 'mcp-cursor').exists, false);
    assert.equal(run(home, '--reset', '--yes').status, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('应用没开时也清掉写给 Claude 的主题，Claude 设置目录在 HOME 外面也一样', () => {
  const home = makeHome(), outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-claude-'));
  try {
    for (const dir of [path.join(home, '.claude'), outside]) {
      const file = path.join(dir, 'pigeon-theme.json');
      fs.writeFileSync(file, '{}'); fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
      const env = dir === outside ? { CLAUDE_CONFIG_DIR: outside } : {};
      const inv = JSON.parse(runWith(env, home, '--json').stdout);
      assert.ok(inv.items.find(i => i.id === 'settings').paths.includes(file), '清单里要列出来');
      const r = runWith(env, home, '--reset', '--yes');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(fs.existsSync(file), false, file);
      assert.ok(fs.existsSync(path.join(dir, 'settings.json')), '用户的设置不动');
    }
  } finally {
    for (const d of [home, outside]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('重置不会把外置默认目录中的入口临时文件加入删除清单', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-reset-entry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), xdg = path.join(root, 'external');
  const dir = path.join(xdg, 'pigeon');
  fs.mkdirSync(home);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, 'codex-hook.sh.123.456.tmp');
  fs.writeFileSync(temp, '保留');
  fs.writeFileSync(path.join(dir, 'codex-hook.sh'), '旧入口');
  const r = runWith({ XDG_CONFIG_HOME: xdg }, home, '--reset', '--yes');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(dir, 'codex-hook.sh')));
  assert.equal(fs.readFileSync(temp, 'utf8'), '保留');
});
