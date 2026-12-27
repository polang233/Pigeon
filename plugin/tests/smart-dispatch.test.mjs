import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { rankDispatch } from '../scripts/lib/smart-rank.mjs';
import { makeEnv, SCRIPTS } from './helpers.mjs';

const fixture = new URL('../../tests/fixtures/smart-dispatch-cases.json', import.meta.url);
const now = 1790000000000;
for (const row of JSON.parse(fs.readFileSync(fixture))) test(row.name, () => {
  const history = (row.records || []).map(record => ({ ...record, types: row.types, at: now - record.days * 86400000 }));
  const result = rankDispatch(row.text, row.candidates, history, now);
  assert.deepEqual(result.types, row.types);
  assert.deepEqual(result.choices.map(choice => choice.agent), row.order);
  if (row.stats) assert.deepEqual(result.choices[0].stats, row.stats);
});

test('演示和插件执行同一份排序源码', () => {
  const web = new URL('../../web/src/core/smart-rank.js', import.meta.url);
  const plugin = new URL('../scripts/lib/smart-rank.mjs', import.meta.url);
  assert.deepEqual(fs.readFileSync(web), fs.readFileSync(plugin));
});

test('智能建议只读本机终态、相同类型及最新验收，命中规则和关闭时不建议', t => {
  const codex = { added: { places: ['config'], at: 1 } };
  const settings = { agents: { codex }, language: 'zh-Hans' };
  const e = makeEnv({ settings });
  t.after(() => e.cleanup());
  const file = (dir, name) => path.join(e.pigeonHome, dir, name);
  fs.mkdirSync(file('bodies', ''), { recursive: true });
  fs.mkdirSync(file('runs', ''), { recursive: true });
  const at = Date.now() - 500;
  const note = (n, state, error, extra = {}) => ({
    band: 'b-' + String(n).padStart(10, '0'), kind: 'new', state, updated: at, error,
    to: { loft: 'local', agent: 'codex', title: '修改 src/main.ts' }, track: { machine: os.hostname() }, ...extra,
  });
  const notes = [
    note(1, 'home', '', { review: { accepted: true, updated: at } }),
    note(2, 'lost', '后台跟进的进程不在了，没等到结果'),
    note(3, 'failed', 'Codex 报告本轮失败'),
    note(18, 'lost', '旧版 Codex 报告本轮失败'),
    note(19, 'lost', '没读到最终回信', { track: { machine: os.hostname(), exec_failed: true } }),
    note(4, 'refused', '用户未放行'),
    note(5, 'home', '', { track: { machine: 'another-machine' } }),
    note(6, 'home', '', { verification: { matched: true } }),
    note(7, 'home', '', { to: { loft: 'remote', agent: 'codex', title: '改代码' } }),
    note(8, 'home', '', { to: { loft: 'local', agent: 'codex', title: '润色文案' } }),
  ];
  fs.writeFileSync(file('', 'journal.json'), JSON.stringify({ notes }));
  fs.writeFileSync(file('', 'dispatch.json'), JSON.stringify({ updated: at, quota: { 'codex@local': 74 } }));
  fs.writeFileSync(file('bodies', notes[0].band + '.review.json'), JSON.stringify({ accepted: false, updated: at + 1 }));
  const runId = 'pg-test123';
  fs.writeFileSync(file('runs', runId + '.meta.json'), JSON.stringify({ id: runId, host: os.hostname(), kind: 'code', status: 'done', ended: at }));
  fs.writeFileSync(file('runs', runId + '.review.json'), JSON.stringify({ accepted: true, updated: at + 1 }));
  const suggest = (script, from, text = '修改 src/app.ts 的接口') => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, script)], {
      env: { ...e.env, PIGEON_SYSTEM_LANGS: 'zh-Hans' }, input: JSON.stringify({ text, from, prompt: text }), encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const check = () => JSON.parse(suggest('lib/smart-dispatch.mjs', 'you')).smart;
  const choice = check().choices[0];
  assert.equal(choice.agent, 'codex');
  assert.equal(choice.quota, 74);
  assert.deepEqual(choice.stats, { count: 6, answered: 2, failed: 3, noReply: 1, accepted: 1 });
  assert.doesNotMatch(choice.reason, /退回/);
  // 首次退回扣分。同一接收对话后续验收通过，不再计那次退回。
  notes[0] = { ...notes[0], review: undefined, to: { ...notes[0].to, session: 'work' } };
  fs.writeFileSync(file('', 'journal.json'), JSON.stringify({ notes }));
  fs.writeFileSync(file('bodies', notes[0].band + '.review.json'), JSON.stringify({ accepted: false, by: 'lead', agent: 'claude', updated: at + 2 }));
  const returned = check().choices[0];
  assert.equal(returned.stats.returned, 1);
  assert.match(returned.reason, /退回 1/);
  fs.writeFileSync(file('runs', runId + '.meta.json'), JSON.stringify({
    id: runId, host: os.hostname(), kind: 'review', status: 'done', ended: at + 3, thread: 'work',
  }));
  fs.writeFileSync(file('runs', runId + '.review.json'), JSON.stringify({ accepted: true, by: 'lead', agent: 'claude', updated: at + 4 }));
  assert.doesNotMatch(check().choices[0].reason, /退回/);
  // 普通的话不附推荐，要找别人做又没点名时才给一行首选
  assert.equal(suggest('prompt-hint.mjs'), '');
  const asked = '把 src/app.ts 的接口修改交给别人做';
  const line = suggest('prompt-hint.mjs', undefined, asked);
  assert.match(line, /Codex：/);
  assert.equal(line.split('\n').length, 1);
  assert.equal(e.calls().length, 0);
  const write = patch => fs.writeFileSync(e.settingsFile, JSON.stringify({ ...settings, ...patch }));
  write({ snooze: { codex: { until: 0 } } });
  assert.deepEqual(check().choices, []);
  write({ dispatch: { rules: [{ kw: '接口', to: 'claude@nowhere' }] } });
  assert.equal(check(), null);
  write({ dispatch: { smart: false } });
  assert.equal(check(), null);
  assert.equal(suggest('prompt-hint.mjs', undefined, asked), '');
});
