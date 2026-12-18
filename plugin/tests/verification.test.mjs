import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEnv, deadPort, pigeon, until } from './helpers.mjs';
import { deadlineOf } from '../scripts/lib/post.mjs';
import { leadsFromSettings, dispatchPermission } from '../scripts/lib/common.mjs';

async function setup(t, mode = 'verify') {
  const e = makeEnv({ mode, settings: { connect: { v: 1 }, leads: [{ agent: 'claude', loft: 'local' }],
    agents: { claude: { added: { places: ['plugin'] } }, codex: { added: { places: [] } } } } });
  t.after(e.cleanup);
  e.env.TMPDIR = e.root;
  e.env.PIGEON_PORT = String(await deadPort());
  return e;
}

test('Claude 走命令行验证 Codex，--wait --json 只输出最终结果，隔离项目，不靠落款取回', async t => {
  const e = await setup(t);
  const r = await pigeon(['verify', '--agent', 'codex', '--wait', '--json'], e.env);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const got = JSON.parse(r.stdout);
  assert.equal(got.state, 'home');
  assert.equal(got.verification.matched, true);
  assert.equal(got.verification.via, 'cli');
  assert.equal(got.verification.place, 'plugin');
  assert.match(got.answer, /^PIGEON-[0-9A-F]{12}$/);
  assert.ok(got.body.includes(got.answer));
  const cli = e.calls().find(x => x.argv.includes('exec')).argv;
  assert.doesNotMatch(cli.at(-1), /Pigeon 纸条/);
  assert.equal(cli[cli.indexOf('-s') + 1], 'read-only');
  const dir = cli[cli.indexOf('-C') + 1];
  assert.equal(path.dirname(dir), e.root);
  await until(() => !fs.existsSync(dir));
  const check = JSON.parse(fs.readFileSync(e.settingsFile)).agents.claude.lastVerified;
  assert.equal(check.agent, 'codex');
  assert.ok(check.at);
  assert.ok(!JSON.stringify(check).includes(got.answer));
});

test('另一个会话与应用读全文都不算指挥取回，口令错误时 JSON 和退出码都表示验证失败', async t => {
  const e = await setup(t, 'reply');
  const { band } = JSON.parse((await pigeon(['verify', '--agent', 'codex', '--json'], e.env)).stdout);
  await until(() => e.journal().notes.some(x => x.band === band && x.state === 'home'));
  for (const [env, options] of [[{ CLAUDE_CODE_SESSION_ID: 'elsewhere' }, []], [{}, ['--passive']]]) {
    const read = await pigeon(['read', band, '--json', ...options], { ...e.env, ...env });
    const got = JSON.parse(read.stdout);
    assert.equal(got.verification.retrieved, undefined);
    assert.ok(got.answer);
  }
  const r = await pigeon(['read', band, '--json'], e.env), got = JSON.parse(r.stdout);
  assert.equal(r.code, 1);
  assert.equal(got.ok, false);
  assert.equal(got.verification.matched, false);
  assert.ok(!JSON.parse(fs.readFileSync(e.settingsFile)).agents.claude.lastVerified);
  assert.equal((await pigeon(['read', band, '--passive', '--json'], e.env)).code, 0);
});

test('普通终端、未添加的接收方、自己给自己发，都不创建验证任务', async t => {
  const e = await setup(t);
  for (const [agent, env] of [['codex', { CLAUDE_CODE_SESSION_ID: '' }], ['minimax', {}], ['claude', {}]]) {
    assert.equal((await pigeon(['verify', '--agent', agent], { ...e.env, ...env })).code, 64);
  }
  assert.equal(e.calls().length, 0);
  assert.ok(!fs.existsSync(path.join(e.pigeonHome, 'journal.json')));
});

test('暂停恢复保留执行时限和首单独立时限，原有对话用回信时限', () => {
  const deadline = (method, limit, verification) => deadlineOf({ track: { method, limit }, verification }, { waitTimeoutMin: 10 }, 0);
  assert.equal(deadline('acp', 2), 2 * 60000);
  assert.equal(deadline('acp', 0), 240 * 60000);
  assert.equal(deadline('acp', 0, {}), 3 * 60000);
  assert.equal(deadline('claude-code', 2), 2 * 60000);
  assert.equal(deadline('claude-code', 0, {}), 3 * 60000);
  assert.equal(deadline('dsh', 4), 4 * 60000);
  assert.equal(deadline(''), 10 * 60000);
});

test('只有 ACP 的位置不能沿用旧指挥和 MCP 免确认权限', () => {
  const settings = { leads: [{ agent: 'cursor' }], agents: { cursor: { added: { places: ['acp'] }, mcp: { send: 'yes' } } } };
  assert.deepEqual(leadsFromSettings(settings), []);
  assert.equal(dispatchPermission({ agent: 'cursor' }, settings, { viaMcp: true, source: 'config', place: 'config' }), 'no');
});

test('原对话关闭后按 pg- 编号找回完整回信、变化和原文；不能跟随链接读出其他文件', async t => {
  const e = await setup(t);
  const dir = path.join(e.pigeonHome, 'runs'), id = 'pg-example12', base = path.join(dir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(base + '.meta.json', JSON.stringify({ id, status: 'done', title: '检查', changes: { state: 'ok', files: [] } }));
  fs.writeFileSync(base + '.last.md', '完整回信');
  fs.writeFileSync(base + '.brief.md', '说明');
  let got = JSON.parse((await pigeon(['read', id, '--json'], e.env)).stdout);
  assert.equal(got.answer, '完整回信');
  assert.equal(got.body, '说明');
  assert.equal(got.changes.state, 'ok');
  fs.unlinkSync(base + '.last.md');
  fs.symlinkSync(e.settingsFile, base + '.last.md');
  got = JSON.parse((await pigeon(['read', id, '--json'], e.env)).stdout);
  assert.equal(got.answer, '');
  assert.notEqual((await pigeon(['read', 'pg-missing123'], e.env)).code, 0);
});
