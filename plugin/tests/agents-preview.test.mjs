import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const self = fileURLToPath(import.meta.url);
const scratch = fileURLToPath(new URL('../../.local/0.9.1/ledgerfix/', import.meta.url));
if (process.env.PIGEON_PREVIEW_TEST === '1') {
  await isolatedTests();
} else {
  test('接入预览确认（离线隔离环境）', () => {
    fs.mkdirSync(scratch, { recursive: true });
    const root = fs.mkdtempSync(path.join(scratch, 'preview-'));
    const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), bin = path.join(root, 'bin');
    try {
      for (const dir of [home, tmp, bin]) fs.mkdirSync(dir);
      execFileSync(process.execPath, ['--test', self], {
        cwd: root, stdio: 'inherit', timeout: 20000,
        env: {
          HOME: home, TMPDIR: tmp, PATH: bin, PIGEON_PORT: '54885', PIGEON_PREVIEW_TEST: '1',
          PIGEON_HOME: path.join(home, 'pigeon'), PIGEON_SETTINGS_FILE: path.join(home, 'settings.json'),
          PIGEON_BIN_DIRS: bin, PIGEON_APPS_DIRS: bin, PIGEON_SYSTEM_LANGS: 'zh-Hans',
        },
      });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}

async function isolatedTests() {
  const { HOME, TMPDIR, PIGEON_HOME, PIGEON_SETTINGS_FILE, PIGEON_PORT } = process.env;
  assert.ok(HOME?.startsWith(scratch) && TMPDIR?.startsWith(scratch));
  assert.ok(PIGEON_HOME?.startsWith(HOME + path.sep) && PIGEON_SETTINGS_FILE?.startsWith(HOME + path.sep));
  assert.equal(PIGEON_PORT, '54885');
  assert.ok(Object.keys(process.env).every(k => !/^(?:PIGEON_(?:FROM_|VIA_MCP|WORKER_AGENT|BAND|TASK_ID|SEND_ID|CHECK_CLIENT)|CODEX_(?:THREAD|SESSION)_ID|CLAUDE_CODE_SESSION_ID)/.test(k)));
  const read = file => fs.readFileSync(file, 'utf8');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const replace = (file, text) => {
    write(file + '.editor', text);
    fs.renameSync(file + '.editor', file);
  };
  const offline = path.join(TMPDIR, 'offline.mjs');
  write(offline, `
    import assert from 'node:assert/strict';
    import http from 'node:http';
    import { EventEmitter } from 'node:events';
    http.request = options => {
      assert.equal(options.host, '127.0.0.1');
      assert.equal(String(options.port), process.env.PIGEON_PORT);
      const request = new EventEmitter();
      request.write = () => {};
      request.end = () => queueMicrotask(() => request.emit('error', new Error('offline')));
      return request;
    };
    http.Server.prototype.listen = () => assert.fail('此测试禁止监听端口');
  `);
  await import(pathToFileURL(offline).href);
  const { add, plan, wrapperPath } = await import('../scripts/lib/connect.mjs');
  const { familyOf } = await import('../scripts/lib/catalog.mjs');
  const { changesDir } = await import('../scripts/lib/ledger.mjs');
  const direct = fileURLToPath(new URL('../scripts/lib/agentscmd.mjs', import.meta.url));
  const legacy = fileURLToPath(new URL('../scripts/pigeon.mjs', import.meta.url));
  const run = (script, args, env = process.env) => {
    const r = spawnSync(process.execPath, ['--import', offline, script, ...args, '--json'], {
      cwd: env.TMPDIR, env, encoding: 'utf8', timeout: 8000,
    });
    assert.ok(!r.error && !r.signal && r.stdout);
    return { status: r.status, body: JSON.parse(r.stdout), output: r.stdout };
  };
  const apiCmd = (...args) => run(direct, args);
  const cursor = path.join(HOME, '.cursor/mcp.json');
  const original = '{"mcpServers":{}}';
  const edited = '{"mcpServers":{},"editor":"edited-fixture"}';
  const rawSettings = '{"version":1,"connect":{"v":1}}';
  write(PIGEON_SETTINGS_FILE, rawSettings);

  test('应用直接入口带摘要确认，客户端保存使旧预览失效，刷新后可添加', () => {
    write(cursor, original);
    const p = apiCmd('plan', 'cursor', '--places=config');
    assert.equal(p.status, 0);
    assert.match(p.body.preview, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(p.body).sort(), ['agent', 'files', 'manual', 'name', 'ok', 'preview']);
    replace(cursor, edited);
    const rejected = apiCmd('add', 'cursor', '--places=config', '--preview=' + p.body.preview);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.body.code, 'preview_conflict');
    assert.ok(!rejected.output.includes('edited-fixture'));
    assert.equal(read(cursor), edited);
    assert.equal(read(PIGEON_SETTINGS_FILE), rawSettings);
    assert.ok(!fs.existsSync(changesDir()) && !fs.existsSync(wrapperPath()));
    const fresh = apiCmd('plan', 'cursor', '--places=config').body.preview;
    assert.notEqual(fresh, p.body.preview);
    assert.equal(apiCmd('add', 'cursor', '--places=config', '--preview=' + fresh).status, 0);
    assert.equal(JSON.parse(read(cursor)).editor, 'edited-fixture');
    assert.equal(apiCmd('add', 'cursor', '--places=config', '--preview=' + fresh).body.code, 'preview_conflict');
  });

  test('同字节的新文件、从缺失到空文件及链接改指向都会使预览失效', async () => {
    const first = plan('cursor', { places: ['config'] });
    replace(cursor, read(cursor));
    assert.equal((await add('cursor', { places: ['config'], preview: first.preview })).code, 'preview_conflict');

    const windsurf = path.join(HOME, '.codeium/windsurf/mcp_config.json');
    const missing = plan('windsurf', { places: ['config'] });
    assert.equal(missing.files[0].exists, false);
    write(windsurf, '');
    assert.equal((await add('windsurf', { places: ['config'], preview: missing.preview })).code, 'preview_conflict');
    assert.equal(read(windsurf), '');

    const a = path.join(TMPDIR, 'cursor-a'), b = path.join(TMPDIR, 'cursor-b');
    write(a, original);
    write(b, original);
    fs.unlinkSync(cursor);
    fs.symlinkSync(a, cursor);
    const linked = plan('cursor', { places: ['config'] });
    fs.unlinkSync(cursor);
    fs.symlinkSync(b, cursor);
    assert.equal((await add('cursor', { places: ['config'], preview: linked.preview })).code, 'preview_conflict');
    assert.equal(read(a), original);
    assert.equal(read(b), original);
    assert.equal(fs.readlinkSync(cursor), b);
  });

  test('token 绑定 agent 和选中位置，拒绝空标记，旧 CLI 无 token 接入仍成功', () => {
    const p = apiCmd('plan', 'cursor', '--places=config').body;
    assert.equal(apiCmd('add', 'cursor', '--places=config,acp', '--preview=' + p.preview).body.code, 'preview_conflict');
    assert.equal(apiCmd('add', 'gemini', '--places=config', '--preview=' + p.preview).body.code, 'preview_conflict');
    assert.equal(apiCmd('add', 'cursor', '--places=config', '--preview=').status, 64);
    assert.equal(apiCmd('add', 'cursor', '--places=config', '--preview').body.code, 'invalid_preview');
    assert.equal(run(legacy, ['agents', 'add', 'cursor', '--places=config']).status, 0);
    assert.ok(JSON.parse(read(cursor)).mcpServers.pigeon);
  });

  test('所有位置通过锁内核对后才写入任一位置', async () => {
    const f = familyOf('claude'), desktop = f.places.find(p => p.id === 'desktop');
    const primary = path.join(HOME, 'Library/Application Support/Claude/claude_desktop_config.json');
    const secondary = path.join(TMPDIR, 'another-claude.json');
    const places = ['desktop', 'fixture', 'plugin'];
    const oldSettings = read(PIGEON_SETTINGS_FILE), oldLedger = fs.readdirSync(changesDir()).sort();
    f.places.push({ ...desktop, id: 'fixture', file: secondary });
    try {
      write(primary, original);
      write(secondary, original);
      const p = plan('claude', { places });
      replace(secondary, edited);
      assert.equal((await add('claude', { places, preview: p.preview })).code, 'preview_conflict');
      assert.equal(read(primary), original);

      const fresh = plan('claude', { places });
      if (fs.existsSync(wrapperPath())) fs.unlinkSync(wrapperPath());
      const open = fs.openSync;
      let injected = false;
      fs.openSync = (file, flags, ...rest) => {
        if (file === wrapperPath() && flags === 'w') {
          replace(secondary, original);
          injected = true;
        }
        return open(file, flags, ...rest);
      };
      try {
        assert.equal((await add('claude', { places, preview: fresh.preview })).code, 'preview_conflict');
      } finally { fs.openSync = open; }
      assert.ok(injected);
      assert.equal(read(primary), original);
      assert.equal(read(secondary), original);
      assert.equal(read(PIGEON_SETTINGS_FILE), oldSettings);
      assert.deepEqual(fs.readdirSync(changesDir()).sort(), oldLedger);

      const staged = plan('claude', { places });
      injected = false;
      fs.openSync = (file, flags, ...rest) => {
        if (String(file).startsWith(primary + '.') && String(file).endsWith('.pigeon-tmp')) {
          replace(secondary, edited);
          injected = true;
        }
        return open(file, flags, ...rest);
      };
      try {
        assert.equal((await add('claude', { places, preview: staged.preview })).code, 'preview_conflict');
      } finally { fs.openSync = open; }
      assert.ok(injected);
      assert.equal(read(primary), original);
      assert.equal(read(secondary), edited);
      assert.equal(read(PIGEON_SETTINGS_FILE), oldSettings);
      assert.deepEqual(fs.readdirSync(changesDir()).sort(), oldLedger);

      const updated = plan('claude', { places });
      assert.equal((await add('claude', { places: [...places].reverse(), preview: updated.preview })).ok, true);
      assert.ok(JSON.parse(read(primary)).mcpServers.pigeon);
      assert.ok(JSON.parse(read(secondary)).mcpServers.pigeon);
      assert.deepEqual(JSON.parse(read(PIGEON_SETTINGS_FILE)).agents.claude.added.places, ['desktop', 'fixture', 'plugin']);
    } finally { f.places.pop(); }
  });

  test('应用的直接入口不会先运行旧默认目录迁移', () => {
    const home = path.join(TMPDIR, 'legacy-home'), tmp = path.join(TMPDIR, 'legacy-tmp');
    fs.mkdirSync(home);
    fs.mkdirSync(tmp);
    const data = path.join(home, '.pigeon'), target = path.join(home, '.cursor/mcp.json');
    const env = { ...process.env, HOME: home, TMPDIR: tmp, PIGEON_HOME: '', PIGEON_SETTINGS_FILE: path.join(home, 'settings.json') };
    write(env.PIGEON_SETTINGS_FILE, rawSettings);
    write(path.join(data, 'journal.json'), '{"version":1,"notes":[]}');
    const wrapper = path.join(data, 'pigeon-mcp');
    write(wrapper, '#!/bin/sh\nexit 0\n');
    write(target, JSON.stringify({ mcpServers: { pigeon: { command: wrapper, args: ['--client', 'cursor'] } } }));
    const p = run(direct, ['plan', 'cursor', '--places=config'], env);
    assert.match(p.body.preview, /^[0-9a-f]{64}$/);
    assert.ok(!fs.existsSync(path.join(home, '.config/pigeon')));

    const modified = read(target).replace(/}$/, ',"changed":true}');
    replace(target, modified);
    const rejected = run(direct, ['add', 'cursor', '--places=config', '--preview=' + p.body.preview], env);
    assert.equal(rejected.body.code, 'preview_conflict');
    assert.ok(fs.existsSync(path.join(data, 'journal.json')));
    assert.ok(!fs.existsSync(path.join(home, '.config/pigeon')));
    assert.equal(read(target), modified);
    assert.equal(read(env.PIGEON_SETTINGS_FILE), rawSettings);
  });

  test('网页传回同一摘要，409 清除失效预览并要求再次确认', async () => {
    globalThis.matchMedia = () => ({ matches: false });
    const { initAgents } = await import('../../web/src/views/agents.js');
    const { listen } = await import('../../web/src/actions.js');
    const preview = 'a'.repeat(64), renewed = 'b'.repeat(64);
    const ad = { step: 'confirm', agent: 'cursor', places: ['config'], plan: { ok: true, files: [], preview } };
    const state = { mode: 'live', AGS: { custom: [], list: [{ id: 'cursor', a: 'cursor', detected: true, places: [{ id: 'config' }] }] }, ui: { conn: { add: ad } } };
    const requests = [];
    initAgents({
      state,
      emit() {},
      planAgent: async () => ({ ok: true, files: [], preview: renewed }),
      addAgent: async body => {
        requests.push(body);
        if (requests.length === 1) throw Object.assign(new Error('preview changed'), { status: 409, body: { code: 'preview_conflict' } });
        return { ok: true, agent: 'cursor' };
      },
    });
    const handlers = new Map();
    listen({ addEventListener: (key, fn) => handlers.set(key, fn) });
    const click = async action => {
      const button = { tagName: 'BUTTON', dataset: { action }, closest: () => button };
      handlers.get('click')({ target: button });
      await new Promise(resolve => setImmediate(resolve));
    };
    await click('ag-go');
    assert.equal(requests[0].preview, preview);
    assert.equal(ad.plan, null);
    assert.equal(ad.step, 'confirm');
    await click('ag-go');
    assert.equal(requests.length, 1);
    await click('ag-retry');
    assert.equal(requests.length, 1);
    await click('ag-go');
    assert.equal(requests[1].preview, renewed);
    assert.equal(ad.step, 'done');
  });
}
