import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createMcpHandler } from '../scripts/mcp.mjs';
import { challenge } from '../scripts/lib/verification.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-check-connection-'));
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp');
  fs.mkdirSync(home);
  fs.mkdirSync(tmp);
  const original = new Map();
  const set = (key, value) => {
    if (!original.has(key)) original.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  t.after(() => {
    for (const [key, value] of original) set(key, value);
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const key of Object.keys(process.env)) {
    if (/^(PIGEON_|CODEX_|CLAUDE_CODE_SESSION_ID$|XDG_CONFIG_HOME$)/.test(key)) set(key, undefined);
  }
  const settings = path.join(home, 'settings.json');
  const port = String(49152 + process.pid % 12000);
  for (const [key, value] of Object.entries({ HOME: home, TMPDIR: tmp, PIGEON_PORT: port,
    PIGEON_SETTINGS_FILE: settings, PIGEON_SYSTEM_LANGS: 'zh-Hans' })) set(key, value);
  t.mock.method(http, 'request', options => {
    assert.equal(String(options.port), port);
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => req.emit('error', new Error('offline fixture')));
    return req;
  });
  return { home, set, save: raw => fs.writeFileSync(settings, JSON.stringify(raw)) };
}

function settingsFor(agent, places, place) {
  return {
    connect: { v: 1 },
    leads: [{ agent, ...(place ? { place } : {}) }],
    agents: { codex: { added: { at: 5, places: ['config'] } },
      deepseek: { added: { at: 5, places: [] } }, [agent]: { added: { at: 5, places } } },
  };
}

async function connection(options, calls) {
  const handle = createMcpHandler({ ...options, cliRunner: async (args, source) => {
    calls.push({ args, source });
    return { code: 0, stdout: '{"ok":true,"band":"b-0000000001"}' };
  } });
  const initialize = () => handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  const tool = async (name, args = {}) => {
    const { result } = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(result.content[0].text);
  };
  await initialize();
  return { initialize, whoami: () => tool('pigeon_whoami'), verify: (agent = 'deepseek') => tool('pigeon_verify', { agent }) };
}

function assertReconnect(result) {
  assert.equal(result.ok, false);
  assert.match(result.error, /重新连接 Pigeon MCP/);
}

test('MCP 首单在启动 CLI 前拦下缺位置、位置错和旧进程；重新握手不改变进程启动时间', async t => {
  const { save } = fixture(t), calls = [];
  const raw = settingsFor('codex', ['config']);
  save(raw);
  const missing = await connection({ client: 'codex', startedAt: 10 }, calls);
  const wrong = await connection({ client: 'codex', place: 'desktop', startedAt: 10 }, calls);
  const old = await connection({ client: 'codex', place: 'config', startedAt: 10 }, calls);
  assert.equal((await missing.whoami()).youAreLead, true);
  assert.equal((await old.whoami()).youAreLead, true);

  raw.leads[0].place = 'config';
  raw.agents.codex.added.changedAt = 20;
  save(raw);
  await wrong.whoami();
  assertReconnect(await missing.verify());
  assertReconnect(await wrong.verify());
  await old.initialize();
  assert.equal((await old.whoami()).youAreLead, true);
  assertReconnect(await old.verify());
  assert.equal(calls.length, 0);

  const fresh = await connection({ client: 'codex', place: 'config', startedAt: 21 }, calls);
  await fresh.whoami();
  assert.equal((await fresh.verify()).ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source.startedAt, 21);
  assert.equal(calls[0].source.place, 'config');
});

test('尚未登记位置但配置已经补好的 MCP 也要求正确位置', async t => {
  const { home, save } = fixture(t), calls = [];
  const raw = settingsFor('codex', []);
  save(raw);
  const wrapper = path.join(home, '.config/pigeon/pigeon-mcp');
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  fs.writeFileSync(wrapper, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const codex = path.join(home, '.codex');
  fs.mkdirSync(codex);
  fs.writeFileSync(path.join(codex, 'config.toml'),
    `[mcp_servers.pigeon]\ncommand = ${JSON.stringify(wrapper)}\nargs = ["--client", "codex", "--place", "config"]\n`);
  const old = await connection({ client: 'codex' }, calls);
  await old.whoami();
  assertReconnect(await old.verify());
  assert.equal(calls.length, 0);
});

test('DSH 手工与自定义 MCP 入口可用；Claude 桌面 MCP 和插件 CLI 各按自己的位置验证', async t => {
  const { save, set } = fixture(t), calls = [];
  set('PIGEON_VIA_MCP', '1');
  set('PIGEON_FROM_SOURCE', 'config');
  set('PIGEON_CHECK_CLIENT', 'test-manual-connection');
  for (const [agent, places, place] of [['deepseek', [], ''], ['deepseek', ['mcp'], ''],
    ['deepseek', ['mcp'], 'mcp'], ['x-manual', [], ''], ['claude', ['desktop'], 'desktop']]) {
    const raw = settingsFor(agent, places, agent === 'claude' ? 'desktop' : '');
    save(raw);
    const manual = await connection({ client: agent, place, startedAt: 21 }, calls);
    assert.equal((await manual.whoami()).youAreLead, true);
    assert.equal((await manual.verify('codex')).ok, true);
    set('PIGEON_FROM_AGENT', agent);
    set('PIGEON_FROM_PLACE', place);
    set('PIGEON_FROM_MCP_STARTED_AT', agent === 'claude' ? '21' : undefined);
    assert.equal(challenge(raw, 'codex').verification.place, place);
  }
  for (const key of ['PIGEON_VIA_MCP', 'PIGEON_FROM_AGENT', 'PIGEON_FROM_PLACE', 'PIGEON_FROM_SOURCE',
    'PIGEON_CHECK_CLIENT', 'PIGEON_FROM_MCP_STARTED_AT']) set(key, undefined);
  set('CLAUDE_CODE_SESSION_ID', 'test-plugin-session');
  const cli = challenge(settingsFor('claude', ['plugin']), 'codex');
  assert.equal(cli.verification.via, 'cli');
  assert.equal(cli.verification.place, 'plugin');
});

test('实际 CLI 的发单前检查也能拦住旧 MCP 和两次读取设置之间的改动', t => {
  const { set } = fixture(t), raw = settingsFor('codex', ['config']);
  set('PIGEON_VIA_MCP', '1');
  set('PIGEON_FROM_SOURCE', 'config');
  set('PIGEON_FROM_AGENT', 'codex');
  set('PIGEON_CHECK_CLIENT', 'test-mcp-connection');
  set('PIGEON_FROM_PLACE', 'config');
  assertReconnect({ ok: false, ...challenge(raw, 'deepseek') });
  set('PIGEON_FROM_MCP_STARTED_AT', '10');
  assert.equal(challenge(raw, 'deepseek').verification.place, 'config');
  raw.agents.codex.added.changedAt = 20;
  assertReconnect({ ok: false, ...challenge(raw, 'deepseek') });
  set('PIGEON_FROM_MCP_STARTED_AT', '21');
  assert.equal(challenge(raw, 'deepseek').verification.place, 'config');
});
