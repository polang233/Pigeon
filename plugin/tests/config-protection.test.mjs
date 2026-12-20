import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const scratch = fileURLToPath(new URL('../../.local/0.9.1/ledgerfix/', import.meta.url));
if (process.env.PIGEON_LEDGER_FIX_CHILD === '1') {
  await isolatedTests();
} else {
  test('接入配置保护（离线隔离环境）', () => {
    fs.mkdirSync(scratch, { recursive: true });
    const root = fs.mkdtempSync(path.join(scratch, 'test-'));
    const home = path.join(root, 'home'), tmp = path.join(root, 'tmp');
    const bin = path.join(root, 'bin'), apps = path.join(root, 'apps');
    try {
      for (const dir of [home, tmp, bin, apps]) fs.mkdirSync(dir);
      execFileSync(process.execPath, ['--test', self], {
        cwd: root, stdio: 'inherit', timeout: 20000,
        env: {
          HOME: home, TMPDIR: tmp, PATH: bin, PIGEON_PORT: '54879', PIGEON_LEDGER_FIX_CHILD: '1',
          PIGEON_HOME: path.join(home, 'pigeon'), PIGEON_SETTINGS_FILE: path.join(home, 'settings.json'),
          PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: apps, PIGEON_SYSTEM_LANGS: 'zh-Hans',
        },
      });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}

async function isolatedTests() {
  const { HOME, TMPDIR, PIGEON_HOME, PIGEON_PORT, PIGEON_SETTINGS_FILE } = process.env;
  assert.ok(HOME?.startsWith(scratch) && TMPDIR?.startsWith(scratch));
  assert.ok(PIGEON_HOME?.startsWith(HOME + path.sep));
  assert.ok(PIGEON_SETTINGS_FILE?.startsWith(HOME + path.sep));
  assert.ok(Number(PIGEON_PORT) >= 49152 && Number(PIGEON_PORT) <= 65535);
  assert.ok(Object.keys(process.env).every(key => !/^(?:PIGEON_(?:FROM_|VIA_MCP|WORKER_AGENT|BAND|TASK_ID|SEND_ID|CHECK_CLIENT)|CODEX_(?:THREAD|SESSION)_ID|CLAUDE_CODE_SESSION_ID)/.test(key)));

  // 应用离线。任何请求都在本进程结束，不监听端口，也不执行客户端命令。
  http.request = options => {
    assert.equal(options.host, '127.0.0.1');
    assert.equal(String(options.port), PIGEON_PORT);
    const request = new EventEmitter();
    request.write = () => {};
    request.end = () => queueMicrotask(() => request.emit('error', new Error('offline')));
    return request;
  };

  const { changesDir, listChanges, restoreChange, writeTracked } = await import('../scripts/lib/ledger.mjs');
  const { add, remove, wrapperPath } = await import('../scripts/lib/connect.mjs');
  const settings = () => JSON.parse(fs.readFileSync(PIGEON_SETTINGS_FILE, 'utf8'));
  const read = file => fs.readFileSync(file, 'utf8');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const entries = () => fs.existsSync(changesDir()) ? fs.readdirSync(changesDir()).sort() : [];
  const cursor = path.join(HOME, '.cursor/mcp.json');
  const initial = '{"mcpServers":{}}';
  const editor = '{"mcpServers":{"editorAdded":{"command":"/fixture/editor"}}}';

  function editorSave(file, text) {
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      const [file, text] = process.argv.slice(1);
      fs.writeFileSync(file + '.editor', text);
      fs.renameSync(file + '.editor', file);
    `, file, text], { env: process.env, cwd: TMPDIR, timeout: 3000 });
  }

  async function intercept(method, hook, run) {
    const original = fs[method];
    fs[method] = (...args) => hook(original, ...args);
    try { return await run(); } finally { fs[method] = original; }
  }

  const nap = new Int32Array(new SharedArrayBuffer(4));
  function waitFor(file) {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(file)) {
      assert.ok(Date.now() < deadline, '等候另一个写入进程超时');
      Atomics.wait(nap, 0, 0, 10);
    }
  }

  if (process.argv[2] === 'writer') {
    const [file, role, writing, contended] = process.argv.slice(3);
    if (role === 'second') {
      const exists = fs.existsSync;
      fs.existsSync = file => {
        const present = exists(file);
        if (present && String(file).endsWith('.lock')) write(contended, '');
        return present;
      };
    }
    writeTracked(file, {}, text => {
      if (role === 'first') {
        write(writing, '');
        waitFor(contended);
      }
      return text + role + '\n';
    });
  } else {
    write(PIGEON_SETTINGS_FILE, JSON.stringify({ version: 1, connect: { v: 1 } }));

    test('添加前的客户端实际保存会阻止替换、接入登记和记账', async () => {
      write(cursor, initial);
      const before = entries();
      let saved = false;
      const result = await intercept('openSync', (open, file, ...args) => {
        if (String(file).startsWith(cursor + '.') && String(file).endsWith('.pigeon-tmp')) {
          editorSave(cursor, editor);
          saved = true;
        }
        return open(file, ...args);
      }, () => add('cursor', { places: ['config'] }));
      assert.ok(saved);
      assert.equal(result.ok, false);
      assert.equal(result.results[0].ok, false);
      assert.equal(read(cursor), editor);
      assert.equal(settings().agents?.cursor?.added, undefined);
      assert.deepEqual(entries(), before);
      assert.deepEqual(fs.readdirSync(path.dirname(cursor)), ['mcp.json']);

      const retried = await add('cursor', { places: ['config'] });
      assert.equal(retried.ok, true);
      assert.ok(JSON.parse(read(cursor)).mcpServers.editorAdded);
      assert.ok(JSON.parse(read(cursor)).mcpServers.pigeon);
    });

    test('替换后客户端抢先保存时，保留其文件并报告失败', async () => {
      const file = path.join(TMPDIR, 'late.json');
      write(file, initial);
      const before = entries();
      await intercept('renameSync', (rename, src, dst) => {
        rename(src, dst);
        if (dst === file) editorSave(file, editor);
      }, () => assert.throws(() => writeTracked(file, {}, () => '{}'), { code: 'PIGEON_CONFIG_CHANGED' }));
      assert.equal(read(file), editor);
      assert.deepEqual(entries(), before);
    });

    test('并发创建不会被覆盖，无改动也要核对，中途改指向的链接不会被写入', async () => {
      const file = path.join(TMPDIR, 'new.json');
      const before = entries();
      await intercept('linkSync', (link, src, dst) => {
        if (dst === file) editorSave(file, editor);
        link(src, dst);
      }, () => assert.throws(() => writeTracked(file, {}, () => initial), { code: 'PIGEON_CONFIG_CHANGED' }));
      assert.equal(read(file), editor);
      assert.throws(() => writeTracked(file, {}, text => {
        editorSave(file, text);
        return text;
      }), { code: 'PIGEON_CONFIG_CHANGED' });

      const alias = path.join(TMPDIR, 'alias.json');
      const replacement = path.join(TMPDIR, 'replacement.json');
      write(replacement, initial);
      fs.symlinkSync(file, alias);
      assert.throws(() => writeTracked(alias, {}, () => {
        fs.unlinkSync(alias);
        fs.symlinkSync(replacement, alias);
        return '{}';
      }), { code: 'PIGEON_CONFIG_CHANGED' });
      assert.equal(fs.readlinkSync(alias), replacement);
      assert.equal(read(file), editor);
      assert.equal(read(replacement), initial);
      assert.deepEqual(entries(), before);
    });

    test('两个 Pigeon 进程经过不同别名按同一个真实路径串行写入', async () => {
      const file = path.join(TMPDIR, 'shared.txt');
      const alias = path.join(TMPDIR, 'shared-link.txt');
      const writing = path.join(TMPDIR, 'writing');
      const contended = path.join(TMPDIR, 'contended');
      write(file, 'start\n');
      fs.chmodSync(file, 0o640);
      fs.symlinkSync(file, alias);
      const start = (file, role) => {
        const child = spawn(process.execPath, [self, 'writer', file, role, writing, contended],
          { env: process.env, cwd: TMPDIR, stdio: 'inherit', timeout: 8000 });
        return once(child, 'close');
      };
      const first = start(file, 'first');
      waitFor(writing);
      const second = start(alias, 'second');
      assert.deepEqual(await Promise.all([first, second]), [[0, null], [0, null]]);
      assert.equal(read(alias), 'start\nfirst\nsecond\n');
      assert.ok(fs.lstatSync(alias).isSymbolicLink());
      assert.equal(fs.statSync(file).mode & 0o777, 0o640);
      assert.equal(listChanges().filter(e => e.real === file).length, 2);
    });

    test('移除真实写入失败时保留失败与未请求位置，可在无 Node 的 PATH 下重试', async () => {
      const desktop = path.join(HOME, 'Library/Application Support/Claude/claude_desktop_config.json');
      write(desktop, initial);
      assert.equal((await add('claude', { places: ['desktop', 'plugin', 'cli'] })).ok, true);
      const added = settings().agents.claude.added;
      const configured = read(desktop);
      const before = entries();
      const removePlaces = () => remove('claude', { places: ['desktop', 'cli'] });
      const dir = path.dirname(desktop), mode = fs.statSync(dir).mode & 0o777;
      let failed;
      if (process.getuid?.() === 0) {
        failed = await intercept('renameSync', (rename, src, dst) => {
          if (dst === desktop) throw Object.assign(new Error('配置替换失败'), { code: 'EACCES' });
          rename(src, dst);
        }, removePlaces);
      } else {
        fs.chmodSync(dir, 0o500);
        try { failed = await removePlaces(); } finally { fs.chmodSync(dir, mode); }
        assert.match(failed.results[0].error, /EACCES|EPERM/);
      }
      assert.equal(failed.ok, false);
      assert.equal(failed.results.find(r => r.place === 'desktop').ok, false);
      assert.deepEqual(settings().agents.claude.added.places, ['desktop', 'plugin']);
      assert.equal(settings().agents.claude.added.at, added.at);
      assert.equal(read(desktop), configured);
      assert.deepEqual(entries(), before);
      assert.deepEqual(fs.readdirSync(path.dirname(desktop)), [path.basename(desktop)]);

      const savedPath = process.env.PATH;
      const emptyBin = path.join(TMPDIR, 'empty-bin');
      fs.mkdirSync(emptyBin);
      fs.unlinkSync(wrapperPath());
      process.env.PATH = emptyBin;
      try {
        const retried = await remove('claude', { places: ['desktop'] });
        assert.equal(retried.ok, true);
        assert.equal(retried.results[0].changed, true);
      } finally { process.env.PATH = savedPath; }
      assert.equal(read(desktop), initial);
      assert.deepEqual(settings().agents.claude.added.places, ['plugin']);
      assert.equal((await remove('claude')).ok, true);
      assert.equal(settings().agents.claude.added, null);
    });

    test('配置解析失败不清除唯一的位置，修复后可移除', async () => {
      const configured = read(cursor);
      const broken = configured.slice(0, -1);
      write(cursor, broken);
      const added = settings().agents.cursor.added;
      const before = entries();
      const failed = await remove('cursor');
      assert.equal(failed.ok, false);
      assert.equal(read(cursor), broken);
      assert.deepEqual(settings().agents.cursor.added, added);
      assert.deepEqual(entries(), before);
      write(cursor, configured);
      assert.equal((await remove('cursor')).ok, true);
      assert.equal(read(cursor), editor);
      assert.equal(settings().agents.cursor.added, null);
    });

    test('从链接创建及移除配置保留链接，还原拒绝跟随改指向的台账目标', () => {
      const file = path.join(TMPDIR, 'nested', 'target.txt');
      const alias = path.join(TMPDIR, 'dangling.txt');
      fs.symlinkSync(path.relative(TMPDIR, file), alias);
      const { entry } = writeTracked(alias, {}, () => 'pigeon');
      assert.equal(entry.real, file);
      assert.equal(read(alias), 'pigeon');
      assert.equal(writeTracked(alias, {}, () => null).changed, true);
      assert.ok(fs.lstatSync(alias).isSymbolicLink());
      assert.ok(!fs.existsSync(file));

      const other = path.join(TMPDIR, 'untouched.txt');
      write(other, 'untouched');
      fs.symlinkSync(other, file);
      assert.equal(restoreChange(entry.id, { force: true }).ok, false);
      assert.equal(read(other), 'untouched');
      assert.equal(fs.readlinkSync(file), other);
    });
  }
}
