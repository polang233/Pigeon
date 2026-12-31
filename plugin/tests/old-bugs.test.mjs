import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';
import { PIGEON } from './helpers.mjs';
import { journalFile, dispatchPermission, ensureDataDir } from '../scripts/lib/common.mjs';

describe('旧记录与权限', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-records-'));
  const settings = path.join(home, 'settings.json');
  // all.mjs 在同一个进程里导入整套测试，只有这组运行时才切换目录。
  const env = {
    HOME: home, USERPROFILE: home, PIGEON_HOME: path.join(home, 'data'),
    PIGEON_SETTINGS_FILE: settings, PIGEON_PORT: '59321', PIGEON_BIN_DIRS: home, PIGEON_APPS_DIRS: home,
  };
  const previous = new Map();
  before(() => {
    for (const key of Object.keys(env)) previous.set(key, process.env[key]);
    Object.assign(process.env, env);
    ensureDataDir();
  });
  after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const band = 'b-1234567890';
  function saveNote(fields) {
    const note = { band, created: Date.now(), updated: Date.now(), ...fields };
    fs.writeFileSync(journalFile(), JSON.stringify({ version: 1, notes: [note] }));
  }

  test('台账缺 after 时跳过，不能还原，旧备份仍可查看', async () => {
    const { changesDir, listChanges, showChange, restoreChange } = await import('../scripts/lib/ledger.mjs');
    const id = '20261010-132433-abc123', old = '20261010-132434-abc123';
    const real = path.join(home, 'config');
    const entry = { id, real, before: { exists: true } };
    fs.mkdirSync(changesDir(), { recursive: true });
    fs.writeFileSync(path.join(changesDir(), id + '.json'), JSON.stringify(entry));
    fs.writeFileSync(path.join(changesDir(), old + '.json'), JSON.stringify({ ...entry, id: old, op: 'legacy', after: { exists: null } }));
    assert.deepEqual(listChanges().map(e => e.id), [old]);
    assert.equal(showChange(id), null);
    assert.equal(restoreChange(id, { force: true }).ok, false);
  });

  test('远程握手跳过 null 和缺少合法编号的 agent', async () => {
    const { cleanHello } = await import('../scripts/lib/remote.mjs');
    const agents = [null, {}, { id: null }, { id: ['codex'] }, { id: 'claude', ready: true }];
    assert.deepEqual(cleanHello({ agents }).agents.map(a => a.id), ['claude']);
  });

  test('Claude 已完成任务缺 to 时不能续聊', async () => {
    const { claudeBinding } = await import('../scripts/lib/claude-resume.mjs');
    saveNote({ state: 'home', kind: 'new' });
    assert.equal(claudeBinding(band), null);
  });

  test('在途记录缺少有效 track 时不给续聊权', async () => {
    const { claimResume } = await import('../scripts/lib/acp-resume.mjs');
    const root = 'b-abcdef1234';
    for (const track of [undefined, null, [], 'broken']) {
      saveNote({ state: 'flying', to: { agent: 'opencode', session: root }, track });
      assert.equal(await claimResume(band, root), false);
    }
  });

  test('设备缺 id 时不参与名称和后缀匹配', async () => {
    const { findLoft, matchDevice } = await import('../scripts/lib/lofts.mjs');
    const device = { id: 'pc-012345', name: 'other' };
    const list = [{ name: 'other' }, { id: '', name: 'bad' }, null, { id: 3 }, device];
    assert.equal(matchDevice(list, 'bad'), null);
    assert.equal(findLoft(list, 'other'), device);
    assert.equal(matchDevice(list, '2345'), device);
  });

  function mockHub(t, respond) {
    t.mock.method(http, 'request', (options, callback) => {
      const req = new EventEmitter();
      req.write = data => { req.body = JSON.parse(data); };
      req.end = () => {
        const reply = respond(options, req.body);
        if (!reply) return req.emit('error', new Error('disconnected'));
        const res = new EventEmitter();
        res.statusCode = reply.status || 200;
        callback(res);
        res.emit('data', Buffer.from(JSON.stringify(reply)));
        res.emit('end');
      };
      return req;
    });
  }

  test('应用第二次读取清单断线或响应无效时取消清理', async t => {
    const { dataCmd } = await import('../scripts/lib/reset.mjs');
    let calls, second;
    mockHub(t, o => {
      calls.push(o.method + ' ' + o.path);
      return calls.length === 1 ? { items: [] } : second;
    });
    for (second of [null, {}, { status: 500, items: [] }]) {
      calls = [];
      assert.equal(await dataCmd({ _: [], reset: true, yes: true }), 2);
      assert.deepEqual(calls, ['GET /api/data', 'GET /api/data']);
    }
  });

  test('agents set 非法权限返回用法错误，混合参数也不改设置', () => {
    const before = '{ "version": 1, "connect": {"v": 1} }\n';
    fs.writeFileSync(settings, before);
    const set = (...args) => spawnSync(process.execPath, [PIGEON, 'agents', 'set', 'cursor', ...args], { encoding: 'utf8', timeout: 10000 });
    for (const args of [['--send', 'bad'], ['--send=yes', '--read=all'], ['--send='], ['--read='], ['--send'], ['--read']]) {
      const r = set(...args);
      assert.equal(r.status, 64, r.stderr);
      assert.match(r.stderr, /agents set/);
      assert.equal(fs.readFileSync(settings, 'utf8'), before);
    }
    assert.equal(set('--send', 'ask', '--read', 'off').status, 0);
    assert.equal(set('--send', 'yes', '--read', 'masked').status, 0);
    assert.equal(set('--send', 'no').status, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).agents.cursor.mcp, { send: 'no', read: 'masked' });
  });

  test('设置中非法 send 不能被免确认、指挥或旧版 Claude 放行，非法 read 关闭', async () => {
    const { prefsOf } = await import('../scripts/mcp.mjs');
    for (const send of ['invalid', null, false, ['yes']]) {
      const agents = { cursor: { mcp: { send, read: 'yes' } }, claude: { mcp: { send } } };
      assert.equal(prefsOf({ agents }, 'cursor').read, 'off');
      for (const extra of [{ post: { askRelay: false } }, { leads: [{ agent: 'cursor' }] }, {}]) {
        assert.equal(dispatchPermission({ agent: 'cursor' }, { agents, ...extra }, { viaMcp: true, source: 'config' }), 'no');
      }
      assert.equal(dispatchPermission({ agent: 'claude' }, { agents }, { viaMcp: false }), 'no');
    }
    assert.equal(dispatchPermission({ agent: 'cursor' }, {}), 'ask');
  });

  test('进度写入后读不到记录，事件仍带编号、状态和进度', { timeout: 5000 }, async t => {
    // 只在测试进程暴露计时器入口，实际写账本和事件上报都走原代码。
    const url = new URL('../scripts/lib/post.mjs?progress', import.meta.url).href;
    const hooks = registerHooks({ load(id, ctx, next) {
      const result = next(id, ctx);
      return id === url ? { ...result, source: result.source + '\nexport { progressReporter };' } : result;
    } });
    t.after(() => hooks.deregister());
    const { progressReporter } = await import(url);
    saveNote({ state: 'flying' });
    const file = journalFile(), read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (name, ...args) => {
      const data = read(name, ...args);
      if (name === file && JSON.parse(data).notes[0].progress) throw new Error('read failed');
      return data;
    });
    const event = Promise.withResolvers();
    mockHub(t, (o, body) => { if (o.path === '/ev') event.resolve(body); return {}; });
    const reporter = progressReporter(band);
    reporter.set('正在检查');
    const ev = await event.promise;
    await reporter.done();
    assert.deepEqual([ev.band, ev.state, ev.progress], [band, 'flying', '正在检查']);
  });
});
