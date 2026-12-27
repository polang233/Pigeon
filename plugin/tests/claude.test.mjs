// 只用临时 HOME、随机端口、假 Claude Code，走插件命令和后台看护全过程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeEnv, deadPort, FIX, pigeon, until } from './helpers.mjs';
import { dispatchPermission, isLeadAgent, leadsFromSettings } from '../scripts/lib/common.mjs';

async function setup(t, places = ['cli']) {
  const e = makeEnv({ settings: { connect: { v: 1 }, leads: [{ agent: 'codex' }],
    agents: { claude: { added: { at: 1, places } }, codex: { added: { places: ['config'] } } } } });
  t.after(e.cleanup);
  const file = name => path.join(e.root, name);
  const port = await deadPort();
  assert.notEqual(port, 47321);
  const env = { ...e.env, PIGEON_PORT: String(port), TMPDIR: e.root,
    PIGEON_BIN_DIRS: file('bin'), PIGEON_APPS_DIRS: file('apps'), PIGEON_MMX_BIN: '',
    PIGEON_AGY_BIN: file('bin/agy'), PIGEON_AGY_AGENTAPI: file('bin/agy'), PIGEON_DSH_BIN: file('bin/agy'),
    CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: 'sender', ANTHROPIC_API_KEY: 'PRIVATE_MARKER',
    PIGEON_CHECK_CLIENT: 'PRIVATE_MARKER', CLAUDECODE: '1', ANTHROPIC_MODEL: 'PRIVATE_MARKER' };
  delete env.PIGEON_CLAUDE_BIN;
  const install = bin => {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(FIX, 'fake-claude.mjs') + '" "$@"\n', { mode: 0o755 });
  };
  install(file('bin/claude'));
  fs.writeFileSync(file('bin/agy'), '#!/bin/sh\ntouch "$HOME/wrong-agent"\n', { mode: 0o755 });
  const mode = name => fs.writeFileSync(file('scenario'), name);
  mode('ok');
  const json = async (...args) => {
    const r = await pigeon([args[0], '--json', ...args.slice(1)], env);
    assert.ok(r.stdout, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_MARKER/);
    return JSON.parse(r.stdout);
  };
  const settings = () => JSON.parse(fs.readFileSync(e.settingsFile));
  const update = fn => { const s = settings(); fn(s); fs.writeFileSync(e.settingsFile, JSON.stringify(s)); };
  const calls = () => fs.existsSync(file('calls')) ? fs.readFileSync(file('calls'), 'utf8').trim().split('\n').map(JSON.parse) : [];
  const prompts = () => calls().filter(c => c.args[0] === '-p');
  const note = band => e.journal().notes.find(n => n.band === band);
  const done = band => until(() => ['home', 'lost', 'failed', 'refused', 'stopped'].includes(note(band)?.state) && note(band));
  const send = (...args) => json('new', '--agent', 'claude', '--title', '测试', ...args, '--', '只发正文\n第二行');
  const item = async () => (await json('agents', 'list')).agents.find(a => a.id === 'claude');
  const place = verb => json('agents', verb, 'claude', '--places', 'cli');
  return { ...e, env, file, install, mode, json, settings, update, calls, prompts, note, done, send, item, place, codexCalls: e.calls };
}

test('Claude 插件和桌面 MCP 不自动启用接收，单独增删 cli 原样保留配置和发件权限', async t => {
  const e = await setup(t, ['plugin', 'desktop']);
  const config = e.file('Library/Application Support/Claude/claude_desktop_config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, '{"custom":true}');
  e.update(s => { s.agents.claude.mcp = { send: 'no', read: 'off' }; });
  const before = await e.item();
  assert.equal(before.receive, 'claude-code');
  assert.deepEqual(before.claudeCode, { enabled: false, available: true, source: 'cli', login: 'unknown' });
  const cli = before.places.find(p => p.id === 'cli');
  assert.ok(cli.optional && cli.surface === 'cli' && cli.kind === 'manual');
  assert.deepEqual((await e.json('agents', 'plan', 'claude')).manual.map(p => p.id), ['plugin']);
  assert.deepEqual((await e.place('plan')).manual.map(p => p.id), ['cli']);
  assert.equal((await e.send()).reason, 'blocked');
  assert.equal((await e.place('test')).ok, false);
  assert.deepEqual(e.calls(), []);
  assert.ok((await e.json('agents', 'add', 'claude', '--places', 'cli', '--send', 'yes')).ok);
  const a = await e.item();
  assert.deepEqual(a.added.places, ['plugin', 'desktop', 'cli']);
  assert.equal(a.added.at, 1);
  assert.deepEqual(a.prefs, before.prefs);
  assert.equal(a.claudeCode.login, 'ok');
  assert.equal((await e.place('test')).ok, true);
  assert.deepEqual((await e.json('agents', 'show', 'claude')).claudeCode, a.claudeCode);
  assert.deepEqual(e.prompts(), []);
  assert.ok((await e.place('remove')).ok);
  assert.deepEqual((await e.item()).added.places, before.added.places);
  assert.equal(fs.readFileSync(config, 'utf8'), '{"custom":true}');
  assert.ok(!fs.existsSync(e.file('pigeon/pigeon-mcp')));
  assert.ok(!fs.existsSync(e.file('.claude')));
});

test('只加 cli 不捎带插件，不继承指挥或 MCP 免确认，插件和桌面各自有效', async t => {
  const e = await setup(t);
  await e.place('remove');
  assert.ok((await e.place('add')).ok);
  assert.deepEqual(e.settings().agents.claude.added.places, ['cli']);
  const agent = 'claude', desktop = { viaMcp: true, source: 'config', place: 'desktop' };
  const raw = { agents: { claude: { added: { places: ['cli'] }, mcp: { send: 'yes' } } },
    leads: ['', 'desktop', 'cli'].map(place => ({ agent, place })) };
  assert.deepEqual(leadsFromSettings(raw), []);
  assert.equal(dispatchPermission({ agent }, raw), 'no');
  assert.equal(dispatchPermission({ agent }, raw, desktop), 'no');
  raw.agents.claude.added.places.push('plugin');
  assert.equal(dispatchPermission({ agent }, raw), 'direct');
  assert.equal(dispatchPermission({ agent }, raw, desktop), 'no');
  raw.agents.claude.added.places.push('desktop');
  assert.equal(dispatchPermission({ agent }, raw, desktop), 'direct');
  assert.equal(leadsFromSettings(raw).length, 2);
  for (const viaMcp of [true, false]) {
    const cli = { ...desktop, place: 'cli', viaMcp };
    assert.equal(dispatchPermission({ agent }, raw, cli), 'no');
    assert.equal(isLeadAgent(raw, agent, 'local', cli), false);
  }
  assert.deepEqual(leadsFromSettings({ lead: { agent, place: 'cli' } }), []);
});

test('只选可信命令行或桌面内置文件，忽略相对路径和项目中的同名程序', async t => {
  const e = await setup(t);
  e.env.PIGEON_CLAUDE_BIN = './claude';
  assert.deepEqual((await e.item()).claudeCode, { enabled: true, available: false, login: 'unknown', source: '' });
  assert.equal((await e.send()).ok, false);
  e.env.PIGEON_CLAUDE_BIN = e.file('bin/claude');
  assert.equal((await e.item()).claudeCode.login, 'ok');
  delete e.env.PIGEON_CLAUDE_BIN;
  const app = 'claude.app/Contents/MacOS/claude';
  const install = rel => e.install(e.file('Library/Application Support/Claude/' + rel + '/' + app));
  install('claude-code/2.1.347/hash');
  assert.equal((await e.item()).claudeCode.source, 'cli');
  e.env.PIGEON_BIN_DIRS = '.:bin';
  assert.equal((await e.item()).claudeCode.source, 'desktop');
  fs.unlinkSync(e.file('Library/Application Support/Claude/claude-code/2.1.347/hash/' + app));
  assert.equal((await e.item()).claudeCode.available, false);
  install('claude-code-fixed/a');
  assert.deepEqual((await e.item()).claudeCode, { enabled: true, available: true, login: 'ok', source: 'desktop' });
});

test('未登录、无法确认或登录命令失败一律拒绝，登录恢复可以重查', async t => {
  const e = await setup(t);
  for (const mode of ['logout', 'badAuth', 'failedAuth']) {
    e.mode(mode);
    assert.equal((await e.item()).claudeCode.login, mode === 'logout' ? 'loggedOut' : 'unknown');
    const result = await e.send();
    assert.equal(result.state, 'failed');
    assert.deepEqual(result.failure, { code: 'auth' });
  }
  assert.deepEqual(e.prompts(), []);
  e.mode('ok');
  assert.equal((await e.place('test')).claudeCode.login, 'ok');
  assert.doesNotMatch(JSON.stringify(e.journal()), /PRIVATE_MARKER/);
});

test('单轮文本严格走 stdin，空目录和环境隔离，禁止续聊、越权和跨设备，重发另起一轮', async t => {
  const e = await setup(t);
  for (const args of [['--model', 'x'], ['--effort', 'high'], ['--loft', 'other'], ['--session', 'x'], ['--sandbox', 'auto']])
    assert.equal((await e.send(...args)).ok, false);
  assert.deepEqual(e.calls(), []);
  const { band } = await e.send('--command', e.file('bin/agy'), '--tools', 'Bash');
  const note = await e.done(band);
  assert.equal(note.state, 'home', JSON.stringify(note));
  assert.equal(note.track.method, 'claude-code');
  assert.equal(note.to.cwd, undefined);
  assert.equal(note.to.session, '');
  assert.equal(note.changes, undefined);
  assert.equal((await e.json('read', band)).answer, '收到 🕊️');
  assert.equal((await e.json('trail', band)).source, 'claude-code');
  assert.equal((await e.json('send', '--to', band, '继续')).ok, false);
  assert.equal((await e.done((await e.json('resend', band)).band)).retry_of, band);
  assert.equal(e.prompts().length, 2);
  for (const c of e.calls()) {
    assert.equal(c.mode, 0o700);
    assert.deepEqual(c.entries, []);
    assert.equal(path.dirname(c.cwd), fs.realpathSync(e.root));
    assert.ok(!fs.existsSync(c.cwd));
    assert.ok(!c.env.some(k => /^(PIGEON|CLAUDE|ANTHROPIC|CODEX|NODE_OPTIONS)/.test(k)));
    if (c.args[0] === 'auth') assert.deepEqual(c.args, ['auth', 'status', '--json']);
    else {
      assert.equal(c.input, '只发正文\n第二行');
      assert.deepEqual(c.args, ['-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk',
        '--permission-prompts', 'none', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']);
    }
  }
  assert.deepEqual(e.codexCalls(), []);
  assert.ok(!fs.existsSync(e.file('wrong-agent')));
  assert.doesNotMatch(JSON.stringify(e.journal()), /PRIVATE_MARKER/);
});

test('拒绝、异常退出、非法结果、版本不兼容和超量输出无回信，不降级重试', async t => {
  const e = await setup(t);
  for (const mode of ['denied', 'refusal', 'tool', 'exit', 'error', 'invalid', 'unsupported', 'large']) {
    e.mode(mode);
    const n = e.prompts().length;
    const { band } = await e.send();
    assert.equal((await e.done(band)).state, 'failed', mode);
    const reply = await e.json('read', band);
    assert.equal(reply.answer, '');
    if (mode === 'denied') assert.deepEqual(reply.failure, { code: 'permission' });
    assert.equal(e.prompts().length, n + 1);
  }
  assert.doesNotMatch(JSON.stringify(e.journal()), /PRIVATE_MARKER/);
  assert.ok(!fs.existsSync(e.file('wrong-agent')));
});

test('发件权限禁止、用户拒绝放行时都不交付正文', async t => {
  const e = await setup(t);
  e.update(s => { s.leads = []; s.agents.codex.mcp = { send: 'no' }; });
  assert.equal((await e.send()).reason, 'blocked');
  assert.deepEqual(e.calls(), []);
  e.update(s => { s.agents.codex.mcp.send = 'ask'; });
  e.env.FAKE_CONFIRM = 'deny';
  assert.equal((await e.send()).reason, 'blocked');
  assert.equal(e.confirms().length, 1);
  assert.deepEqual(e.prompts(), []);
});

test('暂停期间关闭接收，恢复后不发送', async t => {
  const e = await setup(t);
  e.update(s => { s.paused = { all: true }; });
  const r = await e.send();
  assert.ok(r.paused);
  await e.place('remove');
  e.update(s => { s.paused = {}; });
  assert.equal((await e.done(r.band)).state, 'refused');
  assert.deepEqual(e.prompts(), []);
});

for (const stop of [false, true]) test('看护登记进程组，' + (stop ? '手动停止' : '超时') + '后终止整组并清理', async t => {
  const e = await setup(t);
  e.mode('hang');
  e.update(s => { s.agents.claude.timeoutMin = stop ? 1 : 0.025; });
  const { band } = await e.send();
  const c = await until(() => e.prompts()[0]);
  await until(() => e.note(band).track.pgid === c.pid);
  if (stop) assert.equal((await e.json('stop', band)).outcome, 'killed');
  assert.equal((await e.done(band)).state, stop ? 'stopped' : 'failed');
  await until(() => !fs.existsSync(c.cwd));
  assert.throws(() => process.kill(-c.pid, 0), { code: 'ESRCH' });
});

test('Codex 可验证已启用的 Claude Code，禁用时不能验证', async t => {
  const e = await setup(t, ['plugin']);
  const verify = () => e.json('verify', '--agent', 'claude', '--wait');
  assert.equal((await verify()).ok, false);
  assert.deepEqual(e.calls(), []);
  await e.place('add');
  const check = await verify();
  assert.ok(check.verification.matched);
  assert.equal(e.settings().agents.codex.lastVerified.agent, 'claude');
  assert.equal(e.prompts().length, 1);
});

const project = e => {
  const cwd = e.file('proj');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'a.txt'), '旧');
  execFileSync('git', ['init', '-q', cwd]);
  return fs.realpathSync(cwd);
};
const READ = ['--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk'];
const EDIT = ['--tools', 'Read,Glob,Grep,Edit,Write', '--permission-mode', 'acceptEdits'];
const COMMON = ['-p', '--output-format', 'json', '--restricted', '--safe-mode', '--strict-mcp-config',
  '--disable-slash-commands', '--no-chrome', '--permission-prompts', 'none'];

test('带目录默认只读，权限只来自命令行参数，目录里的东西不被清理，交回文件变更', async t => {
  const e = await setup(t), cwd = project(e);
  for (const args of [[], ['--sandbox', 'read-only']]) {
    const { band } = await e.send('--cwd', cwd, ...args);
    const note = await e.done(band);
    assert.equal(note.state, 'home', note.error);
    assert.deepEqual([note.access, note.to.cwd, note.to.session, note.to.acpResume], ['read', cwd, band, true]);
    assert.deepEqual(note.changes?.files, []);
  }
  assert.deepEqual(e.confirms(), []);
  for (const c of e.prompts()) {
    assert.equal(c.cwd, cwd);
    assert.equal(c.input, '只发正文\n第二行');
    assert.deepEqual(c.args.slice(0, -2), [...COMMON, ...READ]);
    assert.equal(c.args.at(-2), '--session-id');
    assert.ok(!c.env.some(k => /^(PIGEON|CLAUDE|ANTHROPIC|CODEX|NODE_OPTIONS)/.test(k)));
  }
  assert.notEqual(e.prompts()[0].args.at(-1), e.prompts()[1].args.at(-1));
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['.git', 'a.txt']);
  assert.doesNotMatch(JSON.stringify(e.journal()), /PRIVATE_MARKER/);
});

test('可改每次都要用户放行，免确认的指挥也不例外，拦下就不启动', async t => {
  const e = await setup(t), cwd = project(e);
  e.env.FAKE_CONFIRM = 'deny';
  assert.equal((await e.send('--cwd', cwd, '--sandbox', 'workspace-write')).reason, 'blocked');
  assert.deepEqual(e.prompts(), []);
  e.env.FAKE_CONFIRM = 'ok';
  const { band } = await e.send('--cwd', cwd, '--sandbox', 'workspace-write');
  const note = await e.done(band);
  assert.equal(note.access, 'edit');
  assert.deepEqual(e.prompts()[0].args.slice(0, -2), [...COMMON, ...EDIT]);
  assert.deepEqual(note.changes.files.map(f => f.path), ['made.txt']);
  assert.equal((await e.json('read', band)).access, 'edit');
  assert.equal((await e.json('log')).notes.find(n => n.band === band).track.claudeSession, undefined);
  assert.equal(e.confirms().length, 2);
  assert.match(e.confirms()[1].text, /修改这个目录里的文件/);
  assert.ok(e.confirms()[1].text.includes(cwd));
  // 命令行、界面新派和重发都要逐次确认。
  await e.done((await e.json('resend', band)).band);
  assert.equal(e.confirms().length, 3);
  Object.assign(e.env, { PIGEON_SEND_ID: 'test', PIGEON_FROM_AGENT: 'you' });
  await e.done((await e.json('resend', band)).band);
  assert.equal(e.confirms().length, 4);
  assert.equal((await e.done((await e.send('--cwd', cwd, '--sandbox', 'workspace-write')).band)).state, 'home');
  assert.equal(e.confirms().length, 5);
});

test('目录太宽、不存在、档位不对都不发，回信保留被拒绝的操作说明，旧版命令行不降级', async t => {
  const e = await setup(t), cwd = project(e);
  fs.symlinkSync(e.root, e.file('home-link'));
  for (const args of [['--cwd', '/'], ['--cwd', e.root], ['--cwd', path.dirname(e.root)], ['--cwd', e.file('home-link')], ['--cwd', e.file('pigeon')],
    ['--cwd', e.file('none')], ['--cwd', path.join(cwd, 'a.txt')], ['--sandbox', 'read-only'], ['--cwd', cwd, '--sandbox', 'danger-full-access'], ['--cwd', cwd, '--sandbox']])
    assert.equal((await e.send(...args)).ok, false, args.join(' '));
  assert.deepEqual(e.calls(), []);
  e.mode('blocked');
  for (const args of [[], ['--cwd', cwd]]) {
    const { band } = await e.send(...args);
    assert.equal((await e.done(band)).state, 'home');
    const reply = await e.json('read', band);
    assert.match(reply.answer, /^收到 🕊️\n\n（Pigeon：有 1 次操作因超出权限/);
    assert.equal(reply.failure, undefined);
    assert.doesNotMatch(reply.answer, /PRIVATE_MARKER/);
  }
  for (const mode of ['unsupported', 'error', 'exit', 'tool']) {
    e.mode(mode);
    const n = e.prompts().length;
    const note = await e.done((await e.send('--cwd', cwd)).band);
    assert.deepEqual([note.state, note.to.acpResume, e.prompts().length], ['failed', undefined, n + 1], mode);
  }
});

test('带目录的任务按编号续聊，权限逐轮决定，换目录、换发件人、没交回的都不续', async t => {
  const e = await setup(t), cwd = project(e);
  const { band } = await e.send('--cwd', cwd);
  await e.done(band);
  const say = (...args) => e.json('send', '--to', band, ...args, '--', '接着说');
  const next = await e.done((await say()).band);
  assert.deepEqual([next.state, next.kind, next.to.session, next.access], ['home', 'send', band, 'read'], next.error);
  const [first, second] = e.prompts();
  assert.deepEqual(second.args, [...COMMON, ...READ, '--resume', first.args.at(-1)]);
  const edit = await e.done((await say('--sandbox', 'workspace-write')).band);
  assert.equal(edit.access, 'edit');
  assert.equal(e.confirms().length, 1);
  assert.deepEqual(e.prompts()[2].args.slice(-6), [...EDIT, '--resume', first.args.at(-1)]);
  // 从后一轮接着说，仍是同一条对话，默认回到只读
  const third = await e.done((await e.json('send', '--to', edit.band, '再来')).band);
  assert.deepEqual([third.access, third.to.session], ['read', band]);
  assert.equal((await say('--cwd', e.root)).ok, false);
  assert.equal((await say('--sandbox', 'auto')).ok, false);
  e.env.CODEX_THREAD_ID = 'someone-else';
  assert.equal((await say()).ok, false);
  e.env.CODEX_THREAD_ID = 'sender';
  // 会话被清理时明确失败，不悄悄新开
  fs.unlinkSync(e.file('session-' + first.args.at(-1)));
  const gone = await e.done((await say()).band);
  assert.equal(gone.state, 'lost');
  assert.match(gone.error, /没有自动新开/);
  const n = e.prompts().length;
  fs.renameSync(cwd, cwd + '-old');
  fs.mkdirSync(cwd);
  assert.equal((await say()).ok, false);
  assert.equal(e.prompts().length, n);
});

for (const stop of [false, true]) test('改文件途中' + (stop ? '手动停止' : '超时') + '，整组结束，目录和已有改动保留', async t => {
  const e = await setup(t), cwd = project(e);
  e.mode('hang');
  e.update(s => { s.agents.claude.timeoutMin = stop ? 1 : 0.03; });
  const { band } = await e.send('--cwd', cwd, '--sandbox', 'workspace-write');
  const c = await until(() => e.prompts()[0]);
  await until(() => e.note(band).track.pgid === c.pid);
  if (stop) assert.equal((await e.json('stop', band)).outcome, 'killed');
  const note = await e.done(band);
  assert.equal(note.state, stop ? 'stopped' : 'failed');
  assert.throws(() => process.kill(-c.pid, 0), { code: 'ESRCH' });
  assert.ok(fs.existsSync(path.join(cwd, 'made.txt')));
  assert.deepEqual((await until(() => e.note(band).changes)).files.map(f => f.path), ['made.txt']);
  assert.equal(note.to.acpResume, undefined);
});

test('只写在错误输出里的额度错误认得出来，中途被结束另有说明，原文都不留', async t => {
  const e = await setup(t);
  e.mode('stderrQuota');
  const quota = await e.done((await e.send()).band);
  assert.deepEqual([quota.state, quota.failure.code], ['failed', 'quota']);
  e.mode('killed');
  const killed = await e.done((await e.send()).band);
  assert.equal(killed.state, 'failed');
  assert.match(killed.error, /中途被结束/);
  assert.doesNotMatch(JSON.stringify(e.journal()), /PRIVATE_MARKER/);
});
